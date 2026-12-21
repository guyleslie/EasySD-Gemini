// Host-side tests for the directory display-order and pagination logic.
//
// Run with:  python Tools/build.py test
//
// Why this exists: HandleReadDirectory() serves the menu one page of 21 entries
// at a time by collecting the N smallest entries strictly greater than a
// watermark. On hardware that path needs an SD card, a C64 and a human pressing
// keys, which is why five revert/restore commits went through it without ever
// pinning down what was wrong. The page collection (collectDirPage) is a
// template over the directory it reads, so the firmware's own loop runs here in
// a second, on a directory in RAM.

#include "../Arduino/EasySD/DirSort.h"

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <random>
#include <string>
#include <vector>

// ---------------------------------------------------------------- framework

static int g_failures = 0;
static int g_checks = 0;
static void expect(bool cond, const char* what) {
  ++g_checks;
  if (!cond) {
    ++g_failures;
    std::printf("  FAIL  %s\n", what);
  }
}

static void printList(const char* label, const std::vector<std::string>& v) {
  std::printf("        %s", label);
  for (const auto& s : v) std::printf(" [%s]", s.c_str());
  std::printf("\n");
}

static void expectEq(const std::vector<std::string>& got,
                     const std::vector<std::string>& want,
                     const char* what) {
  ++g_checks;
  if (got == want) return;
  ++g_failures;
  std::printf("  FAIL  %s\n", what);
  printList("want:", want);
  printList("got: ", got);
}

// ------------------------------------------------------------ the directory

struct Entry {
  std::string name;
  bool isDir;
};

// The part of DirFunction that collectDirPage() uses, with its behaviour: ".."
// comes first in a subdirectory and is counted, names are cut to 31 bytes, and
// the FAT indices have gaps, as long names take several directory entries.
struct RamDir {
  const std::vector<Entry>& entries;
  uint8_t InSubDir;
  size_t next = 0;
  int readsLeft = -1;  // ReadSortName() fails once this is 0; -1: never

  char currentFileName[32];
  uint16_t currentDirIdx = 0;
  uint8_t IsDirectory = 0;

  RamDir(const std::vector<Entry>& list, bool sub) : entries(list), InSubDir(sub) {}

  static uint16_t fatIndex(size_t i) { return (uint16_t)(3 * i + 2); }
  static size_t position(uint16_t idx) { return (idx - 2) / 3; }
  uint16_t count() const { return (uint16_t)(entries.size() + InSubDir); }

  void show(const std::string& name, bool isDir) {
    std::strcpy(currentFileName, name.substr(0, 31).c_str());
    IsDirectory = isDir;
  }
  void Rewind() { next = 0; }
  int Iterate() {
    if (next >= count()) return 0;
    const size_t i = next++;
    if (InSubDir && i == 0) { show("..", true); return 1; }
    const Entry& e = entries[i - InSubDir];
    show(e.name, e.isDir);
    currentDirIdx = fatIndex(i - InSubDir);
    return 1;
  }
  bool ReadSortName(uint16_t idx, char* out, uint8_t* isDir = nullptr) {
    if (readsLeft == 0) return false;
    if (readsLeft > 0) --readsLeft;
    const Entry& e = entries.at(position(idx));
    std::strcpy(out, e.name.substr(0, 31).c_str());
    if (isDir) *isDir = e.isDir;
    return true;
  }
};

// One page as the menu gets it, without the ".." row.
static bool readPage(RamDir& dir, PageBoundaries& boundaries, uint8_t page, uint8_t rows,
                     std::vector<std::string>& names) {
  names.clear();
  const uint8_t items = pageItemCount(dir.count(), rows, page);
  if (!items) return true;
  const uint8_t target = items - (dir.InSubDir && page == 0);
  std::vector<DirSortSlot> slots(rows);
  if (!collectDirPage(dir, slots.data(), boundaries, page, rows, target)) return false;
  for (uint8_t i = 0; i < target; ++i) {
    names.push_back(dir.entries.at(RamDir::position(slots[i].dirIdx)).name);
  }
  return true;
}

// Page through the whole directory the way the menu does.
static std::vector<std::string> pageThrough(const std::vector<Entry>& entries, uint8_t rows,
                                            bool sub = false) {
  RamDir dir(entries, sub);
  PageBoundaries boundaries;
  boundaries.clear();
  std::vector<std::string> all, names;
  for (unsigned page = 0; page * rows < dir.count(); ++page) {
    if (!readPage(dir, boundaries, (uint8_t)page, rows, names)) {
      expect(false, "unexpected scan failure");
      break;
    }
    all.insert(all.end(), names.begin(), names.end());
  }
  return all;
}

