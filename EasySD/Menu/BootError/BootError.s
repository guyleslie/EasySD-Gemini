; EasySD start-up error screen.
;
; Embedded in the firmware (FlashLib.h) and sent through the ROML loader in
; place of EASYSD.PRG when the menu cannot start: no card, no FAT volume, no
; or the wrong EASYSD.PRG, or an SD read error while sending it. The firmware
; patches ERROR_CODE, SD_ERROR_CODE and SD_ERROR_DATA in flight (build.py
; exports their file offset as BOOT_ERROR_PATCH_OFFSET), so one image serves
; every case. ERROR_CODE values are BOOT_ERR_* in Arduino/EasySD/CartApi.h.
;
; Self-contained: no KERNAL calls, uppercase character set, all text written
; straight to screen RAM. Every line is checked to fit 40 columns at build time.

.enc "screen"

SRC     = $FB		; text pointer
DST     = $FD		; screen pointer
COLOUR  = $02
DIAG    = $0400 + 23 * 40 + 11	; "ERROR xx  SD xx/xx" on row 23

* = $0801
	.word (+), 2015
	.null $9E, "2062"
+	.word 0

	* = $080E
	SEI
	LDA #$7F		; no CIA or VIC interrupts: this screen just waits
	STA $DC0D
	STA $DD0D
	LDA $DC0D
	LDA $DD0D
	LDA #$00
	STA $D01A
	STA $D021		; black background
	LDA #$02
	STA $D020		; red border
	LDA #$1B
	STA $D011
	LDA #$C8
	STA $D016
	LDA #$15		; screen $0400, uppercase character set
	STA $D018

	LDX #$00
	LDA #$20
-	STA $0400,X
	STA $0500,X
	STA $0600,X
	STA $06E8,X
	INX
	BNE -

	LDX #<COMMON_LINES
	LDY #>COMMON_LINES
	JSR PRINT_LINES

	LDA ERROR_CODE
	CMP #MESSAGE_COUNT
	BCC +
	LDA #$00		; out of range: generic message
+	ASL
	TAX
	LDA MESSAGES+1,X
	TAY
	LDA MESSAGES,X
	TAX
	JSR PRINT_LINES

	LDX #DIAG_CODE - DIAG
	LDA ERROR_CODE
	JSR PUT_HEX
	LDX #DIAG_SD - DIAG
	LDA SD_ERROR_CODE
	JSR PUT_HEX
	INX			; skip "/"
	LDA SD_ERROR_DATA
	JSR PUT_HEX

	; SEL and the C64 reset button are handled by the cartridge.
LOOP
	JMP LOOP

; Print a list of LINE records (X/Y = list, row $FF ends it).
PRINT_LINES
	STX SRC
	STY SRC+1
_line
	LDY #$00
	LDA (SRC),Y		; row
	BMI _done
	TAX
	LDA #$00
	STA DST
	LDA #$04
	STA DST+1
_row
	DEX
	BMI _col
	LDA DST
	CLC
	ADC #40
	STA DST
	BCC _row
	INC DST+1
	BNE _row
_col
	INY
	LDA (SRC),Y		; column
	CLC
	ADC DST
	STA DST
	BCC +
	INC DST+1
+	INY
	LDA (SRC),Y		; colour
	STA COLOUR
	LDA SRC			; text starts after the three header bytes
	CLC
	ADC #3
	STA SRC
	BCC +
	INC SRC+1
+	LDY #$00
_text
	LDA (SRC),Y
	BEQ _next
	STA (DST),Y
	LDA DST+1		; colour RAM is screen RAM + $D400
	PHA
	CLC
	ADC #$D4
	STA DST+1
	LDA COLOUR
	STA (DST),Y
	PLA
	STA DST+1
	INY
	BNE _text
_next
	INY			; past the terminator
	TYA
	CLC
	ADC SRC
	STA SRC
	BCC _line
	INC SRC+1
	BNE _line
_done
	RTS

; A as two hex digits at DIAG+X; X ends past them.
PUT_HEX
	PHA
	LSR
	LSR
	LSR
	LSR
	JSR _digit
	PLA
	AND #$0F
_digit
	CMP #10
	BCC +
	SBC #9			; carry set: 10..15 -> screen codes A..F ($01-$06)
	BNE _put
+	ORA #$30
_put
	STA DIAG,X
	INX
	RTS

; One centred text line: row, colour, text. Fails the build past 40 columns.
LINE	.macro
	.cerror len(\3) > 40, "error screen line longer than 40 columns: ", \3
	.byte \1, (40 - len(\3)) / 2, \2
	.text \3
	.byte 0
	.endm

WHITE  = $01
CYAN   = $03
YELLOW = $07
LGREY  = $0F
MGREY  = $0C

COMMON_LINES
	#LINE 3, WHITE, "EASYSD CANNOT START"
	#LINE 18, CYAN, "SEL: TRY AGAIN     HOLD SEL: BASIC"
	#LINE 23, MGREY, "ERROR 00  SD 00/00"
	.byte $FF
DIAG_CODE = DIAG + 6
DIAG_SD   = DIAG + 13
	.cerror (40 - len("ERROR 00  SD 00/00")) / 2 != DIAG - ($0400 + 23 * 40), "DIAG column out of step"

MESSAGES
	.word MSG_UNKNOWN, MSG_NO_CARD, MSG_NOT_FAT, MSG_NO_MENU, MSG_BAD_MENU, MSG_READ
MESSAGE_COUNT = (* - MESSAGES) / 2

MSG_UNKNOWN
	#LINE 9, YELLOW, "UNKNOWN START-UP ERROR"
	.byte $FF
MSG_NO_CARD
	#LINE 9, YELLOW, "NO SD CARD FOUND"
	#LINE 12, LGREY, "INSERT A FAT32 OR FAT16 SD CARD"
	.byte $FF
MSG_NOT_FAT
	#LINE 9, YELLOW, "SD CARD IS NOT FAT32 OR FAT16"
	#LINE 12, LGREY, "REFORMAT IT (EXFAT DOES NOT WORK)"
	.byte $FF
MSG_NO_MENU
	#LINE 9, YELLOW, "EASYSD.PRG NOT FOUND"
	#LINE 12, LGREY, "COPY EASYSD.PRG AND PLUGINS TO THE CARD"
	.byte $FF
MSG_BAD_MENU
	#LINE 9, YELLOW, "EASYSD.PRG IS DAMAGED OR WRONG VERSION"
	#LINE 12, LGREY, "COPY IT FROM THE FIRMWARE'S RELEASE"
	.byte $FF
MSG_READ
	#LINE 9, YELLOW, "SD CARD READ ERROR"
	#LINE 12, LGREY, "CHECK THE CARD AND ITS CONTACTS"
	.byte $FF

; Patched by the firmware in flight; keep the three bytes together.
ERROR_CODE
	.byte 0
SD_ERROR_CODE
	.byte 0
SD_ERROR_DATA
	.byte 0
