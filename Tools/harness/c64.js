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
// No sprites, CIA TOD or serial port, keyboard matrix, audio or disk drive.
// A timer period is latch + 1 cycles; the 6526 start and IRQ delays are not
// modelled.
const LINE = 63, LINES = 312;

class CIA {
  constructor() { this.reset(); }

  reset() {
    this.latch = [0xffff, 0xffff];
    this.counter = [0xffff, 0xffff];
    this.control = [0, 0];
    this.mask = 0;
    this.icr = 0;
  }

  get irq() { return (this.mask & this.icr) !== 0; }

  // One PHI2 cycle. Returns true when an interrupt flag was set.
  tick() {
    const a = (this.control[0] & 1) !== 0 && this.count(0);
    const inMode = this.control[1] & 0x60;  // CRB: 0 = PHI2, $40 = timer A underflows
    const b = (this.control[1] & 1) !== 0 && (inMode === 0 || (inMode === 0x40 && a)) && this.count(1);
    return a || b;
  }

  count(t) {
    if (this.counter[t]-- !== 0) return false;
    this.counter[t] = this.latch[t];
    this.icr |= 1 << t;
    if (this.control[t] & 8) this.control[t] &= ~1;  // one-shot: stop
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
        if (value & 16) this.counter[t] = this.latch[t];  // force load strobe
        this.control[t] = value & ~16;
        return true;
      }
    }
    return false;
  }
}

export class C64 {
  constructor(roms, io2) {
    this.roms = roms;
    this.io2 = io2;
    this.ram = Buffer.alloc(65536);
    this.io = Buffer.alloc(4096);
    this.cpu = new Sfotty(this);
    this.cia1 = new CIA();
    this.cia2 = new CIA();
    this.cycle = 0;
    this.page = 0;
    this.exrom = false;
    this.cartNmi = false;   // the cartridge's /NMI, driven by the AVR
    this.badlines = true;
    this.sid = [];          // [cycle, register, value] for every SID write
    this.portB = [];        // [cycle, value] for every CIA2 port B write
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

  // Wired-OR /IRQ and /NMI.
  lines() {
    this.cpu.IRQ = this.cia1.irq || (this.vicIrq & this.vicMask & 15) !== 0;
    this.cpu.NMI = this.cartNmi || this.cia2.irq;
  }

  get raster() { return Math.floor(this.cycle / LINE) % LINES; }

  get badline() {
    const line = this.raster;
    return this.badlines && this.denFrame && line >= 0x30 && line <= 0xf7 && (line & 7) === (this.io[0x11] & 7);
  }

  tick() {
    const x = ++this.cycle % LINE;
    const line = this.raster;
    let changed = false;
    if (x === 0) {
      if (line === 0) this.denFrame = false;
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
    if (stalled) this.cpu.RDY = false;
    this.cpu.cycle();
    if (stalled) this.cpu.RDY = true;
  }

  get bank() {
    // The three 6510 memory configuration bits have pull-ups when inputs.
    return (this.ram[1] | ~this.ram[0]) & 7;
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
    if (addr >= 0xdc00 && addr < 0xde00) {
      const base = addr & 0xff00, reg = addr & 15, cia = base === 0xdc00 ? this.cia1 : this.cia2;
      if (reg < 2) return (this.io[(base | reg) & 4095] | ~this.io[(base | (reg + 2)) & 4095]) & 255;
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
    if (addr < 0xd800) {
      this.sid.push([this.cycle, addr & 31, value]);
      this.io[0x400 | (addr & 31)] = value;
      return;
    }
    if (addr >= 0xdc00 && addr < 0xde00) {
      const base = addr & 0xff00, reg = addr & 15, cia = base === 0xdc00 ? this.cia1 : this.cia2;
      if (cia.write(reg, value)) {
        this.lines();
        return;
      }
      if (base === 0xdd00 && reg === 1) this.portB.push([this.cycle, value]);
      this.io[(base | reg) & 4095] = value;
      return;
    }
    this.io[addr & 4095] = value;
  }
}
