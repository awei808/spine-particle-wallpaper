"""Read-only smoke test against a real SoulTide resource root.

Run from the repository root::

    python tools/asset_pipeline/tests/smoke_real_sources.py \
        --root "<...>/灵魂潮汐-resource/Android"

The script never writes to the resource root (or anywhere else): it only reads
version.json / MD5, the APK central directory, 11_tables AB, luajit AB and
assetMap.clv, then builds the catalog in memory and checks known S9/S8/S6 facts.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from pathlib import Path

if __name__ in ("__main__", ""):
    _REPO_ROOT = Path(__file__).resolve().parents[3]
    # The decoder lives in the `packages/spine-particle-runtime` submodule. Importing
    # `tools.asset_pipeline` adds it to sys.path, but the decoder is imported first
    # below, so add it here as well (same entry as `tools/asset_pipeline/__init__.py`).
    _PARTICLE_SUBMODULE = _REPO_ROOT / "packages" / "spine-particle-runtime"
    for _path in (_REPO_ROOT, _PARTICLE_SUBMODULE):
        if _path.is_dir() and str(_path) not in sys.path:
            sys.path.insert(0, str(_path))

from spine_particle_decoder.ab_reader import unitypy_status
from tools.asset_pipeline.errors import PipelineError
from tools.asset_pipeline.sources.asset_map import AssetMapReader
from tools.asset_pipeline.sources.catalog import build_catalog, find_skins, pick_primary_skin
from tools.asset_pipeline.sources.csv_source import TablesCsvSource
from tools.asset_pipeline.sources.lua_source import (
    I18NResolver,
    LuaJitSource,
    LuaTableRepository,
    extract_i18n_id,
    lua_status,
)
from tools.asset_pipeline.sources.resource_root import (
    ResourceRoot,
    inspect_apk,
)

ENV_ROOT = "SOULTIDE_RESOURCE_ROOT"
DEMO_EVENTS = Path("demo/S9_盛夏游乐场/assets/events.jsonc")


def _demo_event_texts(action_id: int) -> list[str]:
    """Read tracked demo event texts so we don't embed game text in this file."""
    path = Path(__file__).resolve().parents[3] / DEMO_EVENTS
    if not path.is_file():
        return []
    raw = path.read_text(encoding="utf-8-sig")
    lines = [ln for ln in raw.splitlines() if not ln.lstrip().startswith("//")]
    try:
        data = json.loads(chr(10).join(lines))
    except json.JSONDecodeError:
        return []
    events = data.get("events") if isinstance(data, dict) else None
    if not isinstance(events, list):
        return []
    return [
        str(event.get("text"))
        for event in events
        if isinstance(event, dict)
        and event.get("actionId") == action_id
        and isinstance(event.get("text"), str)
    ]


class Checks:
    def __init__(self) -> None:
        self.passed = 0
        self.failed = 0
        self.failures: list[str] = []

    def check(self, condition: bool, label: str, detail: str = "") -> bool:
        if condition:
            self.passed += 1
            print(f"[PASS] {label}" + (f" — {detail}" if detail else ""))
        else:
            self.failed += 1
            text = label + (f" — {detail}" if detail else "")
            self.failures.append(text)
            print(f"[FAIL] {text}")
        return bool(condition)

    def info(self, label: str) -> None:
        print(f"[INFO] {label}")


