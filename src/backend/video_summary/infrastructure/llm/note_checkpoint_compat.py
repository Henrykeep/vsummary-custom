"""Frozen compatibility gate for the one interrupted r26-to-r27 checkpoint."""

R27_R26_COMPATIBLE_SEMANTIC_VERSION = 3

# Filled from the verified r27 semantic source set after the generator is
# frozen. This file is intentionally outside the hashed source set so that the
# digest can attest the generator without hashing its own stored value.
R27_R26_COMPATIBLE_IMPLEMENTATION_FINGERPRINT = (
    "8e3ce963b9be77f87b7e8187974769249ddbc53b77540cf7ad9e4137a9d71201"
)
