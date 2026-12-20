"""Unity Material / Shader / Texture parameter extraction for particles.

Only properties the material's **shader actually declares** are honoured
(``m_ParsedForm.m_PropInfo.m_Props``).  A material's ``m_SavedProperties`` keeps
every property that was on the sheet when it was last saved, including values
for properties a newer shader version renamed or dropped — Unity silently
ignores those, so applying them makes the wallpaper differ from the game:

* ``_Alphe`` / ``_offon`` on ``Legacy Shaders/Particles/*`` materials are
  leftovers (those shaders do not declare them) — multiplying by ``_Alphe``
  made such particles up to 1.8x too bright;
* ``_TintColor`` is what the Unity particle shaders really use and it was
  never read before, so particles whose material tint is not the Unity default
  rendered with the wrong brightness/opacity.

The colour semantics below were **read from the game's own compiled shaders**
(the GLES programs of every particle shader in ``15_shader_base.ab`` and the
shader copies embedded in the effect bundles, decompiled 2026-12-19), not from
documentation: Unity's Legacy particle shaders evaluate
``(2 * vertexColor) * _TintColor * tex`` for BOTH ``Additive`` and
``Alpha Blended`` (so the ``(0.5, 0.5, 0.5, 0.5)`` default is neutral), and the
in-house ``FX_qqc/*`` shaders multiply by ``_Color`` / ``_color`` with a factor
of 1 — except ``FX_qqc/Particle_Add`` which doubles it.
"""

from __future__ import annotations

from typing import Any

from .asset_refs import pptr_info, read_typetree, resolve_pptr
from .bundle_store import BundleStore

MAIN_TEX_KEYS = (
    "_MainTex",
    "_Texture",
    "_Dffuse",
    "_Main_tex",
    "_Diffuse",
    "_Main_Tex",
    "_BaseTex",
    "_Tex",
)
MASK_TEX_KEYS = ("_Mask", "_mask", "_MaskTex", "_mask_1", "_SoftMask")
# Slots that are never the particle colour texture (distortion / dissolve /
# noise data sampled by custom shaders).
_NON_COLOR_TEX_MARKERS = ("mask", "noise", "raodong", "rongjie", "distort", "niuqu")
TINT_COLOR_KEYS = ("_TintColor",)
PLAIN_COLOR_KEYS = ("_Color", "_Main_color", "_MainColor", "_Main_Color", "_color")
INTENSITY_KEYS = ("_qiangdu", "_Intensity", "_Brightness")
# Screen-space distortion effects sample a grab pass, which this engine cannot
# reproduce (the reference tool GPU-records them instead).  Decided from the
# compiled programs: every shader that reads `_GrabTexture` is listed here and
# nothing else is — `FX_qqc/distort_additive` only wobbles its *own* texture UVs
# with a noise texture, so it stays drawable.
GRAB_PASS_MARKERS = ("niuqu", "fakerefraction", "suiboli", "pingmusuduxian", "spacedistort", "warp")
GRAB_PASS_SHADERS = frozenset({"FX_qqc/Distort", "FX_qqc/Distort2", "FX_qqc/Distort3"})

# Property names whose saved value is only meaningful when the shader declares them.
DECLARED_ONLY_FLOATS = ("_Alphe", "_offon")

