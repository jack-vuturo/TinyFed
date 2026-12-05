/* PC harness for the fall detector's firmware logic, driven by
   mobile/scripts/firmware-check.ts. It links the same two headers the sketch
   uses: fall_model.h (this application) and fedtiny_core.h (the library).
   Framed files are a sequence of [u8 length][bytes]. */
#include <stdio.h>
#include <stdlib.h>

#include "../../../../lib/device/src/fedtiny_core.h"
#include "../FedTinyFall/fall_model.h"

FEDTINY_MODEL_BUFFERS(fall, FALL_NUM_PARAMS);
static fedtiny_model_t model;
static fall_detector_t detector;

static void *slurp(const char *path, size_t want) {
  FILE *f = fopen(path, "rb");
  void *buf = malloc(want);
  if (!f || fread(buf, 1, want, f) != want) { fprintf(stderr, "cannot read %s\n", path); exit(2); }
  fclose(f);
  return buf;
}

/* Applies framed control commands; returns the last result code. */
static int run_upload(const char *path) {
  FILE *f = fopen(path, "rb");
  int len, result = FEDTINY_ERROR;
  uint8_t buf[255];
  if (!f) exit(2);
  while ((len = fgetc(f)) != EOF) {
    if (fread(buf, 1, (size_t)len, f) != (size_t)len) exit(2);
    result = fedtiny_control(&model, buf, (size_t)len);
    if (result == FEDTINY_ERROR) break;
  }
  fclose(f);
  return result;
}

int main(int argc, char **argv) {
  if (argc < 3) return 2;
  const float accel = 8192.0f, gyro = 16.4f;
  FEDTINY_MODEL_INIT(&model, fall, FALL_NUM_PARAMS);

  if (!strcmp(argv[1], "predict")) { /* weights.bin window.bin */
    float *w = slurp(argv[2], FALL_NUM_PARAMS * 4);
    int16_t *win = slurp(argv[3], FALL_WINDOW_BYTES);
    printf("%.9g\n", fall_predict(w, win, accel, gyro));

  } else if (!strcmp(argv[1], "upload")) { /* cmds.framed window.bin: result version threshold score */
    int result = run_upload(argv[2]);
    int16_t *win = slurp(argv[3], FALL_WINDOW_BYTES);
    printf("%d %u %u %u\n", result, model.version, model.config_len ? model.config[0] : 0,
           model.version ? fall_score(model.weights, win, accel, gyro) : 255);

  } else if (!strcmp(argv[1], "event")) { /* window.bin out.framed */
    int16_t *win = slurp(argv[2], FALL_WINDOW_BYTES);
    FILE *out = fopen(argv[3], "wb");
    uint8_t packet[FEDTINY_PACKET_MAX];
    for (int i = 0; i < fedtiny_event_packets(FALL_WINDOW_BYTES); i++) {
      size_t n = fedtiny_event_packet(packet, 7, (uint8_t)i, 42, 200, FEDTINY_FLAG_ASK, 3,
                                      (const uint8_t *)win, FALL_WINDOW_BYTES);
      fputc((int)n, out);
      fwrite(packet, 1, n, out);
    }
    fclose(out);

  } else if (!strcmp(argv[1], "detect")) { /* samples.bin count out.bin: prints sample index of each event */
    size_t count = (size_t)atoi(argv[3]);
    int16_t *samples = slurp(argv[2], count * FALL_CHANNELS * 2);
    int16_t window[FALL_WINDOW * FALL_CHANNELS];
    FILE *out = fopen(argv[4], "wb");
    fall_detector_init(&detector);
    for (size_t i = 0; i < count; i++) {
      if (fall_detector_push(&detector, samples + i * FALL_CHANNELS, accel, window)) {
        printf("%zu\n", i);
        fwrite(window, 1, sizeof(window), out);
      }
    }
    fclose(out);
  }
  return 0;
}
