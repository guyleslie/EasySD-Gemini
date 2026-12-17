"""Build a WAV player lookup table for one SID from a measured recording.

    make_table.py ANALYSIS.json --name ARM2SID --out EasySD/Plugins/WavPlayer/Arm2SidTable.s

analyze.py measured, in the recording's 342 Hz steps, the output level of
every input byte under the table the recording was played with (--played,
TABLE_8580 by default). Each input byte put one $D418 value on the SID, so
the steps measured the level of every $D418 value that table uses. The new
table maps 256 evenly spaced levels across the measured range onto the
nearest measured $D418 value. It suits only the SID, and the settings, the
recording was made on.

Needs numpy (and scipy for analyze.py) on PYTHONPATH, for example:
python -m pip install --only-binary=:all: --target build/deps/audio-py --no-deps numpy==2.2.6 scipy==1.15.3
"""

import argparse
import json
import re
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
TABLES = ROOT / 'EasySD' / 'Plugins' / 'WavPlayer'


def load_table(label):
    """A 256-byte table from the WAV player's sources, by its label."""
    for path in TABLES.glob('*.s'):
        text = path.read_text(encoding='utf-8')
        if re.search(rf'^{label}:', text, re.M):
            body = text.split(f'{label}:', 1)[1]
            lines = []
            for line in body.splitlines()[1:]:
                code = line.split(';')[0]
                if re.match(r'^\s*\w+:', code) or len(lines) >= 256:
                    break
                lines += [int(x, 16) for x in re.findall(r'\$([0-9a-fA-F]{2})', code)]
            if len(lines) < 256:
                raise SystemExit(f'{label}: fewer than 256 bytes in {path.name}')
            return np.array(lines[:256])
    raise SystemExit(f'{label} not found in {TABLES}')


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('analysis', type=Path, help='<recording>.analysis.json from analyze.py')
    p.add_argument('--played', default='TABLE_8580', help='the table the recording was played with')
    p.add_argument('--name', required=True, help='the new table is TABLE_<NAME>')
    p.add_argument('--out', type=Path, required=True)
    p.add_argument('--note', default='', help='one line on the SID and its settings, for the header')
    a = p.parse_args()
    r = json.loads(a.analysis.read_text(encoding='utf-8'))
    levels = np.array(r['levels']['normalized'])
    played = load_table(a.played)
    regs = sorted(set(played.tolist()))
    level = {g: levels[played == g].mean() for g in regs}
    spread = max(np.ptp(levels[played == g]) for g in regs) * 255
    lv = np.array([level[g] for g in regs])
    order = np.argsort(lv)
    s = lv[order]
    targets = s[0] + (s[-1] - s[0]) * np.arange(256) / 255
    pick = np.array([order[np.argmin(np.abs(s - t))] for t in targets])
    table = [regs[k] for k in pick]
    out = lv[pick]
    err = (out - targets) / (s[-1] - s[0]) * 255
    gaps = np.diff(s) / (s[-1] - s[0])
    print(f'{len(regs)} measured $D418 values, {len(set(table))} used; same value measured '
          f'apart by up to {spread:.2f} LSB')
    print(f'error against a straight line: rms {np.sqrt(np.mean(err ** 2)):.2f} LSB, '
          f'max {np.abs(err).max():.2f} LSB; widest gap {gaps.max() * 255:.1f} LSB')
    rows = '\n'.join('        .byte ' + ', '.join(f'${v:02X}' for v in table[i:i + 16])
                     for i in range(0, 256, 16))
    a.out.write_text(f'''; {a.out.name} — $D418 values for 8-bit samples on one measured SID
;
; Made by Tools/sidrec/make_table.py from a recording of SIDMERES.WAV
; ({Path(r['recording']).name}, played with {a.played}). {a.note}
; Each value is the measured $D418 value whose output is nearest to 256
; evenly spaced levels; {len(set(table))} of the {len(regs)} measured values are used.
; Set the voices up as in SID8_Init. Index: the unsigned sample.
TABLE_{a.name}:
{rows}
''', encoding='utf-8', newline='\n')
    print(a.out)


if __name__ == '__main__':
    main()
