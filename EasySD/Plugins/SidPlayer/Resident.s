; Resident.s - the part of SidPlayer that stays while a tune plays.
;
; SidPlayer.s assembles this file twice, at $1000 and at $1100: the bytes that
; differ are address high bytes, and that is all it takes to move the code to
; any page. The plugin writes the tune's data into the bytes marked "set by
; the plugin" and starts it at START, with the video stream running, the first
; chunk of the file in HEADER and interrupts off.
;
; It uses zero page only while it loads and when it leaves, never while the
; tune plays: the tune may have all of it. No interrupt is used either. The
; main loop polls CIA1 timer A and calls the play routine, so nothing the
; tune does to the vectors matters.

START
	; Chunk by chunk from HEADER to its place, first what came behind the
	; file's header. $FB = where byte 0 of the chunk belongs.
	LDY #0				; set by the plugin: where the data starts
R_DATAAT = * - 1
CHUNK	JSR LEFT
	STX COUNT_AT
	LDA #$34			; RAM everywhere
	STA $01
-	LDA HEADER,Y
	STA ($FB),Y
	INY
	CPY #0				; the bytes of this chunk
COUNT_AT = * - 1
	BNE -
	LDA #$37
	STA $01
	CLC
	LDA $FB
	ADC #VIDEO_CHUNK
	STA $FB
	BCC +
	INC $FC
+	CPY #VIDEO_CHUNK
	BNE LOADED
	JSR LEFT
	BEQ LOADED
MARKER	LDA CARTRIDGE_BANK_VALUE
	CMP #VIDEO_READY
	BEQ +
	BIT MODULATION_ADDRESS		; the card is behind: ask again
	JSR DELAY12
	JMP MARKER
+	BIT MODULATION_ADDRESS
	JSR DELAY12
	LDY #0
-	LDA CARTRIDGE_BANK_VALUE
	BIT MODULATION_ADDRESS
	STA HEADER,Y			; 16 cycles to the next read
	INY
	CPY #VIDEO_CHUNK
	BNE -
	LDY #0
	BEQ CHUNK			; always

; Out: X = the bytes from $FB to the end of the tune, a chunk at most; Z set
; if there are none.
LEFT	SEC
	LDA #0				; set by the plugin: the end address
R_END_LO = * - 1
	SBC $FB
	TAX
	LDA #0
R_END_HI = * - 1
	SBC $FC
	BNE +
	CPX #VIDEO_CHUNK
	BCC ++
+	LDX #VIDEO_CHUNK
+	TXA
DELAY12	RTS

LOADED
	; The firmware hides the cartridge 300 ms after the last strobe. Until then
	; the RAM at $8000 is behind the EPROM, which a write does not change.
	DEC $01				; $36, no cartridge
	LDA $8000
	INC $01
	TAX				; the tune's own byte there
-	LDA $8000
	EOR #$FF
	STA $8000
	CMP $8000
	BNE -
	STX $8000
	LDA #1				; set by the plugin: 1 = PAL machine
R_PAL = * - 1
	STA $02A6
	LDA #<NMI			; RESTORE, should the tune release /NMI
	STA $0318
	LDA #>NMI
	STA $0319

; Start the song SONG.
NEWSONG
	SEI
	CLD
	LDX #$FF
	TXS
	LDA #$35
	STA $01
	LDA #$7F
	STA $DC0D
	STA $DD0D
	JSR SILENCE
	LDX #2				; zero page as after a reset, for any song
-	STA 0,X
	INX
	BNE -
	LDA #$0F
	STA $D418
	STA $D418			; set by the plugin: a second SID's
R_SECOND_VOLUME = * - 2
	LDX #6				; time 00:00, song number 000
	LDA #$30
-	STA DIGITS,X
	DEX
	BPL -
	LDY SONG			; then count up to SONG + 1
	INY
-	LDX #6
	JSR COUNT
	DEY
	BNE -
	LDX #0				; no leading zeros
-	LDA DIGITS + 4,X
	CPY #0
	BNE +
	CPX #2
	BEQ +
	CMP #$30
	BNE +
	LDA #$20
	BNE ++
