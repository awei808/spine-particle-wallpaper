"""S3 WE projection: scene_model -> config.json / events.jsonc / assets."""

from __future__ import annotations

import json
import math
import os
import shutil
import uuid
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

from ..decode import audio as audio_mod
from spine_particle_decoder.asset_refs import read_typetree
from spine_particle_decoder.bundle_store import BundleStore
from ..decode.spine_unit import animation_exists, extract_spine_unit
from ..errors import DependencyError, PipelineError
from ..framing import normalize_explicit_frame_rect
from ..frame_thumb import generate_frame_thumbnail, write_frame_thumbnail_config
from ..profiles import (
    apply_profile_warnings,
    profile_public_summary,
)
from ..shell import verify_shell, write_engine_manifest
from . import festival as festival_mod
from .events_builder import collect_animation_names, write_events_jsonc
from .scene_model import _fudge_to_z

PARTICLE_CONFIG_KEYS = [
    "type",
    "name",
    "clipToDesignFrame",
    "renderer",
    "textureFileName",
    "maskFileName",
    "mask02FileName",
    "dissolve",
    "dissolveWrap",
    "randomSeed",
    "autoRandomSeed",
    "blend",
    "alphe",
    "startColor",
    "startColorGradient",
    "unitScale",
    "localScale",
    "localScaleY",
    "sizeScale",
    "startDelay",
    "startDelayCurve",
    "nodeRotZ",
    "emitDir",
    "nodeQuat",
    "cycleSec",
    "maxNumParticles",
    "prewarm",
    "startLifetime",
    "startSpeed",
    "startSize",
    "startSizeY",
    "startSizeZ",
    "size3D",
    "startRotation",
    "startRotation3D",
    "startRotationX",
    "startRotationY",
    "startRotationZ",
    "gravityModifier",
    "gravityModifierCurve",
    "gravityUnitScale",
    "rotationEnabled",
    "rotationCurve",
    "rotationSeparateAxes",
    "rotationCurveX",
    "rotationCurveY",
    "ringBufferMode",
    "ringBufferLoopRange",
    "cullingMode",
    "simulationSpace",
    "emitterVelocity",
    "velocity",
    "sizeModule",
    "colorModule",
    "uv",
    "textureUvScale",
    "textureUvOffset",
    "maskUvScale",
    "maskUvOffset",
    "mask02UvScale",
    "mask02UvOffset",
    "textureWrap",
    "maskWrap",
    "mask02Wrap",
    "mask02DriftX",
    "mask02DriftY",
    "raodong",
    "customData",
    "subEmitters",
    "subOnly",
    "emission",
    "shape",
    "clamp",
    "noise",
    "scale",
    "position",
    "groupRotation",
    "trail",
    "autoplay",
    "looping",
    "fadeBelowDesignFrame",
    "meshExtendU",
    # added 2026-12-19 (engine fields that existed but were never projected)
    "tint",
    "force",
    "colorBySpeed",
    "sizeBySpeed",
    "rotationBySpeed",
]


def _deep_merge(base: dict[str, Any], extra: dict[str, Any]) -> dict[str, Any]:
    out = dict(base)
    for k, v in extra.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge(out[k], v)
        else:
            out[k] = v
    return out


def _export_texture(
    store: BundleStore,
    bundle_rel: str | None,
    pid: int | None,
    name: str,
    out_dir: Path,
    *,
    skip_existing: bool = True,
) -> str | None:
    if not bundle_rel or not pid:
        return None
    fname = name if name.lower().endswith(".png") else name + ".png"
    dest = out_dir / fname
    if skip_existing and dest.is_file():
        return fname
    be = store.get(bundle_rel)
    obj = be.obj(int(pid))
    if obj is None or obj.type.name != "Texture2D":
        return None
    img = obj.read().image
    if img is None:
        return None
    img = img.convert("RGBA")
    dest.parent.mkdir(parents=True, exist_ok=True)
    img.save(dest, "PNG")
    return fname


def cropped_file_name(name: str, crop: list[float] | None) -> str:
    """File name of a texture exported cut to ``crop`` (``[x, y, w, h]`` texels, top-left).

    A RawImage shows a sub-rect of its texture (``m_UVRect``); two nodes may
    address different sub-rects of the same texture, so every crop gets its own
    file instead of overwriting the shared ``<name>.png``.
    """
    if not crop:
        return name if name.lower().endswith(".png") else name + ".png"
    stem = name[:-4] if name.lower().endswith(".png") else name
    x, y, w, h = (int(round(float(v))) for v in crop[:4])
    return f"{stem}__c{x}_{y}_{w}_{h}.png"


def _export_sprite(
    store: BundleStore,
    bundle_rel: str | None,
    pid: int | None,
    name: str,
    out_dir: Path,
    crop: list[float] | None = None,
    *,
    skip_existing: bool = True,
) -> str | None:
    if not bundle_rel or not pid:
        return None
    fname = cropped_file_name(name, crop)
    dest = out_dir / fname
    if skip_existing and dest.is_file():
        return fname
    be = store.get(bundle_rel)
    obj = be.obj(int(pid))
    if obj is None:
        return None
    try:
        img = obj.read().image
    except Exception:
        return None
    if img is None:
        return None
    img = img.convert("RGBA")
    if crop:
        x, y, w, h = (int(round(float(v))) for v in crop[:4])
        x, y = max(0, x), max(0, y)
        box = (x, y, min(img.width, x + max(1, w)), min(img.height, y + max(1, h)))
        if box[2] > box[0] and box[3] > box[1]:
            img = img.crop(box)
    dest.parent.mkdir(parents=True, exist_ok=True)
    img.save(dest, "PNG")
    return fname


_UI_THEME_ASSETS = ("bubble_frame.png",)


