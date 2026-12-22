ENTRY_TYPE_FILE = $00
ENTRY_TYPE_PRG  = $01
ENTRY_TYPE_CRT  = $02
ENTRY_TYPE_DIR  = $04
; $08 was .KOA: Koala pictures are PRGs now, the firmware tells them apart.
ENTRY_TYPE_WAV  = $09
ENTRY_TYPE_CVD  = $0A
ENTRY_TYPE_SID  = $0B

; ------------------------------------------------------------
; Name of the plugin for a media type, "/PLUGINS/<EXT>PLUGIN.PRG". The
; firmware compares names in any case.
; ------------------------------------------------------------
PLUGIN_EXT_KOA = 0
PLUGIN_EXT_WAV = 3
PLUGIN_EXT_CVD = 6
PLUGIN_EXT_SID = 9

; Input : X = PLUGIN_EXT_*, Changed : A, X, Y
SET_PLUGIN_NAME
	LDY #0
-	LDA PLUGIN_EXTS,X
	STA PLUGINNAME+9,Y
	INX
	INY
	CPY #3
	BNE -
	RTS

	.enc "none"
PLUGIN_EXTS
	.text "koawavcvdsid"
PLUGINNAME
	.null "/PLUGINS/???PLUGIN.PRG"