+	LDY #1
+	STA OFF_SCREEN,X		; set by the plugin: the song number's place
R_SONG_AT = * - 2
	INX
	CPX #3
	BNE -
	JSR SHOWTIME

	; Bit n of the big-endian speed field: 1 = the song runs on the CIA timer.
	LDA SONG
	CMP #32
	BCC +
	ORA #31				; set by the plugin: or AND #31
R_SPEED_WRAP = * - 2
+	PHA
	LSR
	LSR
	LSR
	AND #3
	EOR #3
	TAX
	PLA
	AND #7
	TAY
	LDA SPEED,X
-	DEY
	BMI +
	LSR
	JMP -
+	AND #1
	STA CIASPEED
	ASL
	TAX
	LDA RATES,X
	STA RATE
	LDA RATES + 1,X
	STA RATE + 1
	JSR SETRATE

	LDA #$37			; set by the plugin: $01 for init
R_INIT_BANK = * - 1
	STA $01
	LDA SONG
	TAX
	TAY
	JSR $FFFF			; set by the plugin: init
R_INIT = * - 2
	SEI
	CLD
	LDA #$35
	STA $01
	LDA CIASPEED
	BNE +				; the tune may have set its own rate
	JSR SETRATE
+	LDA #$11			; run, whatever init did to it
	STA $DC0E
	LDA #$7F			; no interrupt init turned on: play may CLI
	STA $DC0D
	LDA #0
	STA $D01A
	LDA $DC0D

	; The clock, on CIA2: timer A at 25 Hz, timer B counts it, 25 to a second.
	LDA #0				; set by the plugin: 1/25 s
R_CLOCK_LO = * - 1
	STA $DD04
	LDA #0
R_CLOCK_HI = * - 1
	STA $DD05
	LDA #24
	STA $DD06
	STA LASTTICK
	LDA #0
	STA $DD07
	LDA #$51
	STA $DD0F
	LDA #$11
	STA $DD0E

PLAYLOOP
	LDA $DC0D
	LSR
	BCC NOTYET
	LDA #$37			; set by the plugin: $01 for play
R_PLAY_BANK = * - 1
	STA $01
	JSR $FFFF			; set by the plugin: play
R_PLAY = * - 2
	SEI
	CLD
	LDA #$35
	STA $01
NOTYET
	LDA $DD06
	CMP LASTTICK
	BEQ PLAYLOOP
	; 25 times a second: the clock and the keys.
	STA LASTTICK
	BCC +				; the counter went on down
	LDX #3				; round again: a second
	JSR COUNT
	JSR SHOWTIME
+	JSR KEYS
	LDA LASTKEY
	STX LASTKEY
	BNE PLAYLOOP			; the last one has to go up first
	DEX
	BMI PLAYLOOP			; none
	BEQ LEAVE
	LDA SONG
	DEX
	BEQ NEXT
	; Previous song, from the first to the last.
	SEC
	SBC #1
	BCS SETSONG
	LDA LASTSONG
	JMP SETSONG
NEXT	CMP LASTSONG
	BCC +
	LDA #$FF			; from the last to the first
	CLC
+	ADC #1
SETSONG	STA SONG
	JMP NEWSONG

; Ask the firmware for the menu, which resets the C64 into it; again if it
; did not hear.
LEAVE	LDA #$37
	STA $01
	LDA #$7F
	STA $DD0D
	JSR SILENCE
	; An ARMSID gets back the model it was set to.
	LDX #1
M_NEXT	STX LASTKEY
	LDA MODELS,X
	BEQ M_NONE
	LDA MODEL_LO,X
	STA $FB
	LDA MODEL_HI,X
	STA $FC
	LDY #$1D
	LDA #0				; close and open its configuration
	STA ($FB),Y
	LDY #6
	JSR WAIT_Y
	LDA #$44			; "dis", as ARMSID_OPEN
	LDY #$1F
	STA ($FB),Y
	DEY
	LDA #$49
	STA ($FB),Y
	DEY
	LDA #$53
	STA ($FB),Y
	LDY #4
	JSR WAIT_Y
	LDX LASTKEY
	LDA MODELS,X
	LDY #$1F
	STA ($FB),Y
	DEY
	LDA #$45
	STA ($FB),Y
	LDY #6
	JSR WAIT_Y
	LDA #0
	LDY #$1D
	STA ($FB),Y
	LDX LASTKEY
