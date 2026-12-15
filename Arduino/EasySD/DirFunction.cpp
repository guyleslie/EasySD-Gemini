// DirFunction — directory navigation and state for the SD card.
// Invariants:
//   - Navigation is relative (basename chdir). SdFat 2.x absolute LFN paths are
//     unreliable, so NavigateToPath() walks segment by segment from root.
//   - After any sd.chdir(), call ResyncDirFromCwd() to keep m_dirFile in sync.
//   - currentPath is a UI mirror only — the firmware CWD is the source of truth.
//   - A failed path walk falls back to root. A failed chdir keeps the previous path.
#include <SdFat.h>
#include "EasySD.h"
#include "Arduino.h"
#include "DirFunction.h"
#include "EasySDLog.h"

extern SdFat  sd;

namespace {

class FilenameCaptureSink : public Print {
 public:
  FilenameCaptureSink(char* buffer, size_t capacity)
      : m_buffer(buffer), m_capacity(capacity), m_index(0) {
    reset();
  }

  size_t write(uint8_t c) override {
    if (m_capacity > 1 && (m_index + 1) < m_capacity) {
      m_buffer[m_index++] = static_cast<char>(c);
      m_buffer[m_index] = '\0';
    }
    return 1;
  }

  void reset() {
    m_index = 0;
    if (m_capacity > 0) {
      m_buffer[0] = '\0';
    }
  }

 private:
  char* m_buffer;
  size_t m_capacity;
  size_t m_index;
};

static void CaptureFileNamePreview(File& file, char* outName, size_t outSize) {
  FilenameCaptureSink sink(outName, outSize);
  file.printName(&sink);
}

static inline char LowerAscii(char c) {
  return (c >= 'A' && c <= 'Z') ? (char)(c - 'A' + 'a') : c;
}

static bool EndsWithIgnoreCase(const char* value, const char* suffix) {
  size_t valueLen = strlen(value);
  size_t suffixLen = strlen(suffix);
  if (valueLen < suffixLen) return false;

  value += valueLen - suffixLen;
  for (size_t i = 0; i < suffixLen; i++) {
    if (LowerAscii(value[i]) != LowerAscii(suffix[i])) return false;
  }
  return true;
}

static uint8_t DetectEntryType(File& file) {
  if (file.isDir()) return ENTRY_TYPE_DIR;

  char sfn[16];
  sfn[0] = '\0';
  file.getSFN(sfn, sizeof(sfn));
  if (EndsWithIgnoreCase(sfn, ".prg")) return ENTRY_TYPE_PRG;
  if (EndsWithIgnoreCase(sfn, ".crt")) return ENTRY_TYPE_CRT;
  if (EndsWithIgnoreCase(sfn, ".koa")) return ENTRY_TYPE_KOA;
  if (EndsWithIgnoreCase(sfn, ".wav")) return ENTRY_TYPE_WAV;
  if (EndsWithIgnoreCase(sfn, ".cvd")) return ENTRY_TYPE_CVD;
  return ENTRY_TYPE_FILE;
}

static bool PrefixMatchesCaseInsensitive(const char* candidate,
                                         const char* prefix,
                                         uint8_t len) {
  for (uint8_t i = 0; i < len; i++) {
    if (tolower((uint8_t)candidate[i]) != tolower((uint8_t)prefix[i])) {
      return false;
    }
  }
  return true;
}

}  // namespace

// Canonical way to synchronize m_dirFile with the CWD after any sd.chdir().
// openCwd() is the SdFat 2.x method that ties the file object to the volume's
// current working directory — do not open by currentPath string (UI only).
bool DirFunction::ResyncDirFromCwd() {
  if (m_dirFile.isOpen()) {
    m_dirFile.close();
  }
  if (!m_dirFile.openCwd()) {
    LOGEV(DIR, "openCwd FAIL %s", currentPath);
    return false;
  }
  m_dirFile.rewind();
  if (!m_dirFile.isOpen()) {
    LOGE(DIR, "ASSERT FAIL - dirFile not open after openCwd");
  }
  if (!m_dirFile.isDir()) {
    LOGE(DIR, "ASSERT FAIL - dirFile is not a directory");
  }
  return true;
}

void DirFunction::ReInit() {
  ToRoot();
}

