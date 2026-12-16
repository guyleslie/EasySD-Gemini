; CvdPlayer — CVD video player for EasySD
; Original: 14/07/2016 - Istanbul
;
;==============================================================================
; CVD FORMAT (version 2)
;==============================================================================
; A VIDEO_CHUNK (200) byte header, then the pictures, PICTURE_BYTES (3200)
; bytes each. Tools/cvd_convert.py writes it.
;
; Header
;   0-3    "CVD2"
;   4      pictures per second, 5-50 (the PAL frame rate is 50 Hz)
;   5-6    number of pictures, little-endian
;   7-199  zero
;
; Picture: 160x80 pixels of two bits, four to a byte. The player shows every
; pixel row twice, as 320x160 multicolour bitmap pixels on character rows
; 3-22. The pixel values are fixed greys:
;   00 = $D021, black        01 = screen RAM high nibble, dark grey ($B)
;   10 = screen RAM low nibble, light grey ($F)
;   11 = colour RAM, white ($1)
; Picture byte k (0-3199) belongs at bitmap offset 2k and 2k+1 from row 3:
; character row k/160, cell (k%160)/4, pixel rows 2(k%4) and 2(k%4)+1. The
; file stores the bytes in the order the player takes them, at position
; (k%128)*25 + k/128: for each of the 128 byte pairs of a bitmap page, the
; byte of each of the 25 pages.
;
;==============================================================================
; PLAYBACK
;==============================================================================
; COMMAND_VIDEO_STREAM sends the file in VIDEO_CHUNK-byte chunks. Every $DF00
; strobe puts the next byte on the page lines, and the player reads it from
; CARTRIDGE_BANK_VALUE at least 14 cycles later. Before every chunk comes a
; marker: VIDEO_READY, or anything else while the AVR is still reading the
; card, after which the player strobes again for the next marker.
;
; The receive loop stores every byte twice, straight into a bitmap:
;   LDA CARTRIDGE_BANK_VALUE   ; the byte the last strobe asked for
;   BIT MODULATION_ADDRESS     ; ask for the next one
;   STA row+p*256,X            ; 14 cycles until the next read
;   STA row+p*256+1,X
; 18 cycles a byte. At 15 pictures per second that is ~96% of the CPU with
; the display on, badlines included.
;
; Three bitmaps, one per VIC bank: one is shown, one may wait for its turn,
; and the player fills the third. The raster IRQ below the picture adds the
; picture rate to an accumulator every PAL frame; each time it passes 50 the
; next finished bitmap is shown. A late picture is shown as soon as it is
; complete. Playback starts once two pictures wait, so the card can fall
; behind for about two picture periods before a picture is late.
;
; Memory
;   $0400 / $4400 / $8400   screen RAM of VIC banks 0-2, $BF throughout
;   $2000 / $6000 / $A000   bitmaps 0-2 (VIDEO_B0..B2)
;   $D800                   colour RAM, $01 throughout
;   $080E-$1FFF             the player (~3 KB)
;
; Exit: after the last picture, on RUN/STOP, SPACE or RETURN, and two
; seconds after a file that is not CVD2 (red border), the player closes the
; file and asks for the menu (PROT_ExitToMenu), which resets the C64 into
; it. SEL does the same from the firmware side.
;
; The media file path comes from the menu via FILE_PATH_SHADOW.
;==============================================================================

PICTUREROW	= 3
PICTURE_OFFSET	= PICTUREROW * 320
PAGES		= 25			; bitmap pages from row 3 to row 22
STEPS		= 128			; byte pairs per bitmap page
PICTURE_BYTES	= PAGES * STEPS		; 3200
CHUNK_STEPS	= VIDEO_CHUNK / PAGES	; 8
CHUNKS_PER_PICTURE = PICTURE_BYTES / VIDEO_CHUNK

.if CHUNK_STEPS * PAGES != VIDEO_CHUNK || CHUNKS_PER_PICTURE * VIDEO_CHUNK != PICTURE_BYTES
	.error "A chunk must hold whole steps and a picture whole chunks"
.endif

; Below the last picture row (line 234) and the last badline (247).
RASTER_LINE	= 250

VIDEO_B0	= $2000
VIDEO_B1	= $6000
VIDEO_B2	= $A000
SCREEN_B0	= $0400
SCREEN_B1	= $4400
SCREEN_B2	= $8400

; $8B-$8E are free for plugins (CartZpMap.inc).
CHUNKS		= $8B			; chunks left in the picture being received
QUEUED		= $8C			; finished pictures not shown yet
DUE		= $8D			; set when the next picture's time has come
ACC		= $8E			; picture rate accumulator, 0-49

DELAYFRAMES	.macro
	LDX #\1
	JSR WAITFRAMES
	.endm

