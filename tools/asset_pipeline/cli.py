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
import json
import os
import platform
import sys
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
from tools.asset_pipeline.decode.ab_reader import unitypy_status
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

REPO_ROOT = _REPO_ROOT
DEFAULT_WORK_DIR = REPO_ROOT / "work"
DEFAULT_INDEX_OUT = DEFAULT_WORK_DIR / "asset-cache" / "index.sqlite"
DEFAULT_CATALOG_OUT = DEFAULT_WORK_DIR / "asset-cache" / "catalog.json"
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
# placeholders (P1/P2)
# --------------------------------------------------------------------------


def _cmd_not_implemented(args: argparse.Namespace) -> int:
    print(
        f"[not-implemented] 子命令 '{args.command}' 在 P0 尚未实现（仅占位）。"
        " 参见 docx/PLAN_批量解包到WE壁纸工程化方案_2026-12-17.md §4/§6。"
    )
    return _EXIT_NOT_IMPLEMENTED


# --------------------------------------------------------------------------
# parser
# --------------------------------------------------------------------------


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="asset_pipeline",
        description=(
            "灵魂潮汐资源 -> WE 壁纸工程 批量管线（P0：只读数据源 + catalog + 索引骨架）"
        ),
        epilog=(
            "P0 已实现: doctor / restore(dry-run) / index / catalog / plan(最小)。"
            " P1 待实现: extract / project / validate / batch。"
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
    p.add_argument(
        "--apk-prefix",
        help="APK 内前缀（默认自动探测，通常 assets/Android/）",
    )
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
    p.add_argument(
        "--limit",
        type=int,
        default=None,
        help="只检查/处理前 N 个缺失项（调试用）",
    )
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
    p.add_argument(
        "--out",
        help=f"sqlite 输出路径（默认 {DEFAULT_INDEX_OUT}）",
    )
    p.add_argument(
        "--catalog-out",
        help="catalog.json 输出路径（默认与 sqlite 同目录的 catalog.json）",
    )
    p.add_argument(
        "--skip-catalog",
        action="store_true",
        help="只建 manifest/assetMap sqlite，不解析 Lua catalog",
    )
    p.add_argument(
        "--fail-on-missing",
        action="store_true",
        help="存在缺失 AB 时返回非零退出码（P0 验收用，补齐后应为 0）",
    )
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
    p.add_argument(
        "--no-asset-map",
        action="store_true",
        help="不读取 assetMap（跳过 prefab 依赖）",
    )
    p.add_argument(
        "--out",
        help=f"catalog JSON 输出路径（默认 {DEFAULT_CATALOG_OUT}）",
    )
    p.add_argument("--query", help="生成后查询皮肤（slug / 角色/皮肤 / dress id）")
    p.add_argument("--json", action="store_true", help="输出 JSON")
    p.set_defaults(handler=cmd_catalog)

    # plan
    p = sub.add_parser(
        "plan",
        help="从 catalog 查询皮肤并生成 plan JSON（P1 解码前的计划文件）",
    )
    p.add_argument("--skin", required=True, help="slug 或 角色/皮肤（如 星见亚砂/盛夏游乐场）")
    p.add_argument(
        "--catalog",
        help=f"catalog JSON 路径（默认 {DEFAULT_CATALOG_OUT}）",
    )
    p.add_argument("--out", help="plan JSON 输出路径（默认 work/plans/<slug>.json）")
    p.add_argument("--json", action="store_true", help="输出 JSON")
    p.set_defaults(handler=cmd_plan)

    # placeholders
    p = sub.add_parser("extract", help="[P1 占位] 从 AB 解码皮肤素材到原始中间模型")
    p.add_argument("--plan", help="plan JSON")
    p.add_argument("--out", help="输出路径")
    p.set_defaults(handler=_cmd_not_implemented)

    p = sub.add_parser("project", help="[P1 占位] raw -> WE config.json/events.jsonc/assets")
    p.add_argument("--raw", help="raw JSON")
    p.add_argument("--out", help="输出目录")
    p.set_defaults(handler=_cmd_not_implemented)

    p = sub.add_parser("validate", help="[P1 占位] 校验生成工程/对比 golden")
    p.add_argument("--project", help="生成的 WE 工程目录")
    p.add_argument("--golden", help="golden assets 目录")
    p.set_defaults(handler=_cmd_not_implemented)

    p = sub.add_parser("batch", help="[P3 占位] 按 catalog 批量生成（失败隔离/续跑）")
    p.add_argument("--catalog", help="catalog JSON")
    p.add_argument("--only", help="只处理匹配的皮肤")
    p.add_argument("--workers", type=int, default=2, help="并行 worker 数")
    p.add_argument("--continue-on-error", action="store_true")
    p.add_argument("--out", help="输出目录")
    p.set_defaults(handler=_cmd_not_implemented)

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