// What the display order should be, independent of on-disk order.
static std::vector<std::string> expectedOrder(const std::vector<Entry>& dir) {
  std::vector<const Entry*> ptrs;
  for (const auto& e : dir) ptrs.push_back(&e);
  for (size_t i = 0; i < ptrs.size(); ++i) {
    for (size_t j = i + 1; j < ptrs.size(); ++j) {
      if (cmpDirEntry(ptrs[j]->isDir, ptrs[j]->name.c_str(),
                      ptrs[i]->isDir, ptrs[i]->name.c_str()) < 0) {
        std::swap(ptrs[i], ptrs[j]);
      }
    }
  }
  std::vector<std::string> out;
  for (const auto* e : ptrs) out.push_back(e->name);
  return out;
}

// ----------------------------------------------------------------- the tests

static void test_compare_order() {
  std::printf("compare order\n");
  expect(cmpDirEntry(1, "ZZZ", 0, "AAA") < 0, "directories sort before files");
  expect(cmpDirEntry(0, "aaa.prg", 0, "AAA.PRG") == 0, "comparison is case-insensitive");
  expect(cmpDirEntry(0, "A.PRG", 0, "B.PRG") < 0, "files sort alphabetically");
  expect(cmpDirEntry(1, "GAMES", 1, "DEMOS") > 0, "directories sort among themselves");
}

static void test_single_page() {
  std::printf("single page holds everything\n");
  std::vector<Entry> dir = {
    {"ZORK.PRG", false}, {"GAMES", true}, {"elite.koa", false},
    {"DEMOS", true}, {"Bubble.prg", false},
  };
  expectEq(pageThrough(dir, 21), expectedOrder(dir), "one page, sorted");
}

static void test_pagination_invariant() {
  std::printf("pagination over many pages\n");
  std::vector<Entry> dir;
  char buf[32];
  for (int i = 0; i < 17; ++i) {          // directories, deliberately unsorted
    std::snprintf(buf, sizeof buf, "DIR%02d", (i * 7) % 17);
    dir.push_back({buf, true});
  }
  for (int i = 0; i < 48; ++i) {          // files, deliberately unsorted
    std::snprintf(buf, sizeof buf, "GAME%02d.PRG", (i * 11) % 48);
    dir.push_back({buf, false});
  }
  const std::vector<std::string> got = pageThrough(dir, 21);
  expect(got.size() == dir.size(), "every entry is served exactly once across pages");
  expectEq(got, expectedOrder(dir), "page boundaries do not disturb the order");
}

static void test_page_size_one() {
  std::printf("degenerate page size\n");
  std::vector<Entry> dir = {{"C.PRG", false}, {"A.PRG", false}, {"B.PRG", false}};
  expectEq(pageThrough(dir, 1), expectedOrder(dir), "one entry per page still covers all");
}

// Both disk orders must keep every entry when the first 15 bytes match.
static void test_b1_truncated_key_collision() {
  std::printf("B1 - 15-character key collision at a page boundary\n");

  const char* kIntro = "MEGAGAME PART 01 - INTRO.PRG";
  const char* kMusic = "MEGAGAME PART 01 - MUSIC.PRG";

  // Case 1: on disk MUSIC comes first (FAT returns creation order, not sorted).
  std::vector<Entry> unlucky = {
    {"AAA.PRG", false}, {kMusic, false}, {kIntro, false}, {"ZZZ.PRG", false},
  };
  const std::vector<std::string> gotUnlucky = pageThrough(unlucky, 2);
  const std::vector<std::string> wantUnlucky = expectedOrder(unlucky);

  // Case 2: same directory, same page size, only the on-disk order differs.
  std::vector<Entry> lucky = {
    {"AAA.PRG", false}, {kIntro, false}, {kMusic, false}, {"ZZZ.PRG", false},
  };
  const std::vector<std::string> gotLucky = pageThrough(lucky, 2);
  const std::vector<std::string> wantLucky = expectedOrder(lucky);

  expectEq(gotUnlucky, wantUnlucky, "B1: reverse on-disk order");
  expectEq(gotLucky, wantLucky, "B1: forward on-disk order");

  const std::string common(31, 'X');
  const std::vector<Entry> identical = {
    {common + "B.PRG", false}, {common + "A.PRG", false}, {"Z.PRG", false},
  };
  expectEq(pageThrough(identical, 1), {common + "B.PRG", common + "A.PRG", "Z.PRG"},
           "identical 31-byte previews use FAT order");
  DirSortSlot slot;
  uint8_t count = 0;
  auto fail = [](uint16_t, char*) { return false; };
  expect(!sortSlotInsert(&slot, count, 0, kIntro, 1, 0, fail), "reject zero capacity");
  expect(sortSlotInsert(&slot, count, 1, kIntro, 1, 0, fail), "first insert needs no lookup");
  expect(!sortSlotInsert(&slot, count, 1, kMusic, 2, 0, fail), "propagate failed collision lookup");
}

