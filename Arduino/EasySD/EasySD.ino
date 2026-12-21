#include "EasySD.h"
#include "CartInterface.h"
#include "CartApi.h"
#include "EasySDLog.h"
#include <Arduino.h>
#include <SPI.h>
#include <SdFat.h>

SdFat sd;
DirFunction dirFunc;
CartApi cartApi;
CartInterface cartInterface;

// irqhack-style cold boot: AVR does NOT hold C64 in /RESET. The C64 cold-boots
// to BASIC on its own RC; AVR initializes SD in parallel and is ready by the
// time the user presses SEL. Menu loads only on explicit SEL press.
const unsigned char stateNone = 0;
const unsigned char statePressed = 1;

unsigned char state = stateNone;
unsigned long pressTimeMs = 0;
unsigned long buttonEnableAtMs = 0;
bool runtimeReady = false;
bool externalResetHeld = false;
bool selStableReleased = true;
bool selCandidateReleased = true;
unsigned long selCandidateSinceMs = 0;

const unsigned char chipSelect = 10;
const unsigned long BUTTON_BOOT_GUARD_MS = 500;
const unsigned long BUTTON_POST_ACTION_GUARD_MS = 120;
const unsigned long BUTTON_DEBOUNCE_MS = 12;
const unsigned long BUTTON_LONG_PRESS_MS = 1000;
const unsigned long SEL_STABLE_MS = 8;
const int SEL_PRESSED_THRESHOLD = 256;
const int SEL_RELEASED_THRESHOLD = 768;
static void suppressButtonsFor(unsigned long delayMs) {
  buttonEnableAtMs = millis() + delayMs;
  state = stateNone;
  pressTimeMs = 0;
}

static bool sampleSelReleasedRaw() {
  return analogRead(SEL) >= SEL_RELEASED_THRESHOLD;
}

static void rearmSelTracking() {
  // Seed the stable/candidate state from the current electrical level so the
  // next press is measured against the real input, not leftover state from a
  // previous reset or menu transfer.
  bool released = sampleSelReleasedRaw();
  selStableReleased = released;
  selCandidateReleased = released;
  selCandidateSinceMs = millis();
}

static bool serviceSelReleased() {
  const int sample = analogRead(SEL);
  bool nextCandidateReleased = selStableReleased
      ? (sample > SEL_PRESSED_THRESHOLD)
      : (sample >= SEL_RELEASED_THRESHOLD);

  unsigned long now = millis();
  if (nextCandidateReleased != selCandidateReleased) {
    selCandidateReleased = nextCandidateReleased;
    selCandidateSinceMs = now;
  } else if (selStableReleased != selCandidateReleased &&
             (unsigned long)(now - selCandidateSinceMs) >= SEL_STABLE_MS) {
    selStableReleased = selCandidateReleased;
  }

  return selStableReleased;
}

// SdFat repeats CMD0 for 2 s before it gives up with this error: nothing in
// the socket answers. After a SEL press the C64 is waiting for the error
// screen, and the next press tries again anyway.
static bool noCardAnswered() {
  return sd.sdErrorCode() == SD_CARD_ERROR_CMD0;
}

// Cold Boot SD Initialization with Retry Logic
bool initSD(bool afterSel) {
  const uint8_t SD_RETRY_COUNT = 3;
  const uint16_t SD_RETRY_DELAY_MS = 200;

  for (uint8_t retry = 0; retry < SD_RETRY_COUNT; retry++) {
    if (sd.begin(chipSelect, SPI_FULL_SPEED)) {
      delay(50);  // Let card stabilize after init
      return true;
    }
    if (afterSel && noCardAnswered()) break;

    if (retry < SD_RETRY_COUNT - 1) {
      delay(SD_RETRY_DELAY_MS);
    }
  }

  return false;
}

static bool ensureRuntimeReady() {
  if (runtimeReady) {
    return true;
  }

  bool sdSuccess = initSD(true);
  printSDStatus(sdSuccess);
  if (!sdSuccess) {
    return false;
  }

  cartApi.Init();
  runtimeReady = true;
  return true;
}

// SD error recovery: reinitialize card, then open the root, page 1
// Call this after any SD error (write timeout, etc.) to restore working state.
// Critical for C64 service: the C64 can't know the SD is in a bad state.
bool recoverSD() {
  dirFunc.CloseDirHandle();
  delay(50);
  if (!sd.begin(chipSelect, SPI_FULL_SPEED)) {
    // Retry after longer delay
    delay(200);
    if (noCardAnswered() || !sd.begin(chipSelect, SPI_FULL_SPEED)) {
      LOGEV(SD, "SD recover FAIL err=%x data=%x", sd.sdErrorCode(), sd.sdErrorData());
      return false;
    }
  }
  cartApi.Init();
  return true;
}

