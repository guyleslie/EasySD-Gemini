# Next Steps

Working plan, last updated 2026-12-13. Companion documents: `docs/DEBUG_TOOLING.md`
(hardware debug wiring and logic-analyzer plans), `CLAUDE.md` (rules and budgets),
`GEMINI.md` (patterns and API details).

---

## Status snapshot (measured 2026-12-13)

| | Flash | RAM |
|---|---|---|
| release | 28042 / 32768 B (85%, 4726 B free) | 1560 / 2048 B (488 B free) |
| debug | 31350 / 32768 B (95%, 1418 B free) | 1564 / 2048 B (484 B free) |

The debug image is above the Nano's 30720 B board limit and only runs when
flashed over ISP (`arduino-upload-isp`, see `ARDUINO_FLASH_MAX` in `build.py`).

`python Tools/build.py release` is green. SD bundle: `EASYSD.PRG` 11 KB plus
PRG/KOA/WAV/CVD plugins.

Real hardware: cold boot, menu, directory navigation, PRG loading and
KoalaDisplayer work. WavPlayer and CvdPlayer do not. PetsciiDisplayer was
removed from the tree in `41b6a8f` and is not coming back.

---

## 1. Validate the serial log on real hardware — BLOCKING

Owner: hardware side. Everything below depends on the log being trustworthy.

Commit `1ffc393` replaced HardwareSerial with a polled TX-only UART; step 2
(below) then put the values into the lines. Neither has run on a real C64 yet.
This is also the first real-hardware run of an image above 30720 B, the top
2 KB that used to be reserved for Optiboot.

```bash
deploy-serial-debug.bat
python Tools/build.py arduino-monitor COM4
```

Pass criteria:

- `0 [INFO][SYS] EasySD DEBUG boot rst=1` appears at power-up. `rst` is the
  AVR reset cause; 1 is power-on, and 4 (brown-out) is worth noting on the
  uEliteBoard64.
- A SEL press produces `menu from / ram=...`, `image ... B read=1` and
  `menu listening`, then readable `[INFO][DIR] RD pg=...` lines while paging.
- No garbled characters (garbling would mean the UBRR divisor is wrong).

Wire the monitor as described in `docs/DEBUG_TOOLING.md` section 1.2 — external
USB-TTL adapter on TX + GND, the Nano USB port unplugged.

---

## 2. Debug content rework (firmware) — DONE in PC tests, verify on hardware

Before: 23 call sites printed a label and expected the value from
`LOG_PRINT`/`LOG_PRINTLN`, which the debug profile compiled out
(`LOG_ENABLE_RAW=0`), so `Unknown cmd` never showed the byte and `chdir FAILED:`
never showed the name.

- **Budget.** The 800 B left after B10 was measured against the Nano board's
  30720 B cap, which reserves 2 KB for a bootloader EasySD does not have.
  `build.py` now builds against the full 32 KB. The rework cost 1430 B of the
  debug build; the release build is byte-identical.
- **2.1 Values.** `LOGIV(cat, fmt, a[, b])` / `LOGEV(...)`: a PROGMEM format
  string with `%u %d %x %s` (`%l` with `LOG_U32()`), both values passed in
  registers, one formatter shared with `LOGI`/`LOGE`. All 23 sites converted;
  the RAW macro family is gone.
- **2.2 Plugin return path.** `exit->menu file=<plugin file still open>`,
  `menu from <path dropped by ReInit> ram=<free SRAM>`, `image <bytes> B
  read=<ok>`, `menu listening`; also `invoke <name>` / `invoke pg= row=`,
  `launch <name> <bytes> B`, and `hs seen=<states> after <n> ms` for the
  plugin handshake. The old per-state `hsst=` print ran inside the loop that
  decodes the identifier bits by polling; enabled, it would have dropped bits,
  so the states are now collected and logged once after the loop.
- **2.3 Paging.** `RD pg= cnt=`, `RD items= slots=`, `RD base pg= wm=` (base
  below the requested page means the boundary cache missed and pages were
  replayed) and `RD wm <name>`.
- **2.4 SD errors.** `SD FAIL`, `SD recover FAIL` and `Menu read` carry SdFat's
  `err=` / `data=`.
- **2.5 Markers.** Millisecond timestamp on every line, AVR reset cause (MCUSR)
  in the boot line, `long SEL -> BASIC`, `C64 reset -> BASIC`.
- **2.6 TRACE pin on D0.** Nine pulse-count markers, see
  `docs/DEBUG_TOOLING.md` section 3.4. The PC harness decodes them and checks
  the boot and first-menu sequence.
- **2.7 FILE category** is on in the debug profile: `open <name>`,
  `open FAIL <name>`, `File closed`.

