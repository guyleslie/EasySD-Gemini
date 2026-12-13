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

// Standard single-CHIP ROML. Increment $c100 at cold start, then spin.
// A 16 KB CHIP is what the RAM launcher cannot run.
function cartridge(size = 8192) {
  const crt = Buffer.alloc(80 + size);
  crt.write('C64 CARTRIDGE   ');
  crt.writeUInt32BE(64, 16);
  crt.writeUInt16BE(0x100, 20);
  crt[25] = size > 8192 ? 0 : 1;
  crt.write('CHIP', 64);
  crt.writeUInt32BE(16 + size, 68);
  crt.writeUInt16BE(0x8000, 76);
  crt.writeUInt16BE(size, 78);
  crt.set([9, 0x80, 9, 0x80, 0xc3, 0xc2, 0xcd, 0x38, 0x30,
    0xee, 0, 0xc1, 0x4c, 0x0c, 0x80], 80);
  return crt;
}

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
  // Launches the firmware refuses; there is no /PLUGINS folder on the card.
  // [row, file, status line text]
  const refused = [
    [0, { name: 'BADPIC.KOA', bytes: Buffer.alloc(500, 1) }, 'FILE IS DAMAGED OR NOT SUPPORTED'],
    [1, { name: 'BIG16K.CRT', bytes: cartridge(16384) }, 'CRT TYPE NOT SUPPORTED'],
    [2, { name: 'PICTURE.KOA', bytes: Buffer.alloc(10003, 1) }, 'PLUGIN MISSING: KOAPLUGIN.PRG'],
    [3, { name: 'SOUND.WAV', bytes: Buffer.alloc(3000, 0x80) }, 'PLUGIN MISSING: WAVPLUGIN.PRG'],
  ];
  if (launchErrors) files.splice(0, 4, ...refused.map(([, file]) => file));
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
      const { name } = files[index * 21 + i];
      assert.equal(ram.toString('latin1', offset, offset + 31).split('\0')[0], name.slice(0, 31));
      assert.equal(ram[offset + 31], sym['ENTRY_TYPE_' + name.slice(-3)]);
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
      for (const [row, file, text] of refused) {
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
      while (ram[sym.CURRENTROW] !== 4) keyWait(0x11);
      key(13);
      assert.ok(board.run(2500, () => !board.c64.exrom && at(0x2005)), 'Launch timeout');
      assert.equal(ram[0xc100], Number(files[4].name.slice(4, 6)));
      pass(files[4].name + ' loaded and executed after the refusals');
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
  }
  return board.nmi;
}

try {
  const scenarios = ['normal', 'late-card', 'last-row', 'paging', 'long-names', 'crt-sel', 'crt-reset',
    'menu-reset', 'menu-sel', 'card-swap', 'launch-errors', ...Object.keys(BOOT_ERRORS)];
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