// A card that was swapped, or reset by a contact glitch, comes back idle and
// rejects every read until it is initialized again. SdFat's cached volume state
// cannot tell, so TransferMenu() would stream unreadable sectors to the C64 as
// the menu. One CSD read (CMD9) proves the card is still initialized.
static bool ensureCardReady() {
  if (!runtimeReady) {
    return ensureRuntimeReady();
  }
  if (sd.card()->sectorCount() != 0) {
    return true;
  }
  LOGE(SD, "Card lost, re-init");
  return recoverSD();
}

void printSDStatus(bool sdInitSuccess) {
  if (!sdInitSuccess) {
    LOG_LOAD_SD_FAIL();
    LOGEV(SD, "SD FAIL err=%x data=%x", sd.sdErrorCode(), sd.sdErrorData());
  }
}

void setup() {
  // IRQHack64-style boot: configure the cartridge interface immediately, leave
  // /RESET released, and let the C64 boot while the AVR initializes SD.
  cartInterface.Init();

  LOG_BEGIN(57600);
  LOG_TRACE(TRACE_BOOT);
  // rst = MCUSR: 1 power-on, 2 external, 4 brown-out, 8 watchdog. No bootloader
  // runs before setup() to clear it, so it still holds this boot's cause.
  LOGIV(SYS, "EasySD DEBUG boot rst=%x", MCUSR);
#if defined(EASYSD_DEBUG_SERIAL) || defined(EASYSD_RELEASE_LOG)
  MCUSR = 0;  // the flags accumulate: clear them so the next boot reports its own
#endif

  pinMode(chipSelect, OUTPUT);
  digitalWrite(chipSelect, HIGH);
  SPI.begin();

  // SD Physical Layer spec section 6.4.1: cards need up to 300ms after power-up
  // before accepting SPI commands. C64 boots to BASIC in parallel during this wait.
  delay(300);

  bool sdOk = initSD(false);
  printSDStatus(sdOk);

  if (sdOk) {
    cartApi.Init();
    runtimeReady = true;
  }

  suppressButtonsFor(BUTTON_BOOT_GUARD_MS);
  rearmSelTracking();
}


void loop() {
  // A C64 reset the AVR did not cause (reset button, freezer) would otherwise
  // land in the ROML loader: /EXROM is LOW during a menu or plugin session, so
  // the KERNAL finds CBM80 and the loader blanks the screen and waits forever
  // for an NMI transfer. Hide the cartridge while /RESET is still low so the
  // C64 starts BASIC, the same state a long SEL leaves.
  const bool externalReset = cartInterface.ExternalResetActive();
  if (externalReset && !externalResetHeld) {
    cartInterface.EnterBasicSafeMode();
    LOG_TRACE(TRACE_C64_RESET);
    LOGI(SYS, "C64 reset -> BASIC");
  }
  externalResetHeld = externalReset;

  if ((long)(millis() - buttonEnableAtMs) < 0) {
    state = stateNone;
    pressTimeMs = 0;
  } else {
    bool selReleased = serviceSelReleased();

    if (!selReleased && state == stateNone) {
      state = statePressed;
      pressTimeMs = millis();
    }

    if (selReleased && state == statePressed) {
      unsigned long elapsedMs = millis() - pressTimeMs;
      state = stateNone;

      // Ignore switch bounce / accidental micro taps.
      if (elapsedMs >= BUTTON_DEBOUNCE_MS) {
        if (elapsedMs > BUTTON_LONG_PRESS_MS) {
          // Long press: release strictly after the 1000 ms threshold -> BASIC.
          cartApi.ResetNoCartridge();
        } else {
          // Short press: release at or before the 1000 ms threshold -> menu.
          // If the card cannot be used, say why on the C64. An SdFat card
          // error means no card (or a dead one); without one the card
          // answered but holds no FAT16/FAT32 volume (exFAT, unformatted).
          if (ensureCardReady()) {
            cartApi.TransferMenu();
          } else {
            cartApi.TransferBootError(sd.sdErrorCode() ? BOOT_ERR_NO_CARD : BOOT_ERR_NOT_FAT);
          }
        }
        suppressButtonsFor(BUTTON_POST_ACTION_GUARD_MS);
        rearmSelTracking();
      }
    }
  }

  // Handle API only when runtime is ready — listening is started by TransferMenu()
  // which is called on SEL press, not at cold boot.
  if (runtimeReady) {
    cartApi.HandleApi();
  }
}
