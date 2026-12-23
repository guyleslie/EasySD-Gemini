; EasySD menu: directory browser and launcher, EASYSD.PRG on the card.
; 31/07/2018 - Istanbul (IRQHack64)
;
; The firmware sends it when SEL is pressed. It reads directory pages through
; the cartridge library, asks the firmware to launch programs, and starts
; media files through /PLUGINS/<EXT>PLUGIN.PRG.

; --- Menu Constants ---
DIRLOAD_PAGES    = 3
DIRLOAD_TOTAL_BYTES = DIRLOAD_PAGES * 256
DIR_SENT_PAGE    = DIRLOAD + DIRLOAD_TOTAL_BYTES - 2	; the page the firmware sent
DIR_SENT_ROW     = DIRLOAD + DIRLOAD_TOTAL_BYTES - 1	; and the row for the cursor

; The cursor row and LIST_SUM + row, in RAM that a C64 reset and the next
; menu's transfer leave alone (see KEPT_ROW_OR_SENT).
KEPT_ROW         = $37FD
KEPT_CHECK       = $37FE

; --- Menu Zero Page Variables (User range $FB-$FE) ---
NAMELOW          = $FB
NAMEHIGH         = $FC
COLLOW           = $FD
COLHIGH          = $FE

; --- Menu RAM Variables ---
PATHBUFFER       = $033C ; the cassette buffer

DELAYFRAMES	.macro
	LDX #\1
	JSR WAITFRAMES
	.endm

* = $0801
	.word (+), 2015
	.null $9E, "2062"
+	.word 0

	*=$080E
	JMP MENU_START

; Read by the firmware before it sends this file (OpenMenuFromSdRoot in
; CartApi.cpp; build.py exports the offset): an EASYSD.PRG from another
; release, or one cut short, gets the start-up error screen instead.
MENU_SIGNATURE
	.enc "none"
	.text "EASYSD"
	.byte EASYSD_API_VERSION
	.word MENU_END			; end address: file size - 2 + $0801

MENU_START
	LDX #$FB
	TXS
	JSR PROT_DisableInterrupts
	JSR PROT_IgnoreRestore
	; Everything is drawn with the display off and shown when it is
	; finished. The launcher has just turned the display on.
	JSR PROT_HideDisplay

	LDA ZP_MENU_TITLE_SHOWN		; the title only once after power-up
	BNE _title_done
	JSR DISPLAYPETGRAPHICS
	JSR PROT_EnableDisplay
	DELAYFRAMES 75
	JSR PROT_HideDisplay
_title_done
	JSR LOAD_CUSTOM_CHARSET		; copy custom charset to $3800, then update $D018
	JSR DISPLAYSCREENGRAPHICS
	LDA #$80
	STA $028A		; RPTFLG: repeat only cursor/function keys (enables held UP/DOWN scrolling)
	JSR PROT_StartTalking
	LDA #DIR_PAGE_LAST		; open where the menu was left
	JSR READ_PAGE
	BCC _dir_ok
	LDA #$02			; red
	LDX #<MSG_SD_READ_ERR
	LDY #>MSG_SD_READ_ERR
	JSR STATUS_LINE
	JMP _after_mem_status
_dir_ok
	JSR DRAW_FIRST_PAGE
	JSR SHOW_MEMORY_STATUS
_after_mem_status
	JSR PROT_EnableDisplay

;Start of main loop
INPUT_GET
	JSR SCNKEY		; Call kernal's key scan routine
 	JSR GETIN		; Get the pressed key by the kernal routine
  	BEQ INPUT_GET		; If zero then no key is pressed so repeat
  	CMP #$2E		; IF it's a > character
  	BEQ NEXTPAGE		; Then continue to request next page from micro
  	CMP #$2C		; IF it's a < character
  	BEQ PREVPAGE 		; Then continue to request previous page from micro
	CMP #$1D		; IF it's cursor RIGHT
	BEQ NEXTPAGE		; Page forward
	CMP #$9D		; IF it's cursor LEFT
	BEQ PREVPAGE		; Page backward
  	CMP #$91		; IF it's cursor UP
  	BEQ UP			; Then continue iterate up in the menu
  	CMP #$11		; IF it's cursor DOWN
  	BEQ DOWN 		; Then continue iterate down in the menu
  	CMP #$0D		; IF it's ENTER character
  	BEQ ENTER		; Then launch the selected item
	JMP INPUT_GET		; If other key then leave control to the main loop

UP
	JSR STATUS_CLEAR
	LDX CURRENTROW		; X = current row
	BNE UP_MOVE			; X > 0 → normal move
	; --- at top of page (X=0) ---
	LDA CURPAGEINDEX		; on first page?
	BEQ UP_STOP			; yes → stop
	; has previous page → set flag, load prev page
	LDA #1
	STA CURSOR_GOTO_LAST		; signal NEWCONTENT: cursor to last item
	JMP EXECPREV
UP_STOP
	JMP INPUT_GET			; first page first item: stop
UP_MOVE
	JSR CLEARARROW
	DEX
	JSR SETCURRENTROWHEAD
	JSR SETARROW
	JSR SCROLL_DELAY
	JMP INPUT_GET

DOWN
	LDA CURPAGEITEMS
	BEQ INPUT_GET
	JSR STATUS_CLEAR
	LDX CURRENTROW		; X = current row
	INX				; tentative next row
	CPX CURPAGEITEMS		; at end of page?
	BNE DOWN_MOVE			; no → normal move
	; --- at page boundary ---
	LDA CURPAGEINDEX
	CLC
	ADC #1
	CMP PAGECOUNT			; CURPAGEINDEX+1 >= PAGECOUNT?
	BCS DOWN_STOP			; yes → last page, stop
	; has next page → load it (cursor to row 0)
	JMP NEXTPAGE
DOWN_STOP
	JMP INPUT_GET			; last page last item: stop
DOWN_MOVE
	DEX				; restore old row for CLEARARROW
	JSR CLEARARROW
	INX				; new row
	JSR SETCURRENTROWHEAD
	JSR SETARROW
	JSR SCROLL_DELAY
	JMP INPUT_GET

NEXTPAGE
	JSR STATUS_CLEAR
	LDX CURPAGEINDEX
	INX
	CPX PAGECOUNT
	BCC EXECNEXT	; BCC = unsigned less-than (6502 has no BLT)
	JMP INPUT_GET
EXECNEXT
	INC CURPAGEINDEX
	JMP CHANGEPAGE

PREVPAGE
	JSR STATUS_CLEAR
  	LDX CURPAGEINDEX
  	BNE EXECPREV
  	JMP INPUT_GET
EXECPREV
	DEC CURPAGEINDEX
CHANGEPAGE				; same directory: the header stays
	JSR PROT_HideDisplay
	JSR DOREADDIRECTORY
	JMP NEWCONTENT

ENTER

	JSR STATUS_CLEAR
	LDA CURPAGEITEMS
	BEQ INPUT_GET
	LDX CURRENTROW
	JSR ISDIRECTORY
	BNE NODIRECTORY
	JSR PROT_HideDisplay
	JMP ENTERDIR

; ------------------------------------------------------------
; PROT_GetCurrentPath
;   No input. Sends COMMAND_GET_PATH to Arduino, receives 256
;   bytes into PLUGIN_HEADER (safe 256-byte scratch buffer),
;   then copies first 64 bytes into PATHBUFFER.
;   On return: PATHBUFFER[0..63] = null-terminated current path.
;   Carry: clear on success, set on error.
;   Modifies: A, X, Y, ZP_IRQ_API_DATA_LO/HI, ZP_IRQ_API_DATA_LENGTH
; Note: PLUGIN_HEADER is used as the receive buffer to avoid
;   overwriting screen RAM that would occur if receiving to PATHBUFFER.
; The display is off while the page comes in and as it was afterwards:
;   a badline holds the NMI handler up to 43 cycles, past the AVR's next
;   byte, which then lands in this byte's place.
; ------------------------------------------------------------
PROT_GetCurrentPath
	LDA VIC_CONTROL_1
	AND #VIC_DEN
	PHA				; display state to restore
	JSR PROT_DisableDisplay		; badlines stop from the next frame
	LDA #COMMAND_GET_PATH
	JSR PROT_Send
	JSR PROT_WaitProcessing
	BCS _gcp_done
	JSR RECEIVE_PATH
	CLC
_gcp_done
	PLA				; keeps the carry
	BEQ +
	JSR PROT_EnableDisplay
+	RTS

