"""S2 normalisation: decoded prefab scene -> canonical scene_model."""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

from .action_effects import build_action_effects
from .events_builder import (
    apply_phase_animations,
    build_events,
    collect_animation_names,
)
from .jsonc import load_jsonc
from ..decode.bundle_store import BundleStore
from ..decode.particle import animation_rotation_map, build_particle_model
from ..decode.pointer_textures import resolve_pointer_trail_textures
from ..decode.spine_unit import (
    animation_exists,
    animation_names_with_suffix,
    describe_sda,
    read_skel_bytes,
)
from ..sources.lua_source import LuaTableRepository

DEFAULT_PROFILE = {
    "canvas": {
        "width": 1700,
        "height": 750,
        "fov": 59.255924,
        "dpr": "auto",
        "antialias": False,
        "maxFps": 60,
        "fitAspect": "width",
        "cameraX": 0.0,
    },
    "calibration": {
        "zBase": -1520.0,
        "zStep": 10.0,
        "designOffset": {"x": 0.0, "y": 0.0},
        "origin": {"x": 0.0, "y": 0.0},
        "includeSprites": [],
        "excludeSprites": [],
        "includeLimitLayers": False,
        "zLayout": {},
        "mainSpineZ": -1000.0,
        "bgSpineZ": -1455.0,
    },
}

_SKIP_IMAGE_NAMES = {
    "image_up",
    "image_down",
    "image_left",
    "image_right",
    "image_lift",
    "image_top",
    "image_bottom",
}


def _deep_merge(base: dict[str, Any], extra: dict[str, Any]) -> dict[str, Any]:
    out = dict(base)
    for k, v in extra.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge(out[k], v)
        else:
            out[k] = v
    return out


def load_profile(
    slug: str,
    *,
    profiles_dir: Path,
    override_path: Path | str | None = None,
) -> dict[str, Any]:
    profile = json.loads(json.dumps(DEFAULT_PROFILE))
    base_template = profiles_dir / "base.config.template.json"
    if base_template.is_file():
        try:
            tpl = json.loads(base_template.read_text(encoding="utf-8-sig"))
            if isinstance(tpl, dict):
                profile["template"] = tpl
        except Exception:
            pass
    candidates: list[Path] = []
    if override_path:
        candidates.append(Path(override_path))
    candidates.append(profiles_dir / "overrides" / f"{slug}.json")
    for p in candidates:
        if p.is_file():
            data = load_jsonc(p)
            if isinstance(data, dict):
                profile = _deep_merge(profile, data)
                profile["_override_path"] = str(p)
                break
    return profile


def _s_at(z: float, fov: float, height: float) -> float:
    return 2.0 * abs(z) * math.tan(math.radians(fov / 2.0)) / height


def _candidates_for(selected: dict[str, Any]) -> list[str]:
    deps = list(selected.get("prefab_dependency_bundles") or [])
    if selected.get("prefab_bundles"):
        deps = list(selected.get("prefab_bundles")) + deps
    for x in (
        "03_prefabs/art_prefabs.ab",
        "03_prefabs/ui.ab",
        "15_shader/15_shader_base.ab",
        "05_images/common.ab",
    ):
        if x not in deps:
            deps.append(x)
    seen: set[str] = set()
    out: list[str] = []
    for d in deps:
        if d and d not in seen:
            seen.add(d)
            out.append(d)
    return out


def _spine_is_main(sp_raw: dict[str, Any]) -> bool:
    name = str(sp_raw.get("node_name") or "").lower()
    path = str(sp_raw.get("path") or "").lower()
    if not sp_raw.get("from_entity"):
        return False
    if "bg_" in name or "cloud" in name or "harmonious" in path:
        return False
    return "person" in name


def _slot_matches(mapping: dict[str, Any], keys: list[str]) -> Any:
    if not mapping:
        return None
    for k in keys:
        if k and k in mapping:
            return mapping[k]
    return None


