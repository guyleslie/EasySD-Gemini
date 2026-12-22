import assert from 'node:assert/strict';
import { AVR_HZ } from './board.js';
import { LINE, LINES } from './c64.js';

const us = ticks => (ticks * 1e6 / AVR_HZ).toFixed(3);
const FRAME = LINE * LINES;

// CVD version 2, see EasySD/Plugins/CvdPlayer/CvdPlayer.s.
export const CVD_CHUNK = 200;          // VIDEO_CHUNK; the header is the first chunk
export const CVD_PICTURE = 3200;
export const CVD_READY = 0x5a;         // VIDEO_READY; VIDEO_BUSY is 0
export const CVD_RASTER = 250;
const CVD_ROW = 3;                     // first character row of the picture
const CVD_BANKS = [0x0000, 0x4000, 0x8000];

// A CVD file: the header, then `pictures` pictures of noise.
export function cvdFile(pictures, fps, noise) {
  const header = Buffer.alloc(CVD_CHUNK);
  header.write('CVD2', 'latin1');
  header[4] = fps;
  header.writeUInt16LE(pictures, 5);
  return Buffer.concat([header, noise(pictures * CVD_PICTURE)]);
}

// Picture byte k belongs at bitmap offset 2k and 2k+1 from row 3; the file
// holds it at (k % 128) * 25 + k / 128.
function cvdByte(video, picture, k) {
  return video[CVD_CHUNK + picture * CVD_PICTURE + (k & 127) * 25 + (k >> 7)];
}

// Every VIC bank change shows the next picture: the bitmap in bank k % 3
// must hold picture k exactly, with the fixed greys around it. The bitmap on
// the screen is never written. With `cadence`, the pictures change on the
// header's schedule, which a stalled card would delay.
export function watchCvdDisplay(board, video, cadence = true) {
  const c64 = board.c64;
  const fps = video[4], pictures = video.readUInt16LE(5);
  const flips = [];
  let shown = -1;
  const write = c64.write.bind(c64);
  c64.write = (addr, value) => {
    if (shown >= 0) {
      const bitmap = CVD_BANKS[shown % 3] + 0x2000;
      assert.ok(addr < bitmap || addr >= bitmap + 0x2000,
        'CVD bitmap ' + (shown % 3) + ' written at $' + addr.toString(16) + ' while on the screen');
    }
    write(addr, value);
  };
  c64.onDisplayWrite = addr => {
    if (addr !== 0xdd00 || !board.stream) return;
    const bank = (~c64.read(0xdd00) & 3) * 0x4000;
    const picture = flips.length;
    assert.ok(picture < pictures, 'CVD bank change after the last picture');
    assert.equal(bank, CVD_BANKS[picture % 3], 'CVD bank order');
    assert.equal(c64.io[0x11] & 0x7f, 0x3b, 'VIC display, bitmap and vertical scroll');
    assert.ok(c64.io[0x16] & 16, 'VIC multicolour mode');
    assert.equal(c64.io[0x18] & 0xfe, 0x18, 'VIC screen and bitmap pointers');
    assert.equal(c64.io[0x21] & 15, 0, 'CVD background');
    assert.ok(c64.raster > 0x30 + 3 + (CVD_ROW + 20) * 8 - 1, 'CVD bank changed at raster ' + c64.raster);
    const bitmap = bank + 0x2000 + CVD_ROW * 320;
    for (let k = 0; k < CVD_PICTURE; k++) {
      const expected = cvdByte(video, picture, k);
      if (c64.ram[bitmap + 2 * k] !== expected || c64.ram[bitmap + 2 * k + 1] !== expected) {
        assert.fail('CVD picture ' + picture + ' byte ' + k + ' is $' + c64.ram[bitmap + 2 * k].toString(16) +
          '/$' + c64.ram[bitmap + 2 * k + 1].toString(16) + ', expected $' + expected.toString(16));
      }
    }
    for (let cell = CVD_ROW * 40; cell < (CVD_ROW + 20) * 40; cell++) {
      assert.equal(c64.ram[bank + 0x400 + cell], 0xbf, 'CVD screen byte');
      assert.equal(c64.io[0x800 + cell], 1, 'CVD colour');
    }
    const frame = Math.floor(c64.cycle / FRAME);
    if (flips.length) {
      const gap = frame - flips.at(-1);
      assert.ok(gap >= Math.floor(50 / fps), 'CVD picture ' + picture + ' early, after ' + gap + ' PAL frames');
      if (cadence) {
        assert.ok(gap <= Math.ceil(50 / fps), 'CVD picture ' + picture + ' late, after ' + gap + ' PAL frames');
        const drift = frame - flips[0] - picture * 50 / fps;
        assert.ok(Math.abs(drift) < 1, 'CVD picture ' + picture + ' off schedule by ' + drift.toFixed(2) + ' PAL frames');
      }
    }
    board.log('CVD picture ' + picture + ' in bank ' + (bank >> 14) + ' at raster ' + c64.raster);
    flips.push(frame);
    shown = picture;
  };
  return () => {
    c64.onDisplayWrite = null;
    c64.write = write;
    assert.equal(flips.length, pictures, 'CVD pictures shown');
    const frames = flips.at(-1) - flips[0];
    return (frames ? ((pictures - 1) * 50 / frames).toFixed(2) : '-') + ' pictures/s over ' + frames + ' PAL frames';
  };
}

