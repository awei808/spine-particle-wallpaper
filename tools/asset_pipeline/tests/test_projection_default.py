"""Offline tests: pipeline-generated projects default to orthographic projection.

Synthetic fixtures only (no game assets): generated config defaults, explicit
profile/template ``config.projection`` precedence, old cached ``scene.json``
re-projection, validator acceptance/rejection, and projection-independent
thumbnail geometry/payload.
"""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from typing import Any

from tools.asset_pipeline.adapters.we_projector import build_config_document, project_scene
from tools.asset_pipeline.extracted import ASSETS_DIRNAME, SCHEMA
from tools.asset_pipeline.frame_geometry import frame_bounds, frame_bounds_rect
from tools.asset_pipeline.frame_thumb import _local_storage_payload, write_frame_thumbnail_config
from tools.asset_pipeline.profiles import load_profile
from tools.asset_pipeline.validate.golden import compare_golden
from tools.asset_pipeline.validate.skeleton import validate_project


def _scene(canvas_extra: dict[str, Any] | None = None) -> dict[str, Any]:
    canvas: dict[str, Any] = {
        "width": 1700,
        "height": 750,
        "fov": 59.255924,
        "cameraX": 0.0,
        "fitAspect": "width",
    }
    if canvas_extra:
        canvas.update(canvas_extra)
    return {
        "schema": 1,
        "slug": "T_Projection",
        "canvas": canvas,
        "textures": [
            {
                "texture_name": "bg.png",
                "width": 1700.0,
                "height": 750.0,
                "position": {"x": 0.0, "y": 0.0, "z": -1520.0},
            }
        ],
        "spines": [],
        "particles": [],
        "events": {"schema": 1, "events": []},
        "warnings": [],
        "unsupported": [],
    }


