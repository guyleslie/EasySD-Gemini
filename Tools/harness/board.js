import {
  CPU, avrInstruction, AVRADC, adcConfig, AVRIOPort, PinState,
  portBConfig, portCConfig, portDConfig, AVRTimer, timer0Config, timer1Config, timer2Config,
  AVRSPI, spiConfig, AVRUSART, usart0Config,
} from 'avr8js';
import { C64 } from './c64.js';

export const AVR_HZ = 16_000_000;
export const PAL_HZ = 985_248;
const TICKS_MS = AVR_HZ / 1000;

// On the Nano, enabling I (SEI, RETI or restoring SREG) permits one more
// instruction before a pending IRQ. avr-gcc relies on this for the sequence
// OUT SPH / OUT SREG / OUT SPL. Accepting Timer0 between the last two writes
// pushed its return address into a live frame during debug directory reads.
export function stepAvr(avr) {
  const enabled = avr.interruptsEnabled;
  avrInstruction(avr);
  const defer = !enabled && avr.interruptsEnabled;
  const afterInstruction = avr.cycles;
  if (defer) avr.data[95] &= 0x7f;
  avr.tick(); // peripheral events still run during the deferral
  if (defer) avr.data[95] |= 0x80;
  // avr8js 0.21.1 charges two cycles in avrInterrupt(). On the 328P
  // interrupt entry takes four, before the vector's JMP executes.
  if (avr.cycles !== afterInstruction) avr.cycles += 2;
}

export function flashImage(hex) {
  const flash = Buffer.alloc(32768, 0xff);
  for (const line of hex.trim().split(/\r?\n/)) {
    const record = Buffer.from(line.slice(1), 'hex');
    if (!/^:([\da-f]{2})+$/i.test(line) || record.length !== record[0] + 5 ||
        record.reduce((n, b) => n + b, 0) % 256) throw Error('Invalid Intel HEX record: ' + line);
    if (record[3] === 1) return new Uint16Array(flash.buffer, flash.byteOffset, 16384);
    if (record[3] !== 0) throw Error('Expected flat ATmega328P HEX');
    flash.set(record.subarray(4, -1), record.readUInt16BE(1));
  }
  throw Error('Missing HEX end record');
}

