; The menu's frame and colours for a plugin's own screen, and text on it: shared
; by WavPlayer and SidPlayer. The plugin has HEAD, the reversed heading for row
; 1, and HEAD_LENGTH. Texts are screen codes of the mixed-case set in the ROM:
; the menu's own set at $3800 would be in a tune's way.
; Uses $FB-$FE.

SCREENRAM	= $0400

; The menu's colours.
BLACK		= 0
WHITE		= 1
CYAN		= 3			; what changes, and the keys
DARK		= 11
GREY		= 12

; PRINT text, row, column, colour
PRINT	.macro
	JSR PRINTINLINE
	.word SCREENRAM + (\2) * 40 + \3, \1
	.byte \4
	.endm

; Clear the screen and draw the frame. Call with the display off.
DRAWFRAME
	LDA #DARK
	STA $D020
	LDA #GREY
	STA $D021
	LDA #$17			; the mixed-case character set
	STA $D018
	LDX #0
-	LDA #$20
	STA SCREENRAM,X
	STA SCREENRAM + $100,X
	STA SCREENRAM + $200,X
	STA SCREENRAM + $300,X
	LDA #DARK
	STA $D800,X
	STA $D900,X
	STA $DA00,X
	STA $DB00,X
	INX
	BNE -
	; Both sides, all the way down.
	STX $FB
	LDA #>SCREENRAM
	STA $FC
	LDX #25
-	LDY #0
	JSR SIDE
	LDY #39
	JSR SIDE
	CLC
	LDA $FB
	ADC #40
	STA $FB
	BCC +
	INC $FC
+	DEX
	BNE -
	; The rows with more than the sides.
	LDX #39
-	LDA FRAME_TOP,X
	STA SCREENRAM,X
	LDA FRAME_TOP + 40,X
	STA SCREENRAM + 40,X
	LDA FRAME_BOTTOM + 40,X
	STA SCREENRAM + 24*40,X
	LDA #WHITE
	STA $D800 + 40,X
	CPX #29				; from there on the name tag
	BCC +
	LDA #BLACK
+	STA $D800,X
	DEX
	BPL -
	LDA #WHITE			; the blocks beside the last row
	STA $D800 + 24*40 + 1
	STA $D800 + 24*40 + 38
	LDX #HEAD_LENGTH - 1
-	LDA HEAD,X
	STA SCREENRAM + 40 + 1,X
	DEX
	BPL -
	LDX #<(SCREENRAM + 23*40)
	LDY #>(SCREENRAM + 23*40)

; A line across the frame in the row at X (low), Y (high).
DIVIDER	STX $FB
	STY $FC
	LDY #39
-	LDA FRAME_BOTTOM,Y
	STA ($FB),Y
	DEY
	BPL -
	LDA $FC
	CLC
	ADC #>($D800 - SCREENRAM)
	STA $FC
	LDY #39
	LDA #WHITE
-	STA ($FB),Y
	DEY
	BPL -
	RTS

; A piece of the frame at column Y of the row at ($FB).
SIDE	LDA #$5D
	STA ($FB),Y
	LDA $FC
	PHA
	CLC
	ADC #>($D800 - SCREENRAM)
	STA $FC
	LDA #WHITE
	STA ($FB),Y
	PLA
	STA $FC
	RTS

; The text of a PRINT: its five bytes of parameters follow the JSR.
PRINTINLINE
	PLA
	STA $FB
	PLA
	STA $FC
	LDY #1
	LDA ($FB),Y
	STA $FD
	INY
	LDA ($FB),Y
	STA $FE
	INY
	LDA ($FB),Y
	TAX
	INY
	LDA ($FB),Y
	PHA
	INY
	LDA ($FB),Y
	STA INK
	CLC
	LDA $FB
	ADC #6
	STA PI_BACK + 1
	LDA $FC
	ADC #0
	STA PI_BACK + 2
	PLA
	TAY
	JSR PRINTTEXT
PI_BACK	JMP $FFFF

; Screen-code text at X (low), Y (high) to ($FD), up to its 0, in the colour INK.
PRINTTEXT
	STX $FB
	STY $FC
	LDY #0
-	LDA ($FB),Y
	BEQ +
	STA ($FD),Y
	INY
	BNE -
+	CLC
	LDA $FE
	ADC #>($D800 - SCREENRAM)
	STA $FE
	LDA INK
-	DEY
	BMI +
	STA ($FD),Y
	BPL -				; always
+	RTS

INK		.byte 0

; As the menu has it, from its picture: rows 0, 1, 23 and 24.
FRAME_TOP	.binary "../../build/menu.bin", 2, 80
FRAME_BOTTOM	.binary "../../build/menu.bin", 2 + 23*40, 80
