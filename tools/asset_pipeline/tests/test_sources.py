"""Offline unit tests for the P0 asset-pipeline source layer.

Run from the repository root::

    python -m unittest discover -s tools/asset_pipeline/tests -t . -v

These tests use synthetic temporary fixtures only and never touch the real game
resource directory.
"""

from __future__ import annotations

import contextlib
import hashlib
import io
import json
import sqlite3
import tempfile
import unittest
import zipfile
from pathlib import Path

from tools.asset_pipeline import cli
from tools.asset_pipeline.decode.ab_reader import (
    AbReadError,
    strip_bundle_prefix,
)
from tools.asset_pipeline.decode.asset_index import build_index, write_json_atomic
from tools.asset_pipeline.errors import SourceError
from tools.asset_pipeline.sources.asset_map import (
    AssetMapReader,
    parse_dep_list,
)
from tools.asset_pipeline.sources.catalog import (
    build_catalog,
    extract_slug,
    find_skins,
    pick_primary_skin,
)
from tools.asset_pipeline.sources.csv_source import (
    CsvSourceError,
    TablesCsvSource,
    parse_bool,
    parse_csv_text,
)
from tools.asset_pipeline.sources.lua_source import (
    I18NResolver,
    LuaJitSource,
    LuaTableError,
    LuaTableRepository,
    decode_lua_text,
    encode_lua_text,
    execute_lua_table,
    extract_i18n_id,
    install_i18n_stub,
    lua_status,
    lua_to_python,
    parse_shard_ranges,
)
from tools.asset_pipeline.sources.resource_root import (
    BundleEntry,
    ResourceRoot,
    apply_restore,
    inspect_apk,
    restore_plan,
)

_HAS_LUPA = lua_status()[0]
requires_lupa = unittest.skipUnless(
    _HAS_LUPA, "lupa.luajit21 is not installed (see requirements.txt)"
)


def _md5(data: bytes) -> str:
    return hashlib.md5(data).hexdigest().upper()


def _write_manifest(root: Path, entries: list[dict], **extra: object) -> None:
    data = {
        "ApplicableGameVersion": "0.00.01",
        "InternalResourceVersion": 1234,
        "isEncrypt": True,
        "EncryptKey": 6,
        "AssetBundleList": entries,
        "AssetBundleVariantList": [],
    }
    data.update(extra)
    root.mkdir(parents=True, exist_ok=True)
    (root / "version.json").write_text(
        json.dumps(data, ensure_ascii=False), encoding="utf-8"
    )


class AbReaderTests(unittest.TestCase):
    def test_strip_iqigam_prefix(self) -> None:
        payload = b"UnityFS" + b"\x00" * 16
        self.assertEqual(
            strip_bundle_prefix(b"iqigam" + payload), payload
        )

    def test_strip_plain_unityfs(self) -> None:
        payload = b"UnityFS" + b"\x01" * 8
        self.assertEqual(strip_bundle_prefix(payload), payload)

    def test_reject_unknown_header(self) -> None:
        with self.assertRaises(AbReadError):
            strip_bundle_prefix(b"not-a-bundle")
        with self.assertRaises(AbReadError):
            strip_bundle_prefix(b"iqigam" + b"broken")


class ResourceRootTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.root = self.tmp / "Android"
        self.present_bytes = b"hello-bundle"
        self.missing_bytes = b"missing-bundle"
        (self.root / "01_scenes").mkdir(parents=True)
        (self.root / "01_scenes" / "one.ab").write_bytes(self.present_bytes)
        entries = [
            {
                "Name": "01_scenes/one.ab",
                "RelativePath": "01_scenes/one.ab",
                "Variant": "",
                "Length": len(self.present_bytes),
                "Md5": _md5(self.present_bytes),
                "LastWriteTimeSecond": 800000000000005407,
                "Tags": [0],
            },
            {
                "Name": "03_prefabs/missing.ab",
                "RelativePath": "03_prefabs/missing.ab",
                "Variant": "",
                "Length": len(self.missing_bytes),
                "Md5": _md5(self.missing_bytes),
                "LastWriteTimeSecond": 800000000000005225,
                "Tags": [0],
            },
        ]
        _write_manifest(self.root, entries)
        self.entries = entries

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_manifest_and_disk_report(self) -> None:
        root = ResourceRoot(self.root)
        self.assertEqual(root.meta["game_version"], "0.00.01")
        self.assertEqual(root.meta["resource_version"], 1234)
        report = root.disk_report()
        self.assertEqual(report.total, 2)
        self.assertEqual(report.present, 1)
        self.assertEqual(report.missing, 1)
        self.assertEqual(report.missing_bytes, len(self.missing_bytes))
        self.assertEqual(report.missing_names, ["03_prefabs/missing.ab"])
        self.assertEqual(
            report.missing_by_version, {"5225": 1}
        )
        self.assertEqual(root.entries[0].version, 5407)

    def test_present_md5_verification(self) -> None:
        root = ResourceRoot(self.root)
        summary = root.verify_present_md5()
        self.assertEqual(summary["checked"], 1)
        self.assertEqual(summary["mismatches"], [])
        ok, detail = root.verify_entry_md5(root.entries[0])
        self.assertTrue(ok, detail)

    def test_corrupt_manifest_reports_clear_error(self) -> None:
        bad = self.tmp / "bad"
        bad.mkdir()
        (bad / "version.json").write_text("{not json", encoding="utf-8")
        with self.assertRaises(SourceError) as ctx:
            ResourceRoot(bad)
        self.assertIn("invalid JSON", str(ctx.exception))
        with self.assertRaises(SourceError):
            ResourceRoot(self.tmp / "nope")

    def test_path_traversal_entry_is_skipped(self) -> None:
        root2 = self.tmp / "bad-entry"
        _write_manifest(
            root2,
            [
                self.entries[0],
                {
                    "Name": "evil.ab",
                    "RelativePath": "../evil.ab",
                    "Length": 1,
                    "Md5": "",
                },
            ],
        )
        rr = ResourceRoot(root2)
        self.assertEqual(rr.meta["entries_skipped"], 1)
        self.assertEqual(len(rr.entries), 1)

    def _make_apk(self, name: str = "base.apk", with_prefix: bool = True) -> Path:
        apk = self.tmp / name
        prefix = "assets/Android/" if with_prefix else ""
        with zipfile.ZipFile(apk, "w") as zf:
            zf.writestr(
                prefix + "03_prefabs/missing.ab",
                self.missing_bytes,
            )
        return apk

    def test_inspect_apk_and_restore_plan(self) -> None:
        root = ResourceRoot(self.root)
        apk = self._make_apk()
        report, plan = restore_plan(root, apk, verify_md5=True)
        self.assertEqual(report.prefix, "assets/Android/")
        self.assertEqual(report.checked, 1)
        self.assertEqual(report.found, 1)
        self.assertEqual(report.not_found, [])
        self.assertEqual(report.size_mismatches, [])
        self.assertEqual(report.md5_mismatches, [])
        self.assertEqual([e.name for e in plan], ["03_prefabs/missing.ab"])
        # dry-run did not write
        self.assertFalse((self.root / "03_prefabs/missing.ab").exists())

    def test_inspect_apk_detects_size_mismatch(self) -> None:
        root = ResourceRoot(self.root)
        apk = self.tmp / "bad.apk"
        with zipfile.ZipFile(apk, "w") as zf:
            zf.writestr("assets/Android/03_prefabs/missing.ab", b"short")
        report = inspect_apk(apk, root.disk_report().missing_entries)
        self.assertEqual(report.size_mismatches, ["03_prefabs/missing.ab"])
        _, plan = restore_plan(root, apk)
        self.assertEqual(plan, [])

    def test_apply_restore_on_temp_root_never_overwrites(self) -> None:
        root = ResourceRoot(self.root)
        apk = self._make_apk()
        report, plan = restore_plan(root, apk, verify_md5=True)
        result = apply_restore(root, apk, plan, apk_prefix=report.prefix, verify_md5=True)
        self.assertEqual(result.written, 1)
        self.assertEqual(result.failed, [])
        restored = self.root / "03_prefabs/missing.ab"
        self.assertEqual(restored.read_bytes(), self.missing_bytes)
        # existing file keeps its original content and is reported as skipped
        result2 = apply_restore(root, apk, plan, apk_prefix=report.prefix)
        self.assertEqual(result2.written, 0)
        self.assertEqual(result2.skipped_existing, ["03_prefabs/missing.ab"])
        self.assertEqual(
            (self.root / "01_scenes/one.ab").read_bytes(), self.present_bytes
        )

    def test_restore_plan_limit(self) -> None:
        root = ResourceRoot(self.root)
        apk = self._make_apk()
        report, plan = restore_plan(root, apk, limit=1)
        self.assertEqual(report.checked, 1)


class CsvSourceTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        (self.tmp / "Soul.csv").write_text(
            "\ufeffId,Name,Flag,Desc\r\n"
            "1,角色A,TRUE,\"带,逗号\"\r\n"
            "2,角色B,FALSE,普通\r\n",
            encoding="utf-8",
        )
        (self.tmp / "Empty.csv").write_text("", encoding="utf-8")

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_parse_and_lookup(self) -> None:
        source = TablesCsvSource.from_dir(self.tmp)
        self.assertEqual(source.table_names(), ["Empty", "Soul"])
        table = source.get("Soul")
        self.assertEqual(table.row_count, 2)
        self.assertEqual(table.columns, ("Id", "Name", "Flag", "Desc"))
        row = table.get_by_id(1)
        assert row is not None
        self.assertEqual(row["Name"], "角色A")
        self.assertEqual(row["Desc"], "带,逗号")
        self.assertTrue(parse_bool(row["Flag"]))
        self.assertFalse(parse_bool("FALSE"))
        self.assertEqual(source.lookup("Soul", "2")["Name"], "角色B")

    def test_missing_table_and_column_errors(self) -> None:
        source = TablesCsvSource.from_dir(self.tmp)
        with self.assertRaises(CsvSourceError) as ctx:
            source.get("NoSuchTable")
        self.assertIn("not found", str(ctx.exception))
        with self.assertRaises(CsvSourceError):
            source.get("Soul").column("Nope")

    def test_parse_csv_text_and_empty(self) -> None:
        table = parse_csv_text("T", "\ufeffId,Name\r\n1,A\r\n")
        self.assertEqual(table.row_count, 1)
        self.assertEqual(table.get_by_id(1)["Name"], "A")
        empty = parse_csv_text("E", "")
        self.assertEqual(empty.row_count, 0)
        self.assertEqual(empty.header, ())


# ---------------------------------------------------------------------------
# Lua fixtures (source strings executed through the same stubbed path as AB)
# ---------------------------------------------------------------------------

_LUA_SCRIPTS = {
    "CfgSoulTable.lua": """
        return {
            [1001] = { Id=1001, Name=getI18NValue(101), EnglishName=getI18NValue(102), Sex=2 },
        }
    """,
    "CfgDressTable.lua": """
        return {
            [2001] = { Id=2001, Type=1, Name=getI18NValue(103), SoulID=1001,
                       SoulResID=3001,
                       DressUnlockShow="/ART_Prefabs/Element/DressSpine/Test_S1/SoulDress_Test_Unlock_Spine.prefab",
                       Image="/Image_Resources/Test/Image_Test.png" },
            [2002] = { Id=2002, Type=2, Name=getI18NValue(103), SoulID=1001,
                       SoulResID=3002,
                       DressUnlockShow="/ART_Prefabs/Element/DressSpine/Test_S1/SoulDress_Test_Unlock_Spine.prefab" },
        }
    """,
    "CfgSoulResTable.lua": """
        return {
            [3001] = { Id=3001, Name=getI18NValue(104), SpineActionControl=400,
                       UISpineId=4000,
                       BgPrefabs="MainCity_Dress_BG/Test_S1_Background",
                       HeadIcon="/Icon/Test.png" },
            [3002] = { Id=3002, Name=getI18NValue(104),
                       Live2D="/Live2D_Test_S1/moc/Test.prefab" },
        }
    """,
    "CfgSoulSpineActionControlTable.lua": """
        return {
            [400] = { Id=400, MorningGreetings=5001, StandbyAction=5002,
                      TouchFeedback={5003, 5004}, SoulAction=4000 },
        }
    """,
    "CfgSoulSpineActionTable.lua": """
        return {
            [5001] = { Id=5001, SoulActionState="greet", CV=6001,
                       ActionName=getI18NValue(105), SoulResID=3001 },
            [5002] = { Id=5002, SoulActionState="chat", CV=6002, SoulResID=3001 },
            [5003] = { Id=5003, SoulActionState="touch1", CV=6003, SoulResID=3001 },
            [5004] = { Id=5004, SoulActionState="touch2", CV=6004, SoulResID=3001 },
        }
    """,
    "CfgI18NTable_Route.lua": "return { {101, 105, 1} }",
    "CfgI18NTable_1.lua": """
        return {
            [101] = { Id=101, Str="角色名" },
            [102] = { Id=102, Str="Test" },
            [103] = { Id=103, Str="测试皮肤" },
            [104] = { Id=104, Str="皮肤{$br}资源" },
            [105] = { Id=105, RefId=101 },
        }
    """,
    "CfgCVTable_Route.lua": "return { {6001, 6002, 1}, {6100, 6100, 2} }",
    "CfgCVTable_1.lua": """
        return {
            [6001] = { Id=6001, SoundID=7001, Text=getI18NValue(101), TextTime=6 },
            [6002] = { Id=6002, SoundID=7002, Text=getI18NValue(102), TextTime=4 },
        }
    """,
    "CfgCVTable_2.lua": """
        return {
            [6100] = { Id=6100, SoundID=7100, Text=getI18NValue(103), TextTime=5 },
        }
    """,
}