void DirFunction::ToRoot() {
  // Reset state variables
  count = 0;
  currentIndex = 0;
  IsFinished = 0;
  IsDirectory = 0;
  InSubDir = 0;
  pathDepth = 0;
  memset(currentPath, 0, sizeof(currentPath));
  strcpy(currentPath, "/");

  if (!sd.chdir()) {
    LOGE(DIR, "chdir root FAIL");
    return;
  }
  if (!ResyncDirFromCwd()) {
    LOGE(DIR, "ResyncDirFromCwd FAIL at root");
    return;
  }
  CountEntries();

  LOGI(DIR, "Changed to ROOT");
}

// The API lends us 64 bytes of its inactive transfer buffer. NavigateToPath
// starts by clearing currentPath, so it must walk a separate copy.
bool DirFunction::GoBack(char* scratch) {
  if (!pathDepth) return false;
  strcpy(scratch, currentPath);
  char* slash = strrchr(scratch, '/');
  if (!slash) return false;
  slash[slash == scratch ? 1 : 0] = 0;
  LOGIV(DIR, "GoBack %s", scratch);
  return NavigateToPath(scratch);
}

bool DirFunction::Reopen(char* scratch) {
  strcpy(scratch, currentPath);
  return NavigateToPath(scratch);
}

bool DirFunction::ChangeDirectory(const char* directory) {
  if (!directory || directory[0] == '\0') {
    return false;
  }

  const size_t pathLen = strlen(currentPath);
  const bool separator = pathLen && currentPath[pathLen - 1] != '/';
  if (pathLen + separator + strlen(directory) >= sizeof(currentPath)) {
    LOGE(DIR, "ChangeDirectory: path OVERFLOW");
    return false;
  }

  // Use basename-relative chdir.  SdFat 2.x absolute LFN paths are unreliable
  // and even relative LFN names with spaces/lowercase can fail intermittently;
  // on such failure, resolve the basename to its 8.3 SFN via openNext()
  // (which reads LFN entries reliably) and retry with the SFN form.
  bool chdirOk = sd.chdir(directory);
  if (!chdirOk) {
    char sfn[16];
    if (FindDirSFN(directory, (uint8_t)strlen(directory), sfn, sizeof(sfn))) {
      chdirOk = sd.chdir(sfn);
    }
  }
  if (!chdirOk) {
    LOGEV(DIR, "chdir FAIL %s", directory);
    return false;
  }
  if (!ResyncDirFromCwd()) {
    // The volume has already changed. Keep the path and the iterator together.
    LOGE(DIR, "ChangeDirectory ResyncDirFromCwd FAIL");
    ToRoot();
    return false;
  }

  // Commit only after success, without a 64-byte stack copy on every chdir.
  if (separator) currentPath[pathLen] = '/';
  strcpy(currentPath + pathLen + separator, directory);
  // Success - update depth and count entries in one scan
  InSubDir = 1;
  pathDepth++;
  CountEntries();
  LOGIV(DIR, "Entered %s", currentPath);
  return true;
}

void DirFunction::CountEntries() {
  count = 0;
  currentIndex = 0;
  m_dirFile.rewind();
  if (InSubDir == 1) count++;
  File file;
  while (file.openNext(&m_dirFile)) {
    if (!file.isHidden()) count++;
    file.close();
  }
  m_dirFile.rewind();
}

int DirFunction::Iterate() {
  currentFileName[0] = '\0';

  if (InSubDir == 1 && currentIndex == 0) {
    strcpy(currentFileName, "..");
    IsDirectory = 1;
    currentIndex++;
    return 1;
  }

  if (currentIndex >= count) {
    IsFinished = 1;
    return 0;
  }

  File file;
  while (file.openNext(&m_dirFile)) {
    if (file.isHidden()) {
      file.close();
      continue;
    }

    CaptureFileNamePreview(file, currentFileName, sizeof(currentFileName));
    IsDirectory = file.isDir() ? 1 : 0;
    currentDirIdx = file.dirIndex();
    file.close();
    currentIndex++;
    return 1;
  }

  IsFinished = 1;
  return 0;
}

unsigned int DirFunction::GetCount() {
  return count;
}

// Open a directory entry by FAT dir-entry index and capture its full LFN name.
// Used by HandleReadDirectory pass 2 so full names are delivered without a
// second forward scan.  After open(dirFile, index) SdFat scans backward for
// the LFN chain, so printName() returns the complete long filename.
bool DirFunction::GetEntryByDirIdx(uint16_t idx, char* outName, size_t outSize, uint8_t* outType) {
  File f;
  if (!f.open(&m_dirFile, idx, O_RDONLY)) return false;
  CaptureFileNamePreview(f, outName, outSize);
  if (outType) *outType = DetectEntryType(f);
  f.close();
  return true;
}

