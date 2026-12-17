"""Measure a PC recording of SIDMERES.WAV played on the C64.

    analyze.py RECORDING [RECORDING ...] [--manifest build/SIDMeres/SIDMERES.json]

Any format ffmpeg reads works; use WAV or FLAC, not a lossy format. The
recording may start and end anywhere around the playback. For every
recording the script finds the markers, maps the C64's sample clock onto
the PC's, resamples the recording onto the C64's samples and reports:

  levels   the output level of every input byte (from the 342 Hz steps),
           its deviation from a straight line, and level drift
  music    for every variant, signal to noise and distortion (SINAD) of
           the output against the bytes the variant meant to play, plain
           and A-weighted; the SINAD the measured levels alone predict;
           and short bursts of error (clicks, crackle)
  tones    THD+N of each sine
  silence  idle noise against a full-scale sine, and its strongest tones

It writes the numbers beside the recording as <name>.analysis.json.
Needs numpy (and scipy for analyze.py) on PYTHONPATH, for example:
python -m pip install --only-binary=:all: --target build/deps/audio-py --no-deps numpy==2.2.6 scipy==1.15.3
"""

import argparse
import json
import subprocess
import wave
from pathlib import Path

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view
from scipy import ndimage, signal

ROOT = Path(__file__).resolve().parents[2]
PC = 48000                      # every recording is decoded at this rate
C64 = 985248 / 90               # PAL: one sample every 90 CPU cycles
HALF = 128                      # resampler taps on each side
PHASES = 1024
CUTOFF = 0.42 * C64             # resampler low-pass, below the C64 Nyquist
LAG = 12                        # FIR taps on each side for the music fit
SKIP = 0.04                     # seconds left out at both ends of a fit (fades)
BAND = 4000                     # analysis band: the resampler passes it flat
BAND_LP = signal.firwin(255, BAND, window=('kaiser', 8), fs=C64)
EDGE = LAG + len(BAND_LP) // 2


def decode(path):
    cmd = ['ffmpeg', '-v', 'error', '-i', str(path), '-ac', '2', '-ar', str(PC), '-f', 'f32le', '-']
    raw = subprocess.run(cmd, capture_output=True, check=True).stdout
    return np.frombuffer(raw, '<f4').reshape(-1, 2).T


def kernel_table():
    offs = np.arange(-HALF + 1, HALF + 1)
    frac = np.arange(PHASES + 1) / PHASES
    tau = offs[None, :] - frac[:, None]
    wc = 2 * CUTOFF / PC
    w = wc * np.sinc(wc * tau) * np.i0(8 * np.sqrt(np.clip(1 - (tau / HALF) ** 2, 0, None))) / np.i0(8)
    return offs, w / w.sum(1, keepdims=True)


OFFS, KERNEL = kernel_table()


