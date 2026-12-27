"""Regression tests for the 2026-12-26 non-general compatibility audit fixes.

Covers the batch-pipeline items that used to branch on profile source, screen
bounds, path keywords or single-skin hardcoding:
  * H1 respectColorModuleEnabled defaults to Unity semantics for every profile
  * H2 neutral framework defaults (no S9 fov/z calibration in DEFAULT_PROFILE)
  * H4 rotateSelf is explicit profile data, not inferred from alignment==2
  * H7 actionEffectMountSkip replaces the outOfFrameOnly bounds heuristic
  * H8 zLayout defaults to draw_schedule unless mode:"legacy" is explicit
  * H9 Asuna_S6 meshExtendU lives in a manual profile, not the candidate generator
  * M5 uvDriftFromMaterial is independent of the particle schema
  * M6 main spine = skeleton owning the action animations
  * M8 limit layers come from metadata/profile rules, not a path substring
"""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from spine_particle_decoder.particle import resolve_local_scale
from tools.asset_pipeline.adapters.scene_model import (
    _select_main_spine,
    build_scene_model,
)
from tools.asset_pipeline.adapters.we_projector import build_config_document
from tools.asset_pipeline.profiles import DEFAULT_PROFILE, load_profile
from tools.asset_pipeline.tests.test_p1_decode import _Repo


def _img(seq, name, order, dfs, *, path=None, node=None):
    return {
        "node_name": node or f"Image_{seq}",
        "path": path or f"Root/Layer/Image_{seq}",
        "order": order,
        "dfs": dfs,
        "image_seq": seq,
        "active": True,
        "ui_x": 0.0,
        "ui_y": 0.0,
        "ui_w": 100.0,
        "ui_h": 50.0,
        "color": [1, 1, 1, 1],
        "zdeg": 0.0,
        "image_type": 0,
        "border": [0, 0, 0, 0],
        "sprite": {"name": name, "bundle": "b.ab", "pid": 1},
    }


def _selected():
    return {"slug": "T", "skin_key": "T", "runtime": "spine", "control_id": None}


class ZLayoutModeTest(unittest.TestCase):
    def test_zlayout_without_mode_uses_draw_schedule(self):
        raw = {
            "images": [
                _img(1, "A", 2, 1),
                _img(2, "B", 1, 2),
            ],
            "spines": [],
            "particles": [],
            "animations": [],
            "warnings": [],
        }
        profile = {
            "canvas": {"width": 1700, "height": 750, "fov": 75.0, "cameraX": 0.0},
            "calibration": {"zLayout": {"spine": {}}},
            "template": {},
        }
        scene = build_scene_model(
            None, raw, _selected(), {}, _Repo(), profile, base_dir=Path(".")
        )
        by = {t["sprite_name"]: t for t in scene["textures"]}
        # draw_schedule sorts by (order, dfs): B(1,2) -> -1000, A(2,1) -> -990.
        # The old implicit legacy fallback would have used image_seq (A first).
        self.assertEqual(by["B"]["position"]["z"], -1000.0)
        self.assertEqual(by["A"]["position"]["z"], -990.0)


class MainSpineSelectionTest(unittest.TestCase):
    def test_action_animation_owner_wins_over_path_keywords(self):
        entries = [
            {
                "skeleton_name": "SoulDress_X_Bg.skel",
                "raw": {"node_name": "SoulDress_X_Person", "path": "Point_Root/SoulSpineCell/SpineRoot/SoulDress_X/SoulDress_X_Person", "from_entity": True},
            },
            {
                "skeleton_name": "SoulDress_X.skel",
                "raw": {"node_name": "SoulDress_X_Cloud", "path": "Point_Root/SoulSpineCell/SpineRoot/SoulDress_X/SoulDress_X_Cloud", "from_entity": True},
            },
        ]
        skel = {"SoulDress_X_Bg.skel": b"bg", "SoulDress_X.skel": b"main"}
        warnings: list[str] = []
        with mock.patch(
            "tools.asset_pipeline.adapters.scene_model.animation_exists",
            side_effect=lambda raw, name: raw == b"main" and name in ("greet", "touch1"),
        ):
            _select_main_spine(entries, skel, ["greet", "touch1"], "", warnings)
        self.assertFalse(entries[0]["is_main"])
        self.assertTrue(entries[1]["is_main"])
        self.assertEqual(warnings, [])

    def test_explicit_hint_wins_and_fallback_uses_entity_hierarchy(self):
        entries = [
            {
                "skeleton_name": "a.skel",
                "raw": {"node_name": "SoulDress_X_Bg", "path": "X_Background/Layer/a", "from_entity": False},
            },
            {
                "skeleton_name": "b.skel",
                "raw": {"node_name": "SoulDress_X_Person", "path": "Point_Root/SoulSpineCell/SpineRoot/SoulDress_X/SoulDress_X_Person", "from_entity": True},
            },
        ]
        warnings: list[str] = []
        _select_main_spine(entries, {}, [], "a.skel", warnings)
        self.assertTrue(entries[0]["is_main"])
        self.assertFalse(entries[1]["is_main"])
        _select_main_spine(entries, {}, [], "", warnings)
        self.assertFalse(entries[0]["is_main"])
        self.assertTrue(entries[1]["is_main"])


