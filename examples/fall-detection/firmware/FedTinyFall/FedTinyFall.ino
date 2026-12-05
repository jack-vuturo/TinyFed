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
  and off otherwise, and any other phone is refused. To pair with a different
  phone, press the reset button (or choose "Forget this sensor" in the app).
  The owner, like the model, lives in RAM.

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
  Serial.println(paired ? "Paired with a phone" : "Forgotten: back in pairing mode");
}

void setup() {
  pinMode(LED_BUILTIN, OUTPUT);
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
  fed.enablePairing();  // this sensor serves one phone
  // Advertises as "FedTiny-A1B2", unique per board.
  if (!fed.begin("FedTiny", appInfo, sizeof(appInfo))) fail(500);  // slow blink: Bluetooth failed to start

  nextSampleAt = micros();
  Serial.print("Advertising as ");
  Serial.println(fed.name());
  Serial.println("Pairing mode: waiting for a phone");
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
  if (!fall_detector_push(&detector, sample, ACCEL_LSB_PER_G, captured)) return;
  // Still sending the previous event (about a second): skip this one. An event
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
  // Blinking = pairing mode, steady = connected to its phone, off = out of reach.
  const bool led = fed.pairingMode() ? (millis() % 1000UL) < 120UL : fed.ready();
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
