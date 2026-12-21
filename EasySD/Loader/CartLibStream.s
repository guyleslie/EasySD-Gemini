;----------------------------------------------------------------------------------------------------------
; Head of the include chain: a plugin or the menu includes this file and gets the zero page map and the
; whole cartridge library. CartZpMap.inc is included here and nowhere else (checked by build.py).
;----------------------------------------------------------------------------------------------------------

.include "CartZpMap.inc"
.include "CartLibHi.s"
