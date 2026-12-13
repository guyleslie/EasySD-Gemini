// Host-side tests for the directory display-order and pagination logic.
//
// Run with:  python Tools/build.py test
//
// Why this exists: HandleReadDirectory() serves the menu one page of 21 entries
// at a time by collecting the N smallest entries strictly greater than a
// watermark. On hardware that path needs an SD card, a C64 and a human pressing
// keys, which is why five revert/restore commits went through it without ever
// pinning down what was wrong. The primitives are pure functions, so they can
// be driven here in a second.
//
// The page loop below mirrors the firmware pass 1 + pass 2 in
// Arduino/EasySD/CartApi.cpp (HandleReadDirectory). If that loop changes, this
// model must change with it.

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

// ---------------------------------------------------------------- the model

struct Entry {
  std::string name;
  bool isDir;
};

// Match the firmware's 31-byte previews and FAT-index tie break.
static std::vector<std::string> collectPage(const std::vector<Entry>& dir,
                                            std::string& wmName,
                                            uint8_t& wmIsDir, uint16_t& wmIdx,
                                            uint8_t cap) {
  std::vector<DirSortSlot> slots(cap);
  uint8_t numSlots = 0;

  for (uint16_t i = 0; i < dir.size(); ++i) {
    const std::string name = dir[i].name.substr(0, 31);
    const uint8_t isDir = dir[i].isDir ? 1 : 0;
    if (name == "..") continue;
    if (compareIndexed(isDir, name.c_str(), i, wmIsDir, wmName.c_str(), wmIdx) <= 0) continue;
    const bool ok = sortSlotInsert(slots.data(), numSlots, cap, name.c_str(), i, isDir,
        [&](uint16_t idx, char* out) {
          std::strcpy(out, dir.at(idx).name.substr(0, 31).c_str());
          return true;
        });
    if (!ok) { expect(false, "unexpected sort failure"); return {}; }
  }
  std::vector<std::string> sent;
  for (uint8_t i = 0; i < numSlots; ++i) {
    const Entry& e = dir[slots[i].dirIdx];
    sent.push_back(e.name);
    wmName = e.name.substr(0, 31);
    wmIdx = slots[i].dirIdx;
    wmIsDir = e.isDir ? 1 : 0;
  }
  return sent;
}

// Page through the whole directory the way the menu does.
static std::vector<std::string> pageThrough(const std::vector<Entry>& dir, uint8_t pageSize) {
  std::vector<std::string> all;
  std::string wmName;
  uint8_t wmIsDir = 1;   // firmware starts with an empty name and isDir = 1
  uint16_t wmIdx = 0;
  while (all.size() <= dir.size()) {
    std::vector<std::string> page = collectPage(dir, wmName, wmIsDir, wmIdx, pageSize);
    if (page.empty()) break;
    all.insert(all.end(), page.begin(), page.end());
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

int main() {
  std::printf("dirsort tests\n\n");
  test_compare_order();
  test_single_page();
  test_pagination_invariant();
  test_page_size_one();
  test_b1_truncated_key_collision();
  test_mixed_prefixes();
  std::printf("\n%d checks, %d failures\n", g_checks, g_failures);
  return g_failures == 0 ? 0 : 1;
}