def build_scene_model(
    store: BundleStore,
    raw_prefab: dict[str, Any],
    selected: dict[str, Any],
    catalog: dict[str, Any],
    repo: LuaTableRepository,
    profile: dict[str, Any],
    *,
    base_dir: Path,
) -> dict[str, Any]:
    canvas = dict(profile.get("canvas") or DEFAULT_PROFILE["canvas"])
    calib = dict(profile.get("calibration") or DEFAULT_PROFILE["calibration"])
    width = float(canvas.get("width", 1700))
    height = float(canvas.get("height", 750))
    fov = float(canvas.get("fov", 59.255924))
    camera_x = float(canvas.get("cameraX", 0.0))
    offset_x = float((calib.get("designOffset") or {}).get("x", 0.0))
    offset_y = float((calib.get("designOffset") or {}).get("y", 0.0))
    origin = calib.get("origin") or {}
    if "x" in origin or "y" in origin:
        origin_x = float(origin.get("x", 0.0))
        origin_y = float(origin.get("y", 0.0))
    else:
        origin_x, origin_y = camera_x, 0.0
    z_layout = calib.get("zLayout") or {}
    warnings: list[str] = list(raw_prefab.get("warnings") or [])
    unsupported: list[dict[str, Any]] = []
    include_sprites = set(calib.get("includeSprites") or [])
    exclude_sprites = set(calib.get("excludeSprites") or [])
    include_limit = bool(calib.get("includeLimitLayers", False))
    particle_schema = str(profile.get("particleSchema") or calib.get("particleSchema") or "legacy")
    extended_particles = particle_schema == "extended"
    renderer_style = str(
        profile.get("particleRendererStyle") or calib.get("particleRendererStyle") or "full"
    )
    particle_overrides = (
        calib.get("particleOverrides") if isinstance(calib.get("particleOverrides"), dict) else {}
    )
    noise_curve_extended = profile.get(
        "noiseCurveExtended", calib.get("noiseCurveExtended", extended_particles)
    )
    uv_drift_from_material = profile.get(
        "uvDriftFromMaterial", calib.get("uvDriftFromMaterial", not extended_particles)
    )
    omit_null_scene_mask = bool(
        profile.get("omitNullMaskScene", calib.get("omitNullMaskScene", False))
    )
    schema_overrides = profile.get("particleSchemaOverrides") or calib.get("particleSchemaOverrides") or {}
    emit_trail_field = bool(profile.get("particleTrailField", calib.get("particleTrailField", False)))
    shape_box_fields_all = bool(
        profile.get("shapeBoxFieldsAll", calib.get("shapeBoxFieldsAll", False))
    )

    def project(ui_x: float, ui_y: float, z: float) -> tuple[float, float, float]:
        s = _s_at(z, fov, height)
        return (
            origin_x + (ui_x + offset_x) * s,
            origin_y + (ui_y + offset_y) * s,
            s,
        )

    action_table = None
    try:
        action_table = repo.get_single("CfgSoulSpineActionTable.lua")
    except Exception:
        action_table = None

    # ---------------- events / actions --------------------------------
    control_id = selected.get("control_id")
    events_doc = {"schema": 1, "events": [], "warnings": []}
    if not profile.get("_override_path"):
        unsupported.append(
            {
                "feature": "per_skin_framing",
                "detail": "no profiles/overrides/<slug>.json; using default canvas/fov/fitAspect",
            }
        )
        warnings.append(
            "no per-skin profile override; canvas/fov/fitAspect use defaults and may not match project golden"
        )
    if control_id:
        try:
            events_doc = build_events(
                repo,
                catalog,
                int(control_id),
                profile,
                base_dir=base_dir,
                action_table=action_table if isinstance(action_table, dict) else None,
            )
            warnings.extend(events_doc.get("warnings") or [])
        except Exception as exc:
            warnings.append(f"event build failed: {type(exc).__name__}: {exc}")
    else:
        warnings.append("skin has no control_id; events.jsonc will be empty")

    # ---------------- bgm ---------------------------------------------
    bgm_info: dict[str, Any] = {}
    soul_res_id = selected.get("soul_res_id")
    if soul_res_id:
        try:
            tbl = repo.get_single("CfgSoulResTable.lua")
            row = tbl.get(int(soul_res_id)) if isinstance(tbl, dict) else None
            if isinstance(row, dict) and row.get("SpineBGM"):
                snd = repo.lookup_one("CfgSoundTable", int(row["SpineBGM"]))
                if isinstance(snd, dict) and snd.get("FileName"):
                    bgm_info = {
                        "sound_id": int(row["SpineBGM"]),
                        "file_name": str(snd["FileName"]),
                        "basename": Path(str(snd["FileName"])).name,
                        "loop": bool(snd.get("Loop", True)),
                    }
        except Exception as exc:
            warnings.append(f"BGM lookup failed: {type(exc).__name__}: {exc}")

    # ---------------- resolve spines (needed for phase-anim checks) ----
    spine_candidates = _candidates_for(selected)
    if store is not None and hasattr(store, "fallback_bundles"):
        for rel in store.fallback_bundles():
            if rel not in spine_candidates:
                spine_candidates.append(rel)
    spine_entries: list[dict[str, Any]] = []
    skel_bytes_by_name: dict[str, bytes] = {}
    for sp_raw in raw_prefab.get("spines") or []:
        sda = sp_raw.get("sda")
        if not sda or not sda.get("bundle") or not sda.get("pid"):
            warnings.append(f"spine node {sp_raw.get('path')} has no resolvable SDA")
            continue
        try:
            unit_info = describe_sda(store, sda["bundle"], int(sda["pid"]), spine_candidates)
        except Exception as exc:
            warnings.append(
                f"spine SDA resolve failed for {sp_raw.get('node_name')}: {type(exc).__name__}: {exc}"
            )
            continue
        skel_bytes = read_skel_bytes(store, unit_info)
        skel_name = unit_info["skeleton"]["name"]
        if not skel_name.lower().endswith(".skel"):
            skel_name = Path(skel_name).stem + ".skel"
        atlas_name = unit_info["atlas"]["name"]
        if not atlas_name.lower().endswith(".atlas"):
            atlas_name = Path(atlas_name).stem + ".atlas"
        animation = sp_raw.get("starting_animation")
        if not animation:
            animation = "idle" if animation_exists(skel_bytes, "idle") else "animation"
            if not animation_exists(skel_bytes, animation):
                animation = "idle"
        skel_bytes_by_name[skel_name] = skel_bytes
        sp_raw["_skel_name"] = skel_name
        spine_entries.append(
            {
                "raw": sp_raw,
                "unit_info": unit_info,
                "skeleton_name": skel_name,
                "atlas_name": atlas_name,
                "animation": animation,
                "is_main": _spine_is_main(sp_raw),
            }
        )
    if not any(s["is_main"] for s in spine_entries) and spine_entries:
        cand = next((s for s in spine_entries if s["raw"].get("from_entity")), spine_entries[0])
        cand["is_main"] = True

    # phaseAnimations for action families (e.g. S8 chat -> chat2_marry)
    subtitle = profile.get("config", {}).get("subtitle") if isinstance(profile.get("config"), dict) else None
    if not isinstance(subtitle, dict):
        subtitle = profile.get("subtitle") if isinstance(profile.get("subtitle"), dict) else {}
    families = subtitle.get("eventFamilies") if isinstance(subtitle.get("eventFamilies"), list) else []
    action_family = next((f for f in families if isinstance(f, dict) and f.get("matchSuffix")), None)
    if action_family and events_doc.get("events"):
        suffix = str(action_family.get("matchSuffix") or "")
        fam_id = str(action_family.get("id") or "")
        main_skel = next((s["skeleton_name"] for s in spine_entries if s["is_main"]), None)
        skel_raw = skel_bytes_by_name.get(main_skel or "", b"")
        skel_names = animation_names_with_suffix(skel_raw, suffix) if skel_raw else set()
        apply_phase_animations(
            events_doc["events"],
            action_table if isinstance(action_table, dict) else None,
            skel_names,
            fam_id,
            suffix,
            warnings,
        )

    # ---------------- z scheduling / textures --------------------------
    def _is_limit_image(im: dict[str, Any]) -> bool:
        return (
            bool(im.get("limit_edge"))
            or "layer_05_limit" in str(im.get("path") or "").lower()
            or str(im.get("node_name") or "").lower() in _SKIP_IMAGE_NAMES
        )

    def _texture_model(im: dict[str, Any], z: float) -> dict[str, Any] | None:
        sp = im.get("sprite") or {}
        sp_name = str(sp.get("name") or "")
        if not sp_name:
            return None
        wx, wy, s = project(float(im.get("ui_x", 0.0)), float(im.get("ui_y", 0.0)), z)
        model: dict[str, Any] = {
            "texture_name": sp_name + ".png",
            "sprite_name": sp_name,
            "bundle": sp.get("bundle"),
            "pid": sp.get("pid"),
            "width": round(float(im.get("ui_w", 0.0)) * s, 2),
            "height": round(float(im.get("ui_h", 0.0)) * s, 2),
            "position": {"x": round(wx, 2), "y": round(wy, 2), "z": z},
            "ui_rect": {
                "cx": float(im.get("ui_x", 0.0)),
                "cy": float(im.get("ui_y", 0.0)),
                "w": float(im.get("ui_w", 0.0)),
                "h": float(im.get("ui_h", 0.0)),
            },
            "node": im.get("node_name"),
            "order": im.get("order"),
            "dfs": im.get("dfs"),
            "image_seq": im.get("image_seq"),
            "active": bool(im.get("active", True)),
            "color": im.get("color"),
            "zdeg": im.get("zdeg", 0.0),
            "image_type": im.get("image_type", 0),
            "border": im.get("border"),
            "source_path": im.get("path"),
        }
        if im.get("limit_edge") and include_limit:
            model["limitEdge"] = im["limit_edge"]
        spin = float(im.get("spin_deg_per_sec", 0.0) or 0.0)
        if abs(spin) > 1e-9:
            model["spinDegPerSec"] = round(spin, 6)
        if bool(profile.get("emitTextureScaleX", calib.get("emitTextureScaleX", False))):
            model["scaleX"] = 1
        return model

    raw_images = sorted(
        raw_prefab.get("images") or [], key=lambda im: (im.get("order", 0), im.get("dfs", 0))
    )
    mode = str(z_layout.get("mode") or "legacy")
    textures: list[dict[str, Any]] = []
    spine_z_by_node: dict[str, float] = {}
    particle_z_by_slot: dict[str, float] = {}

    if mode == "draw_schedule":
        slots: list[dict[str, Any]] = []
        for im in raw_images:
            slots.append(
                {
                    "kind": "texture",
                    "order": int(im.get("order", 0) or 0),
                    "dfs": float(im.get("dfs", 0) or 0),
                    "item": im,
                    "id": f"texture:{im.get('sprite', {}).get('name')}:{im.get('node_name')}",
                    "keys": [
                        f"texture:{(im.get('sprite') or {}).get('name')}",
                        f"texture:{(im.get('sprite') or {}).get('name')}:{im.get('node_name')}",
                        str(im.get("node_name") or ""),
                    ],
                }
            )
        bg_spines = [s for s in raw_prefab.get("spines") or [] if not s.get("from_entity")]
        ent_spines = [s for s in raw_prefab.get("spines") or [] if s.get("from_entity")]
        for sp in bg_spines:
            skel = str(sp.get("_skel_name") or sp.get("node_name") or "")
            slots.append(
                {
                    "kind": "spine",
                    "order": int(sp.get("order", 0) or 0),
                    "dfs": float(sp.get("dfs", 0) or 0),
                    "item": sp,
                    "id": f"spine:{skel}",
                    "keys": [f"spine:{skel}", str(sp.get("node_name") or "")],
                }
            )
        spine_order = z_layout.get("spineOrder") if isinstance(z_layout.get("spineOrder"), list) else []
        spine_order_idx = {str(x): i for i, x in enumerate(spine_order)}
        point_order = int((raw_prefab.get("point_root") or {}).get("order", 3) or 3)
        for idx, sp in enumerate(ent_spines):
            skel = str(sp.get("_skel_name") or sp.get("node_name") or "")
            node = str(sp.get("node_name") or "")
            sub_idx = spine_order_idx.get(skel)
            if sub_idx is None:
                sub_idx = spine_order_idx.get(node)
            if sub_idx is None:
                sub_idx = idx
            slots.append(
                {
                    "kind": "spine",
                    "order": point_order,
                    "dfs": float(sub_idx),
                    "item": sp,
                    "id": f"spine:{skel}",
                    "keys": [f"spine:{skel}", node],
                }
            )
        for pt in raw_prefab.get("particles") or []:
            node = str(pt.get("node_name") or "")
            slots.append(
                {
                    "kind": "particle",
                    "order": int(pt.get("order", 0) or 0),
                    "dfs": float(pt.get("dfs", 0) or 0),
                    "item": pt,
                    "id": f"particle:{node}",
                    "keys": [f"particle:{node}", node],
                }
            )
        slots.sort(key=lambda x: (x["order"], x["dfs"]))
        start = float(z_layout.get("start", -1520.0))
        step = float(z_layout.get("step", 10.0))
        fixed_z = z_layout.get("fixedZ") if isinstance(z_layout.get("fixedZ"), dict) else {}
        fixed_ids = set(str(x) for x in (z_layout.get("fixedIds") or []))
        rank = 0
        final_seq: list[dict[str, Any]] = []
        for slot in slots:
            val = _slot_matches(fixed_z, slot["keys"] + [slot["id"]])
            is_fixed = val is not None or any(k in fixed_ids for k in [slot["id"]] + slot["keys"])
            if is_fixed and val is not None:
                z = float(val)
            else:
                z = start + step * rank
                rank += 1
            slot["z"] = z
            final_seq.append(slot)
            if slot["kind"] == "texture":
                im = slot["item"]
                sp_name = str((im.get("sprite") or {}).get("name") or "")
                is_limit = _is_limit_image(im)
                if is_limit and not include_limit:
                    continue
                if not im.get("active", True) and sp_name not in include_sprites:
                    continue
                if sp_name in exclude_sprites:
                    continue
                tm = _texture_model(im, z)
                if tm:
                    textures.append(tm)
            elif slot["kind"] == "spine":
                spine_z_by_node[str(slot["item"].get("node_name") or "")] = z
            elif slot["kind"] == "particle":
                particle_z_by_slot[str(slot["item"].get("node_name") or "")] = z
        last_seq_z = start + step * (rank - 1) if rank > 0 else start
    else:
        texture_z_base = float(calib.get("zBase", -1520.0))
        texture_z_step = float(calib.get("zStep", 10.0))
        for im in raw_images:
            sp_name = str((im.get("sprite") or {}).get("name") or "")
            if not sp_name:
                continue
            is_limit = _is_limit_image(im)
            if is_limit and not include_limit:
                continue
            is_active = bool(im.get("active", True))
            if sp_name in exclude_sprites:
                continue
            if not is_active and sp_name not in include_sprites:
                continue
            seq = int(im.get("image_seq", 0))
            z = texture_z_base + texture_z_step * (seq - 1)
            tm = _texture_model(im, z)
            if tm:
                textures.append(tm)
        last_seq_z = min((t["position"]["z"] for t in textures), default=texture_z_base)
    if not textures:
        warnings.append("no texture layers were extracted")
    last_texture_z = min(
        (t["position"]["z"] for t in textures), default=float(calib.get("zBase", -1520.0))
    )

    # ---------------- build final spines -------------------------------
    spines: list[dict[str, Any]] = []
    for entry in spine_entries:
        sp_raw = entry["raw"]
        skel_name = entry["skeleton_name"]
        z = spine_z_by_node.get(str(sp_raw.get("node_name") or ""))
        if z is None:
            spine_z_map = z_layout.get("spine") if isinstance(z_layout.get("spine"), dict) else {}
            z = _slot_matches(spine_z_map, [skel_name, str(sp_raw.get("node_name") or "")])
            if z is None:
                z = float(calib.get("mainSpineZ", -1000.0)) if entry["is_main"] else float(
                    calib.get("bgSpineZ", -1455.0)
                )
        z = float(z)
        s = _s_at(z, fov, height)
        mult = 100.0 if sp_raw.get("is_graphic") else 1.0
        sda_scale = float(entry["unit_info"].get("scale", 0.01) or 0.01)
        ui_per_spine = abs(float(sp_raw.get("wsx", 1.0))) * sda_scale * mult
        scale = ui_per_spine * s
        wx, wy, _ = project(float(sp_raw.get("ui_x", 0.0)), float(sp_raw.get("ui_y", 0.0)), z)
        spines.append(
            {
                "skeletonFileName": skel_name,
                "atlasFileName": entry["atlas_name"],
                "animationName": entry["animation"],
                "scale": round(scale, 6),
                "position": {"x": round(wx, 4), "y": round(wy, 4), "z": z},
                "is_main": bool(entry["is_main"]),
                "is_graphic": bool(sp_raw.get("is_graphic")),
                "node": sp_raw.get("node_name"),
                "path": sp_raw.get("path"),
                "order": sp_raw.get("order"),
                "dfs": sp_raw.get("dfs"),
                "flip_x": bool(sp_raw.get("flip_x")),
                "flip_y": bool(sp_raw.get("flip_y")),
                "ui_per_spine": ui_per_spine,
                "ui_x": float(sp_raw.get("ui_x", 0.0)),
                "ui_y": float(sp_raw.get("ui_y", 0.0)),
                "sda_scale": sda_scale,
                "unit_info": entry["unit_info"],
                "node_name": sp_raw.get("node_name"),
                "skel_animations": {"idle": animation_exists(skel_bytes_by_name.get(skel_name, b""), "idle")},
            }
        )
    spines.sort(key=lambda sp: (0 if sp["is_main"] else 1, sp.get("order", 0) or 0, sp.get("dfs", 0) or 0))

    # ---------------- legacy animation group rotation ------------------
    anim_node_paths: list[tuple[str, str, float]] = []
    for anim_raw in raw_prefab.get("animations") or []:
        deg_map = animation_rotation_map(store, anim_raw, spine_candidates)
        anim_path = anim_raw.get("path") or ""
        for rel_path, deg in deg_map.items():
            full = f"{anim_path}/{rel_path}" if rel_path else anim_path
            anim_node_paths.append((full, anim_raw.get("node_name") or "", float(deg)))

    mat_cache: dict[str, Any] = {}

    def _apply_particle_overrides(model: dict[str, Any], name: str) -> None:
        ov = particle_overrides.get(name)
        if not isinstance(ov, dict):
            return
        for k, v in ov.items():
            if not str(k).startswith("_"):
                model[k] = v

    def _finalize_particle(
        model: dict[str, Any],
        meta: dict[str, Any],
        z: float,
        raw_pt: dict[str, Any],
    ) -> dict[str, Any]:
        s = _s_at(z, fov, height)
        wx, wy, _ = project(float(raw_pt.get("ui_x", 0.0)), float(raw_pt.get("ui_y", 0.0)), z)
        model["unitScale"] = round(s, 6)
        model["position"] = {"x": round(wx, 2), "y": round(wy, 2), "z": z}
        p_path = str(raw_pt.get("path") or "")
        for anim_path, _node, deg in anim_node_paths:
            if p_path == anim_path or p_path.startswith(anim_path + "/"):
                gr: dict[str, Any] = {"pivotX": 0.0, "pivotY": 0.0, "degPerSec": round(deg, 6)}
                if int((model.get("renderer") or {}).get("alignment", 0)) == 2:
                    gr["rotateSelf"] = True
                model["groupRotation"] = gr
                break
        _apply_particle_overrides(model, str(model.get("name") or ""))
        meta = dict(meta)
        meta["z"] = z
        meta["ui_x"] = float(raw_pt.get("ui_x", 0.0))
        meta["ui_y"] = float(raw_pt.get("ui_y", 0.0))
        return {"model": model, "meta": meta}

    particle_models: list[dict[str, Any]] = []
    particle_group_layout = (
        z_layout.get("particleGroups") if isinstance(z_layout.get("particleGroups"), dict) else {}
    )
    group_counts: dict[str, int] = {}
    for pt_raw in raw_prefab.get("particles") or []:
        raw_node_name = str(pt_raw.get("node_name") or "")
        schema_override = str(schema_overrides.get(raw_node_name, "") or "")
        item_extended = (
            schema_override == "extended"
            if schema_override in ("legacy", "extended")
            else extended_particles
        )
        try:
            built = build_particle_model(
                store,
                pt_raw,
                spine_candidates,
                material_cache=mat_cache,
                extended=item_extended,
                renderer_style=renderer_style,
                noise_curve_extended=noise_curve_extended,
                uv_drift_from_material=uv_drift_from_material,
                emit_trail_field=emit_trail_field,
                shape_box_fields_all=shape_box_fields_all,
            )
        except Exception as exc:
            warnings.append(
                f"particle {pt_raw.get('node_name')} decode failed: {type(exc).__name__}: {exc}"
            )
            continue
        if not built:
            continue
        model = dict(built["model"])
        meta = built["meta"]
        if omit_null_scene_mask and model.get("maskFileName") is None:
            model.pop("maskFileName", None)
        tex_aliases = calib.get("textureAliases") or {}
        for key, fkey in (("main_texture", "textureFileName"), ("mask_texture", "maskFileName")):
            tex = meta.get(key)
            if isinstance(tex, dict):
                tname = str(tex.get("name") or "")
                if tname in tex_aliases:
                    alias = str(tex_aliases[tname])
                    tex["name"] = alias
                    model[fkey] = alias + ".png"
        name = str(model.get("name") or "")
        z = particle_z_by_slot.get(name)
        if z is None:
            order_key = str(pt_raw.get("order", 0))
            idx = group_counts.get(order_key, 0)
            group_counts[order_key] = idx + 1
            layout = particle_group_layout.get(order_key)
            if isinstance(layout, dict):
                z = float(layout.get("start", -1450.0)) + float(layout.get("step", 0.5)) * idx
            else:
                z = last_texture_z + 1.0 + idx
        particle_models.append(_finalize_particle(model, meta, float(z), pt_raw))

    # ---------------- action effects -----------------------------------
    action_info = build_action_effects(
        store,
        catalog,
        repo,
        int(control_id) if control_id else None,
        spine_candidates,
        extended=extended_particles,
        renderer_style=renderer_style,
        material_cache=mat_cache,
        noise_curve_extended=noise_curve_extended,
        uv_drift_from_material=uv_drift_from_material,
    )
    warnings.extend(action_info.get("warnings") or [])
    action_particles = action_info.get("particles") or []
    for item in action_particles:
        if item["model"].get("maskFileName") is None:
            item["model"].pop("maskFileName", None)
    if action_particles:
        ap_cfg = z_layout.get("actionParticles") if isinstance(z_layout.get("actionParticles"), dict) else {}
        ap_mode = str(ap_cfg.get("mode") or "append")
        order_list = [str(x) for x in (ap_cfg.get("order") or [])]
        by_name = {str(p["model"].get("name") or ""): p for p in action_particles}
        ordered: list[dict[str, Any]] = []
        if order_list:
            for n in order_list:
                if n in by_name:
                    ordered.append(by_name.pop(n))
            ordered.extend(
                p for p in action_particles if str(p["model"].get("name")) in by_name
            )
        else:
            ordered = list(action_particles)
        if ap_mode == "anchor":
            anchor = str(ap_cfg.get("anchor") or "")
            base_z = None
            for sp in spines:
                if (
                    sp["skeletonFileName"] == anchor
                    or sp.get("node_name") == anchor
                    or sp.get("node") == anchor
                ):
                    base_z = sp["position"]["z"]
                    break
            if base_z is None:
                base_z = float(calib.get("mainSpineZ", -1000.0))
            off = float(ap_cfg.get("offset", 1.0))
            step = float(ap_cfg.get("step", 0.1))
            for idx, item in enumerate(ordered):
                z = float(base_z) + off + step * idx
                raw_pt = {
                    "ui_x": float(item["meta"].get("ui_x", 0.0)),
                    "ui_y": float(item["meta"].get("ui_y", 0.0)),
                    "path": str(item["meta"].get("path") or ""),
                    "node_name": item["model"].get("name"),
                    "local_zdeg": item["meta"].get("local_zdeg", 0.0),
                }
                particle_models.append(_finalize_particle(item["model"], item["meta"], z, raw_pt))
        else:
            start_z = last_seq_z
            step = float(ap_cfg.get("step", z_layout.get("step", 10.0)))
            for idx, item in enumerate(ordered):
                z = start_z + step * (idx + 1)
                raw_pt = {
                    "ui_x": float(item["meta"].get("ui_x", 0.0)),
                    "ui_y": float(item["meta"].get("ui_y", 0.0)),
                    "path": str(item["meta"].get("path") or ""),
                    "node_name": item["model"].get("name"),
                    "local_zdeg": item["meta"].get("local_zdeg", 0.0),
                }
                particle_models.append(_finalize_particle(item["model"], item["meta"], z, raw_pt))
        if order_list:
            order_idx = {n: i for i, n in enumerate(order_list)}
            for ae in action_info.get("actionEffects") or []:
                plist = ae.get("particles") if isinstance(ae, dict) else None
                if isinstance(plist, list):
                    ae["particles"] = sorted(
                        plist, key=lambda n: (order_idx.get(str(n), 10**9), str(n))
                    )

    # ---------------- pointerTrail source textures ---------------------
    existing_textures: dict[str, dict[str, Any]] = {}
    for pt in particle_models:
        meta = pt.get("meta") or {}
        for key in ("main_texture", "mask_texture"):
            tex = meta.get(key)
            if isinstance(tex, dict) and tex.get("name"):
                existing_textures[str(tex["name"]).lower()] = dict(tex)
    extra_textures = resolve_pointer_trail_textures(
        store, profile, existing_textures, spine_candidates, warnings
    )

    scene = {
        "schema": 1,
        "skin_key": selected.get("skin_key") or selected.get("slug"),
        "slug": selected.get("slug") or selected.get("skin_key"),
        "display_name": selected.get("display_name"),
        "dress_id": selected.get("dress_id"),
        "runtime": selected.get("runtime"),
        "control_id": control_id,
        "soul_res_id": soul_res_id,
        "canvas": {
            "width": int(width),
            "height": int(height),
            "fov": fov,
            "cameraX": camera_x,
            "dpr": canvas.get("dpr", "auto"),
            "antialias": bool(canvas.get("antialias", False)),
            "maxFps": canvas.get("maxFps", 60),
            "fitAspect": canvas.get("fitAspect", "width"),
        },
        "calibration": calib,
        "textures": textures,
        "spines": spines,
        "particles": particle_models,
        "actionEffects": action_info.get("actionEffects") or [],
        "extra_textures": extra_textures,
        "events": events_doc,
        "bgm": bgm_info,
        "required_animations": collect_animation_names(events_doc.get("events") or []),
        "prefab": {
            "path": raw_prefab.get("prefab_path"),
            "bundle": raw_prefab.get("prefab_bundle"),
            "root_pid": raw_prefab.get("root_pid"),
        },
        "warnings": warnings,
        "unsupported": unsupported,
    }
    return scene
