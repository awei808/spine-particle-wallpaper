"""Resolve pointer-trail texture requests from source bundles (no demo fallback).

Order of resolution:
1. textures already referenced by scene particle materials (`existing`),
2. the textures used by ``FX_UI_CommonUI_Click.prefab`` materials,
3. a direct Texture2D name search across ``14_effect/ui/*.ab`` and
   ``14_effect/battle/_batch11.ab``.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from spine_particle_decoder.bundle_store import BundleStore
from spine_particle_decoder.material import describe_material

CLICK_PREFAB = "Assets/03_Prefabs/ART_Prefabs/Effect/FX_UI/FX_UI_CommonUI_Click.prefab"
FALLBACK_BUNDLES = (
    "14_effect/ui/batch1.ab",
    "14_effect/ui/batch2.ab",
    "14_effect/ui/batch3.ab",
    "14_effect/battle/_batch11.ab",
)


def _click_prefab_textures(store: BundleStore, candidates: list[str]) -> dict[str, dict[str, Any]]:
    from spine_particle_decoder.prefab_walk import walk_prefab_scene

    out: dict[str, dict[str, Any]] = {}
    try:
        raw = walk_prefab_scene(
            store,
            bg_asset_path=CLICK_PREFAB,
            entity_asset_path=None,
            candidates=candidates,
        )
    except Exception:
        return out
    for pt in raw.get("particles") or []:
        src_bundle = pt.get("source_bundle") or "03_prefabs/art_prefabs.ab"
        src_env = store.get(src_bundle)
        for m in (pt.get("materials") or [])[:1]:
            mat = describe_material(
                store,
                src_bundle,
                src_env,
                {"m_FileID": m.get("fid", 0), "m_PathID": m.get("pid", 0)},
                candidates,
            )
            if not mat:
                continue
            for key in ("main_tex", "mask_tex"):
                tex = mat.get(key)
                if isinstance(tex, dict) and tex.get("name"):
                    out[str(tex["name"]).lower()] = dict(tex)
    return out


def _scan_texture_name(
    store: BundleStore,
    stem_lower: str,
    candidates: list[str],
) -> dict[str, Any] | None:
    tried: set[str] = set()
    for rel in list(FALLBACK_BUNDLES) + list(candidates):
        if not rel or rel in tried:
            continue
        tried.add(rel)
        try:
            be = store.get(rel)
        except Exception:
            continue
        for obj in be.objects.values():
            try:
                if obj.type.name != "Texture2D":
                    continue
                nm = obj.peek_name()
            except Exception:
                continue
            if nm and str(nm).lower() == stem_lower:
                return {
                    "name": str(nm),
                    "bundle": rel,
                    "pid": int(obj.path_id),
                    "wrap": "clamp",
                }
    return None


def resolve_pointer_trail_textures(
    store: BundleStore,
    profile: dict[str, Any],
    existing: dict[str, dict[str, Any]],
    candidates: list[str],
    warnings: list[str],
) -> list[dict[str, Any]]:
    cfg = profile.get("config") or {}
    pt = cfg.get("pointerTrail") if isinstance(cfg.get("pointerTrail"), dict) else None
    if not isinstance(pt, dict) or not pt.get("enabled"):
        return []
    requests: list[str] = []
    for em in pt.get("emitters") or []:
        if isinstance(em, dict):
            fname = em.get("textureFileName")
            if isinstance(fname, str) and fname:
                requests.append(fname)
    if not requests:
        return []
    click_map: dict[str, dict[str, Any]] | None = None
    resolved: list[dict[str, Any]] = []
    seen: set[str] = set()
    for fname in requests:
        stem = Path(fname).stem
        stem_low = stem.lower()
        key = (stem_low + ".png")
        if key in seen:
            continue
        seen.add(key)
        desc = existing.get(stem_low)
        source = "scene_particle"
        if desc is None:
            if click_map is None:
                click_cands = list(candidates)
                for rel in FALLBACK_BUNDLES:
                    if rel not in click_cands:
                        click_cands.append(rel)
                click_map = _click_prefab_textures(store, click_cands)
            desc = click_map.get(stem_low)
            source = "fx_ui_commonui_click_prefab"
        if desc is None:
            desc = _scan_texture_name(store, stem_low, candidates)
            source = "effect_ui_scan"
        if desc is None:
            warnings.append(
                f"pointerTrail texture {fname!r} not found in source bundles "
                "(click prefab / effect/ui scan); no fallback copy performed"
            )
            continue
        item = dict(desc)
        item["file_name"] = fname if fname.lower().endswith(".png") else fname + ".png"
        item["source"] = source
        resolved.append(item)
    return resolved
