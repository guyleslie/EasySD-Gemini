; This file is included by other files.
; It contains EasySD cartridge-specific constants.

; EasySD Commands
COMMAND_OPEN_FILE         = 2
COMMAND_CLOSE_FILE        = 3
COMMAND_SEEK_FILE         = 6
COMMAND_GET_INFO_FOR_FILE = 8
COMMAND_GET_PATH          = 9
COMMAND_READ_DIR 	  = 10
; Retired, do not reuse: 4, 5, 7, 11, 12, 13 (write, delete, 32-bit seek,
; change/delete/create directory by name), 20, 21, 22 and 27.
COMMAND_INVOKE_WITH_NAME  = 23
COMMAND_INVOKE_WITH_INDEX = 24   ; Menu-only PRG launch by page + row index
COMMAND_STREAM		  = 25
COMMAND_VIDEO_STREAM	  = 26   ; CvdPlayer, see PROT_VideoStream
COMMAND_END_TALKING  	  = 30
COMMAND_EXIT_TO_MENU  	  = 31
COMMAND_CHANGE_DIR_INDEX  = 33   ; Menu-only directory change by page + row index
COMMAND_GET_MEMORY_STATUS = 34   ; Menu-only bottom status memory summary
COMMAND_GET_MEDIA_PATH    = 35   ; page + row -> full media path

; Error codes PROT_WaitProcessing returns in A with carry set.
; Must match the response codes in Arduino/EasySD/CartApi.h.
ERR_FILE_NOT_FOUND        = $02
ERR_FILE_CANNOT_BE_OPENED = $03
ERR_CANT_SEEK             = $08
ERR_INVALID_ARGUMENT      = $09
ERR_DIR_NOT_FOUND         = $0B
ERR_INVALID_CONTENT       = $11
ERR_PLUGIN_NOT_FOUND      = $12   ; /PLUGINS/<EXT>PLUGIN.PRG or the folder missing
ERR_PLUGIN_DAMAGED        = $13   ; plugin has the wrong load address or size
ERR_PATH_TOO_LONG         = $15
ERR_UNSUPPORTED_CRT       = $14   ; not a single 8 KB ROML or Ultimax CHIP
ERR_UNSUPPORTED_WAV       = $16   ; a WAV, but not 8-bit mono PCM near 10947 Hz
ERR_UNSUPPORTED_SID       = $17   ; a SID file, but not a PSID tune SidPlayer can run

; Menu/firmware compatibility. The firmware refuses an EASYSD.PRG whose
; signature carries another value (MENU_SIGNATURE in EasySDMenu.s), so bump
; it whenever the menu and the firmware must be updated together.
EASYSD_API_VERSION        = 6

; COMMAND_READ_DIR: the page the menu was left on (DIR_PAGE_LAST in CartApi.h)
DIR_PAGE_LAST             = $FF

; Other EasySD constants
INFO_WAV_START	  = 32		; PROT_GetInfoForFile: offset of a WAV's samples, 2 bytes
INFO_WAV_LENGTH	  = 36		; and their number, 4 bytes; 0 when it is no WAV to play
SEEK_DIRECTION_START	  = 0

; KERNAL file name, for PROT_SetName
KERNAL_FILENAME_LENGTH	  = $B7
KERNAL_FILENAME_HIGH	  = $BC
KERNAL_FILENAME_LOW	  = $BB

; Video stream markers, one before every VIDEO_CHUNK bytes. Must match
; VIDEO_READY / VIDEO_CHUNK in Arduino/EasySD/CartApi.h.
VIDEO_READY		  = $5A
VIDEO_CHUNK		  = 200

; Other
MODULATION_ADDRESS	  = $DF00
