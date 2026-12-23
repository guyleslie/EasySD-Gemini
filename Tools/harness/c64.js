import { Sfotty } from '@sfotty-pie/sfotty';

// PAL C64 subset needed for KERNAL startup, the cartridge loader, the menu and
// the media plugins:
//  - both 6526 CIAs: timers A and B (PHI2 or timer A underflows), one-shot and
//    continuous mode, interrupt control; CIA1 drives /IRQ, CIA2 drives /NMI
//    together with the cartridge;
//  - VIC: raster counter, raster compare IRQ, badline DMA. BA holds the CPU's
//    RDY low from cycle 12, the VIC owns the bus from cycle 15 to 54. A read
//    stalled by BA repeats, but the PLA selects I/O for a read only while BA
//    is high, so a stalled $DFxx read does not strobe /IO2 again; writes
//    complete regardless;
//  - SID and CIA2 port B (DigiMax DAC) writes are recorded with their cycle.
// No sprites, CIA TOD, serial port, audio or disk drive.
// Timer pipeline and delayed IRQ based on Wolfgang Lorenz's CIA6526 model
// https://ist.uwaterloo.ca/~schepers/MJK/cia6526.html
export const LINE = 63, LINES = 312;

class CIA {
  constructor(earlyIrq) {
    this.earlyIrq = earlyIrq;
    this.reset();
  }

  reset() {
    this.latch = [0xffff, 0xffff];
    this.counter = [0xffff, 0xffff];
    this.control = [0, 0];
    this.pipeline = [0, 0];
    this.load = [0, 0];
    this.mask = 0;
    this.icr = 0;
    this.irq = false;
  }

  // Old 6526: an ICR read on the underflow cycle can still cancel IRQ.
  // Once asserted, only an ICR read or reset clears the line.
  tick() {
    const previous = this.irq;
    if (this.mask & this.icr) this.irq = true;
    const a = this.count(0, (this.control[0] & 0x21) === 1);
    if (a) this.onTimerA?.();
    const b = this.control[1] & 0x61;
    this.count(1, b === 1 || (b === 0x41 && a));
    if (this.earlyIrq && (this.mask & this.icr)) this.irq = true;
    return previous !== this.irq;
  }

  count(t, clock) {
    // Two clocks in flight. A force load lands on clock 2 and absorbs
    // the following count, just as a reload does during continuous play.
    const pipe = this.pipeline[t];
    this.pipeline[t] = ((pipe & 1) << 1) | Number(clock);
    if (this.load[t] && --this.load[t] === 0) {
      this.counter[t] = this.latch[t];
      this.pipeline[t] &= 1;
      return false;
    }
    if ((pipe & 2) && this.counter[t]) this.counter[t]--;
    if (this.counter[t] || !(this.pipeline[t] & 2)) return false;
    this.counter[t] = this.latch[t];
    this.pipeline[t] &= 1;
    this.icr |= 1 << t;
    if (this.control[t] & 8) {
      this.control[t] &= ~1;
      this.pipeline[t] = 0;
    }
    return true;
  }

  // Timer and interrupt registers; undefined for the rest.
  read(reg) {
    switch (reg) {
      case 4: case 6: return this.counter[(reg - 4) >> 1] & 255;
      case 5: case 7: return this.counter[(reg - 5) >> 1] >> 8;
      case 13: {
        const status = this.icr | (this.irq ? 128 : 0);
        this.icr = 0;
        this.irq = false;
        return status;
      }
      case 14: case 15: return this.control[reg - 14];
    }
    return undefined;
  }

  write(reg, value) {
    switch (reg) {
      case 4: case 5: case 6: case 7: {
        const t = (reg - 4) >> 1;
        this.latch[t] = reg & 1 ? (this.latch[t] & 255) | (value << 8) : (this.latch[t] & 0xff00) | value;
        // Writing the high byte loads a stopped timer.
        if ((reg & 1) && !(this.control[t] & 1)) this.counter[t] = this.latch[t];
        return true;
      }
      case 13:
        if (value & 128) this.mask |= value & 31;
        else this.mask &= ~value;
        return true;
      case 14: case 15: {
        const t = reg - 14;
        if (value & 16) this.load[t] = 2;
        this.control[t] = value & ~16;
        return true;
      }
    }
    return false;
  }
}

