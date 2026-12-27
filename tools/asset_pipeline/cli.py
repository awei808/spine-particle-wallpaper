"""Command-line entry point for the asset pipeline (P0 skeleton + sources).

Usage examples (run from the repository root)::

    python tools/asset_pipeline/cli.py --help
    python tools/asset_pipeline/cli.py doctor --root <Android>
    python tools/asset_pipeline/cli.py restore --root <Android> --apk <base.apk>
    python tools/asset_pipeline/cli.py index --root <Android> \
        --lua-ab <Android>/16_luaab/luajit/luajit_base.ab.x64 \
        --out work/asset-cache/index.sqlite
    python tools/asset_pipeline/cli.py catalog --root <Android>
    python tools/asset_pipeline/cli.py plan --skin "星见亚砂/盛夏游乐场" \
        --catalog work/asset-cache/catalog.json \
        --out work/plans/Asuna_S9.json

Only ``restore --apply`` ever writes inside the resource root; everything else
is read-only towards the game resource tree and writes only to explicit paths
(``work/`` / ``build/`` are gitignored).
"""

from __future__ import annotations

import argparse
import copy
import json
import os
import platform
import shutil
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

if __package__ in (None, ""):  # executed as `python tools/asset_pipeline/cli.py`
    _REPO_ROOT = Path(__file__).resolve().parents[2]
    if str(_REPO_ROOT) not in sys.path:
        sys.path.insert(0, str(_REPO_ROOT))
else:
    _REPO_ROOT = Path(__file__).resolve().parents[2]

from tools.asset_pipeline import PIPELINE_VERSION, __version__
from spine_particle_decoder.ab_reader import unitypy_status
from tools.asset_pipeline.decode.asset_index import (
    IndexReport,
    build_index,
    write_json_atomic,
)
from tools.asset_pipeline.errors import PipelineError, SourceError
from tools.asset_pipeline.sources.catalog import (
    build_catalog,
    find_skins,
    pick_primary_skin,
)
from tools.asset_pipeline.sources.lua_source import (
    LuaJitSource,
    LuaTableRepository,
    lua_status,
)
from tools.asset_pipeline.sources.resource_root import (
    ResourceRoot,
    apply_restore,
    restore_plan,
)

from tools.asset_pipeline.adapters import festival as festival_mod
from tools.asset_pipeline.adapters.events_builder import build_events
from tools.asset_pipeline.adapters.scene_model import (
    _candidates_for,
    build_scene_model,
)
from tools.asset_pipeline.profiles import (
    CANDIDATE_WARNING_PREFIX,
    LEGACY_NO_OVERRIDE_WARNING,
    load_profile,
    profile_public_summary,
)
from tools.asset_pipeline.adapters.we_projector import (
    build_config_document,
    export_scene_assets,
    project_scene,
)
from tools.asset_pipeline.decode import audio as audio_mod
from tools.asset_pipeline.frame_thumb import (
    THUMBNAIL_WIDTH as FRAME_THUMB_WIDTH,
    generate_frame_thumbnail,
    write_frame_thumbnail_config,
)
from spine_particle_decoder.bundle_store import BundleStore
from spine_particle_decoder.game_framing import read_game_baseline
from spine_particle_decoder.prefab_walk import walk_prefab_scene
from tools.asset_pipeline.extracted import (
    ASSETS_DIRNAME,
    MANIFEST_FILE,
    SCENE_FILE,
    SCHEMA as EXTRACTED_SCHEMA,
    file_fingerprint,
    load_manifest,
    package_paths,
    profile_fingerprint,
    selected_fingerprint,
    source_file_key,
    validate_extracted_package,
)
from tools.asset_pipeline.validate.golden import compare_golden
from tools.asset_pipeline.validate.skeleton import validate_project

REPO_ROOT = _REPO_ROOT
DEFAULT_WORK_DIR = REPO_ROOT / "work"
DEFAULT_INDEX_OUT = DEFAULT_WORK_DIR / "asset-cache" / "index.sqlite"
DEFAULT_CATALOG_OUT = DEFAULT_WORK_DIR / "asset-cache" / "catalog.json"
DEFAULT_EXTRACTED_DIR = DEFAULT_WORK_DIR / "extracted"
DEFAULT_FESTIVAL_DIR = DEFAULT_WORK_DIR / "festival-voices"
LUA_AB_REL = Path("16_luaab/luajit/luajit_base.ab.x64")
ASSET_MAP_REL = Path("assetMap.clv")
ENV_ROOT = "SOULTIDE_RESOURCE_ROOT"
ENV_APK = "SOULTIDE_APK"

_EXIT_NOT_IMPLEMENTED = 2


def _setup_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass


def _print_json(data: Any) -> None:
    print(json.dumps(data, ensure_ascii=False, indent=2))


def _require_root(args: argparse.Namespace) -> Path:
    raw = getattr(args, "root", None) or os.environ.get(ENV_ROOT)
    if not raw:
        raise PipelineError(
            f"缺少 --root（或环境变量 {ENV_ROOT}）；指向资源目录 Android/"
        )
    return Path(raw)


def _require_apk(args: argparse.Namespace) -> Path:
    raw = getattr(args, "apk", None) or os.environ.get(ENV_APK)
    if not raw:
        raise PipelineError(
            f"缺少 --apk（或环境变量 {ENV_APK}）；指向 base.apk"
        )
    return Path(raw)


def _resolve_lua_ab(root: Path, args: argparse.Namespace) -> Path:
    raw = getattr(args, "lua_ab", None)
    if raw:
        return Path(raw)
    return root / LUA_AB_REL


def _resolve_asset_map(root: Path, args: argparse.Namespace) -> Path:
    raw = getattr(args, "asset_map", None)
    if raw:
        return Path(raw)
    return root / ASSET_MAP_REL


def _add_root_arg(parser: argparse.ArgumentParser, *, required_help: bool = False) -> None:
    parser.add_argument(
        "--root",
        help=(
            "资源目录（含 version.json 的 Android 目录）；"
            f"缺省读环境变量 {ENV_ROOT}"
        ),
    )


# --------------------------------------------------------------------------
# doctor
# --------------------------------------------------------------------------


def cmd_doctor(args: argparse.Namespace) -> int:
    unity_ok, unity_info = unitypy_status()
    lua_ok, lua_info = lua_status()
    deps = {
        "UnityPy": {"ok": unity_ok, "detail": unity_info},
        "lupa.luajit21": {"ok": lua_ok, "detail": lua_info},
    }
    try:
        import PIL  # type: ignore

        deps["Pillow"] = {"ok": True, "detail": str(getattr(PIL, "__version__", "unknown"))}
    except Exception as exc:  # pragma: no cover - environment dependent
        deps["Pillow"] = {"ok": False, "detail": f"{type(exc).__name__}: {exc}"}

    report: dict[str, Any] = {
        "pipeline_version": PIPELINE_VERSION,
        "cli_version": __version__,
        "python": platform.python_version(),
        "platform": platform.platform(),
        "dependencies": deps,
    }
    root_raw = getattr(args, "root", None) or os.environ.get(ENV_ROOT)
    if root_raw:
        root_info: dict[str, Any] = {"path": str(root_raw)}
        try:
            root = ResourceRoot(root_raw)
            disk = root.disk_report()
            lua_ab = _resolve_lua_ab(root.root, args)
            asset_map = _resolve_asset_map(root.root, args)
            root_info.update(
                {
                    "ok": True,
                    "meta": root.meta,
                    "disk": {
                        "total": disk.total,
                        "present": disk.present,
                        "missing": disk.missing,
                        "missing_bytes": disk.missing_bytes,
                        "missing_by_version": disk.missing_by_version,
                        "size_mismatches": len(disk.size_mismatches),
                    },
                    "lua_ab": {"path": str(lua_ab), "exists": lua_ab.is_file()},
                    "asset_map": {"path": str(asset_map), "exists": asset_map.is_file()},
                }
            )
        except PipelineError as exc:
            root_info.update({"ok": False, "error": str(exc)})
        report["resource_root"] = root_info
    else:
        report["resource_root"] = {
            "ok": False,
            "status": f"未配置；传 --root 或设置 {ENV_ROOT}",
        }
    apk_raw = getattr(args, "apk", None) or os.environ.get(ENV_APK)
    if apk_raw:
        apk = Path(apk_raw)
        report["apk"] = {
            "path": str(apk),
            "exists": apk.is_file(),
            "size": apk.stat().st_size if apk.is_file() else None,
        }
    if args.json:
        _print_json(report)
    else:
        print(f"asset-pipeline {PIPELINE_VERSION} (python {platform.python_version()})")
        print("依赖:")
        for name, info in deps.items():
            mark = "OK" if info["ok"] else "MISSING"
            print(f"  [{mark}] {name}: {info['detail']}")
        rr = report["resource_root"]
        if rr.get("ok"):
            m = rr["meta"]
            d = rr["disk"]
            print(
                f"资源: {rr['path']} (game {m.get('game_version')}, "
                f"resource {m.get('resource_version')})"
            )
            print(
                f"  清单 {d['total']}，存在 {d['present']}，缺失 {d['missing']} "
                f"({d['missing_bytes'] / (1024 * 1024):.1f} MiB)"
            )
            if d["missing_by_version"]:
                print(f"  缺失按版本: {d['missing_by_version']}")
            print(f"  lua_ab: {'存在' if rr['lua_ab']['exists'] else '缺失'} {rr['lua_ab']['path']}")
            print(
                f"  assetMap: {'存在' if rr['asset_map']['exists'] else '缺失'} "
                f"{rr['asset_map']['path']}"
            )
        else:
            print(f"资源: {rr.get('error') or rr.get('status')}")
        if "apk" in report:
            apk_info = report["apk"]
            print(
                f"APK: {'存在' if apk_info['exists'] else '缺失'} {apk_info['path']}"
                + (f" ({apk_info['size']} bytes)" if apk_info["size"] is not None else "")
            )
    return 0


# --------------------------------------------------------------------------
# restore (dry-run by default; only --apply writes)
# --------------------------------------------------------------------------


def cmd_restore(args: argparse.Namespace) -> int:
    root = ResourceRoot(_require_root(args))
    apk_path = _require_apk(args)
    disk = root.disk_report()
    # --apply 写源目录是唯一变更操作 ⇒ 自动强制 MD5，不再允许裸 apply 只验长度
    verify_md5 = bool(args.verify_md5) or bool(args.apply)
    report, plan = restore_plan(
        root,
        apk_path,
        apk_prefix=args.apk_prefix,
        verify_md5=verify_md5,
        limit=args.limit,
    )
    summary: dict[str, Any] = {
        "root": str(root.root),
        "apk": str(apk_path),
        "manifest": {
            "total": disk.total,
            "present": disk.present,
            "missing": disk.missing,
            "missing_bytes": disk.missing_bytes,
            "missing_by_version": disk.missing_by_version,
        },
        "apk_check": {
            "prefix": report.prefix,
            "checked": report.checked,
            "found": report.found,
            "not_found": len(report.not_found),
            "size_mismatches": len(report.size_mismatches),
            "md5_mismatches": len(report.md5_mismatches),
        },
        "restorable": len(plan),
        "restorable_bytes": sum(e.length for e in plan),
        "dry_run": not bool(args.apply),
        "written": 0,
        "failed": [],
    }
    if args.apply:
        result = apply_restore(
            root,
            apk_path,
            plan,
            apk_prefix=report.prefix,
            verify_md5=verify_md5,
        )
        summary.update(
            {
                "dry_run": False,
                "written": result.written,
                "skipped_existing": result.skipped_existing,
                "failed": result.failed,
            }
        )
    if args.json:
        _print_json(summary)
    else:
        m = summary["manifest"]
        a = summary["apk_check"]
        print(
            f"资源清单 {m['total']}，存在 {m['present']}，缺失 {m['missing']} "
            f"({m['missing_bytes'] / (1024 * 1024):.1f} MiB)"
        )
        print(f"缺失按版本: {m['missing_by_version']}")
        print(
            f"APK 检查(prefix={a['prefix']}): 检查 {a['checked']}，找到 {a['found']}，"
            f"未找到 {a['not_found']}，大小不符 {a['size_mismatches']}，"
            f"MD5 不符 {a['md5_mismatches']}"
        )
        print(
            f"可补齐: {summary['restorable']} 个 "
            f"({summary['restorable_bytes'] / (1024 * 1024):.1f} MiB)"
        )
        if summary["dry_run"]:
            print("dry-run：未写入任何文件；确认后显式传 --apply 才会补齐缺失包（不覆盖已有）。")
        else:
            print(
                f"已写入 {summary['written']}，跳过已存在 {len(summary.get('skipped_existing', []))}，"
                f"失败 {len(summary['failed'])}"
            )
    if args.apply and summary["failed"]:
        return 1
    return 0


