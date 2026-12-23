import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { DECODE } from '@sfotty-pie/sfotty';
import { Board, flashImage } from './board.js';
import { StreamTiming, VideoTiming, cvdFile, CVD_RASTER, watchCvdDisplay } from './timing.js';
import { Card, makeDisk } from './sd.js';
import { Arm2Sid } from './c64.js';
import { psid, testTune } from './sid.js';

const { values: args } = parseArgs({ options: {
  roms: { type: 'string' }, hex: { type: 'string' }, trace: { type: 'boolean' },
  scenario: { type: 'string', default: 'normal' }, 'drop-nmi': { type: 'string' },
  'avr-start-ms': { type: 'string' }, 'reset-ms': { type: 'string' }, 'exrom-low': { type: 'boolean' },
  'dirty-ram': { type: 'boolean' }, 'early-irq': { type: 'boolean' }, 'io2-ns': { type: 'string' },
  'sd-wait-bytes': { type: 'string' }, 'setup-ns': { type: 'string' },
  'ram-used': { type: 'string' }, 'expect-trace': { type: 'boolean' },
}});
const build = fileURLToPath(new URL('../../EasySD/build/', import.meta.url));

function loadRoms() {
  const dir = args.roms || process.env.C64_ROMS || process.env.PATH.split(delimiter)
    .map(bin => join(bin, '..', 'C64'))
    .find(path => existsSync(join(path, 'kernal-901227-03.bin')));
  if (!dir) throw Error('Use --roms PATH to specify the VICE C64 ROM directory.');
  const roms = {
    kernal: readFileSync(join(dir, 'kernal-901227-03.bin')),
    basic: readFileSync(join(dir, 'basic-901226-01.bin')),
    chargen: readFileSync(join(dir, 'chargen-901225-01.bin')),
    cart: readFileSync(join(build, 'IRQLoaderRom.bin')),
  };
  assert.deepEqual(Object.values(roms).map(x => x.length), [8192, 8192, 4096, 65536]);
  return roms;
}

function symbols(file) {
  const labels = readFileSync(join(build, 'symbol', file), 'utf8');
  return Object.fromEntries([...labels.matchAll(/^(\w+)\s*=\s*\$([a-f0-9]+)/gmi)]
    .map(([, name, value]) => [name, parseInt(value, 16)]));
}

// Standard single-CHIP cartridge. ROML: increment $c100 at cold start, then
// spin; a 16 KB CHIP is what the RAM launcher cannot run. Ultimax ROMH (any
// load address but $8000): the reset vector starts code that sets the border
// colour to 7 through I/O, writes $c3 to $c100 and spins.
function cartridge(size = 8192, load = 0x8000, type = 0) {
  const ultimax = load !== 0x8000;
  const crt = Buffer.alloc(80 + size);
  crt.write('C64 CARTRIDGE   ');
  crt.writeUInt32BE(64, 16);
  crt.writeUInt16BE(0x100, 20);
  crt.writeUInt16BE(type, 22);
  // EXROM and GAME line states: 8 KB 0/1, 16 KB 0/0, Ultimax 1/0.
  crt[24] = ultimax ? 1 : 0;
  crt[25] = size > 8192 || ultimax ? 0 : 1;
  crt.write('CHIP', 64);
  crt.writeUInt32BE(16 + size, 68);
  crt.writeUInt16BE(load, 76);
  crt.writeUInt16BE(size, 78);
  if (ultimax) {
    crt.set([0xa9, 7, 0x8d, 0x20, 0xd0, 0xa9, 0xc3, 0x8d, 0, 0xc1, 0x4c, (load + 10) & 255, (load + 10) >> 8], 80);
    crt.writeUInt16LE(load, 80 + size - 4);
  } else {
    crt.set([9, 0x80, 9, 0x80, 0xc3, 0xc2, 0xcd, 0x38, 0x30,
      0xee, 0, 0xc1, 0x4c, 0x0c, 0x80], 80);
  }
  return crt;
}

// A 4 KB Ultimax cartridge with a pattern between its code and its
// vectors, as the sprites and characters a MAX game keeps in ROMH.
function ultimaxGame() {
  const crt = cartridge(4096, 0xf000);
  for (let i = 16; i < 4096 - 6; i++) crt[80 + i] = (i * 37 + 11) & 255;
  return crt;
}

// A PRG: the two-byte load address, then the parts.
function prg(load, ...parts) {
  return Buffer.concat([Buffer.from([load & 255, load >> 8]), ...parts.map(part => Buffer.from(part))]);
}

// Tokenized BASIC lines from `start`: [number, ...items], an item a token
// byte or plain text. The line links are written as if the program had been
// saved at `savedAt` (a VIC-20 or Plus/4 one at $1001), so the launcher has
// to relink them as LOAD does. Tokens: = $b2, POKE $97, PEEK $c2, SYS $9e.
function basic(start, lines, savedAt = start) {
  const out = [];
  let at = start;
  for (const [number, ...items] of lines) {
    const text = Buffer.concat(items.map(item => Buffer.from(typeof item === 'number' ? [item] : item, 'latin1')));
    const next = at + 4 + text.length + 1;
    const link = next + savedAt - start;
    out.push(Buffer.from([link & 255, link >> 8, number & 255, number >> 8]), text, Buffer.from([0]));
    at = next;
  }
  out.push(Buffer.from([0, 0]));
  return Buffer.concat(out);
}

// prg-types. BASIC at $0801: store 42, VARTAB ($2d) and the LOAD end address
// ($ae) at $c100-$c104, then end in READY.
const BASIC_PROGRAM = basic(0x801, [
  [10, 'A', 0xb2, '42:', 0x97, '49408,A'],
  [20, 0x97, '49409,', 0xc2, '(45):', 0x97, '49410,', 0xc2, '(46)'],
  [30, 0x97, '49411,', 0xc2, '(174):', 0x97, '49412,', 0xc2, '(175)'],
], 0x1001);
// Hybrid: loads at $0700, a SYS 2061 line at $0801, machine code at $080d
// that writes $5a to $c100 and spins at $0812. RUN starts reading at $0800,
// which must be 0 here as after LOAD.
const HYBRID = Buffer.concat([noise(0x100, 4), Buffer.from([0]), basic(0x801, [[10, 0x9e, '2061']]),
  Buffer.from([0xa9, 0x5a, 0x8d, 0, 0xc1, 0x4c, 0x12, 0x08])]);
// Machine code at $1000-$ffff, through the ROML, BASIC, I/O and KERNAL areas
// and over the CPU vectors. Writes $a5 to $c100 and spins at $1005.
const BIG = noise(0xf000, 3);
BIG.set([0xa9, 0xa5, 0x8d, 0, 0xc1, 0x4c, 5, 0x10]);

// Deterministic noise: a byte slipped or repeated anywhere in a stream shows.
function noise(length, seed) {
  const bytes = Buffer.alloc(length);
  let x = seed;
  for (let i = 0; i < length; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    bytes[i] = x >>> 24;
  }
  return bytes;
}

// One RIFF chunk, padded to an even length.
function chunk(id, body) {
  const head = Buffer.alloc(8);
  head.write(id, 'latin1');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body, Buffer.alloc(body.length & 1)]);
}

// 8-bit unsigned mono PCM, or what `format` says. `tagged`: a longer fmt chunk
// and other chunks on both sides of the samples, none of which may be played.
function wav(samples, { format = {}, tagged = false } = {}) {
  const { channels = 1, bits = 8, rate = WAV_RATE } = format;
  const fmt = Buffer.alloc(tagged ? 18 : 16), frame = channels * bits / 8;
  fmt.writeUInt16LE(1, 0);
  fmt.writeUInt16LE(channels, 2);
  fmt.writeUInt32LE(rate, 4);
  fmt.writeUInt32LE(rate * frame, 8);
  fmt.writeUInt16LE(frame, 12);
  fmt.writeUInt16LE(bits, 14);
  const tag = length => tagged ? [chunk('LIST', noise(length, 6))] : [];
  return chunk('RIFF', Buffer.concat([Buffer.from('WAVE'), chunk('fmt ', fmt), ...tag(701),
    chunk('data', samples), ...tag(333)]));
}

// Media scenarios: launch from the menu through /PLUGINS/<EXT>PLUGIN.PRG.
const MEDIA = { 'wav': 'SOUND.WAV', 'wav-digimax': 'SOUND.WAV', 'cvd': 'VIDEO.CVD', 'cvd-slow': 'VIDEO.CVD', 'sid': 'TUNE.SID' };
const WAV_RATE = 10947, CVD_PICTURES = 7, CVD_FPS = 15;
// return-dir: a Koala picture saved as a PRG ($6000, 10003 bytes), and the directory
// two long names deep that every launch there must come back to.
const PICTURE = Buffer.concat([Buffer.from([0, 0x60]), noise(10001, 5)]);
const RETURN_DIR = '/Media Files/Second Level';

// Start-up failures: the firmware sends the embedded error screen
// (BootError.s) on SEL. code = BOOT_ERR_* in CartApi.h.
const BOOT_ERRORS = {
  'no-card': { code: 1, text: 'NO SD CARD FOUND' },
  'not-fat': { code: 2, text: 'SD CARD IS NOT FAT32 OR FAT16' },
  'missing-menu': { code: 3, text: 'EASYSD.PRG NOT FOUND' },
  'bad-menu': { code: 4, text: 'EASYSD.PRG IS DAMAGED OR WRONG VERSION' },
  'read-timeout': { code: 5, text: 'SD CARD READ ERROR' },
  'read-error': { code: 5, text: 'SD CARD READ ERROR' },
};

// Screen RAM rows as text: uppercase charset (boot error screen) or the
// menu's mixed-case charset, where ASCII $41-$5A is uppercase.
function screenText(ram, row, count = 1, mixed = false) {
  const lines = [];
  for (let r = row; r < row + count; r++) {
    let text = '';
    for (const byte of ram.subarray(0x400 + r * 40, 0x428 + r * 40)) {
      const c = byte & 127;
      text += c >= 1 && c <= 26 ? String.fromCharCode(c + (mixed ? 96 : 64))
        : c >= 0x20 && c < 0x60 ? String.fromCharCode(c) : ' ';
    }
    lines.push(text);
  }
  return lines.join('\n');
}

function option(name, max) {
  if (args[name] === undefined) return undefined;
  const value = Number(args[name]);
  if (!args[name].trim() || !Number.isFinite(value) || value < 0 || value > max)
    throw Error('--' + name + ' requires 0..' + max);
  return value;
}

