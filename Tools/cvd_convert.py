#!/usr/bin/env python3
"""
cvd_convert.py — Convert MP4/AVI to C64 CVD format for EasySD CvdPlayer.

Usage:
    python Tools/cvd_convert.py input.mp4 VIDEO.CVD
    python Tools/cvd_convert.py input.mp4 VIDEO.CVD --dither
    python Tools/cvd_convert.py input.mp4 VIDEO.CVD --levels 2 --threshold 100
    python Tools/cvd_convert.py --info input.mp4

Pixels are four greys by default: black, dark grey, light grey and white, one
per multicolour bit pair. --levels 2 gives the old black-and-white output.

CVD format: flat binary, 4000 bytes/logical video frame
(10 stream blocks x 400 bytes/block).
See EasySD/Plugins/CvdPlayer/CvdPlayer.s for the full format spec.
"""

import argparse
import json
import subprocess
import sys
import time

# ── CVD format constants ─────────────────────────────────────────────────────

FRAME_WIDTH      = 160
FRAME_HEIGHT     = 80
FPS              = 5
BLOCKS_PER_FRAME = 10
BYTES_PER_BLOCK  = 400
BYTES_PER_FRAME  = BLOCKS_PER_FRAME * BYTES_PER_BLOCK  # 4000

# Stream block layout offsets (see TRANSFERDATAINNER macro in FGStuff.s)
#   Quadrant 0 ($000-$04F): first C64 char row, left  20 cells
#   Quadrant 1 ($050-$09F): first C64 char row, right 20 cells
#   Quadrant 2 ($0A0-$0EF): second C64 char row, left  20 cells
#   Quadrant 3 ($0F0-$13F): second C64 char row, right 20 cells
#   $140-$167: Screen RAM colors for both C64 char rows in this block
#   $168-$18F: D800 color RAM cache for both C64 char rows in this block
QUADRANT_OFFSETS = [0x000, 0x050, 0x0A0, 0x0F0]
SCREEN_OFFSET    = 0x140
COLOR_OFFSET     = 0x168

# Every block sets the same colours for its cells, so each multicolour bit
# pair is one grey, from dark to light:
#   00 = $D021 background, black (the player sets it)
#   01 = screen RAM high nibble, $B dark grey
#   10 = screen RAM low nibble,  $F light grey
#   11 = colour RAM low nibble,  $1 white
SCREEN_BYTE = 0xBF
COLOR_BYTE  = 0x01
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
    return ap.parse_args()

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


