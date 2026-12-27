"""Offline tests for the game framing baseline (mainui CanvasScaler + MainCity camera).

Synthetic fixtures only (no game assets): fake Unity objects / bundles provide
the two real sources (``03_prefabs/ui.ab`` -> ``mainui.prefab`` and
``01_scenes/maincity.ab`` with multiple SerializedFiles), plus the fallback
paths used when either source is unavailable.
"""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from spine_particle_decoder.bundle_store import BundleEnv
from spine_particle_decoder.game_framing import (
    LEGACY_DESIGN_PX_PER_WORLD_UNIT,
    derive_world_unit_scale,
    read_game_baseline,
    read_scene_layout,
    read_ui_canvas_layout,
    resolve_sources,
)
from spine_particle_decoder.particle import resolve_local_scale
from tools.asset_pipeline.adapters.scene_model import (
    _game_framing_metadata,
    build_scene_model,
)


class _FakeType:
    def __init__(self, name: str):
        self.name = name


class _FakeObj:
    def __init__(self, name: str, type_name: str, tt: dict):
        self._name = name
        self.type = _FakeType(type_name)
        self._tt = tt

    def peek_name(self) -> str:
        return self._name

    def read_typetree(self) -> dict:
        return self._tt


class _FakeEnv:
    def __init__(
        self,
        objects: dict[int, _FakeObj],
        *,
        container: dict[str, int] | None = None,
        name: str = "",
        serialized_files: list[dict] | None = None,
    ):
        self.objects = objects
        self.container = container or {}
        self.name = name
        self.sf = None
        self._serialized_files = serialized_files

    def obj(self, pid: int):
        return self.objects.get(int(pid))

    def iter_serialized_files(self) -> list[dict]:
        if self._serialized_files is not None:
            return self._serialized_files
        return [{"name": self.name, "objects": self.objects}]


class _FakeStore:
    def __init__(self, envs: dict[str, _FakeEnv] | None = None, root: Path | None = None):
        self.envs = envs or {}
        self.root = root
        self.calls: list[str] = []
        self.touched_files: dict[str, dict[str, int]] = {}

    def get(self, rel):
        rel = str(rel)
        self.calls.append(rel)
        if rel not in self.envs:
            raise FileNotFoundError(rel)
        return self.envs[rel]

    def record_touch(self, rel):
        self.calls.append(f"touch:{rel}")
        path = Path(self.root) / str(rel) if self.root is not None else None
        if path is not None and path.is_file():
            st = path.stat()
            self.touched_files[str(rel)] = {
                "size": int(st.st_size),
                "mtime_ns": int(st.st_mtime_ns),
            }


class _Repo:
    def get_single(self, name: str):
        return {}

    def lookup_one(self, prefix: str, key):
        return None


def _vec(x=0.0, y=0.0, z=0.0) -> dict:
    return {"x": x, "y": y, "z": z}


def _quat() -> dict:
    return {"x": 0.0, "y": 0.0, "z": 0.0, "w": 1.0}


def _pptr(pid: int, fid: int = 0) -> dict:
    return {"m_FileID": fid, "m_PathID": pid}


def _rt(
    go_pid: int,
    *,
    scale=(1.0, 1.0, 1.0),
    pos=(0.0, 0.0, 0.0),
    size=(0.0, 0.0, 0.0),
    father: int = 0,
    children: list[int] | None = None,
) -> dict:
    return {
        "m_GameObject": _pptr(go_pid),
        "m_LocalPosition": _vec(*pos),
        "m_LocalScale": _vec(*scale),
        "m_LocalRotation": _quat(),
        "m_SizeDelta": _vec(*size),
        "m_Father": _pptr(father),
        "m_Children": [_pptr(c) for c in (children or [])],
    }


def _go(name: str, component_pids: list[int]) -> dict:
    return {
        "m_Name": name,
        "m_IsActive": True,
        "m_Component": [{"component": _pptr(pid)} for pid in component_pids],
    }


