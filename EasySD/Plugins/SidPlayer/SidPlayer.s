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
ROW_AUTHOR	= 7
ROW_RELEASED	= 10
SONG_AT		= SCREENRAM + 13*40 + 11
TIME_AT		= SCREENRAM + 14*40 + 11
ROW_NOTE	= 19

.include "../../Loader/APIMacros.s"

; PRINT text, row, column
PRINT	.macro
	LDX #<(SCREENRAM + (\2) * 40 + \3)
	LDY #>(SCREENRAM + (\2) * 40 + \3)
	STX $FD
	STY $FE
	LDX #<\1
	LDY #>\1
	JSR PRINTTEXT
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
	JSR DRAW
	JSR FINDROOM
	BCS NOROOM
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
NOROOM	#PRINT STR_NOROOM, ROW_NOTE, 1
	JSR PROT_EnableDisplay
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
	LDX #0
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

; LOAD, DATAAT, END, INIT, and the header's words in our byte order.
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
	RTS

; BASE = the first of RESIDENT_PAGES pages below $8000 or at $C000 (visible
; with every $01 the player uses) that are free. Pass 1 keeps to the range the
; header gives for a driver, if it does; pass 2 only off the tune itself.
; Carry set: none.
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
FR_NONE	SEC
	RTS
FR_FOUND
	STX BASE
	CLC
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
+	LDA MODEL_OLD
	STA IMG(RA.MODELS)
	LDA MODEL_OLD + 1
	STA IMG(RA.MODELS) + 1
	; Songs 1-256 as 0-255. A start song out of range is the first.
	LDX HEADER + 15
	DEX
	STX IMG(RA.LASTSONG)
	LDY HEADER + 17
	DEY
	TYA
	CMP HEADER + 15
	BCC +
	LDX HEADER + 15			; 0: 256 songs
	BEQ +
	LDA #0
+	STA IMG(RA.SONG)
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

; The mixed-case character set, everything light grey, the lines to be filled
; in white.
INITSCREEN
	LDA #0
	STA $D020
	STA $D021
	LDA #$93
	JSR CHROUT
	LDA #$17
	STA $D018
	LDX #0
-	LDA #$0F
	STA $D800,X
	STA $D900,X
	STA $DA00,X
	STA $DB00,X
	INX
	BNE -
	LDX #39
-	LDA #$01
	STA $D800 + ROW_TITLE * 40,X
	STA $D800 + ROW_AUTHOR * 40,X
	STA $D800 + ROW_RELEASED * 40,X
	LDA #$0E
	STA $D800 + 40,X
	LDA #$07
	STA $D800 + ROW_NOTE * 40,X
	STA $D800 + (ROW_NOTE + 1) * 40,X
	STA $D800 + (ROW_NOTE + 2) * 40,X
	DEX
	BPL -
	RTS

DRAW	#PRINT STR_HEAD, 1, 1
	#PRINT STR_TITLE, ROW_TITLE - 1, 1
	#PRINT STR_AUTHOR, ROW_AUTHOR - 1, 1
	#PRINT STR_RELEASED, ROW_RELEASED - 1, 1
	#PRINT STR_SONG, 13, 1
	#PRINT STR_TIME, 14, 1
	#PRINT STR_TUNE, 16, 1
	#PRINT STR_SID, 17, 1
	#PRINT STR_KEYS, 22, 1
	#PRINT STR_KEYS2, 23, 1
	#PRINT STR_FOUND_MODEL, 17, 11

	LDY #31
-	LDA HEADER + $16,Y		; cut at 32 characters or the first 0,
	JSR ASCII			; the rest was cleared
	STA SCREENRAM + ROW_TITLE * 40 + 3,Y
	LDA HEADER + $36,Y
	JSR ASCII
	STA SCREENRAM + ROW_AUTHOR * 40 + 3,Y
	LDA HEADER + $56,Y
	JSR ASCII
	STA SCREENRAM + ROW_RELEASED * 40 + 3,Y
	DEY
	BPL -

	; The number of songs, three digits at most.
	LDA HEADER + 15
	LDX HEADER + 14
	BEQ +
	#PRINT STR_256, 13, 18
	JMP DR_MODEL
+	LDY #0
	STY DELTA			; set after the first digit shown
	LDX #100
	JSR DIGIT
	LDX #10
	JSR DIGIT
	ORA #$30
	STA SCREENRAM + 13*40 + 18,Y