Still open: the acceptance run — one SEL, navigate, launch WAV, return cycle on
real hardware, with a log in which every line carries its data. The PC harness
covers boot, menu, paging and PRG/CRT launch, but not plugins.

---

## 3. Measure before fixing

Run capture set A from `docs/DEBUG_TOOLING.md` section 3.3 (plugin return path)
with the log and the analyzer together. The goal is to distinguish, with
evidence, between a menu transfer that never starts, one that starts too early
relative to reset and EXROM, and one that completes but is never launched.

---

## 4. Fix the plugin return path

Only after step 3. The working KoalaDisplayer returns through an
Arduino-driven re-invoke with `RestorePathIfProvided()` (`CartApi.cpp`),
while WavPlayer and CvdPlayer return through `COMMAND_EXIT_TO_MENU` into
`TransferMenu()`, which calls `dirFunc.ReInit()` and therefore also drops the
current directory. Unifying the two
paths on the Koala-style return is the likely fix.

---

## 5. Open hypothesis: /EXROM floats during the AVR startup window

Status: unverified, cheap to falsify. This is the first idea about the
machine-specific cold-boot symptom that lives *outside* the firmware, which is
why it is worth testing before anything else.

**Mechanism.** After power-on the ATmega328P holds every pin as an input with no
pull-up until `setup()` runs. The first thing that drives /EXROM HIGH is
`IOSetup()` (`CartInterface.cpp:227`), and the stock Arduino low fuse gives a
start-up delay of 16K CK + 65 ms. The C64 own 556 reset pulse is about 50 ms. So
the C64 can already be executing while /EXROM is still undefined, and EasySD has
no pull-up on that line — `Schematic EasySD v3.png` shows cartridge port pin 9
going straight to Nano D2, nothing else.

The one instant that matters is reset release: the KERNAL checks $8004 for
CBM80 about 20 us later. If the PLA reads the floating line as asserted then,
the C64 autostarts the EasySD ROML loader instead of BASIC. The page-select
lines (A8-A15, also undefined at that moment) make no difference, because all
256 EPROM pages carry the same loader with its CBM80 signature.

What follows was measured in the PC harness (`Tools/harness`, C64 time since
reset release). The loader prints the normal banner between 57 and 131 ms —
38911 BASIC BYTES FREE, because its ALTRANTAM hard-codes $A000 — then blanks the
display at 169 ms and waits for an NMI transfer. When the AVR finally drives
/EXROM HIGH, the code disappears from under the CPU, which crashes into whatever
RAM holds at $8000. Depending on when that happens: a banner without `READY.`
and cursor, or a black screen. Whether this bites at all depends on the host
board own EXROM pull-up strength and its reset timing — exactly the "works on
another machine" pattern this bug has always had.

**Why it was missed.** `Tools/build.py` already documents this precise failure
mode, but only for bootloaders: "Optiboot is intentionally unsupported — its
~1-2s boot window leaves /RESET and EXROM floating, which breaks the EasySD
cold-boot sequence". Optiboot was banned for it. The same window exists without
any bootloader, 20x shorter, on every single power-up — that connection was
never made. All 39 commits touching cold boot / reset / cursor stayed inside the
firmware, and the retrospective own verdict was "every firmware change was a
hypothesis without evidence".

**Falsifiable predictions, cheapest first.**

1. **The banner byte count is not a test.** An earlier version of this plan
   predicted 30719 BASIC BYTES FREE. That cannot happen: RAMTAS reaches $8000
   about 1.6 s after reset release (harness measurement), long after the AVR has
   driven /EXROM HIGH, and when /EXROM was asserted at reset release the ROML
   loader prints 38911 itself. A 38911 banner with no `READY.` and no cursor is
   the expected signature of this hypothesis, not a refutation.
2. **10k from Nano D2 to Nano 5V.** One resistor between two header pins on the
   existing board, no PCB change, fully reversible. It defines /EXROM HIGH from
   the microsecond power arrives, independent of the AVR. If cold boot becomes
   reliable on the problem machine, the hypothesis is confirmed.
3. **Capture set D** in `docs/DEBUG_TOOLING.md` section 3.3, armed before
   power-on: watch /EXROM during the first 100 ms and compare its rise against
   the /RESET release and the start of PHI2.

**If confirmed, the fix is passive**: a pull-up on /EXROM on the next PCB
revision. /NMI and /RESET deserve the same treatment — both are released with
nothing but the AVR weak internal pull-up, and only after those 65 ms. No
firmware change can substitute for this, because the whole window exists before
any firmware is running. The same floating window also lasts for *seconds*
during ISP programming, while the programmer holds the AVR in reset.

