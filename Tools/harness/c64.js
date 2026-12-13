import { Sfotty } from '@sfotty-pie/sfotty';

// PAL C64 subset needed for KERNAL startup, the cartridge loader and menu.
// No VIC bus stealing, sprites, audio, disk drives or other expansion devices.
export class C64 {
  constructor(roms, io2) {
    this.roms = roms;
    this.io2 = io2;
    this.ram = Buffer.alloc(65536);
    this.io = Buffer.alloc(4096);
    this.cpu = new Sfotty(this);
    this.cycle = 0;
    this.page = 0;
    this.exrom = false;
    this.reset();
  }

  reset() {
    this.cpu.reset(false);
    this.ram[0] = 0;
    this.ram[1] = 0;
    this.io.fill(0);
    this.timer = 0xffff;
    this.irqMask = 0;
    this.pending = 0;
    this.cpu.IRQ = false;
  }

  tick() {
    this.cycle++;
    if ((this.io[0xc0e] & 1) && --this.timer < 0) {
      this.timer = this.io.readUInt16LE(0xc04);
      if (this.io[0xc0e] & 8) this.io[0xc0e] &= ~1;
      this.pending |= 1;
      this.cpu.IRQ = !!(this.irqMask & this.pending);
    }
    this.cpu.cycle();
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
    if (addr >= 0xdf00) this.io2();
    const raster = Math.floor(this.cycle / 63) % 312;
    switch (addr) {
      case 0xd011: return (this.io[17] & 127) | ((raster >> 1) & 128);
      case 0xd012: return raster & 255;
      case 0xdc00:
      case 0xdc01:
      case 0xdd00:
      case 0xdd01: return (this.io[addr & 4095] | ~this.io[(addr & 4095) + 2]) & 255;
      case 0xdc04: return this.timer & 255;
      case 0xdc05: return this.timer >> 8;
      case 0xdc0d: {
        const status = this.pending | (this.cpu.IRQ ? 128 : 0);
        this.pending = 0;
        this.cpu.IRQ = false;
        return status;
      }
      case 0xdd0d: return 0;
      default: return this.io[addr & 4095];
    }
  }

  write(addr, value) {
    if (addr < 0xd000 || addr >= 0xe000 || !(this.bank & 3) || !(this.bank & 4)) {
      this.ram[addr] = value;
      return;
    }
    if (addr >= 0xdf00) this.io2();
    if (addr === 0xdc0d) {
      if (value & 128) this.irqMask |= value & 31;
      else this.irqMask &= ~value;
      this.cpu.IRQ = !!(this.irqMask & this.pending);
      return;
    }
    if (addr === 0xdc0e && (value & 16)) {
      this.timer = this.io.readUInt16LE(0xc04);
      value &= ~16;
    }
    this.io[addr & 4095] = value;
    if (addr === 0xdc05 && !(this.io[0xc0e] & 1)) this.timer = this.io.readUInt16LE(0xc04);
  }
}