# Colour semantics per shader, verified against the compiled fragment programs
# (GLES programs decompiled from the bundles) and the material census of all
# 110 skins (593 materials).  ``color`` is the property the shader multiplies
# by, ``rgb`` / ``a`` the factor applied to it (``a`` = 0 means the shader
# outputs alpha 1 regardless of the property), ``intensity`` = whether the
# ``INTENSITY_KEYS`` float scales rgb in that shader, ``alpha_float`` = a float
# that scales alpha the way `_Alphe` does on the UVliudong family.  ``None`` =
# the shader has no colour property at all.
_TINT2 = {"color": "_TintColor", "rgb": 2.0, "a": 2.0, "intensity": False}
SHADER_COLOR_SEMANTICS: dict[str, dict[str, Any] | None] = {
    # Unity Legacy particle shaders + in-house copies: (2 * vcol) * _TintColor * tex
    "Legacy Shaders/Particles/Additive": _TINT2,
    "Legacy Shaders/Particles/Additive EX": _TINT2,
    "Legacy Shaders/Particles/Alpha Blended": _TINT2,
    "Particles/Alpha Blended": _TINT2,
    "Particles/Additive (Mask)": _TINT2,
    "FX_qqc/Additive Mask": _TINT2,
    "FX_qqc/FX_AlphaBlendMask": _TINT2,
    "FX_qqc/distort_additive": _TINT2,
    "FX_qqc/Imported/Xffect/mask/additive": _TINT2,
    "Particles/Additive ScaleEx": _TINT2,
    # rgb doubled, alpha = tex.a * vcol.a * _TintColor.a
    "FX_qqc/FX_AniScaleUV_SF": {"color": "_TintColor", "rgb": 2.0, "a": 1.0, "intensity": False},
    "FX_qqc/FX_dissolution_add": {"color": "_TintColor", "rgb": 1.0, "a": 1.0, "intensity": False},
    "FX_qqc/FX_dissolution_blend": {"color": "_TintColor", "rgb": 1.0, "a": 1.0, "intensity": False},
    # 2 * tex.a * tex.rgb * _Color.rgb * vcol, alpha forced to 1
    "FX_qqc/Particle_Add": {"color": "_Color", "rgb": 2.0, "a": 0.0, "intensity": False},
    # tex * _Color (UV scroll family; `_Alphe` is its own multiplier)
    "FX_qqc/UVliudong": {"color": "_Color", "rgb": 1.0, "a": 1.0, "intensity": False},
    "FX_qqc/UVliudong_Blended": {"color": "_Color", "rgb": 1.0, "a": 1.0, "intensity": False},
    "FX_qqc/UVliudong_Blended02": {"color": "_Color", "rgb": 1.0, "a": 1.0, "intensity": False},
    # tex * _color ... * _qiangdu (own-UV wobble families)
    "FX_qqc/raodong_alphablended": {"color": "_color", "rgb": 1.0, "a": 1.0, "intensity": True},
    "FX_qqc/raodong_add": {"color": "_color", "rgb": 1.0, "a": 1.0, "intensity": True},
    "Sprites/raodong_add": {"color": "_color", "rgb": 1.0, "a": 1.0, "intensity": True},
    # dissolve: rgb = tex.rgb * _Main_color.rgb, alpha = tex.a * _Alpha
    "FX_qqc/FX_rongjie_ruanbian": {
        "color": "_Main_color", "rgb": 1.0, "a": 1.0, "intensity": False, "alpha_float": "_Alpha",
    },
    "FX_qqc/FX_rongjie_ruanbian_add": {
        "color": "_Main_color", "rgb": 1.0, "a": 1.0, "intensity": False, "alpha_float": "_Alpha",
    },
    # no colour property at all
    "Mobile/Particles/Additive": None,
    "Mobile/Particles/Alpha Blended": None,
    "Legacy Shaders/Particles/Alpha Blended Ex": None,
}


def _float_map(tt: dict[str, Any]) -> dict[str, float]:
    sp = tt.get("m_SavedProperties") or {}
    out: dict[str, float] = {}
    for item in sp.get("m_Floats") or []:
        if isinstance(item, (list, tuple)) and len(item) >= 2:
            k, v = item[0], item[1]
        elif isinstance(item, dict):
            k, v = item.get("first"), item.get("second")
        else:
            continue
        try:
            if k is not None:
                out[str(k)] = float(v)
        except Exception:
            continue
    return out


def _color_map(tt: dict[str, Any]) -> dict[str, dict[str, float]]:
    sp = tt.get("m_SavedProperties") or {}
    out: dict[str, dict[str, float]] = {}
    for item in sp.get("m_Colors") or []:
        if isinstance(item, (list, tuple)) and len(item) >= 2:
            k, v = item[0], item[1]
        elif isinstance(item, dict):
            k, v = item.get("first"), item.get("second")
        else:
            continue
        if isinstance(v, dict):
            out[str(k)] = {
                "r": float(v.get("r", 1.0)),
                "g": float(v.get("g", 1.0)),
                "b": float(v.get("b", 1.0)),
                "a": float(v.get("a", 1.0)),
            }
    return out


