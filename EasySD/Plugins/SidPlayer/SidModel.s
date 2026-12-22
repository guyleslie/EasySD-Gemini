; SidModel.s - an ARMSID or ARM2SID set to the model the tune was written for.
;
; The commands are those of the maker's tool (see SecondSid.s): "F" "I" reads
; the model, "G" "I" says "7" if the chip chose it itself, "6", "7" or "8" with
; "E" sets it. Nothing is saved, and the resident part sets the old model again
; when a key ends the tune; SEL leaves the chip as it is.

; Out: MODEL_OLD, MODEL_OLD + 1 = what to give back to the first and the second
; SID, 0 = nothing. SID_MODEL is the first SID's model now.
MATCH_MODELS
	LDA #0
	STA MODEL_OLD
	STA MODEL_OLD + 1
	BIT SID_ARMSID
	BPL MM_DONE
	LDA FLAGS
	LSR
	LSR
	LSR
	LSR
	PHA
	AND #3
	LDX #0
	LDY #$D4
	JSR MATCH
	STA MODEL_OLD
	BCC +
	; Now the chip is what the tune was written for.
	LDX WANTED
	DEX
	STX SID_MODEL
	LDY DS_MODEL_AT,X
	LDX #0
-	LDA STR_MODELS,Y
	STA STR_FOUND_MODEL + ARMSID_LENGTH,X
	BEQ +
	INY
	INX
	BNE -
+	PLA
	LDX SECOND_FOUND
	BEQ MM_DONE
	LSR
	LSR				; the second SID's bits
	BNE +
	LDA FLAGS			; 0: as the first
	LSR
	LSR
	LSR
	LSR
	AND #3
+	LDX SECOND_AT
	LDY SECOND_AT + 1
	JSR MATCH
	STA MODEL_OLD + 1
MM_DONE	RTS

; Set the ARMSID at X (low), Y (high) to model A, 1 = 6581, 2 = 8580. Any other
; A: leave it. Out: carry set, A = the old setting if it was changed; otherwise
; carry clear, A = 0.
MATCH	STA WANTED
	STX $FB
	STY $FC
	CMP #1
	BEQ +
	CMP #2
	BNE MA_NO
+	LDA #0
	JSR MA_SWITCH
	LDA #"D"
	LDX #"I"
	JSR MA_SEND
	LDA #"S"
	JSR MA_SWITCH
	JSR MA_ANSWER
	CMP #"N"
	BNE MA_CLOSE			; another make
	LDA #"F"
	LDX #"I"
	JSR MA_ASK
	STA DELTA
	LDA WANTED			; 1, 2 -> "6", "8"
	ASL
	ADC #"4"
	CMP DELTA
	BEQ MA_CLOSE			; it is that already
	PHA
	LDA #"G"
	LDX #"I"
	JSR MA_ASK
	CMP #"7"
	BNE +
	STA DELTA
+	PLA
	LDX #"E"
	JSR MA_ASK
	JSR ARMSID_WAIT			; 13 ms, the tool waits 10
	LDA #0
	JSR MA_SWITCH
	LDA DELTA
	SEC
	RTS
MA_CLOSE
	LDA #0
	JSR MA_SWITCH
MA_NO	LDA #0
	CLC
	RTS

; $1D: 0 closes the configuration, "S" after "D", "I" opens it.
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

MODEL_OLD	.byte 0, 0