def _ui_env() -> _FakeEnv:
    """mainui.prefab: MainUI -> Outer -> SoulSpineCell -> SpineRoot/Point_Root."""
    objs: dict[int, _FakeObj] = {
        1: _FakeObj("MainUI", "GameObject", _go("MainUI", [2, 3, 4])),
        2: _FakeObj("", "RectTransform", _rt(1, scale=(0.0, 0.0, 0.0), children=[11])),
        3: _FakeObj(
            "",
            "Canvas",
            {
                "m_GameObject": _pptr(1),
                "m_RenderMode": 1,
                "m_PlaneDistance": 100.0,
                "m_Camera": _pptr(0),
                "m_Enabled": 1,
                "m_SortingOrder": 0,
            },
        ),
        4: _FakeObj(
            "",
            "MonoBehaviour",
            {
                "m_GameObject": _pptr(1),
                "m_UiScaleMode": 1,
                "m_ReferenceResolution": {"x": 1334.0, "y": 750.0},
                "m_ScreenMatchMode": 0,
                "m_MatchWidthOrHeight": 1.0,
                "m_ReferencePixelsPerUnit": 100.0,
            },
        ),
        10: _FakeObj("Outer", "GameObject", _go("Outer", [11])),
        11: _FakeObj("", "RectTransform", _rt(10, size=(1334.0, 750.0, 0.0), father=2, children=[21])),
        20: _FakeObj("SoulSpineCell", "GameObject", _go("SoulSpineCell", [21])),
        21: _FakeObj("", "RectTransform", _rt(20, father=11, children=[31, 41])),
        30: _FakeObj("SpineRoot", "GameObject", _go("SpineRoot", [31])),
        31: _FakeObj(
            "",
            "RectTransform",
            _rt(30, scale=(0.1, 0.1, 1.0), father=21),
        ),
        40: _FakeObj("Point_Root", "GameObject", _go("Point_Root", [41])),
        41: _FakeObj(
            "",
            "RectTransform",
            _rt(40, scale=(0.1, 0.1, 1.0), father=21),
        ),
    }
    return _FakeEnv(
        objs,
        container={"assets/03_prefabs/ui/mainui.prefab": 1},
        name="CAB-ui",
    )


def _scene_env() -> _FakeEnv:
    """maincity.ab: camera + Weather canvas in the SECOND SerializedFile."""
    shared_objects = {
        1: _FakeObj("Other", "GameObject", _go("Other", [])),
    }
    scene_objects: dict[int, _FakeObj] = {
        13: _FakeObj("Main Camera", "GameObject", _go("Main Camera", [31, 36])),
        31: _FakeObj(
            "",
            "Transform",
            _rt(13, pos=(-9.0, 0.0, 0.0), father=0),
        ),
        36: _FakeObj(
            "",
            "Camera",
            {
                "m_GameObject": _pptr(13),
                "m_Enabled": 1,
                "orthographic": True,
                "orthographic size": 37.5,
                "near clip plane": 0.3,
                "far clip plane": 100.0,
                "field of view": 60.0,
            },
        ),
        17: _FakeObj("Root", "GameObject", _go("Root", [34])),
        34: _FakeObj("", "Transform", _rt(17, father=0)),
        16: _FakeObj("Weather", "GameObject", _go("Weather", [52, 51])),
        52: _FakeObj(
            "",
            "RectTransform",
            _rt(16, scale=(0.1, 0.1, 1.0), pos=(0.0, 0.0, 50.0), size=(2780.0, 750.0, 0.0), father=34),
        ),
        51: _FakeObj(
            "",
            "Canvas",
            {
                "m_GameObject": _pptr(16),
                "m_RenderMode": 2,
                "m_PlaneDistance": 100.0,
                "m_Enabled": 1,
                "m_SortingOrder": 0,
            },
        ),
    }
    return _FakeEnv(
        scene_objects,
        name="BuildPlayer-MainCity",
        serialized_files=[
            {"name": "BuildPlayer-MainCity.sharedAssets", "objects": shared_objects},
            {"name": "BuildPlayer-MainCity", "objects": scene_objects},
        ],
    )