RECEIVE_PATH
	LDA #<PLUGIN_HEADER
	STA ZP_IRQ_API_DATA_LO
	LDA #>PLUGIN_HEADER
	STA ZP_IRQ_API_DATA_HI
	; Receive 1 page (256 bytes): path in [0..63], rest zeros
	LDA #$01
	STA ZP_IRQ_API_DATA_LENGTH
	JSR PROT_ReceiveFragment
	; Copy first 64 bytes from PLUGIN_HEADER to PATHBUFFER
	LDY #0
_gcp_copy
	LDA PLUGIN_HEADER, Y
	STA PATHBUFFER, Y
	INY
	CPY #64
	BNE _gcp_copy
	RTS

; ------------------------------------------------------------
; SHOW_MEMORY_STATUS
;   Requests the formatted status string from the Arduino:
;   "   MCU SRAM:<bytes>B C64 STK:".
;   The C64 appends its live TSX stack headroom as "<bytes>B FREE".
;   Call with the display off: an NMI page receive is only stable without
;   badlines.
; ------------------------------------------------------------
SHOW_MEMORY_STATUS
	LDA #<PLUGIN_HEADER
	STA ZP_IRQ_API_DATA_LO
	LDA #>PLUGIN_HEADER
	STA ZP_IRQ_API_DATA_HI
	LDA #COMMAND_GET_MEMORY_STATUS
	JSR PROT_Send
	JSR PROT_WaitProcessing
	BPL _sms_done
	LDA #$01
	STA ZP_IRQ_API_DATA_LENGTH
	JSR PROT_ReceiveFragment
	TSX				; C64 stack headroom at the display point
	TXA
	JSR APPEND_STACK_HEADROOM
	LDA #$0B			; dark grey labels/delimiters
	LDX #<PLUGIN_HEADER
	LDY #>PLUGIN_HEADER
	JSR STATUS_LINE
	JSR STATUS_MEMORY_COLORS
_sms_done
	RTS

; Append the stack headroom in three digits and "B FREE" to PLUGIN_HEADER.
; Input: A = SP from TSX, below $FF. SP + 1 bytes can still be pushed.
APPEND_STACK_HEADROOM
	CLC
	ADC #$01
	STA STACKTMP
	LDY #$FF
-	INY
	LDA PLUGIN_HEADER,Y
	BNE -
	LDA STACKTMP
	LDX #100
	JSR APPEND_DIGIT
	LDX #10
	JSR APPEND_DIGIT
	LDX #1
	JSR APPEND_DIGIT
	LDX #$FF
-	INX
	LDA TXT_B_FREE,X
	STA PLUGIN_HEADER,Y
	INY
	CMP #$00
	BNE -
	RTS

; Append A / X as a digit at PLUGIN_HEADER,Y. Output: A = remainder
APPEND_DIGIT
	STX STACKTMP
	LDX #$30			; '0'
	SEC
-	CMP STACKTMP
	BCC +
	SBC STACKTMP
	INX
	BNE -
+	PHA
	TXA
	STA PLUGIN_HEADER,Y
	INY
	PLA
	RTS

STATUS_MEMORY_COLORS
	LDX #$00			; 0 = label, 1 = numeric value
	LDY #$03			; skip frame decoration/hidden alignment bytes
_smc_loop
	LDA ($06),Y
	BEQ _smc_done
	CMP #$3A			; ':'
	BEQ _smc_value
	CPX #$00
	BEQ _smc_next
	PHA
	LDA #$03			; cyan: numeric values plus B suffix
	STA $DBC0,Y
	PLA
	CMP #$42			; 'B' ends the value field
	BNE _smc_next
	LDX #$00
	BEQ _smc_next
_smc_value
	LDX #$01
	BNE _smc_next
_smc_next
	INY
	CPY #$25			; 37 = same bound as STATUS_LINE
	BNE _smc_loop
_smc_done
	RTS

; ------------------------------------------------------------
; ExtractLastDirname
;   Input : PATHBUFFER contains null-terminated path (e.g. "/GAMES/ACTION")
;   Output: NAMELOW/NAMEHIGH point to last component ("ACTION\0")
;   Modifies: A, X, Y
;   Note: call only for non-root paths (where PATHBUFFER[1] != 0)
; ------------------------------------------------------------
ExtractLastDirname
	; Scan for last '/' in PATHBUFFER, save its position in X
	LDY #0
	LDX #0			; X = position of last slash found
_eld_scan
	LDA PATHBUFFER, Y
	BEQ _eld_done
	CMP #$2F		; '/'
	BNE _eld_next
	TYA
	TAX			; save slash position
_eld_next
	INY
	BNE _eld_scan		; safe since path < 255 chars
_eld_done
	; X = position of last '/', INX points past it (first char of last component)
	INX
	TXA
	CLC
	ADC #<PATHBUFFER
	STA NAMELOW
	LDA #>PATHBUFFER
	ADC #0
	STA NAMEHIGH
	RTS

ENTERDIR
	; Byte 31 is the type, never part of a name. Use the same row as
	; the listing, including ".." and names with identical previews.
	LDA CURPAGEINDEX
	LDX CURRENTROW
	JSR PROT_ChangeDirectoryIndex
	BCS CHANGEDIRFAIL
	; Reset page index — new directory always starts at page 0.
	; Without this, a stale CURPAGEINDEX causes startingIndex > count on
	; the Arduino, producing a uint8_t underflow → C64 gets CURPAGEITEMS=245
	; → PRINTPAGE loops 245 times → stack corruption → grey screen.
	LDA #0
	STA CURPAGEINDEX
	DELAYFRAMES 2
	JSR DOREADDIRECTORY
	JSR PRINTDIRHEADER
	JMP NEWCONTENT

; Read page A into DIRLOAD. Display off. Carry set on error.
READ_PAGE
	LDX #<DIRLOAD
	STX ZP_IRQ_API_DATA_LO
	LDX #>DIRLOAD
	STX ZP_IRQ_API_DATA_HI
	LDX #DIRLOAD_PAGES
	STX ZP_IRQ_API_DATA_LENGTH
	LDX #MAXDIRITEMS
	JMP PROT_ReadDirectory

; Read page CURPAGEINDEX and sum it up. Display off.
DOREADDIRECTORY
	LDA CURPAGEINDEX
	JSR READ_PAGE
	BCC _page_ok
	LDA #$02			; red
	LDX #<MSG_SD_READ_ERR
	LDY #>MSG_SD_READ_ERR
	JSR STATUS_LINE
_page_ok
	; fall through

; Sum up the page read last: 16 bits, all of DIRLOAD but the last byte of
; each 256, so without DIR_SENT_ROW. ~8 ms.
SUM_LIST
	LDA #0
	TAY
	LDX #$FF
_sl_loop
	CLC
	ADC DIRLOAD-1,X
	BCC +
	INY
	CLC
+	ADC DIRLOAD+255,X
	BCC +
	INY
	CLC
+	ADC DIRLOAD+511,X
	BCC +
	INY
+	DEX
	BNE _sl_loop
	STA LIST_SUM
	STY LIST_SUM+1
	RTS

; The firmware learns the cursor row from a launch only. After a SEL in the
; menu the row kept in RAM is the right one; it counts if it was kept with
; the same list. Output: X = row for the cursor, Changed: A
KEPT_ROW_OR_SENT
	LDX DIR_SENT_ROW
	LDA KEPT_ROW
	CMP CURPAGEITEMS
	BCS _kr_sent
	CLC
	ADC LIST_SUM
	CMP KEPT_CHECK
	BNE _kr_sent
	LDA LIST_SUM+1
	CMP KEPT_CHECK+1
	BNE _kr_sent
	LDX KEPT_ROW
_kr_sent
	RTS

CHANGEDIRFAIL
	LDA #$02			; red
	LDX #<MSG_CD_ERROR
	LDY #>MSG_CD_ERROR
	JSR STATUS_LINE
	JSR PROT_EnableDisplay
	JMP INPUT_GET
NODIRECTORY				; A = entry type, from ISDIRECTORY
	CMP #ENTRY_TYPE_PRG
	BEQ PROGRAM
	CMP #ENTRY_TYPE_CRT
	BEQ PROGRAM
	CMP #ENTRY_TYPE_WAV
	BEQ META_WAV
	CMP #ENTRY_TYPE_CVD
	BEQ META_CVD
	CMP #ENTRY_TYPE_SID
	BEQ META_SID

	JMP UNKNOWNFILE
META_WAV
	LDX #PLUGIN_EXT_WAV
	BNE PLUGIN			; always
META_SID
	LDX #PLUGIN_EXT_SID
	BNE PLUGIN			; always
META_CVD
	LDX #PLUGIN_EXT_CVD
