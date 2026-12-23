// Fast checks of the assembled SID player: the tune's bytes, where the player
// puts itself, songs, rates, banks, clock and keys. run.js sid adds the
// firmware, the menu and the card.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Arm2Sid } from './c64.js';
import { FRAME, SidMachine, psid, ss, testTune } from './sid.js';

const PAL = 985248;

// Loads `file` and runs to the first init; checks the memory there.
function start(data, options = {}, machine = {}) {
  const load = options.load ?? 0x1000;
  const m = new SidMachine(psid(data, { load, ...options }), machine);
  const { ram } = m.c;
  const init = options.init || load;
  assert.ok(m.run(8e6, pc => pc === init), 'init never called');
  assert.equal(m.c.exrom, false, 'cartridge still visible at init');
  assert.ok(ram.subarray(load, load + data.length).equals(data), 'tune bytes');
  // The resident part: free pages, away from tune, screen and I/O.
  const first = m.base, last = first + ss.RESIDENT_PAGES * 256 - 1;
  assert.ok(first >= 0x800 && (last < 0x8000 || (first >= 0xc000 && last < 0xd000)), 'player at $' + first.toString(16));
  assert.ok(last < load || first >= load + data.length, 'player over the tune');
  return m;
}

function tap(m, row, column) {
  m.c.key = [row, column];
  m.run(100000);
  m.c.key = null;
  m.run(100000);
}

test('every byte of the tune, wherever it loads', () => {
  for (const [load, length, options] of [
    [0x1000, 60], [0x1000, 76], [0x1000, 77], [0x1000, 276], [0x1000, 277], [0x0800, 0x7000],
    [0x9000, 0x4567], [0xd000, 0x3000], [0xfe00, 0x200], [0x1000, 0xb000], [0x2000, 0x9123, { embed: true }],
    [0x1000, 1000, { version: 1 }], [0x1000, 1000, { version: 1, embed: true }],
  ]) start(testTune(load, length), { load, ...options }, { busy: length % 3 });
});

test('the header\'s free range is kept to, or left when it is too small', () => {
  const data = testTune(0x1000, 1000);
  for (const [page, pages] of [[0x20, 4], [0x40, 8], [0x08, 5], [0xc0, 4]]) {
    const { base } = start(data, { page, pages });
    assert.ok(base >> 8 >= page && (base >> 8) + ss.RESIDENT_PAGES <= page + pages, 'player at $' + base.toString(16));
  }
  start(data, { page: 0xa0, pages: 16 });
  start(data, { page: 0xff });
});

test('no room at all: a message, and a key back to the menu', () => {
  const m = new SidMachine(psid(testTune(0x0900, 0xf700), { load: 0x0900 }));
  m.run(3e6);
  assert.equal(m.text(11), '  No free memory for the player');
  assert.equal(m.text(24, 3, 35), 'SPACE menu');
  const before = m.strobes.length;
  m.c.key = [7, 4];
  assert.ok(m.run(3e6, pc => pc === ss.PROT_CloseFile), 'no exit');
  assert.ok(m.strobes.length > before);
  // Nothing plays, so an ARM2SID keeps its model.
  const arm2 = new Arm2Sid({ models: ['8', '8'] });
  new SidMachine(psid(testTune(0x0900, 0xf700), { load: 0x0900, flags: 0x14 }), { arm2 }).run(3e6);
  assert.deepEqual([arm2.models, arm2.open], [['8', '8'], [false, false]]);
});

test('RESTORE does nothing while a tune plays', () => {
  const m = start(testTune(0x1000));
  m.run(50000);
  m.c.ram.writeUInt16LE(0, 0x902);
  for (let i = 0; i < 100; i++) {
    m.c.restore();
    m.run(FRAME - 20);
  }
  assert.ok(Math.abs(m.c.ram[0x902] - 100) <= 1, 'play calls ' + m.c.ram[0x902]);
});

