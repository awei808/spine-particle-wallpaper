"""Unity ParticleSystem typetree -> WE ``ParticleMeshConfig`` normaliser."""

from __future__ import annotations

import math
import struct
from typing import Any

from .asset_refs import read_typetree, resolve_pptr
from .bundle_store import BundleStore
from .material import describe_material
from .prefab_walk import qrot


def _curve(
    c: dict[str, Any] | None,
    default_a: float = 0.0,
    default_b: float = 0.0,
    *,
    extended: bool = False,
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
    if not isinstance(c, dict):
        return float(default)
    mode = int(c.get("minMaxState", 0) or 0)
    a = float(c.get("scalar", default))
    b = float(c.get("minScalar", default))
    if mode == 3:
        return (a + b) / 2.0
    if mode in (1, 2):
        keys = (c.get("maxCurve") or {}).get("m_Curve") or []
        if keys:
            return float(keys[0].get("value", a))
    return a


def _trail_config(tt: dict[str, Any]) -> dict[str, Any] | None:
    tr = tt.get("TrailModule") or {}
    if not tr.get("enabled", False):
        return None
    return {
        "enabled": True,
        "lifetime": float((tr.get("lifetime") or {}).get("scalar", 0.5)),
        "minVertexDistance": float(tr.get("minVertexDistance", 0.2)),
        "width": _curve(tr.get("widthOverTrail") or {}, 1.0, 1.0, extended=False),
        "textureMode": int(tr.get("textureMode", 0) or 0),
        "colorOverTrailAlpha": _alpha_keys(tr.get("colorOverTrail") or {}, prepend_hold=True),
        "colorOverLifetimeAlpha": _alpha_keys(tr.get("colorOverLifetime") or {}, prepend_hold=True),
        "maxPoints": 64,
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
    if extended and int(grad.get("minMaxState", 0) or 0) == 3:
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
    """
    scaling_mode = int(ps.get("scalingMode", raw.get("scaling_mode", 0)) or 0)
    if scaling_mode == 1:
        own_scale = raw.get("local_scale")
        if isinstance(own_scale, (list, tuple)) and own_scale:
            own = float(own_scale[0])
        elif isinstance(own_scale, (int, float)):
            own = float(own_scale)
        else:
            own = 1.0
        return own * float(ui_canvas_inverse_scale)
    return float(raw.get("wsx", 1.0))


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
) -> dict[str, Any] | None:
    """Normalise one raw particle node; returns ``None`` when it is not drawable."""
    if noise_curve_extended is None:
        noise_curve_extended = extended
    if uv_drift_from_material is None:
        uv_drift_from_material = not extended
    ps = raw.get("ps") or {}
    psr = raw.get("psr") or {}
    if not ps.get("EmissionModule", {}).get("enabled", False):
        return None
    source_bundle = raw.get("source_bundle", "03_prefabs/art_prefabs.ab")
    source_env = store.get(source_bundle)
    mats = raw.get("materials") or []
    if not mats:
        return None
    m0 = mats[0]
    cache_key = f"{source_bundle}:{m0.get('fid')}:{m0.get('pid')}"
    if material_cache is not None and cache_key in material_cache:
        mat = material_cache[cache_key]
    else:
        mat = describe_material(
            store,
            source_bundle,
            source_env,
            {"m_FileID": m0.get("fid", 0), "m_PathID": m0.get("pid", 0)},
            candidates,
        )
        if material_cache is not None:
            material_cache[cache_key] = mat
    if mat is None or not mat.get("main_tex"):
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
    gravity_modifier = _scalar_curve_value(init.get("gravityModifier") or {}, 0.0)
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
    noise_enabled = bool(noise_m.get("enabled", False))
    noise_strength_curve = noise_m.get("strength") or {}
    noise_strength = float(noise_strength_curve.get("scalar", 1.0))
    if extended and not noise_enabled and int(noise_strength_curve.get("minMaxState", 0) or 0) != 0:
        noise_strength = 0.0
    noise_cfg: dict[str, Any] = {
        "enabled": noise_enabled,
        "strength": noise_strength,
        "frequency": float(noise_m.get("frequency", 0.5)),
        "damping": bool(noise_m.get("damping", True)),
        "quality": int(noise_m.get("quality", 2) or 2),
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
    vel_cfg = {
        "enabled": bool(vel_m.get("enabled", False)),
        "x": _curve(vel_m.get("x") or {}, 0.0, 0.0, extended=extended),
        "y": _curve(vel_m.get("y") or {}, 0.0, 0.0, extended=extended),
        "speedModifier": float((vel_m.get("speedModifier") or {}).get("scalar", 1.0)),
    }
    render_mode = int(psr.get("m_RenderMode", 0) or 0)
    renderer = describe_particle_renderer(psr, renderer_style)
    if renderer_style != "alignment_only" and render_mode == 4:
        mesh = _parse_mesh(store, source_bundle, source_env, raw.get("mesh"), candidates)
        if mesh is not None:
            renderer["mesh"] = mesh

    lq = tuple(float(v) for v in (raw.get("lq") or (0.0, 0.0, 0.0, 1.0)))
    node_quat = None
    if abs(lq[0]) + abs(lq[1]) > 1e-4:
        node_quat = [round(lq[0], 9), round(lq[1], 9), round(lq[2], 9), round(lq[3], 9)]
    if node_quat is not None:
        rad = math.radians(float(raw.get("local_zdeg", 0.0)))
        emit_dir = [round(-math.sin(rad), 6), round(math.cos(rad), 6)]
    else:
        emit_dir = [0.0, 1.0]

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
        "startDelay": float((ps.get("startDelay") or {}).get("scalar", 0.0)),
        "nodeRotZ": round(float(raw.get("local_zdeg", 0.0)), 6),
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
        "sizeModule": {
            "enabled": bool(size_m.get("enabled", False)),
            "curve": _curve(size_m.get("curve") or {}, 1.0, 1.0, extended=extended),
        },
        "colorModule": _color_module_cfg(
            col_m,
            extended,
            respect_disabled=respect_color_module_enabled,
        ),
        "uv": uv_cfg,
        "customData": {
            "enabled": bool(cd_m.get("enabled", False)),
            "offon": float(mat.get("offon", 0.0)),
            "curve": _curve(cd_m.get("vector0_0") or {}, 0.0, 0.0, extended=extended),
        },
        "emission": {
            "rateOverTime": _curve(em.get("rateOverTime") or {}, 0.0, 10.0, extended=extended),
            "bursts": bursts,
        },
        "shape": shape_cfg,
        "clamp": clamp_cfg,
        "noise": noise_cfg,
        "scale": 1,
        "groupRotation": None,
        "renderer": renderer,
    }
    if start_color_gradient is not None:
        model["startColorGradient"] = start_color_gradient
    if extended:
        model["gravityModifier"] = gravity_modifier
    if extended or emit_trail_field:
        model["trail"] = _trail_config(ps)
    if is_action_effect:
        model["autoplay"] = False
        model["looping"] = False
    if node_quat is not None:
        model["nodeQuat"] = node_quat
    if render_mode == 4:
        model["clipToDesignFrame"] = True
    # source metadata (stripped from config.json by projector)
    meta = {
        "unit_texture_file": str(main_tex["name"]) + ".png",
        "main_texture": main_tex,
        "mask_texture": mask_tex,
        "source_bundle": source_bundle,
        "material_name": mat.get("name"),
        "render_mode": render_mode,
        "scaling_mode": scaling_mode,
        "order": raw.get("order", 0),
        "dfs": raw.get("dfs", 0),
        "ui_x": raw.get("ui_x", 0.0),
        "ui_y": raw.get("ui_y", 0.0),
        "local_zdeg": raw.get("local_zdeg", 0.0),
        "path": raw.get("path", ""),
    }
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
