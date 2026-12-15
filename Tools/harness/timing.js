import assert from 'node:assert/strict';
import { AVR_HZ } from './board.js';
import { LINE, LINES } from './c64.js';

const us = ticks => (ticks * 1e6 / AVR_HZ).toFixed(3);
const FRAME = LINE * LINES;
export const CVD_BLOCK = 400;
export const CVD_RASTER = 248;

// Each group of ten blocks fills the back buffer. Colour RAM is shared:
// overwriting a row before the VIC fetches it corrupts the outgoing frame
// even if the buffer is byte-exact by the time the bank changes.
export function watchCvdDisplay(board, video) {
  const c64 = board.c64;
  const firstRow = 3, rows = 20;
  let flips = 0, previous = 0, colors = 0;
  c64.onDisplayWrite = addr => {
    if (!board.stream?.count) return;
    if (addr < 0xdc00) {
      const row = Math.floor((addr - 0xd800) / 40);
      const fetch = 0x30 + (c64.io[0x11] & 7) + row * 8;
      assert.ok(row >= firstRow && row < firstRow + rows && c64.raster > fetch,
        'CVD colour row ' + row + ' overwritten at raster ' + c64.raster + ', VIC fetch at ' + fetch);
      colors++;
      return;
    }
    const bank = (~c64.read(0xdd00) & 3) * 0x4000;
    board.log('CVD bank ' + (bank >> 14) + ' at raster ' + c64.raster);
    assert.equal(bank, (flips & 1) * 0x4000, 'VIC bank order');
    assert.equal(board.stream.count, (flips + 1) * 10 * CVD_BLOCK, 'Early or late VIC bank change');
    assert.equal(colors, rows * 40, 'CVD colour updates');
    assert.equal(c64.io[0x11] & 0x7f, 0x3b, 'VIC display, bitmap and vertical scroll');
    assert.ok(c64.io[0x16] & 16, 'VIC multicolour mode');
    assert.equal(c64.io[0x18] & 0xfe, 0x18, 'VIC screen and bitmap pointers');
    assert.ok(c64.raster >= 235 && c64.raster < CVD_RASTER, 'CVD bank changed at raster ' + c64.raster);
    if (flips) assert.ok(Math.abs(c64.cycle - previous - 10 * FRAME) <= 16, 'CVD frame cadence');
    for (let row = 0; row < rows; row++) {
      const offset = (flips * 10 + (row >> 1)) * CVD_BLOCK;
      const cell = (firstRow + row) * 40;
      for (let x = 0; x < 40; x++) {
        assert.equal(c64.ram[bank + 0x400 + cell + x], video[offset + 320 + x], 'CVD screen byte');
        assert.equal(c64.io[0x800 + cell + x], video[offset + 360 + x] & 15, 'CVD colour');
      }
      for (let x = 0; x < 320; x++) {
        assert.equal(c64.ram[bank + 0x2000 + cell * 8 + x],
          video[offset + (row & 1) * 160 + (x >> 1)], 'CVD bitmap byte');
      }
    }
    previous = c64.cycle;
    colors = 0;
    flips++;
  };
  return () => {
    c64.onDisplayWrite = null;
    assert.equal(flips, video.length / (CVD_BLOCK * 10), 'CVD display frames');
  };
}

// All bus times use the same AVR clock, including fractional ticks at PHI2.
// Check the deadline at the start of the ROML cycle, conservatively ignoring
// the second half-cycle up to CPU sampling. setupNs is an extra test budget.
export class StreamTiming {
  constructor(mode, bytes, setupNs = 250) {
    this.mode = mode;
    this.bytes = bytes;
    this.setup = setupNs * AVR_HZ / 1e9;
    this.gap = { sid: 15, digimax: 10, cvd: 4 }[mode];
    this.count = 0;
    this.pending = null;
    this.maxDelay = 0;
    this.minSlack = Infinity;
    this.maxReadGap = 0;
    this.lastRead = 0;
    this.firstBlock = null;
    this.minPulseSlack = Infinity;
    this.maxDrift = 0;
    this.minRefillSlack = Infinity;
  }

