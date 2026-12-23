; SecondSid.s - the second SID of a tune written for two.
;
; Such a tune writes to its second SID at a fixed address, which the header
; gives. SECOND_SID looks whether an independent SID answers there: an ARM2SID
; says itself which of its channels it is, any other SID is tried out. If none
; does and the machine has an ARM2SID, that chip is told to put its other
; channel at the address. Whether it can depends on the wires it was fitted
; with (A5 for $D420, A8 for $D500, IO for $DE00).
;
; The ARM2SID's commands are those of the maker's configuration tool
; (github.com/nobomi/Arduino-ARMSID-configurator, sidapi.h and
; ARMSID_test.ino): two characters to $D41F and $D41E, the answer in $D41B
; and $D41C. The new map is saved to the chip's RAM only, so the owner's own
; settings are back after the next power-up.

; Out: SECOND = the middle digits of the second SID's address, 0 = none.
; SECOND_FOUND = 1: it answers. SPARE = 1: the tune has none, but the ARM2SID's
; other channel is at $D420, the usual place. Carry set: the ARM2SID was set up
; anew, which took so long that the stream is over; start it again.
SECOND_SID
	LDA #0
	STA SECOND
	STA SECOND_FOUND
	LDA HEADER + 5
	CMP #3
	BCC SS_SPARE
	LDA HEADER + $7A
	JSR SIDADDRESS
	STA SECOND
	BEQ SS_SPARE
	CMP #$F0			; $DFxx is the cartridge's own I/O
	BCS SS_DONE
	JSR SS_ADDRESS
	JSR OTHER_CHANNEL
	BCS +
	JSR SECOND_TEST
+	ROL SECOND_FOUND
	BNE SS_DONE
	BIT SID_ARMSID
	BPL SS_DONE
	LDA REMAPPED			; once is enough
	BNE SS_DONE
	INC REMAPPED
	JMP ARM2_MAP
SS_SPARE
	LDA AT_D420
	BEQ SS_DONE
	INC SPARE
	LDA #$42
	STA SECOND
SS_DONE	CLC
	RTS

; SECOND_AT from the middle digits A.
SS_ADDRESS
	PHA
	ASL
	ASL
	ASL
	ASL
	STA SECOND_AT
	PLA
	LSR
	LSR
	LSR
	LSR
	ORA #$D0
	STA SECOND_AT + 1
	RTS

; Which channel is at $D400, and whether the other one is at $D420, the usual
; place. An answer takes 27 ms: asked before the stream starts, as there is
; little time once it runs. Out: AT_D400 = "L", "R" or 0, AT_D420 = 1 or 0.
ASK_CHANNELS
	LDA #0
	STA AT_D400
	STA AT_D420
	BIT SID_ARMSID
	BPL SS_DONE
	LDX #0
	LDY #$D4
	JSR CHANNEL
	STA AT_D400
	LDA #$42
	JSR SS_ADDRESS
	JSR OC_ASK
	ROL AT_D420
	RTS

; Carry set: an ARM2SID answers at $D400 with one channel and at SECOND_AT with
; the other. The maker's tool tells them apart like this (test_lr).
OTHER_CHANNEL
	LDA SECOND
	CMP #$42
	BNE OC_ASK
	LDA AT_D420
	LSR
	RTS
OC_ASK	LDA AT_D400
	BEQ OC_NO
	LDX SECOND_AT
	LDY SECOND_AT + 1
	JSR CHANNEL
	BEQ OC_NO
	CMP AT_D400
	BEQ OC_NO			; the same one seen twice
	SEC
	RTS
OC_NO	CLC
	RTS

; Out: A = "L" or "R", the channel of the ARM2SID at X (low), Y (high), and
; Z clear; 0 and Z set if none answers there.
CHANNEL	STX $FB
	STY $FC
	LDA #0
	STA CHANNEL_IS
	JSR MA_OPEN
	BNE CH_CLOSE
	LDA #"I"
	TAX
	JSR MA_ASK
	CMP #2				; an ARMSID says something else
	BNE CH_CLOSE
	INY				; $1C
	LDA ($FB),Y
	CMP #"L"
	BEQ +
	CMP #"R"
	BNE CH_CLOSE
+	STA CHANNEL_IS
CH_CLOSE
	LDA #0
	JSR MA_SWITCH
	LDA CHANNEL_IS
	RTS

; A as the header has it, 0 if it is no address a SID can have: even,
; $42-$7E or $E0-$FE.
SIDADDRESS
	CMP #$42
	BCC SA_NONE
	CMP #$80
	BCC +
	CMP #$E0
	BCS +
SA_NONE	LDA #0
	RTS
+	LSR
	BCS SA_NONE
	ASL
	RTS

; Carry set: a SID answers at SECOND_AT, and it is not the one at $D400. Its
; voice 3 is started, then the first SID's is stopped: on one SID seen twice
; that is the same voice. OSC3 must run, and then stay at 0 once it is stopped,
; which an address without a SID does not do. Volume 0, interrupts off.
SECOND_TEST
	LDA SECOND_AT
	STA $FB
	LDA SECOND_AT + 1
	STA $FC
	LDA #$FF			; frequency
	LDX #$28			; sawtooth, held by the test bit
	JSR ST_BOTH
	LDA #$20
	STA ($FB),Y
	STX $D412
	JSR ST_READ
	BEQ ST_NO
	LDA #$28
	LDY #$12
	STA ($FB),Y
	JSR ST_READ
	BNE ST_NO
	SEC
	.byte $24			; BIT zp: skip the CLC