test('songs, keys and leaving', () => {
  const m = start(testTune(0x1000), { songs: 12, start: 9 });
  const { ram } = m.c;
  m.run(200000);
  const song = (n, inits) => {
    assert.equal(ram[0x900], n - 1, 'A at init');
    assert.equal(ram[0x901], inits, 'init calls');
    assert.equal(m.text(11), '  Song ' + String(n).padStart(2) + ' of 12           Time 00:00');
  };
  let inits = ram[0x901];
  song(9, inits);
  tap(m, 5, 4); song(10, ++inits);           // .
  tap(m, 5, 0); song(11, ++inits);           // +
  tap(m, 5, 4); song(12, ++inits);
  tap(m, 5, 4); song(1, ++inits);
  tap(m, 5, 7); song(12, ++inits);           // ,
  tap(m, 5, 3); song(11, ++inits);           // -
  tap(m, 0, 2); song(12, ++inits);           // cursor right
  for (const shift of [[1, 7], [6, 4]]) {    // SHIFT and that key: left
    m.c.key = [shift];
    m.run(100000);
    m.c.key = [shift, [0, 2]];
    m.run(100000);
    m.c.key = [[0, 2]];                      // SHIFT up first is no cursor right
    m.run(100000);
    m.c.key = null;
    m.run(100000);
    song(shift[0] === 1 ? 11 : 10, ++inits);
  }
  tap(m, 5, 4); song(11, ++inits);
  for (const key of [[0, 4], [5, 1], [3, 7]]) tap(m, ...key);
  song(11, inits);
  m.c.key = [7, 7];
  const from = m.strobes.length;
  m.run(300000);
  // PROT_StartTalking and COMMAND_EXIT_TO_MENU: two strobes a bit.
  const bits = m.strobes.slice(from);
  assert.equal(bits.length, 64);
  const bytes = [0, 0, 0, 0];
  for (let i = 0; i < 32; i++) if (bits[2 * i + 1] - bits[2 * i] > 560) bytes[i >> 3] |= 1 << (i & 7);
  assert.deepEqual(bytes, [0x64, 0x46, 0x17, 31]);
});

test('a key still down from the menu does not leave', () => {
  const m = new SidMachine(psid(testTune(0x1000)));
  m.c.key = [0, 1];
  m.run(3e6);
  const from = m.strobes.length;
  m.c.key = null;
  m.run(100000);
  assert.equal(m.strobes.length, from);
  assert.ok(m.c.ram[0x902] > 10, 'not playing');
  m.c.key = [0, 1];
  m.run(200000);
  assert.ok(m.strobes.length > from, 'RETURN did not leave');
});

test('256 songs and the speed bits', () => {
  // The rate each song starts with: CIA default or once a picture.
  const latch = (song, options) => {
    const m = start(testTune(0x1000), { songs: 256, start: song, speed: 0x80000002, ...options });
    m.run(60000);
    assert.equal(m.text(11, 3, 15), 'Song ' + String(song).padStart(3) + ' of 256');
    return m.c.cia1.latch[0] === 0x4025;
  };
  for (const [song, cia] of [[1, false], [2, true], [3, false], [32, true], [33, true], [34, true], [256, true]])
    assert.equal(latch(song), cia, 'song ' + song);
  for (const options of [{ version: 1 }, { flags: 0x16 }])
    for (const [song, cia] of [[2, true], [33, false], [34, true], [64, true], [255, false]])
      assert.equal(latch(song, options), cia, 'PlaySID song ' + song);
});

test('play calls per second and the clock', () => {
  for (const [flags, speed, period] of [[0x14, 0, FRAME], [0x18, 0, 16469], [0x1c, 0, FRAME], [0, 0, FRAME],
    [0x14, 1, 0x4026], [0x18, 1, 0x3ffc]]) {
    const m = start(testTune(0x1000), { flags, speed });
    const { ram } = m.c;
    m.run(50000);
    ram.writeUInt16LE(0, 0x902);     // what the plugin left there
    m.run(10 * PAL);
    assert.ok(Math.abs(ram.readUInt16LE(0x902) - 10 * PAL / period) <= 1, 'play calls, flags ' + flags + ', speed ' + speed);
    assert.equal(m.text(11), '  Time 00:10');
  }
});

test('the clock counts minutes', () => {
  const m = start(testTune(0x1000));
  m.run(62 * PAL + 50000);
  assert.equal(m.text(11), '  Time 01:02');
});

