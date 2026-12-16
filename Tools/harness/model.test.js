import assert from 'node:assert/strict';
import test from 'node:test';
import { CPU, portBConfig, portDConfig } from 'avr8js';
import { Board, stepAvr } from './board.js';
import { C64, LINE, LINES } from './c64.js';
import { StreamTiming, VideoTiming, cvdFile, CVD_READY, watchCvdDisplay } from './timing.js';

test('AVR completes OUT SPL before accepting an IRQ pending at OUT SREG', () => {
  const avr = new CPU(Uint16Array.of(0xbfde, 0xbe0f, 0xbfcd, 0, 0x9518), 2048);
  avr.data[29] = 7;    // OUT SPH,r29
  avr.data[0] = 0x80;  // OUT SREG,r0
  avr.data[28] = 0x42; // OUT SPL,r28
  const irq = { address: 4, flagRegister: 0x3c, flagMask: 2 };
  avr.addClockEvent(() => avr.queueInterrupt(irq), 2);
  stepAvr(avr);
  stepAvr(avr);
  assert.equal(avr.pc, 2);
  assert.equal(avr.nextInterrupt, 4);
  stepAvr(avr);
  assert.equal(avr.cycles, 7);
  assert.equal(avr.pc, 4);
  assert.equal(avr.SP, 0x740);
  avr.queueInterrupt(irq);
  stepAvr(avr); // RETI
  assert.equal(avr.pc, 3);
  assert.equal(avr.SP, 0x742);
  stepAvr(avr); // one NOP, then the second IRQ
  assert.equal(avr.pc, 4);
  assert.equal(avr.cycles, 16);
  assert.equal(avr.SP, 0x740);
});

test('C64 banking, badline read suppression and the two NMI sources', () => {
  let edges = 0;
  const c64 = new C64({ cart: Buffer.alloc(65536, 0xa5) }, () => ++edges);
  c64.exrom = true;
  c64.write(0, 0x2f);
  c64.write(1, 0x37);
  c64.write(0x8000, 0x55);
  assert.equal(c64.read(0x8000), 0xa5);
  c64.cpu.RDY = false;
  c64.read(0xdf00);
  c64.cpu.RDY = true;
  c64.read(0xdfff);
  c64.write(1, 0x34);
  c64.read(0xdf00);
  assert.equal(edges, 1);
  assert.equal(c64.read(0x8000), 0x55);
  c64.write(1, 0x37);
  c64.write(0xdd0d, 0x81);
  c64.write(0xdd04, 1);
  c64.write(0xdd05, 0);
  c64.write(0xdd0e, 9); // one-shot
  for (let i = 0; i < 3; i++) c64.cia2.tick();
  assert.equal(c64.cia2.irq, false);
  c64.cia2.tick();
  c64.lines();
  assert.equal(c64.cpu.NMI, true);
  c64.cartNmi = true;
  assert.equal(c64.read(0xdd0d), 0x81);
  assert.equal(c64.cpu.NMI, true);
  c64.cartNmi = false;
  c64.lines();
  assert.equal(c64.cpu.NMI, false);
});

function powerOn(options) {
  const kernal = Buffer.alloc(8192, 0xea);
  kernal.writeUInt16LE(0xe000, 0x1ffc);
  return new Board(new Uint16Array(16384), { kernal }, {}, false, undefined, options);
}

test('power-on RESET is visible on D9, PAL and AVR start independently', () => {
  const b = powerOn({ resetMs: 1, avrStartMs: 2, floatingLow: true });
  assert.equal(b.avr.data[0x54], 1);
  assert.equal(b.c64.exrom, true);
  assert.equal(b.avr.readData(portBConfig.PIN) & 2, 0);
  b.run(0.5);
  assert.ok(b.c64.cycle > 0);
  assert.equal(b.c64.cpu.PC, 0);
  b.run(1);
  assert.ok(b.c64.cpu.PC >= 0xe000);
  assert.equal(b.avr.cycles, 0);
  assert.equal(b.avr.readData(portBConfig.PIN) & 2, 2);
  b.run(1);
  assert.equal(b.avr.cycles, 8000);
  assert.equal(b.ms, 2.5);
  b.avr.writeData(portDConfig.PORT, 4); // internal pull-up, still input
  assert.equal(b.c64.exrom, false);
  assert.equal(b.exromDriveMs, null);
  b.avr.writeData(portDConfig.DDR, 4);
  assert.equal(b.exromDriveMs, 2.5);
  assert.equal(b.resets, 0);
});

test('releasing AVR reset cannot release an externally held C64', () => {
  const b = powerOn({ resetMs: 1, avrStartMs: 0 });
  b.run(0.25);
  assert.equal(b.avr.cycles, 4000);
  b.avr.writeData(portBConfig.DDR, 2);
  b.avr.writeData(portBConfig.DDR, 0);
  assert.equal(b.resets, 0);
  b.run(0.5);
  assert.equal(b.c64.cpu.PC, 0);
  b.run(0.5);
  assert.ok(b.c64.cpu.PC >= 0xe000);
});

test('D3 pulse is sampled on the AVR clock and has an absolute end', () => {
  const b = powerOn({ avrStartMs: 0, io2Ns: 500 });
  const d3 = () => b.avr.readData(portDConfig.PIN) & 8;
  b.c64.io2(0);
  assert.equal(d3(), 8);
  b.run(1 / 16000);
  assert.equal(d3(), 0);
  b.run(7 / 16000);
  assert.equal(d3(), 0);
  b.run(1 / 16000);
  assert.equal(d3(), 8);
});

