"""S4 golden comparison: generated S9 project vs demo/public golden config."""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

from PIL import Image

from ..adapters.jsonc import load_jsonc

DEFAULT_TOLERANCES = {
    "scalar": 1e-4,
    "texture_size": 0.05,
    "texture_pos": 0.05,
    "spine_pos": 1.0,
    "spine_scale": 0.005,
    "particle_num": 1e-3,
    "particle_geom": 0.05,
}


def _load_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8-sig"))


def _nested_get(cfg: dict[str, Any], path: tuple[str, ...]) -> tuple[bool, Any]:
    """Return ``(present, value)`` for a nested config key; absent ⇒ ``(False, None)``."""
    cur: Any = cfg
    for part in path:
        if not isinstance(cur, dict) or part not in cur:
            return False, None
        cur = cur[part]
    return True, cur


def _close(a: float, b: float, abs_tol: float, rel_tol: float = 0.0) -> bool:
    if not (math.isfinite(a) and math.isfinite(b)):
        return a == b
    return abs(a - b) <= abs_tol + rel_tol * max(abs(a), abs(b))


def _diff_values(
    gen: Any,
    gold: Any,
    path: str,
    diffs: list[dict[str, Any]],
    tol_abs: float,
    tol_rel: float = 0.0,
) -> None:
    if isinstance(gen, bool) or isinstance(gold, bool):
        if bool(gen) != bool(gold):
            diffs.append({"path": path, "generated": gen, "golden": gold})
        return
    if isinstance(gen, (int, float)) and isinstance(gold, (int, float)):
        if not _close(float(gen), float(gold), tol_abs, tol_rel):
            diffs.append(
                {
                    "path": path,
                    "generated": gen,
                    "golden": gold,
                    "delta": round(float(gen) - float(gold), 6),
                }
            )
        return
    if isinstance(gen, dict) and isinstance(gold, dict):
        for k in sorted(set(gen) | set(gold)):
            if k not in gen:
                diffs.append({"path": f"{path}.{k}" if path else k, "generated": "<missing>", "golden": gold[k]})
            elif k not in gold:
                diffs.append({"path": f"{path}.{k}" if path else k, "generated": gen[k], "golden": "<missing>"})
            else:
                _diff_values(gen[k], gold[k], f"{path}.{k}" if path else k, diffs, tol_abs, tol_rel)
        return
    if isinstance(gen, list) and isinstance(gold, list):
        if len(gen) != len(gold):
            diffs.append(
                {
                    "path": path + ".length",
                    "generated": len(gen),
                    "golden": len(gold),
                }
            )
        for i in range(min(len(gen), len(gold))):
            _diff_values(gen[i], gold[i], f"{path}[{i}]", diffs, tol_abs, tol_rel)
        return
    if gen != gold:
        diffs.append({"path": path, "generated": gen, "golden": gold})


def _mesh_maps(cfg: dict[str, Any]) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {"texture": {}, "spine": {}, "particle": {}}
    for m in cfg.get("meshes") or []:
        t = m.get("type")
        if t == "texture":
            out["texture"][m.get("textureFileName")] = m
        elif t == "spine":
            out["spine"][m.get("skeletonFileName")] = m
        elif t == "particle":
            out["particle"][m.get("name")] = m
    return out