test('$01 follows the address of init and play', () => {
  for (const [load, bank] of [[0x1000, 0x37], [0xa000, 0x36], [0xc000, 0x36], [0xd000, 0x34], [0xe000, 0x35]]) {
    const m = start(testTune(load), { load });
    assert.equal(m.c.ram[1] & 7, bank & 7, 'init at $' + load.toString(16));
    assert.ok(m.run(100000, pc => pc === load + 3), 'play never called');
    assert.equal(m.c.ram[1] & 7, bank & 7, 'play at $' + load.toString(16));
    assert.equal(m.c.ram[0x2a6], 1, 'PAL flag');
  }
});

test('what the file does not say is left out', () => {
  const m = songs => start(testTune(0x1000), { songs, flags: 0 });
  assert.equal(m(1).text(16), '');
  assert.equal(start(testTune(0x1000), { flags: 0x04 }).text(16), '  Tune   PAL');
  assert.equal(start(testTune(0x1000), { flags: 0x3c }).text(16), '  Tune   6581, 8580  PAL, NTSC');
  assert.equal(m(99).text(24, 3, 35), '. next   , previous   SPACE menu');
  for (const songs of [2, 9, 10, 99]) assert.equal(m(songs).text(11, 3, 15).replace(/ +/g, ' '), 'Song 1 of ' + songs);
  for (const songs of [100, 101, 255]) assert.equal(m(songs).text(11, 3, 15), 'Song   1 of ' + songs);
});

test('the first song is on the screen while the tune still loads', () => {
  for (const [songs, first, shown] of [[2, 2, 'Song  2 of 2'], [19, 12, 'Song 12 of 19'], [120, 7, 'Song   7 of 120'],
    [200, 134, 'Song 134 of 200'], [5, 9, 'Song  1 of 5'], [256, 3, 'Song   3 of 256']]) {
    const m = new SidMachine(psid(testTune(0x1000, 3000), { songs, start: first }));
    assert.ok(m.run(8e6, pc => pc === ss.MOVER));
    assert.equal(m.text(11, 3, 15), shown);
    assert.equal(m.colour(11, 9), 3);
    assert.ok(m.run(8e6, pc => pc === 0x1000 && !m.c.exrom));
    assert.equal(m.text(11, 3, 15), shown, 'another place once it plays');
  }
});

test('a text ends at its first 0', () => {
  const m = start(testTune(0x1000), { title: 'Short\0rubbish behind', author: '\0x' });
  assert.equal(m.text(4), '  Short');
  assert.equal(m.text(5), '');
});

test('init may turn interrupts on, and play allow them', () => {
  // At $E000 the vectors are the tune's own RAM: nothing that could take one.
  const data = testTune(0xe000, 400), at = 0x100;
  data.set([0x4c, at, 0xe1], 0);
  data.set([0xa9, 0x81, 0x8d, 0x0d, 0xdc, 0x8d, 0x1a, 0xd0, 0x4c, 6, 0xe0], at);
  data.set([0x58, 0xea, 0xea, 0xee, 2, 9, 0x60], 3 + 0x10d);
  data.set([0x4c, 0x10, 0xe1], 3);
  const m = start(data, { load: 0xe000 });
  m.run(50000);
  m.c.ram.writeUInt16LE(0, 0x902);
  m.run(100 * FRAME);
  assert.ok(Math.abs(m.c.ram[0x902] - 100) <= 1, 'play calls ' + m.c.ram[0x902]);
});

test('the frame is the menu\'s', () => {
  const m = start(testTune(0x1000), { songs: 2 });
  const menu = readFileSync(new URL('../../EasySD/build/menu.bin', import.meta.url)).subarray(2);
  const row = n => m.c.ram.subarray(0x400 + n * 40, 0x428 + n * 40);
  for (const [n, from] of [[0, 0], [9, 23], [13, 23], [23, 23]]) assert.deepEqual([...row(n)], [...menu.subarray(from * 40, from * 40 + 40)]);
  for (let n = 1; n < 23; n++) if (n !== 9 && n !== 13) assert.ok(row(n)[0] === 0x5d && row(n)[39] === (n === 1 ? 0x6e : 0x5d), 'row ' + n);
  assert.equal(String.fromCharCode(...[...m.c.ram.subarray(0x42b, 0x435)].map(b => b - 128 < 27 ? b - 32 : b - 128)), 'SID player');
});

