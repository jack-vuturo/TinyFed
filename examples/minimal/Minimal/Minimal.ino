/*
  Minimal: the smallest FedTiny device.

  It has no sensor. Every five seconds it picks an x, "measures" y, and reports
  the pair as an event. The model is y = w0 + w1*x + w2*x*x, three weights that
  the phone trains and writes back. Replace the three marked parts with a real
  sensor, trigger and model.

  Libraries: FedTiny (lib/device in this repository), ArduinoBLE.
*/
#include <FedTiny.h>

#define NUM_PARAMS 3

FEDTINY_MODEL_BUFFERS(net, NUM_PARAMS);
fedtiny_model_t model;

float event[2];  // x, y
FedTinyDevice fed(model, (uint8_t *)event, sizeof(event));

uint32_t lastEventAt = 0;

// (1) The model.
float predict(const float *w, float x) { return w[0] + w[1] * x + w[2] * x * x; }

void setup() {
  Serial.begin(115200);
  FEDTINY_MODEL_INIT(&model, net, NUM_PARAMS);
  if (!fed.begin("Minimal")) {
    while (true) delay(1000);  // Bluetooth failed to start
  }
}

void loop() {
  fed.poll();

  // (2) The trigger: when is something worth reporting?
  if (millis() - lastEventAt < 5000 || fed.eventBusy()) return;
  lastEventAt = millis();

  // (3) The sample.
  const float x = random(-100, 101) / 100.0f;
  const float y = 1.0f + 2.0f * x - 3.0f * x * x;
  event[0] = x;
  event[1] = y;

  // Score: how wrong the current model is, 0-255. Ask for a label when it is far off.
  const float error = model.version ? fabsf(predict(model.weights, x) - y) : 10.0f;
  const uint8_t score = (uint8_t)constrain(error * 25.0f, 0.0f, 255.0f);
  fed.sendEvent(score, score > 25 ? FEDTINY_FLAG_ASK : 0);
}