ST_NO	CLC
	PHP
	LDA #0
	TAX
	JSR ST_BOTH
	PLP
	RTS

; A to the frequency and X to the control register of voice 3 of both.
; Out: Y = $12
ST_BOTH	LDY #$0E
	STA $D40E
	STA ($FB),Y
	INY
	STA $D40F
	STA ($FB),Y
	TXA
	LDY #$12
	STA $D412
	STA ($FB),Y
	RTS

; Out: Z set if OSC3 was 0 sixteen times. An ARM2SID follows a write late.
ST_READ	JSR ARMSID_WAIT
	LDA #0
	STA ST_SEEN
	LDY #$1B
	LDX #16
-	LDA ($FB),Y
	ORA ST_SEEN
	STA ST_SEEN
	DEX
	BNE -
	LDA ST_SEEN
	RTS

; Put the ARM2SID's other channel at SECOND_AT. Carry set: done; clear: it is
; no ARM2SID, or there is nothing to change.
ARM2_MAP
	JSR ARMSID_OPEN
	LDA #"I"
	LDX #"I"
	JSR ARM_ASK
	CMP #2				; an ARMSID says something else
	BNE AM_NO
	LDA #"M"
	LDX #"M"
	JSR ARM_ASK
	AND #7
	STA ARM_MODE
	LDA #"X"
	LDX #"M"
	JSR ARM_ASK
	AND #1
	STA ARM_MONO
	TXA
	AND #1
	STA ARM_SOCKET
	LDA #"L"
	LDX #"M"
	JSR ARM_ASK
	LDY #0
	JSR NIBBLES
	LDA #"H"
	LDX #"M"
	JSR ARM_ASK
	LDY #4
	JSR NIBBLES

	; The slot of the address: $D400, $D420, $D500, $D520, $DE00, $DE20. With
	; two sockets the board decodes it, and slot 4 is the second socket.
	LDX #4
	LDA ARM_SOCKET
	BNE AM_SLOT
	LDA SECOND
	LSR
	AND #1				; A5
	STA DELTA
	LDA SECOND
	CMP #$E0
	BCS AM_IO
	LSR
	LSR
	LSR
	AND #2				; A8
	.byte $2C			; BIT abs: skip the LDA
AM_IO	LDA #4
	ORA DELTA
	TAX
	BEQ AM_NO			; decoded as $D400
AM_SLOT	SEC
	LDA #3				; the channel that is not at $D400
	SBC ARM_SLOTS
	BEQ AM_NO
	CMP #3
	BCS AM_NO
	CMP ARM_SLOTS,X
	BNE AM_SET
	LDA ARM_MODE
	AND #3
	BNE AM_SET
AM_NO	JSR ARMSID_CLOSE
	CLC
	RTS

AM_SET	SEC
	LDA #3
	SBC ARM_SLOTS
	STA ARM_SLOTS,X
	; Everything in the order the maker's tool sends it.
	LDA ARM_MODE
	AND #4				; NTSC stays; two SIDs, no FM
	ORA #"0"
	JSR ARM_SETM
	LDA #"S"
	SEC
	SBC ARM_MONO			; "R" for mono
	JSR ARM_SETM
	LDA ARM_SOCKET
	ASL
	ADC #"C"			; "E" for sockets
	JSR ARM_SETM
	LDX #0
-	STX DELTA
	TXA
	ASL
	ASL
	ASL
	ASL
	ORA ARM_SLOTS,X
	ORA #$80
	JSR ARM_SETM
	LDX DELTA
	INX
	CPX #8
	BNE -
	LDA #$C0			; save to RAM, which puts it to use
	LDX #"E"
	JSR ARM_ASK
	LDA #170			; 1.1 s, the tool waits 1 s
	STA DELTA
-	JSR ARMSID_WAIT
	DEC DELTA
	BNE -
	JSR ARMSID_CLOSE
	SEC
	RTS

; Four slots from A (0, 1) and X (2, 3), low nibble first, to ARM_SLOTS + Y.
NIBBLES	JSR +
	TXA
+	PHA
	AND #15
	STA ARM_SLOTS,Y
	INY
	PLA
	LSR
	LSR
	LSR
	LSR
	STA ARM_SLOTS,Y
	INY
	RTS

; Command A, "M", with the 10 ms the tool waits after it.
ARM_SETM
	LDX #"M"
	JSR ARM_ASK
	JMP ARMSID_WAIT

SECOND		.byte 0
SECOND_FOUND	.byte 0
SECOND_AT	.word 0
REMAPPED	.byte 0
SPARE		.byte 0
CHANNEL_IS	.byte 0
AT_D400		.byte 0
AT_D420		.byte 0
ST_SEEN		.byte 0
ARM_MODE	.byte 0			; 0 = SID, 1 = FM, 2 = both, + 4 = NTSC
ARM_MONO	.byte 0
ARM_SOCKET	.byte 0
ARM_SLOTS	.fill 8, 0		; 0 none, 1 left, 2 right, 3 FM, 4 third SID