def _texenv_map(tt: dict[str, Any]) -> dict[str, dict[str, Any]]:
    sp = tt.get("m_SavedProperties") or {}
    out: dict[str, dict[str, Any]] = {}
    for item in sp.get("m_TexEnvs") or []:
        if isinstance(item, (list, tuple)) and len(item) >= 2:
            k, v = item[0], item[1]
        elif isinstance(item, dict):
            k, v = item.get("first"), item.get("second")
        else:
            continue
        if isinstance(v, dict):
            out[str(k)] = v
    return out


def _describe_texture(
    store: BundleStore,
    material_bundle_rel: str,
    material_env: Any,
    pptr: dict[str, Any] | None,
    candidates: list[str],
) -> dict[str, Any] | None:
    if not pptr or not int(pptr.get("m_PathID", 0) or 0):
        return None
    obj, rel, env = resolve_pptr(store, material_bundle_rel, material_env, pptr, candidates)
    if obj is None or env is None:
        return None
    if obj.type.name != "Texture2D":
        return None
    tt = read_typetree(obj)
    settings = tt.get("m_TextureSettings") or {}
    wrap_u = int(settings.get("m_WrapU", settings.get("m_WrapMode", 1)) or 0)
    name = str(tt.get("m_Name") or obj.peek_name() or f"tex_{obj.path_id}")
    return {
        "name": name,
        "bundle": rel,
        "pid": int(obj.path_id),
        "wrap": "repeat" if wrap_u == 0 else "clamp",
    }


def _shader_default_color(props: list[dict[str, Any]], name: str) -> list[float] | None:
    """Default colour of a declared shader property (``m_DefValue``), if any."""
    for prop in props:
        if not isinstance(prop, dict) or str(prop.get("m_Name") or "") != name:
            continue
        vals = prop.get("m_DefValue")
        if isinstance(vals, (list, tuple)) and len(vals) >= 4:
            try:
                return [float(vals[0]), float(vals[1]), float(vals[2]), float(vals[3])]
            except (TypeError, ValueError):
                return None
    return None


def _describe_shader(
    store: BundleStore,
    material_bundle_rel: str,
    material_env: Any,
    shader_pptr: dict[str, Any] | None,
    candidates: list[str],
) -> dict[str, Any]:
    obj, rel, env = resolve_pptr(store, material_bundle_rel, material_env, shader_pptr, candidates)
    if obj is None or env is None:
        # Fail open: if the shader cannot be resolved we cannot prove which saved
        # properties are stale, so preserve the legacy behaviour (honour every value).
        return {
            "name": "",
            "additive": False,
            "declares_uv_t": True,
            "props": None,
            "distortion": False,
            "properties": None,
        }
    tt = read_typetree(obj)
    pf = tt.get("m_ParsedForm") or {}
    name = str(pf.get("m_Name") or obj.peek_name() or "")
    dest_blend = None
    src_blend = None
    for ss in pf.get("m_SubShaders") or []:
        for pss in ss.get("m_Passes") or []:
            st = pss.get("m_State") or {}
            rt0 = st.get("rtBlend0") or {}
            db = rt0.get("destBlend") or {}
            sb = rt0.get("srcBlend") or {}
            try:
                val = db.get("val")
                if val is not None:
                    dest_blend = float(val)
                    sval = sb.get("val") if isinstance(sb, dict) else None
                    src_blend = float(sval) if sval is not None else None
                    break
            except Exception:
                pass
        if dest_blend is not None:
            break
    low = name.lower()
    if dest_blend is not None:
        additive = abs(dest_blend - 1.0) < 0.1
    else:
        additive = ("additive" in low) or ("_add" in low) or ("/add" in low)
    raw_props: list[Any] = (pf.get("m_PropInfo") or {}).get("m_Props") or []
    prop_names: list[str] = []
    for prop in raw_props:
        pname = prop.get("m_Name") if isinstance(prop, dict) else prop
        if pname is not None:
            prop_names.append(str(pname))
    prop_set = set(prop_names)
    # Fail open when the property list is unavailable/empty (stripped shader
    # data): only an explicit, successfully parsed property list that lacks
    # `_UV_t` disables the material drift.
    if prop_set:
        declares_uv_t = "_UV_t" in prop_set
        distortion = _is_grab_pass(name)
    else:
        declares_uv_t = True
        distortion = False
    return {
        "name": name,
        "additive": bool(additive),
        "dest_blend": dest_blend,
        "src_blend": src_blend,
        "bundle": rel,
        "declares_uv_t": declares_uv_t,
        "properties": sorted(prop_set) if prop_set else None,
        "props": raw_props if prop_set else None,
        "distortion": bool(distortion),
    }


