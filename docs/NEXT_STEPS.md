# Next Steps

Working plan, last updated 2026-12-23. Companion documents: `docs/DEBUG_TOOLING.md`
(hardware debug wiring and logic-analyzer plans), `CLAUDE.md` (rules and budgets),
`GEMINI.md` (patterns and API details).

---

## Status snapshot (measured 2026-12-22)

| | Flash | RAM |
|---|---|---|
| release | 24944 / 32768 B (76%, 7824 B free) | 1452 / 2048 B (596 B free) |
| debug | 28400 / 32768 B (86%, 4368 B free) | 1462 / 2048 B (586 B free) |

Dead code went on 2026-12-21: commands no C64 program sends, unused library
routines and macros, the menu's old start-up code. Tried on the C64 on
2026-12-22, all in order. The 192-byte launcher, which now waits for the border before it turns the
display on (one garbled picture in ~1% of the starts before), is embedded in the Nano image. The EPROM code has
not changed.

WAV and CVD files are now checked while the menu is up (2026-12-21, on the C64
since 2026-12-22): a wrong format is named on the status line instead of playing as noise,
and tags around the samples are skipped. `EASYSD_API_VERSION` was 5 then.

**SID player, first version (2026-12-22, on the C64 since the same day).** `SIDPLUGIN.PRG` plays
PSID tunes with their own play routine: title, author, release, elapsed time,
song selection (`.` `,` `+` `-`), the SID found and the one the tune was made
for. `EASYSD_API_VERSION` is 6: flash the Nano and copy the SD content together.
All 34 such tunes of a mixed sample of 55 load byte-exact and are called at the
right rate on the C64 model; how they sound has to be judged on the board. Next,
in this order:

- RSID and tunes that install their own interrupt (play address 0);
- BASIC tunes, if worth it;
- song lengths: not wanted (user, 2026-12-22), nor changing the SID model during
  a tune.

