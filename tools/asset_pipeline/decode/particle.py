"""Unity ParticleSystem typetree -> WE ``ParticleMeshConfig`` normaliser."""

from __future__ import annotations

import math
import struct
from typing import Any

from .asset_refs import read_typetree, resolve_pptr
from .bundle_store import BundleStore
from .material import describe_material
from .prefab_walk import qrot, z_deg_of


def _curve(
    c: dict[str, Any] | None,
    default_a: float = 0.0,
    default_b: float = 0.0,
    *,
    extended: bool = False,
    min_meta: bool = False,
) -> dict[str, Any]:
    if not isinstance(c, dict):
        out = {
            "mode": 0,
            "a": float(default_a),
            "b": float(default_b),
            "keysA": [],
            "keysB": [],
        }
        if extended:
            out.update({"pre": 2, "post": 2, "headSlope": 0.0, "tailSlope": 0.0})
        return out
    mode = int(c.get("minMaxState", 0) or 0)
    a = float(c.get("scalar", default_a))
    b = float(c.get("minScalar", default_b))
    max_curve = c.get("maxCurve") or {}
    min_curve = c.get("minCurve") or {}
    raw_a = max_curve.get("m_Curve") or []
    raw_b = min_curve.get("m_Curve") or []
    keys_a = [
        [round(float(k.get("time", 0.0)), 6), round(float(k.get("value", 0.0)), 6)]
        for k in raw_a
    ]
    keys_b = [
        [round(float(k.get("time", 0.0)), 6), round(float(k.get("value", 0.0)), 6)]
        for k in raw_b
    ]
    out: dict[str, Any] = {"mode": mode, "a": a, "b": b, "keysA": keys_a, "keysB": keys_b}
    if extended:
        pre = int(max_curve.get("m_PreInfinity", 2) or 0)
        post = int(max_curve.get("m_PostInfinity", 2) or 0)
        head = round(float(raw_a[0].get("inSlope", 0.0)), 6) if raw_a else 0.0
        tail = round(float(raw_a[-1].get("outSlope", 0.0)), 6) if raw_a else 0.0
        out.update({"pre": pre, "post": post, "headSlope": head, "tailSlope": tail})
        # Per-key tangents (Unity Keyframe.inSlope/outSlope).  The legacy
        # runtime interpolated keysA/keysB linearly; propagating every key's
        # tangents lets the engine evaluate cubic Hermite segments instead
        # (S8 trail01.velocity is the real user of non-linear key tangents).
        if raw_a:
            out["tangentsA"] = [
                [
                    round(float(k.get("inSlope", 0.0) or 0.0), 6),
                    round(float(k.get("outSlope", 0.0) or 0.0), 6),
                ]
                for k in raw_a
            ]
        if raw_b:
            out["tangentsB"] = [
                [
                    round(float(k.get("inSlope", 0.0) or 0.0), 6),
                    round(float(k.get("outSlope", 0.0) or 0.0), 6),
                ]
                for k in raw_b
            ]
    if min_meta and raw_b and mode in (1, 2):
        pre_b = int(min_curve.get("m_PreInfinity", 2) or 0)
        post_b = int(min_curve.get("m_PostInfinity", 2) or 0)
        head_b = round(float(raw_b[0].get("inSlope", 0.0)), 6)
        tail_b = round(float(raw_b[-1].get("outSlope", 0.0)), 6)
        out.update(
            {
                "preB": pre_b,
                "postB": post_b,
                "headSlopeB": head_b,
                "tailSlopeB": tail_b,
            }
        )
    return out


def _alpha_keys(grad: dict[str, Any] | None, *, prepend_hold: bool = False) -> list[list[float]]:
    if not isinstance(grad, dict):
        return [[0.0, 1.0], [1.0, 1.0]]
    mg = grad.get("maxGradient") or {}
    n = int(mg.get("m_NumAlphaKeys", 0) or 0)
    keys: list[list[float]] = []
    for i in range(n):
        t_raw = mg.get(f"atime{i}")
        col = mg.get(f"key{i}") or {}
        if t_raw is None:
            continue
        keys.append([round(float(t_raw) / 65535.0, 6), round(float(col.get("a", 1.0)), 6)])
    if not keys:
        return [[0.0, 1.0], [1.0, 1.0]]
    if prepend_hold and keys[0][0] > 1e-6:
        keys.insert(0, [0.0, keys[0][1]])
    return keys


def _alpha_keys_from_gradient_dict(grad: dict[str, Any] | None, *, prepend_hold: bool = False) -> list[list[float]]:
    if not isinstance(grad, dict):
        return [[0.0, 1.0], [1.0, 1.0]]
    n = int(grad.get("m_NumAlphaKeys", 0) or 0)
    keys: list[list[float]] = []
    for i in range(n):
        t_raw = grad.get(f"atime{i}")
        col = grad.get(f"key{i}") or {}
        if t_raw is None:
            continue
        keys.append([round(float(t_raw) / 65535.0, 6), round(float(col.get("a", 1.0)), 4)])
    if not keys:
        return [[0.0, 1.0], [1.0, 1.0]]
    if prepend_hold and keys[0][0] > 1e-6:
        keys.insert(0, [0.0, keys[0][1]])
    return keys


def _gradient_color_keys(grad: dict[str, Any] | None) -> list[list[Any]]:
    """Unity `Gradient` color keys -> `[[t, [r, g, b]], ...]` (independent of alpha keys)."""
    if not isinstance(grad, dict):
        return []
    n = int(grad.get("m_NumColorKeys", 0) or 0)
    keys: list[list[Any]] = []
    for i in range(n):
        t_raw = grad.get(f"ctime{i}")
        if t_raw is None:
            continue
        col = grad.get(f"key{i}") or {}
        keys.append(
            [
                round(float(t_raw) / 65535.0, 6),
                [
                    round(float(col.get("r", 1.0)), 4),
                    round(float(col.get("g", 1.0)), 4),
                    round(float(col.get("b", 1.0)), 4),
                ],
            ]
        )
    return keys


def _rgb_keys_nonwhite(keys: list[list[Any]]) -> bool:
    for _t, rgb in keys:
        if len(rgb) >= 3 and any(abs(float(v) - 1.0) > 1e-3 for v in rgb[:3]):
            return True
    return False


def _color_keys(
    sc: dict[str, Any],
    mode: int,
) -> list[list[Any]]:
    min_c = sc.get("minColor") or {}
    max_c = sc.get("maxColor") or {}

    def rgb(c: dict[str, Any]) -> list[float]:
        return [
            round(float(c.get("r", 1.0)), 4),
            round(float(c.get("g", 1.0)), 4),
            round(float(c.get("b", 1.0)), 4),
        ]

    if mode in (2,):
        return [[0.0, rgb(min_c)], [1.0, rgb(max_c)]]
    mg = sc.get("maxGradient") or {}
    n = int(mg.get("m_NumColorKeys", 0) or 0)
    keys: list[list[Any]] = []
    for i in range(n):
        t_raw = mg.get(f"ctime{i}")
        col = mg.get(f"key{i}") or {}
        if t_raw is None:
            continue
        keys.append([round(float(t_raw) / 65535.0, 6), rgb(col)])
    if not keys:
        return [[0.0, rgb(min_c)], [1.0, rgb(max_c)]]
    return keys


def _start_color_gradient(sc: dict[str, Any], mode: int) -> dict[str, Any]:
    grad: dict[str, Any] = {
        "mode": mode,
        "colorKeys": _color_keys(sc, mode),
        "alphaKeys": _alpha_keys({"maxGradient": sc.get("maxGradient") or {}}, prepend_hold=False)
        if mode not in (2,)
        else [
            [0.0, round(float((sc.get("minColor") or {}).get("a", 1.0)), 6)],
            [1.0, round(float((sc.get("maxColor") or {}).get("a", 1.0)), 6)],
        ],
    }
    if mode == 3:
        mg = sc.get("minGradient") or {}
        n = int(mg.get("m_NumColorKeys", 0) or 0)
        if n:
            grad["minColorKeys"] = [
                [round(float(mg.get(f"ctime{i}", 0) or 0) / 65535.0, 6), [
                    round(float((mg.get(f"key{i}") or {}).get("r", 1.0)), 4),
                    round(float((mg.get(f"key{i}") or {}).get("g", 1.0)), 4),
                    round(float((mg.get(f"key{i}") or {}).get("b", 1.0)), 4),
                ]]
                for i in range(n)
            ]
        an = int(mg.get("m_NumAlphaKeys", 0) or 0)
        if an:
            grad["minAlphaKeys"] = [
                [round(float(mg.get(f"atime{i}", 0) or 0) / 65535.0, 6),
                 round(float((mg.get(f"key{i}") or {}).get("a", 1.0)), 6)]
                for i in range(an)
            ]
    return grad


def _scalar_curve_value(c: Any, default: float = 0.0) -> float:
    """Constant fallback approximation for a MinMaxCurve (legacy compressors).

    Mirrors ``lifeMul`` / ``spawnValue`` at t=0 as closely as a scalar can:
    mode 1 = scalar * first max key; mode 2 = average of both sides at t=0;
    mode 3 = midpoint of min/max scalars; mode 0 = scalar.
    """
    if not isinstance(c, dict):
        return float(default)
    mode = int(c.get("minMaxState", 0) or 0)
    a = float(c.get("scalar", default))
    b = float(c.get("minScalar", default))
    if mode == 3:
        return (a + b) / 2.0
    if mode == 1:
        keys = (c.get("maxCurve") or {}).get("m_Curve") or []
        return a * float(keys[0].get("value", 1.0)) if keys else a
    if mode == 2:
        keys_a = (c.get("maxCurve") or {}).get("m_Curve") or []
        keys_b = (c.get("minCurve") or {}).get("m_Curve") or []
        hi = a * float(keys_a[0].get("value", 1.0)) if keys_a else a
        lo = b * float(keys_b[0].get("value", 1.0)) if keys_b else b
        return (hi + lo) / 2.0
    return a


def _trail_solid_rgb(col: dict[str, Any] | None) -> list[float]:
    col = col or {}
    return [
        round(float(col.get("r", 1.0)), 4),
        round(float(col.get("g", 1.0)), 4),
        round(float(col.get("b", 1.0)), 4),
    ]


def _trail_solid_alpha(col: dict[str, Any] | None) -> float:
    return round(float((col or {}).get("a", 1.0)), 6)


