; Sends bytes to the firmware over /IO2: PROT_Send. Needs nothing of the rest
; of the library but the constants, so SidPlayer can carry a copy of its own.

;-----------------------------------------
;Registers In : A (Byte to send)
;Registers Used : X
;-----------------------------------------
PROT_SendBit
	JSR WasteTooMuchTime
	LSR
	BCC +
	LDX #12						; ONE: long pulse (~24µs)
	BNE _continue					; Fake unconditional jump, to make code relocatable.
+
	LDX #6						; ZERO: short pulse (~12µs)
_continue

	LDY MODULATION_ADDRESS 		; an /IO2 pulse
	JSR WasteCertainTime
	LDY MODULATION_ADDRESS

	RTS

WasteCertainTime
-
	DEX
	NOP
	NOP
	NOP
	NOP
	NOP
	NOP
	NOP
	NOP
	NOP
	NOP
	NOP
	NOP
	NOP
	NOP
	NOP
	NOP
	NOP
	NOP
	;
	NOP
	NOP
	NOP
	NOP
	NOP
	NOP
	NOP
	NOP
	NOP
	NOP

	BNE -
	RTS

; The pause between two bits, 7 cycles per count. The firmware polls for the
; bits of the handshake and the first command, so those need the long one.
; Every later byte is decoded by its /IO2 interrupt: PROT_SendFileName turns
; the pause down for the name, which is most of what a launch sends. Neither
; pause may look like a bit (350-1000 us, BIT_GAP_* in CartInterface.cpp).
BIT_PAUSE_LONG	= $FF					; 1.85 ms
BIT_PAUSE_SHORT	= 22					; ~0.2 ms, below 0.35 ms between bytes too
WasteTooMuchTime
BIT_PAUSE = * + 1
	LDY #BIT_PAUSE_LONG
-
	DEY
	NOP
	BNE -
	RTS

;----------- API routines ----------------------

; We will send
; long interval Kernal Accesses for transmitting 1
; short interval Kernal Accesses for transmitting 0
; The idea here is : Receiver will measure the signal on /OE line.
; It will measure how long the signal is kept high between two low states. (L/H/L) __|''|__
; If its in the range say N-Epsilon, N+Epsilon than c64 is transmitting a ZERO
; If its in the range say N*2-Epsilon, N*2+Epsilon than c64 is transmitting a ONE
;-----------------------------------------
; Registers In : A (Byte to send)
; Registers Used : X
;-----------------------------------------
PROT_Send
	STA ZP_IRQ_TMP_SCRATCH
	TXA
	PHA
	TYA
	PHA
	LDA ZP_IRQ_TMP_SCRATCH

	JSR PROT_SendBit
	JSR PROT_SendBit
	JSR PROT_SendBit
	JSR PROT_SendBit
	JSR PROT_SendBit
	JSR PROT_SendBit
	JSR PROT_SendBit
	JSR PROT_SendBit

	PLA
	TAY
	PLA
	TAX

	RTS