bool DirFunction::ReadSortName(uint16_t idx, char* outName, uint8_t* outIsDir) {
  // SdFat's indexed open moves the parent cursor, including across LFN records.
  const uint32_t resume = m_dirFile.curPosition();
  File f;
  if (!f.open(&m_dirFile, idx, O_RDONLY)) return false;
  CaptureFileNamePreview(f, outName, sizeof(currentFileName));
  if (outIsDir) *outIsDir = f.isDir();
  f.close();
  return m_dirFile.seekSet(resume);
}

bool DirFunction::OpenFileByDirIdx(uint16_t idx, File& outFile) {
  if (!m_dirFile.isOpen() && !ResyncDirFromCwd()) return false;
  if (outFile.isOpen()) outFile.close();
  if (!outFile.open(&m_dirFile, idx, O_RDONLY)) return false;
  if (outFile.isDir()) {
    outFile.close();
    return false;
  }
  return true;
}

void DirFunction::Rewind() {
  m_dirFile.rewind();
  currentIndex = 0;
  IsDirectory = 0;
  IsFinished = 0;
}

bool DirFunction::ChangeDirectoryBasename(const char* basename, char* scratch) {
  if (!basename || basename[0] == '\0') {
    return false;
  }

  // Special case: ".." means go back
  if (strcmp(basename, "..") == 0) {
    return GoBack(scratch);
  }

  // Validate basename doesn't contain path separators
  if (strchr(basename, '/') != NULL) {
    return false;
  }

  // Use existing ChangeDirectory method
  return ChangeDirectory(basename);
}

const char* DirFunction::GetCurrentPath() const {
  return currentPath;
}

// Navigate from root to an absolute path, segment by segment.
// MODIFIES absPath in place (null-overwrites slashes); no internal copy.
// Saves 64 bytes of stack — critical because GoBack's chain (GoBack →
// NavigateToPath → ChangeDirectory → SdFat openCwd) approaches the
// ATmega328's ~470-byte free SRAM budget and was overflowing into .bss.
// Returns true on success, false if any segment fails (leaves at root).
bool DirFunction::NavigateToPath(char* absPath) {
  if (!absPath || absPath[0] != '/' || absPath[1] == '\0') {
    ToRoot();
    return true;
  }

  ToRoot();

  char* p = absPath + 1;  // skip leading '/'
  while (*p) {
    char* slash = strchr(p, '/');
    if (slash) *slash = '\0';
    bool ok = ChangeDirectory(p);
    if (slash) *slash = '/';
    if (!ok) {
      LOGE(DIR, "NavigateToPath: seg fail");
      ToRoot();
      return false;
    }
    if (!slash) break;
    p = slash + 1;
  }
  return true;
}

void DirFunction::ForceReset() {
  LOGI(DIR, "ForceReset");
  ToRoot();
}

void DirFunction::CloseDirHandle() {
  if (m_dirFile.isOpen()) {
    m_dirFile.close();
  }
}

bool DirFunction::FindFileSFN(const char* prefix, uint8_t len,
                              char* outSFN, size_t outSize, bool includeHidden) {
  return FindEntrySFN(prefix, len, outSFN, outSize, false, includeHidden);
}

bool DirFunction::FindDirSFN(const char* prefix, uint8_t len,
                             char* outSFN, size_t outSize) {
  return FindEntrySFN(prefix, len, outSFN, outSize, true);
}

bool DirFunction::FindEntrySFN(const char* prefix, uint8_t len,
                               char* outSFN, size_t outSize, bool wantDir, bool includeHidden) {
  char lfnBuf[65];  // one byte beyond the 63-byte path limit to reject longer matches
  if (!len || len > 63) return false;
  m_dirFile.rewind();
  File f;
  while (f.openNext(&m_dirFile)) {
    if ((!includeHidden && f.isHidden()) || (bool)f.isDir() != wantDir) { f.close(); continue; }
    CaptureFileNamePreview(f, lfnBuf, sizeof(lfnBuf));
    size_t n = strlen(lfnBuf);
    if (n == len && PrefixMatchesCaseInsensitive(lfnBuf, prefix, len)) {
      f.getSFN(outSFN, outSize);
      f.close();
      return true;
    }
    f.close();
  }
  return false;
}
