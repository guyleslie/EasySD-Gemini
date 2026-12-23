# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Git Safety Rules (CRITICAL)

This is a **private repository** without branch protection (free GitHub plan limitation). Extra care required:

- **NEVER `git push --force`** to main
- **NEVER `git reset --hard`** on committed work
- **NEVER `git branch -D main`**
- **Always commit individually** per logical change, then push
- **Never amend published commits** — create new commits instead

## Project Summary

EasySD is an SD card interface for the Commodore 64, combining an Arduino Nano/Pro Mini "file server" with a C64-side menu and plugin system. Users browse and load files from FAT-formatted SD cards through a cartridge.

- **C64 side:** 6502 assembly (64tass assembler)
- **Arduino side:** C++ (ATmega328P, SdFat 2.x library)
- **Build system:** Python 3.x (`Tools/build.py`)
- **Communication:** Custom software serial (C64→Arduino) + NMI-driven byte transfer (Arduino→C64)

## Build Commands

All commands run from the repository root.

```bash
# Full release build (C64 + Arduino artifacts)
python Tools/build.py release

# Build only core or only plugins
python Tools/build.py core
python Tools/build.py plugins

# Clean all build artifacts
python Tools/build.py clean

# Host-side unit tests (no hardware, no C64 — needs any g++ on PATH)
python Tools/build.py test

# Arduino-specific commands
python Tools/build.py arduino-compile [--debug]
python Tools/build.py arduino-upload-isp [--debug] [--isp-sck USEC]
python Tools/build.py arduino-monitor COM4

# Skip Arduino artifact generation during C64 builds
python Tools/build.py release --skip-arduino
```

**Hardware debug workflow** (real C64 + Arduino serial logging):
```bash
deploy-serial-debug.bat
# = python Tools/build.py release --skip-arduino
#   python Tools/build.py arduino-upload-isp --debug
#   python Tools/build.py sd-deploy D:
```

**Prerequisites:** `64tass` and `petcat` (VICE) in PATH, `arduino-cli` installed, Python 3.7+.

**First-time Arduino setup:** `python Tools/build.py arduino-setup`

**Arduino upload notes:**
- `arduino-upload-isp` uses USBtinyISP programmer (ISP only — no bootloader). USB serial upload is intentionally unsupported because any bootloader's startup window breaks the EasySD cold-boot sequence.
- ISP SCK speed: `--isp-sck 2` (500 kHz, default) for chips with existing firmware; `--isp-sck 100` (10 kHz, ~8 min) for blank/bricked chips
- **Debug flash budget:** `--debug` = 28400 B / 32768 B (86%, 4368 B free), RAM 1462 B (586 B free). For cold-boot timing, flash with `arduino-upload-isp` (see the flash budget rule below). EASYSD_DEBUG_SERIAL gates all log output; the `h`/`m` interactive console and the standalone self-test/protocol-test suites have been removed. `Tools/build.py` enables SYS/SD/DIR/FILE (plus ERR), the millisecond timestamp (`LOG_ENABLE_TS`), the WAV/CVD stream summary (`LOG_ENABLE_STREAM`) and the D0 TRACE pin (`LOG_ENABLE_TRACE`) for debug builds. Values go into the same line through `LOGIV`/`LOGEV` (PROGMEM format string, `%u %d %x %s`, `%S` for a PROGMEM string, `%l` with `LOG_U32()`, at most two values) — there is no separate raw-print path. Logging goes through a polled TX-only UART (`EasySDLog.cpp`), not HardwareSerial — the silent release build does not link HardwareSerial at all, so using it would charge the debug build ~600 B flash and ~65 B RAM for the Print vtable, both USART ISRs and the ring buffers.

## Architecture

### Dual-System Design

**Arduino firmware** (`Arduino/EasySD/`): Manages SD card, FAT filesystem, directory navigation, file streaming. Entry point is `EasySD.ino`, command routing in `CartApi.cpp`, directory logic in `DirFunction.cpp`. Cold boot is **IRQHack64-style**: AVR does NOT hold C64 `/RESET`. `IOSetup()` drives `/RESET` HIGH from the start; the C64 cold-boots to BASIC on its own RC reset while AVR initializes SD in parallel. `TransferMenu()` is invoked only on explicit short `SEL` press. If SD fails, the C64 is already in BASIC and `SEL` can retry SD init.

