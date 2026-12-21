; This file is included by other files.
; It contains system-wide constants.

; KERNAL functions
CHROUT    	= $FFD2
GETIN 	  	= $FFE4
SCNKEY 		= $FF9F

; KERNAL/System vectors
SOFTNMIVECTOR	= $0318
IRQ6502		= $FFFE

; VIC-II registers
BORDER		= $D020
SCREEN		= $D021
VIC_CONTROL_1	= $D011
VIC_INT_CONTROL	= $D01A
VIC_INT_ACK	= $D019

; VIC-II Bit masks
VIC_DEN         = $10 ; Display Enable

; CIA registers
CIA_1_BASE 	= $DC00
CIA_2_BASE 	= $DD00
DATA_A		= 0
DATA_B		= 1
DDR_A		= 2
DDR_B		= 3
TIMER_A_LO	= $04
TIMER_A_HI	= $05
CIA_INT_MASK	= $0D
CIA_TIMER_A_CTRL= $0E
CRA_FORCE_LOAD 			= 16
CRA_START 				= 1

; I/O ports
PROCESSOR_PORT	= $01
PP_CONFIG_RAM_ON_ROM = $35
PP_CONFIG_DEFAULT = $37

; Shadow location for the selected media file path. The menu duplicates the
; path written to PATHBUFFER ($033C) here before invoking a media plugin, because
; the launch sequence (cart RANTAM + LoaderStub) wipes $033C. RAM under the
; KERNAL ROM at $FF00+ survives the launch because nothing in IRQLoader/
; LoaderStub writes there, and 6502 writes to $E000-$FFFF always reach RAM
; regardless of $01 banking. Plugins read this with $01=$35 (HIRAM=0).
FILE_PATH_SHADOW = $FF00
FILE_PATH_SHADOW_MAX = 64
