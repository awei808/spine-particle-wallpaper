"""Skin catalog: character / dress / SoulRes / Spine controlId / prefab deps.

Joins the LuaJIT config tables into a machine-readable catalog::

    CfgSoulTable[ soulId ]
    CfgDressTable[ dressId ] --SoulID--> Soul, --SoulResID--> SoulRes
    CfgSoulResTable[ soulResId ].SpineActionControl -> controlId
    CfgSoulSpineActionControlTable[ controlId ] -> actionIds
    CfgSoulSpineActionTable[ actionId ] -> animation / CV / name

Slug (e.g. ``Asuna_S9``) is derived from ``Dress.DressUnlockShow``
(``/ART_Prefabs/Element/DressSpine/Asuna_S9/...``) or ``SoulRes.BgPrefabs``
(``MainCity_Dress_BG/Asuna_S9_Background``), then matched against
``assetMap.clv`` prefab rows to list prefab bundles / dependencies.

The catalog is read-only metadata; it never exports textures, skeletons or
audio.
"""

from __future__ import annotations

import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Optional

from .. import PIPELINE_VERSION
from ..errors import SourceError
from .asset_map import AssetMapReader, AssetMapRow
from .lua_source import (
    I18NResolver,
    LuaTableError,
    LuaTableRepository,
    extract_i18n_id,
)

_LIVE2D_RE = re.compile(r"/?Live2D_([^/]+)/")


def _as_int(value: Any) -> Optional[int]:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, str):
        try:
            return int(value.strip())
        except ValueError:
            return None
    return None


def _iter_rows(table: Any, label: str) -> list[tuple[int, dict]]:
    """Normalize a Cfg* table to a list of ``(id, row_dict)`` pairs."""
    result: list[tuple[int, dict]] = []
    if isinstance(table, dict):
        raw_items = list(table.items())
    elif isinstance(table, list):
        raw_items = list(enumerate(table, 1))
    else:
        raise SourceError(f"Lua table {label} has unexpected type {type(table).__name__}")
    for key, row in raw_items:
        if not isinstance(row, dict):
            continue
        row_id = _as_int(row.get("Id"))
        if row_id is None:
            row_id = _as_int(key)
        if row_id is None:
            continue
        result.append((row_id, row))
    return result


def extract_slug(dress: dict, soul_res: dict) -> Optional[str]:
    """Best-effort skin slug (e.g. ``Asuna_S9``) from prefab fields."""
    for raw in (dress.get("DressUnlockShow"), soul_res.get("BgPrefabs")):
        if not isinstance(raw, str) or not raw:
            continue
        if "/DressSpine/" in raw:
            seg = raw.split("/DressSpine/", 1)[1].split("/", 1)[0].strip()
            if seg:
                return seg
        if "MainCity_Dress_BG/" in raw:
            seg = raw.split("MainCity_Dress_BG/", 1)[1].split("/", 1)[0].strip()
            if seg.endswith("_Background"):
                seg = seg[: -len("_Background")]
            if seg:
                return seg
    live2d = soul_res.get("Live2D")
    if isinstance(live2d, str) and live2d:
        match = _LIVE2D_RE.search(live2d)
        if match:
            return match.group(1)
    return None


def _iter_ints(value: Any) -> Iterable[int]:
    if isinstance(value, bool):
        return
    if isinstance(value, int):
        yield value
        return
    if isinstance(value, float) and value.is_integer():
        yield int(value)
        return
    if isinstance(value, list):
        for item in value:
            yield from _iter_ints(item)
        return
    if isinstance(value, dict):
        for item in value.values():
            yield from _iter_ints(item)


def _controller_action_ids(row: dict, known_action_ids: set[int]) -> list[int]:
    found: set[int] = set()
    for key, value in row.items():
        if str(key).lower() == "id":
            continue
        for num in _iter_ints(value):
            if num in known_action_ids:
                found.add(num)
    return sorted(found)


def _resolved(resolve_map: dict[Any, Optional[str]], raw: Any) -> Optional[str]:
    if raw is None:
        return None
    if raw in resolve_map:
        return resolve_map.get(raw)
    if isinstance(raw, str) and raw and not raw.startswith("\x01"):
        return raw
    return None