def _compare_meshes(report: dict[str, Any], gen_cfg: dict[str, Any], gold_cfg: dict[str, Any], tol: dict[str, float]) -> None:
    gen = _mesh_maps(gen_cfg)
    gold = _mesh_maps(gold_cfg)
    mesh_report: dict[str, Any] = {}
    for kind in ("texture", "spine", "particle"):
        gnames = set(gen[kind])
        onames = set(gold[kind])
        kind_report: dict[str, Any] = {
            "generated_count": len(gnames),
            "golden_count": len(onames),
            "missing": sorted(onames - gnames),
            "extra": sorted(gnames - onames),
            "layers": {},
            "max_abs_position_error": 0.0,
            "max_abs_size_error": 0.0,
            "max_abs_scale_error": 0.0,
        }
        for name in sorted(gnames & onames):
            gm = gen[kind][name]
            om = gold[kind][name]
            diffs: list[dict[str, Any]] = []
            if kind == "texture":
                _diff_values(gm.get("width"), om.get("width"), "width", diffs, tol["texture_size"])
                _diff_values(gm.get("height"), om.get("height"), "height", diffs, tol["texture_size"])
                _diff_values(gm.get("position"), om.get("position"), "position", diffs, tol["texture_pos"])
                kind_report["max_abs_size_error"] = max(
                    kind_report["max_abs_size_error"],
                    abs(float(gm.get("width", 0)) - float(om.get("width", 0))),
                    abs(float(gm.get("height", 0)) - float(om.get("height", 0))),
                )
            elif kind == "spine":
                _diff_values(gm.get("scale"), om.get("scale"), "scale", diffs, tol["spine_scale"], 1e-4)
                _diff_values(gm.get("position"), om.get("position"), "position", diffs, tol["spine_pos"])
                for key in ("animationName", "atlasFileName"):
                    if gm.get(key) != om.get(key):
                        diffs.append({"path": key, "generated": gm.get(key), "golden": om.get(key)})
                kind_report["max_abs_scale_error"] = max(
                    kind_report["max_abs_scale_error"],
                    abs(float(gm.get("scale", 0)) - float(om.get("scale", 0))),
                )
            else:
                def _pcmp(genv, goldv, path, dlist):
                    if isinstance(genv, dict) and isinstance(goldv, dict):
                        for kk in sorted(set(genv) | set(goldv)):
                            if kk not in genv:
                                dlist.append({"path": f"{path}.{kk}", "generated": "<missing>", "golden": goldv[kk]})
                            elif kk not in goldv:
                                dlist.append({"path": f"{path}.{kk}", "generated": genv[kk], "golden": "<missing>"})
                            else:
                                _pcmp(genv[kk], goldv[kk], f"{path}.{kk}", dlist)
                    elif isinstance(genv, list) and isinstance(goldv, list):
                        if len(genv) != len(goldv):
                            dlist.append({"path": path + ".length", "generated": len(genv), "golden": len(goldv)})
                        for ii in range(min(len(genv), len(goldv))):
                            _pcmp(genv[ii], goldv[ii], f"{path}[{ii}]", dlist)
                    else:
                        tv = tol["particle_geom"] if any(s in path for s in (".position", ".unitScale")) else tol["particle_num"]
                        _diff_values(genv, goldv, path, dlist, tv, 1e-4)
                _pcmp(gm, om, "particle", diffs)
            gp = gm.get("position") or {}
            op = om.get("position") or {}
            for axis in ("x", "y", "z"):
                kind_report["max_abs_position_error"] = max(
                    kind_report["max_abs_position_error"],
                    abs(float(gp.get(axis, 0)) - float(op.get(axis, 0))),
                )
            kind_report["layers"][name] = diffs
        mesh_report[kind] = kind_report
    report["meshes"] = mesh_report


def _compare_events(report: dict[str, Any], gen_events: list[dict[str, Any]], gold_events: list[dict[str, Any]]) -> None:
    gen_by = {str(e.get("id")): e for e in gen_events if isinstance(e, dict)}
    gold_by = {str(e.get("id")): e for e in gold_events if isinstance(e, dict)}
    diffs: list[dict[str, Any]] = []
    for eid in sorted(set(gen_by) | set(gold_by)):
        if eid not in gen_by:
            diffs.append({"id": eid, "issue": "missing_in_generated"})
            continue
        if eid not in gold_by:
            diffs.append({"id": eid, "issue": "extra_in_generated"})
            continue
        g = gen_by[eid]
        o = gold_by[eid]
        for k in sorted(set(g) | set(o)):
            if k in ("note",):
                continue
            if k not in g:
                diffs.append({"id": eid, "field": k, "issue": "missing", "golden": o[k]})
            elif k not in o:
                diffs.append({"id": eid, "field": k, "issue": "extra", "generated": g[k]})
            elif g[k] != o[k]:
                diffs.append({"id": eid, "field": k, "generated": g[k], "golden": o[k]})
    report["events"] = {
        "generated_count": len(gen_events),
        "golden_count": len(gold_events),
        "builtin_generated": sum(1 for e in gen_events if str(e.get("id", "")).startswith("game:")),
        "builtin_golden": sum(1 for e in gold_events if str(e.get("id", "")).startswith("game:")),
        "custom_generated": sum(1 for e in gen_events if str(e.get("id", "")).startswith("custom:")),
        "custom_golden": sum(1 for e in gold_events if str(e.get("id", "")).startswith("custom:")),
        "missing": sorted(set(gold_by) - set(gen_by)),
        "extra": sorted(set(gen_by) - set(gold_by)),
        "diffs": diffs,
    }


