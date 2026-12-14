import {
  CPU, avrInstruction, AVRADC, adcConfig, AVRIOPort, PinState,
  portBConfig, portCConfig, portDConfig, AVRTimer, timer0Config, timer1Config, timer2Config,
  AVRSPI, spiConfig, AVRUSART, usart0Config,
} from 'avr8js';
import { C64 } from './c64.js';

const AVR_HZ = 16_000_000;
const PAL_HZ = 985_248;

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
  constructor(flash, roms, card, trace, dropNmi) {
    const avr = this.avr = new CPU(flash, 2048);
    this.card = card;
    this.trace = trace;
    this.nmi = 0;
    this.io2 = 0;
    // Longest time from an /IO2 edge to the last page-line change after it,
    // in us. run.js resets it before it measures the WAV stream.
    this.pageDelay = 0;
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
    uart.onLineTransmit = line => this.log(line.trim());
    const spi = new AVRSPI(avr, spiConfig, AVR_HZ);
    let selected = false;
    spi.onByte = byte => {
      const received = selected ? card.transfer(byte) : 0xff;
      avr.addClockEvent(() => spi.completeTransfer(received), spi.transferCycles);
    };

    // C64-side pull-ups on /NMI and /RESET, and /IO2 idling high.
    b.setPin(0, true);
    b.setPin(1, true);
    d.setPin(3, true);
    this.portB = b;
    this.external = false;
    let edgeAt = -1, page = -1;
    const c64 = this.c64 = new C64(roms, () => {
      this.io2++;
      edgeAt = avr.cycles;
      d.setPin(3, false);
      avr.addClockEvent(() => d.setPin(3, true), 8);
    });
    const mapPage = () => {
      c64.page = (avr.data[portDConfig.PORT] & avr.data[portDConfig.DDR] & 0xf0)
               | (avr.data[portCConfig.PORT] & avr.data[portCConfig.DDR] & 15);
      if (c64.page !== page) {
        page = c64.page;
        if (edgeAt >= 0) this.pageDelay = Math.max(this.pageDelay, (avr.cycles - edgeAt) / (AVR_HZ / 1e6));
      }
      c64.exrom = d.pinState(2) === PinState.Low;
    };
    c.addListener(mapPage);
    d.addListener(mapPage);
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
      if (this.held && !reset) {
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

  get ms() { return this.avr.cycles / (AVR_HZ / 1000); }

  log(message) {
    if (this.trace) console.log(this.ms.toFixed(3) + ' ms  ' + message);
  }

  // Integer phase accumulator keeps both clock domains in step, even across ISRs.
  run(ms, stop) {
    const { avr, c64 } = this;
    const end = avr.cycles + ms * (AVR_HZ / 1000);
    while (avr.cycles < end) {
      const before = avr.cycles;
      avrInstruction(avr);
      avr.tick();
      this.phase += (avr.cycles - before) * PAL_HZ;
      if (this.phase >= AVR_HZ) {
        this.phase -= AVR_HZ;
        if (!this.held && !this.external) {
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
    this.portB.setPin(1, true);
    this.external = false;
    this.c64.reset();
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
