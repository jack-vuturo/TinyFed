/*
  fedtiny_core.h: the device side of the FedTiny protocol, with no hardware in it.

  - model storage and the staged, checksummed model upload (phone -> device)
  - event packets (device -> phone): a sample the phone may label and train on
  - the info record the phone reads on connect
  - pairing: optionally, a device that serves only the one phone that owns it

  The library never looks inside the model or the event payload. Weights are a
  flat float32 array of whatever length the application declares, and an event
  is whatever bytes the application wants a label for. Inference, triggering and
  sensor handling stay in the application.

  Plain C99 with caller-provided buffers and no allocation, so the same file
  runs on a microcontroller and compiles on a PC for tests (see test/host.c).
  FedTiny.h wraps it for ArduinoBLE. The phone-side counterpart is
  lib/phone/src/protocol.ts; keep the two in sync.

  All multi-byte values are little-endian. Every packet fits the default
  23-byte ATT MTU (20 bytes of payload).
*/
#ifndef FEDTINY_CORE_H
#define FEDTINY_CORE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

#define FEDTINY_PROTOCOL 2

#define FEDTINY_SERVICE_UUID "fed10000-7a1c-4b6e-9d2f-1e5a3c0b8d41"
#define FEDTINY_STREAM_UUID "fed10001-7a1c-4b6e-9d2f-1e5a3c0b8d41"  /* notify: application-defined live data */
#define FEDTINY_INFO_UUID "fed10002-7a1c-4b6e-9d2f-1e5a3c0b8d41"    /* read:   fedtiny_info() */
#define FEDTINY_EVENT_UUID "fed10003-7a1c-4b6e-9d2f-1e5a3c0b8d41"   /* notify: fedtiny_event_packet() */
#define FEDTINY_CONTROL_UUID "fed10004-7a1c-4b6e-9d2f-1e5a3c0b8d41" /* write:  fedtiny_control() */

#define FEDTINY_PACKET_MAX 20
#define FEDTINY_EVENT_CHUNK 18                             /* payload bytes per event packet */
#define FEDTINY_EVENT_MAX_BYTES (255 * FEDTINY_EVENT_CHUNK) /* packet index is one byte */
#define FEDTINY_CONFIG_MAX 15                              /* application bytes sent with a model */
#define FEDTINY_INFO_HEADER 8
#define FEDTINY_APP_INFO_MAX 12                            /* application bytes in the info record */
#define FEDTINY_MAX_PARAMS 65535u

/* Event flags. Bit 0 is the library's; bits 1-7 are the application's. */
#define FEDTINY_FLAG_ASK 0x01 /* the device wants this event labelled now */

#define FEDTINY_CMD_BEGIN 0x01  /* u16 version, u16 param count, 0-15 config bytes */
#define FEDTINY_CMD_DATA 0x02   /* u16 first index, then 1-4 float32 */
#define FEDTINY_CMD_COMMIT 0x03 /* u32 sum of all weight bytes */
#define FEDTINY_CMD_RESEND 0x04 /* send the last event again */
#define FEDTINY_CMD_PAIR 0x05   /* 8-byte phone key: claims a device in pairing mode, or unlocks its own */
#define FEDTINY_CMD_FORGET 0x06 /* owner only: forget the phone and go back to pairing mode */

/* Pairing state, byte 1 of the info record. 0 = the device does not use pairing
   and serves any phone. */
#define FEDTINY_KEY_BYTES 8
#define FEDTINY_STATE_PAIRING 0x01  /* no phone owns this device; any phone may claim it */
#define FEDTINY_STATE_UNLOCKED 0x02 /* the connected phone has proved it is the owner */
#define FEDTINY_STATE_PAIRED 0x04   /* this device uses pairing (set with either bit above, or alone when locked) */
#define FEDTINY_UNLOCK_TIMEOUT_MS 5000UL /* a phone that has not unlocked by then is dropped */

/* Advertised manufacturer data while pairing is in use: "FT", then the state. */
#define FEDTINY_ADV_COMPANY 0xFFFF /* the company id reserved for tests */

enum { FEDTINY_OK = 0, FEDTINY_COMMITTED = 1, FEDTINY_RESEND = 2, FEDTINY_ERROR = -1 };

typedef struct {
  float *weights;      /* the model in use: num_params values */
  uint16_t num_params;
  uint16_t version;    /* 0 = no model loaded yet */
  /* Application settings that arrive with the weights and switch over with
     them, such as a decision threshold. Opaque to the library. */
  uint8_t config[FEDTINY_CONFIG_MAX];
  uint8_t config_len;

  /* An upload in progress. */
  float *staging;      /* num_params values */
  uint8_t *received;   /* one bit per value: (num_params + 7) / 8 bytes */
  uint16_t staged_version;
  uint8_t staged_config[FEDTINY_CONFIG_MAX];
  uint8_t staged_config_len;
  bool uploading;
} fedtiny_model_t;