def build_catalog(
    repo: LuaTableRepository,
    asset_map_path: Path | str | None = None,
    manifest_meta: Optional[dict] = None,
    present_bundles: Optional[Iterable[str]] = None,
) -> dict:
    """Build the catalog dictionary from parsed Lua tables + optional assetMap."""
    warnings: list[str] = []
    soul_table = repo.get_single("CfgSoulTable.lua")
    dress_table = repo.get_single("CfgDressTable.lua")
    soul_res_table = repo.get_single("CfgSoulResTable.lua")

    control_table: Any = None
    action_table: Any = None
    for label, script_name in (
        ("CfgSoulSpineActionControlTable", "CfgSoulSpineActionControlTable.lua"),
        ("CfgSoulSpineActionTable", "CfgSoulSpineActionTable.lua"),
    ):
        try:
            table = repo.get_single(script_name)
        except LuaTableError as exc:
            warnings.append(f"{label} unavailable (lookups will be empty): {exc}")
            continue
        if label == "CfgSoulSpineActionControlTable":
            control_table = table
        else:
            action_table = table

    soul_rows = _iter_rows(soul_table, "CfgSoulTable")
    dress_rows = _iter_rows(dress_table, "CfgDressTable")
    soul_res_rows = _iter_rows(soul_res_table, "CfgSoulResTable")
    control_rows = (
        _iter_rows(control_table, "CfgSoulSpineActionControlTable")
        if control_table is not None
        else []
    )
    action_rows = (
        _iter_rows(action_table, "CfgSoulSpineActionTable")
        if action_table is not None
        else []
    )
    action_by_id = {aid: row for aid, row in action_rows}
    known_action_ids = set(action_by_id)

    referenced_action_ids: set[int] = set()
    for _cid, row in control_rows:
        referenced_action_ids.update(_controller_action_ids(row, known_action_ids))

    # Collect every I18N marker first so shards are loaded once in bulk.
    raw_i18n_values: list[Any] = []
    for _sid, row in soul_rows:
        raw_i18n_values.extend([row.get("Name"), row.get("EnglishName")])
    for _did, row in dress_rows:
        raw_i18n_values.append(row.get("Name"))
    for _srid, row in soul_res_rows:
        raw_i18n_values.append(row.get("Name"))
    for aid in sorted(referenced_action_ids):
        raw_i18n_values.append(action_by_id[aid].get("ActionName"))
    raw_i18n_values = [v for v in raw_i18n_values if v not in (None, 0, "")]
    resolver = I18NResolver(repo)
    resolve_map = resolver.resolve_many(raw_i18n_values) if raw_i18n_values else {}
    unresolved_i18n = sum(1 for v in raw_i18n_values if resolve_map.get(v) is None)
    if unresolved_i18n:
        warnings.append(
            f"{unresolved_i18n} I18N value(s) could not be resolved (marked null)"
        )

    # Souls
    souls: dict[str, dict] = {}
    soul_by_id: dict[int, dict] = {}
    for soul_id, row in sorted(soul_rows, key=lambda item: item[0]):
        entry = {
            "id": soul_id,
            "name": _resolved(resolve_map, row.get("Name")),
            "english_name": _resolved(resolve_map, row.get("EnglishName")),
            "sex": _as_int(row.get("Sex")),
            "dress_ids": [],
        }
        souls[str(soul_id)] = entry
        soul_by_id[soul_id] = entry

    # SoulRes
    soul_resources: dict[str, dict] = {}
    soul_res_by_id: dict[int, dict] = {}
    for res_id, row in sorted(soul_res_rows, key=lambda item: item[0]):
        entry = {
            "id": res_id,
            "name": _resolved(resolve_map, row.get("Name")),
            "spine_action_control": _as_int(row.get("SpineActionControl")),
            "ui_spine_id": _as_int(row.get("UISpineId")),
            "live2d": row.get("Live2D") or None,
            "bg_prefabs": row.get("BgPrefabs") or None,
            "soulbook_bg": row.get("SoulbookBg") or None,
            "head_icon": row.get("HeadIcon") or None,
        }
        soul_resources[str(res_id)] = entry
        soul_res_by_id[res_id] = entry

    # Controllers + referenced actions
    controllers: dict[str, dict] = {}
    for control_id, row in sorted(control_rows, key=lambda item: item[0]):
        fields = {
            str(k): v
            for k, v in row.items()
            if str(k).lower() != "id"
        }
        controllers[str(control_id)] = {
            "id": control_id,
            "fields": fields,
            "action_ids": _controller_action_ids(row, known_action_ids),
        }
    actions: dict[str, dict] = {}
    for aid in sorted(referenced_action_ids):
        row = action_by_id[aid]
        actions[str(aid)] = {
            "id": aid,
            "animation": row.get("SoulActionState") or None,
            "marry_animation": row.get("MarryActionState") or None,
            "cv_id": _as_int(row.get("CV")),
            "action_name_i18n_id": extract_i18n_id(row.get("ActionName")),
            "action_name": _resolved(resolve_map, row.get("ActionName")),
            "soul_res_id": _as_int(row.get("SoulResID")),
        }

    # Skins (Dress rows joined with Soul + SoulRes)
    base_skins: list[dict] = []
    slugs: set[str] = set()
    skin_warning_count = 0
    for dress_id, dress in sorted(dress_rows, key=lambda item: item[0]):
        soul_id = _as_int(dress.get("SoulID"))
        soul_res_id = _as_int(dress.get("SoulResID"))
        soul = soul_by_id.get(soul_id) if soul_id is not None else None
        soul_res = soul_res_by_id.get(soul_res_id) if soul_res_id is not None else None
        per_warnings: list[str] = []
        if soul is None:
            per_warnings.append(f"soul {soul_id} not found")
        if soul_res is None:
            per_warnings.append(f"soul_res {soul_res_id} not found")
        if per_warnings:
            skin_warning_count += len(per_warnings)
            warnings.append(f"dress {dress_id}: " + "; ".join(per_warnings))
        soul_res = soul_res or {}
        dress_name = _resolved(resolve_map, dress.get("Name"))
        soul_name = soul.get("name") if soul else None
        dress_type = _as_int(dress.get("Type"))
        if dress_type == 1:
            runtime = "spine"
        elif dress_type == 2:
            runtime = "live2d"
        else:
            runtime = "unknown"
        slug = extract_slug(dress, soul_res)
        if slug:
            slugs.add(slug)
        aliases: list[str] = []
        for alias in (
            f"{soul_name}/{dress_name}" if soul_name and dress_name else None,
            f"{soul_name}·{dress_name}" if soul_name and dress_name else None,
        ):
            if alias and alias not in aliases:
                aliases.append(alias)
        if soul and soul_id is not None:
            soul["dress_ids"].append(dress_id)
        base_skins.append(
            {
                "skin_key": slug or f"Dress_{dress_id}",
                "slug": slug,
                "dress_id": dress_id,
                "dress_type": dress_type,
                "runtime": runtime,
                "soul_id": soul_id,
                "soul_name": soul_name,
                "english_name": soul.get("english_name") if soul else None,
                "dress_name": dress_name,
                "display_name": (
                    f"{soul_name}·{dress_name}"
                    if soul_name and dress_name
                    else (dress_name or soul_name or f"Dress {dress_id}")
                ),
                "aliases": aliases,
                "soul_res_id": soul_res_id,
                "soul_res_name": soul_res.get("name"),
                "control_id": soul_res.get("spine_action_control"),
                "ui_spine_id": soul_res.get("ui_spine_id"),
                "live2d": soul_res.get("live2d"),
                "has_spine_control": bool(soul_res.get("spine_action_control")),
                "has_live2d": bool(soul_res.get("live2d")),
                "images": {
                    "image": dress.get("Image") or None,
                    "cover": dress.get("CoverImage") or None,
                    "head_icon": soul_res.get("head_icon"),
                    "soulbook_bg": soul_res.get("soulbook_bg"),
                    "bg_prefab": soul_res.get("bg_prefabs"),
                },
                "prefabs": [],
                "prefab_bundles": [],
                "prefab_dependency_bundles": [],
                "missing_bundles": [],
                "warnings": per_warnings,
            }
        )

    # Prefab dependencies from assetMap.clv
    asset_map_meta: Optional[dict] = None
    prefab_entry_count = 0
    present_set = set(present_bundles) if present_bundles is not None else None
    if asset_map_path is not None:
        reader = AssetMapReader(asset_map_path)
        hits = reader.find_prefabs_for_slugs(slugs)
        asset_map_meta = {
            "source": Path(asset_map_path).name,
            "slugs_scanned": len(slugs),
            "malformed_rows": reader.malformed,
        }
        for skin in base_skins:
            slug = skin.get("slug")
            if not slug:
                skin["warnings"].append("slug could not be derived; prefab lookup skipped")
                continue
            rows: list[AssetMapRow] = hits.get(slug, [])
            if not rows:
                skin["warnings"].append(f"no assetMap prefab rows matched slug '{slug}'")
                continue
            prefabs = []
            bundles: set[str] = set()
            deps: set[str] = set()
            seen_assets: set[str] = set()
            for row in rows:
                if row.name in seen_assets:
                    continue
                seen_assets.add(row.name)
                bundles.add(row.bundle)
                deps.update(row.dep_bundles)
                prefabs.append(
                    {
                        "asset": row.name,
                        "bundle": row.bundle,
                        "dependencies": list(row.dep_bundles),
                    }
                )
            skin["prefabs"] = prefabs
            skin["prefab_bundles"] = sorted(bundles)
            skin["prefab_dependency_bundles"] = sorted(deps)
            prefab_entry_count += len(prefabs)
            if present_set is not None:
                missing = sorted(
                    b for b in (bundles | deps) if b not in present_set
                )
                skin["missing_bundles"] = missing
    else:
        warnings.append("asset_map not provided; prefab dependencies omitted")

    by_runtime: dict[str, int] = {}
    for skin in base_skins:
        by_runtime[skin["runtime"]] = by_runtime.get(skin["runtime"], 0) + 1
    missing_union: set[str] = set()
    for skin in base_skins:
        missing_union.update(skin.get("missing_bundles", []))

    catalog = {
        "schema": 1,
        "pipeline_version": PIPELINE_VERSION,
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "manifest": manifest_meta,
        "table_counts": {
            "CfgSoulTable": len(soul_rows),
            "CfgDressTable": len(dress_rows),
            "CfgSoulResTable": len(soul_res_rows),
            "CfgSoulSpineActionControlTable": len(control_rows),
            "CfgSoulSpineActionTable": len(action_rows),
            "referenced_actions": len(referenced_action_ids),
        },
        "stats": {
            "souls": len(souls),
            "soul_resources": len(soul_resources),
            "controllers": len(controllers),
            "actions": len(actions),
            "skins": len(base_skins),
            "skins_by_runtime": by_runtime,
            "skins_with_spine_control": sum(
                1 for s in base_skins if s["has_spine_control"]
            ),
            "skins_with_live2d": sum(1 for s in base_skins if s["has_live2d"]),
            "prefab_entries": prefab_entry_count,
            "skins_with_missing_bundles": sum(
                1 for s in base_skins if s.get("missing_bundles")
            ),
            "skin_warning_count": skin_warning_count,
        },
        "asset_map": asset_map_meta,
        "souls": souls,
        "soul_resources": soul_resources,
        "controllers": controllers,
        "actions": actions,
        "skins": base_skins,
        "missing_bundles": sorted(missing_union),
        "warnings": warnings,
    }
    return catalog


