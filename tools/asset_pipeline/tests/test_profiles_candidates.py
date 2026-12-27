"""Focused tests: generated candidate profiles, free framing, shell checks.

Synthetic fixtures only (no game assets/text).  Covers profile precedence,
store isolation, deterministic/idempotent candidates, cache fingerprints,
config framing defaults, shell capability verification/manifests, shared
batch-override rejection and explicit marry-animation projection.
"""

from __future__ import annotations

import argparse
import contextlib
import hashlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tools.asset_pipeline import cli
from tools.asset_pipeline.adapters.events_builder import apply_phase_animations
from tools.asset_pipeline.adapters.scene_model import (
    _scene_canvas,
    _unresolvable_projections,
    build_scene_model,
)
from tools.asset_pipeline.adapters.we_projector import (
    build_config_document,
    project_scene,
)
from tools.asset_pipeline.errors import PipelineError
from tools.asset_pipeline.extracted import (
    ASSETS_DIRNAME,
    MANIFEST_FILE,
    SCENE_FILE,
    SCHEMA,
    selected_fingerprint,
    validate_extracted_package,
)
from tools.asset_pipeline.profiles import (
    candidate_profile_bytes,
    candidate_profile_document,
    load_profile,
    profile_fingerprint,
)
from tools.asset_pipeline.shell import verify_shell
from tools.asset_pipeline.decode.spine_unit import _varint
from tools.asset_pipeline.tests.test_p1_decode import _Repo


def _skel(*names: bytes) -> bytes:
    return b"".join(_varint(len(n) + 1) + n for n in names)


def _sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _profile_fixture(root: Path) -> tuple[Path, Path]:
    profiles = root / "profiles"
    (profiles / "overrides").mkdir(parents=True, exist_ok=True)
    (profiles / "base.config.template.json").write_text(
        json.dumps(
            {
                "width": 1700,
                "height": 750,
                "fov": 59.25,
                "touch": {"enabled": True, "zones": []},
                "subtitle": {"enabled": False},
                "meshes": [],
            }
        ),
        encoding="utf-8",
    )
    return profiles, root / "generated-profiles"


def _scene() -> dict:
    return {
        "schema": 1,
        "slug": "T_S1",
        "canvas": {
            "width": 1700,
            "height": 750,
            "fov": 59.255924,
            "cameraX": 0.0,
            "fitAspect": "width",
        },
        "textures": [
            {
                "texture_name": "bg.png",
                "width": 1700.0,
                "height": 750.0,
                "position": {"x": 0.0, "y": 0.0, "z": -10.0},
            }
        ],
        "spines": [],
        "particles": [],
        "events": {"schema": 1, "events": [{"id": "custom:a", "on": ["touch"], "text": "hi"}]},
        "warnings": [],
        "unsupported": [],
    }