def _particle_texture_files(m: dict[str, Any]) -> list[str]:
    """Every texture filename referenced by a particle config mesh."""
    out: list[str] = []
    for key in ("textureFileName", "maskFileName", "mask02FileName"):
        v = m.get(key)
        if isinstance(v, str) and v:
            out.append(v)
    for container_key in ("raodong", "dissolve"):
        c = m.get(container_key)
        if isinstance(c, dict):
            v = c.get("textureFileName")
            if isinstance(v, str) and v:
                out.append(v)
    trail = m.get("trail")
    if isinstance(trail, dict):
        for key in ("textureFileName", "maskFileName", "mask02FileName"):
            v = trail.get(key)
            if isinstance(v, str) and v:
                out.append(v)
        rd = trail.get("raodong")
        if isinstance(rd, dict):
            v = rd.get("textureFileName")
            if isinstance(v, str) and v:
                out.append(v)
    return out


def _compare_assets(report: dict[str, Any], gen_assets: Path, gold_assets: Path) -> None:
    gen_cfg = _load_json(gen_assets / "config.json")
    gold_cfg = _load_json(gold_assets / "config.json")
    gen_meshes = [m for m in gen_cfg.get("meshes") or []]
    gold_meshes = [m for m in gold_cfg.get("meshes") or []]
    asset_report: dict[str, Any] = {"missing_files": [], "pixel_checks": {}, "golden_extra_files": []}
    needed: set[str] = set()
    for m in gen_meshes:
        if m.get("type") == "texture":
            needed.add(m.get("textureFileName"))
        elif m.get("type") == "spine":
            needed.add(m.get("skeletonFileName"))
            needed.add(m.get("atlasFileName"))
        elif m.get("type") == "particle":
            needed.update(_particle_texture_files(m))
    for m in gold_meshes:
        if m.get("type") == "texture":
            needed.add(m.get("textureFileName"))
        elif m.get("type") == "spine":
            needed.add(m.get("skeletonFileName"))
            needed.add(m.get("atlasFileName"))
        elif m.get("type") == "particle":
            needed.update(_particle_texture_files(m))
    for gcfg in (gen_cfg, gold_cfg):
        bgm = (gcfg.get("bgm") or {}).get("file")
        if bgm:
            needed.add("bgm/" + bgm)
    for name in sorted(n for n in needed if n):
        for label, base in (("generated", gen_assets), ("golden", gold_assets)):
            p = base / name
            if not p.is_file() and (base / "voice" / Path(name).name).is_file():
                p = base / "voice" / Path(name).name
            if not p.is_file():
                asset_report["missing_files"].append({"side": label, "file": name})
    # pixel comparison for common PNGs
    for p in sorted(gen_assets.glob("*.png")):
        gp = gold_assets / p.name
        if not gp.is_file():
            continue
        try:
            ga = Image.open(p).convert("RGBA")
            gg = Image.open(gp).convert("RGBA")
            if ga.size != gg.size:
                asset_report["pixel_checks"][p.name] = {
                    "size_generated": list(ga.size),
                    "size_golden": list(gg.size),
                    "mad": None,
                }
                continue
            import numpy as np

            a = np.asarray(ga, dtype=np.int16)
            b = np.asarray(gg, dtype=np.int16)
            diff = np.abs(a - b)
            asset_report["pixel_checks"][p.name] = {
                "size_generated": list(ga.size),
                "size_golden": list(gg.size),
                "max_abs": int(diff.max()),
                "mean_abs": round(float(diff.mean()), 5),
                "nonzero_pixels": int((diff.max(axis=2) > 0).sum()),
            }
        except Exception as exc:
            asset_report["pixel_checks"][p.name] = {"error": f"{type(exc).__name__}: {exc}"}
    genesis = {p.name for p in gen_assets.glob("*.png")}
    goldset = {p.name for p in gold_assets.glob("*.png")}
    asset_report["golden_only_png"] = sorted(goldset - genesis)
    asset_report["generated_only_png"] = sorted(genesis - goldset)
    # voice/bgm counts
    gen_voice = sorted(p.name for p in (gen_assets / "voice").glob("*")) if (gen_assets / "voice").is_dir() else []
    gold_voice = sorted(p.name for p in (gold_assets / "voice").glob("*")) if (gold_assets / "voice").is_dir() else []
    asset_report["voice_generated"] = len(gen_voice)
    asset_report["voice_golden"] = len(gold_voice)
    asset_report["voice_missing"] = sorted(set(gold_voice) - set(gen_voice))
    asset_report["voice_extra"] = sorted(set(gen_voice) - set(gold_voice))
    gen_bgm = sorted(p.name for p in (gen_assets / "bgm").glob("*")) if (gen_assets / "bgm").is_dir() else []
    gold_bgm = sorted(p.name for p in (gold_assets / "bgm").glob("*")) if (gold_assets / "bgm").is_dir() else []
    asset_report["bgm_generated"] = gen_bgm
    asset_report["bgm_golden"] = gold_bgm
    report["assets"] = asset_report