PLUGIN
	; Every media type runs through /PLUGINS/<EXT>PLUGIN.PRG. The firmware
	; opens it at launch and answers ERR_PLUGIN_NOT_FOUND when it is not
	; there; the name is built for every type so SHOW_ERROR can print it.
	JSR SET_PLUGIN_NAME

	; Ask for the complete name of this row. The launch wipes PATHBUFFER
	; but the RAM under the KERNAL survives for LOADMEDIAPATH.
	JSR PROT_HideDisplay
	LDA #COMMAND_GET_MEDIA_PATH
	JSR PROT_Send
	LDA CURPAGEINDEX
	JSR PROT_Send
	LDA CURRENTROW
	JSR PROT_Send
	JSR PROT_WaitProcessing
	BCS LAUNCH_FAILED
	JSR RECEIVE_PATH
	LDY #FILE_PATH_SHADOW_MAX-1
-	LDA PATHBUFFER,Y
	STA FILE_PATH_SHADOW,Y
	DEY
	BPL -
	LDX #<PLUGINNAME
	LDY #>PLUGINNAME
	JSR PROT_SetNameZ
	JSR PREPARE_LAUNCH_DISPLAY	; clobbers X: load the flags after it
	LDX #$01
	JSR PROT_InvokeWithName
	BCS LAUNCH_FAILED
	JMP *

UNKNOWNFILE
	LDA #$02			; red
	LDX #<MSG_UNSUPPORTED_FILE
	LDY #>MSG_UNSUPPORTED_FILE
	JSR STATUS_LINE
	JMP INPUT_GET

PROGRAM
	; A Koala picture saved as a PRG goes to KOAPLUGIN.PRG, which the
	; firmware sends along with it. Name it for a plugin error.
	LDX #PLUGIN_EXT_KOA
	JSR SET_PLUGIN_NAME
	JSR PREPARE_LAUNCH_DISPLAY
	LDA CURPAGEINDEX
	LDX CURRENTROW
	LDY #$01		; flags: autorun
	JSR PROT_InvokeWithIndex
	BCS LAUNCH_FAILED
	JMP *			; the firmware resets the C64 into the loader

; ------------------------------------------------------------
; LAUNCH_FAILED
;   Entered with carry set and A = error code from an invoke. The firmware
;   refused the launch, so the menu session is still open, but
;   PREPARE_LAUNCH_DISPLAY has already wiped the screen: redraw the frame,
;   the header and the cached page, put the cursor back on the chosen
;   entry and name the failure on the status line.
; ------------------------------------------------------------
LAUNCH_FAILED
	STA LAUNCH_ERROR
	LDA CURRENTROW			; PRINTPAGE moves CURRENTROW while it draws
	STA LAUNCH_ROW
	JSR DISPLAYSCREENGRAPHICS
	JSR PRINTDIRHEADER
	JSR PRINTPAGE
	LDX LAUNCH_ROW
	JSR SETCURRENTROWHEAD
	JSR SETARROW
	LDA LAUNCH_ERROR
	JSR SHOW_ERROR
	JSR PROT_EnableDisplay
	CLI
	JMP INPUT_GET

; ------------------------------------------------------------
; SHOW_ERROR
;   A = error code (PROT_WaitProcessing, carry set). Prints its text in red
;   on the status line, built in PLUGIN_HEADER: plugin errors append the
;   plugin file name from PLUGINNAME, unknown codes their value in hex.
; ------------------------------------------------------------
SHOW_ERROR
	STA LAUNCH_ERROR
	LDX #ERROR_TEXT_COUNT-1
_se_find
	CMP ERROR_TEXT_CODES,X
	BEQ _se_text
	DEX
	BNE _se_find			; X = 0: the fallback text
_se_text
	LDA ERROR_TEXT_LO,X
	STA $06
	LDA ERROR_TEXT_HI,X
	STA $07
	LDY #$FF
_se_copy
	INY
	LDA ($06),Y
	STA PLUGIN_HEADER,Y
	BNE _se_copy
	TXA
	BEQ _se_hex
	LDA LAUNCH_ERROR
	CMP #ERR_PLUGIN_NOT_FOUND
	BEQ _se_plugin
	CMP #ERR_PLUGIN_DAMAGED
	BNE _se_show
_se_plugin
	LDX #9				; past "/PLUGINS/"
_se_name
	LDA PLUGINNAME,X
	BEQ _se_end
	CMP #$61			; lowercase extension -> uppercase
	BCC +
	AND #$DF
+	STA PLUGIN_HEADER,Y
	INX
	INY
	BNE _se_name
_se_hex
	LDA LAUNCH_ERROR
	LSR
	LSR
	LSR
	LSR
	JSR _se_digit
	LDA LAUNCH_ERROR
	AND #$0F
	JSR _se_digit
_se_end
	LDA #$00
	STA PLUGIN_HEADER,Y
_se_show
	LDA #$02			; red
	LDX #<PLUGIN_HEADER
	LDY #>PLUGIN_HEADER
	JMP STATUS_LINE
_se_digit
	CMP #10
	BCC +
	ADC #$36			; carry set: 10..15 -> 'A'..'F'
	BNE ++
+	ORA #$30
+	STA PLUGIN_HEADER,Y
	INY
	RTS

; Prints a 0-terminated string (X=lo, Y=hi) to bottom status line (row 24)
; Internal: write string X/Y to bottom line ($07C0), pad remainder with spaces.
;           Saves string ptr in $06/$07.
SL_WRITE
	STX $06
	STY $07
	LDY #$03			; col 0-2 = frame decoration, skip
_slw_copy
	LDA ($06), Y
	BEQ _slw_pad
	STA $07C0, Y
	INY
	CPY #$25			; 37 = stop before col 37-39 (frame, 3-char margin)
	BNE _slw_copy
	RTS
_slw_pad
	LDA #$20
_slw_padloop
	STA $07C0, Y
	INY
	CPY #$25			; 37
	BNE _slw_padloop
	RTS

; Internal: color non-space chars of string at $06/$07 in bottom line
;           color RAM ($DBC0) with color A. Uses no ZP temps: color in X, index in Y.
SL_COLOR
	TAX				; save color in X — avoids $FB-$FE (used by nav)
	LDY #$00
_slc_loop
	LDA ($06), Y
	BEQ _slc_done
	CMP #$20			; space = skip
	BEQ _slc_next
	TXA				; color
	STA $DBC0, Y
_slc_next
	INY
	CPY #$25			; 37 = same bound as SL_WRITE
	BNE _slc_loop
_slc_done
	RTS

; Print string X/Y (lo/hi) to bottom status line with color A.
; Chars $20 (space) are left uncolored; only non-space text gets the color.
STATUS_LINE
	PHA				; save color — SL_WRITE clobbers A
	JSR SL_WRITE
	PLA				; restore color
	JMP SL_COLOR

; Clear bottom status text area, preserving the frame columns. Every key
; handler starts here, in the border below the picture: what it draws next,
; the cursor in its new row, is done before the beam is back.
STATUS_CLEAR
	JSR PROT_WaitBorder
	LDY #$03
	LDA #$20
_sclr_loop
	STA $07C0, Y
	INY
	CPY #$25
	BNE _sclr_loop
	RTS

; Hide the display and blank screen/color RAM for a launch.
PREPARE_LAUNCH_DISPLAY
	JSR PROT_HideDisplay
	LDX #$00
	LDA #$20
_pld_screen
	STA $0400, X
	STA $0500, X
	STA $0600, X
	STA $0700, X
	INX
	BNE _pld_screen
	LDX #$00
	LDA #$00
_pld_color
	STA $D800, X
	STA $D900, X
	STA $DA00, X
	STA $DB00, X
	INX
	BNE _pld_color
	RTS

NEWCONTENT
; Draw the page just read, with the display still off, then show it.
	JSR PRINTPAGE		; filenames + decorations + scroll indicators
	LDA CURSOR_GOTO_LAST	; cursor to last item? (UP across page boundary)
	BEQ _nc_first
	LDA #0
	STA CURSOR_GOTO_LAST
	LDX CURPAGEITEMS
	BEQ _nc_first		; guard: 0 items → cursor to row 0, avoid DEX underflow
	DEX			; last item index
	JMP _nc_setcursor
_nc_first
	LDX #0
_nc_setcursor
	JSR SETCURRENTROWHEAD
	JSR SETARROW
	JSR PROT_EnableDisplay

	CLI
	JMP INPUT_GET

