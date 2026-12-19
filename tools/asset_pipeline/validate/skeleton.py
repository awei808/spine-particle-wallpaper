"""Structural + skeleton/animation validation for a generated WE project."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from ..adapters.events_builder import collect_animation_names, collect_voice_files
from ..adapters.jsonc import load_jsonc
from ..decode.spine_unit import animation_exists


def validate_project(project_dir: Path | str) -> dict[str, Any]:
    project = Path(project_dir)
    assets = project / "assets" if (project / "assets").is_dir() else project
    errors: list[str] = []
    warnings: list[str] = []
    report: dict[str, Any] = {
        "project": str(project),
        "assets": str(assets),
        "errors": errors,
        "warnings": warnings,
        "checks": {},
    }
    config_path = assets / "config.json"
    events_path = assets / "events.jsonc"
    if not config_path.is_file():
        errors.append(f"missing config.json: {config_path}")
        return report
    try:
        cfg = json.loads(config_path.read_text(encoding="utf-8-sig"))
    except Exception as exc:
        errors.append(f"config.json parse error: {exc}")
        return report
    if not events_path.is_file():
        errors.append(f"missing events.jsonc: {events_path}")
        events: list[dict[str, Any]] = []
    else:
        try:
            events_doc = load_jsonc(events_path)
            events = events_doc.get("events") or []
        except Exception as exc:
            errors.append(f"events.jsonc parse error: {exc}")
            events = []

    # mesh files
    missing_mesh_files: list[str] = []
    skels: dict[str, Path] = {}
    textures: set[str] = set()
    for m in cfg.get("meshes") or []:
        t = m.get("type")
        if t == "texture":
            fname = m.get("textureFileName")
            textures.add(fname)
            if fname and not (assets / fname).is_file():
                missing_mesh_files.append(fname)
        elif t == "spine":
            for key in ("skeletonFileName", "atlasFileName"):
                fname = m.get(key)
                if fname and not (assets / fname).is_file():
                    missing_mesh_files.append(fname)
                if key == "skeletonFileName" and fname:
                    skels[fname] = assets / fname
        elif t == "particle":
            for key in ("textureFileName", "maskFileName"):
                fname = m.get(key)
                if fname:
                    textures.add(fname)
                    if not (assets / fname).is_file():
                        missing_mesh_files.append(fname)
    if missing_mesh_files:
        errors.append(f"missing mesh asset files: {sorted(set(missing_mesh_files))}")
    report["checks"]["mesh_files"] = {"missing": sorted(set(missing_mesh_files)), "skels": sorted(skels)}

    # skeleton animation existence
    required_anims = collect_animation_names(events)
    anim_report: dict[str, Any] = {}
    all_ok = True
    skel_bytes = {}
    for name, path in skels.items():
        if path.is_file():
            skel_bytes[name] = path.read_bytes()
    for anim in required_anims:
        found_in = [name for name, raw in skel_bytes.items() if animation_exists(raw, anim)]
        anim_report[anim] = found_in
        if not found_in:
            all_ok = False
            errors.append(f"skeleton animation not found in any .skel: {anim}")
    report["checks"]["animations"] = {"required": required_anims, "found_in": anim_report, "ok": all_ok}

    # pointerTrail textures
    pt = cfg.get("pointerTrail")
    pt_missing: list[str] = []
    pt_files: list[str] = []
    if isinstance(pt, dict) and pt.get("enabled"):
        for em in pt.get("emitters") or []:
            fname = em.get("textureFileName") if isinstance(em, dict) else None
            if not fname:
                continue
            pt_files.append(fname)
            if not (assets / fname).is_file():
                pt_missing.append(fname)
        if pt_missing:
            errors.append(f"missing pointerTrail textures: {sorted(set(pt_missing))}")
    report["checks"]["pointerTrail"] = {
        "enabled": bool(isinstance(pt, dict) and pt.get("enabled")),
        "files": pt_files,
        "missing": sorted(set(pt_missing)),
    }

    # framework UI skin image (e.g. bubble_frame.png) referenced by subtitle.skin
    # (legacy top-level subtitle.image is still accepted by voiceBubble.ts)
    sub = cfg.get("subtitle") if isinstance(cfg.get("subtitle"), dict) else {}
    skin = sub.get("skin") if isinstance(sub, dict) else None
    skin_image = skin.get("image") if isinstance(skin, dict) else None
    if not skin_image and isinstance(sub, dict):
        legacy_image = sub.get("image")
        if isinstance(legacy_image, str) and legacy_image:
            skin_image = legacy_image
    skin_missing = False
    if isinstance(skin_image, str) and skin_image:
        skin_missing = not ((assets / Path(skin_image).name).is_file() or (assets / skin_image).is_file())
        if skin_missing:
            errors.append(f"missing UI skin image: {skin_image}")
    elif isinstance(cfg.get("subtitle"), dict) and sub.get("enabled", True) is not False:
        # createVoiceBubble() returns null when no image is configured, which
        # silently disables subtitles; surface it as a validation error.
        skin_missing = True
        errors.append("subtitle.skin.image is missing (subtitle bubble disabled)")
    report["checks"]["uiSkin"] = {"image": skin_image, "exists": not skin_missing}

    # voice / bgm existence
    voices = collect_voice_files(events)
    missing_voices = []
    for v in voices:
        base = Path(v.replace("\\", "/")).name
        if not (assets / "voice" / base).is_file() and not (assets / v).is_file():
            missing_voices.append(v)
    if missing_voices:
        errors.append(f"missing voice files: {sorted(set(missing_voices))}")
    report["checks"]["voices"] = {"count": len(voices), "missing": sorted(set(missing_voices))}
    bgm_cfg = cfg.get("bgm") or {}
    bgm = bgm_cfg.get("file")
    bgm_enabled = bool(bgm_cfg.get("enabled", False))
    bgm_ok = bool(bgm and (assets / "bgm" / bgm).is_file())
    if bgm_enabled and not bgm_ok:
        errors.append(f"missing bgm file: {bgm}")
    report["checks"]["bgm"] = {"file": bgm, "enabled": bgm_enabled, "exists": bgm_ok}

    # event sanity
    if not events:
        errors.append("events.jsonc has 0 events")
    report["checks"]["events"] = {"count": len(events)}

    report["ok"] = not errors
    return report
