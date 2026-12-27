"""Tests for max-frame thumbnails, shared frame geometry and CanvasScaler metadata."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tools.asset_pipeline.frame_geometry import (
    frame_bounds,
    frame_bounds_rect,
    thumbnail_viewport_size,
)
from tools.asset_pipeline.frame_thumb import (
    _local_storage_payload,
    _local_storage_script,
    generate_frame_thumbnail,
    thumbnail_filename,
    write_frame_thumbnail_config,
)
from tools.asset_pipeline.adapters.scene_model import (
    _game_framing_metadata,
    build_scene_model,
)
from tools.asset_pipeline.profiles import (
    DEFAULT_PROFILE,
    _legacy_free_candidate_document,
    candidate_profile_document,
    load_profile,
)
from tools.asset_pipeline.adapters.we_projector import build_config_document
from tools.asset_pipeline.adapters.we_projector import project_scene
from tools.asset_pipeline.validate.skeleton import validate_project
from tools.asset_pipeline.tests.test_p1_decode import _Repo
from spine_particle_decoder.prefab_walk import (
    _WalkContext,
    _is_canvas_scaler_component,
    parse_canvas_scaler,
)


class FrameGeometryTest(unittest.TestCase):
    def test_no_texture_falls_back_to_design_canvas(self):
        cfg = {"width": 1700, "height": 750, "meshes": []}
        self.assertEqual(frame_bounds(cfg), (0.0, 0.0, 1700.0, 750.0))
        self.assertEqual(frame_bounds_rect(cfg), {"x": 0.0, "y": 0.0, "w": 1700.0, "h": 750.0})
        self.assertEqual(thumbnail_viewport_size(cfg, 850), (850, 375))

    def test_bottom_most_texture_bounds_match_runtime_formula(self):
        wide = 3918.89
        tall = wide * 1558.0 / 1700.0
        cfg = {
            "width": 1700,
            "height": 750,
            "fov": 59.255924,
            "cameraX": 0.0,
            "meshes": [
                {"type": "texture", "width": 1700, "height": 750, "scale": 1, "position": {"x": 0, "y": 0, "z": -10}},
                {"type": "texture", "width": wide, "height": tall, "scale": 1, "position": {"x": 0, "y": 0, "z": -1520}},
            ],
        }
        x, y, w, h = frame_bounds(cfg)
        self.assertAlmostEqual(w, 1700.0, delta=1.0)
        self.assertAlmostEqual(h, 1558.0, delta=1.0)
        vw, vh = thumbnail_viewport_size(cfg, 850)
        self.assertEqual(vw, 850)
        self.assertAlmostEqual(vh, round(850 * h / w), delta=1)

    def test_design_canvas_centered_and_union_with_partial_bottom_layer(self):
        """Aurora_S3: bottom-most texture is a top-only strip; frame must stay
        centered on the design canvas and include the full design canvas."""
        cfg = {
            "width": 1700,
            "height": 750,
            "fov": 59.255924,
            "cameraX": 0.0,
            "meshes": [
                {
                    "type": "texture",
                    "width": 3918.89,
                    "height": 1574.47,
                    "scale": 1,
                    "position": {"x": 0.0, "y": 746.89, "z": -1520},
                },
                {
                    "type": "texture",
                    "width": 3893.11,
                    "height": 2590.06,
                    "scale": 1,
                    "position": {"x": 0.0, "y": 229.01, "z": -1510},
                },
            ],
        }
        x, y, w, h = frame_bounds(cfg)
        # bottom layer y=-17.5..665.5 centered -> top-left y=-290.5..392.5;
        # union with design canvas [0,1700]x[0,750] -> y=-290.5..750
        self.assertAlmostEqual(x, 0.0, delta=1e-6)
        self.assertAlmostEqual(w, 1700.0, delta=0.01)
        self.assertAlmostEqual(y, -290.5, delta=0.05)
        self.assertAlmostEqual(y + h, 750.0, delta=0.05)

    def test_invalid_numbers_and_negative_fov_match_runtime_fallbacks(self):
        cfg = {"width": float("nan"), "height": 750, "fov": -10, "cameraX": 0, "meshes": []}
        self.assertEqual(frame_bounds(cfg), (0.0, 0.0, 1700.0, 750.0))
        cfg2 = {
            "width": 1700,
            "height": 750,
            "fov": 59.255924,
            "cameraX": float("inf"),
            "meshes": [
                {"type": "texture", "width": float("nan"), "height": 750, "scale": 1,
                 "position": {"x": 0, "y": 0, "z": float("nan")}},
                {"type": "texture", "width": 3918.89, "height": 3591.2, "scale": 1,
                 "position": {"x": 0, "y": 0, "z": -1520}},
            ],
        }
        x, y, w, h = frame_bounds(cfg2)
        self.assertAlmostEqual(w, 1700.0, delta=1.0)
        self.assertAlmostEqual(h, 1558.0, delta=1.0)


class FrameThumbnailTest(unittest.TestCase):
    def _project(self, root: Path, *, shell: bool = True) -> Path:
        proj = root / "T_S1"
        assets = proj / "assets"
        assets.mkdir(parents=True)
        (assets / "config.json").write_text(
            json.dumps(
                {
                    "width": 1700,
                    "height": 750,
                    "fov": 59.255924,
                    "cameraX": 0.0,
                    "meshes": [
                        {"type": "texture", "width": 1700, "height": 750, "scale": 1, "position": {"x": 0, "y": 0, "z": -1520}}
                    ],
                }
            ),
            encoding="utf-8",
        )
        if shell:
            (proj / "index.html").write_text("<canvas></canvas>", encoding="utf-8")
            (proj / "bundle.js").write_text("// engine", encoding="utf-8")
        return proj

    def test_missing_shell_skips_without_crashing(self):
        with tempfile.TemporaryDirectory() as td:
            proj = self._project(Path(td), shell=False)
            result = generate_frame_thumbnail(proj)
            self.assertFalse(result["generated"])
            self.assertIn("engine shell missing", result["reason"])

    def test_fake_renderer_writes_thumbnail_and_config_update(self):
        with tempfile.TemporaryDirectory() as td:
            proj = self._project(Path(td))
            calls = []

            def renderer(project, cfg, out_path):
                calls.append((project, out_path))
                out_path.write_bytes(b"\x89PNG\r\n\x1a\nthumb")
                return {"ok": True, "viewport": [850, 375], "bounds": [0, 0, 1700, 750]}

            info = generate_frame_thumbnail(proj, slug="T_S1", renderer=renderer)
            self.assertTrue(info["generated"])
            self.assertEqual(info["file"], thumbnail_filename("T_S1"))
            self.assertTrue((proj / "assets" / info["file"]).is_file())
            self.assertEqual(len(calls), 1)
            cfg = json.loads((proj / "assets" / "config.json").read_text(encoding="utf-8"))
            self.assertNotIn("frameThumbnail", cfg)
            write_frame_thumbnail_config(proj / "assets" / "config.json", info["file"])
            cfg2 = json.loads((proj / "assets" / "config.json").read_text(encoding="utf-8"))
            self.assertEqual(cfg2["frameThumbnail"], "T_S1_FrameThumb.png")

    def test_local_storage_pins_full_max_frame_and_idle(self):
        cfg = {
            "width": 1700,
            "height": 750,
            "fov": 59.255924,
            "cameraX": 0.0,
            "meshes": [],
        }
        payload = _local_storage_payload(cfg)
        self.assertIs(payload["fitAdaptive"], False)
        self.assertEqual(payload["frameFill"], "contain")
        self.assertEqual(payload["frameRect"], frame_bounds_rect(cfg))
        self.assertEqual(payload["resumeKinds"], [])
        self.assertEqual(payload["touchKinds"], [])
        self.assertEqual(payload["standbyKinds"], [])
        self.assertIs(payload["idleSequenceEnabled"], False)
        self.assertIs(payload["panelOpen"], False)
        self.assertIs(payload["showDisclaimer"], False)
        script = _local_storage_script(cfg)
        self.assertIn("wb.swe.settings.v1", script)
        self.assertIn("frameRect", script)

    def test_non_positive_width_is_skipped(self):
        with tempfile.TemporaryDirectory() as td:
            proj = self._project(Path(td))
            info = generate_frame_thumbnail(proj, width=0)
            self.assertFalse(info["generated"])
            self.assertIn("width", info["reason"])

    def test_standalone_manifest_update_records_thumbnail_asset(self):
        from tools.asset_pipeline import cli

        with tempfile.TemporaryDirectory() as td:
            proj = self._project(Path(td))
            (proj / "project_manifest.json").write_text(
                json.dumps({"exported": {"theme_assets": []}}), encoding="utf-8"
            )
            info = {"generated": True, "file": "T_S1_FrameThumb.png", "path": "x"}
            cli._update_manifest_frame_thumbnail(proj, info)
            saved = json.loads((proj / "project_manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(saved["frame_thumbnail"], info)
            self.assertIn("T_S1_FrameThumb.png", saved["exported"]["theme_assets"])

    def test_project_scene_attaches_generated_thumbnail_and_manifest(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            proj = self._project(root)
            # Replace the placeholder config with the minimal extracted-compatible scene.
            cfg_path = proj / "assets" / "config.json"
            cfg_path.write_text(
                json.dumps({"width": 1700, "height": 750, "meshes": [], "touch": {"zones": []}, "subtitle": {"enabled": False}}),
                encoding="utf-8",
            )
            extracted = proj / "assets"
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
            scene = {
                "schema": 1,
                "slug": "T_S1",
                "canvas": {"width": 1700, "height": 750, "fov": 59.255924, "cameraX": 0.0, "fitAspect": "width"},
                "textures": [],
                "spines": [],
                "particles": [],
                "events": {"schema": 1, "events": [{"id": "custom:a", "on": ["touch"], "text": "hi"}]},
                "warnings": [],
                "unsupported": [],
                "gameFraming": {"available": False, "source": "prefab_canvas_scaler_unavailable"},
            }
            profile = {"template": {}, "canvas": {}}

            def fake_thumb(project_dir, **kwargs):
                out = Path(project_dir) / "assets" / "T_S1_FrameThumb.png"
                out.write_bytes(b"thumb")
                return {
                    "generated": True,
                    "file": out.name,
                    "path": str(out),
                    "viewport": [850, 375],
                }

            out = root / "out"
            with mock.patch(
                "tools.asset_pipeline.adapters.we_projector.generate_frame_thumbnail",
                side_effect=fake_thumb,
            ):
                result = project_scene(
                    scene,
                    out,
                    store=None,
                    profile=profile,
                    extracted_assets=extracted,
                    extracted_manifest=manifest,
                    resolve_audio=False,
                    frame_thumbnail=True,
                )
            cfg = json.loads((out / "assets" / "config.json").read_text(encoding="utf-8"))
            self.assertEqual(cfg["frameThumbnail"], "T_S1_FrameThumb.png")
            self.assertTrue((out / "assets" / "T_S1_FrameThumb.png").is_file())
            self.assertEqual(result["frame_thumbnail"]["file"], "T_S1_FrameThumb.png")
            self.assertEqual(
                Path(result["frame_thumbnail"]["path"]).resolve(),
                (out / "assets" / "T_S1_FrameThumb.png").resolve(),
            )
            saved = json.loads((out / "project_manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(saved["gameFraming"]["source"], "prefab_canvas_scaler_unavailable")
            self.assertEqual(saved["frame_thumbnail"]["file"], "T_S1_FrameThumb.png")
            self.assertEqual(
                Path(saved["frame_thumbnail"]["path"]).resolve(),
                (out / "assets" / "T_S1_FrameThumb.png").resolve(),
            )

    def test_project_scene_records_skipped_thumbnail_warning(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            proj = self._project(root, shell=False)
            extracted = proj / "assets"
            manifest = {
                "audio_resolved": False,
                "exported": {"textures": [], "spines": [], "particle_textures": [], "theme_assets": [], "audio": [], "skipped_audio": []},
                "asset_warnings": [],
            }
            scene = {
                "schema": 1,
                "slug": "T_S1",
                "canvas": {"width": 1700, "height": 750, "fov": 59.255924, "cameraX": 0.0},
                "textures": [],
                "spines": [],
                "particles": [],
                "events": {"schema": 1, "events": [{"id": "custom:a", "on": ["touch"], "text": "hi"}]},
                "warnings": [],
                "unsupported": [],
            }
            result = project_scene(
                scene,
                root / "out",
                store=None,
                profile={"template": {}, "canvas": {}},
                extracted_assets=extracted,
                extracted_manifest=manifest,
                resolve_audio=False,
                frame_thumbnail=True,
            )
            self.assertTrue(any("frame thumbnail skipped" in w for w in result["warnings"]))
            self.assertFalse(result["frame_thumbnail"]["generated"])
            self.assertEqual(result["gameFraming"]["source"], "pre_extracted_scene")
            saved = json.loads((root / "out" / "project_manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(saved["gameFraming"]["available"], False)


class GameFramingMetadataTest(unittest.TestCase):
    def test_parse_canvas_scaler_fields(self):
        parsed = parse_canvas_scaler(
            {
                "m_UiScaleMode": 1,
                "m_ReferenceResolution": {"x": 1700, "y": 750},
                "m_ScreenMatchMode": 0,
                "m_MatchWidthOrHeight": 1.0,
                "m_ReferencePixelsPerUnit": 100,
            }
        )
        self.assertEqual(parsed["ui_scale_mode"], 1)
        self.assertEqual(parsed["reference_resolution"], {"x": 1700.0, "y": 750.0})
        self.assertEqual(parsed["screen_match_mode"], 0)
        self.assertEqual(parsed["match_width_or_height"], 1.0)
        self.assertEqual(parsed["reference_pixels_per_unit"], 100.0)

    def test_game_framing_height_width_mixed_and_missing(self):
        height = _game_framing_metadata(
            {
                "ui_scale_mode": 1,
                "screen_match_mode": 0,
                "match_width_or_height": 1.0,
                "reference_resolution": {"x": 1700, "y": 750},
                "node_path": "Root/Canvas",
            },
            1700,
            750,
            [],
        )
        self.assertTrue(height["available"])
        self.assertEqual(height["fit_aspect"], "height")
        self.assertTrue(height["fit_aspect_exact"])
        self.assertTrue(height["matches_design_canvas"])

        width = _game_framing_metadata(
            {
                "ui_scale_mode": 1,
                "screen_match_mode": 0,
                "match_width_or_height": 0.0,
                "reference_resolution": {"x": 1700, "y": 750},
            },
            1700,
            750,
            [],
        )
        self.assertEqual(width["fit_aspect"], "width")
        self.assertTrue(width["fit_aspect_exact"])

        mixed = _game_framing_metadata(
            {
                "ui_scale_mode": 1,
                "screen_match_mode": 0,
                "match_width_or_height": 0.5,
                "reference_resolution": {"x": 1700, "y": 750},
            },
            1700,
            750,
            [],
        )
        self.assertEqual(mixed["fit_aspect"], "height")
        self.assertFalse(mixed["fit_aspect_exact"])

        warnings: list[str] = []
        missing = _game_framing_metadata(None, 1700, 750, warnings)
        self.assertFalse(missing["available"])
        self.assertEqual(missing["fit_aspect"], None)
        self.assertIn("no CanvasScaler", missing["reason"])

        warnings2: list[str] = []
        mismatch = _game_framing_metadata(
            {
                "ui_scale_mode": 1,
                "screen_match_mode": 0,
                "match_width_or_height": 1.0,
                "reference_resolution": {"x": 1920, "y": 1080},
            },
            1700,
            750,
            warnings2,
        )
        self.assertFalse(mismatch["matches_design_canvas"])
        self.assertTrue(any("reference resolution" in w for w in warnings2))

    def test_canvas_scaler_component_detection_handles_external_script(self):
        self.assertTrue(_is_canvas_scaler_component("CanvasScaler", "", {}))
        self.assertTrue(_is_canvas_scaler_component("MonoBehaviour", "CanvasScaler", {}))
        self.assertTrue(
            _is_canvas_scaler_component(
                "MonoBehaviour", "", {"m_UiScaleMode": 1, "m_MatchWidthOrHeight": 1}
            )
        )
        self.assertFalse(_is_canvas_scaler_component("MonoBehaviour", "Image", {"m_Sprite": {}}))

    def test_stale_candidate_scene_fit_adaptive_is_ignored(self):
        legacy_scene = {
            "canvas": {
                "width": 1700,
                "height": 750,
                "fov": 59.255924,
                "cameraX": 0.0,
                "fitAspect": "width",
                "fitAdaptive": False,
            },
            "textures": [],
            "spines": [],
            "particles": [],
            "events": {"schema": 1, "events": []},
        }
        profile = {
            "template": {},
            "canvas": {"fitAspect": "width", "fitAdaptive": True},
            "_profile_source": "generated_candidate",
        }
        cfg, _ = build_config_document(legacy_scene, profile, [])
        self.assertIs(cfg["fitAdaptive"], True)
        self.assertEqual(cfg["fitAspect"], "width")
        # an explicitly edited candidate keeps its free-framing choice
        profile2 = {
            "template": {},
            "canvas": {"fitAspect": "width", "fitAdaptive": False},
            "_profile_source": "generated_candidate",
        }
        cfg2, _ = build_config_document(legacy_scene, profile2, [])
        self.assertIs(cfg2["fitAdaptive"], False)

    def test_walk_context_keeps_shallowest_canvas_scaler(self):
        ctx = _WalkContext.__new__(_WalkContext)
        ctx.canvas_scaler = None
        ctx.canvas_scaler_depth = None
        ctx.from_entity = False
        ctx._record_canvas_scaler(
            {"m_UiScaleMode": 1, "m_ReferenceResolution": {"x": 1700, "y": 750},
             "m_ScreenMatchMode": 0, "m_MatchWidthOrHeight": 1.0},
            "Root/Canvas", "Canvas", 1,
        )
        ctx._record_canvas_scaler(
            {"m_UiScaleMode": 1, "m_ReferenceResolution": {"x": 1000, "y": 500},
             "m_ScreenMatchMode": 0, "m_MatchWidthOrHeight": 0.0},
            "Root/Canvas/Child", "Child", 2,
        )
        self.assertEqual(ctx.canvas_scaler["node_path"], "Root/Canvas")
        self.assertEqual(ctx.canvas_scaler["reference_resolution"]["x"], 1700.0)

    def test_scene_model_exposes_game_framing_from_raw_prefab(self):
        raw = {
            "images": [],
            "spines": [],
            "particles": [],
            "animations": [],
            "warnings": [],
            "canvas_scaler": {
                "ui_scale_mode": 1,
                "reference_resolution": {"x": 1700, "y": 750},
                "screen_match_mode": 0,
                "match_width_or_height": 1.0,
                "node_path": "Root/Canvas",
            },
        }
        profile = {
            "canvas": {"width": 1700, "height": 750, "fov": 59.255924, "cameraX": 0.0, "fitAspect": "width"},
            "calibration": {},
            "template": {},
        }
        scene = build_scene_model(
            None,  # type: ignore[arg-type]
            raw,
            {"slug": "T_S1", "skin_key": "T_S1", "runtime": "spine", "control_id": None},
            {},
            _Repo(),
            profile,
            base_dir=Path("."),
        )
        self.assertEqual(scene["gameFraming"]["fit_aspect"], "height")
        self.assertTrue(scene["gameFraming"]["available"])

    def test_validator_checks_frame_thumbnail_asset(self):
        with tempfile.TemporaryDirectory() as td:
            proj = Path(td)
            assets = proj / "assets"
            assets.mkdir()
            (assets / "config.json").write_text(
                json.dumps(
                    {
                        "frameThumbnail": "missing.png",
                        "subtitle": {"enabled": False},
                        "meshes": [],
                    }
                ),
                encoding="utf-8",
            )
            (assets / "events.jsonc").write_text('{"schema":1,"events":[]}', encoding="utf-8")
            rep = validate_project(proj)
            self.assertFalse(rep["checks"]["frameThumbnail"]["exists"])
            self.assertTrue(any("missing frameThumbnail" in e for e in rep["errors"]))
            (assets / "missing.png").write_bytes(b"png")
            rep2 = validate_project(proj)
            self.assertTrue(rep2["checks"]["frameThumbnail"]["exists"])
            self.assertFalse(any("missing frameThumbnail" in e for e in rep2["errors"]))

            # subdirectory path resolves under assets/ like settingsPanel does
            (assets / "sub").mkdir()
            (assets / "sub" / "x.png").write_bytes(b"png")
            cfg_path = assets / "config.json"
            base_cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
            base_cfg["frameThumbnail"] = "sub/x.png"
            cfg_path.write_text(json.dumps(base_cfg), encoding="utf-8")
            rep3 = validate_project(proj)
            self.assertTrue(rep3["checks"]["frameThumbnail"]["exists"])
            self.assertFalse(any("frameThumbnail" in e for e in rep3["errors"]))

            base_cfg["frameThumbnail"] = "assets/sub/x.png"
            cfg_path.write_text(json.dumps(base_cfg), encoding="utf-8")
            rep4 = validate_project(proj)
            self.assertTrue(rep4["checks"]["frameThumbnail"]["exists"])

            base_cfg["frameThumbnail"] = 123
            cfg_path.write_text(json.dumps(base_cfg), encoding="utf-8")
            rep5 = validate_project(proj)
            self.assertFalse(rep5["checks"]["frameThumbnail"]["exists"])
            self.assertTrue(any("invalid frameThumbnail" in e for e in rep5["errors"]))


class LegacyCandidateMigrationTest(unittest.TestCase):
    def test_legacy_canonical_free_candidate_is_migrated_but_edit_preserved(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            profiles = root / "profiles"
            (profiles / "overrides").mkdir(parents=True)
            (profiles / "base.config.template.json").write_text(
                json.dumps({"width": 1700, "height": 750}), encoding="utf-8"
            )
            gen = root / "generated-profiles"
            cand = gen / "overrides" / "T_S1.json"
            cand.parent.mkdir(parents=True)
            legacy = _legacy_free_candidate_document("T_S1")
            cand.write_text(
                json.dumps(legacy, ensure_ascii=False, indent=2, sort_keys=True) + chr(10),
                encoding="utf-8",
            )
            prof = load_profile("T_S1", profiles_dir=profiles, generated_profiles_dir=gen, repo_root=root)
            self.assertIs(prof["canvas"]["fitAdaptive"], True)
            self.assertEqual(prof["canvas"]["fitAspect"], "width")
            raw = json.loads(cand.read_text(encoding="utf-8"))
            self.assertEqual(raw["_provenance"]["framing"]["mode"], "adaptive_width")
            self.assertIs(raw["canvas"]["fitAdaptive"], True)

            # locally edited legacy candidate (non-canvas extra field) preserved
            edited = _legacy_free_candidate_document("T_S1")
            edited["customEventsFrom"] = "events.jsonc"
            cand.write_text(
                json.dumps(edited, ensure_ascii=False, indent=2, sort_keys=True) + chr(10),
                encoding="utf-8",
            )
            prof_extra = load_profile(
                "T_S1", profiles_dir=profiles, generated_profiles_dir=gen, repo_root=root
            )
            self.assertIs(prof_extra["canvas"]["fitAdaptive"], False)
            self.assertEqual(prof_extra.get("customEventsFrom"), "events.jsonc")

            # locally edited legacy candidate (non-default canvas) preserved
            edited2 = _legacy_free_candidate_document("T_S1")
            edited2["canvas"]["width"] = 1600
            cand.write_text(
                json.dumps(edited2, ensure_ascii=False, indent=2, sort_keys=True) + chr(10),
                encoding="utf-8",
            )
            prof2 = load_profile("T_S1", profiles_dir=profiles, generated_profiles_dir=gen, repo_root=root)
            self.assertIs(prof2["canvas"]["fitAdaptive"], False)
            self.assertEqual(prof2["canvas"]["width"], 1600)