function simulate(scenario, power, expectLoader = false) {
  console.log('EasySD / PAL C64  [' + scenario + ']');
  const flash = flashImage(readFileSync(args.hex || join(build, 'harness/EasySD.ino.hex'), 'utf8'));
  const bootError = BOOT_ERRORS[scenario];
  const menu = readFileSync(join(build, 'easysd.prg'));
  const errorScreen = readFileSync(join(build, 'booterror.prg'));
  const errorSym = symbols('BootError.s.txt');
  // An EASYSD.PRG for another API version: the firmware must refuse it.
  const otherVersion = Buffer.from(menu);
  otherVersion[24]++;
  const sym = symbols('easysd.txt');
  // PRG at $2000: write its file number to $c100, then loop.
  // Cross a sector boundary and exercise all 256 EPROM pages.
  function probe(id) {
    const bytes = Buffer.alloc(777);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (id + i) & 255;
    bytes.set([0, 0x20, 0xa9, id, 0x8d, 0, 0xc1, 0x4c, 5, 0x20]);
    return bytes;
  }
  const crt = scenario.startsWith('crt-');
  const launchErrors = scenario === 'launch-errors';
  let files = Array.from({ length: scenario === 'paging' || scenario === 'return-page' ? 86 : 23 }, (_, i) => ({
    name: 'TEST' + String(i + 1).padStart(2, '0') + '.PRG', bytes: probe(i + 1),
  }));
  if (crt) files[0] = { name: 'AUTO.CRT', bytes: cartridge() };
  // Launches the firmware refuses: [file, status line text]. /PLUGINS holds
  // only an empty CVD plugin.
  const damaged = 'FILE IS DAMAGED OR NOT SUPPORTED';
  const WAV_REFUSED = 'NEEDS AN 8-BIT MONO 11 KHZ WAV';
  const refused = [
    // .KOA is no longer a type: a Koala picture is a PRG (PICTURE.PRG below).
    [{ name: 'BADPIC.KOA', bytes: PICTURE }, 'FILE TYPE NOT SUPPORTED'],
    [{ name: 'BADROM.CRT', bytes: cartridge(4096, 0xe000) }, 'CRT TYPE NOT SUPPORTED'],
    [{ name: 'BIG16K.CRT', bytes: cartridge(16384) }, 'CRT TYPE NOT SUPPORTED'],
    [{ name: 'CLIP.CVD', bytes: cvdFile(1, CVD_FPS, length => noise(length, 2)) }, 'PLUGIN DAMAGED: CVDPLUGIN.PRG'],
    [{ name: 'CLIP1.CVD', bytes: Buffer.alloc(800) }, damaged],
    // PRGs the RAM launcher cannot load: no data, the last page past $ffff,
    // or a page over its NMI vector and launcher (an $02a7 autostart).
    [{ name: 'EMPTY.PRG', bytes: Buffer.alloc(0) }, damaged],
    // Epyx FastLoad (type 10) runs its loader from the last ROM page in IO2.
    [{ name: 'EPYX.CRT', bytes: cartridge(8192, 0x8000, 10) }, 'CRT TYPE NOT SUPPORTED'],
    [{ name: 'HEADONLY.PRG', bytes: prg(0x801) }, damaged],
    [{ name: 'LOWLOAD.PRG', bytes: prg(0x2a7, Buffer.alloc(93, 0xea)) }, damaged],
    [{ name: 'OVERTOP.PRG', bytes: prg(0xc000, Buffer.alloc(0x4100, 0xea)) }, damaged],
    [{ name: 'PICTURE.PRG', bytes: PICTURE }, 'PLUGIN MISSING: KOAPLUGIN.PRG'],
    // An RSID, and a PSID cut off after its header.
    [{ name: 'RSID.SID', bytes: psid(testTune(0x1000), { magic: 'RSID', play: 0 }) }, 'SID TYPE NOT SUPPORTED'],
    [{ name: 'SHORT.SID', bytes: psid(Buffer.alloc(0)) }, damaged],
    [{ name: 'SIXTEEN.WAV', bytes: wav(noise(3000, 1), { format: { bits: 16 } }) }, WAV_REFUSED],
    [{ name: 'SOUND.WAV', bytes: wav(noise(3000, 1)) }, 'PLUGIN MISSING: WAVPLUGIN.PRG'],
    [{ name: 'SPEED44.WAV', bytes: wav(noise(3000, 1), { format: { rate: 44100 } }) }, WAV_REFUSED],
    [{ name: 'STEREO.WAV', bytes: wav(noise(3000, 1), { format: { channels: 2 } }) }, WAV_REFUSED],
    [{ name: 'TAGS.WAV', bytes: wav(noise(3000, 1), { tagged: true }).subarray(0, 700) }, damaged],
  ];
  if (launchErrors) {
    files = [{ name: 'PLUGINS', files: [{ name: 'CVDPLUGIN.PRG', bytes: Buffer.alloc(0) }] },
      ...refused.map(([file]) => file), ...files.slice(refused.length + 1)];
  }
  if (scenario === 'prg-types') {
    files = [
      { name: 'BASIC.PRG', bytes: prg(0x801, BASIC_PROGRAM) },
      { name: 'BIG.PRG', bytes: prg(0x1000, BIG) },
      { name: 'HYBRID.PRG', bytes: prg(0x700, HYBRID) },
      { name: 'ULTIMAX.CRT', bytes: ultimaxGame() },
    ];
  }
  const media = MEDIA[scenario];
  // wav plays an 8580 across the 16-bit boundary of the sample count.
  const sid8580 = scenario === 'wav';
  const sound = noise(sid8580 ? 65536 + 3000 : 3000, 1);
  const video = cvdFile(CVD_PICTURES, CVD_FPS, length => noise(length, 2));
  // $1000-$b4ff, over the player's own program and into the EPROM's window.
  const tuneData = testTune(0x1000, 0xa500);
  const tune = psid(tuneData, { songs: 2, title: 'Harness', flags: 0x24 });
  // Other bytes behind the code, so that nothing left of TUNE.SID passes for it.
  const dualData = tuneData.map((byte, i) => i < 64 ? byte : byte ^ 0x5a);
  const dualTune = psid(dualData, { title: 'Two SIDs', version: 3, second: 0x42 });
  // Match mark_sd_system_items_hidden() in the Windows release bundle.
  const plugins = names => ({ name: 'PLUGINS', hidden: true, files: names.map(name =>
    ({ name, hidden: true, bytes: readFileSync(join(build, 'plugins', name.toLowerCase())) })) });
  if (media) {
    files = [
      plugins(['WAVPLUGIN.PRG', 'CVDPLUGIN.PRG', 'SIDPLUGIN.PRG']),
      ...(scenario === 'sid' ? [{ name: 'DUAL.SID', bytes: dualTune }] : []),
      { name: 'SOUND.WAV', bytes: wav(sound, { tagged: true }) },
      { name: 'TUNE.SID', bytes: tune },
      { name: 'VIDEO.CVD', bytes: video },
    ];
  }
  const inner = [
    { name: 'PICTURE.PRG', bytes: PICTURE },
    { name: 'SOUND.WAV', bytes: wav(sound) },
    { name: 'TEST01.PRG', bytes: probe(1) },
    { name: 'VIDEO.CVD', bytes: video },
  ];
  if (scenario === 'return-dir') {
    files = [
      { name: 'Media Files', files: [{ name: 'Second Level', files: inner }] },
      plugins(['CVDPLUGIN.PRG', 'KOAPLUGIN.PRG', 'WAVPLUGIN.PRG']),
    ];
  }
  if (scenario === 'long-names') {
    files[20].name = 'THE LONG GAME 01 - INTRO.PRG';
    files[21].name = 'THE LONG GAME 01 - MUSIC.PRG';
    files[22].name = 'ZZZ.PRG';
  }
  const banks = [0x8000, 0xa000, 0xd000, 0xe000];
  if (scenario === 'prg-banks') {
    files = banks.map(load => ({
      name: 'RAM' + load.toString(16).toUpperCase() + '.PRG',
      bytes: prg(load, [0xa9, load >> 8, 0x8d, 0, 0xc1, 0x4c, 5, load >> 8]),
    }));
    // A REX Utility CRT (type 12), a 4 KB ROML CRT, and an 8 KB ROML image
    // saved as a PRG at $8000.
    files.push({ name: 'REX8K.CRT', bytes: cartridge(8192, 0x8000, 12) },
      { name: 'ROM4K.CRT', bytes: cartridge(4096) },
      { name: 'ROM8000.PRG', bytes: prg(0x8000, cartridge().subarray(80)) });
  }
  if (scenario === 'empty') files = [];
  // Root records are written in reverse order. Equal 31-byte previews
  // must be resolved by FAT index, never by the first matching prefix.
  const prefix = 'A'.repeat(31);
  const longWav = 'Z'.repeat(57) + '1.WAV';
  if (scenario === 'path-limits') {
    files = [
      { name: prefix + '1', files: [{ name: 'B'.repeat(26) + '.WAV', bytes: wav(sound) }] },
      { name: prefix + '2', files: [] },
      { name: longWav, bytes: wav(sound) },
      { name: longWav.replace('1.', '2.'), bytes: wav(Buffer.alloc(1000)) },
      plugins(['WAVPLUGIN.PRG']),
    ];
  }
  const fat32 = scenario === 'fat32';
  const goodDisk = () => makeDisk(menu, files, { fat32, fragmented: fat32 });
  const disk = {
    'not-fat': () => Buffer.alloc(8192 * 512),  // card answers, no FAT volume
    'missing-menu': () => makeDisk(null, files),
    'bad-menu': () => makeDisk(otherVersion, files),
  }[scenario] || goodDisk;
  const card = new Card(disk());
  files = files.filter(file => !file.hidden);
  if (fat32 || scenario === 'wav-digimax') card.waitBytes = read => [0, 31, 127, 511][read % 4];
  card.present = scenario !== 'late-card' && scenario !== 'no-card';
  // EASYSD.PRG starts in cluster 2, the first data sector (see makeDisk).
  const dataStart = 1 + 2 * 32 + 16;
  const interruptedMenu = scenario === 'read-error' || scenario === 'read-timeout';
  if (scenario === 'read-error') card.failSectors.add(dataStart + 10);
  if (scenario === 'read-timeout') card.silentSectors.add(dataStart + 10);
  const board = new Board(flash, loadRoms(), card, args.trace, Number(args['drop-nmi']), power);
  const { ram, cpu } = board.c64;
  if (sid8580) board.c64.sidModel = '8580';
  if (power.dirtyRam) {
    // Reproducible, non-zero power-up contents. Leave both CPUs' I/O
    // registers alone, including the 6510 port at $00/$01.
    ram.set(noise(ram.length - 2, 3), 2);
    board.avr.data.set(noise(2048, 4), 0x100);
  }
  board.log('Power on, AVR delay=' + board.avrStart / 16000 + ' ms, reset=' +
    board.resetUntil / 16000 + ' ms, floating EXROM=' + (power.floatingLow ? 0 : 1) +
    ', RAM=' + (power.dirtyRam ? 'seeded' : 'zero'));
  const at = addr => cpu.state === DECODE && cpu.PC === addr;
  function checkBasic() {
    assert.equal(board.c64.exrom, false);
    const screen = ram.subarray(0x400, 0x400 + 1000);
    assert.ok(screen.includes(Buffer.from([18, 5, 1, 4, 25, 46])), 'No BASIC READY. prompt');
  }
  function checkPage(index) {
    const count = Math.min(21, files.length - index * 21);
    assert.equal(ram[sym.CURPAGEINDEX], index);
    assert.equal(ram[sym.DIRLOAD], count);
    assert.equal(ram[sym.PAGECOUNT], Math.ceil(files.length / 21));
    for (let i = 0; i < count; i++) {
      const offset = sym.DIRLOAD + 2 + i * 32;
      const file = files[index * 21 + i];
      assert.equal(ram.toString('latin1', offset, offset + 31).split('\0')[0], file.name.slice(0, 31));
      // An extension without an ENTRY_TYPE_ (.KOA) is a plain file.
      assert.equal(ram[offset + 31], sym['ENTRY_TYPE_' + (file.files ? 'DIR' : file.name.slice(-3))] ?? sym.ENTRY_TYPE_FILE);
    }
  }
  // The cursor block is on this row of the list, and on no other.
  function checkCursor(row, via) {
    assert.equal(ram[sym.CURRENTROW], row, 'Cursor row after ' + via);
    for (let i = 0; i < 21; i++) {
      const name = ram[0x400 + (i + 2) * 40 + 4];
      assert.equal(name >> 7, i === row ? 1 : 0, 'Cursor on line ' + i + ' after ' + via);
    }
  }
  // The embedded error screen, byte-exact apart from the three patched bytes.
  let errorShownMs = 0;
  function checkErrorScreen({ code, text }) {
    assert.ok(board.run(1000, () => at(errorSym.LOOP)), 'Error screen timeout');
    const base = errorScreen.readUInt16LE();
    const patch = errorSym.ERROR_CODE - base;
    errorScreen.subarray(2).forEach((byte, i) => {
      if (i < patch || i > patch + 2) assert.equal(ram[base + i], byte, 'Error screen RAM mismatch at $' + (base + i).toString(16));
    });
    assert.equal(ram[errorSym.ERROR_CODE], code);
    const screen = screenText(ram, 0, 25);
    assert.ok(screen.includes(text), 'Error text missing: ' + text + '\n' + screen);
    assert.ok(screen.includes('SEL: TRY AGAIN     HOLD SEL: BASIC'), 'Error screen footer missing');
    assert.ok(screen.includes('ERROR 0' + code + '  SD '), 'Error screen code line missing');
    assert.equal(board.c64.exrom, false, 'Cartridge visible under the error screen');
    errorShownMs = board.ms;
    // SEL presses that start inside the firmware's post-action guard are ignored.
    board.run(300);
    return screen.split('\n').find(line => line.includes('ERROR 0')).trim();
  }
  // The WAV player's SID 8-bit mode: the model it detected, shown under the
  // mode selector with the bar on that model's line, on an ARMSID on the
  // ARM2SID line, and the lookup table of the line played.
  const MODE_LINES = [[5, 'SID 8-bit, 6581'], [7, 'SID 8-bit, 8580'], [9, 'SID 8-bit, ARM2SID'],
    [11, 'SID 4-bit'], [13, 'DigiMAX']];
  const modeText = row => screenText(ram, row, 1, true).slice(4, 37).trim();
  function barOn(row, ms = 100) {
    board.run(ms);
    for (const [other, line] of MODE_LINES) {
      const cells = ram.subarray(0x400 + other * 40 + 3, 0x400 + other * 40 + 37);
      assert.equal(modeText(other), line, 'Mode selector line ' + other);
      assert.ok(cells.every(c => c >> 7 === Number(other === row)), 'Bar on line ' + other);
      const colours = board.c64.io.subarray(0x800 + other * 40 + 3, 0x800 + other * 40 + 37);
      assert.ok(colours.every(c => (c & 15) === (other === row ? 1 : 11)), 'Colour of line ' + other);
    }
  }
  function sid8(ws, model, played = model, armsid = false) {
    barOn(armsid ? 9 : model === '8580' ? 7 : 5);
    assert.equal(ram[ws.SID_MODEL], model === '8580' ? 1 : 0, 'SID model detected');
    assert.equal(ram[ws.SID_ARMSID], armsid ? 0x80 : 0, 'ARMSID detected');
    assert.equal(modeText(18), 'SID   ' + (armsid ? 'ARMSID ' : '') + model, 'Detected SID line');
    assert.equal(modeText(20), armsid && model === '6581' ? 'Set to 8580 for ARM2SID playback' : '');
    assert.deepEqual([...board.c64.io.subarray(0x41d, 0x420)], [0, 0, 0], 'ARMSID interface closed');
    const table = ram.slice(ws['TABLE_' + played], ws['TABLE_' + played] + 256);
    return sample => table[sample];
  }
  // A key for a plugin's own GETIN loop: wait until the buffer is empty.
  function keyRead(code) {
    key(code);
    assert.ok(board.run(500, () => ram[0xc6] === 0), 'Key not read');
  }
  function keyWait(code, ms = 1500) {
    key(code);
    assert.ok(board.run(ms, () => ram[0xc6] === 0), 'Key not read');
    assert.ok(board.run(ms, () => at(sym.INPUT_GET)), 'Key handler timeout');
  }
  // The menu opens on the entry launched last, so never count from the top.
  function cursorTo(row) {
    while (ram[sym.CURRENTROW] !== row) keyWait(ram[sym.CURRENTROW] < row ? 0x11 : 0x91);
  }
  // One byte in the pulse code PROT_Send uses: two $DFxx accesses 390 us (0)
  // or 760 us (1) apart, then the ~1.8 ms gap before the next bit.
  function sendByte(value) {
    for (let bit = 0; bit < 8; bit++) {
      board.c64.io2(board.ticks);
      board.run((value >> bit) & 1 ? 0.76 : 0.39);
      board.c64.io2(board.ticks);
      board.run(1.8);
    }
  }
  function key(code) {
    // Queue one PETSCII key via the normal KERNAL keyboard buffer.
    ram[0x277] = code;
    ram[0xc6] = 1;
  }
  // Close one CIA1 matrix contact for 100 ms, a short key press, as the
  // plugins see it without the KERNAL. RUN/STOP 7,7; SPACE 7,4; RETURN 0,1.
  function tapKey(row, column) {
    board.c64.key = [row, column];
    board.run(100);
    board.c64.key = null;
  }
  // RESTORE again and again at a program that waits for a key: it must not
  // change a byte of the program or its data.
  function restoreKeys(name) {
    const before = Buffer.from(ram.subarray(0x800, 0xd000));
    for (let i = 0; i < 25; i++) {
      board.c64.restore();
      board.run(1.37);
    }
    const changed = before.findIndex((byte, i) => byte !== ram[0x800 + i]);
    assert.equal(changed, -1, 'RESTORE in ' + name + ' changed $' + (0x800 + changed).toString(16));
    pass('RESTORE changes nothing in ' + name);
  }
  // A player that opens its session again after its stream: by then the
  // firmware must have left the stream and hidden the cartridge.
  function watchSessionAfterStream(startTalking) {
    const fetch = cpu.onFetch;
    let seen = false;
    cpu.onFetch = pc => {
      if (pc === startTalking && !seen) {
        seen = true;
        assert.equal(board.c64.exrom, false, 'Cartridge visible when the player opened its session again');
      }
      if (fetch) fetch(pc);
    };
    return () => {
      cpu.onFetch = fetch;
      assert.ok(seen, 'The player never opened its session again');
    };
  }
  const pass = msg => console.log('[OK] ' + msg + ' (' + Math.round(board.ms) + ' ms)');
  if (args.trace) {
    const watch = new Set([0x8009, 0x033c, 0x080e, sym.PROT_Send, sym.SHOW_MEMORY_STATUS]);
    cpu.onFetch = pc => {
      if (watch.has(pc))
        board.log('PC=$' + pc.toString(16) + ' A=' + cpu.A + ' NMI=' + board.nmi);
    };
  }
  function startStream(mode, bytes) {
    const wait = option('sd-wait-bytes', 65535);
    if (wait !== undefined && !Number.isInteger(wait)) throw Error('Expected whole SPI wait bytes');
    const before = card.waitBytes;
    const initial = card.reads;
    const setup = option('setup-ns', 100000);
    const video = mode.startsWith('cvd');
    const timing = board.stream = video ? new VideoTiming(bytes, setup) : new StreamTiming(mode, bytes, setup);
    // Two back-to-back delayed reads at a FAT boundary used to overrun
    // the 64-byte WAV half before the next audio sector became available.
    // cvd: up to ~2 ms a read, the most at which 15 pictures a second last
    // (every data sector here costs a FAT sector read too). cvd-slow: a card
    // too slow for that, so the player gets BUSY and falls behind.
    card.waitBytes = read => {
      const n = wait ?? (mode === 'sid' ? 511 :
        mode === 'cvd-slow' ? [0, 31, 511, 1023][(read - initial - 1) % 4] :
        mode === 'cvd' ? [0, 31, 63, 127][(read - initial - 1) % 4] : before(read));
      board.log('SD read at stream byte ' + timing.count + ', wait bytes=' + n);
      return n;
    };
    return count => {
      board.stream = null;
      card.waitBytes = before;
      assert.ok(card.reads > initial, 'No SD refills during playback');
      return timing.finish(count) + ', SD reads=' + (card.reads - initial);
    };
  }
  // Every NMI transfer, all scenarios: the ROML handler takes its byte off the
  // page lines with an LDA #imm (labels P1-P12). The AVR sets the next byte
  // and pulls /NMI again 60 us after the edge, so a handler held up past that,
  // by a badline for one, stores the next byte in this one's place. The byte
  // a handler is owed is the page at the last edge before the CPU took the
  // NMI, which is when it reads the vector at $fffa.
  const loader = symbols('IRQLoader.txt');
  // P12 is the page register itself. Only P1..P11 are LDA instructions.
  const takes = new Set(Array.from({ length: 11 }, (_, i) => loader['P' + (i + 1)]));
  assert.ok(takes.size === 11 && !takes.has(undefined), 'Missing ROML handler symbols');
  let consumed = 0;
  let operand = -1, owed = -1, edge = 0, latestRead = 0;
  let cold = true, bootProbe = null, enteredLoader = false;
  const traceFetch = cpu.onFetch;
  cpu.onFetch = pc => {
    if (cold && pc === 0x8009 && board.c64.exrom) {
      enteredLoader = true;
      if (!expectLoader) throw Error('Cold boot entered ROML at $8009 before SEL. Check /EXROM at ' +
        bootProbe?.ms.toFixed(3) + ' ms');
    }
    operand = takes.has(pc) && board.c64.exrom ? pc + 1 : -1;
    if (traceFetch) traceFetch(pc);
  };
  // Every picture the VIC shows while the menu runs has to be a finished one:
  // the last picture the menu waited for a key with, or the next. A picture
  // drawn while the beam passes shows half of both.
  const shown = { menu: false, resets: 0, stable: [], pending: [], bad: [], other: null, key: false };
  const pictureNow = () => Array.from({ length: 25 }, (_, row) => board.c64.textRow(row));
  const differs = (picture, stable) => picture.idle ? ['no character rows'] :
    picture.rows.flatMap((row, i) => row.equals(stable[i]) ? [] : [i]);
  function settlePictures() {
    for (const picture of shown.pending) {
      const rows = shown.stable.map(stable => differs(picture, stable));
      if (!rows.some(list => list.length === 0)) {
        shown.bad.push(picture.ms.toFixed(0) + ' ms, rows ' +
          rows.sort((a, b) => a.length - b.length)[0].join(','));
      }
    }
    shown.pending = [];
  }
  function finishedPicture() {
    shown.stable = [...shown.stable.slice(-1), pictureNow()];
    settlePictures();
  }
  function menuOver() {
    shown.menu = false;
    settlePictures();
  }
  board.c64.onPicture = picture => {
    if (shown.menu && board.resets !== shown.resets) menuOver();  // it has launched something
    if (shown.menu) shown.pending.push({ ...picture, ms: board.ms });
    else if (shown.other) shown.other.push(picture);
  };
  const pictureFetch = cpu.onFetch;
  cpu.onFetch = pc => {
    if (pc === 0x080e && ram.toString('latin1', 0x811, 0x817) === 'EASYSD') {
      Object.assign(shown, { menu: true, resets: board.resets, stable: [pictureNow()], pending: [] });
    } else if (shown.menu && pc === 0xfce2) {
      menuOver();               // the C64's own reset button, unknown to the AVR
    } else if (pc === sym.STATUS_CLEAR) {
      shown.key = true;         // every key handler starts here
    } else if (shown.menu && (shown.pending.length || shown.key) &&
        (pc === sym.INPUT_GET || pc === sym.WAITFRAMES && ram[sym.ZP_MENU_TITLE_SHOWN] === 0)) {
      shown.key = false;
      finishedPicture();
    }
    pictureFetch(pc);
  };
  const busRead = board.c64.read.bind(board.c64);
  board.c64.read = (addr, options) => {
    if (addr === 0x8008 && cold && !bootProbe && cpu.RDY && cpu.PC >= 0xe000) {
      // The KERNAL compares the CBM80 signature backwards.
      bootProbe = { ms: board.ms, visible: board.c64.exrom };
      board.log('KERNAL CBM80 check, EXROM=' + (bootProbe.visible ? 0 : 1));
    }
    if (addr === 0xfffa) {
      owed = board.nmiPage;
      edge = board.nmiCycle;
    } else if (addr === operand && cpu.RDY) {
      operand = -1;
      if (++consumed !== board.nmi) {
        throw Error('NMI count mismatch: ' + board.nmi + ' edges, ' + consumed + ' handler reads');
      }
      const cycles = board.c64.cycle - edge;
      latestRead = Math.max(latestRead, cycles);
      // Late even when the next byte happens to be the same one.
      if (board.c64.page !== owed || board.nmiCycle !== edge) {
        throw Error('NMI handler read $' + board.c64.page.toString(16) + ' for $' + owed.toString(16) + ' ' +
          cycles + ' cycles after its edge, ' + (board.nmiCycle - edge) + ' after the next (NMI ' + board.nmi + ')');
      }
    }
    const value = busRead(addr, options);
    // $01=$34: RAM everywhere, the dummy read of SidPlayer's store to $80ab.
    if (addr === 0x80ab && board.stream && cpu.RDY && board.c64.bank & 3) {
      if (!board.c64.exrom || (board.c64.bank & 3) !== 3) board.stream.fail('ROML hidden');
      board.stream.read(board.c64.cycle, board.busTime, board.c64.stalls, value);
    }
    return value;
  };
  try {
    if (expectLoader) {
      assert.ok(board.run(100, () => enteredLoader), 'Injected low /EXROM did not reach the ROML loader');
      assert.ok(bootProbe?.visible && board.avr.cycles === 0, 'Expected CBM80 before the first AVR instruction');
      pass('Injected low /EXROM reproduced KERNAL autostart at $8009 before AVR startup');
      return 0;
    }
    // Allow all three SdFat 2 s timeouts and the SEL boot guard without a card.
    const extra = Math.max(0, (power.avrStartMs ?? 0) - 100, (power.resetMs ?? 0) - 100);
    board.run((card.present ? 3000 : 7500) + extra);
    assert.ok(bootProbe && !bootProbe.visible, 'KERNAL did not see RAM at its cold CBM80 check');
    assert.ok(board.exromDriveMs !== null, 'AVR never drove /EXROM');
    cold = false;
    assert.equal(board.resets, 0);
    assert.equal(board.nmi, 0);
    checkBasic();
    assert.ok(card.initAttempts > 0, 'No SPI CMD0');
    if (!card.present) {
      assert.equal(card.reads, 0);
      card.present = scenario === 'late-card';
      pass(card.present ? 'BASIC without SD, inserted card' : 'BASIC without SD');
    } else {
      assert.ok(card.reads > 0, 'No SPI block reads');
      pass('Cold boot, SPI reads');
    }
    if (scenario === 'cold-boot') {
      // A stale READY. (or the loader's 38911 banner) cannot prove that
      // KERNAL keyboard scanning and the cursor IRQ are still running.
      const pos = ram.readUInt16LE(0xd1) + ram[0xd3];
      assert.ok(pos >= 0x400 && pos < 0x400 + 1000 && ram[0xcc] === 0, 'No active screen editor');
      const cell = ram[pos];
      for (const value of [cell ^ 0x80, cell])
        assert.ok(board.run(600, () => ram[pos] === value), 'BASIC cursor did not blink');
      checkBasic();
      assert.equal(board.resets + board.nmi, 0);
      if (args['expect-trace'] || board.traces.length) assert.deepEqual(board.traces, [1]);
      if (power.floatingLow) assert.ok(board.exromDriveMs < bootProbe.ms, 'D2 output enabled after KERNAL probe');
      pass('READY. and blinking cursor, CBM80 probe at ' + bootProbe.ms.toFixed(3) +
        ' ms, D2 driven at ' + board.exromDriveMs.toFixed(3) + ' ms');
      return 0;
    }
    const initAttempts = card.initAttempts;
    if (scenario === 'card-swap') {
      // Same layout, new names: the menu must come from the card now inserted.
      files = files.map((file, i) => ({ ...file, name: 'SWAP' + String(i + 1).padStart(2, '0') + '.PRG' }));
      card.swap(makeDisk(menu, files));
    }
    board.press(5);
    board.run(50);
    assert.equal(board.resets, 0, 'SEL bounce triggered a reset');
    board.press(100);
    // Without a card SdFat looks for one for 2 s, once, before the error screen.
    const selAt = board.ms;
    assert.ok(board.run(card.present ? 2500 : 3000, () => at(0x033c)), 'Loader stub timeout');
    if (card.present) assert.ok(card.reads > 0, 'SD retry failed');
    if (scenario === 'card-swap') assert.ok(card.initAttempts > initAttempts, 'Swapped card not re-initialized');
    // No jump through $033c until an entire image has been received.
    const image = bootError ? errorScreen : menu;
    const base = image.readUInt16LE();
    assert.equal(board.resets, interruptedMenu ? 2 : 1);
    const pulses = prg => 10 + 256 + Math.ceil((prg.length - 2) / 256) * 256;
    const menuPulses = pulses(image);
    if (interruptedMenu) {
      const sent = board.nmi - menuPulses;
      assert.ok(sent > 10 + 256 && sent < pulses(menu), 'Corrupted menu was allowed to start');
    } else {
      assert.equal(board.nmi, menuPulses);
    }
    if (!bootError) {
      const mismatch = menu.subarray(2).findIndex((byte, i) => byte !== ram[base + i]);
      if (mismatch !== -1) throw Error('Menu RAM mismatch at $' + (base + mismatch).toString(16));
      pass('ROML loader, byte-exact menu transfer');
    }
    if (bootError) {
      const line = checkErrorScreen(bootError);
      pass('Error screen ' + Math.round(errorShownMs - selAt) + ' ms after SEL: ' + bootError.text + ' [' + line + ']');
      if (scenario === 'bad-menu') {
        // A copy cut short is refused the same way.
        card.swap(makeDisk(menu.subarray(0, menu.length - 600), files));
        board.press(100);
        assert.ok(board.run(3000, () => board.resets === 2 && at(0x033c)), 'Loader stub timeout');
        checkErrorScreen(bootError);
        pass('Error screen: truncated EASYSD.PRG');
      }
      if (scenario === 'no-card') {
        const resets = board.resets;
        board.press(1200);
        board.run(3000);
        checkBasic();
        assert.equal(board.resets, resets + 1);
        pass('Long SEL from the error screen returns to BASIC');
      }
      // Put the fault right; SEL must start the menu.
      card.present = true;
      card.failSectors.clear();
      card.silentSectors.clear();
      if (['not-fat', 'missing-menu', 'bad-menu'].includes(scenario)) card.swap(goodDisk());
      board.press(100);
      assert.ok(board.run(8000, () => at(sym.INPUT_GET)), 'Menu timeout after the fault was fixed');
      checkPage(0);
      pass('SEL retries and starts the menu');
      return board.nmi;
    }
    let title = false;  // the title picture, shown by the first menu only
    assert.ok(board.run(4000, () => {
      title ||= at(sym.DISPLAYPETGRAPHICS);
      return at(sym.INPUT_GET);
    }), 'Menu timeout');
    assert.ok(title, 'No title picture in the first menu after power-up');
    assert.ok(board.io2 > 0, 'No C64 IO2 accesses');
    assert.equal(board.nmi - menuPulses, 768 + 256 + 256, 'Directory/path/memory response length');
    checkPage(0);
    const footer = ram.toString('latin1', 0x7c3, 0x7e5).trim();
    assert.match(footer, /^MCU SRAM:\d+B C64 STK: *\d+B FREE$/);
    pass('IO2 handshake, sorted directory, ' + footer);
    if (args['expect-trace'] || board.traces.length) {
      // TRACE_BOOT, then TransferMenu: start, burst, done, session open.
      assert.deepEqual(board.traces, [1, 2, 3, 4, 5], 'TRACE markers ' + board.traces.join(','));
      pass('TRACE markers: boot, menu start, burst, done, session');
    }
    if (scenario === 'keyboard') {
      // Physical contacts (VICE C64 keymap). No writes to $0277 or $C6.
      function tap(column) {
        board.c64.key = [0, column];
        board.run(40);
        board.c64.key = null;
        board.run(150);
      }
      restoreKeys('the menu');
      tap(7); // cursor down
      assert.equal(ram[sym.CURRENTROW], 1, 'SCNKEY did not move to row 2');
      tap(1); // RETURN
      assert.ok(board.run(2500, () => !board.c64.exrom && at(0x2005)), 'Keyboard launch timeout');
      assert.equal(ram[0xc100], 2);
      pass('CIA1 keyboard scan, DOWN and RETURN launched TEST02.PRG');
      return board.nmi;
    }
    if (scenario === 'prg-read-error') {
      // TEST01.PRG is last on disk, two sectors. Fail after its load address
      // and first page have arrived. Its entry point must never execute.
      card.failSectors.add(dataStart + Math.ceil(menu.length / 512) + 2 * files.length - 1);
      const nmi = board.nmi;
      key(13);
      assert.ok(board.run(3000, () => board.resets === 3 && at(0x033c)), 'No error screen after a PRG read failure');
      assert.ok(board.nmi - nmi < pulses(files[0].bytes) + pulses(errorScreen));
      assert.notEqual(ram[0xc100], 1, 'Partial program executed');
      checkErrorScreen(BOOT_ERRORS['read-error']);
      logged(0, /Launch read err=[1-9A-F][\dA-F]* data=[\dA-F]+$/);
      card.failSectors.clear();
      checkSelToMenu('SEL after a PRG read error');
      return board.nmi;
    }
    if (scenario === 'empty') {
      const { io2 } = board;
      for (const code of [0x11, 0x91, 0x1d, 0x9d, 13]) {
        keyWait(code);
        assert.equal(ram[sym.CURRENTROW], 0);
        assert.equal(board.io2, io2, 'Action sent for an empty row');
      }
      pass('Empty root ignores movement and RETURN');
      return board.nmi;
    }
    if (scenario === 'path-limits') {
      const path = addr => ram.toString('latin1', addr, addr + 64).split('\0')[0];
      keyWait(0x11);
      keyWait(13);
      assert.equal(path(sym.PATHBUFFER), '/' + prefix + '1');
      assert.equal(ram[sym.DIRLOAD], 2);
      keyWait(0x11);
      keyWait(13);
      assert.equal(screenText(ram, 24, 1, true).trim(), 'MEDIA PATH LONGER THAN 63 BYTES');
      assert.equal(ram[sym.CURRENTROW], 1);
      keyWait(0x91);
      keyWait(13);
      checkPage(0);
      assert.equal(path(sym.PATHBUFFER), '/');
      for (let i = 0; i < 3; ++i) keyWait(0x11);
      key(13);
      const ws = symbols('wavplugin.txt');
      assert.ok(board.run(6000, () => at(ws.MSSEL_LOOP)), 'Long WAV launch timeout');
      assert.equal(path(ws.MEDIAPATH_BUF), '/' + longWav);
      for (let i = 0; i < 3; ++i) keyRead(0x11);   // SID 4-BIT, three lines down
      key(13);
      assert.ok(board.run(3500, () => at(ws.PlayRoutine)), 'Long WAV open timeout');
      const first = board.c64.sid.length;
      board.run(20);
      const out = board.c64.sid.slice(first).filter(w => w[1] === 0x18).slice(0, 100);
      assert.equal(out.length, 100);
      out.forEach(([, , value], i) => assert.equal(value, sound[i] >> 4, 'Long WAV sample ' + i));
      pass('Equal previews, parent navigation, 64-byte refusal and exact 63-byte WAV path');
      return board.nmi;
    }
    if (scenario === 'partial-command') {
      const { resets, nmi } = board;
      sendByte(24); // INVOKE_WITH_INDEX, missing the row and flags
      sendByte(0);
      board.run(600);
      assert.equal(board.resets, resets, 'Truncated launch started row 0');
      assert.equal(board.nmi, nmi);
      assert.equal(board.c64.exrom, false, 'Timed-out session still open');
      checkSelToMenu('SEL after an interrupted command');
      return board.nmi;
    }
    if (media) {
      const row = files.findIndex(file => file.name === media);
      cursorTo(row);
      key(13);
    }
    // Debug firmware: the first log line after line `from` that matches.
    function logged(from, pattern) {
      if (!board.traces.length) return null;
      const line = board.uart.slice(from).find(text => pattern.test(text));
      assert.ok(line, 'No log line ' + pattern + ' in:\n' + board.uart.slice(from).join('\n'));
      return line.match(pattern);
    }
    // A short SEL from a plugin: TransferMenu() resets the C64 into a fresh
    // menu. Debug firmware: menu start, burst, done, session open.
    function checkSelToMenu(via, row = 0) {
      const traces = board.traces.length, resets = board.resets;
      board.press(100);
      assert.ok(board.run(4000, () => board.resets > resets && at(sym.INPUT_GET)), 'Menu timeout after ' + via);
      checkPage(0);
      checkCursor(row, via);
      if (traces) assert.deepEqual(board.traces.slice(traces), [2, 3, 4, 5], 'TRACE markers after ' + via);
      pass(via + ' reloads the menu');
    }
    // A plugin that asks for the menu itself: COMMAND_EXIT_TO_MENU, then the
    // same TransferMenu() as a short SEL. Debug firmware: exit, then as SEL.
    function checkExitToMenu(via) {
      const traces = board.traces.length, resets = board.resets;
      assert.ok(board.run(4000, () => board.resets > resets && at(sym.INPUT_GET)), 'Menu timeout after ' + via);
      checkPage(0);
      if (traces) assert.deepEqual(board.traces.slice(traces), [6, 2, 3, 4, 5], 'TRACE markers after ' + via);
      pass(via + ': the player asked for the menu');
    }
    if (scenario.startsWith('wav')) {
      const ws = symbols('wavplugin.txt');
      assert.ok(board.run(6000, () => at(ws.MSSEL_LOOP)), 'WAV plugin mode selector timeout');
      const path = ram.toString('latin1', ws.MEDIAPATH_BUF, ws.MEDIAPATH_BUF + 64).split('\0')[0];
      assert.equal(path, '/' + media);
      pass('WAVPLUGIN.PRG running, media ' + path);
      restoreKeys('the mode selector');
      const digimax = scenario === 'wav-digimax';
      const dac = digimax ? sample => sample : sid8(ws, '8580');
      if (digimax) {
        barOn(5);
        keyRead(0x91);          // up from the 6581 line wraps to DigiMAX
        barOn(13);
      }
      key(13);
      assert.ok(board.run(2000, () => at(ws.SetupInterrupt)), 'No WAV timer setup');
      if (!digimax) {
        // Mahoney's setup: test-bit pulse voices with full envelopes, the
        // filter wide open, voices 1 and 2 through it.
        const reg = r => board.c64.io[0x400 | r];
        for (const v of [0, 7, 14]) {
          assert.deepEqual([reg(v + 4), reg(v + 5), reg(v + 6)], [0x49, 0x0f, 0xff], 'Voice ' + (v / 7 + 1));
        }
        assert.deepEqual([reg(0x15), reg(0x16), reg(0x17)], [0xff, 0xff, 0x03], 'Filter setup');
      }
      const timers = [];
      board.c64.cia1.onTimerA = () => timers.push(board.c64.cycle);
      assert.ok(board.run(2000, () => at(digimax ? ws.PlayDigimax : ws.PlayRoutine)), 'Playback IRQ never ran');
      // SID 8-bit mode puts Mahoney's 8580 value on $D418, DigiMax the whole
      // byte on $DD01. SID mode plays the whole file, counted from its size;
      // the DigiMax run is cut short by a C64 reset.
      const log = digimax ? board.c64.portB : board.c64.sid;
      const first = log.length;
      const count = digimax ? 500 : sound.length;
      const finish = startStream(digimax ? 'digimax' : 'sid', sound);
      const start = board.c64.cycle;
      const timeout = Math.ceil(1000 * count / WAV_RATE) + 500;
      assert.ok(board.run(timeout, () => log.length >= first + count), 'Playback stopped after ' + (log.length - first));
      const timing = finish(count);
      board.c64.cia1.onTimerA = null;
      const out = log.slice(first).filter(w => digimax || w[1] === 0x18);
      assert.equal(out.length, count, 'DAC sample count');
      assert.equal(timers.length, count, 'CIA1 Timer A underflows');
      const gaps = [], latencies = [];
      out.forEach(([cycle, ...w], i) => {
        assert.equal(w.at(-1), dac(sound[i]), 'DAC sample ' + i);
        assert.equal(timers[i] - timers[0], i * 90, 'Timer A drift at sample ' + i);
        latencies.push(cycle - timers[i]);
        if (i) {
          const gap = cycle - out[i - 1][0];
          if (!digimax) assert.equal(gap, 90, 'SID write period at sample ' + i);
          gaps.push(gap);
        }
      });
      const range = a => Math.min(...a) + '..' + Math.max(...a);
      board.log('Timer to DAC ' + range(latencies) + ', DAC periods ' + range(gaps) +
        ', first IRQ entry after ' + (start - timers[0]) + ' cycles');
      assert.ok(latencies.every(t => t >= 0 && t < 90), 'Timer to DAC latency ' + range(latencies));
      if (digimax) assert.ok(gaps.every(g => g >= 87 && g <= 93), 'DigiMax period ' + range(gaps));
      pass(count + (digimax ? ' samples exact' : ' SID 8-bit samples exact on an 8580') +
        ' at 90 cycles, DAC periods ' + range(gaps) + ' cycles, ' + timing);
      if (digimax) {
        // The C64 reset button: the cartridge must be hidden before the KERNAL looks.
        const traces = board.traces.length;
        board.externalReset(50);
        board.run(3000);
        checkBasic();
        if (traces) assert.deepEqual(board.traces.slice(traces), [9], 'TRACE markers after the C64 reset');
        logged(0, /WAV end: C64 reset$/);
        pass('C64 reset during playback returns to BASIC');
      } else {
        // After the last sample the player stops its timer, waits out the
        // firmware's stream timeout, closes the file and asks for the menu.
        const session = watchSessionAfterStream(ws.PROT_StartTalking);
        checkExitToMenu('End of ' + media);
        session();
        logged(0, /WAV end: C64 stopped$/);
        if (logged(0, /card late=0 slowest=\d+ ms$/)) pass('Log: stream end, no late card read');
      }
      return board.nmi;
    }
    if (scenario.startsWith('cvd')) {
      const cs = symbols('cvdplugin.txt');
      const slow = scenario === 'cvd-slow';
      // The menu lives at the same addresses until the launch reset.
      const plugin = board.resets + 1;
      let finish, shown, border, late, opened = true, irqs = 0;
      const checkDisplay = watchCvdDisplay(board, video, !slow);
      const fetch = cpu.onFetch;
      cpu.onFetch = pc => {
        if (pc === cs.IRQ_HANDLER && board.resets === plugin) {
          assert.ok(board.c64.raster - CVD_RASTER < 2, 'CVD raster IRQ at line ' + board.c64.raster);
          irqs++;
        }
        if (pc === cs.STREAM_START && board.resets === plugin) finish ??= startStream(scenario, video);
        if (pc === cs.CVD_DONE && finish) {
          shown = checkDisplay();
          // The marker the last strobe asked for is never read, but if it is
          // BUSY the firmware has counted that chunk too.
          late = board.stream.busyChunks + (board.stream.pending && board.c64.page === 0 ? 1 : 0);
          const timing = finish();
          if (slow) assert.ok(/ [1-9]\d* BUSY/.test(timing), 'No BUSY markers: ' + timing);
          pass(timing);
          finish = null;
          border = board.c64.io[0x20] & 15;
        }
        if (pc === cs.ERROR_OPENING_FILE && board.resets === plugin) opened = false;
        if (fetch) fetch(pc);
      };
      assert.ok(board.run(slow ? 20000 : 15000, () => border !== undefined || !opened), 'CVD playback timeout');
      cpu.onFetch = fetch;
      assert.ok(opened, 'CVD plugin could not open ' + media);
      assert.equal(finish, null, 'CVD timing checks did not finish');
      assert.equal(border, 0, 'CVD border (red: header refused)');
      assert.ok(irqs > 0, 'No CVD raster IRQ');
      pass(CVD_PICTURES + ' byte-exact pictures in turn in three VIC banks, ' + shown +
        (slow ? ', held back by BUSY' : ', on the ' + CVD_FPS + ' fps schedule') + ', player at its end');
      const session = watchSessionAfterStream(cs.PROT_StartTalking);
      checkExitToMenu('End of ' + media);
      session();
      logged(0, /CVD end: C64 stopped$/);
      const summary = logged(0, /card late=(\d+) slowest=\d+ ms$/);
      if (summary) {
        assert.equal(Number(summary[1]), late, 'Logged late chunks against the BUSY markers read');
        pass('Log: stream end, ' + late + ' late chunks as the player saw them');
      }
      return board.nmi;
    }
    if (scenario === 'sid') {
      const ts = symbols('sidplugin.txt');
      const plugin = board.resets + 1;
      let finish, timing;
      const fetch = cpu.onFetch;
      cpu.onFetch = pc => {
        if (board.resets === plugin && !timing) {
          assert.notEqual(pc, ts.FAILED, 'SID plugin could not open ' + media);
          if (pc === ts.STREAMING) finish = startStream('cvd-slow', tune);
          if (pc === 0x1000 && finish) {
            // Whole chunks: the firmware pads the last one.
            assert.equal(board.stream.count, Math.ceil(tune.length / 200) * 200, 'File bytes read');
            timing = finish();
          }
        }
        if (fetch) fetch(pc);
      };
      const start = board.ms;
      assert.ok(board.run(15000, () => timing), 'SID init never called');
      cpu.onFetch = fetch;
      assert.equal(board.c64.exrom, false, 'Cartridge visible to the tune');
      const wrong = tuneData.findIndex((byte, i) => byte !== ram[0x1000 + i]);
      assert.equal(wrong, -1, 'Tune RAM mismatch at $' + (0x1000 + wrong).toString(16));
      pass(tuneData.length + ' bytes of the tune exact, ' + Math.round(board.ms - start) + ' ms after RETURN, ' + timing);
      const played = count => {
        const from = ram.readUInt16LE(0x902);
        board.run(1000);
        assert.ok(Math.abs(ram.readUInt16LE(0x902) - from - 50) <= 1, 'Play calls a second');
        assert.equal(ram[0x900], count - 1, 'Song number at init');
        assert.match(screenText(ram, 11, 1, true).slice(3), RegExp('^Song +' + count + ' of 2 '));
      };
      board.run(100);
      played(1);
      assert.match(screenText(ram, 11, 1, true), / Time 00:01 /);
      assert.match(screenText(ram, 4, 1, true).slice(3), /^Harness /);
      assert.match(screenText(ram, 17, 1, true).slice(3), /^SID    6581 /);
      assert.equal(screenText(ram, 21, 1, true).slice(3, 38).trim(), 'Made for the other SID model');
      tapKey(5, 4);
      board.run(200);
      played(2);
      pass('Two songs at 50 calls a second, the clock and the screen');
      // A short tap: the player leaves within 110 ms, before tapKey() is over.
      board.c64.key = [7, 4];
      board.run(45);
      board.c64.key = null;
      checkExitToMenu('SPACE during ' + media);
      cursorTo(files.findIndex(file => file.name === media));
      key(13);
      const again = board.resets + 1;
      assert.ok(board.run(15000, () => board.resets === again && ram.readUInt16LE(0x902) > 20 && ram[0x900] === 0 &&
        !board.c64.exrom && at(0x1003)), 'SID did not play again');
      checkSelToMenu('SEL during ' + media, files.findIndex(file => file.name === media));

      // Written for a second SID at $D420, on an ARM2SID that mirrors the first
      // one there: the player sets it up and starts the stream again.
      const arm2 = board.c64.arm2 = new Arm2Sid({ models: ['8', '7'] });
      board.c64.armsid = true;
      cursorTo(files.findIndex(file => file.name === 'DUAL.SID'));
      const launched = board.ms, dual = board.resets + 1;
      let restarts = 0;
      cpu.onFetch = pc => {
        if (board.resets === dual) {
          assert.notEqual(pc, ts.FAILED, 'SID plugin could not start the stream again');
          if (pc === ts.AGAIN) restarts++;
        }
        if (fetch) fetch(pc);
      };
      key(13);
      assert.ok(board.run(15000, () => board.resets === dual && !board.c64.exrom && at(0x1003)), 'Dual SID tune did not play');
      cpu.onFetch = fetch;
      const ready = Math.round(board.ms - launched);
      assert.equal(restarts, 1);
      assert.deepEqual(arm2.saves, [0xc0]);
      assert.deepEqual(arm2.models, ['6', '7'], 'Set to the model of the tune');
      const bad = dualData.findIndex((byte, i) => byte !== ram[0x1000 + i]);
      assert.equal(bad, -1, 'Dual SID tune RAM mismatch at $' + (0x1000 + bad).toString(16));
      assert.equal(screenText(ram, 18, 1, true).slice(3, 38).trim(), 'SID 2  $D420 plays');
      assert.equal(board.c64.others[0].regs[0x18], 15, 'Volume of the second SID');
      pass('ARM2SID set up for a second SID at $D420, tune exact, playing ' + ready + ' ms after RETURN');
      checkSelToMenu('SEL during DUAL.SID', files.findIndex(file => file.name === 'DUAL.SID'));
      return board.nmi;
    }
    if (scenario === 'menu-reset' || scenario === 'menu-sel') {
      board.run(200);
      assert.ok(board.c64.exrom, 'Idle menu session without cartridge');
      const { resets, nmi } = board;
      const external = scenario === 'menu-reset';
      if (external) board.externalReset(50);
      else board.press(1200);
      board.run(3000);
      checkBasic();
      assert.equal(board.resets, resets + (external ? 0 : 1));
      // The menu session must be closed: a bare command byte from BASIC is ignored.
      sendByte(31);  // COMMAND_EXIT_TO_MENU
      board.run(3000);
      assert.equal(board.resets, resets + (external ? 0 : 1), 'IO2 traffic in BASIC reset the C64');
      assert.equal(board.nmi, nmi, 'IO2 traffic in BASIC started a transfer');
      checkBasic();
      pass((external ? 'C64 reset' : 'Long SEL') + ' from the menu returns to BASIC, IO2 closed');
      board.press(100);
      assert.ok(board.run(6000, () => at(sym.INPUT_GET)), 'Menu timeout after BASIC');
      checkPage(0);
      pass('Short SEL reloads the menu');
      return board.nmi;
    }
    if (launchErrors) {
      // Each refused launch must bring the menu back exactly as it was, cursor
      // on the entry, with the reason on the status line; the session stays up.
      for (const [file, text] of refused) {
        const row = files.indexOf(file);
        cursorTo(row);
        board.run(100);
        const screen = Buffer.from(ram.subarray(0x400, 0x400 + 960));
        const colour = Buffer.from(board.c64.io.subarray(0x800, 0x800 + 960));
        const resets = board.resets, lines = board.uart.length;
        keyWait(13, 4000);
        assert.equal(board.resets, resets, file.name + ' launched');
        // The menu refuses .KOA itself; the firmware logs the code of the rest.
        const code = { 'CRT TYPE NOT SUPPORTED': '14', [damaged]: '11', [WAV_REFUSED]: '16', 'SID TYPE NOT SUPPORTED': '17' }[text] ??
          { D: '13', M: '12' }[text.match(/^PLUGIN (.)/)?.[1]];
        if (code) logged(lines, RegExp('reply error \\$' + code + '$'));
        assert.ok(board.c64.io[0x11] & 0x10, 'Display left off after ' + file.name);
        assert.equal(ram[sym.CURRENTROW], row, 'Cursor moved off ' + file.name);
        const status = screenText(ram, 24, 1, true).slice(3, 37).trim();
        assert.equal(status, text, file.name);
        assert.ok(ram.subarray(0x400, 0x400 + 960).equals(screen), 'Menu not redrawn after ' + file.name);
        assert.ok(board.c64.io.subarray(0x800, 0x800 + 960).equals(colour), 'Colours not redrawn after ' + file.name);
        pass(file.name + ': ' + status);
      }
      // The session survives: the next launch works.
      const row = refused.length + 1;
      cursorTo(row);
      key(13);
      assert.ok(board.run(2500, () => !board.c64.exrom && at(0x2005)), 'Launch timeout');
      assert.equal(ram[0xc100], Number(files[row].name.slice(4, 6)));
      pass(files[row].name + ' loaded and executed after the refusals');
      return board.nmi;
    }
    if (scenario === 'prg-banks') {
      for (const [row, load] of banks.entries()) {
        cursorTo(row);
        key(13);
        assert.ok(board.run(2500, () => !board.c64.exrom && at(load + 5)), files[row].name + ' launch timeout');
        assert.equal(ram[0xc100], load >> 8);
        checkSelToMenu('SEL after ' + files[row].name, row);
      }
      // These three start through the CBM80 vector at $8000, which increments
      // $c100 once, and consume the signature as the CRT launch does.
      for (let row = banks.length; row < files.length; row++) {
        const count = ram[0xc100];
        cursorTo(row);
        key(13);
        assert.ok(board.run(2500, () => !board.c64.exrom && at(0x800c)), files[row].name + ' launch timeout');
        assert.equal(ram[0xc100], (count + 1) & 255, files[row].name + ' cold start');
        assert.equal(ram[0x8004], 0, files[row].name + ' CBM80 signature left in RAM');
        pass(files[row].name + ' started through its CBM80 vector');
        checkSelToMenu('SEL after ' + files[row].name, row);
      }
      return board.nmi;
    }
    if (scenario === 'prg-types') {
      // Launch `name` from the menu, run until `started`, check what it left.
      function launch(name, started, check) {
        const row = files.findIndex(file => file.name === name);
        cursorTo(row);
        const resets = board.resets, start = board.ms;
        key(13);
        assert.ok(board.run(8000, () => !board.c64.exrom && started()), name + ' launch timeout');
        assert.equal(board.resets, resets + 1);
        const ms = board.ms - start;
        pass(name + ' ' + check() + ', started ' + Math.round(ms) + ' ms after RETURN');
        checkSelToMenu('SEL after ' + name, row);
      }
      const end = 0x801 + BASIC_PROGRAM.length;
      launch('BASIC.PRG', () => ram[0xc100] === 42, () => {
        board.run(500);
        checkBasic();
        // Lines 20 and 30 run only if the line links were rebuilt.
        assert.equal(ram.readUInt16LE(0xc101), end, 'VARTAB ($2d)');
        assert.equal(ram.readUInt16LE(0xc103), end, 'LOAD end address ($ae)');
        return 'relinked and RUN to READY, $2d = $ae = $' + end.toString(16);
      });
      launch('HYBRID.PRG', () => at(0x812), () => {
        assert.equal(ram[0xc100], 0x5a);
        assert.ok(ram.subarray(0x700, 0x700 + HYBRID.length).equals(HYBRID), 'Hybrid RAM mismatch');
        return 'from $0700 RUN into its SYS 2061';
      });
      // The C64 side of every NMI: the handler, from the /NMI edge until the
      // loader's wait loop runs again, and the idle time from there to the
      // next edge. An edge before the loop runs again nests a second handler.
      const ls = symbols('IRQLoader.txt');
      let edge = 0, done = 0, inLoop = false, handler = 0, idle = Infinity;
      board.onNmi = cycle => {
        if (edge) {
          assert.ok(done > edge, 'NMI ' + board.nmi + ' arrived during the previous handler');
          idle = Math.min(idle, cycle - done);
        }
        edge = cycle;
      };
      const fetch = cpu.onFetch;
      cpu.onFetch = pc => {
        const loop = pc === ls.WAIT || pc === ls.WAIT + 2;
        if (loop && !inLoop && edge) {
          done = board.c64.cycle;
          handler = Math.max(handler, done - edge);
        }
        inLoop = loop;
        if (fetch) fetch(pc);
      };
      launch('BIG.PRG', () => at(0x1005), () => {
        // The menu has NMI handlers of its own.
        board.onNmi = null;
        cpu.onFetch = fetch;
        const expected = Buffer.from(BIG);
        expected[0xc100 - 0x1000] = 0xa5;
        const mismatch = expected.findIndex((byte, i) => byte !== ram[0x1000 + i]);
        assert.equal(mismatch, -1, 'BIG.PRG RAM mismatch at $' + (0x1000 + mismatch).toString(16));
        return '$1000-$ffff byte-exact under every ROM, NMI handler at most ' + handler +
          ' cycles, at least ' + idle + ' cycles idle before the next NMI';
      });
      launch('ULTIMAX.CRT', () => at(0xf00a), () => {
        assert.equal(ram[0xc100], 0xc3);
        assert.equal(board.c64.io[0x20], 7, 'Ultimax code cannot reach I/O');
        // The VIC reads ROMH $F000-$FFFF at $3000 only in Ultimax mode.
        const rom = files.find(file => file.name === 'ULTIMAX.CRT').bytes.subarray(80);
        const at3000 = rom.findIndex((byte, i) => byte !== ram[0x3000 + i]);
        assert.equal(at3000, -1, 'VIC copy differs at $' + (0x3000 + at3000).toString(16));
        return 'runs from RAM at $f000 with I/O, its VIC data at $3000';
      });
      return board.nmi;
    }
    if (scenario === 'return-dir') {
      // The names on the menu page in RAM, the path the menu got with them.
      const listed = () => Array.from({ length: ram[sym.DIRLOAD] }, (_, i) =>
        ram.toString('latin1', sym.DIRLOAD + 2 + i * 32, sym.DIRLOAD + 33 + i * 32).split('\0')[0]);
      function checkDir(path, names) {
        assert.equal(ram.toString('latin1', sym.PATHBUFFER, sym.PATHBUFFER + 64).split('\0')[0], path);
        assert.deepEqual(listed().sort(), (path === '/' ? names : ['..', ...names]).sort());
      }
      function select(name) {
        const row = listed().indexOf(name);
        assert.ok(row >= 0, name + ' not listed');
        cursorTo(row);
      }
      let row = 0;  // where the next menu must open: the entry launched last
      function launch(name, started, ms = 8000) {
        select(name);
        row = ram[sym.CURRENTROW];
        const resets = board.resets;
        key(13);
        assert.ok(board.run(ms, () => board.resets > resets && started()), name + ' launch timeout');
      }
      const names = inner.map(file => file.name);
      // Wait for the menu the next reset starts, not the one now up. It must
      // not show the title picture again.
      function nextMenu(via, resets, ms) {
        let title = false;
        assert.ok(board.run(ms, () => {
          if (board.resets === resets) return false;
          title ||= at(sym.DISPLAYPETGRAPHICS);
          return at(sym.INPUT_GET);
        }), 'Menu timeout after ' + via);
        assert.ok(!title, 'Title picture again after ' + via);
        checkCursor(row, via);
      }
      function sel(via, ms) {
        const resets = board.resets;
        board.press(100);
        nextMenu(via, resets, ms);
      }
      function selBack(via, ms = 4000) {
        sel(via, ms);
        checkDir(RETURN_DIR, names);
        pass(via + ': menu back in ' + RETURN_DIR);
      }
      // A plugin that asks for the menu itself, after press(). A key already
      // down when the plugin starts counts only after it went up, so press
      // a little later, as a user would.
      function pluginBack(via, press, ms = 4000) {
        const resets = board.resets;
        board.run(100);
        press();
        nextMenu(via, resets, ms);
        checkDir(RETURN_DIR, names);
        pass(via + ': menu back in ' + RETURN_DIR);
      }
      // Two levels down by long names, which the firmware walks again from
      // the root on every return.
      select('Media Files');
      keyWait(13, 3000);
      checkDir('/Media Files', ['Second Level']);
      select('Second Level');
      keyWait(13, 3000);
      checkDir(RETURN_DIR, names);
      pass('Menu in ' + RETURN_DIR);
      launch('TEST01.PRG', () => at(0x2005));
      assert.equal(ram[0xc100], 1);
      selBack('SEL after TEST01.PRG');
      const ks = symbols('koaplugin.txt');
      shown.other = [];
      select('PICTURE.PRG');
      const pictureAt = board.ms;
      launch('PICTURE.PRG', () => at(ks.SHOWN));
      pass('PICTURE.PRG shown ' + Math.round(board.ms - pictureAt) + ' ms after RETURN');
      // The viewer fills the screen RAM with colours: never shown as text.
      assert.ok(shown.other.every(picture => !picture.idle && picture.rows.every(line =>
        line.subarray(0, 40).every(cell => cell === 0x20 || cell === 0x40 || cell >= 1 && cell <= 0x3f))),
        'Koala screen RAM visible as characters');
      shown.other = null;
      assert.ok(ram.subarray(0x2000, 0x3f40).equals(PICTURE.subarray(2, 8002)), 'Koala bitmap mismatch');
      assert.ok(ram.subarray(0x400, 0x7e8).equals(PICTURE.subarray(8002, 9002)), 'Koala screen mismatch');
      assert.ok(board.c64.io.subarray(0x800, 0xbe8).equals(PICTURE.subarray(9002, 10002).map(b => b & 15)),
        'Koala colour RAM mismatch');
      assert.equal(board.c64.io[0x21] & 15, PICTURE[10002] & 15, 'Koala background');
      selBack('SEL after PICTURE.PRG');
      launch('PICTURE.PRG', () => at(ks.SHOWN));
      pluginBack('RUN/STOP on PICTURE.PRG', () => tapKey(7, 7));
      // The plugins get the media path from the menu and open it themselves.
      const ws = symbols('wavplugin.txt');
      launch('SOUND.WAV', () => at(ws.MSSEL_LOOP));
      assert.equal(ram.toString('latin1', ws.MEDIAPATH_BUF, ws.MEDIAPATH_BUF + 64).split('\0')[0],
        RETURN_DIR + '/SOUND.WAV');
      const dac = sid8(ws, '6581');
      key(13);
      assert.ok(board.run(2000, () => at(ws.PlayRoutine)), 'Playback IRQ never ran');
      const first = board.c64.sid.length;
      board.run(600 * 90 / 985.248);
      const out = board.c64.sid.slice(first).filter(w => w[1] === 0x18).slice(0, 500);
      assert.equal(out.length, 500, 'Playback stopped after ' + out.length + ' samples');
      out.forEach(([, , value], i) => assert.equal(value, dac(sound[i]), 'Sample ' + i));
      selBack('SEL during SOUND.WAV playback');
      logged(0, /WAV end: SEL$/);
      // The other model's table stays selectable: DOWN to the 8580 line.
      launch('SOUND.WAV', () => at(ws.MSSEL_LOOP));
      const dac8580 = sid8(ws, '6581', '8580');
      keyRead(0x11);
      key(13);
      assert.ok(board.run(2000, () => at(ws.PLAYING)), 'WAV playback loop never ran');
      const from = board.c64.sid.length;
      board.run(50);
      const manual = board.c64.sid.slice(from).filter(w => w[1] === 0x18).slice(0, 100);
      assert.equal(manual.length, 100, 'Playback stopped after ' + manual.length + ' samples');
      manual.forEach(([, , value], i) => assert.equal(value, dac8580(sound[i]), 'SID 8-BIT 8580 sample ' + i));
      pluginBack('SPACE during SOUND.WAV playback', () => tapKey(7, 4));
      // An ARM2SID set to 6581: 8580 while the ARM2SID line plays, with the
      // table measured that way. Digifix stays the owner's.
      const arm2 = board.c64.arm2 = new Arm2Sid({ models: ['6', '6'], digifix: { software: false, value: -2 } });
      board.c64.armsid = true;
      launch('SOUND.WAV', () => at(ws.MSSEL_LOOP));
      const dacArmsid = sid8(ws, '6581', 'ARM2SID', true);
      assert.deepEqual(arm2.models, ['6', '6'], 'Set before the mode was chosen');
      key(13);
      assert.ok(board.run(2000, () => at(ws.PLAYING)), 'ARMSID playback loop never ran');
      assert.deepEqual([arm2.models[0], arm2.digifix], ['8', { software: false, value: -2 }]);
      const fromArmsid = board.c64.sid.length;
      board.run(50);
      const armsid = board.c64.sid.slice(fromArmsid).filter(w => w[1] === 0x18).slice(0, 100);
      assert.equal(armsid.length, 100, 'Playback stopped after ' + armsid.length + ' samples');
      armsid.forEach(([, , value], i) => assert.equal(value, dacArmsid(sound[i]), 'SID 8-BIT ARM2SID sample ' + i));
      pluginBack('RETURN during ARMSID playback', () => tapKey(0, 1));
      assert.deepEqual([arm2.models, arm2.digifix, arm2.saves], [['6', '6'], { software: false, value: -2 }, []], 'ARM2SID as it was');
      board.c64.arm2 = null;
      board.c64.armsid = false;
      launch('SOUND.WAV', () => at(ws.MSSEL_LOOP));
      pluginBack('RUN/STOP in the WAV mode selector', () => key(3));
      const cs = symbols('cvdplugin.txt');
      launch('VIDEO.CVD', () => at(cs.CVD_DONE) || at(cs.ERROR_OPENING_FILE), 15000);
      assert.ok(at(cs.CVD_DONE), 'CVD plugin could not open its media');
      pluginBack('End of VIDEO.CVD', () => {});
      launch('VIDEO.CVD', () => at(cs.RECEIVED), 15000);
      pluginBack('RETURN during VIDEO.CVD playback', () => tapKey(0, 1));
      board.press(1200);
      board.run(3000);
      checkBasic();
      selBack('Long SEL to BASIC, then SEL', 6000);
      // A card swapped meanwhile is initialized again and opens at the root.
      card.swap(goodDisk());
      row = 0;
      sel('the card swap', 6000);
      checkDir('/', ['Media Files']);
      pass('SEL after a card swap: menu at the root');
      return board.nmi;
    }
    if (scenario === 'return-page') {
      function nextMenu(via, page, row) {
        const resets = board.resets, reads = card.reads, start = board.ms;
        board.press(100);
        assert.ok(board.run(4000, () => board.resets > resets && at(sym.INPUT_GET)), 'Menu timeout after ' + via);
        checkPage(page);
        checkCursor(row, via);
        pass(via + ': page ' + (page + 1) + ', row ' + (row + 1) + ', ' +
          Math.round(board.ms - start) + ' ms, sectors=' + (card.reads - reads));
      }
      function launchRow(page, row) {
        while (ram[sym.CURPAGEINDEX] !== page) keyWait(ram[sym.CURPAGEINDEX] < page ? 0x2e : 0x2c);
        checkPage(page);
        cursorTo(row);
        key(13);
        const id = page * 21 + row + 1;
        assert.ok(board.run(2500, () => !board.c64.exrom && at(0x2005)), 'Launch timeout');
        assert.equal(ram[0xc100], id);
      }
      launchRow(3, 7);
      // The program used the RAM where the menu keeps its row: the firmware
      // knows the row it launched.
      ram.fill(0x05, sym.KEPT_ROW, sym.KEPT_ROW + 3);
      nextMenu('SEL after TEST71.PRG', 3, 7);
      // The pages before it were not read by this menu.
      keyWait(0x2c);
      checkPage(2);
      checkCursor(0, 'a page back');
      cursorTo(11);
      nextMenu('SEL in the menu', 2, 11);
      cursorTo(9);
      board.press(1200);
      board.run(3000);
      checkBasic();
      nextMenu('Long SEL in the menu, then SEL', 2, 9);
      keyWait(0x2c);
      checkPage(1);
      keyWait(0x91);  // up from the first row: the last one of the page before
      checkPage(0);
      checkCursor(20, 'UP across the page boundary');
      keyWait(0x11);
      checkPage(1);
      checkCursor(0, 'DOWN across the page boundary');
      launchRow(4, 1);
      board.press(1200);
      board.run(3000);
      checkBasic();
      nextMenu('Long SEL to BASIC, then SEL', 4, 1);
      // Another card opens on its first page, the row kept for the old one
      // does not count.
      while (ram[sym.CURPAGEINDEX]) keyWait(0x2c);
      cursorTo(6);
      files = files.slice(0, 30);
      card.swap(goodDisk());
      nextMenu('SEL after a card swap', 0, 0);
      return board.nmi;
    }
    const lastRow = scenario === 'last-row';
    const pages = scenario === 'paging' ? [1, 2, 3, 4, 3, 2, 1, 0] : [1, 0];
    for (const index of pages) {
      const start = board.ms, reads = card.reads;
      key(index > ram[sym.CURPAGEINDEX] ? 0x2e : lastRow ? 0x91 : 0x2c);
      assert.ok(board.run(1500, () => at(sym.INPUT_GET)), 'Page timeout');
      board.log('Page ' + index + ': ' + (board.ms - start).toFixed(2) + ' ms, sectors=' + (card.reads - reads));
      checkPage(index);
    }
    pass('Forward and backward paging');
    key(13);
    assert.ok(board.run(2500, () => !board.c64.exrom && at(crt ? 0x800c : 0x2005)), 'Launch timeout');
    assert.equal(board.resets, 2);
    const id = lastRow ? 21 : 1;
    assert.equal(ram[0xc100], id);
    if (!crt) {
      const expected = probe(id).subarray(2);
      assert.ok(ram.subarray(0x2000, 0x2000 + expected.length).equals(expected), 'PRG RAM mismatch');
    }
    pass(files[id - 1].name + ' loaded and executed');
    board.run(200);
    const external = scenario === 'crt-reset';
    if (external) board.externalReset(50);
    else board.press(1200);
    board.run(3000);
    assert.equal(board.resets, external ? 2 : 3);
    if (crt) assert.notEqual(ram[0xc100], 2, 'CRT cold-start ran again after reset');
    checkBasic();
    pass((external ? 'External reset' : 'Long SEL') + ' returns to BASIC');
  } catch (e) {
    // Keep the original assertion if execution stopped mid-transfer.
    consumed = null;
    shown.bad = [];
    console.error('t=' + board.ms.toFixed(3) + ' ms, AVR=$' + (board.avr.pc * 2).toString(16) +
      ' C64=$' + cpu.PC.toString(16) + ' NMI=' + board.nmi + ' IO2=' + board.io2 +
      ' resets=' + board.resets + ' sectors=' + board.card.reads + ' page=' + board.c64.page);
    console.error('C64 $64-$72:', ram.subarray(0x64, 0x73).toString('hex'),
      'NMI vector=$' + ram.readUInt16LE(0x318).toString(16));
    throw e;
  } finally {
    if (consumed !== null) assert.equal(consumed, board.nmi, 'Unconsumed final NMI');
    assert.equal(shown.bad.length, 0, 'Unfinished menu pictures on the screen:\n' + shown.bad.join('\n'));
    if (args.trace) board.log('NMI=' + board.nmi + ' IO2=' + board.io2 + ' SPI blocks=' + card.reads);
    if (latestRead) console.log('     NMI handlers read their byte at most ' + latestRead + ' cycles after the edge');
    if (args['ram-used']) {
      const free = board.minSP + 1 - 0x100 - Number(args['ram-used']);
      console.log('     AVR minimum stack headroom: ' + free + ' B');
      assert.ok(free >= 0, 'AVR stack reached static SRAM');
    }
  }
  return board.nmi;
}

