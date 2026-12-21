;----------------------------------------------------------------------------------------------------------
; High level interface to the EasySD cartridge.
;----------------------------------------------------------------------------------------------------------
; Opens, seeks and closes files, reads directories, launches programs and starts the streams.
; Each command to the cartridge will have
; A command byte
; <N bytes argument related to the command>
;
; A special location on cartridge rom is used to handshake and get the error status from the cartridge.
; This location is actually used to transfer stuff from cartridge to c64. Cartridge can set a value here
; between 00 and FF. There are more than one such location and its dependent on the loader on the eprom.
; One with a nifty locations is especially left for this interfaces purpose.
; Its on $80FF and its mirrored on ($81FF, $82FF and so on)
; While cartridge is idle waiting a command this location will always reflect the value of #$00
; While its processing stuff it will have a value of #$01
; Upon performing stuff the value will reflect the error status of the operation. #$80 will be the
; successful state.
;----------------------------------------------------------------------------------------------------------
.include "CartLib.s"

;------------- File functions ------------

;-----------------------------------------
; Registers In : None
; Registers Used : A
; Registers Out : A (Processing status)
;-----------------------------------------
PROT_WaitProcessing
	NOP
	NOP
	NOP
	NOP
	NOP
	NOP
	NOP
	NOP
	NOP
-
	LDA CARTRIDGE_BANK_VALUE
	BEQ -
	BPL +
	CLC
	RTS
+
	; An error code. The AVR puts a page on the lines in two halves, PORTD
	; and then PORTC 0.3 us later, so the read above can have caught only the
	; high nibble: $12 read as $10. The code stays for at least 1 ms
	; (HandleResponse), so a second read, 9 cycles later, has all of it.
	; SUCCESSFUL ($80) and the codes below $10 change one port only.
	LDA CARTRIDGE_BANK_VALUE
	SEC
	RTS

; Name of the file for the next PROT_OpenFile or PROT_InvokeWithName.
;-----------------------------------------
; Registers In : A (size of file name), X (low address of filename buffer), Y (high address of filename buffer)
; Registers Used : None
;-----------------------------------------
PROT_SetName
	STA KERNAL_FILENAME_LENGTH
	STX KERNAL_FILENAME_LOW
	STY KERNAL_FILENAME_HIGH
	RTS

;-----------------------------------------
; Registers In : X (low address), Y (high address) of a 0-terminated filename
; Registers Used : A, X, Y
; Registers Out : Carry clear = success, set = unterminated string
;-----------------------------------------
PROT_SetNameZ
	STX $06
	STY $07
	LDY #$00
-
	LDA ($06), Y
	BEQ +
	INY
	BNE -
	SEC
	RTS
+
	TYA
	PHA
	LDX $06
	LDY $07
	PLA
	JSR PROT_SetName
	CLC
	RTS

;-----------------------------------------
; Registers In : None
; Registers Used : A, X, Y
;-----------------------------------------
PROT_SendFileName
	LDA #BIT_PAUSE_SHORT
	STA BIT_PAUSE
	LDA KERNAL_FILENAME_LENGTH
	JSR PROT_Send
	LDX KERNAL_FILENAME_LENGTH
	BEQ +				; empty name: no payload, not 256 bytes
	LDY #$00
-
	LDA (KERNAL_FILENAME_LOW), Y
	JSR PROT_Send
	INY
	DEX
	BNE -
+	LDA #BIT_PAUSE_LONG
	STA BIT_PAUSE
	RTS

PROT_ProcessFileCommand	.macro
	JSR PROT_SendFileName
	JSR PROT_WaitProcessing
	.endm

; Opens the file named with PROT_SetName for reading
;-----------------------------------------
; Registers In : X (Opening mode: 1 = read, the only one)
; Registers Used : A, X, Y
; Registers Out : A (Status of operation)
;-----------------------------------------
PROT_OpenFile
	LDA #COMMAND_OPEN_FILE
	JSR PROT_Send
	TXA
	JSR PROT_Send ;Send flags

	PROT_ProcessFileCommand
	RTS

; Closes currently opened file
;-----------------------------------------
; Registers In : None
; Registers Used : A
; Registers Out : A (Status of operation)
;-----------------------------------------
PROT_CloseFile
	LDA #COMMAND_CLOSE_FILE
	JSR PROT_Send
	JSR PROT_WaitProcessing
	RTS