def _is_grab_pass(name: str) -> bool:
    """True for shaders that sample the screen (a grab pass this engine cannot do)."""
    low = name.lower()
    return name in GRAB_PASS_SHADERS or any(k in low for k in GRAB_PASS_MARKERS)


def _declared(shader: dict[str, Any], name: str) -> bool:
    """True when the shader declares ``name`` — or when the list is unknown (fail open)."""
    props = shader.get("properties")
    if props is None:
        return True
    return name in props


def _shader_default_float(shader: dict[str, Any], name: str, default: float) -> float:
    """Numeric default value of a declared shader property (``m_DefValue[0]``)."""
    for prop in shader.get("props") or []:
        if not isinstance(prop, dict) or str(prop.get("m_Name") or "") != name:
            continue
        try:
            return float(prop.get("m_DefValue[0]", default))
        except (TypeError, ValueError):
            return default
    return default


def _raodong_cfg(
    shader: dict[str, Any],
    floats: dict[str, float],
    colors: dict[str, dict[str, float]],
    textures: dict[str, dict[str, Any]],
    main_tex: dict[str, Any] | None,
) -> dict[str, Any] | None:
    """Decode the ``FX_qqc/raodong_add`` distortion/noise layer parameters.

    The shader samples a second noise texture (`_Raodong_tex`) and uses its
    `.xy` to distort the diffuse UV; the noise layer itself rotates / scrolls
    independently (`_Rotater`, `_Rongdong_UV`, `_Raodong_tex_ST`).  Only emitted
    when the shader declares `_Raodong_tex` and the slot resolves, so existing
    simple UV-scroll materials stay untouched.
    """
    rd_tex = textures.get("_Raodong_tex")
    if not _declared(shader, "_Raodong_tex") or not isinstance(rd_tex, dict):
        return None
    if not main_tex:
        return None
    drift = colors.get("_Rongdong_UV") or {}
    try:
        dx = round(float(drift.get("r", 0.0)), 6)
        dy = round(float(drift.get("g", 0.0)), 6)
    except (TypeError, ValueError):
        dx, dy = 0.0, 0.0
    try:
        strength = float(floats.get("_G_Raodong_qiangdu", _shader_default_float(shader, "_G_Raodong_qiangdu", 0.2)))
    except (TypeError, ValueError):
        strength = 0.2
    try:
        rotater = float(floats.get("_Rotater", _shader_default_float(shader, "_Rotater", 0.5)))
    except (TypeError, ValueError):
        rotater = 0.5
    try:
        mask_strength = float(floats.get("_qiangdu", _shader_default_float(shader, "_qiangdu", 1.0)))
    except (TypeError, ValueError):
        mask_strength = 1.0
    try:
        quse = float(floats.get("_quse", _shader_default_float(shader, "_quse", 0.0)))
    except (TypeError, ValueError):
        quse = 0.0
    try:
        power = float(floats.get("_Power_i", _shader_default_float(shader, "_Power_i", 1.0)))
    except (TypeError, ValueError):
        power = 1.0
    rd_scale = rd_tex.get("scale") or [1.0, 1.0]
    rd_offset = rd_tex.get("offset") or [0.0, 0.0]
    out: dict[str, Any] = {
        "texture": rd_tex,
        "texture_is_main": (
            rd_tex.get("pid") == main_tex.get("pid")
            and rd_tex.get("name") == main_tex.get("name")
            and rd_tex.get("bundle") == main_tex.get("bundle")
        ),
        "uv_scale": [round(float(rd_scale[0]), 6), round(float(rd_scale[1]), 6)],
        "uv_offset": [round(float(rd_offset[0]), 6), round(float(rd_offset[1]), 6)],
        "drift": [dx, dy],
        "strength": round(strength, 6),
        "rotater": round(rotater, 6),
        "mask_strength": round(mask_strength, 6),
        "quse": round(quse, 6),
        "power": round(power, 6),
    }
    return out