DRAW_FIRST_PAGE
	; The first page of a new menu: the firmware chose it, where the last
	; menu was left. Drawn with the display still off: the header reads the
	; path, which must not come in with badlines (PROT_GetCurrentPath).
	LDA DIR_SENT_PAGE
	STA CURPAGEINDEX
	JSR PRINTDIRHEADER	; 1. directory header row
	JSR PRINTPAGE		; 2. filenames + decorations
	JSR SUM_LIST
	JSR KEPT_ROW_OR_SENT	; 3. the cursor
	JSR SETCURRENTROWHEAD
	JMP SETARROW

WAITFRAMES
FD
	LDY #$90
-
	CPY $D012
	BNE -
	LDY #50
-
	DEY
	BNE -

	DEX
	BNE FD
	RTS

ISDIRECTORY
	LDA NAMESLO, X
	STA NAMELOW
	LDA NAMESHI, X
	STA NAMEHIGH
	LDY #31			; byte 31 = metadata type, ENTRY_TYPE_*
	LDA (NAMELOW), Y
	CMP #ENTRY_TYPE_DIR
	RTS

SETARROW 	; Input : X (current row), Changed : A, Y, NAMELOW, NAMEHIGH
	STX KEPT_ROW		; for the next menu
	TXA
	CLC
	ADC LIST_SUM
	STA KEPT_CHECK
	LDA LIST_SUM+1
	STA KEPT_CHECK+1
	; Pre-compute screen/color COLHIGH for fast swapping
	LDA COLHIGH
	PHA			; Save original for restore at end
	STA NAMELOW		; $FB = screen COLHIGH (temp)
	CLC
	ADC #$D4
	STA NAMEHIGH		; $FC = color COLHIGH (temp)
	; Draw white solid block cursor at col 2
	LDY #$00
	LDA #$A0		; Reversed space (solid block)
	STA (COLLOW),Y
	; Draw $40 char at col 3
	INY
	LDA #$40
	STA (COLLOW),Y
	; Set cursor + $40 colors to white in color RAM
	LDA NAMEHIGH
	STA COLHIGH
	LDY #$00
	LDA #$01
	STA (COLLOW),Y		; col 2 = white
	INY
	STA (COLLOW),Y		; col 3 = white
	; Switch back to screen RAM
	LDA NAMELOW
	STA COLHIGH
	; Reverse + color all chars (cols 4-35), incl. spaces ($20→$A0 solid block)
	LDY #$02
_SETARR_LOOP
	LDA (COLLOW),Y		; Read screen code
	ORA #$80		; Reverse (space $20→$A0, others: set bit 7)
	STA (COLLOW),Y		; Write to screen RAM
	LDA NAMEHIGH		; Switch to color RAM
	STA COLHIGH
	LDA #$01		; White
	STA (COLLOW),Y
	LDA NAMELOW		; Switch back to screen RAM
	STA COLHIGH
	INY
	CPY #$21		; col 33 = last extension char (end of reversed area)
	BNE _SETARR_LOOP
	; Restore original COLHIGH
	PLA
	STA COLHIGH
	RTS

CLEARARROW	; Input : X (current row), Changed : A, Y
	; Un-reverse screen codes for cols 4-35
	LDY #$02
_CLRARR_UNREV
	LDA (COLLOW),Y
	AND #$7F
	STA (COLLOW),Y
	INY
	CPY #$21		; col 33 = last extension char
	BNE _CLRARR_UNREV
	; Restore decoration based on position (X = current row)
	; (first item is now the dir header, all file items use middle or last style)
	LDY #$00
	INX
	CPX CURPAGEITEMS	; Last item? (X+1 == count)
	PHP			; Save Z flag
	DEX			; Restore X
	PLP			; Restore Z from CPX
	BEQ _CLRARR_LAST
	; Middle: vertical line + space
	LDA #$5D
	STA (COLLOW),Y		; col 2 = |
	INY
	LDA #$20
	STA (COLLOW),Y		; col 3 = space
	JMP _CLRARR_COLORS
_CLRARR_LAST
	; Last: reversed space + space
	LDA #$A0
	STA (COLLOW),Y		; col 2
	INY
	LDA #$20
	STA (COLLOW),Y		; col 3
_CLRARR_COLORS
	; Set colors: cols 2-3 = white, cols 4-35 = dark grey
	LDA COLHIGH
	PHA
	CLC
	ADC #$D4
	STA COLHIGH
	LDY #$00
	LDA #$01		; White for decoration
	STA (COLLOW),Y		; col 2
	INY
	STA (COLLOW),Y		; col 3
	INY
	LDA #$0B		; Dark grey for filename
_CLRARR_COL
	STA (COLLOW),Y
	INY
	CPY #$26		; col 38 = last content col
	BNE _CLRARR_COL
	; Restore screen RAM pointer
	PLA
	STA COLHIGH
	RTS

SETCURRENTROW	; Input : X (current row), Changed : None
	PHA
	STX CURRENTROW
	TXA
	PHA
	ASL
	TAX
	LDA COLS+2,X
	STA COLLOW
	INX
	LDA COLS+2,X
	STA COLHIGH
	PLA
	TAX
	PLA
	RTS

SETCURRENTROWHEAD ; Input : X (current row), Changed : None
	PHA
	STX CURRENTROW
	TXA
	PHA
	ASL
	TAX
	LDA COLS+2,X
	CLC
	SBC #01
	STA COLLOW
	INX
	LDA COLS+2,X
	STA COLHIGH
	PLA
	TAX
	PLA
	RTS

; ------------------------------------------------------------
; PRINTASCIIFILENAME - one entry of the directory listing
; ------------------------------------------------------------
; Columns, from COLLOW/HIGH: the name at 0-25, without the extension of a
; file, 2 spaces, the type in three letters at 28-30, spaces to 35.
; The entry (32 bytes, NAMELOW/HIGH) is a 0-terminated ASCII name and, in
; byte 31, its ENTRY_TYPE_*.
; Changes: A, Y, ZP_MENU_STEM_END
; ------------------------------------------------------------
PRINTASCIIFILENAME
	TXA
	PHA
	LDY #31
	LDA (NAMELOW),Y
	LDX #TYPE_COUNT-1
_paf_type
	CMP TYPE_CODES,X
	BEQ _paf_label
	DEX
	BNE _paf_type			; X = 0: "???"
_paf_label
	PHA				; the type
	LDY #28
	LDA TYPE_LETTER1,X
	STA (COLLOW),Y
	INY
	LDA TYPE_LETTER2,X
	STA (COLLOW),Y
	INY
	LDA TYPE_LETTER3,X
	STA (COLLOW),Y
	INY
	LDA #$20
_paf_tail
	STA (COLLOW),Y
	INY
	CPY #36
	BNE _paf_tail

	; The name ends at its last dot, a folder's name at none. A dot in
	; front begins the name.
	LDY #26
	STY ZP_MENU_STEM_END
	PLA
	CMP #ENTRY_TYPE_DIR
	BEQ _paf_print
	LDY #1
_paf_dot
	LDA (NAMELOW),Y
	BEQ _paf_print
	CMP #$2E			; '.'
	BNE +
	STY ZP_MENU_STEM_END
+	INY
	CPY #31
	BNE _paf_dot
_paf_print
	LDY #0
_paf_stem
	CPY #26
	BCS _paf_pad
	CPY ZP_MENU_STEM_END
	BCS _paf_pad
	LDA (NAMELOW),Y
	BEQ _paf_pad
	JSR ASCII_TO_SCREEN
	STA (COLLOW),Y
	INY
	BNE _paf_stem			; always
_paf_pad
	LDA #$20
-	STA (COLLOW),Y
	INY
	CPY #28
	BCC -
	PLA
	TAX
	RTS

; "???" for ENTRY_TYPE_FILE and any other type; the letters are the same in
; ASCII and in the screen codes of the mixed-case charset.
TYPE_CODES	.byte ENTRY_TYPE_FILE, ENTRY_TYPE_DIR, ENTRY_TYPE_PRG, ENTRY_TYPE_CRT, ENTRY_TYPE_WAV, ENTRY_TYPE_CVD, ENTRY_TYPE_SID
TYPE_COUNT = * - TYPE_CODES
	.enc "none"
TYPE_LETTER1	.text "?DPCWCS"
TYPE_LETTER2	.text "?IRRAVI"
TYPE_LETTER3	.text "?RGTVDD"

; ASCII to screen code. Changes: A
ASCII_TO_SCREEN
	CMP #$40		; '@'?
	BEQ _paf_at
	CMP #$41		; < 'A' ($20-$3F: space, digits, punct)?
	BCC _paf_cret		; as-is
	CMP #$5B		; < '[' ($41-$5A uppercase A-Z)?
	BCC _paf_cret		; uppercase: screen code = ASCII value
	CMP #$60		; < '`' ($5B-$5F: [ \ ] ^ _)?
	BCC _paf_sym
	CMP #$7B		; < '{' ($61-$7A lowercase a-z)?
	BCS _paf_cret		; >= $7B: as-is
	SEC
	SBC #$60		; lowercase -> screen $01-$1A
	RTS
