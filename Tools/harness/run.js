import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { DECODE } from '@sfotty-pie/sfotty';
import { Board, flashImage } from './board.js';
import { Card, makeDisk } from './sd.js';

const { values: args } = parseArgs({ options: {
  roms: { type: 'string' }, hex: { type: 'string' }, trace: { type: 'boolean' },
  scenario: { type: 'string', default: 'normal' }, 'drop-nmi': { type: 'string' },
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
function cartridge(size = 8192, load = 0x8000) {
  const ultimax = load !== 0x8000;
  const crt = Buffer.alloc(80 + size);
  crt.write('C64 CARTRIDGE   ');
  crt.writeUInt32BE(64, 16);
  crt.writeUInt16BE(0x100, 20);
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
// Machine code at $1000-$ff7f: the last page is padded to $ffff, through the
// ROML, BASIC, I/O and KERNAL areas. Writes $a5 to $c100 and spins at $1005.
const BIG = noise(0xef80, 3);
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

// 8-bit unsigned mono PCM; the plugin seeks past the 44-byte header.
function wav(samples) {
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(36 + samples.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(11025, 24);
  header.writeUInt32LE(11025, 28);
  header.writeUInt16LE(1, 32);
  header.writeUInt16LE(8, 34);
  header.write('data', 36);
  header.writeUInt32LE(samples.length, 40);
  return Buffer.concat([header, samples]);
}

// Media scenarios: launch from the menu through /PLUGINS/<EXT>PLUGIN.PRG.
const MEDIA = { 'wav': 'SOUND.WAV', 'wav-digimax': 'SOUND.WAV', 'cvd': 'VIDEO.CVD' };
const WAV_SAMPLES = 3000, CVD_BLOCKS = 20, CVD_BLOCK = 400;
// return-dir: a Koala picture with its $6000 load address, and the directory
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

function simulate(scenario) {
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
  let files = Array.from({ length: scenario === 'paging' ? 86 : 23 }, (_, i) => ({
    name: 'TEST' + String(i + 1).padStart(2, '0') + '.PRG', bytes: probe(i + 1),
  }));
  if (crt) files[0] = { name: 'AUTO.CRT', bytes: cartridge() };
  // Launches the firmware refuses: [file, status line text]. /PLUGINS holds
  // only an empty CVD plugin.
  const damaged = 'FILE IS DAMAGED OR NOT SUPPORTED';
  const refused = [
    [{ name: 'BADPIC.KOA', bytes: Buffer.alloc(500, 1) }, damaged],
    [{ name: 'BIG16K.CRT', bytes: cartridge(16384) }, 'CRT TYPE NOT SUPPORTED'],
    [{ name: 'CLIP.CVD', bytes: Buffer.alloc(800) }, 'PLUGIN DAMAGED: CVDPLUGIN.PRG'],
    // PRGs the RAM launcher cannot load: no data, the last page past $ffff,
    // or a page over its NMI vector and launcher (an $02a7 autostart).
    [{ name: 'EMPTY.PRG', bytes: Buffer.alloc(0) }, damaged],
    [{ name: 'HEADONLY.PRG', bytes: prg(0x801) }, damaged],
    [{ name: 'LOWLOAD.PRG', bytes: prg(0x2a7, Buffer.alloc(93, 0xea)) }, damaged],
    [{ name: 'OVERTOP.PRG', bytes: prg(0xc000, Buffer.alloc(0x4100, 0xea)) }, damaged],
    [{ name: 'PICTURE.KOA', bytes: Buffer.alloc(10003, 1) }, 'PLUGIN MISSING: KOAPLUGIN.PRG'],
    [{ name: 'SOUND.WAV', bytes: Buffer.alloc(3000, 0x80) }, 'PLUGIN MISSING: WAVPLUGIN.PRG'],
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
      { name: 'ULTIMAX.CRT', bytes: cartridge(4096, 0xf000) },
    ];
  }
  const media = MEDIA[scenario];
  const sound = noise(WAV_SAMPLES, 1);
  const video = noise(CVD_BLOCKS * CVD_BLOCK, 2);
  const plugins = names => ({ name: 'PLUGINS', files: names.map(name =>
    ({ name, bytes: readFileSync(join(build, 'plugins', name.toLowerCase())) })) });
  if (media) {
    // Directories list first, so the media sit on rows 1 and 2.
    files = [
      plugins(['WAVPLUGIN.PRG', 'CVDPLUGIN.PRG']),
      { name: 'SOUND.WAV', bytes: wav(sound) },
      { name: 'VIDEO.CVD', bytes: video },
    ];
  }
  const inner = [
    { name: 'PICTURE.KOA', bytes: PICTURE },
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
  const goodDisk = () => makeDisk(menu, files);
  const disk = {
    'not-fat': () => Buffer.alloc(8192 * 512),  // card answers, no FAT volume
    'missing-menu': () => makeDisk(null, files),
    'bad-menu': () => makeDisk(otherVersion, files),
  }[scenario] || goodDisk;
  const card = new Card(disk());
  card.present = scenario !== 'late-card' && scenario !== 'no-card';
  // EASYSD.PRG starts in cluster 2, the first data sector (see makeDisk).
  if (scenario === 'read-error') card.failSectors.add(1 + 2 * 32 + 16 + 10);
  const board = new Board(flash, loadRoms(), card, args.trace, Number(args['drop-nmi']));
  const { ram, cpu } = board.c64;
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
      assert.equal(ram[offset + 31], sym['ENTRY_TYPE_' + (file.files ? 'DIR' : file.name.slice(-3))]);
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
  function keyWait(code, ms = 1500) {
    key(code);
    assert.ok(board.run(ms, () => ram[0xc6] === 0), 'Key not read');
    assert.ok(board.run(ms, () => at(sym.INPUT_GET)), 'Key handler timeout');
  }
  // One byte in the pulse code PROT_Send uses: two $DFxx accesses 390 us (0)
  // or 760 us (1) apart, then the ~1.8 ms gap before the next bit.
  function sendByte(value) {
    for (let bit = 0; bit < 8; bit++) {
      board.c64.io2();
      board.run((value >> bit) & 1 ? 0.76 : 0.39);
      board.c64.io2();
      board.run(1.8);
    }
  }
  function key(code) {
    // Queue one PETSCII key via the normal KERNAL keyboard buffer.
    ram[0x277] = code;
    ram[0xc6] = 1;
  }
  const pass = msg => console.log('[OK] ' + msg + ' (' + Math.round(board.ms) + ' ms)');
  if (args.trace) {
    const watch = new Set([0x8009, 0x033c, 0x080e, sym.PROT_Send, sym.SHOW_MEMORY_STATUS]);
    cpu.onFetch = pc => {
      if (watch.has(pc))
        board.log('PC=$' + pc.toString(16) + ' A=' + cpu.A + ' NMI=' + board.nmi);
    };
  }
  // Every NMI transfer, all scenarios: the ROML handler takes its byte off the
  // page lines with an LDA #imm (labels P1-P12). The AVR sets the next byte
  // and pulls /NMI again 60 us after the edge, so a handler held up past that,
  // by a badline for one, stores the next byte in this one's place. The byte
  // a handler is owed is the page at the last edge before the CPU took the
  // NMI, which is when it reads the vector at $fffa.
  const loader = symbols('IRQLoader.txt');
  const takes = new Set(Object.entries(loader).filter(([name]) => /^P\d+$/.test(name)).map(([, addr]) => addr));
  let operand = -1, owed = -1, edge = 0, latestRead = 0;
  const traceFetch = cpu.onFetch;
  cpu.onFetch = pc => {
    operand = takes.has(pc) && board.c64.exrom ? pc + 1 : -1;
    if (traceFetch) traceFetch(pc);
  };
  const busRead = board.c64.read.bind(board.c64);
  board.c64.read = (addr, options) => {
    if (addr === 0xfffa) {
      owed = board.nmiPage;
      edge = board.nmiCycle;
    } else if (addr === operand && cpu.RDY) {
      operand = -1;
      const cycles = board.c64.cycle - edge;
      latestRead = Math.max(latestRead, cycles);
      // Late even when the next byte happens to be the same one.
      if (board.c64.page !== owed || board.nmiCycle !== edge) {
        throw Error('NMI handler read $' + board.c64.page.toString(16) + ' for $' + owed.toString(16) + ' ' +
          cycles + ' cycles after its edge, ' + (board.nmiCycle - edge) + ' after the next (NMI ' + board.nmi + ')');
      }
    }
    return busRead(addr, options);
  };
  try {
    // Allow all three SdFat 2 s timeouts and the SEL boot guard without a card.
    board.run(card.present ? 3000 : 7500);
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
    // Without a card SdFat retries its init three times before giving up.
    const selAt = board.ms;
    assert.ok(board.run(card.present ? 2500 : 8000, () => at(0x033c)), 'Loader stub timeout');
    if (card.present) assert.ok(card.reads > 0, 'SD retry failed');
    if (scenario === 'card-swap') assert.ok(card.initAttempts > initAttempts, 'Swapped card not re-initialized');
    // The read error surfaces only while the menu streams: that one goes out first.
    const image = bootError && scenario !== 'read-error' ? errorScreen : menu;
    const base = image.readUInt16LE();
    assert.equal(board.resets, 1);
    // Ten header bytes, a padded 256-byte launcher, then whole payload pages.
    const pulses = prg => 10 + 256 + Math.ceil((prg.length - 2) / 256) * 256;
    const menuPulses = pulses(image);
    assert.equal(board.nmi, menuPulses);
    if (!bootError) {
      const mismatch = menu.subarray(2).findIndex((byte, i) => byte !== ram[base + i]);
      if (mismatch !== -1) throw Error('Menu RAM mismatch at $' + (base + mismatch).toString(16));
      pass('ROML loader, byte-exact menu transfer');
    }
    if (bootError) {
      if (scenario === 'read-error') {
        // The menu with a hole in it is replaced as it starts.
        assert.ok(board.run(3000, () => board.resets === 2 && at(0x033c)), 'No error screen after the read error');
        assert.equal(board.nmi, menuPulses + pulses(errorScreen));
      }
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
      if (['not-fat', 'missing-menu', 'bad-menu'].includes(scenario)) card.swap(goodDisk());
      board.press(100);
      assert.ok(board.run(8000, () => at(sym.INPUT_GET)), 'Menu timeout after the fault was fixed');
      checkPage(0);
      pass('SEL retries and starts the menu');
      return board.nmi;
    }
    assert.ok(board.run(4000, () => at(sym.INPUT_GET)), 'Menu timeout');
    assert.ok(board.io2 > 0, 'No C64 IO2 accesses');
    assert.equal(board.nmi - menuPulses, 768 + 256 + 256, 'Directory/path/memory response length');
    checkPage(0);
    const footer = ram.toString('latin1', 0x7c3, 0x7e5).trim();
    assert.match(footer, /^MCU SRAM:\d+B C64 STK: *\d+B FREE$/);
    pass('IO2 handshake, sorted directory, ' + footer);
    if (board.traces.length) {
      // TRACE_BOOT, then TransferMenu: start, burst, done, session open.
      assert.deepEqual(board.traces, [1, 2, 3, 4, 5], 'TRACE markers ' + board.traces.join(','));
      pass('TRACE markers: boot, menu start, burst, done, session');
    }
    if (media) {
      const row = files.findIndex(file => file.name === media);
      while (ram[sym.CURRENTROW] !== row) keyWait(0x11);
      key(13);
    }
    // A short SEL from a plugin: TransferMenu() resets the C64 into a fresh
    // menu. Debug firmware: menu start, burst, done, session open.
    function checkSelToMenu(via) {
      const traces = board.traces.length;
      board.press(100);
      assert.ok(board.run(4000, () => at(sym.INPUT_GET)), 'Menu timeout after ' + via);
      checkPage(0);
      if (traces) assert.deepEqual(board.traces.slice(traces), [2, 3, 4, 5], 'TRACE markers after ' + via);
      pass(via + ' reloads the menu');
    }
    if (scenario.startsWith('wav')) {
      const ws = symbols('wavplugin.txt');
      assert.ok(board.run(6000, () => at(ws.MSSEL_LOOP)), 'WAV plugin mode selector timeout');
      const path = ram.toString('latin1', ws.MEDIAPATH_BUF, ws.MEDIAPATH_BUF + 64).split('\0')[0];
      assert.equal(path, '/' + media);
      pass('WAVPLUGIN.PRG running, media ' + path);
      const digimax = scenario === 'wav-digimax';
      if (digimax) {
        key(0x11);
        assert.ok(board.run(500, () => ram[0xc6] === 0), 'Key not read');
      }
      key(13);
      assert.ok(board.run(2000, () => at(digimax ? ws.PlayDigimax : ws.PlayRoutine)), 'Playback IRQ never ran');
      // SID mode puts the upper nibble on $D418, DigiMax the whole byte on
      // $DD01. Past the end of the file the firmware pads with $80.
      const log = digimax ? board.c64.portB : board.c64.sid;
      const first = log.length;
      board.pageDelay = 0;
      board.run((WAV_SAMPLES + 500) * 90 / 985.248);
      const out = log.slice(first).filter(w => digimax || w[1] === 0x18);
      const expect = i => (i < WAV_SAMPLES ? sound[i] : 0x80) >> (digimax ? 0 : 4);
      assert.ok(out.length >= WAV_SAMPLES + 400, 'Playback stopped after ' + out.length + ' samples');
      // Every sample exact. A byte the AVR puts on the page lines after the
      // C64 has read them shows up as the previous one again: the INT1
      // handler waited behind the Timer0 interrupt for longer than the gap
      // between the plugin's /IO2 strobe and its ROML read (15 cycles in SID
      // mode, 10 in DigiMax mode). pageDelay is the worst such wait seen.
      out.forEach(([, ...w], i) => {
        const value = w.at(-1);
        assert.ok(value === expect(i), 'Sample ' + i + ': $' + value.toString(16) + ', expected $' +
          expect(i).toString(16) + (value === expect(i - 1) ? ' (late)' : ''));
      });
      // CIA1 timer A: 90 cycles per sample, 10947 Hz. The first frames still
      // have the screen, and so badlines, on.
      const gaps = out.slice(401).map((w, i) => w[0] - out[i + 400][0]);
      assert.ok(gaps.every(g => g >= 87 && g <= 93), 'Sample period ' + Math.min(...gaps) + '-' + Math.max(...gaps));
      const mean = (out.at(-1)[0] - out[400][0]) / (out.length - 401);
      assert.ok(Math.abs(mean - 90) < 0.01, 'Mean sample period ' + mean);
      pass(out.length + ' samples exact at 90 cycles, page set at most ' + board.pageDelay.toFixed(1) +
        ' us after /IO2, then $80 padding' + (digimax ? ' (DigiMax)' : ' (SID)'));
      if (digimax) {
        // The C64 reset button: the cartridge must be hidden before the KERNAL looks.
        const traces = board.traces.length;
        board.externalReset(50);
        board.run(3000);
        checkBasic();
        if (traces) assert.deepEqual(board.traces.slice(traces), [9], 'TRACE markers after the C64 reset');
        pass('C64 reset during playback returns to BASIC');
      } else {
        checkSelToMenu('SEL during playback');
      }
      return board.nmi;
    }
    if (scenario === 'cvd') {
      const cs = symbols('cvdplugin.txt');
      // NMI_000 is 400 unrolled LDA $DF00 / LDA $80AB / STA $A000+n, then RTS.
      const rts = cs.NMI_000 + CVD_BLOCK * 9;
      const received = [];
      const fetch = cpu.onFetch;
      cpu.onFetch = pc => {
        if (pc === rts) received.push(Buffer.from(ram.subarray(0xa000, 0xa000 + CVD_BLOCK)));
        if (fetch) fetch(pc);
      };
      const done = () => at(cs.CVD_DONE_HALT) || at(cs.ERROR_OPENING_FILE_HALT);
      assert.ok(board.run(15000, done), 'CVD playback timeout after ' + received.length + ' blocks');
      cpu.onFetch = fetch;
      assert.ok(at(cs.CVD_DONE_HALT), 'CVD plugin could not open ' + media);
      assert.equal(received.length, CVD_BLOCKS);
      received.forEach((block, k) => {
        const index = block.findIndex((byte, i) => byte !== video[k * CVD_BLOCK + i]);
        assert.equal(index, -1, 'Block ' + k + ' differs at byte ' + index);
      });
      pass(CVD_BLOCKS + ' NI stream blocks byte-exact, player at its end');
      // The stream is closed; the cartridge must be hidden again.
      board.run(500);
      assert.equal(board.c64.exrom, false, 'Cartridge visible after the NI stream');
      checkSelToMenu('SEL after playback');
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
        while (ram[sym.CURRENTROW] !== row) keyWait(ram[sym.CURRENTROW] < row ? 0x11 : 0x91);
        board.run(100);
        const screen = Buffer.from(ram.subarray(0x400, 0x400 + 960));
        const colour = Buffer.from(board.c64.io.subarray(0x800, 0x800 + 960));
        const resets = board.resets;
        keyWait(13, 4000);
        assert.equal(board.resets, resets, file.name + ' launched');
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
      while (ram[sym.CURRENTROW] !== row) keyWait(0x11);
      key(13);
      assert.ok(board.run(2500, () => !board.c64.exrom && at(0x2005)), 'Launch timeout');
      assert.equal(ram[0xc100], Number(files[row].name.slice(4, 6)));
      pass(files[row].name + ' loaded and executed after the refusals');
      return board.nmi;
    }
    if (scenario === 'prg-types') {
      // Launch `name` from the menu, run until `started`, check what it left.
      function launch(name, started, check) {
        const row = files.findIndex(file => file.name === name);
        while (ram[sym.CURRENTROW] !== row) keyWait(ram[sym.CURRENTROW] < row ? 0x11 : 0x91);
        const resets = board.resets, start = board.ms;
        key(13);
        assert.ok(board.run(8000, () => !board.c64.exrom && started()), name + ' launch timeout');
        assert.equal(board.resets, resets + 1);
        const ms = board.ms - start;
        pass(name + ' ' + check() + ', started ' + Math.round(ms) + ' ms after RETURN');
        checkSelToMenu('SEL after ' + name);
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
        assert.ok(ram.subarray(0x10000 - 128).every(byte => byte === 0), 'Last page not zero-padded');
        return '$1000-$ff7f byte-exact under every ROM, NMI handler at most ' + handler +
          ' cycles, at least ' + idle + ' cycles idle before the next NMI';
      });
      launch('ULTIMAX.CRT', () => at(0xf00a), () => {
        assert.equal(ram[0xc100], 0xc3);
        assert.equal(board.c64.io[0x20], 7, 'Ultimax code cannot reach I/O');
        return 'runs from RAM at $f000 with I/O';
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
        while (ram[sym.CURRENTROW] !== row) keyWait(ram[sym.CURRENTROW] < row ? 0x11 : 0x91);
      }
      function launch(name, started, ms = 8000) {
        select(name);
        const resets = board.resets;
        key(13);
        assert.ok(board.run(ms, () => board.resets > resets && started()), name + ' launch timeout');
      }
      const names = inner.map(file => file.name);
      // A short SEL; wait for the menu it resets into, not the one now up.
      function sel(via, ms) {
        const resets = board.resets;
        board.press(100);
        assert.ok(board.run(ms, () => board.resets > resets && at(sym.INPUT_GET)), 'Menu timeout after ' + via);
      }
      function selBack(via, ms = 4000) {
        sel(via, ms);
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
      launch('PICTURE.KOA', () => at(ks.MAIN + 6));
      assert.ok(ram.subarray(0x2000, 0x3f40).equals(PICTURE.subarray(2, 8002)), 'Koala bitmap mismatch');
      assert.ok(ram.subarray(0x400, 0x7e8).equals(PICTURE.subarray(8002, 9002)), 'Koala screen mismatch');
      selBack('SEL after PICTURE.KOA');
      // The plugins get the media path from the menu and open it themselves.
      const ws = symbols('wavplugin.txt');
      launch('SOUND.WAV', () => at(ws.MSSEL_LOOP));
      assert.equal(ram.toString('latin1', ws.MEDIAPATH_BUF, ws.MEDIAPATH_BUF + 64).split('\0')[0],
        RETURN_DIR + '/SOUND.WAV');
      key(13);
      assert.ok(board.run(2000, () => at(ws.PlayRoutine)), 'Playback IRQ never ran');
      const first = board.c64.sid.length;
      board.run(600 * 90 / 985.248);
      const out = board.c64.sid.slice(first).filter(w => w[1] === 0x18).slice(0, 500);
      assert.equal(out.length, 500, 'Playback stopped after ' + out.length + ' samples');
      out.forEach(([, , value], i) => assert.equal(value, sound[i] >> 4, 'Sample ' + i));
      selBack('SEL during SOUND.WAV playback');
      const cs = symbols('cvdplugin.txt');
      launch('VIDEO.CVD', () => at(cs.CVD_DONE_HALT) || at(cs.ERROR_OPENING_FILE_HALT), 15000);
      assert.ok(at(cs.CVD_DONE_HALT), 'CVD plugin could not open its media');
      selBack('SEL after VIDEO.CVD');
      board.press(1200);
      board.run(3000);
      checkBasic();
      selBack('Long SEL to BASIC, then SEL', 6000);
      // A card swapped meanwhile is initialized again and opens at the root.
      card.swap(goodDisk());
      sel('the card swap', 6000);
      checkDir('/', ['Media Files', 'PLUGINS']);
      pass('SEL after a card swap: menu at the root');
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
    console.error('t=' + board.ms.toFixed(3) + ' ms, AVR=$' + (board.avr.pc * 2).toString(16) +
      ' C64=$' + cpu.PC.toString(16) + ' NMI=' + board.nmi + ' IO2=' + board.io2 +
      ' resets=' + board.resets + ' sectors=' + board.card.reads + ' page=' + board.c64.page);
    console.error('C64 $64-$72:', ram.subarray(0x64, 0x73).toString('hex'),
      'NMI vector=$' + ram.readUInt16LE(0x318).toString(16));
    throw e;
  } finally {
    if (args.trace) board.log('NMI=' + board.nmi + ' IO2=' + board.io2 + ' SPI blocks=' + card.reads);
    if (latestRead) console.log('     NMI handlers read their byte at most ' + latestRead + ' cycles after the edge');
  }
  return board.nmi;
}

try {
  const scenarios = ['normal', 'late-card', 'last-row', 'paging', 'long-names', 'prg-types', 'return-dir', 'crt-sel', 'crt-reset',
    'menu-reset', 'menu-sel', 'card-swap', 'launch-errors', ...Object.keys(BOOT_ERRORS), ...Object.keys(MEDIA)];
  if (args['drop-nmi'] !== undefined && !/^[1-9]\d*$/.test(args['drop-nmi'])) {
    throw Error('--drop-nmi requires a positive pulse number');
  }
  for (const name of args.scenario === 'all' ? scenarios : [args.scenario]) {
    if (!scenarios.includes(name)) throw Error('Unknown scenario: ' + name);
    const sent = simulate(name);
    if (Number(args['drop-nmi']) > sent) throw Error('Requested NMI was never sent');
  }
} catch (error) {
  console.error('[FAIL]', error.message);
  process.exitCode = 1;
}
