; SidPlayer.s - PSID tunes for the EasySD cartridge
;
; Plays PSID files with a play routine of their own. The firmware has checked
; the file before the launch (CheckSid in CartApi.cpp): PSID version 1-4, a
; play address, data between $0800 and $FFFF.
; Format: HVSC, DOCUMENTS/SID_file_format.txt
;
; 1. This program ($080E) opens the file, finds out about the SID and the
;    machine, starts the video stream (PROT_VideoStream: any file, in chunks
;    of VIDEO_CHUNK bytes) and draws the screen from the header.
; 2. The tune can load anywhere, over this program too. Resident.s is moved
;    to pages the tune leaves free. It takes the rest of the stream, starts
;    the tune and keeps the time, the song number and the keys.
;
; Memory
;   $0200   the first chunk of the file (HEADER)
;   $0334   MOVER, which puts the resident part in place
;   $0400   the screen; hence no tune below $0800
;   $E000   the resident part until it is moved
;
; Keys: "." or "+" next song, "," or "-" the one before, RUN/STOP, SPACE or
; RETURN back to the menu. SEL always works, even when a tune hangs.

; Screen codes of the mixed-case character set (.enc "screen" is for the other).
.enc "mixed"
.cdef " Z", $20
.cdef "az", $01

HEADER		= $0200
MOVER		= $0334
IMAGE		= $E000			; RAM under the KERNAL
SCREENRAM	= $0400
ROW_TITLE	= 4
ROW_AUTHOR	= 5
ROW_RELEASED	= 6
ROW_PLAYING	= 11			; song number and time
ROW_TUNE	= 16
ROW_SID		= 17
ROW_SECOND	= 18
ROW_THIRD	= 19
ROW_NOTE	= 21
ROW_KEYS	= 24
LEFT_AT		= 3			; the first column of the text
VALUE_AT	= 10			; what the chip rows say
OFF_SCREEN	= SCREENRAM + 1000	; the 24 bytes nobody sees

; The menu's colours.
BLACK		= 0
WHITE		= 1
CYAN		= 3			; what changes while a tune plays, and the keys
DARK		= 11
GREY		= 12

.include "../../Loader/APIMacros.s"

; PRINT text, row, column, colour
PRINT	.macro
	JSR PRINTINLINE
	.word SCREENRAM + (\2) * 40 + \3, \1
	.byte \4
	.endm

	*=$080E

	SEI
	CLD
	#LOADMEDIAPATH MEDIAPATH_BUF
	JSR PROT_HideDisplay
	JSR INITSCREEN
	JSR PROT_StartTalking
	LDX #<MEDIAPATH_BUF
	LDY #>MEDIAPATH_BUF
	JSR PROT_SetNameZ
	BCS FAILED
	LDX #1				; read
	JSR PROT_OpenFile
	BCS FAILED
	#GETFILEINFO INFOBUF		; the file size
	BCS FAILED
	JSR DETECT_SID			; display and interrupts are off
	JSR DETECT_MACHINE
	JSR PROT_VideoStream
	BCC STREAMING
FAILED	JSR PROT_ExitToMenu		; the session is still open
	JMP *

; The firmware leaves the stream 300 ms after the last strobe: no longer than
; that until the resident part takes over.
STREAMING
	BIT MODULATION_ADDRESS
	JSR DELAY12
	JSR RECV_HEADER
	JSR PARSE
	JSR SECOND_SID
	BCS AGAIN
	JSR MATCH_MODELS
	JSR FINDROOM
	JSR DRAW
	LDA BASE
	BEQ NOROOM
	JSR BUILD
	JSR BLOCK_RESTORE
	JSR PROT_EnableDisplay
	SEC				; where the file's header would go
	LDA LOAD
	SBC DATAAT
	STA $FB
	LDA LOAD + 1
	SBC #0
	STA $FC
	JMP MOVER