// The video stream (COMMAND_VIDEO_STREAM). Each /IO2 edge makes the AVR's
// interrupt toggle the page to the queued byte (PIND, then PINC), and the
// player reads it from ROML at least 14 cycles after its strobe. Before
// every chunk of file bytes comes a marker: READY, or BUSY ($00) and another
// edge. Past the end of the file the chunks are zeros.
export class VideoTiming {
  constructor(bytes, setupNs = 250) {
    this.bytes = bytes;
    this.setup = setupNs * AVR_HZ / 1e9;
    this.count = 0;           // file bytes read
    this.left = 0;            // data bytes left in the chunk; 0: a marker is next
    this.busy = 0;
    this.busyChunks = 0;      // chunks the player had to ask for more than once
    this.waiting = false;
    this.pending = null;
    this.lastStrobe = -Infinity;
    this.minSpacing = Infinity;
    this.minGap = Infinity;
    this.maxDelay = 0;
    this.minSlack = Infinity;
  }

  fail(message) {
    throw Error('cvd byte ' + this.count + ': ' + message);
  }

  poll() {}

  strobe(cycle, edge, stalls, rise) {
    if (this.pending) this.fail('next /IO2 before ROML read');
    this.minSpacing = Math.min(this.minSpacing, cycle - this.lastStrobe);
    if (cycle - this.lastStrobe < 18) this.fail('/IO2 ' + (cycle - this.lastStrobe) + ' cycles after the last');
    this.lastStrobe = cycle;
    this.pending = { cycle, edge };
  }

  write(reg, port, time) {
    const p = this.pending;
    if (!p || reg !== 'PIN') return;
    if (port === 'D' && p.d === undefined && time > p.edge) p.d = time;
    else if (port === 'C' && time > p.d && p.c === undefined) p.c = time;
    else this.fail('unexpected PIN' + port + ' write');
  }

  read(cycle, time, stalls, value) {
    const p = this.pending;
    if (!p) this.fail('ROML read without /IO2');
    if (p.c === undefined) this.fail('missing or late AVR ' + (p.d === undefined ? 'D/C' : 'C') + ' write');
    const gap = cycle - p.cycle;
    if (gap < 14) this.fail('/IO2 to ROML took ' + gap + ' cycles');
    const slack = time - p.c - this.setup;
    if (slack < 0) this.fail('page missed setup deadline by ' + us(-slack) + ' us');
    this.minGap = Math.min(this.minGap, gap);
    this.maxDelay = Math.max(this.maxDelay, p.c - p.edge);
    this.minSlack = Math.min(this.minSlack, slack);
    this.pending = null;
    if (!this.left) {
      if (value === CVD_READY) {
        this.left = CVD_CHUNK;
        this.waiting = false;
      } else if (value === 0) {
        this.busy++;
        if (!this.waiting) this.busyChunks++;
        this.waiting = true;
      } else this.fail('marker $' + value.toString(16));
      return;
    }
    const expected = this.count < this.bytes.length ? this.bytes[this.count] : 0;
    if (value !== expected) this.fail('ROML returned $' + value.toString(16) + ', expected $' + expected.toString(16));
    this.count++;
    this.left--;
  }