def _color_list(c: dict[str, Any] | None) -> list[float] | None:
    if not isinstance(c, dict):
        return None
    return [
        float(c.get("r", 1.0)),
        float(c.get("g", 1.0)),
        float(c.get("b", 1.0)),
        float(c.get("a", 1.0)),
    ]


def _shader_semantics(shader: dict[str, Any]) -> tuple[dict[str, Any] | None, str | None]:
    """Colour semantics for a shader: ``(semantics, note)``.

    ``note`` is set when the shader is not in ``SHADER_COLOR_SEMANTICS`` and its
    behaviour had to be assumed (Unity ``_TintColor`` convention / plain
    ``_Color`` multiplier), so the batch report can flag it for verification.
    """
    name = str(shader.get("name") or "")
    if name in SHADER_COLOR_SEMANTICS:
        return SHADER_COLOR_SEMANTICS[name], None
    props = shader.get("properties")
    if props is None:
        return None, None
    for key in TINT_COLOR_KEYS:
        if key in props:
            return (
                {"color": key, "rgb": 2.0, "a": 2.0, "intensity": True},
                f"shader {name!r} colour semantics not verified; assuming the Unity "
                f"{key} convention (x2)",
            )
    for key in PLAIN_COLOR_KEYS:
        if key in props:
            return (
                {"color": key, "rgb": 1.0, "a": 1.0, "intensity": True},
                f"shader {name!r} colour semantics not verified; assuming {key} is a plain multiplier",
            )
    return None, None


def _material_alphe(shader: dict[str, Any], floats: dict[str, float]) -> float:
    """The multiplier the engine's ``alphe`` stands for.

    ``_Alphe`` only when the shader declares it (it is a stale leftover on
    Legacy-shader materials: the game ignores it, applying it made particles up
    to 1.8x too bright); on the dissolve shaders the same role is played by
    ``_Alpha``.
    """
    if _declared(shader, "_Alphe"):
        try:
            return float(floats.get("_Alphe", 1.0))
        except (TypeError, ValueError):
            return 1.0
    sem = SHADER_COLOR_SEMANTICS.get(str(shader.get("name") or ""))
    alpha_key = (sem or {}).get("alpha_float")
    if alpha_key and _declared(shader, alpha_key):
        try:
            return float(floats.get(alpha_key, 1.0))
        except (TypeError, ValueError):
            return 1.0
    return 1.0


def _material_tint(
    shader: dict[str, Any],
    colors: dict[str, dict[str, float]],
    floats: dict[str, float],
) -> tuple[list[float] | None, str | None]:
    """Colour multiplier implied by the material's shader semantics.

    Returns ``(tint, note)``: ``tint`` is ``[r, g, b, a]`` as consumed by the
    engine (``1.0`` = neutral) or ``None`` when neutral, so calibrated golden
    configs stay byte-identical.  ``note`` flags an unverified shader.
    """
    sem, note = _shader_semantics(shader)
    if not sem:
        return None, note
    key = str(sem["color"])
    if not _declared(shader, key):
        return None, note
    neutral = [0.5, 0.5, 0.5, 0.5] if key in TINT_COLOR_KEYS else [1.0, 1.0, 1.0, 1.0]
    base = (
        _color_list(colors.get(key))
        or _shader_default_color(shader.get("props") or [], key)
        or neutral
    )
    tint = [
        base[0] * float(sem["rgb"]),
        base[1] * float(sem["rgb"]),
        base[2] * float(sem["rgb"]),
        base[3] * float(sem["a"]) if float(sem["a"]) > 0.0 else 1.0,
    ]
    if sem.get("intensity"):
        for ikey in INTENSITY_KEYS:
            if ikey in (shader.get("properties") or []) and ikey in floats:
                try:
                    val = min(8.0, max(0.0, float(floats[ikey])))
                except (TypeError, ValueError):
                    continue
                if abs(val - 1.0) > 1e-6:
                    tint[0] *= val
                    tint[1] *= val
                    tint[2] *= val
                break
    tint = [round(v, 6) for v in tint]
    # Neutral within 1%: Unity's colour picker snaps 0.5 to 128/255, so the
    # untouched default comes out as 2 x 0.50196 = 1.0039 — not worth a key.
    if all(abs(v - 1.0) <= 0.01 for v in tint):
        return None, note
    return tint, note