/* Declares the three buffers a model of `n` parameters needs. */
#define FEDTINY_MODEL_BUFFERS(name, n) \
  static float name##_weights[n];      \
  static float name##_staging[n];      \
  static uint8_t name##_received[((n) + 7) / 8]

#define FEDTINY_MODEL_INIT(model, name, n) \
  fedtiny_model_init(model, name##_weights, name##_staging, name##_received, n)

static inline uint16_t fedtiny_get_u16(const uint8_t *p) { return (uint16_t)(p[0] | (p[1] << 8)); }
static inline void fedtiny_put_u16(uint8_t *p, uint16_t v) { p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); }
/* isfinite() without depending on how the toolchain exposes it in C++. */
static inline bool fedtiny_finite(float v) {
  uint32_t bits;
  memcpy(&bits, &v, sizeof(bits));
  return (bits & 0x7F800000u) != 0x7F800000u;
}

static inline void fedtiny_model_init(fedtiny_model_t *m, float *weights, float *staging,
                                      uint8_t *received, uint16_t num_params) {
  memset(m, 0, sizeof(*m));
  m->weights = weights;
  m->staging = staging;
  m->received = received;
  m->num_params = num_params;
}

/* Forget a half-received model, for example when the phone disconnects. */
static inline void fedtiny_upload_abort(fedtiny_model_t *m) { m->uploading = false; }

/* ---- Info record (read by the phone on connect) --------------------------
   u8 protocol, u8 pairing state, u16 model version, u16 parameter count,
   u16 event payload bytes, then up to 12 application bytes. fedtiny_info()
   writes state 0 (no pairing); a device that pairs sets byte 1 afterwards
   from fedtiny_pairing_state().                                              */
#define FEDTINY_INFO_STATE 1
static inline size_t fedtiny_info(uint8_t out[FEDTINY_PACKET_MAX], const fedtiny_model_t *m,
                                  uint16_t event_bytes, const uint8_t *app, size_t app_len) {
  if (app_len > FEDTINY_APP_INFO_MAX) app_len = FEDTINY_APP_INFO_MAX;
  out[0] = FEDTINY_PROTOCOL;
  out[1] = 0;
  fedtiny_put_u16(out + 2, m->version);
  fedtiny_put_u16(out + 4, m->num_params);
  fedtiny_put_u16(out + 6, event_bytes);
  if (app_len) memcpy(out + FEDTINY_INFO_HEADER, app, app_len);
  return FEDTINY_INFO_HEADER + app_len;
}

/* ---- Event packets (device -> phone) -------------------------------------
   Every packet: u8 event id, u8 packet index, then up to 18 bytes.
   Packet 0:  u16 model version, u8 score, u8 flags, u16 payload bytes,
              u16 seconds since the event.
   Packets 1..N: the payload, 18 bytes at a time.

   `score` is the device's own verdict on the event, 0-255, in whatever sense
   the application gives it (usually a probability). The payload travels as it
   is in memory; store multi-byte samples little-endian.                       */
static inline uint16_t fedtiny_event_packets(uint16_t payload_bytes) {
  return (uint16_t)(1 + (payload_bytes + FEDTINY_EVENT_CHUNK - 1) / FEDTINY_EVENT_CHUNK);
}

static inline size_t fedtiny_event_packet(uint8_t out[FEDTINY_PACKET_MAX], uint8_t event_id,
                                          uint8_t index, uint16_t model_version, uint8_t score,
                                          uint8_t flags, uint16_t age_seconds,
                                          const uint8_t *payload, uint16_t payload_bytes) {
  out[0] = event_id;
  out[1] = index;
  if (index == 0) {
    fedtiny_put_u16(out + 2, model_version);
    out[4] = score;
    out[5] = flags;
    fedtiny_put_u16(out + 6, payload_bytes);
    fedtiny_put_u16(out + 8, age_seconds);
    return 10;
  }
  const size_t offset = (size_t)(index - 1) * FEDTINY_EVENT_CHUNK;
  if (offset >= payload_bytes) return 0;
  size_t n = payload_bytes - offset;
  if (n > FEDTINY_EVENT_CHUNK) n = FEDTINY_EVENT_CHUNK;
  memcpy(out + 2, payload + offset, n);
  return 2 + n;
}

/* ---- Pairing (optional) ---------------------------------------------------
   A device belongs to one phone. Until a phone claims it, it is in pairing
   mode. Once claimed, only a phone that presents the same key is served; any
   other connection stays locked and gets no data. The key is whatever 8 bytes
   the phone made up. The link is not encrypted: pairing stops mix-ups between
   devices, not a determined attacker.                                        */
typedef struct {
  uint8_t key[FEDTINY_KEY_BYTES];
  bool claimed;  /* a phone owns this device */
  bool unlocked; /* the phone connected right now is that phone */
} fedtiny_pairing_t;

static inline void fedtiny_pairing_init(fedtiny_pairing_t *p) { memset(p, 0, sizeof(*p)); }

