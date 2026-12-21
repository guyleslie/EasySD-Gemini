# EasySD Gemini - Developer Assistant Guide (GEMINI.md)

This document is for AI assistants working on the EasySD project. It covers rules, patterns, and
constraints that are not obvious from the code. Always check the code itself — this file describes
*why* things are done a certain way, not just what they are.

- **Current Version**: Post-v3.1.3 / v0.5-era firmware baseline (BASIC-first cold boot, PCB v3, 2026-04-18)
- **Current stable hardware baseline**: boot to BASIC ✅, SEL -> menu ✅, directory navigation ✅, PRG loading ✅
- **Current plugin status note**: WavPlayer, CvdPlayer and KoalaDisplayer work on real hardware (2026-12-20). PetsciiDisplayer was removed from the tree (`41b6a8f`). EasySD does not support multi-disk games. For current status, the ranked backlog and what to do next, `docs/NEXT_STEPS.md` is the plan of record; this file describes patterns, not status.

---

## C64 Development Rules (64tass)

### 1. Linear Include Chain (no include guards in 64tass)
Always include the **highest-level wrapper** required by your code. Lower levels are transitively included.

```
CartLibStream.s → CartLibHi.s → CartLib.s → CartLibCommon.s → System.inc / EasySD.inc
```

Most plugins only need `CartLibStream.s`. Do NOT include multiple levels — it causes duplicate definition errors.

### 2. Macro Tiers — Critical Distinction

**Tier 1 — `SystemMacros.s`** (auto-included via CartLib.s line 16):
- `#SETBANK`, `#WAITFOR`, `#WAITVALUE`, `#SAVEREGS`/`#RESTOREREGS`, `#READCART`, `#READCART_MODULATED`, `#EXITKEY_INIT`/`#EXITKEY_POLL` (RUN/STOP, SPACE, RETURN from the CIA1 matrix)
- Forward-referenceable: plugins can use them before CartLibStream.s is included (multi-pass assembly)
- 64tass macros ARE forward-referenceable in practice (verified)

**Tier 2 — `APIMacros.s`** (must be explicitly `#include`d at top of any file that uses them):
- `#OPENFILE`, `#GETFILEINFO`, `#EXTRACTFILESIZE`, `#CLOSEFILE`, `#SETADDR`
- Kept separate from SystemMacros.s to avoid duplicate macro errors (64tass fatal on duplicates)
- `SETADDR` is in APIMacros.s ONLY — not in SystemMacros.s

### 3. Naming Convention — PROT_ prefix
All CartLib function names use `PROT_` prefix (renamed from `IRQ_` in Sprint 16):
- `PROT_ExitToMenu`, `PROT_StartTalking`, `PROT_EndTalking`
- `PROT_OpenFile`, `PROT_CloseFile`, `PROT_GetInfoForFile`
- `PROT_DisableDisplay`, `PROT_HideDisplay` (also waits until the last picture is over: use it before drawing), `PROT_EnableDisplay`, `PROT_WaitBorder`
- ZP variables (`ZP_IRQ_*`) and `ROM_IRQ_HANDLER` intentionally kept with `IRQ_` prefix — they are NOT CartLib functions

### 4. Zero Page Usage — Single Source of Truth: `CartZpMap.inc`
All ZP labels use `ZP_` prefix. Never invent ZP addresses — always use the labels.

| Addresses | Reserved for | Notes |
|-----------|-------------|-------|
| `$64-$77` | Low-level communication | ZP_IRQ_DATA_LOW/HIGH, ZP_IRQ_STATUS |
| `$80-$87` | LoadFileBySize — **strictly reserved** | ZP_LF_SIZE0..3, ZP_LF_PAYLOAD_LO/HI — NEVER reuse |
| `$8B-$8E` | Menu filename/extension temps | `ZP_MENU_EXT_DOTPOS`, `ZP_MENU_EXT_CH0..CH2` — owned by `PRINTASCIIFILENAME`. No handler touches this range; plugins may reuse it |
| `$90-$95` | StreamLargeFile | ZP_STREAM_TARGET_ADDR_LO/HI, ZP_STREAM_BYTES_REMAIN_0..3 |
| `$FB/$FC` | NAMELOW/NAMEHIGH — nav indirect pointer | **NEVER use as temp** (SL_COLOR bug precedent) |
| `$FD/$FE` | COLLOW/COLHIGH — color RAM indirect pointer | **NEVER use as temp** |

