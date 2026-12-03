/*
  fedtiny_core.h: everything in the firmware that does not touch hardware.

  - the fall model's forward pass (same network the phone trains in TensorFlow.js)
  - the impact trigger and its 2-second window buffer
  - the BLE wire formats: event packets out, model-upload commands in

  Plain C99 with no Arduino dependencies, so firmware/test/ can compile it on a
  PC and check it against the phone's TypeScript implementation byte for byte.
  Keep in sync with mobile/src/lib/protocol.ts and server/fedserver/model.py.
*/
#ifndef FEDTINY_CORE_H
#define FEDTINY_CORE_H

#include <math.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

/* ---- Model shape (must match the server spec) --------------------------- */
#define FT_WINDOW 100 /* samples per event: 2 s at 50 Hz */
#define FT_CHANNELS 6 /* ax ay az gx gy gz */
#define FT_KERNEL 5
#define FT_STRIDE 2
#define FT_C1 8
#define FT_C2 16
#define FT_DENSE 16
#define FT_LABELS 2 /* not_fall, fall */
#define FT_LEN1 ((FT_WINDOW - FT_KERNEL) / FT_STRIDE + 1) /* 48 */
#define FT_LEN2 ((FT_LEN1 - FT_KERNEL) / FT_STRIDE + 1)   /* 22 */
#define FT_NUM_PARAMS                                                        \
  (FT_KERNEL * FT_CHANNELS * FT_C1 + FT_C1 + FT_KERNEL * FT_C1 * FT_C2 +     \
   FT_C2 + FT_C2 * FT_DENSE + FT_DENSE + FT_DENSE * FT_LABELS + FT_LABELS) /* 1210 */

/* Inputs are divided by these, as on the phone ("channel_scale" in the spec). */
#define FT_ACCEL_SCALE_G 4.0f
#define FT_GYRO_SCALE_DPS 500.0f

/* ---- Trigger ------------------------------------------------------------ */
#define FT_TRIGGER_G 2.0f     /* acceleration magnitude that starts an event */
#define FT_PRE_SAMPLES 50     /* samples kept before the impact */
#define FT_REFRACTORY 100     /* samples ignored after an event */

/* ---- Wire formats ------------------------------------------------------- */
#define FT_PACKET_MAX 20 /* fits the default 23-byte ATT MTU */
#define FT_EVENT_PAYLOAD 18
#define FT_WINDOW_BYTES (FT_WINDOW * FT_CHANNELS * 2)
#define FT_EVENT_PACKETS (1 + (FT_WINDOW_BYTES + FT_EVENT_PAYLOAD - 1) / FT_EVENT_PAYLOAD) /* 68 */
#define FT_FLAG_ALERT 0x01

#define FT_CMD_BEGIN 0x01  /* u16 version, u16 param count, u8 alert threshold (0-255) */
#define FT_CMD_DATA 0x02   /* u16 first index, then 1-4 float32 */
#define FT_CMD_COMMIT 0x03 /* u32 sum of all weight bytes */
#define FT_CMD_RESEND 0x04 /* send the last event again */

enum { FT_CTRL_OK = 0, FT_CTRL_COMMITTED = 1, FT_CTRL_RESEND = 2, FT_CTRL_ERROR = -1 };

typedef struct {
  float weights[FT_NUM_PARAMS];
  uint16_t version;  /* 0 = no model loaded yet */
  uint8_t threshold; /* alert when score >= threshold */
} ft_model_t;

typedef struct {
  float staging[FT_NUM_PARAMS];
  uint8_t received[(FT_NUM_PARAMS + 7) / 8];
  uint16_t version;
  uint8_t threshold;
  bool active;
} ft_upload_t;

typedef struct {
  int16_t ring[FT_WINDOW * FT_CHANNELS];
  uint16_t head;      /* next slot to write */
  uint32_t seen;      /* samples pushed so far (saturates) */
  int16_t countdown;  /* samples still to collect after an impact; -1 = idle */
  uint16_t refractory;
} ft_detector_t;

static inline uint16_t ft_get_u16(const uint8_t *p) { return (uint16_t)(p[0] | (p[1] << 8)); }
static inline void ft_put_u16(uint8_t *p, uint16_t v) { p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); }
/* isfinite() without depending on how the toolchain exposes it in C++. */
static inline bool ft_finite(float v) {
  uint32_t bits;
  memcpy(&bits, &v, sizeof(bits));
  return (bits & 0x7F800000u) != 0x7F800000u;
}

/* ---- Forward pass -------------------------------------------------------
   Weight order is TensorFlow.js getWeights(): for each layer kernel then bias.
   Conv kernels are [k][in][out], dense kernels are [in][out], row-major.     */