def _trail_gradient_fields(grad: Any, prefix: str) -> dict[str, Any]:
    """Decode trail MinMaxGradient RGB (and TwoGradients alpha-min) metadata.

    ``colorOver*Alpha`` remains the legacy max-gradient alpha output (kept
    byte-identical for calibrated configs).  This adds optional fields only
    when the asset carries colour / min-gradient information:

      * ``<prefix>Mode`` (only when minMaxState != 1)
      * ``<prefix>ColorKeys`` / ``<prefix>ColorKeysMin`` (RGB, non-white only)
      * ``<prefix>AlphaMin`` + ``<prefix>Mix`` (mode 2/3 min-side alpha)
    """
    if not isinstance(grad, dict):
        return {}
    has_state = "minMaxState" in grad
    mode = int(grad.get("minMaxState", 1) or 0) if has_state else 1
    out: dict[str, Any] = {}

    def const_keys(rgb: list[float]) -> list[list[Any]]:
        return [[0.0, rgb], [1.0, rgb]]

    if mode == 0:
        rgb = _trail_solid_rgb(grad.get("maxColor"))
        if _rgb_keys_nonwhite([[0.0, rgb]]):
            out[f"{prefix}Mode"] = 0
            out[f"{prefix}ColorKeys"] = const_keys(rgb)
    elif mode == 2:
        max_rgb = _trail_solid_rgb(grad.get("maxColor"))
        min_rgb = _trail_solid_rgb(grad.get("minColor"))
        max_a = _trail_solid_alpha(grad.get("maxColor"))
        min_a = _trail_solid_alpha(grad.get("minColor"))
        out[f"{prefix}Mode"] = 2
        if _rgb_keys_nonwhite([[0.0, max_rgb]]) or _rgb_keys_nonwhite([[0.0, min_rgb]]):
            out[f"{prefix}ColorKeys"] = const_keys(max_rgb)
            out[f"{prefix}ColorKeysMin"] = const_keys(min_rgb)
        out[f"{prefix}AlphaMin"] = [[0.0, min_a], [1.0, min_a]]
        out[f"{prefix}Mix"] = True
    elif mode == 3:
        max_col = _gradient_color_keys(grad.get("maxGradient"))
        min_col = _gradient_color_keys(grad.get("minGradient"))
        out[f"{prefix}Mode"] = 3
        if _rgb_keys_nonwhite(max_col) or _rgb_keys_nonwhite(min_col):
            if not max_col:
                max_col = [[0.0, [1.0, 1.0, 1.0]], [1.0, [1.0, 1.0, 1.0]]]
            if not min_col:
                min_col = [[0.0, [1.0, 1.0, 1.0]], [1.0, [1.0, 1.0, 1.0]]]
            out[f"{prefix}ColorKeys"] = max_col
            out[f"{prefix}ColorKeysMin"] = min_col
            out[f"{prefix}Mix"] = True
        min_grad = grad.get("minGradient") or {}
        if isinstance(min_grad, dict) and int(min_grad.get("m_NumAlphaKeys", 0) or 0) > 0:
            out[f"{prefix}AlphaMin"] = _alpha_keys({"maxGradient": min_grad}, prepend_hold=True)
            out[f"{prefix}Mix"] = True
    elif mode == 4:
        max_col = _gradient_color_keys(grad.get("maxGradient"))
        if _rgb_keys_nonwhite(max_col):
            out[f"{prefix}Mode"] = 4
            out[f"{prefix}ColorKeys"] = max_col
    else:
        max_col = _gradient_color_keys(grad.get("maxGradient"))
        if _rgb_keys_nonwhite(max_col):
            out[f"{prefix}ColorKeys"] = max_col
    return out


def _curve_max_estimate(mm: Any) -> float:
    """Upper-bound estimate of a decoded MinMaxCurve (for trail buffer sizing)."""
    if not isinstance(mm, dict):
        return 0.0
    mode = int(mm.get("mode", 0) or 0)
    a = float(mm.get("a", 0.0) or 0.0)
    b = float(mm.get("b", 0.0) or 0.0)

    def scaled_max(keys: Any, scale: float) -> float:
        if not isinstance(keys, list) or not keys:
            return abs(scale)
        vals = [
            abs(scale * float(k[1]))
            for k in keys
            if isinstance(k, (list, tuple)) and len(k) >= 2
        ]
        return max(vals) if vals else abs(scale)

    if mode == 0:
        return abs(a)
    if mode == 1:
        return scaled_max(mm.get("keysA"), a)
    if mode == 2:
        return max(scaled_max(mm.get("keysA"), a), scaled_max(mm.get("keysB"), b))
    return max(abs(a), abs(b))


def _trail_max_points(start_lifetime: Any, trail_lifetime: float) -> int:
    """Engine ring-buffer capacity for a trail (safety cap, not a Unity field).

    Unity 2022.3 TrailLifetimeProbe (2026-12-23): the effective trail lifetime is
    ``trail.lifetime × particle startLifetime`` and trail points are recorded once
    per simulation frame (even during hover/slow motion).  Allocate enough slots
    for 60 fps over the longest particle lifetime plus a margin; clamp to a
    bounded safety range so authored data cannot explode vertex buffers.
    """
    max_plife = _curve_max_estimate(start_lifetime) if start_lifetime is not None else 1.0
    if max_plife <= 0:
        max_plife = 1.0
    frames = max(0.0, float(trail_lifetime)) * max_plife * 60.0
    return int(max(64, min(512, math.ceil(frames) + 8)))


def _trail_config(
    tt: dict[str, Any], start_lifetime: Any = None
) -> dict[str, Any] | None:
    tr = tt.get("TrailModule") or {}
    if not tr.get("enabled", False):
        return None
    trail_life = float((tr.get("lifetime") or {}).get("scalar", 0.5))
    out: dict[str, Any] = {
        "enabled": True,
        "lifetime": trail_life,
        "minVertexDistance": float(tr.get("minVertexDistance", 0.2)),
        "width": _curve(tr.get("widthOverTrail") or {}, 1.0, 1.0, extended=False),
        "textureMode": int(tr.get("textureMode", 0) or 0),
        "colorOverTrailAlpha": _alpha_keys(tr.get("colorOverTrail") or {}, prepend_hold=True),
        "colorOverLifetimeAlpha": _alpha_keys(tr.get("colorOverLifetime") or {}, prepend_hold=True),
        "maxPoints": _trail_max_points(start_lifetime, trail_life),
    }
    for src_key, prefix in (
        ("colorOverTrail", "colorOverTrail"),
        ("colorOverLifetime", "colorOverLifetime"),
    ):
        grad = tr.get(src_key)
        out.update(_trail_gradient_fields(grad, prefix))
        # Color(0)/TwoColors(2): legacy `_alpha_keys` read stale maxGradient;
        # use the solid maxColor alpha for the max side (min side emitted above).
        if isinstance(grad, dict) and "minMaxState" in grad:
            gmode = int(grad.get("minMaxState", 1) or 0)
            if gmode in (0, 2):
                a = _trail_solid_alpha(grad.get("maxColor"))
                out[f"{prefix}Alpha"] = [[0.0, a], [1.0, a]]
    # P1 TrailModule flags/modes: emit only non-default values so trail configs
    # whose serialized flags are default stay byte-identical to older outputs.
    # (Unity defaults: mode=0, ratio=1, ribbonCount=1, worldSpace=false,
    # dieWithParticles=true, sizeAffectsWidth/Lifetime=false,
    # inheritParticleColor=true, attach/split/lighting=false.)
    if int(tr.get("mode", 0) or 0) != 0:
        out["mode"] = int(tr.get("mode", 0) or 0)
    ratio_raw = tr.get("ratio", 1.0)
    ratio = 1.0 if ratio_raw is None else float(ratio_raw)
    if abs(ratio - 1.0) > 1e-9:
        out["ratio"] = ratio
    ribbon_raw = tr.get("ribbonCount", 1)
    ribbon_count = 1 if ribbon_raw is None else int(ribbon_raw)
    if ribbon_count != 1:
        out["ribbonCount"] = ribbon_count
    if bool(tr.get("worldSpace", False)):
        out["worldSpace"] = True
    if not bool(tr.get("dieWithParticles", True)):
        out["dieWithParticles"] = False
    if bool(tr.get("sizeAffectsWidth", False)):
        out["sizeAffectsWidth"] = True
    if bool(tr.get("sizeAffectsLifetime", False)):
        out["sizeAffectsLifetime"] = True
    if not bool(tr.get("inheritParticleColor", True)):
        out["inheritParticleColor"] = False
    if bool(tr.get("attachRibbonsToTransform", False)):
        out["attachRibbonsToTransform"] = True
    if bool(tr.get("splitSubEmitterRibbons", False)):
        out["splitSubEmitterRibbons"] = True
    if bool(tr.get("generateLightingData", False)):
        out["generateLightingData"] = True
    return out


def _size_module_cfg(size_m: dict[str, Any], extended: bool) -> dict[str, Any]:
    """SizeModule with optional separate-axis curves (P1).

    Existing ``curve`` is Unity's X axis. ``y``/``z`` and ``separateAxes`` are
    only emitted when the module is enabled with ``separateAxes=true``; disabled
    modules often retain ``separateAxes=true`` from editor edits (false
    positives in the audit scan) and must not alter legacy output.
    """
    out: dict[str, Any] = {
        "enabled": bool(size_m.get("enabled", False)),
        "curve": _curve(size_m.get("curve") or {}, 1.0, 1.0, extended=extended),
    }
    if out["enabled"] and bool(size_m.get("separateAxes", False)):
        out["separateAxes"] = True
        out["y"] = _curve(size_m.get("y") or {}, 1.0, 1.0, extended=extended)
        out["z"] = _curve(size_m.get("z") or {}, 1.0, 1.0, extended=extended)
    return out


def _rotation_separate_axes_fields(
    rot_m: dict[str, Any], extended: bool
) -> dict[str, Any]:
    """RotationModule separate-axis fields (P1).

    Unity serializes the Z curve as ``RotationModule.curve`` (already emitted as
    ``rotationCurve``) and X/Y as ``x`` / ``y``. Only enabled + separateAxes
    modules are emitted; disabled modules keep their stale ``separateAxes``
    flags out of the config.
    """
    if not bool(rot_m.get("enabled", False)) or not bool(
        rot_m.get("separateAxes", False)
    ):
        return {}
    return {
        "rotationSeparateAxes": True,
        "rotationCurveX": _curve(rot_m.get("x") or {}, 0.0, 0.0, extended=extended),
        "rotationCurveY": _curve(rot_m.get("y") or {}, 0.0, 0.0, extended=extended),
    }


def _start_rotation_3d_fields(
    init: dict[str, Any], extended: bool
) -> dict[str, Any]:
    """InitialModule 3D start rotation (P1).

    Unity serialization carries ``rotation3D``, ``startRotationX``,
    ``startRotationY`` and the legacy ``startRotation`` (the Z axis; no
    ``startRotationZ`` key exists in the shipped typetrees). When a newer
    serializer does provide ``startRotationZ`` use it, otherwise fall back to
    ``startRotation``. Existing ``startRotation`` remains untouched.
    """
    if not bool(init.get("rotation3D", False)):
        return {}
    raw_z = init.get("startRotationZ")
    if not isinstance(raw_z, dict):
        raw_z = init.get("startRotation") or {}
    return {
        "startRotation3D": True,
        "startRotationX": _curve(
            init.get("startRotationX") or {}, 0.0, 0.0, extended=extended
        ),
        "startRotationY": _curve(
            init.get("startRotationY") or {}, 0.0, 0.0, extended=extended
        ),
        "startRotationZ": _curve(raw_z, 0.0, 0.0, extended=extended),
    }


# Unity CustomDataModule: 2 streams (vector0_/vector1_) x 4 components.
_CUSTOM_DATA_COMPONENTS = 4
_CUSTOM_DATA_STREAMS = 2


