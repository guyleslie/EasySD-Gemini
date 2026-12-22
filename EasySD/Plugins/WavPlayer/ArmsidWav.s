; ArmsidWav.s - an ARMSID or ARM2SID set up as Arm2SidTable.s was measured:
; 8580 emulation, Digifix by software, at 0%. Not saved in the chip; ARMSID_BACK
; undoes it when a key or the end of the file ends playback. SEL leaves the
; chip as it is until the next power-up.
;
; Digifix, from the maker's tool (see ArmsidSet.s): "d" ($64) "I" answers "d"
; and $58 if the software sets it, 0 if the chip's pin does; "8" "I" answers "D"
; and 128 + 8 * the setting, -4 to 4 for -100% to 100%. "d" "A" gives it to the
; software, "D" "A" to the pin, $B0 + the setting's low nibble with "A" sets it.
; A chip that answers anything else, an older one, is left alone.

ARMSID_FOR_WAV
	LDA #2				; 8580
	LDX #0
	LDY #$D4
	JSR MATCH
	STA MODEL_OLD
	JSR ARMSID_OPEN
	LDA #$64
	LDX #"I"
	JSR ARM_ASK
	CMP #$64
	BNE AW_CLOSE
	LDY #$44			; what gives it back to the pin
	CPX #0
	BEQ +
	LDY #$64
	CPX #$58
	BNE AW_CLOSE
+	STY DIGIFIX_BY
	LDA #"8"
	LDX #"I"
	JSR ARM_ASK
	AND #$DF			; "D"; the tool's versions differ in the case
	CMP #"D"
	BNE AW_CLOSE
	TXA
	AND #7
	BNE AW_CLOSE
	CPX #128 - 32
	BCC AW_CLOSE
	CPX #128 + 32 + 1
	BCS AW_CLOSE
	TXA
	LSR
	LSR
	LSR
	AND #15
	ORA #$B0
	TAX
	CPX #$B0
	BNE +
	LDA DIGIFIX_BY
	CMP #$64
	BEQ AW_CLOSE			; it is that already
+	STX DIGIFIX_OLD
	LDA #$64
	LDX #$B0
AW_SET	STX ARM_ARG			; who sets it, then the setting
	JSR AW_SEND
	LDA ARM_ARG
	JSR AW_SEND
AW_CLOSE
	JMP ARMSID_CLOSE
AW_SEND	LDX #"A"
	JSR ARM_ASK
	JMP ARMSID_WAIT			; the tool waits 10 ms

; The chip as it was before ARMSID_FOR_WAV; nothing if that changed nothing.
ARMSID_BACK
	LDA DIGIFIX_OLD
	BEQ +
	JSR ARMSID_OPEN
	LDA DIGIFIX_BY
	LDX DIGIFIX_OLD
	JSR AW_SET
+	LDA MODEL_OLD
	BEQ +
	JSR ARMSID_OPEN
	LDA MODEL_OLD
	LDX #"E"
	JSR ARM_ASK
	JSR ARMSID_WAIT
	JMP ARMSID_CLOSE
+	RTS

MODEL_OLD	.byte 0			; "6", "7", "8", or 0: not changed
DIGIFIX_BY	.byte 0			; $64 software, $44 the pin
DIGIFIX_OLD	.byte 0			; $B0 + the setting, or 0: not changed
ARM_ARG		.byte 0