# --------------------------------------------------------------------------
# index
# --------------------------------------------------------------------------


def _manifest_meta(root: Any, disk: Any) -> dict:
    return {
        "game_version": root.meta.get("game_version"),
        "resource_version": root.meta.get("resource_version"),
        "bundles_total": len(root.entries),
        "bundles_present": disk.present,
        "bundles_missing": disk.missing,
    }


def cmd_index(args: argparse.Namespace) -> int:
    root = ResourceRoot(_require_root(args))
    asset_map = _resolve_asset_map(root.root, args)
    if not asset_map.is_file():
        raise PipelineError(f"assetMap.clv 不存在: {asset_map}")
    lua_ab = _resolve_lua_ab(root.root, args)
    out_db = Path(args.out).expanduser() if args.out else DEFAULT_INDEX_OUT
    if args.catalog_out:
        catalog_out = Path(args.catalog_out).expanduser()
    else:
        catalog_out = out_db.parent / "catalog.json"

    disk = root.disk_report()
    present_bundles = root.present_bundle_names()
    catalog: Optional[dict] = None
    catalog_error: Optional[str] = None
    if not args.skip_catalog:
        try:
            source = LuaJitSource(lua_ab)
            repo = LuaTableRepository(source)
            catalog = build_catalog(
                repo,
                asset_map_path=asset_map,
                manifest_meta=_manifest_meta(root, disk),
                present_bundles=present_bundles,
            )
        except PipelineError as exc:
            catalog_error = f"{type(exc).__name__}: {exc}"
            if not args.json:
                print(f"[status] catalog 未生成: {catalog_error}", file=sys.stderr)

    report: IndexReport = build_index(
        root,
        out_db,
        asset_map,
        catalog=catalog,
        catalog_out=catalog_out if catalog is not None else None,
    )
    output = report.to_dict()
    if args.skip_catalog:
        output["catalog_status"] = "skipped (--skip-catalog)"
    elif catalog_error:
        output["catalog_status"] = "skipped"
        output["catalog_error"] = catalog_error
    else:
        output["catalog_status"] = "ok"
        output["catalog_stats"] = catalog.get("stats") if catalog else None
    if args.json:
        _print_json(output)
    else:
        print(
            f"索引已写入 {report.db_path}: bundles={report.manifest_total}, "
            f"present={report.manifest_present}, missing={report.manifest_missing}, "
            f"assets={report.asset_map_rows}"
        )
        print(f"缺失按版本: {report.missing_by_version}")
        if report.catalog_path:
            stats = (catalog or {}).get("stats", {})
            print(
                f"catalog 已写入 {report.catalog_path}: skins={stats.get('skins')}, "
                f"souls={stats.get('souls')}, controllers={stats.get('controllers')}, "
                f"warnings={len((catalog or {}).get('warnings', []))}"
            )
        elif output.get("catalog_status"):
            print(f"catalog: {output['catalog_status']}")
        for warning in report.warnings:
            print(f"  warning: {warning}")
    if args.fail_on_missing and report.manifest_missing > 0:
        return 1
    return 0


# --------------------------------------------------------------------------
# catalog
# --------------------------------------------------------------------------


def cmd_catalog(args: argparse.Namespace) -> int:
    root = ResourceRoot(_require_root(args))
    lua_ab = _resolve_lua_ab(root.root, args)
    if not lua_ab.is_file():
        raise PipelineError(
            f"LuaJIT 资源包不存在: {lua_ab}；用 --lua-ab 指定 luajit_base.ab.x64"
        )
    asset_map: Optional[Path] = None
    if not args.no_asset_map:
        asset_map_candidate = _resolve_asset_map(root.root, args)
        if not asset_map_candidate.is_file():
            raise PipelineError(
                f"assetMap.clv 不存在: {asset_map_candidate}；用 --asset-map 指定或 --no-asset-map"
            )
        asset_map = asset_map_candidate

    source = LuaJitSource(lua_ab)
    repo = LuaTableRepository(source)
    disk = root.disk_report()
    catalog = build_catalog(
        repo,
        asset_map_path=asset_map,
        manifest_meta=_manifest_meta(root, disk),
        present_bundles=root.present_bundle_names(),
    )
    out = Path(args.out).expanduser() if args.out else DEFAULT_CATALOG_OUT
    write_json_atomic(out, catalog)

    matches_summary = None
    if args.query:
        matches = find_skins(catalog, args.query)
        primary = pick_primary_skin(matches)
        matches_summary = {
            "query": args.query,
            "count": len(matches),
            "selected": {
                k: primary.get(k)
                for k in (
                    "slug",
                    "dress_id",
                    "display_name",
                    "runtime",
                    "control_id",
                    "soul_res_id",
                )
            }
            if primary
            else None,
            "matches": [
                {
                    k: s.get(k)
                    for k in (
                        "slug",
                        "dress_id",
                        "display_name",
                        "runtime",
                        "dress_type",
                        "control_id",
                        "soul_res_id",
                        "missing_bundles",
                    )
                }
                for s in matches
            ],
        }
    summary: dict[str, Any] = {
        "out": str(out),
        "stats": catalog["stats"],
        "table_counts": catalog["table_counts"],
        "missing_bundles": catalog.get("missing_bundles", []),
        "warnings_total": len(catalog.get("warnings", [])),
        "warnings": catalog.get("warnings", [])[:20],
    }
    if matches_summary is not None:
        summary["query"] = matches_summary
    if args.json:
        _print_json(summary)
    else:
        stats = catalog["stats"]
        print(
            f"catalog 已写入 {out}: souls={stats['souls']}, "
            f"skins={stats['skins']} ({stats['skins_by_runtime']}), "
            f"controllers={stats['controllers']}, actions={stats['actions']}, "
            f"prefabs={stats['prefab_entries']}"
        )
        print(
            f"  skins_with_spine_control={stats['skins_with_spine_control']}, "
            f"skins_with_live2d={stats['skins_with_live2d']}, "
            f"warnings={len(catalog.get('warnings', []))}"
        )
        if catalog.get("missing_bundles"):
            print(f"  missing bundles: {len(catalog['missing_bundles'])}")
        for warning in catalog.get("warnings", [])[:10]:
            print(f"  warning: {warning}")
        if matches_summary is not None:
            print(f"查询 {matches_summary['query']!r}: {matches_summary['count']} 个匹配")
            for m in matches_summary["matches"][:12]:
                print(
                    f"  - slug={m['slug']} dress={m['dress_id']} runtime={m['runtime']} "
                    f"control={m['control_id']} {m['display_name']}"
                    + (
                        f" missing_bundles={len(m['missing_bundles'])}"
                        if m.get("missing_bundles")
                        else ""
                    )
                )
    if args.query and matches_summary is not None and matches_summary["count"] == 0:
        return 1
    return 0


# --------------------------------------------------------------------------
# plan (minimal catalog -> plan; actual extraction is P1)
# --------------------------------------------------------------------------


def cmd_plan(args: argparse.Namespace) -> int:
    catalog_path = Path(args.catalog).expanduser() if args.catalog else DEFAULT_CATALOG_OUT
    if not catalog_path.is_file():
        raise PipelineError(
            f"catalog 不存在: {catalog_path}；先运行 `cli.py index` 或 `cli.py catalog`"
        )
    try:
        catalog = json.loads(catalog_path.read_text(encoding="utf-8-sig"))
    except (OSError, json.JSONDecodeError) as exc:
        raise SourceError(f"无法读取 catalog {catalog_path}: {exc}") from exc
    if not isinstance(catalog, dict):
        raise SourceError(f"catalog {catalog_path} 顶层不是对象")
    matches = find_skins(catalog, args.skin)
    if not matches:
        raise PipelineError(
            f"catalog 中未找到皮肤: {args.skin!r}；用 `cli.py catalog --query` 查看匹配"
        )
    primary = pick_primary_skin(matches)
    assert primary is not None
    plan = {
        "schema": 1,
        "pipeline_version": PIPELINE_VERSION,
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "query": args.skin,
        "catalog": str(catalog_path),
        "selected": primary,
        "candidates": [
            {
                k: s.get(k)
                for k in (
                    "slug",
                    "dress_id",
                    "display_name",
                    "runtime",
                    "dress_type",
                    "control_id",
                )
            }
            for s in matches
        ],
        "stages": {
            "extract": {
                "status": "pending",
                "note": "P1: decode prefab/sprites/particles/spine/audio from AB",
            },
            "project": {
                "status": "pending",
                "note": "P1: adapt to WE config.json/events.jsonc/assets",
            },
            "validate": {
                "status": "pending",
                "note": "P1: validateEvents --strict, voiceManifest, golden compare",
            },
        },
        "notes": [
            "P0 plan: skin metadata + controlId + prefab dependency hints.",
            "No assets are extracted by this command; decode/projection arrive in P1.",
        ],
    }
    if args.out:
        out = Path(args.out).expanduser()
    else:
        key = primary.get("slug") or primary.get("skin_key") or "plan"
        out = DEFAULT_WORK_DIR / "plans" / f"{key}.json"
    write_json_atomic(out, plan)
    if args.json:
        _print_json(
            {
                "out": str(out),
                "selected": {
                    k: primary.get(k)
                    for k in ("slug", "dress_id", "display_name", "runtime", "control_id")
                },
                "candidates": len(matches),
            }
        )
    else:
        print(
            f"plan 已写入 {out}: slug={primary.get('slug')} "
            f"dress={primary.get('dress_id')} runtime={primary.get('runtime')} "
            f"control={primary.get('control_id')}"
        )
        print(f"候选 {len(matches)} 个（已选 spine 优先/最小编号）")
    return 0


# --------------------------------------------------------------------------
# P1: extract / project / validate / batch
# --------------------------------------------------------------------------

_ENV_FFMPEG = "SOULTIDE_FFMPEG"


def _profiles_dir(args: argparse.Namespace) -> Path:
    raw = getattr(args, "profiles_dir", None)
    if raw:
        return Path(raw)
    return REPO_ROOT / "tools" / "asset_pipeline" / "profiles"


def _generated_profiles_dir(args: argparse.Namespace) -> Path:
    raw = getattr(args, "generated_profiles_dir", None)
    if raw:
        return Path(raw).expanduser()
    return DEFAULT_WORK_DIR / "generated-profiles"


def _load_profile_for(args: argparse.Namespace, slug: str) -> dict:
    return load_profile(
        slug,
        profiles_dir=_profiles_dir(args),
        override_path=getattr(args, "override", None),
        generated_profiles_dir=_generated_profiles_dir(args),
        repo_root=REPO_ROOT,
    )


def _reject_shared_override(override: Optional[str], targets: list[dict]) -> None:
    """A single --override must not be silently reused across batch targets."""
    if not override or len(targets) <= 1:
        return
    slugs = [_skin_slug(t) for t in targets]
    preview = ", ".join(slugs[:6]) + (" ..." if len(slugs) > 6 else "")
    raise PipelineError(
        f"--override {override} 只能用于单个目标，但本次匹配了 {len(targets)} 个目标 "
        f"({preview})。不要把同一个 override 误用到多个批量目标：请把该皮肤的配置放到 "
        "profiles/overrides/<slug>.json（手动 profile 优先），或用 --only 只处理一个目标。"
    )


def _add_generated_profiles_arg(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--generated-profiles-dir",
        "--generated-profiles",
        dest="generated_profiles_dir",
        help=(
            "生成候选 profile 的存储根目录（默认 work/generated-profiles；"
            "候选写入其 overrides/<slug>.json，绝不覆盖手动 profiles/overrides）"
        ),
    )


def _ffmpeg_exe(args: argparse.Namespace) -> Optional[str]:
    raw = getattr(args, "ffmpeg", None) or os.environ.get(_ENV_FFMPEG)
    return str(raw) if raw else None


