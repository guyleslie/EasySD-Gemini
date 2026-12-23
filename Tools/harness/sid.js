// SidPlayer on the C64 model alone, from the start of the video stream: the
// firmware's side is a page register that answers every /IO2 strobe with the
// next byte. Fast enough to play many tunes; run.js sid has the real firmware.
import { readFileSync } from 'node:fs';
import { DECODE } from '@sfotty-pie/sfotty';
import { C64 } from './c64.js';

const root = new URL('../../EasySD/build/', import.meta.url);
const prg = readFileSync(new URL('plugins/sidplugin.prg', root));
const labels = readFileSync(new URL('symbol/sidplugin.txt', root), 'utf8');
export const ss = Object.fromEntries([...labels.matchAll(/^(\w+)\s*=\s*(\$[a-f0-9]+|\d+)\s*$/gmi)]
  .map(([, name, v]) => [name, Number(v.replace('$', '0x'))]));
export const FRAME = 63 * 312;

// A PSID file around `data`. `embed`: the load address goes in front of it.
export function psid(data, { load = 0x1000, init = load, play = load + 3, songs = 1, start = 1, speed = 0,
  version = 2, flags = 0x14, page = 0, pages = 0, embed = false, title = 'Title', author = '', released = '',
  magic = 'PSID', second = 0, third = 0 } = {}) {
  const head = Buffer.alloc(version === 1 ? 0x76 : 0x7c);
  head.write(magic, 'latin1');
  [version, head.length, embed ? 0 : load, init, play, songs, start].forEach((w, i) => head.writeUInt16BE(w, 4 + 2 * i));
  head.writeUInt32BE(speed >>> 0, 18);
  [title, author, released].forEach((s, i) => head.write(s, 0x16 + 32 * i, 32, 'latin1'));
  if (version > 1) {
    head.writeUInt16BE(flags, 0x76);
    head.set([page, pages, second, third], 0x78);
  }
  return Buffer.concat([head, embed ? Buffer.from([load & 255, load >> 8]) : Buffer.alloc(0), data]);
}

// load: init, load + 3: play. Init keeps A at $0900 and counts its calls at
// $0901; play counts its own at $0902/3, writes $D400 and fills the whole of
// zero page with rubbish, as a tune may.
export function testTune(load, length = 200) {
  const at = load + 6, code = [];
  const init = [0x8d, 0, 9, 0xee, 1, 9, 0x60];
  code.push(0x4c, at & 255, at >> 8, 0x4c, (at + init.length) & 255, (at + init.length) >> 8, ...init,
    0xee, 2, 9, 0xd0, 3, 0xee, 3, 9, 0xad, 2, 9, 0x8d, 0, 0xd4,
    0xa2, 2, 0x95, 0, 0xe8, 0xd0, 0xfb, 0x60);
  const data = Buffer.alloc(length);
  for (let i = 0; i < length; i++) data[i] = (i * 73 + (i >> 8) * 31 + 7) & 255;
  data.set(code);
  return data;
}

export class SidMachine {
  constructor(file, { roms, busy = 0, secondSid = 0, arm2 = null } = {}) {
    const kernal = Buffer.from(roms?.kernal ?? Buffer.alloc(8192));
    if (!roms) {
      // $FFFA -> SEI, JMP ($0318), as the real one.
      kernal.set([0x78, 0x6c, 0x18, 3], 0x1e43);
      kernal.writeUInt16LE(0xfe43, 0x1ffa);
    }
    kernal.writeUInt16LE(0x0200, 0x1ffc);
    const cart = Buffer.alloc(65536);
    for (let b = 0; b < 256; b++) cart[0x100 * b + 0xab] = b;
    this.file = file;
    this.sent = 0;           // bytes of the file
    this.strobes = [];
    this.left = 0;
    let wait = busy;
    const c = this.c = new C64({ basic: Buffer.alloc(8192), chargen: Buffer.alloc(4096), ...roms, kernal, cart }, () => {
      this.strobes.push(c.cycle);
      if (!c.exrom) return;
      this.last = c.cycle;
      if (this.left) {
        c.page = file[this.sent++] ?? 0;
        this.left--;
      } else if (wait) {
        wait--;
        c.page = 0;
      } else {
        wait = busy;
        this.left = 200;
        c.page = 0x5a;
      }
    });
    c.exrom = true;
    c.secondSid = secondSid;
    c.arm2 = arm2;
    c.armsid = !!arm2;
    const { ram } = c;
    ram.set([0x2f, 0x37]);
    ram.set(prg.subarray(2), prg.readUInt16LE(0));
    ram.writeUInt32LE(file.length, ss.FILESIZE);
    ram[ss.SID_MODEL] = 0;
    ram[ss.SID_ARMSID] = arm2 ? 0x80 : 0;
    ram.write((arm2 ? 'ARMSID ' : '') + '6581\0', ss.STR_FOUND_MODEL, 'latin1');  // DETECT_SID
    c.io[0x11] = 0x0b;
    ram.set([0x78, 0x20, ss.INITSCREEN & 255, ss.INITSCREEN >> 8, 0x20, ss.ASK_CHANNELS & 255, ss.ASK_CHANNELS >> 8, 0x4c, ss.STREAMING & 255, ss.STREAMING >> 8], 0x200);
  }

  // Runs `cycles`, or until stop(pc) at an instruction start.
  run(cycles, stop) {
    const { c } = this;
    const end = c.cycle + cycles;
    while (c.cycle < end) {
      c.tick();
      if (c.exrom && c.cycle - this.last > 295000) c.exrom = false;  // VIDEO_TIMEOUT_MS
      if (c.cpu.crashed) throw Error('6502 JAM');
      // The stream again after the ARM2SID was set up: the file from its start.
      // From MOVER on the tune may lie over the plugin.
      if (c.cpu.state === DECODE && c.cpu.PC === ss.MOVER) this.moved = true;
      if (c.cpu.state === DECODE && c.cpu.PC === ss.RESTART && !this.moved) {
        if (c.exrom) throw Error('RESTART while the stream still runs');
        this.again = true;
        this.sent = this.left = 0;
        c.exrom = true;
        this.last = c.cycle;
        c.cpu.PC = ss.STREAMING;
      }
      if (c.cpu.state === DECODE && stop && stop(c.cpu.PC)) return true;
    }
    return false;
  }

  colour(row, col) { return this.c.io[0x800 + row * 40 + col] & 15; }

  get base() { return this.c.ram[ss.M_JUMP + 2] << 8; }

  // A row between the sides of the frame, trailing blanks off.
  text(row, col = 1, length = 39 - col) {
    return Array.from(this.c.ram.subarray(0x400 + row * 40 + col, 0x400 + row * 40 + col + length), b =>
      b >= 1 && b <= 26 ? String.fromCharCode(b + 96) : b === 0 ? '@' : String.fromCharCode(b)).join('').trimEnd();
  }
}