static void test_mixed_prefixes() {
  std::printf("mixed prefix ties at every supported page size\n");
  std::mt19937 rng(64);
  std::vector<Entry> dir;
  for (int i = 0; i < 80; ++i) {
    char name[32];
    std::snprintf(name, sizeof name, "%s %03d", i % 2 ? "A COMMON PREFIX" : "a common prefix", i);
    dir.push_back({name, i % 7 == 0});
  }
  dir.push_back({"A COMMON PREFIX", false});
  const auto expected = expectedOrder(dir);
  for (uint8_t size = 1; size <= 21; ++size) {
    std::shuffle(dir.begin(), dir.end(), rng);
    expectEq(pageThrough(dir, size), expected, "mixed prefixes, files and directories");
  }
}

static std::vector<Entry> numbered(int count) {
  std::vector<Entry> dir;
  char name[32];
  for (int i = 0; i < count; ++i) {
    std::snprintf(name, sizeof name, "ENTRY %03d", i);
    dir.push_back({name, i % 9 == 0});
  }
  std::shuffle(dir.begin(), dir.end(), std::mt19937(7));
  return dir;
}

static void test_page_item_count() {
  std::printf("items on a page\n");
  expect(pageItemCount(0, 21, 0) == 0, "empty directory");
  expect(pageItemCount(21, 21, 0) == 21, "one full page");
  expect(pageItemCount(21, 21, 1) == 0, "nothing after a full last page");
  expect(pageItemCount(22, 21, 1) == 1, "one entry on the last page");
  expect(pageItemCount(22, 21, 255) == 0, "stale page number");
}

static void test_subdirectory() {
  std::printf("the .. row of a subdirectory\n");
  const auto dir = numbered(50);
  for (uint8_t rows = 1; rows <= 21; ++rows) {
    expectEq(pageThrough(dir, rows, true), expectedOrder(dir), "nothing lost next to ..");
  }
  expectEq(pageThrough({}, 21, true), {}, "a subdirectory with only ..");
}

// Any page in any order: the 16 boundaries kept may be missing or overwritten.
static void test_random_access() {
  std::printf("pages in random order\n");
  const auto entries = numbered(200);
  const auto sorted = expectedOrder(entries);
  std::mt19937 rng(11);
  for (int sub = 0; sub <= 1; ++sub) {
    const uint8_t rows = 5;
    RamDir dir(entries, sub);
    PageBoundaries boundaries;
    boundaries.clear();
    const unsigned pages = (dir.count() + rows - 1) / rows;
    for (int i = 0; i < 200; ++i) {
      if (i % 20 == 0) boundaries.clear();  // a new menu opens on a later page
      const uint8_t page = (uint8_t)(rng() % pages);
      const size_t from = page ? page * rows - sub : 0;
      const size_t to = std::min<size_t>((page + 1) * rows - sub, sorted.size());
      std::vector<std::string> names;
      expect(readPage(dir, boundaries, page, rows, names), "random page is read");
      expectEq(names, {sorted.begin() + from, sorted.begin() + to}, "random page");
    }
  }
}

static void test_scan_failures() {
  std::printf("failed scans\n");
  const auto entries = numbered(30);
  std::vector<DirSortSlot> slots(10);
  PageBoundaries boundaries;
  boundaries.clear();
  RamDir dir(entries, false);
  dir.readsLeft = 0;
  expect(!collectDirPage(dir, slots.data(), boundaries, 1, 10, 10), "boundary name unreadable");
  dir.readsLeft = -1;
  boundaries.clear();
  expect(!collectDirPage(dir, slots.data(), boundaries, 3, 10, 1), "fewer entries than counted");
}

int main() {
  std::printf("dirsort tests\n\n");
  test_compare_order();
  test_single_page();
  test_pagination_invariant();
  test_page_size_one();
  test_b1_truncated_key_collision();
  test_mixed_prefixes();
  test_page_item_count();
  test_subdirectory();
  test_random_access();
  test_scan_failures();
  std::printf("\n%d checks, %d failures\n", g_checks, g_failures);
  return g_failures == 0 ? 0 : 1;
}
