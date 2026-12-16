#!/usr/bin/env python3
"""
cvd_convert.py — Convert MP4/AVI to C64 CVD format for EasySD CvdPlayer.

Usage:
    python Tools/cvd_convert.py input.mp4 VIDEO.CVD
    python Tools/cvd_convert.py input.mp4 VIDEO.CVD --fps 10
    python Tools/cvd_convert.py input.mp4 VIDEO.CVD --dither
    python Tools/cvd_convert.py input.mp4 VIDEO.CVD --levels 2 --threshold 100
    python Tools/cvd_convert.py --info input.mp4

Pixels are four greys by default: black, dark grey, light grey and white, one
per multicolour bit pair. --levels 2 gives black and white.

CVD format, version 2: a 200-byte header ("CVD2", pictures per second, number
of pictures), then 3200 bytes per 160x80 picture, in the order the player
stores them. See EasySD/Plugins/CvdPlayer/CvdPlayer.s for the full spec.
"""

import argparse
import json
import subprocess
import sys
import time

# ── CVD format constants ─────────────────────────────────────────────────────

FRAME_WIDTH    = 160
FRAME_HEIGHT   = 80
DEFAULT_FPS    = 15
MIN_FPS        = 5     # the firmware ends the stream after 300 ms without a strobe
MAX_FPS        = 50    # one picture per PAL frame
HEADER_BYTES   = 200   # VIDEO_CHUNK: the header is the stream's first chunk
MAGIC          = b"CVD2"
MAX_PICTURES   = 0xFFFF

# The player stores picture byte k at bitmap offset 2k and 2k+1 from
# character row 3, taking the 25 bitmap pages of each byte pair in turn.
PAGES          = 25
STEPS          = 128   # byte pairs per bitmap page
BYTES_PER_PICTURE = PAGES * STEPS   # 3200

# Each multicolour bit pair is one grey, from dark to light:
#   00 = $D021 background, black
#   01 = screen RAM high nibble, $B dark grey
#   10 = screen RAM low nibble,  $F light grey
#   11 = colour RAM low nibble,  $1 white
# Those colours' sRGB grey values in the Colodore palette, used to pick the
# nearest one for each pixel.
GREY_LEVELS = (0, 74, 178, 255)

# ── Argument parsing ──────────────────────────────────────────────────────────

def parse_args():
    ap = argparse.ArgumentParser(
        description="Convert video to C64 CVD format for EasySD CvdPlayer.",
        epilog="Requires ffmpeg and ffprobe in PATH.",
    )
    ap.add_argument("input", help="Input video file (MP4, AVI, etc.)")
    ap.add_argument("output", nargs="?",
                    help="Output CVD file (e.g. VIDEO.CVD). "
                         "Omit when using --info.")
    ap.add_argument("--fps", type=int, default=DEFAULT_FPS, metavar="N",
                    help=f"Pictures per second, {MIN_FPS}-{MAX_FPS} "
                         f"(default: {DEFAULT_FPS})")
    ap.add_argument("--dither", action="store_true",
                    help="Apply Floyd-Steinberg dithering (better gradients)")
    ap.add_argument("--levels", type=int, choices=(2, 4), default=4,
                    help="Greys per pixel: 4 = black, dark grey, light grey, "
                         "white (default); 2 = black and white")
    ap.add_argument("--threshold", type=int, default=128, metavar="N",
                    help="With --levels 2: B&W threshold 0-255 "
                         "(default: 128; pixel >= N → white)")
    ap.add_argument("--info", action="store_true",
                    help="Show video info only, do not convert")
    args = ap.parse_args()
    if not MIN_FPS <= args.fps <= MAX_FPS:
        ap.error(f"--fps must be {MIN_FPS}-{MAX_FPS}")
    return args

# ── ffprobe / ffmpeg helpers ──────────────────────────────────────────────────

