/* PC harness for fedtiny_core.h, driven by lib/phone/scripts/device-check.ts.
   The model size and event size are arguments, to show the core does not care.
   Framed files are a sequence of [u8 length][bytes]. */
#include <stdio.h>
#include <stdlib.h>

#include "../src/fedtiny_core.h"

static void *slurp(const char *path, size_t want) {
  FILE *f = fopen(path, "rb");
  void *buf = malloc(want ? want : 1);
  if (!f || fread(buf, 1, want, f) != want) { fprintf(stderr, "cannot read %s\n", path); exit(2); }
  fclose(f);
  return buf;
}

int main(int argc, char **argv) {
  if (argc > 1 && !strcmp(argv[1], "pairing")) { /* self-checks who a device serves; prints ok */
    fedtiny_pairing_t p;
    const uint8_t mine[] = {FEDTINY_CMD_PAIR, 1, 2, 3, 4, 5, 6, 7, 8}, other[] = {FEDTINY_CMD_PAIR, 1, 2, 3, 4, 5, 6, 7, 9};
    const uint8_t forget[] = {FEDTINY_CMD_FORGET};
    const uint8_t paired = FEDTINY_STATE_PAIRED;
    int ok = 1;
    fedtiny_pairing_init(&p);
    ok &= fedtiny_pairing_state(&p) == (paired | FEDTINY_STATE_PAIRING);
    ok &= !fedtiny_pairing_control(&p, forget, 1);              /* nobody to forget */
    ok &= !fedtiny_pairing_control(&p, mine, sizeof(mine) - 1); /* short key */
    ok &= fedtiny_pairing_control(&p, mine, sizeof(mine)) && fedtiny_pairing_state(&p) == (paired | FEDTINY_STATE_UNLOCKED);
    fedtiny_pairing_disconnected(&p);
    ok &= fedtiny_pairing_state(&p) == paired;                  /* claimed, locked */
    ok &= !fedtiny_pairing_control(&p, other, sizeof(other)) && !p.unlocked;
    ok &= !fedtiny_pairing_control(&p, forget, 1) && p.claimed; /* a stranger cannot reset it */
    ok &= fedtiny_pairing_control(&p, mine, sizeof(mine)) && p.unlocked;
    ok &= fedtiny_pairing_control(&p, forget, 1) && fedtiny_pairing_state(&p) == (paired | FEDTINY_STATE_PAIRING);
    ok &= fedtiny_pairing_control(&p, other, sizeof(other)) && p.unlocked; /* free for a new phone */
    fedtiny_pairing_restore(&p, mine + 1);                      /* an owner remembered across a restart */
    ok &= fedtiny_pairing_state(&p) == paired;
    ok &= !fedtiny_pairing_control(&p, other, sizeof(other)) && !p.unlocked;
    ok &= fedtiny_pairing_control(&p, mine, sizeof(mine)) && p.unlocked;
    puts(ok ? "ok" : "FAILED");
    return ok ? 0 : 1;
  }
  if (argc < 5) return 2;

  if (!strcmp(argv[1], "upload")) { /* num_params cmds.framed weights_out.bin: prints result version config-hex */
    const uint16_t n = (uint16_t)atoi(argv[2]);
    fedtiny_model_t m;
    fedtiny_model_init(&m, calloc(n, 4), calloc(n, 4), calloc((n + 7) / 8, 1), n);
    FILE *f = fopen(argv[3], "rb");
    int len, result = FEDTINY_ERROR;
    uint8_t buf[255];
    if (!f) return 2;
    while ((len = fgetc(f)) != EOF) {
      if (fread(buf, 1, (size_t)len, f) != (size_t)len) return 2;
      result = fedtiny_control(&m, buf, (size_t)len);
      if (result == FEDTINY_ERROR) break;
    }
    fclose(f);
    FILE *out = fopen(argv[4], "wb");
    fwrite(m.weights, 4, n, out);
    fclose(out);
    printf("%d %u ", result, m.version);
    for (int i = 0; i < m.config_len; i++) printf("%02x", m.config[i]);
    printf("\n");

  } else if (!strcmp(argv[1], "event")) { /* payload_bytes payload.bin out.framed */
    const uint16_t bytes = (uint16_t)atoi(argv[2]);
    uint8_t *payload = slurp(argv[3], bytes);
    FILE *out = fopen(argv[4], "wb");
    uint8_t packet[FEDTINY_PACKET_MAX];
    for (int i = 0; i < fedtiny_event_packets(bytes); i++) {
      size_t len = fedtiny_event_packet(packet, 7, (uint8_t)i, 42, 200, FEDTINY_FLAG_ASK | 0x80, 3, payload, bytes);
      fputc((int)len, out);
      fwrite(packet, 1, len, out);
    }
    fclose(out);

  } else if (!strcmp(argv[1], "info")) { /* num_params event_bytes app.bin out.bin (app length = argv[6]) */
    const uint16_t n = (uint16_t)atoi(argv[2]);
    const size_t app_len = argc > 6 ? (size_t)atoi(argv[6]) : 0;
    fedtiny_model_t m;
    fedtiny_model_init(&m, NULL, NULL, NULL, n);
    m.version = 9;
    uint8_t info[FEDTINY_PACKET_MAX];
    size_t len = fedtiny_info(info, &m, (uint16_t)atoi(argv[3]), slurp(argv[4], app_len), app_len);
    FILE *out = fopen(argv[5], "wb");
    fwrite(info, 1, len, out);
    fclose(out);
  }
  return 0;
}