_paf_sym
	SEC
	SBC #$40		; $5B-$5F -> screen $1B-$1F
	RTS
_paf_at
	LDA #$00		; '@' -> screen $00
_paf_cret
	RTS

CLEARLINE	; Input : None, Changed: Y, A
	LDY #$00
	LDA #$20
ICLEARLINE
	STA (COLLOW), Y
	INY
	CPY #$24		; 36 chars (col 3 to col 38)
	BNE ICLEARLINE
	RTS

PRINTPAGE	; Input : None, Changed : A, X, Y
	LDA CURPAGENAMELOW
	STA NAMELOW
	LDA CURPAGENAMEHIGH
	STA NAMEHIGH

	LDX #$00
	; Guard: skip print loop entirely when CURPAGEITEMS=0
	; Without this, the do-while loop executes 256 times (X wraps 1..255..0)
	CPX CURPAGEITEMS
	BEQ FINISH
SETCOL
	JSR SETCURRENTROW

	; Print filename using ASCII to screen code conversion
	; Filenames are ASCII from the SD-backed directory listing.
	; .TEXT in 64tass stores these strings in ASCII encoding.
	JSR PRINTASCIIFILENAME

	INX
	CPX CURPAGEITEMS
	BEQ FINISH
	LDA NAMELOW
	CLC
	ADC #$20		; advance by 32 (MAXFILENAMELENGTH)
	STA NAMELOW
	BCC NEXTFILE
	INC NAMEHIGH
NEXTFILE
	JMP SETCOL
FINISH
	CPX #$15		; 21 = MAXDIRITEMS
	BEQ ACTUALFINISH
	JSR SETCURRENTROW
	JSR CLEARLINE
	INX
	CLV
	BVC FINISH

ACTUALFINISH
	JSR DRAWDECORATIONS
	JMP DRAW_SCROLL_INDICATORS

; ------------------------------------------------------------
; DRAWDECORATIONS - Draw col 2-3 decorations for all menu rows
; First item:  reversed space ($A0) + horizontal line ($40), white
; Middle items: vertical line ($5D) + space, white
; Last item:   reversed space ($A0) + space, white
; Empty rows:  space + space, dark grey
; ------------------------------------------------------------
DRAWDECORATIONS
	LDX #$00
_DDEC_LOOP
	CPX #$15		; 21 = MAXDIRITEMS
	BEQ _DDEC_DONE
	JSR SETCURRENTROWHEAD	; COLLOW = col 2 of row X
	CPX CURPAGEITEMS
	BCS _DDEC_EMPTY		; >= item count -> empty row
	; Active item - determine middle or last
	; (first item is now the dir header, all file items use middle or last style)
	LDY #$00
	INX
	CPX CURPAGEITEMS	; Last item? (X+1 == count)
	PHP			; Save Z flag
	DEX			; Restore X
	PLP			; Restore Z from CPX
	BEQ _DDEC_LAST
	; Middle: vertical line + space, white
	LDA #$5D
	STA (COLLOW),Y		; col 2 = |
	INY
	LDA #$20
	STA (COLLOW),Y		; col 3 = space
	LDA #$01		; White
	BNE _DDEC_SETCOL	; Always taken
_DDEC_LAST
	; Last: reversed space + space, white
	LDA #$A0
	STA (COLLOW),Y		; col 2
	INY
	LDA #$20
	STA (COLLOW),Y		; col 3 = space
	LDA #$01		; White
	BNE _DDEC_SETCOL	; Always taken
_DDEC_EMPTY
	; Empty row: space + space, dark grey
	LDY #$00
	LDA #$20
	STA (COLLOW),Y
	INY
	STA (COLLOW),Y
	LDA #$0B		; Dark grey
_DDEC_SETCOL
	; Set color for col 2-3 (decoration, A = color value), then dark grey
	; for the entire filename area (cols 4-38).  Without this, the filename
	; area keeps whatever color the PETMATE background wrote, which can be
	; white for some rows — causing the first filename character to appear
	; white after a page load.
	STA NAMELOW		; Temp: save decoration color
	LDA COLHIGH
	PHA
	CLC
	ADC #$D4
	STA COLHIGH		; -> color RAM
	LDY #$00
	LDA NAMELOW
	STA (COLLOW),Y		; col 2 color (decoration)
	INY
	STA (COLLOW),Y		; col 3 color (decoration)
	INY			; Y=2 = col 4, first filename character
	LDA #$0B		; dark grey for all filename chars
_DDEC_NAMECOL
	STA (COLLOW),Y
	INY
	CPY #$26		; stop at Y=$26 (covers cols 4-38 = Y 2-37)
	BNE _DDEC_NAMECOL
	PLA
	STA COLHIGH		; -> screen RAM
	INX
	JMP _DDEC_LOOP
_DDEC_DONE
	RTS

; ------------------------------------------------------------
; DRAW_SCROLL_INDICATORS
; Called after PRINTPAGE to overlay scroll hints on rows 2 and 22.
; Row 2,  cols 35-38 ($0473): "MORE" if previous pages exist
; Row 22, cols 35-38 ($0793): "MORE" if next pages exist
;   M=$4D  O=$4F  R=$52  E=$45 (uppercase C64 screen codes)
;   Color: green ($05) via color RAM $D873 / $DB93
; Clobbers: A, Y
; ------------------------------------------------------------
DRAW_SCROLL_INDICATORS
	LDA PAGECOUNT
	CMP #1
	BEQ _dsi_done		; single page -> nothing to show

	; --- MORE on row 2, when previous page exists ---
	LDA CURPAGEINDEX
	BEQ _dsi_check_below
	LDA #$4D
	STA $0473		; M
	LDA #$4F
	STA $0474		; O
	LDA #$52
	STA $0475		; R
	LDA #$45
	STA $0476		; E
	LDA #$05		; green
	LDY #3
_dsi_up_col
	STA $D873,Y
	DEY
	BPL _dsi_up_col

_dsi_check_below
	; --- MORE on row 22, when next page exists ---
	LDA CURPAGEINDEX
	CLC
	ADC #1
	CMP PAGECOUNT		; CURPAGEINDEX+1 >= PAGECOUNT?
	BCS _dsi_done		; on last page -> nothing
	LDA #$4D
	STA $0793		; M
	LDA #$4F
	STA $0794		; O
	LDA #$52
	STA $0795		; R
	LDA #$45
	STA $0796		; E
	LDA #$05		; green
	LDY #3
_dsi_down_col
	STA $DB93,Y
	DEY
	BPL _dsi_down_col

_dsi_done
	RTS

; ------------------------------------------------------------
; LOAD_CUSTOM_CHARSET
; Copies CUSTOM_CHARSET (2KB, from CharPad binary export) to RAM at $3800-$3FFF.
; VIC bank 0, slot 7 = $3800 → $D018 already set to ORA #$0E by DISPLAYSCREENGRAPHICS.
; Must be called before screen is enabled (during init, display blanked).
; Clobbers: A, X
; ------------------------------------------------------------
LOAD_CUSTOM_CHARSET
	LDX #0
-
	.for page = 0, page < $800, page += $100
	LDA CUSTOM_CHARSET + page,X
	STA $3800 + page,X
	.next
	INX
	BNE -
	RTS

; ------------------------------------------------------------
; PRINTDIRHEADER — print current dir on header row (row 1)
; Format: ■─/DIRNAME─■  (all inversed, white)
;         at root: ■─/ROOT─■
; Screen row 1: $0428-$044F  col2=$042A  col4=$042C
; Uses: NAMELOW/NAMEHIGH ($FB/$FC)
; ------------------------------------------------------------
PRINTDIRHEADER
	; ■ at col 1 (decoration adjacent to left frame)
	LDA #$A0
	STA $0429
	; ─ at col 2
	LDA #$40
	STA $042A
	; / reversed at col 3 (start of inverted area)
	LDA #$AF		; $2F|$80
	STA $042B

	; Read current path directly here (stable behavior from the proven flow).
	JSR PROT_GetCurrentPath
	; Check if at root: PATHBUFFER[1] == 0 means path is just "/"
	LDA PATHBUFFER+1
	BNE _pdh_subdir

	; At root: write "ROOT" reversed at col 4-7
	LDA #$D2		; R ($52|$80)
	STA $042C
	LDA #$CF		; O ($4F|$80)
	STA $042D
	LDA #$CF		; O
	STA $042E
	LDA #$D4		; T ($54|$80)
	STA $042F
	LDY #$04		; Y=4 -> place frame end at col 8-9
	JMP _pdh_done_copy

