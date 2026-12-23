; ArmsidWav.s - an ARMSID or ARM2SID in the 8580 emulation Arm2SidTable.s was
; measured in. One that is set to it already is not touched at all. Not saved in
; the chip; ARMSID_BACK undoes it when a key or the end of the file ends
; playback. SEL leaves the chip as it is until the next power-up.
;
; Digifix is the owner's business: the table fits 0% by software. Setting it
; from here (2026-12-22) went with noise on a real ARM2SID.

ARMSID_FOR_WAV
	LDA SID_MODEL
	CMP #1				; 8580
	BEQ +
	LDA #2
	LDX #0
	LDY #$D4
	JSR MATCH
	STA MODEL_OLD
+	RTS

; The model the chip had before ARMSID_FOR_WAV; nothing if that changed nothing.
ARMSID_BACK
	LDA MODEL_OLD
	BEQ +
	JSR ARMSID_OPEN
	LDA MODEL_OLD
	LDX #"E"
	JSR ARM_ASK
	JSR ARMSID_WAIT
	JMP ARMSID_CLOSE
+	RTS

MODEL_OLD	.byte 0			; "6", "7", "8", or 0: not changed
