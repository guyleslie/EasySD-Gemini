// Minimal FAT16 superfloppy. Every cluster is one 512-byte sector.
// Encode the long-name records before the corresponding short FAT entry.
function writeLongName(disk, offset, name, alias) {
  let checksum = 0;
  for (const byte of Buffer.from(alias)) {
    checksum = (((checksum >> 1) | (checksum << 7)) + byte) & 255;
  }
  const count = Math.ceil(name.length / 13);
  for (let n = count; n > 0; n--) {
    disk[offset] = n | (n === count ? 0x40 : 0);
    disk[offset + 11] = 15;
    disk[offset + 13] = checksum;
    let index = (n - 1) * 13;
    for (const pos of [1, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30]) {
      disk.writeUInt16LE(index === name.length ? 0 : index > name.length ? 0xffff : name.charCodeAt(index), offset + pos);
      index++;
    }
    offset += 32;
  }
  return offset;
}

// files: { name, bytes } for a file, { name, files } for a subdirectory.
export function makeDisk(menu, files) {
  const sectors = 8192, fatSize = 32, rootSize = 16;
  const disk = Buffer.alloc(sectors * 512);
  disk.set([0xeb, 0x3c, 0x90]);
  disk.write('EASYSD  ', 3);
  disk.writeUInt16LE(512, 11);
  disk[13] = 1;
  disk.writeUInt16LE(1, 14);
  disk[16] = 2;
  disk.writeUInt16LE(rootSize * 16, 17);
  disk.writeUInt16LE(sectors, 19);
  disk[21] = 0xf8;
  disk.writeUInt16LE(fatSize, 22);
  disk.write('FAT16   ', 54);
  disk.writeUInt16LE(0xaa55, 510);
  const fat = disk.subarray(512, (1 + fatSize) * 512);
  fat.writeUInt32LE(0xfffffff8);
  const rootStart = 512 + 2 * fat.length;
  const data = rootStart + rootSize * 512;
  let next = 2;
  // Chain clusters for bytes and copy them in; returns the first cluster.
  // An empty file has none: cluster 0, as FAT stores it.
  function store(bytes) {
    if (!bytes.length) return 0;
    const start = next;
    const end = start + Math.ceil(bytes.length / 512);
    if (end > fat.length / 2) throw Error('Invalid fixture size');
    for (; next < end; next++) {
      fat.writeUInt16LE(next + 1 === end ? 0xffff : next + 1, next * 2);
    }
    disk.set(bytes, data + (start - 2) * 512);
    return start;
  }
  function entry(dir, name, start, size, attr) {
    const [stem, ext = ''] = name.split('.');
    const alias = name.startsWith('.') ? name.padEnd(11)
      : (stem.length > 8 ? 'LONG' + String(start).padStart(4, '0') : stem.padEnd(8)) + ext.padEnd(3);
    if (stem.length > 8) dir.offset = writeLongName(disk, dir.offset, name, alias);
    if (dir.offset >= dir.end) throw Error('Fixture directory overflow');
    disk.write(alias, dir.offset);
    disk[dir.offset + 11] = attr;
    disk.writeUInt16LE(start, dir.offset + 26);
    disk.writeUInt32LE(size, dir.offset + 28);
    dir.offset += 32;
  }
  function add(dir, file, parent) {
    if (!file.files) {
      entry(dir, file.name, store(file.bytes), file.bytes.length, 0x20);
      return;
    }
    // 16 entries per cluster: ".", "..", then each name with its long-name records.
    const slots = file.files.reduce((n, { name }) =>
      n + 1 + (name.split('.')[0].length > 8 ? Math.ceil(name.length / 13) : 0), 2);
    const clusters = Math.ceil(slots / 16);
    const start = store(Buffer.alloc(clusters * 512));
    const sub = { offset: data + (start - 2) * 512 };
    sub.end = sub.offset + clusters * 512;
    entry(sub, '.', start, 0, 0x10);
    entry(sub, '..', parent, 0, 0x10);
    for (const child of file.files) add(sub, child, start);
    entry(dir, file.name, start, 0, 0x10);
  }
  const root = { offset: rootStart, end: data };
  if (menu) entry(root, 'EASYSD.PRG', store(menu), menu.length, 0x22); // hidden
  for (let i = files.length - 1; i >= 0; i--) add(root, files[i], 0);
  disk.set(fat, 512 + fat.length);
  return disk;
}

// SPI mode, SDHC block addressing. No host files are ever written.
export class Card {
  constructor(disk) {
    this.disk = disk;
    this.reads = 0;
    this.present = true;
    this.initAttempts = 0;
    this.idle = true;
    // Sectors that answer a read with a data error token, as a worn card does.
    this.failSectors = new Set();
    this.deselect();
  }

  // Pull the card and insert another one. A freshly powered card is idle and
  // rejects data commands until it has been initialized again.
  swap(disk) {
    this.disk = disk;
    this.idle = true;
    this.deselect();
  }

  deselect() {
    this.command = [];
    this.reply = [];
    this.index = 0;
    this.multi = null;
  }

  block(sector) {
    if (sector >= this.disk.length / 512) throw Error('SD sector out of range: ' + sector);
    this.reads++;
    if (this.failSectors.has(sector)) return [0x04];  // data error token: card ECC failed
    return [0xfe, ...this.disk.subarray(sector * 512, (sector + 1) * 512), 0xff, 0xff];
  }

  transfer(byte) {
    if (this.index < this.reply.length) return this.reply[this.index++];
    if (!this.command.length && (byte & 0xc0) !== 0x40) {
      if (this.multi !== null) {
        this.reply = this.block(this.multi++);
        this.index = 0;
      }
      return 0xff;
    }
    this.command.push(byte);
    if (this.command.length < 6) return 0xff;
    const cmd = this.command[0] & 63;
    const arg = Buffer.from(this.command).readUInt32BE(1);
    this.command = [];
    this.index = 0;
    if (cmd === 0) this.initAttempts++;
    if (!this.present) return 0xff;
    // SdFat discards the first fill byte before sampling R1.
    if (this.idle && [9, 17, 18].includes(cmd)) {
      this.reply = [255, 5];  // R1: idle, illegal command
      return 0xff;
    }
    switch (cmd) {
      case 9: {
        // CSD version 2.0, C_SIZE in bytes 7-9: (C_SIZE + 1) * 1024 sectors.
        const csd = Buffer.from([0x40, 0x0e, 0, 0x32, 0x5b, 0x59, 0, 0, 0, 0, 0x7f, 0x80, 0x0a, 0x40, 0, 1]);
        csd.writeUIntBE(this.disk.length / 512 / 1024 - 1, 7, 3);
        this.reply = [255, 0, 0xfe, ...csd, 0xff, 0xff];
        break;
      }
      case 0: this.idle = true; this.reply = [255, 1]; break;
      case 8: this.reply = [255, 1, 0, 0, 1, 0xaa]; break;
      case 55: this.reply = [255, Number(this.idle)]; break;
      case 41: this.idle = false; this.reply = [255, 0]; break;
      case 58: this.reply = [255, 0, 0xc0, 0xff, 0x80, 0]; break;
      case 17:
      case 18:
        this.reply = [255, 0, ...this.block(arg)];
        this.multi = cmd === 18 ? arg + 1 : null;
        break;
      case 12: this.multi = null; this.reply = [255, 0]; break;
      default: throw Error('Unsupported SPI command CMD' + cmd);
    }
    return 0xff;
  }
}
