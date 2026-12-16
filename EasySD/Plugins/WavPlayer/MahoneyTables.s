; MahoneyTables.s — $D418 values for 8-bit samples on a plain SID
;
; Pex 'Mahoney' Tufvesson's volume tables from "Musik Run/Stop" (2014),
; measured on real 6581 and 8580 chips together with Uwe 'The Human Code
; Machine' Anfang. Source: Musik_RunStop_8-bit_sample_measurements_by_Pex_
; Mahoney_Tufvesson.zip, http://livet.se/mahoney/ ("pre-made volume tables
; that you're free to use for anything"). Bytes copied unchanged.
;
; Index: the unsigned sample, silence at 128. Value: the byte to write to
; $D418, once per sample, with the voices set up as in SID8_Init. The 6581
; table is the 88 % amplitude one: the full table cuts the lowest 19 values
; off at the chip's bottom level, this one only 3. The 8580 table is the
; full one, which cuts 2 at each end.

TABLE_6581:			; volume_table_common_6581_256_of_256_amplitude088.s
        .byte $9F, $9F, $9F, $9E, $9E, $9E, $9E, $9E, $9E, $9D, $9D, $9D, $9D, $9D, $9D, $9D
        .byte $9C, $9C, $9C, $9C, $9C, $9C, $9C, $9B, $9B, $9B, $9B, $9B, $9B, $DC, $9A, $9A
        .byte $9A, $9A, $9A, $9A, $DB, $99, $99, $99, $99, $99, $99, $DA, $98, $98, $98, $98
        .byte $98, $98, $98, $D9, $BA, $D8, $97, $97, $97, $97, $97, $97, $97, $97, $97, $D7
        .byte $D7, $96, $96, $96, $96, $96, $D6, $D6, $D6, $D6, $95, $95, $95, $95, $B6, $D5
        .byte $D5, $D5, $D5, $94, $94, $94, $B5, $B5, $D4, $D4, $D4, $D4, $B4, $B4, $93, $93
        .byte $F4, $D3, $D3, $D3, $B3, $B3, $B3, $92, $92, $92, $D2, $D2, $B2, $B2, $F2, $F2
        .byte $F2, $91, $91, $91, $D1, $B1, $B1, $F1, $F1, $12, $12, $51, $11, $71, $90, $30
        .byte $00, $A1, $A2, $A2, $A3, $A4, $A4, $A5, $41, $61, $21, $21, $21, $01, $AA, $42
        .byte $42, $42, $42, $62, $62, $22, $22, $22, $22, $43, $43, $63, $63, $63, $63, $23
        .byte $23, $23, $23, $44, $44, $64, $64, $64, $45, $45, $45, $24, $24, $24, $24, $24
        .byte $65, $46, $46, $46, $46, $25, $25, $25, $25, $25, $47, $47, $47, $67, $67, $26
        .byte $26, $26, $26, $26, $48, $48, $48, $68, $68, $27, $27, $27, $27, $49, $69, $69
        .byte $69, $4A, $4A, $4A, $4A, $28, $28, $28, $28, $28, $4B, $4B, $6B, $6B, $29, $29
        .byte $29, $29, $29, $29, $6C, $4D, $2A, $2A, $2A, $2A, $2A, $2A, $2A, $4E, $4E, $2B
        .byte $2B, $2B, $2B, $2B, $2B, $0B, $2C, $2C, $2C, $2C, $2C, $2C, $2C, $2C, $2D, $2D

TABLE_8580:			; volume_table_common_8580_256_of_256.s
        .byte $9F, $9F, $DF, $DF, $DF, $DF, $DF, $9E, $9E, $9E, $9E, $9E, $DE, $DE, $DE, $DE
        .byte $DE, $9D, $9D, $9D, $9D, $9D, $9D, $DD, $DD, $DD, $DD, $DD, $9C, $9C, $9C, $9C
        .byte $9C, $DC, $DC, $DC, $DC, $DC, $9B, $9B, $9B, $9B, $9B, $9B, $DB, $DB, $DB, $DB
        .byte $DB, $9A, $9A, $9A, $9A, $9A, $DA, $DA, $DA, $DA, $DA, $99, $99, $99, $99, $99
        .byte $99, $D9, $D9, $D9, $D9, $D9, $98, $98, $98, $98, $98, $D8, $D8, $D8, $D8, $D8
        .byte $D8, $3F, $3F, $3F, $3F, $97, $97, $97, $D7, $D7, $3E, $3E, $7E, $7E, $7E, $3D
        .byte $3D, $7D, $7D, $7D, $3C, $3C, $7C, $7C, $7C, $3B, $3B, $7B, $7B, $7B, $3A, $3A
        .byte $7A, $7A, $7A, $39, $39, $39, $79, $79, $18, $18, $58, $58, $58, $78, $17, $17
        .byte $37, $57, $77, $16, $16, $16, $56, $56, $56, $15, $15, $55, $55, $55, $14, $14
        .byte $14, $54, $54, $13, $13, $13, $53, $53, $53, $12, $12, $12, $52, $52, $11, $11
        .byte $11, $51, $51, $F0, $90, $80, $80, $80, $80, $01, $01, $01, $41, $41, $41, $02
        .byte $02, $42, $42, $42, $03, $03, $03, $03, $43, $43, $04, $04, $04, $04, $44, $44
        .byte $44, $05, $05, $05, $45, $45, $06, $06, $06, $06, $46, $46, $07, $07, $07, $07
        .byte $47, $47, $47, $28, $08, $08, $08, $48, $48, $29, $09, $09, $09, $49, $49, $0A
        .byte $0A, $0A, $0A, $4A, $4A, $0B, $0B, $0B, $4B, $4B, $4B, $2C, $0C, $0C, $0C, $4C
        .byte $4C, $2D, $0D, $0D, $4D, $4D, $4D, $2E, $0E, $0E, $4E, $4E, $4E, $2F, $0F, $0F
