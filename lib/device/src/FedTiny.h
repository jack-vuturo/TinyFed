/*
  FedTiny.h: the FedTiny device library for ArduinoBLE boards.

  It runs the Bluetooth side of a federated TinyML device so a sketch only has
  to supply the model and decide when something is worth reporting:

    FEDTINY_MODEL_BUFFERS(net, NUM_PARAMS);
    fedtiny_model_t model;
    uint8_t eventBytes[EVENT_BYTES];
    FedTinyDevice fed(model, eventBytes, sizeof(eventBytes));

    void setup() {
      FEDTINY_MODEL_INIT(&model, net, NUM_PARAMS);
      fed.begin("MyDevice");
    }
    void loop() {
      fed.poll();
      if (somethingHappened() && !fed.eventBusy()) {
        fillEvent(fed.eventBuffer());
        uint8_t score = model.version ? runModel(model.weights, fed.eventBuffer()) : 255;
        fed.sendEvent(score, score >= threshold ? FEDTINY_FLAG_ASK : 0);
      }
    }

  The phone (lib/phone) receives each event, gets it labelled, trains, and
  writes new weights back, which land in `model.weights` when complete.

  Requires the ArduinoBLE library. One FedTinyDevice per sketch.
*/
#ifndef FEDTINY_H
#define FEDTINY_H

#include <Arduino.h>
#include <ArduinoBLE.h>

#include "fedtiny_core.h"

class FedTinyDevice {
 public:
  /* `eventBuffer` holds the event being delivered and must stay valid. */
  FedTinyDevice(fedtiny_model_t &model, uint8_t *eventBuffer, uint16_t eventBytes)
      : model_(model),
        event_(eventBuffer),
        eventBytes_(eventBytes),
        service_(FEDTINY_SERVICE_UUID),
        streamChar_(FEDTINY_STREAM_UUID, BLENotify, FEDTINY_PACKET_MAX),
        infoChar_(FEDTINY_INFO_UUID, BLERead, FEDTINY_PACKET_MAX),
        eventChar_(FEDTINY_EVENT_UUID, BLENotify, FEDTINY_PACKET_MAX),
        controlChar_(FEDTINY_CONTROL_UUID, BLEWrite, FEDTINY_PACKET_MAX) {}

  /* Starts Bluetooth and advertises as "<namePrefix>-XXXX", where XXXX comes
     from the board's address. `appInfo` is up to 12 bytes the phone app reads on
     connect (sensor scales, sample rate, anything it needs to decode events).
     Returns false if the radio did not start. */
  bool begin(const char *namePrefix, const uint8_t *appInfo = nullptr, uint8_t appInfoLen = 0) {
    if (eventBytes_ > FEDTINY_EVENT_MAX_BYTES) return false;
    if (!BLE.begin()) return false;
    instance() = this;
    appInfoLen_ = appInfoLen > FEDTINY_APP_INFO_MAX ? FEDTINY_APP_INFO_MAX : appInfoLen;
    if (appInfoLen_) memcpy(appInfo_, appInfo, appInfoLen_);

    String address = BLE.address();
    snprintf(name_, sizeof(name_), "%.10s-%c%c%c%c", namePrefix, toupper(address[12]),
             toupper(address[13]), toupper(address[15]), toupper(address[16]));
    BLE.setLocalName(name_);
    BLE.setDeviceName(name_);
    BLE.setAdvertisedService(service_);
    // 7.5-15 ms connection interval leaves headroom for the stream and event bursts.
    BLE.setConnectionInterval(6, 12);

    service_.addCharacteristic(streamChar_);
    service_.addCharacteristic(infoChar_);
    service_.addCharacteristic(eventChar_);
    service_.addCharacteristic(controlChar_);
    BLE.addService(service_);
    controlChar_.setEventHandler(BLEWritten, onControlWritten);
    BLE.setEventHandler(BLEDisconnected, onDisconnected);
    writeInfo();
    return BLE.advertise();
  }

  /* Call every pass of loop(): services Bluetooth and sends a few packets of a
     pending event, so a whole event goes out over about a second without
     holding up the sketch. */
  void poll() {
    BLE.poll();
    if (nextPacket_ < 0 || !BLE.connected() || !eventChar_.subscribed()) return;
    const int total = fedtiny_event_packets(eventBytes_);
    for (int i = 0; i < packetsPerPoll_ && nextPacket_ < total; i++) {
      uint8_t packet[FEDTINY_PACKET_MAX];
      const uint32_t age = (millis() - eventAtMs_) / 1000UL;
      const size_t n = fedtiny_event_packet(packet, eventId_, (uint8_t)nextPacket_, eventModelVersion_,
                                            eventScore_, eventFlags_,
                                            (uint16_t)(age > 65535UL ? 65535UL : age), event_, eventBytes_);
      eventChar_.writeValue(packet, n);
      nextPacket_++;
    }
    if (nextPacket_ >= total) nextPacket_ = -1;
  }