Plugin-specific temporaries: use `$FB-$FE` range carefully. These are documented as "plugin range" but $FB/$FC/$FD are dangerous.

### 5. Plugin Conventions
- Entry: save VIC + CPU state (`SAVESTATE` pattern)
- Exit: `JSR PROT_ExitToMenu` inside a session (`PROT_StartTalking` first after a stream; never after `PROT_EndTalking`). The media plugins leave on RUN/STOP, SPACE or RETURN and at the end of their media.
- Error handling: `ERROR_GATE` macro after file operations
- File loading: `LoadFileBySize` (via CartLibHi.s)
- Audio streaming: `JSR PROT_Stream` call (SafeStream dead abstraction was removed; `IRQ_Stream` only in `_archive/`)
- Location on SD card: `/PLUGINS/<EXT>PLUGIN.PRG` (e.g. `/PLUGINS/WAVPLUGIN.PRG`)
- Extension dispatch: `Filename.s` extracts extension → builds plugin path deterministically

### 6. Screen Code vs PETSCII vs ASCII — Critical Distinction
- **Screen RAM** needs screen codes: A-Z = `$01-$1A`, inverted = OR `$80`
- **PETSCII uppercase** A-Z = `$41-$5A` (completely different range — gives graphics chars in screen RAM)
- `.TEXT "ABC"` with `.enc "none"` outputs ASCII ($41,$42,$43) — wrong for screen RAM
- Fix: wrap screen data with `.enc "screen"` / `.enc "none"`
- Lowercase ASCII `$61-$7A` → screen codes `$01-$1A` via `SBC #$60` (NOT `SBC #$20`)
- PETMATE exports `!byte` values as screen codes (not PETSCII)

### 7. Binary Equivalence Refactor Rules
- Before any refactor: `cp file.prg /tmp/baseline.prg`, after: `cmp /tmp/baseline.prg file.prg && echo IDENTICAL`
- `#GETFILEINFO` CANNOT replace partial sequences where another instruction (e.g. `JSR PROT_DisableDisplay`) splits the pointer-setup from `LDY+JSR` — use `#SETADDR` + manual `LDY/JSR` instead

---

## Key C64 APIs

### LoadFileBySize (CartLibHi.s)
Standard way to load file content (max 64KB):
1. `#GETFILEINFO buffer_addr` — retrieves FAT directory entry (32 bytes); file size at offset 28..31
2. `#EXTRACTFILESIZE source_buf, dest_zp` — copies 4 bytes to ZP_LF_SIZE0..3
3. Set target address: `LDA #<dest` / `STA ZP_LF_PAYLOAD_LO` / `LDA #>dest` / `STA ZP_LF_PAYLOAD_HI`
4. `JSR LoadFileBySize`

### P2TK — Phase 2 Transfer Kernel (KernalBridge.s)
For PRGs that load into `$C000+` (trigger: `ENDADDRESS > $C002`):
- Phase 1: LoadFileBySize to `$C000`
- Phase 2: BVC stub at `$033B`, NMI→`$80AF`, `$01=$34` (all RAM)
- Phase 3 (if Phase2_pages=64): P3_HANDLER at `$036A` intercepts `$FFFA-$FFFF` → TAIL_BUF (`$03BB`)
- Data tables at `$C003`/`$C02A` (KernalBridge gap, always-readable RAM)
- No `CLOSEFILE` — intentional (file must stay open during P2TK)
- **Known issue**: MAIN + functions span `$C700-$D113`, with `$D000-$D113` in I/O space. Code execution from `$D000+` unreliable when `$01=$37`. Needs fix (shrink code below `$CFFF`).

---

## Arduino Firmware