def _fake_baseline() -> dict:
    return {
        "available": True,
        "source": "game_mainui_prefab",
        "reason": None,
        "canvas_scaler": {
            "ui_scale_mode": 1,
            "reference_resolution": {"x": 1334.0, "y": 750.0},
            "screen_match_mode": 0,
            "match_width_or_height": 1.0,
            "reference_pixels_per_unit": 100.0,
            "node_path": "MainUI",
        },
        "canvas": {"node_path": "MainUI", "render_mode": 1},
        "spine_root": {"node_path": "MainUI/Outer/SoulSpineCell/SpineRoot", "local_scale": {"x": 0.1, "y": 0.1, "z": 1.0}},
        "point_root": {"node_path": "MainUI/Outer/SoulSpineCell/Point_Root", "local_scale": {"x": 0.1, "y": 0.1, "z": 1.0}},
        "scene_camera": {
            "name": "Main Camera",
            "orthographic": True,
            "orthographic_size": 37.5,
            "local_position": {"x": -9.0, "y": 0.0, "z": 0.0},
        },
        "world_canvas": {
            "name": "Weather",
            "render_mode": 2,
            "size_delta": {"x": 2780.0, "y": 750.0, "z": 0.0},
            "local_scale": {"x": 0.1, "y": 0.1, "z": 1.0},
            "local_position": {"x": 0.0, "y": 0.0, "z": 50.0},
        },
        "serialized_files": ["BuildPlayer-MainCity.sharedAssets", "BuildPlayer-MainCity"],
        "world_units_per_prefab_unit": 0.1,
        "worldUnitsPerPrefabUnit": 0.1,
        "design_px_per_world_unit": 10.0,
        "designPxPerWorldUnit": 10.0,
        "unit_scale": {
            "source": "derived_from_scene_camera",
            "formula": "2*orthographic_size/reference_resolution.y",
            "world_units_per_prefab_unit": 0.1,
            "design_px_per_world_unit": 10.0,
            "legacy_design_px_per_world_unit": 30.0,
            "self_check": {
                "consistent": True,
                "spine_root_local_scale": 0.1,
                "point_root_local_scale": 0.1,
                "camera_view_height_world": 75.0,
                "world_canvas_height_matches_camera_height": True,
            },
        },
        "sources": {"ui_bundle": "03_prefabs/ui.ab", "scene_bundle": "01_scenes/maincity.ab"},
        "warnings": [],
    }


class MultiSerializedFileBundleEnvTest(unittest.TestCase):
    def test_bundle_env_iterates_all_serialized_files(self):
        try:
            import importlib

            usf = importlib.import_module("UnityPy.files.SerializedFile")
        except Exception:
            self.skipTest("UnityPy unavailable")

        class _FakeSF:
            def __init__(self, name, objects, container):
                self.name = name
                self.objects = objects
                self._container = SimpleNamespace(container=container)

        first = _FakeSF("BuildPlayer-MainCity.sharedAssets", {1: "shared"}, [])
        second = _FakeSF(
            "BuildPlayer-MainCity",
            {1: "scene", 2: "camera"},
            [
                (
                    "assets/03_prefabs/ui/mainui.prefab",
                    SimpleNamespace(asset=SimpleNamespace(path_id=77)),
                )
            ],
        )
        raw_env = SimpleNamespace(
            cabs={"cab-a": first, "cab-b": second, "ress": object()}
        )
        with mock.patch.object(usf, "SerializedFile", _FakeSF):
            be = BundleEnv(Path("maincity.ab"), raw_env)
        self.assertIs(be.sf, first)
        self.assertEqual(be.name, "BuildPlayer-MainCity.sharedAssets")
        self.assertEqual(be.objects, {1: "shared"})
        entries = be.iter_serialized_files()
        self.assertEqual(
            [e["name"] for e in entries],
            ["BuildPlayer-MainCity.sharedAssets", "BuildPlayer-MainCity"],
        )
        self.assertEqual(entries[1]["objects"], {1: "scene", 2: "camera"})
        # container tables are merged across all SerializedFiles
        self.assertEqual(be.find_container("/mainui.prefab"), [("assets/03_prefabs/ui/mainui.prefab", 77)])
        # obj() searches every SerializedFile; first file wins on pid collisions
        self.assertEqual(be.obj(1), "shared")
        self.assertEqual(be.obj(2), "camera")

    def test_obj_lookup_spans_later_serialized_files_first_file_wins(self):
        try:
            import importlib

            usf = importlib.import_module("UnityPy.files.SerializedFile")
        except Exception:
            self.skipTest("UnityPy unavailable")

        class _FakeSF:
            def __init__(self, name, objects, container):
                self.name = name
                self.objects = objects
                self._container = SimpleNamespace(container=container)

        class _FakePrefab:
            def __init__(self, name):
                self._name = name

            def peek_name(self):
                return self._name

        first = _FakeSF("BuildPlayer-MainCity.sharedAssets", {1: "first-1", 7: "first-7"}, [])
        second = _FakeSF(
            "BuildPlayer-MainCity",
            {
                1: "second-1",
                7: "second-7",
                42: _FakePrefab("SecondGo"),
                99: "second-99",
            },
            [
                (
                    "assets/secondgo.prefab",
                    SimpleNamespace(asset=SimpleNamespace(path_id=42)),
                ),
                (
                    "assets/another/secondprefab.prefab",
                    SimpleNamespace(asset=SimpleNamespace(path_id=99)),
                ),
            ],
        )
        raw_env = SimpleNamespace(cabs={"cab-a": first, "cab-b": second})
        with mock.patch.object(usf, "SerializedFile", _FakeSF):
            be = BundleEnv(Path("multi.ab"), raw_env)
        # pid only present in the second SerializedFile resolves via obj()
        self.assertEqual(be.obj(99), "second-99")
        self.assertEqual(be.obj(42)._name, "SecondGo")
        self.assertIsNone(be.obj(12345))
        # first SerializedFile keeps priority on pid collisions
        self.assertEqual(be.obj(1), "first-1")
        self.assertEqual(be.obj(7), "first-7")
        self.assertEqual(be.all_objects[1], "first-1")
        self.assertEqual(be.all_objects[99], "second-99")
        # container lookup in later file + obj() work together
        self.assertEqual(
            be.find_container("/secondprefab.prefab"),
            [("assets/another/secondprefab.prefab", 99)],
        )
        self.assertEqual(
            be.find_container_by_go_name("SecondGo"),
            [("assets/secondgo.prefab", 42)],
        )
        # legacy first-file views stay unchanged
        self.assertEqual(be.name, "BuildPlayer-MainCity.sharedAssets")
        self.assertIs(be.sf, first)
        self.assertEqual(be.objects, {1: "first-1", 7: "first-7"})
        self.assertEqual(
            [e["name"] for e in be.iter_serialized_files()],
            ["BuildPlayer-MainCity.sharedAssets", "BuildPlayer-MainCity"],
        )
        # iter_objects dedupes by pid, first file wins (same priority as obj())
        by_pid = dict(be.iter_objects())
        self.assertEqual(by_pid[1], "first-1")
        self.assertEqual(by_pid[99], "second-99")
        self.assertEqual(by_pid[42]._name, "SecondGo")