export class Board {
  constructor(flash, roms, card, trace, dropNmi, {
    avrStartMs = 65 + 16384 / TICKS_MS, resetMs = 50, floatingLow = false, earlyIrq = false,
    io2Ns = 1e9 / (2 * PAL_HZ),
  } = {}) {
    const avr = this.avr = new CPU(flash, 2048);
    // Power-on, ISP firmware without a bootloader. The oscillators need
    // not start together. Never run AVR timers during the fuse delay.
    avr.data[0x54] = 1; // MCUSR.PORF
    this.ticks = 0;
    this.avrStart = Math.round(avrStartMs * TICKS_MS);
    this.resetUntil = Math.round(resetMs * TICKS_MS);
    this.exromDriveMs = null;
    this.stream = null;
    this.minSP = avr.SP;
    this.card = card;
    this.trace = trace;
    this.nmi = 0;
    this.io2 = 0;
    this.resets = 0;
    // Called with the C64 cycle of every falling /NMI edge the AVR drives.
    this.onNmi = null;
    // The page lines and the C64 cycle at the last of those edges.
    this.nmiPage = -1;
    this.nmiCycle = 0;
    this.held = false;
    this.phase = 0;
    const b = new AVRIOPort(avr, portBConfig);
    const c = new AVRIOPort(avr, portCConfig);
    const d = new AVRIOPort(avr, portDConfig);
    // All three timers, as the Arduino core starts them: an interrupt enabled
    // without a handler must reach __bad_interrupt here as on the chip.
    new AVRTimer(avr, timer0Config);
    new AVRTimer(avr, timer1Config);
    new AVRTimer(avr, timer2Config);
    this.adc = new AVRADC(avr, adcConfig);
    this.adc.channelValues[6] = 5;
    const uart = new AVRUSART(avr, usart0Config, AVR_HZ);
    this.uart = [];  // the debug firmware's log lines
    uart.onLineTransmit = line => {
      this.uart.push(line.trim());
      this.log(line.trim());
    };
    const spi = new AVRSPI(avr, spiConfig, AVR_HZ);
    let selected = false;
    spi.onByte = byte => {
      const received = selected ? card.transfer(byte) : 0xff;
      avr.addClockEvent(() => spi.completeTransfer(received), spi.transferCycles);
    };

    // C64-side pull-ups on /NMI and /RESET, and /IO2 idling high.
    b.setPin(0, true);
    b.setPin(1, !this.resetUntil);
    d.setPin(3, true);
    this.portB = b;
    this.external = false;
    this.portD = d;
    this.nextD3 = Infinity;
    const pulse = io2Ns * AVR_HZ / 1e9;
    const c64 = this.c64 = new C64(roms, (edge = this.busTime) => {
      this.io2++;
      // PHI2 high is half a PAL cycle. The AVR may already be partway
      // through an instruction at the edge. Keep the original deadline.
      // AVR pin synchronizer samples at a falling clock and transfers to
      // PIN at the next rising clock (0.5..1.5 ticks of propagation).
      this.nextD3 = Math.ceil(edge + 0.5);
      this.io2End = Math.ceil(edge + pulse + 0.5);
      if (this.ticks >= this.nextD3) this.updateD3();
      this.stream?.strobe(c64.cycle, edge, c64.stalls, this.io2End);
    }, earlyIrq);
    // NI playback polls D3 directly. Record the input level seen by the
    // actual SBIC/SBIS instructions, including any SD refill between bursts.
    avr.readHooks[portDConfig.PIN] = addr => {
      const value = avr.data[addr];
      this.stream?.poll(this.ticks, value & 8);
      return value;
    };
    const mapPage = () => {
      c64.page = (avr.data[portDConfig.PORT] & avr.data[portDConfig.DDR] & 0xf0)
               | (avr.data[portCConfig.PORT] & avr.data[portCConfig.DDR] & 15);
      const state = d.pinState(2);
      c64.exrom = state === PinState.Low || (state === PinState.Input && floatingLow);
      if (this.exromDriveMs === null && (state === PinState.High || state === PinState.Low)) {
        this.exromDriveMs = this.ms;
        this.log('D2 output, EXROM=' + (c64.exrom ? 0 : 1));
      }
    };
    mapPage();
    c.addListener(mapPage);
    d.addListener(mapPage);
    // A GPIO listener alone loses repeated bytes, including WAV silence.
    // Both stream loops use one-cycle OUTs. Observe completion of the
    // instruction even when neither nibble changes at the pins.
    for (const [port, name] of [[portDConfig, 'D'], [portCConfig, 'C']]) {
      for (const reg of ['PIN', 'PORT']) {
        const write = avr.writeHooks[port[reg]];
        avr.writeHooks[port[reg]] = (...args) => {
          const result = write(...args);
          this.stream?.write(reg, name, this.ticks + 1);
          return result;
        };
      }
    }
    // Debug firmware TRACE pin (D0): a marker is a group of 1 us pulses, and a
    // group ends when D0 stays low for 20 us. Release firmware never drives D0.
    this.traces = [];
    let traceHigh = false, tracePulses = 0, traceFall = 0;
    d.addListener(() => {
      const high = d.pinState(0) === PinState.High;
      if (high === traceHigh) return;
      traceHigh = high;
      if (high) {
        tracePulses++;
        return;
      }
      const fall = ++traceFall;
      avr.addClockEvent(() => {
        if (fall !== traceFall) return;
        this.traces.push(tracePulses);
        this.log('TRACE ' + tracePulses);
        tracePulses = 0;
      }, 20 * (AVR_HZ / 1_000_000));
    });
    let previousNmi = false;
    b.addListener(() => {
      const csLow = b.pinState(2) === PinState.Low;
      if (selected && !csLow) card.deselect();
      selected = csLow;
      // Shared open-collector signals. Switching to input releases the line.
      if (b.pinState(0) === PinState.High || b.pinState(1) === PinState.High) {
        throw Error('NMI or RESET driven high instead of released');
      }
      const reset = b.pinState(1) === PinState.Low;
      if (this.held && !reset && !this.external && !this.resetUntil) {
        this.resets++;
        c64.reset();
        this.log('RESET released, EXROM=' + (c64.exrom ? 0 : 1));
      }
      this.held = reset;
      const nmi = b.pinState(0) === PinState.Low;
      if (nmi && !previousNmi) {
        this.nmi++;
        this.nmiPage = c64.page;
        this.nmiCycle = c64.cycle;
        if (this.nmi === dropNmi) console.log('[INJECT] Dropped NMI #' + this.nmi);
        if (this.onNmi) this.onNmi(c64.cycle);
      }
      previousNmi = nmi;
      c64.cartNmi = nmi && this.nmi !== dropNmi;
      c64.lines();
    });
  }