; The file once more from its start: the firmware has left the stream.
AGAIN	JSR PROT_StartTalking
	LDA #0
	STA ZP_IRQ_API_SEEK_LO
	STA ZP_IRQ_API_SEEK_HI
	TAX				; from the beginning
	JSR PROT_SeekFile
	BCS FAILED
	JSR PROT_VideoStream
	BCC STREAMING
	BCS FAILED			; always

; The tune takes all the memory the resident part could use.
NOROOM	JSR PROT_EnableDisplay
	#EXITKEY_INIT EXITKEY_WORK
	LDX #25				; let the firmware leave the stream
	JSR WAITFRAMES
-	#EXITKEY_POLL EXITKEY_WORK
	BCC -
	JSR PROT_StartTalking
	JSR PROT_CloseFile
	JSR PROT_ExitToMenu
	JMP *

WAITFRAMES
-	JSR PROT_WaitBorder
-	BIT VIC_CONTROL_1
	BMI -
	DEX
	BNE --
	RTS

; The first chunk into HEADER, as CvdPlayer's RECV_HEADER.
RECV_HEADER
	LDA CARTRIDGE_BANK_VALUE
	CMP #VIDEO_READY
	BEQ +
	BIT MODULATION_ADDRESS
	JSR DELAY12
	JMP RECV_HEADER
+	BIT MODULATION_ADDRESS
	JSR DELAY12
	LDY #0
-	LDA CARTRIDGE_BANK_VALUE
	BIT MODULATION_ADDRESS
	STA HEADER,Y			; 16 cycles to the next read
	INY
	CPY #VIDEO_CHUNK
	BNE -
DELAY12	RTS

; PAL has raster lines up to 311, NTSC up to 262: the highest low byte above
; line 255 tells. MACHINE = 0 (PAL) or 1 (NTSC).
DETECT_MACHINE
	JSR PROT_WaitBorder
-	LDA VIC_CONTROL_1
	BPL +
	LDA $D012
	CMP #$20
	BCC -
	BIT VIC_CONTROL_1		; not line $20 of the next picture
	BPL +
	RTS				; MACHINE is 0
+	INC MACHINE
	RTS

; Interrupts are off, but RESTORE pulls /NMI. A CIA2 interrupt nobody reads
; keeps the line low, so no more edges come. Its mask goes off again: a tune
; that reads $DD0D must not get the next one.
BLOCK_RESTORE
	LDA #<NMIDONE
	STA SOFTNMIVECTOR
	LDA #>NMIDONE
	STA SOFTNMIVECTOR + 1
	LDA #0
	STA $DD05
	LDA #16
	STA $DD04
	LDA #$81
	STA $DD0D
	LDA #$19			; one shot
	STA $DD0E
	LDX #20
-	DEX
	BNE -
	LDA #$7F
	STA $DD0D
	RTS
NMIDONE	RTI

; LOAD, DATAAT, END, INIT, FLAGS and SONG from the header, in our byte order.
PARSE	LDA HEADER + 7
	STA DATAAT
	LDA HEADER + 9
	STA LOAD
	LDA HEADER + 8
	STA LOAD + 1
	ORA LOAD
	BNE +
	LDX DATAAT			; the data starts with it, low byte first
	LDA HEADER,X
	STA LOAD
	LDA HEADER + 1,X
	STA LOAD + 1
	INX
	INX
	STX DATAAT
+	CLC				; end = load + size - header, $0000 for $10000
	LDA LOAD
	ADC FILESIZE
	STA END
	LDA LOAD + 1
	ADC FILESIZE + 1
	STA END + 1
	SEC
	LDA END
	SBC DATAAT
	STA END
	BCS +
	DEC END + 1
+	LDA HEADER + 11
	LDX HEADER + 10
	BNE +
	CMP #0
	BNE +
	LDA LOAD			; init 0: the load address
	LDX LOAD + 1
