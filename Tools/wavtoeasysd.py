#!/usr/bin/env python3
"""
wavtoeasysd.py - Convert audio to WavPlayer-compatible format for EasySD

Converts any audio file to an 8-bit unsigned PCM mono WAV with a clean 44-byte
RIFF header — the exact format expected by the WavPlayer plugin.

Usage:
    python Tools/wavtoeasysd.py input.mp3 output.wav
    python Tools/wavtoeasysd.py input.mp3 output.wav --mode sid8
    python Tools/wavtoeasysd.py input.mp3 output.wav --mode sid

Requires: ffmpeg in PATH (for MP3/FLAC/OGG/WAV input and resampling).

Output: 44-byte RIFF/WAVE header + raw 8-bit unsigned PCM.
        Copy the resulting .wav file to the SD card and open it with WavPlayer.

PAL timing note:
    CIA1 Timer A reload=89 → period=90 cycles → 985248/90 = 10947 Hz ≈ 11kHz.
    The converter resamples to exactly that rate. WavPlayer ignores the header's
    rate; an 11025 Hz file would play 0.7% slow, 12 cents flat.

Modes:
    (default) → 10947 Hz mono, 8-bit unsigned PCM, as ffmpeg makes it.
                Plays in every WavPlayer mode; no level processing.

    --mode sid8 → 10947 Hz mono, 8-bit, processed as --mode sid below but
                 rounded to 256 levels, fading to 128. For WavPlayer's
                 SID 8-BIT mode (Mahoney's $D418 tables, ~250 levels on a
                 6581 or 8580) and for DigiMax: a loud, steady level uses
                 the most of either.

    --mode sid → 10947 Hz mono, 4-bit value stored in upper nibble of each byte.
                 Processing: HP filter (80 Hz, removes DC offset / start-stop pops),
                 compression and loudness normalisation, scaling that clips the
                 loudest 0.5% of samples, rounding to 16 levels, 50ms fade-in/out.
                 --dither adds +-1 LSB TPDF dither: no granular distortion on
                 quiet passages, but a steady hiss at 16 levels.
                 WavPlayer's SID 4-BIT mode writes D418_TABLE[n] = n >> 4,
                 so the 4-bit sample is in the upper nibble: byte = (value << 4).
                 Also plays in the other modes, at 4-bit accuracy.
"""

import argparse
import random
import struct
import subprocess
import sys
import os
from array import array as _array


# WavPlayer's sample clock: PAL CIA1 Timer A, reload 89, a sample every 90 cycles.
PAL_SAMPLE_RATE = round(985248 / 90)  # 10947 Hz

# SID mode scales this percentile of |sample| to full scale and clips above it.
SID_FULL_SCALE_PERCENTILE = 0.995


def build_wav_header(num_samples: int, sample_rate: int = PAL_SAMPLE_RATE, channels: int = 1) -> bytes:
    """Return a standard 44-byte RIFF PCM WAV header for 8-bit unsigned PCM audio."""
    data_size = num_samples          # 1 byte per sample (8-bit)
    file_size = 36 + data_size       # RIFF chunk size = 36 + data_size
    byte_rate = sample_rate * channels
    block_align = channels

    header = struct.pack(
        '<4sI4s'   # RIFF + file_size + WAVE
        '4sI'      # "fmt " + fmt_chunk_size (16)
        'HHIIHH'   # audio_fmt, channels, sample_rate, byte_rate, block_align, bits_per_sample
        '4sI',     # "data" + data_size
        b'RIFF', file_size, b'WAVE',
        b'fmt ', 16,
        1,          # PCM
        channels,
        sample_rate,
        byte_rate,
        block_align,
        8,          # bits per sample
        b'data', data_size,
    )
    assert len(header) == 44, f"Header length mismatch: {len(header)}"
    return header


def _run_ffmpeg(cmd: list) -> bytes:
    """Run an ffmpeg command, return stdout bytes.  Exits on error."""
    try:
        result = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=True,
        )
    except FileNotFoundError:
        print("ERROR: ffmpeg not found in PATH.", file=sys.stderr)
        print("Install ffmpeg and make sure it is in your PATH.", file=sys.stderr)
        sys.exit(1)
    except subprocess.CalledProcessError as e:
        print(f"ERROR: ffmpeg failed:\n{e.stderr.decode(errors='replace')}", file=sys.stderr)
        sys.exit(1)
    return result.stdout


def convert_with_ffmpeg(input_path: str, sample_rate: int, channels: int = 1) -> bytes:
    """Use ffmpeg to decode/resample input to raw 8-bit unsigned PCM."""
    cmd = [
        'ffmpeg',
        '-i', input_path,
        '-ar', str(sample_rate),   # output sample rate
        '-ac', str(channels),      # channel count
        '-acodec', 'pcm_u8',       # 8-bit unsigned PCM
        '-f', 'u8',                # raw output (no container)
        '-',                       # stdout
    ]
    return _run_ffmpeg(cmd)