static inline float ft_predict(const float *w, const int16_t *window, float accel_lsb_per_g,
                               float gyro_lsb_per_dps) {
  static float a1[FT_LEN1 * FT_C1];
  static float a2[FT_LEN2 * FT_C2];
  float pooled[FT_C2], hidden[FT_DENSE], logits[FT_LABELS];
  const float accel = 1.0f / (accel_lsb_per_g * FT_ACCEL_SCALE_G);
  const float gyro = 1.0f / (gyro_lsb_per_dps * FT_GYRO_SCALE_DPS);

  const float *k1 = w, *b1 = k1 + FT_KERNEL * FT_CHANNELS * FT_C1;
  const float *k2 = b1 + FT_C1, *b2 = k2 + FT_KERNEL * FT_C1 * FT_C2;
  const float *k3 = b2 + FT_C2, *b3 = k3 + FT_C2 * FT_DENSE;
  const float *k4 = b3 + FT_DENSE, *b4 = k4 + FT_DENSE * FT_LABELS;

  for (int t = 0; t < FT_LEN1; t++) {
    float *out = a1 + t * FT_C1;
    for (int f = 0; f < FT_C1; f++) out[f] = b1[f];
    for (int k = 0; k < FT_KERNEL; k++) {
      const int16_t *in = window + (t * FT_STRIDE + k) * FT_CHANNELS;
      for (int c = 0; c < FT_CHANNELS; c++) {
        const float x = (float)in[c] * (c < 3 ? accel : gyro);
        const float *kw = k1 + (k * FT_CHANNELS + c) * FT_C1;
        for (int f = 0; f < FT_C1; f++) out[f] += x * kw[f];
      }
    }
    for (int f = 0; f < FT_C1; f++) if (out[f] < 0) out[f] = 0;
  }

  for (int t = 0; t < FT_LEN2; t++) {
    float *out = a2 + t * FT_C2;
    for (int f = 0; f < FT_C2; f++) out[f] = b2[f];
    for (int k = 0; k < FT_KERNEL; k++) {
      const float *in = a1 + (t * FT_STRIDE + k) * FT_C1;
      for (int c = 0; c < FT_C1; c++) {
        const float x = in[c];
        const float *kw = k2 + (k * FT_C1 + c) * FT_C2;
        for (int f = 0; f < FT_C2; f++) out[f] += x * kw[f];
      }
    }
    for (int f = 0; f < FT_C2; f++) if (out[f] < 0) out[f] = 0;
  }

  for (int f = 0; f < FT_C2; f++) {
    float sum = 0;
    for (int t = 0; t < FT_LEN2; t++) sum += a2[t * FT_C2 + f];
    pooled[f] = sum / FT_LEN2;
  }
  for (int o = 0; o < FT_DENSE; o++) {
    float sum = b3[o];
    for (int i = 0; i < FT_C2; i++) sum += pooled[i] * k3[i * FT_DENSE + o];
    hidden[o] = sum > 0 ? sum : 0;
  }
  for (int o = 0; o < FT_LABELS; o++) {
    float sum = b4[o];
    for (int i = 0; i < FT_DENSE; i++) sum += hidden[i] * k4[i * FT_LABELS + o];
    logits[o] = sum;
  }
  /* Two-class softmax, written as a sigmoid of the logit difference. */
  return 1.0f / (1.0f + expf(logits[0] - logits[1]));
}

/* Probability of a fall as 0-255. With no model loaded, every impact scores 255
   so the phone still asks and labels keep coming in. */
static inline uint8_t ft_score(const ft_model_t *m, const int16_t *window, float accel_lsb_per_g,
                               float gyro_lsb_per_dps) {
  if (m->version == 0) return 255;
  const float p = ft_predict(m->weights, window, accel_lsb_per_g, gyro_lsb_per_dps);
  if (!(p >= 0.0f)) return 255; /* NaN: fail towards asking */
  return (uint8_t)(p * 255.0f + 0.5f);
}

/* ---- Impact trigger ----------------------------------------------------- */
static inline void ft_detector_init(ft_detector_t *d) {
  memset(d, 0, sizeof(*d));
  d->countdown = -1;
}

/* Feed one raw sample. Returns true when an event window is ready, in which
   case `window_out` holds FT_WINDOW samples, oldest first, with the impact at
   index FT_PRE_SAMPLES. */
