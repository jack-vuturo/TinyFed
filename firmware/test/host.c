/* PC harness for fedtiny_core.h, driven by mobile/scripts/firmware-check.ts.
   Framed files are a sequence of [u8 length][bytes]. */
#include <stdio.h>
#include <stdlib.h>

#include "../FedTinyFall/fedtiny_core.h"

static ft_model_t model;
static ft_upload_t upload;
static ft_detector_t detector;

static void *slurp(const char *path, size_t want) {
  FILE *f = fopen(path, "rb");
  void *buf = malloc(want);
  if (!f || fread(buf, 1, want, f) != want) { fprintf(stderr, "cannot read %s\n", path); exit(2); }
  fclose(f);
  return buf;
}

/* Applies framed control commands; prints the last result code. */
static int run_upload(const char *path) {
  FILE *f = fopen(path, "rb");
  int len, result = FT_CTRL_ERROR;
  uint8_t buf[255];
  if (!f) exit(2);
  while ((len = fgetc(f)) != EOF) {
    if (fread(buf, 1, (size_t)len, f) != (size_t)len) exit(2);
    result = ft_control(&upload, &model, buf, (size_t)len);
    if (result == FT_CTRL_ERROR) break;
  }
  fclose(f);
  return result;
}

int main(int argc, char **argv) {
  if (argc < 3) return 2;
  const float accel = 8192.0f, gyro = 16.4f;

  if (!strcmp(argv[1], "predict")) { /* weights.bin window.bin */
    float *w = slurp(argv[2], FT_NUM_PARAMS * 4);
    int16_t *win = slurp(argv[3], FT_WINDOW_BYTES);
    printf("%.9g\n", ft_predict(w, win, accel, gyro));

  } else if (!strcmp(argv[1], "upload")) { /* cmds.framed window.bin */
    int result = run_upload(argv[2]);
    int16_t *win = slurp(argv[3], FT_WINDOW_BYTES);
    printf("%d %u %u %u\n", result, model.version, model.threshold, ft_score(&model, win, accel, gyro));

  } else if (!strcmp(argv[1], "event")) { /* window.bin out.framed */
    int16_t *win = slurp(argv[2], FT_WINDOW_BYTES);
    FILE *out = fopen(argv[3], "wb");
    uint8_t packet[FT_PACKET_MAX];
    for (int i = 0; i < FT_EVENT_PACKETS; i++) {
      size_t n = ft_event_packet(packet, 7, (uint8_t)i, 42, 200, FT_FLAG_ALERT, 3, win);
      fputc((int)n, out);
      fwrite(packet, 1, n, out);
    }
    fclose(out);

  } else if (!strcmp(argv[1], "detect")) { /* samples.bin count out.bin: prints sample index of each event */
    size_t count = (size_t)atoi(argv[3]);
    int16_t *samples = slurp(argv[2], count * FT_CHANNELS * 2);
    int16_t window[FT_WINDOW * FT_CHANNELS];
    FILE *out = fopen(argv[4], "wb");
    ft_detector_init(&detector);
    for (size_t i = 0; i < count; i++) {
      if (ft_detector_push(&detector, samples + i * FT_CHANNELS, accel, window)) {
        printf("%zu\n", i);
        fwrite(window, 1, sizeof(window), out);
      }
    }
    fclose(out);
  }
  return 0;
}