+	STA INIT
	STX INIT + 1
	LDX #0				; version 1 has no flags
	LDY #0
	LDA HEADER + 5
	CMP #2
	BCC +
	LDX HEADER + $77
	LDY HEADER + $76
+	STX FLAGS
	STY FLAGS + 1
	LDY HEADER + 17			; a start song out of range is the first
	DEY
	TYA
	CMP HEADER + 15
	BCC +
	LDX HEADER + 15			; 0: 256 songs
	BEQ +
	LDA #0
+	STA SONG
	RTS

; BASE = the first of RESIDENT_PAGES pages below $8000 or at $C000 (visible
; with every $01 the player uses) that are free. Pass 1 keeps to the range the
; header gives for a driver, if it does; pass 2 only off the tune itself.
; BASE stays 0 if there are none.
FINDROOM
	LDX #0				; the range allowed, first and last page
	LDY #$FF
	LDA FLAGGED
	BNE +
	LDA HEADER + 5
	CMP #2
	BCC +
	LDA HEADER + $78
	BEQ +
	CMP #$FF
	BEQ +
	TAX
	CLC
	ADC HEADER + $79
	TAY
	DEY
+	STX ALLOWED
	STY ALLOWED + 1
	LDX END + 1			; the tune's last page
	LDA END
	BNE +
	DEX
+	STX LASTPAGE
	LDX #$D0 - RESIDENT_PAGES
FR_TRY	TXA
	CLC
	ADC #RESIDENT_PAGES - 1
	CPX ALLOWED
	BCC FR_NEXT
	CMP ALLOWED + 1
	BEQ +
	BCS FR_NEXT
+	CMP LOAD + 1			; ends below the tune
	BCC FR_FOUND
	CPX LASTPAGE			; or starts above it
	BEQ FR_NEXT
	BCS FR_FOUND
FR_NEXT	DEX
	CPX #$BF
	BNE +
	LDX #$80 - RESIDENT_PAGES
+	CPX #$08
	BCS FR_TRY
	LDA FLAGGED
	BNE FR_NONE
	INC FLAGGED
	BNE FINDROOM			; always
FR_NONE	RTS
FR_FOUND
	STX BASE
	RTS

; The resident part for page BASE at IMAGE, with the tune's data, and MOVER.
BUILD	LDA BASE
	SEC
	SBC #>RESIDENT_ORG
	STA DELTA
	LDY #RESIDENT_PAGES
	LDX #0
B_BYTE	LDA RESIDENT_A,X
B_CMP	CMP RESIDENT_B,X
	BEQ B_PUT
	CLC
	ADC DELTA
B_PUT	STA IMAGE,X
	INX
	BNE B_BYTE
	INC B_BYTE + 2
	INC B_CMP + 2
	INC B_PUT + 2
	DEY
	BNE B_BYTE

IMG	.function label
	.endf IMAGE + label - RESIDENT_ORG

	LDA DATAAT
	STA IMG(RA.R_DATAAT)
	LDA END
	STA IMG(RA.R_END_LO)
	LDA END + 1
	STA IMG(RA.R_END_HI)
	LDA MACHINE
	EOR #1
	STA IMG(RA.R_PAL)

	LDA INIT
	STA IMG(RA.R_INIT)
	LDA INIT + 1
	STA IMG(RA.R_INIT) + 1
	JSR BANKFOR
	STA IMG(RA.R_INIT_BANK)
	LDA HEADER + 13
	STA IMG(RA.R_PLAY)
	LDA HEADER + 12
	STA IMG(RA.R_PLAY) + 1
	JSR BANKFOR
	STA IMG(RA.R_PLAY_BANK)

	LDA SECOND_FOUND
	BEQ +
	LDA SECOND_AT
	STA IMG(RA.R_SECOND)
	ORA #$18
	STA IMG(RA.R_SECOND_VOLUME)
	LDA SECOND_AT + 1
	STA IMG(RA.R_SECOND) + 1
	STA IMG(RA.R_SECOND_VOLUME) + 1
	STA IMG(RA.MODEL_HI) + 1
	LDA SECOND_AT
	STA IMG(RA.MODEL_LO) + 1
