/*
  fall_model.h: the fall detector itself. Everything here is specific to this
  application; the FedTiny library (lib/device) knows none of it.

  - the fall model's forward pass (same network the phone trains in TensorFlow.js)
  - the impact trigger and its 2-second window buffer

  Plain C99 with no Arduino dependencies, so firmware/test/ can compile it on a
  PC and check it against the phone's TypeScript implementation. Keep the shape
  in sync with ../../server/fall_model.py.
*/
#ifndef FALL_MODEL_H
#define FALL_MODEL_H

#include <math.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

/* ---- Model shape (must match the server spec) --------------------------- */
#define FALL_WINDOW 100 /* samples per event: 2 s at 50 Hz */
#define FALL_CHANNELS 6 /* ax ay az gx gy gz */
#define FALL_KERNEL 5
#define FALL_STRIDE 2
#define FALL_C1 8
#define FALL_C2 16
#define FALL_DENSE 16
#define FALL_LABELS 2 /* not_fall, fall */
#define FALL_LEN1 ((FALL_WINDOW - FALL_KERNEL) / FALL_STRIDE + 1) /* 48 */
#define FALL_LEN2 ((FALL_LEN1 - FALL_KERNEL) / FALL_STRIDE + 1)   /* 22 */
#define FALL_NUM_PARAMS                                                        \
  (FALL_KERNEL * FALL_CHANNELS * FALL_C1 + FALL_C1 + FALL_KERNEL * FALL_C1 * FALL_C2 +     \
   FALL_C2 + FALL_C2 * FALL_DENSE + FALL_DENSE + FALL_DENSE * FALL_LABELS + FALL_LABELS) /* 1210 */

/* Inputs are divided by these, as on the phone ("channel_scale" in the spec). */
#define FALL_ACCEL_SCALE_G 4.0f
#define FALL_GYRO_SCALE_DPS 500.0f

/* ---- Trigger ------------------------------------------------------------ */
#define FALL_TRIGGER_G 2.0f     /* acceleration magnitude that starts an event */
#define FALL_PRE_SAMPLES 50     /* samples kept before the impact */
#define FALL_REFRACTORY 100     /* samples ignored after an event */

/* An event is the raw window: FALL_WINDOW samples of FALL_CHANNELS int16. */
#define FALL_WINDOW_BYTES (FALL_WINDOW * FALL_CHANNELS * 2)

typedef struct {
  int16_t ring[FALL_WINDOW * FALL_CHANNELS];
  uint16_t head;      /* next slot to write */
  uint32_t seen;      /* samples pushed so far (saturates) */
  int16_t countdown;  /* samples still to collect after an impact; -1 = idle */
  uint16_t refractory;
} fall_detector_t;

/* ---- Forward pass -------------------------------------------------------
   Weight order is TensorFlow.js getWeights(): for each layer kernel then bias.
   Conv kernels are [k][in][out], dense kernels are [in][out], row-major.     */
static inline float fall_predict(const float *w, const int16_t *window, float accel_lsb_per_g,
                               float gyro_lsb_per_dps) {
  static float a1[FALL_LEN1 * FALL_C1];
  static float a2[FALL_LEN2 * FALL_C2];
  float pooled[FALL_C2], hidden[FALL_DENSE], logits[FALL_LABELS];
  const float accel = 1.0f / (accel_lsb_per_g * FALL_ACCEL_SCALE_G);
  const float gyro = 1.0f / (gyro_lsb_per_dps * FALL_GYRO_SCALE_DPS);

  const float *k1 = w, *b1 = k1 + FALL_KERNEL * FALL_CHANNELS * FALL_C1;
  const float *k2 = b1 + FALL_C1, *b2 = k2 + FALL_KERNEL * FALL_C1 * FALL_C2;
  const float *k3 = b2 + FALL_C2, *b3 = k3 + FALL_C2 * FALL_DENSE;
  const float *k4 = b3 + FALL_DENSE, *b4 = k4 + FALL_DENSE * FALL_LABELS;

  for (int t = 0; t < FALL_LEN1; t++) {
    float *out = a1 + t * FALL_C1;
    for (int f = 0; f < FALL_C1; f++) out[f] = b1[f];
    for (int k = 0; k < FALL_KERNEL; k++) {
      const int16_t *in = window + (t * FALL_STRIDE + k) * FALL_CHANNELS;
      for (int c = 0; c < FALL_CHANNELS; c++) {
        const float x = (float)in[c] * (c < 3 ? accel : gyro);
        const float *kw = k1 + (k * FALL_CHANNELS + c) * FALL_C1;
        for (int f = 0; f < FALL_C1; f++) out[f] += x * kw[f];
      }
    }
    for (int f = 0; f < FALL_C1; f++) if (out[f] < 0) out[f] = 0;
  }

  for (int t = 0; t < FALL_LEN2; t++) {
    float *out = a2 + t * FALL_C2;
    for (int f = 0; f < FALL_C2; f++) out[f] = b2[f];
    for (int k = 0; k < FALL_KERNEL; k++) {
      const float *in = a1 + (t * FALL_STRIDE + k) * FALL_C1;
      for (int c = 0; c < FALL_C1; c++) {
        const float x = in[c];
        const float *kw = k2 + (k * FALL_C1 + c) * FALL_C2;
        for (int f = 0; f < FALL_C2; f++) out[f] += x * kw[f];
      }
    }
    for (int f = 0; f < FALL_C2; f++) if (out[f] < 0) out[f] = 0;
  }

  for (int f = 0; f < FALL_C2; f++) {
    float sum = 0;
    for (int t = 0; t < FALL_LEN2; t++) sum += a2[t * FALL_C2 + f];
    pooled[f] = sum / FALL_LEN2;
  }
  for (int o = 0; o < FALL_DENSE; o++) {
    float sum = b3[o];
    for (int i = 0; i < FALL_C2; i++) sum += pooled[i] * k3[i * FALL_DENSE + o];
    hidden[o] = sum > 0 ? sum : 0;
  }
  for (int o = 0; o < FALL_LABELS; o++) {
    float sum = b4[o];
    for (int i = 0; i < FALL_DENSE; i++) sum += hidden[i] * k4[i * FALL_LABELS + o];
    logits[o] = sum;
  }
  /* Two-class softmax, written as a sigmoid of the logit difference. */
  return 1.0f / (1.0f + expf(logits[0] - logits[1]));
}

