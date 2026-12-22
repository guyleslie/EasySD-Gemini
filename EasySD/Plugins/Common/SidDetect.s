; Which SID is in the machine: shared by WavPlayer and SidPlayer. The plugin
; that includes it has SID_MODEL, SID_ARMSID (a byte each), STR_FOUND_MODEL
; (16 bytes), STR_ARMSID and STR_MODELS (screen codes, see WavPlayer.s).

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
        JSR ARMSID_OPEN
        LDA $D41B
        CMP #$4E                ; "n"
        BNE ARMSID_CLOSE
        LDA $D41C
        CMP #$4F                ; "o"
        BNE ARMSID_CLOSE
        LDA #$80
        STA SID_ARMSID
ARMSID_CLOSE:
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

ARMSID_OPEN:
        JSR ARMSID_WAIT
        LDA #$44                ; "d"
        STA $D41F
        LDA #$49                ; "i"
        STA $D41E
        LDA #$53                ; "s"
        STA $D41D
        JMP ARMSID_WAIT
