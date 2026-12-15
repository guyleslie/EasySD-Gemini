import assert from 'node:assert/strict';
import test from 'node:test';
import { CPU, portBConfig, portDConfig } from 'avr8js';
import { Board, stepAvr } from './board.js';
import { C64, LINE, LINES } from './c64.js';
import { StreamTiming, watchCvdDisplay } from './timing.js';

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

test('CVD rejects a stale raster IRQ, missed low level, badline and lost frame', () => {
  const t = new StreamTiming('cvd', Buffer.alloc(800));
  const start = 249 * LINE;
  assert.throws(() => t.strobe(154 * LINE, 0, 0, 8), /raster/);
  t.strobe(start, 0, 0, 8);
  assert.throws(() => t.read(start + 4, 65, 0, 0), /missed/);
  for (let i = 0; i < 400; i++) {
    const edge = i * 195;
    if (i) t.strobe(start + i * 12, edge, 0, edge + 8);
    t.poll(edge + 5, false);
    t.poll(edge + 11, true);
    t.write('PORT', 'D', edge + 14);
    t.write('PORT', 'C', edge + 15);
    t.read(start + i * 12 + 4, edge + 65, 0, 0);
    if (i === 0) assert.throws(() => t.strobe(start + 55, 893, 43), /12 cycles/);
  }
  assert.throws(() => t.strobe(start + LINE * LINES, 319000, 0), /refilling/);
  t.poll(100000, true);
  assert.throws(() => t.strobe(start + 2 * LINE * LINES, 638000, 0), /frame drift/);
});

test('CVD tracks visible colour RAM writes and rejects a premature bank switch', () => {
  const board = powerOn({});
  const { c64 } = board;
  board.stream = { count: 400 };
  watchCvdDisplay(board, Buffer.alloc(4000));
  c64.write(0, 0x2f);
  c64.write(1, 0x34);
  c64.write(0xd800 + 40 * 3, 0x0f); // RAM under the VIC, no colour change
  c64.write(1, 0x37);
  c64.write(0xd011, 0x3b);
  c64.cycle = 75 * LINE;
  assert.throws(() => c64.write(0xd800 + 40 * 3, 9), /VIC fetch/);
  c64.cycle += LINE;
  c64.write(0xd800 + 40 * 3, 9);
  c64.write(0xdd02, 3);
  assert.throws(() => c64.write(0xdd00, 3), /Early or late/);
});
