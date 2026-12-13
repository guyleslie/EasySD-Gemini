#ifndef _EASYSDLOG_H
#define _EASYSDLOG_H

/**
 * @file EasySDLog.h
 * @brief Logging for EasySD Arduino firmware
 *
 * Two levels: LOGI (state transitions) and LOGE (errors). The V forms carry
 * up to two values in the same line.
 * Zero overhead in release builds (compile-time gating via EASYSD_DEBUG_SERIAL).
 * Message strings live in PROGMEM - no RAM cost.
 *
 * USAGE:
 *   LOG_BEGIN(57600);                         // in setup()
 *   LOGI(SD, "Card OK");                      // [INFO][SD] Card OK
 *   LOGE(DIR, "chdir failed");                // [ERR ][DIR] chdir failed
 *   LOGIV(DIR, "RD pg=%u cnt=%u", pg, cnt);   // [INFO][DIR] RD pg=1 cnt=40
 *   LOGEV(DIR, "chdir fail %s", name);        // [ERR ][DIR] chdir fail GAMES
 *   LOGIV(SYS, "menu %l B", LOG_U32(size));   // 32-bit value: takes both slots
 *   LOG_TRACE(TRACE_MENU_START);              // pulse group on D0 (analyzer)
 *
 * V-form conversions, consumed left to right from the two value slots:
 *   %u unsigned 16-bit   %d signed 16-bit   %x hex   %s RAM string
 *   %l unsigned 32-bit built by LOG_U32() (uses both slots)
 * Every value is passed as uint16_t, so a 32-bit value without LOG_U32() is
 * truncated and a %s with a non-pointer prints garbage. There is no type check.
 *
 * CATEGORIES: SYS, SD, DIR, FILE, PROTO, PRG, ERR
 * Override LOG_ENABLE_* before including this header to select categories.
 *
 * FLASH BUDGET NOTES (ATmega328P, 32 KB):
 *   - The "[LEVEL][CAT] " tag is emitted from one shared PROGMEM table
 *     (easysdLogLineV) instead of being baked into every message literal, where
 *     it would cost 12 flash bytes per call site.
 *   - A V call passes all its values in registers (tag, format, two 16-bit
 *     slots), so a value costs a few instructions at the call site and one
 *     formatter is shared by every line.
 *   - Output goes through a polled TX-only UART writer, not HardwareSerial.
 *     The silent release build does not link HardwareSerial at all, so using it
 *     here charges the debug build for the full Print vtable, both USART ISRs,
 *     the ring buffers and the Serial object (~600 B flash, ~65 B RAM).
 *     Polled TX also cannot perturb the IO2 pulse decoder: no UART interrupt
 *     ever fires.
 *   - Polled TX blocks: one character is 174 us at 57600 baud, so a 40-byte
 *     line costs ~7 ms. Never log inside a noInterrupts() transfer burst.
 */

//==============================================================================
// SHARED PRIMITIVES (any build that logs at all)
//==============================================================================