DR_MODEL
	; What the tune was written for.
	LDA FLAGS
	LSR
	LSR
	PHA
	LSR
	LSR
	AND #3
	STA WANTED
	TAY
	LDA MODEL_LO,Y
	LDX MODEL_HI,Y
	TAY
	LDA #<(SCREENRAM + 16*40 + 11)
	JSR DR_AT16
	PLA
	AND #3
	TAY
	LDA VIDEO_LO,Y
	LDX VIDEO_HI,Y
	TAY
	LDA #<(SCREENRAM + 16*40 + 24)
	JSR DR_AT16

	; Notes: another SID model, the second and third SID.
	LDA SID_MODEL			; 0 = 6581, 1 = 8580, 2 = unknown
	EOR #1
	CLC
	ADC #1				; 0 -> 2, 1 -> 1, 2 -> 4
	CMP WANTED			; wanted: 1 = 6581, 2 = 8580
	BNE +
	#PRINT STR_OTHERSID, ROW_NOTE, 1
+	LDA SECOND
	BEQ DR_DONE
	#PRINT STR_SECOND, ROW_NOTE + 1, 1
	LDA SECOND
	LDX #0
	JSR DR_ADDRESS
	LDA SECOND
	CMP #$F0
	BCC +
	#PRINT STR_BUS, ROW_NOTE + 1, 18
	JMP DR_THIRD
+	LDA SECOND_FOUND
	BNE +
	#PRINT STR_MISSING, ROW_NOTE + 1, 18
	JMP DR_THIRD
+	#PRINT STR_PLAYS, ROW_NOTE + 1, 18
DR_THIRD
	LDA HEADER + 5
	CMP #4
	BCC DR_DONE
	LDA HEADER + $7B
	JSR SIDADDRESS
	STA WANTED
	BEQ DR_DONE
	#PRINT STR_THIRD, ROW_NOTE + 2, 1
	LDA WANTED
	LDX #40
DR_ADDRESS				; the two digits of A in line ROW_NOTE + 1 + X / 40
	PHA
	LSR
	LSR
	LSR
	LSR
	JSR HEX
	STA SCREENRAM + (ROW_NOTE + 1) * 40 + 14,X
	PLA
	AND #15
	JSR HEX
	STA SCREENRAM + (ROW_NOTE + 1) * 40 + 15,X
DR_DONE	RTS

HEX	CMP #10
	BCC +
	ADC #6				; carry set: "A" is $41
+	ADC #$30
	RTS

; Text at X (high), Y (low) to column A of row 16.
DR_AT16	STA $FD
	LDA #>(SCREENRAM + 16*40 + 9)
	STA $FE
	STX DR_X + 1
	STY DR_Y + 1
DR_X	LDY #0
DR_Y	LDX #0
	JMP PRINTTEXT
.if (>(SCREENRAM + 16*40 + 9)) != (>(SCREENRAM + 16*40 + 39))
	.error "row 16 crosses a page"
.endif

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
	STA SCREENRAM + 13*40 + 18,Y
	INY
	LDA #$80
	STA DELTA
	PLA
+	RTS

; Screen-code text at X (low), Y (high) to ($FD), up to its 0.
PRINTTEXT
	STX $FB
	STY $FC
	LDY #0
-	LDA ($FB),Y
	BEQ +
	STA ($FD),Y
	INY
	BNE -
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

STR_HEAD	.null "EasySD SID player"
STR_TITLE	.null "Title"
STR_AUTHOR	.null "Author"
STR_RELEASED	.null "Released"
STR_SONG	.null "Song          of"
STR_TIME	.null "Time        :"
STR_TUNE	.null "Made for"
STR_SID		.null "Your SID"
STR_KEYS	.null ". next song    , previous song"
STR_KEYS2	.null "SPACE back to the menu"
STR_256		.null "256"
STR_OTHERSID	.null "Made for the other SID model"
STR_SECOND	.null "Second SID $D  0"
STR_THIRD	.null "Third SID  $D  0"
STR_PLAYS	.null "plays"
STR_MISSING	.null "not in this C64"
STR_BUS		.null "used by EasySD"
STR_NOROOM	.null "No free memory for the player. SPACE"
MODEL_LO	.byte <STR_ANY, <STR_MODELS, <STR_8580, <STR_BOTH
MODEL_HI	.byte >STR_ANY, >STR_MODELS, >STR_8580, >STR_BOTH
VIDEO_LO	.byte <STR_ANY, <STR_PAL, <STR_NTSC, <STR_PALNTSC
VIDEO_HI	.byte >STR_ANY, >STR_PAL, >STR_NTSC, >STR_PALNTSC
STR_ANY		.null "?"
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
