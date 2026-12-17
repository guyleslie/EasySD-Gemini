; WavPlayer.s — C64 WAV audio plugin for EasySD cartridge
; Plays 8-bit unsigned PCM mono WAV files via CIA1 Timer A IRQ.
;
; Playback modes:
;   0 = SID 8-bit 6581  — sample -> Mahoney's 6581 table -> $D418
;   1 = SID 8-bit 8580  — sample -> Mahoney's 8580 table -> $D418
;                         (MahoneyTables.s); the selector starts on the
;                         detected model's line
;   2 = SID 8-bit ARM2SID — as 1, with a table measured on an ARM2SID in
;                         8580 emulation (Arm2SidTable.s, Tools/sidrec);
;                         the selector starts here on an ARMSID set to 8580
;   3 = SID 4-bit digi  — upper nibble of sample -> $D418 master volume
;   4 = DigiMax 8-bit   — full sample byte -> CIA2 PORT B ($DD01)
; The SID modes run the same IRQ handler: it writes D418_TABLE[sample].
;
; Streaming: Arduino IO2 double-buffer (200+200 bytes), /IO2 trigger at
; MODULATION_ADDRESS ($DF00), data read from ROML at CARTRIDGE_BANK_VALUE ($80AB).
; PAL CIA1 Timer A reload=89 -> 985248/90 = 10947 Hz ~= 11kHz.
;
; Exit: playback ends with the last sample, or on RUN/STOP, SPACE or RETURN
;       (RUN/STOP also in the mode selector): the player closes the file and
;       asks for the menu (PROT_ExitToMenu), which resets the C64 into it.
;       SEL does the same from the firmware side.
;       On file-open error: PROT_ExitToMenu is called directly.

.enc "screen"    ; all .text literals use C64 screen codes

; ---- Plugin-local zero page ----
PLAYTYPE        = $A3           ; zero-based selector row
; $8B-$8E are free for plugins (CartZpMap.inc).
SID_SAVED_A     = $8E           ; private while SID playback owns the IRQ
LEFT            = $8B           ; 3 bytes: samples left, see COUNT_SAMPLES

; ---- Constants ----
PLAYTYPE_SID8_6581 = 0
PLAYTYPE_SID8_8580 = 1
PLAYTYPE_ARM2SID   = 2
PLAYTYPE_SID4      = 3
PLAYTYPE_DIGIMAX   = 4
WAV_HEADER_SIZE   = 44          ; standard PCM WAV header size in bytes

; ---- Macro includes (must come before first use) ----
.include "../../Loader/DebugMacros.s"
.include "../../Loader/APIMacros.s"

; ============================================================
; Plugin entry point at $C000
; ============================================================

        *=$C000

PETGLPLUGINREAD                 ; standard plugin entry label
        JMP MAIN

; ============================================================
; MAIN — open file, select mode, start playback
; ============================================================
MAIN:
        JSR SAVESTATE           ; save VIC / $01 / $DD00 state
        JSR INIT                ; clear screen, disable IRQs
        JSR PROT_StartTalking   ; initialise cartridge communication

        #LOADMEDIAPATH MEDIAPATH_BUF    ; recover path from $FF00 shadow

        DELAYFRAMES 5
        JSR PROT_DisableDisplay

        LDX #<MEDIAPATH_BUF
        LDY #>MEDIAPATH_BUF
        JSR PROT_SetNameZ
        BCS ERROR_OPENING_FILE

        LDX #01
        JSR PROT_OpenFile
        BCC OPENED
        JMP ERROR_OPENING_FILE

OPENED:
        #GETFILEINFO INFOBUF    ; the file size, for the sample count
        BCS LEAVE_TO_MENU
        JSR COUNT_SAMPLES
        BCS LEAVE_TO_MENU       ; no samples after the header
        JSR DETECT_SID          ; display still off, IRQs off: no stolen cycles

OPENINGCONT:
        JSR PROT_EnableDisplay
        DELAYFRAMES 5

        ; Display mode selection menu, returns PLAYTYPE in A
        JSR ShowModeSelector
        STA PLAYTYPE

        ; Clear screen before starting playback
        LDA #$93
        JSR CHROUT

        JMP STREAMFILE

; ---- Error path: file could not be opened ----
ERROR_OPENING_FILE:
        JSR PROT_EnableDisplay
        PRINTSTATUSANDWAIT OPENINGFILEFAILED, 200
        JSR RESTORESTATE        ; restore VIC/$01 before handing control back
        JSR PROT_ExitToMenu
        RTS                     ; never reached

