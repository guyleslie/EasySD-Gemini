// Fast checks of the assembled SID player: the tune's bytes, where the player
// puts itself, songs, rates, banks, clock and keys. run.js sid adds the
// firmware, the menu and the card.
import assert from 'node:assert/strict';
import test from 'node:test';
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
  for (const [page, pages] of [[0x20, 3], [0x40, 8], [0x08, 4], [0xc0, 3]]) {
    const { base } = start(data, { page, pages });
    assert.ok(base >> 8 >= page && (base >> 8) + ss.RESIDENT_PAGES <= page + pages, 'player at $' + base.toString(16));
  }
  start(data, { page: 0xa0, pages: 16 });
  start(data, { page: 0xff });
});

test('no room at all: a message, and a key back to the menu', () => {
  const m = new SidMachine(psid(testTune(0x0900, 0xf700), { load: 0x0900 }));
  m.run(3e6);
  assert.match(m.text(19), /No free memory/);
  const before = m.strobes.length;
  m.c.key = [7, 4];
  assert.ok(m.run(3e6, pc => pc === ss.PROT_CloseFile), 'no exit');
  assert.ok(m.strobes.length > before);
});

test('songs, keys and leaving', () => {
  const m = start(testTune(0x1000), { songs: 12, start: 9 });
  const { ram } = m.c;
  m.run(200000);
  const song = (n, inits) => {
    assert.equal(ram[0x900], n - 1, 'A at init');
    assert.equal(ram[0x901], inits, 'init calls');
    assert.equal(m.text(13), ' Song      ' + String(n).padStart(3) + ' of 12');
  };
  let inits = ram[0x901];
  song(9, inits);
  tap(m, 5, 4); song(10, ++inits);           // .
  tap(m, 5, 0); song(11, ++inits);           // +
  tap(m, 5, 4); song(12, ++inits);
  tap(m, 5, 4); song(1, ++inits);
  tap(m, 5, 7); song(12, ++inits);           // ,
  tap(m, 5, 3); song(11, ++inits);           // -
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
    assert.equal(m.text(13), ' Song      ' + String(song).padStart(3) + ' of 256');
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
    const from = ram.readUInt16LE(0x902);
    m.run(10 * PAL);
    assert.ok(Math.abs(ram.readUInt16LE(0x902) - from - 10 * PAL / period) <= 1, 'play calls, flags ' + flags + ', speed ' + speed);
    assert.equal(m.text(14), ' Time      00:10');
  }
});

test('the clock counts minutes', () => {
  const m = start(testTune(0x1000));
  m.run(62 * PAL + 50000);
  assert.equal(m.text(14), ' Time      01:02');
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

test('the screen', () => {
  const m = start(testTune(0x1000), { title: 'A title of thirty-two letters ok', author: 'Björn Ågren (Zoë) [x_y]',
    released: '1987 Ocean', songs: 1, flags: 0x24, version: 3, second: 0x42 });
  assert.equal(m.text(4), '   A title of thirty-two letters ok');
  assert.equal(m.text(7), '   Bjorn Agren (Zoe) \x1bx' + String.fromCharCode(0x64) + 'y\x1d');
  assert.equal(m.text(10), '   1987 Ocean');
  assert.equal(m.text(16), ' Made for  8580         PAL');
  assert.equal(m.text(19), ' Made for the other SID model');
  assert.equal(m.text(20), ' Made for more than one SID');
});