**Tunes for two SIDs (2026-12-22, on the C64 with an ARM2SID since the same day).** The plugin alone changed, the
API version did not. `SecondSid.s` looks for a SID of its own at the address in
the header and, failing that, gives an ARM2SID's other channel that address until
the next power-up. The commands come from the maker's source
([sidapi.h, ARMSID_test.ino](https://github.com/nobomi/Arduino-ARMSID-configurator)),
the wiring from the quick guide. The harness models the chip after the same source.
The `SID 2` row of the screen says `plays` or `not in this C64`. A tune for three SIDs gets its first two at most.

**Loading and the SID model (2026-12-22, on the C64 since the same day).** The resident part
stores a chunk at a time instead of a byte: 40 cycles a byte instead of 68, and it
watches for the cartridge to disappear instead of waiting 466 ms. 42 KB take 2.1 s
from the start of the stream, 3.5 s before. An ARMSID is set to the tune's model
(`SidModel.s`). The resident part is 4 pages now. Of the 51620 files of HVSC 83,
48461 (94%) are playable; 2416 are RSID, 543 BASIC, 101 load below `$0800`, 99 have
no play address, and two playable ones leave no room for the player. 1000 random
ones, 200 of them for two SIDs, load exactly and play on the C64 model.

**The player's screen (2026-12-22, on the C64 since 2026-12-23).** It has the menu's frame and
colours now: the tune, what plays, the chips, and the keys on the last row. The
frame comes from the menu's own picture (`build/menu.bin`). Shown only when it says
something: the song number and the `.` `,` keys with more than one song, the `SID 2`
row for a tune with a second SID, the tune's model and video standard if the file
names them. The letters are the ROM's: the menu's set lies at `$3800`, where tunes
load. The plugin alone changed.

**Review of the player (2026-12-22, on the C64 since 2026-12-23).** An interrupt that a tune's
init turned on stayed on: a play routine with `CLI` then ran into it, and a tune at
`$E000` hung. The resident part turns CIA1's and the VIC's off after init now. The
first song's number is on the screen while the tune still loads, and a header text
ends at its first 0. `PRINT` keeps its parameters inline.

**WAV player: ARMSID setup and new selector (2026-12-22).** The mode selector has the
menu's frame and colours and starts on the ARM2SID line on every ARMSID. The screen and
chip routines both players use are in `EasySD/Plugins/Common/` (`Screen.s`,
`ArmsidSet.s`). The first version also set Digifix to 0% by software before playing.

**On the C64 the same evening:** `01 JINGLE BELLS.WAV` was noisy from the start and
nothing but noise after a few seconds, when the music gets loud, unlike before. The
playback code had not changed, only the setup in front of it. The cause is not proven;
the Digifix commands, never run on a real chip before, are the suspects and are gone. A chip
on 8580 gets no command at all now, as before. One on 6581 is still set to 8580 and back.
On the C64 on 2026-12-23: the user reports that everything works.

**The second SID was reported as not recognized (2026-12-22),** on an ARM2SID with
its other channel at `$D420` that works with other players. The OSC3 test may fail on the real
chip, and a map that was right already then counted as "nothing to change", so not
found. `SecondSid.s` now asks the chip first which channel answers at the address, as the
maker's `test_lr()` does. A tune for one SID shows `SID 2  $D420 not used by this
tune` if the other channel is there. On the C64 on 2026-12-23: works.

**RESTORE and a second review (2026-12-23, PC-tested only).** The card alone changes.

- RESTORE during a WAV hung the player: the KERNAL is off then, and `$FFFA` in the RAM
  was never set. `BLOCK_RESTORE`, SidPlayer's own until now, is shared (`Common/Restore.s`).
- RESTORE in the menu and in the WAV player's mode selector ran the ROML receive handler,
  which stored a byte behind the last page received and changed Y. The vector points at an
  RTI now after every receive (`PROT_IgnoreRestore`), and from the start in the menu and
  every plugin.
- A tune that leaves no room for the player no longer changes the ARMSID's model, which
  nothing set back. `MATCH` changes nothing if the chip's answer is not "6" or "8".
- The ARM2SID's channels are asked for before the stream starts: the longest gap between
  two chunks is 192 ms instead of 227; the firmware gives up at 300.
- Cursor right and left change the song, as they turn pages in the menu. A key counts only
  after the one before it went up.

### PC verification of API v2

The [PC harness](../Tools/harness/README.md) runs 33 scenarios on both firmware
profiles. The minimum observed gap between the AVR stack and static data
was 193 B in release and 194 B in debug. The latest
ROML byte read was 21 PAL cycles after the NMI edge. The 61 KiB PRG left at
least 22 cycles idle between handlers and the following edge. Dropping NMI
300 deliberately failed at edge 301 with 300 handler reads.

The independent AVR instruction test covers pending interrupts across the
compiler's SPH / SREG / SPL sequence. The C64 test checks ROM banking, IO2
read suppression with RDY low and the shared CIA2/cartridge NMI line.

### API v2 checks for the next board run

- Deploy matching Nano and SD builds. Keep the Windows hidden attributes on
  PLUGINS and its PRGs. Open WAV and CVD files from a nested directory.
- Check empty-root navigation, two identical 31-byte previews, the parent row,
  and a 63-byte media path. A 64-byte path must leave an error in the menu.
- Check a machine-code PRG at $8000 and the usual BASIC and cartridge cases.
- The [PC harness](../Tools/harness/README.md) now exercises fragmented FAT32,
  SD token timeouts, an interrupted command and a PRG sector error. A failed
  menu or launch transfer stops in the loader and resets to the error screen.
  Verify recovery with SEL on the board if the error is encountered.

Real hardware: cold boot, menu, directory navigation, PRG loading (again on
the INT1 firmware, 2026-12-14) and KoalaDisplayer work. WavPlayer and the
CvdPlayer play since the section 2b fixes; SID-mode WAV is noisy, the limit of
4-bit output, which the SID 8-bit mode (section 2g) is to replace. The 15 fps CvdPlayer (section 2d) and Koala pictures saved as
PRGs (section 2e) work on the C64 (2026-12-16).
PetsciiDisplayer was removed from the tree in `41b6a8f` and is not coming back.

---

## 1. Validate the serial log on real hardware — DONE (2026-12-20)

Debug build of `f555bec` (31326 B), an FT232R on TX1 + GND, 57600 baud. 224
lines in 188 s: every one readable, no `ERR` line, one boot line. `rst=5` at
power-up is power-on plus brown-out, the 5V rail rising slowly. An image above
30720 B runs.

| Step | Log |
|---|---|
| Five menu starts | `ram=390` each time |
| `airwolf-udi.prg`, `AMC_US.CRT`, then SEL | menu back in the launch folder |
| `BADAPPLE.CVD`, 52 s | `card late=0 slowest=4 ms`, menu back in `/CVD` |
| WAV from `/WAV/CHRISTMAS`, 20 s | `card late=0 slowest=4 ms`, menu back there |
| Long SEL in the menu | `long SEL -> BASIC` |

It also showed where the time goes; section 1b acts on that. `C64 stopped`
does not tell a key from the end of the file: both stop the strobes.

---

## 1b. Faster menu return and media launches — DONE, works on hardware (2026-12-20)

Both columns from the serial log on the C64:

| | Before | After |
|---|---|---|
| SEL or plugin exit to the listed menu | 3.0 s | 1.4-1.5 s |
| First SEL after power-up, with the title | 3.0 s | 3.0 s |
| Plugin name (22 characters) to the Nano | 511 ms | 157 ms |
| `/CVD/BADAPPLE.CVD` to the Nano | 352 ms | 113 ms |
| RETURN on that CVD to the stream command | 1.8 s | 1.2 s |

- **Title picture once per power-up.** The menu showed it for 75 frames on
  every start. The transfer header's last byte, always 0 until now, tells it
  whether the title has been shown (`SendMenuImage()`, `ZP_MENU_TITLE_SHOWN`
  `$72`, which BASIC's RUN and SYS leave alone). An old menu ignores the byte
  and an old firmware sends 0, so `EASYSD_API_VERSION` stays. Without the title
  the menu's first strobe comes 72 ms after the last NMI; the firmware listens
  after 6 ms.
- **Shorter pause between the bits of a file name.** `PROT_SendBit` waits
  1.85 ms between bits because the firmware decodes the handshake and the first
  command by polling. A name always comes later, when the /IO2 interrupt
  decodes, so `PROT_SendFileName` sends it with ~0.2 ms. Both pauses stay
  outside the 350-1000 us that count as a bit.

The harness fails if the first menu has no title or a later one has it. On the
board: a PRG, a CVD, a WAV from a nested folder and a CRT, the menu back after
each, a long SEL and a power cycle (the title comes back), with no error line.
Two Koala pictures followed, and a key brought the menu back in
`/KOALA PAINTER`. What a log cannot show, the user confirmed: menu, sound,
video and pictures were right, and so was every return.

---

## 2. Debug content rework (firmware) — DONE, works on hardware (2026-12-20)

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
  `menu in <path> ram=<free SRAM>`, `image <bytes> B`, `menu listening`; also `invoke <name>` / `invoke pg= row=`,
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

- **2.8 Refusals and streams (2026-12-18).** `reply error $xx` for every refused
  command and `refused <name>` for a launch by index; `Launch read err= data=`
  when the card fails during a launch; `WAV end:` / `CVD end:` with the reason,
  then `card late= slowest=`. Nothing is logged while a stream runs. 610 B of
  flash and 6 B of RAM in the debug build; the release build is byte-identical.
  Meaning of the numbers: `docs/DEBUG_TOOLING.md` section 1.3. The harness
  checks these lines with `--debug`, the CVD count against the BUSY markers the
  player read.

The acceptance run is section 1. Not seen on hardware yet: the refusal, launch
error and `Stream read err=` lines of 2.8.

---

## 2b. WAV and CVD — DONE, works on hardware (2026-12-20)

The harness now runs both plugins from the menu (`wav`, `wav-digimax`, `cvd`
scenarios): both CIAs, raster IRQ, VIC badlines, SID and DigiMax output are
modelled, and the fixture card has a `/PLUGINS` folder. It found five faults,
each of which alone stops playback:

- **Plugin handshake.** Before `IN_TRANSMISSION` the receiver decodes bits by
  polling and gave up after 2 ms without the next one, dropping the identifier
  it had already accepted. WavPlayer recovers its media path between
  `PROT_StartTalking` and its first command (2.3 ms), CvdPlayer sets up its
  screen (~135 ms). Worse, both call `PROT_StartTalking` with the screen on,
  where badlines stretch the 1.85 ms gap between bits to ~2.03 ms, so even the
  identifier bytes failed. The plugin then read `$80AB` with the cartridge
  hidden, took the RAM value as an error and fell back to `READY.` — the
  hardware symptom. Fix in `CartInterface.cpp`: a 4 ms next-bit wait, the
  identifier progress kept at a byte boundary, the stale timeout restarted at
  the third identifier.
- **WavPlayer IRQ vector.** The handler went to `$0314` while `$01=$35`, so the
  CPU took the RAM vector at `$FFFE` and jumped into whatever was there. It now
  goes to `$FFFE` itself, as CvdPlayer does.
- **IO2 stream timeout race.** The loop read `millis()` before the timestamp the
  ISR writes. An `/IO2` edge in between made the difference -1, which as an
  unsigned value is a timeout: playback ended ~70 ms in. `StreamIdle()` reads
  the timestamp first, atomically.
- **`TIMSK2 = 0x02`** at the end of both streams enabled a Timer2 interrupt that
  has no handler: `__bad_interrupt` jumps to address 0, a restart without a
  reset. The harness did not model Timer2 before; it does now. Both writes are
  gone (`millis()` is Timer0 on the ATmega328P).
- **No way out of WAV playback.** The stream loop ignored SEL and the C64 reset
  button, and with /EXROM low a reset booted the ROML loader. `StreamStop()`
  leaves the stream for both; `loop()` then handles them as usual.

Late samples, fixed after the above: 9-11 of 3500 samples (~0.3%) arrived one
sample late, or half-updated in DigiMax mode, every ~19.5 ms (a faint ~51 Hz
click). The C64 read the page 6 cycles after its `$DF00` strobe (6.1 us), and
an `/IO2` edge that came in during the Timer0 (`millis()`) ISR waited for it:
~98 AVR cycles, the whole 6 us, before the `attachInterrupt()` wrapper took
another ~60. Two changes, each needed:

- **Hand-written INT1 vector** (`CartInterface.cpp`). The next byte waits as
  PIND/PINC toggle masks in GPIOR1/GPIOR2; the page changes 7-9 cycles into
  the vector. One vector serves both uses of `/IO2`, GPIOR0 bit 0 selects.
  The harness timestamps both writes even when the value repeats.
- **WavPlayer reads later.** The SID handler leaves 15 cycles between the
  strobe and the ROML read, including the CIA acknowledge. DigiMax leaves 10.
- **WAV buffering.** The Nano alternates two 200-byte halves of the existing
  400-byte video buffer. Each half lasts 18.27 ms at 10947 Hz, up from
  5.85 ms with 64 bytes. The buffer can still underrun on a long SD stall.

Run `python Tools/build.py harness --scenario timing --trace` for the
power-on, SID, DigiMax and CVD tests. The model includes four AVR cycles
for interrupt entry, D3 input synchronization and the older CIA's delayed
IRQ. It checks every ROML byte and DAC write for the full SID clip and
the first 500 DigiMax samples. The minimum margin is measured at the start of the
ROML cycle with a further 250 ns reserved by default. This is a PC estimate.

The timer now starts after display DMA has stopped. With the previous order
the first DigiMax intervals ranged from 48 to 133 cycles in a test run.
CvdPlayer acknowledges stale raster matches before enabling the IRQ and
starts transfers at line 248, clear of the last badline. Each block needs
400 requests at 12 cycles apiece. Once per ten blocks, colour copying starts
at line 157 to stay behind the outgoing VIC fetches. Both VIC bank changes
were at line 240 in the PAL test. The test compares the bitmap, screen and
colour RAM at each change. Confirm the analogue output on a physical C64.

The new timing also showed an old response race, independent of the stream:
the AVR puts a page on the lines in two halves (PORTD, then PORTC, 0.3 us
apart), and `PROT_WaitProcessing` took the first non-zero read. For the codes
with both nibbles set ($11-$14: damaged file, missing or damaged plugin,
unsupported CRT) that read can be half the code, about 4% of the time: the
menu then shows `LAUNCH FAILED, ERROR $10`. `PROT_WaitProcessing` now reads an
error code twice; the firmware holds it for 1 ms.

Hardware (2026-12-20, reported by the user): a WAV in SID and DigiMax mode, SEL
during a plugin back to the menu, a CVD to its end, the C64 switched off and on.
That restarts the Nano too; a reset of the C64 alone (reset button, freezer)
during playback is PC-tested only.

---

## 2c. PRG and CRT launch — works on hardware (2026-12-20), refusals PC-tested

PRG launch works on real hardware with the INT1 firmware (2026-12-14). The
launch path (`LoadAndLaunchOpenedFile`, `LoaderStub.65s`) was then reviewed
and the harness got a `prg-types` scenario: a BASIC program with foreign line
links (relinked, RUN to READY., `$2D` and `$AE` at its end), a hybrid from
$0700 into its SYS line, 61 KB of machine code from $1000 to $FF7F under every
ROM with a zero-padded last page, and an Ultimax CRT at $F000.

Measured there: the loader's NMI handler takes at most 54 cycles (page end),
and every byte leaves at least 22 cycles idle before the next NMI. A faster
pace would cut that to a few cycles, and the harness cannot vouch for the
electrical side, so the transfer timing stays.

Fixed:

- **PRGs the loader cannot place.** An empty or one-byte `.PRG` made the
  firmware send 4 G bytes, about three days of NMIs; a two-byte one left the
  C64 waiting for 256 pages. A PRG whose zero-padded last page reaches the NMI
  vector at $0318 or the launcher at $033C (the $02A7 autostarts), or runs
  past $FFFF, crashed the C64 mid-transfer. `CheckLaunchable()` now refuses
  them before the reset: `FILE IS DAMAGED OR NOT SUPPORTED`, or
  `PLUGIN DAMAGED: <name>` for a plugin.
- **Invoke by name** opened the file after answering `SUCCESSFUL`; a failed
  open left the menu at `JMP *` with the screen off. It now opens and checks
  first.
- **Ultimax CRTs** ran with `$01 = $34`, RAM over I/O as well, so the
  cartridge could not reach the VIC, SID or CIAs. The launcher sets `$35` and
  `SEI`.
- The KOA header's end address was one too high (unused by the plugin). One
  header routine and one NMI byte routine remain; unused transfer helpers are
  gone.

Hardware (2026-12-20): PRGs, type 0 and REX CRTs and three single-chip Ultimax
CRTs (below) start. Still to try: an empty `.PRG` shows the status line error,
and AVENGER.CRT, filed in `GEMINI.md` as needing the real Ultimax map, which
ran with I/O hidden by `$34`.

**MAX games showed noise for their sprites (found on hardware 2026-12-17).**
In Ultimax mode the VIC reads `$3000-$3FFF` of its bank from ROMH
`$F000-$FFFF`, where the MAX games (Avenger, Clowns, Jupiter Lander, Kickman,
Sea Wolf and the other single-chip Ultimax CRTs on the card) keep their
sprites and characters. Run from RAM, the VIC read whatever RAM held there.
The launcher now copies `$F000-$FFFF` to `$3000-$3FFF` (VIC bank 0) before
`JMP ($FFFC)`; the stub stays at 192 bytes because the IRQ vector restore,
already done by the loader's RESTOR, and the `SHOULD_RUN_BASIC` subroutine
call are gone. The harness `prg-types` Ultimax CRT checks the copy, and the
check fails with the old launcher. The stub is in the firmware: it needs an
ISP flash. Hardware (2026-12-20, reported by the user): Jupiter Lander, Kickman
and Clowns are right.

**REX Utility CRTs (type 12) are accepted (2026-12-17).** They are 8 KB
ROMLs at `$8000` with CBM80, like type 0, plus a switch: reading
`$DF00-$DFBF` turns the ROM off, `$DFC0-$DFFF` on. They start; a function
that turns the ROM off to use the RAM under it overwrites itself, as on
EasySD that RAM is the code. All nine on the card start on hardware
(2026-12-20, reported by the user); their single functions were not tested.
Harness: `prg-banks` starts one, `launch-errors` refuses an Epyx FastLoad
(type 10). The CRTs the firmware still refuses were deleted from the card
(copies in the PC's `recovery sd/8k CRT`): ten 16 KB images cut to their
first 8 KB, Epyx FastLoad and Expert.

---

## 2d. CVD at 15 pictures per second — DONE, works on hardware (2026-12-16)

The 5 fps player took one 400-byte block per PAL frame and copied it into the
bitmap; most of its time went to that copy and to colour bytes that never
change. The rewrite (`CvdPlayer.s`, `COMMAND_VIDEO_STREAM`):

- **Format CVD2** (`Tools/cvd_convert.py`): a 200-byte header ("CVD2",
  pictures per second 5-50, picture count), then 3200 bitmap bytes per 160x80
  picture, in the order the player stores them. Fixed colours, four greys.
  15 fps by default; `--fps 12` or `--fps 10` leave the C64 more room.
- **Firmware:** the `/IO2` vector's video tail queues each next byte from the
  two 200-byte halves of the stream buffer, a `VIDEO_READY` marker before each
  chunk, `VIDEO_BUSY` while the card is behind. The main loop refills the
  halves. The stream ends 300 ms after the last strobe, on SEL or a C64 reset.
- **C64:** `LDA $80AB / BIT $DF00 / STA / STA`, 18 cycles a byte, straight into
  one of three bitmaps (VIC banks 0-2). A raster IRQ at line 250 shows the
  next one on the picture rate's schedule; playback starts with two pictures
  queued. About 96% of the CPU at 15 fps with the display on. The plugin
  shrank from 51 KB to 3 KB.
- **Harness:** `cvd` (SD waits of 0-127 SPI bytes: 15 fps held, also over 40
  pictures) and `cvd-slow` (waits up to 1023: BUSY markers, pictures late but
  intact and in order). Every data sector there costs a FAT sector read too,
  as the test disk has one-sector clusters; 15 fps held at a constant 63 waits
  a read and slipped at 127.

Hardware acceptance: `BADAPPLE.CVD` at 15 fps plays to its end at an even
pace, with clean pictures (no torn or shifted rows), and SEL returns to the
menu. If it stutters, re-encode with `--fps 12` or `--fps 10` and compare:
that would mean the card answers slower than the harness assumes.

---

## 2e. Koala pictures as PRGs — DONE, works on hardware (2026-12-16)

Koala Painter pictures came onto the card as PRGs and had to be renamed to
`.KOA` by hand. The firmware now tells them apart: a PRG of exactly 10003
bytes with load address $6000 (`IsKoalaPrg()`) goes to `KOAPLUGIN.PRG` in the
same two-file transfer the `.KOA` type used. None of the 504 PRGs on the test
card has that size or that load address. `.KOA` is no longer an entry type;
the menu shows such a file as not supported. A PRG launch names
`KOAPLUGIN.PRG` if the firmware reports a plugin error. `EASYSD_API_VERSION`
is 3: an older firmware would load the picture as a program.

The card's `KOALA PAINTER` folder: 23 names began with a $81 byte left from
the C64 file names, shown as `?`; it was removed, and the extensions are
`.prg`.

Harness: `return-dir` shows `PICTURE.PRG` byte for byte; `launch-errors`
refuses `BADPIC.KOA` in the menu and names the missing `KOAPLUGIN.PRG` for
`PICTURE.PRG`.

Hardware acceptance: each picture in `KOALA PAINTER` shows correctly, SEL
returns to the folder, and the PRGs in `PRG` still start as programs.

---

## 2f. Leaving the plugins with a key — DONE, works on hardware (2026-12-20)

Pictures, sound and video needed SEL to get back to the menu. Now
RUN/STOP, SPACE or RETURN does it (`#EXITKEY_INIT`/`#EXITKEY_POLL` in
`SystemMacros.s`): the plugin opens a session if it has none, closes its
file and sends `COMMAND_EXIT_TO_MENU`, and the firmware's `TransferMenu()`
opens the menu in the folder of the launch, as a short SEL does.

- The keys come straight from the CIA1 matrix. Rows 0 and 7 stay selected,
  so a poll without a key is one `$DC01` read, 19 cycles. A key already down
  when the plugin starts (the RETURN that launched it) counts only once it
  has been up. A joystick in port 1 and the other keys on the same columns
  (F1, CRSR DOWN, the left arrow) are ignored.
- Koala: the viewer polls while the picture is up. It now carries the
  protocol library (1.1 KB instead of 196 B), so the firmware reads it from
  the card during the burst instead of a 206-byte RAM buffer, and listens
  for its session after the launch.
- WAV: a normal SID interrupt takes 66 cycles including entry and RTI.
  The remaining 24 cycles fit eight iterations of the three-cycle JMP.
  The high count lives in X, Y indexes the SID table and the handler saves
  A at `$8E`. The no-key poll and counter rollover paths keep successive
  SID writes exactly 90 cycles apart in the PAL model.
  The player takes the sample count from the file size
  (`PROT_GetInfoForFile`) and the IRQ counts it down (8 cycles of its 90).
  Every 256 samples (23 ms) it points the JMP at the key check, after the
  last sample at the stop, so playback ends with the last sample instead of
  the firmware's `$80` padding and the menu comes back. The stop turns the
  ROML back on (`$01=$37`): playback runs with the KERNAL and ROML off, and
  the protocol replies would otherwise be read from RAM. RUN/STOP also
  leaves the mode selector.
- CVD: the player polls only while it waits for a free bitmap, time it has
  to spare, or once a picture when it never waits; the raster IRQ is
  unchanged. After the last picture it goes back to the menu, and two
  seconds after a file that is not CVD2 (red border).
- Fix: the CVD player's open-error path sent `PROT_EndTalking` before
  `PROT_ExitToMenu`, so the firmware ignored the request and only SEL helped.

Harness: `wav` plays the whole file and returns by itself; `cvd` and
`cvd-slow` return after the last picture; `return-dir` leaves the picture
with RUN/STOP, the sound with SPACE, the WAV mode selector with RUN/STOP and
the video with RETURN, each back in `/Media Files/Second Level`.

Hardware (2026-12-20, reported by the user): each of the three keys, DigiMax
mode, a CVD played to its end and SEL during a plugin, all back in the menu.

---

## 2g. 8-bit WAV on a SID — measured on the ARM2SID, detection works on hardware (2026-12-20)

The SID mode wrote the sample's upper nibble to the master volume: 16
levels, ~16 dB SINAD on a sine, heard as constant fizzing. The new default
mode, SID 8-BIT, uses Pex 'Mahoney' Tufvesson's technique from Musik
Run/Stop (2014): every voice held at its pulse level by the test bit, the
filter wide open with voices 1 and 2 through it. The filter's gain is close
to -1 but not quite, so one `$D418` byte controls filter modes, voice 3 off
and volume together. His measured tables
(`EasySD/Plugins/WavPlayer/MahoneyTables.s`, from his public measurement
package, free to use) map each sample to that byte. The 8580 table maps
the 256 input codes to 88 distinct register values.

- The IRQ handler is the 4-bit one: `D418_TABLE[sample]` to `$D418`, a
  page-aligned table, so the cost and the 90-cycle timing do not change.
  `SID8_Init` sets the voices up and copies the table; SID 4-BIT fills the
  same page with `n >> 4`.
- Tables: the 6581's 88 % amplitude one (the full one cuts the lowest 19
  values off at the chip's bottom level) and the 8580's full one. Through
  Mahoney's averaged amplitude measurements a sine comes out at ~33 dB
  SINAD on either chip; single chips differ by about 1.6 steps of 256.
- `DETECT_SID` tells the chips apart when the file is open, with the display
  and IRQs off, by the Codebase64 "safe method" (SounDemon, after Dag Lem):
  voice 3 at frequency `$FFFF` is started as a sawtooth from the test bit
  and OSC3 (`$D41B`) read 4 cycles later, 3 on a 6581 and 2 on an 8580,
  whose OSC3 lags a cycle. Anything else three times: unknown.
- First hardware test (2026-12-16, ARMSID): `FOREVER SID.WAV` came out
  heavily distorted. The first detection used frequency `$48xx` and read
  `$01`/`$00`; ARMSID returns OSC3 ~16 cycles late (firmware 2.3 notes), so
  it read 0 and played the 8580 table. Played through the wrong chip's
  table, the music falls to ~9-13 dB SINAD, below SID 4-BIT's ~18 dB. From
  firmware 2.15 ARMSID answers the Codebase64 sequence with the model it is
  set to, hence the switch; its firmware 2.11 notes less distortion in
  Musik Run/Stop. Whether its filter emulation follows Mahoney's tables is
  unknown. FPGA SIDs (UltiSID) are known to answer 6581 in 8580 mode.
- **Measured on the ARM2SID** (8580 emulation, software Digifix 0%,
  2026-12-17) with `Tools/sidrec`: `make_test.py` builds `SIDMERES.WAV`
  (sync markers, every input byte as a 342 Hz step against byte 128,
  sines, two seconds of silence, music excerpts in several converter
  variants); the C64 played it and a Komplete Audio 6 line input recorded
  it. `analyze.py` aligns the recording to the C64's sample clock and
  measures each byte's output level, THD+N, the idle noise and the music
  SINAD (coherence-based, 60 Hz-4 kHz). The analysis matched simulated
  recordings within 0.5 dB.
  - Mahoney's 8580 table does not fit the ARM2SID: its output follows the
    volume nibble almost linearly and inverted, the filter bits only shift
    it a little, so the table scrambles the levels. `FOREVER SID.WAV` came
    out at 1.4 dB SINAD ("almost unlistenable").
  - `make_table.py` sorts the 88 measured `$D418` values by level and maps
    256 even steps onto the nearest: 78 values used, rms 2.5 LSB off a
    straight line (`Arm2SidTable.s`, mode SID 8-BIT ARM2SID).
  - FOREVER excerpts, SINAD: SID 8-BIT ARM2SID 27.9 dB, SID 4-BIT 22.5 dB,
    SID 8-BIT 8580 1.4 dB. 1 kHz sine THD+N 3.3 % against 4-bit's 5.5 %,
    idle noise -81 against -68 dBFS. Converter variants with an 82 %
    limiter (24.1 dB) or no compression (20.6 dB) did worse than
    `--mode sid8` and were dropped, with the 8580 SMOOTH and CAL modes.
  - Neither recording skipped a byte. An earlier 1083-byte jump happened
    while two captures ran at once on the PC.
- `DETECT_ARMSID` asks the chip through its configuration interface, as
  the maker's tester (nobomi.cz `asid_t212.c`) and SIDDetector-II do:
  "dis" in PETSCII to `$D41F`/`$D41E`/`$D41D`, the chip answers "no" at
  `$D41B`/`$D41C`, `$00` to `$D41D` closes it. On an ARMSID the selector
  starts on the ARM2SID line and shows `ARMSID` with the model; until
  2026-12-22 it started on SID 4-BIT if the chip was not set to 8580. Only
  the ARM2SID's 8580 emulation was measured; the maker says the ARMSID's
  SID emulation is the same.
- The selector: SID 8-BIT 6581, SID 8-BIT 8580, SID 8-BIT ARM2SID,
  SID 4-BIT, DIGIMAX. UP and DOWN wrap; every line stays selectable.
- `python Tools/wavtoeasysd.py input.wav OUT.WAV --mode sid8` processes as
  `--mode sid` (80 Hz high-pass, compression, the loudest 0.5 % clipped,
  fades) at 256 levels. This also suits DigiMax.

Harness: the C64 model returns OSC3 for the model test, the 8580 a cycle
later, and an ARMSID's "no" when the test turns it on. `wav` checks the
detected 8580, the five selector lines, the SID setup and all 68,536
`$D418` values at 90-cycle intervals across a 16-bit rollover, with 511
extra SPI wait bytes before each SD read. `return-dir` checks 500 values
from the 6581 table, 100 from the 8580 table picked by hand on a 6581, and
100 from the ARM2SID table on an ARM2SID set to 6581,
left with RETURN, after which the chip must have its settings back.
`path-limits` plays SID 4-BIT; `wav-digimax` reaches DIGIMAX with UP.
`wav.test.js` runs the IRQ alone for every SID mode's table, the sample
count, the mute and the exit keys, and the ARMSID setup for
every model.

Hardware (2026-12-20, reported by the user): the ARM2SID is detected. As
expected from the PC tests, the selector shows
`DETECTED SID: ARMSID 8580` with the cursor on SID 8-BIT ARM2SID, and
`FOREVER SID.WAV` sounds as clean as in the recording. On real 6581 and
8580 chips Mahoney's tables are still untested here.

---

## 3. Measure if the hardware still fails

Only if the section 2b fixes do not hold on a real C64. Run capture set A from
`docs/DEBUG_TOOLING.md` section 3.3 with the log and the analyzer together, to
separate a session that never starts, a stream that stops, and a menu transfer
that never begins after SEL.

---

## 4. Menu return keeps the directory — DONE, works on hardware (2026-12-20)

Before, every short SEL reloaded the menu at the root: `TransferMenu()` called
`dirFunc.ReInit()`. KoalaDisplayer did not keep the directory either, as this
plan used to say, and WavPlayer and CvdPlayer were launched with the CWD left
in `/PLUGINS`.

- A short SEL opens the menu in the directory of the last launch.
  `DirFunction::Reopen()` walks there again from the root, so a directory that
  is gone opens the root, as does a card that `recoverSD()` initialized again.
  A long SEL to BASIC and a short one back keep it too.
- Invoke by name opens the plugin from `/PLUGINS`, then returns the CWD to the
  menu's directory before the launch.
- `OpenMenuFromSdRoot()` opens `/EASYSD.PRG` with a leading slash, which SdFat
  starts at the root whatever the CWD.
- The page and the cursor row: section 4b.

Harness: `return-dir` launches a PRG, a KOA, a WAV and a CVD from
`/Media Files/Second Level` and expects the menu back there after each.

Hardware (2026-12-20): back in the folder after a PRG, a CRT, a WAV, a CVD and
a Koala picture.

---

## 4b. Page and cursor kept, no unfinished pictures — PC tests pass, verify on hardware

**Page and cursor.** The menu comes back on the page it read last, the cursor
on the entry it launched. The firmware keeps both (`s_menuPage`, `s_menuRow`,
2 B of RAM). A new menu asks READ_DIR for page `DIR_PAGE_LAST` ($FF) and finds
the page sent and the row in the last two bytes of the answer. A change of
directory, a swapped card or a shorter directory starts on page 1, row 1. The
page boundaries found before the launch are kept, so page 4 of 86 files opens
as fast as page 1 (1.6 s from SEL in the harness). `EASYSD_API_VERSION` is 4:
the card and the Nano need a matching update.

The firmware sees no cursor moves, so SEL in the menu without a launch came
back on the right page, first row (user, 2026-12-20). The menu now keeps the
row in C64 RAM at $37FD, out of reach of the reset and of its own transfer,
with a checksum of the listing. Another listing or overwritten RAM falls back
to the firmware's row. Menu only: the Nano stays as it is.

**Unfinished pictures.** Reported by the user (2026-12-20): for a moment the
menu and its cursor look wrong on a page turn and on entering or leaving a
folder; rarely, garbage characters. The harness now records every picture the
VIC shows and found 24 unfinished ones in the `paging` scenario, one to four a
page turn. Causes:

- After a page turn or a change of folder the menu switched the display on
  first and then drew the header and the list. `PRINTDIRHEADER` blanked it
  again in between to read the path.
- `PROT_DisableDisplay` takes effect with the next picture: the VIC reads DEN
  in line $30. What was drawn in the rest of the picture showed. A new menu
  switched the character set and drew its frame this way when the launcher had
  just turned the display on.
- The Koala viewer filled the screen RAM with colours the same way: one
  picture of garbage characters if the beam was at the wrong place.
- DEN set in lines $31-$33 opens the border without a character row fetched:
  one picture full of the byte at $3FFF, about 1 time in 100.
- The cursor moved while the beam passed it.

Now `PROT_HideDisplay` waits for the last picture to end, everything is drawn
hidden, and `PROT_EnableDisplay` waits for the border below the picture. The
cursor moves in that border too. A page turn no longer reads the path again.
Not covered: after a reset the cartridge EPROM shows the BASIC banner for a
moment, which only a new EPROM could change.

Hardware (2026-12-20): page turns and folder changes are clean, and Koala
pictures load fast. Still to check: back on the same page and row after a PRG,
a WAV, a CVD and a picture, and after SEL in the middle of a page.

---

## 5. Open hypothesis: /EXROM floats during the AVR startup window

`python Tools/build.py harness --scenario cold-boot --trace` now tests the
two startup orders. With a 50 ms C64 reset, the simulated KERNAL checks
$8008 at 50.031 ms and the release Nano drives D2 at 66.613 ms. Holding
the floating input logically low reproduces entry at $8009 before the AVR
starts. A high level, or an 80 ms C64 reset, reaches READY. with a blinking
cursor. These are digital test inputs. The actual level on an unmodified
board during that interval remains unknown.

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

**Found in the PC harness (2026-12-14): late NMI reads with the display on.**
The harness now checks in every scenario that the ROML NMI handler reads its
byte off the page lines before the AVR sets the next one. Two receives ran with
the display on: the menu's current path (`PROT_GetCurrentPath`, called by the
directory header after `DIRREAD` had turned the screen on, and for the media
path of every WAV/CVD launch), and CvdPlayer's file info
(`PROT_GetInfoForFile`, after `SETMULTICOLOR`). A badline held the handler up
to 64 cycles after its edge, while in these short bursts the AVR's next byte
comes ~61 cycles after it, so the next byte landed in this one's place. Mostly
that was a zero followed by another zero and nothing showed; a two-level path
came out as `/Media Files/Second eevel`. A corrupted media path makes the
plugin fail to open its file. Both routines now blank the display while the
page comes in and restore it afterwards; the latest read in any scenario is 21
cycles after the edge. The footer was already received with the display off,
and the harness shows no late read there, so the truncation below is still
unexplained.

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
shows the result of a full 256-byte NMI page transfer, the path the menu, the
directory pages and every PRG or plugin launch take. A machine that truncates
the footer has a transfer margin problem there. The streaming plugins do not
use it: WavPlayer and CvdPlayer read the page the AVR sets in answer to each
`/IO2` strobe (section 2b). The PC harness models badlines now, so it can
measure this margin: the AVR sends a byte every 60 us (59 C64 cycles), and a
badline delays the NMI handler by up to 43 of them.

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
  - With no card at all, SdFat's three init attempts took about 7 s before
    the error screen appeared. After SEL the firmware now gives up after the
    first one if nothing answered CMD0 for its 2 s: 2.4 s in the harness. A
    card that answers but fails still gets three. Power-on keeps three
    attempts in any case. On hardware, try it without a card, and a SEL right
    after putting one in.