#if defined(EASYSD_DEBUG_SERIAL) || defined(EASYSD_RELEASE_LOG)

  #include <stdint.h>
  #include <avr/pgmspace.h>

  // Category ids - index order must match kCats[] in EasySDLog.cpp.
  #define LOGCAT_SYS   0
  #define LOGCAT_SD    1
  #define LOGCAT_DIR   2
  #define LOGCAT_FILE  3
  #define LOGCAT_PRG   4
  #define LOGCAT_PROTO 5
  #define LOGCAT_ERR   6
  #define LOGLVL_ERR   0x80

  void easysdLogBegin(uint32_t baud);
  void easysdLogPutc(char c);
  void easysdLogPuts(const char* s);
  void easysdLogPuts_P(const char* sP);
  void easysdLogNewline(void);
  void easysdLogFlush(void);
  void easysdLogU32(uint32_t v);
  void easysdLogS32(int32_t v);
  void easysdLogHex(uint32_t v);
  void easysdLogLine(uint8_t tag, const char* msgP);
  void easysdLogLineV(uint8_t tag, const char* fmtP, uint16_t a, uint16_t b);

  // Value printing: one overload set so call sites keep passing plain values.
  static inline void easysdLogVal(const char* s)   { easysdLogPuts(s); }
  static inline void easysdLogVal(char* s)         { easysdLogPuts(s); }
  static inline void easysdLogVal(char c)          { easysdLogPutc(c); }
  static inline void easysdLogVal(bool v)          { easysdLogPutc(v ? 0x31 : 0x30); }
  static inline void easysdLogVal(unsigned char v) { easysdLogU32(v); }
  static inline void easysdLogVal(signed char v)   { easysdLogS32(v); }
  static inline void easysdLogVal(unsigned int v)  { easysdLogU32(v); }
  static inline void easysdLogVal(int v)           { easysdLogS32(v); }
  static inline void easysdLogVal(unsigned long v) { easysdLogU32(v); }
  static inline void easysdLogVal(long v)          { easysdLogS32(v); }

  #define LOG_BEGIN(baud) easysdLogBegin(baud)
  // Bounded drain: waits only until the last byte left the data register.
  #define LOG_FLUSH()     easysdLogFlush()

#else

  #define LOG_BEGIN(baud) ((void)0)
  #define LOG_FLUSH()     ((void)0)

#endif