def _extracted(root: Path) -> tuple[Path, dict]:
    extracted = root / "extracted" / "T_S1" / ASSETS_DIRNAME
    (extracted / "voice").mkdir(parents=True)
    (extracted / "bg.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    (extracted / "bubble_frame.png").write_bytes(b"FRAME")
    manifest = {
        "schema": SCHEMA,
        "audio_resolved": False,
        "asset_warnings": [],
        "exported": {
            "textures": ["bg.png"],
            "spines": [],
            "particle_textures": [],
            "theme_assets": ["bubble_frame.png"],
            "audio": [],
            "skipped_audio": [],
            "pointer_trail_textures": [],
        },
    }
    return extracted, manifest


class CandidateProfileTest(unittest.TestCase):
    def test_manual_and_explicit_profiles_win_and_candidates_never_overwrite(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            profiles, gen = _profile_fixture(root)
            cand_path = gen / "overrides" / "T_S1.json"
            cand_path.parent.mkdir(parents=True)
            cand_doc = {"skin": "candidate-marker", "canvas": {"width": 2222}}
            cand_path.write_text(json.dumps(cand_doc), encoding="utf-8")
            manual = profiles / "overrides" / "T_S1.json"
            manual.write_text(
                json.dumps({"skin": "manual-marker", "canvas": {"width": 1111}}),
                encoding="utf-8",
            )
            manual_bytes = manual.read_bytes()
            cand_bytes = cand_path.read_bytes()

            prof = load_profile(
                "T_S1",
                profiles_dir=profiles,
                generated_profiles_dir=gen,
                repo_root=root,
            )
            self.assertEqual(prof["_profile_source"], "manual_profile")
            self.assertTrue(prof["_profile_calibrated"])
            self.assertEqual(prof["canvas"]["width"], 1111)
            self.assertEqual(Path(prof["_override_path"]), manual)
            self.assertEqual(manual.read_bytes(), manual_bytes)
            self.assertEqual(cand_path.read_bytes(), cand_bytes)

            explicit = root / "explicit.json"
            explicit.write_text(
                json.dumps({"skin": "explicit-marker", "canvas": {"width": 3333}}),
                encoding="utf-8",
            )
            prof2 = load_profile(
                "T_S1",
                profiles_dir=profiles,
                override_path=explicit,
                generated_profiles_dir=gen,
                repo_root=root,
            )
            self.assertEqual(prof2["_profile_source"], "explicit_override")
            self.assertEqual(prof2["canvas"]["width"], 3333)
            self.assertEqual(manual.read_bytes(), manual_bytes)
            self.assertEqual(cand_path.read_bytes(), cand_bytes)

            # Explicit override on a skin with no manual profile: candidate is
            # not created, and explicit routing still wins over framework defaults.
            other_explicit = root / "explicit_only.json"
            other_explicit.write_text(
                json.dumps({"skin": "T_S2", "canvas": {"width": 4444}}),
                encoding="utf-8",
            )
            prof3 = load_profile(
                "T_S2",
                profiles_dir=profiles,
                override_path=other_explicit,
                generated_profiles_dir=gen,
                repo_root=root,
            )
            self.assertEqual(prof3["_profile_source"], "explicit_override")
            self.assertEqual(prof3["canvas"]["width"], 4444)
            self.assertFalse((gen / "overrides" / "T_S2.json").exists())

    def test_missing_manual_profile_generates_deterministic_provenance_marked_candidate(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            profiles, gen = _profile_fixture(root)
            prof = load_profile(
                "T_S1",
                profiles_dir=profiles,
                generated_profiles_dir=gen,
                repo_root=root,
            )
            cand = gen / "overrides" / "T_S1.json"
            self.assertTrue(cand.is_file())
            self.assertFalse((profiles / "overrides" / "T_S1.json").exists())
            self.assertEqual(prof["_profile_source"], "generated_candidate")
            self.assertFalse(prof["_profile_calibrated"])
            raw = json.loads(cand.read_text(encoding="utf-8"))
            prov = raw["_provenance"]
            self.assertEqual(prov["kind"], "generated_candidate")
            self.assertIs(prov["calibrated"], False)
            self.assertEqual(prov["framing"]["mode"], "adaptive_width")
            self.assertEqual(prov["framing"]["fitAdaptive"], True)
            self.assertEqual(prov["framing"]["fitAspect"], "width")
            self.assertIs(raw["canvas"]["fitAdaptive"], True)
            self.assertEqual(raw["canvas"]["fitAspect"], "width")
            self.assertNotIn("frameRect", raw["canvas"])
            # FOV is inherited framework default, not measured/invented here.
            self.assertNotIn("fov", raw["canvas"])
            self.assertEqual(raw["canvas"]["width"], 1700)
            # Candidates use the full particle schema so curve wrap modes /
            # tangents survive; material _UV_t drift remains enabled.
            self.assertEqual(raw["particleSchema"], "extended")
            self.assertIs(raw["uvDriftFromMaterial"], True)
            # merged profile still gets the neutral framework default canvas/fov
            self.assertEqual(prof["canvas"]["fov"], 75.0)
            self.assertEqual(cand.read_bytes(), candidate_profile_bytes("T_S1"))

            stat1 = cand.stat()
            fp1 = profile_fingerprint(
                "T_S1", profiles_dir=profiles, generated_profiles_dir=gen, repo_root=root
            )
            prof2 = load_profile(
                "T_S1",
                profiles_dir=profiles,
                generated_profiles_dir=gen,
                repo_root=root,
            )
            stat2 = cand.stat()
            self.assertEqual(cand.read_bytes(), candidate_profile_bytes("T_S1"))
            self.assertEqual(stat1.st_mtime_ns, stat2.st_mtime_ns)
            self.assertEqual(stat1.st_size, stat2.st_size)
            self.assertEqual(fp1, prof2["_profile_fingerprint"])
            # per-slug isolation
            load_profile(
                "Other_S2",
                profiles_dir=profiles,
                generated_profiles_dir=gen,
                repo_root=root,
            )
            self.assertTrue((gen / "overrides" / "Other_S2.json").is_file())
            self.assertEqual(cand.read_bytes(), candidate_profile_bytes("T_S1"))

    def test_fingerprint_and_extracted_cache_follow_candidate_and_manual_precedence(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            profiles, gen = _profile_fixture(root)
            cand = gen / "overrides" / "T_S1.json"
            selected = {"slug": "T_S1", "skin_key": "T_S1", "control_id": 1, "runtime": "spine"}
            pkg = root / "extracted" / "T_S1"
            pkg.mkdir(parents=True)
            (pkg / ASSETS_DIRNAME).mkdir()
            (pkg / SCENE_FILE).write_text(json.dumps({"scene": _scene()}), encoding="utf-8")
            fp_absent = profile_fingerprint(
                "T_S1", profiles_dir=profiles, generated_profiles_dir=gen, repo_root=root
            )
            # materialising the deterministic candidate does not change the fingerprint
            load_profile(
                "T_S1", profiles_dir=profiles, generated_profiles_dir=gen, repo_root=root
            )
            fp_present = profile_fingerprint(
                "T_S1", profiles_dir=profiles, generated_profiles_dir=gen, repo_root=root
            )
            self.assertEqual(fp_absent, fp_present)
            manifest = {
                "schema": SCHEMA,
                "pipeline_version": __import__(
                    "tools.asset_pipeline", fromlist=["PIPELINE_VERSION"]
                ).PIPELINE_VERSION,
                "slug": "T_S1",
                "selected": selected,
                "selected_hash": selected_fingerprint(selected),
                "profile_fingerprint": fp_present,
                "resource_root": None,
                "audio_resolved": True,
                "source_files": {},
            }
            (pkg / MANIFEST_FILE).write_text(json.dumps(manifest), encoding="utf-8")

            def valid():
                return validate_extracted_package(
                    pkg,
                    slug="T_S1",
                    selected=selected,
                    profiles_dir=profiles,
                    generated_profiles_dir=gen,
                    repo_root=root,
                )

            self.assertEqual(valid(), (True, "ok"))
            # editing the generated candidate invalidates the cache/fingerprint
            doc = json.loads(cand.read_text(encoding="utf-8"))
            doc["canvas"]["width"] = 1600
            cand.write_text(json.dumps(doc), encoding="utf-8")
            fp_modified = profile_fingerprint(
                "T_S1", profiles_dir=profiles, generated_profiles_dir=gen, repo_root=root
            )
            self.assertNotEqual(fp_modified, fp_present)
            self.assertEqual(valid(), (False, "profile/override changed"))
            # deleting it returns to canonical bytes/fingerprint
            cand.unlink()
            self.assertEqual(valid(), (True, "ok"))
            # a manual profile wins over the generated candidate and invalidates
            manual = profiles / "overrides" / "T_S1.json"
            manual.write_text(json.dumps({"skin": "manual"}), encoding="utf-8")
            fp_manual = profile_fingerprint(
                "T_S1", profiles_dir=profiles, generated_profiles_dir=gen, repo_root=root
            )
            self.assertNotEqual(fp_manual, fp_present)
            self.assertEqual(valid(), (False, "profile/override changed"))
            manual.unlink()
            self.assertEqual(valid(), (True, "ok"))

    def test_candidates_respect_disabled_color_module_while_manual_keeps_legacy(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            profiles, gen = _profile_fixture(root)
            prof = load_profile(
                "T_S1", profiles_dir=profiles, generated_profiles_dir=gen, repo_root=root
            )
            raw = {
                "images": [],
                "spines": [],
                "particles": [
                    {"node_name": "p", "path": "Root/p", "order": 1, "dfs": 1}
                ],
                "animations": [],
                "warnings": [],
            }
            seen: list[bool] = []

            def fake_build(_store, _raw, *_args, **kwargs):
                seen.append(bool(kwargs.get("respect_color_module_enabled")))
                return None

            selected = {
                "slug": "T_S1",
                "skin_key": "T_S1",
                "runtime": "spine",
                "control_id": None,
            }
            with mock.patch(
                "tools.asset_pipeline.adapters.scene_model.build_particle_model",
                side_effect=fake_build,
            ):
                build_scene_model(
                    None,  # type: ignore[arg-type]
                    raw,
                    selected,
                    {},
                    _Repo(),
                    prof,
                    base_dir=Path("."),
                )
            self.assertEqual(seen, [True])
            # Manual profiles follow the same Unity semantics by default;
            # golden-pinned profiles opt out explicitly with false.
            manual = profiles / "overrides" / "T_S1.json"
            manual.write_text(
                json.dumps({"skin": "T_S1", "canvas": {"fitAspect": "width"}}),
                encoding="utf-8",
            )
            prof_manual = load_profile(
                "T_S1", profiles_dir=profiles, generated_profiles_dir=gen, repo_root=root
            )
            seen.clear()
            with mock.patch(
                "tools.asset_pipeline.adapters.scene_model.build_particle_model",
                side_effect=fake_build,
            ):
                build_scene_model(
                    None,  # type: ignore[arg-type]
                    raw,
                    selected,
                    {},
                    _Repo(),
                    prof_manual,
                    base_dir=Path("."),
                )
            self.assertEqual(seen, [True])

    def test_candidate_scene_config_is_adaptive_width_without_invented_fov_or_frame_rect(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            profiles, gen = _profile_fixture(root)
            prof = load_profile(
                "T_S1", profiles_dir=profiles, generated_profiles_dir=gen, repo_root=root
            )
            raw = {"images": [], "spines": [], "particles": [], "animations": [], "warnings": []}
            scene = build_scene_model(
                None,  # type: ignore[arg-type]
                raw,
                {
                    "slug": "T_S1",
                    "skin_key": "T_S1",
                    "runtime": "spine",
                    "control_id": None,
                },
                {},
                _Repo(),
                prof,
                base_dir=Path("."),
            )
            self.assertIs(scene["canvas"]["fitAdaptive"], True)
            self.assertEqual(scene["canvas"]["fitAspect"], "width")
            self.assertNotIn("frameRect", scene["canvas"])
            self.assertEqual(scene["canvas"]["fov"], 75.0)
            self.assertEqual(scene["profile_provenance"]["source"], "generated_candidate")
            self.assertFalse(scene["profile_provenance"]["calibrated"])
            self.assertEqual(scene["unsupported"], [])
            joined = " ".join(scene["warnings"])
            self.assertIn("generated uncalibrated candidate profile", joined)
            self.assertIn("not a manual calibration", joined)

            scene["textures"] = _scene()["textures"]
            # stale extract-time candidate warning with a different path is replaced, not duplicated
            warnings: list[str] = [
                "using generated uncalibrated candidate profile work/old/T_S1.json "
                "(adaptive width framing fitAspect=width; not a manual calibration)"
            ]
            cfg, _ = build_config_document(scene, prof, warnings)
            self.assertEqual(
                sum(
                    1
                    for x in warnings
                    if x.startswith("using generated uncalibrated candidate profile ")
                ),
                1,
            )
            self.assertIs(cfg["fitAdaptive"], True)
            self.assertEqual(cfg["fitAspect"], "width")
            self.assertNotIn("frameRect", cfg)
            self.assertNotIn("minAspect", cfg)
            self.assertNotIn("maxAspect", cfg)
            self.assertEqual(cfg["fov"], 75.0)
            self.assertIn("generated uncalibrated candidate profile", " ".join(warnings))

            # manual profile wins: no candidate warning + no candidate provenance
            manual = profiles / "overrides" / "T_S1.json"
            manual.write_text(
                json.dumps({"skin": "T_S1", "canvas": {"fitAspect": "width"}}),
                encoding="utf-8",
            )
            prof_manual = load_profile(
                "T_S1", profiles_dir=profiles, generated_profiles_dir=gen, repo_root=root
            )
            self.assertEqual(prof_manual["_profile_source"], "manual_profile")
            scene_m = build_scene_model(
                None,  # type: ignore[arg-type]
                raw,
                {"slug": "T_S1", "skin_key": "T_S1", "runtime": "spine", "control_id": None},
                {},
                _Repo(),
                prof_manual,
                base_dir=Path("."),
            )
            self.assertEqual(scene_m["unsupported"], [])
            self.assertNotIn("generated uncalibrated candidate profile", " ".join(scene_m["warnings"]))
            self.assertEqual(scene_m["profile_provenance"]["source"], "manual_profile")

    def test_config_only_framing_is_preserved_canvas_wins_and_invalid_rects_rejected(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            profiles, gen = _profile_fixture(root)
            base_scene = _scene()
            base_scene["canvas"].pop("fitAdaptive", None)
            base_scene["canvas"].pop("frameRect", None)
            profile = {
                "template": {},
                "config": {
                    "fitAdaptive": False,
                    "frameRect": {"x": 10.0, "y": 20.0, "w": 400.0, "h": 225.0},
                    "frameThumbnail": "thumb.png",
                },
            }
            warnings: list[str] = []
            cfg, _ = build_config_document(base_scene, profile, warnings)
            self.assertIs(cfg["fitAdaptive"], False)
            self.assertEqual(
                cfg["frameRect"], {"x": 10.0, "y": 20.0, "w": 400.0, "h": 225.0}
            )
            self.assertEqual(cfg["frameThumbnail"], "thumb.png")
            json.dumps(cfg, allow_nan=False)

            # scene canvas frameRect (and fitAdaptive) takes precedence
            scene2 = json.loads(json.dumps(base_scene))
            scene2["canvas"]["frameRect"] = {"x": 1.0, "y": 2.0, "w": 300.0, "h": 200.0}
            scene2["canvas"]["fitAdaptive"] = True
            cfg2, _ = build_config_document(scene2, profile, [])
            self.assertEqual(
                cfg2["frameRect"], {"x": 1.0, "y": 2.0, "w": 300.0, "h": 200.0}
            )
            self.assertIs(cfg2["fitAdaptive"], True)

            # invalid config frameRect values are rejected, not serialized
            for bad in (
                {"x": float("nan"), "y": 0, "w": 10, "h": 10},
                {"x": 0, "y": float("inf"), "w": 10, "h": 10},
                {"x": 0, "y": 0, "w": 0, "h": 10},
                {"x": 0, "y": 0, "w": 10, "h": -5},
                {"x": True, "y": 0, "w": 10, "h": 10},
            ):
                w: list[str] = []
                cfg_bad, _ = build_config_document(
                    base_scene,
                    {"template": {}, "config": {"fitAdaptive": False, "frameRect": bad}},
                    w,
                )
                self.assertNotIn("frameRect", cfg_bad)
                self.assertTrue(any("invalid config frameRect" in x for x in w))
                json.dumps(cfg_bad, allow_nan=False)
            # scene canvas invalid frameRect also dropped + warned (no NaN leak)
            scene_bad = json.loads(json.dumps(base_scene))
            scene_bad["canvas"]["frameRect"] = {"x": 0, "y": 0, "w": float("inf"), "h": 10}
            w2: list[str] = []
            cfg_bad2, _ = build_config_document(
                scene_bad, {"template": {}, "config": {"frameRect": {"x": 0, "y": 0, "w": 100, "h": 50}}}, w2
            )
            self.assertNotIn("frameRect", cfg_bad2)
            self.assertTrue(any("invalid scene canvas frameRect" in x for x in w2))
            json.dumps(cfg_bad2, allow_nan=False)

    def test_project_manifest_records_profile_and_config_framing(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            profiles, gen = _profile_fixture(root)
            prof = load_profile(
                "T_S1", profiles_dir=profiles, generated_profiles_dir=gen, repo_root=root
            )
            extracted, manifest = _extracted(root)
            out = root / "out"
            result = project_scene(
                _scene(),
                out,
                store=None,
                profile=prof,
                extracted_assets=extracted,
                extracted_manifest=manifest,
                resolve_audio=False,
            )
            cfg = json.loads((out / "assets" / "config.json").read_text(encoding="utf-8"))
            self.assertIs(cfg["fitAdaptive"], True)
            self.assertEqual(cfg["fitAspect"], "width")
            self.assertNotIn("frameRect", cfg)
            saved = json.loads((out / "project_manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(saved["profile"]["source"], "generated_candidate")
            self.assertFalse(saved["profile"]["calibrated"])
            self.assertTrue(saved["profile"]["fingerprint"])
            self.assertEqual(result["profile"]["source"], "generated_candidate")
            self.assertTrue(any("uncalibrated candidate" in w for w in result["warnings"]))


class ShellVerificationTest(unittest.TestCase):
    CURRENT_BUNDLE = (
        b"e.fitAdaptive=!0;e.frameRect=null;"
        b"e.maxFrameRectOf=e.frameBoundsOfBaseLayer=e.resolveFrameRectForViewport=void 0;"
    )
    STALE_BUNDLE = b"e.fitAdaptive=!0;e.frameRect=null;"
    OLD_BUNDLE = b"console.log('old shell without framing');"

    def _shell(self, root: Path, bundle: bytes, *, manifest: dict | None = None, map_doc: dict | None = None) -> Path:
        d = root / "shell"
        d.mkdir(parents=True, exist_ok=True)
        (d / "index.html").write_text("<!doctype html>", encoding="utf-8")
        (d / "bundle.js").write_bytes(bundle)
        if manifest is not None:
            (d / "engine-manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
        if map_doc is not None:
            (d / "bundle.js.map").write_text(json.dumps(map_doc), encoding="utf-8")
        return d

    def test_old_and_stale_shells_fail_with_actionable_errors(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            for bundle, missing in (
                (self.OLD_BUNDLE, "predates"),
                (self.STALE_BUNDLE, "older free-framing build"),
            ):
                d = self._shell(root / bundle.hex()[:6], bundle)
                with self.assertRaises(PipelineError) as ctx:
                    verify_shell(d)
                msg = str(ctx.exception)
                self.assertIn("free-framing", msg)
                self.assertIn("--shell-from dist", msg)
                self.assertIn("npm run build", msg)
            # missing bundle is also actionable, not a silent no-op
            empty = root / "empty"
            empty.mkdir()
            (empty / "index.html").write_text("x", encoding="utf-8")
            with self.assertRaises(PipelineError) as ctx2:
                verify_shell(empty)
            self.assertIn("missing bundle.js", str(ctx2.exception))

    def test_current_bundle_source_map_and_manifest_precedence(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            d = self._shell(root / "cur", self.CURRENT_BUNDLE)
            info = verify_shell(d)
            self.assertTrue(info["free_framing"])
            self.assertEqual(info["verification"], "bundle_symbols")
            self.assertEqual(info["bundle_sha256"], _sha256(self.CURRENT_BUNDLE))

            # A bundle.js.map with frameGeometry source content is accepted too.
            map_dir = root / "map"
            (map_dir).mkdir()
            (map_dir / "index.html").write_text("x", encoding="utf-8")
            (map_dir / "bundle.js").write_bytes(self.OLD_BUNDLE)
            (map_dir / "bundle.js.map").write_text(
                json.dumps(
                    {
                        "sources": ["webpack://x/./src/frameGeometry.ts"],
                        "sourcesContent": [
                            "export const maxFrameRectOf = 1; export function resolveFrameRectForViewport(){}; // fitAdaptive"
                        ],
                    }
                ),
                encoding="utf-8",
            )
            info_map = verify_shell(map_dir)
            self.assertTrue(info_map["free_framing"])
            self.assertEqual(info_map["verification"], "source_map")

            # Manifest is authoritative: false manifest beats current bundle markers.
            bad_manifest_dir = self._shell(
                root / "badmanifest",
                self.CURRENT_BUNDLE,
                manifest={"schema": 1, "capabilities": [], "free_framing": False},
            )
            with self.assertRaises(PipelineError) as ctx:
                verify_shell(bad_manifest_dir)
            self.assertIn("manifest", str(ctx.exception))

            # A true manifest with matching bundle sha is trusted even if the
            # bundle itself has no marker strings (future minifier-safe path).
            trusted = self._shell(
                root / "trusted",
                self.OLD_BUNDLE,
                manifest={
                    "schema": 1,
                    "capabilities": ["free_framing"],
                    "free_framing": True,
                    "shell": {"bundle_sha256": _sha256(self.OLD_BUNDLE)},
                },
            )
            info_trusted = verify_shell(trusted)
            self.assertTrue(info_trusted["free_framing"])
            self.assertEqual(info_trusted["verification"], "manifest")

            # Stale manifest sha is a hard error, not a marker fallback.
            stale_manifest_dir = self._shell(
                root / "stale",
                self.CURRENT_BUNDLE,
                manifest={
                    "schema": 1,
                    "capabilities": ["free_framing"],
                    "shell": {"bundle_sha256": "0" * 64},
                },
            )
            with self.assertRaises(PipelineError) as ctx2:
                verify_shell(stale_manifest_dir)
            self.assertIn("stale", str(ctx2.exception).lower())

    def test_project_shell_copy_verifies_and_writes_reusable_manifest(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            profiles, gen = _profile_fixture(root)
            prof = load_profile(
                "T_S1", profiles_dir=profiles, generated_profiles_dir=gen, repo_root=root
            )
            extracted, manifest = _extracted(root)
            shell = self._shell(root / "newshell", self.CURRENT_BUNDLE)
            out = root / "out"
            out.mkdir()
            (out / "project.json").write_text('{"type":"web","title":"keep-me"}', encoding="utf-8")
            result = project_scene(
                _scene(),
                out,
                store=None,
                profile=prof,
                shell_from=shell,
                extracted_assets=extracted,
                extracted_manifest=manifest,
                resolve_audio=False,
            )
            self.assertTrue((out / "bundle.js").is_file())
            self.assertTrue((out / "index.html").is_file())
            em = json.loads((out / "engine-manifest.json").read_text(encoding="utf-8"))
            self.assertTrue(em["free_framing"])
            self.assertEqual(em["shell"]["bundle_sha256"], _sha256(self.CURRENT_BUNDLE))
            saved = json.loads((out / "project_manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(saved["shell"]["verification"], "bundle_symbols")
            self.assertEqual(result["shell"]["free_framing"], True)
            self.assertEqual(
                json.loads((out / "project.json").read_text(encoding="utf-8"))["title"],
                "keep-me",
            )
            # Reusing the generated project as a shell uses the manifest.
            out2 = root / "out2"
            result2 = project_scene(
                _scene(),
                out2,
                store=None,
                profile=prof,
                shell_from=out,
                extracted_assets=extracted,
                extracted_manifest=manifest,
                resolve_audio=False,
            )
            self.assertEqual(result2["shell"]["verification"], "manifest")

            # Old shell fails and does not create/replace the target project.
            old_shell = self._shell(root / "old", self.OLD_BUNDLE)
            bad_out = root / "bad_out"
            with self.assertRaises(PipelineError):
                project_scene(
                    _scene(),
                    bad_out,
                    store=None,
                    profile=prof,
                    shell_from=old_shell,
                    extracted_assets=extracted,
                    extracted_manifest=manifest,
                    resolve_audio=False,
                )
            self.assertFalse(bad_out.exists())


class ShellResolutionTest(unittest.TestCase):
    def test_default_shell_prefers_dist_then_existing_then_none(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            dist = root / "dist"
            dist.mkdir()
            (dist / "index.html").write_text("x", encoding="utf-8")
            (dist / "bundle.js").write_text("y", encoding="utf-8")
            out = root / "out"
            out.mkdir()
            (out / "index.html").write_text("x", encoding="utf-8")
            (out / "bundle.js").write_text("y", encoding="utf-8")
            ns = argparse.Namespace(shell_from=None)
            old_root = cli.REPO_ROOT
            try:
                cli.REPO_ROOT = root
                self.assertEqual(cli._resolve_shell_from(ns, out), dist)
                (dist / "bundle.js").unlink()
                self.assertEqual(cli._resolve_shell_from(ns, out), out)
                (out / "bundle.js").unlink()
                self.assertIsNone(cli._resolve_shell_from(ns, out))
                explicit = root / "explicit"
                self.assertEqual(
                    cli._resolve_shell_from(
                        argparse.Namespace(shell_from=str(explicit)), out
                    ),
                    str(explicit),
                )
            finally:
                cli.REPO_ROOT = old_root


class BatchIsolationTest(unittest.TestCase):
    def _catalog(self, root: Path) -> Path:
        cat = {
            "skins": [
                {
                    "slug": "A_S1",
                    "skin_key": "A_S1",
                    "runtime": "spine",
                    "has_spine_control": True,
                    "control_id": 1,
                },
                {
                    "slug": "B_S1",
                    "skin_key": "B_S1",
                    "runtime": "spine",
                    "has_spine_control": True,
                    "control_id": 2,
                },
            ]
        }
        p = root / "catalog.json"
        p.write_text(json.dumps(cat), encoding="utf-8")
        return p

    def test_single_override_rejected_for_multiple_batch_targets(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            cat = self._catalog(root)
            ov = root / "override.json"
            ov.write_text("{}", encoding="utf-8")
            out, err = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                code = cli.main(
                    [
                        "batch",
                        "--catalog",
                        str(cat),
                        "--override",
                        str(ov),
                        "--out",
                        str(root / "out"),
                        "--state-dir",
                        str(root / "state"),
                    ]
                )
            self.assertEqual(code, 1)
            msg = err.getvalue()
            self.assertIn("--override", msg)
            self.assertIn("--only", msg)
            self.assertFalse((root / "out").exists())
            self.assertFalse((root / "state").exists())

    def test_single_override_allowed_for_single_target_helper(self):
        one = [{"slug": "A_S1"}]
        two = [{"slug": "A_S1"}, {"slug": "B_S1"}]
        cli._reject_shared_override("x.json", one)
        with self.assertRaises(PipelineError) as ctx:
            cli._reject_shared_override("x.json", two)
        self.assertIn("A_S1", str(ctx.exception))
        self.assertIn("B_S1", str(ctx.exception))


class BatchStateProvenanceTest(unittest.TestCase):
    def test_batch_state_records_candidate_provenance_and_honest_warning(self):
        from tools.asset_pipeline import PIPELINE_VERSION

        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            profiles, gen = _profile_fixture(root)
            selected = {
                "slug": "T_S1",
                "skin_key": "T_S1",
                "runtime": "spine",
                "has_spine_control": True,
                "control_id": 1,
                "display_name": "Test Skin",
            }
            catalog = {
                "skins": [selected],
                "controllers": {"1": {"fields": {}}},
                "actions": {},
            }
            cat_path = root / "catalog.json"
            cat_path.write_text(json.dumps(catalog), encoding="utf-8")
            pkg = root / "extracted" / "T_S1"
            assets_dir = pkg / ASSETS_DIRNAME
            (assets_dir / "voice").mkdir(parents=True)
            (assets_dir / "bg.png").write_bytes(b"PNGDATA")
            (assets_dir / "bubble_frame.png").write_bytes(b"FRAME")
            scene = _scene()
            (pkg / SCENE_FILE).write_text(
                json.dumps({"schema": 1, "selected": selected, "scene": scene}),
                encoding="utf-8",
            )
            manifest = {
                "schema": SCHEMA,
                "pipeline_version": PIPELINE_VERSION,
                "slug": "T_S1",
                "selected": selected,
                "selected_hash": selected_fingerprint(selected),
                "profile_fingerprint": profile_fingerprint(
                    "T_S1",
                    profiles_dir=profiles,
                    generated_profiles_dir=gen,
                    repo_root=root,
                ),
                "resource_root": None,
                "audio_resolved": True,
                "asset_warnings": [],
                "exported": {
                    "textures": ["bg.png"],
                    "spines": [],
                    "particle_textures": [],
                    "theme_assets": ["bubble_frame.png"],
                    "audio": [],
                    "skipped_audio": [],
                    "pointer_trail_textures": [],
                },
                "source_files": {},
            }
            (pkg / MANIFEST_FILE).write_text(json.dumps(manifest), encoding="utf-8")
            out = root / "out"
            state_dir = root / "state"
            stdout, stderr = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                code = cli.main(
                    [
                        "batch",
                        "--catalog",
                        str(cat_path),
                        "--only",
                        "T_S1",
                        "--workers",
                        "1",
                        "--skip-audio",
                        "--no-festival",
                        "--extracted-dir",
                        str(root / "extracted"),
                        "--out",
                        str(out),
                        "--state-dir",
                        str(state_dir),
                        "--profiles-dir",
                        str(profiles),
                        "--generated-profiles-dir",
                        str(gen),
                        "--json",
                    ]
                )
            self.assertEqual(code, 0, stderr.getvalue() + stdout.getvalue())
            state = json.loads((state_dir / "T_S1.json").read_text(encoding="utf-8"))
            self.assertEqual(state["status"], "ok")
            self.assertEqual(state["profile"]["source"], "generated_candidate")
            self.assertFalse(state["profile"]["calibrated"])
            self.assertTrue(state["profile"]["fingerprint"])
            self.assertTrue(any("uncalibrated candidate" in w for w in state["warnings"]))
            project_manifest = json.loads(
                (out / "T_S1" / "project_manifest.json").read_text(encoding="utf-8")
            )
            self.assertEqual(project_manifest["profile"]["source"], "generated_candidate")
            cfg = json.loads((out / "T_S1" / "assets" / "config.json").read_text(encoding="utf-8"))
            self.assertIs(cfg["fitAdaptive"], True)
            self.assertEqual(cfg["fitAspect"], "width")
            self.assertNotIn("frameRect", cfg)
            # candidate persisted only in the generated store
            self.assertTrue((gen / "overrides" / "T_S1.json").is_file())
            self.assertFalse((profiles / "overrides" / "T_S1.json").exists())
            summary = json.loads(stdout.getvalue())
            self.assertEqual(summary["results"][0]["profile_source"], "generated_candidate")
            self.assertFalse(summary["results"][0]["calibrated"])


class MarryAnimationTest(unittest.TestCase):
    def test_explicit_marry_animation_is_used_when_present(self):
        events = [
            {"id": "game:1", "actionId": 1, "animation": "touch1"},
            {"id": "game:2", "actionId": 2, "animation": "greet"},
            {"id": "game:3", "actionId": 3, "animation": "chat"},
        ]
        action_table = {
            1: {"MarryActionState": "touch_marry"},
            2: {"MarryActionState": "greet_marry"},
            3: {"MarryActionState": "chat_marry"},
        }
        skel = {
            "touch1",
            "greet",
            "chat",
            "touch_marry",
            "greet_marry",
            "chat_marry",
        }
        warnings: list[str] = []
        apply_phase_animations(events, action_table, skel, "postMarry", "_marry", warnings)
        self.assertEqual(events[0]["phaseAnimations"], {"postMarry": "touch_marry"})
        # suffix fallback already resolves greet_marry / chat_marry -> no override needed
        self.assertNotIn("phaseAnimations", events[1])
        self.assertNotIn("phaseAnimations", events[2])
        self.assertEqual(warnings, [])
        # all projections resolve -> synthesized family survives (Colcher_S3 case)
        raw = _skel(
            b"touch1",
            b"greet",
            b"chat",
            b"touch_marry",
            b"greet_marry",
            b"chat_marry",
        )
        self.assertEqual(
            _unresolvable_projections(events, raw, "_marry", "postMarry"), []
        )

    def test_explicit_missing_animation_falls_back_to_suffix_heuristic(self):
        events = [{"id": "game:1", "actionId": 1, "animation": "chat"}]
        action_table = {1: {"MarryActionState": "chat_marry"}}
        skel = {"chat", "chat2_marry"}
        warnings: list[str] = []
        apply_phase_animations(events, action_table, skel, "postMarry", "_marry", warnings)
        self.assertEqual(events[0]["phaseAnimations"], {"postMarry": "chat2_marry"})
        self.assertEqual(warnings, [])


class ReviewFollowupTest(unittest.TestCase):
    """Regression tests for review findings in the free-framing/candidate work."""

    def test_profile_canvas_framing_fallback_for_legacy_raw_scene(self):
        legacy_scene = _scene()
        legacy_scene["canvas"] = {
            "width": 1700,
            "height": 750,
            "fov": 59.255924,
            "cameraX": 0.0,
            "fitAspect": "width",
        }
        profile = {
            "template": {},
            "canvas": {
                "fitAdaptive": False,
                "frameRect": {"x": 1, "y": 2, "w": 300, "h": 200},
            },
        }
        warnings: list[str] = []
        cfg, _ = build_config_document(legacy_scene, profile, warnings)
        self.assertIs(cfg["fitAdaptive"], False)
        self.assertEqual(cfg["frameRect"], {"x": 1, "y": 2, "w": 300, "h": 200})

        # invalid profile canvas frameRect is dropped and warned, not serialized
        bad = {
            "template": {},
            "canvas": {"fitAdaptive": False, "frameRect": {"x": 0, "y": 0, "w": 0, "h": 10}},
        }
        w2: list[str] = []
        cfg_bad, _ = build_config_document(legacy_scene, bad, w2)
        self.assertNotIn("frameRect", cfg_bad)
        self.assertTrue(any("invalid profile canvas frameRect" in x for x in w2))
        json.dumps(cfg_bad, allow_nan=False)

    def test_scene_canvas_invalid_frame_rect_warns_at_extract(self):
        warnings: list[str] = []
        out = _scene_canvas(
            {"width": 1700, "height": 750, "frameRect": {"x": 0, "y": 0, "w": float("inf"), "h": 10}},
            1700.0,
            750.0,
            59.255924,
            0.0,
            warnings,
        )
        self.assertNotIn("frameRect", out)
        self.assertTrue(any("invalid scene canvas frameRect" in x for x in warnings))

    def test_project_scene_preserves_we_metadata_without_shell(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            profiles, gen = _profile_fixture(root)
            prof = load_profile(
                "T_S1", profiles_dir=profiles, generated_profiles_dir=gen, repo_root=root
            )
            extracted, manifest = _extracted(root)
            out = root / "out"
            out.mkdir()
            (out / "project.json").write_text(
                '{"type":"web","title":"keep-me"}', encoding="utf-8"
            )
            (out / "preview.jpg").write_bytes(b"PREVIEW")
            project_scene(
                _scene(),
                out,
                store=None,
                profile=prof,
                extracted_assets=extracted,
                extracted_manifest=manifest,
                resolve_audio=False,
            )
            self.assertEqual(
                json.loads((out / "project.json").read_text(encoding="utf-8"))["title"],
                "keep-me",
            )
            self.assertEqual((out / "preview.jpg").read_bytes(), b"PREVIEW")

    def test_unresolvable_projections_suffix_is_case_insensitive(self):
        raw = _skel(b"touch1", b"chat_MARRY")
        events = [{"id": "game:1", "animation": "chat_MARRY", "actionId": 1}]
        self.assertEqual(
            _unresolvable_projections(events, raw, "_marry", "postMarry"), []
        )

    def test_synthesized_family_survives_explicit_marry_without_suffix(self):
        class Repo:
            def get_single(self, name):
                if name == "CfgSoulSpineActionTable.lua":
                    return {1: {"MarryActionState": "touch_final"}}
                return {}

            def lookup_one(self, *_a, **_k):
                return None

        raw_prefab = {
            "images": [],
            "spines": [
                {
                    "node_name": "S",
                    "path": "Root/S",
                    "sda": {"bundle": "b.ab", "pid": 1},
                    "starting_animation": "idle",
                    "ui_x": 0,
                    "ui_y": 0,
                    "wsx": 1,
                }
            ],
            "particles": [],
            "animations": [],
            "warnings": [],
        }
        profile = {
            "canvas": {"width": 1700, "height": 750, "fov": 59.255924, "cameraX": 0.0},
            "calibration": {},
            "template": {},
        }
        events_doc = {
            "schema": 1,
            "events": [
                {
                    "id": "game:1",
                    "actionId": 1,
                    "animation": "touch1",
                    "phase": "postMarry",
                    "on": ["touch"],
                    "kind": "touch",
                }
            ],
            "synthesizedFamily": {"id": "postMarry", "matchSuffix": "_marry"},
            "warnings": [],
        }
        # explicit marry animation does not end with `_marry`
        raw_bytes = _skel(b"idle", b"touch1", b"touch_final")
        with mock.patch(
            "tools.asset_pipeline.adapters.scene_model.build_events",
            return_value=events_doc,
        ), mock.patch(
            "tools.asset_pipeline.adapters.scene_model.describe_sda",
            return_value={
                "skeleton": {"name": "m.skel"},
                "atlas": {"name": "m.atlas"},
                "scale": 0.01,
            },
        ), mock.patch(
            "tools.asset_pipeline.adapters.scene_model.read_skel_bytes",
            return_value=raw_bytes,
        ):
            scene = build_scene_model(
                None,  # type: ignore[arg-type]
                raw_prefab,
                {"slug": "T", "skin_key": "T", "runtime": "spine", "control_id": 1},
                {},
                Repo(),
                profile,
                base_dir=Path("."),
            )
        self.assertIn("synthesizedFamily", scene["events"])
        ev = next(e for e in scene["events"]["events"] if e["id"] == "game:1")
        self.assertEqual(ev.get("phaseAnimations"), {"postMarry": "touch_final"})


class GeneratedCandidateParticleOverrideTest(unittest.TestCase):
    def test_asuna_s6_override_lives_in_manual_profile_not_candidate_generator(self):
        doc = candidate_profile_document("Asuna_S6")
        self.assertNotIn("particleOverrides", doc["calibration"])
        manual = Path(__file__).resolve().parents[1] / "profiles" / "overrides" / "Asuna_S6.json"
        data = json.loads(manual.read_text(encoding="utf-8"))
        po = data["calibration"].get("particleOverrides") or {}
        self.assertEqual(po["particle2_2"]["meshExtendU"], 0.5)
        self.assertNotIn("particleOverrides", candidate_profile_document("T_S1")["calibration"])


if __name__ == "__main__":
    unittest.main()
