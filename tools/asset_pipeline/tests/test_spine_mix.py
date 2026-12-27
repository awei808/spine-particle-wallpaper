"""Offline tests for Spine SkeletonDataAsset defaultMix -> config.spine mix.

Covers the three SDA parse boundaries (missing / invalid / non-empty per-pair
arrays), config writing, explicit config preservation + warnings, and the old
cached scene.json path (no ``spineMix`` metadata -> nothing written).
"""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from typing import Any
from unittest import mock

from tools.asset_pipeline.decode import spine_unit
from tools.asset_pipeline.decode.spine_unit import describe_sda, parse_sda_mix
from tools.asset_pipeline.adapters.scene_model import _build_spine_mix_metadata
from tools.asset_pipeline.adapters.we_projector import (
    apply_spine_mix,
    build_config_document,
    project_scene,
)


class _FakeType:
    def __init__(self, name: str):
        self.name = name


class _FakeObj:
    def __init__(self, name: str, type_name: str, tt: dict[str, Any], path_id: int):
        self._name = name
        self.type = _FakeType(type_name)
        self._tt = tt
        self.path_id = path_id

    def peek_name(self) -> str:
        return self._name

    def read_typetree(self) -> dict[str, Any]:
        return self._tt


class _FakeEnv:
    def __init__(self, objects: dict[int, _FakeObj], container: dict[str, int]):
        self.objects = objects
        self.container = container

    def obj(self, pid: int):
        return self.objects.get(int(pid))


class _FakeStore:
    def __init__(self, env: _FakeEnv):
        self.env = env

    def get(self, _rel):
        return self.env


def _sda_env(
    *,
    default_mix: Any = 0.20000000298023224,
    from_anims: list[Any] | None = None,
    to_anims: list[Any] | None = None,
    durations: list[Any] | None = None,
    include_default_mix: bool = True,
) -> tuple[_FakeStore, int]:
    sda_tt: dict[str, Any] = {
        "m_Name": "SoulDress_Test_SkeletonData",
        "scale": 0.01,
        "skeletonJSON": {"m_FileID": 0, "m_PathID": 20},
        "fromAnimation": list(from_anims or []),
        "toAnimation": list(to_anims or []),
        "duration": list(durations or []),
    }
    if include_default_mix:
        sda_tt["defaultMix"] = default_mix
    objs = {
        10: _FakeObj("SoulDress_Test_SkeletonData", "MonoBehaviour", sda_tt, 10),
        20: _FakeObj(
            "SoulDress_Test.skel",
            "TextAsset",
            {"m_Name": "SoulDress_Test.skel"},
            20,
        ),
        21: _FakeObj(
            "SoulDress_Test.atlas",
            "TextAsset",
            {"m_Name": "SoulDress_Test.atlas"},
            21,
        ),
        22: _FakeObj("SoulDress_Test", "Texture2D", {"m_Name": "SoulDress_Test"}, 22),
    }
    container = {
        "assets/23_spine/dressspine/batch1/souldress_test/souldress_test_skeletondata.asset": 10,
        "assets/23_spine/dressspine/batch1/souldress_test/souldress_test.skel": 20,
        "assets/23_spine/dressspine/batch1/souldress_test/souldress_test.atlas.txt": 21,
        "assets/23_spine/dressspine/batch1/souldress_test/souldress_test.png": 22,
    }
    return _FakeStore(_FakeEnv(objs, container)), 10