_pdh_subdir
	; Extract last directory component from PATHBUFFER
	; NAMELOW/NAMEHIGH will point to it after the call
	JSR ExtractLastDirname

	LDY #$00
_pdh_copy
	LDA (NAMELOW), Y
	BEQ _pdh_done_copy
	JSR ASCII_TO_SCREEN
	ORA #$80		; reverse video
	STA $042C, Y		; col 4+Y
	INY
	CPY #$12		; max 18 chars (leaves room for ─■ before col 26)
	BCC _pdh_copy

_pdh_done_copy
	; ─■ normal after dirname
	LDA #$40		; ─ normal
	STA $042C, Y
	INY
	LDA #$A0		; ■ normal
	STA $042C, Y
	INY
	; fill rest with spaces up to col 25
	LDA #$20
_pdh_fill_sub
	CPY #$15		; stop before col 26 ($042C+20=col24+...)
	BCS _pdh_colors
	STA $042C, Y
	INY
	BNE _pdh_fill_sub

_pdh_colors
	; color RAM for row 1 cols 1..38 = $D829..$D84E → all white
	LDA #$01
	LDY #$00
_pdh_col
	STA $D829, Y
	INY
	CPY #$26		; 38 chars
	BNE _pdh_col
	RTS

DISPLAYPETGRAPHICS
	LDX #<CHARDATA
	LDY #>CHARDATA
	JMP DRAW_PICTURE

DISPLAYSCREENGRAPHICS
	; Point VIC charset to $3800 (bank 0 slot 7) — custom charset loaded there by LOAD_CUSTOM_CHARSET
	LDA $D018
	AND #$F0		; preserve screen memory bits (upper nybble), clear charset bits
	ORA #$0E		; slot 7 → $3800-$3FFF in VIC bank 0
	STA $D018
	LDX #<PRGSCREENDATA
	LDY #>PRGSCREENDATA

; X/Y = border colour, background colour, 1000 screen codes, 1000 colours.
; Copies four whole pages each: the 24 bytes past a screen are not shown.
DRAW_PICTURE
	STX $FB
	STY $FC
	LDY #0
	LDA ($FB),Y
	STA $D020
	INY
	LDA ($FB),Y
	STA $D021
	LDA #2
	JSR _dp_advance
	LDA #$04		; $0400
	JSR _dp_copy
	DEC $FC			; the copy went on 1024 bytes, the colours
	LDA #256-24		; begin after 1000
	JSR _dp_advance
	LDA #$D8		; $D800
_dp_copy
	STA $FE
	LDY #0
	STY $FD
	LDX #4
-	LDA ($FB),Y
	STA ($FD),Y
	INY
	BNE -
	INC $FC
	INC $FE
	DEX
	BNE -
	RTS
_dp_advance
	CLC
	ADC $FB
	STA $FB
	BCC +
	INC $FC
+	RTS

CURRENTROW	.BYTE 0
LIST_SUM	.WORD 0		; of the page in DIRLOAD (SUM_LIST)
LAUNCH_ROW	.BYTE 0		; LAUNCH_FAILED: cursor row of the refused entry
LAUNCH_ERROR	.BYTE 0		; LAUNCH_FAILED / SHOW_ERROR: error code
CURSOR_GOTO_LAST .BYTE 0	; 1 = place cursor at last item after page load (UP across page boundary)
CURPAGENAMELOW	.BYTE <GAMELIST
CURPAGENAMEHIGH .BYTE >GAMELIST
STACKTMP	.BYTE 0

COLS
	.WORD $042B, $0453, $047B, $04A3, $04CB, $04F3, $051B, $0543, $056B, $0593
	.WORD $05BB, $05E3, $060B, $0633, $065B, $0683, $06AB, $06D3, $06FB, $0723
	.WORD $074B, $0773, $079B, $07C3, $0803

MAXFILENAMELENGTH = 32
MAXDIRITEMS = 21
-       = GAMELIST + range(0, MAXDIRITEMS * MAXFILENAMELENGTH, MAXFILENAMELENGTH)
NAMESLO   .byte <(-)
NAMESHI   .byte >(-)

.include "../../Loader/CartLibStream.s"
.include "Filename.s"

PRGSCREENDATA
	; Generated from PETMATE petmate frame.asm by build.py (lowercase/uppercase charset)
	.binary "../../build/menu.bin"

CURPAGEINDEX	.BYTE 0

; Directory metadata and entries buffer
; IMPORTANT: CURPAGEITEMS and PAGECOUNT must be immediately before GAMELIST
; because DIRLOAD = GAMELIST - 2 points to CURPAGEITEMS
CURPAGEITEMS	.BYTE 0
PAGECOUNT		.BYTE 0
GAMELIST
DIRLOAD = GAMELIST - 2
; READ_PAGE receives DIRLOAD_PAGES whole pages starting at DIRLOAD:
; the 2-byte CURPAGEITEMS/PAGECOUNT header, 21 entries of 32 bytes, zeros and
; DIR_SENT_PAGE/DIR_SENT_ROW in the last two bytes.
	.FILL (DIRLOAD_TOTAL_BYTES - 2), 0