; ============================================================
; STREAMFILE — seek past header, start IO2 stream, launch IRQ
; ============================================================
STREAMFILE:
        ; The VIC can keep fetching badlines until the end of the frame
        ; in which DEN is cleared. Let that frame expire during the seek,
        ; before the first timer IRQ can be delayed by 43 cycles.
        JSR PROT_DisableDisplay
        JSR SeekPastWavHeader

        ; Start Arduino IO2 double-buffer streaming.
        ; A=0 initialDelay, X=0 countStreamedBytes, Y=$80 EOF pad byte
        ; ($80 = mid-scale silence for unsigned 8-bit PCM)
        LDA #$00
        LDX #$00
        LDY #$80
        JSR PROT_Stream

StartPlayback:
        #EXITKEY_INIT EXITKEY_WORK
        JSR SETUPMUSICTRANSFER  ; install IRQ handler, start CIA1, CLI

        ; Playback runs in the CIA1 Timer A IRQ handler. The three-cycle
        ; JMP keeps the SID handler in phase with the 90-cycle timer.
        ; Every 256 samples (23 ms) the
        ; handler points the JMP at KEYCHECK, after the last one at
        ; STOP_PLAYBACK (COUNTSAMPLE). SEL also ends playback, from the firmware.
PLAYING:
        JMP PLAYING

KEYCHECK:
        LDA #<PLAYING           ; wait again first: the handler points the
        STA PLAYING + 1         ; JMP elsewhere only 256 samples from now
        ; Keep the no-key path in phase with the SID IRQ. The foreground
        ; owns A and the status flags only. Leave X and Y to the player.
        NOP
        NOP
        #EXITKEY_POLL EXITKEY_WORK
        BIT LEFT                ; 3 cycles, preserves carry
        BCC PLAYING

STOP_PLAYBACK:
        SEI
        #SETBANK PP_CONFIG_DEFAULT      ; ROML for the protocol replies
        LDA #$7F
        STA CIA_1_BASE + CIA_INT_MASK   ; no more Timer A IRQs
        LDA #$00
        STA CIA_1_BASE + CIA_TIMER_A_CTRL
        STA $D418                       ; SID volume off
        LDA CIA_1_BASE + CIA_INT_MASK   ; drop one already latched
        ; The firmware leaves the stream STREAM_TIMEOUT_MS (100 ms) after the
        ; last strobe and listens again. Wait 200 ms, then open a session.
        LDX #10
        JSR WAITFRAMES
        JSR PROT_StartTalking
        ; fall through

; ============================================================
; LEAVE_TO_MENU — with a session open and no stream running: close the
; file and ask for the menu, which resets the C64 into it.
; ============================================================
LEAVE_TO_MENU:
        JSR PROT_CloseFile
        JSR PROT_ExitToMenu
LEAVE_HALT:
        JMP LEAVE_HALT

.if (KEYCHECK >> 8) != (PLAYING >> 8) || (STOP_PLAYBACK >> 8) != (PLAYING >> 8)
.error "COUNTSAMPLE sets only the low byte of the main loop's JMP"
.endif

; ============================================================
; SeekPastWavHeader — skip the 44-byte PCM WAV header. It sits after the
; main loop: before it, PLAYING, KEYCHECK and STOP_PLAYBACK would cross a
; page (see the check above).
; ============================================================
SeekPastWavHeader:
        LDA #<WAV_HEADER_SIZE
        STA ZP_IRQ_API_SEEK_LO
        LDA #>WAV_HEADER_SIZE
        STA ZP_IRQ_API_SEEK_HI
        LDX #SEEK_DIRECTION_START
        JSR PROT_SeekFile
        RTS

; ============================================================
; COUNT_SAMPLES — LEFT = the samples after the 44-byte header, from the
; file size in INFOBUF, in the form the IRQ counts down (COUNTSAMPLE): the
; low byte is the count's, the other two one more than those of count-1.
; Carry set: no samples. 2^24 samples or more (25 minutes) play 2^24.
; ============================================================
COUNT_SAMPLES:
        LDA INFOBUF + 28
        SEC
        SBC #WAV_HEADER_SIZE
        STA LEFT
        LDA INFOBUF + 29
        SBC #0
        STA LEFT + 1
        LDA INFOBUF + 30
        SBC #0
        STA LEFT + 2
        LDA INFOBUF + 31
        SBC #0
        BCC CS_NONE             ; shorter than the header
        BNE CS_MAX
        LDA LEFT
        ORA LEFT + 1
        ORA LEFT + 2
        BEQ CS_NONE
        LDA LEFT                ; count - 1 ...
        BNE CS_LOW
        LDA LEFT + 1
        BNE CS_MID
        DEC LEFT + 2
