/*
  FedTinyFall: on-board fall detection, built on the FedTiny device library.

  The board watches the IMU at 50 Hz. A hard impact captures the 2 seconds
  around it, the board scores that window with its own copy of the fall model,
  and hands the window and score to FedTiny as an event. The phone asks the
  wearer "Did you fall?", trains on the answer, and FedTiny delivers improved
  weights back here.

  What is in this sketch is the application: the sensor, the trigger and the
  model (fall_model.h). Bluetooth, event delivery and model updates are the
  library's (lib/device in this repository).

  Board:      Arduino Nano 33 BLE Sense (Rev1 or Rev2)
  Libraries:  FedTiny (lib/device in this repository), ArduinoBLE, plus
                Rev1: Arduino_LSM9DS1
                Rev2: Arduino_BMI270_BMM150   (uncomment NANO33_BLE_SENSE_REV2 below)

  Pairing: a sensor belongs to one phone. With no owner it is in pairing mode:
  the LED blinks, the advertisement says so, and the first phone to connect
  becomes the owner. After that the LED is steady while that phone is connected
  and off otherwise, and any other phone is refused.

  The button, once the sensor is paired:
    - one press reports a fall event, so the phone asks "Did you fall?"
    - a second press within 3 seconds (not a quick double-tap, which starts the
      bootloader) forgets the phone and goes back to pairing mode. "Forget this
      sensor" in the app does the same.
  The board's own button is its reset button: the sketch cannot see how long it
  is held, only that the board restarted, which is why re-pairing is a second
  press rather than a hold. The owner is kept in memory that survives a restart
  (but not a loss of power), so a press does not unpair. For a true hold, use
  the push button on the Tiny Machine Learning Kit's shield, or wire a push
  button between a free pin and GND and set BUTTON_PIN to it: a short press
  reports a fall event and holding it for 2 seconds re-pairs.

  The model lives in RAM. After a power cycle the board reports version 0 and
  treats every impact as a possible fall until the phone uploads the model
  again, which the app does automatically on connect.
*/

// #define NANO33_BLE_SENSE_REV2

#include <FedTiny.h>
#ifdef NANO33_BLE_SENSE_REV2
#include <Arduino_BMI270_BMM150.h>
#else
#include <Arduino_LSM9DS1.h>
#endif

#include "fall_model.h"

const uint16_t SAMPLE_RATE_HZ = 50;
const uint32_t SAMPLE_PERIOD_US = 1000000UL / SAMPLE_RATE_HZ;

// int16 scaling. 8192 LSB/g covers +-4 g; 16.4 LSB per deg/s covers +-2000 deg/s.
const float ACCEL_LSB_PER_G = 8192.0f;
const float GYRO_LSB_PER_DPS = 16.4f;

FEDTINY_MODEL_BUFFERS(fall, FALL_NUM_PARAMS);
fedtiny_model_t model;  // the weights in use, and any upload in progress

// The most recent event's window. FedTiny keeps it until a phone has received
// it, so a fall that happens out of Bluetooth range is delivered on reconnect.
int16_t eventWindow[FALL_WINDOW * FALL_CHANNELS];
FedTinyDevice fed(model, (uint8_t *)eventWindow, sizeof(eventWindow));

fall_detector_t detector;  // impact trigger and its 2 s history

// Set on events the wearer made with the button, so the app does not learn from them.
const uint8_t FALL_FLAG_BUTTON = 0x02;

// What must outlive a press of the reset button. `.noinit` memory is left alone
// when the board restarts and is lost only when power is.
struct Retained {
  uint32_t magic;
  uint8_t key[FEDTINY_KEY_BYTES];  // the owner's pairing key
  uint8_t claimed;                 // a phone owns this sensor
  uint8_t armed;                   // the button was pressed moments ago: another press re-pairs
  uint16_t check;
};
__attribute__((section(".noinit"))) Retained retained;
const uint32_t RETAINED_MAGIC = 0xFED71E5AUL;
const uint32_t SECOND_PRESS_MS = 3000;

// Optional external push button between this pin and GND: set the pin number
// (for example 2) to use one. Off by default: with the Tiny Machine Learning
// Kit's shield fitted, D2 read low and flapped by itself on a real board, which
// looked like presses and holds.
const int BUTTON_PIN = -1;
const uint32_t BUTTON_HOLD_MS = 2000;

// The push button on the Tiny Machine Learning Kit's shield is on pin 13, the
// same pin as the built-in LED. Pressing it pulls the pin low, so it can only be
// read while the pin is driven high with its input buffer connected. That is how
// the shield's own library reads it; here the pin is raised for a moment when
// the LED is off. With no shield fitted the pin reads high: never pressed.
const int SHIELD_BUTTON_PIN = LED_BUILTIN;
const uint32_t SHIELD_BUTTON_POLL_MS = 10;  // rarely enough that the LED does not glow

