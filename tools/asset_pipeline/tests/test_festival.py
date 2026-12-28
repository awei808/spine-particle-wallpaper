"""Offline tests for per-character festival greeting voices (synthetic fixtures)."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from tools.asset_pipeline import PIPELINE_VERSION
from tools.asset_pipeline.adapters import festival as fm
from tools.asset_pipeline.adapters.jsonc import load_jsonc
from tools.asset_pipeline.adapters.we_projector import (
    _scene_available_animations,
    project_scene,
)
from tools.asset_pipeline.extracted import ASSETS_DIRNAME, SCHEMA as EXTRACTED_SCHEMA


def _sound(sid: int, file_name: str, name: str = "问候") -> dict:
    return {"Id": str(sid), "SoundName": name, "FileName": file_name}


def _cv(cid: int, sound_id: int, text: str, text_time: str = "3") -> dict:
    return {
        "Id": str(cid),
        "Text": text,
        "SoundID": str(sound_id),
        "SpineActionName": "",
        "DelayTime": "",
        "TextTime": text_time,
    }


def _manifest_for(root: Path, char_key: str = "Test") -> dict:
    pkg = root / "festival" / char_key
    (pkg / "voice").mkdir(parents=True, exist_ok=True)
    voices = []
    for defn in fm.HOLIDAYS:
        basename = f"{char_key}_{defn['token']}_Greet.ogg"
        data = f"ogg-{defn['key']}".encode("utf-8")
        (pkg / "voice" / basename).write_bytes(data)
        voices.append(
            {
                "holiday": defn["key"],
                "token": defn["token"],
                "display_name": defn["display_name"],
                "sound_id": 1,
                "cv_id": 2,
                "file_name": f"CV/{char_key}/{basename}",
                "basename": basename,
                "file": f"voice/{basename}",
                "text": f"{defn['display_name']}文本",
                "cv_text_time": 3,
                "duration": 1.5,
                "text_time": 4,
                "bundle": "06_sounds/cv/_test.ab",
                "bytes": len(data),
            }
        )
    manifest = {
        "schema": fm.FESTIVAL_SCHEMA,
        "pipeline_version": PIPELINE_VERSION,
        "char_key": char_key,
        "english_names": [char_key],
        "display_names": ["测试角色"],
        "soul_ids": [991],
        "audio_resolved": True,
        "voices": voices,
        "skipped_audio": [],
        "warnings": [],
        "source_files": {},
    }
    (pkg / fm.FESTIVAL_MANIFEST).write_text(
        json.dumps(manifest, ensure_ascii=False), encoding="utf-8"
    )
    return fm.load_festival_manifest(pkg)


class FestivalDiscoveryTest(unittest.TestCase):
    def test_join_sound_cv_with_duplicates_and_catalog_aliases(self):
        sound_rows = [
            _sound(101, "CV/Test/Test_Valentine_Greet.ogg"),
            _sound(102, "CV/Test/Test_Qixi_Greet.ogg"),
            _sound(103, "CV/Test/Test_SpringFestival_Greet.ogg"),
            _sound(104, "CV/Test/Test_Christmas_Greet.ogg"),
            _sound(105, "CV/Test/Test_Valentine_Gift_01.ogg", "送礼"),
            _sound(201, "CV/RubyRose/RubyRose_Valentine_Greet.ogg"),
        ]
        cv_rows = [
            # duplicate CV rows: placeholder "空" first must be skipped
            _cv(1001, 101, "空"),
            _cv(1002, 101, "valentine line"),
            _cv(1003, 102, "qixi line"),
            _cv(1004, 103, "spring line"),
            _cv(1005, 104, "christmas line"),
            _cv(2001, 201, "ruby valentine"),
        ]
        catalog = {
            "souls": {
                "10": {"english_name": "Test", "name": "测试"},
                "11": {"english_name": "Ruby·Rose", "name": "露比"},
            }
        }
        chars = fm.build_festival_characters(sound_rows, cv_rows, resolver=None, catalog=catalog)
        self.assertEqual(set(chars), {"Test", "RubyRose"})
        test = chars["Test"]
        self.assertEqual(
            set(test["voices"]), {"valentine", "qixi", "spring-festival", "christmas"}
        )
        self.assertEqual(test["voices"]["valentine"]["text"], "valentine line")
        self.assertEqual(test["voices"]["valentine"]["cv_id"], 1002)
        self.assertNotIn("gift", str(test["voices"]))
        ruby = chars["RubyRose"]
        self.assertIn("Ruby·Rose", ruby["english_names"])
        self.assertEqual(ruby["soul_ids"], [11])
        # normalized matching maps catalog Ruby·Rose to CV RubyRose
        selected = {"english_name": "Ruby·Rose", "soul_id": 11}
        self.assertIs(fm.find_festival_character(chars, selected), ruby)

    def test_filter_by_skin_and_character_names(self):
        chars = {
            "Asuna": {"char_key": "Asuna", "english_names": ["Asuna"], "display_names": ["星见亚砂"], "soul_ids": [6]},
            "Freesia": {"char_key": "Freesia", "english_names": ["Freesia"], "display_names": ["芙丽希娅"], "soul_ids": [4]},
        }
        catalog = {
            "skins": [
                {"slug": "Asuna_S9", "english_name": "Asuna", "soul_id": 6, "display_name": "星见亚砂·盛夏游乐场", "aliases": ["星见亚砂/盛夏游乐场"]},
                {"slug": "Freesia_S6", "english_name": "Freesia", "soul_id": 4, "display_name": "芙丽希娅·蝶语吟花", "aliases": ["芙丽希娅/蝶语吟花"]},
            ]
        }
        self.assertEqual([c["char_key"] for c in fm.filter_festival_characters(chars, catalog, "Asuna_S9")], ["Asuna"])
        self.assertEqual([c["char_key"] for c in fm.filter_festival_characters(chars, catalog, "星见亚砂/盛夏游乐场")], ["Asuna"])
        self.assertEqual([c["char_key"] for c in fm.filter_festival_characters(chars, catalog, None)], ["Asuna", "Freesia"])


class FestivalProjectionTest(unittest.TestCase):
    def _base_cfg(self) -> dict:
        return {
            "subtitle": {
                "eventFamilies": [
                    {"id": "normal", "label": "普通事件", "fallback": True, "default": True}
                ]
            }
        }

    def test_apply_adds_four_events_audio_and_family(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            manifest = _manifest_for(root)
            assets = root / "assets"
            cfg = self._base_cfg()
            events = [{"id": "game:1", "animation": "greet", "voice": "CV/Test/old.ogg"}]
            exported = {"audio": []}
            warnings: list[str] = []
            ok = fm.apply_festival_voices(
                cfg,
                events,
                manifest,
                assets_dir=assets,
                resolve_audio=True,
                exported=exported,
                warnings=warnings,
            )
            self.assertTrue(ok)
            self.assertEqual(warnings, [])
            self.assertEqual(len(events), 5)
            added = events[1:]
            self.assertEqual(
                [e["id"] for e in added],
                [
                    "custom:valentine-greet",
                    "custom:qixi-greet",
                    "custom:spring-festival-greet",
                    "custom:christmas-greet",
                ],
            )
            self.assertEqual([e["phase"] for e in added], ["festival"] * 4)
            self.assertEqual(added[0]["when"], {"calendar": {"month": 2, "day": 14}})
            self.assertIn("dates", added[1]["when"])
            self.assertEqual(added[2]["pick"]["priority"], 60)
            self.assertEqual(added[0]["pick"]["quota"], {"max": 1, "per": "day"})
            self.assertEqual(added[0]["animation"], "greet")
            self.assertEqual(added[0]["textTime"], 4)
            self.assertEqual(added[0]["voice"], "Test_Valentine_Greet.ogg")
            self.assertEqual(len(exported["audio"]), 4)
            for defn in fm.HOLIDAYS:
                self.assertTrue((assets / "voice" / f"Test_{defn['token']}_Greet.ogg").is_file())
            fams = [f["id"] for f in cfg["subtitle"]["eventFamilies"]]
            self.assertEqual(fams, ["normal", "festival"])
            # re-applying is idempotent: already-covered holidays are not duplicated
            ok2 = fm.apply_festival_voices(
                cfg,
                events,
                manifest,
                assets_dir=assets,
                resolve_audio=True,
                exported=exported,
                warnings=warnings,
            )
            self.assertTrue(ok2)
            self.assertEqual(len(events), 5)
            self.assertEqual(len(exported["audio"]), 4)

    def test_festival_event_prefers_greet_when_skeleton_has_it(self):
        # ① skeleton has `greet`, even if the first greet-kind event plays `chat`.
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            manifest = _manifest_for(root)
            assets = root / "assets"
            cfg = self._base_cfg()
            events = [
                {"id": "game:1", "kind": "greet", "animation": "chat", "voice": "a.ogg"},
            ]
            exported = {"audio": []}
            warnings: list[str] = []
            ok = fm.apply_festival_voices(
                cfg,
                events,
                manifest,
                assets_dir=assets,
                resolve_audio=True,
                exported=exported,
                warnings=warnings,
                available_animations={"greet", "chat"},
            )
            self.assertTrue(ok)
            self.assertEqual([e["animation"] for e in events[len(events) - 4:]], ["greet"] * 4)

    def test_festival_event_falls_back_to_greet_prefix_then_any_greet_event(self):
        # ② skeleton lacks `greet` (e.g. only greet1/greet2) -> first greet-prefixed event.
        # ③ no greet-prefixed animation -> first greet-kind event's animation.
        # ④ no greet event at all -> literal `greet`.
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            manifest = _manifest_for(root)
            assets = root / "assets"
            cfg = self._base_cfg()
            exported = {"audio": []}
            warnings: list[str] = []
            events = [
                {"id": "game:1", "kind": "chat", "animation": "chat", "voice": "a.ogg"},
                {"id": "game:2", "kind": "greet", "animation": "chat", "voice": "b.ogg"},
                {"id": "game:3", "kind": "greet", "animation": "greet1", "voice": "c.ogg"},
                {"id": "game:4", "kind": "greet", "animation": "greet2", "voice": "d.ogg"},
            ]
            ok = fm.apply_festival_voices(
                cfg,
                events,
                manifest,
                assets_dir=assets,
                resolve_audio=True,
                exported=exported,
                warnings=warnings,
                available_animations={"chat", "greet1", "greet2"},
            )
            self.assertTrue(ok)
            self.assertEqual([e["animation"] for e in events[len(events) - 4:]], ["greet1"] * 4)

            no_prefix = [{"id": "game:1", "kind": "greet", "animation": "salute", "voice": "a.ogg"}]
            ok2 = fm.apply_festival_voices(
                cfg,
                no_prefix,
                manifest,
                assets_dir=assets,
                resolve_audio=True,
                exported=exported,
                warnings=warnings,
                available_animations={"salute"},
            )
            self.assertTrue(ok2)
            self.assertEqual(
                [e["animation"] for e in no_prefix[len(no_prefix) - 4:]], ["salute"] * 4
            )

            bare = [{"id": "game:1", "kind": "chat", "animation": "chat", "voice": "a.ogg"}]
            ok3 = fm.apply_festival_voices(
                cfg,
                bare,
                manifest,
                assets_dir=assets,
                resolve_audio=True,
                exported=exported,
                warnings=warnings,
                available_animations={"chat"},
            )
            self.assertTrue(ok3)
            self.assertEqual([e["animation"] for e in bare[1:]], ["greet"] * 4)

    def test_festival_event_uses_the_skins_own_greet_animation(self):
        # Legacy signature without available_animations: greet1/greet2 no `greet`.
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            manifest = _manifest_for(root)
            assets = root / "assets"
            cfg = self._base_cfg()
            events = [
                {"id": "game:1", "kind": "chat", "animation": "chat", "voice": "a.ogg"},
                {"id": "game:2", "kind": "greet", "animation": "greet1", "voice": "b.ogg"},
                {"id": "game:3", "kind": "greet", "animation": "greet2", "voice": "c.ogg"},
            ]
            exported = {"audio": []}
            warnings: list[str] = []
            ok = fm.apply_festival_voices(
                cfg,
                events,
                manifest,
                assets_dir=assets,
                resolve_audio=True,
                exported=exported,
                warnings=warnings,
            )
            self.assertTrue(ok)
            added = events[3:]
            self.assertEqual(len(added), 4)
            self.assertEqual([e["animation"] for e in added], ["greet1"] * 4)
            # and with no greet event at all the old default stays
            bare = [{"id": "game:1", "kind": "chat", "animation": "chat", "voice": "a.ogg"}]
            ok2 = fm.apply_festival_voices(
                cfg,
                bare,
                manifest,
                assets_dir=assets,
                resolve_audio=True,
                exported=exported,
                warnings=warnings,
            )
            self.assertTrue(ok2)
            self.assertEqual([e["animation"] for e in bare[1:]], ["greet"] * 4)

    def test_scene_available_animations_reads_skeleton_files(self):
        with tempfile.TemporaryDirectory() as td:
            assets = Path(td) / "assets"
            assets.mkdir()
            # Spine 3.8 stores animation names as length-prefixed UTF-8 strings.
            (assets / "SoulDress_Test.skel").write_bytes(b"\x06greet\x05chat\x05idle")
            scene = {
                "spines": [
                    {"skeletonFileName": "SoulDress_Test.skel", "animationName": "idle"}
                ]
            }
            events = [{"kind": "greet", "animation": "chat"}]
            available = _scene_available_animations(scene, assets, events)
            self.assertIn("greet", available)
            self.assertIn("chat", available)
            self.assertIn("idle", available)
            self.assertNotIn("greet1", available)

    def test_existing_custom_festival_events_are_kept(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            manifest = _manifest_for(root)
            assets = root / "assets"
            (assets / "voice").mkdir(parents=True)
            events = []
            for defn in fm.HOLIDAYS:
                basename = f"Test_{defn['token']}_Greet.ogg"
                (assets / "voice" / basename).write_bytes(b"existing")
                events.append(
                    {
                        "id": f"custom:s9-{defn['key']}",
                        "phase": "festival",
                        "voice": f"CV/Test/{basename}",
                        "text": "hand-authored",
                    }
                )
            cfg = self._base_cfg()
            cfg["subtitle"]["eventFamilies"].append(
                {"id": "festival", "label": "节日事件", "default": True}
            )
            cfg["subtitle"]["phases"] = ["normal", "festival"]
            exported = {"audio": []}
            warnings: list[str] = []
            ok = fm.apply_festival_voices(
                cfg,
                events,
                manifest,
                assets_dir=assets,
                resolve_audio=True,
                exported=exported,
                warnings=warnings,
            )
            self.assertTrue(ok)
            self.assertEqual(len(events), 4)
            self.assertTrue(all(e["text"] == "hand-authored" for e in events))
            self.assertEqual(
                (assets / "voice" / "Test_Valentine_Greet.ogg").read_bytes(), b"existing"
            )
            self.assertEqual(exported["audio"], [])
            self.assertEqual(cfg["subtitle"]["phases"], ["normal", "festival"])

    def test_partial_coverage_adds_only_missing_holiday(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            manifest = _manifest_for(root)
            assets = root / "assets"
            events = [
                {
                    "id": "custom:valentine-greet",
                    "phase": "festival",
                    "voice": "Test_Valentine_Greet.ogg",
                }
            ]
            cfg = self._base_cfg()
            exported = {"audio": []}
            warnings: list[str] = []
            ok = fm.apply_festival_voices(
                cfg,
                events,
                manifest,
                assets_dir=assets,
                resolve_audio=True,
                exported=exported,
                warnings=warnings,
            )
            self.assertTrue(ok)
            self.assertEqual(len(events), 4)
            self.assertEqual(
                [e["id"] for e in events[1:]],
                [
                    "custom:qixi-greet",
                    "custom:spring-festival-greet",
                    "custom:christmas-greet",
                ],
            )
            # the covered holiday's existing voice is backfilled from the cache
            self.assertTrue((assets / "voice" / "Test_Valentine_Greet.ogg").is_file())
            self.assertEqual(len(exported["audio"]), 4)

    def test_missing_audio_skips_uncovered_event(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            manifest = _manifest_for(root)
            (Path(manifest["_package_dir"]) / "voice" / "Test_Qixi_Greet.ogg").unlink()
            assets = root / "assets"
            cfg = self._base_cfg()
            events = []
            exported = {"audio": []}
            warnings: list[str] = []
            ok = fm.apply_festival_voices(
                cfg,
                events,
                manifest,
                assets_dir=assets,
                resolve_audio=True,
                exported=exported,
                warnings=warnings,
            )
            self.assertFalse(ok)
            self.assertNotIn("custom:qixi-greet", [e["id"] for e in events])
            self.assertEqual(len(events), 3)
            self.assertTrue(any("qixi" in w for w in warnings))

    def test_no_audio_adds_events_without_copying(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            manifest = _manifest_for(root)
            assets = root / "assets"
            cfg = self._base_cfg()
            events = []
            exported = {"audio": []}
            ok = fm.apply_festival_voices(
                cfg,
                events,
                manifest,
                assets_dir=assets,
                resolve_audio=False,
                exported=exported,
                warnings=[],
            )
            self.assertTrue(ok)
            self.assertEqual(len(events), 4)
            self.assertEqual(exported["audio"], [])
            self.assertFalse((assets / "voice").exists())

    def test_project_scene_injects_festival_from_manifest(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            manifest = _manifest_for(root)
            extracted = root / "extracted" / "T_S1" / ASSETS_DIRNAME
            (extracted / "voice").mkdir(parents=True)
            (extracted / "bg.png").write_bytes(b"PNGDATA")
            (extracted / "voice" / "line.ogg").write_bytes(b"OGGDATA")
            extracted_manifest = {
                "schema": EXTRACTED_SCHEMA,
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
            scene = {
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
                "events": {
                    "schema": 1,
                    "events": [{"id": "game:1", "animation": "greet", "voice": "line.ogg"}],
                },
                "warnings": [],
            }
            out = root / "out"
            result = project_scene(
                scene,
                out,
                store=None,
                profile={"template": {}, "canvas": {}},
                extracted_assets=extracted,
                extracted_manifest=extracted_manifest,
                festival_manifest=manifest,
            )
            events = load_jsonc(out / "assets" / "events.jsonc")["events"]
            festival_events = [e for e in events if e.get("phase") == "festival"]
            self.assertEqual(len(festival_events), 4)
            self.assertEqual(len(result["exported"]["audio"]), 5)
            for defn in fm.HOLIDAYS:
                self.assertTrue((out / "assets" / "voice" / f"Test_{defn['token']}_Greet.ogg").is_file())
            cfg = json.loads((out / "assets" / "config.json").read_text(encoding="utf-8"))
            fams = [f["id"] for f in cfg["subtitle"]["eventFamilies"]]
            self.assertIn("festival", fams)


class FestivalCacheValidationTest(unittest.TestCase):
    def test_manifest_lookup_matches_normalized_names_and_soul_ids(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            manifest = _manifest_for(root, "RubyRose")
            manifest["english_names"] = ["RubyRose", "Ruby·Rose"]
            manifest["soul_ids"] = [45]
            manifest["resource_root"] = str(root / "Android")
            pkg = Path(manifest["_package_dir"])
            (pkg / fm.FESTIVAL_MANIFEST).write_text(
                json.dumps({k: v for k, v in manifest.items() if not k.startswith("_")}, ensure_ascii=False),
                encoding="utf-8",
            )
            festival_dir = root / "festival"
            found = fm.find_festival_manifest_for_selected(
                {"english_name": "Ruby·Rose", "soul_id": 999}, festival_dir
            )
            self.assertIsNotNone(found)
            self.assertEqual(found["char_key"], "RubyRose")
            found2 = fm.find_festival_manifest_for_selected(
                {"english_name": "unknown", "soul_id": 45}, festival_dir
            )
            self.assertEqual(found2["char_key"], "RubyRose")

    def test_validate_checks_files_audio_and_source_fingerprints(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            manifest = _manifest_for(root)
            pkg = Path(manifest["_package_dir"])
            raw = {k: v for k, v in manifest.items() if not k.startswith("_")}
            src_root = root / "Android"
            src_file = src_root / "06_sounds/cv/_test.ab"
            src_file.parent.mkdir(parents=True)
            src_file.write_bytes(b"abc")
            st = src_file.stat()
            raw["resource_root"] = str(src_root)
            raw["source_files"] = {
                "06_sounds/cv/_test.ab": {"size": st.st_size, "mtime_ns": st.st_mtime_ns}
            }
            (pkg / fm.FESTIVAL_MANIFEST).write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
            self.assertEqual(fm.validate_festival_package(pkg, root=src_root), (True, "ok"))
            # source changed -> stale
            src_file.write_bytes(b"abcde")
            ok, reason = fm.validate_festival_package(pkg, root=src_root)
            self.assertFalse(ok)
            self.assertIn("source file changed", reason)
            # missing source does not invalidate (offline use)
            src_file.unlink()
            self.assertEqual(fm.validate_festival_package(pkg, root=src_root), (True, "ok"))
            # missing voice file -> invalid
            (pkg / "voice" / "Test_Valentine_Greet.ogg").unlink()
            ok, reason = fm.validate_festival_package(pkg, root=src_root)
            self.assertFalse(ok)
            self.assertIn("voice file missing", reason)
            # pipeline version bump -> invalid
            raw["pipeline_version"] = "old"
            (pkg / fm.FESTIVAL_MANIFEST).write_text(json.dumps(raw, ensure_ascii=False), encoding="utf-8")
            ok, reason = fm.validate_festival_package(pkg, root=None, require_audio=False)
            self.assertFalse(ok)
            self.assertIn("pipeline version", reason)


if __name__ == "__main__":
    unittest.main()
