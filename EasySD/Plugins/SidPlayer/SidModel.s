; SidModel.s - an ARMSID or ARM2SID set to the model the tune was written for,
; by MATCH in ArmsidSet.s.
;
; The resident part sets the old model again when a key ends the tune; SEL leaves
; the chip as it is.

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
	LDX MA_MODEL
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

MODEL_OLD	.byte 0, 0
