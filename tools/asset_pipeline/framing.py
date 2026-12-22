"""Explicit free-framing rectangle validation shared by scene/projector."""

from __future__ import annotations

import math
from typing import Any


def normalize_explicit_frame_rect(raw: Any) -> dict[str, float] | None:
    """Return a finite, positive ``{x,y,w,h}`` dict, or ``None``.

    Rejects booleans, missing/non-numeric fields, NaN/Infinity and non-positive
    width/height so an invalid authored rectangle can never leak into
    ``config.json`` as invalid JSON (``NaN``/``Infinity``) or a degenerate view.
    Omission is represented by the caller not emitting the key at all.
    """
    if not isinstance(raw, dict):
        return None
    out: dict[str, float] = {}
    for key in ("x", "y", "w", "h"):
        val = raw.get(key)
        if isinstance(val, bool) or not isinstance(val, (int, float)):
            return None
        num = float(val)
        if not math.isfinite(num):
            return None
        out[key] = num
    if out["w"] <= 0 or out["h"] <= 0:
        return None
    return out