def _copy_ui_theme_assets(
    cfg: dict[str, Any],
    assets_dir: Path,
    repo_root: Path | str | None,
    warnings: list[str],
) -> list[str]:
    """Copy framework UI skin images (never game content, never pointerTrail).

    The bubble skin is a local framework asset. Look in ``public/assets``
    first (local-only, gitignored), then fall back to the tracked showcase
    copy in ``demo/S9_盛夏游乐场/assets`` so a fresh clone can still build
    uncalibrated skins. Only the small framework UI skin is eligible for this
    fallback; game assets and pointerTrail textures never fall back to demo.
    """
    names: list[str] = []
    sub = cfg.get("subtitle")
    skin = sub.get("skin") if isinstance(sub, dict) else None
    if isinstance(skin, dict) and isinstance(skin.get("image"), str):
        names.append(Path(skin["image"]).name)
    thumb = cfg.get("frameThumbnail")
    if isinstance(thumb, str) and thumb.strip():
        names.append(Path(thumb).name)
    for n in _UI_THEME_ASSETS:
        if n not in names:
            names.append(n)
    root = Path(repo_root) if repo_root else Path(__file__).resolve().parents[3]
    roots = [
        root / "public" / "assets",
        root / "demo" / "S9_盛夏游乐场" / "assets",
    ]
    copied: list[str] = []
    for name in names:
        if not name:
            continue
        if (assets_dir / name).is_file():
            copied.append(name)
            continue
        for idx, r in enumerate(roots):
            src = r / name
            if src.is_file():
                if idx > 0:
                    warnings.append(
                        f"framework UI asset {name} copied from demo fallback {r}"
                    )
                shutil.copy2(src, assets_dir / name)
                copied.append(name)
                break
        else:
            warnings.append(f"framework UI asset {name} not found in repo theme directories")
    return copied