def extract_frames(path):
    """Generator: yield raw 160x80 grayscale frames as bytes objects."""
    cmd = [
        "ffmpeg", "-i", path,
        "-vf",
        f"fps={FPS},scale={FRAME_WIDTH}:{FRAME_HEIGHT}:flags=lanczos,format=gray",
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

def encode_block(fields, y_pair):
    """
    Encode one 400-byte CVD stream block for row group y_pair (0..9).

    fields: 160x80 multicolour bit pairs (0..3), row by row.
    y_pair: block index within the logical video frame (0 = top, 9 = bottom).

    Block covers y_vid rows [y_pair*8 .. y_pair*8+7], which map to two
    C64 character rows. Each logical video row becomes two duplicated
    physical scan lines on the C64 bitmap.

    Screen RAM ($140-$167) and D800 colour ($168-$18F) hold SCREEN_BYTE and
    COLOR_BYTE for every cell, which makes the four bit pairs four greys.
    """
    block = bytearray(BYTES_PER_BLOCK)

    for x in range(40):
        block[SCREEN_OFFSET + x] = SCREEN_BYTE
        block[COLOR_OFFSET + x] = COLOR_BYTE

    # Bitmap quadrants
    for local_y in range(8):
        char_row_in_pair = local_y >> 2   # 0 = char_row_A (local_y 0-3)
                                          # 1 = char_row_B (local_y 4-7)
        scan_pair        = local_y & 3   # 0-3: which scan-line pair in the char cell
        y_vid = y_pair * 8 + local_y

        for x_vid in range(FRAME_WIDTH):
            char_col     = x_vid >> 2    # 0..39: which character column
            pixel_in_char = x_vid & 3   # 0..3: which 2-bit slot within the byte

            half         = 1 if char_col >= 20 else 0
            char_in_half = char_col - half * 20   # 0..19 within the left/right half

            # quadrant index:  char_row_in_pair * 2 + half  →  0..3
            quadrant = (char_row_in_pair << 1) | half
            x_in_q   = char_in_half * 4 + scan_pair
            byte_off  = QUADRANT_OFFSETS[quadrant] + x_in_q

            # bit_shift: 6 for pixel 0 (leftmost), 4, 2, 0 for pixels 1-3
            bit_shift = 6 - (pixel_in_char << 1)
            block[byte_off] |= fields[y_vid * FRAME_WIDTH + x_vid] << bit_shift

    return bytes(block)


def encode_frame(fields):
    """Encode one full video frame → 4000 bytes (10 CVD blocks)."""
    return b"".join(
        encode_block(fields, y_pair)
        for y_pair in range(BLOCKS_PER_FRAME)
    )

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
    written_kb = frame_count * BYTES_PER_FRAME / 1024
    print(
        f"\rFrame {frame_count:4d}/{total_s:<5s} [{bar}]"
        f"  {rate:5.1f} enc-fps  {written_kb:6.0f} KB",
        end="", flush=True,
    )

# ── Main pipeline ─────────────────────────────────────────────────────────────

def convert(input_path, output_path, dither, levels, threshold):
    duration, fps_str = probe_video(input_path)
    total_frames = int(duration * FPS) if duration > 0 else 0

    print(f"Input:     {input_path}")
    print(f"Source:    {fps_str} fps,  {duration:.1f}s")
    print(f"Output:    {output_path}")
    quant = "Floyd-Steinberg dither" if dither else (
        f"threshold={threshold}" if levels == 2 else "nearest grey")
    print(f"CVD:      {FPS} fps, {FRAME_WIDTH}x{FRAME_HEIGHT}, "
          f"{levels} greys, {quant}")
    if total_frames > 0:
        print(f"Estimated: {total_frames} frames, "
              f"{total_frames * BYTES_PER_FRAME / 1024:.0f} KB")
    print()

    quantiser = make_quantiser(levels, threshold)
    frame_count = 0
    start = time.monotonic()

    try:
        with open(output_path, "wb") as out_f:
            for raw_frame in extract_frames(input_path):
                fields = quantise(raw_frame, quantiser, dither)
                out_f.write(encode_frame(fields))
                frame_count += 1

                elapsed = time.monotonic() - start
                _progress(frame_count, total_frames, elapsed)

    except KeyboardInterrupt:
        print("\nInterrupted.")
        sys.exit(1)

    elapsed = time.monotonic() - start
    size_kb = frame_count * BYTES_PER_FRAME / 1024
    print(f"\nDone: {frame_count} frames, {size_kb:.0f} KB"
          f"  ({elapsed:.1f}s, {frame_count/elapsed:.1f} fps)")


def main():
    args = parse_args()

    if args.info:
        duration, fps_str = probe_video(args.input)
        total_cvd = int(duration * FPS) if duration > 0 else 0
        print(f"File:          {args.input}")
        print(f"Source FPS:    {fps_str}")
        print(f"Duration:      {duration:.1f}s")
        print(f"CVD frames:   {total_cvd}  (at {FPS} fps)")
        print(f"CVD size:     {total_cvd * BYTES_PER_FRAME / 1024:.0f} KB")
        return

    if args.output is None:
        print("Error: output file required (or use --info to probe only).",
              file=sys.stderr)
        sys.exit(1)

    convert(args.input, args.output, args.dither, args.levels, args.threshold)


if __name__ == "__main__":
    main()
