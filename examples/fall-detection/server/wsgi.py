"""Fall-detection server: the FedTiny server with the fall model plugged in."""
from fedtiny import create_app
from fedtiny.layers import layer_model

from fall_model import SPEC

app = create_app(layer_model(SPEC))

if __name__ == "__main__":
    # 0.0.0.0 so phones on the same Wi-Fi can reach the server.
    app.run(host="0.0.0.0", port=5000)
