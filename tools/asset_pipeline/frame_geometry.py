"""Single Python implementation of the runtime max-frame geometry.

Mirrors ``src/frameGeometry.ts`` (``maxFrameRectOf`` / ``frameBoundsOfBaseLayer``)
so the pipeline tooling (thumbnails) and the browser engine agree on the
maximum frame rectangle used by free framing.  Keep this formula in sync with
the runtime; the TS regression ``_regress/118_回归_自由取景.ts`` pins the
engine side and the Python unit tests pin this helper.
"""

from __future__ import annotations

import math
from typing import Any


def _finite(value: Any) -> float | None:
    try:
        if isinstance(value, bool):
            return None
        num = float(value)
    except (TypeError, ValueError):
        return None
    return num if math.isfinite(num) else None


def _positive_or(value: Any, default: float) -> float:
    num = _finite(value)
    return num if num is not None and num > 0 else default


def _truthy_or(value: Any, default: float) -> float:
    num = _finite(value)
    return num if num is not None and num != 0 else default


def frame_bounds(cfg: dict[str, Any]) -> tuple[float, float, float, float]:
    """Return ``(x, y, w, h)`` of the max frame in design-canvas pixels.

    The max frame is the full screen coverage of the bottom-most ``texture``
    mesh (smallest z), matching ``frameGeometry.maxFrameRectOf``.  With no
    texture layer it falls back to the whole design canvas.
    """
    W = _positive_or(cfg.get("width"), 1700.0)
    H = _positive_or(cfg.get("height"), 750.0)
    fov = _positive_or(cfg.get("fov"), 75.0)
    cam_x = _finite(cfg.get("cameraX"))
    cam_x = cam_x if cam_x is not None else 0.0
    tan_half = math.tan(math.radians(fov) / 2)
    layers = []
    for m in cfg.get("meshes") or []:
        if not isinstance(m, dict) or m.get("type") != "texture":
            continue
        if not isinstance(m.get("position"), dict):
            continue
        layers.append(m)
    if not layers:
        return (0.0, 0.0, W, H)
    def _z(m: dict[str, Any]) -> float:
        z = _finite(m["position"].get("z"))
        return z if z is not None else float("inf")
    valid_layers = [m for m in layers if math.isfinite(_z(m))]
    if not valid_layers:
        return (0.0, 0.0, W, H)
    b = min(valid_layers, key=_z)
    w = _truthy_or(b.get("width"), 1.0) * _truthy_or(b.get("scale"), 1.0)
    h = _truthy_or(b.get("height"), 1.0) * _truthy_or(b.get("scale"), 1.0)
    z = abs(_z(b))
    bx0 = _finite(b["position"].get("x"))
    by0 = _finite(b["position"].get("y"))
    bx0 = bx0 if bx0 is not None else 0.0
    by0 = by0 if by0 is not None else 0.0
    half_h = z * tan_half
    bottom = by0 - h / 2
    cam_y = half_h + bottom if half_h + bottom > 0 else 0.0
    px_world = (2 * half_h) / H if half_h > 0 else 0.0
    if not (px_world > 0 and math.isfinite(px_world)):
        return (0.0, 0.0, W, H)
    x0 = W / 2 + (bx0 - w / 2 - cam_x) / px_world
    x1 = W / 2 + (bx0 + w / 2 - cam_x) / px_world
    y0 = H / 2 - (by0 + h / 2 - cam_y) / px_world
    y1 = H / 2 - (by0 - h / 2 - cam_y) / px_world
    bx, by = min(x0, x1), min(y0, y1)
    bw, bh = abs(x1 - x0), abs(y1 - y0)
    if not (math.isfinite(bx) and math.isfinite(by) and bw > 1e-9 and bh > 1e-9):
        return (0.0, 0.0, W, H)
    return (bx, by, bw, bh)


def frame_bounds_rect(cfg: dict[str, Any]) -> dict[str, float]:
    """Dict form of :func:`frame_bounds` (ready for settings ``frameRect``)."""
    x, y, w, h = frame_bounds(cfg)
    return {"x": x, "y": y, "w": w, "h": h}


def thumbnail_viewport_size(
    cfg: dict[str, Any], target_width: int = 850
) -> tuple[int, int]:
    """Viewport ``(w, h)`` whose aspect equals the max frame's aspect."""
    _, _, bw, bh = frame_bounds(cfg)
    vw = max(1, int(target_width))
    vh = max(1, int(round(vw * bh / bw))) if bw > 0 else vw
    return vw, vh
