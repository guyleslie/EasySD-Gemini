# SID recording tests

Measures how the WAV player's SID modes sound on a real C64, from a
recording of its audio output, and builds a lookup table for one SID.

Needs numpy and scipy, for example:

```powershell
python -m pip install --only-binary=:all: --target build/deps/audio-py --no-deps numpy==2.2.6 scipy==1.15.3
$env:PYTHONPATH = "build/deps/audio-py"
```

1. `make_test.py --variant D=FOREVER.WAV [--variant ...]` writes
   `build/SIDMeres/SIDMERES.WAV` and its manifest (`.json`, `.intent.u8`):
   sync markers, every input byte as a 342 Hz step against byte 128, sines,
   two seconds of silence and music excerpts of each variant (10947 Hz mono
   8-bit WAVs from `Tools/wavtoeasysd.py`).
2. Copy the WAV to the card, play it on the C64 in one mode and record the
   whole playback from a line input (WAV or FLAC, no Windows enhancements,
   peaks around -6 dB). Start the recording before the playback.
3. `analyze.py REC.wav` finds the playback in either channel, aligns it to
   the C64's sample clock and reports each byte's output level, THD+N of
   the sines, the idle noise and the music SINAD per variant, with skipped
   bytes and clicks. It writes `REC.analysis.json`.
4. `make_table.py REC.analysis.json --name NAME --out FILE.s` turns the
   measured levels of a recording played with Mahoney's 8580 table
   (`--played`) into a table for that SID: the measured `$D418` values
   sorted by level, the nearest for each of 256 even steps.
   `EasySD/Plugins/WavPlayer/Arm2SidTable.s` came from an ARM2SID in 8580
   emulation (2026-12-17).