try {
  const power = { avrStartMs: option('avr-start-ms', 2000), resetMs: option('reset-ms', 2000),
    floatingLow: args['exrom-low'], dirtyRam: args['dirty-ram'],
    earlyIrq: args['early-irq'], io2Ns: option('io2-ns', 1000) };
  const scenarios = ['normal', 'cold-boot', 'late-card', 'last-row', 'paging', 'long-names', 'prg-types', 'return-dir', 'return-page', 'crt-sel', 'crt-reset',
    'fat32', 'empty', 'path-limits', 'prg-banks', 'prg-read-error', 'keyboard',
    'menu-reset', 'menu-sel', 'card-swap', 'launch-errors', 'partial-command', ...Object.keys(BOOT_ERRORS), ...Object.keys(MEDIA)];
  if (args['drop-nmi'] !== undefined && !/^[1-9]\d*$/.test(args['drop-nmi'])) {
    throw Error('--drop-nmi requires a positive pulse number');
  }
  const selected = args.scenario === 'all' ? scenarios :
    args.scenario === 'timing' ? ['cold-boot', ...Object.keys(MEDIA)] : [args.scenario];
  for (const name of selected) {
    if (!scenarios.includes(name)) throw Error('Unknown scenario: ' + name);
    const sent = simulate(name, power);
    if (name === 'cold-boot' && power.avrStartMs === undefined && power.resetMs === undefined && !power.floatingLow) {
      // Same weak /EXROM assumption, two different power-on RESET widths.
      simulate(name, { ...power, resetMs: 80, floatingLow: true, dirtyRam: true });
      simulate(name, { ...power, resetMs: 50, floatingLow: true }, true);
    }
    if (Number(args['drop-nmi']) > sent) throw Error('Requested NMI was never sent');
  }
} catch (error) {
  console.error('[FAIL]', error.message);
  process.exitCode = 1;
}