bool shieldButtonDown() {
  static bool down = false;
  static uint32_t polledAt = 0;
  const uint32_t t = millis();
  if (t - polledAt < SHIELD_BUTTON_POLL_MS) return down;
  polledAt = t;

  const uint32_t name = (uint32_t)digitalPinToPinName(SHIELD_BUTTON_PIN);
  NRF_GPIO_Type *port = (name >> 5) ? NRF_P1 : NRF_P0;
  const uint32_t bit = 1UL << (name & 31);
  port->PIN_CNF[name & 31] = (GPIO_PIN_CNF_DIR_Output << GPIO_PIN_CNF_DIR_Pos)
                             | (GPIO_PIN_CNF_INPUT_Connect << GPIO_PIN_CNF_INPUT_Pos)
                             | (GPIO_PIN_CNF_PULL_Pullup << GPIO_PIN_CNF_PULL_Pos)
                             | (GPIO_PIN_CNF_DRIVE_S0S1 << GPIO_PIN_CNF_DRIVE_Pos)
                             | (GPIO_PIN_CNF_SENSE_Disabled << GPIO_PIN_CNF_SENSE_Pos);
  const bool wasHigh = (port->OUT & bit) != 0;
  if (!wasHigh) {
    port->OUTSET = bit;
    delayMicroseconds(20);
  }
  down = (port->IN & bit) == 0;
  if (!wasHigh) port->OUTCLR = bit;
  return down;
}

bool pressWindowOpen = false;  // waiting to see whether a second press follows
bool buttonEventDue = false;   // report a fall event as soon as there is a window to send

uint16_t retainedCheck() {
  uint16_t sum = 0x5A5A;
  for (uint8_t b : retained.key) sum = (uint16_t)(sum * 31 + b);
  return (uint16_t)(sum * 31 + retained.claimed * 2 + retained.armed);
}

void saveRetained(const uint8_t *key, bool armed) {
  retained.magic = RETAINED_MAGIC;
  retained.claimed = key != nullptr;
  if (key) memcpy(retained.key, key, sizeof(retained.key));
  else memset(retained.key, 0, sizeof(retained.key));
  retained.armed = armed;
  retained.check = retainedCheck();
}

uint16_t sequence = 0;
uint32_t nextSampleAt = 0;
float ax = 0, ay = 0, az = 1, gx = 0, gy = 0, gz = 0;

int16_t toInt16(float value) {
  return (int16_t)constrain(lroundf(value), -32768L, 32767L);
}

void fail(int blinkMs) {
  // Blink forever so a missing sensor or radio is visible without a serial monitor.
  while (true) {
    digitalWrite(LED_BUILTIN, !digitalRead(LED_BUILTIN));
    delay(blinkMs);
  }
}

void onModelUpdated(const fedtiny_model_t &updated) {
  Serial.print("Model updated to version ");
  Serial.println(updated.version);
}

void onPairingChanged(bool paired) {
  saveRetained(fed.ownerKey(), false);
  pressWindowOpen = buttonEventDue = false;
  Serial.println(paired ? "Paired with a phone" : "Forgotten: back in pairing mode");
}

void setup() {
  // Why the board started. A press of the reset button is a pin reset; some
  // bootloaders clear the register, in which case surviving memory is the clue.
  const uint32_t reason = NRF_POWER->RESETREAS;
  NRF_POWER->RESETREAS = reason;
  const bool byItself = reason != 0 && !(reason & POWER_RESETREAS_RESETPIN_Msk);  // crash, watchdog
  const bool remembered = retained.magic == RETAINED_MAGIC && retained.check == retainedCheck() && retained.claimed;
  const bool pressed = remembered && !byItself;
  const bool repair = pressed && retained.armed;  // the second press

  pinMode(LED_BUILTIN, OUTPUT);
  if (BUTTON_PIN >= 0) pinMode(BUTTON_PIN, INPUT_PULLUP);
  Serial.begin(115200);
  fall_detector_init(&detector);
  FEDTINY_MODEL_INIT(&model, fall, FALL_NUM_PARAMS);

  if (!IMU.begin()) fail(100);  // fast blink: IMU not found (wrong board revision selected?)

  // What the phone app needs to turn our int16 samples back into g and deg/s.
  uint8_t appInfo[6];
  fedtiny_put_u16(appInfo, SAMPLE_RATE_HZ);
  fedtiny_put_u16(appInfo + 2, (uint16_t)ACCEL_LSB_PER_G);
  fedtiny_put_u16(appInfo + 4, (uint16_t)lroundf(GYRO_LSB_PER_DPS * 10.0f));

  fed.onModelUpdated(onModelUpdated);
  fed.onPairingChanged(onPairingChanged);
  if (remembered && !repair) {
    fed.enablePairing(retained.key);  // still this phone's sensor
    saveRetained(retained.key, pressed);
    pressWindowOpen = pressed;
  } else {
    fed.enablePairing();  // this sensor serves one phone, and has none yet
    saveRetained(nullptr, false);
  }
  // Advertises as "FedTiny-A1B2", unique per board.
  if (!fed.begin("FedTiny", appInfo, sizeof(appInfo))) fail(500);  // slow blink: Bluetooth failed to start

  nextSampleAt = micros();
  Serial.print("Advertising as ");
  Serial.println(fed.name());
  Serial.println(repair ? "Button pressed twice: back in pairing mode"
                 : pressed ? "Button pressed: reporting a fall event unless it is pressed again"
                 : fed.pairingMode() ? "Pairing mode: waiting for a phone" : "Paired: waiting for its phone");
}