class Recording:
    def __init__(self, path, manifest):
        self.path, self.m = path, manifest
        chans = decode(path)
        self.peak = float(np.abs(chans).max())
        chips = np.array([int(c) for c in manifest['marker']['chips']])
        b0 = PC / C64
        tpl = np.where(chips[(np.arange(int(len(chips) * b0)) / b0).astype(int)] > 0, 1.0, -1.0)
        tpl -= tpl.mean()
        self.markers = [i for i in manifest['items'] if i['kind'] == 'marker']
        best = None
        for c, ch in enumerate(chans):
            corr = signal.fftconvolve(ch.astype(np.float64), tpl[::-1], mode='valid')
            found = self.find_markers(corr, self.markers, b0)
            if found and (best is None or found[0] > best[0]):
                best = found + (c,)
        if best is None:
            raise SystemExit(f'{path}: markers not found; is all of SIDMERES.WAV in this recording?')
        _, pos, polarity, self.channel = best
        starts = np.array([m['start'] for m in self.markers], float)
        # The clock from the marker pairs that agree; a pair with a skip in
        # between does not.
        slope = np.diff(pos) / np.diff(starts)
        good = np.abs(slope / np.median(slope) - 1) < 50e-6
        self.b = float(np.sum(np.diff(pos)[good]) / np.sum(np.diff(starts)[good]))
        self.anchors = pos - self.b * starts
        self.c64_rate = PC / self.b
        self.y = chans[self.channel].astype(np.float64) * polarity
        self.other_peak = float(np.abs(chans[1 - self.channel]).max())
        self.a = self.anchors[0]

    @staticmethod
    def find_markers(corr, markers, b0):
        """The markers in order, each found near where the one before it
        predicts, so a skip of up to half a second still matches."""
        mag = np.abs(corr)
        floor = 0.3 * mag.max()
        cand, _ = signal.find_peaks(mag, height=floor, distance=int(0.2 * PC))
        best = None
        for first in cand:
            pos = [int(first)]
            for prev, m in zip(markers, markers[1:]):
                p = pos[-1] + (m['start'] - prev['start']) * b0
                near = cand[np.abs(cand - p) < 0.5 * PC]
                if not len(near):
                    break
                pos.append(int(near[np.argmax(mag[near])]))
            else:
                score = float(mag[pos].sum())
                if best is None or score > best[0]:
                    best = (score, pos)
        if best is None:
            return None
        score, pos = best
        exact = []
        for k in pos:
            y0, y1, y2 = mag[k - 1], mag[k], mag[k + 1]
            exact.append(k + 0.5 * (y0 - y2) / (y0 - 2 * y1 + y2))
        return score, np.array(exact), np.sign(np.sum(corr[pos]))

    def anchor(self, item):
        """The anchor of the last marker at or before the item."""
        k = max(i for i, m in enumerate(self.markers) if m['start'] <= item['start'])
        return self.anchors[k]

    def resample(self, n0, count, a=None):
        """The recording at C64 samples n0 .. n0+count-1."""
        a = self.a if a is None else a
        out = np.empty(count)
        for s in range(0, count, 4096):
            n = np.arange(n0 + s, n0 + min(count, s + 4096))
            t = a + self.b * n
            i = np.floor(t).astype(np.int64)
            p = np.rint((t - i) * PHASES).astype(np.int64)
            idx = i[:, None] + OFFS[None, :]
            ok = (idx >= 0) & (idx < len(self.y))
            vals = np.where(ok, self.y[np.clip(idx, 0, len(self.y) - 1)], 0.0)
            out[s:s + len(n)] = (KERNEL[p] * vals).sum(1)
        return out

    def pc_range(self, item, trim):
        a = self.anchor(item)
        n0 = item['start'] + trim * C64
        n1 = item['start'] + item['length'] - trim * C64
        return int(a + self.b * n0), int(a + self.b * n1)


def a_weight(f):
    """IEC 61672 A-weighting as a power factor, 1 at 1 kHz."""
    def r(f):
        f2 = np.asarray(f, float) ** 2
        return 12194.217 ** 2 * f2 ** 2 / ((f2 + 20.598997 ** 2) * (f2 + 12194.217 ** 2)
                                           * np.sqrt((f2 + 107.65265 ** 2) * (f2 + 737.86223 ** 2)))
    return (r(f) / r(1000.0)) ** 2


def band(x):
    """Both sides of every comparison go through the same 4 kHz low-pass."""
    return np.convolve(x, BAND_LP, mode='same')


def segment(rec, item, intent, a=None, run=None):
    """An item's intended bytes and output, both through band(), with margins;
    rows selects the item without its fades (and within run, if given)."""
    n0, n = item['start'], item['length']
    a = rec.anchor(item) if a is None else a
    x = band(intent[n0 - EDGE:n0 + n + EDGE].astype(float) - 128)
    y = band(rec.resample(n0 - EDGE, n + 2 * EDGE, a))
    lo, hi = int(SKIP * C64), n - int(SKIP * C64)
    if run:
        lo, hi = max(lo, run[0]), min(hi, run[1])
    return x, y, slice(EDGE + lo, EDGE + hi)


