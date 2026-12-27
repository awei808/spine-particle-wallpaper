"""Offline tests: pipeline-generated projects default to replace + game.

Synthetic fixtures only (no game assets): base template defaults, explicit
profile/template precedence, old cached ``scene.json`` re-projection, validator
acceptance of the new values, and golden comparison of the nested keys.
"""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from typing import Any

from tools.asset_pipeline.adapters.we_projector import (
    build_config_document,
    project_scene,
)
from tools.asset_pipeline.extracted import ASSETS_DIRNAME, SCHEMA
from tools.asset_pipeline.profiles import load_profile
from tools.asset_pipeline.validate.golden import compare_golden
from tools.asset_pipeline.validate.skeleton import validate_project


def _scene() -> dict[str, Any]:
    return {
        "schema": 1,
        "slug": "T_Spine",
        "canvas": {
            "width": 1700,
            "height": 750,
            "fov": 59.255924,
            "cameraX": 0.0,
            "fitAspect": "width",
        },
        "textures": [],
        "spines": [],
        "particles": [],
        "events": {"schema": 1, "events": []},
        "warnings": [],
        "unsupported": [],
        "cv_point": {"x": 0.0, "y": 0.0},
    }


def _extracted(root: Path) -> tuple[Path, dict[str, Any]]:
    assets = root / "extracted" / "T_Spine" / ASSETS_DIRNAME
    assets.mkdir(parents=True)
    manifest = {
        "schema": SCHEMA,
        "audio_resolved": False,
        "asset_warnings": [],
        "exported": {
            "textures": [],
            "spines": [],
            "particle_textures": [],
            "theme_assets": [],
            "audio": [],
            "skipped_audio": [],
            "pointer_trail_textures": [],
        },
    }
    return assets, manifest


def _write_validator_project(root: Path, cfg: dict[str, Any]) -> Path:
    assets = root / "assets"
    assets.mkdir(parents=True)
    (assets / "config.json").write_text(json.dumps(cfg), encoding="utf-8")
    (assets / "events.jsonc").write_text(
        json.dumps(
            {
                "schema": 1,
                "events": [{"id": "custom:a", "on": ["touch"], "text": "hi"}],
            }
        ),
        encoding="utf-8",
    )
    return root


PROFILES_DIR = Path(__file__).resolve().parents[1] / "profiles"