test('the screen', () => {
  const m = start(testTune(0x1000), { title: 'A title of thirty-two letters ok', author: 'Björn Ågren (Zoë) [x_y]',
    released: '1987 Ocean', songs: 1, flags: 0x24, version: 3, second: 0x42 });
  const lines = ['A title of thirty-two letters ok', 'Bjorn Agren (Zoe) \x1bx' + String.fromCharCode(0x64) + 'y\x1d', '1987 Ocean'];
  lines.forEach((line, i) => assert.equal(m.text(4 + i), '  ' + line));
  m.run(30000);
  assert.equal(m.text(11), '  Time 00:00');          // one song: no number, no keys to change it
  assert.equal(m.text(24, 3, 35), 'SPACE menu');
  assert.equal(m.text(16), '  Tune   8580  PAL');
  assert.equal(m.text(17), '  SID    6581');
  assert.equal(m.text(18), '  SID 2  $D420 not in this C64');
  assert.equal(m.text(19), '');
  assert.equal(m.text(21), '  Made for the other SID model');
  // White: title and chips; cyan: what changes, and the keys; else dark grey.
  for (const [row, col, colour] of [[4, 3, 1], [5, 3, 11], [6, 3, 11], [11, 3, 11], [11, 8, 3], [11, 12, 3], [16, 3, 11],
    [16, 10, 1], [16, 16, 11], [17, 10, 1], [18, 10, 1], [24, 3, 3], [24, 9, 11], [23, 20, 1], [0, 28, 1], [0, 29, 0]])
    assert.equal(m.colour(row, col), colour, 'colour at ' + row + ',' + col);
});

const dual = (second, machine, options = {}) => {
  const m = start(testTune(0x1000), { version: 3, second, songs: 2, ...options }, machine);
  m.run(50000);
  return m;
};
const at = second => '$D' + (second >> 4 & 15).toString(16).toUpperCase() + (second & 15).toString(16).toUpperCase() + '0';

test('a second SID of its own is found, silenced and gets its volume', () => {
  for (const [second, secondSid] of [[0x42, 0xd420], [0x50, 0xd500], [0x7e, 0xd7e0], [0xe0, 0xde00]]) {
    const m = dual(second, { secondSid });
    assert.equal(m.text(18), '  SID 2  ' + at(second) + ' plays');
    const [{ regs, log }] = m.c.others;
    assert.equal(regs[0x18], 15, 'volume');
    regs.fill(0xaa);
    log.length = 0;
    tap(m, 5, 4);
    assert.ok(regs.subarray(0, 0x18).every(b => b === 0), 'not silenced between songs');
    assert.equal(regs[0x18], 15);
  }
});

test('no second SID: a mirror of the first, open bus, or the cartridge', () => {
  assert.equal(dual(0x42).text(18), '  SID 2  $D420 not in this C64');
  assert.equal(dual(0xe0).text(18), '  SID 2  $DE00 not in this C64');
  assert.equal(dual(0xf0).text(18), '  SID 2  $DF00 used by EasySD');
  for (const second of [0, 0x40, 0x43, 0x80, 0xd0]) assert.equal(dual(second).text(18), '', 'address ' + second);
  assert.equal(dual(0x42, {}, { version: 2 }).text(18), '');
  assert.equal(dual(0x42, { secondSid: 0xd420 }, { version: 4, third: 0x44 }).text(19), '  SID 3  $D440');
});

