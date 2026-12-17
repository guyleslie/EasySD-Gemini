"""Build SIDMERES.WAV, a recording test for the WAV player's SID modes.

Play the file on the C64, record the C64's audio output on a PC and give
the recording to analyze.py. In order, the file holds:

  markers  two-level pseudo-random bursts that find the file in the
           recording and measure the C64's sample clock against the PC's
  steps    every input byte as a 342 Hz square wave against byte 128, so
           the output level of each byte survives any AC coupling
  tones    sines at known levels (distortion, noise, timing)
  silence  two seconds of byte 128 (idle noise, hum, whine)
  music    the same excerpts in every converter variant

Each section follows a marker. The manifest beside the WAV says where
everything is; the .intent.u8 file holds, for every sample, the linear
byte the played byte stands for (--intent: a variant whose codes were
remapped from another one).

Needs numpy (and scipy for analyze.py) on PYTHONPATH, for example:
python -m pip install --only-binary=:all: --target build/deps/audio-py --no-deps numpy==2.2.6 scipy==1.15.3
"""

import argparse
import json
import wave
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]

RATE = 10947
MID = 128
PERIOD = 32            # samples per square period: 342 Hz
STEP_PERIODS = 40
MARK_LO, MARK_HI = 48, 208
TONES = ((250, 100), (1000, 100), (3000, 100), (1000, 25))


def mls(order=11):
    """Maximum-length sequence of x^11 + x^9 + 1, 2047 chips."""
    reg = [1] * order
    out = []
    for _ in range((1 << order) - 1):
        out.append(reg[-1])
        reg = [reg[10] ^ reg[8]] + reg[:-1]
    if sum(out) != 1 << (order - 1):
        raise AssertionError('not a maximum-length sequence')
    return np.array(out, np.uint8)


def ramp(n, seconds=0.03):
    edge = min(n // 2, round(seconds * RATE))
    r = np.ones(n)
    fade = 0.5 - 0.5 * np.cos(np.pi * np.arange(edge) / edge)
    r[:edge], r[n - edge:] = fade, fade[::-1]
    return r


def faded(data):
    return np.clip(np.rint((data.astype(float) - MID) * ramp(len(data)) + MID), 0, 255).astype(np.uint8)


def read_wav(path):
    with wave.open(str(path), 'rb') as src:
        if src.getparams()[:3] != (1, 1, RATE):
            raise SystemExit(f'{path}: expected {RATE} Hz mono unsigned 8-bit')
        return np.frombuffer(src.readframes(src.getnframes()), np.uint8)


class Track:
    def __init__(self):
        self.play, self.intent, self.items, self.n = [], [], [], 0

    def add(self, kind, play, intent=None, **info):
        play = np.asarray(play, np.uint8)
        intent = play if intent is None else np.asarray(intent, np.uint8)
        assert len(intent) == len(play)
        self.items.append(dict(kind=kind, start=self.n, length=len(play), **info))
        self.play.append(play)
        self.intent.append(intent)
        self.n += len(play)

    def pause(self, seconds):
        self.add('pause', np.full(round(seconds * RATE), MID))

    def marker(self, name, chips):
        self.add('marker', np.where(chips, MARK_HI, MARK_LO), name=name)
        self.pause(0.3)


def build(variants, intents, excerpts, length):
    chips = mls()
    t = Track()
    t.pause(1.0)
    t.marker('steps', chips)
    for v in [0, 255] + list(range(256)) + [0, 255]:
        t.add('step', np.tile([v] * (PERIOD // 2) + [MID] * (PERIOD // 2), STEP_PERIODS), value=v)
    t.pause(0.3)
    t.marker('tones', chips)
    for freq, amp in TONES:
        n = round(1.5 * RATE)
        sine = MID + amp * np.sin(2 * np.pi * freq * np.arange(n) / RATE) * ramp(n, 0.02)
        t.add('tone', np.clip(np.rint(sine), 0, 255), freq=freq, amp=amp)
        t.pause(0.25)
    t.add('silence', np.full(2 * RATE, MID))
    songs = {k: read_wav(p) for k, p in variants.items()}
    for e, sec in enumerate(excerpts):
        t.marker(f'music{e + 1}', chips)
        a, b = round(sec * RATE), round((sec + length) * RATE)
        for label in variants:
            play = faded(songs[label][a:b])
            intent = faded(songs[intents.get(label, label)][a:b])
            t.add('music', play, intent, variant=label, excerpt=e + 1, source_second=sec)
            t.pause(0.5)
    t.marker('end', chips)
    t.pause(0.5)
    return t, chips


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--variant', action='append', default=[], metavar='LABEL=WAV',
                   help='a converter variant (10947 Hz mono 8-bit), in the order to play them')
    p.add_argument('--intent', action='append', default=[], metavar='LABEL=SOURCE',
                   help="the variant whose bytes LABEL's codes stand for")
    p.add_argument('--excerpt', action='append', type=float, metavar='SECOND', help='excerpt start')
    p.add_argument('--length', type=float, default=5.0, help='excerpt length in seconds')
    p.add_argument('--out', type=Path, default=ROOT / 'build' / 'SIDMeres' / 'SIDMERES.WAV')
    a = p.parse_args()
    variants = dict(v.split('=', 1) for v in a.variant)
    intents = dict(v.split('=', 1) for v in a.intent)
    if not variants:
        p.error('give at least one --variant')
    t, chips = build(variants, intents, a.excerpt or [55, 112, 167], a.length)
    play, intent = np.concatenate(t.play), np.concatenate(t.intent)
    a.out.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(a.out), 'wb') as w:
        w.setparams((1, 1, RATE, 0, 'NONE', 'not compressed'))
        w.writeframes(play.tobytes())
    a.out.with_suffix('.intent.u8').write_bytes(intent.tobytes())
    manifest = dict(rate=RATE, mid=MID, period=PERIOD, step_periods=STEP_PERIODS,
                    marker=dict(lo=MARK_LO, hi=MARK_HI, chips=''.join(map(str, chips))),
                    samples=len(play),
                    variants={k: str(Path(v).resolve()) for k, v in variants.items()},
                    intents=intents,
                    items=t.items)
    a.out.with_suffix('.json').write_text(json.dumps(manifest, indent=1), encoding='utf-8')
    print(f'{a.out}: {len(play)} samples, {len(play) / RATE:.1f} s')


if __name__ == '__main__':
    main()