/* Probability of a fall as 0-255, for a model that is loaded. */
static inline uint8_t fall_score(const float *weights, const int16_t *window, float accel_lsb_per_g,
                               float gyro_lsb_per_dps) {
  const float p = fall_predict(weights, window, accel_lsb_per_g, gyro_lsb_per_dps);
  if (!(p >= 0.0f)) return 255; /* NaN: fail towards asking */
  return (uint8_t)(p * 255.0f + 0.5f);
}

/* ---- Impact trigger ----------------------------------------------------- */
static inline void fall_detector_init(fall_detector_t *d) {
  memset(d, 0, sizeof(*d));
  d->countdown = -1;
}

/* Feed one raw sample. Returns true when an event window is ready, in which
   case `window_out` holds FALL_WINDOW samples, oldest first, with the impact at
   index FALL_PRE_SAMPLES. */
static inline bool fall_detector_push(fall_detector_t *d, const int16_t sample[FALL_CHANNELS],
                                    float accel_lsb_per_g, int16_t *window_out) {
  memcpy(d->ring + d->head * FALL_CHANNELS, sample, FALL_CHANNELS * sizeof(int16_t));
  d->head = (uint16_t)((d->head + 1) % FALL_WINDOW);
  if (d->seen < 0xFFFFFFFFu) d->seen++;

  if (d->countdown > 0) {
    d->countdown--;
  } else if (d->countdown < 0) {
    if (d->refractory > 0) {
      d->refractory--;
    } else if (d->seen > FALL_PRE_SAMPLES) {
      const float limit = FALL_TRIGGER_G * accel_lsb_per_g;
      const float x = sample[0], y = sample[1], z = sample[2];
      if (x * x + y * y + z * z >= limit * limit) d->countdown = FALL_WINDOW - FALL_PRE_SAMPLES - 1;
    }
  }
  if (d->countdown != 0) return false;

  d->countdown = -1;
  d->refractory = FALL_REFRACTORY;
  const size_t tail = (size_t)(FALL_WINDOW - d->head) * FALL_CHANNELS;
  memcpy(window_out, d->ring + d->head * FALL_CHANNELS, tail * sizeof(int16_t));
  memcpy(window_out + tail, d->ring, (size_t)d->head * FALL_CHANNELS * sizeof(int16_t));
  return true;
}

/* Copies the most recent FALL_WINDOW samples, oldest first, without waiting for
   an impact. Returns false until that many samples have been pushed. */
static inline bool fall_detector_snapshot(const fall_detector_t *d, int16_t *window_out) {
  if (d->seen < FALL_WINDOW) return false;
  const size_t tail = (size_t)(FALL_WINDOW - d->head) * FALL_CHANNELS;
  memcpy(window_out, d->ring + d->head * FALL_CHANNELS, tail * sizeof(int16_t));
  memcpy(window_out + tail, d->ring, (size_t)d->head * FALL_CHANNELS * sizeof(int16_t));
  return true;
}

#endif /* FALL_MODEL_H */