+	LDA SONG_AT
	STA IMG(RA.R_SONG_AT)
	LDA SONG_AT + 1
	STA IMG(RA.R_SONG_AT) + 1
	LDA TIME_AT
	STA IMG(RA.R_MINUTES_AT)
	CLC
	ADC #3
	STA IMG(RA.R_SECONDS_AT)
	LDA MODEL_OLD
	STA IMG(RA.MODELS)
	LDA MODEL_OLD + 1
	STA IMG(RA.MODELS) + 1
	LDX HEADER + 15			; songs 1-256 as 0-255
	DEX
	STX IMG(RA.LASTSONG)
	LDA SONG
	STA IMG(RA.SONG)
	LDX #3
-	LDA HEADER + 18,X
	STA IMG(RA.SPEED),X
	DEX
	BPL -
	; Above song 32: the bit of song 32, or round again in version 1 and
	; PlaySID files.
	LDA HEADER + 5
	CMP #2
	BCC +
	LDA FLAGS
	AND #2
	BEQ ++
+	LDA #$29			; AND #
	STA IMG(RA.R_SPEED_WRAP)
+
	; Timer values by machine and by the tune's video standard.
	LDA MACHINE
	ASL
	STA DELTA
	LDA FLAGS
	AND #%00001100
	CMP #%00001000			; NTSC only
	BEQ B_NTSC
	CMP #%00001100
	BNE B_PAL			; PAL, or not said
	LDA MACHINE			; both: this machine's
	BEQ B_PAL
B_NTSC	INC DELTA
B_PAL	LDA DELTA
	ASL
	ASL
	TAX
	LDY #0
-	LDA RATETABLE,X
	STA IMG(RA.RATES),Y
	INX
	INY
	CPY #4
	BNE -
	LDX MACHINE
	LDA CLOCK_LO,X
	STA IMG(RA.R_CLOCK_LO)
	LDA CLOCK_HI,X
	STA IMG(RA.R_CLOCK_HI)

	LDX #MOVER_SIZE - 1
-	LDA MOVER_CODE,X
	STA MOVER,X
	DEX
	BPL -
	LDA BASE
	STA M_STORE + 2
	STA M_JUMP + 2
	RTS

; $01 for a call to page A: the ROMs that do not cover it stay.
BANKFOR	LDX #$37
	CMP #$A0
	BCC +
	DEX				; $36: no BASIC
	CMP #$D0
	BCC +
	DEX				; $35: no KERNAL
	CMP #$E0
	BCS +
	DEX				; $34: no I/O
+	TXA
	RTS

; Timer A, the cycles between two calls less one: once a picture (speed 0),
; CIA default of about 60 Hz (speed 1, the values of the SID file format).
RATETABLE
	.word 19656 - 1, $4025		; PAL machine, PAL tune
	.word 16469 - 1, $3FFB		; PAL machine, NTSC tune (59.83 Hz)
	.word 20404 - 1, $5021		; NTSC machine, PAL tune (50.12 Hz)
	.word 17095 - 1, $4295		; NTSC machine, NTSC tune
; 1/25 s
CLOCK_LO .byte <(39410 - 1), <(40909 - 1)
CLOCK_HI .byte >(39410 - 1), >(40909 - 1)

MOVER_CODE
	.logical MOVER
	LDA #$35
	STA $01
	LDY #RESIDENT_PAGES
	LDX #0
M_LOAD	LDA IMAGE,X
M_STORE	STA $FF00,X
	INX
	BNE M_LOAD
	INC M_LOAD + 2
	INC M_STORE + 2
	DEY
	BNE M_LOAD
	LDA #$37
	STA $01
M_JUMP	JMP $FF00
	.here
MOVER_SIZE = * - MOVER_CODE

; ------------------------------------------------------------ the screen