CS_MID:
        DEC LEFT + 1
CS_LOW:
        DEC LEFT
        INC LEFT                ; ... + 1 in each byte
        INC LEFT + 1
        INC LEFT + 2
        CLC
        RTS
CS_MAX:
        LDA #0
        STA LEFT
        STA LEFT + 1
        STA LEFT + 2
        CLC
        RTS
CS_NONE:
        SEC
        RTS

; Count one sample (COUNT_SAMPLES). The usual path takes 8 cycles.
; When the low byte runs out, point the main loop at KEYCHECK or, on
; the last sample, STOP_PLAYBACK. Argument 1 keeps the high count in X.
COUNTSAMPLE .macro
        DEC LEFT
        BNE counted
        LDA #<KEYCHECK
        DEC LEFT + 1
        BNE point
        .if \1                  ; SID mode holds LEFT + 2 in X
        DEX
        NOP                     ; 4 cycles, leaves Z from DEX intact
        .else
        DEC LEFT + 2
        .endif
        BNE point
        ; On the last byte, SEI in the foreground can be one instruction
        ; too late. Stop Timer A before RTI so no extra IRQ reads padding.
        LDA #0
        STA CIA_1_BASE + CIA_TIMER_A_CTRL
        LDA #<STOP_PLAYBACK
point   STA PLAYING + 1
counted
        .endm

; ============================================================
; PlayRoutine — CIA1 Timer A ISR, both SID modes
;
; Each call reads one byte from the Arduino IO2 stream and writes
; D418_TABLE[byte] to $D418: Mahoney's value for the detected SID in
; 8-bit mode, the upper nibble (0-15, the master volume) in 4-bit mode.
;
; PAL timing: CIA1 reload=89 -> period=90 cycles -> 10947 Hz ~= 11kHz
; X holds the high count and Y indexes the table. Preserve A for KEYCHECK.
; IRQ entry through RTI costs 66 cycles normally, leaving 8 whole JMPs.
; On a low or middle byte wrap it costs 79 or 85 cycles respectively.
; KEYCHECK's no-key path and the timer start below match both CIA phases.
; ============================================================
.align $10
PlayRoutine:
        STA SID_SAVED_A                 ; 3 cycles each for save and restore

        #SETBANK PP_CONFIG_DEFAULT      ; expose ROML ($8000) + I/O ($D000)

        ; Everything between the /IO2 strobe and the ROML read is time the
        ; Arduino has to put the byte on the page lines. Its INT1 handler can
        ; wait behind the Timer0 (millis) interrupt for ~6.4 us, longer than
        ; the old 6-cycle gap, so leave 15 cycles between strobe and read.
        LDA MODULATION_ADDRESS          ; trigger /IO2 - Arduino sets the page
        BIT LEFT                        ; 3 + 2 + 4 + 2 + 4 cycles to ROML
        NOP
        LDA CIA_1_BASE + CIA_INT_MASK   ; ACK CIA1 Timer A IRQ
        NOP
        LDA CARTRIDGE_BANK_VALUE        ; read byte from ROML bus at $80AB
        TAY                             ; byte -> Y as the table index
        LDA D418_TABLE, Y               ; page-aligned: always 4 cycles
        STA $D418                       ; SID master volume DAC
        #COUNTSAMPLE 1                  ; high count in X

        #SETBANK PP_CONFIG_RAM_ON_ROM   ; restore normal banking

        LDA SID_SAVED_A
        RTI
.if (>PlayRoutine) != (>*)
.error "SID counter branch crosses page"
.endif

