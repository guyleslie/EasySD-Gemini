// FAT16 or FAT32 superfloppy. Every cluster is one 512-byte sector.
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
export function makeDisk(menu, files, { fat32 = false, fragmented = false } = {}) {
  const sectors = fat32 ? 69632 : 8192, fatSize = fat32 ? 544 : 32;
  const reserved = fat32 ? 32 : 1, rootSize = 16;
  const disk = Buffer.alloc(sectors * 512);
  disk.set([0xeb, 0x3c, 0x90]);
  disk.write('EASYSD  ', 3);
  disk.writeUInt16LE(512, 11);
  disk[13] = 1;
  disk.writeUInt16LE(reserved, 14);
  disk[16] = 2;
  disk[21] = 0xf8;
  disk.writeUInt16LE(0xaa55, 510);
  if (fat32) {
    disk.writeUInt32LE(sectors, 32);
    disk.writeUInt32LE(fatSize, 36);
    disk.writeUInt32LE(2, 44); // root cluster
    disk.writeUInt16LE(1, 48);
    disk.writeUInt16LE(6, 50);
    disk.write('FAT32   ', 82);
    disk.writeUInt32LE(0x41615252, 512);
    disk.writeUInt32LE(0x61417272, 512 + 484);
    disk.fill(255, 512 + 488, 512 + 496); // free count and next free unknown
    disk.writeUInt16LE(0xaa55, 1022);
    disk.copy(disk, 6 * 512, 0, 1024);
  } else {
    disk.writeUInt16LE(rootSize * 16, 17);
    disk.writeUInt16LE(sectors, 19);
    disk.writeUInt16LE(fatSize, 22);
    disk.write('FAT16   ', 54);
  }
  const fat = disk.subarray(reserved * 512, (reserved + fatSize) * 512);
  const rootStart = reserved * 512 + 2 * fat.length;
  const data = rootStart + (fat32 ? 0 : rootSize * 512);
  const eoc = fat32 ? 0x0fffffff : 0xffff;
  const link = (cluster, value) => fat.writeUIntLE(value, cluster * (fat32 ? 4 : 2), fat32 ? 4 : 2);
  link(0, eoc - 7);
  link(1, eoc);
  let next = 2;
  // Chain clusters for bytes and copy them in; returns the first cluster.
  // An empty file has none: cluster 0, as FAT stores it.
  function store(bytes, stride = 1) {
    if (!bytes.length) return 0;
    const start = next;
    for (let offset = 0; offset < bytes.length; offset += 512) {
      const pos = data + (next - 2) * 512;
      if (pos + 512 > disk.length) throw Error('Invalid fixture size');
      link(next, offset + 512 >= bytes.length ? eoc : next + stride);
      disk.set(bytes.subarray(offset, offset + 512), pos);
      next += stride;
    }
    return start;
  }
  const needsLFN = name => name !== '.' && name !== '..' && !/^[A-Z0-9_-]{1,8}(\.[A-Z0-9_-]{1,3})?$/.test(name);
  let aliasId = 0;
  function entry(dir, name, start, size, attr) {
    const [stem, ext = ''] = name.split('.');
    const long = needsLFN(name);
    const suffix = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1, name.lastIndexOf('.') + 4) : '';
    const alias = long ? 'LONG' + String(++aliasId).padStart(4, '0') + suffix.toUpperCase().padEnd(3)
      : name.startsWith('.') ? name.padEnd(11) : stem.padEnd(8) + ext.padEnd(3);
    const slots = 1 + (long ? Math.ceil(name.length / 13) : 0);
    if (dir.offset + 32 * slots > dir.end) throw Error('Fixture directory overflow');
    if (long) dir.offset = writeLongName(disk, dir.offset, name, alias);
    disk.write(alias, dir.offset);
    disk[dir.offset + 11] = attr;
    disk.writeUInt16LE(start, dir.offset + 26);
    disk.writeUInt32LE(size, dir.offset + 28);
    dir.offset += 32;
  }
  function add(dir, file, parent) {
    if (!file.files) {
      entry(dir, file.name, store(file.bytes, fragmented ? 3 : 1), file.bytes.length, file.hidden ? 0x22 : 0x20);
      return;
    }
    // 16 entries per cluster: ".", "..", then each name with its long-name records.
    const slots = file.files.reduce((n, { name }) =>
      n + 1 + (needsLFN(name) ? Math.ceil(name.length / 13) : 0), 2);
    const clusters = Math.ceil(slots / 16);
    const start = store(Buffer.alloc(clusters * 512));
    const sub = { offset: data + (start - 2) * 512 };
    sub.end = sub.offset + clusters * 512;
    entry(sub, '.', start, 0, 0x10);
    entry(sub, '..', parent, 0, 0x10);
    for (const child of file.files) add(sub, child, start);
    entry(dir, file.name, start, 0, file.hidden ? 0x12 : 0x10);
  }
  if (fat32) store(Buffer.alloc(rootSize * 512));
  const root = { offset: rootStart, end: rootStart + rootSize * 512 };
  if (menu) entry(root, 'EASYSD.PRG', store(menu, fragmented ? 3 : 1), menu.length, 0x22); // hidden
  for (let i = files.length - 1; i >= 0; i--) add(root, files[i], 0);
  disk.set(fat, reserved * 512 + fat.length);
  return disk;
}

// SPI mode, SDHC block addressing. No host files are ever written.
export class Card {
  constructor(disk) {
    this.disk = disk;
    this.reads = 0;
    // Number of SPI fill bytes before a data token. Deterministic per read.
    this.waitBytes = () => 0;
    this.present = true;
    this.initAttempts = 0;
    this.idle = true;
    // Sectors that answer a read with a data error token, as a worn card does.
    this.failSectors = new Set();
    this.silentSectors = new Set();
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
    if (this.silentSectors.has(sector)) return []; // R1 accepted, no data token until deselect
    if (this.failSectors.has(sector)) return [0x04];  // data error token: card ECC failed
    return [...Array(this.waitBytes(this.reads)).fill(0xff), 0xfe, ...this.disk.subarray(sector * 512, (sector + 1) * 512), 0xff, 0xff];
  }

  transfer(byte) {
    if (this.index < this.reply.length) return this.reply[this.index++];
    if (!this.command.length && (byte & 0xc0) !== 0x40) {
      if (this.multi !== null) {
        this.reply = this.block(this.multi++);
        if (!this.reply.length) this.multi = null;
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
        this.multi = cmd === 18 && !this.silentSectors.has(arg) ? arg + 1 : null;
        break;
      case 12: this.multi = null; this.reply = [255, 0]; break;
      default: throw Error('Unsupported SPI command CMD' + cmd);
    }
    return 0xff;
  }
}
