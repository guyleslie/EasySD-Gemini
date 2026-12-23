# EasySD

> Load programs and media files on your Commodore 64 straight from an SD card.

EasySD is a DIY expansion cartridge for the Commodore 64. An Arduino Nano reads FAT-formatted SD cards and streams file data to the C64 via NMI pulses. A 512 Kbit ROML chip handles cartridge autostart, the cold-boot sequence, and the NMI byte-transfer handler that receives every file byte from the Arduino. The interactive menu and plugins are `.PRG` files on the SD card, loaded at runtime.

![EasySD v3 PCB](PCB%20EasySd%20v3%20.png)

*EasySD v3 PCB — Arduino Nano (top), 512 Kbit ROML socket (centre), MicroSD slot (top-left), SEL button (top-right), C64 expansion port edge connector (bottom).*

---

## Features

- Browse folders and load `.PRG` programs directly from SD card — a typical 50 KB game loads in about 4 seconds
- Plugin system for additional file types — loaded on demand
- Supported file formats: `.PRG` (programs; Koala pictures saved as PRGs open in the Koala viewer), `.CRT`, `.WAV` (audio), `.SID` (PSID tunes), `.CVD` (CVD video)
- FAT16 / FAT32, any SD card capacity, long filenames supported
- C64 boots normally to BASIC
- Short press MENU/RESET (SEL) button → open menu, in the folder the last program or media file was started from; long press → return to BASIC
- SID player with the title, author and release, the elapsed time, song selection and detection of the SID chip
- Pictures, sound and video go back to the menu on RUN/STOP, SPACE or RETURN, and sound and video also at their end

---

## Hardware

| Component | Notes |
|-----------|-------|
| EasySD PCB | EasyEDA design |
| Arduino Nano 3.x | ATmega328P, 5 V |
| MicroSD card adapter (5 V) | Standard SPI module |
| Cartridge ROML chip, 512 Kbit | AT27C512R-45PU or M27C512 |
| 100 nF ceramic capacitor | At SD module VCC/GND pins |
| 5 mm LED + 220 Ω resistor | Power indicator |
| Tactile pushbutton | SEL / long-press BASIC |
| 10–100 µF electrolytic capacitor | Optional, at SD module VCC/GND |

![EasySD Schematic v3](Schematic%20EasySD%20v3.png)

---

## SD Card Layout

```
SD:/
├── EASYSD.PRG          ← C64 menu, loaded on SEL press
├── PLUGINS/
│   ├── KOAPLUGIN.PRG   ← Koala viewer for Koala pictures saved as .PRG
│   ├── WAVPLUGIN.PRG   ← WAV audio player
│   ├── SIDPLUGIN.PRG   ← SID player
│   └── CVDPLUGIN.PRG   ← CVD video player
├── GAMES/
│   └── MYGAME.PRG
└── MUSIC/
    └── SONG.WAV
```

FAT16 or FAT32. Directory and media paths fit in 63 bytes including the leading slash. The menu displays the first 31 bytes of each name and selects the full entry by its FAT index.

WAV files must be 8-bit mono PCM at about 11 kHz (10947 Hz is exact); `Tools/wavtoeasysd.py` converts other audio. The menu names a file it cannot play. The player shows the SID it found and starts on the output mode that suits it. On an ARMSID or ARM2SID the `SID 8-bit, ARM2SID` mode sets a chip that is on 6581 to 8580 while it plays, and back when a key or the end of the file stops it; after SEL the chip stays on 8580 until the next power-up. Nothing is saved in the chip. The mode was measured with Digifix at 0% by software; the player does not change that setting.

SID files must be PSID tunes with their own play routine that load at `$0800` or above: most of the music taken from games and demos. RSID and BASIC tunes are refused for now. `.`, `+` or cursor right plays the next song of the file, `,`, `-` or cursor left the one before. A tune written for two SIDs looks for the second one at the address it needs and says whether it is there. An ARM2SID is set up for it by itself, if its wires allow the address (A5 for `$D420`, A8 for `$D500`, IO for `$DE00`); its own settings are back after the next power-up. An ARMSID or ARM2SID is also set to the model the tune was written for (6581 or 8580) while it plays, and set back when a key ends it; after SEL it keeps that model until the next tune or power-up.