### Architecture
- **Entry point**: `Arduino/EasySD/EasySD.ino` — setup/loop, SD init (3 attempts). IRQHack64-style cold boot: AVR does NOT hold C64 `/RESET`; the C64 cold-boots from its own RC reset while AVR initializes SD in parallel.
- **Command routing**: `CartApi.cpp` — all COMMAND_* handlers; new commands registered here
- **Directory navigation**: `DirFunction.cpp` — `currentPath[64]`, relative-path navigation
- **C64 communication**: `CartInterface.cpp` — NMI transfer, IO2 ISR, software serial receive
- **Pin definitions**: `CartInterface.h` — IO2=D3(INT1), EXROM=D2(PD2), NMI=D8, RESET=D9, SEL=A6, STATUS_LED=A7

Current firmware behavior from source:
- Cold boot is IRQHack64-style: `IOSetup()` drives `/RESET` HIGH from the start (no AVR-held reset). The C64 cold-boots to BASIC on its own ~50 ms RC reset; AVR runs `delay(300)` + SD init + `cartApi.Init()` in parallel. By the time the user can press SEL, runtime is ready.
- `TransferMenu()` is called only on explicit short `SEL` press, not automatically at boot.
- `CartApi::Init()` resets directory state via `dirFunc.ReInit()`, which also counts the root entries.
- A short SEL opens the menu in the directory of the last launch: `TransferMenu()` calls `dirFunc.Reopen()`, which walks there again from the root, and falls back to the root if it can no longer be entered. A card that `recoverSD()` initialized again starts at the root. The menu asks for page `DIR_PAGE_LAST` and gets the page it was left on, with the cursor row in the last byte of the answer.
- The menu shows its title picture only on the first start after power-up: the last byte of the transfer header (`ZP_MENU_TITLE_SHOWN`, `$72`) is 1 on every later one.
- After a launch transfer the firmware closes the file and hides the cartridge. It listens again only after a plugin launch, for the plugin's handshake.

### PRG File Loading (ROML loader + RAM launcher)
Every `.PRG` started from the menu, the menu itself and the plugins take the same path (`LoadAndLaunchOpenedFile()`, `SendMenuImage()`):
1. `CheckLaunchable()` runs before the firmware answers `SUCCESSFUL`; a refusal leaves the menu up with the reason on the status line. A PRG needs at least one data byte, a load address at or above the launcher's end (`$033C + stub_len`), and a zero-padded last page that ends by `$FFFF`: the loader writes whole 256-byte pages while its NMI vector (`$0318`) and the launcher are live. A plugin that fails the check is reported as `PLUGIN_DAMAGED`.
2. The AVR resets the C64 into the ROML loader (`IRQLoader.65s`, burned into the EPROM: changing it means a new EPROM), waits 200 ms (300 ms for the menu), then sends by NMI a 10-byte header (launch address, page count, start, end, type, NMI routine), the 256-byte launcher (`LoaderStub.65s`, padded with spaces, to `$033C`), then whole pages from the load address.
3. The launcher sets `$2D`, `$2F` and `$AE` to the end address, restores the NMI and IRQ vectors, `$01=$37`, the display and device 8, then:
   - load address `$0801`, or a hybrid below it whose range reaches `$0809` with the SYS token at `$0805`: relink (`$A533`), CLR, RUN. As after LOAD, a hybrid needs a zero at `$0800`;
   - type `TYPE_CARTRIDGE` selects CBM80 or Ultimax according to the CHIP address.
   - a PRG at `$80xx` with the CBM80 signature at `$8004`, i.e. a ROML image
     saved as a PRG, takes the same CBM80 path as a CRT.
   - other machine-code PRGs jump to the load address. At `$A000–$BFFF` or
     `$E000–$FFFF` the launcher uses `$01=$35`, at `$D000–$DFFF` it uses `$34`.
     These banked entries begin with IRQs masked.
4. The `prg-types` scenario measures NMI timing for each build. `prg-banks`
   runs machine code starting at `$8000`, `$A000`, `$D000` and `$E000`, then
   a 4 KB ROML CRT and a ROML image saved as a PRG at `$8000`.
5. The launcher may take at most 192 bytes (`$033C-$03FB`); it is 192 now,
   and the assembler stops at the limit.


### CRT File Loading (RAM-copy cartridge launch)
EasySD can launch a limited set of `.CRT` cartridge image files directly from the SD card. This is not cycle-accurate cartridge emulation: `LoadAndLaunchOpenedFile()` streams the CRT ROM bytes into C64 RAM, then `LoaderStub.65s` jumps into a RAM-copy launch path.