def probe_video(path):
    """Return (duration_seconds: float, fps_str: str) via ffprobe."""
    cmd = [
        "ffprobe", "-v", "error", "-select_streams", "v:0",
        "-show_entries", "stream=duration,r_frame_rate",
        "-of", "json", path,
    ]
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    except FileNotFoundError:
        print("Error: ffprobe not found — install ffmpeg and add it to PATH.",
              file=sys.stderr)
        sys.exit(1)
    if res.returncode != 0:
        print(f"Error probing video:\n{res.stderr.strip()}", file=sys.stderr)
        sys.exit(1)
    try:
        data    = json.loads(res.stdout)
        stream  = data["streams"][0]
        duration = float(stream.get("duration", 0) or 0)
        fps_str  = stream.get("r_frame_rate", "?")
        return duration, fps_str
    except (KeyError, IndexError, ValueError) as exc:
        print(f"Error parsing ffprobe output: {exc}", file=sys.stderr)
        sys.exit(1)


def extract_frames(path, fps):
    """Generator: yield raw 160x80 grayscale frames as bytes objects."""
    cmd = [
        "ffmpeg", "-i", path,
        "-vf",
        f"fps={fps},scale={FRAME_WIDTH}:{FRAME_HEIGHT}:flags=lanczos,format=gray",
        "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1",
        "-loglevel", "error",
    ]
    try:
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except FileNotFoundError:
        print("Error: ffmpeg not found — install ffmpeg and add it to PATH.",
              file=sys.stderr)
        sys.exit(1)

    frame_size = FRAME_WIDTH * FRAME_HEIGHT
    while True:
        chunk = proc.stdout.read(frame_size)
        if len(chunk) < frame_size:
            break
        yield chunk

    proc.stdout.close()
    stderr_data = proc.stderr.read()
    proc.wait()
    # returncode 255/-1 can mean broken pipe (fine); 0 = clean EOF
    if proc.returncode not in (0, -1, 255):
        print(f"ffmpeg error:\n{stderr_data.decode(errors='replace').strip()}",
              file=sys.stderr)

# ── Quantisation ──────────────────────────────────────────────────────────────

def make_quantiser(levels, threshold):
    """Return q(value) -> bit pair 0..3 for a grey value 0-255."""
    if levels == 2:
        return lambda v: 3 if v >= threshold else 0
    # Nearest of GREY_LEVELS: compare against the midpoints between them.
    mids = [(a + b) / 2 for a, b in zip(GREY_LEVELS, GREY_LEVELS[1:])]
    return lambda v: (v >= mids[0]) + (v >= mids[1]) + (v >= mids[2])


def quantise(raw_frame, quantiser, dither):
    """
    Map one 160x80 grey frame to multicolour bit pairs (list of 0..3).

    With dither, Floyd-Steinberg spreads each pixel's error from its chosen
    grey (GREY_LEVELS) over the pixels right of and below it.
    """
    if not dither:
        return [quantiser(v) for v in raw_frame]
    w, h = FRAME_WIDTH, FRAME_HEIGHT
    pixels = [float(v) for v in raw_frame]
    fields = [0] * (w * h)
    for y in range(h):
        for x in range(w):
            idx = y * w + x
            old = pixels[idx]
            field = quantiser(old)
            fields[idx] = field
            err = old - GREY_LEVELS[field]
            if x + 1 < w:
                pixels[idx + 1]             += err * 7.0 / 16
            if y + 1 < h:
                if x > 0:
                    pixels[(y+1)*w + x - 1] += err * 3.0 / 16
                pixels[(y+1)*w + x]         += err * 5.0 / 16
                if x + 1 < w:
                    pixels[(y+1)*w + x + 1] += err * 1.0 / 16
    return fields

# ── CVD encoding ─────────────────────────────────────────────────────────────