class SdaMixParseTest(unittest.TestCase):
    def test_valid_default_mix_and_empty_pairs(self):
        parsed = parse_sda_mix(
            {"defaultMix": 0.20000000298023224, "fromAnimation": [], "toAnimation": [], "duration": []}
        )
        self.assertEqual(parsed["default_mix"], 0.20000000298023224)
        self.assertTrue(parsed["default_mix_valid"])
        self.assertEqual(parsed["default_mix_status"], "ok")
        self.assertNotIn("mix_pairs", parsed)

    def test_missing_default_mix(self):
        parsed = parse_sda_mix({})
        self.assertIsNone(parsed["default_mix"])
        self.assertFalse(parsed["default_mix_valid"])
        self.assertEqual(parsed["default_mix_status"], "missing")
        self.assertNotIn("mix_pairs", parsed)
        self.assertNotIn("default_mix_raw", parsed)

    def test_invalid_default_mix_kinds(self):
        for raw, status in (
            ("abc", "not_a_number"),
            (True, "not_a_number"),
            (None, "missing"),
            (float("nan"), "not_finite"),
            (float("inf"), "not_finite"),
        ):
            parsed = parse_sda_mix({"defaultMix": raw})
            self.assertIsNone(parsed["default_mix"], raw)
            self.assertFalse(parsed["default_mix_valid"], raw)
            self.assertEqual(parsed["default_mix_status"], status, raw)
        negative = parse_sda_mix({"defaultMix": -0.5})
        self.assertEqual(negative["default_mix"], -0.5)
        self.assertFalse(negative["default_mix_valid"])
        self.assertEqual(negative["default_mix_status"], "negative")
        self.assertEqual(parse_sda_mix({"defaultMix": "abc"})["default_mix_raw"], "abc")
        self.assertEqual(parse_sda_mix({"defaultMix": float("nan")})["default_mix_raw"], "nan")

    def test_non_empty_pair_arrays_recorded_as_metadata(self):
        parsed = parse_sda_mix(
            {
                "defaultMix": 0.2,
                "fromAnimation": ["idle", "greet"],
                "toAnimation": ["touch1", "chat"],
                "duration": [0.35, 0.5],
            }
        )
        self.assertEqual(parsed["default_mix"], 0.2)
        self.assertEqual(
            parsed["mix_pairs"],
            [
                {"fromAnimation": "idle", "toAnimation": "touch1", "duration": 0.35},
                {"fromAnimation": "greet", "toAnimation": "chat", "duration": 0.5},
            ],
        )

    def test_describe_sda_exposes_mix_and_container_path(self):
        store, sda_pid = _sda_env()
        env = store.env
        with mock.patch.object(
            spine_unit, "resolve_pptr", return_value=(env.obj(20), "23_spine/dressspine/_batch1.ab", env)
        ):
            info = describe_sda(store, "23_spine/dressspine/_batch1.ab", sda_pid, [])
        self.assertEqual(info["default_mix"], 0.20000000298023224)
        self.assertTrue(info["default_mix_valid"])
        self.assertEqual(info["default_mix_status"], "ok")
        self.assertNotIn("mix_pairs", info)
        self.assertEqual(
            info["sda"]["container_path"],
            "assets/23_spine/dressspine/batch1/souldress_test/souldress_test_skeletondata.asset",
        )
        self.assertEqual(info["skeleton"]["name"], "SoulDress_Test.skel")
        self.assertEqual(info["atlas"]["name"], "SoulDress_Test.atlas")

    def test_describe_sda_missing_and_pairs(self):
        for include, expected_status in ((False, "missing"), (True, "ok")):
            store, sda_pid = _sda_env(
                include_default_mix=include,
                from_anims=["idle"] if include else [],
                to_anims=["touch1"] if include else [],
                durations=[0.4] if include else [],
            )
            env = store.env
            with mock.patch.object(
                spine_unit,
                "resolve_pptr",
                return_value=(env.obj(20), "23_spine/dressspine/_batch1.ab", env),
            ):
                info = describe_sda(store, "23_spine/dressspine/_batch1.ab", sda_pid, [])
            self.assertEqual(info["default_mix_status"], expected_status)
            if include:
                self.assertEqual(info["mix_pairs"][0]["fromAnimation"], "idle")
            else:
                self.assertNotIn("mix_pairs", info)


def _unit_info(default_mix=0.2, *, valid=True, status="ok", pairs=None, sda_cpath="x.asset"):
    info: dict[str, Any] = {
        "sda": {
            "bundle": "23_spine/dressspine/_batch7.ab",
            "pid": 99,
            "name": "SoulDress_Test_SkeletonData",
            "container_path": sda_cpath,
        },
        "scale": 0.01,
        "default_mix": default_mix,
        "default_mix_valid": valid,
        "default_mix_status": status,
    }
    if pairs:
        info["mix_pairs"] = pairs
    return info