test('CIA force-load pipeline, underflow, ICR acknowledgement and IRQ phase', () => {
  for (const early of [false, true]) {
    const cia = new C64({}, () => {}, early).cia1;
    cia.write(13, 0x81);
    cia.write(5, 0);
    cia.write(4, 3);
    cia.write(14, 0x11);
    const counts = [], edges = [];
    cia.onTimerA = () => edges.push(counts.length + 1);
    for (let i = 1; i <= 10; i++) {
      cia.tick();
      counts.push(cia.read(4));
      if (i === 6) {
        assert.equal(cia.irq, early);
        assert.equal(cia.read(13), early ? 0x81 : 1);
      }
      if (i === 7) assert.equal(cia.irq, false);
    }
    assert.deepEqual(counts, [255, 3, 3, 2, 1, 3, 3, 2, 1, 3]);
    assert.deepEqual(edges, [6, 10]);
    cia.tick();
    cia.write(13, 1);
    assert.equal(cia.irq, true);
    assert.equal(cia.read(13), 0x81);
    assert.equal(cia.irq, false);
  }
});

test('WAV catches stale identical bytes, a late low nibble and wrong SID source bits', () => {
  const t = new StreamTiming('sid', Buffer.from([0x80, 0x80]));
  t.strobe(1, 10, 0);
  t.write('PIN', 'D', 20);
  t.write('PIN', 'C', 22);
  t.read(16, 254, 0, 0x80);
  t.strobe(91, 1472, 0);
  assert.throws(() => t.read(106, 1716, 0, 0x80), /missing or late/);
  t.write('PIN', 'D', 1711);
  t.write('PIN', 'C', 1713);
  assert.throws(() => t.read(106, 1716, 0, 0x80), /setup deadline/);
  const exact = new StreamTiming('sid', Buffer.from([0x8f]));
  exact.strobe(0, 0, 0);
  exact.write('PIN', 'D', 10);
  exact.write('PIN', 'C', 12);
  assert.throws(() => exact.read(15, 244, 0, 0x80), /ROML returned/);
});

test('Video stream: markers, chunk data, read deadline and /IO2 spacing', () => {
  const bytes = Buffer.from([0x11, 0x22]);
  const t = new VideoTiming(bytes);
  let cycle = 0;
  // One /IO2 edge, the AVR's PIND/PINC toggles, and the ROML read.
  const transfer = (value, { gap = 14, pins = true, spacing = 18 } = {}) => {
    cycle += spacing;
    const edge = cycle * 16;
    t.strobe(cycle, edge, 0, edge + 8);
    if (pins) {
      t.write('PIN', 'D', edge + 40);
      t.write('PIN', 'C', edge + 42);
    }
    t.read(cycle + gap, edge + gap * 16, 0, value);
  };
  transfer(0);                                         // BUSY: ask again
  assert.throws(() => transfer(0x80), /marker/);
  t.pending = null;
  transfer(CVD_READY);
  assert.throws(() => transfer(0x11, { spacing: 17 }), /cycles after the last/);
  t.pending = null;
  assert.throws(() => transfer(0x11, { gap: 13 }), /took 13 cycles/);
  t.pending = null;
  assert.throws(() => transfer(0x11, { pins: false }), /missing or late AVR D\/C/);
  t.pending = null;
  assert.throws(() => transfer(0x12), /ROML returned \$12, expected \$11/);
  t.pending = null;
  transfer(0x11);
  transfer(0x22);
  transfer(0);                                         // zeros past the end of the file
  assert.equal(t.count, 3);
  assert.match(t.finish(), /^3 file bytes, 1 BUSY markers/);
});

test('CVD display: picture bytes, bank order, a written screen bitmap and the schedule', () => {
  const board = powerOn({});
  const { c64 } = board;
  board.stream = { count: 1 };
  const video = cvdFile(2, 25, n => Buffer.alloc(n, 0x5a));
  const check = watchCvdDisplay(board, video);
  c64.write(0, 0x2f);
  c64.write(1, 0x37);
  c64.write(0xd011, 0x3b);
  c64.write(0xd016, 0xd8);
  c64.write(0xd018, 0x18);
  c64.write(0xdd02, 3);
  for (let cell = 3 * 40; cell < 23 * 40; cell++) {
    c64.write(0x400 + cell, 0xbf);
    c64.write(0x4400 + cell, 0xbf);
    c64.write(0xd800 + cell, 1);
  }
  const fill = bank => c64.ram.fill(0x5a, bank + 0x2000 + 960, bank + 0x2000 + 960 + 6400);
  fill(0);
  c64.ram[0x2000 + 960 + 77] = 0x5b;
  c64.cycle = 250 * LINE;
  assert.throws(() => c64.write(0xdd00, 3), /picture 0 byte 38 is \$5a\/\$5b/);
  c64.ram[0x2000 + 960 + 77] = 0x5a;
  c64.cycle = 100 * LINE;
  assert.throws(() => c64.write(0xdd00, 3), /raster 100/);
  c64.cycle = 250 * LINE;
  c64.write(0xdd00, 3);                                 // picture 0, bank 0
  assert.throws(() => c64.write(0x2000 + 960, 0), /bitmap 0 written/);
  fill(0x4000);
  c64.cycle += 5 * LINE * LINES;
  assert.throws(() => c64.write(0xdd00, 3), /bank order/);
  assert.throws(() => c64.write(0xdd00, 2), /late, after 5 PAL frames/);
  c64.cycle -= 3 * LINE * LINES;
  c64.write(0xdd00, 2);                                 // picture 1, bank 1, on time
  assert.match(check(), /^25\.00 pictures\/s over 2 PAL frames/);
});