  fail(message) {
    throw Error(this.mode + ' byte ' + this.count + ': ' + message);
  }

  // The AVR should be back in its polling loop before the first byte
  // of the next burst. Measure the first PIND read after each refill.
  poll(time, high) {
    if (this.mode !== 'cvd') return;
    const p = this.pending;
    if (!p) {
      if (this.count && this.count % CVD_BLOCK === 0) this.ready ??= time;
    } else if (!high && p.low === undefined) {
      p.low = time;
      this.minPulseSlack = Math.min(this.minPulseSlack, p.rise - time);
    } else if (high && p.low !== undefined) p.high ??= time;
  }

  strobe(cycle, edge, stalls, rise) {
    if (this.pending) this.fail('next /IO2 before ROML read');
    if (this.mode === 'cvd') {
      if (this.count % CVD_BLOCK === 0) {
        // The raster 248 IRQ sets a gate. Foreground code must start the
        // burst in that frame, leaving the next visible area free of DMA.
        const offset = cycle % FRAME - CVD_RASTER * LINE;
        if (offset < 0 || offset >= 2 * LINE) this.fail('burst at raster ' + Math.floor(cycle % FRAME / LINE));
        if (this.firstBlock === null) this.firstBlock = cycle;
        const drift = cycle - this.firstBlock - this.count / CVD_BLOCK * FRAME;
        this.maxDrift = Math.max(this.maxDrift, Math.abs(drift));
        if (Math.abs(drift) > 8) this.fail('PAL frame drift ' + drift + ' cycles');
        if (this.count) {
          if (this.ready === undefined) this.fail('AVR still refilling at first /IO2');
          this.minRefillSlack = Math.min(this.minRefillSlack, edge - this.ready);
          this.ready = undefined;
        }
        this.blockStart = cycle;
      } else if (cycle - this.lastStrobe !== 12) {
        this.fail('expected 12 cycles between strobes, got ' + (cycle - this.lastStrobe));
      }
    }
    this.lastStrobe = cycle;
    this.pending = { cycle, edge, stalls, rise };
  }

  write(reg, port, time) {
    const p = this.pending;
    if (!p || reg !== (this.mode === 'cvd' ? 'PORT' : 'PIN')) return;
    if (port === 'D' && p.d === undefined && time > p.edge) p.d = time;
    else if (port === 'C' && time > p.d && p.c === undefined) p.c = time;
    else this.fail('unexpected ' + reg + port + ' write');
  }

  read(cycle, time, stalls, value) {
    const p = this.pending;
    if (!p) this.fail('ROML read without /IO2');
    if (this.mode === 'cvd') {
      if (p.low === undefined) this.fail('AVR missed /IO2 low');
      if (!(p.high > p.low)) this.fail('AVR missed /IO2 rising edge');
      if (p.high >= p.d) this.fail('page changed before /IO2 rising edge');
    }
    if (p.c === undefined) this.fail('missing or late AVR ' + (p.d === undefined ? 'D/C' : 'C') + ' write');
    const gap = cycle - p.cycle;
    const wait = this.mode === 'cvd' ? 0 : stalls - p.stalls;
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
    const ni = this.mode === 'cvd' ? ', shortest remaining D3 low ' + us(this.minPulseSlack) +
      ' us, polling resumed at least ' + us(this.minRefillSlack) + ' us before next block, max PAL drift ' + this.maxDrift + ' cycles' : '';
    return 'ROML gap ' + this.gap + '..' + this.maxReadGap + ' cycles, max page delay ' +
      us(this.maxDelay) + ' us, min margin ' + us(this.minSlack) + ' us at byte ' + this.worstByte + ' after ' + us(this.setup) + ' us setup' + ni;
  }
}