; The menu's frame and colours, with two more lines across for the three parts:
; the tune, what plays now, the chips.
INITSCREEN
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
	LDA FRAME_BOTTOM,X
	STA SCREENRAM + 9*40,X
	STA SCREENRAM + 13*40,X
	STA SCREENRAM + 23*40,X
	LDA FRAME_BOTTOM + 40,X
	STA SCREENRAM + 24*40,X
	LDA #WHITE
	STA $D800 + 40,X
	STA $D800 + 9*40,X
	STA $D800 + 13*40,X
	STA $D800 + 23*40,X
	STA $D800 + ROW_TITLE*40,X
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

DRAW	LDA #>(SCREENRAM + ROW_TITLE * 40)
	STA $FE
	LDA #<(SCREENRAM + ROW_TITLE * 40 + LEFT_AT)
	LDX #$16
	JSR FIELD
	LDA #<(SCREENRAM + ROW_AUTHOR * 40 + LEFT_AT)
	LDX #$36
	JSR FIELD
	LDA #<(SCREENRAM + ROW_RELEASED * 40 + LEFT_AT)
	LDX #$56
	JSR FIELD

	LDA BASE
	BNE +
	#PRINT STR_NOROOM, ROW_PLAYING, LEFT_AT, WHITE
	JMP DR_LEAVE
+	LDA HEADER + 14			; one song: only the time, nothing to select
	BNE DR_SONGS
	LDX HEADER + 15
	DEX
	BNE DR_SONGS
	#PRINT STR_TIME, ROW_PLAYING, LEFT_AT, DARK
	#PRINT STR_ZERO, ROW_PLAYING, LEFT_AT + 5, CYAN
	LDA #<(SCREENRAM + ROW_PLAYING * 40 + LEFT_AT + 5)
	STA TIME_AT
DR_LEAVE
	#PRINT STR_SPACE, ROW_KEYS, LEFT_AT, CYAN
	#PRINT STR_MENU, ROW_KEYS, LEFT_AT + 6, DARK
	JMP DR_CHIPS

DR_SONGS
	#PRINT STR_TIME, ROW_PLAYING, 27, DARK
	#PRINT STR_ZERO, ROW_PLAYING, 32, CYAN
	#PRINT STR_SONG, ROW_PLAYING, LEFT_AT, DARK
	LDA #CYAN
	STA $D800 + ROW_PLAYING * 40 + LEFT_AT + 5
	STA $D800 + ROW_PLAYING * 40 + LEFT_AT + 6
	STA $D800 + ROW_PLAYING * 40 + LEFT_AT + 7
	#PRINT STR_DOT, ROW_KEYS, LEFT_AT, CYAN
	#PRINT STR_NEXT, ROW_KEYS, LEFT_AT + 2, DARK
	#PRINT STR_COMMA, ROW_KEYS, 12, CYAN
	#PRINT STR_PREVIOUS, ROW_KEYS, 14, DARK
	#PRINT STR_SPACE, ROW_KEYS, 25, CYAN
	#PRINT STR_MENU, ROW_KEYS, 31, DARK
	; The resident part writes three digits, a zero in front as a blank: below
	; 100 songs that blank goes before the first column of the number.
	LDA #<(SCREENRAM + ROW_PLAYING * 40 + LEFT_AT + 5)
	STA SONG_AT
	LDA #>(SCREENRAM + ROW_PLAYING * 40)
	STA SONG_AT + 1
	LDA HEADER + 14
	BNE DR_256
	LDA HEADER + 15
	CMP #100
	BCS DR_WIDE
	DEC SONG_AT
	#PRINT STR_OF, ROW_PLAYING, LEFT_AT + 8, DARK
	LDA #COUNT_AT
	BNE DR_COUNT			; always
DR_256	#PRINT STR_OF256, ROW_PLAYING, LEFT_AT + 9, DARK
	JMP DR_SONG