  get ms() { return this.ticks / TICKS_MS; }
  get busTime() { return this.ticks - this.phase / PAL_HZ; }

  updateD3() {
    // A whole pulse can fit inside a multi-cycle AVR instruction. INT1
    // still latches its edge even if a subsequent PIND read sees high.
    if (this.nextD3 < this.io2End) this.portD.setPin(3, false);
    if (this.ticks >= this.io2End) {
      this.portD.setPin(3, true);
      this.nextD3 = Infinity;
    } else {
      this.nextD3 = this.io2End;
    }
  }

  log(message) {
    if (this.trace) console.log(this.ms.toFixed(3) + ' ms  ' + message);
  }

  // Integer phase accumulator keeps both clock domains in step, even across ISRs.
  run(ms, stop) {
    const { avr, c64 } = this;
    const end = this.ticks + Math.ceil(ms * TICKS_MS);
    while (this.ticks < end) {
      let delta;
      if (this.ticks < this.avrStart) {
        delta = Math.min(this.avrStart - this.ticks, end - this.ticks,
          Math.ceil((AVR_HZ - this.phase) / PAL_HZ), this.resetUntil ? this.resetUntil - this.ticks : Infinity);
      } else {
        const before = avr.cycles;
        stepAvr(avr);
        // Skip transient half-written stack pointers during frame allocation.
        if (avr.SP < this.minSP && (avr.progMem[avr.pc] & 0xfe0f) !== 0xbe0d &&
            (avr.progMem[avr.pc - 1] & 0xfe0f) !== 0xbe0e) this.minSP = avr.SP;
        delta = avr.cycles - before;
      }
      this.ticks += delta;
      if (this.ticks >= this.nextD3) this.updateD3();
      if (this.resetUntil && this.ticks >= this.resetUntil) {
        this.resetUntil = 0;
        this.portB.setPin(1, !this.external);
        this.log('Power-on RESET released, EXROM=' + (c64.exrom ? 0 : 1));
      }
      this.phase += delta * PAL_HZ;
      if (this.phase >= AVR_HZ) {
        this.phase -= AVR_HZ;
        if (this.held || this.external || this.resetUntil) {
          c64.cycle++; // raster clock continues while the CPU is held
        } else {
          c64.tick();
          if (c64.cpu.crashed) throw Error('6502 JAM');
          if (stop && stop()) return true;
        }
      }
    }
    return false;
  }

  // The C64 reset button: /RESET is pulled low on the shared line, so the
  // AVR sees it on D9 while the C64 is held. Not counted in `resets`.
  externalReset(ms) {
    this.log('External RESET down');
    this.portB.setPin(1, false);
    this.external = true;
    this.run(ms);
    this.portB.setPin(1, !this.resetUntil);
    this.external = false;
    if (!this.held && !this.resetUntil) this.c64.reset();
    this.log('External RESET released, EXROM=' + (this.c64.exrom ? 0 : 1));
  }

  press(ms) {
    this.log('SEL down');
    this.adc.channelValues[6] = 0;
    this.run(ms);
    this.adc.channelValues[6] = 5;
    this.log('SEL up');
  }
}
