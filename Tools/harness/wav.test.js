// Fast checks of the assembled SID playback IRQ: the table of each SID
// mode, the sample count, the 90-cycle output and the exit keys. run.js
// wav additionally tests the boot, selector, AVR, SD refills and the menu.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DECODE } from '@sfotty-pie/sfotty';
import { Arm2Sid, C64 } from './c64.js';

const root = new URL('../../EasySD/build/', import.meta.url);
const prg = readFileSync(new URL('plugins/wavplugin.prg', root));
const labels = readFileSync(new URL('symbol/wavplugin.txt', root), 'utf8');
const ws = Object.fromEntries([...labels.matchAll(/^(\w+)\s*=\s*(\$[a-f0-9]+|\d+)\s*$/gmi)]
  .map(([, name, v]) => [name, Number(v.replace('$', '0x'))]));

function play(data, { restore = false, key = null, joystick = 0xff, stop = false, mode = ws.PLAYTYPE_SID8_8580 } = {}) {
  const kernal = Buffer.alloc(8192);
  kernal.writeUInt16LE(0x0200, 0x1ffc);
  // $FFFA -> SEI, JMP ($0318), as the real one.
  kernal.set([0x78, 0x6c, 0x18, 3], 0x1e43);
  kernal.writeUInt16LE(0xfe43, 0x1ffa);
  const cart = Buffer.alloc(65536);
  for (let b = 0; b < 256; b++) cart[0x100 * b + 0xab] = b;
  let edges = 0, reads = 0, lastEdge = 0, firstRead = Infinity;
  const quiet = !key && joystick === 0xff;   // KEYCHECK takes its short path
  const c = new C64({ kernal, cart }, () => {
    assert.equal(edges, reads, 'unfinished ROML access');
    assert.ok(edges < data.length, 'read past EOF');
    // The IRQ waits for the foreground instruction: exactly 90 cycles apart
    // in the JMP loop and the no-key check, 87-93 while a column is low.
    if (edges && quiet) assert.equal(c.cycle - lastEdge, 90, 'IO2 strobe spacing');
    if (edges && !quiet) assert.ok(Math.abs(c.cycle - lastEdge - 90) <= 3, 'IO2 strobe spacing');
    lastEdge = c.cycle;
    c.page = data[edges++];
    if (key && edges === 40) c.key = null;
    if (stop && edges === 300) c.key = key;
  });
  c.key = key;
  // $D418 writes: [cycle, value, written by STOP_PLAYBACK]
  const volume = [];
  const write = c.write.bind(c);
  c.write = (addr, value) => {
    const pc = c.cpu.PC;
    if (addr === 0xd418) volume.push([c.cycle, value, pc >= ws.STOP_PLAYBACK && pc < ws.STOP_PLAYBACK + 32]);
    write(addr, value);
  };
  const read = c.read.bind(c);
  c.read = addr => {
    if (addr === 0x80ab) {
      assert.equal(c.cycle - lastEdge, 15, 'ROML setup interval');
      firstRead = Math.min(firstRead, c.cycle);
      reads++;
    }
    return addr === 0xdc01 ? read(addr) & joystick : read(addr);
  };
  c.exrom = true;
  const { ram } = c;
  ram[0] = 0x2f;
  ram[1] = 0x37;
  ram.set(prg.subarray(2), prg.readUInt16LE(0));
  ram[ws.PLAYTYPE] = mode;
  ram.writeUInt32LE(data.length, ws.INFOBUF + ws.INFO_WAV_LENGTH);
  ram.set([0x20, ws.COUNT_SAMPLES & 255, ws.COUNT_SAMPLES >> 8,  // JSR COUNT_SAMPLES
    0xb0, 3, 0x4c, ws.StartPlayback & 255, ws.StartPlayback >> 8], 0x200);
  const done = data.length ? ws.STOP_PLAYBACK : 0x208;
  const deadline = 10000 + data.length * 90;
  while (c.cpu.PC !== done || c.cpu.state !== DECODE) {
    if (c.cycle > deadline) assert.fail('Timed out waiting for end of playback');
    if (restore && edges && c.cycle % 1009 < 20) c.restoreDown = true;
    else c.restoreDown = false;
    c.lines();
    c.tick();
  }
  if (!data.length) return assert.equal(edges, 0);
  // An IRQ due before STOP_PLAYBACK's SEI still plays its byte; then the
  // SID is muted.
  while (!volume.some(w => w[2])) {
    if (c.cycle > deadline) assert.fail('Timed out waiting for mute');
    c.tick();
  }
  const mute = volume.findIndex(w => w[2]);
  assert.equal(volume[mute][1], 0, 'SID muted at exit');
  assert.equal(mute, volume.length - 1, 'no sample after the mute');
  assert.equal(edges, reads);
  // A new exit key press is seen at the next key check, every 256 samples.
  if (stop) assert.ok(reads > 300 && reads <= 300 + 256, 'stopped after ' + reads);
  else assert.equal(reads, data.length);
  const table = ram.subarray(ws.D418_TABLE, ws.D418_TABLE + 256);
  const out = volume.slice(0, mute).filter(([cycle]) => cycle > firstRead);
  assert.equal(out.length, reads);
  for (let i = 0; i < out.length; i++) {
    assert.equal(out[i][1], table[data[i]], 'sample ' + i);
    if (quiet) assert.equal(out[i][0] - out[0][0], 90 * i, 'SID write ' + i);
  }
  return table;
}