def describe_material(
    store: BundleStore,
    material_bundle_rel: str,
    material_env: Any,
    material_pptr: dict[str, Any] | None,
    candidates: list[str],
    *,
    material_tint: bool = True,
) -> dict[str, Any] | None:
    if not material_pptr or not int(material_pptr.get("m_PathID", 0) or 0):
        return None
    obj, rel, env = resolve_pptr(
        store, material_bundle_rel, material_env, material_pptr, candidates
    )
    if obj is None or env is None or obj.type.name != "Material":
        return None
    tt = read_typetree(obj)
    floats = _float_map(tt)
    colors = _color_map(tt)
    texenvs = _texenv_map(tt)
    shader = _describe_shader(
        store, rel or material_bundle_rel, env, tt.get("m_Shader"), candidates
    )
    textures: dict[str, dict[str, Any] | None] = {}
    for key, env_entry in texenvs.items():
        tref = env_entry.get("m_Texture")
        if not tref or not int(tref.get("m_PathID", 0) or 0):
            continue
        tex = _describe_texture(store, rel or material_bundle_rel, env, tref, candidates)
        if tex is not None:
            # Unity serializes per-slot tiling/offset as `m_Scale` / `m_Offset`
            # (shader uniforms `<slot>_ST`).  The particle renderer multiplies the
            # vertex UV by this transform (e.g. Akaset yu02 `_Texture` x=-2.5,
            # which mirrors and tiles the fish sheet).  Preserve it on the texture
            # record so the projector can emit the non-default transform.
            sc = env_entry.get("m_Scale") or {}
            off = env_entry.get("m_Offset") or {}
            try:
                sx = float(sc.get("x", 1.0))
                sy = float(sc.get("y", 1.0))
                ox = float(off.get("x", 0.0))
                oy = float(off.get("y", 0.0))
            except (TypeError, ValueError):
                sx, sy, ox, oy = 1.0, 1.0, 0.0, 0.0
            tex["scale"] = [round(sx, 6), round(sy, 6)]
            tex["offset"] = [round(ox, 6), round(oy, 6)]
            textures[key] = tex
    main_tex = None
    main_key = None
    for key in MAIN_TEX_KEYS:
        if key in textures:
            main_tex = textures[key]
            main_key = key
            break
    if main_tex is None:
        # No known colour slot: take the first bound texture that is not mask /
        # noise / distortion data (the reference exporter does the same) instead
        # of silently dropping the particle.
        for key in sorted(textures):
            if any(mark in key.lower() for mark in _NON_COLOR_TEX_MARKERS):
                continue
            main_tex = textures[key]
            main_key = key
            break
    mask_tex = None
    for key in MASK_TEX_KEYS:
        if key in textures:
            mask_tex = textures[key]
            break
    raodong = _raodong_cfg(shader, floats, colors, textures, main_tex)
    uv_t = colors.get("_UV_t") or {}
    alphe = _material_alphe(shader, floats)
    tint: list[float] | None = None
    tint_note: str | None = None
    color_key = None
    if material_tint:
        tint, tint_note = _material_tint(shader, colors, floats)
        sem, _ = _shader_semantics(shader)
        if sem:
            color_key = str(sem["color"])
    return {
        "name": str(tt.get("m_Name") or obj.peek_name() or ""),
        "bundle": rel,
        "pid": int(obj.path_id),
        "shader": shader,
        "floats": floats,
        "colors": colors,
        "alphe": alphe,
        "alphe_declared": _declared(shader, "_Alphe"),
        "offon": floats.get("_offon", 0.0) if _declared(shader, "_offon") else 0.0,
        "additive": bool(shader.get("additive")),
        "uv_t_declared": bool(shader.get("declares_uv_t")),
        "main_tex": main_tex,
        "main_tex_key": main_key,
        "mask_tex": mask_tex,
        "textures": textures,
        "drift_x": float(uv_t.get("r", 0.0)),
        "drift_y": float(uv_t.get("g", 0.0)),
        "tint": tint,
        "tint_note": tint_note,
        "color_key": color_key,
        "color_value": _color_list(colors.get(color_key)) if color_key else None,
        "distortion": bool(shader.get("distortion")),
        "raodong": raodong,
    }