test('an ARM2SID puts its other channel at the address', () => {
  for (const [second, slot, options] of [
    [0x42, 1, {}], [0x50, 2, {}], [0x52, 3, {}], [0xe0, 4, { io: true }], [0x42, 1, { mode: 6, map: [1, 1, 1, 1, 0, 0, 3, 3] }],
    [0x42, 1, { map: [2, 2, 2, 2, 0, 0, 0, 0], mono: 1 }], [0x42, 4, { socket: 1, map: [1, 0, 0, 0, 3, 0, 0, 0] }],
  ]) {
    const arm2 = new Arm2Sid(options), before = [...arm2.map];
    const m = dual(second, { arm2 });
    assert.ok(m.again, 'not set up');
    assert.equal(m.text(18), '  SID 2  ' + at(second) + ' plays');
    before[slot] = 3 - before[0];
    assert.deepEqual(arm2.map, before, 'the other slots stay');
    assert.deepEqual([arm2.mode, arm2.mono, arm2.socket], [(options.mode ?? 0) & 4, options.mono ?? 0, options.socket ?? 0]);
    assert.deepEqual(arm2.saves, [0xc0], 'saved to RAM once, never to flash');
  }
});

test('an ARM2SID that has it there already, or cannot, is left alone', () => {
  let arm2 = new Arm2Sid({ map: [1, 2, 1, 2, 0, 0, 0, 0] });
  assert.equal(dual(0x42, { arm2 }).text(18), '  SID 2  $D420 plays');
  assert.deepEqual(arm2.saves, []);
  // It is asked, not tried out: the other channel's OSC3 does not matter.
  arm2 = new Arm2Sid({ map: [2, 1, 2, 1, 0, 0, 0, 0], osc3: false });
  assert.equal(dual(0x42, { arm2 }).text(18), '  SID 2  $D420 plays');
  assert.deepEqual([arm2.saves, arm2.open], [[], [false, false]]);
  arm2 = new Arm2Sid({ osc3: false });
  assert.equal(dual(0x42, { arm2 }).text(18), '  SID 2  $D420 plays', 'put there, then asked');
  // $D440 looks like $D400 to the chip.
  arm2 = new Arm2Sid();
  assert.equal(dual(0x44, { arm2 }).text(18), '  SID 2  $D440 not in this C64');
  assert.deepEqual(arm2.saves, []);
  // A5 not wired: tried once, then the tune plays on one.
  arm2 = new Arm2Sid({ a5: false });
  assert.equal(dual(0x42, { arm2 }).text(18), '  SID 2  $D420 not in this C64');
  assert.deepEqual(arm2.saves, [0xc0]);
  arm2 = new Arm2Sid();
  assert.equal(dual(0, { arm2 }, { flags: 4 }).text(18), '');
  assert.ok(arm2.commands.every(c => c === 'II'), 'a tune for one SID of any model changes nothing');
  arm2 = new Arm2Sid({ map: [1, 2, 1, 2, 0, 0, 0, 0] });
  assert.equal(dual(0, { arm2 }, { flags: 4 }).text(18), '  SID 2  $D420 not used by this tune');
  assert.ok(arm2.commands.every(c => c === 'II'));
});

test('an ARMSID is set to the model of the tune, and back on leaving', () => {
  for (const [flags, before, during] of [
    [0x24, ['6', '6'], ['8', '8']], [0x24, ['7', '8'], ['8', '8']], [0x14, ['8', '7'], ['6', '7']],
    [0x64, ['6', '8'], ['8', '6']], [0x94, ['8', '6'], ['6', '8']], [0x34, ['7', '8'], ['7', '8']], [0x04, ['8', '6'], ['8', '6']],
  ]) {
    const arm2 = new Arm2Sid({ map: [1, 2, 0, 0, 0, 0, 0, 0], models: before });
    const m = dual(0x42, { arm2 }, { flags });
    assert.deepEqual(arm2.models, during, 'flags ' + flags);
    assert.equal(m.text(21), '');
    if (during[0] !== '7' && during[0] !== before[0]) assert.equal(m.text(17), '  SID    ARMSID ' + { 6: 6581, 8: 8580 }[during[0]]);
    tap(m, 5, 4);
    assert.deepEqual(arm2.models, during, 'a new song keeps it');
    m.c.key = [7, 4];
    m.run(300000);
    assert.deepEqual(arm2.models, before, 'given back');
    assert.deepEqual(arm2.saves, [], 'never saved');
    assert.deepEqual([...arm2.open], [false, false], 'left open');
  }
});
