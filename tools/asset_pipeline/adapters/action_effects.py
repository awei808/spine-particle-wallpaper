"""Decode controller action ``EffectId`` prefabs into particle groups + actionEffects."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from spine_particle_decoder.asset_refs import read_typetree
from spine_particle_decoder.bundle_store import BundleStore
from spine_particle_decoder.particle import build_particle_model
from spine_particle_decoder.prefab_walk import walk_prefab_scene
from ..sources.lua_source import LuaTableRepository


def _as_int(v: Any) -> int | None:
    if isinstance(v, bool):
        return None
    if isinstance(v, int):
        return v
    if isinstance(v, float) and v.is_integer():
        return int(v)
    if isinstance(v, str):
        try:
            return int(v.strip())
        except ValueError:
            return None
    return None


def _iter_ints(v: Any):
    if isinstance(v, bool):
        return
    if isinstance(v, int):
        yield v
        return
    if isinstance(v, float) and v.is_integer():
        yield int(v)
        return
    if isinstance(v, list):
        for x in v:
            yield from _iter_ints(x)
        return
    if isinstance(v, dict):
        for x in v.values():
            yield from _iter_ints(x)


def sanitize_particle_name(name: str) -> str:
    s = re.sub(r"\s*\((\d+)\)\s*", r"_\1", name.strip())
    s = re.sub(r"\s+", "_", s)
    s = re.sub(r"[^0-9A-Za-z_]+", "_", s).strip("_")
    return s or "particle"


def _resolve_prefab_name(
    repo: LuaTableRepository,
    effect_ids: set[int],
) -> dict[int, str]:
    if not effect_ids:
        return {}
    try:
        eff_tbl = repo.get_single("CfgEffectTable.lua")
        ent_tbl = repo.get_single("CfgEffectEntityTable.lua")
    except Exception:
        return {}
    out: dict[int, str] = {}
    for eid in sorted(effect_ids):
        e = eff_tbl.get(eid) if isinstance(eff_tbl, dict) else None
        ent_id = _as_int((e or {}).get("EntityID")) if isinstance(e, dict) else None
        if ent_id is None:
            continue
        ent = ent_tbl.get(ent_id) if isinstance(ent_tbl, dict) else None
        pf = (ent or {}).get("PrefabName") if isinstance(ent, dict) else None
        if pf:
            out[eid] = str(pf)
    return out


def build_action_effects(
    store: BundleStore,
    catalog: dict[str, Any],
    repo: LuaTableRepository,
    control_id: int | None,
    candidates: list[str],
    *,
    extended: bool = False,
    renderer_style: str = "full",
    material_cache: dict[str, Any] | None = None,
    noise_curve_extended: bool | None = None,
    uv_drift_from_material: bool | None = None,
    ui_canvas_inverse_scale: float = 30.0,
    local_scale_ui_px_hint: float | None = None,
    respect_color_module_enabled: bool = True,
    material_tint: bool = True,
    node_rotation: str = "world",
    normalize_root_scale: bool = False,
    normalize_root_scale_if_inverse_of: float | None = None,
) -> dict[str, Any]:
    """Return ``{actionEffects, particles, bindings, effectOrders, warnings}`` for a controller."""
    warnings: list[str] = []
    result: dict[str, Any] = {
        "actionEffects": [],
        "particles": [],
        "bindings": {},
        "effectOrders": {},
        "warnings": warnings,
    }
    if not control_id:
        return result
    ctrl = (catalog.get("controllers") or {}).get(str(control_id))
    if not isinstance(ctrl, dict):
        return result
    fields = ctrl.get("fields") or {}
    # The controller declares two pools:
    #   * normal actions: every action id in any field other than SoulAction /
    #     MarryAction (greetings, standby, touch, and the newer per-dress
    #     `*Action` fields);
    #   * marry actions: the `MarryAction` list (GotoClickState only appends
    #     these while IsOathActivation is true).
    # An id may appear in BOTH pools (e.g. Andrea_S4 223006 is in `chatAction`
    # and in `MarryAction`).  Model each row by pool membership instead of
    # treating marry membership as "skip the normal branch": a row in the
    # normal pool still contributes its normal branch, and any row with a
    # non-empty MarryActionState contributes the marry branch.  Mixing the
    # pools blindly is what leaked Alisa_S3 252013 (MarryAction only) into the
    # pre-oath `touch2` binding although normal touch2 rows have no EffectId.
    normal_action_ids = set(
        _iter_ints(
            {
                k: v
                for k, v in fields.items()
                if k not in ("SoulAction", "MarryAction")
            }
        )
    )
    marry_action_ids = set(_iter_ints(fields.get("MarryAction")))
    action_ids = sorted(normal_action_ids | marry_action_ids)
    if not action_ids:
        return result
    try:
        action_table = repo.get_single("CfgSoulSpineActionTable.lua")
    except Exception as exc:
        warnings.append(f"action effect lookup: cannot load action table: {exc}")
        return result
    if not isinstance(action_table, dict):
        return result

    effect_anims: dict[int, set[str]] = {}
    effect_actions: dict[int, list[int]] = {}
    # CfgSoulSpineActionTable.EffectOrder / MarryEffectOrder: where the FX is
    # sorted relative to the character (the game's SortedComponentOrder space,
    # same numbers as the prefab `Order` components).  The first action that
    # references an effect decides — an effect shared by several actions is
    # authored once, and in the data they always agree.
    effect_orders: dict[int, int] = {}

    def _register(
        aid: int,
        row: dict[str, Any],
        eid_key: str,
        state: Any,
        ord_key: str,
    ) -> None:
        # Mirrors SoulSpineCell.PlayAction: a branch only exists when both the
        # effect id and its animation-state string are present.
        eid = _as_int(row.get(eid_key))
        if not (eid and isinstance(state, str) and state):
            return
        effect_anims.setdefault(eid, set()).add(state)
        actions = effect_actions.setdefault(eid, [])
        if aid not in actions:
            actions.append(aid)
        if eid not in effect_orders:
            effect_orders[eid] = _as_int(row.get(ord_key)) or 0

    for aid in action_ids:
        row = action_table.get(aid)
        if not isinstance(row, dict):
            continue
        marry_state = row.get("MarryActionState") or row.get("marry_animation")
        has_marry_state = isinstance(marry_state, str) and bool(marry_state)
        if aid in normal_action_ids:
            # Normal pool: pre-oath plays the normal branch; post-oath with a
            # MarryActionState plays the marry branch.  Both bindings belong
            # to the same action row.
            _register(
                aid, row, "EffectId", row.get("SoulActionState"), "EffectOrder"
            )
            if has_marry_state:
                _register(
                    aid,
                    row,
                    "MarryEffectId",
                    marry_state,
                    "MarryEffectOrder",
                )
            continue
        if aid in marry_action_ids:
            # Marry-only pool: reachable only while oath-active.  PlayAction
            # takes the marry branch when MarryActionState is set; otherwise
            # it falls back to the normal branch (never both).
            if has_marry_state:
                _register(
                    aid,
                    row,
                    "MarryEffectId",
                    marry_state,
                    "MarryEffectOrder",
                )
            else:
                _register(
                    aid, row, "EffectId", row.get("SoulActionState"), "EffectOrder"
                )
    if not effect_anims:
        return result

    prefab_names = _resolve_prefab_name(repo, set(effect_anims))
    all_cands = list(candidates)
    for extra in (
        "14_effect/ui/batch1.ab",
        "14_effect/ui/batch2.ab",
        "14_effect/ui/batch3.ab",
        "14_effect/battle/_batch11.ab",
        "14_effect/battle/_batch12.ab",
        "14_effect/battle/_batch10.ab",
        "15_shader/15_shader_base.ab",
        "03_prefabs/art_prefabs.ab",
    ):
        if extra not in all_cands:
            all_cands.append(extra)
    for extra in store.fallback_bundles():
        if extra not in all_cands:
            all_cands.append(extra)

    effect_groups: dict[int, list[str]] = {}
    used_names: set[str] = set()
    for eid in sorted(effect_anims):
        pname = prefab_names.get(eid)
        if not pname:
            warnings.append(f"action effect {eid}: prefab name not resolved from CfgEffectEntityTable")
            continue
        asset_path = f"Assets/03_Prefabs/ART_Prefabs/Effect/{pname}.prefab"
        try:
            raw = walk_prefab_scene(
                store,
                bg_asset_path=asset_path,
                entity_asset_path=None,
                candidates=all_cands,
                normalize_root_scale=normalize_root_scale,
                normalize_root_scale_if_inverse_of=normalize_root_scale_if_inverse_of,
            )
        except Exception as exc:
            warnings.append(
                f"action effect {eid} prefab {pname} walk failed: {type(exc).__name__}: {exc}"
            )
            continue
        for warning in raw.get("warnings") or []:
            if warning not in warnings:
                warnings.append(f"action effect {eid} ({pname}): {warning}")
        stem_base = Path(pname).name.lower()
        suffix = stem_base.rsplit("_", 1)[-1] if "_" in stem_base else stem_base
        prefix = f"fx_{suffix}_"
        names: list[str] = []
        for pt_raw in raw.get("particles") or []:
            try:
                built = build_particle_model(
                    store,
                    pt_raw,
                    all_cands,
                    material_cache=material_cache,
                    extended=extended,
                    is_action_effect=True,
                    renderer_style=renderer_style,
                    noise_curve_extended=noise_curve_extended,
                    uv_drift_from_material=uv_drift_from_material,
                    ui_canvas_inverse_scale=ui_canvas_inverse_scale,
                    local_scale_ui_px_hint=local_scale_ui_px_hint,
                    respect_color_module_enabled=respect_color_module_enabled,
                    material_tint=material_tint,
                    node_rotation=node_rotation,
                    warnings=warnings,
                )
            except Exception as exc:
                warnings.append(
                    f"action effect {eid} particle {pt_raw.get('node_name')} decode failed: "
                    f"{type(exc).__name__}: {exc}"
                )
                continue
            if not built:
                # build_particle_model already appended the reason (no material /
                # distortion shader) to the shared warnings list.
                continue
            model = built["model"]
            meta = built["meta"]
            pname2 = prefix + sanitize_particle_name(str(pt_raw.get("node_name") or "particle"))
            # `config.actionEffects[].particles` and the engine's particleByName
            # index are keyed by name: two prefabs with the same suffix (e.g.
            # `..._Touch1` from two families) would otherwise collide and one
            # group would silently replace the other.
            if pname2 in used_names:
                pname2 = f"{pname2}_e{eid}"
            used_names.add(pname2)
            model["name"] = pname2
            meta["action_effect"] = True
            meta["effect_id"] = eid
            meta["effect_prefab"] = pname
            meta["effect_order"] = int(effect_orders.get(eid, 0))
            meta["effect_animations"] = sorted(effect_anims.get(eid) or [])
            meta["raw_node_name"] = pt_raw.get("node_name")
            # Prefab-local z (prefab_walk's `ui_wz`): needed by scene_model to
            # sort same-EffectOrder action FX against the character by real
            # Unity local z (smaller z = closer to camera).  Preserve it in
            # meta; set only when the decoder actually recorded a value so old
            # cached scenes keep their legacy fallback.
            ui_wz = pt_raw.get("ui_wz")
            if isinstance(ui_wz, (int, float)) and not isinstance(ui_wz, bool):
                meta["ui_wz"] = float(ui_wz)
            result["particles"].append({"model": model, "meta": meta, "effect_id": eid})
            names.append(pname2)
        effect_groups[eid] = names

    bindings: dict[str, list[str]] = {}
    for eid, anims in effect_anims.items():
        pnames = effect_groups.get(eid) or []
        if not pnames:
            continue
        for anim in anims:
            bindings.setdefault(anim, [])
            for n in pnames:
                if n not in bindings[anim]:
                    bindings[anim].append(n)
    result["bindings"] = bindings
    result["effectOrders"] = {str(eid): int(order) for eid, order in sorted(effect_orders.items())}
    result["actionEffects"] = [
        {"animation": anim, "particles": bindings[anim]} for anim in sorted(bindings)
    ]
    return result