; ============================================================
; PlayDigimax — CIA1 Timer A ISR, DigiMax 8-bit mode
;
; Each call reads one byte from the Arduino IO2 stream and
; writes it to CIA2 PORT B ($DD01).  The CIA2 /PC2 handshake
; line auto-pulses LOW on any PORT B write, strobing the
; TLC7226 DAC /WR input.
; NMIDIGI_InitNew selects DAC C (Left): CIA2 PA3=1, PA2=0.
;
; Registers saved: A only  (X, Y not used)
; ============================================================
.align $10
PlayDigimax:
        PHA                             ; save A

        #SETBANK PP_CONFIG_DEFAULT      ; expose ROML + I/O

        LDA MODULATION_ADDRESS          ; trigger /IO2 - Arduino sets the page
        LDA CIA_1_BASE + CIA_INT_MASK   ; ACK CIA1 Timer A IRQ; Arduino time,
        NOP                             ; see PlayRoutine: 10 cycles in all
        LDA CARTRIDGE_BANK_VALUE        ; read byte from ROML bus
        STA CIA_2_BASE + DATA_B         ; $DD01 -> DigiMax DAC, /PC2 auto-latches
        #COUNTSAMPLE 0                  ; high count in LEFT + 2

        #SETBANK PP_CONFIG_RAM_ON_ROM   ; restore banking

        PLA                             ; restore A
        RTI
.if (>PlayDigimax) != (>*)
.error "DigiMax counter branch crosses page"
.endif

; ============================================================
; SETUPMUSICTRANSFER — install chosen IRQ handler, start CIA1
; ============================================================
SETUPMUSICTRANSFER:
        SEI
        #SETBANK PP_CONFIG_RAM_ON_ROM

        LDA PLAYTYPE
        CMP #PLAYTYPE_DIGIMAX
        BEQ SetupDigimax
        CMP #PLAYTYPE_SID4
        BEQ SetupSid4
        JSR SID8_Init           ; Mahoney's voice setup and table
        JMP SetupSidIrq

SetupSid4:
        JSR DIGI_Init           ; prime SID voices for 4-bit digi output
        JSR PREPARESHIFTBIT
SetupSidIrq:
        LDX LEFT + 2            ; keep X across all SID interrupts
        ; $01=$35: the KERNAL ROM is off, so the CPU takes its IRQ vector from
        ; the RAM at $FFFE and never reaches the KERNAL's $0314 dispatch. The
        ; handlers save their own registers and end in RTI for this reason.
        LDA #<PlayRoutine
        STA IRQ6502
        LDA #>PlayRoutine
        STA IRQ6502+1
        JMP SetupInterrupt

SetupDigimax:
        JSR NMIDIGI_InitNew     ; configure CIA2 PORT A/B for DigiMax
        LDA #<PlayDigimax
        STA IRQ6502
        LDA #>PlayDigimax
        STA IRQ6502+1
        ; fall through to SetupInterrupt

SetupInterrupt:
        LDA #$00
        STA CIA_1_BASE + TIMER_A_HI             ; timer high byte = 0
        LDA #89                                 ; PAL: 985248 / 90 = 10947 Hz
        STA CIA_1_BASE + TIMER_A_LO
        LDA #$81                                ; enable Timer A IRQ
        STA CIA_1_BASE + CIA_INT_MASK
        LDA #(CRA_FORCE_LOAD + CRA_START)       ; continuous mode, force load
        STA CIA_1_BASE + CIA_TIMER_A_CTRL
        LDA CIA_1_BASE + CIA_INT_MASK           ; ACK any latched interrupt before CLI
        NOP                                     ; align the first IRQ with JMP PLAYING
        NOP
        CLI                                     ; IRQ playback begins here
        RTS

; ============================================================
; DIGI_Init — prepare SID for 4-bit digi playback
; Sets all three voices to PULSE waveform + TEST bit + max sustain.
; Required before using SID $D418 as a 4-bit DAC.
; ============================================================
DIGI_Init:
        LDA #$FF
        STA $D406               ; voice 1 SR: sustain=F, release=F
        STA $D406 + 7           ; voice 2
        STA $D406 + 14          ; voice 3
        LDA #$49                ; PULSE + TEST + GATE
        STA $D404               ; voice 1 control register
        STA $D404 + 7           ; voice 2
        STA $D404 + 14          ; voice 3
        RTS

; ============================================================
; NMIDIGI_InitNew — configure CIA2 for DigiMax DAC output
; PA3=1, PA2=0 -> TLC7226 A1=1, A0=0 -> DAC C (Left channel).
; Any PORT B write auto-pulses /PC2 LOW -> TLC7226 /WR strobe.
; ============================================================
NMIDIGI_InitNew:
        LDA CIA_2_BASE + DDR_A
        ORA #$0C                ; set PA3 + PA2 as output
        STA CIA_2_BASE + DDR_A
        LDA CIA_2_BASE + DATA_A
        ORA #$08                ; PA3=1 - selects DAC C (Left)
        STA CIA_2_BASE + DATA_A
        LDA #$FF
        STA CIA_2_BASE + DDR_B  ; PORT B all-output (DigiMax data lines)
        RTS

