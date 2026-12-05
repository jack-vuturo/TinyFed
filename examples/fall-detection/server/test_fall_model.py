import numpy as np

from fedtiny.layers import layer_model, num_params

from fall_model import SPEC


def test_matches_the_firmware():
    # FALL_NUM_PARAMS in ../firmware/FedTinyFall/fall_model.h
    assert num_params(SPEC) == 1210


def test_first_model_leans_towards_asking():
    # Version 1 is biased towards "fall" so a new deployment asks about every impact.
    assert list(layer_model(SPEC, seed=0).initial_weights[-2:]) == [0.0, 1.0]
