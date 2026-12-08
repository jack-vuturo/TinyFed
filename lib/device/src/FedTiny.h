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

  Pairing is optional: call fed.enablePairing() before begin() and the device
  belongs to the first phone that connects, refusing every other phone until
  it is reset or its owner tells it to forget.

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
  /* Call before begin() to make this device belong to one phone. With no owner
     it is in pairing mode and says so in its advertisement; the first phone to
     send its key becomes the owner. After that only that phone is served: any
     other connection gets no data and is dropped after 5 seconds. A reset, or
     the owner's "forget" command, puts it back in pairing mode. The owner, like
     the model, lives in RAM; a sketch that keeps ownerKey() somewhere that
     survives a restart can pass it back here to stay with the same phone. */
  void enablePairing(const uint8_t *ownerKey = nullptr) {
    pairingEnabled_ = true;
    fedtiny_pairing_init(&pairing_);
    if (ownerKey) fedtiny_pairing_restore(&pairing_, ownerKey);
  }

  /* The owner's 8-byte key, or nullptr while no phone owns this device. */
  const uint8_t *ownerKey() const { return pairingEnabled_ && pairing_.claimed ? pairing_.key : nullptr; }

  /* Forget the owner from the device's side (a button, say): drops the phone if
     one is connected and goes back to pairing mode. */
  void forgetOwner() {
    if (!pairingEnabled_ || !pairing_.claimed) return;
    fedtiny_pairing_init(&pairing_);
    writeInfo();
    if (BLE.connected()) dropLink_ = true;  // advertising restarts in poll()
    else advertise();
    if (onPairing_) onPairing_(false);
  }

  /* True while pairing is enabled and no phone owns this device. */
  bool pairingMode() const { return pairingEnabled_ && !pairing_.claimed; }

  /* True while a phone this device serves is connected: any phone without
     pairing, the owner with it. */
  bool ready() { return BLE.connected() && served(); }

  /* Called when a phone claims the device (true) or it is forgotten (false). */
  void onPairingChanged(void (*callback)(bool paired)) { onPairing_ = callback; }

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
    return advertise();
  }

  /* Call every pass of loop(): services Bluetooth and sends the next packet of a
     pending event, so a whole event goes out over a second or two without
     holding up the sketch. Packets are spaced out: written back to back, some
     never reached an iPhone, however often the event was sent again. */
  void poll() {
    BLE.poll();
    if (pairingEnabled_) managePairing();
    if (nextPacket_ < 0 || !BLE.connected() || !served() || !eventChar_.subscribed()) return;
    const int total = fedtiny_event_packets(eventBytes_);
    const uint32_t now = millis();
    if (nextPacket_ > 0 && now - lastPacketMs_ < packetGapMs_) return;
    lastPacketMs_ = now;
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

  /* Event pacing: `n` packets at a time, at least `ms` apart. The defaults, one
     packet every 20 ms, deliver reliably to phones. */
  void setPacketsPerPoll(uint8_t n) { packetsPerPoll_ = n ? n : 1; }
  void setPacketGapMs(uint16_t ms) { packetGapMs_ = ms; }

  /* ---- Live stream (optional, application-defined) ---- */

  /* True while a phone is listening; skip building packets otherwise. */
  bool streamWanted() { return BLE.connected() && served() && streamChar_.subscribed(); }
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
    if (pairingEnabled_) info[FEDTINY_INFO_STATE] = fedtiny_pairing_state(&pairing_);
    infoChar_.writeValue(info, n);
  }

  bool served() const { return !pairingEnabled_ || pairing_.unlocked; }

  // Phones scanning for a device to set up see whether this one is in pairing
  // mode: manufacturer data "FT" + state.
  bool advertise() {
    if (pairingEnabled_) {
      const uint8_t data[3] = {'F', 'T', fedtiny_pairing_state(&pairing_)};
      BLE.stopAdvertise();
      BLE.setManufacturerData(FEDTINY_ADV_COMPANY, data, sizeof(data));
    }
    return BLE.advertise();
  }

  // Drops phones that do not own this device, and keeps the advertisement current.
  void managePairing() {
    const bool connected = BLE.connected();
    const uint32_t now = millis();
    if (connected && !wasConnected_) connectedAtMs_ = now;
    // Rebuilt once the link is down, so it always carries the current state.
    if (!connected && wasConnected_) advertise();
    wasConnected_ = connected;
    if (connected && (dropLink_ || (!pairing_.unlocked && now - connectedAtMs_ > FEDTINY_UNLOCK_TIMEOUT_MS))) {
      BLE.disconnect();
    }
    dropLink_ = false;
  }

  static void onControlWritten(BLEDevice, BLECharacteristic characteristic) {
    FedTinyDevice *self = instance();
    if (!self) return;
    if (self->pairingEnabled_) {
      const uint8_t *data = characteristic.value();
      const int length = characteristic.valueLength();
      if (length >= 1 && (data[0] == FEDTINY_CMD_PAIR || data[0] == FEDTINY_CMD_FORGET)) {
        const bool wasClaimed = self->pairing_.claimed;
        if (fedtiny_pairing_control(&self->pairing_, data, (size_t)length)) {
          self->writeInfo();
          if (self->pairing_.claimed != wasClaimed) {
            if (!self->pairing_.claimed) self->dropLink_ = true;  // advertising restarts in poll()
            if (self->onPairing_) self->onPairing_(self->pairing_.claimed);
          }
        }
        return;
      }
      if (!self->pairing_.unlocked) return;  // not this device's phone
    }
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
    if (self->pairingEnabled_) {
      fedtiny_pairing_disconnected(&self->pairing_);
      self->writeInfo();
    }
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

  fedtiny_pairing_t pairing_;  // which phone owns this device
  bool pairingEnabled_ = false;
  void (*onPairing_)(bool) = nullptr;
  uint32_t connectedAtMs_ = 0;
  bool wasConnected_ = false;
  bool dropLink_ = false;  // set in a BLE callback, acted on in poll()

  uint8_t eventId_ = 0, eventScore_ = 0, eventFlags_ = 0;
  uint16_t eventModelVersion_ = 0;
  uint32_t eventAtMs_ = 0;
  bool haveEvent_ = false;
  int nextPacket_ = -1;  // -1 = nothing to send
  uint8_t packetsPerPoll_ = 1;
  uint16_t packetGapMs_ = 20;
  uint32_t lastPacketMs_ = 0;
};

#endif /* FEDTINY_H */
