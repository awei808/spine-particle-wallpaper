"""Unity Material / Shader / Texture parameter extraction for particles."""

from __future__ import annotations

from typing import Any

from .asset_refs import pptr_info, read_typetree, resolve_pptr
from .bundle_store import BundleStore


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


def _describe_shader(
    store: BundleStore,
    material_bundle_rel: str,
    material_env: Any,
    shader_pptr: dict[str, Any] | None,
    candidates: list[str],
) -> dict[str, Any]:
    obj, rel, env = resolve_pptr(store, material_bundle_rel, material_env, shader_pptr, candidates)
    if obj is None or env is None:
        return {"name": "", "additive": False}
    tt = read_typetree(obj)
    pf = tt.get("m_ParsedForm") or {}
    name = str(pf.get("m_Name") or obj.peek_name() or "")
    dest_blend = None
    for ss in pf.get("m_SubShaders") or []:
        for pss in ss.get("m_Passes") or []:
            st = pss.get("m_State") or {}
            rt0 = st.get("rtBlend0") or {}
            db = rt0.get("destBlend") or {}
            try:
                val = db.get("val")
                if val is not None:
                    dest_blend = float(val)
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
    return {
        "name": name,
        "additive": bool(additive),
        "dest_blend": dest_blend,
        "bundle": rel,
    }


def describe_material(
    store: BundleStore,
    material_bundle_rel: str,
    material_env: Any,
    material_pptr: dict[str, Any] | None,
    candidates: list[str],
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
            textures[key] = tex
    main_tex = None
    for key in ("_MainTex", "_Texture", "_Dffuse", "_Main_tex", "_Diffuse", "_Main_Tex", "_BaseTex", "_Tex"):
        if key in textures:
            main_tex = textures[key]
            break
    mask_tex = None
    for key in ("_Mask", "_mask", "_MaskTex", "_mask_1", "_SoftMask"):
        if key in textures:
            mask_tex = textures[key]
            break
    uv_t = colors.get("_UV_t") or {}
    return {
        "name": str(tt.get("m_Name") or obj.peek_name() or ""),
        "bundle": rel,
        "pid": int(obj.path_id),
        "shader": shader,
        "floats": floats,
        "colors": colors,
        "alphe": float(floats.get("_Alphe", 1.0)),
        "offon": float(floats.get("_offon", 0.0)),
        "additive": bool(shader.get("additive")),
        "main_tex": main_tex,
        "mask_tex": mask_tex,
        "textures": textures,
        "drift_x": float(uv_t.get("r", 0.0)),
        "drift_y": float(uv_t.get("g", 0.0)),
    }