**Hardware caveats:**
- Cartridge edge-connector / SD-module-header contact integrity matters: if behavior changes when the cartridge or SD module is touched, treat that as a hardware integrity symptom first, not as proof of a firmware regression.
- **Parasitic loads on the C64 power rail** (Pi1541 Zero adapter, MicroSD2IEC, etc.) can destabilize cold boot — verified on the uEliteBoard64 (uni64.com — MMU-252535-based C64 reproduction board) where removing the Pi1541 Zero from the integrated SD CARD/IEC PORT slot was a co-required fix alongside the IRQHack64-style boot. The board's own first-start guide notes "no blinking cursor (especially with a cartridge plugged in) → try another CPU/251715/CIA 6526" — i.e. cartridge-sensitivity at cold boot is a known board-class behavior, not just a firmware bug. Test cold-boot regressions with no auxiliary devices first.

**C64 software** (`EasySD/`): Cartridge ROM with communication library (`Loader/`), main file browser menu (`Menu/EasySD/EasySDMenu.s`), and file-type plugins (`Plugins/`).

**How a byte reaches the C64:** the AVR never touches the C64 data bus. Nano `D4-D7` and `A0-A3` drive the **EPROM address lines A8-A15**, i.e. they select which 256-byte EPROM page is visible; the C64 supplies A0-A7 and reads the EPROM outputs. `SetPage()` is therefore the data path — the page number is the payload — and "releasing the bus" means releasing those page-select pins, not the C64 data lines. `/NMI` and `/RESET` are shared open-collector lines: driven LOW, released to INPUT with the internal pull-up, never driven HIGH.

### Build Artifact Flow

PETMATE `petmate frame.asm` → `convert_petmate_asm()` → `menu.bin` → C64 assembly (`.binary "../../build/menu.bin"`) → 64tass → `.prg` binaries → `bin2ardh` → `build/artifacts/FlashLib.h` → copied to `Arduino/EasySD/` → `arduino-cli compile` → firmware HEX. Use `release --skip-arduino` to skip Arduino artifact regeneration.

### C64 Include Hierarchy (strict linear chain, no include guards in 64tass)

```
CartLibStream.s → CartLibHi.s → CartLib.s → CartLibCommon.s → System.inc / EasySD.inc
```

`CartLib.s` also includes `CartLibSend.s` (`PROT_Send`), which SidPlayer's resident part carries a copy of.

Plugins include the highest-level wrapper they need. For most plugins: `CartLibStream.s`.

**Macro tiers — this distinction is critical:**
- **Tier 1 — `SystemMacros.s`**: `#SETBANK`, `#WAIT_TRANSFER_DONE`, `#EXITKEY_INIT`/`#EXITKEY_POLL` — pulled in automatically via `CartLib.s` (line 16), forward-referenceable across the include chain
- **Tier 2 — `APIMacros.s`**: `#GETFILEINFO`, `#SETADDR`, `#LOADMEDIAPATH` — must be explicitly `#include`d at the top of any file that uses them; **not** in `SystemMacros.s` to avoid duplicate macro errors

### Zero Page Map (`EasySD/Loader/CartZpMap.inc`)

Single source of truth for all ZP allocation. All labels use `ZP_` prefix.

| Addresses | Purpose |
|-----------|---------|
| `$64-$77` | Low-level communication (ZP_IRQ_DATA_LOW/HIGH, ZP_IRQ_STATUS, etc.) |
| `$8B` | Menu filename display temp (`ZP_MENU_STEM_END`) — owned by `PRINTASCIIFILENAME`; free for plugins, which run after the menu is gone |
| `$FB/$FC` | NAMELOW/NAMEHIGH — navigation indirect pointer — **never use as temp** |
| `$FD/$FE` | COLLOW/COLHIGH — color RAM indirect pointer — **never use as temp** |

Plugin-specific temporaries: use `$FB-$FE` range carefully given the above constraints.

### Plugin Architecture