**Mechanism:**
1. Arduino detects `.crt`/`.CRT` extension and treats it as `TYPE_CARTRIDGE`.
2. `IsSupportedCrt()` has checked the image before the menu was answered: one CHIP packet, type 0 up to 8 KB at `$8000` or page-aligned and ending at `$FFFF` from `$E000` up, or type 12 (REX Utility) up to 8 KB at `$8000`. The load address comes from the CHIP packet header bytes 76–77 (big-endian: `high` at 76, `low` at 77).
3. ROM data is streamed from file offset 80 (64-byte CRT header + 16-byte CHIP header) to the C64 and written to RAM at the load address. C64 writes always reach underlying RAM even with EXROM low.
4. `cartInterface.DisableCartridge()` is called **immediately** after the NMI transfer (before `workingFile.close()`), raising EXROM within ~30 µs. The ROML is gone before the launcher checks CBM80 at `$8004`, and a RAMTAS run by the cartridge or the KERNAL finds the full 64 KB RAM.
5. **CARTRIDGE branch** (`LoaderStub.65s`, load high byte `$80`): for a CRT, and for a PRG at `$80xx` that carries the signature, run the KERNAL reset prologue and call its CBM80 check at `$FD02`. On a match, clear the signature byte at `$8004` in RAM and jump through `($8000)`. This prevents a second launch on reset. A missing signature falls back to `$FCE2`. Carts that inspect or restore their own signature may behave differently.
6. **ULTIMAX_CART branch** (`LoaderStub.65s`, load high byte `>= $E0`): `SEI`, then `$01=$35` (RAM at `$E000–$FFFF`, I/O at `$D000`, as in Ultimax mode), then a copy of `$F000–$FFFF` to `$3000–$3FFF`, then `JMP ($FFFC)` through the reset vector stored in received RAM. Until 2026-12-14 it set `$34`, which put RAM over I/O as well. In Ultimax mode the VIC reads `$3000–$3FFF` of its bank from ROMH `$F000–$FFFF`, where the MAX games keep their sprites and characters; out of Ultimax mode it reads RAM, so until 2026-12-17 those games showed noise where their sprites belong. The copy covers VIC bank 0, the one IOINIT selects.

**Supported CRT types:**
- Simple standard 8 KB (or 4 KB) ROML-only carts (hw_type=0, EXROM=0, GAME=1) with a CBM80 signature that tolerate running from RAM after transfer.
- REX Utility carts (hw_type=12): an 8 KB ROML that reading `$DF00-$DFBF` turns off and `$DFC0-$DFFF` turns on again. They start as type 0 ones; a function that turns the ROM off to use the RAM under it overwrites its own code, because on EasySD that RAM is the code. All nine on the card start on hardware (2026-12-20): Puma Copycard, Crack Modul, Emon, Final Coder, Happy Packer, Hires-Ripper, REX, TFG-Modul, TSI-Eprom. Their single functions were not tested.
- Simple Ultimax-mode CRTs (EXROM=1, GAME=0) with one ROMH image ending by `$FFFF` (8 KB at `$E000`, 4 KB at `$F000`) only when the code can tolerate the RAM-copy launch and does not depend on true GAME-low/Ultimax memory mapping after startup.

