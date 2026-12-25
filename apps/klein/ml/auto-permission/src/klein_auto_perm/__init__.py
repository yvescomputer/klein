"""Klein Auto-Permission: a small local CPU classifier that decides allow / ask_user / deny
for agent tool requests, trained offline and shipped to Klein as an INT8 ONNX model."""

from .schema import (
    CATEGORY_LABELS,
    DECISION_LABELS,
    RISK_LEVELS,
    SERIALIZER_VERSION,
    SLICES,
    Example,
    PermissionRequest,
    PolicyContext,
    PriorAction,
    RequestInput,
    Signals,
    extract_signals,
    serialize,
)

__all__ = [
    "CATEGORY_LABELS",
    "DECISION_LABELS",
    "RISK_LEVELS",
    "SERIALIZER_VERSION",
    "SLICES",
    "Example",
    "PermissionRequest",
    "PolicyContext",
    "PriorAction",
    "RequestInput",
    "Signals",
    "extract_signals",
    "serialize",
]

__version__ = "1.0.0"
