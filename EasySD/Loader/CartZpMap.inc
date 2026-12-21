; ============================================================
; EasySD / CartLib - Zero Page map (single source of truth)
; ============================================================

; ---- Menu, PRINTASCIIFILENAME ----
; Plugins run after the menu is gone, so they may reuse it.
ZP_MENU_STEM_END   = $8B

; ---- CartLibCommon (from $64-$77) ----
ZP_IRQ_STATE_WAITHANDLE       = $64
ZP_IRQ_API_DATA_LO         = $6C
ZP_IRQ_API_DATA_HI        = $6D
ZP_IRQ_API_DATA_LENGTH      = $6B
ZP_IRQ_API_SEEK_LO         = $69
ZP_IRQ_API_SEEK_HI        = $6A

; Last byte of the transfer header: not 0 when the menu's title picture has
; been shown since power-up (SendMenuImage in CartApi.cpp). Nothing writes it
; between the ROML loader and the menu's first instruction.
ZP_MENU_TITLE_SHOWN         = $72

ZP_IRQ_TMP_SCRATCH             = $77
