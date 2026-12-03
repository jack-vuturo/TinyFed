/*
  FedTinyFall: on-board fall detection for the FedTiny phone app.

  The board watches the IMU at 50 Hz. A hard impact captures the 2 seconds
  around it, the board scores that window with its own copy of the fall model,
  and sends the window and score to the phone. The phone asks the wearer
  "Did you fall?", trains on the answer, and writes improved weights back here.

  Board:      Arduino Nano 33 BLE Sense (Rev1 or Rev2)
  Libraries:  ArduinoBLE, plus
                Rev1: Arduino_LSM9DS1
                Rev2: Arduino_BMI270_BMM150   (uncomment NANO33_BLE_SENSE_REV2 below)

  BLE service fed10000-7a1c-4b6e-9d2f-1e5a3c0b8d41 (formats in fedtiny_core.h):
    fed10001  notify  live samples, for the app's signal trace (only while subscribed)
    fed10002  read    sample rate, scales, model version
    fed10003  notify  fall events: header + window in 68 packets
    fed10004  write   model upload, resend last event

  The model lives in RAM. After a power cycle the board reports version 0 and
  treats every impact as a possible fall until the phone uploads the model
  again, which the app does automatically on connect.
*/

// #define NANO33_BLE_SENSE_REV2

#include <ArduinoBLE.h>
#ifdef NANO33_BLE_SENSE_REV2
#include <Arduino_BMI270_BMM150.h>
#else
#include <Arduino_LSM9DS1.h>
#endif

#include "fedtiny_core.h"

const uint16_t SAMPLE_RATE_HZ = 50;
const uint32_t SAMPLE_PERIOD_US = 1000000UL / SAMPLE_RATE_HZ;

// int16 scaling. 8192 LSB/g covers +-4 g; 16.4 LSB per deg/s covers +-2000 deg/s.
const float ACCEL_LSB_PER_G = 8192.0f;
const float GYRO_LSB_PER_DPS = 16.4f;

BLEService service("fed10000-7a1c-4b6e-9d2f-1e5a3c0b8d41");
BLECharacteristic imuChar("fed10001-7a1c-4b6e-9d2f-1e5a3c0b8d41", BLENotify, 14);
BLECharacteristic infoChar("fed10002-7a1c-4b6e-9d2f-1e5a3c0b8d41", BLERead, 12);
BLECharacteristic eventChar("fed10003-7a1c-4b6e-9d2f-1e5a3c0b8d41", BLENotify, FT_PACKET_MAX);
BLECharacteristic controlChar("fed10004-7a1c-4b6e-9d2f-1e5a3c0b8d41", BLEWrite, FT_PACKET_MAX);

ft_model_t model;        // the model in use
ft_upload_t upload;      // a model being received
ft_detector_t detector;  // impact trigger and its 2 s history

// The most recent event. It is kept until a phone has received it, so a fall
// that happens out of Bluetooth range is delivered on reconnect.
int16_t eventWindow[FT_WINDOW * FT_CHANNELS];
uint8_t eventId = 0;
uint8_t eventScore = 0;
uint8_t eventFlags = 0;
uint16_t eventModelVersion = 0;
uint32_t eventAtMs = 0;
bool haveEvent = false;
int eventNextPacket = -1;  // -1 = nothing to send

char localName[16];
uint16_t sequence = 0;
uint32_t nextSampleAt = 0;
float ax = 0, ay = 0, az = 1, gx = 0, gy = 0, gz = 0;

int16_t toInt16(float value) {
  return (int16_t)constrain(lroundf(value), -32768L, 32767L);
}

void writeInfo() {
  uint8_t info[12];
  ft_put_u16(info, SAMPLE_RATE_HZ);
  ft_put_u16(info + 2, (uint16_t)ACCEL_LSB_PER_G);
  ft_put_u16(info + 4, (uint16_t)lroundf(GYRO_LSB_PER_DPS * 10.0f));
  ft_put_u16(info + 6, model.version);
  ft_put_u16(info + 8, FT_NUM_PARAMS);
  ft_put_u16(info + 10, FT_WINDOW);
  infoChar.writeValue(info, sizeof(info));
}

void fail(int blinkMs) {
  // Blink forever so a missing sensor or radio is visible without a serial monitor.
  while (true) {
    digitalWrite(LED_BUILTIN, !digitalRead(LED_BUILTIN));
    delay(blinkMs);
  }
}