// An ARM2SID: two or three SIDs in one chip. `map` says which of them answers
// in the slots $D400, $D420, $D500, $D520, $DE00, $DE20, $DF00, $DF20: 0 none,
// 1 left, 2 right, 3 FM, 4 the third. Without the wire for A5, A8 or IO the
// chip sees a 0 there. Commands as in the maker's tool (sidapi.h); a new map
// counts from 0.9 s after it was saved.
export class Arm2Sid {
  constructor({ map = [1, 1, 1, 1, 0, 0, 0, 0], mode = 0, mono = 0, socket = 0, a5 = true, a8 = true, io = false, models = ['6', '6'],
    digifix = { software: false, value: 0 }, osc3 = true } = {}) {
    Object.assign(this, { osc3, map: [...map], mode, mono, socket, a5, a8, io, answer: [0, 0], saves: [], commands: [], models: [...models], open: [false, false], digifix: digifix && { ...digifix } });
    this.next = { map: [...map], mode, mono, socket };
    this.ready = Infinity;
  }

  channel(addr, cycle) {
    if (cycle >= this.ready) {
      Object.assign(this, this.next, { map: [...this.next.map] });
      this.ready = Infinity;
    }
    if (addr >= 0xde00 && !this.io) return -1;
    // Two sockets: the board selects the second one, wired to $D420 here.
    const slot = this.socket ? (addr & 0x20 && this.a5 ? 4 : 0)
      : (addr & 0x20 && this.a5 ? 1 : 0) | (addr & 0x100 && this.a8 ? 2 : 0) | (addr >= 0xde00 ? 4 : 0);
    const sid = this.map[slot];  // the one at $D400 is the first, left or right
    return sid === this.map[0] ? 0 : sid === 4 ? 2 : sid === 1 || sid === 2 ? 1 : -1;
  }

  // A write to a channel's $1D-$1F. Each channel has a model of its own, '7' is
  // the chip's own choice, a 6581 here.
  config(sid, reg, value, regs, cycle) {
    if (reg === 0x1d) {
      this.open[sid] = value === 0x53 && regs[0x1e] === 0x49 && regs[0x1f] === 0x44;
      if (this.open[sid]) this.answer = [0x4e, 0x4f];
    }
    if (reg !== 0x1e || !this.open[sid]) return;
    const text = String.fromCharCode(regs[0x1f], value);
    if (/[678]E/.test(text)) this.models[sid] = text[0];
    this.command(text, cycle);
    const model = this.models[sid];
    if (text === 'FI') this.answer = [(model === '7' ? '6' : model).charCodeAt(0), 0x35];
    if (text === 'GI') this.answer = [model.charCodeAt(0), 0];
    // Which channel it is; the first SID is the one at $D400, left or right.
    if (text === 'II') this.answer = [2, (this.map[0] === 1) === (sid === 0) ? 0x4c : 0x52];
  }

  command(text, cycle) {
    const { map, mode, mono, socket } = this, code = text.charCodeAt(0);
    this.commands.push(text);
    this.answer = { II: [2, 0x4c], MM: [mode, 0], XM: [mono, socket], LM: [map[0] | map[1] << 4, map[2] | map[3] << 4],
      HM: [map[4] | map[5] << 4, map[6] | map[7] << 4] }[text] ?? this.answer;
    // Digifix, null on an older chip: "d" "I", "8" "I" read it, "d"/"D" "A" and
    // $Bx "A" set it.
    const fix = this.digifix;
    if (fix && text === 'dI') this.answer = [0x64, fix.software ? 0x58 : 0];
    if (fix && text === '8I') this.answer = [0x44, 128 + 8 * fix.value];
    if (fix && (text === 'dA' || text === 'DA')) fix.software = text === 'dA';
    if (fix && text[1] === 'A' && (code & 0xf0) === 0xb0) fix.value = (code & 15) << 28 >> 28;
    if (text[1] === 'M' && text[0] >= '0' && text[0] <= '7') this.next.mode = code & 7;
    if (text === 'SM' || text === 'RM') this.next.mono = Number(text === 'RM');
    if (text === 'CM' || text === 'EM') this.next.socket = Number(text === 'EM');
    if (text[1] === 'M' && code & 0x80) this.next.map[(code >> 4) & 7] = code & 15;
    if (text[1] === 'E' && (code & 0xf0) === 0xc0) {
      this.saves.push(code);
      this.ready = cycle + 887000;
    }
  }
}