class SpineMixMetadataTest(unittest.TestCase):
    def test_uses_main_spine_and_omits_empty_pairs(self):
        spines = [
            {
                "skeletonFileName": "bg.skel",
                "is_main": False,
                "node_name": "BG",
                "path": "Root/BG",
                "unit_info": _unit_info(0.5),
            },
            {
                "skeletonFileName": "main.skel",
                "is_main": True,
                "node_name": "Person",
                "path": "Root/Person",
                "unit_info": _unit_info(0.2),
            },
        ]
        meta = _build_spine_mix_metadata(spines)
        self.assertTrue(meta["available"])
        self.assertEqual(meta["defaultMix"], 0.2)
        self.assertEqual(meta["defaultMixStatus"], "ok")
        self.assertEqual(meta["source"]["skeleton"], "main.skel")
        self.assertEqual(meta["source"]["nodeName"], "Person")
        self.assertEqual(meta["source"]["sdaName"], "SoulDress_Test_SkeletonData")
        self.assertEqual(meta["source"]["sdaBundle"], "23_spine/dressspine/_batch7.ab")
        self.assertEqual(meta["source"]["sdaPid"], 99)
        self.assertEqual(meta["source"]["sdaContainerPath"], "x.asset")
        self.assertNotIn("mixPairs", meta)

        with_pairs = _build_spine_mix_metadata(
            [
                {
                    "skeletonFileName": "main.skel",
                    "is_main": True,
                    "unit_info": _unit_info(
                        pairs=[{"fromAnimation": "idle", "toAnimation": "touch1", "duration": 0.4}]
                    ),
                }
            ]
        )
        self.assertEqual(with_pairs["mixPairs"][0]["duration"], 0.4)

    def test_old_unit_info_without_mix_fields_returns_none(self):
        spines = [
            {
                "skeletonFileName": "main.skel",
                "is_main": True,
                "unit_info": {"sda": {"bundle": "b.ab", "pid": 1, "name": "x"}, "scale": 0.01},
            }
        ]
        self.assertIsNone(_build_spine_mix_metadata(spines))

    def test_missing_or_invalid_default_mix_metadata(self):
        missing = _build_spine_mix_metadata(
            [
                {
                    "skeletonFileName": "main.skel",
                    "is_main": True,
                    "unit_info": _unit_info(None, valid=False, status="missing"),
                }
            ]
        )
        self.assertFalse(missing["available"])
        self.assertIsNone(missing["defaultMix"])
        self.assertEqual(missing["defaultMixStatus"], "missing")
        negative = _build_spine_mix_metadata(
            [
                {
                    "skeletonFileName": "main.skel",
                    "is_main": True,
                    "unit_info": _unit_info(-0.5, valid=False, status="negative"),
                }
            ]
        )
        self.assertFalse(negative["available"])
        self.assertEqual(negative["defaultMix"], -0.5)
        self.assertEqual(negative["defaultMixStatus"], "negative")


def _scene(spine_mix: Any = None) -> dict[str, Any]:
    scene: dict[str, Any] = {
        "schema": 1,
        "slug": "T_S1",
        "canvas": {"width": 1700, "height": 750, "fov": 59.255924, "cameraX": 0.0, "fitAspect": "width"},
        "textures": [],
        "spines": [],
        "particles": [],
        "events": {"schema": 1, "events": []},
        "warnings": [],
        "unsupported": [],
        "gameFraming": {"available": False, "source": "prefab_canvas_scaler_unavailable"},
    }
    if spine_mix is not None:
        scene["spineMix"] = spine_mix
    return scene