**Update the Nano firmware and EASYSD.PRG together.** They must come from the same release. An older menu or firmware produces the version error screen. This update leaves the cartridge EPROM unchanged.

---

## Getting Started

### Prerequisites

| Tool | Install |
|------|---------|
| Python 3.7+ | [python.org](https://python.org) |
| 64tass | [sourceforge.net/projects/tass64](https://sourceforge.net/projects/tass64/) — add to PATH |
| petcat (VICE) | [vice-emu.sourceforge.io](https://vice-emu.sourceforge.io/) — add to PATH |
| arduino-cli | `winget install Arduino.ArduinoCLI` |

### First-time setup

```bash
python Tools/build.py arduino-setup   # install Arduino libraries
```

### Build everything

```bash
python Tools/build.py release
```

Build outputs:
- `EasySD/build/release/sd-content/` — `EASYSD.PRG` + `PLUGINS/*.PRG` ready to copy to SD card (`EASYSD.PRG`, `PLUGINS/`, and plugin PRGs are marked hidden on Windows)
- `EasySD/build/IRQLoaderRom.bin` — image to program into the ROML chip
- `EasySD/build/upload/` — Arduino firmware files

### Flash the Arduino

ISP programmer required (e.g. USBtinyISP). USB serial upload is intentionally unsupported — a bootloader startup window breaks the EasySD cold-boot sequence.

```bash
python Tools/build.py arduino-upload-isp

# Blank or bricked chip (slow SCK, ~8 min):
python Tools/build.py arduino-upload-isp --isp-sck 100
```

### Program the ROML chip

Write `EasySD/build/IRQLoaderRom.bin` to the AT27C512R-45PU or M27C512 using a TL866 or compatible EPROM programmer.

### Deploy SD card content

```bash
python Tools/build.py sd-deploy D:   # copy built files to SD card at drive D:
```

On Windows, deploy keeps `EASYSD.PRG`, `PLUGINS/`, and plugin PRGs hidden after copying so normal users do not see or launch the runtime support files from the EasySD menu.

---

## PC integration tests

The [EasySD test harness](Tools/harness/README.md) runs the compiled Nano firmware, cartridge EPROM and C64 software together on a virtual PAL C64 with an in-memory FAT16 or FAT32 card. The 33 scenarios cover cold boot, keyboard scanning, directory and media selection, file transfers, playback timing and recovery from missing or damaged SD data. Run `python Tools/build.py harness --scenario timing --trace` to check power-on sequencing, the WAV sample clock and the CVD raster transfers. It uses Node.js 22 or 24, the build tools above and local C64 ROMs from VICE. No board, programmer or physical SD card is needed.

```bash
npm ci --prefix Tools/harness --ignore-scripts  # once per checkout
python Tools/build.py test                     # host tests for sorting and the IO2 queue
python Tools/build.py harness --scenario all   # rebuild and run the complete release suite
python Tools/build.py harness --debug --trace --scenario all
```

## Build Reference

```bash
python Tools/build.py release                   # full build (C64 + Arduino)
python Tools/build.py release --skip-arduino    # C64 side only
python Tools/build.py arduino-compile --debug   # debug firmware (serial logging)
python Tools/build.py arduino-monitor COM4      # serial monitor, 57600 baud
```

---

## Architecture

EasySD has two cooperating halves:

**Arduino firmware** (`Arduino/EasySD/`) — SD card access, directory state, file streaming. ATmega328P, 2 KB SRAM.

**C64 software** (`EasySD/`) — 6502 assembly (64tass). ROML chip holds the boot stub and NMI transfer handler. The menu and all plugins are `.PRG` files on the SD card.

| Transfer path | Rate | Used for |
|---------------|------|----------|
| NMI line | ~16 KB/s | PRG loading |
| IO2 streaming | ~11 KB/s | WAV playback |
| IO2 video streaming | ~48 KB/s (15 pictures/s) | CVD playback |

---

## Credits

EasySD Gemini builds on the original **IRQHack64** project by **I.R.on**, carrying the concept forward with further development, optimizations, and hardware refinements.

Hardware and firmware: **GuyLeslie** (2025–2026)

---

## License

See [LICENSE](LICENSE).