  bool connected() { return BLE.connected(); }
  const char *name() const { return name_; }

  /* ---- Events ---- */

  /* Fill this, then call sendEvent(). Do not touch it while eventBusy(). */
  uint8_t *eventBuffer() { return event_; }
  uint16_t eventBytes() const { return eventBytes_; }

  /* True while an event is partway through being sent. An event that is only
     waiting for a phone is not busy: a newer one may replace it. */
  bool eventBusy() const { return nextPacket_ > 0; }

  /* Queues the event in eventBuffer(). It is kept until a phone has received
     it, so one that happens out of range is delivered on reconnect, with its
     age. Returns false (and changes nothing) while eventBusy(). */
  bool sendEvent(uint8_t score, uint8_t flags) {
    if (eventBusy()) return false;
    eventId_++;
    eventModelVersion_ = model_.version;
    eventScore_ = score;
    eventFlags_ = flags;
    eventAtMs_ = millis();
    haveEvent_ = true;
    nextPacket_ = 0;
    return true;
  }

  /* Convenience for payloads kept elsewhere: copies, then queues. */
  bool sendEvent(const void *payload, uint8_t score, uint8_t flags) {
    if (eventBusy()) return false;
    memcpy(event_, payload, eventBytes_);
    return sendEvent(score, flags);
  }

  void setPacketsPerPoll(uint8_t n) { packetsPerPoll_ = n ? n : 1; }

  /* ---- Live stream (optional, application-defined) ---- */

  /* True while a phone is listening; skip building packets otherwise. */
  bool streamWanted() { return BLE.connected() && streamChar_.subscribed(); }
  void stream(const uint8_t *data, size_t len) {
    streamChar_.writeValue(data, len > FEDTINY_PACKET_MAX ? FEDTINY_PACKET_MAX : len);
  }

  /* ---- Model ---- */

  /* Called after a complete, verified model has replaced the old one. */
  void onModelUpdated(void (*callback)(const fedtiny_model_t &)) { onModel_ = callback; }

 private:
  static FedTinyDevice *&instance() {
    static FedTinyDevice *self = nullptr;
    return self;
  }

  void writeInfo() {
    uint8_t info[FEDTINY_PACKET_MAX];
    const size_t n = fedtiny_info(info, &model_, eventBytes_, appInfo_, appInfoLen_);
    infoChar_.writeValue(info, n);
  }

  static void onControlWritten(BLEDevice, BLECharacteristic characteristic) {
    FedTinyDevice *self = instance();
    if (!self) return;
    const int result = fedtiny_control(&self->model_, characteristic.value(), characteristic.valueLength());
    if (result == FEDTINY_COMMITTED) {
      self->writeInfo();
      if (self->onModel_) self->onModel_(self->model_);
    } else if (result == FEDTINY_RESEND && self->haveEvent_) {
      self->nextPacket_ = 0;
    }
  }

  static void onDisconnected(BLEDevice) {
    FedTinyDevice *self = instance();
    if (!self) return;
    fedtiny_upload_abort(&self->model_);                // abandon a half-sent model
    if (self->nextPacket_ >= 0) self->nextPacket_ = 0;  // an interrupted event starts over
  }

  fedtiny_model_t &model_;
  uint8_t *event_;
  uint16_t eventBytes_;
  BLEService service_;
  BLECharacteristic streamChar_, infoChar_, eventChar_, controlChar_;

  uint8_t appInfo_[FEDTINY_APP_INFO_MAX];
  uint8_t appInfoLen_ = 0;
  char name_[16] = "";
  void (*onModel_)(const fedtiny_model_t &) = nullptr;

  uint8_t eventId_ = 0, eventScore_ = 0, eventFlags_ = 0;
  uint16_t eventModelVersion_ = 0;
  uint32_t eventAtMs_ = 0;
  bool haveEvent_ = false;
  int nextPacket_ = -1;  // -1 = nothing to send
  uint8_t packetsPerPoll_ = 3;
};

#endif /* FEDTINY_H */
