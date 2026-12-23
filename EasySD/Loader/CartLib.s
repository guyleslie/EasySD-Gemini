;----------------------------------------------------------------------------------------------------------
; Low level interface to the IRQHack64 cartridge.
;----------------------------------------------------------------------------------------------------------
; Routines that are exposed are as below.
; PROT_StartTalking
; PROT_EndTalking
; PROT_Send
; PROT_ReceiveFragment
;
; Code is relocatable and fits into the datasette buffer.
; Refer to the CartLibHi for more higher level api for interfacing to the cartridge.
;----------------------------------------------------------------------------------------------------------

.include "CartLibCommon.s"
.include "SystemMacros.s"

;----------- Utility routines ----------------------

;-----------------------------------------
; Registers In : None
; Registers Used : A
;-----------------------------------------
PROT_DisableVICInterrupts
	ASL VIC_INT_ACK
	LDA #$00
	STA VIC_INT_CONTROL
	RTS

;-----------------------------------------
; Registers In : None
; Registers Used : A
;-----------------------------------------
PROT_DisableCIAInterrupts
	LDA #$7f    					; $7f = %01111111
    STA CIA_1_BASE + CIA_INT_MASK	; Turn off CIA 1 interrupts
    STA CIA_2_BASE + CIA_INT_MASK	; Turn off CIA 2 interrupts
    LDA CIA_1_BASE + CIA_INT_MASK	; cancel all CIA-IRQs in queue/unprocessed
    LDA CIA_2_BASE + CIA_INT_MASK	; cancel all CIA-IRQs in queue/unprocessed
	RTS

;-----------------------------------------
; Registers In : None
; Registers Used : A
;-----------------------------------------
PROT_DisableInterrupts
	JSR PROT_DisableVICInterrupts
	JSR PROT_DisableCIAInterrupts
	RTS

;----------- API routines ----------------------

; Sends a special set of bytes to wake the cartridge to listen for actual
; commands.
;-----------------------------------------
;Registers In : None
;Registers Used : A
;-----------------------------------------
PROT_StartTalking
	SEI
	JSR PROT_DisableInterrupts

	LDA #$64				; IDENTIFIER_1..3 in CartInterface.h
	JSR PROT_Send
	LDA #$46
	JSR PROT_Send
	LDA #$17
	JSR PROT_Send

	RTS

;-----------------------------------------
;Registers In : None
;Registers Used : A
;-----------------------------------------
PROT_EndTalking
	LDA #COMMAND_END_TALKING			; = 30, see Common/EasySD.inc
	JSR PROT_Send
	SEI
	JSR PROT_DisableCIAInterrupts

	#SETBANK PP_CONFIG_DEFAULT
	CLI
	RTS

.include "CartLibSend.s"

; Point the NMI at an RTI. RESTORE pulls /NMI too, and with the receive handler
; still in place each press would store a byte behind the last page received
; and change Y. Every PROT_ReceiveFragment ends with this; a program that waits
; for a key before its first one calls it itself.
; Registers Out : A changed
PROT_IgnoreRestore
	LDA #<NMI_IGNORED
	STA SOFTNMIVECTOR
	LDA #>NMI_IGNORED
	STA SOFTNMIVECTOR+1
	RTS
NMI_IGNORED
	RTI

; Reads/Receives content from micro. Caller supplies the target address where the data
; will be transferred. Screen should be disabled before calling this routine.
;-----------------------------------------
; Setup :
; ZP_IRQ_API_DATA_LO     = $6C
; ZP_IRQ_API_DATA_HI     = $6D
; ZP_IRQ_API_DATA_LENGTH = $6B
;-----------------------------------------
; Registers In  : None
; Registers Out : A=0, carry clear (successful)
;-----------------------------------------
PROT_ReceiveFragment
	JSR PROT_DisableInterrupts
	LDA #<CARTRIDGENMIHANDLERX1
	STA SOFTNMIVECTOR
	LDA #>CARTRIDGENMIHANDLERX1
	STA SOFTNMIVECTOR+1

	LDA #$00
	STA ZP_IRQ_STATE_WAITHANDLE

	#SETBANK PP_CONFIG_DEFAULT

	LDX ZP_IRQ_API_DATA_LENGTH
   	LDY #$00				; Setup for transfer routine

	CLV						; V=0 so WAIT_TRANSFER_DONE enters the loop
	#WAIT_TRANSFER_DONE		; Spin until NMI handler marks all bytes received

	JSR PROT_IgnoreRestore
	LDA #0
	CLC
	RTS