  finish() {
    // The player's last strobe asks for the next chunk's marker or, for a
    // tune that ends inside a chunk, the byte after it. It never reads that.
    if (this.pending && this.left && this.count < this.bytes.length) this.fail('/IO2 without ROML read');
    return this.count + ' file bytes, ' + this.busy + ' BUSY markers, /IO2 every ' + this.minSpacing +
      '+ cycles, read ' + this.minGap + '+ cycles after it, max page delay ' + us(this.maxDelay) +
      ' us, min margin ' + us(this.minSlack) + ' us after ' + us(this.setup) + ' us setup';
  }
}

// All bus times use the same AVR clock, including fractional ticks at PHI2.
// Check the deadline at the start of the ROML cycle, conservatively ignoring
// the second half-cycle up to CPU sampling. setupNs is an extra test budget.
export class StreamTiming {
  constructor(mode, bytes, setupNs = 250) {
    this.mode = mode;
    this.bytes = bytes;
    this.setup = setupNs * AVR_HZ / 1e9;
    this.gap = { sid: 15, digimax: 10 }[mode];
    this.count = 0;
    this.pending = null;
    this.maxDelay = 0;
    this.minSlack = Infinity;
    this.maxReadGap = 0;
    this.lastRead = 0;
  }

  fail(message) {
    throw Error(this.mode + ' byte ' + this.count + ': ' + message);
  }

  poll() {}

  strobe(cycle, edge, stalls, rise) {
    if (this.pending) this.fail('next /IO2 before ROML read');
    this.pending = { cycle, edge, stalls, rise };
  }

  write(reg, port, time) {
    const p = this.pending;
    if (!p || reg !== 'PIN') return;
    if (port === 'D' && p.d === undefined && time > p.edge) p.d = time;
    else if (port === 'C' && time > p.d && p.c === undefined) p.c = time;
    else this.fail('unexpected ' + reg + port + ' write');
  }

  read(cycle, time, stalls, value) {
    const p = this.pending;
    if (!p) this.fail('ROML read without /IO2');
    if (p.c === undefined) this.fail('missing or late AVR ' + (p.d === undefined ? 'D/C' : 'C') + ' write');
    const gap = cycle - p.cycle;
    const wait = stalls - p.stalls;
    if (gap !== this.gap + wait) this.fail('/IO2 to ROML took ' + gap + ' cycles, BA low for ' + wait);
    const slack = time - p.c - this.setup;
    if (slack < 0) this.fail('page missed setup deadline by ' + us(-slack) + ' us');
    const expected = this.count < this.bytes.length ? this.bytes[this.count] : 0x80;
    if (value !== expected) this.fail('ROML returned ' + value + ', expected ' + expected);
    this.maxDelay = Math.max(this.maxDelay, p.c - p.edge);
    if (slack < this.minSlack) {
      this.worstByte = this.count;
      this.minSlack = slack;
    }
    this.maxReadGap = Math.max(this.maxReadGap, gap);
    this.lastRead = cycle;
    this.pending = null;
    this.count++;
  }

  finish(count) {
    if (this.pending || this.count !== count) this.fail('expected ' + count + ' complete /IO2 to ROML transfers');
    return 'ROML gap ' + this.gap + '..' + this.maxReadGap + ' cycles, max page delay ' +
      us(this.maxDelay) + ' us, min margin ' + us(this.minSlack) + ' us at byte ' + this.worstByte + ' after ' + us(this.setup) + ' us setup';
  }
}