/* Start already owned by `key`, for a device that remembers its owner across a
   restart. The owner still has to present the key on connect. */
static inline void fedtiny_pairing_restore(fedtiny_pairing_t *p, const uint8_t key[FEDTINY_KEY_BYTES]) {
  memcpy(p->key, key, FEDTINY_KEY_BYTES);
  p->claimed = true;
  p->unlocked = false;
}

/* Call when a phone disconnects: the next one has to prove itself again. */
static inline void fedtiny_pairing_disconnected(fedtiny_pairing_t *p) { p->unlocked = false; }

static inline uint8_t fedtiny_pairing_state(const fedtiny_pairing_t *p) {
  return (uint8_t)(FEDTINY_STATE_PAIRED | (p->claimed ? 0 : FEDTINY_STATE_PAIRING) |
                   (p->unlocked ? FEDTINY_STATE_UNLOCKED : 0));
}

/* Handles FEDTINY_CMD_PAIR and FEDTINY_CMD_FORGET. Returns true if the state changed. */
static inline bool fedtiny_pairing_control(fedtiny_pairing_t *p, const uint8_t *data, size_t len) {
  if (len == 1 + FEDTINY_KEY_BYTES && data[0] == FEDTINY_CMD_PAIR) {
    if (!p->claimed) {
      memcpy(p->key, data + 1, FEDTINY_KEY_BYTES);
      p->claimed = p->unlocked = true;
      return true;
    }
    uint8_t diff = 0; /* compare every byte, so timing says nothing about the key */
    for (size_t i = 0; i < FEDTINY_KEY_BYTES; i++) diff |= (uint8_t)(p->key[i] ^ data[1 + i]);
    if (diff != 0 || p->unlocked) return false;
    p->unlocked = true;
    return true;
  }
  if (len == 1 && data[0] == FEDTINY_CMD_FORGET && p->unlocked) {
    fedtiny_pairing_init(p);
    return true;
  }
  return false;
}

/* ---- Control writes (phone -> device) ------------------------------------
   New weights are staged and only replace the running model once every value
   has arrived and the checksum matches, so a dropped connection midway leaves
   the old model in place. Returns FEDTINY_COMMITTED when the model switched,
   FEDTINY_RESEND when the phone asks for the last event again.               */
static inline int fedtiny_control(fedtiny_model_t *m, const uint8_t *data, size_t len) {
  if (len < 1) return FEDTINY_ERROR;
  switch (data[0]) {
    case FEDTINY_CMD_BEGIN:
      if (len < 5 || len > 5 + FEDTINY_CONFIG_MAX || fedtiny_get_u16(data + 3) != m->num_params ||
          fedtiny_get_u16(data + 1) == 0)
        return FEDTINY_ERROR;
      memset(m->received, 0, ((size_t)m->num_params + 7) / 8);
      m->staged_version = fedtiny_get_u16(data + 1);
      m->staged_config_len = (uint8_t)(len - 5);
      memcpy(m->staged_config, data + 5, len - 5);
      m->uploading = true;
      return FEDTINY_OK;

    case FEDTINY_CMD_DATA: {
      if (!m->uploading || len < 7 || (len - 3) % 4 != 0) return FEDTINY_ERROR;
      const size_t first = fedtiny_get_u16(data + 1), count = (len - 3) / 4;
      if (first + count > m->num_params) return FEDTINY_ERROR;
      memcpy(m->staging + first, data + 3, count * 4); /* little-endian float32 */
      for (size_t i = first; i < first + count; i++) m->received[i / 8] |= (uint8_t)(1u << (i % 8));
      return FEDTINY_OK;
    }

    case FEDTINY_CMD_COMMIT: {
      if (!m->uploading || len != 5) return FEDTINY_ERROR;
      m->uploading = false;
      uint32_t sum = 0;
      const uint8_t *bytes = (const uint8_t *)m->staging;
      for (size_t i = 0; i < m->num_params; i++) {
        if (!(m->received[i / 8] & (1u << (i % 8))) || !fedtiny_finite(m->staging[i])) return FEDTINY_ERROR;
      }
      for (size_t i = 0; i < (size_t)m->num_params * 4; i++) sum += bytes[i];
      const uint32_t expected = (uint32_t)data[1] | ((uint32_t)data[2] << 8) |
                                ((uint32_t)data[3] << 16) | ((uint32_t)data[4] << 24);
      if (sum != expected) return FEDTINY_ERROR;
      memcpy(m->weights, m->staging, (size_t)m->num_params * sizeof(float));
      m->version = m->staged_version;
      m->config_len = m->staged_config_len;
      memcpy(m->config, m->staged_config, m->staged_config_len);
      return FEDTINY_COMMITTED;
    }

    case FEDTINY_CMD_RESEND:
      return len == 1 ? FEDTINY_RESEND : FEDTINY_ERROR;
  }
  return FEDTINY_ERROR;
}

#endif /* FEDTINY_CORE_H */
