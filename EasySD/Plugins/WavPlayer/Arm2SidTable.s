; Arm2SidTable.s — $D418 values for 8-bit samples on one measured SID
;
; Made by Tools/sidrec/make_table.py from a recording of SIDMERES.WAV
; (8580.wav, played with TABLE_8580). ARM2SID in 8580 emulation, software Digifix 0%, 2026-12-17.
; Each value is the measured $D418 value whose output is nearest to 256
; evenly spaced levels; 78 of the 88 measured values are used.
; Set the voices up as in SID8_Init. Index: the unsigned sample.
TABLE_ARM2SID:
        .byte $9F, $DF, $DF, $DF, $DF, $DF, $DF, $DF, $DF, $9E, $9E, $9E, $9E, $9E, $9E, $9E
        .byte $9E, $9E, $DE, $DE, $DE, $DE, $DE, $3F, $3F, $3F, $3F, $3F, $3F, $3F, $3F, $9D
        .byte $9D, $9D, $9D, $DD, $DD, $DD, $DD, $3E, $3E, $3E, $3E, $3E, $7E, $7E, $7E, $7E
        .byte $9C, $9C, $9C, $DC, $DC, $DC, $DC, $3D, $3D, $3D, $3D, $7D, $7D, $7D, $7D, $7D
        .byte $9B, $9B, $9B, $9B, $DB, $DB, $DB, $3C, $3C, $3C, $7C, $7C, $7C, $7C, $7C, $7C
        .byte $9A, $9A, $9A, $9A, $9A, $DA, $DA, $3B, $3B, $7B, $2F, $2F, $0F, $0F, $0F, $0F
        .byte $0F, $2E, $2E, $2E, $2E, $2E, $D9, $0E, $7A, $4E, $4E, $4E, $2D, $2D, $2D, $2D
        .byte $2D, $2D, $0D, $4D, $4D, $98, $98, $D8, $79, $2C, $2C, $2C, $0C, $0C, $4C, $4C
        .byte $4C, $4C, $78, $78, $78, $78, $78, $18, $D7, $4B, $4B, $4B, $4B, $4B, $0A, $0A
        .byte $0A, $0A, $0A, $4A, $4A, $37, $17, $57, $57, $57, $29, $29, $29, $09, $49, $49
        .byte $49, $49, $16, $16, $16, $16, $56, $28, $08, $48, $48, $48, $48, $48, $07, $07
        .byte $07, $07, $07, $07, $15, $55, $55, $55, $55, $55, $06, $06, $06, $06, $06, $46
        .byte $46, $14, $14, $14, $54, $54, $54, $05, $05, $45, $45, $45, $45, $45, $13, $13
        .byte $13, $13, $13, $04, $44, $44, $44, $44, $44, $44, $03, $03, $03, $03, $03, $43
        .byte $12, $12, $52, $52, $52, $52, $02, $02, $02, $02, $42, $42, $42, $11, $11, $11
        .byte $11, $51, $51, $01, $01, $41, $41, $41, $41, $41, $80, $80, $80, $80, $80, $F0