def _load_json_file(path: Path, label: str) -> dict:
    if not path.is_file():
        raise PipelineError(f"{label} 不存在: {path}")
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except Exception as exc:
        raise SourceError(f"无法读取 {label} {path}: {exc}") from exc
    if not isinstance(data, dict):
        raise SourceError(f"{label} {path} 顶层不是对象")
    return data


def _resolve_catalog_path(args: argparse.Namespace, plan: Optional[dict] = None) -> Path:
    raw = getattr(args, "catalog", None)
    if raw:
        p = Path(raw)
        return p if p.is_absolute() else (Path.cwd() / p)
    if plan and plan.get("catalog"):
        p = Path(str(plan["catalog"]))
        if p.is_absolute():
            return p
        for base in (Path.cwd(), REPO_ROOT):
            if (base / p).is_file():
                return base / p
    return DEFAULT_CATALOG_OUT


def _entity_prefab_from_table(
    selected: dict,
    catalog: Optional[dict],
    repo: Any,
) -> Optional[str]:
    """Entity prefab named by ``CfgElementEntityTable[SoulAction].PrefabName``.

    The controller's ``SoulAction`` row is the authoritative source for which
    prefab the skin plays (6058 -> ``DressSpine/Asuna_S9/SoulDress_Asuna``); the
    name heuristic in :func:`_select_prefab_paths` is only a fallback for it.
    """
    if not catalog or repo is None:
        return None
    ctrl = (catalog.get("controllers") or {}).get(str(selected.get("control_id")))
    if not isinstance(ctrl, dict):
        return None
    soul_action = ctrl.get("fields", {}).get("SoulAction") if isinstance(ctrl.get("fields"), dict) else None
    if isinstance(soul_action, bool) or not isinstance(soul_action, (int, float, str)):
        return None
    try:
        table = repo.get_single("CfgElementEntityTable.lua")
        row = table.get(int(soul_action)) if isinstance(table, dict) else None
    except Exception:
        return None
    prefab_name = row.get("PrefabName") if isinstance(row, dict) else None
    if not prefab_name:
        return None
    wanted = "/" + str(prefab_name).replace("\\", "/").lower() + ".prefab"
    for p in selected.get("prefabs") or []:
        asset = str(p.get("asset") or "")
        if asset.replace("\\", "/").lower().endswith(wanted):
            return asset
    return None


def _select_prefab_paths(
    selected: dict,
    catalog: Optional[dict] = None,
    repo: Any = None,
    warnings: Optional[list[str]] = None,
) -> tuple[Optional[str], Optional[str]]:
    prefabs = selected.get("prefabs") or []
    bg_asset = None
    for p in prefabs:
        a = str(p.get("asset") or "")
        if a.lower().endswith("_background.prefab"):
            bg_asset = a
            break
    if not bg_asset:
        for p in prefabs:
            a = str(p.get("asset") or "")
            if "maincity_dress_bg" in a.lower() and a.lower().endswith(".prefab"):
                bg_asset = a
                break
    ent_asset = _entity_prefab_from_table(selected, catalog, repo)
    if ent_asset:
        return bg_asset, ent_asset
    for p in prefabs:
        a = str(p.get("asset") or "")
        low = a.lower()
        if "/dressspine/" not in low or not low.endswith(".prefab"):
            continue
        base = Path(low).name
        if not base.startswith("souldress_"):
            continue
        if any(tok in base for tok in ("_person", "_ui", "_bg_", "_bg.", "_unlock", "_tree", "_prop", "_fx", "hitarea")):
            continue
        ent_asset = a
        if warnings is not None:
            warnings.append(
                f"entity prefab {ent_asset!r} resolved by souldress_ name heuristic "
                "(CfgElementEntityTable had no PrefabName)"
            )
        break
    return bg_asset, ent_asset


_GAME_FRAMING_ARG_MAP = {
    "apk": "game_apk",
    "ui_bundle": "game_ui_bundle",
    "ui_prefab": "game_ui_prefab",
    "scene_bundle": "game_scene_bundle",
    "scene_camera": "game_scene_camera",
    "world_canvas": "game_world_canvas",
}


def _game_framing_overrides(args: argparse.Namespace) -> dict[str, str]:
    """Optional source overrides from CLI flags (relative paths / names)."""
    out: dict[str, str] = {}
    for key, attr in _GAME_FRAMING_ARG_MAP.items():
        value = getattr(args, attr, None)
        if isinstance(value, str) and value.strip():
            out[key] = value.strip()
    return out


def _add_game_framing_args(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--game-apk",
        help=(
            "base.apk 路径（默认按资源根候选 <root>/../base.apk、<root>/base.apk 自动发现；"
            "也可用 SOULTIDE_GAME_APK / WK_GAME_APK 或 profile calibration.gameBaseline.apk）"
        ),
    )
    parser.add_argument(
        "--game-ui-bundle",
        help="覆盖游戏 UI 资源包（默认 03_prefabs/ui.ab，相对资源根）",
    )
    parser.add_argument(
        "--game-ui-prefab",
        help="覆盖 mainui prefab 路径（默认 assets/03_prefabs/ui/mainui.prefab）",
    )
    parser.add_argument(
        "--game-scene-bundle",
        help="覆盖场景资源包（默认 01_scenes/maincity.ab，相对资源根）",
    )
    parser.add_argument(
        "--game-scene-camera",
        help="覆盖场景相机名称（默认 Main Camera）",
    )
    parser.add_argument(
        "--game-world-canvas",
        help="覆盖场景 WorldSpace Canvas 名称（默认 Weather）",
    )


def _make_store(root: Path, max_envs: int = 8) -> BundleStore:
    cache_path = DEFAULT_WORK_DIR / "asset-cache" / "cab_map.json"
    return BundleStore(root, max_envs=max_envs, cache_path=cache_path)


def _make_repo(root: Path, args: argparse.Namespace) -> LuaTableRepository:
    lua_ab = _resolve_lua_ab(root, args)
    if not lua_ab.is_file():
        raise PipelineError(f"LuaJIT 资源包不存在: {lua_ab}")
    return LuaTableRepository(LuaJitSource(lua_ab))


def _skin_slug(selected: dict) -> str:
    return str(selected.get("slug") or selected.get("skin_key") or "skin")


def _resolve_festival_dir(args: argparse.Namespace) -> Path:
    raw = getattr(args, "festival_dir", None)
    return Path(raw).expanduser() if raw else DEFAULT_FESTIVAL_DIR


def _source_fingerprints(
    root: Path,
    store: BundleStore | None,
    lua_ab: Path | None,
    asset_map: Path | None,
) -> dict[str, dict[str, int]]:
    """Fingerprint the source files a package was extracted from."""
    out: dict[str, dict[str, int]] = {}
    if store is not None:
        out.update(store.touched_files)
    for path in (lua_ab, asset_map):
        if path is None:
            continue
        try:
            if Path(path).is_file():
                out[source_file_key(path, root)] = file_fingerprint(path)
        except OSError:
            pass
    return out


def cmd_extract(args: argparse.Namespace) -> int:
    plan_path = Path(args.plan).expanduser()
    plan = _load_json_file(plan_path, "plan")
    selected = plan.get("selected")
    if not isinstance(selected, dict):
        raise PipelineError(f"plan {plan_path} 缺少 selected 对象")
    runtime = selected.get("runtime")
    if runtime and runtime != "spine":
        raise PipelineError(
            f"skin {_skin_slug(selected)} runtime={runtime}; 本管线目前只支持 spine（Live2D 未纳入）"
        )
    catalog_path = _resolve_catalog_path(args, plan)
    catalog = _load_json_file(catalog_path, "catalog")
    root = _require_root(args)
    if not root.is_dir():
        raise PipelineError(f"资源目录不存在: {root}")
    lua_ab = _resolve_lua_ab(root, args)
    asset_map = _resolve_asset_map(root, args)
    repo = _make_repo(root, args)
    slug = _skin_slug(selected)
    profile = _load_profile_for(args, slug)
    prefab_warnings: list[str] = []
    bg_asset, ent_asset = _select_prefab_paths(
        selected, catalog, repo, warnings=prefab_warnings
    )
    if not bg_asset:
        raise PipelineError(f"catalog selected 缺少 MainCity_Dress_BG prefab: {slug}")
    store = _make_store(root)
    extracted_meta: Optional[dict[str, Any]] = None
    try:
        calib = profile.get("calibration") if isinstance(profile.get("calibration"), dict) else {}
        raw_scene = walk_prefab_scene(
            store,
            bg_asset_path=bg_asset,
            entity_asset_path=ent_asset,
            candidates=_candidates_for(selected),
            point_root_name=str(calib.get("pointRootName") or "Point_Root"),
            spine_scale_name=str(calib.get("spineScaleName") or "Spine_Scale"),
            cv_point_name=str(calib.get("cvPointName") or "Cv_Point"),
        )
        # Game framing baseline: mainui.prefab CanvasScaler (ui.ab) + level0
        # UICamera from base.apk (UI form 37.5 px/world) + MainCity scene
        # metadata (maincity.ab).  Missing APK falls back to the built-in UI
        # camera constant 10.0 -> 37.5 with a warning (never 30); old cached
        # scene.json without gameFraming keeps the legacy 30 in the projector.
        try:
            game_baseline = read_game_baseline(
                store,
                profile=profile,
                overrides=_game_framing_overrides(args),
                cache_path=DEFAULT_WORK_DIR / "asset-cache" / "game_framing.json",
            )
        except Exception as exc:
            game_baseline = None
            raw_scene.setdefault("warnings", []).append(
                f"game framing baseline read failed: {type(exc).__name__}: {exc}"
            )
        scene = build_scene_model(
            store,
            raw_scene,
            selected,
            catalog,
            repo,
            profile,
            base_dir=REPO_ROOT,
            game_framing_baseline=game_baseline,
        )
        if prefab_warnings:
            scene.setdefault("warnings", []).extend(prefab_warnings)
        if not getattr(args, "no_festival", False) and not getattr(args, "no_audio", False):
            try:
                festival_mod.ensure_festival_manifest(
                    selected,
                    _resolve_festival_dir(args),
                    root=root,
                    catalog=catalog,
                    repo=repo,
                    store=store,
                    asset_map_path=asset_map,
                    ffmpeg_exe=_ffmpeg_exe(args),
                    lua_ab=lua_ab,
                    require_audio=True,
                )
            except Exception as exc:
                scene.setdefault("warnings", []).append(
                    f"festival voice cache ensure failed: {type(exc).__name__}: {exc}"
                )
        assets_out_raw = getattr(args, "assets_out", None)
        if assets_out_raw:
            assets_path = Path(assets_out_raw).expanduser()
            cfg, _ = build_config_document(scene, profile, [])
            exp = export_scene_assets(
                scene,
                assets_path,
                cfg=cfg,
                store=store,
                asset_map_path=asset_map,
                ffmpeg_exe=_ffmpeg_exe(args),
                resolve_audio=not bool(getattr(args, "no_audio", False)),
                repo_root=REPO_ROOT,
                skip_existing=False,
            )
            exported = exp["exported"]
            for item in exported.get("audio") or []:
                if isinstance(item, dict) and isinstance(item.get("out"), str):
                    try:
                        item["file"] = (
                            Path(item["out"])
                            .resolve()
                            .relative_to(assets_path.resolve())
                            .as_posix()
                        )
                    except Exception:
                        item["file"] = Path(item["out"]).name
                    item.pop("out", None)
            extracted_meta = {
                "schema": EXTRACTED_SCHEMA,
                "audio_resolved": bool(exp["audio_resolved"]),
                "exported": exported,
                "asset_warnings": exp["warnings"],
                "source_files": _source_fingerprints(root, store, lua_ab, asset_map),
            }
    finally:
        store.save_cab_cache()
        store.close()
    if not scene.get("textures") and not scene.get("spines"):
        raise PipelineError(
            f"extract produced no textures/spines for {slug}; warnings={scene.get('warnings')[:5]}"
        )
    raw_doc = {
        "schema": 1,
        "pipeline_version": PIPELINE_VERSION,
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "resource_root": str(root),
        "catalog": str(catalog_path),
        "plan": str(plan_path),
        "selected": selected,
        "profile": profile,
        "profile_fingerprint": profile.get("_profile_fingerprint"),
        "profile_provenance": profile_public_summary(profile),
        "scene": scene,
        "raw_prefab": {
            "prefab_path": raw_scene.get("prefab_path"),
            "prefab_bundle": raw_scene.get("prefab_bundle"),
            "images": len(raw_scene.get("images") or []),
            "spines": len(raw_scene.get("spines") or []),
            "particles": len(raw_scene.get("particles") or []),
            "animations": len(raw_scene.get("animations") or []),
            "warnings": raw_scene.get("warnings") or [],
        },
    }
    if extracted_meta is not None:
        raw_doc["extracted_assets"] = extracted_meta
    out = Path(args.out).expanduser() if args.out else (DEFAULT_WORK_DIR / "raw" / f"{slug}.json")
    write_json_atomic(out, raw_doc)
    summary = {
        "out": str(out),
        "slug": slug,
        "skin_key": selected.get("skin_key"),
        "textures": len(scene.get("textures") or []),
        "spines": len(scene.get("spines") or []),
        "particles": len(scene.get("particles") or []),
        "events": len((scene.get("events") or {}).get("events") or []),
        "warnings": scene.get("warnings") or [],
        "prefab": raw_doc["raw_prefab"]["prefab_path"],
    }
    if extracted_meta is not None:
        summary["assets_out"] = str(Path(args.assets_out).expanduser())
        summary["audio_resolved"] = extracted_meta["audio_resolved"]
        summary["asset_warnings"] = extracted_meta["asset_warnings"]
    if args.json:
        _print_json(summary)
    else:
        print(
            f"extract 已写入 {out}: slug={slug} textures={summary['textures']} "
            f"spines={summary['spines']} particles={summary['particles']} events={summary['events']}"
        )
        for w in summary["warnings"][:12]:
            print(f"  warning: {w}")
    return 0