// One press reports a fall event, once the chance of a second press has passed.
void handleResetButton() {
  if (!pressWindowOpen || millis() < SECOND_PRESS_MS) return;
  pressWindowOpen = false;
  saveRetained(fed.ownerKey(), false);
  buttonEventDue = true;
}

// The shield's button or the optional one on BUTTON_PIN: short press = fall event, hold = re-pair.
void handleWiredButton() {
  static bool down = false, held = false;
  static uint32_t downAt = 0;
  const bool now = (BUTTON_PIN >= 0 && digitalRead(BUTTON_PIN) == LOW) || shieldButtonDown();
  const uint32_t t = millis();
  if (now && !down) {
    down = true;
    held = false;
    downAt = t;
  } else if (now && !held && t - downAt >= BUTTON_HOLD_MS) {
    held = true;
    fed.forgetOwner();  // onPairingChanged() records it
  } else if (!now && down) {
    down = false;
    // Shorter than 30 ms is contact bounce.
    if (!held && t - downAt >= 30 && !fed.pairingMode()) buttonEventDue = true;
  }
}

// The wearer asked for it, so it always asks, whatever the model thinks.
void sendButtonEvent() {
  static int16_t snapshot[FALL_WINDOW * FALL_CHANNELS];
  if (!buttonEventDue || fed.eventBusy() || !fall_detector_snapshot(&detector, snapshot)) return;
  buttonEventDue = false;
  fed.sendEvent(snapshot, 255, FEDTINY_FLAG_ASK | FALL_FLAG_BUTTON);
  Serial.println("Button: fall event reported");
}

void sampleAndDetect() {
  const int16_t sample[FALL_CHANNELS] = {
    toInt16(ax * ACCEL_LSB_PER_G), toInt16(ay * ACCEL_LSB_PER_G), toInt16(az * ACCEL_LSB_PER_G),
    toInt16(gx * GYRO_LSB_PER_DPS), toInt16(gy * GYRO_LSB_PER_DPS), toInt16(gz * GYRO_LSB_PER_DPS),
  };

  // Live trace for the app's signal view, only while a screen is showing it.
  if (fed.streamWanted()) {
    uint8_t packet[14];
    fedtiny_put_u16(packet, sequence++);
    for (int c = 0; c < FALL_CHANNELS; c++) fedtiny_put_u16(packet + 2 + c * 2, (uint16_t)sample[c]);
    fed.stream(packet, sizeof(packet));
  }

  // The detector must see every sample to keep its history intact.
  static int16_t captured[FALL_WINDOW * FALL_CHANNELS];
  const bool impact = fall_detector_push(&detector, sample, ACCEL_LSB_PER_G, captured);
  sendButtonEvent();
  if (!impact) return;
  // Still sending the previous event (a second or two): skip this one. An event
  // that is only waiting for a phone is replaced, so the newest impact wins.
  if (fed.eventBusy()) return;

  // With no model loaded every impact scores 255, so the wearer is always asked
  // and labels keep coming in. The alert threshold arrives with each model.
  uint8_t score = 255;
  uint8_t flags = FEDTINY_FLAG_ASK;
  if (model.version != 0) {
    const uint8_t threshold = model.config_len > 0 ? model.config[0] : 128;
    score = fall_score(model.weights, captured, ACCEL_LSB_PER_G, GYRO_LSB_PER_DPS);
    flags = score >= threshold ? FEDTINY_FLAG_ASK : 0;
  }
  fed.sendEvent(captured, score, flags);
}

void loop() {
  fed.poll();
  handleResetButton();
  handleWiredButton();
  // Blinking = pairing mode, steady = connected to its phone, off = out of reach.
  // Flickering = the button was just pressed; press again now to re-pair.
  const bool led = pressWindowOpen ? (millis() % 200UL) < 100UL
                   : fed.pairingMode() ? (millis() % 1000UL) < 120UL : fed.ready();
  digitalWrite(LED_BUILTIN, led ? HIGH : LOW);

  // Keep the latest reading; the sensor runs faster than we sample.
  if (IMU.accelerationAvailable()) IMU.readAcceleration(ax, ay, az);  // g
  if (IMU.gyroscopeAvailable()) IMU.readGyroscope(gx, gy, gz);        // deg/s

  uint32_t now = micros();
  if ((int32_t)(now - nextSampleAt) >= 0) {
    nextSampleAt += SAMPLE_PERIOD_US;
    // If we fell far behind (radio stall), resynchronise instead of bursting.
    if ((int32_t)(now - nextSampleAt) > (int32_t)(5 * SAMPLE_PERIOD_US)) nextSampleAt = now + SAMPLE_PERIOD_US;
    sampleAndDetect();
  }
}