const TABLES = {
  [ws.PLAYTYPE_SID8_6581]: ws.TABLE_6581,
  [ws.PLAYTYPE_SID8_8580]: ws.TABLE_8580,
  [ws.PLAYTYPE_ARM2SID]: ws.TABLE_ARM2SID,
};

test('SID modes: their table, every code, the count and the final mute', () => {
  const codes = n => Buffer.from(Array.from({ length: n }, (_, i) => i & 255));
  for (const mode of [ws.PLAYTYPE_SID8_6581, ws.PLAYTYPE_SID8_8580, ws.PLAYTYPE_ARM2SID, ws.PLAYTYPE_SID4]) {
    for (const n of [1, 200, 255, 256, 257, 65537]) {
      const table = play(codes(n), { mode });
      const expected = mode === ws.PLAYTYPE_SID4 ? Array.from({ length: 256 }, (_, i) => i >> 4)
        : [...prg.subarray(2 + TABLES[mode] - prg.readUInt16LE(0), 2 + TABLES[mode] - prg.readUInt16LE(0) + 256)];
      assert.deepEqual([...table], expected, 'table of mode ' + mode);
    }
  }
  play(Buffer.alloc(0));
});

test('SID modes: a held exit key, the joystick and other keys do not stop playback', () => {
  const samples = Buffer.from(Array.from({ length: 1024 }, (_, i) => i * 127 & 255));
  for (const key of [[0, 1], [7, 4], [7, 7]]) play(samples, { key, stop: true });
  for (const key of [[0, 4], [7, 1], [3, 7]]) play(samples, { key });
  play(samples, { joystick: 0x6d });
});

test('RESTORE does not disturb playback', () => {
  play(Buffer.from(Array.from({ length: 1024 }, (_, i) => i * 127 & 255)), { restore: true });
});

// ARMSID_FOR_WAV, then ARMSID_BACK, on an ARM2SID with these settings.
function setUp(options) {
  const kernal = Buffer.alloc(8192);
  kernal.writeUInt16LE(0x0200, 0x1ffc);
  const c = new C64({ kernal, cart: Buffer.alloc(65536) }, () => {});
  const arm2 = c.arm2 = new Arm2Sid(options);
  c.armsid = true;
  c.ram.set([0x2f, 0x37]);
  c.ram.set(prg.subarray(2), prg.readUInt16LE(0));
  c.ram[ws.SID_MODEL] = Number(options.models[0] === '8');  // DETECT_SID
  const call = to => [0x20, to & 255, to >> 8];
  c.ram.set([0x78, ...call(ws.ARMSID_FOR_WAV), 0xea, ...call(ws.ARMSID_BACK), 0x4c, 8, 2], 0x200);
  const until = pc => {
    for (const end = c.cycle + 1e6; c.cpu.PC !== pc || c.cpu.state !== DECODE; c.tick()) assert.ok(c.cycle < end, 'timeout');
    assert.equal(c.armsidOpen, false, 'configuration left open');
    return { model: arm2.models[0], digifix: arm2.digifix && { ...arm2.digifix } };
  };
  return { played: until(0x204), after: until(0x208), arm2 };
}

test('an ARMSID is set to 8580 and back, one on 8580 is not touched', () => {
  for (const model of ['6', '7', '8']) {
    const digifix = { software: false, value: -2 };
    const { played, after, arm2 } = setUp({ models: [model, '6'], digifix });
    assert.deepEqual(played, { model: '8', digifix });
    assert.deepEqual(after, { model, digifix });
    assert.deepEqual([arm2.models[1], arm2.saves], ['6', []]);
    if (model === '8') assert.deepEqual(arm2.commands, []);
    assert.ok(!arm2.commands.some(c => c[1] === 'A' || c === 'dI'), 'Digifix is the owner\'s');
  }
});