def _resolve_project_festival(
    args: argparse.Namespace,
    selected: dict,
    raw_doc: dict,
    *,
    resolve_audio: bool,
) -> tuple[Optional[dict], Optional[str]]:
    """Find (or unpack when --root is available) this character's festival cache."""
    if getattr(args, "no_festival", False):
        return None, None
    festival_dir = _resolve_festival_dir(args)
    label = selected.get("english_name") or selected.get("soul_name") or selected.get("slug")
    manifest = festival_mod.find_festival_manifest_for_selected(selected, festival_dir)
    root_raw = (
        getattr(args, "root", None)
        or os.environ.get(ENV_ROOT)
        or raw_doc.get("resource_root")
    )
    root_path = Path(root_raw) if root_raw and Path(root_raw).is_dir() else None
    reason = "cache missing"
    if manifest is not None:
        ok, reason = festival_mod.validate_festival_package(
            manifest.get("_package_dir") or "",
            root=root_path,
            require_audio=resolve_audio,
        )
        if ok or not resolve_audio:
            return manifest, None
    if root_path is None or not resolve_audio:
        if manifest is not None:
            return None, f"festival voice cache invalid for {label} ({reason}); run festival-unpack --force"
        return None, f"festival voice cache missing for {label}; run festival-unpack"
    catalog = None
    cat_raw = raw_doc.get("catalog")
    if cat_raw and Path(cat_raw).is_file():
        try:
            catalog = _load_json_file(Path(cat_raw), "catalog")
        except Exception:
            catalog = None
    try:
        manifest2, _status = festival_mod.ensure_festival_manifest(
            selected,
            festival_dir,
            root=root_path,
            catalog=catalog,
            ffmpeg_exe=_ffmpeg_exe(args),
            lua_ab=_resolve_lua_ab(root_path, args),
            asset_map_path=_resolve_asset_map(root_path, args),
            require_audio=resolve_audio,
        )
    except Exception as exc:
        return manifest, f"festival voice unpack failed for {label}: {type(exc).__name__}: {exc}"
    if manifest2 is not None:
        return manifest2, None
    return manifest, f"festival voices unavailable for {label} ({reason})"


def _resolve_shell_from(
    args: argparse.Namespace, out_dir: Optional[Path] = None
) -> Path | str | None:
    """Resolve the engine shell source for generated projects.

    Precedence:
      1. explicit ``--shell-from`` (validated by ``verify_shell`` in projector);
      2. repository ``dist/`` when ``npm run build`` has produced it (always
         refresh, so a rebuild cannot silently keep a stale project bundle);
      3. an existing shell in the target project (validated, so a stale copy
         fails loudly instead of being inherited or silently dropped).
    """
    explicit = getattr(args, "shell_from", None)
    if explicit:
        return explicit
    dist = REPO_ROOT / "dist"
    if (dist / "index.html").is_file() and (dist / "bundle.js").is_file():
        return dist
    if out_dir is not None:
        target = Path(out_dir)
        if (target / "index.html").is_file() and (target / "bundle.js").is_file():
            return target
    return None


def cmd_project(args: argparse.Namespace) -> int:
    raw_path = Path(args.raw).expanduser()
    raw_doc = _load_json_file(raw_path, "raw")
    scene = raw_doc.get("scene")
    selected = raw_doc.get("selected") or {}
    if not isinstance(scene, dict):
        raise PipelineError(f"raw {raw_path} 缺少 scene 对象")
    slug = str(scene.get("slug") or _skin_slug(selected))
    profile = _load_profile_for(args, slug)
    # ★ 只有**没有** per-skin override 文件时才回落到 raw 里记录的 profile；
    #   否则没有 `config` 段的 override（如 Colcher_S2 / Akaset_S4 的 canvas 校准）会被
    #   raw 里的旧默认 profile 整份覆盖掉（`_override_path` 由 load_profile 标记）。
    if not profile.get("_override_path") and isinstance(raw_doc.get("profile"), dict):
        profile = raw_doc["profile"]
    out = Path(args.out).expanduser() if args.out else (REPO_ROOT / "build" / "wallpapers" / slug)
    shell_from = _resolve_shell_from(args, out)
    resolve_audio_flag = not bool(getattr(args, "no_audio", False))
    festival_manifest, festival_warning = _resolve_project_festival(
        args, selected, raw_doc, resolve_audio=resolve_audio_flag
    )
    if festival_warning:
        scene = dict(scene)
        scene["warnings"] = list(scene.get("warnings") or []) + [festival_warning]

    # A scene.json inside an extracted package (sibling manifest + assets/)
    # is assembled purely from the cached decoded resources; no AB / Lua / root
    # access is needed.
    pkg_manifest = load_manifest(raw_path.parent)
    use_extracted = bool(
        pkg_manifest is not None
        and raw_path.name == SCENE_FILE
        and (raw_path.parent / ASSETS_DIRNAME).is_dir()
    )
    if use_extracted:
        try:
            expected_profile = profile_fingerprint(
                slug,
                profiles_dir=_profiles_dir(args),
                override_path=getattr(args, "override", None),
                repo_root=REPO_ROOT,
                generated_profiles_dir=_generated_profiles_dir(args),
            )
            if pkg_manifest.get("profile_fingerprint") != expected_profile:
                scene = dict(scene)
                scene["warnings"] = list(scene.get("warnings") or []) + [
                    "extracted package was built with a different profile/override; "
                    "run `unpack --force` to refresh scene/events"
                ]
        except Exception:
            pass
        result = project_scene(
            scene,
            out,
            store=None,
            profile=profile,
            asset_map_path=None,
            ffmpeg_exe=_ffmpeg_exe(args),
            shell_from=shell_from,
            resolve_audio=resolve_audio_flag,
            repo_root=REPO_ROOT,
            extracted_assets=raw_path.parent / ASSETS_DIRNAME,
            extracted_manifest=pkg_manifest,
            festival_manifest=festival_manifest,
            frame_thumbnail=bool(getattr(args, "frame_thumbnail", False)),
        )
    else:
        root_raw = getattr(args, "root", None) or os.environ.get(ENV_ROOT) or raw_doc.get("resource_root")
        if not root_raw:
            raise PipelineError(f"缺少 --root（或环境变量 {ENV_ROOT}），且 raw 未记录 resource_root")
        root = Path(root_raw)
        asset_map = _resolve_asset_map(root, args)
        store = _make_store(root)
        try:
            result = project_scene(
                scene,
                out,
                store=store,
                profile=profile,
                asset_map_path=asset_map,
                ffmpeg_exe=_ffmpeg_exe(args),
                shell_from=shell_from,
                resolve_audio=resolve_audio_flag,
                repo_root=REPO_ROOT,
                festival_manifest=festival_manifest,
                frame_thumbnail=bool(getattr(args, "frame_thumbnail", False)),
            )
        finally:
            store.save_cab_cache()
            store.close()
    summary = {
        "out_dir": result["out_dir"],
        "assets_dir": result["assets_dir"],
        "mesh_counts": result["mesh_counts"],
        "exported": {
            "textures": len(result["exported"]["textures"]),
            "spines": len(result["exported"]["spines"]),
            "particle_textures": len(result["exported"]["particle_textures"]),
            "audio": len(result["exported"]["audio"]),
            "skipped_audio": result["exported"]["skipped_audio"],
        },
        "warnings": result["warnings"],
        "profile": result.get("profile"),
    }
    if result.get("shell"):
        summary["shell"] = result["shell"]
    if result.get("frame_thumbnail") is not None:
        summary["frame_thumbnail"] = result["frame_thumbnail"]
    if args.json:
        _print_json(summary)
    else:
        print(
            f"project 已写入 {result['out_dir']}: meshes={summary['mesh_counts']} "
            f"textures={summary['exported']['textures']} spines={summary['exported']['spines']} "
            f"particles_tex={summary['exported']['particle_textures']} audio={summary['exported']['audio']}"
        )
        if summary["exported"]["skipped_audio"]:
            print(f"  skipped audio: {len(summary['exported']['skipped_audio'])}")
        for w in summary["warnings"][:12]:
            print(f"  warning: {w}")
    return 0