def convert_sid_optimized(input_path: str, sample_rate: int = PAL_SAMPLE_RATE,
                          dither: bool = False, bits: int = 4) -> bytes:
    """Decode and process audio for SID playback, 4 or 8 bits.

    WavPlayer reads the byte from IO2 and does:
        LDA D418_TABLE, Y   ; 4-bit mode: n >> 4; 8-bit mode: Mahoney's table
        STA $D418

    So a 4-bit sample must live in the upper nibble: byte = (value << 4).
    An 8-bit sample is the byte itself, silence at 128.

    Processing pipeline:
      1. ffmpeg: resample to 10947 Hz mono, HP filter at 80 Hz (removes DC
         offset — prevents audible pop on play/stop), a compressor and
         dynaudnorm to lower the crest factor.
      2. Scale so that the 99.5th percentile of |sample| reaches full scale
         and clip the rest. Scaling to the peak left Forever Young at an RMS
         of 1.4 of the 16 levels, toggling between two or three levels in
         19% of the song, which a SID plays as constant fizzing. Clipping
         0.5% of the samples doubles the RMS and gains ~6 dB SINAD.
      3. Rounding to 16 (256) levels; with dither=True, +-1 LSB TPDF dither first.
         At 4 bits that dither is a steady hiss, louder than the rounding
         error it decorrelates (on a C64 SID it was heard as constant
         sizzling), so it is off by default.
      4. 50 ms fade-in / fade-out to mid-scale (8, or 128) to eliminate any
         remaining start/stop transient.
      5. 4 bits: store as (value << 4), lower nibble always zero. 8 bits: as is.

    Returns raw 8-bit unsigned PCM bytes (no WAV header).
    """
    # Decode to 16-bit signed PCM with HP filter + loudness normalisation
    raw = _run_ffmpeg([
        'ffmpeg',
        '-i', input_path,
        '-ar', str(sample_rate),
        '-ac', '1',
        '-af', 'highpass=f=80,'
               'acompressor=threshold=-24dB:ratio=6:attack=5:release=100:makeup=1,'
               'dynaudnorm=p=0.95:s=5',
        '-acodec', 'pcm_s16le',
        '-f', 's16le',
        '-',
    ])

    if not raw:
        print("ERROR: ffmpeg produced no PCM data.", file=sys.stderr)
        sys.exit(1)

    samples = _array('h', raw)   # signed 16-bit host-endian
    n = len(samples)

    # Map the 99.5th percentile of |sample| to full scale; the rest clips.
    ref = sorted(abs(s) for s in samples)[int(n * SID_FULL_SCALE_PERCENTILE)] if n else 1
    scale = 1.0 / max(ref, 1)

    # Optional TPDF dither, then quantise to 4 bits and store in the upper
    # nibble. TPDF = the difference of two independent uniform randoms →
    # triangular distribution, ±1 LSB, added on the 0..15 scale (1 LSB = 1.0).
    fade_len = min(int(sample_rate * 0.05), n // 4)   # 50 ms in samples
    output = bytearray(n)
    rand = random.random

    top = (1 << bits) - 1                            # 15 or 255
    mid = 1 << (bits - 1)                            # 8 or 128: silence
    shift = 8 - bits                                 # 4-bit values go high
    for i, s in enumerate(samples):
        f = max(-1.0, min(1.0, s * scale))            # -1 … +1, loudest 0.5% clipped
        noise = rand() - rand() if dither else 0.0   # TPDF, ±1 LSB
        val = int((f + 1.0) * top / 2 + noise + 0.5)  # float → 0 … top
        val = max(0, min(top, val))

        # Fade-in: ramp from mid-scale to full amplitude
        if i < fade_len:
            fade = i / fade_len
            val = int(mid * (1.0 - fade) + val * fade + 0.5)
        # Fade-out: ramp from full amplitude back to mid-scale
        elif i >= n - fade_len:
            fade = (n - 1 - i) / fade_len
            val = int(mid * (1.0 - fade) + val * fade + 0.5)

        output[i] = val << shift

    return bytes(output)


def main() -> None:
    parser = argparse.ArgumentParser(
        description='Convert audio to WavPlayer-compatible 8-bit PCM WAV for EasySD.',
    )
    parser.add_argument('input',  help='Input audio file (mp3, wav, flac, ogg, ...)')
    parser.add_argument('output', help='Output .wav file')
    parser.add_argument(
        '--mode', choices=['sid8', 'sid'], default=None,
        help=(
            'sid8 = 10947 Hz mono, 8-bit, HP filter + loudness normalisation + '
            'fade-in/out, for the SID 8-BIT mode and DigiMax. '
            'sid = the same at 4 bits, value in the upper nibble, for SID 4-BIT. '
            'Default (omit --mode): 10947 Hz mono, plain 8-bit unsigned PCM.'
        ),
    )
    parser.add_argument(
        '--dither', action='store_true',
        help='sid and sid8 modes: add +-1 LSB TPDF dither before the rounding '
             '(less distortion on quiet passages, a steady hiss instead)',
    )
    args = parser.parse_args()

    if not os.path.isfile(args.input):
        print(f"ERROR: Input file not found: {args.input}", file=sys.stderr)
        sys.exit(1)

    sample_rate = PAL_SAMPLE_RATE

    if args.mode in ('sid', 'sid8'):
        bits = 8 if args.mode == 'sid8' else 4
        print(
            f"Converting '{args.input}' -> '{args.output}'  "
            f"[SID {bits}-bit: HP filter + {'TPDF dither + ' if args.dither else ''}fade, "
            f"{sample_rate} Hz mono] ..."
        )
        pcm_data = convert_sid_optimized(args.input, sample_rate, args.dither, bits)
        channels = 1
    else:
        print(
            f"Converting '{args.input}' -> '{args.output}'  "
            f"[8-bit unsigned PCM mono, {sample_rate} Hz] ..."
        )
        pcm_data = convert_with_ffmpeg(args.input, sample_rate, channels=1)
        channels = 1

    header = build_wav_header(len(pcm_data), sample_rate, channels)

    with open(args.output, 'wb') as f:
        f.write(header)
        f.write(pcm_data)

    size_kb = (len(header) + len(pcm_data)) / 1024
    duration_s = len(pcm_data) / sample_rate
    print(f"Done. {size_kb:.1f} KB, {duration_s:.1f} s  ->  {args.output}")


if __name__ == '__main__':
    main()