; ============================================================
; INIT — screen clear, interrupt disable
; ============================================================
INIT:
        CLD
        LDA #$93
        JSR CHROUT              ; KERNAL: clear screen
        LDA #$00
        STA $D020               ; black border
        LDA #$0B
        STA $D021               ; dark grey background
        JSR INITPC
        JSR DISABLEINTERRUPTS
        RTS

; INITPC — fill all 1000 color RAM positions with $0F (white)
INITPC:
        LDX #$00
        LDA #$0F
INITPC_LOOP:
        STA $D800, X
        STA $D900, X
        STA $DA00, X
        STA $DB00, X
        INX
        BNE INITPC_LOOP
        RTS

; DISABLEINTERRUPTS — silence all interrupt sources
DISABLEINTERRUPTS:
        LDY #$7F
        STY $DC0D               ; disable all CIA1 IRQs
        STY $DD0D               ; disable all CIA2 IRQs
        LDA $DC0D               ; ACK any pending CIA1 interrupt
        LDA $DD0D               ; ACK any pending CIA2 interrupt
        ASL $D019               ; ACK VIC raster interrupt
        LDA #$00
        STA $D01A               ; disable VIC raster interrupt enable
        RTS

; PREPARESHIFTBIT — D418_TABLE[n] = n >> 4, the 4-bit mode's volume.
PREPARESHIFTBIT:
        LDX #0
PRSB_LOOP:
        TXA
        LSR
        LSR
        LSR
        LSR
        STA D418_TABLE, X
        INX
        BNE PRSB_LOOP
        RTS

; ============================================================
; SID8_Init — Pex 'Mahoney' Tufvesson's 8-bit setup (Musik Run/Stop
; technical details, 2014): every voice held at its pulse level by the
; test bit, with a full envelope; the filter wide open, voices 1 and 2
; through it. Its gain is close to -1 but not quite, so the filter mode
; bits, voice 3 off and the volume in one $D418 byte select more than 16
; levels (88 register values for 8580). D418_TABLE gets the model chosen in
; the mode selector (PLAYTYPE).
; ============================================================
SID8_Init:
        LDA #0
        LDX #$18
S8_CLEAR:
        STA $D400, X            ; a known state, as Mahoney's measurement
        DEX
        BPL S8_CLEAR
        LDA #$0F                ; attack 0, decay 15
        STA $D405
        STA $D405 + 7
        STA $D405 + 14
        LDA #$FF                ; sustain 15, release 15
        STA $D406
        STA $D406 + 7
        STA $D406 + 14
        LDA #$49                ; pulse, test bit, gate
        STA $D404
        STA $D404 + 7
        STA $D404 + 14
        LDA #$FF                ; filter cutoff at its top
        STA $D415
        STA $D416
        LDA #$03                ; voices 1 and 2 through the filter
        STA $D417
        LDX #0
        LDA PLAYTYPE
        CMP #PLAYTYPE_ARM2SID
        BEQ S8_COPYARM2SID
        CMP #PLAYTYPE_SID8_6581
        BNE S8_COPY8580
S8_COPY6581:
        LDA TABLE_6581, X
        STA D418_TABLE, X
        INX
        BNE S8_COPY6581
        RTS
S8_COPY8580:
        LDA TABLE_8580, X
        STA D418_TABLE, X
        INX
        BNE S8_COPY8580
        RTS
S8_COPYARM2SID:
        LDA TABLE_ARM2SID, X
        STA D418_TABLE, X
        INX
        BNE S8_COPYARM2SID
        RTS

; ============================================================
; DETECT_SID — 6581 or 8580, by the Codebase64 "safe method" (SounDemon,
; after a tip from Dag Lem, put together by FTC). Voice 3 at frequency
; $FFFF is held by the test bit, then started as a sawtooth: OSC3 ($D41B)
; read 4 cycles after that write is 3 on a 6581 and 2 on an 8580, whose
; OSC3 lags a cycle (reSID wave.h). An ARMSID answers this very sequence
; with the model it is set to (firmware 2.15 and later); otherwise its OSC3
; runs ~16 cycles late. A badline or an IRQ between the write and the read
; would spoil it: call with the display off and IRQs off. Any other value:
; try again; after three tries the model is unknown. DETECT_ARMSID then
; asks the chip whether it is an ARMSID.
; Out: SID_MODEL = 0 (6581), 1 (8580) or 2 (unknown), SID_ARMSID; the
; name in STR_FOUND_MODEL for the mode selector.
; ============================================================
DETECT_SID:
        LDY #3