class GameFramingReaderTest(unittest.TestCase):
    def test_ui_canvas_layout_from_mainui_prefab(self):
        store = _FakeStore({"03_prefabs/ui.ab": _ui_env()})
        warnings: list[str] = []
        ui = read_ui_canvas_layout(store, resolve_sources(), warnings)
        self.assertTrue(ui["found"])
        scaler = ui["canvas_scaler"]
        self.assertEqual(scaler["node_path"], "MainUI")
        self.assertEqual(scaler["ui_scale_mode"], 1)
        self.assertEqual(scaler["reference_resolution"], {"x": 1334.0, "y": 750.0})
        self.assertEqual(scaler["screen_match_mode"], 0)
        self.assertEqual(scaler["match_width_or_height"], 1.0)
        self.assertEqual(scaler["reference_pixels_per_unit"], 100.0)
        self.assertEqual(ui["canvas"]["render_mode"], 1)
        self.assertEqual(ui["canvas"]["plane_distance"], 100.0)
        self.assertFalse(ui["canvas"]["camera_bound"])
        self.assertAlmostEqual(ui["spine_root"]["local_scale"]["x"], 0.1)
        self.assertAlmostEqual(ui["point_root"]["local_scale"]["y"], 0.1)
        self.assertEqual(ui["spine_root"]["node_path"], "MainUI/Outer/SoulSpineCell/SpineRoot")
        self.assertEqual(warnings, [])

    def test_scene_layout_scans_all_serialized_files(self):
        store = _FakeStore({"01_scenes/maincity.ab": _scene_env()})
        warnings: list[str] = []
        scene = read_scene_layout(store, resolve_sources(), warnings)
        self.assertTrue(scene["available"])
        self.assertEqual(
            scene["serialized_files"],
            ["BuildPlayer-MainCity.sharedAssets", "BuildPlayer-MainCity"],
        )
        cam = scene["camera"]
        self.assertEqual(cam["name"], "Main Camera")
        self.assertEqual(cam["node_path"], "Main Camera")
        self.assertEqual(cam["serialized_file"], "BuildPlayer-MainCity")
        self.assertTrue(cam["orthographic"])
        self.assertAlmostEqual(cam["orthographic_size"], 37.5)
        self.assertAlmostEqual(cam["near_clip"], 0.3)
        self.assertAlmostEqual(cam["far_clip"], 100.0)
        self.assertAlmostEqual(cam["local_position"]["x"], -9.0)
        wc = scene["world_canvas"]
        self.assertEqual(wc["name"], "Weather")
        self.assertEqual(wc["node_path"], "Root/Weather")
        self.assertEqual(wc["render_mode"], 2)
        self.assertAlmostEqual(wc["size_delta"]["x"], 2780.0)
        self.assertAlmostEqual(wc["size_delta"]["y"], 750.0)
        self.assertAlmostEqual(wc["local_scale"]["x"], 0.1)
        self.assertAlmostEqual(wc["local_position"]["z"], 50.0)
        self.assertEqual(warnings, [])

    def test_derive_world_unit_scale_and_self_check(self):
        ui = read_ui_canvas_layout(_FakeStore({"03_prefabs/ui.ab": _ui_env()}), resolve_sources())
        scene = read_scene_layout(_FakeStore({"01_scenes/maincity.ab": _scene_env()}), resolve_sources())
        warnings: list[str] = []
        unit = derive_world_unit_scale(ui, scene, warnings)
        self.assertEqual(unit["source"], "derived_from_scene_camera")
        self.assertAlmostEqual(unit["world_units_per_prefab_unit"], 0.1)
        self.assertAlmostEqual(unit["design_px_per_world_unit"], 10.0)
        self.assertEqual(unit["worldUnitsPerPrefabUnit"], unit["world_units_per_prefab_unit"])
        check = unit["self_check"]
        self.assertTrue(check["consistent"])
        self.assertAlmostEqual(check["camera_view_height_world"], 75.0)
        self.assertAlmostEqual(check["world_canvas_height_world"], 75.0)
        self.assertTrue(check["world_canvas_matches_camera_height"])
        self.assertEqual(warnings, [])

        # Mismatched SpineRoot scale is surfaced as an inconsistent self-check.
        ui_bad = json.loads(json.dumps(ui))
        ui_bad["spine_root"]["local_scale"] = {"x": 0.08, "y": 0.08, "z": 1.0}
        warnings2: list[str] = []
        unit_bad = derive_world_unit_scale(ui_bad, scene, warnings2)
        self.assertFalse(unit_bad["self_check"]["consistent"])
        self.assertTrue(any("self-check mismatch" in w for w in warnings2))

    def test_non_orthographic_camera_falls_back_to_legacy_unit(self):
        scene = read_scene_layout(_FakeStore({"01_scenes/maincity.ab": _scene_env()}), resolve_sources())
        scene["camera"]["orthographic"] = False
        ui = read_ui_canvas_layout(_FakeStore({"03_prefabs/ui.ab": _ui_env()}), resolve_sources())
        warnings: list[str] = []
        unit = derive_world_unit_scale(ui, scene, warnings)
        self.assertEqual(unit["source"], "legacy_default")
        self.assertIsNone(unit["world_units_per_prefab_unit"])
        self.assertIsNone(unit["design_px_per_world_unit"])
        self.assertEqual(unit["legacy_design_px_per_world_unit"], LEGACY_DESIGN_PX_PER_WORLD_UNIT)
        self.assertTrue(any("not orthographic" in w for w in warnings))

    def test_read_game_baseline_available(self):
        store = _FakeStore(
            {"03_prefabs/ui.ab": _ui_env(), "01_scenes/maincity.ab": _scene_env()}
        )
        baseline = read_game_baseline(store)
        self.assertTrue(baseline["available"])
        self.assertEqual(baseline["source"], "game_mainui_prefab")
        self.assertAlmostEqual(baseline["world_units_per_prefab_unit"], 0.1)
        self.assertAlmostEqual(baseline["design_px_per_world_unit"], 10.0)
        self.assertEqual(baseline["unit_scale"]["source"], "derived_from_scene_camera")
        self.assertEqual(baseline["scene_camera"]["name"], "Main Camera")
        self.assertEqual(baseline["world_canvas"]["name"], "Weather")
        self.assertEqual(baseline["canvas"]["render_mode"], 1)
        self.assertEqual(baseline["canvas_scaler"]["reference_resolution"], {"x": 1334.0, "y": 750.0})
        self.assertEqual(
            baseline["serialized_files"],
            ["BuildPlayer-MainCity.sharedAssets", "BuildPlayer-MainCity"],
        )

    def test_read_game_baseline_missing_sources_falls_back(self):
        warnings: list[str] = []
        store = _FakeStore({})
        baseline = read_game_baseline(store, warnings=warnings)
        self.assertFalse(baseline["available"])
        self.assertEqual(baseline["source"], "game_mainui_prefab_unavailable")
        self.assertIsNone(baseline["world_units_per_prefab_unit"])
        self.assertIsNone(baseline["design_px_per_world_unit"])
        self.assertEqual(baseline["unit_scale"]["source"], "legacy_default")
        self.assertIsNone(baseline["unit_scale"]["design_px_per_world_unit"])
        self.assertEqual(
            baseline["unit_scale"]["legacy_design_px_per_world_unit"],
            LEGACY_DESIGN_PX_PER_WORLD_UNIT,
        )
        self.assertTrue(any("cannot read 03_prefabs/ui.ab" in w for w in warnings))
        self.assertTrue(any("cannot read 01_scenes/maincity.ab" in w for w in warnings))
        # The legacy metadata entry point stays exactly backward compatible.
        meta = _game_framing_metadata(None, 1700, 750, [])
        self.assertFalse(meta["available"])
        self.assertEqual(meta["source"], "prefab_canvas_scaler_unavailable")
        self.assertEqual(meta["unit_scale"]["source"], "legacy_default")
        self.assertEqual(meta["unit_scale"]["design_px_per_world_unit"], 30.0)
        self.assertIsNone(meta["world_units_per_prefab_unit"])
        # baseline unavailable + skin-prefab scaler missing keeps old reason text
        meta2 = _game_framing_metadata(None, 1700, 750, [], baseline=baseline)
        self.assertFalse(meta2["available"])
        self.assertIn("no CanvasScaler", meta2["reason"])
        self.assertIn("game framing:", meta2["reason"])

    def test_read_game_baseline_cache_hit_and_invalidation(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            (root / "03_prefabs").mkdir(parents=True)
            (root / "01_scenes").mkdir(parents=True)
            (root / "03_prefabs" / "ui.ab").write_bytes(b"ui-bundle")
            (root / "01_scenes" / "maincity.ab").write_bytes(b"scene-bundle")
            cache = root / "cache" / "game_framing.json"
            envs = {"03_prefabs/ui.ab": _ui_env(), "01_scenes/maincity.ab": _scene_env()}
            store1 = _FakeStore(envs, root=root)
            first = read_game_baseline(store1, cache_path=cache)
            self.assertTrue(first["available"])
            self.assertTrue(cache.is_file())
            self.assertEqual(store1.calls, ["03_prefabs/ui.ab", "01_scenes/maincity.ab"])
            # Second store raises if it tries to open any bundle: cache must answer.
            store2 = _FakeStore({}, root=root)
            second = read_game_baseline(store2, cache_path=cache)
            self.assertEqual(second, first)
            self.assertNotIn("03_prefabs/ui.ab", store2.calls)
            self.assertIn("touch:03_prefabs/ui.ab", store2.calls)
            self.assertIn("touch:01_scenes/maincity.ab", store2.calls)
            # Changing a bundle fingerprint invalidates the cache.
            (root / "03_prefabs" / "ui.ab").write_bytes(b"ui-bundle-v2-changed")
            store3 = _FakeStore(envs, root=root)
            read_game_baseline(store3, cache_path=cache)
            self.assertIn("03_prefabs/ui.ab", store3.calls)

    def test_resolve_sources_precedence(self):
        profile = {"calibration": {"gameBaseline": {"ui_bundle": "p/ui.ab"}}}
        env = {"SOULTIDE_GAME_SCENE_BUNDLE": "e/scene.ab"}
        out = resolve_sources(
            profile=profile, env=env, overrides={"ui_bundle": "o/ui.ab", "scene_camera": "Cam"}
        )
        self.assertEqual(out["ui_bundle"], "o/ui.ab")
        self.assertEqual(out["scene_bundle"], "e/scene.ab")
        self.assertEqual(out["scene_camera"], "Cam")
        self.assertEqual(out["ui_prefab"], "assets/03_prefabs/ui/mainui.prefab")
        # WK_* alias is accepted too.
        alias = resolve_sources(env={"WK_GAME_WORLD_CANVAS": "FXCanvas"})
        self.assertEqual(alias["world_canvas"], "FXCanvas")


class GameFramingMetadataTest(unittest.TestCase):
    def test_baseline_populates_legacy_and_new_fields(self):
        warnings: list[str] = []
        baseline = _fake_baseline()
        meta = _game_framing_metadata(
            None, 1700, 750, warnings, baseline=baseline
        )
        # legacy fields remain present with their old meanings
        self.assertTrue(meta["available"])
        self.assertEqual(meta["source"], "game_mainui_prefab")
        self.assertEqual(meta["ui_scale_mode"], 1)
        self.assertEqual(meta["screen_match_mode"], 0)
        self.assertEqual(meta["match_width_or_height"], 1.0)
        self.assertEqual(meta["reference_resolution"], {"x": 1334.0, "y": 750.0})
        self.assertEqual(meta["reference_pixels_per_unit"], 100.0)
        self.assertEqual(meta["fit_aspect"], "height")
        self.assertTrue(meta["fit_aspect_exact"])
        self.assertFalse(meta["matches_design_canvas"])
        self.assertEqual(meta["design_canvas"], {"width": 1700, "height": 750})
        self.assertTrue(any("reference resolution" in w for w in warnings))
        # new fields
        self.assertEqual(meta["canvas"]["render_mode"], 1)
        self.assertEqual(meta["scene_camera"]["orthographic_size"], 37.5)
        self.assertEqual(meta["world_canvas"]["name"], "Weather")
        self.assertAlmostEqual(meta["world_units_per_prefab_unit"], 0.1)
        self.assertAlmostEqual(meta["worldUnitsPerPrefabUnit"], 0.1)
        self.assertAlmostEqual(meta["design_px_per_world_unit"], 10.0)
        self.assertAlmostEqual(meta["designPxPerWorldUnit"], 10.0)
        self.assertEqual(meta["unit_scale"]["source"], "derived_from_scene_camera")
        self.assertTrue(meta["unit_scale"]["self_check"]["consistent"])

    def test_effective_unit_scale_profile_override_and_legacy(self):
        baseline = _fake_baseline()
        warnings: list[str] = []
        meta = _game_framing_metadata(
            None,
            1700,
            750,
            warnings,
            baseline=baseline,
            unit_scale={
                "source": "profile_override",
                "baseline_source": "derived_from_scene_camera",
                "baseline_available": True,
                "design_px_per_world_unit": 30.0,
                "derived_design_px_per_world_unit": 10.0,
                "legacy_design_px_per_world_unit": 30.0,
                "profile_override": True,
                "profile_override_value": 30.0,
            },
        )
        self.assertEqual(meta["unit_scale"]["source"], "profile_override")
        self.assertEqual(meta["unit_scale"]["design_px_per_world_unit"], 30.0)
        self.assertAlmostEqual(meta["design_px_per_world_unit"], 10.0)

    def test_probe_particle_scale_resolution(self):
        raw = {"wsx": 0.95, "local_scale": [1.0, 1.0, 1.0]}
        self.assertEqual(resolve_local_scale(raw, {"scalingMode": 0}, 10.0), 0.95)
        self.assertAlmostEqual(resolve_local_scale(raw, {"scalingMode": 1}, 10.0), 10.0)
        self.assertAlmostEqual(resolve_local_scale(raw, {"scalingMode": 1}, 30.0), 30.0)
        raw145 = {"wsx": 1.45, "local_scale": [1.45, 1.0, 1.0]}
        self.assertAlmostEqual(resolve_local_scale(raw145, {"scalingMode": 1}, 10.0), 14.5)
        raw_big = {"wsx": 59.3, "local_scale": [59.3, 59.3, 1.0]}
        # legacy UI-px hint path is kept unchanged
        self.assertAlmostEqual(resolve_local_scale(raw_big, {"scalingMode": 1}, 10.0), 59.3)

    def test_build_scene_model_uses_derived_unit_and_records_provenance(self):
        raw = {
            "images": [],
            "spines": [],
            "particles": [
                {"node_name": "p1", "path": "Root/p1", "order": 1, "dfs": 1, "ui_x": 0.0, "ui_y": 0.0}
            ],
            "animations": [],
            "warnings": [],
        }
        profile = {
            "canvas": {"width": 1700, "height": 750, "fov": 29.990158, "cameraX": 0.0},
            "calibration": {},
            "template": {},
        }
        captured: dict = {}

        def fake_particle(_store, raw_pt, *_args, **kwargs):
            captured.clear()
            captured.update(kwargs)
            return {"model": {"type": "particle", "name": "p1"}, "meta": {}}

        with mock.patch(
            "tools.asset_pipeline.adapters.scene_model.build_particle_model",
            side_effect=fake_particle,
        ):
            scene = build_scene_model(
                None,  # type: ignore[arg-type]
                raw,
                {"skin_key": "T", "slug": "T", "runtime": "spine", "control_id": None},
                {},
                _Repo(),
                profile,
                base_dir=Path("."),
                game_framing_baseline=_fake_baseline(),
            )
        self.assertAlmostEqual(captured["ui_canvas_inverse_scale"], 10.0)
        self.assertEqual(scene["particles"][0]["meta"]["scale_source"], "derived_from_scene_camera")
        self.assertAlmostEqual(scene["particles"][0]["meta"]["design_px_per_world_unit"], 10.0)
        gf = scene["gameFraming"]
        self.assertTrue(gf["available"])
        self.assertEqual(gf["source"], "game_mainui_prefab")
        self.assertAlmostEqual(gf["world_units_per_prefab_unit"], 0.1)
        self.assertAlmostEqual(gf["design_px_per_world_unit"], 10.0)
        self.assertEqual(gf["unit_scale"]["source"], "derived_from_scene_camera")
        self.assertEqual(gf["unit_scale"]["design_px_per_world_unit"], 10.0)

    def test_build_scene_model_profile_override_pins_legacy_value(self):
        raw = {
            "images": [],
            "spines": [],
            "particles": [
                {"node_name": "p1", "path": "Root/p1", "order": 1, "dfs": 1, "ui_x": 0.0, "ui_y": 0.0}
            ],
            "animations": [],
            "warnings": [],
        }
        profile = {
            "canvas": {"width": 1700, "height": 750, "fov": 29.990158, "cameraX": 0.0},
            "calibration": {"uiCanvasInverseScale": 30.0},
            "template": {},
        }
        captured: dict = {}

        def fake_particle(_store, raw_pt, *_args, **kwargs):
            captured.clear()
            captured.update(kwargs)
            return {"model": {"type": "particle", "name": "p1"}, "meta": {}}

        with mock.patch(
            "tools.asset_pipeline.adapters.scene_model.build_particle_model",
            side_effect=fake_particle,
        ):
            scene = build_scene_model(
                None,  # type: ignore[arg-type]
                raw,
                {"skin_key": "T", "slug": "T", "runtime": "spine", "control_id": None},
                {},
                _Repo(),
                profile,
                base_dir=Path("."),
                game_framing_baseline=_fake_baseline(),
            )
        self.assertAlmostEqual(captured["ui_canvas_inverse_scale"], 30.0)
        self.assertEqual(scene["particles"][0]["meta"]["scale_source"], "profile_override")
        self.assertEqual(scene["gameFraming"]["unit_scale"]["source"], "profile_override")
        self.assertEqual(scene["gameFraming"]["unit_scale"]["design_px_per_world_unit"], 30.0)
        self.assertEqual(scene["gameFraming"]["unit_scale"]["derived_design_px_per_world_unit"], 10.0)
        self.assertTrue(any("profile override" in w for w in scene["warnings"]))

    def test_build_scene_model_without_baseline_keeps_legacy_30(self):
        raw = {
            "images": [],
            "spines": [],
            "particles": [
                {"node_name": "p1", "path": "Root/p1", "order": 1, "dfs": 1, "ui_x": 0.0, "ui_y": 0.0}
            ],
            "animations": [],
            "warnings": [],
        }
        profile = {
            "canvas": {"width": 1700, "height": 750, "fov": 29.990158, "cameraX": 0.0},
            "calibration": {},
            "template": {},
        }
        captured: dict = {}

        def fake_particle(_store, raw_pt, *_args, **kwargs):
            captured.clear()
            captured.update(kwargs)
            return {"model": {"type": "particle", "name": "p1"}, "meta": {}}

        with mock.patch(
            "tools.asset_pipeline.adapters.scene_model.build_particle_model",
            side_effect=fake_particle,
        ):
            scene = build_scene_model(
                None,  # type: ignore[arg-type]
                raw,
                {"skin_key": "T", "slug": "T", "runtime": "spine", "control_id": None},
                {},
                _Repo(),
                profile,
                base_dir=Path("."),
            )
        self.assertAlmostEqual(captured["ui_canvas_inverse_scale"], 30.0)
        self.assertEqual(scene["particles"][0]["meta"]["scale_source"], "legacy_default")
        gf = scene["gameFraming"]
        self.assertFalse(gf["available"])
        self.assertEqual(gf["source"], "prefab_canvas_scaler_unavailable")
        self.assertEqual(gf["unit_scale"]["source"], "legacy_default")
        self.assertEqual(gf["unit_scale"]["design_px_per_world_unit"], 30.0)
        self.assertIsNone(gf["world_units_per_prefab_unit"])


if __name__ == "__main__":
    unittest.main()