CHARDATA
	.BYTE $0C, $00

	.BYTE	$A0, $A0, $A0, $A0, $C2, $A0, $A0, $A0, $A0, $A0, $C2, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $C2, $A0, $D1, $A0, $A0, $A0, $C2, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $C2, $A0
	.BYTE	$A0, $A0, $A0, $A0, $C2, $A0, $69, $5F, $A0, $A0, $CA, $C9, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $D5, $C0, $C0, $F3, $A0, $C2, $A0, $A0, $A0, $C2, $A0, $A0, $A0, $A0, $A0, $A0, $D5, $CB, $A0
	.BYTE	$A0, $A0, $A0, $A0, $C2, $69, $20, $20, $5F, $A0, $D7, $EB, $C3, $C3, $C3, $D1, $C3, $C3, $C3, $C3, $F2, $CB, $D7, $A0, $C2, $A0, $CA, $C3, $C3, $C3, $F3, $A0, $D7, $A0, $A0, $A0, $A0, $C2, $D7, $A0
	.BYTE	$A0, $A0, $69, $20, $20, $20, $E9, $DF, $20, $20, $20, $20, $20, $20, $5F, $E0, $69, $20, $20, $20, $20, $20, $20, $20, $20, $20, $5F, $D7, $A0, $69, $20, $20, $20, $20, $C3, $D1, $C3, $F1, $C3, $C3
	.BYTE	$A0, $A0, $20, $E9, $E3, $E3, $E3, $A0, $20, $A0, $A0, $A0, $A0, $DF, $20, $20, $20, $E9, $A0, $A0, $A0, $DF, $5F, $A0, $A0, $DF, $20, $5F, $69, $20, $E9, $A0, $A0, $20, $A0, $C2, $A0, $A0, $A0, $A0
	.BYTE	$C3, $C3, $20, $A0, $A0, $A0, $A0, $69, $20, $76, $A0, $A0, $A0, $A0, $DF, $20, $20, $A0, $A0, $A0, $A0, $A0, $DF, $5F, $A0, $A0, $DF, $20, $20, $E9, $A0, $A0, $69, $20, $C3, $F1, $C3, $C3, $C3, $C3
	.BYTE	$A0, $69, $20, $A0, $A0, $20, $20, $20, $20, $76, $A0, $A0, $5F, $A0, $A0, $DF, $20, $5F, $A0, $A0, $DF, $20, $20, $20, $5F, $A0, $A0, $DF, $E9, $A0, $A0, $69, $20, $E9, $A0, $A0, $A0, $A0, $A0, $A0
	.BYTE	$69, $20, $20, $A0, $A0, $A0, $A0, $A0, $A0, $76, $A0, $A0, $20, $5F, $A0, $A0, $DF, $20, $5F, $A0, $A0, $DF, $20, $20, $20, $5F, $A0, $A0, $A0, $A0, $69, $20, $E9, $A0, $A0, $A0, $A0, $A0, $A0, $C2
	.BYTE	$20, $E9, $20, $A0, $A0, $A0, $A0, $A0, $20, $76, $A0, $A0, $A0, $DF, $5F, $A0, $A0, $DF, $20, $5F, $A0, $A0, $DF, $20, $20, $20, $5F, $A0, $A0, $69, $20, $20, $20, $20, $20, $20, $A0, $5F, $D7, $C2
	.BYTE	$20, $5F, $20, $A0, $A0, $A0, $A0, $A0, $20, $76, $A0, $A0, $A0, $A0, $DF, $5F, $A0, $A0, $DF, $20, $5F, $A0, $A0, $DF, $20, $20, $20, $A0, $A0, $20, $E9, $A0, $69, $76, $A0, $A0, $DF, $A0, $5F, $CA
	.BYTE	$DF, $20, $20, $A0, $A0, $20, $20, $20, $20, $76, $A0, $A0, $20, $20, $20, $20, $5F, $A0, $A0, $DF, $20, $5F, $A0, $A0, $DF, $20, $20, $A0, $69, $E9, $A0, $69, $20, $76, $A0, $20, $5F, $DF, $20, $5F
	.BYTE	$A0, $DF, $20, $A0, $A0, $20, $20, $5F, $A0, $76, $A0, $A0, $76, $A0, $A0, $A0, $DF, $5F, $A0, $A0, $DF, $5F, $A0, $A0, $A0, $76, $75, $69, $E9, $A0, $69, $E9, $A0, $76, $A0, $E1, $DF, $5F, $DF, $20
	.BYTE	$C3, $C3, $20, $A0, $A0, $A0, $A0, $DF, $5F, $76, $A0, $A0, $76, $A0, $A0, $A0, $A0, $DF, $5F, $A0, $A0, $DF, $5F, $A0, $A0, $76, $75, $DF, $5F, $A0, $DF, $5F, $A0, $76, $A0, $E1, $A0, $20, $A0, $20
	.BYTE	$A0, $A0, $20, $E4, $E4, $E4, $E4, $A0, $20, $20, $20, $20, $20, $20, $20, $20, $20, $20, $20, $20, $20, $20, $20, $A0, $20, $20, $20, $A0, $DF, $5F, $A0, $DF, $20, $76, $A0, $20, $20, $20, $A0, $20
	.BYTE	$A0, $A0, $DF, $20, $20, $20, $5F, $69, $20, $20, $20, $E9, $C2, $E0, $E0, $E0, $A0, $C2, $A0, $A0, $D7, $A0, $A0, $C2, $A0, $DF, $20, $5F, $A0, $20, $5F, $A0, $DF, $76, $A0, $20, $20, $E9, $69, $20
	.BYTE	$A0, $A0, $A0, $C2, $A0, $DF, $20, $20, $E9, $A0, $A0, $E0, $C2, $E0, $E0, $A0, $A0, $C2, $A0, $A0, $A0, $A0, $D5, $F3, $A0, $A0, $DF, $20, $20, $20, $E9, $A0, $69, $76, $A0, $A0, $A0, $69, $A0, $E9
	.BYTE	$A0, $A0, $A0, $C2, $A0, $A0, $DF, $E9, $A0, $A0, $A0, $E0, $CA, $C0, $C0, $C9, $A0, $C2, $A0, $A0, $A0, $A0, $D1, $C2, $A0, $A0, $A0, $69, $20, $E9, $A0, $69, $20, $20, $20, $20, $20, $20, $E9, $A0
	.BYTE	$A0, $A0, $A0, $C2, $A0, $A0, $A0, $A0, $A0, $A0, $E0, $A0, $A0, $A0, $A0, $C2, $A0, $C2, $A0, $A0, $A0, $A0, $A0, $EB, $D1, $A0, $69, $20, $E9, $A0, $69, $A0, $E9, $A0, $C2, $A0, $A0, $A0, $A0, $A0
	.BYTE	$A0, $A0, $A0, $C2, $A0, $A0, $A0, $A0, $D7, $A0, $A0, $D1, $C3, $C3, $C3, $DB, $C3, $CB, $A0, $A0, $A0, $A0, $A0, $C2, $A0, $69, $20, $E9, $A0, $69, $20, $E9, $A0, $A0, $C2, $A0, $A0, $A0, $D5, $C3
	.BYTE	$A0, $A0, $A0, $CA, $C0, $F2, $C3, $C3, $C9, $A0, $A0, $A0, $A0, $A0, $A0, $C2, $A0, $A0, $A0, $A0, $A0, $D1, $C3, $F3, $69, $20, $20, $20, $20, $20, $E9, $A0, $A0, $A0, $C2, $A0, $A0, $A0, $C2, $A0
	.BYTE	$20, $C3, $C9, $A0, $A0, $C2, $20, $49, $C2, $A0, $A0, $A0, $A0, $A0, $A0, $D1, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $C2, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $C2, $A0, $A0, $A0, $C2, $A0
	.BYTE	$A0, $A0, $C2, $A0, $A0, $C2, $4A, $20, $C2, $A0, $A0, $A0, $A0, $A0, $A0, $C2, $A0, $A0, $D7, $A0, $A0, $A0, $A0, $D1, $A0, $A0, $A0, $20, $20, $20, $A0, $A0, $20, $20, $20, $20, $20, $20, $20, $A0
	.BYTE	$A0, $A0, $C2, $A0, $A0, $C2, $A0, $A0, $C2, $A0, $A0, $A0, $A0, $A0, $A0, $CA, $C0, $C0, $C0, $C0, $C0, $C0, $C0, $C0, $C0, $C0, $A0, $02, $19, $20, $C0, $20, $09, $2E, $12, $2E, $0F, $0E, $20, $C0
	.BYTE	$C3, $C3, $D1, $C3, $C3, $CB, $A0, $A0, $C2, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $20, $20, $20, $A0, $A0, $20, $20, $20, $20, $20, $20, $20, $A0
	.BYTE	$87, $86, $98, $D7, $86, $85, $92, $8F, $C2, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $A0, $C2, $A0, $A0, $A0, $A0, $A0, $A0, $A0

	.BYTE	$0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C, $0F, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C, $0C, $0C, $0C
	.BYTE	$0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0F, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0F, $0C, $0C, $0C
	.BYTE	$0C, $0C, $0C, $0C, $0C, $0C, $0E, $0C, $0C, $0B, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C, $0C, $0C, $0C
	.BYTE	$0B, $0B, $0B, $0E, $0E, $0E, $06, $03, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $0C, $0C, $0C, $0C, $0C, $0E, $0E, $0C, $0E, $0C, $0C, $0C, $0C, $0C, $0C
	.BYTE	$0F, $0C, $0E, $03, $03, $03, $03, $03, $0E, $03, $03, $03, $03, $03, $0C, $0C, $0E, $03, $03, $03, $03, $03, $03, $03, $03, $03, $0C, $0C, $0C, $0C, $03, $03, $03, $0E, $0C, $0C, $0C, $0C, $0C, $0C
	.BYTE	$0C, $0C, $0E, $0D, $0D, $0D, $0D, $0D, $0E, $0D, $0D, $0D, $0D, $0D, $0D, $0E, $0E, $0D, $0D, $0D, $0D, $0D, $0D, $0D, $0D, $0D, $0D, $0C, $0C, $0D, $0D, $0D, $0D, $0E, $0C, $0C, $0C, $0C, $0C, $0C
	.BYTE	$0C, $0C, $0E, $07, $07, $0E, $0E, $0E, $0E, $07, $07, $07, $07, $07, $07, $07, $0E, $07, $07, $07, $07, $0E, $0E, $0E, $07, $07, $07, $07, $07, $07, $07, $07, $0E, $0B, $0B, $0B, $0B, $0B, $0B, $0B
	.BYTE	$0C, $0E, $0B, $0F, $0F, $00, $00, $00, $00, $0F, $0F, $0F, $0E, $0F, $0F, $0F, $0F, $0E, $0F, $0F, $0F, $0F, $0E, $0E, $0E, $0F, $0F, $0F, $0F, $0F, $0F, $0E, $0C, $0C, $0F, $0C, $0B, $0C, $0F, $0C
	.BYTE	$0C, $0C, $0B, $01, $01, $01, $01, $01, $0E, $01, $01, $01, $01, $01, $01, $01, $01, $01, $0E, $01, $01, $01, $01, $0E, $0E, $0E, $01, $01, $01, $01, $01, $0E, $0E, $0E, $0E, $0E, $00, $0C, $0C, $0C
	.BYTE	$0C, $0B, $0B, $0A, $0A, $0A, $0A, $0A, $0E, $0A, $0A, $0A, $0A, $0A, $0A, $0A, $0A, $0A, $0A, $0E, $0A, $0A, $0A, $0A, $0E, $06, $06, $0A, $0A, $01, $01, $01, $01, $01, $01, $01, $01, $00, $0C, $0C
	.BYTE	$0C, $0E, $0B, $02, $02, $0E, $0E, $0E, $0E, $02, $02, $02, $0E, $0E, $0E, $0E, $02, $02, $02, $02, $0E, $02, $02, $02, $02, $0E, $06, $02, $02, $01, $01, $01, $01, $01, $01, $01, $01, $01, $01, $0C
	.BYTE	$0C, $0C, $0E, $04, $04, $0E, $0E, $0C, $0C, $04, $04, $04, $0C, $0C, $0C, $0C, $0C, $04, $04, $04, $04, $04, $04, $04, $04, $0C, $0C, $04, $01, $01, $01, $0C, $0C, $01, $01, $0C, $0C, $01, $01, $0C
	.BYTE	$0C, $0C, $0E, $0E, $0E, $0E, $0E, $0E, $0B, $0E, $0E, $0E, $0B, $0B, $0B, $0B, $0B, $0B, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $0B, $0B, $0E, $03, $03, $03, $0B, $0B, $03, $03, $0B, $0B, $0B, $03, $0C
	.BYTE	$0C, $0C, $0E, $06, $06, $06, $06, $06, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $00, $0E, $06, $06, $06, $06, $0E, $0E, $0E, $01, $0E, $0E, $01, $01, $01, $0E, $0C
	.BYTE	$0C, $0C, $0C, $0E, $0E, $0E, $0B, $06, $0E, $0E, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C, $0C, $0C, $0C, $0E, $06, $06, $01, $0E, $0E, $0E, $0E, $0E, $01, $01, $0E, $0E, $0C
	.BYTE	$0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $01, $01, $01, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $0E, $00, $0C
	.BYTE	$0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0E, $0E, $0E, $01, $01, $01, $01, $01, $01, $0C, $0C
	.BYTE	$0B, $0B, $0B, $0C, $0B, $0B, $0B, $0B, $0B, $0B, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $06, $06, $06, $00, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C
	.BYTE	$0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $06, $06, $06, $0E, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C
	.BYTE	$0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C, $0C, $0C, $0C, $0E, $0E, $0E, $0E, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C
	.BYTE	$0C, $0C, $0C, $0C, $0C, $0C, $0C, $0F, $0C, $0B, $0C, $0C, $0F, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C
	.BYTE	$0C, $0C, $0C, $0C, $0F, $0C, $0F, $0C, $0C, $0B, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C, $0C, $0C, $0C, $00, $0C, $0C, $0C, $0C, $00, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C
	.BYTE	$0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0B, $0B, $0B, $0B, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $00, $01, $01, $0C, $0C, $0C, $01, $01, $01, $01, $01, $01, $0C, $0C
	.BYTE	$0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C, $0C, $0C, $0F, $0C, $0C, $0C, $0B, $0C, $0C, $0C, $0C, $0C, $0C, $00, $0C, $0C, $0C, $0C, $00, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C
	.BYTE	$0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0C, $0B, $0C, $0C, $0C