DS_AGAIN:
        LDA #$FF                ; test bit: oscillator 3 held at 0
        STA $D412
        STA $D40E               ; frequency $FFFF
        STA $D40F
        LDA #$20                ; sawtooth, test bit and gate off: it starts
        STA $D412
        LDA $D41B               ; 4 cycles after the write
        TAX
        LDA #0
        STA $D412
        STA $D40E
        STA $D40F
        TXA
        EOR #3                  ; 3 (6581) -> 0, 2 (8580) -> 1
        CMP #2
        BCC DS_FOUND
        DEY
        BNE DS_AGAIN
        LDA #2                  ; no answer: unknown
DS_FOUND:
        STA SID_MODEL
        JSR DETECT_ARMSID
        LDX #0                  ; "ARMSID " first on one
        BIT SID_ARMSID
        BPL DS_MODEL
        LDY #0
DS_PREFIX:
        LDA STR_ARMSID, Y
        BEQ DS_MODEL
        STA STR_FOUND_MODEL, X
        INX
        INY
        BNE DS_PREFIX
DS_MODEL:
        LDY SID_MODEL           ; 6581, 8580 or UNKNOWN, with its terminator
        LDA DS_MODEL_AT, Y
        TAY
DS_NAME:
        LDA STR_MODELS, Y
        STA STR_FOUND_MODEL, X
        BEQ DS_DONE
        INX
        INY
        BNE DS_NAME
DS_DONE:
        RTS
DS_MODEL_AT:    .byte 0, 5, 10  ; SID_MODEL -> its name in STR_MODELS

; ============================================================
; DETECT_ARMSID — is the SID an ARMSID or ARM2SID? Their configuration
; interface, as the maker's tester uses it (nobomi.cz asid_t212.c) and
; SIDDetector-II (Checkarmsid): "dis" in PETSCII ($44 $49 $53) written to
; $D41F, $D41E, $D41D opens it and the chip answers "no" ($4E $4F) in
; $D41B/$D41C; $00 written to $D41D closes it. A real SID has no
; registers at $D41D-$D41F, and its ENV3 ($D41C) is 0 after the silence
; below. The waits are SIDDetector-II's, 6.7 ms each. Call with IRQs off.
; Out: SID_ARMSID = $80 on an ARMSID or ARM2SID, otherwise 0.
; ============================================================
DETECT_ARMSID:
        LDA #0
        STA SID_ARMSID
        LDX #$18
DA_CLEAR:
        STA $D400, X            ; silence, voice 3's envelope released
        DEX
        BPL DA_CLEAR
        STA $D41D
        STA $D41E
        STA $D41F
        JSR ARMSID_WAIT
        LDA #$44                ; "d"
        STA $D41F
        LDA #$49                ; "i"
        STA $D41E
        LDA #$53                ; "s"
        STA $D41D
        JSR ARMSID_WAIT
        LDA $D41B
        CMP #$4E                ; "n"
        BNE DA_CLOSE
        LDA $D41C
        CMP #$4F                ; "o"
        BNE DA_CLOSE
        LDA #$80
        STA SID_ARMSID
DA_CLOSE:
        LDA #0                  ; the tester closes it with three writes
        STA $D41D
        STA $D41D
        STA $D41D
        STA $D41E
        STA $D41F
ARMSID_WAIT:
        LDY #2                  ; 2 x 256 x 13 cycles
        LDX #0
AW_LOOP:
        NOP
        NOP
        NOP
        NOP
        DEX
        BNE AW_LOOP
        DEY
        BNE AW_LOOP
        RTS

; ============================================================
; State save / restore — called at plugin entry and error exit
; ============================================================
FORCEIO:
        LDA $01
        ORA #$04                ; ensure I/O ($D000-$DFFF) is visible
        STA $01
        RTS