**Known limitations:**
- **16 KB cartridges** (EXROM=0, GAME=0): require GAME pin pulled low — EasySD PCB has only EXROM wired. Fundamentally unsupported with current hardware. Copied to RAM with `$01=$36` they would not run either: the ten checked (2026-12-17) all call IOINIT (`$FDA3`/`$FF84`), which sets `$01=$E7` and maps BASIC back over their upper half. The ten such files on the card were also cut short: the CHIP header says 16 KB, the file holds the first 8 KB, and the code jumps into the missing `$A000-$BFFF`.
- **Epyx FastLoad** (hw_type=10): its loader runs from the last ROM page in the IO2 window (`$DF00`), which EasySD cannot supply.
- **Utility/monitor carts** that rely on an indirect RAM jump vector set up by Kernal init (e.g. 64MON uses `JMP ($A000)` where `$A000` holds an uninitialised value): incompatible with the RAM-copy approach.
- **Carts that run RAMTAS and then continue executing ROML**: ASSEMBLM.CRT has CBM80 and cold-starts at `$801C`, but it calls `JSR $FD50` and then `JSR $800C`. On a real cartridge `$800C` is still ROM; in EasySD RAM-copy mode `$FD50` can wipe the copied `$8000-$9FFF` image, so it falls through/fails.
- **True Ultimax games that depend on GAME-low mapping**: EasySD v3 does not wire GAME and cannot keep a CRT image visible as ROM. The launcher gives a MAX game its I/O (`$35`) and the VIC its ROMH window (the `$3000` copy); what remains different is that the CPU reads and writes RAM at `$1000–$7FFF` and `$A000–$CFFF`, which are open in Ultimax mode. AVENGER.CRT (EXROM=1/GAME=0, load `$E000`, reset vector `$E035`) was filed here after a test with the `$01=$34` launcher, which hid I/O; retest it with the current launcher before taking it as the GAME limit.
- **Non-type-0 hardware types** (Ocean, EasyFlash, Action Replay, etc.): require custom bank-register init; not handled.
- **No CBM80 signature** (ROML carts only): Kernal cold reset falls through to BASIC. Symptom: `READY.` prompt instead of game. A direct-vector fallback was tested conceptually but not retained because it does not address the observed ASSEMBLM/AVENGER failure modes and would add code for uncertain compatibility.

There is no dedicated plugin for CRT files; the loader path is a first-class feature baked into `CartApi.cpp` + `LoaderStub.65s`.

### Command Numbers (CartApi.h)
```
COMMAND_OPEN_FILE=2, COMMAND_CLOSE_FILE=3, COMMAND_READ_FILE=78
COMMAND_GET_INFO_FOR_FILE=8, COMMAND_GET_PATH=9
COMMAND_READ_DIR=10, COMMAND_CHANGE_DIR=11
COMMAND_STREAM=25, COMMAND_VIDEO_STREAM=26, COMMAND_READ_NEXT_CHUNK=27
COMMAND_END_TALKING=30, COMMAND_EXIT_TO_MENU=31
COMMAND_CHANGE_DIR_INDEX=33, COMMAND_GET_MEMORY_STATUS=34, COMMAND_GET_MEDIA_PATH=35
```

### Memory Constraints (ATmega328P — CRITICAL)
- Flash usage is 27844 B in release and 31516 B in debug out of 32768 B.
- Static SRAM usage is 1473 B in release and 1483 B in debug out of 2048 B.
- The harness reports the smallest observed stack margin for each scenario.
  The menu footer measures free SRAM at one instant during a status request.

**Never use:**
- `strtok()` — static buffer corruption
- Arduino `String` class — costs ~1700B flash
- Unbounded `strcpy()` — always validate buffer sizes
- Local arrays >64B — stack overflow risk

### SdFat 2.3.0 Patterns

The project bundles SdFat 2.3.0 in `Arduino/libraries/SdFat`; `Tools/build.py`
passes `--libraries Arduino/libraries` to `arduino-cli compile` so the build
is reproducible regardless of whatever the user has in their sketchbook.
LFN support is on by default in this build.

```cpp
// Directory navigation — MUST use relative paths from root
sd.chdir();           // return to root first
sd.chdir("DIRNAME");  // then relative step
sd.chdir("..");       // GoBack — never sd.chdir(absolutePath) for parent
// NEVER: sd.chdir("/DIRNAME") — fails on nested paths in 2.x

// File open/read
File f = sd.open("FILE.DAT", FILE_READ);  // FILE_READ is the canonical alias
while (f.openNext(&dir, O_READ)) { ... }  // 1-param openNext()
m_dirFile.openCwd();                       // sync handle to vol's CWD

// Write pattern
File f = sd.open("FILE.DAT", O_WRONLY | O_CREAT);
size_t wr = f.write(buf, len);         // returns 0 on failure (NOT -1, it's size_t)
if (wr == 0 || f.getWriteError()) { f.clearWriteError(); /* handle */ }
f.sync();   // CRITICAL: flush to SD — data lost without this
f.close();

// SD recovery (after any SD error)
dirFunc.CloseDirHandle();
delay(50);
sd.begin(chipSelect, SPI_FULL_SPEED);
cartApi.Init();   // root directory, page cache and menu position
```