class LimitLayerRuleTest(unittest.TestCase):
    def _build(self, calibration):
        raw = {
            "images": [
                _img(1, "Bg", 1, 1),
                _img(2, "Lim", 2, 2, path="Root/Limit/Image_8", node="Image_8"),
            ],
            "spines": [],
            "particles": [],
            "animations": [],
            "warnings": [],
        }
        profile = {
            "canvas": {"width": 1700, "height": 750, "fov": 75.0, "cameraX": 0.0},
            "calibration": calibration,
            "template": {},
        }
        scene = build_scene_model(
            None, raw, _selected(), {}, _Repo(), profile, base_dir=Path(".")
        )
        return {t["sprite_name"] for t in scene["textures"]}

    def test_limit_layer_paths_profile_rule(self):
        self.assertEqual(self._build({}), {"Bg", "Lim"})
        self.assertEqual(self._build({"limitLayerPaths": ["/limit/"]}), {"Bg"})
        self.assertEqual(self._build({"limitLayerNodes": ["Image_8"]}), {"Bg"})


class RotateSelfExplicitTest(unittest.TestCase):
    def _build(self, calibration):
        raw = {
            "images": [],
            "spines": [],
            "particles": [
                {"node_name": "p", "path": "Root/FX/p", "order": 1, "dfs": 1}
            ],
            "animations": [{"path": "Root", "node_name": "Anim"}],
            "warnings": [],
        }
        profile = {
            "canvas": {"width": 1700, "height": 750, "fov": 75.0, "cameraX": 0.0},
            "calibration": calibration,
            "template": {},
        }
        fake = {
            "model": {"type": "particle", "name": "p", "renderer": {"alignment": 2}},
            "meta": {},
        }
        with mock.patch(
            "tools.asset_pipeline.adapters.scene_model.animation_rotation_map",
            return_value={"": 30.0},
        ), mock.patch(
            "tools.asset_pipeline.adapters.scene_model.build_particle_model",
            return_value=fake,
        ):
            scene = build_scene_model(
                None, raw, _selected(), {}, _Repo(), profile, base_dir=Path(".")
            )
        return scene["particles"][0]["model"].get("groupRotation") or {}

    def test_alignment_does_not_imply_rotate_self(self):
        gr = self._build({})
        self.assertAlmostEqual(gr.get("degPerSec"), 30.0)
        self.assertNotIn("rotateSelf", gr)

    def test_rotate_self_particles_profile_list(self):
        gr = self._build({"rotateSelfParticles": ["p"]})
        self.assertIs(gr.get("rotateSelf"), True)


class ParticleFlagDefaultsTest(unittest.TestCase):
    def _capture(self, profile):
        raw = {
            "images": [],
            "spines": [],
            "particles": [
                {"node_name": "p", "path": "Root/p", "order": 1, "dfs": 1}
            ],
            "animations": [],
            "warnings": [],
        }
        seen: dict[str, object] = {}

        def fake_build(_store, _raw, *_args, **kwargs):
            seen.update(kwargs)
            return None

        with mock.patch(
            "tools.asset_pipeline.adapters.scene_model.build_particle_model",
            side_effect=fake_build,
        ):
            build_scene_model(
                None, raw, _selected(), {}, _Repo(), profile, base_dir=Path(".")
            )
        return seen

    def test_unity_color_semantics_and_uv_drift_are_schema_independent(self):
        base = {
            "canvas": {"width": 1700, "height": 750, "fov": 75.0, "cameraX": 0.0},
            "particleSchema": "extended",
            "calibration": {},
            "template": {},
        }
        seen = self._capture(base)
        self.assertIs(seen["respect_color_module_enabled"], True)
        self.assertIs(seen["uv_drift_from_material"], True)
        seen_legacy = self._capture(dict(base, particleSchema="legacy"))
        self.assertIs(seen_legacy["uv_drift_from_material"], True)
        seen_off = self._capture(
            dict(base, respectColorModuleEnabled=False, uvDriftFromMaterial=False)
        )
        self.assertIs(seen_off["respect_color_module_enabled"], False)
        self.assertIs(seen_off["uv_drift_from_material"], False)