**Secondary, only after measurement.** `arduino_upload_isp` writes only hfuse
(`0xDB`, BOOTRST) and never touches lfuse, so the stock 16K CK + 65 ms start-up
is in force. The SUT bits offer shorter options. That narrows the window but
never closes it, so it ranks below the resistor. Read the exact bit pattern from
the datasheet before programming anything.

**Note on PHI2.** PHI2 gating cannot address this. Cold boot is the mirror image
of the USB back-power case: there the AVR is alive while the C64 is dead and
firmware can decide, here the C64 is alive while the AVR is not yet running at
all. PHI2 remains useful here only as *instrumentation* — logging whether PHI2
was already toggling when the AVR woke up, and pulsing the TRACE pin at
`IOSetup()` entry so the analyzer shows the AVR wake-up against the C64
timeline. Also note `WaitForStablePhi2()` (`CartInterface.cpp:272`) and
`syncBusChangeToPhi2Low()` (`CartInterface.cpp:29`) are deliberate stubs today —
a `return true` and a 1 us delay — neutered during the IRQHack64-style revert.

---

## 6. Open lead: memory-status footer truncation = byte loss on the 256-byte page transfer

Reported symptom: the footer line sometimes renders only half, a quarter, or a
few characters.

**What the footer contains** (`EasySDMenu.s:305`, `HandleGetMemoryStatus()` in `CartApi.cpp`):
`   MCU SRAM:<n>B C64 STK:<m>B FREE`, where MCU SRAM is the AVR free SRAM
(`SP - __bss_end`, `FreeAvrSram()`) and C64 STK is the 6502 stack headroom from
`TSX` (SP+1 bytes, range 0-256). Both are live measurements. Free BASIC RAM is
not displayed at all, and would not be meaningful while the menu PRG is running
in place of BASIC.

**Why it truncates at varying lengths.** The menu prints until the first $00.
The Arduino zeroes the 256-byte buffer and writes only ~30 characters, so
everything past the text is already zero. A single byte lost or corrupted to $00
during the NMI page transfer cuts the printed line exactly there — the
truncation length is simply where the first bad byte landed. That is the
signature of random byte loss, not of a formatting bug.

**This path is already known to be marginal.** The comment above `CopyProgmemText()` in `CartApi.cpp` records that
interleaving `pgm_read_byte` and arithmetic with `TransmitByteFast` "produced
intermittent byte loss on the C64", which is why `fc4b6a8` moved to building the
response in RAM and blasting a deterministic 256-byte burst. The menu disables
the display around the receive because "NMI page receive is only stable with
display off" — VIC badlines steal the cycles.

**Why it matters beyond cosmetics.** This footer is the only place in the UI that
exercises a full 256-byte NMI page transfer, the same path WAV and CVD streaming
use. A machine that truncates the footer has a transfer margin problem that
would equally corrupt streamed audio and video. Treat it as a lead on the
WAV/CVD failures, not as a separate cosmetic issue.

**Proposed step: make the footer self-verifying.** The Arduino already sends 256
deterministic bytes; put a known sentinel or checksum in the tail, have the menu
verify it and surface a mismatch. That converts "sometimes the line is short"
into a measurable error rate, per machine, with the display on and off, before
and after cleaning the edge connector. Capture set C in
`docs/DEBUG_TOOLING.md` measures the same thing at the wire level.

**Re-test first.** Until `1ffc393` every protocol response was preceded by
`Serial.flush()`, which could stall the AVR for milliseconds right before the
burst. That perturbation is gone (polled TX, bounded wait), so a debug build is
now a fairer place to observe the symptom.

---

## Backlog, ranked (from the 2026-09-26 audit)

- **B1 — Directory sort key truncation. Fixed in PC tests.** Equal 15-byte
  prefixes trigger an indexed read of the 31-byte preview. Equal previews
  use FAT order. Verify on a physical card with long filenames.
- **B2 — Page rebuild cost.** The firmware caches 16 page boundaries by
  FAT index and replays from the nearest available earlier boundary on a miss.
  Repeated backward paging and launching row 21 are covered by the PC harness.
  Measure cache misses in large directories on real hardware.
- **B3 — Menu length.** `OpenMenuFromSdRoot()` now requires the file size to
  match the end address in the menu signature, so a menu is always below
  $10000 and the transfer counts in 16 bits.
