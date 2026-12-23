; RESTORE off while a player plays: shared by WavPlayer and SidPlayer.
;
; The key pulls /NMI whatever the interrupt masks say. A CIA2 interrupt nobody
; reads keeps the line low, so no more edges come. Its mask goes off again: a
; tune that reads $DD0D must not get the next one. Only a reset, or a read of
; $DD0D, lets the line go. Call with $01 = $37: the interrupt is taken once.
BLOCK_RESTORE
	JSR PROT_IgnoreRestore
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
