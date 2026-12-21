;===============================================
; APIMacros.s - Tier 2 API & File Operation Macros
;===============================================
; IRQHack64 high-level API abstraction macros
; These macros provide convenient wrappers around
; IRQHack64 cartridge API functions.
;
; Usage:
;   .include "APIMacros.s"
;   #GETFILEINFO FILE_INFO_BUFFER
;
; Created: 2025-12-28 (Sprint 2)
; Category: Tier 2 (Project Standard Macros)
;===============================================

;-----------------------------------------------
; GETFILEINFO - Get file information
;-----------------------------------------------
; Retrieves FAT directory entry for currently open file.
; Information includes file size, attributes, dates, etc.
;
; ARCHITECTURAL CONTRACT:
;   - Sets buffer pointer in ZP_IRQ_API_DATA_LO/HI
;   - Calls PROT_GetInfoForFile
;   - Returns 32-byte FAT directory entry
;   - Carry flag indicates success/failure
;
; Parameters:
;   \1 = Buffer address for FAT entry (must be 32+ bytes)
;
; Registers affected: A, Y
; Flags affected: N, Z, C (Carry clear = success, set = error)
; Bytes: ~13 bytes
;
; Example:
;   #GETFILEINFO FILEINFO_BUFFER
;   BCC info_read_ok
;   JMP error_handler
;   info_read_ok:
;   ; File size is at FILEINFO_BUFFER + 28..31 (4 bytes, little-endian)
;
; Replaces:
;   LDA #<FILEINFO_BUFFER
;   STA ZP_IRQ_API_DATA_LO
;   LDA #>FILEINFO_BUFFER
;   STA ZP_IRQ_API_DATA_HI
;   JSR PROT_GetInfoForFile
;
; Common usage: Plugins that need exact file size
;
; FAT Directory Entry Layout:
;   +00..10: Filename (8.3 format, space-padded)
;   +11: Attributes
;   +28..31: File size (32-bit little-endian)
;
; Notes:
;   - Must have file open first (PROT_OpenFile)
;   - File size extraction: LDA BUFFER+28/29/30/31
;-----------------------------------------------
GETFILEINFO .macro
	LDA #<\1
	STA ZP_IRQ_API_DATA_LO
	LDA #>\1
	STA ZP_IRQ_API_DATA_HI
	JSR PROT_GetInfoForFile
	.endm

;-----------------------------------------------
; SETADDR - Load a 2-byte address into a ZP pointer pair
;-----------------------------------------------
; Sets up a 16-bit zero page pointer to point to a given label.
;
; ARCHITECTURAL CONTRACT:
;   - Always writes low byte first, then high byte
;   - Uses immediate addressing mode (#<\1 / #>\1)
;   - Destination must be a zero page address pair (\2 and \2+1)
;
; Parameters:
;   \1 = source label (16-bit address)
;   \2 = destination ZP low byte (high byte is \2+1)
;
; Registers affected: A
; Flags affected: N, Z
; Bytes: 8 (LDA imm=2, STA zp=2, LDA imm=2, STA zp=2)
;
; Example:
;   #SETADDR GENERALBUFFER, ZP_IRQ_API_DATA_LO
;
; Replaces:
;   LDA #<GENERALBUFFER
;   STA ZP_IRQ_API_DATA_LO
;   LDA #>GENERALBUFFER
;   STA ZP_IRQ_API_DATA_HI
;
; Common usage: File API buffer setup, stream target setup
;-----------------------------------------------
SETADDR .macro
	LDA #<\1
	STA \2
	LDA #>\1
	STA \2 + 1
	.endm

;-----------------------------------------------
; LOADMEDIAPATH - Recover media file path from FILE_PATH_SHADOW into a buffer
;-----------------------------------------------
; The C64 menu writes the selected media file's absolute path to
; $033C and to FILE_PATH_SHADOW ($FF00) before invoking a plugin.
; The cart-loader launch sequence wipes $0002-$03FF and overwrites
; $033C-$043B with the LoaderStub, so by the time the plugin runs the path
; at $033C is gone. The shadow at $FF00 lives in RAM under the
; KERNAL ROM and survives the launch — IRQLoader/LoaderStub do not touch it,
; and 6502 writes to $E000-$FFFF always reach RAM regardless of $01.
;
; This macro briefly switches $01 to $35 (HIRAM=0) so reads from $FFxx return
; RAM, copies up to FILE_PATH_SHADOW_MAX bytes (or until a null terminator)
; into the supplied destination buffer, then restores $01.
;
; ARCHITECTURAL CONTRACT:
;   - Caller must hold IRQ disabled before invoking. PROT_StartTalking does
;     SEI + PROT_DisableInterrupts, so calling LOADMEDIAPATH after
;     PROT_StartTalking is safe.
;   - Destination buffer must be at least FILE_PATH_SHADOW_MAX bytes (64).
;   - Brief NMI exposure during banking switch: callers should ensure CIA2
;     timer NMIs are disabled (KILLCIA / PROT_DisableInterrupts already do).
;
; Parameters:
;   \1 = Destination buffer address (16-bit, plugin-local RAM)
;
; Registers affected: A, Y
;-----------------------------------------------
LOADMEDIAPATH .macro
	LDA $01
	PHA
	LDA #$35
	STA $01
	LDY #0
_lmp_copy
	LDA FILE_PATH_SHADOW, Y
	STA \1, Y
	BEQ _lmp_done
	INY
	CPY #FILE_PATH_SHADOW_MAX
	BNE _lmp_copy
_lmp_done
	PLA
	STA $01
	.endm

;===============================================
; End of APIMacros.s
;===============================================
; For display control, see existing functions:
;   - PROT_DisableDisplay (turn off screen)
;   - PROT_EnableDisplay (turn on screen)
; These are already efficient JSR calls and don't
; need macro wrappers.
;===============================================