def _clean_particle_model(model: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for k in PARTICLE_CONFIG_KEYS:
        if k in model:
            out[k] = model[k]
    return out


def _build_meshes(scene: dict[str, Any], profile: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    profile = profile or {}
    meshes: list[dict[str, Any]] = []
    for t in sorted(scene.get("textures") or [], key=lambda x: x["position"]["z"]):
        m: dict[str, Any] = {
            "type": "texture",
            "textureFileName": cropped_file_name(t["texture_name"], t.get("crop")),
            "width": t["width"],
            "height": t["height"],
            "tilesHorizontal": 1,
            "tilesVertical": 1,
            "numTiles": 1,
            "tileDisplayDuration": 0,
            "scale": 1,
            "position": t["position"],
        }
        col = t.get("color")
        if isinstance(col, list) and len(col) >= 4 and any(abs(float(c) - 1.0) > 1e-6 for c in col):
            m["color"] = col
        if abs(float(t.get("zdeg", 0.0))) > 1e-4:
            m["rotation"] = float(t["zdeg"])
        if "scaleX" in t:
            m["scaleX"] = t["scaleX"]
        if t.get("limitEdge"):
            m["limitEdge"] = t["limitEdge"]
        if "spinDegPerSec" in t and abs(float(t["spinDegPerSec"])) > 1e-9:
            m["spinDegPerSec"] = float(t["spinDegPerSec"])
        if t.get("slice"):
            m["slice"] = t["slice"]
        if t.get("clipRect"):
            m["clipRect"] = t["clipRect"]
        if t.get("motion"):
            m["motion"] = t["motion"]
        if t.get("motions"):
            m["motions"] = t["motions"]
        meshes.append(m)
    for sp in scene.get("spines") or []:
        if _is_cloud_overlay_scene_spine(sp):
            continue
        m = {
            "type": "spine",
            "skeletonFileName": sp["skeletonFileName"],
            "atlasFileName": sp["atlasFileName"],
            "animationName": sp["animationName"],
            "scale": sp["scale"],
            "position": sp["position"],
        }
        if sp.get("flip_x"):
            m["flipX"] = True
        if sp.get("flip_y"):
            m["flipY"] = True
        ts = sp.get("time_scale")
        if isinstance(ts, (int, float)) and math.isfinite(float(ts)) and float(ts) > 0 and abs(float(ts) - 1.0) > 1e-9:
            m["timeScale"] = round(float(ts), 6)
        calib = profile.get("calibration") or {}
        # The engine's fallback heuristic ("a skeleton with more than the idle
        # animation is the character") is fooled by accessory skeletons that
        # carry two animations (SoulDress_Freesia_06_BJ_04: idle + idle2) — the
        # accessory then steals the touch controller and every interaction
        # silently dies.  Declare it instead: main spine = character, the rest
        # explicitly not.  Calibrated goldens that predate the field (S9 demo)
        # pin `emitIsCharacter: false` to stay byte-identical.
        if bool(profile.get("emitIsCharacter", calib.get("emitIsCharacter", True))):
            m["isCharacter"] = bool(sp.get("is_main"))
        if (
            sp.get("sync_with_character")
            and not sp.get("is_main")
            and bool(profile.get("emitSyncWithCharacter", calib.get("emitSyncWithCharacter", True)))
        ):
            m["syncWithCharacter"] = True
        meshes.append(m)
    calib = profile.get("calibration") if isinstance(profile.get("calibration"), dict) else {}
    z_layout = calib.get("zLayout") if isinstance(calib.get("zLayout"), dict) else {}
    z_step_raw = z_layout.get("step", calib.get("zStep", 10.0))
    try:
        z_step = float(z_step_raw)
    except (TypeError, ValueError):
        z_step = 10.0
    action_fx_names: set[str] = set()
    for ae in scene.get("actionEffects") or []:
        if not isinstance(ae, dict):
            continue
        for name in ae.get("particles") or []:
            if isinstance(name, str) and name:
                action_fx_names.add(name)
    for pt in scene.get("particles") or []:
        model = _clean_particle_model(pt["model"])
        meta = pt.get("meta") if isinstance(pt.get("meta"), dict) else {}
        is_action_fx = bool(meta.get("action_effect")) or (
            str(model.get("name") or "") in action_fx_names
        )
        # Defensive fallback for callers that assemble config.json from a scene
        # model not produced by build_scene_model (old cached scene.json lacks
        # renderer.fudgeToZ): compute the documented conversion for BACKGROUND
        # particles only.  Action-effect particles already get their z from
        # the static (local_z, sortingFudge, dfs) ordering; adding a runtime
        # fudgeToZ on top would double-apply sortingFudge.  For background
        # particles this is only a same-z tie-break / within-layer
        # micro-adjustment (legacy `(order, dfs)` layout is not re-sorted), and
        # zero fudge emits no fudgeToZ field at all.
        if not is_action_fx:
            renderer = model.get("renderer")
            if isinstance(renderer, dict) and "sortingFudge" in renderer:
                fudge_raw = renderer.get("sortingFudge")
                try:
                    fudge = float(fudge_raw)
                except (TypeError, ValueError):
                    fudge = 0.0
                if not math.isfinite(fudge):
                    fudge = 0.0
                if abs(fudge) > 1e-12:
                    if "fudgeToZ" not in renderer:
                        renderer = dict(renderer)
                        renderer["fudgeToZ"] = round(_fudge_to_z(fudge, z_step), 10)
                        model["renderer"] = renderer
                else:
                    renderer = dict(renderer)
                    renderer.pop("fudgeToZ", None)
                    model["renderer"] = renderer
        meshes.append(model)
    return meshes


# Label of the action family the events builder synthesizes for skins with
# `MarryAction` rows when the profile declares no family with a `matchSuffix`.
SYNTHESIZED_FAMILY_LABELS = {
    "postMarry": ("誓约后事件", "誓约后"),
}


def declare_synthesized_family(cfg: dict[str, Any], events_doc: dict[str, Any]) -> dict[str, Any] | None:
    """Add the events builder's synthesized action family to ``subtitle.eventFamilies``.

    ``events_builder`` tags marry rows with ``phase: "postMarry"`` even when the
    profile declares no such family.  Without the declaration the engine's
    registry-driven lookup drops them into the fallback family (pre- and
    post-oath entries end up in one pool, no `_marry` rename) and
    ``validateEvents --strict`` reports ``E_FAMILY_UNKNOWN``.
    """
    fam = events_doc.get("synthesizedFamily")
    if not isinstance(fam, dict) or not fam.get("id") or not fam.get("matchSuffix"):
        return None
    sub = cfg.setdefault("subtitle", {})
    families = sub.setdefault("eventFamilies", [])
    if not isinstance(families, list):
        return None
    for f in families:
        if isinstance(f, dict) and (f.get("id") == fam["id"] or f.get("matchSuffix")):
            return None
    label, action_label = SYNTHESIZED_FAMILY_LABELS.get(str(fam["id"]), (str(fam["id"]), str(fam["id"])))
    entry: dict[str, Any] = {
        "id": str(fam["id"]),
        "label": label,
        "actionLabel": action_label,
        "default": True,
        "matchSuffix": str(fam["matchSuffix"]),
    }
    if isinstance(fam.get("label"), str):
        entry["label"] = fam["label"]
    if isinstance(fam.get("actionLabel"), str):
        entry["actionLabel"] = fam["actionLabel"]
    families.append(entry)
    return entry



def apply_spine_mix(
    scene: dict[str, Any],
    cfg: dict[str, Any],
    warnings: list[str] | None = None,
) -> dict[str, Any] | None:
    """Write ``config.spine.mixIn/mixOut`` from the main SDA ``defaultMix``.

    The game's Unity ``SkeletonDataAsset.defaultMix`` (0.2) is not present in
    the Spine 3.8 ``.skel`` data, so the pipeline records it into
    ``scene["spineMix"]`` at extract time and writes it here as an **explicit**
    config value.  Rules:

    * only a resolved SDA with a finite ``defaultMix >= 0`` writes anything;
      old cached ``scene.json`` (no ``spineMix``) is left untouched and keeps
      the engine's legacy 0.25 fallback;
    * an explicit ``spine.mixIn`` / ``spine.mixOut`` already in the merged
      config (template / profile / override) is never overwritten and produces
      a warning (per field: a missing field can still receive the SDA value);
    * ``spine.trackModel`` is never written *by this function* (the project
      default ``replace`` comes from the base template / ``build_config_document``);
    """
    meta = scene.get("spineMix")
    if not isinstance(meta, dict):
        return None
    default_mix = meta.get("defaultMix")
    status = meta.get("defaultMixStatus")
    numeric_ok = (
        isinstance(default_mix, (int, float))
        and not isinstance(default_mix, bool)
        and math.isfinite(float(default_mix))
    )
    valid = (
        bool(meta.get("available"))
        and numeric_ok
        and float(default_mix) >= 0.0
    )
    if not isinstance(status, str) or not status:
        if numeric_ok:
            status = "ok" if float(default_mix) >= 0.0 else "negative"
        else:
            status = "missing" if default_mix is None else "not_a_number"
    report: dict[str, Any] = {
        "available": bool(valid),
        "defaultMix": default_mix,
        "defaultMixStatus": status,
        "source": meta.get("source"),
    }
    if "defaultMixRaw" in meta:
        report["defaultMixRaw"] = meta.get("defaultMixRaw")
    if isinstance(meta.get("mixPairs"), list) and meta["mixPairs"]:
        report["mixPairs"] = meta["mixPairs"]
    config_report: dict[str, Any] = {"written": {}, "keptExplicit": {}}
    report["config"] = config_report
    if not valid:
        if warnings is not None:
            warnings.append(
                f"spine defaultMix {status} (value={default_mix!r}); "
                "config.spine.mixIn/mixOut not written (engine falls back to legacy 0.25)"
            )
        config_report["skipped"] = f"defaultMix {status}"
        return report
    spine_cfg = cfg.get("spine")
    if spine_cfg is None:
        spine_cfg = {}
        cfg["spine"] = spine_cfg
    elif not isinstance(spine_cfg, dict):
        if warnings is not None:
            warnings.append(
                "config.spine is not an object; SDA defaultMix not written"
            )
        config_report["skipped"] = "config.spine is not an object"
        return report
    # config.json uses the pipeline's rounded-value convention (cf.
    # gravityUnitScale = round(gu, 6)); provenance keeps the raw float32 value.
    value = round(float(default_mix), 6)
    for key in ("mixIn", "mixOut"):
        if key in spine_cfg:
            config_report["keptExplicit"][key] = spine_cfg[key]
            if warnings is not None:
                warnings.append(
                    f"config.spine.{key} is explicitly set ({spine_cfg[key]!r}); "
                    f"keeping it instead of SDA defaultMix {default_mix!r}"
                )
        else:
            spine_cfg[key] = value
            config_report["written"][key] = value
    return report


def build_config_document(
    scene: dict[str, Any],
    profile: dict[str, Any],
    warnings: list[str],
    *,
    spine_mix_out: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    """Build ``config.json`` (without exporting any assets) for ``scene``."""
    warnings[:] = apply_profile_warnings(warnings, profile)
    template = dict(profile.get("template") or {})
    template.pop("meshes", None)
    config_override = profile.get("config") or {}
    cfg = _deep_merge(template, config_override)
    # Projection model: generated projects use the game's orthographic camera
    # (PLAN_基础设定与游戏对齐_2026-12-27 §3/§9).  The default lives beside the
    # other environment defaults in profiles/base.config.template.json; this
    # fallback also covers library callers whose profile has no template and
    # old cached scene.json files (projection is independent of scene metadata).
    # An explicit config.projection from a profile / template is never
    # overwritten (e.g. {"projection": "perspective"} opts back out).
    cfg.setdefault("projection", "orthographic")
    # Game-faithful Spine baseline (PLAN_基础设定与游戏对齐_2026-12-27 §5):
    # generated projects default to the single-track `replace` model with the
    # game state-machine touch gating (`game`).  The defaults live beside the
    # other environment defaults in profiles/base.config.template.json; these
    # setdefault fallbacks also cover library callers without a loaded template
    # and old cached scene.json files.  An explicit profile / template value is
    # never overwritten (e.g. trackModel "overlay" / touchFeedbackMode "legacy").
    spine_default = cfg.get("spine")
    if spine_default is None:
        cfg["spine"] = {"trackModel": "replace"}
    elif isinstance(spine_default, dict):
        cfg["spine"] = dict(spine_default)
        cfg["spine"].setdefault("trackModel", "replace")
    subtitle_default = cfg.get("subtitle")
    if isinstance(subtitle_default, dict):
        cfg["subtitle"] = dict(subtitle_default)
        cfg["subtitle"].setdefault("touchFeedbackMode", "game")
    canvas = scene.get("canvas") or {}
    profile_canvas = profile.get("canvas") if isinstance(profile.get("canvas"), dict) else {}
    # Geometry keys (fov/cameraX/width/height...) are baked into the extracted
    # scene's mesh positions/scales, so the scene canvas stays authoritative
    # until the package is re-extracted with the new profile.  Only the
    # framing switches (fitAdaptive/frameFill) are pure runtime choices and may
    # be overridden by the profile canvas (e.g. the migrated candidate's
    # explicit fitAdaptive:true replacing a stale scene fitAdaptive:false).
    for k in (
        "width",
        "height",
        "fov",
        "cameraX",
        "dpr",
        "antialias",
        "maxFps",
        "fitAspect",
        "fitAdaptive",
        "frameFill",
    ):
        if k in ("fitAdaptive", "frameFill") and k in profile_canvas:
            cfg[k] = profile_canvas[k]
        elif k in canvas:
            cfg[k] = canvas[k]
        elif k in profile_canvas:
            cfg[k] = profile_canvas[k]
    # frameRect is only emitted when explicitly provided (config or canvas);
    # the runtime computes the default free-framing rect from the generated
    # meshes when absent.  An explicit config.json/profile rectangle is kept;
    # a valid scene-canvas rectangle wins over it.  Invalid rectangles are
    # dropped (never serialize NaN/Infinity or non-positive sizes).
    if "frameRect" in cfg:
        authored = normalize_explicit_frame_rect(cfg.get("frameRect"))
        if authored is None:
            cfg.pop("frameRect", None)
            warnings.append(
                "ignoring invalid config frameRect (must be finite x/y and positive w/h)"
            )
        else:
            cfg["frameRect"] = authored
    if "frameRect" in canvas:
        rect = normalize_explicit_frame_rect(canvas.get("frameRect"))
        if rect is None:
            cfg.pop("frameRect", None)
            warnings.append(
                "ignoring invalid scene canvas frameRect (must be finite x/y and positive w/h)"
            )
        else:
            cfg["frameRect"] = rect
    elif "frameRect" in profile_canvas:
        rect = normalize_explicit_frame_rect(profile_canvas.get("frameRect"))
        if rect is None:
            cfg.pop("frameRect", None)
            warnings.append(
                "ignoring invalid profile canvas frameRect (must be finite x/y and positive w/h)"
            )
        else:
            cfg["frameRect"] = rect
    # remove deprecated aspect gates (PLAN §2.1/§2.4)
    cfg.pop("minAspect", None)
    cfg.pop("maxAspect", None)
    events_doc = scene.get("events") or {"schema": 1, "events": []}
    synthesized = declare_synthesized_family(cfg, events_doc)
    if synthesized:
        warnings.append(
            "subtitle.eventFamilies: declared synthesized action family "
            f"'{synthesized['id']}' (matchSuffix {synthesized['matchSuffix']!r})"
        )
    if scene.get("actionEffects"):
        cfg["actionEffects"] = scene["actionEffects"]
    cfg["meshes"] = _build_meshes(scene, profile)

    width = float(canvas.get("width", 1700) or 1700)
    height = float(canvas.get("height", 750) or 750)
    # 字幕气泡锚点：优先用 profile 校准的 charAnchor/gameOffset；未提供时从背景
    # prefab 的 `Point_Root/Cv_Point` 自动换算（2026-12-20）。旧模板默认走引擎内置
    # 的 S9 常量，会让未校准皮肤（Colcher_S2）气泡横向偏移约 125 设计像素。
    sub = cfg.get("subtitle")
    cv = scene.get("cv_point")
    if isinstance(sub, dict) and str(sub.get("position") or "game") == "game":
        cv_ok = (
            isinstance(cv, dict)
            and isinstance(cv.get("x"), (int, float))
            and isinstance(cv.get("y"), (int, float))
        )
        if cv_ok:
            if "charAnchor" not in sub:
                sub["charAnchor"] = {
                    "u": round(0.5 + float(cv["x"]) / width, 6),
                    "v": round(0.5 + float(cv["y"]) / height, 6),
                }
            if "gameOffset" not in sub:
                sub["gameOffset"] = {"x": 0, "y": 0}
        if "charAnchor" not in sub or "gameOffset" not in sub:
            warnings.append(
                "subtitle.position='game' has no explicit charAnchor/gameOffset "
                "and no usable Cv_Point; degrading to position='bottom'"
            )
            sub["position"] = "bottom"

    # touch: always design-pixel zones
    touch = dict(cfg.get("touch") or {})
    hit_areas = scene.get("hit_areas") or []
    if hit_areas and not config_override.get("touch"):
        # 从游戏 `SoulSpineHitArea/Image`（RaycastTarget）换算设计画布坐标（原点左上）
        zones: list[dict[str, Any]] = []
        for i, ha in enumerate(hit_areas):
            try:
                w = float(ha.get("w", 0.0))
                h = float(ha.get("h", 0.0))
                cx = float(ha.get("cx", 0.0))
                cy = float(ha.get("cy", 0.0))
                deg = float(ha.get("zdeg", 0.0) or 0.0)
            except (TypeError, ValueError):
                continue
            if w <= 0 or h <= 0:
                continue
            # 若有旋转，取旋转矩形的轴对齐包围盒
            if abs(deg) > 1e-4:
                rad = math.radians(deg)
                c, s = abs(math.cos(rad)), abs(math.sin(rad))
                bw = w * c + h * s
                bh = w * s + h * c
            else:
                bw, bh = w, h
            x = width / 2.0 + cx - bw / 2.0
            y = height / 2.0 - cy - bh / 2.0
            zones.append(
                {
                    "id": f"hit{i + 1}",
                    "label": f"SoulSpineHitArea #{i + 1}",
                    "design": {
                        "x": round(x, 3),
                        "y": round(y, 3),
                        "w": round(bw, 3),
                        "h": round(bh, 3),
                    },
                }
            )
        if zones:
            touch = {"enabled": True, "showZones": False, "zones": zones}
    if not touch:
        touch = {
            "enabled": True,
            "showZones": False,
            "zones": [
                {
                    "id": "hit1",
                    "label": "whole screen",
                    "design": {"x": 0, "y": 0, "w": int(width), "h": int(height)},
                }
            ],
        }
    cfg["touch"] = touch

    # bgm
    bgm_scene = scene.get("bgm") or {}
    bgm = dict(cfg.get("bgm") or {})
    if bgm_scene.get("basename"):
        profile_bgm = config_override.get("bgm") if isinstance(config_override.get("bgm"), dict) else {}
        bgm["enabled"] = bool(profile_bgm.get("enabled", True))
        bgm["file"] = profile_bgm.get("file") or bgm_scene["basename"]
        bgm["path"] = profile_bgm.get("path") or "./assets/bgm/"
        bgm["volume"] = profile_bgm.get("volume", 0.5)
        bgm["loop"] = bool(profile_bgm.get("loop", bgm_scene.get("loop", True)))
    cfg["bgm"] = bgm
    spine_mix_report = apply_spine_mix(scene, cfg, warnings)
    if spine_mix_out is not None:
        spine_mix_out.clear()
        if spine_mix_report is not None:
            spine_mix_out.update(spine_mix_report)
    if "pointerTrail" in cfg and cfg.get("pointerTrail") is None:
        cfg.pop("pointerTrail", None)
    return cfg, events_doc


def _warn_missing_pointer_trail_textures(
    cfg: dict[str, Any], assets_dir: Path, warnings: list[str]
) -> None:
    pointer_trail = cfg.get("pointerTrail")
    if isinstance(pointer_trail, dict) and pointer_trail.get("enabled"):
        for em in pointer_trail.get("emitters") or []:
            fname = em.get("textureFileName") if isinstance(em, dict) else None
            if not fname:
                continue
            if not (assets_dir / fname).is_file():
                warnings.append(
                    f"pointerTrail texture {fname} missing from generated assets (source resolution failed)"
                )


def export_scene_assets(
    scene: dict[str, Any],
    assets_dir: Path | str,
    *,
    cfg: dict[str, Any],
    store: BundleStore,
    asset_map_path: Path | str | None = None,
    ffmpeg_exe: str | None = None,
    resolve_audio: bool = True,
    repo_root: Path | str | None = None,
    skip_existing: bool = True,
) -> dict[str, Any]:
    """Decode every binary asset ``scene`` needs from source ABs into ``assets_dir``.

    Used both by the one-time ``unpack``/``extract --assets-out`` phase and by
    the legacy source-backed ``project`` path.  Returns
    ``{"exported": ..., "audio_resolved": bool, "warnings": [...]}``.
    """
    assets_dir = Path(assets_dir)
    assets_dir.mkdir(parents=True, exist_ok=True)
    warnings: list[str] = []
    exported: dict[str, Any] = {
        "textures": [],
        "spines": [],
        "particle_textures": [],
        "theme_assets": [],
        "audio": [],
        "skipped_audio": [],
    }

    # ---------------- assets: textures --------------------------------
    for t in scene.get("textures") or []:
        name = _export_sprite(
            store,
            t.get("bundle"),
            t.get("pid"),
            t["texture_name"],
            assets_dir,
            crop=t.get("crop"),
            skip_existing=skip_existing,
        )
        if name:
            exported["textures"].append(name)
        else:
            warnings.append(f"texture export failed: {t['texture_name']}")

    # ---------------- assets: spines --------------------------------
    for sp in scene.get("spines") or []:
        try:
            info = extract_spine_unit(
                store, sp["unit_info"], assets_dir, pma_unpremultiply=True, warnings=warnings
            )
            exported["spines"].append(info)
        except Exception as exc:
            warnings.append(f"spine export failed for {sp['skeletonFileName']}: {type(exc).__name__}: {exc}")

    # ---------------- assets: particle textures ---------------------
    for pt in scene.get("particles") or []:
        meta = pt.get("meta") or {}
        for key in (
            "main_texture",
            "mask_texture",
            "mask02_texture",
            "raodong_texture",
            "dissolve_texture",
            "trail_texture",
            "trail_mask_texture",
            "trail_mask02_texture",
            "trail_raodong_texture",
        ):
            tex = meta.get(key)
            if not tex:
                continue
            fname = _export_texture(
                store,
                tex.get("bundle"),
                tex.get("pid"),
                tex["name"],
                assets_dir,
                skip_existing=skip_existing,
            )
            if fname:
                if fname not in exported["particle_textures"]:
                    exported["particle_textures"].append(fname)
            else:
                warnings.append(f"particle texture export failed: {tex.get('name')}")

    # ---------------- assets: extra textures (pointerTrail) ----------
    exported["pointer_trail_textures"] = []
    for item in scene.get("extra_textures") or []:
        fname = _export_texture(
            store,
            item.get("bundle"),
            item.get("pid"),
            item.get("file_name") or item.get("name", ""),
            assets_dir,
            skip_existing=skip_existing,
        )
        if fname:
            if fname not in exported["particle_textures"]:
                exported["particle_textures"].append(fname)
            exported["pointer_trail_textures"].append(
                {
                    "file": fname,
                    "source": item.get("source", ""),
                    "bundle": item.get("bundle"),
                    "pid": item.get("pid"),
                    "texture_name": item.get("name"),
                }
            )
        else:
            warnings.append(f"pointerTrail source texture export failed: {item}")
    _warn_missing_pointer_trail_textures(cfg, assets_dir, warnings)

    # ---------------- assets: framework UI theme ----------------------
    exported["theme_assets"] = _copy_ui_theme_assets(cfg, assets_dir, repo_root, warnings)

    # ---------------- assets: audio ----------------------------------
    audio_resolved = bool(resolve_audio)
    if resolve_audio:
        audio_map = None
        if asset_map_path and Path(asset_map_path).is_file():
            try:
                audio_map = audio_mod.build_audio_map(asset_map_path)
            except Exception as exc:
                warnings.append(f"audio map build failed: {type(exc).__name__}: {exc}")
        if audio_map is None:
            audio_resolved = False
            warnings.append("audio assetMap unavailable; voice/bgm extraction skipped")
        else:
            events = (scene.get("events") or {}).get("events") or []
            bgm_scene = scene.get("bgm") or {}
            voice_dir = assets_dir / "voice"
            try:
                voices = set()
                for ev in events:
                    v = ev.get("voice")
                    if isinstance(v, str) and v:
                        voices.add(v)
                    for var in ev.get("variants") or []:
                        if isinstance(var, dict) and isinstance(var.get("voice"), str):
                            voices.add(var["voice"])
                for voice in sorted(voices):
                    basename = Path(voice.replace("\\", "/")).name
                    dest = voice_dir / basename
                    try:
                        info = audio_mod.extract_audio_to_ogg(
                            store,
                            audio_map,
                            voice,
                            dest,
                            ffmpeg_exe or "",
                            quality=5.0,
                        )
                        exported["audio"].append(info)
                    except DependencyError as exc:
                        exported["skipped_audio"].append({"voice": voice, "reason": str(exc)})
                    except PipelineError as exc:
                        exported["skipped_audio"].append({"voice": voice, "reason": str(exc)})
            except Exception as exc:
                warnings.append(f"voice extraction failed: {type(exc).__name__}: {exc}")
            if bgm_scene.get("file_name"):
                dest = assets_dir / "bgm" / bgm_scene["basename"]
                try:
                    info = audio_mod.extract_audio_to_ogg(
                        store,
                        audio_map,
                        bgm_scene["file_name"],
                        dest,
                        ffmpeg_exe or "",
                        quality=5.0,
                    )
                    exported["audio"].append(info)
                except DependencyError as exc:
                    exported["skipped_audio"].append({"bgm": bgm_scene["file_name"], "reason": str(exc)})
                except PipelineError as exc:
                    exported["skipped_audio"].append({"bgm": bgm_scene["file_name"], "reason": str(exc)})
    if exported["skipped_audio"]:
        warnings.append(
            f"{len(exported['skipped_audio'])} audio file(s) were not transcoded (see skipped_audio)"
        )
    return {"exported": exported, "audio_resolved": audio_resolved, "warnings": warnings}


def _is_ignored_cloud_asset(rel: Path) -> bool:
    """Whether an extracted asset belongs to the ignored cloud overlay."""
    low_parts = [part.lower() for part in rel.parts]
    if any("harmoniousmask" in part for part in low_parts):
        return True
    name = rel.name.lower()
    return name == "mainui_cloud" or name.startswith("mainui_cloud.")


def _is_cloud_overlay_scene_spine(sp: dict[str, Any]) -> bool:
    """Legacy cached scenes may still list a HarmoniousMask cloud spine."""
    path = str(sp.get("path") or "").replace("\\", "/").strip("/")
    if any(seg.lower() == "harmoniousmask" for seg in path.split("/") if seg):
        return True
    skel = str(sp.get("skeletonFileName") or sp.get("_skel_name") or "")
    return Path(skel).name.lower() == "mainui_cloud.skel"


def _scene_available_animations(
    scene: dict[str, Any], assets_dir: Path, events: list[dict[str, Any]]
) -> set[str]:
    """Animation names present in any emitted spine skeleton of the project.

    Reads the skeleton files already materialised in ``assets_dir`` (both the
    cached-extracted and source-backed project paths write them before this
    runs).  Used by festival greeting selection to keep ``greet`` when the
    skin's skeleton has it, instead of copying an arbitrary first greet event.
    """
    candidates: set[str] = {"greet", "idle", "animation"}
    candidates.update(collect_animation_names(events))
    for sp in scene.get("spines") or []:
        if not isinstance(sp, dict) or _is_cloud_overlay_scene_spine(sp):
            continue
        anim = sp.get("animationName")
        if isinstance(anim, str) and anim:
            candidates.add(anim)
    available: set[str] = set()
    for sp in scene.get("spines") or []:
        if not isinstance(sp, dict) or _is_cloud_overlay_scene_spine(sp):
            continue
        skel_name = str(sp.get("skeletonFileName") or "")
        if not skel_name:
            continue
        path = assets_dir / skel_name
        if not path.is_file():
            continue
        try:
            raw = path.read_bytes()
        except OSError:
            continue
        for name in candidates:
            if name not in available and animation_exists(raw, name):
                available.add(name)
    return available


def _copy_extracted_assets(
    src_dir: Path, assets_dir: Path, *, resolve_audio: bool
) -> None:
    """Copy a cached ``extracted/<slug>/assets`` tree into a project assets dir.

    Older extracted packages may still contain the ignored HarmoniousMask
    cloud overlay files (``MainUI_Cloud.{skel,atlas,png}`` / HarmoniousMask
    paths); never copy them and clean any stale copies in the destination.
    """
    assets_dir.mkdir(parents=True, exist_ok=True)
    for p in sorted(assets_dir.rglob("*")):
        if p.is_file() and _is_ignored_cloud_asset(p.relative_to(assets_dir)):
            p.unlink()
    for p in sorted(src_dir.rglob("*")):
        if not p.is_file():
            continue
        rel = p.relative_to(src_dir)
        if _is_ignored_cloud_asset(rel):
            continue
        if not resolve_audio and rel.parts and rel.parts[0] in ("voice", "bgm"):
            continue
        dest = assets_dir / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(p, dest)


def _normalize_extracted_exported(
    manifest: dict[str, Any] | None,
    *,
    assets_dir: Path,
    cfg: dict[str, Any],
    repo_root: Path | str | None,
    resolve_audio: bool,
    warnings: list[str],
) -> tuple[dict[str, Any], bool]:
    manifest = manifest or {}
    exported = dict(manifest.get("exported") or {})
    for key in ("textures", "spines", "particle_textures", "theme_assets", "audio", "skipped_audio"):
        if not isinstance(exported.get(key), list):
            exported[key] = []
    if not isinstance(exported.get("pointer_trail_textures"), list):
        exported["pointer_trail_textures"] = []
    # Theme skin images live in the repo (public/assets or tracked demo), so
    # refreshing them from the repo keeps profile changes working.
    exported["theme_assets"] = _copy_ui_theme_assets(cfg, assets_dir, repo_root, warnings)
    _warn_missing_pointer_trail_textures(cfg, assets_dir, warnings)
    for w in manifest.get("asset_warnings") or []:
        if isinstance(w, str) and w not in warnings:
            warnings.append(w)
    if resolve_audio:
        audio_resolved = bool(manifest.get("audio_resolved", bool(exported.get("audio"))))
        for item in exported.get("audio") or []:
            if isinstance(item, dict) and isinstance(item.get("file"), str):
                item["out"] = str(assets_dir / item["file"])
        if not audio_resolved and not exported.get("skipped_audio"):
            warnings.append("audio was not extracted into the cached package (run unpack with --ffmpeg)")
        elif exported.get("skipped_audio") and not any(
            "audio file(s) were not transcoded" in w for w in warnings
        ):
            warnings.append(
                f"{len(exported['skipped_audio'])} audio file(s) were not transcoded (see skipped_audio)"
            )
    else:
        exported["audio"] = []
        exported["skipped_audio"] = []
        audio_resolved = False
    return exported, audio_resolved


def _project_scene_into(
    scene: dict[str, Any],
    out_dir: Path | str,
    *,
    store: BundleStore | None = None,
    profile: dict[str, Any],
    asset_map_path: Path | str | None = None,
    ffmpeg_exe: str | None = None,
    shell_from: Path | str | None = None,
    resolve_audio: bool = True,
    repo_root: Path | str | None = None,
    extracted_assets: Path | str | None = None,
    extracted_manifest: dict[str, Any] | None = None,
    festival_manifest: dict[str, Any] | None = None,
    frame_thumbnail: bool = False,
) -> dict[str, Any]:
    out_dir = Path(out_dir)
    assets_dir = out_dir / "assets"
    assets_dir.mkdir(parents=True, exist_ok=True)
    warnings: list[str] = list(scene.get("warnings") or [])
    warnings = apply_profile_warnings(warnings, profile)

    spine_mix_report: dict[str, Any] = {}
    cfg, events_doc = build_config_document(
        scene, profile, warnings, spine_mix_out=spine_mix_report
    )
    events = list(events_doc.get("events") or [])

    shell_info: dict[str, Any] | None = None
    if shell_from:
        validated_shell = verify_shell(shell_from)
        shell_info = dict(validated_shell)

    if extracted_assets is not None:
        src_assets = Path(extracted_assets)
        if not src_assets.is_dir():
            raise PipelineError(f"extracted assets directory not found: {src_assets}")
        _copy_extracted_assets(src_assets, assets_dir, resolve_audio=resolve_audio)
        exported, audio_resolved = _normalize_extracted_exported(
            extracted_manifest,
            assets_dir=assets_dir,
            cfg=cfg,
            repo_root=repo_root,
            resolve_audio=resolve_audio,
            warnings=warnings,
        )
    else:
        if store is None:
            raise PipelineError("project_scene requires a BundleStore when not using extracted assets")
        asset_result = export_scene_assets(
            scene,
            assets_dir,
            cfg=cfg,
            store=store,
            asset_map_path=asset_map_path,
            ffmpeg_exe=ffmpeg_exe,
            resolve_audio=resolve_audio,
            repo_root=repo_root,
        )
        exported = asset_result["exported"]
        audio_resolved = bool(asset_result["audio_resolved"])
        warnings.extend(asset_result["warnings"])

    # Per-character festival greetings: merge the four holiday events and copy
    # their cached OGGs unless an existing custom event already covers the
    # holiday (the calibrated S9/S8/S6 wallpapers stay unchanged).
    if festival_manifest is not None:
        available_animations = _scene_available_animations(scene, assets_dir, events)
        festival_ok = festival_mod.apply_festival_voices(
            cfg,
            events,
            festival_manifest,
            assets_dir=assets_dir,
            resolve_audio=resolve_audio,
            exported=exported,
            warnings=warnings,
            available_animations=available_animations,
        )
        if not festival_ok:
            audio_resolved = False
    events_doc["events"] = events

    # ---------------- write config/events ----------------------------
    config_path = assets_dir / "config.json"
    config_path.write_text(
        json.dumps(cfg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    events_path = assets_dir / "events.jsonc"
    write_events_jsonc(events_path, events)

    # optional engine shell copy (index.html/bundle.js/project.json)
    if shell_from and shell_info is not None:
        src = Path(shell_from)
        for name in ("index.html", "bundle.js", "bundle.js.map", "project.json", "preview.jpg"):
            sp = src / name
            if sp.is_file():
                shutil.copy2(sp, out_dir / name)
        write_engine_manifest(out_dir, shell_info)

    # optional max-frame thumbnail for the free-framing settings preview map
    thumbnail_info: dict[str, Any] | None = None
    if frame_thumbnail:
        thumbnail_info = generate_frame_thumbnail(
            out_dir,
            slug=str(scene.get("slug") or out_dir.name),
        )
        if thumbnail_info.get("generated"):
            write_frame_thumbnail_config(config_path, str(thumbnail_info["file"]))
            fname = str(thumbnail_info["file"])
            if fname not in exported["theme_assets"]:
                exported["theme_assets"].append(fname)
        else:
            warnings.append(
                "frame thumbnail skipped: " + str(thumbnail_info.get("reason") or "unknown reason")
            )

    game_framing = scene.get("gameFraming")
    if not isinstance(game_framing, dict):
        # Old cached scene.json predating gameFraming: keep the legacy 30.0
        # default so projection stays byte-identical.  30 has been disproved
        # as a game value (the UI form truth is 37.5); re-run unpack to get
        # the derived unit_scale.
        scene_canvas = scene.get("canvas") or {}
        game_framing = {
            "available": False,
            "source": "pre_extracted_scene",
            "reason": "extracted scene predates CanvasScaler gameFraming metadata; re-run unpack",
            "fit_aspect": None,
            "match_width_or_height": None,
            "reference_resolution": None,
            "design_canvas": {
                "width": int(round(float(scene_canvas.get("width", cfg.get("width", 1700)) or 1700))),
                "height": int(round(float(scene_canvas.get("height", cfg.get("height", 750)) or 750))),
            },
            "world_units_per_prefab_unit": None,
            "design_px_per_world_unit": None,
            "unit_scale": {
                "source": "legacy_default",
                "baseline_available": False,
                "design_px_per_world_unit": 30.0,
                "legacy_design_px_per_world_unit": 30.0,
            },
        }
        warnings.append(
            "scene has no gameFraming metadata (extracted before CanvasScaler parsing); "
            "re-run unpack to refresh"
        )
    result = {
        "out_dir": str(out_dir),
        "assets_dir": str(assets_dir),
        "config": str(config_path),
        "events": str(events_path),
        # False = voices/bgm were never transcoded (--no-audio, or the assetMap
        # was unavailable): validate must not report the missing files as errors.
        "audio_resolved": audio_resolved,
        "mesh_counts": {
            "texture": len(scene.get("textures") or []),
            "spine": len(scene.get("spines") or []),
            "particle": len(scene.get("particles") or []),
        },
        "exported": exported,
        "warnings": warnings,
        "profile": profile_public_summary(profile),
        "gameFraming": game_framing,
    }
    if spine_mix_report:
        result["spineMix"] = spine_mix_report
    if thumbnail_info is not None:
        result["frame_thumbnail"] = thumbnail_info
    if shell_info is not None:
        result["shell"] = shell_info
    # strip bulky metadata from manifest
    manifest = dict(result)
    manifest["exported"] = {
        "textures": len(exported["textures"]),
        "spines": len(exported["spines"]),
        "particle_textures": len(exported["particle_textures"]),
        "pointer_trail_textures": exported.get("pointer_trail_textures", []),
        "theme_assets": exported.get("theme_assets", []),
        "audio": len(exported["audio"]),
        "skipped_audio": exported["skipped_audio"],
    }
    manifest["audio_resolved"] = result["audio_resolved"]
    manifest["profile"] = result["profile"]
    if shell_info is not None:
        manifest["shell"] = shell_info
    (out_dir / "project_manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    return result


def project_scene(
    scene: dict[str, Any],
    out_dir: Path | str,
    *,
    store: BundleStore | None = None,
    profile: dict[str, Any],
    asset_map_path: Path | str | None = None,
    ffmpeg_exe: str | None = None,
    shell_from: Path | str | None = None,
    resolve_audio: bool = True,
    repo_root: Path | str | None = None,
    extracted_assets: Path | str | None = None,
    extracted_manifest: dict[str, Any] | None = None,
    festival_manifest: dict[str, Any] | None = None,
    frame_thumbnail: bool = False,
) -> dict[str, Any]:
    """Build a project in staging and atomically replace the destination.

    Reusing a project directory must not leave assets from an older scene.  The
    staging directory also keeps a failed rebuild from destroying the last
    usable project.
    """
    final_dir = Path(out_dir)
    final_dir.parent.mkdir(parents=True, exist_ok=True)
    staging_dir = final_dir.parent / f".{final_dir.name}.tmp-{uuid.uuid4().hex[:8]}"
    backup_dir: Path | None = None
    try:
        result = _project_scene_into(
            scene,
            staging_dir,
            store=store,
            profile=profile,
            asset_map_path=asset_map_path,
            ffmpeg_exe=ffmpeg_exe,
            shell_from=shell_from,
            resolve_audio=resolve_audio,
            repo_root=repo_root,
            extracted_assets=extracted_assets,
            extracted_manifest=extracted_manifest,
            festival_manifest=festival_manifest,
            frame_thumbnail=frame_thumbnail,
        )
        # Keep existing per-project WE metadata when the shell source (e.g.
        # dist/) does not carry its own project.json/preview.jpg.  This applies
        # even without shell_from: atomic staging must not delete metadata that
        # belongs to the Wallpaper Engine project rather than the scene.
        for meta_name in ("project.json", "preview.jpg"):
            dst = staging_dir / meta_name
            old = final_dir / meta_name
            if not dst.is_file() and old.is_file():
                shutil.copy2(old, dst)
        final_assets = final_dir / "assets"
        path_map = {
            "out_dir": str(final_dir),
            "assets_dir": str(final_assets),
            "config": str(final_assets / "config.json"),
            "events": str(final_assets / "events.jsonc"),
        }
        manifest_path = staging_dir / "project_manifest.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest.update(path_map)
        thumb_info = manifest.get("frame_thumbnail")
        if isinstance(thumb_info, dict) and isinstance(thumb_info.get("path"), str):
            fixed_thumb_path = str(final_assets / Path(thumb_info["path"]).name)
            thumb_info["path"] = fixed_thumb_path
            if isinstance(result.get("frame_thumbnail"), dict):
                result["frame_thumbnail"]["path"] = fixed_thumb_path
        manifest_path.write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        if final_dir.exists():
            backup_dir = final_dir.parent / f".{final_dir.name}.old-{uuid.uuid4().hex[:8]}"
            os.replace(final_dir, backup_dir)
        os.replace(staging_dir, final_dir)
        if backup_dir is not None:
            shutil.rmtree(backup_dir, ignore_errors=True)
        result.update(path_map)
        return result
    except Exception:
        shutil.rmtree(staging_dir, ignore_errors=True)
        if backup_dir is not None and not final_dir.exists():
            os.replace(backup_dir, final_dir)
        raise
