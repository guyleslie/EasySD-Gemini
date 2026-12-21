#ifndef _CARTAPI_H
#define _CARTAPI_H
#include <Arduino.h>
#include <SdFat.h>
#include "DirFunction.h"
#include "CartInterface.h"

// ============================================================================
// Protocol response codes ($01-$7F = error, $80+ = success)
// ============================================================================
#define NOT_INITIALIZED       0x01
#define FILE_NOT_FOUND        0x02
#define FILE_CANNOT_BE_OPENED 0x03
#define FILE_IS_NOT_OPENED    0x04
#define FILE_WRITE_HAS_FAILED 0x05
#define WRITE_NOT_COMPLETE    0x06
#define FILE_DELETION_FAILED  0x07
#define CANT_SEEK             0x08
#define INVALID_ARGUMENT      0x09
#define NOT_IMPLEMENTED       0x0A
#define DIR_NOT_FOUND         0x0B
#define DIR_DELETION_FAILED   0x0C
#define DIR_ALREADY_EXISTS    0x0D
#define DIR_CREATION_FAILED   0x0E
#define FILE_INFO_FAILED      0x0F  // reserved; kept for protocol completeness
#define INVALID_SOURCE_TYPE   0x10
#define INVALID_CONTENT       0x11
#define PLUGIN_NOT_FOUND      0x12  // /PLUGINS/<EXT>PLUGIN.PRG (or the folder) missing
#define PLUGIN_DAMAGED        0x13  // plugin has the wrong load address or size
#define UNSUPPORTED_CRT       0x14  // not a single 8 KB ROML (type 0 or REX) or Ultimax CHIP
#define PATH_TOO_LONG         0x15
#define SUCCESSFUL            0x80

// ============================================================================
// Start-up failures named by the embedded error screen
// (EasySD/Menu/BootError/BootError.s). The values index its message table.
// ============================================================================
#define BOOT_ERR_NO_CARD      1  // card init failed (no card, dead card)
#define BOOT_ERR_NOT_FAT      2  // card answers, no FAT16/FAT32 volume
#define BOOT_ERR_NO_MENU      3  // no EASYSD.PRG in the root folder
#define BOOT_ERR_BAD_MENU     4  // EASYSD.PRG from another release, or cut short
#define BOOT_ERR_READ         5  // SD read failed while sending EASYSD.PRG

// ============================================================================
// Command codes — must match EasySD.inc on the C64 side
// ============================================================================
#define COMMAND_READ_FILE           78
#define COMMAND_OPEN_FILE            2
#define COMMAND_CLOSE_FILE           3
#define COMMAND_WRITE_FILE           4
#define COMMAND_DELETE_FILE          5
#define COMMAND_SEEK_FILE            6
#define COMMAND_LONG_SEEK_FILE       7
#define COMMAND_GET_INFO_FOR_FILE    8
#define COMMAND_GET_PATH             9
#define COMMAND_READ_DIR            10
#define DIR_PAGE_LAST             0xFF  // READ_DIR page: where the menu was left
#define COMMAND_CHANGE_DIR          11
#define COMMAND_DELETE_DIR          12
#define COMMAND_CREATE_DIR          13
// 20, 21 retired: SET_PORT / SET_IO are sent by nothing and handled by no case.
// Numbers kept reserved (see Common/EasySD.inc) so nothing silently reuses them.
#define COMMAND_INVOKE_WITH_NAME    23
#define COMMAND_INVOKE_WITH_INDEX   24  // menu-only: launch by current page + row index
#define COMMAND_STREAM              25
#define COMMAND_VIDEO_STREAM        26  // CvdPlayer: interrupt-driven, chunked, READY/BUSY markers
#define COMMAND_READ_NEXT_CHUNK     27  // NMI-buffered chunk transfer (MK3 WAV path)
#define COMMAND_END_TALKING         30
#define COMMAND_EXIT_TO_MENU        31
#define COMMAND_CHANGE_DIR_INDEX    33  // menu-only: change directory by visible entry index
#define COMMAND_GET_MEDIA_PATH      35  // page + row -> full media path
#define COMMAND_GET_MEMORY_STATUS   34  // menu-only: bottom status memory summary

// ============================================================================
// Seek direction constants
// ============================================================================
#define SEEK_FROM_BEGINNING 0
#define SEEK_FROM_CURRENT   1
#define SEEK_FROM_END       2

// ============================================================================
// Buffer sizes and SRAM budget
// ----------------------------------------------------------------------------
// EasySD runs on ATmega328P with only 2 KB SRAM. Cold boot stability depends on
// keeping enough stack/slack for SD init, logging, and C64 reset release.
//
// IO2 streaming, video streaming, and command argument parsing are mutually
// exclusive at runtime. Their backing buffers are overlaid in a single union
// in CartApi.cpp (sharedBuf). Both streams use the same 400 bytes.
//
// Treat roughly 350 B free SRAM as the practical warning floor.
// ============================================================================
#define WRITE_BUFFER_SIZE       32
#define MAX_ARGUMENTS_LENGTH   128
#define DOUBLE_BUFFER_SIZE      200  // bytes per WAV half, ~18.27 ms at 10947 Hz
#define NON_INTERRUPTED_BUFFER_SIZE 400
// The video stream sends the file in chunks from the two halves of the
// 400-byte buffer. VIDEO_READY and VIDEO_BUSY go out before every chunk and
// must match Common/EasySD.inc; BUSY is any value but READY.
#define VIDEO_CHUNK (NON_INTERRUPTED_BUFFER_SIZE / 2)
#define VIDEO_READY 0x5A
#define VIDEO_BUSY  0x00
// The C64 waits up to one picture period for a free bitmap without strobing,
// 200 ms at the converter's slowest 5 fps; anything longer has stopped.
#define VIDEO_TIMEOUT_MS 300

class CartApi {

 protected:
  File    workingFile;
  // Arguments buffer lives in the file-scope sharedBuf union (CartApi.cpp).
  // Declared here as a pointer so all Handle* methods can access it unchanged.
  uint8_t *Arguments;
  bool    m_argsOk;   // false after GetArguments* timeout — handler should bail

  // Keep per-byte command argument timeout short so line noise / partial frames
  // cannot stall the main loop for long periods (SEL button responsiveness).
  static constexpr uint16_t ARGS_TIMEOUT_MS = 120;

  int16_t GetByte();
  int16_t AwaitByte(uint16_t timeoutMs);
  bool GetArgumentsDynamic(uint8_t count);
  bool GetArgumentsStatic(uint8_t count);

  void HandleReadFile();
  void HandleOpenFile();
  void HandleCloseFile();
  void HandleWriteFile();
  void HandleDeleteFile();
  void HandleSeekFile();
  void HandleLongSeekFile();
  void HandleGetInfoForFile();
  void HandleGetPath(bool media);
  void HandleGetMemoryStatus();
  void HandleReadDirectory();
  void HandleChangeDirectory();
  void HandleChangeDirectoryIndex();
  void HandleDeleteDirectory();
  void HandleCreateDirectory();
  void HandleEndTalking();
  void HandleInvokeWithName();
  void HandleInvokeWithIndex();
  void HandleKoalaInvokeFromOpenFile();
  void HandleStream();
  void HandleVideoStream();
  void HandleReadNextChunk();

  void AbortLaunch();
  bool SendMenuImage(uint8_t bootError);

 public:
  void Init();
  void HandleApi();
  void TransferMenu();
  void TransferBootError(uint8_t errorCode);
  void ResetNoCartridge();
  void LoadAndLaunchOpenedFile(const char* displayName, bool expectPluginSession, uint8_t entryType);
};

#endif