; Seeks currently opened file with an 16 bit positive value
;-----------------------------------------
; Setup :
; ZP_IRQ_API_SEEK_LO = $69
; ZP_IRQ_API_SEEK_HI = $6A
;-----------------------------------------
; Registers In  : X (Seek direction : 0 from beginning, 1 from current position, 2 from end position)
; Registers Out : None
;-----------------------------------------
PROT_SeekFile
	LDA #COMMAND_SEEK_FILE
	JSR PROT_Send
	TXA
	JSR PROT_Send
	LDA ZP_IRQ_API_SEEK_LO
	JSR PROT_Send
	LDA ZP_IRQ_API_SEEK_HI
	JSR PROT_Send
	JSR PROT_WaitProcessing
	RTS

; Setup :
; ZP_IRQ_API_DATA_LO = $69
; ZP_IRQ_API_DATA_HI = $6A
; Gets 256 byte data, first 32 bytes contain directoryEntry.
;  uint8_t  name[11];
;  uint8_t  attributes;
;  uint8_t  reservedNT;
;  uint8_t  creationTimeTenths;
;  /** Time file was created. */
;  uint16_t creationTime;
;  /** Date file was created. */
;  uint16_t creationDate;
;  uint16_t lastAccessDate;
;  uint16_t firstClusterHigh;
;  uint16_t firstClusterHigh;
;  /** Time of last write. File creation is considered a write. */
;  uint16_t lastWriteTime;
;  /** Date of last write. File creation is considered a write. */
;  uint16_t lastWriteDate;
;  /** Low word of this entry's first cluster number. */
;  uint16_t firstClusterLow;
;  /** 32-bit unsigned holding this file's size in bytes. */
;  uint32_t fileSize;
; -------------------------------------------------------------
; The most interesting and useful thing here is the fileSize of course.
; The display is off while the page comes in and as it was afterwards: a
; badline holds the NMI handler up to 43 cycles, past the AVR's next byte,
; which then lands in this byte's place. A and the carry are kept.

PROT_GetInfoForFile
	LDA VIC_CONTROL_1
	AND #VIC_DEN
	STA GIF_DISPLAY			; display state to restore
	JSR PROT_DisableDisplay		; badlines stop from the next frame
	LDA #COMMAND_GET_INFO_FOR_FILE
	JSR PROT_Send
	JSR PROT_WaitProcessing

	BPL +					; Check if command is not successful, if not just return
	LDA #$01
	STA ZP_IRQ_API_DATA_LENGTH
	JSR PROT_ReceiveFragment
+
	PHP
	PHA
	LDA GIF_DISPLAY
	BEQ +
	JSR PROT_EnableDisplay
+	PLA
	PLP
	RTS
GIF_DISPLAY	.byte 0

;----------- Directory functions ----------
; Setup
; ZP_IRQ_API_DATA_LO = $6C
; ZP_IRQ_API_DATA_HI = $6D
; ZP_IRQ_API_DATA_LENGTH = $6B
;-----------------------------------------
; Registers in : A (page), X (max number of entries)
; Registers used : A, X, Y
; Registers Out : carry set and A = error code on failure
;-----------------------------------------
PROT_ReadDirectory
	PHA
	LDA #COMMAND_READ_DIR
	JSR PROT_Send
	TXA
	JSR PROT_Send
	LDA ZP_IRQ_API_DATA_LENGTH
	JSR PROT_Send
	PLA
	JSR PROT_Send
	JSR PROT_WaitProcessing

	BPL +					; Check if command is not successful, if not just return
	JMP PROT_ReceiveFragment
+
	RTS

;-----------------------------------------
; Registers In : A (page index), X (row index on current page)
; Registers Used : A, X
; Registers Out : A (Status of operation)
;-----------------------------------------
PROT_ChangeDirectoryIndex
	PHA
	LDA #COMMAND_CHANGE_DIR_INDEX
	JSR PROT_Send
	PLA
	JSR PROT_Send
	TXA
	JSR PROT_Send
	JSR PROT_WaitProcessing
	RTS

