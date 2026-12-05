#include <FedTiny.h>

FEDTINY_MODEL_BUFFERS(net, NUM_PARAMS);
fedtiny_model_t model;
// ---
uint8_t event[EVENT_BYTES];  // what your sensor records
FedTinyDevice fed(model, event, sizeof(event));

void setup() {
  FEDTINY_MODEL_INIT(&model, net, NUM_PARAMS);
  fed.begin("MyDevice");  // advertises as MyDevice-XXXX
}
// ---
void loop() {
  fed.poll();
  if (somethingHappened() && !fed.eventBusy()) {
    fillEvent(fed.eventBuffer());
    uint8_t score = model.version
        ? myModel(model.weights, event) : 255;
    fed.sendEvent(score, score > 128 ? FEDTINY_FLAG_ASK : 0);
  }
}