def _custom_data_cfg(
    cd_m: dict[str, Any], mat: dict[str, Any], extended: bool
) -> dict[str, Any]:
    """CustomDataModule → legacy ``curve`` (vector0_0) + full decoded vectors.

    ``curve`` stays the legacy/raodong consumer (``vector0_0``) for exact old
    output. Only when the module is enabled do we add the full component/stream
    metadata: ``componentCounts`` / ``modes`` plus ``vectors`` keyed by Unity
    names for every non-zero component. Emitting these is decoder coverage;
    the engine currently consumes only ``curve``.
    """
    out: dict[str, Any] = {
        "enabled": bool(cd_m.get("enabled", False)),
        "offon": float(mat.get("offon", 0.0)),
        "curve": _curve(cd_m.get("vector0_0") or {}, 0.0, 0.0, extended=extended),
    }
    if not out["enabled"]:
        return out
    vectors: dict[str, Any] = {}
    for stream in range(_CUSTOM_DATA_STREAMS):
        for comp in range(_CUSTOM_DATA_COMPONENTS):
            key = f"vector{stream}_{comp}"
            raw_curve = cd_m.get(key)
            if not isinstance(raw_curve, dict):
                continue
            decoded = _curve(raw_curve, 0.0, 0.0, extended=extended)
            if not _curve_is_zero(decoded):
                vectors[key] = decoded
    # Only emit the new metadata/vectors when there is real component/stream
    # data beyond the legacy vector0_0 alias (`curve`). A vector0_0-only
    # module therefore keeps the exact pre-P1 output shape.
    extra_vectors = {k: v for k, v in vectors.items() if k != "vector0_0"}
    counts = [
        int(cd_m.get("vectorComponentCount0", 0) or 0),
        int(cd_m.get("vectorComponentCount1", 0) or 0),
    ]
    modes = [
        int(cd_m.get("mode0", 0) or 0),
        int(cd_m.get("mode1", 0) or 0),
    ]
    # Serialized defaults are 4 components per stream and Disabled(0)/Vector(1)
    # modes; anything outside those needs the metadata preserved too.
    nondefault_meta = any(c != 4 for c in counts) or any(m not in (0, 1) for m in modes)
    if extra_vectors or nondefault_meta:
        out["componentCounts"] = counts
        out["modes"] = modes
        if vectors:
            out["vectors"] = vectors
    return out


_SUB_EMITTER_TRIGGERS = {
    0: "birth",
    1: "collision",
    2: "death",
    3: "trigger",
    4: "manual",
}
_SUB_EMITTER_INHERIT_BITS = (
    (1 << 0, "color"),
    (1 << 1, "size"),
    (1 << 2, "rotation"),
    (1 << 3, "lifetime"),
    (1 << 4, "duration"),
)


