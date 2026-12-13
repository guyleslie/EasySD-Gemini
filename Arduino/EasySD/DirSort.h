#ifndef _DIRSORT_H
#define _DIRSORT_H

// Shared by the AVR firmware and the host-side pagination tests.
#include <stdint.h>
#include <string.h>

// One slot in the in-place sort buffer overlaid on sharedBuf.ni.
// 19 bytes * 21 = 399 bytes <= NON_INTERRUPTED_BUFFER_SIZE (400).
struct DirSortSlot {
  char     key[16];   // first 15 chars of LFN + NUL (sort key, may be truncated)
  uint16_t dirIdx;    // FAT directory-entry index for pass-2 metadata/name lookup
  uint8_t  isDir;     // 1 = subdirectory, 0 = file
};

// Compare two directory entries in EasySD display order:
//   subdirectories before files, then alphabetically case-insensitive.
// Returns < 0 if (isDir_a, name_a) sorts before (isDir_b, name_b).
static int cmpDirEntry(uint8_t isDir_a, const char* name_a,
                       uint8_t isDir_b, const char* name_b) {
  if (isDir_a != isDir_b) return isDir_a ? -1 : 1;  // dirs sort first
  return strcasecmp(name_a, name_b);
}

// The menu transports at most 31 bytes. If two such previews are identical,
// order them by FAT index so both remain reachable across page boundaries.
static int compareIndexed(uint8_t aDir, const char* a, uint16_t aIdx,
                          uint8_t bDir, const char* b, uint16_t bIdx) {
  const int cmp = cmpDirEntry(aDir, a, bDir, b);
  return cmp ? cmp : (aIdx > bIdx) - (aIdx < bIdx);
}

// Keep the smallest cap entries. Compare prefixes in RAM, fetching an existing
// slot's 31-byte preview only on a possible truncation tie. The lookup must
// preserve the directory iterator. A failed read aborts the scan.
template<typename Lookup>
static bool sortSlotInsert(DirSortSlot* slots, uint8_t& count, uint8_t cap,
                           const char* name, uint16_t idx, uint8_t isDir,
                           Lookup lookup) {
  if (!cap) return false;
  uint8_t lo = 0, hi = count;
  while (lo < hi) {
    // When full, reject entries beyond the page with one comparison.
    const uint8_t mid = (hi == cap) ? cap - 1 : (lo + hi) / 2;
    const DirSortSlot& slot = slots[mid];
    int cmp = isDir != slot.isDir ? (isDir ? -1 : 1) : strncasecmp(name, slot.key, 15);
    if (!cmp) {
      char other[32];
      if (!lookup(slot.dirIdx, other)) return false;
      cmp = compareIndexed(isDir, name, idx, slot.isDir, other, slot.dirIdx);
    }
    if (cmp < 0) hi = mid;
    else lo = mid + 1;
  }
  if (lo == cap) return true;
  if (count < cap) ++count;
  memmove(slots + lo + 1, slots + lo, (count - lo - 1) * sizeof(DirSortSlot));
  strncpy(slots[lo].key, name, 15);
  slots[lo].key[15] = '\0';
  slots[lo].dirIdx = idx;
  slots[lo].isDir = isDir;
  return true;
}

#endif  // _DIRSORT_H