class SpineDefaultsTest(unittest.TestCase):
    def test_base_template_and_projector_default_to_replace_and_game(self):
        base_template = json.loads(
            (PROFILES_DIR / "base.config.template.json").read_text(encoding="utf-8")
        )
        self.assertEqual(base_template["spine"], {"trackModel": "replace"})
        self.assertNotIn("mixIn", base_template["spine"])
        self.assertNotIn("mixOut", base_template["spine"])
        self.assertEqual(base_template["subtitle"]["touchFeedbackMode"], "game")

        with tempfile.TemporaryDirectory() as td:
            typed_profile = load_profile(
                "T_Spine",
                profiles_dir=PROFILES_DIR,
                generated_profiles_dir=Path(td) / "generated",
                repo_root=Path(td),
            )
            self.assertEqual(typed_profile["_profile_source"], "generated_candidate")
            cfg, _ = build_config_document(_scene(), typed_profile, [])
            self.assertEqual(cfg["spine"], {"trackModel": "replace"})
            self.assertEqual(cfg["subtitle"]["touchFeedbackMode"], "game")

        # Library callers without a loaded template also get the defaults.
        cfg_bare, _ = build_config_document(
            _scene(), {"template": {"subtitle": {}}, "canvas": {}}, []
        )
        self.assertEqual(cfg_bare["spine"], {"trackModel": "replace"})
        self.assertEqual(cfg_bare["subtitle"]["touchFeedbackMode"], "game")

    def test_explicit_profile_or_template_values_are_never_overwritten(self):
        cases = (
            (
                {
                    "template": {"subtitle": {}},
                    "canvas": {},
                    "config": {
                        "spine": {"trackModel": "overlay"},
                        "subtitle": {"touchFeedbackMode": "legacy"},
                    },
                },
                "overlay",
                "legacy",
            ),
            (
                {
                    "template": {
                        "spine": {"trackModel": "single"},
                        "subtitle": {"touchFeedbackMode": "queue"},
                    },
                    "canvas": {},
                },
                "single",
                "queue",
            ),
            (
                {
                    "template": {
                        "spine": {"trackModel": "overlay"},
                        "subtitle": {"touchFeedbackMode": "legacy"},
                    },
                    "canvas": {},
                    "config": {
                        "spine": {"trackModel": "replace"},
                        "subtitle": {"touchFeedbackMode": "game"},
                    },
                },
                "replace",
                "game",
            ),
        )
        for profile, want_model, want_feedback in cases:
            with self.subTest(want_model=want_model, want_feedback=want_feedback):
                cfg, _ = build_config_document(_scene(), profile, [])
                self.assertEqual(cfg["spine"]["trackModel"], want_model)
                self.assertEqual(
                    cfg["subtitle"]["touchFeedbackMode"], want_feedback
                )

        # Actual base template + explicit override file opting back out.
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            override = root / "override.json"
            override.write_text(
                json.dumps(
                    {
                        "skin": "T_Spine",
                        "config": {
                            "spine": {"trackModel": "overlay"},
                            "subtitle": {"touchFeedbackMode": "legacy"},
                        },
                    }
                ),
                encoding="utf-8",
            )
            profile = load_profile(
                "T_Spine",
                profiles_dir=PROFILES_DIR,
                override_path=override,
                generated_profiles_dir=root / "generated",
                repo_root=root,
            )
            self.assertEqual(profile["_profile_source"], "explicit_override")
            cfg, _ = build_config_document(_scene(), profile, [])
            self.assertEqual(cfg["spine"]["trackModel"], "overlay")
            self.assertEqual(cfg["subtitle"]["touchFeedbackMode"], "legacy")

    def test_old_cached_scene_reprojection_gets_defaults_without_mix(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            assets, manifest = _extracted(root)
            profile = load_profile(
                "T_Spine",
                profiles_dir=PROFILES_DIR,
                generated_profiles_dir=root / "generated",
                repo_root=root,
            )
            out = root / "out"
            project_scene(
                _scene(),
                out,
                store=None,
                profile=profile,
                extracted_assets=assets,
                extracted_manifest=manifest,
                resolve_audio=False,
            )
            cfg = json.loads(
                (out / "assets" / "config.json").read_text(encoding="utf-8")
            )
            self.assertEqual(cfg["spine"], {"trackModel": "replace"})
            self.assertEqual(cfg["subtitle"]["touchFeedbackMode"], "game")

            # Explicit profile choice still wins for old cached scenes.
            out2 = root / "out_explicit"
            project_scene(
                _scene(),
                out2,
                store=None,
                profile={
                    "template": {
                        "spine": {"trackModel": "overlay"},
                        "subtitle": {"touchFeedbackMode": "legacy"},
                    },
                    "canvas": {},
                },
                extracted_assets=assets,
                extracted_manifest=manifest,
                resolve_audio=False,
            )
            cfg2 = json.loads(
                (out2 / "assets" / "config.json").read_text(encoding="utf-8")
            )
            self.assertEqual(cfg2["spine"]["trackModel"], "overlay")
            self.assertEqual(cfg2["subtitle"]["touchFeedbackMode"], "legacy")


class SpineDefaultsValidatorTest(unittest.TestCase):
    def test_validator_accepts_replace_and_game(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            cfg = {
                "width": 1700,
                "height": 750,
                "fov": 59.255924,
                "spine": {"trackModel": "replace"},
                "subtitle": {"enabled": False, "touchFeedbackMode": "game"},
                "touch": {"enabled": True, "zones": []},
                "meshes": [],
            }
            proj = _write_validator_project(root / "p", cfg)
            report = validate_project(proj)
            self.assertTrue(report["ok"], report["errors"])


class SpineDefaultsGoldenTest(unittest.TestCase):
    def _config(self, **extra: Any) -> dict[str, Any]:
        cfg: dict[str, Any] = {
            "width": 1700,
            "height": 750,
            "subtitle": {"enabled": False, "touchFeedbackMode": "game"},
            "spine": {"trackModel": "replace"},
            "meshes": [],
        }
        cfg.update(extra)
        return cfg

    def test_golden_compare_sees_nested_keys_when_both_present(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            gen = _write_validator_project(root / "gen", self._config())
            gold = _write_validator_project(
                root / "gold", self._config()
            )
            self.assertTrue(compare_golden(gen, gold / "assets")["summary"]["ok"])
            gold_cfg_path = gold / "assets" / "config.json"
            cfg = json.loads(gold_cfg_path.read_text(encoding="utf-8"))
            cfg["spine"]["trackModel"] = "overlay"
            cfg["subtitle"]["touchFeedbackMode"] = "legacy"
            gold_cfg_path.write_text(json.dumps(cfg), encoding="utf-8")
            report = compare_golden(gen, gold / "assets")
            self.assertFalse(report["summary"]["ok"])
            paths = [d["path"] for d in report["config"]["diffs"]]
            self.assertIn("spine.trackModel", paths)
            self.assertIn("subtitle.touchFeedbackMode", paths)

    def test_golden_compare_ignores_missing_keys_on_either_side(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            gen = _write_validator_project(root / "gen", self._config())
            gold = _write_validator_project(
                root / "gold",
                {
                    "width": 1700,
                    "height": 750,
                    "subtitle": {"enabled": False},
                    "meshes": [],
                },
            )
            report = compare_golden(gen, gold / "assets")
            self.assertTrue(report["summary"]["ok"], report["summary"])
            self.assertEqual(report["config"]["diffs"], [])


if __name__ == "__main__":
    unittest.main()