def align(rec, item, intent, search=2200, window=0.5):
    """Where the item really is in the recording: the lag of its intended
    bytes against the section's marker, overall and per half second. A
    change of lag inside the item is a skip (or a repeat) of samples.
    Returns the anchor that lines the item up, the longest stretch with
    one lag, and the skips."""
    n0, n = item['start'], item['length']
    a = rec.anchor(item)
    x = band(intent[n0 - search - EDGE:n0 + n + search + EDGE].astype(float) - 128)[EDGE:-EDGE]
    y = band(rec.resample(n0 - EDGE, n + 2 * EDGE, a))[EDGE:-EDGE]

    def lag(lo, hi):
        c = signal.correlate(x[lo:hi + 2 * search], y[lo:hi], mode='valid')
        k = int(np.argmax(c))
        seg = x[lo + k:hi + k]
        return k - search, c[k] / (np.linalg.norm(y[lo:hi]) * np.linalg.norm(seg) + 1e-12)

    edge = int(SKIP * C64)
    d0, _ = lag(edge, n - edge)
    w = int(window * C64)
    wins = [(lo,) + lag(lo, lo + w) for lo in range(edge, n - edge - w + 1, w)]
    best, run = (edge, n - edge), 0
    slips, prev = [], None
    for lo, d, conf in wins:
        if conf > 0.5 and prev is not None and abs(d - prev[1]) > 2:
            slips.append(dict(seconds=round(lo / C64, 2), samples=int(d - prev[1]),
                              file_byte=int(44 + n0 + lo + prev[1])))
        if conf > 0.5:
            prev = (lo, d)
    good = [abs(d - d0) <= 2 for _, d, _ in wins]
    k = 0
    while k < len(wins):
        if good[k]:
            j = k
            while j + 1 < len(wins) and good[j + 1]:
                j += 1
            length = wins[j][0] + w - wins[k][0]
            if length > run:
                run = length
                best = (wins[k][0] if k else edge, wins[j][0] + w if j < len(wins) - 1 else n - edge)
            k = j + 1
        else:
            k += 1
    return a - d0 * rec.b, best, slips


def fir_fit(x, y, rows):
    """y = FIR(x) + c over rows, LAG taps on either side, least squares."""
    r = np.arange(rows.start, rows.stop)
    X = np.c_[sliding_window_view(x, 2 * LAG + 1)[r - LAG], np.ones(len(r))]
    h = np.linalg.lstsq(X, y[rows], rcond=None)[0]
    yhat = X @ h
    return yhat, y[rows] - yhat


def coherent_sinad(x, y, weighted=False):
    """Output power coherent with x against the rest, 60 Hz to BAND. Any
    linear response (AC coupling, the hold, the sound card) drops out."""
    f, pxy = signal.csd(x, y, C64, nperseg=2048)
    _, pxx = signal.welch(x, C64, nperseg=2048)
    _, pyy = signal.welch(y, C64, nperseg=2048)
    sel = (f >= 60) & (f <= BAND)
    coh = np.abs(pxy[sel]) ** 2 / (pxx[sel] * pyy[sel])
    w = a_weight(f[sel]) if weighted else 1.0
    return float(db(np.sum(w * pyy[sel] * coh), np.sum(w * pyy[sel] * (1 - coh))))


def db(p, q):
    return 10 * np.log10(p / q)