; ------------------------------------------------------------
; UI strings (0-terminated)
;
; ASCII, which the custom mixed-case charset shows as uppercase; the
; "screen" encoding would turn them lowercase. SL_WRITE skips the first
; three bytes (frame columns) and stops at column 37, so a status text has
; 34 visible characters: STATUSMSG fails the build past that.
; ------------------------------------------------------------
.enc "none"

STATUSMSG .macro
	.cerror len(\1) > 34, "status line text longer than 34 characters: ", \1
	.text "   ", \1
	.byte 0
	.endm

TXT_B_FREE
	.null "B FREE"
MSG_SD_READ_ERR
	#STATUSMSG "SD READ ERROR"
MSG_CD_ERROR
	#STATUSMSG "CANNOT OPEN THE FOLDER"
MSG_UNSUPPORTED_FILE
	#STATUSMSG "FILE TYPE NOT SUPPORTED"

; SHOW_ERROR texts by error code. Entry 0 is the fallback for codes with no
; text: the code follows in hex. Plugin errors get the plugin file name
; (at most "XXXPLUGIN.PRG", 13 characters) appended.
ERROR_TEXT_CODES
	.byte 0, ERR_FILE_NOT_FOUND, ERR_FILE_CANNOT_BE_OPENED
	.byte ERR_CANT_SEEK, ERR_INVALID_ARGUMENT, ERR_DIR_NOT_FOUND, ERR_INVALID_CONTENT
	.byte ERR_PLUGIN_NOT_FOUND, ERR_PLUGIN_DAMAGED, ERR_UNSUPPORTED_CRT, ERR_PATH_TOO_LONG
	.byte ERR_UNSUPPORTED_WAV, ERR_UNSUPPORTED_SID
ERROR_TEXT_LO
	.byte <MSG_ERR_OTHER, <MSG_ERR_NOT_FOUND, <MSG_ERR_NO_OPEN
	.byte <MSG_SD_READ_ERR, <MSG_ERR_STALE, <MSG_ERR_NO_FOLDER, <MSG_ERR_CONTENT
	.byte <MSG_ERR_NO_PLUGIN, <MSG_ERR_BAD_PLUGIN, <MSG_ERR_CRT, <MSG_ERR_PATH
	.byte <MSG_ERR_WAV, <MSG_ERR_SID
ERROR_TEXT_HI
	.byte >MSG_ERR_OTHER, >MSG_ERR_NOT_FOUND, >MSG_ERR_NO_OPEN
	.byte >MSG_SD_READ_ERR, >MSG_ERR_STALE, >MSG_ERR_NO_FOLDER, >MSG_ERR_CONTENT
	.byte >MSG_ERR_NO_PLUGIN, >MSG_ERR_BAD_PLUGIN, >MSG_ERR_CRT, >MSG_ERR_PATH
	.byte >MSG_ERR_WAV, >MSG_ERR_SID
ERROR_TEXT_COUNT = ERROR_TEXT_LO - ERROR_TEXT_CODES
	.cerror ERROR_TEXT_HI - ERROR_TEXT_LO != ERROR_TEXT_COUNT, "error text tables out of step"
	.cerror ERROR_TEXT_LO - ERROR_TEXT_CODES != ERROR_TEXT_COUNT, "error text tables out of step"

MSG_ERR_OTHER
	#STATUSMSG "LAUNCH FAILED, ERROR $"
	.cerror len("LAUNCH FAILED, ERROR $") + 2 > 34, "fallback text too long for the code"
MSG_ERR_NOT_FOUND
	#STATUSMSG "FILE NOT FOUND"
MSG_ERR_NO_OPEN
	#STATUSMSG "CANNOT OPEN THE FILE"
MSG_ERR_STALE
	#STATUSMSG "FILE LIST OUT OF DATE"
MSG_ERR_NO_FOLDER
	#STATUSMSG "FOLDER NOT FOUND"
MSG_ERR_CONTENT
	#STATUSMSG "FILE IS DAMAGED OR NOT SUPPORTED"
MSG_ERR_NO_PLUGIN
	#STATUSMSG "PLUGIN MISSING: "
	.cerror len("PLUGIN MISSING: ") + 13 > 34, "plugin text too long for the name"
MSG_ERR_BAD_PLUGIN
	#STATUSMSG "PLUGIN DAMAGED: "
	.cerror len("PLUGIN DAMAGED: ") + 13 > 34, "plugin text too long for the name"
MSG_ERR_PATH
	#STATUSMSG "MEDIA PATH LONGER THAN 63 BYTES"
MSG_ERR_CRT
	#STATUSMSG "CRT TYPE NOT SUPPORTED"
MSG_ERR_WAV
	#STATUSMSG "NEEDS AN 8-BIT MONO 11 KHZ WAV"
MSG_ERR_SID
	#STATUSMSG "SID TYPE NOT SUPPORTED"

; Protocol scratch buffer used by PROT_GetCurrentPath.
PLUGIN_HEADER
	.FILL 256

; Scroll rate limiter: ~88 ms busy-wait (PAL ~985kHz: 70 × 250 × 5 = 87500 cycles);
; STATUS_CLEAR waits out the rest of 100 ms.
; Called after UP/DOWN single-row scroll to limit continuous-scroll to ~10 rows/sec.
SCROLL_DELAY
	LDX #70
_sd_outer
	LDY #250
_sd_inner
	DEY
	BNE _sd_inner
	DEX
	BNE _sd_outer
	RTS

; Custom charset data (2KB, standard C64 mixed-case layout).
; LOAD_CUSTOM_CHARSET copies this to $3800-$3FFF (VIC bank 0, slot 7) at startup.
CUSTOM_CHARSET
	.binary "mixed case chars.bin"
MENU_END
	.cerror * > $3800, "menu overlaps the charset copy at $3800"
	.cerror * + 255 > KEPT_ROW, "the menu's transfer, whole pages, overwrites KEPT_ROW"