export class C64 {
  constructor(roms, io2, earlyIrq = false) {
    this.roms = roms;
    this.io2 = io2;
    this.ram = Buffer.alloc(65536);
    this.io = Buffer.alloc(4096);
    this.cpu = new Sfotty(this);
    this.cia1 = new CIA(earlyIrq);
    this.cia2 = new CIA(earlyIrq);
    this.cycle = 0;
    this.stalls = 0;
    this.page = 0;
    this.exrom = false;
    this.cartNmi = false;   // the cartridge's /NMI, driven by the AVR
    this.key = null;        // one closed CIA1 matrix contact, [PA bit, PB bit], or a list of them
    this.restoreDown = false;
    this.badlines = true;
    this.sid = [];          // [cycle, register, value] for every SID write
    // OSC3 ($D41B) for the WAV player's SID test: voice 3's sawtooth, counted
    // from the write that released its test bit, the 8580 one cycle later
    // (reSID wave.h). Nothing else of the SID is modelled.
    this.sidModel = '6581';
    this.osc3Start = null;
    // An ARMSID or ARM2SID answers "no" ($4E $4F) at $D41B/$D41C while its
    // configuration interface is open: "dis" written to $D41F, $D41E, $D41D,
    // closed again by $00 at $D41D (nobomi.cz asid_t212.c).
    this.armsid = false;
    this.armsidOpen = false;
    this.arm2 = null;       // an Arm2Sid: then it decodes the addresses
    this.secondSid = 0;     // the address of a second, plain SID
    this.others = [1, 2].map(() => ({ regs: new Uint8Array(32), start: null, log: [] }));
    this.portB = [];        // [cycle, value] for every CIA2 port B write
    this.onPicture = null;  // called with every text picture the VIC shows
    this.picture = null;
    this.reset();
  }

  reset() {
    this.cpu.reset(false);
    this.cpu.RDY = true;
    this.ram[0] = 0;
    this.ram[1] = 0;
    this.io.fill(0);
    this.cia1.reset();
    this.cia2.reset();
    this.rasterCompare = 0;
    this.vicIrq = 0;
    this.vicMask = 0;
    this.denFrame = false;
    this.lines();
  }

  // The RESTORE key: its one-shot pulls /NMI for a moment.
  restore() {
    this.restoreDown = true;
    this.lines();
    for (let i = 0; i < 20; i++) this.tick();
    this.restoreDown = false;
    this.lines();
  }

  // Wired-OR /IRQ and /NMI.
  lines() {
    this.cpu.IRQ = this.cia1.irq || (this.vicIrq & this.vicMask & 15) !== 0;
    this.cpu.NMI = this.cartNmi || this.cia2.irq || this.restoreDown;
  }

  get raster() { return Math.floor(this.cycle / LINE) % LINES; }

  get badline() {
    const line = this.raster;
    return this.badlines && this.denFrame && line >= 0x30 && line <= 0xf7 && (line & 7) === (this.io[0x11] & 7);
  }

  // Text mode in VIC bank 0 with YSCROLL 3: what reaches the screen. The 25
  // rows are taken when their badline fetches them, so a picture the CPU
  // changes halfway comes out mixed. DEN set only after line $30 opens the
  // border at line 51 without a badline: the VIC repeats the byte at $3FFF.
  textRow(row) {
    const at = 0x400 + row * 40;
    return Buffer.concat([this.ram.subarray(at, at + 40), this.io.subarray(0x400 + at, 0x428 + at),
      Buffer.from([this.io[0x18], this.io[0x21] & 15])]);
  }

  watchPicture(line) {
    if (line === 51) this.picture = this.io[0x11] & 0x10 ? { idle: !this.denFrame, rows: [] } : null;
    if (!this.picture || line < 51) return;
    if (line < 251) {
      if ((line - 51) % 8 === 0) this.picture.rows.push(this.textRow((line - 51) / 8));
    } else {
      const picture = this.picture;
      this.picture = null;
      this.onPicture(picture);
    }
  }