SAVESTATE:
        LDA $01
        STA SAVED_01
        LDA $DD00
        STA SAVED_DD00
        LDA $D011
        STA SAVED_D011
        LDA $D016
        STA SAVED_D016
        LDA $D018
        STA SAVED_D018
        LDA $D020
        STA SAVED_D020
        LDA $D021
        STA SAVED_D021
        LDA $D022
        STA SAVED_D022
        LDA $D023
        STA SAVED_D023
        RTS

RESTORESTATE:
        JSR FORCEIO
        LDA SAVED_01
        STA $01
        LDA SAVED_DD00
        STA $DD00
        LDA SAVED_D018
        STA $D018
        LDA SAVED_D016
        STA $D016
        LDA SAVED_D011
        STA $D011
        LDA SAVED_D020
        STA $D020
        LDA SAVED_D021
        STA $D021
        LDA SAVED_D022
        STA $D022
        LDA SAVED_D023
        STA $D023
        RTS

SAVED_01:   .byte 0
SAVED_DD00: .byte 0
SAVED_D011: .byte 0
SAVED_D016: .byte 0
SAVED_D018: .byte 0
SAVED_D020: .byte 0
SAVED_D021: .byte 0
SAVED_D022: .byte 0
SAVED_D023: .byte 0

; ============================================================
; ShowModeSelector — playback mode selection menu
; Returns the selected PLAYTYPE in A (the item's number). The cursor starts
; on the 8-bit line of the detected SID, the 6581 one if none answered;
; on an ARMSID set to 8580 the ARM2SID line, on one set otherwise SID 4-BIT.
; The other lines stay there for a SID the detection misjudges.
; Key handling: DOWN ($11) / UP ($91) move, wrapping, RETURN ($0D)
; confirms, RUN/STOP ($03) goes back to the menu.
; Uses polled SCNKEY+GETIN - CIA IRQs are disabled during menu.
; ============================================================
MENU_ITEMS      = 5
MENU_CURSOR:    .byte 0         ; the item under the cursor, a PLAYTYPE
MS_INVERT:      .byte 0         ; $80 while printing the selected item

STR_TITLE:      .text "WAV PLAYER - SELECT MODE"
                .byte 0
STR_SID4:       .text "SID 4-BIT"
                .byte 0
STR_DIGIMAX:    .text "DIGIMAX"
                .byte 0
STR_FOUND:      .text "DETECTED SID: "
STR_FOUND_MODEL: .fill 16, 0    ; DETECT_SID writes the name here
STR_MODELS:     .text "6581"
                .byte 0
                .text "8580"
                .byte 0
                .text "UNKNOWN"
                .byte 0
STR_ARMSID:     .text "ARMSID "
                .byte 0

; One entry per PLAYTYPE: the text, and where it goes on the screen.
MS_TEXT_LO:     .byte <STR_SID8_6581, <STR_SID8_8580, <STR_ARM2SID, <STR_SID4, <STR_DIGIMAX
MS_TEXT_HI:     .byte >STR_SID8_6581, >STR_SID8_8580, >STR_ARM2SID, >STR_SID4, >STR_DIGIMAX
MS_ROW_LO:      .byte <($0400 + 3*40 + 4), <($0400 + 5*40 + 4), <($0400 + 7*40 + 4), <($0400 + 9*40 + 4), <($0400 + 11*40 + 4)
MS_ROW_HI:      .byte >($0400 + 3*40 + 4), >($0400 + 5*40 + 4), >($0400 + 7*40 + 4), >($0400 + 9*40 + 4), >($0400 + 11*40 + 4)

ShowModeSelector:
        LDA #$00
        STA $D020
        STA $D021
        LDA #$93
        JSR CHROUT

        LDA SID_MODEL           ; 0 or 1: that model's 8-bit line
        BIT SID_ARMSID
        BPL MSSEL_SID
        CMP #1                  ; an ARMSID set to 8580: the measured table
        BNE MSSEL_ARMSID_OTHER
        LDA #PLAYTYPE_ARM2SID
        BNE MSSEL_START
MSSEL_ARMSID_OTHER:
        LDA #PLAYTYPE_SID4      ; no table measured for its other settings
        BNE MSSEL_START
MSSEL_SID:
        CMP #2
        BCC MSSEL_START
        LDA #PLAYTYPE_SID8_6581
MSSEL_START:
        STA MENU_CURSOR
        LDA #0
        STA MS_INVERT

        LDA #<STR_FOUND
        STA $FB
        LDA #>STR_FOUND
        STA $FC
        LDA #<($0400 + 14*40 + 4)
        STA $FD
        LDA #>($0400 + 14*40 + 4)
        STA $FE
        JSR PrintStringAt

        LDA #<STR_TITLE
        STA $FB
        LDA #>STR_TITLE
        STA $FC
        LDA #<($0400 + 1*40 + 4)
        STA $FD
        LDA #>($0400 + 1*40 + 4)
        STA $FE
        JSR PrintStringAt

MSSEL_LOOP:
        JSR MS_Render
        JSR SCNKEY
        JSR GETIN
        BEQ MSSEL_LOOP

        CMP #$11                ; cursor DOWN
        BEQ MSSEL_DOWN
        CMP #$91                ; cursor UP
        BEQ MSSEL_UP
        CMP #$0D                ; RETURN - confirm
        BEQ MSSEL_SELECT
        CMP #$03                ; RUN/STOP - back to the menu
        BEQ MSSEL_LEAVE
        JMP MSSEL_LOOP

MSSEL_LEAVE:
        JMP LEAVE_TO_MENU

MSSEL_DOWN:
        LDX MENU_CURSOR
        INX
        CPX #MENU_ITEMS
        BCC MSSEL_MOVED
        LDX #0
        BEQ MSSEL_MOVED
MSSEL_UP:
        LDX MENU_CURSOR
        DEX
        BPL MSSEL_MOVED
        LDX #MENU_ITEMS - 1
MSSEL_MOVED:
        STX MENU_CURSOR
        JMP MSSEL_LOOP

MSSEL_SELECT:
        LDA MENU_CURSOR
        RTS

MS_Render:
        LDX #MENU_ITEMS - 1
MSR_ITEM:
        LDA MS_TEXT_LO, X
        STA $FB
        LDA MS_TEXT_HI, X
        STA $FC
        LDA MS_ROW_LO, X
        STA $FD
        LDA MS_ROW_HI, X
        STA $FE
        LDA #0
        CPX MENU_CURSOR
        BNE MSR_PLAIN
        LDA #$80                ; reverse: the selected item
MSR_PLAIN:
        STA MS_INVERT
        JSR PrintStringAt
        DEX
        BPL MSR_ITEM
        LDA #0
        STA MS_INVERT
        RTS

; Print the zero-terminated screen-code text at ($FB) to ($FD), each
; character ORed with MS_INVERT. Uses A and Y.
PrintStringAt:
        LDY #0
PSA_LOOP:
        LDA ($FB), Y
        BEQ PSA_DONE
        ORA MS_INVERT
        STA ($FD), Y
        INY
        JMP PSA_LOOP
PSA_DONE:
        RTS

; ============================================================
; WAITFRAMES — wait X raster frames (used by DELAYFRAMES macro in DEBUG builds)
; ============================================================
WAITFRAMES:
WFLOOP:
        LDY #$90
WFRASTER:
        CPY $D012
        BNE WFRASTER
        LDY #50
WFDELAY:
        DEY
        BNE WFDELAY
        DEX
        BNE WFLOOP
        RTS

; ============================================================
; Data
; ============================================================
OPENINGFILEFAILED:  .text "OPENING WAV FILE FAILED"
                    .byte 0

MEDIAPATH_BUF:  .fill 256, 0
EXITKEY_WORK:   .fill 3, 0

SID_MODEL:      .byte 2         ; DETECT_SID: 0 = 6581, 1 = 8580, 2 = unknown
SID_ARMSID:     .byte 0         ; DETECT_ARMSID: $80 on an ARMSID or ARM2SID

.include "MahoneyTables.s"

.align $100
D418_TABLE: .fill 256, 0        ; the SID modes' sample -> $D418 table
INFOBUF = D418_TABLE            ; PROT_GetInfoForFile takes a whole page; size at +28

.include "Arm2SidTable.s"
.if * - TABLE_ARM2SID != 256
.error "ARM2SID requires a full 256-byte table"
.endif

STR_SID8_6581:  .text "SID 8-BIT 6581"
                .byte 0
STR_SID8_8580:  .text "SID 8-BIT 8580"
                .byte 0
STR_ARM2SID:    .text "SID 8-BIT ARM2SID"
                .byte 0

.include "../../Loader/CartLibStream.s"

WAV_CODE_END:
.if WAV_CODE_END > $D000
.error "WAVPLUGIN.PRG runs into the I/O area"
.endif