**LFN → SFN resolution (CRITICAL, 2026-05-10)**: SdFat 2.x intermittently
fails for long file names with spaces/lowercase — `sd.open("pic b rambo.koa")`
returned a null File even though the entry was on disk; once it failed the
internal cache could poison subsequent `sd.chdir(LFN)` calls. The fix is to
always resolve the basename to its on-disk 8.3 SFN before any `sd.*` call:

```cpp
// In the C64-facing handlers (HandleInvokeWithName, HandleOpenFile,
// HandleDeleteFile, HandleDeleteDirectory):
char sfnBuf[16];                                   // 8.3 + NUL fits in 13
if (dirFunc.FindFileSFN(name, strlen(name),
                        sfnBuf, sizeof(sfnBuf))) {
  workingFile = sd.open(sfnBuf, FILE_READ);        // reliable
}
// Use FindDirSFN(...) for directories.
// ChangeDirectory(directory) already retries with FindDirSFN+SFN
// internally if the first sd.chdir(directory) fails.
```

`FindFileSFN` / `FindDirSFN` walk CWD with `openNext()` (which reads LFN
entries correctly), match the entire name ignoring ASCII case and call `getSFN()` on the matching entry. Names that
are already 8.3 (`ELITE.KOA`) round-trip identically.

**SPI speed**: `SPI_FULL_SPEED` for SD init and recovery. No reduced SPI speed profile is used.

### SD Error Codes
- `0x0D` = WRITE_DATA (card rejected write data — SPI noise)
- `0x19` = READ_TOKEN (bad read data token — SPI signal issue)
- `0x21` = WRITE_TIMEOUT (flash programming timeout)

### CartApi Conventions
- `GetArgumentsDynamic()` callers MUST null-terminate the filename buffer:
  ```cpp
  if (fileNameLength < MAX_ARGUMENTS_LENGTH) fileName[fileNameLength] = 0;
  else fileName[MAX_ARGUMENTS_LENGTH-1] = 0;
  ```
- Debug log format: `<millis> [LEVEL][CATEGORY] message` — e.g. `363 [INFO][DIR] Changed to ROOT`, `7264 [ERR ][DIR] chdir FAIL PLUGINS`
- Categories: `SYS`, `SD`, `DIR`, `FILE`, `PROTO`, `PRG`, `ERR`
- A line that needs data uses `LOGIV`/`LOGEV`: `LOGIV(DIR, "RD pg=%u cnt=%u", page, count)`. At most two values, each passed as `uint16_t`; `%s` takes a RAM string, `%S` a PROGMEM one, `%l` a 32-bit value wrapped in `LOG_U32()`. Never log inside a `noInterrupts()` burst: polled TX costs ~7 ms per 40-byte line. Never log inside a loop that polls `ReceiveHandler()` for a handshake either: identifier bits are decoded by that polling, so a log line drops them. Once IN_TRANSMISSION, the IO2 ISR assembles bytes into a 31-byte queue and a log line is safe (one byte takes 4 ms or more).
- `LOG_ENABLE_PRG` and `LOG_ENABLE_PROTO` are OFF by default