Each plugin is a standalone 6502 program loaded from `/PLUGINS/` on the SD card. Plugins must:
- Save VIC/CPU state on entry (`SAVESTATE` pattern)
- Exit via `JSR PROT_ExitToMenu`, inside a session: after a stream the firmware has closed it, so `PROT_StartTalking` first; never after `PROT_EndTalking`, which the firmware answers by ignoring the command. The media plugins leave on RUN/STOP, SPACE or RETURN (`#EXITKEY_INIT`/`#EXITKEY_POLL`: the CIA1 matrix, no KERNAL, 19 cycles while no key is down, a key already down at the start counts only after it went up) and at the end of their media. The CVD player polls only while it waits for a free bitmap; the WAV player's main loop is a JMP to itself that its IRQ points at the key check every 256 samples. Neither costs picture rate or sample timing
- Check the carry flag after file operations: set = failed, the error code in A
- Audio streaming via `JSR PROT_Stream`
- Receive NMI pages (file info, directory pages) with the display off from the frame before: a badline holds the ROML handler up to 43 cycles, past the AVR's next byte (~61 cycles), which then lands in this byte's place. `PROT_GetInfoForFile` and the menu's `PROT_GetCurrentPath` blank the display themselves and restore it; the PC harness fails any scenario in which a handler reads late.
- Leave no receive handler in `$0318`: RESTORE pulls `/NMI` too, and each press would run it. `PROT_ReceiveFragment` ends with `PROT_IgnoreRestore` (an RTI); a plugin that waits or takes long before its first receive calls that itself. While a player owns the machine, `BLOCK_RESTORE` (`Plugins/Common/Restore.s`) keeps the line low with an unread CIA2 interrupt: WavPlayer runs with the KERNAL off, where an NMI would go through `$FFFA` in RAM.
- Draw only while nothing is shown: `JSR PROT_HideDisplay` before, `JSR PROT_EnableDisplay` after. The VIC takes DEN over in line $30, so after `PROT_DisableDisplay` alone the current picture stays up and shows what is drawn. `PROT_WaitBorder` (raster 256+) is enough for a change of up to 3000 cycles, as the menu's cursor. The harness fails a menu scenario that shows an unfinished picture.

**Current plugins — all APIMacros adopted (Sprint 16, binary-verified):**

| Plugin | Extension | Real HW status |
|--------|-----------|----------------|
| WavPlayer | `.WAV` | ✅ plays; on the ARM2SID (8580 emulation, Digifix 0%) the SID 8-BIT ARM2SID line, a table measured from a recording (`Tools/sidrec`), beats SID 4-BIT by ~5 dB SINAD (2026-12-17). Mahoney's 8580 table scrambles its levels. The player picks that line itself when it detects the ARMSID, also on hardware (2026-12-20). Setting the chip's Digifix from the player went with noise on the board (2026-12-22), so it does not any more; without it the player is fine there (2026-12-23) |
| SidPlayer | `.SID` (PSID) | ✅ plays, also two-SID tunes on an ARM2SID, with the menu-style screen (2026-12-23) |
| KoalaDisplayer | Koala picture saved as `.PRG` | ✅ working (2026-12-16) |
| CvdPlayer (CVD video player) | `.CVD` (CVD2) | ✅ plays at 15 fps (2026-12-16) |

PRGs need no plugin: the firmware launches them itself (`LoadAndLaunchOpenedFile()`, `IRQLoader.65s`, `LoaderStub.65s`), up to `$FFFF`.

## Critical Arduino Constraints

**ATmega328P has only 2KB SRAM** (596 B after static allocation in release, 586 B in debug). Every byte matters.