def _sub_emitter_config(
    store: BundleStore,
    source_bundle: str,
    source_env: Any,
    sub_m: dict[str, Any],
    candidates: list[str],
    warnings: list[str] | None,
    node_label: str,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Decode enabled ``SubModule.subEmitters`` PPtr bindings (P1).

    Returns ``(bindings, target_keys)``; ``target_keys`` is parallel to
    ``bindings`` and carries the resolved target PPtr identity (bundle/path_id)
    so the scene adapter can remap ``target`` to its final, de-duplicated mesh
    name. Null PPtrs are Unity's template residue and are skipped silently;
    non-null stale/wrong-type PPtrs are warned and skipped.
    """
    if not sub_m.get("enabled", False):
        return [], []
    bindings: list[dict[str, Any]] = []
    target_keys: list[dict[str, Any]] = []
    entries = sub_m.get("subEmitters") or []
    if not isinstance(entries, list):
        return [], []
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        ref = entry.get("emitter") or {}
        if not isinstance(ref, dict):
            continue
        pid = int(ref.get("m_PathID", 0) or 0)
        if not pid:
            continue
        fid = int(ref.get("m_FileID", 0) or 0)
        pptr = {"m_FileID": fid, "m_PathID": pid}
        target_obj, target_rel, target_env = resolve_pptr(
            store, source_bundle, source_env, pptr, candidates
        )
        if target_obj is None or target_env is None:
            _warn(
                warnings,
                f"particle {node_label}: sub-emitter target PPtr "
                f"(file={fid}, path={pid}) is stale/unresolved; binding skipped",
            )
            continue
        ttype = getattr(getattr(target_obj, "type", None), "name", None)
        if ttype and ttype != "ParticleSystem":
            _warn(
                warnings,
                f"particle {node_label}: sub-emitter target {pid} is {ttype}, "
                "not a ParticleSystem; binding skipped",
            )
            continue
        target_tt = read_typetree(target_obj)
        go_ref = target_tt.get("m_GameObject") or {}
        go_obj, _go_rel, _go_env = resolve_pptr(
            store,
            target_rel or source_bundle,
            target_env,
            go_ref if isinstance(go_ref, dict) else {},
            candidates,
        )
        if go_obj is None:
            _warn(
                warnings,
                f"particle {node_label}: sub-emitter target {pid} has no "
                "resolvable GameObject; binding skipped",
            )
            continue
        target_name = str(read_typetree(go_obj).get("m_Name") or "")
        if not target_name:
            _warn(
                warnings,
                f"particle {node_label}: sub-emitter target {pid} GameObject "
                "has no name; binding skipped",
            )
            continue
        trigger_id = int(entry.get("type", 0) or 0)
        trigger = _SUB_EMITTER_TRIGGERS.get(trigger_id)
        if trigger is None:
            _warn(
                warnings,
                f"particle {node_label}: sub-emitter trigger type {trigger_id} "
                "is unknown; binding skipped",
            )
            continue
        binding: dict[str, Any] = {"target": target_name, "trigger": trigger}
        props = int(entry.get("properties", 0) or 0)
        if props:
            inherit = [
                name for bit, name in _SUB_EMITTER_INHERIT_BITS if props & bit
            ]
            if inherit:
                binding["inherit"] = inherit
        prob = entry.get("emitProbability", 1.0)
        try:
            prob_f = float(prob)
        except (TypeError, ValueError):
            prob_f = 1.0
        if abs(prob_f - 1.0) > 1e-9:
            binding["probability"] = round(prob_f, 6)
        target_pid = int(getattr(target_obj, "path_id", 0) or pid)
        bindings.append(binding)
        target_keys.append(
            {
                "bundle": target_rel or source_bundle,
                "pid": target_pid,
                "name": target_name,
            }
        )
    return bindings, target_keys


def _raodong_fields(mat: dict[str, Any]) -> dict[str, Any] | None:
    """`FX_qqc/raodong_add` distortion/noise layer parameters → config `raodong`.

    Only emitted when the material decoder found both the shader's second
    texture slot and usable transform parameters; simple materials are
    untouched (goldens byte-identical).
    """
    rd = mat.get("raodong")
    if not isinstance(rd, dict):
        return None
    rd_tex = rd.get("texture") or {}
    if not rd_tex:
        return None
    try:
        strength = float(rd.get("strength", 0.0))
    except (TypeError, ValueError):
        strength = 0.0
    try:
        rotater = float(rd.get("rotater", 0.0))
    except (TypeError, ValueError):
        rotater = 0.0
    try:
        mask_strength = float(rd.get("mask_strength", 1.0))
    except (TypeError, ValueError):
        mask_strength = 1.0
    scale = rd.get("uv_scale") or [1.0, 1.0]
    offset = rd.get("uv_offset") or [0.0, 0.0]
    drift = rd.get("drift") or [0.0, 0.0]
    out: dict[str, Any] = {
        "uvScale": [round(float(scale[0]), 6), round(float(scale[1]), 6)],
        "uvOffset": [round(float(offset[0]), 6), round(float(offset[1]), 6)],
        "drift": [round(float(drift[0]), 6), round(float(drift[1]), 6)],
        "strength": round(strength, 6),
        "rotater": round(rotater, 6),
    }
    if abs(mask_strength - 1.0) > 1e-9:
        out["maskStrength"] = round(mask_strength, 6)
    quse = float(rd.get("quse", 0.0) or 0.0)
    power = float(rd.get("power", 1.0) if rd.get("power") is not None else 1.0)
    if abs(quse) > 1e-9:
        out["quse"] = round(quse, 6)
    if abs(power - 1.0) > 1e-9:
        out["power"] = round(power, 6)
    if not rd.get("texture_is_main"):
        out["textureFileName"] = str(rd_tex.get("name") or "") + ".png"
    return out


def _texture_st_fields(tex: dict[str, Any] | None, prefix: str) -> dict[str, Any]:
    """Non-default material tiling/offset (`<slot>_ST`) → engine config fields.

    Unity's vertex stage multiplies the particle UV (after module/custom-data
    drift) by `m_Scale.xy` and adds `m_Offset.xy`.  Only emit when the slot is
    actually transformed so calibrated goldens stay byte-identical.
    """
    if not isinstance(tex, dict):
        return {}
    sc = tex.get("scale") or [1.0, 1.0]
    off = tex.get("offset") or [0.0, 0.0]
    try:
        sx, sy = round(float(sc[0]), 6), round(float(sc[1]), 6)
        ox, oy = round(float(off[0]), 6), round(float(off[1]), 6)
    except (TypeError, ValueError, IndexError):
        return {}
    out: dict[str, Any] = {}
    if abs(sx - 1.0) > 1e-9 or abs(sy - 1.0) > 1e-9:
        out[f"{prefix}UvScale"] = [sx, sy]
    if abs(ox) > 1e-9 or abs(oy) > 1e-9:
        out[f"{prefix}UvOffset"] = [ox, oy]
    return out


def _trail_material_fields(
    mat: dict[str, Any], uv_drift_from_material: bool
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    """Decode the renderer's second material slot (Unity trail material).

    Unity stores the trail material as ``ParticleSystemRenderer.m_Materials[1]``
    when a Mesh/Trail system uses a different texture/shader for its ribbon
    (e.g. Lilyiro_S5 ``hudie`` uses ``FX_cf_hudie05_a`` for the wing mesh and
    ``FX_by_trail09_a`` for the trail ribbon).  The old decoder only read
    ``m_Materials[0]`` and drew the trail with the butterfly texture, making the
    trail look like a second wing copy instead of a soft streak.
    """
    main_tex = mat.get("main_tex")
    mask_tex = mat.get("mask_tex")
    if not isinstance(main_tex, dict) or not main_tex.get("name"):
        return {}, {}, {}
    out: dict[str, Any] = {
        "textureFileName": str(main_tex["name"]) + ".png",
        "blend": "add" if mat.get("additive") else "normal",
    }
    if mask_tex and mask_tex.get("name"):
        out["maskFileName"] = str(mask_tex["name"]) + ".png"
    alphe = float(mat.get("alphe", 1.0) or 1.0)
    if abs(alphe - 1.0) > 1e-9:
        out["alphe"] = round(alphe, 6)
    if mat.get("tint"):
        out["tint"] = list(mat["tint"])
    out.update(_texture_st_fields(main_tex, "texture"))
    out.update(_texture_st_fields(mask_tex, "mask"))
    if material_uv_drift_enabled(uv_drift_from_material, mat):
        dx = float(mat.get("drift_x", 0.0) or 0.0)
        dy = float(mat.get("drift_y", 0.0) or 0.0)
        if abs(dx) > 1e-9:
            out["driftX"] = round(dx, 6)
        if abs(dy) > 1e-9:
            out["driftY"] = round(dy, 6)
    meta_texs: dict[str, Any] = {"trail_texture": main_tex}
    if isinstance(mask_tex, dict):
        meta_texs["trail_mask_texture"] = mask_tex
    return out, meta_texs, {
        "trail_material_name": mat.get("name"),
        "trail_material_bundle": mat.get("bundle"),
        "trail_material_pid": mat.get("pid"),
        "trail_shader_name": (mat.get("shader") or {}).get("name"),
    }


def _parse_mesh(
    store: BundleStore,
    source_bundle: str,
    source_env: Any,
    mesh_ref: dict[str, Any] | None,
    candidates: list[str],
) -> dict[str, Any] | None:
    if not mesh_ref:
        return None
    pptr = {"m_FileID": mesh_ref.get("fid", 0), "m_PathID": mesh_ref.get("pid", 0)}
    obj, rel, env = resolve_pptr(store, source_bundle, source_env, pptr, candidates)
    if obj is None or env is None or obj.type.name != "Mesh":
        return None
    tt = read_typetree(obj)
    vd = tt.get("m_VertexData") or {}
    data = vd.get("m_DataSize") or b""
    if isinstance(data, list):
        data = bytes(data)
    vc = int(vd.get("m_VertexCount", 0) or 0)
    if not vc or not data:
        return None
    stride = len(data) // vc
    channels = vd.get("m_Channels") or []

    def read_channel(idx: int) -> list[float]:
        if idx >= len(channels):
            return []
        ch = channels[idx]
        dim = int(ch.get("dimension", 0) or 0)
        off = int(ch.get("offset", 0) or 0)
        if dim <= 0:
            return []
        out: list[float] = []
        for v in range(vc):
            base = v * stride + off
            out.extend(struct.unpack_from("<" + "f" * dim, data, base))
        return out

    pos3 = read_channel(0)
    uv0 = read_channel(4)
    pos: list[float] = []
    for v in range(vc):
        if v * 3 + 1 < len(pos3):
            pos.append(pos3[v * 3])
            pos.append(pos3[v * 3 + 1])
    ib = tt.get("m_IndexBuffer") or []
    if isinstance(ib, (bytes, bytearray, list)):
        raw_ib = bytes(ib) if isinstance(ib, (bytes, bytearray)) else bytes(i & 0xFF for i in ib)
        indices = list(struct.unpack_from("<" + "H" * (len(raw_ib) // 2), raw_ib, 0))
    else:
        indices = []
    submeshes = tt.get("m_SubMeshes") or []
    if submeshes:
        idx_count = int(submeshes[0].get("indexCount", len(indices)) or len(indices))
        indices = indices[:idx_count]
    return {
        "name": str(tt.get("m_Name") or obj.peek_name() or ""),
        "positions": [round(float(v), 7) for v in pos],
        "uv0": [round(float(v), 6) for v in uv0],
        "indices": [int(i) for i in indices],
        "scale": 1.0,
    }


def _clip_rotation_deg_per_sec(
    store: BundleStore,
    source_bundle: str,
    source_env: Any,
    clip_ref: dict[str, Any] | None,
    candidates: list[str],
) -> dict[str, Any] | None:
    if not clip_ref:
        return None
    pptr = {"m_FileID": clip_ref.get("fid", 0), "m_PathID": clip_ref.get("pid", 0)}
    obj, rel, env = resolve_pptr(store, source_bundle, source_env, pptr, candidates)
    if obj is None or env is None or obj.type.name != "AnimationClip":
        return None
    tt = read_typetree(obj)
    curves: dict[str, float] = {}
    for fc in tt.get("m_RotationCurves") or []:
        path = str(fc.get("path") or "")
        keys = (fc.get("curve") or {}).get("m_Curve") or []
        if len(keys) < 2:
            continue
        k0, k1 = keys[0], keys[1]
        v0 = k0.get("value") or {}
        v1 = k1.get("value") or {}
        q0 = (float(v0.get("x", 0)), float(v0.get("y", 0)), float(v0.get("z", 0)), float(v0.get("w", 1)))
        q1 = (float(v1.get("x", 0)), float(v1.get("y", 0)), float(v1.get("z", 0)), float(v1.get("w", 1)))
        dt = float(k1.get("time", 0.0)) - float(k0.get("time", 0.0))
        if dt <= 1e-9:
            continue
        # delta = q1 * conj(q0)
        conj = (-q0[0], -q0[1], -q0[2], q0[3])
        x1, y1, z1, w1 = q1
        x2, y2, z2, w2 = conj
        dz = w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2
        dw = w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2
        ang = 2.0 * math.atan2(dz, dw)
        while ang > math.pi:
            ang -= 2.0 * math.pi
        while ang < -math.pi:
            ang += 2.0 * math.pi
        curves[path] = round(math.degrees(ang) / dt, 6)
    return {"name": str(tt.get("m_Name") or ""), "rotationDegPerSec": curves, "bundle": rel}


def _solid_color(col: dict[str, Any] | None) -> tuple[list[float], float]:
    col = col or {}
    rgb = [
        round(float(col.get("r", 1.0)), 4),
        round(float(col.get("g", 1.0)), 4),
        round(float(col.get("b", 1.0)), 4),
    ]
    return rgb, round(float(col.get("a", 1.0)), 6)


def _color_module_cfg(
    col_m: dict[str, Any],
    extended: bool,
    *,
    respect_disabled: bool = False,
) -> dict[str, Any]:
    grad = col_m.get("gradient") if isinstance(col_m.get("gradient"), dict) else {}
    enabled = bool(col_m.get("enabled", False))
    if enabled:
        alpha_source = "colorModule"
    elif respect_disabled:
        # Explicit marker consumed by ParticleAnimator: alpha stays constant
        # (Colcher_S2 huaban*: disabled ColorModule must not apply stale keys).
        alpha_source = "disabled"
    else:
        # Legacy/golden compatibility: existing skins rely on the residual
        # gradient as a shader-fade approximation (see config.type.ts).
        alpha_source = "constant"
    out: dict[str, Any] = {
        "enabled": enabled,
        "alphaKeys": _alpha_keys(grad),
        "alphaSource": alpha_source,
    }
    mode = int(grad.get("minMaxState", 0) or 0)
    if enabled and mode == 0:
        # MinMaxGradient Color: constant maxColor (alpha + RGB); mask the stale
        # gradient arrays that Unity keeps in the serialized object.
        rgb, a = _solid_color(grad.get("maxColor"))
        out["mode"] = 0
        out["alphaKeys"] = [[0.0, a], [1.0, a]]
        if _rgb_keys_nonwhite([[0.0, rgb]]):
            out["colorKeys"] = [[0.0, rgb], [1.0, rgb]]
    elif enabled and mode == 2:
        # MinMaxGradient TwoColors: per-particle pick of minColor/maxColor
        # (constant over lifetime); encoded as paired constant keys + mode 2.
        max_rgb, max_a = _solid_color(grad.get("maxColor"))
        min_rgb, min_a = _solid_color(grad.get("minColor"))
        out["mode"] = 2
        out["alphaKeys"] = [[0.0, max_a], [1.0, max_a]]
        out["alphaKeysMin"] = [[0.0, min_a], [1.0, min_a]]
        out["alphaMix"] = True
        if _rgb_keys_nonwhite([[0.0, max_rgb]]) or _rgb_keys_nonwhite([[0.0, min_rgb]]):
            out["colorKeys"] = [[0.0, max_rgb], [1.0, max_rgb]]
            out["colorKeysMin"] = [[0.0, min_rgb], [1.0, min_rgb]]
            out["colorMix"] = True
    elif enabled:
        # Gradient / TwoGradients (1/3) and RandomColor (4) are all backed by
        # maxGradient (plus minGradient for mode 3); RGB keys are only emitted
        # when non-white so calibrated golden configs stay byte-identical.
        max_col = _gradient_color_keys(grad.get("maxGradient"))
        min_col = _gradient_color_keys(grad.get("minGradient")) if mode == 3 else []
        if mode == 4:
            out["mode"] = 4  # RandomColor: sampled at birth (constant over lifetime)
        if _rgb_keys_nonwhite(max_col) or _rgb_keys_nonwhite(min_col):
            # Keep max/min paired for mode 3; a missing side is an all-white gradient.
            if not max_col:
                max_col = [[0.0, [1.0, 1.0, 1.0]], [1.0, [1.0, 1.0, 1.0]]]
            out["colorKeys"] = max_col
            if mode == 3:
                if not min_col:
                    min_col = [[0.0, [1.0, 1.0, 1.0]], [1.0, [1.0, 1.0, 1.0]]]
                out["colorKeysMin"] = min_col
                out["colorMix"] = True
    # P0 colorMode_3: enabled modules on legacy profiles now get TwoGradients
    # alpha too.  Disabled legacy modules keep the old max-alpha-only path
    # (extended profiles keep their previous behavior for golden compatibility).
    if (enabled or extended) and mode == 3:
        out["alphaKeysMin"] = _alpha_keys_from_gradient_dict(grad.get("minGradient") or {})
        out["alphaMix"] = True
    return out


def _safe_float(value: Any, default: float = 0.0, *, digits: int | None = None) -> float:
    try:
        out = float(value)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(out):
        return default
    return round(out, digits) if digits is not None else out


def _warn(warnings: list[str] | None, message: str) -> None:
    if warnings is not None:
        warnings.append(message)


def describe_particle_renderer(
    psr: dict[str, Any], renderer_style: str = "full"
) -> dict[str, Any]:
    """Decode ``ParticleSystemRenderer`` fields into the engine's renderer block.

    Besides mode/alignment/pivot, Unity stores Stretched-billboard sizing on
    the renderer typetree (``m_LengthScale`` / ``m_VelocityScale``). Dropping
    them makes ``ParticleAnimator`` fall back to lengthScale = 0, giving every
    Stretched particle zero length (invisible), e.g. the Colcher_S2 greet/touch2
    butterfly particles (FX_ZC_Special262). Only Stretched renderers consume
    these fields, so emit them only for renderMode == 1: billboard/mesh configs
    stay byte-identical to the calibrated golden skins (S6/S8/S9).
    """
    render_mode = int(psr.get("m_RenderMode", 0) or 0)
    render_align = int(psr.get("m_RenderAlignment", 0) or 0)
    if renderer_style == "alignment_only":
        return {"alignment": render_align}
    pivot = psr.get("m_Pivot") or {}
    flip = psr.get("m_Flip") or {}
    out: dict[str, Any] = {
        "renderMode": render_mode,
        "alignment": render_align,
        "pivot": [float(pivot.get("x", 0.0)), float(pivot.get("y", 0.0)), float(pivot.get("z", 0.0))],
        "sortingFudge": _safe_float(psr.get("m_SortingFudge", 0.0)),
        "flip": [float(flip.get("x", 0.0)), float(flip.get("y", 0.0)), float(flip.get("z", 0.0))],
    }
    sort_mode = int(psr.get("m_SortMode", 0) or 0)
    if sort_mode != 0:
        out["sortMode"] = sort_mode
    if render_mode == 1:
        out["velocityScale"] = _safe_float(psr.get("m_VelocityScale", 0.0), digits=6)
        out["lengthScale"] = _safe_float(psr.get("m_LengthScale", 0.0), digits=6)
    return out


def material_uv_drift_enabled(
    uv_drift_from_material: Any, material: dict[str, Any] | None
) -> bool:
    """Only shaders declaring ``_UV_t`` consume the material's saved drift."""
    return bool(uv_drift_from_material) and bool(material and material.get("uv_t_declared"))