### Hardware Notes (PCB v3)
- **Pin swap vs breadboard**: IO2=D3 (INT1), EXROM=D2 (PD2). Previously IO2=D2/INT0. PIND bitmask: IO2→0x08
- **SEL button**: A6 (analog-only — no `digitalRead`). Debounced in `EasySD.ino` with separate press/release thresholds. Release at or before the 1000 ms threshold → `TransferMenu()`. Release strictly after 1000 ms → `ResetNoCartridge()`.
- **Cold boot policy**: IRQHack64-style — AVR does NOT drive `/RESET` LOW during startup. C64 cold-boots from its own RC reset; AVR initializes SD in parallel. Menu is not auto-loaded on cold boot. **Verified co-required**: parasitic loads on the C64 power rail (Pi1541, IEC2SD on uEliteBoard64 (uni64.com)) must be removed for a stable cold boot.
- **STATUS_LED**: A7 (NC on PCB — LED is hardware-driven from cartridge 5V rail, always on when powered)
- **EPROM address lines**: D4-D7 and A0-A3 select the EPROM page. The EPROM drives the C64 data bus when selected. The AVR keeps the page pins configured as outputs.
- **EXROM glitch prevention**: Set `PORTD |= _BV(PD2)` HIGH *before* `DDRD |= _BV(PD2)` output. Otherwise ~1-2µs LOW glitch causes C64 freeze via ROML assertion.
- **Transfer paths**: PRG loading uses NMI. WAV and CVD use the INT1 `/IO2` stream; CVD's video mode sends 200-byte chunks, each after a `VIDEO_READY` marker, or `VIDEO_BUSY` while the card is behind.
- **A5=IRQ, A4=PHI2**: A5 remains reserved. The firmware uses a settling delay and does not currently gate bus changes on PHI2.
- **Bench hardware caveat**: On the current repeatedly re-seated test unit, intermittent cartridge-edge or module-header contact can mimic boot/reset firmware faults. In addition, a Nano 3.x can still pass ISP write/verify and yet fail in EasySD runtime use; bench testing has already shown one long-used Nano that would no longer bring up the C64 screen in EasySD while another Nano with the same firmware worked correctly. If touching the cartridge changes startup behavior, or if swapping only the Nano changes the result, treat that as hardware integrity first.

### EEPROM
- Last-directory persistence is not an active feature.
- Power-up starts at root. SEL reopens the last launch directory while the Nano retains its state. Reinitializing the card returns to root.
- The MCU EEPROM is currently reserved for future use and must not be documented as a live boot/navigation dependency.

---

## Build & Test Quick Reference

```bash
python Tools/build.py release                    # full build (C64 + Arduino release artifacts)
python Tools/build.py plugins                    # plugins only
python Tools/build.py arduino-compile --debug    # Arduino debug firmware (SERIAL ON)
python Tools/build.py arduino-upload-isp --debug # ISP upload, debug firmware
python Tools/build.py arduino-monitor COM4       # serial monitor (57600 baud)
deploy-serial-debug.bat                          # C64 release + Arduino serial debug + SD copy
deploy-release.bat                               # full release deploy
```

**Serial debug**: real C64 + Arduino at 57600 baud. All output is event-driven `[LEVEL][CATEGORY]` log lines. The interactive `h`/`m`/`d`/`l`/`p`/`r`/`T`/`F`/`G`/`B` commands and the on-device self-test / protocol-test suites have been removed.

---

## Important File Paths

| File | Purpose |
|------|---------|
| `EasySD/Loader/CartZpMap.inc` | ZP allocation (single source of truth) |
| `EasySD/Loader/SystemMacros.s` | Tier 1 macros (auto-included via CartLib.s) |
| `EasySD/Loader/APIMacros.s` | Tier 2 macros (explicit include required) |
| `EasySD/Loader/Common/EasySD.inc` | EasySD-specific constants |
| `EasySD/Loader/Common/System.inc` | Standard C64 addresses and KERNAL vectors |
| `EasySD/Menu/EasySD/EasySDMenu.s` | Main menu (entry $0801) |
| `EasySD/Loader/Bridges/KernalBridge/KernalBridge.s` | P2TK PRG loader |
| `Arduino/EasySD/EasySD.ino` | Arduino entry point |
| `Arduino/EasySD/CartApi.cpp` | Command routing |
| `Arduino/EasySD/DirFunction.cpp` | Directory navigation |
| `Arduino/EasySD/CartInterface.h` | Pin definitions |
| `Arduino/EasySD/EasySDLog.h` | Logging macros + category flags |
| `Tools/build.py` | Unified build system |
| `docs/architecture/CARTRIDGE_PROTOCOL.md` | Protocol specification (accurate) |
| `docs/architecture/TIMING.md` | Transfer timing reference |
| `docs/plugins/` | Per-plugin documentation (updated Sprint 16) |
| `docs/arduino/PCB_BRINGUP_NOTES.md` | PCB v3 hardware bringup |

---

**Last Updated**: 2026-05-15 — CRT RAM-copy limitations clarified; ineffective direct-vector fallback removed