def _mix_meta(
    default_mix=0.20000000298023224,
    *,
    available=True,
    status="ok",
    pairs=None,
    raw=None,
) -> dict[str, Any]:
    meta: dict[str, Any] = {
        "available": available,
        "defaultMix": default_mix,
        "defaultMixStatus": status,
        "source": {
            "skeleton": "main.skel",
            "nodeName": "Person",
            "nodePath": "Root/Person",
            "sdaName": "SoulDress_Test_SkeletonData",
            "sdaBundle": "23_spine/dressspine/_batch7.ab",
            "sdaPid": 99,
            "sdaContainerPath": "x.asset",
        },
    }
    if raw is not None:
        meta["defaultMixRaw"] = raw
    if pairs:
        meta["mixPairs"] = pairs
    return meta


class SpineMixConfigTest(unittest.TestCase):
    def test_writes_mix_in_and_mix_out_and_mix_writer_never_writes_track_model(self):
        warnings: list[str] = []
        cfg, _ = build_config_document(
            _scene(_mix_meta(0.20000000298023224)),
            {"template": {}, "canvas": {}},
            warnings,
        )
        # build_config_document defaults spine.trackModel to "replace" (game baseline),
        # while apply_spine_mix itself still writes only mixIn/mixOut.
        self.assertEqual(
            cfg["spine"],
            {"trackModel": "replace", "mixIn": 0.2, "mixOut": 0.2},
        )
        self.assertEqual(warnings, [])
        direct: dict[str, Any] = {}
        report = apply_spine_mix(_scene(_mix_meta(0.20000000298023224)), direct, [])
        self.assertEqual(direct, {"spine": {"mixIn": 0.2, "mixOut": 0.2}})
        self.assertNotIn("trackModel", direct["spine"])
        self.assertEqual(report["config"]["written"], {"mixIn": 0.2, "mixOut": 0.2})

    def test_writes_rounded_config_value_while_provenance_keeps_raw(self):
        warnings: list[str] = []
        out: dict[str, Any] = {}
        cfg, _ = build_config_document(
            _scene(_mix_meta(0.20000000298023224)),
            {"template": {}, "canvas": {}},
            warnings,
            spine_mix_out=out,
        )
        self.assertEqual(
            cfg["spine"], {"trackModel": "replace", "mixIn": 0.2, "mixOut": 0.2}
        )
        # provenance keeps the faithful float32 original
        self.assertEqual(out["defaultMix"], 0.20000000298023224)
        self.assertEqual(out["config"]["written"], {"mixIn": 0.2, "mixOut": 0.2})

    def test_keeps_existing_track_model_and_fills_missing_mix(self):
        cfg_in = {"spine": {"trackModel": "replace", "mixOut": 0.7}}
        warnings: list[str] = []
        cfg, _ = build_config_document(
            _scene(_mix_meta(0.2)),
            {"template": {}, "canvas": {}, "config": cfg_in},
            warnings,
        )
        self.assertEqual(cfg["spine"]["trackModel"], "replace")
        self.assertEqual(cfg["spine"]["mixOut"], 0.7)
        self.assertEqual(cfg["spine"]["mixIn"], 0.2)
        self.assertTrue(any("mixOut" in w and "explicitly set" in w for w in warnings))
        self.assertFalse(any("mixIn" in w and "explicitly set" in w for w in warnings))

    def test_explicit_mix_in_and_out_not_overwritten_with_warnings(self):
        warnings: list[str] = []
        out: dict[str, Any] = {}
        cfg, _ = build_config_document(
            _scene(_mix_meta(0.2)),
            {
                "template": {},
                "canvas": {},
                "config": {"spine": {"mixIn": 0.5, "mixOut": 0.7}},
            },
            warnings,
            spine_mix_out=out,
        )
        self.assertEqual(
            cfg["spine"],
            {"trackModel": "replace", "mixIn": 0.5, "mixOut": 0.7},
        )
        self.assertEqual(len([w for w in warnings if "explicitly set" in w]), 2)
        self.assertEqual(out["config"]["written"], {})
        self.assertEqual(out["config"]["keptExplicit"], {"mixIn": 0.5, "mixOut": 0.7})
        self.assertEqual(out["defaultMix"], 0.2)
        self.assertEqual(out["source"]["sdaBundle"], "23_spine/dressspine/_batch7.ab")

    def test_template_explicit_value_also_kept(self):
        warnings: list[str] = []
        cfg, _ = build_config_document(
            _scene(_mix_meta(0.2)),
            {"template": {"spine": {"mixIn": 0.1}}, "canvas": {}},
            warnings,
        )
        self.assertEqual(cfg["spine"]["mixIn"], 0.1)
        self.assertEqual(cfg["spine"]["mixOut"], 0.2)
        self.assertTrue(any("mixIn" in w for w in warnings))

    def test_invalid_or_missing_default_mix_writes_nothing(self):
        for meta in (
            _mix_meta(None, available=False, status="missing"),
            _mix_meta("abc", available=False, status="not_a_number", raw="abc"),
            _mix_meta(-0.5, available=False, status="negative"),
            _mix_meta(float("nan"), available=False, status="not_finite", raw="nan"),
        ):
            warnings: list[str] = []
            out: dict[str, Any] = {}
            cfg, _ = build_config_document(
                _scene(meta),
                {"template": {}, "canvas": {}},
                warnings,
                spine_mix_out=out,
            )
            # No mix is written when defaultMix is invalid/missing; only the
            # build_config_document default trackModel remains.
            self.assertEqual(cfg["spine"], {"trackModel": "replace"})
            self.assertTrue(any("defaultMix" in w and "not written" in w for w in warnings))
            self.assertFalse(out["available"])
            self.assertIn("skipped", out["config"])

    def test_old_scene_without_spine_mix_writes_nothing_and_no_warning(self):
        warnings: list[str] = []
        out: dict[str, Any] = {}
        cfg, _ = build_config_document(
            _scene(None),
            {"template": {}, "canvas": {}},
            warnings,
            spine_mix_out=out,
        )
        self.assertEqual(cfg["spine"], {"trackModel": "replace"})
        self.assertEqual(warnings, [])
        self.assertEqual(out, {})

    def test_old_scene_keeps_existing_profile_spine_config(self):
        warnings: list[str] = []
        cfg, _ = build_config_document(
            _scene(None),
            {"template": {}, "canvas": {}, "config": {"spine": {"mixIn": 0.4}}},
            warnings,
        )
        self.assertEqual(cfg["spine"], {"trackModel": "replace", "mixIn": 0.4})
        self.assertEqual(warnings, [])

    def test_project_scene_manifest_records_spine_mix_provenance(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            extracted = root / "extracted" / "assets"
            extracted.mkdir(parents=True)
            manifest = {
                "audio_resolved": False,
                "exported": {
                    "textures": [],
                    "spines": [],
                    "particle_textures": [],
                    "theme_assets": [],
                    "audio": [],
                    "skipped_audio": [],
                },
                "asset_warnings": [],
            }
            scene = _scene(_mix_meta(0.20000000298023224, pairs=[
                {"fromAnimation": "idle", "toAnimation": "touch1", "duration": 0.4}
            ]))
            out = root / "out"
            result = project_scene(
                scene,
                out,
                store=None,
                profile={"template": {}, "canvas": {}},
                extracted_assets=extracted,
                extracted_manifest=manifest,
                resolve_audio=False,
            )
            cfg = json.loads((out / "assets" / "config.json").read_text(encoding="utf-8"))
            self.assertEqual(
                cfg["spine"],
                {"trackModel": "replace", "mixIn": 0.2, "mixOut": 0.2},
            )
            self.assertEqual(result["spineMix"]["source"]["sdaBundle"], "23_spine/dressspine/_batch7.ab")
            self.assertEqual(result["spineMix"]["defaultMix"], 0.20000000298023224)
            saved = json.loads((out / "project_manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(saved["spineMix"]["defaultMixStatus"], "ok")
            self.assertEqual(
                saved["spineMix"]["source"]["sdaContainerPath"], "x.asset"
            )
            self.assertEqual(saved["spineMix"]["mixPairs"][0]["fromAnimation"], "idle")
            self.assertEqual(saved["spineMix"]["config"]["written"]["mixIn"], 0.2)


if __name__ == "__main__":
    unittest.main()