class FakeLuaBackend:
    """In-memory backend compatible with LuaJitSource's interface."""

    def __init__(self, scripts: dict[str, str], omit: set[str] | None = None):
        self.scripts = dict(scripts)
        for name in omit or set():
            self.scripts.pop(name, None)
        self.lookups: list[tuple[str, tuple[int, ...]]] = []

    def script_names(self) -> list[str]:
        return sorted(self.scripts)

    def has_script(self, name: str) -> bool:
        return name in self.scripts

    def _execute(self, name: str):
        from lupa.luajit21 import LuaRuntime

        rt = LuaRuntime(encoding="utf-8")
        install_i18n_stub(rt)
        return rt.execute(self.scripts[name])

    def execute_table(self, name: str):
        if name not in self.scripts:
            raise LuaTableError(f"Lua script '{name}' not found")
        return lua_to_python(self._execute(name))

    def execute_lookup(self, name: str, keys):
        if name not in self.scripts:
            raise LuaTableError(f"Lua script '{name}' not found")
        table = self._execute(name)
        key_list = list(keys)
        self.lookups.append((name, tuple(key_list)))
        out = {}
        for key in key_list:
            value = table[key]
            if value is not None:
                out[key] = lua_to_python(value)
        return out


@requires_lupa
class LuaSourceTests(unittest.TestCase):
    def test_marker_and_escapes(self) -> None:
        rt = __import__("lupa.luajit21", fromlist=["LuaRuntime"]).LuaRuntime(
            encoding="utf-8"
        )
        install_i18n_stub(rt)
        value = rt.execute("return getI18NValue(180905502)")
        self.assertEqual(extract_i18n_id(value), 180905502)
        self.assertEqual(extract_i18n_id(180905502), 180905502)
        self.assertIsNone(extract_i18n_id(0))
        self.assertIsNone(extract_i18n_id("plain"))
        # surrogateescape round-trip must not use errors='replace'
        raw = b"\xff\xfe\x1bLJ\x02"
        self.assertEqual(encode_lua_text(decode_lua_text(raw)), raw)
        self.assertEqual(decode_lua_text(raw).encode("utf-8", "surrogateescape"), raw)

    def test_lua_to_python_shapes(self) -> None:
        table = execute_lua_table(
            "return { 10, 20, nested = { a = 'x' }, sparse = { [2] = 'b' } }"
        )
        self.assertEqual(table[1], 10)
        self.assertEqual(table[2], 20)
        self.assertEqual(table["nested"], {"a": "x"})
        self.assertEqual(table["sparse"], {2: "b"})
        with self.assertRaises(Exception):
            execute_lua_table("return nil")

    def test_parse_shard_ranges(self) -> None:
        ranges = parse_shard_ranges([[10, 20, 1], {"1": 30, "2": 40, "3": 2}])
        self.assertEqual([(r.lo, r.hi, r.shard) for r in ranges], [(10, 20, 1), (30, 40, 2)])
        with self.assertRaises(LuaTableError):
            parse_shard_ranges("bad")

    def test_single_and_sharded_tables(self) -> None:
        backend = FakeLuaBackend(_LUA_SCRIPTS)
        repo = LuaTableRepository(backend)
        souls = repo.get_single("CfgSoulTable")
        self.assertEqual(souls[1001]["Name"], "\x01i18n:101\x01")
        row = repo.lookup_one("CfgCVTable", 6100)
        self.assertEqual(row["SoundID"], 7100)
        rows = repo.lookup_many("CfgCVTable", [6001, 6100, 9999])
        self.assertEqual(rows[6001]["TextTime"], 6)
        self.assertEqual(rows[6100]["SoundID"], 7100)
        self.assertIsNone(rows[9999])
        # shard 1 and 2 looked up in two batches; cached second time
        self.assertTrue(any(name == "CfgCVTable_1.lua" for name, _ in backend.lookups))
        self.assertTrue(any(name == "CfgCVTable_2.lua" for name, _ in backend.lookups))
        with self.assertRaises(LuaTableError):
            repo.get_single("NoSuchTable")

    def test_missing_shard_reports_clear_error(self) -> None:
        backend = FakeLuaBackend(_LUA_SCRIPTS, omit={"CfgCVTable_2.lua"})
        repo = LuaTableRepository(backend)
        with self.assertRaises(LuaTableError) as ctx:
            repo.lookup_one("CfgCVTable", 6100)
        self.assertIn("CfgCVTable_2.lua", str(ctx.exception))

    def test_i18n_resolver_with_refid_and_bulk(self) -> None:
        backend = FakeLuaBackend(_LUA_SCRIPTS)
        repo = LuaTableRepository(backend)
        resolver = I18NResolver(repo)
        self.assertEqual(resolver.resolve("\x01i18n:101\x01"), "角色名")
        self.assertEqual(resolver.resolve(104), "皮肤\n资源")
        self.assertEqual(resolver.resolve(105), "角色名")  # RefId hop
        self.assertIsNone(resolver.resolve(999999))
        mapping = resolver.resolve_many([101, 104, 105, 0, None, "plain"])
        self.assertEqual(mapping[101], "角色名")
        self.assertEqual(mapping[104], "皮肤\n资源")
        self.assertEqual(mapping[105], "角色名")
        self.assertIsNone(mapping[0])
        self.assertEqual(mapping["plain"], "plain")

    def test_lua_jit_source_requires_dependency_when_unavailable(self) -> None:
        # Smoke-check the class exists and exposes a clear dependency error type.
        with self.assertRaises(Exception):
            LuaJitSource(Path(tempfile.gettempdir()) / "__definitely_missing__.ab")


class CatalogTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.asset_map = self.tmp / "assetMap.clv"
        self.asset_map.write_text(
            "\ufeffName\tAssetBundleName\tVariant\tDependenceList\tDepAbList\n"
            "Assets/03_Prefabs/ART_Prefabs/Element/DressSpine/Test_S1/SoulDress_Test.prefab"
            "\t03_prefabs/art_prefabs.ab\t\t\t"
            "03_prefabs/art_prefabs.ab,23_spine/dressspine/_batch1.ab\n"
            "Assets/03_Prefabs/ART_Prefabs/Element/MainCity_Dress_BG/Test_S1_Background.prefab"
            "\t03_prefabs/art_prefabs.ab\t\t\t"
            "03_prefabs/art_prefabs.ab,05_images/bg.ab\n"
            "malformed-line-without-tab\n",
            encoding="utf-8",
        )

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_parse_dep_list(self) -> None:
        self.assertEqual(parse_dep_list("a, b,,a"), ("a", "b"))
        self.assertEqual(parse_dep_list(""), ())

    def test_extract_slug_variants(self) -> None:
        self.assertEqual(
            extract_slug(
                {"DressUnlockShow": "/ART_Prefabs/Element/DressSpine/Asuna_S9/X.prefab"}, {}
            ),
            "Asuna_S9",
        )
        self.assertEqual(
            extract_slug({}, {"BgPrefabs": "MainCity_Dress_BG/Asuna_S8_Background"}),
            "Asuna_S8",
        )
        self.assertEqual(
            extract_slug({}, {"Live2D": "/Live2D_Asuna_S6/moc/Asuna.prefab"}),
            "Asuna_S6",
        )
        self.assertIsNone(extract_slug({}, {}))

    def test_asset_map_prefab_lookup(self) -> None:
        reader = AssetMapReader(self.asset_map)
        hits = reader.find_prefabs_for_slugs(["Test_S1"])
        self.assertEqual(len(hits["Test_S1"]), 2)
        self.assertEqual(reader.malformed, 1)

    @requires_lupa
    def test_build_catalog_and_queries(self) -> None:
        backend = FakeLuaBackend(_LUA_SCRIPTS)
        repo = LuaTableRepository(backend)
        catalog = build_catalog(
            repo,
            asset_map_path=self.asset_map,
            present_bundles={
                "03_prefabs/art_prefabs.ab",
                "23_spine/dressspine/_batch1.ab",
            },
            manifest_meta={"game_version": "0.00.01"},
        )
        self.assertEqual(catalog["stats"]["souls"], 1)
        self.assertEqual(catalog["stats"]["skins"], 2)
        self.assertEqual(catalog["stats"]["skins_by_runtime"], {"spine": 1, "live2d": 1})
        self.assertEqual(catalog["stats"]["controllers"], 1)
        self.assertEqual(catalog["stats"]["actions"], 4)
        self.assertEqual(catalog["controllers"]["400"]["action_ids"], [5001, 5002, 5003, 5004])
        self.assertEqual(catalog["actions"]["5001"]["animation"], "greet")
        self.assertEqual(catalog["actions"]["5001"]["cv_id"], 6001)
        self.assertEqual(catalog["actions"]["5001"]["action_name"], "角色名")

        matches = find_skins(catalog, "角色名/测试皮肤")
        self.assertEqual(len(matches), 2)
        primary = pick_primary_skin(matches)
        assert primary is not None
        self.assertEqual(primary["dress_id"], 2001)
        self.assertEqual(primary["runtime"], "spine")
        self.assertEqual(primary["slug"], "Test_S1")
        self.assertEqual(primary["control_id"], 400)
        self.assertEqual(primary["prefab_dependency_bundles"], [
            "03_prefabs/art_prefabs.ab",
            "05_images/bg.ab",
            "23_spine/dressspine/_batch1.ab",
        ])
        self.assertEqual(primary["missing_bundles"], ["05_images/bg.ab"])
        self.assertEqual(catalog["missing_bundles"], ["05_images/bg.ab"])
        self.assertEqual(find_skins(catalog, "Test_S1")[0]["dress_id"], 2001)
        self.assertEqual(find_skins(catalog, "nothing"), [])

    @requires_lupa
    def test_catalog_without_asset_map_warns(self) -> None:
        repo = LuaTableRepository(FakeLuaBackend(_LUA_SCRIPTS))
        catalog = build_catalog(repo)
        self.assertIsNone(catalog["asset_map"])
        self.assertTrue(any("asset_map" in w for w in catalog["warnings"]))


class IndexTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.root = self.tmp / "Android"
        self.root.mkdir()
        payload = b"bundle-one"
        (self.root / "foo").mkdir()
        (self.root / "foo" / "one.ab").write_bytes(payload)
        _write_manifest(
            self.root,
            [
                {
                    "Name": "foo/one.ab",
                    "RelativePath": "foo/one.ab",
                    "Length": len(payload),
                    "Md5": _md5(payload),
                    "LastWriteTimeSecond": 800000000000005407,
                },
                {
                    "Name": "foo/two.ab",
                    "RelativePath": "foo/two.ab",
                    "Length": 99,
                    "Md5": "0" * 32,
                    "LastWriteTimeSecond": 800000000000005225,
                },
            ],
        )
        self.asset_map = self.tmp / "assetMap.clv"
        self.asset_map.write_text(
            "Name\tAssetBundleName\tVariant\tDependenceList\tDepAbList\n"
            "Assets/foo.prefab\t03_prefabs/art_prefabs.ab\t\t\ta.ab,b.ab\n",
            encoding="utf-8",
        )

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_build_index_sqlite_and_catalog(self) -> None:
        root = ResourceRoot(self.root)
        db = self.tmp / "out" / "index.sqlite"
        catalog_out = self.tmp / "out" / "catalog.json"
        report = build_index(
            root,
            db,
            self.asset_map,
            catalog={"skins": [{"dress_id": 1}], "warnings": []},
            catalog_out=catalog_out,
        )
        self.assertEqual(report.manifest_total, 2)
        self.assertEqual(report.manifest_present, 1)
        self.assertEqual(report.manifest_missing, 1)
        self.assertEqual(report.asset_map_rows, 1)
        self.assertEqual(report.catalog_skins, 1)
        self.assertTrue(db.is_file())
        self.assertTrue(catalog_out.is_file())
        written = json.loads(catalog_out.read_text(encoding="utf-8"))
        self.assertEqual(written["skins"][0]["dress_id"], 1)
        conn = sqlite3.connect(str(db))
        try:
            bundles = conn.execute(
                "SELECT name, present, actual_size FROM bundles ORDER BY name"
            ).fetchall()
            self.assertEqual(bundles, [("foo/one.ab", 1, 10), ("foo/two.ab", 0, None)])
            assets = conn.execute(
                "SELECT asset_name, bundle, dep_bundles FROM assets"
            ).fetchall()
            self.assertEqual(assets, [("Assets/foo.prefab", "03_prefabs/art_prefabs.ab", "a.ab,b.ab")])
            meta = dict(conn.execute("SELECT key, value FROM meta").fetchall())
            self.assertEqual(meta["manifest_missing"], "1")
        finally:
            conn.close()

    def test_write_json_atomic(self) -> None:
        out = write_json_atomic(self.tmp / "x" / "data.json", {"k": "中文"})
        self.assertEqual(json.loads(out.read_text(encoding="utf-8")), {"k": "中文"})


class CliTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def _run(self, argv: list[str]) -> tuple[int, str, str]:
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = cli.main(argv)
        return code, out.getvalue(), err.getvalue()

    def test_help_and_placeholder(self) -> None:
        out = io.StringIO()
        with self.assertRaises(SystemExit) as ctx, contextlib.redirect_stdout(out):
            cli.main(["--help"])
        self.assertEqual(ctx.exception.code, 0)
        self.assertIn("extract", out.getvalue())
        # P1: extract is implemented; missing --plan is an argparse usage error.
        with self.assertRaises(SystemExit) as ctx2, contextlib.redirect_stderr(io.StringIO()):
            cli.main(["extract"])
        self.assertEqual(ctx2.exception.code, 2)

    def test_doctor_without_root(self) -> None:
        code, stdout, _ = self._run(["doctor", "--json"])
        self.assertEqual(code, 0)
        data = json.loads(stdout)
        self.assertIn("UnityPy", data["dependencies"])
        self.assertIn("lupa.luajit21", data["dependencies"])
        self.assertFalse(data["resource_root"]["ok"])

    def test_doctor_with_fixture_root(self) -> None:
        root = self.tmp / "Android"
        _write_manifest(root, [])
        code, stdout, _ = self._run(["doctor", "--root", str(root), "--json"])
        self.assertEqual(code, 0)
        data = json.loads(stdout)
        self.assertTrue(data["resource_root"]["ok"])
        self.assertEqual(data["resource_root"]["disk"]["total"], 0)

    def test_restore_dry_run_and_apply_on_temp_fixture(self) -> None:
        root = self.tmp / "Android"
        root.mkdir()
        data = b"missing-bundle-bytes"
        _write_manifest(
            root,
            [
                {
                    "Name": "foo/missing.ab",
                    "RelativePath": "foo/missing.ab",
                    "Length": len(data),
                    "Md5": _md5(data),
                }
            ],
        )
        apk = self.tmp / "base.apk"
        with zipfile.ZipFile(apk, "w") as zf:
            zf.writestr("assets/Android/foo/missing.ab", data)
        code, stdout, _ = self._run(
            ["restore", "--root", str(root), "--apk", str(apk), "--json"]
        )
        self.assertEqual(code, 0)
        report = json.loads(stdout)
        self.assertTrue(report["dry_run"])
        self.assertEqual(report["restorable"], 1)
        self.assertFalse((root / "foo" / "missing.ab").exists())
        code, stdout, _ = self._run(
            ["restore", "--root", str(root), "--apk", str(apk), "--apply", "--json"]
        )
        self.assertEqual(code, 0)
        report = json.loads(stdout)
        self.assertFalse(report["dry_run"])
        self.assertEqual(report["written"], 1)
        self.assertEqual((root / "foo" / "missing.ab").read_bytes(), data)

    def test_missing_root_is_a_clean_error(self) -> None:
        code, _, stderr = self._run(["doctor", "--root", str(self.tmp / "nope")])
        self.assertEqual(code, 0)  # doctor reports status instead of crashing
        code, _, stderr = self._run(["catalog", "--root", str(self.tmp / "nope")])
        self.assertEqual(code, 1)
        self.assertIn("[error]", stderr)


if __name__ == "__main__":
    unittest.main()