DR_WIDE	#PRINT STR_OF, ROW_PLAYING, LEFT_AT + 9, DARK
	LDA #COUNT_AT + 1
DR_COUNT
	STA $FD
	LDA #>(SCREENRAM + ROW_PLAYING * 40)
	STA $FE
	LDA HEADER + 15
	LDY #0
	JSR NUMBER
	; The first song, right-aligned in three columns as the resident part has it.
DR_SONG	LDX SONG
	INX
	BEQ DR_CHIPS			; 256: leave that to the resident part
	LDA SONG_AT
	STA $FD
	LDA SONG_AT + 1
	STA $FE
	TXA
	LDY #0
	CPX #100
	BCS +
	INY
	CPX #10
	BCS +
	INY
+	JSR NUMBER

DR_CHIPS
	; What the tune was written for, as far as the file says.
	LDA FLAGS
	LSR
	LSR
	PHA
	LSR
	LSR
	AND #3
	STA WANTED
	PLA
	AND #3
	STA DELTA
	ORA WANTED
	BEQ DR_SID
	#PRINT STR_TUNE, ROW_TUNE, LEFT_AT, DARK
	LDA #WHITE
	STA INK
	LDY WANTED
	LDA MODEL_LO,Y
	LDX MODEL_HI,Y
	TAY
	LDA #VALUE_AT
	JSR DR_TUNE
	LDA #DARK
	STA INK
	LDX WANTED
	LDA VIDEO_AT,X
	PHA
	LDY DELTA
	LDA VIDEO_LO,Y
	LDX VIDEO_HI,Y
	TAY
	PLA
	JSR DR_TUNE
DR_SID	#PRINT STR_SID, ROW_SID, LEFT_AT, DARK
	#PRINT STR_FOUND_MODEL, ROW_SID, VALUE_AT, WHITE
	LDA SID_MODEL			; 0 = 6581, 1 = 8580, 2 = unknown
	EOR #1
	CLC
	ADC #1				; 0 -> 2, 1 -> 1, 2 -> 4
	CMP WANTED			; wanted: 1 = 6581, 2 = 8580
	BNE +
	#PRINT STR_OTHERSID, ROW_NOTE, LEFT_AT, WHITE
+
	; The second and third SID.
	LDA SECOND
	BEQ DR_DONE
	#PRINT STR_SECOND, ROW_SECOND, LEFT_AT, DARK
	#PRINT STR_ADDRESS, ROW_SECOND, VALUE_AT, WHITE
	LDA SECOND
	LDX #0
	JSR DR_ADDRESS
	LDA SECOND
	CMP #$F0
	BCC +
	#PRINT STR_BUS, ROW_SECOND, VALUE_AT + 6, WHITE
	JMP DR_THIRD
+	LDA SECOND_FOUND
	BNE +
	#PRINT STR_MISSING, ROW_SECOND, VALUE_AT + 6, WHITE
	JMP DR_THIRD
+	#PRINT STR_PLAYS, ROW_SECOND, VALUE_AT + 6, DARK
DR_THIRD
	LDA HEADER + 5
	CMP #4
	BCC DR_DONE
	LDA HEADER + $7B
	JSR SIDADDRESS
	STA WANTED
	BEQ DR_DONE
	#PRINT STR_THIRD, ROW_THIRD, LEFT_AT, DARK
	#PRINT STR_ADDRESS, ROW_THIRD, VALUE_AT, WHITE
	LDA WANTED
	LDX #40
DR_ADDRESS				; the two digits of A in row ROW_SECOND + X / 40
	PHA
	LSR
	LSR
	LSR
	LSR
	JSR HEX
	STA SCREENRAM + ROW_SECOND * 40 + VALUE_AT + 2,X
	PLA
	AND #15
	JSR HEX
	STA SCREENRAM + ROW_SECOND * 40 + VALUE_AT + 3,X
DR_DONE	RTS

HEX	CMP #10
	BCC +
	ADC #6				; carry set: "A" is $41