- **B10 — Error messages on the C64. Done in PC tests, verify on hardware.**
  - A short SEL that cannot start the menu sends `BootError.s`, which the
    firmware embeds, instead of `EASYSD.PRG`. The screen shows the cause, then
    "SEL: TRY AGAIN / HOLD SEL: BASIC" and `ERROR nn  SD cc/dd` (SdFat error
    code/data).
  - The causes are:
    - no card;
    - a card without a FAT16/FAT32 volume;
    - no `EASYSD.PRG`;
    - an `EASYSD.PRG` from another release, or a truncated copy;
    - an SD read error while the menu is being sent.
  - The release check uses the signature at $0811 ("EASYSD", then
    `EASYSD_API_VERSION` from `EasySD.inc`, then the end address). `build.py`
    exports the file offsets to `FlashLib.h`, so the firmware never hard-codes
    them.
  - A refused launch no longer leaves the menu frozen on a black screen: the
    menu redraws itself, keeps the cursor on the entry and prints the reason
    on the status line. New codes cover a missing plugin, a damaged plugin and
    a CRT the RAM launcher cannot run (anything but one 8 KB ROML or Ultimax
    CHIP). All three plugin types report `PLUGIN MISSING: <EXT>PLUGIN.PRG`
    from the firmware's own check; the menu's extra open/close round trip for
    WAV/CVD is gone.
  - Firmware bugs found on the way:
    - an error code was held on the page lines for about 5 µs, so the C64
      could miss it and hang;
    - after a refused KOA, the next launch by index failed because the
      directory handle stayed closed;
    - a missing `/PLUGINS` left the CWD at root.
  - Cost: +1086 B release, +1194 B debug. The error screen image alone is
    722 B, up from the 245 B warning it replaced.
  - Still open: with no card at all, SdFat's three init attempts take about
    7 s before the error screen appears. On hardware, measure whether one
    attempt on SEL is enough.
- **B4 — Regression safety net. STARTED.** `python Tools/build.py test` compiles
  and runs `Tests/*_test.cpp` on the host with any g++ on PATH. `DirSort.h` holds
  the extracted display-order primitives, included by both `CartApi.cpp` and the
  tests; the release firmware was verified byte-identical after the extraction.
  Worth extending next: `DirFunction` path handling (the `GoBack` / `ChangeDirectory`
  rollback rules) and the `LFN -> SFN` fallback, both of which are also pure logic
  wrapped around SdFat calls.
- **B8 — The firmware compiles with every warning suppressed.** `platform.txt`
  sets `compiler.warning_flags=-w` and the build does not override it. A one-off
  compile with `--warnings all` (nothing in the repo changed) reports, in our own
  sources only:
  - ~10 `passing 'volatile ByteQueue' as 'this' argument discards qualifiers`
    in `CartInterface.cpp`. The receive queue is written from the IO2 ISR and
    read from the main loop, and the `volatile` is deliberate; the calls compile
    only because the AVR core builds with `-fpermissive`. Fixing it properly
    means volatile-qualified `ByteQueue` methods, which is a real change to a
    timing-critical path — not a cleanup.
  - Several `-Wwrite-strings` / `const char*` to `char*` conversions
    (`HandleKoalaInvoke(char* mediaPath, ...)` and friends): const-correctness,
    mechanical but touches signatures.
  - `unused parameter 'selectedFileName'` in `LoadAndLaunchOpenedFile` is a
    false positive: it is consumed by `LOG_LOAD_LAUNCH`, which compiles to
    `((void)0)` while the LOAD category is off. If warnings are ever turned on,
    the no-op logging macros should swallow their arguments with
    `(void)sizeof(...)` so that genuinely unused parameters stay visible.
  Enabling `-Wall` in the build only makes sense once these are dealt with,
  otherwise the noise hides the next real warning.
- **B9 — `COMMAND_CREATE_DIR` has a handler nobody calls.** The Arduino
  implements `HandleCreateDirectory()` and dispatches command 13, but no C64
  source ever sends it — the menu has no "create directory" function. That is
  flash spent on an unreachable feature. Either wire it up or delete the
  handler; deciding is a product call, not a cleanup, so it was left alone.
- **B5 — Remaining doc drift.** `GEMINI.md` describes ZP `$8B-$8E` as handler
  scratch while `CLAUDE.md` calls it free, and `CartZpMap.inc:15-16` says both.
  Pick one truth. `GEMINI.md` also still carries an older plugin-status
  paragraph.
- **B6 — WavPlayer rewrite unverified.** The full rewrite in `c4e90db` has not
  been tested on hardware. Do not start it before step 4, or the symptoms mix.

---

## Future hardware work (PLAN, not scheduled)

See `docs/DEBUG_TOOLING.md` section 2: Schottky in series to the Nano 5V pin,
PHI2 presence gate in firmware (PHI2 is already wired to A4), and a debug header
for the analyzer. Also the custom sigrok decoder for the IO2 command protocol
(section 3.5).

---

## Dead features — do not propose reviving

- MultiLoad / MLBoot / ResidentLoader / EASYLOAD chain (dropped 2026-05-07)
- HWTest plugin (dropped 2026-05-07)
- PetsciiDisplayer plugin (removed in `41b6a8f`, 2026-05-13)
