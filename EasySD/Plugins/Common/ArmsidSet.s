; Settings of an ARMSID or ARM2SID that a plugin changes while it plays: shared
; by WavPlayer and SidPlayer, behind SidDetect.s. Nothing here is saved in the
; chip, so its owner's settings are back after a power-up at the latest.
;
; The commands are those of the maker's configuration tool
; (github.com/nobomi/Arduino-ARMSID-configurator, ARMSID_test.ino): two
; characters to $1F and $1E, the answer in $1B and $1C. "F" "I" reads the model,
; "G" "I" says "7" if the chip chose it itself, "6", "7" or "8" with "E" sets it.
; Text here is in the encoding "mixed", whose capitals are ASCII.
.cerror "D" != $44, "the commands need .enc \"mixed\""

; Set the ARMSID at X (low), Y (high) to model A, 1 = 6581, 2 = 8580. Any other
; A: leave it. Out: carry set, A = the old setting if it was changed; otherwise
; carry clear, A = 0.
MATCH	STA MA_MODEL
	STX $FB
	STY $FC
	CMP #1
	BEQ +
	CMP #2
	BNE MA_NO
+	JSR MA_OPEN
	BNE MA_CLOSE			; another make
	LDA #"F"
	LDX #"I"
	JSR MA_ASK
	STA MA_OLD
	CMP #"6"
	BEQ +
	CMP #"8"
	BNE MA_CLOSE			; no answer to rely on: change nothing
+	LDA MA_MODEL			; 1, 2 -> "6", "8"
	ASL				; carry clear
	ADC #"4"
	CMP MA_OLD
	BEQ MA_CLOSE			; it is that already
	PHA
	LDA #"G"
	LDX #"I"
	JSR MA_ASK
	CMP #"7"
	BNE +
	STA MA_OLD
+	PLA
	LDX #"E"
	JSR MA_ASK
	JSR ARMSID_WAIT			; 13 ms, the tool waits 10
	LDA #0
	JSR MA_SWITCH
	LDA MA_OLD
	SEC
	RTS
MA_CLOSE
	LDA #0
	JSR MA_SWITCH
MA_NO	LDA #0
	CLC
	RTS

; Open the configuration of the chip at ($FB): "D", "I", "S" to $1F, $1E, $1D,
; once each as the tool does. Z set: it answers.
MA_OPEN	LDA #0
	JSR MA_SWITCH
	LDA #"D"
	LDX #"I"
	JSR MA_SEND
	LDA #"S"
	DEY				; $1D
	STA ($FB),Y
	JSR ARMSID_WAIT
	JSR MA_ANSWER
	CMP #"N"
	RTS

; A = 0 to $1D closes it.
MA_SWITCH
	LDY #$1D
	STA ($FB),Y
	STA ($FB),Y
	STA ($FB),Y
	JMP ARMSID_WAIT

MA_ASK	JSR MA_SEND
	JSR ARMSID_WAIT
MA_ANSWER
	LDY #$1B
	LDA ($FB),Y
	RTS

MA_SEND	LDY #$1F
	STA ($FB),Y
	TXA
	DEY
	STA ($FB),Y
	RTS

; Command A, X. Out: the answer in A, X.
ARM_ASK	STA $D41F
	STX $D41E
	JSR ARMSID_WAIT
	LDA $D41B
	LDX $D41C
	RTS

MA_MODEL	.byte 0
MA_OLD		.byte 0