def clicks(err, ref_rms, rate):
    w = max(1, int(0.002 * rate))
    n = len(err) // w
    rms = np.sqrt((err[:n * w].reshape(n, w) ** 2).mean(1))
    local = ndimage.median_filter(rms, 2 * (int(0.25 * rate) // w) + 1, mode='nearest')
    hit = (rms > 3 * local) & (rms > 0.05 * ref_rms)
    events, last = [], -10
    for k in np.flatnonzero(hit):
        if k > last + 1:
            events.append(round(k * w / rate, 3))
        last = k
    return events


def analyze(path, manifest, play, intent, reference):
    rec = Recording(path, manifest)
    items = manifest['items']
    per = manifest['period']
    out = dict(recording=str(path), channel='LR'[rec.channel], peak=rec.peak,
               other_channel_peak=rec.other_peak, c64_rate_in_pc_clock=rec.c64_rate,
               section_shift_samples={m['name']: round(float((rec.anchors[k] - rec.anchors[k - 1]) / rec.b), 1)
                                      for k, m in enumerate(rec.markers) if k})

    # Levels: lock-in at the square's fundamental, against byte 128.
    steps = [i for i in items if i['kind'] == 'step']
    amps = []
    for s in steps:
        n = 32 * per
        y = signal.detrend(rec.resample(s['start'] + 6 * per, n, rec.anchor(s)))
        amps.append(np.sum(y * np.exp(-2j * np.pi * np.arange(n) / per)) * 2 / n)
    amps = np.array(amps)
    phi = 0.5 * np.angle(np.sum(amps ** 2))
    rot = amps * np.exp(-1j * phi)
    inphase, quad = rot.real, rot.imag
    main = slice(2, 258)
    m = inphase[main]
    if m[255] < m[0]:
        inphase, m = -inphase, -m
    span = m[255] - m[0]
    levels = (m - m[0]) / span
    drift = ((inphase[-1] - inphase[-2]) / (inphase[1] - inphase[0]) - 1) * 100
    v = np.arange(256)
    line = np.polyval(np.polyfit(v, levels, 1), v)
    dev = (levels - line) * 255
    noise = np.std(quad) / abs(span) * 255
    reversals = int(np.sum(np.diff(levels) < -3 * noise / 255))
    out['levels'] = dict(normalized=[round(float(x), 6) for x in levels],
                         deviation_rms_lsb=float(np.sqrt(np.mean(dev ** 2))),
                         deviation_max_lsb=float(np.abs(dev).max()),
                         reversals=reversals, step_noise_lsb=float(noise),
                         gain_drift_percent=float(drift),
                         byte128_level=float(levels[128]))
    if reference is not None:
        r = (reference - reference[0]) / (reference[255] - reference[0])
        out['levels']['vs_reference_rms_lsb'] = float(np.sqrt(np.mean((levels - r) ** 2)) * 255)
        out['levels']['vs_reference_max_lsb'] = float(np.abs(levels - r).max() * 255)

    full_scale = None
    out['tones'] = []
    for t in (i for i in items if i['kind'] == 'tone'):
        x, y, rows = segment(rec, t, intent)
        yhat, e = fir_fit(x, y, rows)
        if t['freq'] == 1000 and t['amp'] == 100:
            full_scale = np.sqrt(2) * np.std(yhat) * 127.5 / 100
        out['tones'].append(dict(freq=t['freq'], amp=t['amp'],
                                 thdn_percent=float(100 * np.std(e) / np.std(yhat)),
                                 sinad_db=float(db(np.var(yhat), np.var(e)))))
    fs_rms = full_scale / np.sqrt(2)

    sil = next(i for i in items if i['kind'] == 'silence')
    k0, k1 = rec.pc_range(sil, 0.2)
    quiet = rec.y[k0:k1] - rec.y[k0:k1].mean()
    inband = rec.resample(sil['start'] + int(0.2 * C64), sil['length'] - int(0.4 * C64), rec.anchor(sil))
    f, psd = signal.welch(inband, C64, nperseg=2048)
    sel = (f >= 20) & (f <= BAND)
    df = f[1] - f[0]
    fw, pxx = signal.welch(quiet, PC, nperseg=16384, scaling='spectrum')
    pk, _ = signal.find_peaks(10 * np.log10(pxx + 1e-30), prominence=10)
    pk = sorted(pk, key=lambda k: -pxx[k])[:5]
    out['silence'] = dict(wideband_dbfs=float(20 * np.log10(np.std(quiet) / fs_rms)),
                          inband_dbfs=float(db(np.sum(psd[sel]) * df, fs_rms ** 2)),
                          inband_a_dbfs=float(db(np.sum(psd[sel] * a_weight(f[sel])) * df, fs_rms ** 2)),
                          tones=[dict(hz=round(float(fw[k]), 1), dbfs=round(float(db(pxx[k], fs_rms ** 2)), 1))
                                 for k in pk])

    hp = signal.butter(2, 300, 'hp', fs=C64, output='sos')
    out['music'] = []
    for it in (i for i in items if i['kind'] == 'music'):
        a, run, slips = align(rec, it, intent)
        x, y, rows = segment(rec, it, intent, a, run)
        sl = slice(it['start'] - EDGE, it['start'] + it['length'] + EDGE)
        yhat, e = fir_fit(signal.sosfiltfilt(hp, x), signal.sosfiltfilt(hp, y), rows)
        row = dict(variant=it['variant'], excerpt=it['excerpt'],
                   sinad_db=coherent_sinad(x[rows], y[rows]),
                   sinad_a_db=coherent_sinad(x[rows], y[rows], True),
                   predicted_db=coherent_sinad(x[rows], band(levels[play[sl]])[rows]),
                   level_dbfs=float(20 * np.log10(np.std(y[rows]) / fs_rms)),
                   seconds_used=round((rows.stop - rows.start) / C64, 2), skips=slips,
                   clicks=[round(float(t) + (rows.start - EDGE) / C64, 3) for t in clicks(e, np.std(yhat), C64)])
        if reference is not None:
            row['reference_predicted_db'] = coherent_sinad(x[rows], band(reference[play[sl]])[rows])
        out['music'].append(row)
    return out


def report(r):
    print(f"\n== {r['recording']}")
    print(f"channel {r['channel']}, recording peak {r['peak']:.3f} (other channel {r['other_channel_peak']:.3f})")
    if r['peak'] > 0.98:
        print('WARNING: the recording clips; record at a lower input level')
    if r['peak'] < 0.01:
        print('WARNING: the recording is very quiet; record at a higher input level')
    print(f"C64 sample rate in the PC's clock {r['c64_rate_in_pc_clock']:.2f} Hz; "
          f"shift at each marker (samples) {r['section_shift_samples']}")
    lv = r['levels']
    print(f"levels: deviation from a line rms {lv['deviation_rms_lsb']:.2f} LSB, max {lv['deviation_max_lsb']:.2f} LSB, "
          f"{lv['reversals']} reversals, step noise {lv['step_noise_lsb']:.3f} LSB, "
          f"gain drift {lv['gain_drift_percent']:+.2f}%, byte 128 at {lv['byte128_level']:.3f}")
    if 'vs_reference_rms_lsb' in lv:
        print(f"        against the reference levels rms {lv['vs_reference_rms_lsb']:.2f} LSB, "
              f"max {lv['vs_reference_max_lsb']:.2f} LSB")
    for t in r['tones']:
        print(f"tone {t['freq']:5d} Hz amp {t['amp']:3d}: THD+N {t['thdn_percent']:.2f}% ({t['sinad_db']:.1f} dB)")
    s = r['silence']
    print(f"silence: {s['wideband_dbfs']:.1f} dBFS wideband, {s['inband_dbfs']:.1f} dBFS in band, "
          f"{s['inband_a_dbfs']:.1f} dBFS(A); tones " +
          ', '.join(f"{t['hz']} Hz {t['dbfs']} dBFS" for t in s['tones']))
    for m in r['music']:
        for k in m['skips']:
            print(f"SKIP in {m['variant']}{m['excerpt']} at {k['seconds']} s: {k['samples']:+d} samples "
                  f"(file byte {k['file_byte']} = 0x{k['file_byte']:X}); measured on {m['seconds_used']} s")
    print('variant  excerpt  SINAD  A-wtd  predicted  level   clicks (s)')
    for m in r['music']:
        ref = f" ref {m['reference_predicted_db']:.1f}" if 'reference_predicted_db' in m else ''
        print(f"   {m['variant']}        {m['excerpt']}    {m['sinad_db']:5.1f}  {m['sinad_a_db']:5.1f}"
              f"    {m['predicted_db']:5.1f}{ref}  {m['level_dbfs']:6.1f}   {m['clicks']}")
    by = {}
    for m in r['music']:
        by.setdefault(m['variant'], []).append(m)
    print('ranking (mean A-weighted SINAD over the excerpts):')
    for k, ms in sorted(by.items(), key=lambda kv: -np.mean([m['sinad_a_db'] for m in kv[1]])):
        print(f"   {k}: {np.mean([m['sinad_a_db'] for m in ms]):.1f} dB(A), "
              f"{np.mean([m['sinad_db'] for m in ms]):.1f} dB, worst {min(m['sinad_db'] for m in ms):.1f} dB, "
              f"{sum(len(m['clicks']) for m in ms)} clicks")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('recordings', nargs='+', type=Path)
    p.add_argument('--manifest', type=Path, default=ROOT / 'build' / 'SIDMeres' / 'SIDMERES.json')
    p.add_argument('--reference', type=Path,
                   help='256 output levels, one per input byte, to compare with (e.g. a real 8580)')
    a = p.parse_args()
    manifest = json.loads(a.manifest.read_text(encoding='utf-8'))
    with wave.open(str(a.manifest.with_suffix('.WAV')), 'rb') as w:
        play = np.frombuffer(w.readframes(w.getnframes()), np.uint8)
    intent = np.frombuffer(a.manifest.with_suffix('.intent.u8').read_bytes(), np.uint8)
    reference = np.loadtxt(a.reference) if a.reference else None
    for path in a.recordings:
        r = analyze(path, manifest, play, intent, reference)
        report(r)
        path.with_suffix('.analysis.json').write_text(json.dumps(r, indent=1), encoding='utf-8')


if __name__ == '__main__':
    main()
