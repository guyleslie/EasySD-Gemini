; This file is included by other files.
; It contains EasySD cartridge-specific constants.

; EasySD Commands
COMMAND_READ_FILE         = 78
COMMAND_OPEN_FILE         = 2
COMMAND_CLOSE_FILE        = 3
COMMAND_WRITE_FILE        = 4
COMMAND_DELETE_FILE       = 5
COMMAND_SEEK_FILE         = 6
COMMAND_LONG_SEEK_FILE    = 7
COMMAND_GET_INFO_FOR_FILE = 8
COMMAND_GET_PATH          = 9
COMMAND_READ_DIR 	  = 10
COMMAND_CHANGE_DIR 	  = 11
COMMAND_DELETE_DIR 	  = 12
COMMAND_CREATE_DIR 	  = 13
; 20, 21, 22 retired: SET_PORT / SET_IO / SET_SOURCE were never sent by the
; C64 and are handled by no Arduino command case. Numbers kept reserved so a
; future command does not silently reuse them.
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
ERR_NOT_INITIALIZED       = $01
ERR_FILE_NOT_FOUND        = $02
ERR_FILE_CANNOT_BE_OPENED = $03
ERR_FILE_IS_NOT_OPENED    = $04
ERR_CANT_SEEK             = $08
ERR_INVALID_ARGUMENT      = $09
ERR_DIR_NOT_FOUND         = $0B
ERR_INVALID_CONTENT       = $11
ERR_PLUGIN_NOT_FOUND      = $12   ; /PLUGINS/<EXT>PLUGIN.PRG or the folder missing
ERR_PLUGIN_DAMAGED        = $13   ; plugin has the wrong load address or size
ERR_PATH_TOO_LONG         = $15
ERR_UNSUPPORTED_CRT       = $14   ; not a single 8 KB ROML or Ultimax CHIP

; Menu/firmware compatibility. The firmware refuses an EASYSD.PRG whose
; signature carries another value (MENU_SIGNATURE in EasySDMenu.s), so bump
; it whenever the menu and the firmware must be updated together.
EASYSD_API_VERSION        = 4

; COMMAND_READ_DIR: the page the menu was left on (DIR_PAGE_LAST in CartApi.h)
DIR_PAGE_LAST             = $FF

; Other EasySD constants
SOURCE_TYPE_SD  	  = 1
SOURCE_TYPE_HTTP  	  = 2
SOURCE_TYPE_FTP  	  = 3
SEEK_DIRECTION_START	  = 0
SEEK_DIRECTION_CURRENT    = 1
SEEK_DIRECTION_END	  = 2
; Cartridge status
CARTRIDGE_READY 	  = $00
CARTRIDGE_PROCESSING	  = $01
CARTRIDGE_FILE_IO_ERROR	  = $02
CARTRIDGE_PROCESS_OK	  = $80

; KERNAL replacement stuff
KERNAL_FILENAME_LENGTH	  = $B7
KERNAL_FILENAME_HIGH	  = $BC
KERNAL_FILENAME_LOW	  = $BB
KERNAL_LOGICAL_NUMBER	  = $B8
KERNAL_DEVICE_NUMBER	  = $BA
KERNAL_SECONDARY_ADDRESS  = $B9
KERNAL_STATUS 		  = $90

; Aliases for convenience
FILE_LENGTH               = KERNAL_FILENAME_LENGTH
FILENAME_LOW              = KERNAL_FILENAME_LOW
FILENAME_HIGH   	  = KERNAL_FILENAME_HIGH

; Video stream markers, one before every VIDEO_CHUNK bytes. Must match
; VIDEO_READY / VIDEO_CHUNK in Arduino/EasySD/CartApi.h.
VIDEO_READY		  = $5A
VIDEO_CHUNK		  = 200

; Other
MODULATION_ADDRESS	  = $DF00