class LocalScaleHintTest(unittest.TestCase):
    def test_hint_is_warning_only_not_a_unit_switch(self):
        raw = {"local_scale": [8.0, 8.0, 1.0]}
        # Local is always world units: own * design_px_per_world_unit, regardless
        # of the own scale magnitude / hint threshold.
        self.assertAlmostEqual(resolve_local_scale(raw, {"scalingMode": 1}, 37.5), 300.0)
        self.assertAlmostEqual(resolve_local_scale(raw, {"scalingMode": 1}, 37.5, 10.0), 300.0)
        self.assertAlmostEqual(resolve_local_scale(raw, {"scalingMode": 1}, 30.0), 240.0)
        self.assertAlmostEqual(
            resolve_local_scale(raw, {"scalingMode": 1}, 30.0, 10.0), 240.0
        )


class AnchorConversionTest(unittest.TestCase):
    def _scene(self, cv_point):
        return {
            "canvas": {"width": 1700, "height": 750, "fov": 75.0, "cameraX": 0.0},
            "textures": [],
            "spines": [],
            "particles": [],
            "events": {"schema": 1, "events": []},
            "cv_point": cv_point,
        }

    def test_partial_anchor_is_filled_from_cv_point(self):
        scene = self._scene({"x": 100.0, "y": 50.0})
        profile = {
            "template": {},
            "canvas": {},
            "config": {
                "subtitle": {
                    "position": "game",
                    "charAnchor": {"u": 0.4, "v": 0.3},
                }
            },
        }
        warnings: list[str] = []
        cfg, _ = build_config_document(scene, profile, warnings)
        self.assertEqual(cfg["subtitle"]["charAnchor"], {"u": 0.4, "v": 0.3})
        self.assertEqual(cfg["subtitle"]["gameOffset"], {"x": 0, "y": 0})
        self.assertFalse(any("degrading" in w for w in warnings))

    def test_missing_anchor_and_cv_point_degrades_to_bottom(self):
        scene = self._scene(None)
        profile = {
            "template": {},
            "canvas": {},
            "config": {"subtitle": {"position": "game"}},
        }
        warnings: list[str] = []
        cfg, _ = build_config_document(scene, profile, warnings)
        self.assertEqual(cfg["subtitle"]["position"], "bottom")
        self.assertTrue(any("degrading to position='bottom'" in w for w in warnings))


class NeutralDefaultsTest(unittest.TestCase):
    def test_default_profile_is_not_s9_calibration(self):
        self.assertEqual(DEFAULT_PROFILE["canvas"]["fov"], 75.0)
        self.assertNotEqual(DEFAULT_PROFILE["calibration"]["zBase"], -1520.0)
        self.assertNotEqual(DEFAULT_PROFILE["calibration"]["mainSpineZ"], -1000.0)
        self.assertNotEqual(DEFAULT_PROFILE["calibration"]["bgSpineZ"], -1455.0)

    def test_old_adaptive_candidate_is_migrated_to_neutral_defaults(self):
        from tools.asset_pipeline.profiles import _legacy_adaptive_candidate_document

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            profiles = root / "profiles"
            (profiles / "overrides").mkdir(parents=True)
            (profiles / "base.config.template.json").write_text("{}", encoding="utf-8")
            gen = root / "generated-profiles"
            cand = gen / "overrides" / "T_S1.json"
            cand.parent.mkdir(parents=True)
            old = _legacy_adaptive_candidate_document("T_S1")
            cand.write_text(
                json.dumps(old, ensure_ascii=False, indent=2, sort_keys=True) + chr(10),
                encoding="utf-8",
            )
            prof = load_profile(
                "T_S1",
                profiles_dir=profiles,
                generated_profiles_dir=gen,
                repo_root=root,
            )
            self.assertIs(prof["canvas"]["fitAdaptive"], True)
            self.assertEqual(prof["canvas"]["fov"], 75.0)
            raw = json.loads(cand.read_text(encoding="utf-8"))
            self.assertIs(raw["canvas"]["fitAdaptive"], True)
            self.assertNotIn("fov", raw["canvas"])

    def test_asuna_s6_override_is_manual_profile_data(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            profiles = root / "profiles"
            (profiles / "overrides").mkdir(parents=True)
            (profiles / "base.config.template.json").write_text("{}", encoding="utf-8")
            # copy the real manual override into the fixture
            src = Path(__file__).resolve().parents[1] / "profiles" / "overrides" / "Asuna_S6.json"
            (profiles / "overrides" / "Asuna_S6.json").write_text(
                src.read_text(encoding="utf-8"), encoding="utf-8"
            )
            prof = load_profile(
                "Asuna_S6",
                profiles_dir=profiles,
                generated_profiles_dir=root / "gen",
                repo_root=root,
            )
            self.assertEqual(prof["_profile_source"], "manual_profile")
            po = prof["calibration"]["particleOverrides"]
            self.assertEqual(po["particle2_2"]["meshExtendU"], 0.5)


if __name__ == "__main__":
    unittest.main()