def _extracted(root: Path) -> tuple[Path, dict[str, Any]]:
    assets = root / "extracted" / "T_Projection" / ASSETS_DIRNAME
    assets.mkdir(parents=True)
    (assets / "bg.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    manifest = {
        "schema": SCHEMA,
        "audio_resolved": False,
        "asset_warnings": [],
        "exported": {
            "textures": ["bg.png"],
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


class ProjectionDefaultTest(unittest.TestCase):
    def test_base_template_and_projector_default_to_orthographic(self):
        profiles_dir = Path(__file__).resolve().parents[1] / "profiles"
        base_template = json.loads(
            (profiles_dir / "base.config.template.json").read_text(encoding="utf-8")
        )
        self.assertEqual(base_template["projection"], "orthographic")

        with tempfile.TemporaryDirectory() as td:
            typed_profile = load_profile(
                "T_Projection",
                profiles_dir=profiles_dir,
                generated_profiles_dir=Path(td) / "generated",
                repo_root=Path(td),
            )
            self.assertEqual(typed_profile["_profile_source"], "generated_candidate")
            cfg, _ = build_config_document(_scene(), typed_profile, [])
            self.assertEqual(cfg["projection"], "orthographic")

        # Library callers without a loaded template also get the default.
        cfg_bare, _ = build_config_document(
            _scene(), {"template": {}, "canvas": {}}, []
        )
        self.assertEqual(cfg_bare["projection"], "orthographic")

    def test_explicit_config_projection_is_never_overwritten(self):
        for profile, expected in (
            ({"template": {}, "canvas": {}, "config": {"projection": "perspective"}}, "perspective"),
            ({"template": {"projection": "perspective"}, "canvas": {}}, "perspective"),
            (
                {
                    "template": {"projection": "perspective"},
                    "canvas": {},
                    "config": {"projection": "orthographic"},
                },
                "orthographic",
            ),
            # An explicit (even invalid) value stays explicit; validate reports it.
            ({"template": {}, "canvas": {}, "config": {"projection": "bogus"}}, "bogus"),
        ):
            with self.subTest(expected=expected, profile=profile):
                cfg, _ = build_config_document(_scene(), profile, [])
                self.assertEqual(cfg["projection"], expected)

        # Actual base template + explicit override file opting back to perspective.
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            override = root / "override.json"
            override.write_text(
                json.dumps({"skin": "T_Projection", "config": {"projection": "perspective"}}),
                encoding="utf-8",
            )
            profile = load_profile(
                "T_Projection",
                profiles_dir=Path(__file__).resolve().parents[1] / "profiles",
                override_path=override,
                generated_profiles_dir=root / "generated",
                repo_root=root,
            )
            self.assertEqual(profile["_profile_source"], "explicit_override")
            cfg, _ = build_config_document(_scene(), profile, [])
            self.assertEqual(cfg["projection"], "perspective")

    def test_old_cached_scene_without_metadata_gets_orthographic(self):
        # Old cached scene.json: no gameFraming / spineMix / projection metadata.
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            assets, manifest = _extracted(root)
            out = root / "out"
            project_scene(
                _scene(),
                out,
                store=None,
                profile={"template": {}, "canvas": {}},
                extracted_assets=assets,
                extracted_manifest=manifest,
                resolve_audio=False,
            )
            cfg = json.loads((out / "assets" / "config.json").read_text(encoding="utf-8"))
            self.assertEqual(cfg["projection"], "orthographic")

            # An explicit profile choice still wins for old cached scenes.
            out2 = root / "out_perspective"
            project_scene(
                _scene(),
                out2,
                store=None,
                profile={
                    "template": {},
                    "canvas": {},
                    "config": {"projection": "perspective"},
                },
                extracted_assets=assets,
                extracted_manifest=manifest,
                resolve_audio=False,
            )
            cfg2 = json.loads((out2 / "assets" / "config.json").read_text(encoding="utf-8"))
            self.assertEqual(cfg2["projection"], "perspective")

    def test_thumbnail_config_update_keeps_projection(self):
        with tempfile.TemporaryDirectory() as td:
            config_path = Path(td) / "config.json"
            config_path.write_text(
                json.dumps({"projection": "orthographic", "meshes": []}), encoding="utf-8"
            )
            write_frame_thumbnail_config(config_path, "T_FrameThumb.png")
            saved = json.loads(config_path.read_text(encoding="utf-8"))
            self.assertEqual(saved["frameThumbnail"], "T_FrameThumb.png")
            self.assertEqual(saved["projection"], "orthographic")


class ProjectionValidatorTest(unittest.TestCase):
    def _base_cfg(self, **extra: Any) -> dict[str, Any]:
        cfg: dict[str, Any] = {
            "width": 1700,
            "height": 750,
            "fov": 59.255924,
            "subtitle": {"enabled": False},
            "touch": {"enabled": True, "zones": []},
            "meshes": [],
        }
        cfg.update(extra)
        return cfg

    def test_validator_accepts_missing_perspective_and_orthographic(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            cases = (
                (self._base_cfg(), False, None, "perspective"),
                (self._base_cfg(projection="perspective"), True, "perspective", "perspective"),
                (self._base_cfg(projection="orthographic"), True, "orthographic", "orthographic"),
            )
            for i, (cfg, present, value, effective) in enumerate(cases):
                with self.subTest(cfg=cfg):
                    proj = _write_validator_project(root / f"p{i}", cfg)
                    report = validate_project(proj)
                    self.assertTrue(report["ok"], report["errors"])
                    check = report["checks"]["projection"]
                    self.assertIs(check["present"], present)
                    self.assertEqual(check["value"], value)
                    self.assertEqual(check["effective"], effective)
                    self.assertIs(check["ok"], True)

    def test_validator_rejects_invalid_projection_values(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            for i, bad in enumerate(("ortho", "", "P", 1, True, None, ["orthographic"])):
                with self.subTest(bad=bad):
                    proj = _write_validator_project(
                        root / f"bad{i}", self._base_cfg(projection=bad)
                    )
                    report = validate_project(proj)
                    self.assertFalse(report["ok"])
                    self.assertTrue(
                        any("invalid config.projection" in e for e in report["errors"]),
                        report["errors"],
                    )
                    self.assertIs(report["checks"]["projection"]["ok"], False)
                    self.assertEqual(
                        report["checks"]["projection"]["effective"],
                        "orthographic" if bad == "orthographic" else "perspective",
                    )


class ProjectionGoldenCompareTest(unittest.TestCase):
    def test_golden_compare_sees_projection_when_both_configs_set_it(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            gen = _write_validator_project(
                root / "gen",
                {"width": 1700, "height": 750, "subtitle": {"enabled": False}, "meshes": [], "projection": "orthographic"},
            )
            gold = _write_validator_project(
                root / "gold",
                {"width": 1700, "height": 750, "subtitle": {"enabled": False}, "meshes": [], "projection": "orthographic"},
            )
            self.assertTrue(compare_golden(gen, gold / "assets")["summary"]["ok"])
            gold_cfg_path = gold / "assets" / "config.json"
            cfg = json.loads(gold_cfg_path.read_text(encoding="utf-8"))
            cfg["projection"] = "perspective"
            gold_cfg_path.write_text(json.dumps(cfg), encoding="utf-8")
            report = compare_golden(gen, gold / "assets")
            self.assertFalse(report["summary"]["ok"])
            self.assertTrue(
                any(d["path"] == "projection" for d in report["config"]["diffs"]),
                report["config"]["diffs"],
            )


class ProjectionThumbnailGeometryTest(unittest.TestCase):
    def test_frame_geometry_and_storage_payload_are_projection_independent(self):
        base = {
            "width": 1700,
            "height": 750,
            "fov": 59.255924,
            "cameraX": 0.0,
            "meshes": [
                {
                    "type": "texture",
                    "width": 3918.89,
                    "height": 1558.0,
                    "scale": 1,
                    "position": {"x": 0.0, "y": 0.0, "z": -1520.0},
                }
            ],
        }
        bounds = frame_bounds(base)
        payload = _local_storage_payload(base)
        self.assertEqual(payload["frameRect"], frame_bounds_rect(base))
        self.assertNotIn("projection", payload)
        for projection in ("perspective", "orthographic"):
            with self.subTest(projection=projection):
                cfg = dict(base, projection=projection)
                self.assertEqual(frame_bounds(cfg), bounds)
                self.assertEqual(_local_storage_payload(cfg), payload)


if __name__ == "__main__":
    unittest.main()