static inline bool ft_detector_push(ft_detector_t *d, const int16_t sample[FT_CHANNELS],
                                    float accel_lsb_per_g, int16_t *window_out) {
  memcpy(d->ring + d->head * FT_CHANNELS, sample, FT_CHANNELS * sizeof(int16_t));
  d->head = (uint16_t)((d->head + 1) % FT_WINDOW);
  if (d->seen < 0xFFFFFFFFu) d->seen++;

  if (d->countdown > 0) {
    d->countdown--;
  } else if (d->countdown < 0) {
    if (d->refractory > 0) {
      d->refractory--;
    } else if (d->seen > FT_PRE_SAMPLES) {
      const float limit = FT_TRIGGER_G * accel_lsb_per_g;
      const float x = sample[0], y = sample[1], z = sample[2];
      if (x * x + y * y + z * z >= limit * limit) d->countdown = FT_WINDOW - FT_PRE_SAMPLES - 1;
    }
  }
  if (d->countdown != 0) return false;

  d->countdown = -1;
  d->refractory = FT_REFRACTORY;
  const size_t tail = (size_t)(FT_WINDOW - d->head) * FT_CHANNELS;
  memcpy(window_out, d->ring + d->head * FT_CHANNELS, tail * sizeof(int16_t));
  memcpy(window_out + tail, d->ring, (size_t)d->head * FT_CHANNELS * sizeof(int16_t));
  return true;
}

/* ---- Event packets (board -> phone) -------------------------------------
   Every packet: u8 event id, u8 packet index, then up to 18 payload bytes.
   Packet 0 payload: u16 model version, u8 score, u8 flags, u16 window bytes,
                     u16 seconds since the impact.
   Packets 1..67:    the window as little-endian int16, 18 bytes at a time.    */
static inline size_t ft_event_packet(uint8_t out[FT_PACKET_MAX], uint8_t event_id, uint8_t index,
                                     uint16_t model_version, uint8_t score, uint8_t flags,
                                     uint16_t age_seconds, const int16_t *window) {
  out[0] = event_id;
  out[1] = index;
  if (index == 0) {
    ft_put_u16(out + 2, model_version);
    out[4] = score;
    out[5] = flags;
    ft_put_u16(out + 6, FT_WINDOW_BYTES);
    ft_put_u16(out + 8, age_seconds);
    return 10;
  }
  const size_t offset = (size_t)(index - 1) * FT_EVENT_PAYLOAD;
  if (offset >= FT_WINDOW_BYTES) return 0;
  size_t n = FT_WINDOW_BYTES - offset;
  if (n > FT_EVENT_PAYLOAD) n = FT_EVENT_PAYLOAD;
  for (size_t i = 0; i < n; i++) {
    const uint16_t v = (uint16_t)window[(offset + i) / 2];
    out[2 + i] = (uint8_t)(((offset + i) & 1) ? (v >> 8) : v);
  }
  return 2 + n;
}

/* ---- Model upload (phone -> board) --------------------------------------
   The new weights are staged and only replace the running model once every
   value has arrived and the checksum matches, so a dropped connection midway
   leaves the old model in place.                                             */
static inline int ft_control(ft_upload_t *u, ft_model_t *m, const uint8_t *data, size_t len) {
  if (len < 1) return FT_CTRL_ERROR;
  switch (data[0]) {
    case FT_CMD_BEGIN:
      if (len != 6 || ft_get_u16(data + 3) != FT_NUM_PARAMS || ft_get_u16(data + 1) == 0)
        return FT_CTRL_ERROR;
      memset(u->received, 0, sizeof(u->received));
      u->version = ft_get_u16(data + 1);
      u->threshold = data[5];
      u->active = true;
      return FT_CTRL_OK;

    case FT_CMD_DATA: {
      if (!u->active || len < 7 || (len - 3) % 4 != 0) return FT_CTRL_ERROR;
      const size_t first = ft_get_u16(data + 1), count = (len - 3) / 4;
      if (first + count > FT_NUM_PARAMS) return FT_CTRL_ERROR;
      memcpy(u->staging + first, data + 3, count * 4); /* little-endian float32 */
      for (size_t i = first; i < first + count; i++) u->received[i / 8] |= (uint8_t)(1u << (i % 8));
      return FT_CTRL_OK;
    }

    case FT_CMD_COMMIT: {
      if (!u->active || len != 5) return FT_CTRL_ERROR;
      u->active = false;
      uint32_t sum = 0;
      const uint8_t *bytes = (const uint8_t *)u->staging;
      for (size_t i = 0; i < FT_NUM_PARAMS; i++) {
        if (!(u->received[i / 8] & (1u << (i % 8))) || !ft_finite(u->staging[i])) return FT_CTRL_ERROR;
      }
      for (size_t i = 0; i < FT_NUM_PARAMS * 4; i++) sum += bytes[i];
      const uint32_t expected = (uint32_t)data[1] | ((uint32_t)data[2] << 8) |
                                ((uint32_t)data[3] << 16) | ((uint32_t)data[4] << 24);
      if (sum != expected) return FT_CTRL_ERROR;
      memcpy(m->weights, u->staging, sizeof(m->weights));
      m->version = u->version;
      m->threshold = u->threshold;
      return FT_CTRL_COMMITTED;
    }

    case FT_CMD_RESEND:
      return len == 1 ? FT_CTRL_RESEND : FT_CTRL_ERROR;
  }
  return FT_CTRL_ERROR;
}

#endif /* FEDTINY_CORE_H */