  tick() {
    const x = ++this.cycle % LINE;
    const line = this.raster;
    let changed = false;
    if (x === 0) {
      if (line === 0) this.denFrame = false;
      if (this.onPicture) this.watchPicture(line);
      if (line === this.rasterCompare) {
        this.vicIrq |= 1;
        changed = true;
      }
    }
    // Badlines need DEN set at some point of line $30.
    if (line === 0x30 && (this.io[0x11] & 0x10)) this.denFrame = true;
    if (this.cia1.tick()) changed = true;
    if (this.cia2.tick()) changed = true;
    if (changed) this.lines();
    // Cycles 12-54 (1-based) of a badline: BA low, then AEC low from 15. The
    // CPU is still clocked: it repeats its stalled read and keeps sampling /NMI.
    const stalled = x >= 11 && x <= 53 && this.badline;
    if (stalled) {
      this.stalls++;
      this.cpu.RDY = false;
    }
    this.cpu.cycle();
    if (stalled) this.cpu.RDY = true;
  }

  get bank() {
    // The three 6510 memory configuration bits have pull-ups when inputs.
    return (this.ram[1] | ~this.ram[0]) & 7;
  }

  osc3(regs = this.io.subarray(0x400, 0x420), start = this.osc3Start) {
    if (start === null || !(regs[0x12] & 0x20)) return 0;
    const cycles = Math.max(0, this.cycle - start - (this.sidModel === '8580' ? 1 : 0));
    const frequency = regs[0x0e] | (regs[0x0f] << 8);
    return Math.floor(cycles * frequency / 65536) & 255;
  }

  // The SID at an address: 0 the first, 1 and 2 the others, -1 none.
  sidAt(addr) {
    if (this.arm2) return this.arm2.channel(addr, this.cycle);
    if (this.secondSid && (addr & 0xffe0) === this.secondSid) return 1;
    return addr < 0xd800 ? 0 : -1;
  }

  read(addr) {
    if (addr < 0x8000) return addr === 1 ? (this.ram[1] & 0xf8) | this.bank : this.ram[addr];
    const bank = this.bank;
    if (addr < 0xa000 && this.exrom && (bank & 3) === 3) {
      return this.roms.cart[(this.page << 8) | (addr & 255)];
    }
    if (addr >= 0xa000 && addr < 0xc000 && (bank & 3) === 3) return this.roms.basic[addr & 8191];
    if (addr >= 0xe000 && (bank & 2)) return this.roms.kernal[addr & 8191];
    if (addr < 0xd000 || addr >= 0xe000 || !(bank & 3)) return this.ram[addr];
    if (!(bank & 4)) return this.roms.chargen[addr & 4095];
    if (!this.cpu.RDY) return 0xff;  // BA low: no I/O select, the read repeats
    if (addr >= 0xdf00) this.io2();
    if (addr < 0xd400) {
      switch (0xd000 | (addr & 63)) {
        case 0xd011: return (this.io[0x11] & 127) | ((this.raster >> 1) & 128);
        case 0xd012: return this.raster & 255;
        case 0xd019: return (this.vicIrq & 15) | ((this.vicIrq & this.vicMask & 15) ? 0xf0 : 0x70);
        case 0xd01a: return this.vicMask | 0xf0;
        default: return this.io[addr & 63];
      }
    }
    if (addr < 0xd800 || addr >= 0xde00) {
      const sid = this.sidAt(addr);
      if (sid > 0) {
        const { regs, start } = this.others[sid - 1];
        if (this.arm2?.open[sid] && ((addr & 31) === 0x1b || (addr & 31) === 0x1c)) return this.arm2.answer[(addr & 31) - 0x1b];
        return (addr & 31) === 0x1b && this.arm2?.osc3 !== false ? this.osc3(regs, start) : 0;
      }
    }
    if (addr < 0xd800 && this.armsidOpen && (addr & 31) === 0x1b) return this.arm2 ? this.arm2.answer[0] : 0x4e;
    if (addr < 0xd800 && this.armsidOpen && (addr & 31) === 0x1c) return this.arm2 ? this.arm2.answer[1] : 0x4f;
    if (addr < 0xd800 && (addr & 31) === 0x1b) return this.osc3();
    if (addr >= 0xdc00 && addr < 0xde00) {
      const base = addr & 0xff00, reg = addr & 15, cia = base === 0xdc00 ? this.cia1 : this.cia2;
      if (reg < 2) {
        const port = (base & 4095) + reg;
        let pins = (this.io[port] | ~this.io[port + 2]) & 255;
        if (this.key && cia === this.cia1) {
          // KERNAL drives one row low on A, reads the columns on B.
          // A closed contact also works in the reverse scan direction.
          const other = port ^ 1;
          const low = this.io[other + 2] & ~this.io[other];
          for (const contact of Array.isArray(this.key[0]) ? this.key : [this.key])
            if (low & (1 << contact[reg ^ 1])) pins &= ~(1 << contact[reg]);
        }
        return pins;
      }
      const value = cia.read(reg);
      if (value === undefined) return this.io[(base | reg) & 4095];
      if (reg === 13) this.lines();
      return value;
    }
    return this.io[addr & 4095];
  }