def _run_ts_checks(assets_dir: Path) -> dict:
    import subprocess
    import shutil

    out: dict = {"validateEvents": None, "voiceManifest": None}
    npx = shutil.which("npx") or "npx"
    ts_script = REPO_ROOT / "scripts" / "validateEvents.ts"
    if ts_script.is_file():
        cmd = [npx, "ts-node", "--transpile-only", str(ts_script), str(assets_dir), "--strict"]
        proc = subprocess.run(cmd, cwd=str(REPO_ROOT), stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        out["validateEvents"] = {
            "returncode": proc.returncode,
            "stdout": proc.stdout.decode("utf-8", "replace")[-4000:],
            "stderr": proc.stderr.decode("utf-8", "replace")[-2000:],
        }
    else:
        out["validateEvents"] = {"returncode": -1, "error": f"script not found: {ts_script}"}
    voice_script = REPO_ROOT / "scripts" / "voiceManifest.ts"
    voice_dir = assets_dir / "voice"
    config_path = assets_dir / "config.json"
    if voice_script.is_file():
        cmd = [npx, "ts-node", "--transpile-only", str(voice_script), str(voice_dir), str(config_path)]
        proc = subprocess.run(cmd, cwd=str(REPO_ROOT), stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        out["voiceManifest"] = {
            "returncode": proc.returncode,
            "stdout": proc.stdout.decode("utf-8", "replace")[-4000:],
            "stderr": proc.stderr.decode("utf-8", "replace")[-2000:],
        }
    else:
        out["voiceManifest"] = {"returncode": -1, "error": f"script not found: {voice_script}"}
    return out


def cmd_validate(args: argparse.Namespace) -> int:
    project = Path(args.project).expanduser()
    if not project.is_dir():
        raise PipelineError(f"project 目录不存在: {project}")
    structural = validate_project(project)
    golden_report = None
    if args.golden:
        golden_report = compare_golden(project, args.golden)
    ts_report = None
    if getattr(args, "ts", False):
        assets = project / "assets" if (project / "assets").is_dir() else project
        ts_report = _run_ts_checks(assets)
    report = {
        "project": str(project),
        "structural": structural,
        "golden": golden_report,
        "ts": ts_report,
    }
    report_path = Path(args.report).expanduser() if args.report else (project / "validation_report.json")
    write_json_atomic(report_path, report)
    ok = bool(structural.get("ok"))
    if golden_report is not None and not golden_report.get("summary", {}).get("ok"):
        ok = False
    if ts_report is not None:
        for name, r in ts_report.items():
            if not isinstance(r, dict) or r.get("returncode") != 0:
                ok = False
    if args.json:
        _print_json(report)
    else:
        print(f"validate {project}: {'PASS' if ok else 'FAIL'} (report: {report_path})")
        print(f"  structural: {'ok' if structural.get('ok') else 'FAIL'} errors={len(structural.get('errors') or [])}")
        for e in (structural.get("errors") or [])[:10]:
            print(f"    - {e}")
        if golden_report:
            s = golden_report.get("summary") or {}
            print(f"  golden: {'ok' if s.get('ok') else 'FAIL'}")
            for issue in s.get("issues") or []:
                print(f"    - {issue}")
        if ts_report:
            for name, r in ts_report.items():
                rc = r.get("returncode") if isinstance(r, dict) else None
                print(f"  ts.{name}: {'ok' if rc == 0 else 'FAIL'} rc={rc}")
    return 0 if ok else 1


def _is_batch_target(skin: dict) -> bool:
    """Whether a catalog row can produce a Spine wallpaper package."""
    return bool(
        skin.get("runtime") == "spine"
        and skin.get("has_spine_control")
        and skin.get("control_id")
    )


def _batch_targets(catalog: dict, only: Optional[str]) -> list[dict]:
    if only:
        matches = [skin for skin in find_skins(catalog, only) if _is_batch_target(skin)]
        groups: dict[str, list[dict]] = {}
        for sk in matches:
            key = str(sk.get("slug") or sk.get("skin_key") or sk.get("dress_id"))
            groups.setdefault(key, []).append(sk)
        targets = []
        for key, group in groups.items():
            primary = pick_primary_skin(group)
            if primary:
                targets.append(primary)
            else:
                targets.extend(group[:1])
        return targets
    targets = []
    seen: set[str] = set()
    for sk in catalog.get("skins") or []:
        if not _is_batch_target(sk):
            continue
        key = str(sk.get("slug") or sk.get("skin_key") or sk.get("dress_id"))
        if key in seen:
            continue
        seen.add(key)
        targets.append(sk)
    return targets


def _duplicate_slugs(catalog: dict) -> dict[str, list[str]]:
    """Skins that share one slug (e.g. Asuna_S9 604/605, Freesia_S5 402/403).

    ``batch`` builds one wallpaper per slug, so the extra entries are skipped;
    say so in the summary instead of dropping them silently.
    """
    by_slug: dict[str, list[str]] = {}
    for sk in catalog.get("skins") or []:
        if sk.get("runtime") != "spine":
            continue
        if not sk.get("has_spine_control") or not sk.get("control_id"):
            continue
        slug = str(sk.get("slug") or sk.get("skin_key") or sk.get("dress_id"))
        by_slug.setdefault(slug, []).append(str(sk.get("control_id")))
    return {k: v for k, v in by_slug.items() if len(v) > 1}


def _write_state(state_dir: Path, slug: str, state: dict) -> None:
    write_json_atomic(state_dir / f"{slug}.json", state)


def _unexpected_batch_failure(target: dict, state_dir: Path, exc: BaseException) -> dict:
    """Persist an unexpected per-target failure instead of losing the batch."""
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    slug = _skin_slug(target)
    state = {
        "slug": slug,
        "skin_key": target.get("skin_key"),
        "dress_id": target.get("dress_id"),
        "display_name": target.get("display_name"),
        "control_id": target.get("control_id"),
        "runtime": target.get("runtime"),
        "status": "failed",
        "started_at": now,
        "finished_at": now,
        "stages": {},
        "warnings": [],
        "error": f"unexpected {type(exc).__name__}: {exc}",
    }
    _write_state(state_dir, slug, state)
    return state


def _validate_errors(stdout: str) -> list[str]:
    """``structural.errors`` from a ``validate --json`` document, if it parses."""
    start = stdout.find("{")
    if start < 0:
        return []
    try:
        doc = json.loads(stdout[start:])
        structural = doc.get("structural") or {}
        errs = structural.get("errors") or []
        return [str(e) for e in errs]
    except Exception:
        return []


def _package_manifest(
    raw_doc: dict,
    *,
    slug: str,
    target: dict,
    extracted: dict,
    profile_fp: str,
) -> dict:
    return {
        "schema": EXTRACTED_SCHEMA,
        "pipeline_version": PIPELINE_VERSION,
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "slug": slug,
        "selected": target,
        "selected_hash": selected_fingerprint(target),
        "profile_fingerprint": profile_fp,
        "profile_provenance": raw_doc.get("profile_provenance")
        or (raw_doc.get("scene") or {}).get("profile_provenance"),
        "resource_root": raw_doc.get("resource_root"),
        "catalog": raw_doc.get("catalog"),
        "plan": raw_doc.get("plan"),
        "scene_file": SCENE_FILE,
        "assets_dir": ASSETS_DIRNAME,
        "audio_resolved": bool(extracted.get("audio_resolved")),
        "exported": extracted.get("exported") or {},
        "asset_warnings": extracted.get("asset_warnings") or [],
        "source_files": extracted.get("source_files") or {},
    }


def _unpack_target(
    target: dict,
    *,
    args: argparse.Namespace,
    root: Path,
    catalog_path: Path,
    profiles_dir: Path,
    out_root: Path,
    state_dir: Path,
    cli_path: Path,
    force: bool = False,
) -> dict:
    """Extract one skin from the game resources into ``out_root/<slug>/``.

    The package (scene.json + assets/ + manifest.json) is built in a sibling
    temp directory and moved into place only after the extraction succeeds, so
    a failed run never half-overwrites a usable package.
    """
    import subprocess

    slug = _skin_slug(target)
    gen_profiles_dir = _generated_profiles_dir(args)
    started = datetime.now(timezone.utc).isoformat(timespec="seconds")
    state: dict = {
        "slug": slug,
        "skin_key": target.get("skin_key"),
        "dress_id": target.get("dress_id"),
        "display_name": target.get("display_name"),
        "control_id": target.get("control_id"),
        "runtime": target.get("runtime"),
        "status": "running",
        "started_at": started,
        "stages": {},
        "warnings": [],
    }

    def finish(status: str, error: str | None = None) -> dict:
        state["status"] = status
        if error:
            state["error"] = error
        else:
            state.pop("error", None)
        state["finished_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        _write_state(state_dir, slug, state)
        return state

    if target.get("runtime") != "spine":
        return finish("skipped", f"unsupported runtime: {target.get('runtime')}")
    if not target.get("control_id"):
        return finish("skipped", "missing control_id")
    if target.get("missing_bundles"):
        return finish("failed", f"missing bundles: {target.get('missing_bundles')}")

    pkg = package_paths(out_root, slug)
    if not force:
        valid, reason = validate_extracted_package(
            pkg["dir"],
            slug=slug,
            selected=target,
            profiles_dir=profiles_dir,
            override_path=getattr(args, "override", None),
            repo_root=REPO_ROOT,
            generated_profiles_dir=gen_profiles_dir,
            require_audio=not bool(getattr(args, "skip_audio", False)),
        )
        if valid:
            manifest = load_manifest(pkg["dir"]) or {}
            state["out"] = str(pkg["dir"])
            state["audio_resolved"] = bool(manifest.get("audio_resolved"))
            return finish("cached")
        state["invalid_reason"] = reason

    plan_path = DEFAULT_WORK_DIR / "plans" / f"{slug}.json"
    plan = {
        "schema": 1,
        "pipeline_version": PIPELINE_VERSION,
        "query": target.get("display_name") or slug,
        "catalog": str(catalog_path),
        "selected": target,
    }
    write_json_atomic(plan_path, plan)

    out_root.mkdir(parents=True, exist_ok=True)
    tmp_dir = out_root / f".{slug}.tmp-{uuid.uuid4().hex[:8]}"
    if tmp_dir.exists():
        shutil.rmtree(tmp_dir, ignore_errors=True)
    tmp_dir.mkdir(parents=True, exist_ok=True)

    cmd = [
        sys.executable,
        str(cli_path),
        "extract",
        "--plan",
        str(plan_path),
        "--out",
        str(tmp_dir / SCENE_FILE),
        "--assets-out",
        str(tmp_dir / ASSETS_DIRNAME),
        "--catalog",
        str(catalog_path),
        "--root",
        str(root),
        "--profiles-dir",
        str(profiles_dir),
        "--generated-profiles-dir",
        str(gen_profiles_dir),
    ]
    if getattr(args, "override", None):
        cmd += ["--override", str(args.override)]
    for _key, attr in _GAME_FRAMING_ARG_MAP.items():
        value = getattr(args, attr, None)
        if isinstance(value, str) and value.strip():
            cmd += ["--" + attr.replace("_", "-"), value.strip()]
    ff = _ffmpeg_exe(args)
    if ff:
        cmd += ["--ffmpeg", ff]
    if getattr(args, "skip_audio", False):
        cmd += ["--no-audio"]
    if getattr(args, "festival_dir", None):
        cmd += ["--festival-dir", str(args.festival_dir)]
    if getattr(args, "no_festival", False):
        cmd += ["--no-festival"]
    cmd += ["--json"]

    env = os.environ.copy()
    env[ENV_ROOT] = str(root)
    proc = subprocess.run(
        cmd, cwd=str(REPO_ROOT), env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE
    )
    stdout = proc.stdout.decode("utf-8", "replace")
    stderr = proc.stderr.decode("utf-8", "replace")
    state["stages"]["extract"] = {
        "returncode": proc.returncode,
        "stdout_tail": stdout[-1200:],
        "stderr_tail": stderr[-1200:],
    }
    if proc.returncode != 0:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        return finish(
            "failed",
            f"extract failed (rc={proc.returncode}): {stderr.strip() or stdout.strip()[-400:]}",
        )
    try:
        raw_doc = json.loads((tmp_dir / SCENE_FILE).read_text(encoding="utf-8"))
        extracted = raw_doc.get("extracted_assets") or {}
        manifest = _package_manifest(
            raw_doc,
            slug=slug,
            target=target,
            extracted=extracted,
            profile_fp=profile_fingerprint(
                slug,
                profiles_dir=profiles_dir,
                override_path=getattr(args, "override", None),
                repo_root=REPO_ROOT,
                generated_profiles_dir=gen_profiles_dir,
            ),
        )
        write_json_atomic(tmp_dir / MANIFEST_FILE, manifest)
        if pkg["dir"].exists():
            backup = out_root / f".{slug}.old-{uuid.uuid4().hex[:8]}"
            os.replace(pkg["dir"], backup)
            try:
                os.replace(tmp_dir, pkg["dir"])
            except Exception:
                if not pkg["dir"].exists():
                    os.replace(backup, pkg["dir"])
                raise
            shutil.rmtree(backup, ignore_errors=True)
        else:
            os.replace(tmp_dir, pkg["dir"])
        state["out"] = str(pkg["dir"])
        state["audio_resolved"] = bool(manifest.get("audio_resolved"))
        scene = raw_doc.get("scene") or {}
        state["warnings"] = scene.get("warnings") or []
        if isinstance(scene.get("gameFraming"), dict):
            state["gameFraming"] = scene["gameFraming"]
        prov = raw_doc.get("profile_provenance") or scene.get("profile_provenance")
        if isinstance(prov, dict):
            state["profile"] = prov
            if prov.get("fingerprint"):
                state["profile_fingerprint"] = prov.get("fingerprint")
        unsupported = scene.get("unsupported") or []
        if unsupported:
            state["unsupported"] = unsupported
    except Exception as exc:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        return finish("failed", f"packaging failed: {type(exc).__name__}: {exc}")
    return finish("ok")


def _run_batch_target(
    target: dict,
    *,
    args: argparse.Namespace,
    root: Optional[Path],
    catalog_path: Path,
    profiles_dir: Path,
    extracted_root: Path,
    unpack_state_dir: Path,
    state_dir: Path,
    out_root: Path,
    cli_path: Path,
) -> dict:
    import subprocess

    slug = _skin_slug(target)
    gen_profiles_dir = _generated_profiles_dir(args)
    started = datetime.now(timezone.utc).isoformat(timespec="seconds")
    state: dict = {
        "slug": slug,
        "skin_key": target.get("skin_key"),
        "dress_id": target.get("dress_id"),
        "display_name": target.get("display_name"),
        "control_id": target.get("control_id"),
        "runtime": target.get("runtime"),
        "status": "running",
        "started_at": started,
        "stages": {},
        "warnings": [],
    }

    def finish(status: str, error: str | None = None) -> dict:
        state["status"] = status
        if error:
            state["error"] = error
        else:
            state.pop("error", None)
        state["finished_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        _write_state(state_dir, slug, state)
        return state

    if target.get("runtime") != "spine":
        return finish("skipped", f"unsupported runtime: {target.get('runtime')}")
    if not target.get("control_id"):
        return finish("skipped", "missing control_id")
    if target.get("missing_bundles"):
        return finish("failed", f"missing bundles: {target.get('missing_bundles')}")

    pkg = package_paths(extracted_root, slug)
    require_audio = not bool(getattr(args, "skip_audio", False))
    valid, reason = validate_extracted_package(
        pkg["dir"],
        slug=slug,
        selected=target,
        profiles_dir=profiles_dir,
        override_path=getattr(args, "override", None),
        repo_root=REPO_ROOT,
        generated_profiles_dir=gen_profiles_dir,
        require_audio=require_audio,
    )
    if getattr(args, "refresh_extracted", False):
        valid, reason = False, "refresh requested"
    if valid:
        state["extracted"] = "cached"
        state["stages"]["extract"] = {"returncode": 0, "cached": True, "reason": reason}
    else:
        if root is None:
            return finish(
                "failed",
                f"no usable extracted package ({reason}) and no --root to re-unpack; "
                f"run `unpack` or pass --root",
            )
        up = _unpack_target(
            target,
            args=args,
            root=root,
            catalog_path=catalog_path,
            profiles_dir=profiles_dir,
            out_root=extracted_root,
            state_dir=unpack_state_dir,
            cli_path=cli_path,
            force=True,
        )
        if up.get("status") != "ok":
            state["stages"]["extract"] = up.get("stages", {}).get("extract", {})
            return finish("failed", f"unpack failed: {up.get('error') or up.get('status')}")
        state["extracted"] = "unpacked"
        state["stages"]["extract"] = up.get("stages", {}).get("extract", {"returncode": 0})

    scene_path = pkg["scene"]
    out_dir = out_root / slug

    def run_stage(name: str, cmd: list[str]) -> bool:
        env = os.environ.copy()
        if root is not None:
            env[ENV_ROOT] = str(root)
        proc = subprocess.run(cmd, cwd=str(REPO_ROOT), env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        stdout = proc.stdout.decode("utf-8", "replace")
        stderr = proc.stderr.decode("utf-8", "replace")
        rec = {
            "returncode": proc.returncode,
            "stdout_tail": stdout[-1200:],
            "stderr_tail": stderr[-1200:],
        }
        state["stages"][name] = rec
        if proc.returncode != 0:
            state["error"] = f"{name} failed (rc={proc.returncode}): {stderr.strip() or stdout.strip()[-400:]}"
            if name == "validate":
                # `validate --json` prints one JSON document; the structural
                # errors are the actionable part (a tail of pretty-printed JSON
                # is not).
                errs = _validate_errors(stdout)
                if errs:
                    state["errors"] = errs
                    state["error"] = f"validate failed: " + " | ".join(e[:300] for e in errs[:5])
            return False
        return True

    base = [sys.executable, str(cli_path)]
    cmd = base + [
        "project",
        "--raw",
        str(scene_path),
        "--out",
        str(out_dir),
        "--json",
        "--profiles-dir",
        str(profiles_dir),
        "--generated-profiles-dir",
        str(gen_profiles_dir),
    ]
    if getattr(args, "override", None):
        cmd += ["--override", str(args.override)]
    ff = _ffmpeg_exe(args)
    if ff:
        cmd += ["--ffmpeg", ff]
    if getattr(args, "skip_audio", False):
        cmd += ["--no-audio"]
    shell_from = _resolve_shell_from(args, out_dir)
    if shell_from:
        cmd += ["--shell-from", str(shell_from)]
    if getattr(args, "festival_dir", None):
        cmd += ["--festival-dir", str(args.festival_dir)]
    if getattr(args, "no_festival", False):
        cmd += ["--no-festival"]
    if getattr(args, "frame_thumbnails", False):
        cmd += ["--frame-thumbnail"]
    ok = run_stage("project", cmd)
    if ok:
        cmd = base + ["validate", "--project", str(out_dir), "--json"]
        if getattr(args, "ts", False):
            cmd += ["--ts"]
        ok = run_stage("validate", cmd)
    state["status"] = "ok" if ok else "failed"
    try:
        raw_doc = json.loads(scene_path.read_text(encoding="utf-8"))
        scene = raw_doc.get("scene") or {}
        project_manifest = None
        if ok:
            try:
                project_manifest = json.loads(
                    (out_dir / "project_manifest.json").read_text(encoding="utf-8")
                )
            except Exception:
                project_manifest = None
        if isinstance(scene.get("gameFraming"), dict):
            state["gameFraming"] = scene["gameFraming"]
        elif isinstance((project_manifest or {}).get("gameFraming"), dict):
            state["gameFraming"] = project_manifest["gameFraming"]
        prov = (
            (project_manifest or {}).get("profile")
            or raw_doc.get("profile_provenance")
            or scene.get("profile_provenance")
        )
        if isinstance(prov, dict):
            state["profile"] = prov
            if prov.get("fingerprint"):
                state["profile_fingerprint"] = prov.get("fingerprint")
        if ok:
            state.pop("error", None)
            unsupported = scene.get("unsupported") or []
            if unsupported:
                state["status"] = "partial"
                state["unsupported"] = unsupported
            warnings = [
                w
                for w in (scene.get("warnings") or [])
                if w != LEGACY_NO_OVERRIDE_WARNING
                and not (
                    isinstance(w, str) and w.startswith(CANDIDATE_WARNING_PREFIX)
                )
            ]
            for w in (project_manifest or {}).get("warnings") or []:
                if w not in warnings:
                    warnings.append(w)
            state["warnings"] = warnings
    except Exception:
        pass
    state["out"] = str(out_dir)
    state["raw"] = str(scene_path)
    state["extracted_dir"] = str(pkg["dir"])
    state["finished_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    _write_state(state_dir, slug, state)
    return state


def _update_manifest_frame_thumbnail(project: Path, info: dict[str, Any]) -> None:
    manifest_path = project / "project_manifest.json"
    if not manifest_path.is_file():
        return
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
    except Exception:
        return
    if not isinstance(manifest, dict):
        return
    manifest["frame_thumbnail"] = info
    exported = manifest.get("exported")
    if isinstance(exported, dict):
        theme = exported.get("theme_assets")
        fname = info.get("file")
        if isinstance(theme, list) and isinstance(fname, str) and fname not in theme:
            theme.append(fname)
    tmp = manifest_path.with_name(f".{manifest_path.name}.tmp-{uuid.uuid4().hex[:8]}")
    try:
        tmp.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + chr(10), encoding="utf-8")
        os.replace(tmp, manifest_path)
    finally:
        tmp.unlink(missing_ok=True)


def cmd_frame_thumbnails(args: argparse.Namespace) -> int:
    """Regenerate max-frame thumbnails for already built wallpaper projects."""
    root = Path(args.out).expanduser() if getattr(args, "out", None) else (REPO_ROOT / "build" / "wallpapers")
    if not root.is_dir():
        raise PipelineError(f"wallpapers root not found: {root}")
    only = str(getattr(args, "only", "") or "")
    width = int(getattr(args, "width", 0) or FRAME_THUMB_WIDTH)
    projects = sorted(
        p for p in root.iterdir()
        if p.is_dir() and (p / "assets" / "config.json").is_file()
        and (not only or only in p.name)
    )
    results = []
    failed = 0
    for project in projects:
        info = generate_frame_thumbnail(project, slug=project.name, width=width)
        if info.get("generated"):
            write_frame_thumbnail_config(project / "assets" / "config.json", str(info["file"]))
            _update_manifest_frame_thumbnail(project, info)
        else:
            failed += 1
        results.append({"slug": project.name, **info})
    summary = {
        "out": str(root),
        "targets": len(projects),
        "generated": sum(1 for r in results if r.get("generated")),
        "skipped": failed,
        "results": results,
    }
    if getattr(args, "json", False):
        _print_json(summary)
    else:
        print(
            f"frame-thumbnails: targets={summary['targets']} generated={summary['generated']} "
            f"skipped={summary['skipped']}"
        )
        for r in results:
            if r.get("generated"):
                print(f"  - {r['slug']}: {r.get('file')} ({r.get('viewport')})")
            else:
                print(f"  - {r['slug']}: skipped: {r.get('reason')}")
    return 0 if failed == 0 else 1


def cmd_batch(args: argparse.Namespace) -> int:
    from concurrent.futures import ThreadPoolExecutor, as_completed

    catalog_path = Path(args.catalog).expanduser() if args.catalog else DEFAULT_CATALOG_OUT
    catalog = _load_json_file(catalog_path, "catalog")
    root_raw = getattr(args, "root", None) or os.environ.get(ENV_ROOT)
    root = Path(root_raw) if root_raw else None
    targets = _batch_targets(catalog, getattr(args, "only", None))
    if not targets:
        raise PipelineError(f"catalog 中没有可处理的目标（only={getattr(args, 'only', None)!r}）")
    _reject_shared_override(getattr(args, "override", None), targets)
    out_root = Path(args.out).expanduser() if args.out else (REPO_ROOT / "build" / "wallpapers")
    out_root.mkdir(parents=True, exist_ok=True)
    extracted_root = (
        Path(args.extracted_dir).expanduser()
        if getattr(args, "extracted_dir", None)
        else DEFAULT_EXTRACTED_DIR
    )
    unpack_state_dir = DEFAULT_WORK_DIR / "unpack-state"
    unpack_state_dir.mkdir(parents=True, exist_ok=True)
    state_dir = Path(args.state_dir).expanduser() if getattr(args, "state_dir", None) else (DEFAULT_WORK_DIR / "batch-state")
    state_dir.mkdir(parents=True, exist_ok=True)
    profiles_dir = _profiles_dir(args)
    cli_path = Path(__file__).resolve()
    workers = max(1, int(getattr(args, "workers", 2) or 1))
    results: list[dict] = []
    if workers == 1 or len(targets) == 1:
        for target in targets:
            st = _run_batch_target(
                target,
                args=args,
                root=root,
                catalog_path=catalog_path,
                profiles_dir=profiles_dir,
                extracted_root=extracted_root,
                unpack_state_dir=unpack_state_dir,
                state_dir=state_dir,
                out_root=out_root,
                cli_path=cli_path,
            )
            results.append(st)
            if st["status"] == "failed" and not getattr(args, "continue_on_error", False):
                break
    else:
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futs = {
                pool.submit(
                    _run_batch_target,
                    target,
                    args=args,
                    root=root,
                    catalog_path=catalog_path,
                    profiles_dir=profiles_dir,
                    extracted_root=extracted_root,
                    unpack_state_dir=unpack_state_dir,
                    state_dir=state_dir,
                    out_root=out_root,
                    cli_path=cli_path,
                ): target
                for target in targets
            }
            for fut in as_completed(futs):
                target = futs[fut]
                try:
                    results.append(fut.result())
                except Exception as exc:
                    results.append(_unexpected_batch_failure(target, state_dir, exc))
    results.sort(key=lambda s: str(s.get("slug")))
    duplicates = _duplicate_slugs(catalog)
    summary = {
        "catalog": str(catalog_path),
        "out": str(out_root),
        "extracted_dir": str(extracted_root),
        "state_dir": str(state_dir),
        "targets": len(targets),
        "duplicate_slugs": duplicates,
        "audio": "skipped (--skip-audio)" if getattr(args, "skip_audio", False) else "resolved",
        "cached": sum(1 for r in results if r.get("extracted") == "cached"),
        "unpacked": sum(1 for r in results if r.get("extracted") == "unpacked"),
        "ok": sum(1 for r in results if r.get("status") == "ok"),
        "partial": sum(1 for r in results if r.get("status") == "partial"),
        "failed": sum(1 for r in results if r.get("status") == "failed"),
        "skipped": sum(1 for r in results if r.get("status") == "skipped"),
        "results": [
            {
                "slug": r.get("slug"),
                "status": r.get("status"),
                "extracted": r.get("extracted"),
                "control_id": r.get("control_id"),
                "out": r.get("out"),
                "error": r.get("error"),
                "errors": r.get("errors"),
                "unsupported": r.get("unsupported"),
                "profile_source": (r.get("profile") or {}).get("source")
                if isinstance(r.get("profile"), dict)
                else None,
                "calibrated": (r.get("profile") or {}).get("calibrated")
                if isinstance(r.get("profile"), dict)
                else None,
            }
            for r in results
        ],
    }
    if args.json:
        _print_json(summary)
    else:
        print(
            f"batch 完成: targets={summary['targets']} ok={summary['ok']} "
            f"partial={summary['partial']} failed={summary['failed']} skipped={summary['skipped']} "
            f"(cached={summary['cached']}, unpacked={summary['unpacked']}) out={out_root}"
        )
        for slug, controls in duplicates.items():
            print(f"  ! duplicate slug {slug}: control_ids {controls} share one wallpaper (first one wins)")
        for r in summary["results"]:
            print(f"  - {r['slug']}: {r['status']}" + (f" ({r['error'][:160]})" if r.get("error") else ""))
    if summary["failed"]:
        return 1
    return 0


def cmd_unpack(args: argparse.Namespace) -> int:
    """Pre-extract every selected skin into ``work/extracted/<slug>/``."""
    from concurrent.futures import ThreadPoolExecutor, as_completed

    catalog_path = Path(args.catalog).expanduser() if args.catalog else DEFAULT_CATALOG_OUT
    catalog = _load_json_file(catalog_path, "catalog")
    root_raw = getattr(args, "root", None) or os.environ.get(ENV_ROOT)
    if not root_raw:
        raise PipelineError(f"缺少 --root（或环境变量 {ENV_ROOT}）")
    root = Path(root_raw)
    targets = _batch_targets(catalog, getattr(args, "only", None))
    if not targets:
        raise PipelineError(f"catalog 中没有可处理的目标（only={getattr(args, 'only', None)!r}）")
    _reject_shared_override(getattr(args, "override", None), targets)
    out_root = Path(args.out).expanduser() if args.out else DEFAULT_EXTRACTED_DIR
    out_root.mkdir(parents=True, exist_ok=True)
    state_dir = (
        Path(args.state_dir).expanduser()
        if getattr(args, "state_dir", None)
        else (DEFAULT_WORK_DIR / "unpack-state")
    )
    state_dir.mkdir(parents=True, exist_ok=True)
    profiles_dir = _profiles_dir(args)
    cli_path = Path(__file__).resolve()
    workers = max(1, int(getattr(args, "workers", 2) or 1))
    force = bool(getattr(args, "force", False))
    results: list[dict] = []
    if workers == 1 or len(targets) == 1:
        for target in targets:
            st = _unpack_target(
                target,
                args=args,
                root=root,
                catalog_path=catalog_path,
                profiles_dir=profiles_dir,
                out_root=out_root,
                state_dir=state_dir,
                cli_path=cli_path,
                force=force,
            )
            results.append(st)
            if st["status"] == "failed" and not getattr(args, "continue_on_error", False):
                break
    else:
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futs = [
                pool.submit(
                    _unpack_target,
                    target,
                    args=args,
                    root=root,
                    catalog_path=catalog_path,
                    profiles_dir=profiles_dir,
                    out_root=out_root,
                    state_dir=state_dir,
                    cli_path=cli_path,
                    force=force,
                )
                for target in targets
            ]
            for fut in as_completed(futs):
                results.append(fut.result())
    results.sort(key=lambda s: str(s.get("slug")))
    summary = {
        "catalog": str(catalog_path),
        "out": str(out_root),
        "state_dir": str(state_dir),
        "targets": len(targets),
        "ok": sum(1 for r in results if r.get("status") == "ok"),
        "cached": sum(1 for r in results if r.get("status") == "cached"),
        "failed": sum(1 for r in results if r.get("status") == "failed"),
        "skipped": sum(1 for r in results if r.get("status") == "skipped"),
        "results": [
            {
                "slug": r.get("slug"),
                "status": r.get("status"),
                "out": r.get("out"),
                "audio_resolved": r.get("audio_resolved"),
                "error": r.get("error"),
            }
            for r in results
        ],
    }
    if args.json:
        _print_json(summary)
    else:
        print(
            f"unpack 完成: targets={summary['targets']} ok={summary['ok']} "
            f"cached={summary['cached']} failed={summary['failed']} skipped={summary['skipped']} out={out_root}"
        )
        for r in summary["results"]:
            print(f"  - {r['slug']}: {r['status']}" + (f" ({r['error'][:160]})" if r.get("error") else ""))
    if summary["failed"]:
        return 1
    return 0



def cmd_festival_unpack(args: argparse.Namespace) -> int:
    """Pre-extract per-character festival greeting voices into the cache."""
    catalog_path = Path(args.catalog).expanduser() if args.catalog else DEFAULT_CATALOG_OUT
    catalog = _load_json_file(catalog_path, "catalog")
    root = _require_root(args)
    if not root.is_dir():
        raise PipelineError(f"资源目录不存在: {root}")
    repo = _make_repo(root, args)
    asset_map = _resolve_asset_map(root, args)
    lua_ab = _resolve_lua_ab(root, args)
    out_root = Path(args.out).expanduser() if args.out else DEFAULT_FESTIVAL_DIR
    out_root.mkdir(parents=True, exist_ok=True)
    state_dir = (
        Path(args.state_dir).expanduser()
        if getattr(args, "state_dir", None)
        else (DEFAULT_WORK_DIR / "unpack-state")
    )
    state_dir.mkdir(parents=True, exist_ok=True)
    force = bool(getattr(args, "force", False))
    continue_on_error = bool(getattr(args, "continue_on_error", False))

    try:
        chars = festival_mod.discover_festival_characters(root, repo, catalog)
    except Exception as exc:
        raise PipelineError(
            f"festival character discovery failed: {type(exc).__name__}: {exc}"
        ) from exc
    targets = festival_mod.filter_festival_characters(chars, catalog, getattr(args, "only", None))
    if not targets:
        raise PipelineError(
            f"catalog/资源中没有匹配的节日语音角色（only={getattr(args, 'only', None)!r}）"
        )

    audio_map = audio_mod.build_audio_map(asset_map) if asset_map.is_file() else {}
    store = _make_store(root)
    results: list[dict] = []
    try:
        for char in targets:
            char_key = str(char.get("char_key") or "")
            started = datetime.now(timezone.utc).isoformat(timespec="seconds")
            state: dict = {
                "schema": 1,
                "kind": "festival",
                "char_key": char_key,
                "display_names": char.get("display_names") or [],
                "soul_ids": char.get("soul_ids") or [],
                "status": "running",
                "started_at": started,
            }
            if not force:
                ok, reason = festival_mod.validate_festival_package(
                    out_root / char_key, root=root, require_audio=True
                )
                if ok:
                    cached_manifest = festival_mod.load_festival_manifest(out_root / char_key) or {}
                    state["status"] = "cached"
                    state["out"] = str(out_root / char_key)
                    state["audio_resolved"] = bool(cached_manifest.get("audio_resolved"))
                    state["finished_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
                    write_json_atomic(state_dir / f"festival-{char_key}.json", state)
                    results.append(state)
                    continue
                state["invalid_reason"] = reason
            try:
                manifest = festival_mod.extract_festival_character(
                    char,
                    root=root,
                    asset_map_path=asset_map if asset_map.is_file() else None,
                    ffmpeg_exe=_ffmpeg_exe(args),
                    out_root=out_root,
                    store=store,
                    audio_map=audio_map,
                    lua_ab=lua_ab,
                    tables_ab=root / festival_mod.TABLES_AB_REL,
                )
                state["out"] = str(out_root / char_key)
                state["audio_resolved"] = bool(manifest.get("audio_resolved"))
                state["voices"] = [
                    {
                        "holiday": v.get("holiday"),
                        "file": v.get("basename"),
                        "text_time": v.get("text_time"),
                        "bytes": v.get("bytes"),
                    }
                    for v in manifest.get("voices") or []
                    if isinstance(v, dict)
                ]
                if manifest.get("audio_resolved"):
                    state["status"] = "ok"
                else:
                    state["status"] = "failed"
                    skipped = manifest.get("skipped_audio") or []
                    state["error"] = f"audio not resolved ({len(skipped)} clip(s) skipped)"
                    state["skipped_audio"] = skipped
            except Exception as exc:
                state["status"] = "failed"
                state["error"] = f"{type(exc).__name__}: {exc}"
            state["finished_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
            write_json_atomic(state_dir / f"festival-{char_key}.json", state)
            results.append(state)
            if state["status"] == "failed" and not continue_on_error:
                break
        store.save_cab_cache()
    finally:
        store.close()

    summary = {
        "catalog": str(catalog_path),
        "out": str(out_root),
        "state_dir": str(state_dir),
        "targets": len(targets),
        "ok": sum(1 for r in results if r.get("status") == "ok"),
        "cached": sum(1 for r in results if r.get("status") == "cached"),
        "failed": sum(1 for r in results if r.get("status") == "failed"),
        "results": [
            {
                "char_key": r.get("char_key"),
                "status": r.get("status"),
                "out": r.get("out"),
                "audio_resolved": r.get("audio_resolved"),
                "error": r.get("error"),
            }
            for r in results
        ],
    }
    if args.json:
        _print_json(summary)
    else:
        print(
            f"festival-unpack 完成: targets={summary['targets']} ok={summary['ok']} "
            f"cached={summary['cached']} failed={summary['failed']} out={out_root}"
        )
        for r in summary["results"]:
            print(
                f"  - {r['char_key']}: {r['status']}"
                + (f" ({r['error'][:160]})" if r.get("error") else "")
            )
    if summary["failed"]:
        return 1
    return 0


# --------------------------------------------------------------------------
# parser
# --------------------------------------------------------------------------


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="asset_pipeline",
        description=(
            "灵魂潮汐资源 -> WE 壁纸工程 批量管线（P1：S9 端到端闭环 + 批量骨架）"
        ),
        epilog=(
            "已实现: doctor / restore / index / catalog / plan / extract / unpack / festival-unpack / project / validate / batch。"
        ),
    )
    parser.add_argument(
        "--debug", action="store_true", help="出错时显示完整 traceback"
    )
    sub = parser.add_subparsers(dest="command", metavar="<command>")

    # doctor
    p = sub.add_parser("doctor", help="检查 Python 依赖、资源清单与关键文件状态")
    _add_root_arg(p)
    p.add_argument("--lua-ab", help="覆盖 luajit_base.ab.x64 路径")
    p.add_argument("--asset-map", help="覆盖 assetMap.clv 路径")
    p.add_argument("--apk", help=f"base.apk 路径（缺省读环境变量 {ENV_APK}）")
    p.add_argument("--json", action="store_true", help="输出 JSON")
    p.set_defaults(handler=cmd_doctor)

    # restore
    p = sub.add_parser(
        "restore",
        help="按 version.json 差集从 APK 补齐缺失 AB（默认 dry-run，--apply 写盘并强制校验 MD5）",
    )
    _add_root_arg(p)
    p.add_argument("--apk", help=f"base.apk 路径（缺省读环境变量 {ENV_APK}）")
    p.add_argument("--apk-prefix", help="APK 内前缀（默认自动探测，通常 assets/Android/）")
    p.add_argument(
        "--verify-md5",
        action="store_true",
        help="流式校验 APK 内（或写入后）的 MD5（--apply 时自动开启）",
    )
    p.add_argument(
        "--apply",
        action="store_true",
        help="实际写入缺失文件（不覆盖已有、自动校验 MD5；需人工确认后再用）",
    )
    p.add_argument("--limit", type=int, default=None, help="只检查/处理前 N 个缺失项（调试用）")
    p.add_argument("--json", action="store_true", help="输出 JSON")
    p.set_defaults(handler=cmd_restore)

    # index
    p = sub.add_parser(
        "index",
        help="生成 sqlite 索引（bundle 清单 + assetMap）并可同时生成 catalog.json",
    )
    _add_root_arg(p)
    p.add_argument("--lua-ab", help="覆盖 luajit_base.ab.x64 路径")
    p.add_argument("--asset-map", help="覆盖 assetMap.clv 路径")
    p.add_argument("--out", help=f"sqlite 输出路径（默认 {DEFAULT_INDEX_OUT}）")
    p.add_argument("--catalog-out", help="catalog.json 输出路径（默认与 sqlite 同目录的 catalog.json）")
    p.add_argument("--skip-catalog", action="store_true", help="只建 manifest/assetMap sqlite，不解析 Lua catalog")
    p.add_argument("--fail-on-missing", action="store_true", help="存在缺失 AB 时返回非零退出码（P0 验收用）")
    p.add_argument("--json", action="store_true", help="输出 JSON")
    p.set_defaults(handler=cmd_index)

    # catalog
    p = sub.add_parser(
        "catalog",
        help="解析 LuaJIT 表 + assetMap，生成角色/皮肤/controlId/prefab 依赖 catalog",
    )
    _add_root_arg(p)
    p.add_argument("--lua-ab", help="覆盖 luajit_base.ab.x64 路径")
    p.add_argument("--asset-map", help="覆盖 assetMap.clv 路径")
    p.add_argument("--no-asset-map", action="store_true", help="不读取 assetMap（跳过 prefab 依赖）")
    p.add_argument("--out", help=f"catalog JSON 输出路径（默认 {DEFAULT_CATALOG_OUT}）")
    p.add_argument("--query", help="生成后查询皮肤（slug / 角色/皮肤 / dress id）")
    p.add_argument("--json", action="store_true", help="输出 JSON")
    p.set_defaults(handler=cmd_catalog)

    # plan
    p = sub.add_parser("plan", help="从 catalog 查询皮肤并生成 plan JSON")
    p.add_argument("--skin", required=True, help="slug 或 角色/皮肤（如 星见亚砂/盛夏游乐场）")
    p.add_argument("--catalog", help=f"catalog JSON 路径（默认 {DEFAULT_CATALOG_OUT}）")
    p.add_argument("--out", help="plan JSON 输出路径（默认 work/plans/<slug>.json）")
    p.add_argument("--json", action="store_true", help="输出 JSON")
    p.set_defaults(handler=cmd_plan)

    # extract
    p = sub.add_parser("extract", help="从 plan/AB 解码皮肤素材与场景参数到 raw JSON")
    p.add_argument("--plan", required=True, help="plan JSON")
    p.add_argument("--out", help="raw JSON 输出路径（默认 work/raw/<slug>.json）")
    p.add_argument("--assets-out", help="同时把贴图/骨架/粒子贴图/音频导出到该目录（unpack 使用）")
    _add_root_arg(p)
    p.add_argument("--catalog", help="catalog JSON 路径（默认取 plan 内记录或 work/asset-cache/catalog.json）")
    p.add_argument("--lua-ab", help="覆盖 luajit_base.ab.x64 路径")
    p.add_argument("--asset-map", help="覆盖 assetMap.clv 路径")
    p.add_argument("--ffmpeg", help=f"ffmpeg 可执行文件（缺省读环境变量 {_ENV_FFMPEG}）")
    p.add_argument("--no-audio", action="store_true", help="跳过 voice/bgm 提取")
    p.add_argument("--festival-dir", help=f"节日语音缓存目录（默认 {DEFAULT_FESTIVAL_DIR}）")
    p.add_argument("--no-festival", action="store_true", help="不准备/不注入节日特殊语音")
    p.add_argument("--override", help="per-skin override JSON（默认 profiles/overrides/<slug>.json）")
    p.add_argument("--profiles-dir", help="profiles 目录（默认 tools/asset_pipeline/profiles）")
    _add_generated_profiles_arg(p)
    _add_game_framing_args(p)
    p.add_argument("--json", action="store_true", help="输出 JSON")
    p.set_defaults(handler=cmd_extract)

    # project
    p = sub.add_parser("project", help="raw -> WE 工程 config.json/events.jsonc/assets（支持已解包 scene.json）")
    p.add_argument("--raw", required=True, help="raw JSON / work/extracted/<slug>/scene.json")
    p.add_argument("--out", help="输出工程目录（默认 build/wallpapers/<slug>）")
    _add_root_arg(p)
    p.add_argument("--asset-map", help="覆盖 assetMap.clv 路径")
    p.add_argument("--ffmpeg", help=f"ffmpeg 可执行文件（缺省读环境变量 {_ENV_FFMPEG}）")
    p.add_argument("--override", help="per-skin override JSON")
    p.add_argument("--profiles-dir", help="profiles 目录")
    _add_generated_profiles_arg(p)
    p.add_argument("--shell-from", help="可选：从该工程目录复制 index.html/bundle.js/project.json")
    p.add_argument("--no-audio", action="store_true", help="跳过 voice/bgm 提取")
    p.add_argument("--festival-dir", help=f"节日语音缓存目录（默认 {DEFAULT_FESTIVAL_DIR}）")
    p.add_argument("--no-festival", action="store_true", help="不注入节日特殊语音")
    p.add_argument(
        "--frame-thumbnail",
        action="store_true",
        help="生成最大画幅缩略图 assets/<slug>_FrameThumb.png 并写入 config.frameThumbnail（需引擎壳 + Playwright）",
    )
    p.add_argument("--json", action="store_true", help="输出 JSON")
    p.set_defaults(handler=cmd_project)

    # validate
    p = sub.add_parser("validate", help="校验生成工程并可与 golden assets 对比")
    p.add_argument("--project", required=True, help="生成的 WE 工程目录")
    p.add_argument("--golden", help="golden assets 目录（如 demo/S9_盛夏游乐场/assets）")
    p.add_argument("--ts", action="store_true", help="同时运行 validateEvents.ts --strict 与 voiceManifest.ts")
    p.add_argument("--report", help="报告 JSON 输出路径（默认 <project>/validation_report.json）")
    p.add_argument("--json", action="store_true", help="输出 JSON")
    p.set_defaults(handler=cmd_validate)

    # unpack
    p = sub.add_parser(
        "unpack",
        help="把皮肤源资源一次性解包到 work/extracted/<slug>/（scene.json + assets）",
    )
    p.add_argument("--catalog", help="catalog JSON")
    p.add_argument("--only", help="只处理匹配的皮肤（slug / 角色/皮肤）")
    p.add_argument("--workers", type=int, default=2, help="并行 worker 数（子进程隔离）")
    p.add_argument("--continue-on-error", action="store_true", help="失败后继续其它皮肤")
    p.add_argument("--out", help="解包缓存根目录（默认 work/extracted）")
    p.add_argument("--state-dir", help="per-skin 状态文件目录（默认 work/unpack-state）")
    p.add_argument("--root", help=f"资源目录（缺省读环境变量 {ENV_ROOT}）")
    p.add_argument("--ffmpeg", help=f"ffmpeg 可执行文件（缺省读环境变量 {_ENV_FFMPEG}）")
    p.add_argument("--override", help="per-skin override JSON")
    p.add_argument("--profiles-dir", help="profiles 目录")
    _add_generated_profiles_arg(p)
    _add_game_framing_args(p)
    p.add_argument("--skip-audio", action="store_true", help="不解包 voice/bgm（之后需要音频时需重新 unpack）")
    p.add_argument("--festival-dir", help=f"节日语音缓存目录（默认 {DEFAULT_FESTIVAL_DIR}）")
    p.add_argument("--no-festival", action="store_true", help="不解包/不准备节日特殊语音")
    p.add_argument("--force", action="store_true", help="忽略已有缓存，强制重新解包")
    p.add_argument("--json", action="store_true", help="输出 JSON")
    p.set_defaults(handler=cmd_unpack)

    # frame-thumbnails
    p = sub.add_parser(
        "frame-thumbnails",
        help="为已生成工程补拍最大画幅缩略图并写入 config.frameThumbnail",
    )
    p.add_argument("--out", help="壁纸工程根目录（默认 build/wallpapers）")
    p.add_argument("--only", help="只处理名称包含该子串的工程")
    p.add_argument("--width", type=int, default=FRAME_THUMB_WIDTH, help=f"缩略图宽度（默认 {FRAME_THUMB_WIDTH}）")
    p.add_argument("--json", action="store_true", help="输出 JSON")
    p.set_defaults(handler=cmd_frame_thumbnails)

    # batch
    p = sub.add_parser("batch", help="按 catalog 批量生成（优先使用已解包资源，失败隔离 + per-skin state）")
    p.add_argument("--catalog", help="catalog JSON")
    p.add_argument("--only", help="只处理匹配的皮肤（slug / 角色/皮肤）")
    p.add_argument("--workers", type=int, default=2, help="并行 worker 数（子进程隔离）")
    p.add_argument("--continue-on-error", action="store_true", help="失败后继续其它皮肤")
    p.add_argument("--out", help="输出根目录（默认 build/wallpapers）")
    p.add_argument("--extracted-dir", help="已解包资源目录（默认 work/extracted）")
    p.add_argument("--refresh-extracted", action="store_true", help="忽略缓存并重新从源资源解包")
    p.add_argument("--state-dir", help="per-skin 状态文件目录（默认 work/batch-state）")
    p.add_argument("--root", help=f"资源目录（缺省读环境变量 {ENV_ROOT}；全量命中缓存时可不传）")
    p.add_argument("--ffmpeg", help=f"ffmpeg 可执行文件（缺省读环境变量 {_ENV_FFMPEG}）")
    p.add_argument("--override", help="per-skin override JSON")
    p.add_argument("--profiles-dir", help="profiles 目录")
    _add_generated_profiles_arg(p)
    _add_game_framing_args(p)
    p.add_argument("--shell-from", help="可选：引擎壳目录")
    p.add_argument("--skip-audio", action="store_true", help="跳过 voice/bgm 提取")
    p.add_argument("--festival-dir", help=f"节日语音缓存目录（默认 {DEFAULT_FESTIVAL_DIR}）")
    p.add_argument("--no-festival", action="store_true", help="不注入节日特殊语音")
    p.add_argument(
        "--frame-thumbnails",
        action="store_true",
        help="为每项生成最大画幅缩略图并写入 config.frameThumbnail（需引擎壳 + Playwright）",
    )
    p.add_argument("--ts", action="store_true", help="每项运行 TS 校验脚本")
    p.add_argument("--json", action="store_true", help="输出 JSON")
    p.set_defaults(handler=cmd_batch)

    # festival-unpack
    p = sub.add_parser(
        "festival-unpack",
        help="按角色批量解包节日特殊语音（情人节/七夕/春节/圣诞问候）到 work/festival-voices/<角色>/",
    )
    p.add_argument("--catalog", help="catalog JSON")
    p.add_argument("--only", help="只处理匹配的角色/皮肤（角色名 / 英文名 / slug）")
    p.add_argument("--root", help=f"资源目录（缺省读环境变量 {ENV_ROOT}）")
    p.add_argument("--lua-ab", help="覆盖 luajit_base.ab.x64 路径")
    p.add_argument("--asset-map", help="覆盖 assetMap.clv 路径")
    p.add_argument("--ffmpeg", help=f"ffmpeg 可执行文件（缺省读环境变量 {_ENV_FFMPEG}）")
    p.add_argument("--out", help=f"节日语音缓存目录（默认 {DEFAULT_FESTIVAL_DIR}）")
    p.add_argument("--state-dir", help="per-character 状态文件目录（默认 work/unpack-state）")
    p.add_argument("--force", action="store_true", help="忽略已有缓存，强制重新解包")
    p.add_argument("--continue-on-error", action="store_true", help="失败后继续其它角色")
    p.add_argument("--json", action="store_true", help="输出 JSON")
    p.set_defaults(handler=cmd_festival_unpack)

    return parser


def main(argv: Optional[list[str]] = None) -> int:
    _setup_stdio()
    parser = build_parser()
    args = parser.parse_args(argv)
    if not getattr(args, "command", None):
        parser.print_help()
        return 0
    try:
        return int(args.handler(args))
    except PipelineError as exc:
        if getattr(args, "debug", False):
            raise
        print(f"[error] {exc}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:  # pragma: no cover
        print("[interrupted]", file=sys.stderr)
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