M_NONE	DEX
	BPL M_NEXT
-	LDA #$64			; as PROT_StartTalking
	JSR PROT_Send
	LDA #$46
	JSR PROT_Send
	LDA #$17
	JSR PROT_Send
	LDA #COMMAND_EXIT_TO_MENU
	JSR PROT_Send
	JSR WAIT
	JSR WAIT
	JMP -

; Out: A = 0
SILENCE	LDA #0
	LDX #$18
-	STA $D400,X
	STA $D400,X			; set by the plugin: a second SID
R_SECOND = * - 2
	DEX
	BPL -
	RTS

SETRATE	LDA RATE
	STA $DC04
	LDA RATE + 1
	STA $DC05
	LDA #$11
	STA $DC0E
	RTS

; One more on the decimal digits that end at DIGITS + X.
COUNT	INC DIGITS,X
	LDA DIGITS,X
	CMP LIMITS,X
	BCC +
	LDA #$30
	STA DIGITS,X
	DEX
	BPL COUNT
+	RTS

SHOWTIME
	LDX #1
-	LDA DIGITS,X
	STA SCREENRAM + ROW_PLAYING * 40,X	; set by the plugin: the column
R_MINUTES_AT = * - 2
	LDA DIGITS + 2,X
	STA SCREENRAM + ROW_PLAYING * 40,X
R_SECONDS_AT = * - 2
	DEX
	BPL -
	RTS

; The key that is down, straight from the CIA1 matrix. Out: X = 0 none,
; 1 RUN/STOP, SPACE or RETURN, 2 ".", "+" or cursor right, 3 ",", "-" or cursor
; left, which is SHIFT and the same key.
KEYS	LDA #0
	STA $DC03
	LDA #$FF
	STA $DC02
	STA $DC00			; no row: what joystick 1 holds down
	LDA $DC01
	STA JOYSTICK
	LDY #$FF			; every row at once: mostly no key is down
	LDA #0
	JSR ROW
	BEQ K_NONE
	LDX #1
	LDY #%00000010			; row 0: RETURN
	LDA #%11111110
	JSR ROW
	BNE +
	LDY #%10010000			; row 7: SPACE, RUN/STOP
	LDA #%01111111
	JSR ROW
	BNE +
	INX
	LDY #%00010001			; row 5: "+" and "."
	LDA #%11011111
	JSR ROW
	BNE +
	INX
	LDY #%10001000			; row 5: "-" and ","
	LDA #%11011111
	JSR ROW
	BNE +
	LDY #%00000100			; row 0: cursor right
	LDA #%11111110
	JSR ROW
	BEQ K_NONE
	LDY #%10000000			; row 1: left SHIFT
	LDA #%11111101
	JSR ROW
	BNE +
	LDY #%00010000			; row 6: right SHIFT
	LDA #%10111111
	JSR ROW
	BNE +
	DEX
	RTS
K_NONE	LDX #0
+	RTS

ROW	STA $DC00
	TYA
	AND JOYSTICK
	STA COLUMNS
	LDA $DC01
	EOR #$FF
	AND COLUMNS
	RTS

; 466 ms on PAL, or Y times 1.8 ms.
WAIT	LDY #0
WAIT_Y	LDX #0
-	NOP
	DEX
	BNE -
	DEY
	BNE -
	RTS

NMI	RTI

.include "../../Loader/CartLibSend.s"

LIMITS	.byte $3A, $3A, $36, $3A, $3A, $3A, $3A
LASTKEY	.byte 1				; a key still down from the menu does not count
; Set by the plugin:
SONG	.byte 0				; from 0
LASTSONG .byte 0
SPEED	.byte 0, 0, 0, 0
RATES	.word 0, 0			; timer A: once a picture, CIA default
MODELS	.byte 0, 0			; "6", "7", "8" to give back to an ARMSID, or 0
MODEL_LO .byte 0, 0			; the first and the second SID
MODEL_HI .byte $D4, 0
; Work:
RATE	.word 0
CIASPEED .byte 0
LASTTICK .byte 0
JOYSTICK .byte 0
COLUMNS	.byte 0
DIGITS	.fill 7, 0			; mm ss, song hundreds to units
END
