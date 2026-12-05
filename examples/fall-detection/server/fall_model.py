"""The fall-detection model, as the FedTiny server and the phones see it.

The server only needs the weight count; everything else in SPEC is for the
phones, which build the TensorFlow.js model from `layers` and train with
`training`. The board has the same architecture compiled in.
"""
SPEC = {
    "name": "imu-fall-cnn",
    "input": {
        "window": 100,          # samples per event (2 s at 50 Hz), impact in the middle
        "channels": 6,          # ax, ay, az, gx, gy, gz
        "sample_rate_hz": 50,
        # Raw units are g and deg/s; phone and board divide by these before inference.
        "channel_scale": [4.0, 4.0, 4.0, 500.0, 500.0, 500.0],
    },
    # Order matters: the board reports the probability of the last label.
    "labels": ["not_fall", "fall"],
    # The firmware hard-codes this architecture (../firmware/FedTinyFall/fall_model.h).
    # Changing layers here means reflashing boards; weights alone update over BLE.
    "layers": [
        {"type": "conv1d", "filters": 8, "kernel": 5, "stride": 2, "activation": "relu"},
        {"type": "conv1d", "filters": 16, "kernel": 5, "stride": 2, "activation": "relu"},
        {"type": "global_avg_pool1d"},
        {"type": "dense", "units": 16, "activation": "relu"},
        {"type": "dense", "units": "num_labels", "activation": "softmax"},
    ],
    # Version 1 starts biased towards "fall" (about 73%), so a new deployment asks
    # about every hard impact and learns from the answers which ones to stop asking about.
    "output_bias_init": [0.0, 1.0],
    "detection": {
        # The board asks "Did you fall?" when P(fall) reaches this.
        "alert_threshold": 0.5,
    },
    "training": {
        "optimizer": "adam",     # "sgd" or "adam"; state is reset every round
        "learning_rate": 0.01,
        "epochs": 8,
        "batch_size": 16,
        "min_samples": 4,        # answered events a phone needs before it trains
        # Falls are rare, so weight the classes equally when a phone has both.
        "balance_classes": True,
    },
}
