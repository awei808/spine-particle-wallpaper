"""Structural + skeleton/animation validation for a generated WE project.

Everything checked here is something the engine cannot recover from on its own:
a mesh file that is not there, an animation name the skeleton does not have
(the Spine runtime throws on unknown names — the idle track of a spine mesh
takes the whole layer down, a touch action is silently dropped by `touch.ts`),
a particle referenced by ``actionEffects`` but never projected, or a project
whose only spine layers all deny being the character (touch would be dead).
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from PIL import Image

from ..adapters.events_builder import collect_animation_names, collect_voice_files
from ..adapters.jsonc import load_jsonc
from ..decode.spine_unit import animation_exists, parse_atlas_pages


def _read_json(path: Path) -> dict[str, Any] | None:
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except Exception:
        return None
    return data if isinstance(data, dict) else None


def _has(skel_raw: bytes, name: Any) -> bool:
    return isinstance(name, str) and animation_exists(skel_raw, name)


def _action_projection(anim: Any, suffix: str) -> str | None:
    """``animation`` as the engine renames it for an action family with ``matchSuffix``."""
    if not isinstance(anim, str) or not anim or not suffix:
        return None
    return anim if anim.endswith(suffix) else anim + suffix


def validate_project(project_dir: Path | str, *, audio_resolved: bool | None = None) -> dict[str, Any]:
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

    # projection (top-level config.json): omitted = legacy perspective; only
    # the two documented values are valid (mirrors frameGeometry.resolveProjection).
    projection_present = "projection" in cfg
    projection = cfg.get("projection")
    projection_ok = not projection_present or (
        isinstance(projection, str)
        and projection in ("perspective", "orthographic")
    )
    if not projection_ok:
        errors.append(
            f"invalid config.projection: {projection!r} "
            '(must be "perspective" or "orthographic")'
        )
    report["checks"]["projection"] = {
        "present": projection_present,
        "value": projection if projection_present else None,
        "effective": "orthographic" if projection == "orthographic" else "perspective",
        "ok": projection_ok,
    }

    # ---- audio: only judge files the projector was asked to produce -------
    manifest = _read_json(project / "project_manifest.json") or {}
    if audio_resolved is None:
        audio_resolved = bool(manifest.get("audio_resolved", True)) if manifest else True
    report["audio_resolved"] = bool(audio_resolved)

    # mesh files
    missing_mesh_files: list[str] = []
    skels: dict[str, Path] = {}
    textures: set[str] = set()
    particle_names: set[str] = set()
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
            if isinstance(m.get("name"), str) and m["name"]:
                particle_names.add(m["name"])
            particle_tex: list[str] = []
            for key in ("textureFileName", "maskFileName", "mask02FileName"):
                fname = m.get(key)
                if isinstance(fname, str) and fname:
                    particle_tex.append(fname)
            raodong = m.get("raodong") if isinstance(m.get("raodong"), dict) else {}
            if isinstance(raodong, dict):
                rd_tex = raodong.get("textureFileName")
                if isinstance(rd_tex, str) and rd_tex:
                    particle_tex.append(rd_tex)
            dissolve = m.get("dissolve") if isinstance(m.get("dissolve"), dict) else {}
            if isinstance(dissolve, dict):
                ds_tex = dissolve.get("textureFileName")
                if isinstance(ds_tex, str) and ds_tex:
                    particle_tex.append(ds_tex)
            trail = m.get("trail") if isinstance(m.get("trail"), dict) else {}
            if isinstance(trail, dict):
                for key in ("textureFileName", "maskFileName", "mask02FileName"):
                    tf = trail.get(key)
                    if isinstance(tf, str) and tf:
                        particle_tex.append(tf)
                trail_rd = trail.get("raodong") if isinstance(trail.get("raodong"), dict) else {}
                if isinstance(trail_rd, dict):
                    tr_tex = trail_rd.get("textureFileName")
                    if isinstance(tr_tex, str) and tr_tex:
                        particle_tex.append(tr_tex)
            for fname in particle_tex:
                textures.add(fname)
                if not (assets / fname).is_file():
                    missing_mesh_files.append(fname)
    if missing_mesh_files:
        errors.append(f"missing mesh asset files: {sorted(set(missing_mesh_files))}")
    report["checks"]["mesh_files"] = {"missing": sorted(set(missing_mesh_files)), "skels": sorted(skels)}

    # ---- atlas page `size:` must match the PNG the runtime samples --------
    # Unity's NPOT import (ToNearest) resizes an atlas PNG to POT dimensions
    # without rewriting the .atlas text, while the engine (`TextureAtlas.ts`)
    # overwrites the page size with the REAL image dimensions before computing
    # UVs.  A mismatch therefore silently samples wrong regions (character
    # torn into rectangular texture fragments) — the engine cannot repair it.
    atlas_page_checks: list[dict[str, Any]] = []
    atlas_page_mismatches: list[str] = []
    seen_atlas_pages: set[tuple[str, str]] = set()
    for m in cfg.get("meshes") or []:
        if m.get("type") != "spine":
            continue
        atlas_fname = m.get("atlasFileName")
        if not isinstance(atlas_fname, str) or not atlas_fname:
            continue
        atlas_path = assets / atlas_fname
        if not atlas_path.is_file():
            continue  # already reported in missing_mesh_files
        try:
            pages = parse_atlas_pages(atlas_path.read_text(encoding="utf-8-sig", errors="replace"))
        except Exception as exc:
            errors.append(f"atlas parse error: {atlas_fname}: {type(exc).__name__}: {exc}")
            continue
        for page in pages:
            pname = str(page.get("name") or "")
            if not pname:
                continue
            pw, ph = int(page.get("width") or 0), int(page.get("height") or 0)
            key = (atlas_fname.lower(), pname.lower())
            if key in seen_atlas_pages:
                continue
            seen_atlas_pages.add(key)
            png_path = assets / Path(pname).name
            if not png_path.is_file():
                alt = assets / pname
                if not alt.is_file():
                    msg = f"missing atlas page PNG: {pname} (atlas {atlas_fname})"
                    atlas_page_checks.append(
                        {
                            "atlas": atlas_fname,
                            "page": pname,
                            "declared": [pw, ph],
                            "png": None,
                            "ok": False,
                            "missing": True,
                        }
                    )
                    if msg not in atlas_page_mismatches:
                        atlas_page_mismatches.append(msg)
                        errors.append(msg)
                    continue
                png_path = alt
            try:
                with Image.open(png_path) as im:
                    iw, ih = im.size
            except Exception as exc:
                msg = (
                    f"atlas page PNG unreadable: {pname} (atlas {atlas_fname}): "
                    f"{type(exc).__name__}: {exc}"
                )
                atlas_page_checks.append(
                    {
                        "atlas": atlas_fname,
                        "page": pname,
                        "declared": [pw, ph],
                        "png": None,
                        "ok": False,
                        "error": f"{type(exc).__name__}: {exc}",
                    }
                )
                if msg not in atlas_page_mismatches:
                    atlas_page_mismatches.append(msg)
                    errors.append(msg)
                continue
            if pw <= 0 or ph <= 0:
                continue  # legacy atlas without an explicit size line
            ok = (pw, ph) == (iw, ih)
            atlas_page_checks.append(
                {"atlas": atlas_fname, "page": pname, "declared": [pw, ph], "png": [iw, ih], "ok": ok}
            )
            if not ok:
                msg = f"atlas page size {pw}x{ph} != png {iw}x{ih} ({pname})"
                if msg not in atlas_page_mismatches:
                    atlas_page_mismatches.append(msg)
                    errors.append(msg)
    report["checks"]["atlasPages"] = {
        "pages": atlas_page_checks,
        "mismatches": atlas_page_mismatches,
    }

    skel_bytes: dict[str, bytes] = {}
    for name, path in skels.items():
        if path.is_file():
            skel_bytes[name] = path.read_bytes()

    # ---- every spine mesh must start on an animation its own skeleton has --
    # The idle track is set with `setAnimation` on the character skeleton: an
    # unknown name throws inside the runtime instead of failing softly.
    bad_idle: list[dict[str, str]] = []
    character_skels: list[str] = []
    declared_character_skels: list[str] = []
    declared_character = False
    spine_meshes = [m for m in cfg.get("meshes") or [] if m.get("type") == "spine"]
    for m in spine_meshes:
        skel = m.get("skeletonFileName")
        anim = m.get("animationName")
        raw = skel_bytes.get(str(skel))
        if raw is not None and not _has(raw, anim):
            bad_idle.append({"skeleton": str(skel), "animationName": str(anim)})
        if isinstance(m.get("isCharacter"), bool):
            declared_character = True
            if m["isCharacter"]:
                character_skels.append(str(skel))
                declared_character_skels.append(str(skel))
    if bad_idle:
        errors.append(
            "spine animationName not found in its own skeleton: "
            + ", ".join(f"{b['animationName']!r}@{b['skeleton']}" for b in bad_idle)
        )
    if not character_skels and skel_bytes:
        # nothing declared (legacy configs): fall back to every skeleton
        character_skels = list(skel_bytes)
    if declared_character and spine_meshes and not any(m.get("isCharacter") for m in spine_meshes):
        errors.append("no spine mesh is the character (isCharacter): touch/greet/standby would never trigger")
    if len(declared_character_skels) > 1:
        errors.append(
            "multiple spine meshes declare isCharacter: "
            + ", ".join(declared_character_skels)
            + " (only one character is supported)"
        )
    report["checks"]["spineMeshes"] = {
        "count": len(spine_meshes),
        "badAnimationName": bad_idle,
        "isCharacterDeclared": declared_character,
        "characterSkeletons": character_skels,
    }

    # ---- actionEffects must point at projected particles -------------------
    fx_missing: dict[str, list[str]] = {}
    for fx in cfg.get("actionEffects") or []:
        if not isinstance(fx, dict):
            continue
        anim = str(fx.get("animation") or "")
        for pname in fx.get("particles") or []:
            if pname not in particle_names:
                fx_missing.setdefault(anim, []).append(str(pname))
    if fx_missing:
        errors.append(
            "actionEffects reference unknown particles: "
            + "; ".join(f"{a}: {p}" for a, p in sorted(fx_missing.items()))
        )
    report["checks"]["actionEffects"] = {"missing": fx_missing, "particles": sorted(particle_names)}

    # ---- event animations (base names, and as the action family renames them)
    sub = cfg.get("subtitle") if isinstance(cfg.get("subtitle"), dict) else {}
    families = [f for f in sub.get("eventFamilies") or [] if isinstance(f, dict)]
    action_family = next((f for f in families if f.get("matchSuffix")), None)
    action_phase = sub.get("actionPhase")
    # engine default: the first declared action family; "" = explicit "no rename"
    if action_phase is None and action_family is not None:
        action_phase = action_family.get("id")
    suffix = ""
    if action_family is not None and action_phase == action_family.get("id"):
        suffix = str(action_family.get("matchSuffix") or "")
    required_anims = collect_animation_names(events)
    found_in: dict[str, list[str]] = {}
    missing_base: list[str] = []
    for anim in required_anims:
        hits = [name for name, raw in skel_bytes.items() if _has(raw, anim)]
        found_in[anim] = hits
        if not hits:
            missing_base.append(anim)
    if missing_base:
        errors.append(f"skeleton animation not found in any .skel: {sorted(set(missing_base))}")
    projected_missing: list[str] = []
    for ev in events:
        if not isinstance(ev, dict):
            continue
        base = ev.get("animation")
        if not isinstance(base, str) or not base:
            continue
        pa = ev.get("phaseAnimations")
        override = pa.get(action_phase) if isinstance(pa, dict) else None
        want = override if isinstance(override, str) and override else _action_projection(base, suffix)
        if not want:
            continue
        hits = [name for name, raw in skel_bytes.items() if _has(raw, want)]
        if not hits:
            projected_missing.append(f"{want!r} ({ev.get('id')}: {base!r})")
        elif character_skels and not any(h in character_skels for h in hits):
            warnings.append(
                f"event {ev.get('id')}: {want!r} exists only in non-character skeletons {hits}"
            )
    if projected_missing:
        errors.append(
            f"action family {action_phase!r} projects animations the skeletons do not have: "
            + ", ".join(projected_missing)
        )
    report["checks"]["animations"] = {
        "required": required_anims,
        "found_in": found_in,
        "missing": sorted(set(missing_base)),
        "actionFamily": action_phase if suffix else None,
        "projectedMissing": projected_missing,
        "ok": not missing_base and not projected_missing,
    }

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
    skin = sub.get("skin") if sub else None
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

    # optional max-frame thumbnail referenced by the free-framing preview map
    frame_thumb = cfg.get("frameThumbnail")
    if frame_thumb is not None and frame_thumb != "":
        if not isinstance(frame_thumb, str) or not frame_thumb.strip():
            errors.append("invalid frameThumbnail: must be a non-empty string")
            report["checks"]["frameThumbnail"] = {"file": None, "exists": False}
        else:
            thumb = frame_thumb.strip()
            # Same resolution as settingsPanel: leading ``assets/`` resolves from
            # the project root; anything else resolves under assets/.
            rel = thumb.replace("\\", "/")
            if rel.lower().startswith("assets/"):
                target = assets / rel[len("assets/"):]
            else:
                target = assets / rel
            frame_thumb_exists = target.is_file()
            if not frame_thumb_exists:
                errors.append(f"missing frameThumbnail image: {frame_thumb}")
            report["checks"]["frameThumbnail"] = {
                "file": thumb,
                "exists": frame_thumb_exists,
            }
    else:
        report["checks"]["frameThumbnail"] = {"file": None, "exists": False}

    # voice / bgm existence — only when audio was actually produced for this
    # project (`--no-audio` runs skip the transcode on purpose)
    voices = collect_voice_files(events)
    missing_voices = []
    for v in voices:
        base = Path(v.replace("\\", "/")).name
        if not (assets / "voice" / base).is_file() and not (assets / v).is_file():
            missing_voices.append(v)
    bgm_cfg = cfg.get("bgm") or {}
    bgm = bgm_cfg.get("file")
    bgm_enabled = bool(bgm_cfg.get("enabled", False))
    bgm_ok = bool(bgm and (assets / "bgm" / bgm).is_file())
    if not audio_resolved:
        if missing_voices or (bgm_enabled and not bgm_ok):
            warnings.append(
                "audio was not resolved for this project (--no-audio / assetMap unavailable): "
                f"{len(missing_voices)} voice and {1 if (bgm_enabled and not bgm_ok) else 0} bgm file(s) absent, not counted as errors"
            )
    else:
        if missing_voices:
            errors.append(f"missing voice files: {sorted(set(missing_voices))}")
        if bgm_enabled and not bgm_ok:
            errors.append(f"missing bgm file: {bgm}")
    report["checks"]["voices"] = {
        "count": len(voices),
        "missing": sorted(set(missing_voices)),
        "checked": bool(audio_resolved),
    }
    report["checks"]["bgm"] = {
        "file": bgm,
        "enabled": bgm_enabled,
        "exists": bgm_ok,
        "checked": bool(audio_resolved),
    }

    # event sanity
    if not events:
        errors.append("events.jsonc has 0 events")
    report["checks"]["events"] = {"count": len(events)}

    report["ok"] = not errors
    return report