  write(addr, value) {
    if (addr < 0xd000 || addr >= 0xe000 || !(this.bank & 3) || !(this.bank & 4)) {
      this.ram[addr] = value;
      return;
    }
    if (addr >= 0xdf00) this.io2();
    if (addr < 0xd400) {
      const reg = addr & 63;
      if (reg === 0x11 || reg === 0x12) {
        const compare = reg === 0x12 ? (this.rasterCompare & 0x100) | value
          : (this.rasterCompare & 255) | ((value & 128) << 1);
        // Moving the compare value onto the current line also triggers.
        if (compare !== this.rasterCompare && compare === this.raster) this.vicIrq |= 1;
        this.rasterCompare = compare;
      }
      if (reg === 0x19) this.vicIrq &= ~value;
      if (reg === 0x1a) this.vicMask = value & 15;
      this.io[reg] = value;
      if (reg === 0x11 || reg === 0x12 || reg === 0x19 || reg === 0x1a) this.lines();
      return;
    }
    if (addr < 0xd800 || addr >= 0xde00) {
      const sid = this.sidAt(addr);
      if (sid > 0) {
        const other = this.others[sid - 1], reg = addr & 31;
        if (reg === 0x12) other.start = value & 8 ? null : other.regs[0x12] & 8 ? this.cycle : other.start;
        other.regs[reg] = value;
        other.log.push([this.cycle, reg, value]);
        this.arm2?.config(sid, reg, value, other.regs, this.cycle);
        return;
      }
    }
    if (addr < 0xd800) {
      this.sid.push([this.cycle, addr & 31, value]);
      if ((addr & 31) === 0x12) this.osc3Start = value & 8 ? null
        : this.io[0x412] & 8 ? this.cycle : this.osc3Start;
      this.io[0x400 | (addr & 31)] = value;
      if ((addr & 31) === 0x1d) {
        this.armsidOpen = this.armsid && value === 0x53 && this.io[0x41e] === 0x49 && this.io[0x41f] === 0x44;
      }
      if ((addr & 31) >= 0x1d) {
        this.arm2?.config(0, addr & 31, value, this.io.subarray(0x400, 0x420), this.cycle);
      }
      return;
    }
    if (addr >= 0xdc00 && addr < 0xde00) {
      const base = addr & 0xff00, reg = addr & 15, cia = base === 0xdc00 ? this.cia1 : this.cia2;
      if (cia.write(reg, value)) {
        this.lines();
        return;
      }
      // DigiMax sees the pins, including inputs left undriven by DDRB.
      if (base === 0xdd00 && reg === 1) this.portB.push([this.cycle, (value | ~this.io[0xd03]) & 255]);
      this.io[(base | reg) & 4095] = value;
      if (base === 0xdd00 && reg === 0) this.onDisplayWrite?.(0xdd00);
      return;
    }
    // The VIC reads four bits per character from the separate colour RAM.
    if (addr < 0xdc00) {
      this.io[addr & 4095] = value & 15;
      this.onDisplayWrite?.(addr);
    } else this.io[addr & 4095] = value;
  }
}
