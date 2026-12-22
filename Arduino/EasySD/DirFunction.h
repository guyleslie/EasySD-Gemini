#ifndef _DIR_FUNCTION_H
#define _DIR_FUNCTION_H

#include <SdFat.h>

#define ENTRY_TYPE_FILE 0x00
#define ENTRY_TYPE_PRG  0x01
#define ENTRY_TYPE_CRT  0x02
#define ENTRY_TYPE_DIR  0x04
// 0x08 was .KOA: Koala pictures are PRGs now (IsKoalaPrg in CartApi.cpp).
#define ENTRY_TYPE_WAV  0x09
#define ENTRY_TYPE_CVD  0x0A
#define ENTRY_TYPE_SID  0x0B

// ENTRY_TYPE_* by the extension of a file name, in any case.
uint8_t EntryTypeFromName(const char* name);

class DirFunction {

  protected:
    File m_dirFile;
    bool ResyncDirFromCwd();
    void CountEntries();
    bool FindEntrySFN(const char* prefix, uint8_t len, char* outSFN, size_t outSize, bool wantDir, bool includeHidden = false);

  public:
    char currentPath[64];
    uint8_t pathDepth;

    unsigned int count;
    unsigned int currentIndex;

    // Enter currentPath again from the root: proves it still exists and
    // recounts it. Falls back to the root.
    bool Reopen(char* scratch);  // 64 bytes, also for GoBack and ChangeDirectoryBasename
    void ToRoot();
    bool GoBack(char* scratch);
    void Rewind();
    bool ChangeDirectory(const char* directory);
    unsigned int GetCount();
    int Iterate();

    bool ChangeDirectoryBasename(const char* basename, char* scratch);
    // Walks segment-by-segment from root. May modify absPath in place
    // (null-overwrites slashes during iteration); caller's buffer must be
    // mutable.  No internal copy — saves 64 bytes of stack per call.
    bool NavigateToPath(char* absPath);
    void CloseDirHandle();

    // Resolve a (possibly LFN) basename to its 8.3 short filename (SFN).
    // SdFat 2.x sd.open()/sd.chdir() can fail for LFN names with spaces or
    // lowercase even when the entry exists; the SFN form (e.g. PICBRA~1.PRG,
    // KOALAP~1) opens reliably for the same on-disk entry. Iterates CWD via
    // openNext (which reads LFN entries correctly), matches the entire LFN ignoring
    // ASCII case, then writes the SFN into outSFN.
    // SFN max is 12 chars + NUL — outSize 16 is plenty.
    bool FindFileSFN(const char* prefix, uint8_t len, char* outSFN, size_t outSize, bool includeHidden = false);
    bool FindDirSFN(const char* prefix, uint8_t len, char* outSFN, size_t outSize);

    // Open a directory entry by its FAT directory-entry index and retrieve its
    // full LFN name.  Used by HandleReadDirectory's O(N) two-pass sort.
    bool GetEntryByDirIdx(uint16_t idx, char* outName, size_t outSize, uint8_t* outType);
    bool ReadSortName(uint16_t idx, char* outName, uint8_t* outIsDir = nullptr);
    bool OpenFileByDirIdx(uint16_t idx, File& outFile);

    // Preview buffer used for menu listing transport to the C64.
    // It intentionally stores only the leading part of a filename.
    char currentFileName[32];
    uint16_t currentDirIdx; // FAT dir-entry index of the last Iterate() result
    uint8_t IsDirectory;
    uint8_t InSubDir;
};

#endif  // _DIR_FUNCTION_H
