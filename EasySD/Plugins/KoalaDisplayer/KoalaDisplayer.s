; KOALA displayer plugin.
; Runtime contract: the firmware loads a Koala PRG's 10001 picture bytes to
; $2000 and this PRG to $4800 in one transfer, then starts it at $4800. The
; address is also in HandleKoalaInvokeFromOpenFile (CartApi.cpp).
; It listens for a plugin session afterwards: RUN/STOP, SPACE or RETURN on
; the picture asks for the menu (COMMAND_EXIT_TO_MENU), which resets the C64
; into it like a short SEL.

.enc "screen"

	*=$4800
	JMP MAIN

MAIN
	SEI
	CLD
	JSR DISABLEINTERRUPTS
	JSR PROT_IgnoreRestore
	JSR VIEWKOALA
	#EXITKEY_INIT EXITKEY_WORK
SHOWN					; the picture is up
	#EXITKEY_POLL EXITKEY_WORK
	BCC SHOWN
	JSR PROT_StartTalking
	JSR PROT_ExitToMenu
EXIT_HALT
	JMP EXIT_HALT			; the firmware resets the C64

DISABLEINTERRUPTS
	LDY #$7F
	STY $DC0D
	STY $DD0D
	LDA $DC0D
	LDA $DD0D
	ASL $D019
	LDA #$00
	STA $D01A
	RTS

PICTURE = $2000
VIDEO = PICTURE+$1F40
COLOR = PICTURE+$2328
BACKGROUND = PICTURE+$2710
SCREENRAM = $0400

VIEWKOALA
	JSR FORCEIO

	JSR PROT_HideDisplay		; or the screen RAM shows up as characters
	LDA #$00
	STA $D020

	LDX #$00
LOOPTRANSFER
	LDA VIDEO,X
	STA SCREENRAM,X
	LDA VIDEO+$100,X
	STA SCREENRAM+$100,X
	LDA VIDEO+$200,X
	STA SCREENRAM+$200,X
	LDA VIDEO+$2E8,X
	STA SCREENRAM+$2E8,X
	LDA COLOR,X
	STA $D800,X
	LDA COLOR+$100,X
	STA $D900,X
	LDA COLOR+$200,X
	STA $DA00,X
	LDA COLOR+$2E8,X
	STA $DAE8,X
	INX
	BNE LOOPTRANSFER

	LDA BACKGROUND
	STA $D021

	LDA $DD00
	AND #$FC
	ORA #$03
	STA $DD00

	LDA #$18
	STA $D018
	LDA #$D8
	STA $D016
	JSR PROT_WaitBorder
	LDA #$3B
	STA $D011
	RTS

FORCEIO
	LDA #$37
	STA $01
	RTS

EXITKEY_WORK
	.fill 3, 0

.include "../../Loader/CartLibStream.s"

KOA_CODE_END

; The firmware sends at most $1000 bytes (KOA_PLUGIN_MAX in CartApi.cpp).
.if KOA_CODE_END > $5800
	.error "KOAPLUGIN.PRG is longer than the firmware sends"
.endif
