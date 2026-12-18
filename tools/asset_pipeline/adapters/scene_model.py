"""S2 normalisation: decoded prefab scene -> canonical scene_model."""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

from .events_builder import build_events, collect_animation_names
from .jsonc import load_jsonc
from ..decode.bundle_store import BundleStore
from ..decode.particle import animation_rotation_map, build_particle_model
from ..decode.spine_unit import animation_exists, describe_sda, read_skel_bytes
from ..errors import PipelineError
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
        "zLayout": {},
        "mainSpineZ": -1000.0,
        "bgSpineZ": -1455.0,
    },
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

    def project(ui_x: float, ui_y: float, z: float) -> tuple[float, float, float]:
        s = _s_at(z, fov, height)
        return (
            origin_x + (ui_x + offset_x) * s,
            origin_y + (ui_y + offset_y) * s,
            s,
        )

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
        ctrl_row = ((catalog.get("controllers") or {}).get(str(control_id)) or {}).get("fields") or {}
        if ctrl_row.get("MarryAction"):
            unsupported.append(
                {
                    "feature": "action_families_marry",
                    "detail": "controller has MarryAction; P1 does not yet project phaseAnimations/eventFamilies",
                }
            )
            warnings.append(
                "controller defines MarryAction; marry-phase animations/events are not generated in P1"
            )
    if control_id:
        try:
            events_doc = build_events(
                repo,
                catalog,
                int(control_id),
                profile,
                base_dir=base_dir,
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

    # ---------------- images ------------------------------------------
    include_sprites = set(calib.get("includeSprites") or [])
    exclude_sprites = set(calib.get("excludeSprites") or [])
    raw_images = sorted(raw_prefab.get("images") or [], key=lambda im: (im.get("order", 0), im.get("dfs", 0)))
    texture_z_base = float(calib.get("zBase", -1520.0))
    texture_z_step = float(calib.get("zStep", 10.0))
    textures: list[dict[str, Any]] = []
    for im in raw_images:
        sp = im.get("sprite") or {}
        sp_name = str(sp.get("name") or "")
        if not sp_name:
            continue
        is_active = bool(im.get("active", True))
        if sp_name in exclude_sprites:
            continue
        if not is_active and sp_name not in include_sprites:
            continue
        seq = int(im.get("image_seq", 0))
        z = texture_z_base + texture_z_step * (seq - 1)
        wx, wy, s = project(float(im.get("ui_x", 0.0)), float(im.get("ui_y", 0.0)), z)
        tw = float(im.get("ui_w", 0.0)) * s
        th = float(im.get("ui_h", 0.0)) * s
        textures.append(
            {
                "texture_name": sp_name + ".png",
                "sprite_name": sp_name,
                "bundle": sp.get("bundle"),
                "pid": sp.get("pid"),
                "width": round(tw, 2),
                "height": round(th, 2),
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
                "image_seq": seq,
                "active": is_active,
                "color": im.get("color"),
                "zdeg": im.get("zdeg", 0.0),
                "image_type": im.get("image_type", 0),
                "border": im.get("border"),
                "source_path": im.get("path"),
            }
        )
    if not textures:
        warnings.append("no texture layers were extracted")
    last_texture_z = min((t["position"]["z"] for t in textures), default=texture_z_base)

    # ---------------- spines ------------------------------------------
    spine_z_map = z_layout.get("spine") or {}
    main_spine_z = float(calib.get("mainSpineZ", -1000.0))
    bg_spine_z = float(calib.get("bgSpineZ", -1455.0))
    spines: list[dict[str, Any]] = []
    for sp_raw in raw_prefab.get("spines") or []:
        sda = sp_raw.get("sda")
        if not sda or not sda.get("bundle") or not sda.get("pid"):
            warnings.append(f"spine node {sp_raw.get('path')} has no resolvable SDA")
            continue
        try:
            unit_info = describe_sda(store, sda["bundle"], int(sda["pid"]), _candidates_for(selected))
        except Exception as exc:
            warnings.append(f"spine SDA resolve failed for {sp_raw.get('node_name')}: {type(exc).__name__}: {exc}")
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
        is_main = bool(sp_raw.get("from_entity"))
        z = spine_z_map.get(skel_name)
        if z is None:
            z = main_spine_z if is_main else bg_spine_z
        z = float(z)
        s = _s_at(z, fov, height)
        mult = 100.0 if sp_raw.get("is_graphic") else 1.0
        sda_scale = float(unit_info.get("scale", 0.01) or 0.01)
        ui_per_spine = abs(float(sp_raw.get("wsx", 1.0))) * sda_scale * mult
        scale = ui_per_spine * s
        wx, wy, _ = project(float(sp_raw.get("ui_x", 0.0)), float(sp_raw.get("ui_y", 0.0)), z)
        spines.append(
            {
                "skeletonFileName": skel_name,
                "atlasFileName": atlas_name,
                "animationName": animation,
                "scale": round(scale, 6),
                "position": {"x": round(wx, 4), "y": round(wy, 4), "z": z},
                "is_main": is_main,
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
                "unit_info": unit_info,
                "skel_animations": {
                    "idle": animation_exists(skel_bytes, "idle"),
                },
            }
        )
    spines.sort(key=lambda sp: (0 if sp["is_main"] else 1, sp.get("order", 0), sp.get("dfs", 0)))

    # ---------------- particles ---------------------------------------
    anim_deg_map: dict[str, float] = {}
    anim_node_paths: list[tuple[str, str, float]] = []
    for anim_raw in raw_prefab.get("animations") or []:
        deg_map = animation_rotation_map(store, anim_raw, _candidates_for(selected))
        anim_path = anim_raw.get("path") or ""
        for rel_path, deg in deg_map.items():
            full = f"{anim_path}/{rel_path}" if rel_path else anim_path
            anim_node_paths.append((full, anim_raw.get("node_name") or "", float(deg)))
            anim_deg_map[full] = float(deg)
    particle_group_layout = z_layout.get("particleGroups") or {}
    particle_models: list[dict[str, Any]] = []
    mat_cache: dict[str, Any] = {}
    group_counts: dict[str, int] = {}
    for pt_raw in raw_prefab.get("particles") or []:
        try:
            built = build_particle_model(store, pt_raw, _candidates_for(selected), material_cache=mat_cache)
        except Exception as exc:
            warnings.append(f"particle {pt_raw.get('node_name')} decode failed: {type(exc).__name__}: {exc}")
            continue
        if not built:
            continue
        model = dict(built["model"])
        meta = built["meta"]
        tex_aliases = calib.get("textureAliases") or {}
        for key, fkey in (("main_texture", "textureFileName"), ("mask_texture", "maskFileName")):
            tex = meta.get(key)
            if isinstance(tex, dict):
                tname = str(tex.get("name") or "")
                if tname in tex_aliases:
                    alias = str(tex_aliases[tname])
                    tex["name"] = alias
                    model[fkey] = alias + ".png"
        order_key = str(pt_raw.get("order", 0))
        idx = group_counts.get(order_key, 0)
        group_counts[order_key] = idx + 1
        layout = particle_group_layout.get(order_key)
        if isinstance(layout, dict):
            z = float(layout.get("start", -1450.0)) + float(layout.get("step", 0.5)) * idx
        else:
            # generic fallback: place overlays just after the last background layer
            z = last_texture_z + 1.0 + idx
        s = _s_at(z, fov, height)
        wx, wy, _ = project(float(pt_raw.get("ui_x", 0.0)), float(pt_raw.get("ui_y", 0.0)), z)
        model["unitScale"] = round(s, 6)
        model["position"] = {"x": round(wx, 2), "y": round(wy, 2), "z": z}
        # legacy Animation parent rotation -> groupRotation
        p_path = str(pt_raw.get("path") or "")
        for anim_path, _node, deg in anim_node_paths:
            if p_path == anim_path or p_path.startswith(anim_path + "/"):
                gr: dict[str, Any] = {"pivotX": 0.0, "pivotY": 0.0, "degPerSec": round(deg, 6)}
                if int((model.get("renderer") or {}).get("alignment", 0)) == 2:
                    gr["rotateSelf"] = True
                model["groupRotation"] = gr
                break
        # Keep golden key order where renderer sits near the end for non-mesh particles
        meta = dict(meta)
        meta["z"] = z
        meta["ui_x"] = float(pt_raw.get("ui_x", 0.0))
        meta["ui_y"] = float(pt_raw.get("ui_y", 0.0))
        particle_models.append({"model": model, "meta": meta})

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


def _candidates_for(selected: dict[str, Any]) -> list[str]:
    deps = list(selected.get("prefab_dependency_bundles") or [])
    if selected.get("prefab_bundles"):
        deps = list(selected.get("prefab_bundles")) + deps
    # common fallbacks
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
