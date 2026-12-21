#ifndef _DIRSORT_H
#define _DIRSORT_H

// Shared by the AVR firmware and the host-side pagination tests.
#include <stdint.h>
#include <string.h>
#ifdef ARDUINO
  #include "EasySDLog.h"
#else
  #define LOGIV(cat, fmt, ...) ((void)0)
#endif

static const uint16_t INVALID_DIR_IDX = 0xFFFF;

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

// The FAT index of the last entry before a page, for the last 16 pages found.
// Each nonzero page tag names the page its boundary comes right before.
struct PageBoundaries {
  struct Boundary { uint16_t idx; uint8_t page; };
  Boundary slots[16];

  Boundary& at(uint8_t page) { return slots[page % 16]; }
  void clear() { memset(slots, 0, sizeof(slots)); }
};

// How many of a directory's `count` entries, ".." included, are on `page`:
// none past the end, where the C64 may still ask with an old page number.
static uint8_t pageItemCount(uint16_t count, uint8_t capacity, uint8_t page) {
  const uint16_t before = (uint16_t)capacity * page;
  if (before >= count) return 0;
  return count - before < capacity ? count - before : capacity;
}

// Collects the `target` entries of `page` in display order, ".." not counted:
// it only takes up a row of page 0. Each scan keeps the smallest entries
// after the last one of the page before. Replays only missing boundaries,
// using the same ordering for every scan. False: a read failed, or the
// directory does not hold what its count says. `Dir` is DirFunction, or the
// tests' directory in RAM.
template<typename Dir>
static bool collectDirPage(Dir& dir, DirSortSlot* slots, PageBoundaries& boundaries,
                           uint8_t page, uint8_t capacity, uint8_t target) {
  uint8_t first = page;
  while (first && boundaries.at(first).page != first) --first;
  uint16_t after = first ? boundaries.at(first).idx : INVALID_DIR_IDX;
  // base < page: the boundary cache missed and pages base..page-1 are replayed.
  LOGIV(DIR, "RD base pg=%u wm=%u", first, after);
  for (uint8_t p = first; ; ++p) {
    char name[32];
    uint8_t isDir = 0;
    if (after != INVALID_DIR_IDX && !dir.ReadSortName(after, name, &isDir)) return false;
    if (p == page && after != INVALID_DIR_IDX) LOGIV(DIR, "RD wm %s", name);
    const uint8_t limit = p == page ? target : capacity - (p == 0 && dir.InSubDir);
    uint8_t count = 0;
    dir.Rewind();
    while (limit && dir.Iterate()) {
      const char* candidate = dir.currentFileName;
      if (!strcmp(candidate, "..")) continue;
      if (after != INVALID_DIR_IDX &&
          compareIndexed(dir.IsDirectory, candidate, dir.currentDirIdx,
                         isDir, name, after) <= 0) continue;
      if (!sortSlotInsert(slots, count, limit, candidate, dir.currentDirIdx,
                          dir.IsDirectory, [&dir](uint16_t idx, char* out) {
                            return dir.ReadSortName(idx, out);
                          })) return false;
    }
    if (count != limit) return false;
    if (count) after = slots[count - 1].dirIdx;
    if (p != 255) boundaries.at(p + 1) = {after, (uint8_t)(p + 1)};
    if (p == page) return true;
  }
}

#endif  // _DIRSORT_H