#if defined(EASYSD_DEBUG_SERIAL) || defined(EASYSD_RELEASE_LOG)

  //============================================================================
  // CATEGORY ENABLE FLAGS
  // Debug: defaults below, overridden per build by Tools/build.py.
  // Release-log: fixed to SYS/SD/DIR/ERR.
  //============================================================================
  #if defined(EASYSD_DEBUG_SERIAL)
    #ifndef LOG_ENABLE_SYS
      #define LOG_ENABLE_SYS    1
    #endif
    #ifndef LOG_ENABLE_SD
      #define LOG_ENABLE_SD     1
    #endif
    #ifndef LOG_ENABLE_DIR
      #define LOG_ENABLE_DIR    1
    #endif
    #ifndef LOG_ENABLE_FILE
      #define LOG_ENABLE_FILE   1
    #endif
    #ifndef LOG_ENABLE_PRG
      #define LOG_ENABLE_PRG    0  // default OFF — saves ~500B flash
    #endif
    #ifndef LOG_ENABLE_PROTO
      #define LOG_ENABLE_PROTO  0  // reserved category, no call sites
    #endif
    #ifndef LOG_ENABLE_LOAD
      #define LOG_ENABLE_LOAD   0  // concise user-facing load activity log
    #endif
    #ifndef LOG_ENABLE_ERR
      #define LOG_ENABLE_ERR    1
    #endif
    #ifndef LOG_ENABLE_NI
      #define LOG_ENABLE_NI     1  // CVD non-interrupted stream diagnostics
    #endif
    #ifndef LOG_ENABLE_TS
      #define LOG_ENABLE_TS     1  // millis() timestamp at the start of each line
    #endif
    #ifndef LOG_ENABLE_TRACE
      #define LOG_ENABLE_TRACE  1  // event pulses on D0 (needs the Nano USB unplugged)
    #endif
  #else
    #undef  LOG_ENABLE_SYS
    #define LOG_ENABLE_SYS    1
    #undef  LOG_ENABLE_SD
    #define LOG_ENABLE_SD     1
    #undef  LOG_ENABLE_DIR
    #define LOG_ENABLE_DIR    1
    #undef  LOG_ENABLE_FILE
    #define LOG_ENABLE_FILE   0
    #undef  LOG_ENABLE_PRG
    #define LOG_ENABLE_PRG    0
    #undef  LOG_ENABLE_PROTO
    #define LOG_ENABLE_PROTO  0
    #undef  LOG_ENABLE_LOAD
    #define LOG_ENABLE_LOAD   0
    #undef  LOG_ENABLE_ERR
    #define LOG_ENABLE_ERR    1
    #undef  LOG_ENABLE_NI
    #define LOG_ENABLE_NI     0
    #undef  LOG_ENABLE_TS
    #define LOG_ENABLE_TS     0
    #undef  LOG_ENABLE_TRACE
    #define LOG_ENABLE_TRACE  0
  #endif

  //============================================================================
  // LOGI / LOGE / LOGIV / LOGEV
  // LOG_ENABLE_<cat> must expand to exactly 0 or 1: it is pasted into
  // LOG_PICK_0 / LOG_PICK_1, which keep or drop the call.
  //============================================================================
  #define LOG_PICK_(on, call)  LOG_PICK2_(on, call)
  #define LOG_PICK2_(on, call) LOG_PICK_##on(call)
  #define LOG_PICK_1(call)     call
  #define LOG_PICK_0(call)     ((void)0)

  // One or two values; a missing second value is 0.
  #define LOG_V2_(a, b, ...)   (uint16_t)(uintptr_t)(a), (uint16_t)(uintptr_t)(b)
  #define LOG_VARGS_(...)      LOG_V2_(__VA_ARGS__, 0, 0)
  #define LOG_U32(v)           (uint16_t)(uint32_t)(v), (uint16_t)((uint32_t)(v) >> 16)

  #define LOGI(cat, msg) \
    LOG_PICK_(LOG_ENABLE_##cat, easysdLogLine(LOGCAT_##cat, PSTR(msg)))
  #define LOGE(cat, msg) \
    LOG_PICK_(LOG_ENABLE_##cat, easysdLogLine(LOGLVL_ERR | LOGCAT_##cat, PSTR(msg)))
  #define LOGIV(cat, fmt, ...) \
    LOG_PICK_(LOG_ENABLE_##cat, easysdLogLineV(LOGCAT_##cat, PSTR(fmt), LOG_VARGS_(__VA_ARGS__)))
  #define LOGEV(cat, fmt, ...) \
    LOG_PICK_(LOG_ENABLE_##cat, easysdLogLineV(LOGLVL_ERR | LOGCAT_##cat, PSTR(fmt), LOG_VARGS_(__VA_ARGS__)))

  //============================================================================
  // TRACE pin (D0 / PD0): pulse-count event markers for the logic analyzer.
  // D0 is the UART RX pin, unused because the logger is TX-only. On the Nano
  // it is also wired to the USB-serial chip TX through 1 k: unplug the Nano
  // USB port while tracing (it must be unplugged for cold-boot work anyway).
  //============================================================================
  #define TRACE_BOOT           1  // setup(): cartridge lines configured
  #define TRACE_MENU_START     2  // TransferMenu() entered
  #define TRACE_MENU_BURST     3  // menu header sent, data burst starts
  #define TRACE_MENU_DONE      4  // menu burst finished, EXROM released
  #define TRACE_SESSION_OPEN   5  // listening for the menu session
  #define TRACE_EXIT_TO_MENU   6  // COMMAND_EXIT_TO_MENU decoded
  #define TRACE_LAUNCH_BURST   7  // PRG/plugin header sent, data burst starts
  #define TRACE_LAUNCH_DONE    8  // launch burst finished
  #define TRACE_C64_RESET      9  // external C64 reset seen on D9

  #if LOG_ENABLE_TRACE
    void easysdTraceBegin(void);
    void easysdTrace(uint8_t pulses);
    #define LOG_TRACE(code) easysdTrace(code)
  #else
    #define LOG_TRACE(code) ((void)0)
  #endif

  //============================================================================
  // Concise load activity log
  //============================================================================
  #if LOG_ENABLE_LOAD
    #define LOG_LOAD_TXT_(msg) easysdLogPuts_P(PSTR(msg))
    #define LOG_LOAD_MENU() do { LOG_LOAD_TXT_("[LOAD] EasySD menu"); easysdLogNewline(); } while(0)
    #define LOG_LOAD_LAUNCH(name, size) do { \
      LOG_LOAD_TXT_("[LOAD] launch "); easysdLogVal(name); \
      LOG_LOAD_TXT_(" size="); easysdLogVal(size); easysdLogNewline(); \
    } while(0)
    #define LOG_LOAD_PATH(path) do { LOG_LOAD_TXT_("[LOAD] path "); easysdLogVal(path); easysdLogNewline(); } while(0)
    #define LOG_LOAD_OPEN(name) do { LOG_LOAD_TXT_("[LOAD] open "); easysdLogVal(name); easysdLogNewline(); } while(0)
    #define LOG_LOAD_OPEN_OK() do { LOG_LOAD_TXT_("[LOAD] open ok"); easysdLogNewline(); } while(0)
    #define LOG_LOAD_OPEN_FAIL() do { LOG_LOAD_TXT_("[ERR ][LOAD] open fail"); easysdLogNewline(); } while(0)
    #define LOG_LOAD_INFO_SIZE(size) do { LOG_LOAD_TXT_("[LOAD] size"); easysdLogVal(size); easysdLogNewline(); } while(0)
    #define LOG_LOAD_CLOSE() do { LOG_LOAD_TXT_("[LOAD] close"); easysdLogNewline(); } while(0)
    #define LOG_LOAD_DONE() do { LOG_LOAD_TXT_("[LOAD] done"); easysdLogNewline(); } while(0)
    #define LOG_LOAD_READ_BEGIN(pages) do { LOG_LOAD_TXT_("[LOAD] read p="); easysdLogVal(pages); easysdLogNewline(); } while(0)
    #define LOG_LOAD_READ_RESULT_(status, pages, bytes, pad) do { \
      LOG_LOAD_TXT_("[LOAD] read " status " p="); easysdLogVal(pages); \
      LOG_LOAD_TXT_(" b="); easysdLogVal(bytes); \
      LOG_LOAD_TXT_(" pad="); easysdLogVal(pad); easysdLogNewline(); \
    } while(0)
    #define LOG_LOAD_READ_OK(pages, bytes, pad) LOG_LOAD_READ_RESULT_("ok", pages, bytes, pad)
    #define LOG_LOAD_READ_EOF(pages, bytes, pad) LOG_LOAD_READ_RESULT_("eof", pages, bytes, pad)
    #define LOG_LOAD_READ_STALL(pages, bytes, pad) LOG_LOAD_READ_RESULT_("stall", pages, bytes, pad)
    #define LOG_LOAD_READ_NO_FILE() do { LOG_LOAD_TXT_("[ERR ][LOAD] read no file"); easysdLogNewline(); } while(0)
    #define LOG_LOAD_INFO_NO_FILE() do { LOG_LOAD_TXT_("[ERR ][LOAD] info no file"); easysdLogNewline(); } while(0)
    #define LOG_LOAD_SD_FAIL() do { LOG_LOAD_TXT_("[ERR ][LOAD] sd fail"); easysdLogNewline(); } while(0)
  #else
    #define LOG_LOAD_MENU() ((void)0)
    #define LOG_LOAD_LAUNCH(name, size) ((void)0)
    #define LOG_LOAD_PATH(path) ((void)0)
    #define LOG_LOAD_OPEN(name) ((void)0)
    #define LOG_LOAD_OPEN_OK() ((void)0)
    #define LOG_LOAD_OPEN_FAIL() ((void)0)
    #define LOG_LOAD_INFO_SIZE(size) ((void)0)
    #define LOG_LOAD_CLOSE() ((void)0)
    #define LOG_LOAD_DONE() ((void)0)
    #define LOG_LOAD_READ_BEGIN(pages) ((void)0)
    #define LOG_LOAD_READ_RESULT_(status, pages, bytes, pad) ((void)0)
    #define LOG_LOAD_READ_OK(pages, bytes, pad) ((void)0)
    #define LOG_LOAD_READ_EOF(pages, bytes, pad) ((void)0)
    #define LOG_LOAD_READ_STALL(pages, bytes, pad) ((void)0)
    #define LOG_LOAD_READ_NO_FILE() ((void)0)
    #define LOG_LOAD_INFO_NO_FILE() ((void)0)
    #define LOG_LOAD_SD_FAIL() ((void)0)
  #endif

  //============================================================================
  // CVD / non-interrupted stream diagnostics
  //============================================================================
  #if LOG_ENABLE_NI
    #define LOG_NI_START() do { easysdLogPuts_P(PSTR("[NI  ] start")); easysdLogNewline(); } while(0)
    #define LOG_NI_BLOCK_SIZE(bytes) do { easysdLogPuts_P(PSTR("[NI  ] block=")); easysdLogVal(bytes); easysdLogNewline(); } while(0)
    #define LOG_NI_FIRST_TIMEOUT() do { easysdLogPuts_P(PSTR("[NI  ] first-byte timeout")); easysdLogNewline(); } while(0)
    #define LOG_NI_EXIT(reason) do { easysdLogPuts_P(PSTR("[NI  ] exit " reason)); easysdLogNewline(); } while(0)
  #else
    #define LOG_NI_START() ((void)0)
    #define LOG_NI_BLOCK_SIZE(bytes) ((void)0)
    #define LOG_NI_FIRST_TIMEOUT() ((void)0)
    #define LOG_NI_EXIT(reason) ((void)0)
  #endif

#else
  //----------------------------------------------------------------------------
  // RELEASE BUILD (silent) — zero overhead
  //----------------------------------------------------------------------------
  #define LOGE(cat, msg)        ((void)0)
  #define LOGI(cat, msg)        ((void)0)
  #define LOGEV(cat, fmt, ...)  ((void)0)
  #define LOGIV(cat, fmt, ...)  ((void)0)
  #define LOG_TRACE(code)       ((void)0)
  #define LOG_LOAD_MENU()       ((void)0)
  #define LOG_LOAD_LAUNCH(name, size) ((void)0)
  #define LOG_LOAD_PATH(path)   ((void)0)
  #define LOG_LOAD_OPEN(name)   ((void)0)
  #define LOG_LOAD_OPEN_OK()    ((void)0)
  #define LOG_LOAD_OPEN_FAIL()  ((void)0)
  #define LOG_LOAD_INFO_SIZE(size) ((void)0)
  #define LOG_LOAD_CLOSE()      ((void)0)
  #define LOG_LOAD_DONE()       ((void)0)
  #define LOG_LOAD_READ_BEGIN(pages) ((void)0)
  #define LOG_LOAD_READ_RESULT_(status, pages, bytes, pad) ((void)0)
  #define LOG_LOAD_READ_OK(pages, bytes, pad) ((void)0)
  #define LOG_LOAD_READ_EOF(pages, bytes, pad) ((void)0)
  #define LOG_LOAD_READ_STALL(pages, bytes, pad) ((void)0)
  #define LOG_LOAD_READ_NO_FILE() ((void)0)
  #define LOG_LOAD_INFO_NO_FILE() ((void)0)
  #define LOG_LOAD_SD_FAIL()    ((void)0)
  #define LOG_NI_START()        ((void)0)
  #define LOG_NI_BLOCK_SIZE(bytes) ((void)0)
  #define LOG_NI_FIRST_TIMEOUT() ((void)0)
  #define LOG_NI_EXIT(reason)   ((void)0)

#endif // EASYSD_DEBUG_SERIAL || EASYSD_RELEASE_LOG

#endif // _EASYSDLOG_H