+	ADC #$30
	RTS

; Text at X (high), Y (low) to column A of the tune's row.
DR_TUNE	CLC
	ADC #<(SCREENRAM + ROW_TUNE * 40)
	STA $FD
	LDA #>(SCREENRAM + ROW_TUNE * 40)
	STA $FE
	STX DR_X + 1
	STY DR_Y + 1
DR_X	LDY #0
DR_Y	LDX #0
	JMP PRINTTEXT
.cerror (>(SCREENRAM + ROW_TITLE * 40)) != (>(SCREENRAM + ROW_RELEASED * 40 + LEFT_AT)), "the header's texts start on two pages"
.cerror (>(SCREENRAM + ROW_TUNE * 40)) != (>(SCREENRAM + ROW_TUNE * 40 + 39)), "the tune's row crosses a page"
.cerror (>(SCREENRAM + ROW_PLAYING * 40)) != (>(SCREENRAM + ROW_PLAYING * 40 + 39)), "the song's row crosses a page"

COUNT_AT = <(SCREENRAM + ROW_PLAYING * 40 + LEFT_AT + 11)	; the number of songs

; A in decimal at column Y of ($FD).
NUMBER	LDX #0
	STX DELTA			; set after the first digit shown
	LDX #100
	JSR DIGIT
	LDX #10
	JSR DIGIT
	ORA #$30
	STA ($FD),Y
	RTS

; One decimal digit of A, how many times X goes into it, at column Y unless it
; is a leading zero. Out: A = the rest.
DIGIT	STX DG_SUB + 1
	STX DG_CMP + 1
	LDX #$30
DG_CMP	CMP #0
	BCC +
DG_SUB	SBC #0
	INX
	BNE DG_CMP			; always
+	CPX #$30
	BNE +
	BIT DELTA
	BPL ++
+	PHA
	TXA
	STA ($FD),Y
	INY
	LDA #$80
	STA DELTA
	PLA
+	RTS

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

; The header's text at offset X to the place A on page $FE: 32 characters, or up
; to the first 0.
FIELD	STA $FD
	STX FI_AT + 1
	LDY #0
FI_AT	LDA HEADER,Y
	BEQ +
	JSR ASCII
	STA ($FD),Y
	INY
	CPY #32
	BNE FI_AT
+	RTS

; Windows-1252 to screen code. Uses X.
ASCII	CMP #$C0
	BCS AS_ACCENT
	CMP #$20
	BCC AS_BLANK
	CMP #$5B			; space to Z: as they are, but "@"
	BCC AS_AT
	CMP #$61
	BCC AS_SIGN
	CMP #$7B
	BCS AS_OTHER
	SBC #$5F			; carry clear: a-z -> 1-26
	RTS
AS_AT	CMP #$40
	BNE +
AS_ZERO	LDA #0
+	RTS
AS_SIGN	SBC #$5A
	TAX
	LDA SIGNS,X
	RTS
AS_ACCENT
	SBC #$C0
	TAX
	LDA ACCENTS,X
	RTS
AS_BLANK
	LDA #$20
	RTS
AS_OTHER
	LDA #$3F
	RTS