# Design pixels per Unity world unit for the game's UI canvas hierarchy: a
# 750px-tall dress prefab maps to 25 world units (Canvas root scale = 1/30).
UI_CANVAS_INVERSE_SCALE_DEFAULT = 30.0


def resolve_local_scale(
    raw: dict[str, Any],
    ps: dict[str, Any],
    ui_canvas_inverse_scale: float = UI_CANVAS_INVERSE_SCALE_DEFAULT,
) -> float:
    """Effective design-px scale of a ParticleSystem's local-space lengths.

    * ``scalingMode = 0`` (Hierarchy): startSize / shape m_Scale / speeds inherit
      every parent below the prefab root -> use the walker's ``wsx`` (existing
      golden skins S6/S8/S9 all use this path).
    * ``scalingMode = 1`` (Local): only the particle node's own Transform scale
      applies; parent Transforms — including the UI Canvas root scale — are
      ignored. The Canvas maps 30 design pixels per world unit, so local-space
      values are 30x larger in design-px terms (e.g. Colcher_S2's butterfly
      glows/action FX: startSize 10 -> ~300 design px halo; startSize 4
      butterfly action sprite -> ~120 design px).
      Guard (same as the reference exporter): when the node's own scale is
      already authored in UI pixels (``max(|sx|,|sy|) > LOCAL_SCALE_UI_PX_HINT``,
      e.g. Benten_S4's 37.5) the canvas factor must NOT be applied again — it
      would inflate such particles another 30x.
    """
    scaling_mode = int(ps.get("scalingMode", raw.get("scaling_mode", 0)) or 0)
    if scaling_mode == 1:
        own_scale = raw.get("local_scale")
        if isinstance(own_scale, (list, tuple)) and own_scale:
            own = float(own_scale[0])
            own_y = float(own_scale[1]) if len(own_scale) > 1 else own
        elif isinstance(own_scale, (int, float)):
            own = float(own_scale)
            own_y = own
        else:
            own = own_y = 1.0
        if max(abs(own), abs(own_y)) > LOCAL_SCALE_UI_PX_HINT:
            return 0.5 * (abs(own) + abs(own_y))
        return own * float(ui_canvas_inverse_scale)
    return float(raw.get("wsx", 1.0))


# A Local-scaled node whose own scale already exceeds this is authored in UI
# pixels (not world units): applying the canvas factor again would explode it.
LOCAL_SCALE_UI_PX_HINT = 5.0

# ShapeModule types the engine knows how to sample. Everything else falls back
# to the cone sampler, so the generator reports it instead of staying silent.
# (Unity ShapeType: 0 Sphere 1 SphereShell 2 Hemisphere 3 HemisphereShell 4 Cone
#  5 Box 6 Mesh 7 ConeShell 8 ConeVolume 9 ConeVolumeShell 10 Circle 11 CircleEdge
#  12 SingleSidedEdge 13 MeshRenderer 14 SkinnedMeshRenderer 15 BoxShell 16 BoxEdge
#  17 Donut 18 Rectangle 19 Sprite 20 SpriteRenderer)
SUPPORTED_SHAPE_TYPES = {0, 2, 4, 5, 8, 10, 12, 15, 16, 17, 18}
_SHAPE_NAMES = {
    0: "Sphere", 1: "SphereShell", 2: "Hemisphere", 3: "HemisphereShell", 4: "Cone",
    5: "Box", 6: "Mesh", 7: "ConeShell", 8: "ConeVolume", 9: "ConeVolumeShell",
    10: "Circle", 11: "CircleEdge", 12: "SingleSidedEdge", 13: "MeshRenderer",
    14: "SkinnedMeshRenderer", 15: "BoxShell", 16: "BoxEdge", 17: "Donut",
    18: "Rectangle", 19: "Sprite", 20: "SpriteRenderer",
}


def shape_box_fields(
    shape: dict[str, Any],
    *,
    extended: bool = False,
    shape_box_fields_all: bool = False,
) -> dict[str, Any]:
    """ShapeModule ``m_Scale`` -> engine ``boxX/boxY`` (+ optional offset/rotation).

    * Legacy schema only emits the fields when meaningful: Box(type 5) and
      ConeVolume(type 8) always consume them, any non-unit m_Scale is an
      emitter-axis scale for the other shape families.  Default (1,1) shapes
      stay byte-identical to the calibrated S9 golden.
    * Extended schema always emits rounded box/offset/rotZ (S6/S8 golden).
    """
    shape_scale = shape.get("m_Scale")
    has_scale = isinstance(shape_scale, dict) and bool(shape_scale)
    if not has_scale:
        shape_scale = {}
    sx = float(shape_scale.get("x", 1.0))
    sy = float(shape_scale.get("y", 1.0 if has_scale else 0.0))
    if extended:
        shape_pos = shape.get("m_Position") or {}
        shape_rot = shape.get("m_Rotation") or {}
        return {
            "boxX": round(sx, 6),
            "boxY": round(sy, 6),
            "offsetX": round(float(shape_pos.get("x", 0.0)), 6),
            "offsetY": round(float(shape_pos.get("y", 0.0)), 6),
            "rotZ": round(float(shape_rot.get("z", 0.0)), 6),
        }
    shape_type = int(shape.get("type", 0) or 0)
    if has_scale and (
        shape_type in (5, 8)
        or shape_box_fields_all
        or abs(sx - 1.0) > 1e-6
        or abs(sy - 1.0) > 1e-6
    ):
        return {"boxX": sx, "boxY": sy}
    return {}


def _curve_side_nonzero(
    scalar: float,
    keys: Any,
    pre: Any = 2,
    post: Any = 2,
    head: Any = 0.0,
    tail: Any = 0.0,
    tangents: Any = None,
) -> bool:
    """True when ``scalar * curve(keys)`` is non-zero somewhere on t∈[0,1].

    Mirrors ``lifeMul`` in ParticleAnimator: an empty key list falls back to the
    scalar itself; otherwise key values are multiplied by the scalar.  Unity's
    serialized endpoint modes (``0=PingPong, 1=Loop, 2=Clamp, 3=Default``) only
    wrap/clamp existing key values — they never turn an all-zero curve into a
    non-zero one — so only key values themselves (and Hermite tangent bulges
    between zero keys) matter here.  ``pre/post/head/tail`` are kept in the
    signature for callers/fixtures; endpoint slopes are not extrapolated.
    """
    if isinstance(keys, (list, tuple)) and keys:
        for k in keys:
            if isinstance(k, (list, tuple)) and len(k) >= 2:
                if abs(scalar * float(k[1])) > 1e-9:
                    return True
        if abs(scalar) > 1e-9:
            # Hermite tangents can create a non-zero bulge between two
            # zero-valued keys (only when there are >= 2 keys).
            if isinstance(tangents, (list, tuple)) and len(keys) >= 2:
                for p in tangents:
                    if (
                        isinstance(p, (list, tuple))
                        and len(p) >= 2
                        and any(abs(float(v or 0.0)) > 1e-9 for v in p[:2])
                    ):
                        return True
        return False
    return abs(scalar) > 1e-9


def _curve_is_zero(cfg: dict[str, Any]) -> bool:
    """True when a decoded MinMaxCurve evaluates to 0 for every t.

    Mode-aware (matches Unity / ParticleAnimator.lifeMul semantics):
      * mode 0 Constant: only `a` is evaluated (`b` is a serialization residue);
      * mode 1 Curve: `a * keysA(t)` (empty keys fall back to `a`);
      * mode 2 TwoCurves: A side `a * keysA(t)` (or `a`) AND B side `b * keysB(t)`
        (or `b`) — return zero only when both sides are zero;
      * mode 3 TwoConstants: only `a` / `b` are evaluated (residual keys ignored).
    """
    a = float(cfg.get("a", 0.0) or 0.0)
    b = float(cfg.get("b", 0.0) or 0.0)
    mode = int(cfg.get("mode", 0) or 0)
    keys_a = cfg.get("keysA") or []
    keys_b = cfg.get("keysB") or []
    pre = cfg.get("pre", 2)
    post = cfg.get("post", 2)
    head = cfg.get("headSlope", 0.0)
    tail = cfg.get("tailSlope", 0.0)
    pre_b = cfg.get("preB", pre)
    post_b = cfg.get("postB", post)
    head_b = cfg.get("headSlopeB", head)
    tail_b = cfg.get("tailSlopeB", tail)
    if mode == 0:
        return abs(a) < 1e-9
    if mode == 1:
        return not _curve_side_nonzero(
            a, keys_a, pre, post, head, tail, cfg.get("tangentsA")
        )
    if mode == 2:
        return not _curve_side_nonzero(
            a, keys_a, pre, post, head, tail, cfg.get("tangentsA")
        ) and not _curve_side_nonzero(
            b, keys_b, pre_b, post_b, head_b, tail_b, cfg.get("tangentsB")
        )
    if mode == 3:
        return abs(a) < 1e-9 and abs(b) < 1e-9
    # Unknown mode: be conservative (treat any non-zero scalar/key as non-zero).
    return (
        abs(a) < 1e-9
        and abs(b) < 1e-9
        and not _curve_side_nonzero(1.0, keys_a, pre, post, head, tail)
        and not _curve_side_nonzero(1.0, keys_b, pre_b, post_b, head_b, tail_b)
    )


