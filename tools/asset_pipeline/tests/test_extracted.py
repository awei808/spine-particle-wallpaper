"""Offline tests for the persistent extracted-source cache (synthetic fixtures)."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from tools.asset_pipeline import PIPELINE_VERSION
from tools.asset_pipeline.adapters.we_projector import project_scene
from tools.asset_pipeline.extracted import (
    ASSETS_DIRNAME,
    MANIFEST_FILE,
    SCENE_FILE,
    SCHEMA,
    file_fingerprint,
    package_paths,
    profile_fingerprint,
    selected_fingerprint,
    validate_extracted_package,
)


def _write_package(
    pkg_dir: Path,
    *,
    slug: str | None = None,
    selected: dict | None = None,
    profile_fp: str = "fp",
    audio_resolved: bool = True,
    source_files: dict | None = None,
    resource_root: str | None = None,
    pipeline_version: str = PIPELINE_VERSION,
) -> dict:
    selected = selected or {"slug": slug or "Test_S1", "skin_key": slug or "Test_S1", "control_id": 1, "runtime": "spine"}
    slug = slug or str(selected.get("slug") or selected.get("skin_key") or "Test_S1")
    pkg_dir.mkdir(parents=True, exist_ok=True)
    (pkg_dir / ASSETS_DIRNAME).mkdir(exist_ok=True)
    (pkg_dir / SCENE_FILE).write_text(
        json.dumps({"schema": 1, "scene": {"slug": slug}, "selected": selected}),
        encoding="utf-8",
    )
    manifest = {
        "schema": SCHEMA,
        "pipeline_version": pipeline_version,
        "slug": slug,
        "selected": selected,
        "selected_hash": selected_fingerprint(selected),
        "profile_fingerprint": profile_fp,
        "resource_root": resource_root,
        "audio_resolved": audio_resolved,
        "source_files": source_files or {},
        "exported": {
            "textures": [],
            "spines": [],
            "particle_textures": [],
            "theme_assets": [],
            "audio": [],
            "skipped_audio": [],
        },
    }
    (pkg_dir / MANIFEST_FILE).write_text(json.dumps(manifest), encoding="utf-8")
    return manifest


class ExtractedCacheTest(unittest.TestCase):
    def test_profile_fingerprint_tracks_override_and_custom_events(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            profiles = root / "profiles"
            overrides = profiles / "overrides"
            overrides.mkdir(parents=True)
            (profiles / "base.config.template.json").write_text("{}", encoding="utf-8")
            ov = overrides / "T_S1.json"
            ev_dir = root / "work"
            ev_dir.mkdir()
            ev_file = ev_dir / "events.jsonc"
            ev_file.write_text('{"events":[]}', encoding="utf-8")
            ov.write_text(
                json.dumps({"customEventsFrom": "${TEST_EXTRACTED_EV:-work/events.jsonc}"}),
                encoding="utf-8",
            )
            fp1 = profile_fingerprint(
                "T_S1", profiles_dir=profiles, repo_root=root
            )
            ev_file.write_text('{"events":[{"id":"custom:a"}]}', encoding="utf-8")
            fp2 = profile_fingerprint(
                "T_S1", profiles_dir=profiles, repo_root=root
            )
            self.assertNotEqual(fp1, fp2)
            ov.write_text(json.dumps({"skin": "changed"}), encoding="utf-8")
            fp3 = profile_fingerprint(
                "T_S1", profiles_dir=profiles, repo_root=root
            )
            self.assertNotEqual(fp2, fp3)

    def test_validate_package_checks_identity_profile_audio_and_source(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            profiles = root / "profiles"
            (profiles / "overrides").mkdir(parents=True)
            (profiles / "base.config.template.json").write_text("{}", encoding="utf-8")
            selected = {"slug": "T_S1", "skin_key": "T_S1", "control_id": 1, "runtime": "spine"}
            pkg = root / "extracted" / "T_S1"
            source = root / "Android" / "03_prefabs" / "art.ab"
            source.parent.mkdir(parents=True)
            source.write_bytes(b"hello")
            rel = "03_prefabs/art.ab"
            manifest = _write_package(
                pkg,
                selected=selected,
                profile_fp=profile_fingerprint(
                    "T_S1", profiles_dir=profiles, repo_root=root
                ),
                source_files={rel: file_fingerprint(source)},
                resource_root=str(root / "Android"),
            )

            def check(**kw):
                return validate_extracted_package(
                    pkg,
                    slug="T_S1",
                    selected=kw.pop("selected", selected),
                    profiles_dir=profiles,
                    repo_root=root,
                    **kw,
                )

            self.assertEqual(check(), (True, "ok"))
            # changed selection
            other = dict(selected, control_id=2)
            self.assertEqual(check(selected=other), (False, "selected skin changed"))
            # source file updated -> stale
            source.write_bytes(b"hello world")
            valid, reason = check()
            self.assertFalse(valid)
            self.assertIn("source file changed", reason)
            # source unavailable -> cache still usable
            source.unlink()
            self.assertEqual(check(), (True, "ok"))
            # profile changed -> stale
            (profiles / "overrides" / "T_S1.json").write_text('{"skin":"x"}', encoding="utf-8")
            valid, reason = check()
            self.assertFalse(valid)
            self.assertIn("profile/override changed", reason)
            (profiles / "overrides" / "T_S1.json").unlink()
            self.assertEqual(check(), (True, "ok"))
            # audio requirement
            manifest["audio_resolved"] = False
            (pkg / MANIFEST_FILE).write_text(json.dumps(manifest), encoding="utf-8")
            valid, reason = check(require_audio=True)
            self.assertFalse(valid)
            self.assertIn("audio", reason)
            self.assertEqual(check(require_audio=False)[0], True)
            # pipeline version bump
            manifest["pipeline_version"] = "old"
            manifest["audio_resolved"] = True
            (pkg / MANIFEST_FILE).write_text(json.dumps(manifest), encoding="utf-8")
            valid, reason = check()
            self.assertFalse(valid)
            self.assertIn("pipeline version", reason)

            self.assertEqual(package_paths(root / "extracted", "T_S1")["scene"], pkg / SCENE_FILE)


class CachedProjectTest(unittest.TestCase):
    def _scene(self) -> dict:
        return {
            "schema": 1,
            "slug": "T_S1",
            "canvas": {"width": 1700, "height": 750, "fov": 59.25, "fitAspect": "width"},
            "textures": [
                {
                    "texture_name": "bg.png",
                    "width": 100.0,
                    "height": 50.0,
                    "position": {"x": 0.0, "y": 0.0, "z": -10.0},
                }
            ],
            "spines": [],
            "particles": [],
            "events": {"schema": 1, "events": []},
            "warnings": [],
        }

    def test_project_from_extracted_assets_does_not_need_store(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            extracted = root / "extracted" / "T_S1" / ASSETS_DIRNAME
            (extracted / "voice").mkdir(parents=True)
            (extracted / "bg.png").write_bytes(b"PNGDATA")
            (extracted / "voice" / "line.ogg").write_bytes(b"OGGDATA")
            manifest = {
                "schema": SCHEMA,
                "pipeline_version": PIPELINE_VERSION,
                "slug": "T_S1",
                "audio_resolved": True,
                "asset_warnings": [],
                "exported": {
                    "textures": ["bg.png"],
                    "spines": [],
                    "particle_textures": [],
                    "theme_assets": [],
                    "audio": [
                        {
                            "source": "CV/T/line.ogg",
                            "bundle": "b.ab",
                            "file": "voice/line.ogg",
                            "bytes": 7,
                        }
                    ],
                    "skipped_audio": [],
                    "pointer_trail_textures": [],
                },
            }
            out = root / "out"
            result = project_scene(
                self._scene(),
                out,
                store=None,
                profile={"template": {}, "canvas": {}},
                extracted_assets=extracted,
                extracted_manifest=manifest,
            )
            self.assertTrue((out / "assets" / "bg.png").is_file())
            self.assertEqual((out / "assets" / "bg.png").read_bytes(), b"PNGDATA")
            self.assertTrue((out / "assets" / "voice" / "line.ogg").is_file())
            self.assertEqual(result["audio_resolved"], True)
            self.assertEqual(len(result["exported"]["audio"]), 1)
            cfg = json.loads((out / "assets" / "config.json").read_text(encoding="utf-8"))
            self.assertEqual(cfg["meshes"][0]["textureFileName"], "bg.png")
            saved = json.loads((out / "project_manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(saved["exported"]["textures"], 1)
            self.assertEqual(saved["exported"]["audio"], 1)

            # Rebuilding the same project replaces the whole output tree, so a
            # file from a previous scene cannot survive as an orphan asset.
            (out / "assets" / "orphan-from-previous-build.bin").write_bytes(b"stale")
            project_scene(
                self._scene(),
                out,
                store=None,
                profile={"template": {}, "canvas": {}},
                extracted_assets=extracted,
                extracted_manifest=manifest,
            )
            self.assertFalse((out / "assets" / "orphan-from-previous-build.bin").exists())

            # --no-audio: cached voice/bgm are not copied and audio_resolved=False
            out2 = root / "out_no_audio"
            result2 = project_scene(
                self._scene(),
                out2,
                store=None,
                profile={"template": {}, "canvas": {}},
                extracted_assets=extracted,
                extracted_manifest=manifest,
                resolve_audio=False,
            )
            self.assertFalse((out2 / "assets" / "voice" / "line.ogg").exists())
            self.assertEqual(result2["audio_resolved"], False)
            self.assertEqual(result2["exported"]["audio"], [])
            self.assertTrue((out2 / "assets" / "bg.png").is_file())


if __name__ == "__main__":
    unittest.main()