void onControlWritten(BLEDevice, BLECharacteristic characteristic) {
  int result = ft_control(&upload, &model, characteristic.value(), characteristic.valueLength());
  if (result == FT_CTRL_COMMITTED) {
    writeInfo();
    Serial.print("Model updated to version ");
    Serial.println(model.version);
  } else if (result == FT_CTRL_RESEND && haveEvent) {
    eventNextPacket = 0;
  }
}

void onDisconnected(BLEDevice) {
  upload.active = false;                       // abandon a half-sent model
  if (eventNextPacket >= 0) eventNextPacket = 0;  // an interrupted event starts over
}

void setup() {
  pinMode(LED_BUILTIN, OUTPUT);
  Serial.begin(115200);
  ft_detector_init(&detector);

  if (!IMU.begin()) fail(100);  // fast blink: IMU not found (wrong board revision selected?)
  if (!BLE.begin()) fail(500);  // slow blink: Bluetooth radio failed to start

  // Unique name per board, from the last two bytes of its address: "FedTiny-A1B2".
  String address = BLE.address();
  snprintf(localName, sizeof(localName), "FedTiny-%c%c%c%c",
           toupper(address[12]), toupper(address[13]), toupper(address[15]), toupper(address[16]));
  BLE.setLocalName(localName);
  BLE.setDeviceName(localName);
  BLE.setAdvertisedService(service);
  // 7.5-15 ms connection interval leaves headroom for the live trace and event bursts.
  BLE.setConnectionInterval(6, 12);

  service.addCharacteristic(imuChar);
  service.addCharacteristic(infoChar);
  service.addCharacteristic(eventChar);
  service.addCharacteristic(controlChar);
  BLE.addService(service);
  controlChar.setEventHandler(BLEWritten, onControlWritten);
  BLE.setEventHandler(BLEDisconnected, onDisconnected);
  writeInfo();

  BLE.advertise();
  nextSampleAt = micros();
  Serial.print("Advertising as ");
  Serial.println(localName);
}

void sampleAndDetect() {
  const int16_t sample[FT_CHANNELS] = {
    toInt16(ax * ACCEL_LSB_PER_G), toInt16(ay * ACCEL_LSB_PER_G), toInt16(az * ACCEL_LSB_PER_G),
    toInt16(gx * GYRO_LSB_PER_DPS), toInt16(gy * GYRO_LSB_PER_DPS), toInt16(gz * GYRO_LSB_PER_DPS),
  };

  if (BLE.connected() && imuChar.subscribed()) {
    uint8_t packet[14];
    ft_put_u16(packet, sequence++);
    for (int c = 0; c < FT_CHANNELS; c++) ft_put_u16(packet + 2 + c * 2, (uint16_t)sample[c]);
    imuChar.writeValue(packet, sizeof(packet));
  }

  // The detector must see every sample to keep its history intact.
  static int16_t captured[FT_WINDOW * FT_CHANNELS];
  if (!ft_detector_push(&detector, sample, ACCEL_LSB_PER_G, captured)) return;
  // Still sending the previous event (about a second): skip this one. An event
  // that is only waiting for a phone is replaced, so the newest impact wins.
  if (eventNextPacket > 0) return;
  memcpy(eventWindow, captured, sizeof(eventWindow));

  eventId++;
  eventModelVersion = model.version;
  eventScore = ft_score(&model, eventWindow, ACCEL_LSB_PER_G, GYRO_LSB_PER_DPS);
  // With no model loaded the score is 255, so the wearer is always asked.
  eventFlags = (model.version == 0 || eventScore >= model.threshold) ? FT_FLAG_ALERT : 0;
  eventAtMs = millis();
  haveEvent = true;
  eventNextPacket = 0;
}

void sendEventPackets() {
  if (eventNextPacket < 0 || !BLE.connected() || !eventChar.subscribed()) return;
  // A few packets per pass keeps sampling on schedule; the whole event takes about a second.
  for (int i = 0; i < 3 && eventNextPacket < FT_EVENT_PACKETS; i++) {
    uint8_t packet[FT_PACKET_MAX];
    uint32_t age = (millis() - eventAtMs) / 1000UL;
    size_t n = ft_event_packet(packet, eventId, (uint8_t)eventNextPacket, eventModelVersion, eventScore,
                               eventFlags, (uint16_t)(age > 65535UL ? 65535UL : age), eventWindow);
    eventChar.writeValue(packet, n);
    eventNextPacket++;
  }
  if (eventNextPacket >= FT_EVENT_PACKETS) eventNextPacket = -1;
}

void loop() {
  BLE.poll();
  digitalWrite(LED_BUILTIN, BLE.connected() ? HIGH : LOW);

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
  sendEventPackets();
}