- **B4 — Regression safety net. STARTED.** `python Tools/build.py test` compiles
  and runs `Tests/*_test.cpp` on the host with any g++ on PATH. `DirSort.h` holds
  the display order and, since 2026-12-21, the whole page collection
  (`collectDirPage()`), so the tests run the firmware's own loop on a directory
  in RAM instead of a copy of it.
  Worth extending next: `DirFunction` path handling (the `GoBack` / `ChangeDirectory`
  rollback rules) and the `LFN -> SFN` fallback, both of which are also pure logic
  wrapped around SdFat calls.
- **B8 — Firmware warnings enabled.** The build uses `--warnings all`.
  ByteQueue methods support the volatile ISR queue, and its host test checks
  wraparound and capacity. The installed AVR core 1.8.6 has four unrelated
  unused-parameter warnings in `new.cpp`.
- **B9 — Commands nobody sends. Done (2026-12-21).** The firmware's handlers for
  write, delete, create, long seek, change directory by name and read next chunk
  are gone with their C64 routines. The card is opened for reading only.
- **B5 — Remaining doc drift. Done.** ZP `$8B-$8E` reads the same everywhere
  and `GEMINI.md` has the current plugin status.
- **B6 — WavPlayer rewrite. Done.** The full rewrite in `c4e90db` plays on
  hardware in SID and DigiMax mode (2026-12-20).
- **B11 — Koala pictures load slowly. Done, confirmed on hardware (2026-12-20).**
  2.9 s on the C64 (log, 2026-12-20): the plugin went to $C000, so the Nano
  sent ~31 KB of zeros behind the picture ($2000-$4710). It now goes to $4800:
  1.1 s from RETURN in the harness.
  `KOA_PLUGIN_ADDR` and the plugin's origin change together.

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
- KernalBridge / `PRGPLUGIN.PRG` (removed 2026-12-21): the first PRG loader, with
  P2TK for `$C000+` and KERNAL vectors that read files through EasySD. Nothing
  launched it. In the PC harness no BASIC program started from it (its
  `LoadFileBySize` variables lay on CHRGET), P2TK lost all data from `$C000` up
  (`$01=$34` hides its handler in ROML), and with the first fault repaired the
  vectors blocked the keyboard and a file read lost bytes. The firmware's own
  loader covers `$03FC-$FFFF`.
- PetsciiDisplayer plugin (removed in `41b6a8f`, 2026-05-13)