def find_skins(catalog: dict, query: str) -> list[dict]:
    """Find skins by slug / ``角色/皮肤`` alias / dress name / dress id."""
    text = (query or "").strip()
    if not text:
        return []
    lower = text.lower()
    exact: list[dict] = []
    partial: list[dict] = []
    for skin in catalog.get("skins", []):
        keys = [
            skin.get("slug"),
            skin.get("skin_key"),
            str(skin.get("dress_id")),
            skin.get("display_name"),
            skin.get("dress_name"),
            skin.get("soul_name"),
            *(skin.get("aliases") or []),
        ]
        keys = [str(k) for k in keys if k]
        if any(k == text or k.lower() == lower for k in keys):
            exact.append(skin)
        elif any(lower in k.lower() for k in keys):
            partial.append(skin)
    seen: set[int] = set()
    combined: list[dict] = []
    for skin in exact + partial:
        marker = id(skin)
        if marker not in seen:
            seen.add(marker)
            combined.append(skin)
    return combined


def pick_primary_skin(matches: list[dict]) -> Optional[dict]:
    """Prefer a Spine-capable skin when a query matches multiple variants."""
    if not matches:
        return None
    return sorted(
        matches,
        key=lambda s: (
            0 if s.get("runtime") == "spine" else 1,
            _as_int(s.get("dress_id")) or 0,
        ),
    )[0]


__all__ = [
    "build_catalog",
    "extract_slug",
    "find_skins",
    "pick_primary_skin",
]