; Tier-2 API macros (#LOADMEDIAPATH)
.include "../../Loader/APIMacros.s"

	*=$080E

	SEI
	CLD
	#LOADMEDIAPATH MEDIAPATH_BUF	; before anything else can reach $FF00
	JSR PROT_DisableDisplay
	JSR INIT
	JSR PROT_StartTalking

	LDX #<MEDIAPATH_BUF
	LDY #>MEDIAPATH_BUF
	JSR PROT_SetNameZ
	BCS ERROR_OPENING_FILE
	LDX #01				; Flags=read
	JSR PROT_OpenFile
	BCS ERROR_OPENING_FILE
	; ~125 ms. Not before PROT_StartTalking: the firmware waits 250 ms for
	; the handshake after the launch, and logs once that wait is over.
	JSR INIT_GFX
	JSR PROT_VideoStream
	BCS ERROR_OPENING_FILE

	; The stream runs. Ask for the header's marker.
STREAM_START
	BIT MODULATION_ADDRESS
	JSR DELAY12
	JSR RECV_HEADER

	LDX #3
-	LDA HEADER,X
	CMP MAGIC,X
	BNE BAD_FILE
	DEX
	BPL -
	LDA HEADER+4
	CMP #5
	BCC BAD_FILE
	CMP #51
	BCS BAD_FILE
	STA FPS
	LDA HEADER+5
	STA REMAIN
	LDA HEADER+6
	STA REMAIN+1

	JSR START_IRQ
	JSR ENABLEDISPLAY

NEXT_PICTURE
	LDA REMAIN
	ORA REMAIN+1
	BEQ PLAYED
	; The bitmap to fill is free once at most one finished picture waits:
	; the other two are that one and the one on the screen.
	; The exit keys are polled here: while the player waits for a free
	; bitmap, time it has to spare, and once a picture when it never waits.
-	#EXITKEY_POLL EXITKEY_WORK
	BCS STOPPED
	LDA QUEUED
	CMP #2
	BCS -
	LDA WBUF
	BEQ +
	CMP #1
	BEQ ++
	JSR RECV_B2
	JMP RECEIVED
+	JSR RECV_B0
	JMP RECEIVED
+	JSR RECV_B1
RECEIVED
	INC QUEUED			; one instruction: the IRQ may DEC it
	LDX WBUF
	INX
	CPX #3
	BNE +
	LDX #0
+	STX WBUF
	LDA REMAIN
	BNE +
	DEC REMAIN+1
+	DEC REMAIN
	JMP NEXT_PICTURE

STOPPED
	JMP CVD_DONE			; an exit key: leave the stream where it is

PLAYED
	; Show what is left, even before two pictures were ever queued, and leave
	; the last picture up for its period.
	LDA #0
	STA HOLD
-	LDA QUEUED
	BNE -
	LDA #0
	STA DUE
-	LDA DUE
	BEQ -
	JMP CVD_DONE

BAD_FILE
	; Not a CVD2 file: a red border for two seconds, then the normal end.
	LDA #$02
	STA $D020
	LDX #100
	JSR WAITFRAMES

; The firmware ends the stream VIDEO_TIMEOUT_MS (300 ms) after the last
; strobe. Only then does it listen for PROT_StartTalking again.
CVD_DONE
	SEI
	LDA #$00
	STA $D01A			; raster IRQ off
	ASL $D019
	DELAYFRAMES 20
	JSR PROT_StartTalking
	JSR PROT_CloseFile
	JSR PROT_ExitToMenu
CVD_DONE_HALT
	JMP CVD_DONE_HALT		; the firmware resets the C64

ERROR_OPENING_FILE
	; The session from PROT_StartTalking is still open: a command ends it.
	; EndTalking first would close it, and the firmware would ignore this.
	JSR PROT_ExitToMenu
ERROR_OPENING_FILE_HALT
	JMP ERROR_OPENING_FILE_HALT

WAITFRAMES
WF_FRAME
	LDY #$90
-	CPY $D012
	BNE -
	LDY #50
-	DEY
	BNE -
	DEX
	BNE WF_FRAME
	RTS

INIT
	LDA #$37
	STA $01
	LDA #$93
	JSR CHROUT
	LDA #$00
	STA $D020
	STA $D021			; 00 pixels: black
	JSR PROT_DisableInterrupts
	RTS

; Clear the three bitmaps, give every cell the picture's greys and show the
; blank bitmap 2 until the first picture.
INIT_GFX
	LDA #$00
	TAX
-
.for page = 0, page < 32, page = page + 1
	STA VIDEO_B0 + page * 256, X
	STA VIDEO_B1 + page * 256, X
	STA VIDEO_B2 + page * 256, X
.next
	INX
	BNE -
-	LDA #$BF			; 01 dark grey, 10 light grey
.for page = 0, page < 4, page = page + 1
	STA SCREEN_B0 + page * 256, X
	STA SCREEN_B1 + page * 256, X
	STA SCREEN_B2 + page * 256, X
.next
	LDA #$01			; 11 white
	STA $D800, X
	STA $D900, X
	STA $DA00, X
	STA $DB00, X
	INX
	BNE -
	LDA #$D8			; multicolour
	STA $D016
	LDA #$18			; screen at +$0400, bitmap at +$2000
	STA $D018
	LDA $DD00
	AND #%11111100
	ORA BANKBITS + 2
	STA $DD00
	RTS

.include "../../Loader/CartLibStream.s"

; Receive one picture into the bitmap whose character row 3 is at \1.
; Enters and leaves with a marker on the page lines.
RECV	.macro
	LDX #0
	LDA #CHUNKS_PER_PICTURE
	STA CHUNKS
chunk	LDA CARTRIDGE_BANK_VALUE	; the marker
	CMP #VIDEO_READY
	BEQ ready
	BIT MODULATION_ADDRESS		; the card is behind: ask again
	JSR DELAY12
	JMP chunk
ready	BIT MODULATION_ADDRESS		; byte 0 of the chunk
	LDY #CHUNK_STEPS
	NOP				; 16 cycles to the first read
	NOP
	NOP
	NOP
	NOP
step
.for p = 0, p < PAGES, p = p + 1
	LDA CARTRIDGE_BANK_VALUE
	BIT MODULATION_ADDRESS
	STA \1 + p * 256, X
	STA \1 + p * 256 + 1, X
.next
	INX
	INX
	DEY
	BEQ chunkend
	JMP step
chunkend
	DEC CHUNKS
	BEQ done
	JMP chunk
done	RTS
	.endm

RECV_B0
	#RECV VIDEO_B0 + PICTURE_OFFSET
RECV_B1
	#RECV VIDEO_B1 + PICTURE_OFFSET
RECV_B2
	#RECV VIDEO_B2 + PICTURE_OFFSET

; The header chunk into HEADER. Same marker handling as RECV.
RECV_HEADER
RH_MARKER
	LDA CARTRIDGE_BANK_VALUE
	CMP #VIDEO_READY
	BEQ RH_READY
	BIT MODULATION_ADDRESS
	JSR DELAY12
	JMP RH_MARKER
RH_READY
	BIT MODULATION_ADDRESS
	LDY #0
	NOP
	NOP
	NOP
	NOP
	NOP
-	LDA CARTRIDGE_BANK_VALUE
	BIT MODULATION_ADDRESS
	STA HEADER,Y			; 16 cycles to the next read
	INY
	CPY #VIDEO_CHUNK
	BNE -
	RTS

; JSR + RTS: 12 cycles.
DELAY12
	RTS

START_IRQ
	LDA #<IRQ_HANDLER
	STA $0314
	LDA #>IRQ_HANDLER
	STA $0315
	LDA #<NMI_HANDLER
	STA $0318
	LDA #>NMI_HANDLER
	STA $0319
	#EXITKEY_INIT EXITKEY_WORK
	LDA #$00
	STA QUEUED
	STA DUE
	STA ACC
	STA WBUF
	STA SBUF
	LDA #1
	STA HOLD
	LDA $D011			; raster compare bit 8 clear
	AND #$7F
	STA $D011
	LDA #RASTER_LINE
	STA $D012
	LDA #$01
	STA $D019			; drop a stale raster match
	STA $D01A
	CLI
	RTS

ENABLEDISPLAY
	LDA #$3B			; bitmap, display on, 25 rows, Y scroll 3
	STA $D011
	RTS

; Raster IRQ, through the KERNAL's $FF48 (A, X and Y on the stack).
IRQ_HANDLER
	ASL $D019
	LDA ACC
	CLC
	ADC FPS
	CMP #50
	BCC +
	SBC #50
	LDX #1
	STX DUE
+	STA ACC
	LDA DUE
	BEQ IRQ_END
	LDA HOLD			; show one once more than HOLD wait
	CMP QUEUED
	BCS IRQ_END
	LDX SBUF
	LDA $DD00
	AND #%11111100
	ORA BANKBITS,X
	STA $DD00
	INX
	CPX #3
	BNE +
	LDX #0
+	STX SBUF
	DEC QUEUED
	LDA #0
	STA DUE
	LDX HOLD			; the first picture: the schedule starts now
	BEQ IRQ_END
	STA HOLD
	STA ACC
IRQ_END
	JMP $EA81

; RESTORE: ignore.
NMI_HANDLER
	RTI

; $DD00 bits for VIC banks 0, 1 and 2.
BANKBITS
	.byte %11, %10, %01

MAGIC
	.byte $43, $56, $44, $32		; "CVD2"

FPS	.byte 0
HOLD	.byte 0				; 1 until the first picture is shown
REMAIN	.word 0				; pictures still to receive
WBUF	.byte 0				; bitmap being filled
SBUF	.byte 0				; bitmap shown next
EXITKEY_WORK
	.fill 3, 0

HEADER
	.fill VIDEO_CHUNK, 0

; Local copy of the media file path recovered from FILE_PATH_SHADOW ($FF00).
MEDIAPATH_BUF
	.fill FILE_PATH_SHADOW_MAX, 0

CVD_CODE_END

.if CVD_CODE_END > VIDEO_B0
	.error "CVD player overlaps bitmap 0"
.endif