def run_checks(root_path: Path, apk_arg: str | None, skip_apk: bool) -> int:
    checks = Checks()

    unity_ok, unity_info = unitypy_status()
    lua_ok, lua_info = lua_status()
    checks.check(unity_ok, "UnityPy available", unity_info)
    checks.check(lua_ok, "lupa.luajit21 available", lua_info)
    if not (unity_ok and lua_ok):
        print(
            "Missing dependencies; install with: "
            "python -m pip install -r tools/asset_pipeline/requirements.txt"
        )
        return 3

    # ---- S0: manifest / disk / APK -------------------------------------
    try:
        root = ResourceRoot(root_path)
        disk = root.disk_report()
        meta = root.meta
        checks.check(
            bool(meta.get("game_version")) and bool(meta.get("resource_version")),
            "version.json metadata",
            f"game={meta.get('game_version')} resource={meta.get('resource_version')} "
            f"total={disk.total}",
        )
        checks.check(
            disk.present + disk.missing == disk.total,
            "disk diff consistency",
            f"present={disk.present} missing={disk.missing} "
            f"missing_bytes={disk.missing_bytes}",
        )
        if meta.get("game_version") == "0.49.11" and meta.get("resource_version") == 5407:
            checks.check(disk.total == 799, "current sample declares 799 bundles", str(disk.total))
        if disk.missing:
            checks.check(
                bool(disk.missing_by_version),
                "missing bundles grouped by resource version",
                str(disk.missing_by_version),
            )
        else:
            checks.info("no missing bundles on disk (already complete)")

        # verify one small present file's MD5 against the manifest
        present_entries = [
            e for e in root.entries if e.length > 0 and root.path_for(e).is_file()
        ]
        checks.check(bool(present_entries), "at least one present bundle on disk")
        if present_entries:
            sample = min(present_entries, key=lambda e: e.length)
            ok, detail = root.verify_entry_md5(sample)
            checks.check(ok, f"MD5 verified for {sample.name}", detail)

        if not skip_apk:
            apk_path = Path(apk_arg) if apk_arg else root.root.parent / "base.apk"
            if apk_path.is_file():
                if disk.missing:
                    report = inspect_apk(apk_path, disk.missing_entries)
                    checks.check(
                        report.found == len(disk.missing_entries)
                        and not report.not_found
                        and not report.size_mismatches,
                        "all missing bundles exist in APK with matching size",
                        f"prefix={report.prefix} checked={report.checked} "
                        f"found={report.found} not_found={len(report.not_found)} "
                        f"size_mismatches={len(report.size_mismatches)}",
                    )
                else:
                    checks.info("APK not needed for diff (no missing bundles)")
            else:
                checks.info(f"APK not found ({apk_path}); skipped APK check")
    except PipelineError as exc:
        checks.check(False, "resource root inspection", str(exc))
        return 1

    # ---- CSV tables -----------------------------------------------------
    try:
        csv_ab = root.root / "11_tables" / "11_tables_base.ab"
        checks.check(csv_ab.is_file(), "11_tables AB exists", str(csv_ab))
        if csv_ab.is_file():
            csv_src = TablesCsvSource.from_ab(csv_ab)
            names = csv_src.table_names()
            checks.check(
                len(names) == 150 and "Soul" in names and "Sound" in names,
                "11_tables TextAsset count",
                f"{len(names)} csv tables",
            )
            required_headers = {
                "Soul": {"Id", "Name", "EnglishName"},
                "Dress": {"Id", "Name", "SoulID", "SoulResID", "DressUnlockShow"},
                "SoulRes": {"Id", "Name", "SpineActionControl"},
                "CV": {"Id", "Text", "SoundID", "TextTime"},
                "Sound": {"Id", "FileName"},
                "SoulAction": {"Id", "BodyAction", "CV"},
            }
            for table_name, cols in required_headers.items():
                table = csv_src.get(table_name)
                missing_cols = cols - set(table.columns)
                checks.check(
                    not missing_cols,
                    f"CSV {table_name} header",
                    f"rows={table.row_count} cols={len(table.columns)}"
                    + (f" missing={sorted(missing_cols)}" if missing_cols else ""),
                )
            cv_row = csv_src.lookup("CV", 31010101)
            checks.check(
                cv_row is not None
                and cv_row.get("Text") == "180004185"
                and cv_row.get("SoundID") == "101001"
                and cv_row.get("TextTime") == "3",
                "CSV sample row CV/31010101",
                str(cv_row),
            )
            sound_row = csv_src.lookup("Sound", 106002)
            checks.check(
                sound_row is not None
                and sound_row.get("FileName") == "CV/Asuna/Asuna_Sunny_Morning_Greet_02.ogg",
                "CSV sample row Sound/106002",
                str(sound_row),
            )
    except PipelineError as exc:
        checks.check(False, "CSV source", str(exc))
        checks.failures.append(f"CSV source: {exc}")
        return 1

    # ---- LuaJIT tables --------------------------------------------------
    try:
        lua_ab = root.root / "16_luaab" / "luajit" / "luajit_base.ab.x64"
        checks.check(lua_ab.is_file(), "luajit AB exists", str(lua_ab))
        source = LuaJitSource(lua_ab)
        script_names = source.script_names()
        checks.check(
            len(script_names) == 3676
            and "CfgSoulTable.lua" in script_names
            and "CfgI18NTable_1.lua" in script_names,
            "LuaJIT TextAsset script count",
            f"{len(script_names)} scripts",
        )
        repo = LuaTableRepository(source)
        resolver = I18NResolver(repo)

        # I18N direct + RefId (structural checks; game text is not embedded here)
        i18n_text = resolver.resolve(180004861)
        checks.check(
            isinstance(i18n_text, str)
            and bool(i18n_text)
            and "" not in i18n_text
            and "{$br}" not in i18n_text,
            "I18N direct lookup",
            f"resolved_len={len(i18n_text) if isinstance(i18n_text, str) else None}",
        )

        # Soul / Dress / SoulRes / control chain for Asuna S9
        souls = repo.get_single("CfgSoulTable")
        soul = souls.get(20010006) if isinstance(souls, dict) else None
        soul_name = resolver.resolve(soul.get("Name")) if isinstance(soul, dict) else None
        soul_en = resolver.resolve(soul.get("EnglishName")) if isinstance(soul, dict) else None
        checks.check(
            isinstance(soul, dict)
            and isinstance(soul_name, str)
            and bool(soul_name)
            and "" not in soul_name
            and isinstance(soul_en, str)
            and bool(re.fullmatch(r"[A-Za-z][A-Za-z0-9 _-]*", soul_en)),
            "CfgSoulTable 20010006 name resolution",
            f"name_len={len(soul_name) if isinstance(soul_name, str) else None} "
            f"english={soul_en!r}",
        )
        dresses = repo.get_single("CfgDressTable")
        dress = dresses.get(33000690) if isinstance(dresses, dict) else None
        dress_name = resolver.resolve(dress.get("Name")) if isinstance(dress, dict) else None
        checks.check(
            isinstance(dress, dict)
            and isinstance(dress_name, str)
            and bool(dress_name)
            and "" not in dress_name
            and dress.get("SoulResID") == 20020690,
            "CfgDressTable 33000690 (S9)",
            f"name_len={len(dress_name) if isinstance(dress_name, str) else None} "
            f"soulResID={dress.get('SoulResID') if isinstance(dress, dict) else None}",
        )
        soul_res_table = repo.get_single("CfgSoulResTable")
        sres = soul_res_table.get(20020690) if isinstance(soul_res_table, dict) else None
        checks.check(
            isinstance(sres, dict) and sres.get("SpineActionControl") == 604,
            "CfgSoulResTable 20020690 controlId",
            f"control={sres.get('SpineActionControl') if isinstance(sres, dict) else None}",
        )
        controllers = repo.get_single("CfgSoulSpineActionControlTable")
        ctrl = controllers.get(604) if isinstance(controllers, dict) else None
        checks.check(
            isinstance(ctrl, dict)
            and ctrl.get("MorningGreetings") == 64001
            and ctrl.get("NoonGreetings") == 64002
            and ctrl.get("EveningGreetings") == 64003
            and ctrl.get("StandbyAction") == 64004
            and list(ctrl.get("TouchFeedback") or []) == list(range(64005, 64011)),
            "controlId 604 action fields",
            str(
                {
                    k: ctrl.get(k)
                    for k in (
                        "MorningGreetings",
                        "NoonGreetings",
                        "EveningGreetings",
                        "StandbyAction",
                        "TouchFeedback",
                    )
                }
                if isinstance(ctrl, dict)
                else None
            ),
        )
        actions = repo.get_single("CfgSoulSpineActionTable")
        act = actions.get(64001) if isinstance(actions, dict) else None
        checks.check(
            isinstance(act, dict)
            and act.get("SoulActionState") == "greet"
            and act.get("CV") == 36010259,
            "action 64001 -> animation/CV",
            f"anim={act.get('SoulActionState') if isinstance(act, dict) else None} "
            f"cv={act.get('CV') if isinstance(act, dict) else None}",
        )
        cv_lua = repo.lookup_one("CfgCVTable", 36010259)
        cv_text = resolver.resolve(cv_lua.get("Text")) if isinstance(cv_lua, dict) else None
        demo_texts = _demo_event_texts(64001)
        checks.check(
            isinstance(cv_lua, dict)
            and extract_i18n_id(cv_lua.get("Text")) == 180908414
            and cv_lua.get("SoundID") == 106002
            and cv_lua.get("TextTime") == 6
            and isinstance(cv_text, str)
            and bool(cv_text)
            and (not demo_texts or cv_text in demo_texts),
            "CV 36010259 -> I18N text / SoundID / TextTime",
            f"i18n={extract_i18n_id(cv_lua.get('Text')) if isinstance(cv_lua, dict) else None} "
            f"sound={cv_lua.get('SoundID') if isinstance(cv_lua, dict) else None} "
            f"text_time={cv_lua.get('TextTime') if isinstance(cv_lua, dict) else None} "
            f"matches_demo={cv_text in demo_texts if demo_texts else 'no-demo'}",
        )
        sound_lua = repo.lookup_one("CfgSoundTable", 106002)
        checks.check(
            isinstance(sound_lua, dict)
            and sound_lua.get("FileName")
            == "CV/Asuna/Asuna_Sunny_Morning_Greet_02.ogg",
            "Sound 106002 -> voice FileName",
            str(sound_lua.get("FileName") if isinstance(sound_lua, dict) else None),
        )
        # CSV vs Lua cross-check (fallback source consistency)
        if isinstance(cv_lua, dict):
            cv_csv = csv_src.lookup("CV", 36010259)
            checks.check(
                cv_csv is not None
                and cv_csv.get("Text") == str(extract_i18n_id(cv_lua.get("Text")))
                and cv_csv.get("SoundID") == str(cv_lua.get("SoundID"))
                and cv_csv.get("TextTime") == str(cv_lua.get("TextTime")),
                "CSV CV row matches Lua CV table",
                str(cv_csv),
            )
        if isinstance(sound_lua, dict):
            snd_csv = csv_src.lookup("Sound", 106002)
            checks.check(
                snd_csv is not None
                and snd_csv.get("FileName") == sound_lua.get("FileName"),
                "CSV Sound row matches Lua Sound table",
                str(snd_csv.get("FileName") if snd_csv else None),
            )
    except PipelineError as exc:
        checks.check(False, "LuaJIT source", str(exc))
        return 1

    # ---- assetMap + catalog --------------------------------------------
    try:
        asset_map = root.root / "assetMap.clv"
        checks.check(asset_map.is_file(), "assetMap.clv exists", str(asset_map))
        reader = AssetMapReader(asset_map)
        hits = reader.find_prefabs_for_slugs(["Asuna_S9"])
        checks.check(
            len(hits.get("Asuna_S9", [])) >= 2,
            "assetMap DressSpine prefab rows for Asuna_S9",
            f"{len(hits.get('Asuna_S9', []))} rows, {reader.rows_seen} rows scanned",
        )
        catalog = build_catalog(
            repo,
            asset_map_path=asset_map,
            manifest_meta={
                "game_version": root.meta.get("game_version"),
                "resource_version": root.meta.get("resource_version"),
                "bundles_total": disk.total,
                "bundles_present": disk.present,
                "bundles_missing": disk.missing,
            },
            present_bundles=root.present_bundle_names(),
        )
        stats = catalog["stats"]
        checks.check(
            stats["souls"] > 0
            and stats["skins"] > 0
            and stats["controllers"] > 0
            and stats["actions"] > 0,
            "catalog built from real tables",
            f"souls={stats['souls']} skins={stats['skins']} "
            f"runtimes={stats['skins_by_runtime']} controllers={stats['controllers']} "
            f"actions={stats['actions']} prefabs={stats['prefab_entries']}",
        )
        checks.check(
            not catalog["warnings"] or len(catalog["warnings"]) < 50,
            "catalog warnings count",
            f"{len(catalog['warnings'])} warnings",
        )
        query = f"{soul_name}/{dress_name}"
        matches = find_skins(catalog, query)
        checks.check(len(matches) >= 2, "catalog query by resolved 角色/皮肤", f"{len(matches)} matches")
        primary = pick_primary_skin(matches)
        checks.check(
            primary is not None
            and primary.get("dress_id") == 33000690
            and primary.get("slug") == "Asuna_S9"
            and primary.get("runtime") == "spine"
            and primary.get("control_id") == 604,
            "primary S9 selection",
            f"dress={primary.get('dress_id') if primary else None} "
            f"slug={primary.get('slug') if primary else None} "
            f"control={primary.get('control_id') if primary else None}",
        )

        by_dress = {s["dress_id"]: s for s in catalog["skins"]}
        expectations = [
            (33000690, "Asuna_S9", 604, "23_spine/dressspine/_batch7.ab"),
            (33000680, "Asuna_S8", 603, "23_spine/dressspine/_batch3.ab"),
            (33000660, "Asuna_S6", 601, "23_spine/dressspine/_batch1.ab"),
        ]
        for dress_id, slug, control_id, spine_bundle in expectations:
            skin = by_dress.get(dress_id)
            checks.check(
                skin is not None
                and skin.get("slug") == slug
                and skin.get("control_id") == control_id
                and skin.get("runtime") == "spine"
                and spine_bundle in skin.get("prefab_dependency_bundles", []),
                f"catalog S9/S8/S6 mapping dress={dress_id}",
                (
                    f"slug={skin.get('slug')} control={skin.get('control_id')} "
                    f"prefab_deps={len(skin.get('prefab_dependency_bundles', []))} "
                    f"missing={skin.get('missing_bundles')}"
                    if skin
                    else "missing skin"
                ),
            )

        ctrl604 = catalog["controllers"].get("604")
        checks.check(
            ctrl604 is not None
            and ctrl604.get("action_ids") == list(range(64001, 64011))
            and catalog["actions"]["64001"]["animation"] == "greet"
            and catalog["actions"]["64001"]["cv_id"] == 36010259,
            "catalog controller 604 + actions",
            f"action_ids={ctrl604.get('action_ids') if ctrl604 else None}",
        )
        if catalog.get("missing_bundles"):
            checks.info(
                f"known missing prefab dependency bundles: {catalog['missing_bundles']}"
            )
    except PipelineError as exc:
        checks.check(False, "catalog / assetMap", str(exc))
        return 1

    print(
        f"\nSmoke summary: {checks.passed} passed, {checks.failed} failed"
        + (f" — {checks.failures}" if checks.failures else "")
    )
    return 0 if checks.failed == 0 else 1


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
    parser = argparse.ArgumentParser(description="Read-only smoke test on real SoulTide resources")
    parser.add_argument(
        "--root",
        help=f"资源目录（含 version.json 的 Android 目录）；缺省读 {ENV_ROOT}",
    )
    parser.add_argument("--apk", help="base.apk 路径（默认 <root>/../base.apk，如存在）")
    parser.add_argument("--skip-apk", action="store_true", help="跳过 APK 差集核对")
    args = parser.parse_args(argv)
    raw = args.root or os.environ.get(ENV_ROOT)
    if not raw:
        print(f"缺少 --root 或环境变量 {ENV_ROOT}", file=sys.stderr)
        return 2
    root_path = Path(raw)
    if not root_path.exists():
        print(f"资源目录不存在: {root_path}", file=sys.stderr)
        return 2
    try:
        return run_checks(root_path, args.apk, args.skip_apk)
    except Exception as exc:  # keep smoke readable on unexpected errors
        print(f"[FAIL] unexpected {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