def compare_golden(
    project_dir: Path | str,
    golden_assets: Path | str,
    *,
    tolerances: dict[str, float] | None = None,
) -> dict[str, Any]:
    tol = dict(DEFAULT_TOLERANCES)
    if tolerances:
        tol.update(tolerances)
    project = Path(project_dir)
    gen_assets = project / "assets" if (project / "assets").is_dir() else project
    gold_assets = Path(golden_assets)
    report: dict[str, Any] = {
        "project": str(project),
        "golden": str(gold_assets),
        "tolerances": tol,
        "config": {},
        "events": {},
        "meshes": {},
        "assets": {},
    }
    gen_cfg = _load_json(gen_assets / "config.json")
    gold_cfg = _load_json(gold_assets / "config.json")
    cfg_diffs: list[dict[str, Any]] = []
    for key in (
        "width",
        "height",
        "fov",
        "projection",
        "fitAspect",
        "dpr",
        "antialias",
        "maxFps",
        "cameraX",
    ):
        if key not in gen_cfg or key not in gold_cfg:
            continue
        _diff_values(gen_cfg.get(key), gold_cfg.get(key), key, cfg_diffs, tol["scalar"], 1e-6)
    # Nested Spine baseline keys: compared only when both sides present it
    # (same convention as flat keys above; old goldens without the keys are
    # not flagged).
    for path in (("spine", "trackModel"), ("subtitle", "touchFeedbackMode")):
        gen_has, gen_val = _nested_get(gen_cfg, path)
        gold_has, gold_val = _nested_get(gold_cfg, path)
        if not (gen_has and gold_has):
            continue
        _diff_values(gen_val, gold_val, ".".join(path), cfg_diffs, tol["scalar"], 1e-6)
    report["config"] = {"diffs": cfg_diffs}
    _compare_meshes(report, gen_cfg, gold_cfg, tol)
    # events
    gen_events_path = gen_assets / "events.jsonc"
    gold_events_path = gold_assets / "events.jsonc"
    gen_events = (load_jsonc(gen_events_path) or {}).get("events") or [] if gen_events_path.is_file() else []
    gold_events = (load_jsonc(gold_events_path) or {}).get("events") or [] if gold_events_path.is_file() else []
    _compare_events(report, gen_events, gold_events)
    _compare_assets(report, gen_assets, gold_assets)
    # pass/fail summary
    issues: list[str] = []
    if cfg_diffs:
        issues.append(f"config: {len(cfg_diffs)} diff(s)")
    for kind, kr in report["meshes"].items():
        bad_layers = {k: v for k, v in kr["layers"].items() if v}
        if kr["missing"] or kr["extra"] or bad_layers:
            issues.append(
                f"meshes[{kind}]: missing={kr['missing']} extra={kr['extra']} diff_layers={list(bad_layers)}"
            )
    if report["events"]["diffs"] or report["events"]["missing"] or report["events"]["extra"]:
        issues.append(
            f"events: diffs={len(report['events']['diffs'])} missing={report['events']['missing']} extra={report['events']['extra']}"
        )
    if report["assets"]["missing_files"]:
        issues.append(f"assets: missing {len(report['assets']['missing_files'])} file(s)")
    if report["assets"].get("voice_missing"):
        issues.append(f"audio: missing voice files {report['assets']['voice_missing']}")
    report["summary"] = {
        "ok": not issues,
        "issues": issues,
    }
    return report