def picture_position(row, cell, pair):
    """File position, within a picture, of the byte for pixel row `row`'s
    four pixels in character column `cell`; `pair` = row % 4."""
    k = (row // 4) * 160 + cell * 4 + pair   # bitmap order: offset 2k from row 3
    return (k % STEPS) * PAGES + k // STEPS


def encode_picture(fields):
    """One 160x80 picture of bit pairs → 3200 bytes in the player's order."""
    out = bytearray(BYTES_PER_PICTURE)
    for y in range(FRAME_HEIGHT):
        line = fields[y * FRAME_WIDTH:(y + 1) * FRAME_WIDTH]
        for cell in range(40):
            p = line[cell * 4:cell * 4 + 4]
            out[picture_position(y, cell, y % 4)] = (
                (p[0] << 6) | (p[1] << 4) | (p[2] << 2) | p[3])
    return bytes(out)


def header(fps, pictures):
    return (MAGIC + bytes([fps]) + pictures.to_bytes(2, "little")).ljust(HEADER_BYTES, b"\0")

# ── Progress display ──────────────────────────────────────────────────────────

def _progress(frame_count, total_frames, elapsed):
    bar_w  = 20
    if total_frames > 0:
        frac   = min(frame_count / total_frames, 1.0)
        filled = int(frac * bar_w)
        total_s = str(total_frames)
    else:
        frac   = 0.0
        filled = 0
        total_s = "?"
    bar  = "#" * filled + "-" * (bar_w - filled)
    rate = frame_count / elapsed if elapsed > 0 else 0.0
    written_kb = frame_count * BYTES_PER_PICTURE / 1024
    print(
        f"\rFrame {frame_count:4d}/{total_s:<5s} [{bar}]"
        f"  {rate:5.1f} enc-fps  {written_kb:6.0f} KB",
        end="", flush=True,
    )

# ── Main pipeline ─────────────────────────────────────────────────────────────

def convert(input_path, output_path, fps, dither, levels, threshold):
    duration, fps_str = probe_video(input_path)
    total_frames = min(int(duration * fps), MAX_PICTURES) if duration > 0 else 0

    print(f"Input:     {input_path}")
    print(f"Source:    {fps_str} fps,  {duration:.1f}s")
    print(f"Output:    {output_path}")
    quant = "Floyd-Steinberg dither" if dither else (
        f"threshold={threshold}" if levels == 2 else "nearest grey")
    print(f"CVD:       {fps} fps, {FRAME_WIDTH}x{FRAME_HEIGHT}, "
          f"{levels} greys, {quant}")
    if total_frames > 0:
        print(f"Estimated: {total_frames} frames, "
              f"{total_frames * BYTES_PER_PICTURE / 1024:.0f} KB")
    print()

    quantiser = make_quantiser(levels, threshold)
    frame_count = 0
    start = time.monotonic()

    try:
        with open(output_path, "wb") as out_f:
            out_f.write(header(fps, 0))
            for raw_frame in extract_frames(input_path, fps):
                if frame_count == MAX_PICTURES:
                    print(f"\nStopping at {MAX_PICTURES} frames, the most a CVD holds.")
                    break
                fields = quantise(raw_frame, quantiser, dither)
                out_f.write(encode_picture(fields))
                frame_count += 1

                elapsed = time.monotonic() - start
                _progress(frame_count, total_frames, elapsed)
            out_f.seek(0)
            out_f.write(header(fps, frame_count))

    except KeyboardInterrupt:
        print("\nInterrupted.")
        sys.exit(1)

    elapsed = time.monotonic() - start
    size_kb = (HEADER_BYTES + frame_count * BYTES_PER_PICTURE) / 1024
    print(f"\nDone: {frame_count} frames, {size_kb:.0f} KB"
          f"  ({elapsed:.1f}s, {frame_count/elapsed:.1f} fps)")


def main():
    args = parse_args()

    if args.info:
        duration, fps_str = probe_video(args.input)
        total_cvd = int(duration * args.fps) if duration > 0 else 0
        print(f"File:          {args.input}")
        print(f"Source FPS:    {fps_str}")
        print(f"Duration:      {duration:.1f}s")
        print(f"CVD frames:    {total_cvd}  (at {args.fps} fps)")
        print(f"CVD size:      {(HEADER_BYTES + total_cvd * BYTES_PER_PICTURE) / 1024:.0f} KB")
        return

    if args.output is None:
        print("Error: output file required (or use --info to probe only).",
              file=sys.stderr)
        sys.exit(1)

    convert(args.input, args.output, args.fps, args.dither, args.levels, args.threshold)


if __name__ == "__main__":
    main()
