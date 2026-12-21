;===============================================
; SystemMacros.s - Tier 1 Base System Macros
;===============================================
; IRQHack64 foundational macro library
; These macros form the architectural foundation and
; establish contracts for hardware access patterns.
;
; Usage:
;   .include "SystemMacros.s"
;   #SETBANK PP_CONFIG_RAM_ON_ROM
;
; Created: 2025-12-27 (Sprint 1)
; Category: Tier 1 (Sacred - Globally Consistent)
;===============================================

;-----------------------------------------------
; SETBANK - Set processor port memory configuration
;-----------------------------------------------
; Configures C64 memory banking via processor port ($01).
; Controls visibility of RAM, ROM (BASIC/KERNAL), and I/O.
;
; ARCHITECTURAL CONTRACT:
;   - Uses only predefined configuration constants
;   - Immediate mode only (no computed values)
;   - Affects global memory map
;
; Parameters:
;   \1 = Configuration value (must be constant):
;        PP_CONFIG_RAM_ON_ROM   ($35) - RAM + I/O visible
;        PP_CONFIG_DEFAULT      ($37) - BASIC + KERNAL + I/O (default)
;
; Registers affected: A
; Flags affected: N, Z
; Bytes: 4 (LDA imm = 2, STA zp = 2)
;
; Example:
;   #SETBANK PP_CONFIG_RAM_ON_ROM   ; RAM under the ROMs
;   #SETBANK PP_CONFIG_DEFAULT      ; Restore default
;
; Replaces:
;   LDA #\1
;   STA PROCESSOR_PORT
;
; Warning: Changing bank configuration affects interrupt handlers!
;          Always restore original configuration when done.
;-----------------------------------------------
SETBANK .macro
	LDA #\1
	STA PROCESSOR_PORT
	.endm

;-----------------------------------------------
; WAIT_TRANSFER_DONE - Spin until NMI DMA transfer completes
;-----------------------------------------------
; Polls ZP_IRQ_STATE_WAITHANDLE bit 6, which the NMI receive handler sets
; (via ORA #$40) once all expected bytes have been delivered to RAM.
; Uses BIT so the accumulator is preserved across the wait.
;
; PRECONDITION: CLV must be called before this macro so the loop is entered
;               on the first iteration (V starts clear).
;
; Registers affected: N, V, Z flags (from BIT); A unchanged
;-----------------------------------------------
WAIT_TRANSFER_DONE .macro
-
	BIT ZP_IRQ_STATE_WAITHANDLE   ; V = bit 6: 0=still receiving, 1=all done
	BVC -                         ; loop while transfer incomplete
	.endm

;-----------------------------------------------
; EXITKEY_INIT / EXITKEY_POLL - Leave a plugin with a key
;-----------------------------------------------
; RUN/STOP, SPACE or RETURN, read straight from the CIA1 keyboard matrix:
; no KERNAL and no IRQ. A key that is already down at the first polls (the
; RETURN that launched the plugin) counts only once it has been up.
;
; Rows 0 and 7 stay selected on $DC00 between polls, so the usual poll is
; one read of $DC01: 19 cycles, nothing written. Only when one of the three
; columns is low does it look row by row: the other keys on those columns
; (F1, CRSR DOWN, the left arrow) and a joystick in port 1, which pulls the
; same lines whatever row is selected, are not exit keys.
;
; Parameters:
;   \1 = 3 bytes of plugin RAM: +0 zero when armed, +1 and +2 scratch
;
; EXITKEY_INIT: CIA1 port A out (rows 0 and 7 low), port B in, not armed.
; EXITKEY_POLL: carry set when one of the keys went down. Uses A only.
;
; Matrix: RETURN is row 0 (PA0) column 1 (PB1); SPACE and RUN/STOP are
; row 7 (PA7) columns 4 and 7.
;-----------------------------------------------
EXITKEY_ROWS = %01111110

EXITKEY_INIT .macro
	LDA #$FF
	STA CIA_1_BASE + DDR_A
	LDA #EXITKEY_ROWS
	STA CIA_1_BASE + DATA_A
	STA \1				; not armed
	LDA #$00
	STA CIA_1_BASE + DDR_B
	.endm

EXITKEY_POLL .macro
	LDA CIA_1_BASE + DATA_B		; rows 0 and 7: PB1, PB4, PB7
	ORA #%01101101
	EOR #$FF
	BNE check			; one of the three columns is low
	STA \1				; all up: armed
	CLC
	BCC polled
check
	LDA #$FF
	STA CIA_1_BASE + DATA_A		; no row selected: joystick 1 only
	LDA CIA_1_BASE + DATA_B
	STA \1 + 1			; 0 = held by the joystick
	LDA #%11111110			; row 0: RETURN
	STA CIA_1_BASE + DATA_A
	LDA CIA_1_BASE + DATA_B
	ORA #%11111101
	STA \1 + 2
	LDA #%01111111			; row 7: SPACE, RUN/STOP
	STA CIA_1_BASE + DATA_A
	LDA CIA_1_BASE + DATA_B
	ORA #%01101111
	AND \1 + 2			; 0 = one of the three keys down
	EOR #$FF
	AND \1 + 1			; not the joystick
	STA \1 + 2
	LDA #EXITKEY_ROWS
	STA CIA_1_BASE + DATA_A
	LDA \1 + 2
	BEQ other			; another key, or the joystick
	LDA \1
	BNE held			; down since before the last all-up
	SEC				; armed: a new key press
	BCS polled
other
	STA \1				; A = 0: armed
held
	CLC
polled
	.endm

;===============================================
; End of SystemMacros.s
;===============================================
; Next tier: Memory & API Macros (Sprint 2)
;===============================================