- **Never use `strtok()`** — causes static buffer corruption. Use manual token parsing (see `DirFunction.cpp`).
- **Never use unbounded `strcpy()`** — always validate buffer sizes.
- **Never use Arduino `String` class** — costs ~1700 bytes of flash. Use `char[]` instead.
- **Limit local arrays to 32-64 bytes** to avoid stack overflow.
- **Monitor memory with `FreeStack()`** — aim for 300+ bytes free minimum.
- **SdFat 2.3.0 bundled** in `Arduino/libraries/SdFat`; `arduino-cli compile` is pinned to it via `--libraries Arduino/libraries`. Do **not** rely on whatever sits in the user's sketchbook. Use `File` type (not deprecated `SdFile`), 1-parameter `openNext()`.
- **SPI speed:** Use `SPI_FULL_SPEED` for SD init and recovery. No reduced SPI speed profile is used.
- **Directory navigation must use relative paths from root:** `sd.chdir()` then `sd.chdir("DIRNAME")` — absolute paths fail on nested paths. `GoBack()` and `Reopen()` walk from the root segment by segment (`NavigateToPath()`), never by an absolute path.
- **The title picture shows once per power-up:** the last byte of the transfer header (`ZP_MENU_TITLE_SHOWN`, `$72`) tells the menu to skip it on every later start (`SendMenuImage()`). Without its 1.5 s the menu's first strobe comes 72 ms after the last NMI, so the firmware must be listening by then.
- **The menu opens where it was left:** on the page it read last, the cursor on the entry it launched there (`s_menuPage`, `s_menuRow` in `CartApi.cpp`). A new menu asks for page `DIR_PAGE_LAST` ($FF); every READ_DIR answer ends with the page sent and the cursor row. The firmware learns the row only from a launch, so the menu also keeps the row of every cursor move in C64 RAM (`KEPT_ROW`, $37FD-$37FF, with a checksum of the listing), which a reset and the menu's transfer leave alone. If the checksum matches the page just read, that row counts. `InvalidatePageEntryCache()` forgets the position along with the page boundaries: call it wherever the directory changes. A short SEL reopens the directory of the last launch (`DirFunction::Reopen()` in `TransferMenu()`), the root if it can no longer be entered or `recoverSD()` has initialized the card again. Every launch therefore leaves the CWD on the menu's directory: invoke by name goes back to it after opening a plugin from `/PLUGINS`. `OpenMenuFromSdRoot()` opens `/EASYSD.PRG` with a leading slash, which SdFat starts at the root whatever the CWD.
- **LFN → SFN resolution before every `sd.open` / `sd.chdir`:** SdFat 2.x intermittently fails to open/chdir long file names with spaces or lowercase even when the entry exists; resolve the basename to its 8.3 SFN first via `dirFunc.FindFileSFN()` / `dirFunc.FindDirSFN()` (these iterate with `openNext()` + `getSFN()`). `ChangeDirectory()` already does this fallback internally on chdir failure. The SFN form (e.g. `PICBRA~1.KOA`, `KOALAP~1`) is the canonical input to all `sd.*` calls.
- **SD error recovery:** After any SD error, call `recoverSD()` to reinitialize the card and resync `dirFunc`. Critical for C64 service reliability. A short SEL first proves the card is still initialized with one CSD read (`ensureCardReady()`), because a swapped or glitched card comes back idle while SdFat's cached volume state still looks valid.
- **Cartridge idle state must be truly BASIC-safe:** hide cartridge (`EXROM` HIGH), detach the IO2 interrupt and reset receive/session state. Use the centralized `ReleaseToBasic()` / `EnterBasicSafeMode()` path instead of re-creating this sequence ad hoc: a long SEL and an external C64 reset (button or freezer, seen on D9 while the AVR is not driving it) both go through it. Otherwise a menu or plugin session survives into BASIC with `/EXROM` LOW, and the C64 either boots into the ROML loader or has `$DFxx` accesses executed as commands. The EPROM page-select pins stay outputs; the EPROM is deselected while `EXROM` is HIGH.
- **Protocol responses must stay on the page lines long enough:** `HandleApi()` writes page 0 as soon as a handler returns, and the C64 samples `CARTRIDGE_BANK_VALUE` only every 7+ cycles. `HandleResponse()` therefore holds every error for at least 1 ms. Pass a wait of 0 for `SUCCESSFUL` only when the handler takes over the lines next (a launch, a stream). A page goes out in two halves, PORTD then PORTC 0.3 us apart, so a code with both nibbles set ($11-$14) can be read half-written: `PROT_WaitProcessing` reads an error code a second time, which the 1 ms hold makes safe. `SUCCESSFUL` ($80) and the codes below $10 change one port only.
- **IO2 stream timing:** WavPlayer reads `CARTRIDGE_BANK_VALUE` 15 cycles (SID) or 10 cycles (DigiMax) after its `$DF00` strobe, and an `/IO2` edge can wait ~98 AVR cycles behind the Timer0 (`millis()`) ISR. The `/IO2` interrupt is therefore a hand-written, naked INT1 vector (`CartInterface.cpp`) that sets the page 7-9 cycles in, from PIND/PINC toggle masks queued in GPIOR1/GPIOR2 (`SetStreamNext()`); GPIOR0 bit 0 selects stream or command receive, bit 1 (`IO2_MODE_VIDEO`) hands the vector's tail to `__vector_video_stream` (`CartApi.cpp`), which queues the video stream's next byte. Never use `attachInterrupt()` in the firmware: linking the core's `WInterrupts.o` defines the INT1 vector a second time. Keep anything that does not change the page out of the gap between the plugin's strobe and its read. The stream loop reads the ISR's timestamp atomically and before `millis()` (`StreamIdle()`), and leaves on SEL or a C64 reset (`StreamStop()`). Never write `TIMSK2`: Timer2 has no interrupt handler, so enabling one jumps to `__bad_interrupt`, i.e. address 0, without a reset. `millis()` is Timer0 on the ATmega328P.
- **Plugin session handshake:** before `IN_TRANSMISSION` the identifier bytes are decoded by polling. A late byte after a complete one is a slow sender, not an abort — plugins do their own setup between `PROT_StartTalking` and their first command (WavPlayer ~2.3 ms; CvdPlayer clears its bitmaps, ~125 ms, after `PROT_OpenFile`), and with the screen on badlines stretch the 1.85 ms bit gap to ~2.03 ms. Only `PROT_SendFileName` sends with a shorter pause between bits (~0.2 ms): a name always comes in `IN_TRANSMISSION`, where the `/IO2` interrupt decodes; never use it for the handshake or a command byte. `ReceiveHandler()` therefore waits `BIT_NEXT_WAIT_US` (4 ms) for the next bit, keeps the identifier progress at a byte boundary, and restarts the 200 ms stale timeout at the third identifier. After a plugin launch `LoadAndLaunchOpenedFile()` polls for the handshake for 250 ms, longer while an identifier is still arriving, and only then logs: a plugin that spends that time before `PROT_StartTalking` has its handshake decoded by the main loop instead.
- **Launch checks come before `SUCCESSFUL`:** after it the menu blanks the screen and waits at `JMP *` for the reset, so a refusal has to come first. `CheckLaunchable()` (`CartApi.cpp`) accepts a CRT that fits one ROML (type 0 or REX Utility, 12) or Ultimax slot and a PRG the RAM loader can place. The loader writes whole 256-byte pages from the load address, padding the last with zeros, while its NMI vector ($0318) and the launcher in the cassette buffer ($033C + `stub_len`) are live: a PRG needs a data byte, a load address at or above the launcher's end, and a padded last page that ends by $FFFF.
- **One launch sequence:** the menu, the error screen, a PRG or CRT and a Koala picture all go out as `StartBurst()`, the data, `EndBurst()` (`CartApi.cpp`). Interrupts are off in between, except inside `TransmitFileBytes()`. If a read fails, `EndBurst(false, ...)` holds the C64 in reset, and the caller has to show the error screen.
- **WAV and CVD files are checked before their plugin starts:** `COMMAND_GET_MEDIA_PATH` opens the chosen file and refuses what the plugin cannot play, while the menu can still say why: `UNSUPPORTED_WAV` ($16) for a WAV that is not 8-bit mono PCM at 10400-11600 Hz, `INVALID_CONTENT` for a damaged one or a CVD that is not CVD2. `FindWavSamples()` walks the RIFF chunks. `PROT_GetInfoForFile` hands the start and the number of the samples to WavPlayer (`INFO_WAV_START`, `INFO_WAV_LENGTH`), so tags are never played.
- **SID files:** `CheckSid()` (`CartApi.cpp`) accepts a PSID with a play address and data from `$0800` to `$FFFF`; RSID, BASIC, MUS and play address 0 answer `UNSUPPORTED_SID` ($17). SidPlayer takes the file through the video stream. `Resident.s`, the part that stays while the tune plays, is assembled twice, a page apart: the bytes that differ are address high bytes, so it moves to any four pages the tune leaves free (below `$8000` or `$C000-$CFFF`). It uses no interrupt and, while the tune plays, no zero page: it polls CIA1 timer A for the play calls and CIA2 timers A/B for the clock. A CIA2 NMI nobody acknowledges blocks RESTORE. For a tune with a second SID (header `$7A`) `SecondSid.s` asks an ARM2SID which channel answers at its address (`II`: L or R) and tests OSC3 there otherwise; if no SID of its own answers and the chip is an ARM2SID, it maps the other channel there (commands from the maker's `sidapi.h`, saved to the chip's RAM with `$C0 E`, never to flash with `$CF E`). That takes 1.3 s, longer than the stream waits, so the plugin then opens a new session, seeks to 0 and starts the stream again (`AGAIN`). `SidModel.s` sets an ARMSID to the tune's model (6581 or 8580, never saved); the resident part sets the old one again when a key ends the tune, SEL does not. All of that has to fit between two chunks of the stream, i.e. in 300 ms.
- **Shared plugin parts (`EasySD/Plugins/Common/`):** `Screen.s` (the menu's frame and colours, `PRINT`), `SidDetect.s`, `ArmsidSet.s` (an ARMSID's model; needs `.enc "mixed"`), `Restore.s` (RESTORE off), used by WavPlayer and SidPlayer. WavPlayer's ARM2SID line sets a chip that is not on 8580 to it, between hiding the display and `PROT_Stream`, and sets it back in `STOP_PLAYBACK`; SEL does not. A chip on 8580 gets no command at all. Never set Digifix, and never save settings to the chip.
- **Koala pictures are PRGs:** a PRG of exactly 10003 bytes with load address $6000 is a Koala Painter picture. `IsKoalaPrg()` (`CartApi.cpp`) sends it to `KOAPLUGIN.PRG` in one two-file transfer (picture to $2000, plugin to $4800, right behind it, both read from the card during the burst, the plugin at most $1000 bytes) instead of the RAM loader, for a launch by index or by name. The firmware listens afterwards: a key on the picture opens a session and asks for the menu. `.KOA` is no longer an entry type ($08 stays unused); the menu shows such files as not supported.
- **Menu/firmware pairing:** the firmware sends `EASYSD.PRG` only if its signature at $0811 ("EASYSD", `EASYSD_API_VERSION`, end address) matches. Otherwise, and when the card or the read fails, a short SEL shows the embedded `BootError.s` screen. Bump `EASYSD_API_VERSION` in `EasySD.inc` whenever the menu and the firmware must be updated together. `build.py` exports the signature and patch offsets to `FlashLib.h`.
- **No active EEPROM persistence:** the current firmware does not use the Nano's internal EEPROM for boot, menu navigation, or last-directory restore. Treat any remaining EEPROM references as stale or legacy code unless reintroduced deliberately.
- **Video stream (CvdPlayer):** `COMMAND_VIDEO_STREAM` sends the open file in 200-byte chunks (`VIDEO_CHUNK`, the two halves of the 400-byte stream buffer), each after a `VIDEO_READY` ($5A) marker; while the next half is still being read from the card, the AVR answers `VIDEO_BUSY` ($00) and the player strobes again. The player reads 14+ cycles after each `$DF00` strobe, 18 cycles a byte: at 15 pictures/s that is ~96% of the C64, so every card stall is time it barely wins back. The stream ends `VIDEO_TIMEOUT_MS` (300 ms) after the last strobe, on SEL or on a C64 reset.
- **SRAM overlay:** IO2 (WAV) streaming, video streaming, and command argument buffers share a single union (`sharedBuf` in CartApi.cpp). These are mutually exclusive at runtime, so `max(400, 400, 130) = 400 B` instead of `930 B` (the WAV stream's two 200-byte halves, ~18 ms each at 10947 Hz). Never add a new static buffer without checking the SRAM budget.
- **Flash budget** (measured, 2026-12-22): Release 24944 B / 32768 B (76%, 7824 B free), RAM 1452 B (596 B free). Debug 28400 B (86%, 4368 B free), RAM 1462 B (586 B free). The ceiling is the full 32 KB, not the Nano board's 30720 B: that limit reserves 2 KB for Optiboot, and EasySD has no bootloader (`ARDUINO_FLASH_MAX` in `build.py`). An image above 30720 B therefore only works when flashed with `arduino-upload-isp`, whose chip erase also clears the stock Nano lock bits. The embedded start-up error screen (`BootError.s`, 722 B) is part of both. Debug is the tight one — the SdFat 2.3.0 LFN code is ≈4 KB heavier than the legacy 1.x copy that used to ship in `Arduino/libraries/`. Re-measure with `python Tools/build.py arduino-compile [--debug]` rather than trusting this line.

## Key File Locations

| File | Purpose |
|------|---------|
| `EasySD/Loader/CartZpMap.inc` | Zero Page allocation (single source of truth) |
| `EasySD/Loader/SystemMacros.s` | Tier 1 macros (auto-included via CartLib.s) |
| `EasySD/Loader/APIMacros.s` | Tier 2 macros (explicit include required) |
| `EasySD/Loader/CartLibHi.s` | High-level C64 APIs (files, directories, launches, streams) |
| `EasySD/Loader/CartLibStream.s` | Head of the include chain: the file plugins and the menu include |
| `EasySD/Menu/EasySD/EasySDMenu.s` | Main menu program |
| `EasySD/Menu/EasySD/petmate frame.asm` | PETMATE frame export (edit in PETMATE, re-export here); SidPlayer takes its frame from the same picture |
| `EasySD/Menu/BootError/BootError.s` | Start-up error screen embedded in the firmware (no card, not FAT, missing/wrong EASYSD.PRG, read error) |
| `Arduino/EasySD/EasySD.ino` | Arduino entry point |
| `Arduino/EasySD/CartApi.cpp` | Command routing (register new commands here) |
| `Arduino/EasySD/DirFunction.cpp` | Directory navigation, `currentPath[64]` |
| `Arduino/EasySD/EasySDLog.h` | Logging macros, category enable flags (`LOG_ENABLE_*`) |
| `Arduino/EasySD/EasySDLog.cpp` | Log backend: polled TX-only UART + shared `[LEVEL][CAT]` tag table |
| `Tools/build.py` | Unified build system |
| `GEMINI.md` | Detailed AI developer guide (SdFat patterns, error codes, ZP rules) |
| `docs/DEBUG_TOOLING.md` | Serial-log wiring, USB back-power hazard, logic-analyzer capture plans |
| `docs/NEXT_STEPS.md` | Working plan: current status, next step, ranked backlog, dead features |

## Serial Debug

Baud rate: 57600. Log format: `<millis> [LEVEL][CATEGORY] message` (e.g. `363 [INFO][DIR] Changed to ROOT`, `7264 [ERR ][DIR] chdir FAIL PLUGINS`); `millis()` stands still while a transfer burst runs with interrupts off. Categories: `SYS`, `SD`, `DIR`, `FILE`, `STREAM`; errors carry the level `ERR`. Enable with `arduino-compile --debug` (or `arduino-upload-isp --debug`). Category compilation is controlled by `LOG_ENABLE_*` flags in `EasySDLog.h`, and `Tools/build.py` overrides them for debug builds: SYS/SD/DIR/FILE/STREAM are on. The debug build also pulses D0 at fixed events (`TRACE_*` in `EasySDLog.h`) for the logic analyzer; `python Tools/build.py harness --debug --trace` decodes them. Every refused command logs `reply error $xx` (the codes in `CartApi.h`). A WAV or CVD stream logs nothing while it runs, as a line would hold up the refill; when it is over it logs why it ended, how many buffer halves the card delivered late and the slowest refill (`docs/DEBUG_TOOLING.md` section 1.3). Never log while the receiver is between IDLE and IN_TRANSMISSION: identifier bits are decoded by polling `ReceiveHandler()`, and a ~5 ms polled UART line drops them. Real-hardware serial debug is the supported workflow: run `deploy-serial-debug.bat`, then `python Tools/build.py arduino-monitor COM4`.

**Do not use the Nano USB port for cold-boot testing.** Cartridge port pin 2 (+5V) is tied directly to the Nano `5V` pin, so USB VBUS back-powers the whole C64 5V rail and the machine half-starts (ghost screen) even with its own PSU off. Use an external USB-TTL adapter on TX + GND only, VCC not connected. See `docs/DEBUG_TOOLING.md`.