; Caller should call PROT_SetName to set the path to the resource
;-----------------------------------------
; Registers In : X (Reserved)
; Registers Used : A, X, Y
; Registers Out : A (Status of operation)
;-----------------------------------------
PROT_InvokeWithName
	LDA #COMMAND_INVOKE_WITH_NAME
	JSR PROT_Send
	TXA
	JSR PROT_Send ;Send flags

	PROT_ProcessFileCommand
	RTS

;-----------------------------------------
; Registers In : A (page index), X (row index), Y (flags)
; Registers Used : A, X, Y
; Registers Out : A (Status of operation)
;-----------------------------------------
PROT_InvokeWithIndex
	PHA
	LDA #COMMAND_INVOKE_WITH_INDEX
	JSR PROT_Send
	PLA
	JSR PROT_Send ;Send page index
	TXA
	JSR PROT_Send ;Send row index
	TYA
	JSR PROT_Send ;Send flags

	JSR PROT_WaitProcessing
	RTS

; Sets up micro to stream content from current open file.
; 1. With the first command to micro it fills it's internal buffer
; 2. Waits for the receiver to send an interrupt for it's first streaming.
; 3. It streams bytes for each interrupt it receives. It refills its buffer when "forced buffered read interval" times data is streamed.
; 4. Upon receiving "forced buffered read interval" chunks receiver should wait for the sender's buffer to refill.
;-----------------------------------------
; Registers In : A (forced buffered read interval), X (Count of streamed bytes per chunk), Y (EOF pad byte)
; Registers Used : A, X, Y
; Registers Out : A (Status of operation)
;-----------------------------------------
PROT_Stream
	PHA
	LDA #COMMAND_STREAM
	JSR PROT_Send
	PLA
	JSR PROT_Send
	TXA
	JSR PROT_Send
	TYA
	JSR PROT_Send

	JSR PROT_WaitProcessing
	RTS

; Starts the video stream of the open file (CvdPlayer). Carry clear: every
; $DF00 strobe from now on puts the next byte on CARTRIDGE_BANK_VALUE, to be
; read at least 14 cycles later. Before every VIDEO_CHUNK bytes comes a
; marker, VIDEO_READY or, while the card is behind, anything else; strobe
; again until it is READY. The first strobe returns the first marker.
; The stream has no end: past the file it sends zeros. The firmware leaves
; it 300 ms after the last strobe, on SEL or on a C64 reset.
;-----------------------------------------
; Registers In : None
; Registers Used : A, X, Y
; Registers Out : A (Status of operation), carry set on error
;-----------------------------------------
PROT_VideoStream
	LDA #COMMAND_VIDEO_STREAM
	JSR PROT_Send
	JSR PROT_WaitProcessing
	RTS

; Ends talking and exits to menu
;-----------------------------------------
; Registers In : None
; Registers Used : A
; Registers Out : A (Status of operation)
;-----------------------------------------
PROT_ExitToMenu
	LDA #COMMAND_EXIT_TO_MENU
	JSR PROT_Send
	JSR PROT_WaitProcessing
	RTS

;-----------------------------------------
; Registers In : None
; Registers Used : A
;-----------------------------------------
PROT_DisableDisplay
	LDA VIC_CONTROL_1
	AND #$EF
	STA VIC_CONTROL_1

	RTS

;-----------------------------------------
; The VIC takes DEN over once a picture, in line $30: a picture that has begun
; stays up after PROT_DisableDisplay, and whatever is drawn then shows half
; done. PROT_HideDisplay returns when the last picture is over.
; Registers In : None
; Registers Used : A
;-----------------------------------------
PROT_HideDisplay
	JSR PROT_DisableDisplay

; Wait for the border below the picture: raster line 256 or later. From there
; it is at least 51 lines (3200 cycles) to the next picture.
; Registers Used : None
PROT_WaitBorder
	BIT VIC_CONTROL_1		; bit 7 = raster bit 8
	BPL PROT_WaitBorder
	RTS

;-----------------------------------------
; Registers In : None
; Registers Used : A
;-----------------------------------------
; Not in lines $31-$33: DEN set there opens the border without a character
; row fetched, a picture full of the byte at $3FFF.
PROT_EnableDisplay
	JSR PROT_WaitBorder
	LDA VIC_CONTROL_1
	ORA #VIC_DEN
	STA VIC_CONTROL_1
	RTS