SIGNS	.byte $1B, $2F, $1D, $1E, $64, $27	; [ \ ] ^ _ `
ACCENTS	.text "AAAAAAACEEEEIIIIDNOOOOOxOUUUUYPs"
	.text "aaaaaaaceeeeiiiidnooooo/ouuuuypy"
	.cerror * - ACCENTS != 64, "accent table"

; The frame as the menu has it, from its picture: rows 0, 1, 23 and 24.
FRAME_TOP	.binary "../../build/menu.bin", 2, 80
FRAME_BOTTOM	.binary "../../build/menu.bin", 2 + 23*40, 80
HEAD		.byte $A0, $40, $D3, $C9, $C4, $A0, $90, $8C, $81, $99, $85, $92, $40, $A0
HEAD_LENGTH	= * - HEAD		; "SID player" reversed

STR_TIME	.null "Time"
STR_ZERO	.null "00:00"
STR_SONG	.null "Song"
STR_OF		.null "of"
STR_OF256	.null "of 256"
STR_DOT		.null "."
STR_NEXT	.null "next"
STR_COMMA	.null ","
STR_PREVIOUS	.null "previous"
STR_SPACE	.null "SPACE"
STR_MENU	.null "menu"
STR_TUNE	.null "Tune"
STR_SID		.null "SID"
STR_SECOND	.null "SID 2"
STR_THIRD	.null "SID 3"
STR_ADDRESS	.null "$D  0"
STR_PLAYS	.null "plays"
STR_MISSING	.null "not in this C64"
STR_BUS		.null "used by EasySD"
STR_OTHERSID	.null "Made for the other SID model"
STR_NOROOM	.null "No free memory for the player"
VIDEO_AT	.byte VALUE_AT, VALUE_AT + 6, VALUE_AT + 6, VALUE_AT + 12
MODEL_LO	.byte <STR_ANY, <STR_MODELS, <STR_8580, <STR_BOTH
MODEL_HI	.byte >STR_ANY, >STR_MODELS, >STR_8580, >STR_BOTH
VIDEO_LO	.byte <STR_ANY, <STR_PAL, <STR_NTSC, <STR_PALNTSC
VIDEO_HI	.byte >STR_ANY, >STR_PAL, >STR_NTSC, >STR_PALNTSC
STR_ANY		.null ""
STR_BOTH	.null "6581, 8580"
STR_PAL		.null "PAL"
STR_NTSC	.null "NTSC"
STR_PALNTSC	.null "PAL, NTSC"
STR_FOUND_MODEL	.fill 16, 0		; DETECT_SID
STR_MODELS	.null "6581"
STR_8580	.null "8580"
		.null "UNKNOWN"
STR_ARMSID	.null "ARMSID "
ARMSID_LENGTH	= * - STR_ARMSID - 1

.include "../Common/SidDetect.s"
.include "SecondSid.s"
.include "SidModel.s"

SID_MODEL	.byte 2
SID_ARMSID	.byte 0
MACHINE		.byte 0			; 0 = PAL, 1 = NTSC
LOAD		.word 0
END		.word 0			; one past the last byte
INIT		.word 0
FLAGS		.word 0			; low byte first
DATAAT		.byte 0
LASTPAGE	.byte 0
ALLOWED		.byte 0, 0
FLAGGED		.byte 0			; FINDROOM's second pass
BASE		.byte 0
DELTA		.byte 0
INK		.byte 0
SONG		.byte 0			; the first to play, from 0
SONG_AT		.word OFF_SCREEN	; one song: its number is not shown
TIME_AT		.word SCREENRAM + ROW_PLAYING * 40 + 32
WANTED		.byte 0
EXITKEY_WORK	.fill 3, 0
MEDIAPATH_BUF	.fill FILE_PATH_SHADOW_MAX + 1, 0

.include "../../Loader/CartLibStream.s"

RESIDENT_ORG = $1000
RESIDENT_A
RA	.block
	.logical RESIDENT_ORG
	.include "Resident.s"
	.here
	.endblock
RESIDENT_B
RB	.block
	.logical RESIDENT_ORG + $100
	.include "Resident.s"
	.here
	.endblock
RESIDENT_SIZE	= RB.END - RB.START
RESIDENT_PAGES	= (RESIDENT_SIZE + 255) >> 8
R_PLAYLOOP	= RA.PLAYLOOP - RESIDENT_ORG	; for the harness
R_SONG		= RA.SONG - RESIDENT_ORG

	.align $100
INFOBUF		.fill 256, 0			; PROT_GetInfoForFile sends a whole page
FILESIZE	= INFOBUF + 28

.cerror * > $8000, "SIDPLUGIN.PRG runs into the EPROM"
