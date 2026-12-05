"""Fall-detection server: the FedTiny server with the fall model plugged in,
and this example's website as its front page."""
from pathlib import Path

from fedtiny import create_app
from fedtiny.layers import layer_model

from fall_model import SPEC

app = create_app(layer_model(SPEC), home=str(Path(__file__).parent / "site.html"))

if __name__ == "__main__":
    # 0.0.0.0 so phones on the same Wi-Fi can reach the server.
    app.run(host="0.0.0.0", port=5000)