def build_particle_model(
    store: BundleStore,
    raw: dict[str, Any],
    candidates: list[str],
    *,
    material_cache: dict[str, Any] | None = None,
    extended: bool = False,
    is_action_effect: bool = False,
    renderer_style: str = "full",
    noise_curve_extended: bool | None = None,
    uv_drift_from_material: bool | None = None,
    emit_trail_field: bool = False,
    shape_box_fields_all: bool = False,
    ui_canvas_inverse_scale: float = UI_CANVAS_INVERSE_SCALE_DEFAULT,
    respect_color_module_enabled: bool = False,
    material_tint: bool = True,
    node_rotation: str = "world",
    warnings: list[str] | None = None,
) -> dict[str, Any] | None:
    """Normalise one raw particle node; returns ``None`` when it is not drawable.

    ``node_rotation``: ``"world"`` (default) orients the emitter by the node's
    world rotation, the way Unity simulates it (a system under a rotated parent
    emits rotated); ``"local"`` keeps the pre-2026-12-19 local Z angle, which the
    calibrated S9 demo golden was generated with (its ride particles sit under
    rotating parents, so the two are just snapshots at different ride angles).

    ``warnings`` (optional) receives a human readable reason whenever a node is
    skipped or decoded approximately, so the batch report never loses a particle
    silently.
    """
    if noise_curve_extended is None:
        noise_curve_extended = extended
    if uv_drift_from_material is None:
        uv_drift_from_material = not extended
    ps = raw.get("ps") or {}
    psr = raw.get("psr") or {}
    node_label = f"{raw.get('path') or raw.get('node_name') or 'particle'}"
    if not ps.get("EmissionModule", {}).get("enabled", False):
        return None
    source_bundle = raw.get("source_bundle", "03_prefabs/art_prefabs.ab")
    source_env = store.get(source_bundle)
    mats = raw.get("materials") or []
    if not mats:
        _warn(warnings, f"particle {node_label}: ParticleSystemRenderer has no material; skipped")
        return None
    m0 = mats[0]
    cache_key = f"{source_bundle}:{m0.get('fid')}:{m0.get('pid')}:{int(bool(material_tint))}"
    if material_cache is not None and cache_key in material_cache:
        mat = material_cache[cache_key]
    else:
        mat = describe_material(
            store,
            source_bundle,
            source_env,
            {"m_FileID": m0.get("fid", 0), "m_PathID": m0.get("pid", 0)},
            candidates,
            material_tint=material_tint,
        )
        if material_cache is not None:
            material_cache[cache_key] = mat
    if mat is None or not mat.get("main_tex"):
        _warn(
            warnings,
            f"particle {node_label}: material has no resolvable colour texture; skipped",
        )
        return None
    if mat.get("distortion"):
        _warn(
            warnings,
            f"particle {node_label}: screen-space distortion shader "
            f"{(mat.get('shader') or {}).get('name')!r} cannot be reproduced; skipped",
        )
        return None
    # `_UV_t` is only a live UV-scroll speed when the shader declares it. Legacy
    # particle shaders can retain a stale `_UV_t` value that Unity ignores.
    use_material_drift = material_uv_drift_enabled(uv_drift_from_material, mat)
    main_tex = mat["main_tex"]
    mask_tex = mat.get("mask_tex")
    init = ps.get("InitialModule") or {}
    shape = ps.get("ShapeModule") or {}
    em = ps.get("EmissionModule") or {}
    size_m = ps.get("SizeModule") or {}
    col_m = ps.get("ColorModule") or {}
    vel_m = ps.get("VelocityModule") or {}
    clamp_m = ps.get("ClampVelocityModule") or {}
    noise_m = ps.get("NoiseModule") or {}
    rot_m = ps.get("RotationModule") or {}
    uv_m = ps.get("UVModule") or {}
    cd_m = ps.get("CustomDataModule") or {}

    start_color = (init.get("startColor") or {}).get("maxColor") or {}
    start_color_list = [
        float(start_color.get("r", 1.0)),
        float(start_color.get("g", 1.0)),
        float(start_color.get("b", 1.0)),
        float(start_color.get("a", 1.0)),
    ]
    start_color_raw = init.get("startColor") or {}
    start_color_mode = int(start_color_raw.get("minMaxState", 0) or 0)
    # TwoColors / gradients are runtime data, not schema extensions: legacy
    # configs (Colcher/Akaset) need blue<->white butterfly/glow gradients too.
    start_color_gradient = (
        _start_color_gradient(start_color_raw, start_color_mode)
        if start_color_mode != 0
        else None
    )
    grav_raw = init.get("gravityModifier") or {}
    gravity_modifier = _scalar_curve_value(grav_raw, 0.0)
    gravity_curve = None
    if isinstance(grav_raw, dict) and int(grav_raw.get("minMaxState", 0) or 0) != 0:
        gm_mode = int(grav_raw.get("minMaxState", 0) or 0)
        gc = _curve(
            grav_raw,
            0.0,
            0.0,
            extended=extended or gm_mode in (1, 2),
            min_meta=True,
        )
        if not _curve_is_zero(gc):
            gravity_curve = gc
        else:
            # The curve genuinely evaluates to zero (e.g. scalar * all-zero keys):
            # keep the legacy scalar fallback from reintroducing a non-zero gravity.
            gravity_modifier = 0.0
    start_delay_raw = ps.get("startDelay") or {}
    start_delay_val = (
        float(start_delay_raw.get("scalar", 0.0))
        if isinstance(start_delay_raw, dict)
        else 0.0
    )
    start_delay_curve = None
    if isinstance(start_delay_raw, dict) and int(start_delay_raw.get("minMaxState", 0) or 0) != 0:
        sd_mode = int(start_delay_raw.get("minMaxState", 0) or 0)
        sdc = _curve(
            start_delay_raw,
            0.0,
            0.0,
            extended=extended or sd_mode in (1, 2),
            min_meta=True,
        )
        if not _curve_is_zero(sdc):
            start_delay_curve = sdc
        else:
            start_delay_val = 0.0
    scaling_mode = int(ps.get("scalingMode", raw.get("scaling_mode", 0)) or 0)
    local_scale = resolve_local_scale(raw, ps, ui_canvas_inverse_scale)
    bursts = []
    for b in em.get("m_Bursts") or []:
        bursts.append(
            {
                "time": float(b.get("time", 0.0)),
                "count": _curve(b.get("countCurve") or {}, 0.0, 0.0, extended=extended),
            }
        )
    emission_cfg: dict[str, Any] = {
        "rateOverTime": _curve(em.get("rateOverTime") or {}, 0.0, 10.0, extended=extended),
        "bursts": bursts,
    }
    ro_raw = em.get("rateOverDistance")
    if isinstance(ro_raw, dict) and em.get("enabled", False):
        ro_cfg = _curve(ro_raw, 0.0, 0.0, extended=extended)
        if not _curve_is_zero(ro_cfg):
            emission_cfg["rateOverDistance"] = ro_cfg
    shape_cfg: dict[str, Any] = {
        "enabled": bool(shape.get("enabled", False)),
        "type": int(shape.get("type", 0) or 0),
        "angle": float(shape.get("angle", 25.0)),
    }
    shape_scale = shape.get("m_Scale") or {}
    shape_type = int(shape.get("type", 0) or 0)
    # Preserve the calibrated golden key order: type-8/shapeBoxFieldsAll box
    # fields precede radius, while other extended shapes append box/offset/rotZ
    # after the radius block.
    if shape_type == 8 or shape_box_fields_all:
        shape_cfg["boxX"] = float(shape_scale.get("x", 1.0))
        shape_cfg["boxY"] = float(shape_scale.get("y", 0.0))
    elif not extended:
        shape_cfg.update(
            shape_box_fields(
                shape,
                extended=False,
                shape_box_fields_all=shape_box_fields_all,
            )
        )
    radius = shape.get("radius") or {}
    arc = shape.get("arc") or {}
    shape_cfg.update(
        {
            "radius": float(radius.get("value", 1.0)),
            "length": float(shape.get("length", 5.0)),
            "radiusThickness": float(shape.get("radiusThickness", 1.0)),
            "arc": float(arc.get("value", 360.0)),
            "arcMode": int(arc.get("mode", 0) or 0),
        }
    )
    if extended:
        shape_cfg.update(
            shape_box_fields(
                shape,
                extended=True,
                shape_box_fields_all=shape_box_fields_all,
            )
        )
    # P2 shape families (BoxShell 15 / BoxEdge 16 / Donut 17 / Rectangle 18):
    # these consume the full 3D ShapeModule scale; emit boxZ (omitted by the
    # legacy schema) plus box thickness / donut radius.  Only emitted for the
    # new families so calibrated configs for older shape types stay identical.
    if shape_type in (15, 16, 17, 18):
        shape_scale_new = shape.get("m_Scale") or {}
        if "boxX" not in shape_cfg:
            shape_cfg["boxX"] = float(shape_scale_new.get("x", 1.0))
        if "boxY" not in shape_cfg:
            shape_cfg["boxY"] = float(shape_scale_new.get("y", 1.0))
        shape_cfg["boxZ"] = float(shape_scale_new.get("z", 1.0))
        if shape_type in (15, 16):
            bt = shape.get("boxThickness") or {}
            shape_cfg["boxThickness"] = [
                float(bt.get("x", 0.0)),
                float(bt.get("y", 0.0)),
                float(bt.get("z", 0.0)),
            ]
        if shape_type == 17:
            shape_cfg["donutRadius"] = float(shape.get("donutRadius", 0.0))
        # New shape families always need the full TRS block even on legacy
        # profiles (e.g. Dreizehn_S4 Donut m_Rotation.z=-80.9).  Existing
        # shape types keep the calibrated legacy omission.
        if "offsetX" not in shape_cfg:
            shape_pos = shape.get("m_Position") or {}
            shape_rot = shape.get("m_Rotation") or {}
            shape_cfg["offsetX"] = round(float(shape_pos.get("x", 0.0)), 6)
            shape_cfg["offsetY"] = round(float(shape_pos.get("y", 0.0)), 6)
            shape_cfg["rotZ"] = round(float(shape_rot.get("z", 0.0)), 6)
    if shape.get("enabled", False):
        rda = float(shape.get("randomDirectionAmount", 0.0) or 0.0)
        if abs(rda) > 1e-9:
            shape_cfg["randomDirectionAmount"] = rda
        sda = float(shape.get("sphericalDirectionAmount", 0.0) or 0.0)
        if abs(sda) > 1e-9:
            shape_cfg["sphericalDirectionAmount"] = sda
        # 2026-12-21 P3: randomPositionAmount / alignToDirection (Unity 2022.3 probe).
        # Emitted only when non-zero/true so calibrated legacy/extended goldens
        # for every other shape stay byte-identical.
        rpa = float(shape.get("randomPositionAmount", 0.0) or 0.0)
        if abs(rpa) > 1e-9:
            shape_cfg["randomPositionAmount"] = rpa
            if "boxZ" not in shape_cfg:
                shape_cfg["boxZ"] = float((shape.get("m_Scale") or {}).get("z", 1.0))
        if bool(shape.get("alignToDirection", False)):
            shape_cfg["alignToDirection"] = True
    noise_enabled = bool(noise_m.get("enabled", False))
    noise_strength_curve = noise_m.get("strength") or {}
    noise_strength = float(noise_strength_curve.get("scalar", 1.0))
    if extended and not noise_enabled and int(noise_strength_curve.get("minMaxState", 0) or 0) != 0:
        noise_strength = 0.0
    quality_raw = noise_m.get("quality", 2)
    try:
        noise_quality = int(quality_raw) if quality_raw is not None else 2
    except (TypeError, ValueError):
        noise_quality = 2
    noise_cfg: dict[str, Any] = {
        "enabled": noise_enabled,
        "strength": noise_strength,
        "frequency": float(noise_m.get("frequency", 0.5)),
        "damping": bool(noise_m.get("damping", True)),
        "quality": noise_quality,
        "positionAmount": float((noise_m.get("positionAmount") or {}).get("scalar", 1.0)),
        "gain": 1.0,
    }
    if extended and noise_enabled:
        for key in ("scrollSpeed", "sizeAmount"):
            c = noise_m.get(key)
            if isinstance(c, dict) and (
                abs(float(c.get("scalar", 0.0) or 0.0)) > 1e-12
                or abs(float(c.get("minScalar", 0.0) or 0.0)) > 1e-12
                or (c.get("maxCurve") or {}).get("m_Curve")
            ):
                noise_cfg[key] = _curve(c, 0.0, 0.0, extended=bool(noise_curve_extended))
    clamp_cfg = {
        "enabled": bool(clamp_m.get("enabled", False)),
        "dampen": float(clamp_m.get("dampen", 0.0)),
        "magnitude": _curve(clamp_m.get("magnitude") or {}, 1.0, 1.0, extended=extended),
        "multiplyDragByParticleSize": bool(clamp_m.get("multiplyDragByParticleSize", True)),
    }
    uv_cfg = {
        "enabled": bool(uv_m.get("enabled", False)),
        "tilesX": int(uv_m.get("tilesX", 1) or 1),
        "tilesY": int(uv_m.get("tilesY", 1) or 1),
        "cycles": float(uv_m.get("cycles", 1.0)),
        "animationType": int(uv_m.get("animationType", 0) or 0),
        "frameOverTime": _curve(uv_m.get("frameOverTime") or {}, 1.0, 0.0, extended=extended),
        "driftX": float(mat.get("drift_x", 0.0)) if use_material_drift else 0.0,
        "driftY": float(mat.get("drift_y", 0.0)) if use_material_drift else 0.0,
        "wrap": (
            "repeat"
            if use_material_drift
            and abs(float(mat.get("drift_x", 0.0))) + abs(float(mat.get("drift_y", 0.0))) > 1e-12
            else "clamp"
        ),
    }
    sm_raw = vel_m.get("speedModifier") or {}
    vel_cfg = {
        "enabled": bool(vel_m.get("enabled", False)),
        "x": _curve(vel_m.get("x") or {}, 0.0, 0.0, extended=extended),
        "y": _curve(vel_m.get("y") or {}, 0.0, 0.0, extended=extended),
        "speedModifier": float((sm_raw or {}).get("scalar", 1.0)),
    }
    if isinstance(sm_raw, dict):
        sm_state = int(sm_raw.get("minMaxState", 0) or 0)
        sm_keys = (sm_raw.get("maxCurve") or {}).get("m_Curve") or []
        sm_min_keys = (sm_raw.get("minCurve") or {}).get("m_Curve") or []
        if sm_state != 0 or sm_keys or sm_min_keys:
            vel_cfg["speedModifierCurve"] = _curve(
                sm_raw, 1.0, 1.0, extended=extended
            )
    unsupported: list[str] = []
    if vel_cfg["enabled"]:
        # z / world space / orbital / radial were decoded nowhere before, although
        # the engine implements them (P2). Only emitted when the module is on and
        # the value is non-default, so calibrated golden configs stay identical.
        if vel_m.get("inWorldSpace"):
            vel_cfg["space"] = 1
        z_c = vel_m.get("z")
        if isinstance(z_c, dict) and (
            abs(float(z_c.get("scalar", 0.0) or 0.0)) > 1e-12
            or abs(float(z_c.get("minScalar", 0.0) or 0.0)) > 1e-12
        ):
            z_cfg = _curve(z_c, 0.0, 0.0, extended=extended)
            # S8 trail01 carries a two-curve z whose keys are all 0: nothing moves in z
            if not _curve_is_zero(z_cfg):
                vel_cfg["z"] = z_cfg
        for src_key, dst_key in (
            ("orbitalX", "orbitalX"),
            ("orbitalY", "orbitalY"),
            ("orbitalZ", "orbitalZ"),
            ("radial", "radial"),
        ):
            c = vel_m.get(src_key)
            if isinstance(c, dict) and (
                abs(float(c.get("scalar", 0.0) or 0.0)) > 1e-12
                or abs(float(c.get("minScalar", 0.0) or 0.0)) > 1e-12
                or (c.get("maxCurve") or {}).get("m_Curve")
            ):
                o_cfg = _curve(c, 0.0, 0.0, extended=extended)
                if not _curve_is_zero(o_cfg):
                    vel_cfg[dst_key] = o_cfg
        for src_key, dst_key in (
            ("orbitalOffsetX", "orbitalOffsetX"),
            ("orbitalOffsetY", "orbitalOffsetY"),
            ("orbitalOffsetZ", "orbitalOffsetZ"),
        ):
            v = (vel_m.get(src_key) or {}).get("scalar", 0.0) if isinstance(vel_m.get(src_key), dict) else 0.0
            if abs(float(v or 0.0)) > 1e-12:
                vel_cfg[dst_key] = float(v)
    extras: dict[str, Any] = {}
    force_m = ps.get("ForceModule") or {}
    if force_m.get("enabled"):
        f_cfg: dict[str, Any] = {
            "enabled": True,
            "x": _curve(force_m.get("x") or {}, 0.0, 0.0, extended=extended),
            "y": _curve(force_m.get("y") or {}, 0.0, 0.0, extended=extended),
            "space": 1 if force_m.get("inWorldSpace") else 0,
        }
        if force_m.get("randomizePerFrame"):
            f_cfg["randomized"] = True
        extras["force"] = f_cfg
    cbs = ps.get("ColorBySpeedModule") or {}
    if cbs.get("enabled"):
        g = cbs.get("color") or {}
        mode = int(g.get("minMaxState", 0) or 0)
        rng = cbs.get("range") or {}
        grad = _start_color_gradient(g, mode)
        entry: dict[str, Any] = {
            "enabled": True,
            "range": [float(rng.get("x", 0.0)), float(rng.get("y", 1.0))],
        }
        if mode:
            entry["mode"] = mode
        entry["colorKeys"] = grad["colorKeys"]
        entry["alphaKeys"] = grad["alphaKeys"]
        if "minColorKeys" in grad:
            entry["minColorKeys"] = grad["minColorKeys"]
        if "minAlphaKeys" in grad:
            entry["minAlphaKeys"] = grad["minAlphaKeys"]
        extras["colorBySpeed"] = entry
    for src_key, dst_key in (("SizeBySpeedModule", "sizeBySpeed"), ("RotationBySpeedModule", "rotationBySpeed")):
        mod = ps.get(src_key) or {}
        if not mod.get("enabled"):
            continue
        rng = mod.get("range") or {}
        e: dict[str, Any] = {
            "enabled": True,
            "curve": _curve(mod.get("curve") or {}, 1.0, 1.0, extended=extended),
            "range": [float(rng.get("x", 0.0)), float(rng.get("y", 1.0))],
        }
        if mod.get("separateAxes"):
            e["separateAxes"] = True
            for axis in ("y", "z"):
                e[axis] = _curve(mod.get(axis) or {}, 1.0, 1.0, extended=extended)
        extras[dst_key] = e
    move_with_transform = int(ps.get("moveWithTransform", 0) or 0)
    if move_with_transform not in (0, 1):
        # Unity 2 = Custom (moveWithCustomTransform PPtr); not observed in the
        # shipped prefabs and not representable by the config contract.
        unsupported.append(
            f"moveWithTransform={move_with_transform} (Custom simulation space)"
        )
    ring_buffer_mode = int(ps.get("ringBufferMode", 0) or 0)
    shape_type_i = int(shape.get("type", 0) or 0)
    if shape.get("enabled") and shape_type_i not in SUPPORTED_SHAPE_TYPES:
        unsupported.append(f"shape type {_SHAPE_NAMES.get(shape_type_i, shape_type_i)} (falls back to the cone sampler)")
    if noise_enabled:
        for src_key, dst_key in (("scrollSpeed", "scrollSpeed"), ("rotationAmount", "rotationAmount"), ("sizeAmount", "sizeAmount")):
            if src_key in noise_cfg:
                continue
            c = noise_m.get(src_key)
            if isinstance(c, dict) and (
                abs(float(c.get("scalar", 0.0) or 0.0)) > 1e-12
                or abs(float(c.get("minScalar", 0.0) or 0.0)) > 1e-12
                or (c.get("maxCurve") or {}).get("m_Curve")
            ):
                noise_cfg[dst_key] = _curve(c, 0.0, 0.0, extended=bool(noise_curve_extended))
        octaves = int(noise_m.get("octaves", 1) or 1)
        if octaves != 1:
            noise_cfg["octaves"] = octaves
            if abs(float(noise_m.get("octaveMultiplier", 0.5)) - 0.5) > 1e-9:
                noise_cfg["octaveMultiplier"] = float(noise_m.get("octaveMultiplier", 0.5))
            if abs(float(noise_m.get("octaveScale", 2.0)) - 2.0) > 1e-9:
                noise_cfg["octaveScale"] = float(noise_m.get("octaveScale", 2.0))
        if noise_m.get("separateAxes"):
            noise_cfg["separateAxes"] = True
        # 2026-12-21 P3: NoiseModule.remapEnabled + remap/remapY/remapZ curves.
        # Prefab NoiseModule always carries a default `remap` curve (-1..1), even
        # when remapEnabled is false; only emit when enabled so calibrated
        # legacy/extended goldens (all 0 remapEnabled) are unchanged.
        if bool(noise_m.get("remapEnabled", False)):
            noise_cfg["remapEnabled"] = True
            for src_key in ("remap", "remapY", "remapZ"):
                c = noise_m.get(src_key)
                if isinstance(c, dict):
                    noise_cfg[src_key] = _curve(
                        c, 1.0, 0.0, extended=bool(noise_curve_extended)
                    )
    if uv_cfg["enabled"]:
        # Raw Unity UVModule has separate `mode` (Grid=0 / Sprites=1) and
        # `timeMode` (Lifetime=0 / Speed=1 / FPS=2).  The old decoder read
        # `mode` as timeMode; fix it to the serialized timeMode field.
        uv_time_mode = int(uv_m.get("timeMode", 0) or 0)
        if uv_time_mode:
            uv_cfg["timeMode"] = uv_time_mode
            if uv_time_mode == 2:
                fps = float(uv_m.get("fps", 30.0) or 30.0)
                if abs(fps - 30.0) > 1e-9:
                    uv_cfg["fps"] = fps
        sr = uv_m.get("speedRange") or {}
        sr0, sr1 = float(sr.get("x", 0.0) or 0.0), float(sr.get("y", 1.0) if sr.get("y") is not None else 1.0)
        if abs(sr0) > 1e-12 or abs(sr1 - 1.0) > 1e-12:
            uv_cfg["speedRange"] = [sr0, sr1]
        sf = uv_m.get("startFrame")
        if isinstance(sf, dict) and (
            abs(float(sf.get("scalar", 0.0) or 0.0)) > 1e-12
            or abs(float(sf.get("minScalar", 0.0) or 0.0)) > 1e-12
            or (sf.get("maxCurve") or {}).get("m_Curve")
        ):
            uv_cfg["startFrame"] = _curve(sf, 0.0, 0.0, extended=extended)
        if int(uv_m.get("animationType", 0) or 0) == 1:
            # Single Row: rowMode=0 Custom uses rowIndex (previously only
            # emitted for rowMode=2, breaking Benten_S3 shui(3)); Random(1)
            # draws per particle in the runtime; MeshIndex(2) is row 0.
            rm = int(uv_m.get("rowMode", 0) or 0)
            if rm:
                uv_cfg["rowMode"] = rm
            ri = int(uv_m.get("rowIndex", 0) or 0)
            if ri and rm == 0:
                uv_cfg["rowIndex"] = ri
    render_mode = int(psr.get("m_RenderMode", 0) or 0)
    renderer = describe_particle_renderer(psr, renderer_style)
    if renderer_style != "alignment_only" and render_mode == 4:
        mesh = _parse_mesh(store, source_bundle, source_env, raw.get("mesh"), candidates)
        if mesh is not None:
            renderer["mesh"] = mesh

    # Node orientation. The engine field is the node's **world** quaternion
    # (Unity `Transform.rotation`): shape sampling and local-space velocities use
    # the full hierarchy rotation, so a tilted parent container must be included.
    # A pure Z rotation carries no x/y component -> `nodeRotZ` (world Z angle) is
    # enough for in-plane shapes and `nodeQuat` is omitted (keeps calibrated
    # golden configs unchanged).
    #
    # ⚠️ Cone / ConeVolume 的发射轴是本地 +Z：对单位/纯 Z 旋转节点，本地 +Z 在
    # 屏幕平面上没有分量，Unity 投影后得到的是 XY 平面内 360° 径向的锥（Cone
    # angle=90 时尤其明显）。如果省略 nodeQuat 走旧 2D 回退，引擎会把 `emitDir`
    # 当作屏幕轴并把方位角压成 ±90° 两侧的一条线（Colcher_S2 动作蝴蝶横向飞）。
    # 因此对这类 3D 轴向形状，纯 Z / 单位四元数也必须输出 nodeQuat。
    lq = tuple(float(v) for v in (raw.get("lq") or (0.0, 0.0, 0.0, 1.0)))
    wq_raw = raw.get("wq") if node_rotation != "local" else None
    wq = tuple(float(v) for v in wq_raw) if isinstance(wq_raw, (list, tuple)) and len(wq_raw) == 4 else lq
    world_zdeg = z_deg_of(wq)
    has_xy_rot = abs(wq[0]) + abs(wq[1]) > 1e-4
    cone_axis_3d = bool(shape.get("enabled", False)) and shape_type in (4, 7, 8, 9)
    node_quat = None
    if has_xy_rot:
        node_quat = [round(wq[0], 9), round(wq[1], 9), round(wq[2], 9), round(wq[3], 9)]
    # `emitDir` is the screen-XY projection of the node's local +Z (Unity's
    # default emission axis). Project through the full quaternion: an
    # arbitrary 3D-tilted node (e.g. Lilyiro_S5 `hudie`) can point its local
    # +Z in a completely different screen direction than the legacy Euler-Z
    # approximation (`z_deg_of`) gives. Keep the old formula as the fallback
    # when the projection is degenerate (pure-Z rotations lie in depth and
    # must keep the golden byte-identical `[0, 1]` / legacy emit axis).
    z_axis = qrot(wq, (0.0, 0.0, 1.0))
    z_xy_len = math.hypot(z_axis[0], z_axis[1])
    if has_xy_rot and z_xy_len > 1e-6:
        emit_dir = [
            round(z_axis[0] / z_xy_len, 6),
            round(z_axis[1] / z_xy_len, 6),
        ]
    elif has_xy_rot:
        rad = math.radians(world_zdeg)
        emit_dir = [round(-math.sin(rad), 6), round(math.cos(rad), 6)]
    else:
        emit_dir = [0.0, 1.0]
        if node_rotation != "local" and cone_axis_3d:
            node_quat = [round(wq[0], 9), round(wq[1], 9), round(wq[2], 9), round(wq[3], 9)]
    node_rot_z = round(world_zdeg, 6)

    model: dict[str, Any] = {
        "type": "particle",
        "name": str(raw.get("node_name", "")),
        "textureFileName": str(main_tex["name"]) + ".png",
        "maskFileName": (str(mask_tex["name"]) + ".png") if mask_tex else None,
        "blend": "add" if mat.get("additive") else "normal",
        "alphe": float(mat.get("alphe", 1.0)),
        "startColor": start_color_list,
        "localScale": local_scale,
        "sizeScale": 1.0,
        "startDelay": start_delay_val,
        "nodeRotZ": node_rot_z,
        "emitDir": emit_dir,
        "cycleSec": float(ps.get("lengthInSec", 1.0)),
        "maxNumParticles": int(init.get("maxNumParticles", 50) or 50),
        "prewarm": bool(ps.get("prewarm", False)),
        "startLifetime": _curve(init.get("startLifetime") or {}, 1.0, 1.0, extended=extended),
        "startSpeed": _curve(init.get("startSpeed") or {}, 0.0, 0.0, extended=extended),
        "startSize": _curve(init.get("startSize") or {}, 1.0, 1.0, extended=extended),
        "startSizeY": _curve(init.get("startSizeY") or {}, 1.0, 1.0, extended=extended),
        "startSizeZ": _curve(init.get("startSizeZ") or {}, 1.0, 1.0, extended=extended),
        "size3D": bool(init.get("size3D", False)),
        "startRotation": _curve(init.get("startRotation") or {}, 0.0, 0.0, extended=extended),
        "rotationEnabled": bool(rot_m.get("enabled", False)),
        "rotationCurve": _curve(rot_m.get("curve") or {}, 0.0, 0.0, extended=extended),
        "velocity": vel_cfg,
        "sizeModule": _size_module_cfg(size_m, extended),
        "colorModule": _color_module_cfg(
            col_m,
            extended,
            respect_disabled=respect_color_module_enabled,
        ),
        "uv": uv_cfg,
        "customData": _custom_data_cfg(cd_m, mat, extended),
        "emission": emission_cfg,
        "shape": shape_cfg,
        "clamp": clamp_cfg,
        "noise": noise_cfg,
        "scale": 1,
        "groupRotation": None,
        "renderer": renderer,
    }
    # P1 optional fields: only emitted when present / non-default so older
    # configs without these Unity features stay byte-identical.
    model.update(_rotation_separate_axes_fields(rot_m, extended))
    model.update(_start_rotation_3d_fields(init, extended))
    if ring_buffer_mode != 0:
        model["ringBufferMode"] = ring_buffer_mode
        loop_range = ps.get("ringBufferLoopRange")
        if isinstance(loop_range, dict):
            model["ringBufferLoopRange"] = [
                float(loop_range.get("x", 0.0)),
                float(loop_range.get("y", 1.0)),
            ]
    culling_mode = int(ps.get("cullingMode", 0) or 0)
    if culling_mode != 0:
        model["cullingMode"] = culling_mode
    if move_with_transform == 1:
        model["simulationSpace"] = "world"
    model.update(_texture_st_fields(main_tex, "texture"))
    model.update(_texture_st_fields(mask_tex, "mask"))
    raodong_cfg = _raodong_fields(mat)
    if raodong_cfg is not None:
        model["raodong"] = raodong_cfg
    if start_color_gradient is not None:
        model["startColorGradient"] = start_color_gradient
    if extended or abs(gravity_modifier) > 1e-9:
        # Unity gravityModifier: zero is the engine default, so legacy configs
        # only gain the field when the system really has gravity.
        model["gravityModifier"] = gravity_modifier
    if gravity_curve is not None:
        model["gravityModifierCurve"] = gravity_curve
    if start_delay_curve is not None:
        model["startDelayCurve"] = start_delay_curve
    trail_cfg = _trail_config(ps, model.get("startLifetime"))
    trail_meta_info: dict[str, Any] = {}
    trail_meta_texs: dict[str, Any] = {}
    if trail_cfg is not None and len(mats) > 1:
        tm0 = mats[1]
        tkey = f"{source_bundle}:{tm0.get('fid')}:{tm0.get('pid')}:{int(bool(material_tint))}"
        if material_cache is not None and tkey in material_cache:
            trail_mat = material_cache[tkey]
        else:
            trail_mat = describe_material(
                store,
                source_bundle,
                source_env,
                {"m_FileID": tm0.get("fid", 0), "m_PathID": tm0.get("pid", 0)},
                candidates,
                material_tint=material_tint,
            )
            if material_cache is not None:
                material_cache[tkey] = trail_mat
        if trail_mat is not None and trail_mat.get("main_tex"):
            tfields, trail_meta_texs, trail_meta_info = _trail_material_fields(
                trail_mat, uv_drift_from_material
            )
            if tfields:
                trail_cfg.update(tfields)
            else:
                trail_meta_texs = {}
        else:
            _warn(
                warnings,
                f"particle {node_label}: trail material has no resolvable colour texture; "
                "trail keeps using the main material",
            )
    if trail_cfg is not None or extended or emit_trail_field:
        # TrailModule on ⇒ emit for every schema (the engine renders ribbons from
        # this block alone); previously legacy skins dropped trails silently.
        # Extended/golden skins keep emitting the key even when it is null.
        model["trail"] = trail_cfg
    if is_action_effect:
        model["autoplay"] = False
        model["looping"] = False
        if ps.get("looping", False):
            _warn(
                warnings,
                f"action particle {node_label}: prefab loops; emitted as one-shot "
                f"(the engine has no auto-stop for looping action FX)",
            )
    if node_quat is not None:
        model["nodeQuat"] = node_quat
    if render_mode == 4:
        model["clipToDesignFrame"] = True
    if mat.get("tint_note"):
        _warn(warnings, f"particle {node_label}: {mat['tint_note']}")
    if mat.get("tint"):
        model["tint"] = list(mat["tint"])
    for key in ("force", "colorBySpeed", "sizeBySpeed", "rotationBySpeed"):
        if key in extras:
            model[key] = extras[key]
    for item in unsupported:
        _warn(warnings, f"particle {node_label}: {item}")
    sub_m = ps.get("SubModule") or {}
    sub_bindings, sub_targets = _sub_emitter_config(
        store, source_bundle, source_env, sub_m, candidates, warnings, node_label
    )
    if sub_bindings:
        model["subEmitters"] = sub_bindings
    # source metadata (stripped from config.json by projector)
    meta = {
        "unit_texture_file": str(main_tex["name"]) + ".png",
        "main_texture": main_tex,
        "mask_texture": mask_tex,
        "raodong_texture": (mat.get("raodong") or {}).get("texture")
        if isinstance(mat.get("raodong"), dict)
        else None,
        "source_bundle": source_bundle,
        "material_name": mat.get("name"),
        "material_bundle": mat.get("bundle"),
        "material_pid": mat.get("pid"),
        "shader_name": (mat.get("shader") or {}).get("name"),
        "material_color_key": mat.get("color_key"),
        "material_color": mat.get("color_value"),
        "render_mode": render_mode,
        "scaling_mode": scaling_mode,
        "order": raw.get("order", 0),
        "dfs": raw.get("dfs", 0),
        "ui_x": raw.get("ui_x", 0.0),
        "ui_y": raw.get("ui_y", 0.0),
        "local_zdeg": raw.get("local_zdeg", 0.0),
        "world_zdeg": world_zdeg,
        "path": raw.get("path", ""),
        "unsupported": unsupported,
    }
    meta.update(trail_meta_texs)
    meta.update(trail_meta_info)
    if raw.get("ps_pid") is not None:
        meta["ps_pid"] = raw.get("ps_pid")
    if sub_targets:
        meta["sub_emitter_targets"] = sub_targets
    return {"model": model, "meta": meta}


def animation_rotation_map(
    store: BundleStore,
    anim_raw: dict[str, Any],
    candidates: list[str],
) -> dict[str, float]:
    source_bundle = anim_raw.get("source_bundle", "03_prefabs/art_prefabs.ab")
    env = store.get(source_bundle)
    info = _clip_rotation_deg_per_sec(store, source_bundle, env, anim_raw.get("clip"), candidates)
    return dict((info or {}).get("rotationDegPerSec") or {})
