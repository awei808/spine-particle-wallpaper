"""Offline unit tests for P1 decode / adapters / validate (synthetic fixtures only)."""

from __future__ import annotations

import json
import math
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tools.asset_pipeline.adapters.action_effects import sanitize_particle_name
from tools.asset_pipeline.adapters.events_builder import (
    _expand_env,
    apply_phase_animations,
    build_builtin_events,
    build_events,
    collect_animation_names,
    collect_voice_files,
    load_custom_events,
    load_event_manual_overrides,
    write_events_jsonc,
)
from tools.asset_pipeline.adapters.jsonc import load_jsonc, strip_jsonc
from tools.asset_pipeline.adapters.scene_model import (
    _mount_action_particles,
    _wire_sub_emitters,
    build_scene_model,
)
from tools.asset_pipeline.adapters.we_projector import (
    _build_meshes,
    _clean_particle_model,
    _copy_ui_theme_assets,
)
from tools.asset_pipeline.decode.etc2_clean import (
    clean_etc2_spine_pma_v3,
    cv2_status,
    detect_pma_etc2_atlas,
)
from spine_particle_decoder.particle import (
    _alpha_keys,
    _color_module_cfg,
    _curve,
    _custom_data_cfg,
    _rotation_separate_axes_fields,
    _scalar_curve_value,
    _size_module_cfg,
    _start_color_gradient,
    _start_rotation_3d_fields,
    _texture_st_fields,
    _trail_config,
    _trail_material_fields,
    build_particle_model,
    describe_particle_renderer,
    material_uv_drift_enabled,
    resolve_local_scale,
    shape_box_fields,
)
from tools.asset_pipeline.decode.pointer_textures import resolve_pointer_trail_textures
from spine_particle_decoder.prefab_walk import qmul, qrot, z_deg_of
from tools.asset_pipeline.decode.spine_unit import (
    _varint,
    animation_exists,
    bleed_rgb_into_transparent,
    parse_atlas_pages,
)
from tools.asset_pipeline.validate.golden import compare_golden
from tools.asset_pipeline.validate.skeleton import validate_project


class _Repo:
    def lookup_one(self, prefix: str, key):
        if prefix == "CfgCVTable":
            return {"Id": key, "Text": f"line-{key}", "SoundID": 100, "TextTime": 5}
        if prefix == "CfgSoundTable":
            return {"Id": key, "FileName": "CV/Test/voice.ogg", "Loop": True}
        return None

    def get_single(self, name: str):
        return {}


class JsoncAndEventsTest(unittest.TestCase):
    def test_strip_jsonc_comments_and_trailing_commas(self):
        txt = '{\n  // head\n  "a": 1, /* inline */\n  "b": [1, 2,],\n  "s": "// not comment",\n}\n'
        data = json.loads(strip_jsonc(txt))
        self.assertEqual(data, {"a": 1, "b": [1, 2], "s": "// not comment"})

    def test_custom_events_from_and_roundtrip(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            src = root / "events.jsonc"
            src.write_text(
                '// header\n{"schema":1,"events":[{"id":"game:1","text":"x"},{"id":"custom:a","on":["touch"],"text":"y"},]}\n',
                encoding="utf-8",
            )
            ov = {"customEventsFrom": "events.jsonc"}
            custom = load_custom_events(ov, root)
            self.assertEqual([e["id"] for e in custom], ["custom:a"])
            out = root / "out.jsonc"
            write_events_jsonc(out, custom)
            parsed = load_jsonc(out)
            self.assertEqual(parsed["events"][0]["id"], "custom:a")
            self.assertEqual(parsed["schema"], 1)

    def test_collects(self):
        events = [
            {"animation": "greet", "voice": "CV/A/x.ogg", "variants": [{"animation": "chat", "voice": "y.ogg"}]},
            {"phaseAnimations": {"oath": "greet_marry"}},
        ]
        self.assertEqual(collect_animation_names(events), ["greet", "chat", "greet_marry"])
        self.assertEqual(collect_voice_files(events), ["CV/A/x.ogg", "y.ogg"])

    def test_build_builtin_events(self):
        catalog = {
            "controllers": {
                "604": {
                    "fields": {
                        "MorningGreetings": 64001,
                        "NoonGreetings": 64002,
                        "EveningGreetings": 64003,
                        "StandbyAction": 64004,
                        "TouchFeedback": [64005, 64006],
                    }
                }
            },
            "actions": {
                str(aid): {
                    "animation": "greet" if aid <= 64003 else "chat",
                    "action_name": f"label-{aid}",
                    "cv_id": 1000 + aid,
                }
                for aid in (64001, 64002, 64003, 64004, 64005, 64006)
            },
        }
        events, warnings = build_builtin_events(_Repo(), catalog, 604)
        self.assertEqual(len(events), 6)
        self.assertEqual(warnings, [])
        self.assertEqual(events[0]["id"], "game:64001")
        self.assertEqual(events[0]["on"], ["resume"])
        self.assertEqual(events[0]["when"], {"time": {"start": 5, "end": 12}})
        self.assertEqual(events[0]["text"], "line-65001")
        self.assertEqual(events[0]["voice"], "CV/Test/voice.ogg")
        self.assertEqual(events[0]["textTime"], 5)
        self.assertEqual(events[3]["on"], ["standby"])
        self.assertEqual(events[5]["kind"], "touch")
        self.assertNotIn("when", events[4])


class ParticleMathTest(unittest.TestCase):
    def test_curve_rounding_and_modes(self):
        c = {
            "minMaxState": 1,
            "scalar": 1.0,
            "minScalar": 0.5,
            "maxCurve": {
                "m_Curve": [
                    {"time": 0.1055412, "value": 0.86074316},
                    {"time": 1.0, "value": 1.0},
                ]
            },
            "minCurve": {"m_Curve": []},
        }
        out = _curve(c, 0.0, 0.0)
        self.assertEqual(out["mode"], 1)
        self.assertEqual(out["a"], 1.0)
        self.assertEqual(out["b"], 0.5)
        self.assertEqual(out["keysA"], [[0.105541, 0.860743], [1.0, 1.0]])
        self.assertEqual(out["keysB"], [])
        empty = _curve(None, 2.0, 3.0)
        self.assertEqual(empty, {"mode": 0, "a": 2.0, "b": 3.0, "keysA": [], "keysB": []})

    def test_renderer_stretch_fields(self):
        psr = {
            "m_RenderMode": 1,
            "m_RenderAlignment": 2,
            "m_Pivot": {"x": 0.0, "y": -0.2, "z": 0.0},
            "m_VelocityScale": 0.0,
            "m_LengthScale": -0.699999988079071,
            "m_MinParticleSize": 0.0,
            "m_MaxParticleSize": 10.0,
            "m_SortingFudge": -1.0,
            "m_Flip": {"x": 0.0, "y": 0.0, "z": 0.0},
        }
        rd = describe_particle_renderer(psr)
        self.assertEqual(rd["renderMode"], 1)
        self.assertEqual(rd["alignment"], 2)
        self.assertAlmostEqual(rd["lengthScale"], -0.7, places=6)
        self.assertEqual(rd["velocityScale"], 0.0)
        self.assertEqual(describe_particle_renderer(psr, "alignment_only"), {"alignment": 2})
        # non-numeric stretch values degrade to 0 instead of raising
        bad = dict(psr, m_LengthScale="oops", m_VelocityScale=None)
        rd_bad = describe_particle_renderer(bad)
        self.assertEqual(rd_bad["lengthScale"], 0.0)
        self.assertEqual(rd_bad["velocityScale"], 0.0)
        # billboard configs stay byte-identical to golden (no stretch-only keys)
        bill = describe_particle_renderer(dict(psr, m_RenderMode=0))
        for key in ("velocityScale", "lengthScale"):
            self.assertNotIn(key, bill)

    def test_material_uv_drift_requires_shader_declaration(self):
        self.assertTrue(material_uv_drift_enabled(True, {"uv_t_declared": True}))
        self.assertFalse(material_uv_drift_enabled(True, {"uv_t_declared": False}))
        self.assertFalse(material_uv_drift_enabled(True, {}))
        self.assertFalse(material_uv_drift_enabled(True, None))
        self.assertFalse(material_uv_drift_enabled(False, {"uv_t_declared": True}))

    def test_alpha_keys(self):
        grad = {
            "maxGradient": {
                "m_NumAlphaKeys": 3,
                "atime0": 0,
                "key0": {"a": 0.0},
                "atime1": 32768,
                "key1": {"a": 1.0},
                "atime2": 65535,
                "key2": {"a": 0.0},
            }
        }
        keys = _alpha_keys(grad)
        self.assertEqual(keys[0], [0.0, 0.0])
        self.assertEqual(keys[1][0], round(32768 / 65535, 6))
        self.assertEqual(keys[1][1], 1.0)
        self.assertEqual(keys[2], [1.0, 0.0])
        self.assertEqual(_alpha_keys(None), [[0.0, 1.0], [1.0, 1.0]])


class DamageFreeGeometryTest(unittest.TestCase):
    def test_quat_helpers(self):
        q = (0.0, 0.0, math.sin(math.radians(-13.0)), math.cos(math.radians(-13.0)))
        self.assertAlmostEqual(z_deg_of(q), -26.0, places=6)
        # identity multiply keeps q
        self.assertEqual(qmul((0, 0, 0, 1), q), q)

    def test_animation_exists_length_prefixed(self):
        raw = b"\x00junk" + _varint(len(b"idle") + 1) + b"idle" + b"tail"
        self.assertTrue(animation_exists(raw, "idle"))
        self.assertFalse(animation_exists(raw, "greet"))

    def test_build_meshes_and_clean_particle(self):
        scene = {
            "textures": [
                {
                    "texture_name": "b.png",
                    "width": 10.0,
                    "height": 20.0,
                    "position": {"x": 1.0, "y": 2.0, "z": -10.0},
                    "color": [1, 1, 1, 1],
                }
            ],
            "spines": [
                {
                    "skeletonFileName": "a.skel",
                    "atlasFileName": "a.atlas",
                    "animationName": "idle",
                    "scale": 0.5,
                    "position": {"x": 0.0, "y": 0.0, "z": -5.0},
                }
            ],
            "particles": [
                {
                    "model": {
                        "type": "particle",
                        "name": "p",
                        "position": {"x": 0.0, "y": 0.0, "z": -1.0},
                        "unitScale": 1.0,
                        "meta_only": {"ignored": True},
                    }
                }
            ],
        }
        meshes = _build_meshes(scene)
        self.assertEqual([m["type"] for m in meshes], ["texture", "spine", "particle"])
        self.assertEqual(meshes[0]["textureFileName"], "b.png")
        self.assertEqual(meshes[1]["scale"], 0.5)
        cleaned = _clean_particle_model(scene["particles"][0]["model"])
        self.assertIn("unitScale", cleaned)
        self.assertNotIn("meta_only", cleaned)


class SceneModelProjectionTest(unittest.TestCase):
    def _raw_image(self, seq, name, active, ui_x, ui_y, w, h, order=1):
        return {
            "node_name": f"Image_{seq}",
            "path": f"Root/Layer/Image_{seq}",
            "order": order,
            "dfs": seq,
            "image_seq": seq,
            "active": active,
            "ui_x": ui_x,
            "ui_y": ui_y,
            "ui_w": w,
            "ui_h": h,
            "color": [1, 1, 1, 1],
            "zdeg": 0.0,
            "image_type": 0,
            "border": [0, 0, 0, 0],
            "sprite": {"name": name, "bundle": "b.ab", "pid": 1},
        }

    def test_calibration_include_inactive_and_projection(self):
        raw = {
            "images": [
                self._raw_image(1, "Bg_A", True, 0.0, 192.0, 1700.0, 1558.0),
                self._raw_image(2, "Bg_B", False, 10.0, 20.0, 100.0, 50.0),
                self._raw_image(3, "Bg_C", True, 100.0, 0.0, 200.0, 100.0, order=2),
            ],
            "spines": [],
            "particles": [],
            "animations": [],
            "warnings": [],
        }
        sat = 2.0 * 1520.0 * math.tan(math.radians(59.255924 / 2.0)) / 750.0
        profile = {
            "canvas": {"width": 1700, "height": 750, "fov": 59.255924, "cameraX": -33.96},
            "calibration": {
                "zBase": -1520.0,
                "zStep": 10.0,
                "zLayout": {"mode": "legacy"},
                "designOffset": {"x": -14.731712, "y": 33.6086},
                "origin": {"x": 0.0, "y": 0.0},
                "includeSprites": ["Bg_B"],
                "excludeSprites": [],
            },
            "template": {},
            "_override_path": "x.json",
        }
        scene = build_scene_model(
            store=None,  # type: ignore[arg-type]
            raw_prefab=raw,
            selected={"skin_key": "T", "slug": "T", "runtime": "spine", "control_id": None},
            catalog={},
            repo=_Repo(),
            profile=profile,
            base_dir=Path("."),
        )
        self.assertEqual(len(scene["textures"]), 3)
        by_name = {t["sprite_name"]: t for t in scene["textures"]}
        # sequence 1 -> z -1520; seq 2 -> -1510; seq 3 -> -1500
        self.assertAlmostEqual(by_name["Bg_A"]["position"]["z"], -1520.0)
        self.assertAlmostEqual(by_name["Bg_B"]["position"]["z"], -1510.0)
        self.assertAlmostEqual(by_name["Bg_C"]["position"]["z"], -1500.0)
        exp_x = (0.0 - 14.731712) * sat
        self.assertAlmostEqual(by_name["Bg_A"]["position"]["x"], round(exp_x, 2), places=2)
        self.assertAlmostEqual(by_name["Bg_A"]["width"], round(1700 * sat, 2), places=2)

    def test_exclude_sprites(self):
        raw = {"images": [self._raw_image(1, "Bad", True, 0, 0, 10, 10)], "spines": [], "particles": [], "animations": [], "warnings": []}
        profile = {
            "canvas": {"width": 1700, "height": 750, "fov": 59.255924, "cameraX": 0.0},
            "calibration": {"excludeSprites": ["Bad"]},
            "template": {},
        }
        scene = build_scene_model(
            store=None,  # type: ignore[arg-type]
            raw_prefab=raw,
            selected={"skin_key": "T", "slug": "T", "runtime": "spine", "control_id": None},
            catalog={},
            repo=_Repo(),
            profile=profile,
            base_dir=Path("."),
        )
        self.assertEqual(scene["textures"], [])


class ValidationTest(unittest.TestCase):
    def _write_project(self, root: Path, x: float = 1.0) -> None:
        assets = root / "assets"
        assets.mkdir(parents=True, exist_ok=True)
        cfg = {
            "width": 1700,
            "height": 750,
            "fov": 59.255924,
            "fitAspect": "width",
            "dpr": "auto",
            "antialias": False,
            "touch": {"enabled": True, "zones": []},
            "meshes": [
                {
                    "type": "texture",
                    "textureFileName": "bg.png",
                    "width": 10.0,
                    "height": 10.0,
                    "position": {"x": x, "y": 0.0, "z": -10.0},
                }
            ],
        }
        (assets / "config.json").write_text(json.dumps(cfg), encoding="utf-8")
        write_events_jsonc(assets / "events.jsonc", [{"id": "custom:a", "on": ["touch"], "text": "hi"}])
        (assets / "bg.png").write_bytes(b"\x89PNG\r\n\x1a\n")

    def test_compare_golden_pass_and_diff(self):
        with tempfile.TemporaryDirectory() as td:
            gen = Path(td) / "gen"
            gold = Path(td) / "gold"
            self._write_project(gen, x=1.0)
            self._write_project(gold, x=1.0)
            rep = compare_golden(gen, gold / "assets")
            self.assertTrue(rep["summary"]["ok"], rep["summary"])
            self._write_project(gen, x=2.0)
            rep2 = compare_golden(gen, gold / "assets")
            self.assertFalse(rep2["summary"]["ok"])
            diffs = rep2["meshes"]["texture"]["layers"]["bg.png"]
            self.assertTrue(diffs)

    def test_validate_project_structure(self):
        with tempfile.TemporaryDirectory() as td:
            proj = Path(td) / "p"
            self._write_project(proj)
            rep = validate_project(proj)
            self.assertTrue(rep["ok"], rep["errors"])
            (proj / "assets" / "bg.png").unlink()
            rep2 = validate_project(proj)
            self.assertFalse(rep2["ok"])


class P2EventsAndFamiliesTest(unittest.TestCase):
    def test_marry_actions_families_phase_and_voice_basename(self):
        catalog = {
            "controllers": {
                "1": {
                    "fields": {
                        "TouchFeedback": [100, 200],
                        "MarryAction": [200],
                    }
                }
            },
            "actions": {
                "100": {"animation": "chat", "action_name": "L100", "cv_id": 1100},
                "200": {"animation": "touch1", "action_name": "L200", "cv_id": 1200},
            },
        }
        override = {
            "config": {
                "subtitle": {
                    "eventFamilies": [
                        {"id": "postMarry", "matchSuffix": "_marry"},
                        {"id": "normal", "fallback": True},
                    ]
                }
            },
            "events": {"voiceMode": "basename"},
        }
        doc = build_events(_Repo(), catalog, 1, override, base_dir=Path("."))
        events = {e["id"]: e for e in doc["events"]}
        self.assertEqual(set(events), {"game:100", "game:200"})
        self.assertEqual(events["game:100"]["phase"], "normal")
        self.assertEqual(events["game:100"]["on"], ["touch"])
        self.assertEqual(events["game:100"]["voice"], "voice.ogg")
        self.assertEqual(events["game:200"]["phase"], "postMarry")
        self.assertEqual(events["game:200"]["animation"], "touch1")
        self.assertEqual(doc["warnings"], [])

    def test_phase_animations_picks_marry_suffix_candidate(self):
        events = [
            {"id": "game:1", "actionId": 1, "animation": "chat"},
            {"id": "game:2", "actionId": 2, "animation": "greet"},
        ]
        action_table = {
            1: {"MarryActionState": "Marry"},
            2: {"MarryActionState": "Marry"},
        }
        warnings: list[str] = []
        apply_phase_animations(
            events, action_table, {"chat", "chat2_marry", "greet", "greet_marry"}, "postMarry", "_marry", warnings
        )
        self.assertEqual(events[0]["phaseAnimations"], {"postMarry": "chat2_marry"})
        self.assertNotIn("phaseAnimations", events[1])
        self.assertEqual(warnings, [])

    def test_event_overrides_from_env_expansion_and_labels(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            src = root / "gold.jsonc"
            src.write_text(
                '{"schema":1,"events":[{"id":"game:7","label":"golden-label","note":"n"},{"id":"custom:x","displayName":"D"}]}',
                encoding="utf-8",
            )
            old = __import__("os").environ.get("TEST_GOLD_EVENTS")
            __import__("os").environ["TEST_GOLD_EVENTS"] = str(src)
            try:
                self.assertEqual(_expand_env("${TEST_GOLD_EVENTS:-missing}"), str(src))
                self.assertEqual(_expand_env("${UNSET_X:-fallback}"), "fallback")
                ov = {"eventOverridesFrom": "${TEST_GOLD_EVENTS:-missing}"}
                manual = load_event_manual_overrides(ov, root)
                self.assertEqual(manual["game:7"]["label"], "golden-label")
                self.assertEqual(manual["custom:x"]["displayName"], "D")
            finally:
                if old is None:
                    __import__("os").environ.pop("TEST_GOLD_EVENTS", None)
                else:
                    __import__("os").environ["TEST_GOLD_EVENTS"] = old


class P2ParticleExtendedAndPointerTest(unittest.TestCase):
    def test_extended_curve_and_start_color_helpers(self):
        c = {
            "minMaxState": 1,
            "scalar": 1.0,
            "minScalar": 0.5,
            "maxCurve": {
                "m_Curve": [
                    {"time": 0.0, "value": 0.0, "inSlope": 4.0, "outSlope": 4.0},
                    {"time": 1.0, "value": 1.0, "inSlope": 0.0, "outSlope": 5.0},
                ],
                "m_PreInfinity": 2,
                "m_PostInfinity": 1,
            },
            "minCurve": {"m_Curve": []},
        }
        out = _curve(c, 0.0, 0.0, extended=True)
        self.assertEqual(out["pre"], 2)
        self.assertEqual(out["post"], 1)
        self.assertEqual(out["headSlope"], 4.0)
        self.assertEqual(out["tailSlope"], 5.0)
        self.assertNotIn("pre", _curve(c, 0.0, 0.0))

        grad = _start_color_gradient(
            {
                "minMaxState": 2,
                "minColor": {"r": 0.5, "g": 0.25, "b": 0.0, "a": 0.25},
                "maxColor": {"r": 1.0, "g": 1.0, "b": 1.0, "a": 1.0},
            },
            2,
        )
        self.assertEqual(grad["colorKeys"], [[0.0, [0.5, 0.25, 0.0]], [1.0, [1.0, 1.0, 1.0]]])
        self.assertEqual(grad["alphaKeys"], [[0.0, 0.25], [1.0, 1.0]])
        self.assertEqual(_scalar_curve_value({"minMaxState": 3, "scalar": 6.0, "minScalar": 2.0}), 4.0)
        self.assertEqual(_scalar_curve_value({"minMaxState": 0, "scalar": 5.0}), 5.0)

    def test_trail_config_and_particle_overrides(self):
        trail = _trail_config(
            {
                "TrailModule": {
                    "enabled": True,
                    "lifetime": {"scalar": 0.5},
                    "minVertexDistance": 0.2,
                    "widthOverTrail": {"minMaxState": 3, "scalar": 15.0, "minScalar": 10.0},
                    "textureMode": 0,
                    "colorOverTrail": {
                        "maxGradient": {
                            "m_NumAlphaKeys": 2,
                            "atime0": 0,
                            "key0": {"a": 0.0},
                            "atime1": 65535,
                            "key1": {"a": 1.0},
                        }
                    },
                    "colorOverLifetime": {
                        "maxGradient": {
                            "m_NumAlphaKeys": 2,
                            "atime0": 0,
                            "key0": {"a": 1.0},
                            "atime1": 65535,
                            "key1": {"a": 0.0},
                        }
                    },
                }
            }
        )
        self.assertEqual(trail["lifetime"], 0.5)
        self.assertEqual(trail["width"]["a"], 15.0)
        self.assertEqual(trail["colorOverTrailAlpha"][0], [0.0, 0.0])
        self.assertEqual(trail["colorOverTrailAlpha"][1], [1.0, 1.0])
        self.assertIsNone(_trail_config({"TrailModule": {"enabled": False}}))

    def test_action_effects_name_sanitize(self):
        self.assertEqual(sanitize_particle_name("glow01 (1)"), "glow01_1")
        self.assertEqual(sanitize_particle_name("huaban (2)"), "huaban_2")
        self.assertEqual(sanitize_particle_name("fx_glow 01"), "fx_glow_01")

    def test_pointer_texture_scene_source_and_no_demo_fallback(self):
        profile = {
            "config": {
                "pointerTrail": {
                    "enabled": True,
                    "emitters": [{"textureFileName": "FX_by_trail01.png"}],
                }
            }
        }
        existing = {
            "fx_by_trail01": {"name": "FX_by_trail01", "bundle": "14_effect/ui/batch1.ab", "pid": 123}
        }
        warnings: list[str] = []

        class _NoSourceStore:
            def get(self, rel):
                raise RuntimeError("no source bundle")

        items = resolve_pointer_trail_textures(_NoSourceStore(), profile, existing, [], warnings)
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["source"], "scene_particle")
        self.assertEqual(items[0]["file_name"], "FX_by_trail01.png")
        self.assertEqual(items[0]["bundle"], "14_effect/ui/batch1.ab")
        self.assertEqual(warnings, [])
        # unresolved requests fail loudly and never copy a demo fallback
        warnings2: list[str] = []
        items2 = resolve_pointer_trail_textures(_NoSourceStore(), profile, {}, [], warnings2)
        self.assertEqual(items2, [])
        self.assertEqual(len(warnings2), 1)
        self.assertIn("no fallback copy", warnings2[0])


class P2ProjectionScheduleTest(unittest.TestCase):
    def _img(self, seq, name, order, dfs, active=True, **extra):
        d = {
            "node_name": f"Image_{seq}",
            "path": f"Root/Layer/Image_{seq}",
            "order": order,
            "dfs": dfs,
            "image_seq": seq,
            "active": active,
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
        d.update(extra)
        return d

    def test_draw_schedule_fixed_z_and_particle_overrides(self):
        from unittest import mock

        raw = {
            "images": [
                self._img(1, "Bg_A", 1, 1),
                self._img(2, "Bg_B", 2, 1),
            ],
            "spines": [],
            "particles": [
                {"node_name": "p1", "path": "Root/FX/p1", "order": 1, "dfs": 2, "ui_x": 10.0, "ui_y": 20.0}
            ],
            "animations": [],
            "warnings": [],
        }
        profile = {
            "canvas": {"width": 1700, "height": 750, "fov": 29.990158, "cameraX": 0.0},
            "calibration": {
                "zLayout": {
                    "mode": "draw_schedule",
                    "start": -1440.0,
                    "step": 3.0,
                    "fixedZ": {"texture:Bg_B": -1450.0},
                },
                "particleOverrides": {
                    "_note": "ignored",
                    "p1": {
                        "_note": "manual",
                        "localScale": 0.5,
                        "position": {"x": 9.0, "y": 8.0, "z": -1437.0},
                        "clipToDesignFrame": True,
                    },
                },
            },
            "template": {},
        }
        fake_built = {
            "model": {"type": "particle", "name": "p1", "renderer": {"alignment": 2}, "localScale": 1.0},
            "meta": {},
        }
        with mock.patch(
            "tools.asset_pipeline.adapters.scene_model.build_particle_model",
            return_value=fake_built,
        ):
            scene = build_scene_model(
                store=None,  # type: ignore[arg-type]
                raw_prefab=raw,
                selected={"skin_key": "T", "slug": "T", "runtime": "spine", "control_id": None},
                catalog={},
                repo=_Repo(),
                profile=profile,
                base_dir=Path("."),
            )
        by_tex = {t["sprite_name"]: t for t in scene["textures"]}
        self.assertEqual(by_tex["Bg_A"]["position"]["z"], -1440.0)
        self.assertEqual(by_tex["Bg_B"]["position"]["z"], -1450.0)
        self.assertEqual(len(scene["particles"]), 1)
        p = scene["particles"][0]["model"]
        self.assertEqual(p["localScale"], 0.5)
        self.assertEqual(p["position"], {"x": 9.0, "y": 8.0, "z": -1437.0})
        self.assertIs(p.get("clipToDesignFrame"), True)
        self.assertNotIn("_note", p)

    def test_particle_override_targets_deduplicated_suffix_name(self):
        from unittest import mock

        raw = {
            "images": [],
            "spines": [],
            "particles": [
                {"node_name": "glow", "path": "Root/A/glow", "order": 1, "dfs": 1, "ui_x": 0.0, "ui_y": 0.0},
                {"node_name": "glow", "path": "Root/B/glow", "order": 1, "dfs": 2, "ui_x": 0.0, "ui_y": 0.0},
            ],
            "animations": [],
            "warnings": [],
        }
        profile = {
            "canvas": {"width": 1700, "height": 750, "fov": 59.255924, "cameraX": 0.0},
            "calibration": {
                "particleOverrides": {
                    "glow_2": {"meshExtendU": 0.5},
                }
            },
            "template": {},
        }

        def fake_build(_store, _raw, *_args, **_kw):
            return {
                "model": {"type": "particle", "name": "glow", "renderer": {"renderMode": 4}},
                "meta": {},
            }

        with mock.patch(
            "tools.asset_pipeline.adapters.scene_model.build_particle_model",
            side_effect=fake_build,
        ):
            scene = build_scene_model(
                store=None,  # type: ignore[arg-type]
                raw_prefab=raw,
                selected={"skin_key": "T", "slug": "T", "runtime": "spine", "control_id": None},
                catalog={},
                repo=_Repo(),
                profile=profile,
                base_dir=Path("."),
            )
        ms = [p["model"] for p in scene["particles"]]
        self.assertEqual([m["name"] for m in ms], ["glow", "glow_2"])
        self.assertNotIn("meshExtendU", ms[0])
        self.assertEqual(ms[1].get("meshExtendU"), 0.5)

    def test_uncalibrated_defaults_to_draw_schedule(self):
        from unittest import mock

        raw = {
            "images": [
                self._img(1, "Front", 3, 1),
                self._img(2, "Back", 1, 1),
            ],
            "spines": [],
            "particles": [
                {"node_name": "glow", "path": "Root/A/glow", "order": 1, "dfs": 2, "ui_x": 0.0, "ui_y": 0.0},
                {"node_name": "glow", "path": "Root/B/glow", "order": 2, "dfs": 1, "ui_x": 0.0, "ui_y": 0.0},
            ],
            "animations": [],
            "warnings": [],
        }
        profile = {
            "canvas": {"width": 1700, "height": 750, "fov": 29.990158, "cameraX": 0.0},
            "calibration": {},
            "template": {},
        }

        def fake_particle(_store, raw_pt, *_args, **_kwargs):
            return {
                "model": {
                    "type": "particle",
                    "name": raw_pt["node_name"],
                    "renderer": {"alignment": 2},
                    "localScale": 1.0,
                },
                "meta": {},
            }

        with mock.patch(
            "tools.asset_pipeline.adapters.scene_model.build_particle_model",
            side_effect=fake_particle,
        ):
            scene = build_scene_model(
                store=None,  # type: ignore[arg-type]
                raw_prefab=raw,
                selected={"skin_key": "T", "slug": "T", "runtime": "spine", "control_id": None},
                catalog={},
                repo=_Repo(),
                profile=profile,
                base_dir=Path("."),
            )
        by_tex = {t["sprite_name"]: t for t in scene["textures"]}
        # draw_schedule sorts slots by (order, dfs):
        # Back(1,1) -> -1520, glow/A(1,2) -> -1510, glow/B(2,1) -> -1500, Front(3,1) -> -1490
        self.assertEqual(by_tex["Back"]["position"]["z"], -1520.0)
        self.assertEqual(by_tex["Front"]["position"]["z"], -1490.0)
        # duplicate particle node names must keep distinct z values by path
        particle_z = sorted(p["model"]["position"]["z"] for p in scene["particles"])
        self.assertEqual(particle_z, [-1510.0, -1500.0])

    def test_entity_spine_uses_walk_order_unless_spine_order_override(self):
        raw = {
            "images": [
                self._img(
                    1,
                    "Chair",
                    3,
                    3,
                    node_name="Image_01",
                    path="Point_Root/SoulSpineCell/SpineRoot/SoulDress_Satya/Image_01",
                    from_entity=True,
                ),
            ],
            "spines": [
                {
                    "node_name": "SoulDress_Satya_Person",
                    "path": "Point_Root/SoulSpineCell/SpineRoot/SoulDress_Satya/SoulDress_Satya_Person",
                    "order": 3,
                    "dfs": 4,
                    "ui_x": 0.0,
                    "ui_y": 0.0,
                    "wsx": 0.86,
                    "wsy": 0.86,
                    "from_entity": True,
                    "sda": {"bundle": "b.ab", "pid": 1},
                    "starting_animation": "idle",
                },
                {
                    "node_name": "SoulDress_Satya_Evil",
                    "path": "Point_Root/SoulSpineCell/SpineRoot/SoulDress_Satya/SoulDress_Satya_Evil",
                    "order": 3,
                    "dfs": 5,
                    "ui_x": 0.0,
                    "ui_y": 0.0,
                    "wsx": 0.86,
                    "wsy": 0.86,
                    "from_entity": True,
                    "sda": {"bundle": "b.ab", "pid": 2},
                    "starting_animation": "animation",
                },
            ],
            "particles": [],
            "animations": [],
            "warnings": [],
            "point_root": {"order": 3},
        }

        def fake_describe(_store, _bundle, pid, _cands):
            name = "SoulDress_Satya" if pid == 1 else "SoulDress_Satya_Evil"
            return {
                "scale": 0.01,
                "skeleton": {"name": name + ".skel"},
                "atlas": {"name": name + ".atlas"},
            }

        def build(calibration):
            profile = {
                "canvas": {"width": 1700, "height": 750, "fov": 29.990158, "cameraX": 0.0},
                "calibration": calibration,
                "template": {},
            }
            with mock.patch(
                "tools.asset_pipeline.adapters.scene_model.describe_sda",
                side_effect=fake_describe,
            ), mock.patch(
                "tools.asset_pipeline.adapters.scene_model.read_skel_bytes",
                return_value=b"",
            ), mock.patch(
                "tools.asset_pipeline.adapters.scene_model.animation_exists",
                return_value=True,
            ), mock.patch(
                "tools.asset_pipeline.adapters.scene_model.pick_animation",
                return_value="idle",
            ):
                return build_scene_model(
                    store=None,  # type: ignore[arg-type]
                    raw_prefab=raw,
                    selected={
                        "skin_key": "T",
                        "slug": "T",
                        "runtime": "spine",
                        "control_id": None,
                    },
                    catalog={},
                    repo=_Repo(),
                    profile=profile,
                    base_dir=Path("."),
                )

        # Uncalibrated: keep the walk's global (order, dfs) -> chair (dfs 3)
        # stays behind the character spine (dfs 4), evil spine after it.
        scene = build({})
        by_tex = {t["sprite_name"]: t for t in scene["textures"]}
        by_skel = {s["skeletonFileName"]: s for s in scene["spines"]}
        self.assertLess(
            by_tex["Chair"]["position"]["z"],
            by_skel["SoulDress_Satya.skel"]["position"]["z"],
        )
        self.assertLess(
            by_skel["SoulDress_Satya.skel"]["position"]["z"],
            by_skel["SoulDress_Satya_Evil.skel"]["position"]["z"],
        )

        # Explicit spineOrder still overrides the walk order (calibrated S8).
        scene2 = build(
            {
                "zLayout": {
                    "mode": "draw_schedule",
                    "spineOrder": [
                        "SoulDress_Satya_Evil.skel",
                        "SoulDress_Satya.skel",
                    ],
                }
            }
        )
        by_tex2 = {t["sprite_name"]: t for t in scene2["textures"]}
        by_skel2 = {s["skeletonFileName"]: s for s in scene2["spines"]}
        self.assertLess(
            by_skel2["SoulDress_Satya_Evil.skel"]["position"]["z"],
            by_skel2["SoulDress_Satya.skel"]["position"]["z"],
        )
        self.assertLess(
            by_skel2["SoulDress_Satya.skel"]["position"]["z"],
            by_tex2["Chair"]["position"]["z"],
        )

    def test_mesh_emission_new_fields(self):
        scene = {
            "textures": [
                {
                    "texture_name": "t.png",
                    "width": 2.0,
                    "height": 3.0,
                    "position": {"x": 0.0, "y": 0.0, "z": -1.0},
                    "scaleX": 1,
                    "limitEdge": {"left": 10},
                    "spinDegPerSec": 12.5,
                }
            ],
            "spines": [
                {
                    "skeletonFileName": "s.skel",
                    "atlasFileName": "s.atlas",
                    "animationName": "idle",
                    "scale": 1.0,
                    "position": {"x": 0.0, "y": 0.0, "z": -2.0},
                    "is_main": True,
                    "flip_x": True,
                    "flip_y": False,
                }
            ],
            "particles": [],
        }
        meshes = _build_meshes(scene, {"emitIsCharacter": True})
        tex, spine = meshes
        self.assertEqual(tex["scaleX"], 1)
        self.assertEqual(tex["limitEdge"], {"left": 10})
        self.assertEqual(tex["spinDegPerSec"], 12.5)
        self.assertTrue(spine["flipX"])
        self.assertNotIn("flipY", spine)
        self.assertTrue(spine["isCharacter"])
        no_char = _build_meshes(scene, {"emitIsCharacter": False})[1]
        self.assertNotIn("isCharacter", no_char)
        cleaned = _clean_particle_model(
            {
                "type": "particle",
                "startColorGradient": {"mode": 2},
                "gravityModifier": 0.0,
                "trail": None,
                "autoplay": False,
                "looping": False,
                "fadeBelowDesignFrame": 50,
                "meta_only": 1,
            }
        )
        for key in ("startColorGradient", "gravityModifier", "trail", "autoplay", "looping", "fadeBelowDesignFrame"):
            self.assertIn(key, cleaned)
        self.assertNotIn("meta_only", cleaned)

    def test_ui_theme_asset_copy_and_validation(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td) / "repo"
            assets = Path(td) / "out" / "assets"
            assets.mkdir(parents=True)
            (root / "public" / "assets").mkdir(parents=True)
            (root / "public" / "assets" / "bubble_frame.png").write_bytes(b"png")
            warnings: list[str] = []
            copied = _copy_ui_theme_assets(
                {"subtitle": {"skin": {"image": "bubble_frame.png"}}}, assets, root, warnings
            )
            self.assertEqual(copied, ["bubble_frame.png"])
            self.assertTrue((assets / "bubble_frame.png").is_file())
            self.assertEqual(warnings, [])
            # validation fails when subtitle.skin.image is missing
            (assets / "bubble_frame.png").unlink()
            (assets / "config.json").write_text(
                json.dumps(
                    {
                        "subtitle": {"skin": {"image": "bubble_frame.png"}},
                        "touch": {"enabled": True},
                        "meshes": [],
                    }
                ),
                encoding="utf-8",
            )
            write_events_jsonc(assets / "events.jsonc", [{"id": "custom:a", "on": ["touch"], "text": "x"}])
            rep = validate_project(assets.parent)
            self.assertFalse(rep["ok"])
            self.assertFalse(rep["checks"]["uiSkin"]["exists"])
            self.assertTrue(any("missing UI skin image" in e for e in rep["errors"]))

    def test_ui_theme_asset_falls_back_to_tracked_demo_copy(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td) / "repo"
            assets = Path(td) / "out" / "assets"
            assets.mkdir(parents=True)
            demo_assets = root / "demo" / "S9_盛夏游乐场" / "assets"
            demo_assets.mkdir(parents=True)
            (demo_assets / "bubble_frame.png").write_bytes(b"png")
            warnings: list[str] = []
            copied = _copy_ui_theme_assets(
                {"subtitle": {"skin": {"image": "bubble_frame.png"}}}, assets, root, warnings
            )
            self.assertEqual(copied, ["bubble_frame.png"])
            self.assertTrue((assets / "bubble_frame.png").is_file())
            self.assertEqual(warnings, [])

    def test_validate_missing_subtitle_skin_image(self):
        with tempfile.TemporaryDirectory() as td:
            assets = Path(td) / "proj" / "assets"
            assets.mkdir(parents=True)
            (assets / "config.json").write_text(
                json.dumps(
                    {
                        "subtitle": {"enabled": True, "skin": None},
                        "touch": {"enabled": True},
                        "meshes": [],
                    }
                ),
                encoding="utf-8",
            )
            write_events_jsonc(assets / "events.jsonc", [{"id": "custom:a", "on": ["touch"], "text": "x"}])
            rep = validate_project(assets.parent)
            self.assertFalse(rep["ok"])
            self.assertIn("subtitle.skin.image is missing (subtitle bubble disabled)", rep["errors"])


class SpineAtlasAlphaBleedTest(unittest.TestCase):
    ATLAS = (
        "\nPage.png\n"
        "size: 100,50\n"
        "format: RGBA8888\n"
        "filter: Linear,Linear\n"
        "repeat: none\n"
        "plain\n"
        "  rotate: false\n"
        "  xy: 10, 5\n"
        "  size: 20, 8\n"
        "  orig: 20, 8\n"
        "  offset: 0, 0\n"
        "  index: -1\n"
        "rot90\n"
        "  rotate: true\n"
        "  xy: 40, 10\n"
        "  size: 6, 12\n"
        "  orig: 6, 12\n"
        "  offset: 0, 0\n"
        "  index: -1\n"
        "rot270\n"
        "  rotate: 270\n"
        "  xy: 50, 20\n"
        "  size: 4, 7\n"
        "  orig: 4, 7\n"
        "  offset: 0, 0\n"
        "  index: -1\n"
        "\nPage2.png\n"
        "size: 64,64\n"
        "format: RGBA8888\n"
        "filter: Linear,Linear\n"
        "repeat: none\n"
        "other\n"
        "  rotate: false\n"
        "  xy: 0, 0\n"
        "  size: 8, 8\n"
        "  orig: 8, 8\n"
        "  offset: 0, 0\n"
        "  index: -1\n"
    )

    def test_parse_atlas_pages_rotation_rects(self):
        pages = parse_atlas_pages(self.ATLAS)
        self.assertEqual(len(pages), 2)
        self.assertEqual((pages[0]["name"], pages[0]["width"], pages[0]["height"]), ("Page.png", 100, 50))
        # rotate:true swaps w/h; 270 keeps stored size (Spine TextureAtlas.ts semantics)
        self.assertEqual(pages[0]["regions"], [(10, 5, 20, 8), (40, 10, 12, 6), (50, 20, 4, 7)])
        self.assertEqual(pages[1]["regions"], [(0, 0, 8, 8)])

    def test_bleed_fills_only_transparent_rgb_inside_region(self):
        import numpy as np

        arr = np.zeros((6, 10, 4), dtype=np.uint8)
        arr[1, 1] = (200, 100, 50, 128)
        arr[1, 7] = (0, 0, 255, 255)
        before = arr.copy()
        n = bleed_rgb_into_transparent(arr, [(0, 0, 5, 4)], radius=1)
        self.assertGreater(n, 0)
        # transparent pixel right next to the semi-transparent edge receives its RGB, alpha stays 0
        self.assertEqual(tuple(arr[1, 2, :3]), (200, 100, 50))
        self.assertEqual(int(arr[1, 2, 3]), 0)
        # alpha channel and visible pixels are byte-identical
        self.assertTrue(np.array_equal(arr[:, :, 3], before[:, :, 3]))
        visible = before[:, :, 3] > 0
        self.assertTrue(np.array_equal(arr[:, :, :3][visible], before[:, :, :3][visible]))
        # neighboring region is not touched
        self.assertTrue(np.array_equal(arr[:, 5:], before[:, 5:]))
        # deterministic
        arr2 = before.copy()
        bleed_rgb_into_transparent(arr2, [(0, 0, 5, 4)], radius=1)
        self.assertTrue(np.array_equal(arr, arr2))

    def test_bleed_weights_out_low_alpha_black_texels(self):
        import numpy as np

        arr = np.zeros((5, 5, 4), dtype=np.uint8)
        arr[2, 2] = (240, 220, 200, 255)
        arr[1, 2] = (0, 0, 0, 1)  # un-premultiplied A=1 pixel can quantize to black
        bleed_rgb_into_transparent(arr, [(0, 0, 5, 5)], radius=1)
        # target (2,3) sees both pixels; strong alpha must dominate the average
        self.assertGreater(int(arr[2, 3, 0]), 200)
        self.assertGreater(int(arr[2, 3, 1]), 180)
        self.assertEqual(int(arr[2, 3, 3]), 0)

    def test_bleed_radius_expands_two_pixels(self):
        import numpy as np

        arr = np.zeros((7, 7, 4), dtype=np.uint8)
        arr[3, 3] = (10, 20, 30, 255)
        bleed_rgb_into_transparent(arr, [(0, 0, 7, 7)], radius=2)
        self.assertEqual(tuple(arr[3, 4, :3]), (10, 20, 30))
        self.assertEqual(tuple(arr[3, 5, :3]), (10, 20, 30))
        self.assertEqual(tuple(arr[3, 6, :3]), (0, 0, 0))


class Etc2CleanTest(unittest.TestCase):
    def test_detect_skips_straight_alpha_and_flags_pma_ghosts(self):
        if not cv2_status()[0]:
            self.skipTest("OpenCV (cv2) is not installed")
        import numpy as np

        straight = np.zeros((16, 16, 4), dtype=np.uint8)
        straight[:, :, :3] = 200
        straight[:, :, 3] = 100
        det_straight = detect_pma_etc2_atlas(straight)
        self.assertFalse(det_straight["needs_clean"])
        self.assertTrue(det_straight["is_straight_or_glow"])

        pma = np.zeros((32, 32, 4), dtype=np.uint8)
        pma[0:8, 0:8, :3] = 120  # A=0 ghost texels
        pma[4:24, 4:24, :3] = 255
        pma[4:24, 4:24, 3] = 180  # RGB > A PMA violations
        det_pma = detect_pma_etc2_atlas(pma)
        self.assertTrue(det_pma["needs_clean"])
        self.assertFalse(det_pma["is_straight_or_glow"])

    def test_clean_repairs_pma_violations_and_ghosts(self):
        if not cv2_status()[0]:
            self.skipTest("OpenCV (cv2) is not installed")
        import numpy as np

        pma = np.zeros((32, 32, 4), dtype=np.uint8)
        pma[0:8, 0:8, :3] = 120
        pma[4:24, 4:24, :3] = 255
        pma[4:24, 4:24, 3] = 180
        out, stats = clean_etc2_spine_pma_v3(pma)
        self.assertEqual(out.shape, pma.shape)
        self.assertEqual(stats["new_a0_rgb"], 0)
        self.assertEqual(stats["new_rgb_gt_a"], 0)
        self.assertEqual(int((out[:, :, :3].max(axis=2) > out[:, :, 3]).sum()), 0)
        self.assertTrue(np.all(out[out[:, :, 3] == 0, :3] == 0))


class ScalingModeAndActionMountTest(unittest.TestCase):
    def _legacy_particle(self, **over):
        ps = {
            "scalingMode": 1,
            "EmissionModule": {"enabled": True, "rateOverTime": {"minMaxState": 0, "scalar": 0.0}},
            "InitialModule": {
                "maxNumParticles": 4,
                "startLifetime": {"minMaxState": 0, "scalar": 2.0},
                "startSpeed": {"minMaxState": 0, "scalar": 0.0},
                "startSize": {"minMaxState": 3, "scalar": 10.0, "minScalar": 10.0},
                "startColor": {
                    "minMaxState": 2,
                    "minColor": {"r": 0.1, "g": 0.3, "b": 1.0, "a": 1.0},
                    "maxColor": {"r": 1.0, "g": 1.0, "b": 1.0, "a": 1.0},
                },
            },
            "ShapeModule": {
                "enabled": True,
                "type": 5,
                "m_Scale": {"x": 42.0, "y": 15.0, "z": 1.0},
            },
        }
        raw = {
            "node_name": "glow1",
            "path": "P/glow1",
            "wsx": 0.95,
            "local_scale": [1.0, 1.0, 1.0],
            "ps": ps,
            "psr": {},
            "materials": [{"fid": 0, "pid": 1}],
            "source_bundle": "x.ab",
            "order": 1,
            "dfs": 1,
        }
        raw.update(over)
        return raw

    def test_resolve_local_scale_modes(self):
        raw = {"wsx": 0.95, "local_scale": [1.25, 1.0, 1.0]}
        self.assertEqual(resolve_local_scale(raw, {"scalingMode": 0}), 0.95)
        # Local ignores parent UI/Canvas scale: own scale x 30 design px/world unit
        self.assertAlmostEqual(resolve_local_scale(raw, {"scalingMode": 1}), 37.5)
        self.assertAlmostEqual(resolve_local_scale(raw, {"scalingMode": 1}, 10.0), 12.5)
        # mode=1 without local_scale falls back to own scale 1; mode=2 falls back to wsx
        self.assertEqual(resolve_local_scale({"wsx": 0.95}, {"scalingMode": 1}), 30.0)
        self.assertEqual(resolve_local_scale(raw, {"scalingMode": 2}), 0.95)

    def test_color_module_respect_disabled_flag(self):
        grad = {
            "maxGradient": {
                "m_NumAlphaKeys": 2,
                "atime0": 0,
                "key0": {"a": 0.0},
                "atime1": 65535,
                "key1": {"a": 1.0},
            }
        }
        disabled = {"enabled": False, "gradient": grad}
        enabled = {"enabled": True, "gradient": grad}
        self.assertEqual(_color_module_cfg(disabled, False)["alphaSource"], "constant")
        self.assertEqual(
            _color_module_cfg(disabled, False, respect_disabled=True)["alphaSource"],
            "disabled",
        )
        self.assertEqual(
            _color_module_cfg(enabled, False, respect_disabled=True)["alphaSource"],
            "colorModule",
        )

    def test_shape_box_fields(self):
        box = {"enabled": True, "type": 5, "m_Scale": {"x": 42.0, "y": 15.0, "z": 1.0}}
        self.assertEqual(shape_box_fields(box), {"boxX": 42.0, "boxY": 15.0})
        cone_scaled = {
            "enabled": True,
            "type": 4,
            "m_Scale": {"x": 1.5, "y": 1.5, "z": 1.0},
        }
        self.assertEqual(shape_box_fields(cone_scaled), {"boxX": 1.5, "boxY": 1.5})
        # default unit-scale non-box/cvn shapes stay untouched for S9 golden
        self.assertEqual(
            shape_box_fields({"enabled": True, "type": 10, "m_Scale": {"x": 1.0, "y": 1.0}}),
            {},
        )
        # missing m_Scale must not emit a collapsed (1,0) box
        self.assertEqual(shape_box_fields({"enabled": True, "type": 10}), {})
        self.assertEqual(shape_box_fields({"enabled": True, "type": 10}, shape_box_fields_all=True), {})
        self.assertEqual(
            shape_box_fields({"enabled": True, "type": 5, "m_Scale": {"x": 3.0}}),
            {"boxX": 3.0, "boxY": 1.0},
        )
        ext = shape_box_fields(
            dict(cone_scaled, m_Position={"x": 2.0, "y": 3.0}, m_Rotation={"z": 45.0}),
            extended=True,
        )
        self.assertEqual(
            ext,
            {"boxX": 1.5, "boxY": 1.5, "offsetX": 2.0, "offsetY": 3.0, "rotZ": 45.0},
        )

    def test_legacy_particle_emits_gradient_shape_and_local_scaling(self):
        from unittest import mock

        mat = {
            "name": "m",
            "main_tex": {"name": "FX_glow102_add"},
            "mask_tex": None,
            "additive": True,
            "alphe": 1.5,
            "drift_x": 0.0,
            "drift_y": 0.0,
            "uv_t_declared": False,
        }
        store = mock.Mock()
        store.get.return_value = object()
        with mock.patch(
            "spine_particle_decoder.particle.describe_material",
            return_value=mat,
        ):
            built = build_particle_model(store, self._legacy_particle(), [], extended=False)
            built_resp = build_particle_model(
                store,
                self._legacy_particle(),
                [],
                extended=False,
                respect_color_module_enabled=True,
            )
        self.assertIsNotNone(built)
        model = built["model"]
        self.assertEqual(model["localScale"], 30.0)
        self.assertEqual(model["shape"]["boxX"], 42.0)
        self.assertEqual(model["shape"]["boxY"], 15.0)
        self.assertEqual(model["startColorGradient"]["mode"], 2)
        self.assertEqual(model["startColorGradient"]["colorKeys"][0], [0.0, [0.1, 0.3, 1.0]])
        self.assertEqual(model["startColorGradient"]["colorKeys"][1], [1.0, [1.0, 1.0, 1.0]])
        self.assertEqual(built["meta"]["scaling_mode"], 1)
        self.assertEqual(model["colorModule"]["alphaSource"], "constant")
        self.assertEqual(built_resp["model"]["colorModule"]["alphaSource"], "disabled")

    def test_mount_action_particles_point_root(self):
        root = {
            "x": 191.689,
            "y": -720.942,
            "sx": 0.0858727,
            "sy": 0.0858727,
            "wq": [0.0, 0.0, 0.0, 1.0],
        }
        particles = [
            {
                "model": {"localScale": 30.0},
                "meta": {"ui_x": -541.0, "ui_y": 8367.0, "scaling_mode": 1},
            },
            {
                "model": {"localScale": 1.0},
                "meta": {"ui_x": -541.0, "ui_y": 8486.0, "scaling_mode": 0},
            },
        ]
        self.assertTrue(_mount_action_particles(particles, root, 1700.0, 750.0))
        self.assertAlmostEqual(particles[0]["meta"]["ui_x"], 145.232, places=2)
        self.assertAlmostEqual(particles[0]["meta"]["ui_y"], -2.445, places=2)
        self.assertAlmostEqual(particles[1]["meta"]["ui_y"], 7.773, places=2)
        # Local scaling keeps its own 30x scale; Hierarchy inherits mount scale
        self.assertEqual(particles[0]["model"]["localScale"], 30.0)
        self.assertAlmostEqual(particles[1]["model"]["localScale"], 0.0858727, places=6)
        # Since 2026-12-19 in-frame action prefabs are mounted as well: the game
        # parents every action FX to the entity's Point_Root (Benten_S2: effect
        # root scale 9.879 x Point_Root 0.10122 == 1.0), so "already in frame"
        # was never a reason to skip the mount.  The legacy heuristic stays
        # selectable (S6's calibrated golden pins actionEffectMount).
        in_frame = [
            {
                "model": {"localScale": 30.0},
                "meta": {"ui_x": 129.0, "ui_y": 428.0, "scaling_mode": 0},
            }
        ]
        legacy = [
            {
                "model": {"localScale": 30.0},
                "meta": {"ui_x": 129.0, "ui_y": 428.0, "scaling_mode": 0},
            }
        ]
        self.assertFalse(
            _mount_action_particles(legacy, root, 1700.0, 750.0, mode="outOfFrameOnly")
        )
        self.assertEqual(legacy[0]["meta"]["ui_y"], 428.0)
        self.assertTrue(_mount_action_particles(in_frame, root, 1700.0, 750.0))
        self.assertAlmostEqual(in_frame[0]["meta"]["ui_x"], 191.689 + 129.0 * 0.0858727, places=2)
        self.assertAlmostEqual(in_frame[0]["meta"]["ui_y"], -720.942 + 428.0 * 0.0858727, places=2)
        self.assertAlmostEqual(in_frame[0]["model"]["localScale"], 30.0 * 0.0858727, places=6)

        # outOfFrameOnly keeps the legacy per-effect_prefab group decision: a
        # prefab is mounted only when its root sits outside the design frame
        mixed = [
            {
                "model": {"localScale": 1.0},
                "meta": {"ui_x": 10.0, "ui_y": 20.0, "effect_prefab": "InFrame", "scaling_mode": 0},
            },
            {
                "model": {"localScale": 1.0},
                "meta": {"ui_x": 0.0, "ui_y": 5000.0, "effect_prefab": "Local", "scaling_mode": 0},
            },
        ]
        self.assertTrue(
            _mount_action_particles(mixed, root, 1700.0, 750.0, mode="outOfFrameOnly")
        )
        self.assertEqual(mixed[0]["meta"]["ui_x"], 10.0)
        self.assertEqual(mixed[0]["meta"]["ui_y"], 20.0)
        self.assertNotIn("mounted_point_root", mixed[0]["meta"])
        self.assertTrue(mixed[1]["meta"].get("mounted_point_root"))
        # default: both prefabs follow the entity's Point_Root
        always = [
            {
                "model": {"localScale": 1.0},
                "meta": {"ui_x": 10.0, "ui_y": 20.0, "effect_prefab": "InFrame", "scaling_mode": 0},
            }
        ]
        self.assertTrue(_mount_action_particles(always, root, 1700.0, 750.0))
        self.assertAlmostEqual(always[0]["meta"]["ui_x"], 191.689 + 10.0 * 0.0858727, places=4)
        self.assertAlmostEqual(always[0]["meta"]["ui_y"], -720.942 + 20.0 * 0.0858727, places=4)

        # Point Z rotation rotates position and non-quat orientation
        half = math.sin(math.radians(45.0))
        rot_root = {
            "x": 100.0,
            "y": 50.0,
            "sx": 2.0,
            "sy": 1.0,
            "wq": [0.0, 0.0, half, half],
        }
        rotated = [
            {
                "model": {"localScale": 1.0, "nodeRotZ": 15.0},
                "meta": {"ui_x": 0.0, "ui_y": 1000.0, "effect_prefab": "R", "scaling_mode": 0},
            },
            {
                "model": {
                    "localScale": 30.0,
                    "nodeRotZ": 0.0,
                    "nodeQuat": [0.0, 0.0, 0.0, 1.0],
                    "emitDir": [0.0, 1.0],
                },
                "meta": {"ui_x": 0.0, "ui_y": 1000.0, "effect_prefab": "R", "scaling_mode": 1},
            },
        ]
        self.assertTrue(_mount_action_particles(rotated, rot_root, 1700.0, 750.0))
        self.assertAlmostEqual(rotated[0]["meta"]["ui_x"], -900.0, places=4)
        self.assertAlmostEqual(rotated[0]["meta"]["ui_y"], 50.0, places=4)
        self.assertEqual(rotated[0]["model"]["nodeRotZ"], 105.0)
        # hierarchy scale uses mean(|sx|,|sy|) = 1.5
        self.assertAlmostEqual(rotated[0]["model"]["localScale"], 1.5, places=6)
        self.assertEqual(rotated[1]["model"]["localScale"], 30.0)
        self.assertAlmostEqual(rotated[1]["model"]["nodeQuat"][2], half, places=6)
        self.assertAlmostEqual(rotated[1]["model"]["emitDir"][0], -1.0, places=5)
        self.assertAlmostEqual(rotated[1]["model"]["emitDir"][1], 0.0, places=5)

        # out-of-frame FX with no Point_Root warns instead of silently dropping
        warn: list[str] = []
        self.assertFalse(
            _mount_action_particles(
                [{"model": {"localScale": 1.0}, "meta": {"ui_x": 0.0, "ui_y": 9000.0, "effect_prefab": "X"}}],
                None,
                1700.0,
                750.0,
                warn,
            )
        )
        self.assertTrue(any("Point_Root" in w for w in warn))


class ParticleTextureTransformTest(unittest.TestCase):
    def test_non_default_st_and_identity_omitted(self):
        self.assertEqual(
            _texture_st_fields({"scale": [1.0, 1.0], "offset": [0.0, 0.0]}, "texture"), {}
        )
        self.assertEqual(
            _texture_st_fields({"scale": [5.0, 1.0], "offset": [0.0, 0.0]}, "texture"),
            {"textureUvScale": [5.0, 1.0]},
        )
        self.assertEqual(
            _texture_st_fields({"scale": [1.0, -1.0], "offset": [0.0, -0.01]}, "mask"),
            {"maskUvScale": [1.0, -1.0], "maskUvOffset": [0.0, -0.01]},
        )
        self.assertEqual(_texture_st_fields(None, "mask"), {})

    def test_projector_keeps_texture_transform_fields(self):
        model = {
            "type": "particle",
            "name": "yu02",
            "textureUvScale": [-2.5, 1.0],
            "maskUvScale": [1.0, -1.0],
            "maskUvOffset": [0.0, -0.01],
        }
        clean = _clean_particle_model(model)
        self.assertEqual(clean["textureUvScale"], [-2.5, 1.0])
        self.assertEqual(clean["maskUvScale"], [1.0, -1.0])
        self.assertEqual(clean["maskUvOffset"], [0.0, -0.01])


class BatchTargetTest(unittest.TestCase):
    def test_groups_slug_and_picks_spine(self):
        from tools.asset_pipeline.cli import _batch_targets

        catalog = {
            "skins": [
                {
                    "skin_key": "T_S9",
                    "slug": "T_S9",
                    "dress_id": 2,
                    "runtime": "live2d",
                    "control_id": 1,
                    "has_spine_control": True,
                    "display_name": "角色·皮肤",
                    "aliases": ["角色/皮肤"],
                    "missing_bundles": [],
                },
                {
                    "skin_key": "T_S9",
                    "slug": "T_S9",
                    "dress_id": 1,
                    "runtime": "spine",
                    "control_id": 1,
                    "has_spine_control": True,
                    "display_name": "角色·皮肤",
                    "aliases": ["角色/皮肤"],
                    "missing_bundles": [],
                },
            ]
        }
        targets = _batch_targets(catalog, "角色/皮肤")
        self.assertEqual(len(targets), 1)
        self.assertEqual(targets[0]["dress_id"], 1)
        self.assertEqual(targets[0]["runtime"], "spine")


class P1ParticleFieldsTest(unittest.TestCase):
    """Focused synthetic coverage for P1 particle decoder/projection fields."""

    def _raw(self, **ps_over):
        ps = {
            "scalingMode": 0,
            "EmissionModule": {
                "enabled": True,
                "rateOverTime": {"minMaxState": 0, "scalar": 1.0},
            },
            "InitialModule": {
                "enabled": True,
                "maxNumParticles": 8,
                "startLifetime": {"minMaxState": 0, "scalar": 1.0},
                "startSpeed": {"minMaxState": 0, "scalar": 0.0},
                "startSize": {"minMaxState": 0, "scalar": 1.0},
                "startRotation": {"minMaxState": 0, "scalar": 0.0},
                "startColor": {
                    "minMaxState": 0,
                    "maxColor": {"r": 1, "g": 1, "b": 1, "a": 1},
                },
            },
            "ShapeModule": {"enabled": True, "type": 10},
        }
        ps.update(ps_over)
        return {
            "node_name": "p",
            "path": "Root/P",
            "wsx": 1.0,
            "local_scale": [1.0, 1.0, 1.0],
            "wq": (0.0, 0.0, 0.0, 1.0),
            "lq": (0.0, 0.0, 0.0, 1.0),
            "ps": ps,
            "ps_pid": 777,
            "psr": {},
            "materials": [{"fid": 0, "pid": 1}],
            "source_bundle": "x.ab",
        }

    def _build(self, raw, **kw):
        mat = {
            "name": "m",
            "main_tex": {"name": "T"},
            "mask_tex": None,
            "additive": False,
            "alphe": 1.0,
            "drift_x": 0.0,
            "drift_y": 0.0,
            "uv_t_declared": False,
        }
        store = mock.Mock()
        store.get.return_value = object()
        with mock.patch(
            "spine_particle_decoder.particle.describe_material",
            return_value=mat,
        ):
            return build_particle_model(store, raw, [], **kw)

    def test_emit_dir_uses_full_node_quaternion_projection(self):
        # Lilyiro_S5 hudie: 3D-tilted node quaternion. Local +Z projects to the
        # screen as right/slightly-down, NOT the legacy Euler-Z up-right axis.
        q = (-0.056619015, -0.732950091, 0.093374789, -0.671460867)
        raw = self._raw(ShapeModule={"enabled": False, "type": 8})
        raw["wq"] = q
        raw["lq"] = q
        model = self._build(raw, extended=False)["model"]
        self.assertAlmostEqual(model["emitDir"][0], 0.976919, places=6)
        self.assertAlmostEqual(model["emitDir"][1], -0.213612, places=6)
        self.assertEqual(model["nodeQuat"], list(q))

        # Golden-family quaternion (Rz * Rx(-90): local +Z in screen plane)
        # keeps its byte-identical legacy emitDir.
        qq = (-0.688988745, 0.159042597, -0.159042597, 0.688988745)
        raw2 = self._raw(ShapeModule={"enabled": False, "type": 8})
        raw2["wq"] = qq
        raw2["lq"] = qq
        m2 = self._build(raw2, extended=False)["model"]
        self.assertEqual(m2["emitDir"], [0.438314, 0.898822])

        # Pure-Z rotation has no XY projection of local +Z: keep legacy [0,1]
        # and omit nodeQuat for disabled shapes (S6/S8 golden compatibility).
        half = math.sin(math.radians(-13.0))
        raw3 = self._raw(ShapeModule={"enabled": False, "type": 8})
        raw3["wq"] = (0.0, 0.0, half, math.cos(math.radians(-13.0)))
        raw3["lq"] = raw3["wq"]
        m3 = self._build(raw3, extended=False)["model"]
        self.assertEqual(m3["emitDir"], [0.0, 1.0])
        self.assertNotIn("nodeQuat", m3)
        self.assertAlmostEqual(m3["nodeRotZ"], -26.0, places=5)

    def test_helpers_decode_p1_fields_and_defaults_stay_legacy(self):
        self.assertEqual(
            set(_size_module_cfg({"enabled": False, "separateAxes": True}, False)),
            {"enabled", "curve"},
        )
        size = _size_module_cfg(
            {
                "enabled": True,
                "separateAxes": True,
                "curve": {"minMaxState": 0, "scalar": 1.0},
                "y": {"minMaxState": 0, "scalar": 2.0},
                "z": {"minMaxState": 0, "scalar": 3.0},
            },
            False,
        )
        self.assertEqual((size["separateAxes"], size["y"]["a"], size["z"]["a"]), (True, 2.0, 3.0))
        self.assertEqual(
            _rotation_separate_axes_fields(
                {"enabled": False, "separateAxes": True, "x": {}}, False
            ),
            {},
        )
        rot = _rotation_separate_axes_fields(
            {
                "enabled": True,
                "separateAxes": True,
                "x": {"minMaxState": 0, "scalar": 0.25},
                "y": {"minMaxState": 0, "scalar": 0.5},
            },
            False,
        )
        self.assertEqual((rot["rotationSeparateAxes"], rot["rotationCurveX"]["a"], rot["rotationCurveY"]["a"]), (True, 0.25, 0.5))
        r3d = _start_rotation_3d_fields(
            {
                "rotation3D": True,
                "startRotation": {"minMaxState": 0, "scalar": 0.2},
                "startRotationX": {"minMaxState": 0, "scalar": 1.2},
                "startRotationY": {"minMaxState": 0, "scalar": -0.4},
            },
            False,
        )
        self.assertEqual(r3d["startRotationZ"]["a"], 0.2)
        self.assertEqual((r3d["startRotationX"]["a"], r3d["startRotationY"]["a"]), (1.2, -0.4))
        self.assertEqual(_start_rotation_3d_fields({}, False), {})

        trail = _trail_config(
            {
                "TrailModule": {
                    "enabled": True,
                    "textureMode": 2,
                    "ratio": 0.0,
                    "worldSpace": True,
                    "dieWithParticles": False,
                    "sizeAffectsWidth": True,
                    "inheritParticleColor": False,
                }
            }
        )
        self.assertEqual(trail["textureMode"], 2)
        self.assertEqual(trail["ratio"], 0.0)
        self.assertTrue(trail["worldSpace"])
        self.assertFalse(trail["dieWithParticles"])
        self.assertTrue(trail["sizeAffectsWidth"])
        self.assertFalse(trail["inheritParticleColor"])
        default_trail = _trail_config({"TrailModule": {"enabled": True}})
        for key in ("ratio", "worldSpace", "dieWithParticles", "sizeAffectsWidth", "inheritParticleColor"):
            self.assertNotIn(key, default_trail)

        legacy_cd = _custom_data_cfg(
            {
                "enabled": True,
                "mode0": 1,
                "mode1": 0,
                "vectorComponentCount0": 4,
                "vectorComponentCount1": 4,
                "vector0_0": {"minMaxState": 1, "scalar": 1.0, "maxCurve": {"m_Curve": []}},
            },
            {"offon": 1.0},
            False,
        )
        self.assertEqual(set(legacy_cd), {"enabled", "offon", "curve"})
        cd = _custom_data_cfg(
            {
                "enabled": True,
                "mode0": 1,
                "mode1": 1,
                "vectorComponentCount0": 4,
                "vectorComponentCount1": 4,
                "vector0_0": {"minMaxState": 0, "scalar": 0.5},
                "vector0_1": {"minMaxState": 0, "scalar": 0.07},
                "vector1_0": {"minMaxState": 0, "scalar": 1.14},
            },
            {"offon": 0.0},
            False,
        )
        self.assertEqual(cd["componentCounts"], [4, 4])
        self.assertEqual(cd["modes"], [1, 1])
        self.assertEqual(set(cd["vectors"]), {"vector0_0", "vector0_1", "vector1_0"})

    def test_build_particle_model_p1_fields_and_default_preservation(self):
        from types import SimpleNamespace
        ps101 = SimpleNamespace(
            path_id=101, type=SimpleNamespace(name="ParticleSystem")
        )
        go201 = SimpleNamespace(path_id=201)

        def fake_resolve(_store, bundle, env, pptr, _cands):
            pid = int((pptr or {}).get("m_PathID", 0) or 0)
            if pid == 101:
                return ps101, bundle, env
            if pid == 201:
                return go201, bundle, env
            return None, None, None

        def fake_read(obj):
            if obj is ps101:
                return {"m_GameObject": {"m_PathID": 201}}
            if obj is go201:
                return {"m_Name": "SubEmitter0"}
            return {}

        raw = self._raw(
            SizeModule={
                "enabled": True,
                "separateAxes": True,
                "curve": {"minMaxState": 0, "scalar": 1.0},
                "y": {"minMaxState": 0, "scalar": 2.0},
                "z": {"minMaxState": 0, "scalar": 3.0},
            },
            RotationModule={
                "enabled": True,
                "separateAxes": True,
                "curve": {"minMaxState": 0, "scalar": 0.3},
                "x": {"minMaxState": 0, "scalar": 0.1},
                "y": {"minMaxState": 0, "scalar": 0.2},
            },
            ringBufferMode=2,
            ringBufferLoopRange={"x": 0.25, "y": 0.75},
            cullingMode=3,
            moveWithTransform=1,
            TrailModule={
                "enabled": True,
                "textureMode": 1,
                "worldSpace": True,
                "inheritParticleColor": False,
            },
            CustomDataModule={
                "enabled": True,
                "mode0": 1,
                "mode1": 0,
                "vectorComponentCount0": 4,
                "vectorComponentCount1": 4,
                "vector0_0": {"minMaxState": 0, "scalar": 0.3},
                "vector0_2": {"minMaxState": 0, "scalar": 0.9},
            },
            SubModule={
                "enabled": True,
                "subEmitters": [
                    {"emitter": {"m_FileID": 0, "m_PathID": 0}, "type": 0},
                    {"emitter": {"m_FileID": 0, "m_PathID": 101}, "type": 2,
                     "properties": 3, "emitProbability": 0.5},
                ],
            },
        )
        raw["ps"]["InitialModule"].update(
            {
                "rotation3D": True,
                "startRotation": {"minMaxState": 0, "scalar": 0.4},
                "startRotationX": {"minMaxState": 0, "scalar": 1.1},
                "startRotationY": {"minMaxState": 0, "scalar": 1.2},
            }
        )
        warnings: list[str] = []
        with mock.patch(
            "spine_particle_decoder.particle.resolve_pptr",
            side_effect=fake_resolve,
        ), mock.patch(
            "spine_particle_decoder.particle.read_typetree",
            side_effect=fake_read,
        ):
            built = self._build(raw, warnings=warnings)
        model = built["model"]
        self.assertEqual((model["sizeModule"]["y"]["a"], model["sizeModule"]["z"]["a"]), (2.0, 3.0))
        self.assertEqual(model["rotationCurve"]["a"], 0.3)
        self.assertEqual(model["rotationCurveX"]["a"], 0.1)
        self.assertEqual(model["rotationCurveY"]["a"], 0.2)
        self.assertTrue(model["rotationSeparateAxes"])
        self.assertEqual(model["startRotationZ"]["a"], 0.4)
        self.assertEqual((model["startRotationX"]["a"], model["startRotationY"]["a"]), (1.1, 1.2))
        self.assertEqual(model["ringBufferMode"], 2)
        self.assertEqual(model["ringBufferLoopRange"], [0.25, 0.75])
        self.assertEqual(model["cullingMode"], 3)
        self.assertEqual(model["simulationSpace"], "world")
        self.assertEqual(model["trail"]["textureMode"], 1)
        self.assertTrue(model["trail"]["worldSpace"])
        self.assertFalse(model["trail"]["inheritParticleColor"])
        self.assertEqual(set(model["customData"]["vectors"]), {"vector0_0", "vector0_2"})
        self.assertEqual(
            model["subEmitters"],
            [{"target": "SubEmitter0", "trigger": "death",
              "inherit": ["color", "size"], "probability": 0.5}],
        )
        self.assertEqual(
            built["meta"]["sub_emitter_targets"],
            [{"bundle": "x.ab", "pid": 101, "name": "SubEmitter0"}],
        )
        self.assertFalse(any("not wired yet" in w for w in warnings))

        # baseline/no P1 fields: no new keys (old output shape preserved)
        baseline = self._build(self._raw())["model"]
        for key in (
            "rotationSeparateAxes", "startRotation3D", "ringBufferMode",
            "cullingMode", "simulationSpace", "subEmitters", "subOnly",
        ):
            self.assertNotIn(key, baseline)
        self.assertEqual(set(baseline["sizeModule"]), {"enabled", "curve"})
        self.assertEqual(set(baseline["customData"]), {"enabled", "offon", "curve"})

    def test_projector_and_wire_sub_emitters_keep_p1_contract(self):
        model = {
            "type": "particle",
            "name": "p",
            "sizeModule": {"enabled": True, "curve": {}, "separateAxes": True, "y": {}, "z": {}},
            "rotationSeparateAxes": True,
            "rotationCurveX": {},
            "rotationCurveY": {},
            "startRotation3D": True,
            "startRotationX": {},
            "startRotationY": {},
            "startRotationZ": {},
            "ringBufferMode": 2,
            "ringBufferLoopRange": [0.0, 1.0],
            "cullingMode": 3,
            "simulationSpace": "world",
            "customData": {"enabled": True, "offon": 0.0, "curve": {}, "vectors": {"vector0_2": {}}},
            "trail": {"enabled": True, "worldSpace": True, "ratio": 0.0},
            "subEmitters": [{"target": "SubEmitter0", "trigger": "birth"}],
            "subOnly": True,
            "meta_only": 1,
        }
        clean = _clean_particle_model(model)
        for key in (
            "rotationSeparateAxes", "rotationCurveX", "rotationCurveY",
            "startRotation3D", "startRotationX", "startRotationY", "startRotationZ",
            "ringBufferMode", "ringBufferLoopRange", "cullingMode", "simulationSpace",
            "subEmitters", "subOnly",
        ):
            self.assertIn(key, clean)
        self.assertEqual(clean["customData"]["vectors"], {"vector0_2": {}})
        self.assertEqual(clean["trail"]["ratio"], 0.0)
        meshes = _build_meshes(
            {"textures": [], "spines": [], "particles": [{"model": model}]}, {}
        )
        self.assertEqual(meshes[0]["simulationSpace"], "world")
        self.assertEqual(meshes[0]["subEmitters"][0]["target"], "SubEmitter0")

        # identity-safe target remap: duplicate names resolve by PPtr path_id
        def item(name, pid, **extra):
            model = {"type": "particle", "name": name, **extra}
            return {"model": model, "meta": {"ps_pid": pid, "source_bundle": "b.ab"}}
        pa = item("glow", 1, subEmitters=[{"target": "SubEmitter0", "trigger": "birth"}])
        pa["meta"]["sub_emitter_targets"] = [{"bundle": "b.ab", "pid": 201, "name": "SubEmitter0"}]
        pb = item("glow_2", 2, subEmitters=[{"target": "SubEmitter0", "trigger": "birth"}])
        pb["meta"]["sub_emitter_targets"] = [{"bundle": "b.ab", "pid": 202, "name": "SubEmitter0"}]
        po = item("orphan", 3, subEmitters=[{"target": "SubEmitter0", "trigger": "birth"}])
        po["meta"]["sub_emitter_targets"] = [{"bundle": "b.ab", "pid": 999, "name": "SubEmitter0"}]
        items = [pa, item("SubEmitter0", 201), pb, item("SubEmitter0_2", 202), po]
        warn: list[str] = []
        _wire_sub_emitters(items, warn)
        self.assertEqual(pa["model"]["subEmitters"][0]["target"], "SubEmitter0")
        self.assertEqual(pb["model"]["subEmitters"][0]["target"], "SubEmitter0_2")
        self.assertTrue(items[1]["model"]["subOnly"])
        self.assertTrue(items[3]["model"]["subOnly"])
        self.assertNotIn("subEmitters", po["model"])
        self.assertTrue(any("cannot be mapped to a mesh" in w for w in warn))


    def test_speed_modifier_curve_decoded_and_scalar_legacy_preserved(self):
        raw = self._raw()
        raw["ps"]["VelocityModule"] = {
            "enabled": True,
            "speedModifier": {
                "minMaxState": 1,
                "scalar": 1.0,
                "maxCurve": {
                    "m_Curve": [
                        {"time": 0.0, "value": 1.0, "inSlope": 0.0, "outSlope": 0.0,
                         "weightedMode": 0, "inWeight": 0.33333334, "outWeight": 0.33333334},
                        {"time": 0.436745, "value": 0.015925, "inSlope": -7.1, "outSlope": 0.0,
                         "weightedMode": 0, "inWeight": 0.2796, "outWeight": 0.33333334},
                        {"time": 0.955645, "value": 1.0, "inSlope": 3.75, "outSlope": 3.75,
                         "weightedMode": 0, "inWeight": 0.909, "outWeight": 0.0},
                    ],
                    "m_PreInfinity": 2,
                    "m_PostInfinity": 2,
                },
                "minCurve": {"m_Curve": []},
            },
        }
        model = self._build(raw, extended=True)["model"]
        self.assertEqual(model["velocity"]["speedModifier"], 1.0)
        sm = model["velocity"]["speedModifierCurve"]
        self.assertEqual(sm["mode"], 1)
        self.assertEqual(sm["a"], 1.0)
        self.assertEqual((sm["pre"], sm["post"]), (2, 2))
        self.assertEqual([k[0] for k in sm["keysA"]], [0.0, 0.436745, 0.955645])
        self.assertAlmostEqual(sm["keysA"][1][1], 0.015925, places=6)

        # Legacy scalar/constant speedModifier: no new field, scalar preserved.
        raw2 = self._raw()
        raw2["ps"]["VelocityModule"] = {
            "enabled": True,
            "speedModifier": {"minMaxState": 0, "scalar": 0.8},
        }
        m2 = self._build(raw2, extended=False)["model"]
        self.assertEqual(m2["velocity"]["speedModifier"], 0.8)
        self.assertNotIn("speedModifierCurve", m2["velocity"])

    def test_trail_material_fields_and_second_material_decode(self):
        mat = {
            "name": "trailMat",
            "main_tex": {"name": "FX_tuowei02", "scale": [0.3, 1.0], "offset": [0.0, 0.0]},
            "mask_tex": {"name": "FX_ZC_Mask001", "scale": [1.0, 1.0], "offset": [0.1, 0.0]},
            "additive": True,
            "alphe": 1.0,
            "drift_x": -0.4,
            "drift_y": 0.0,
            "uv_t_declared": True,
            "tint": None,
        }
        fields, meta_tex, meta_info = _trail_material_fields(mat, True)
        self.assertEqual(fields["textureFileName"], "FX_tuowei02.png")
        self.assertEqual(fields["maskFileName"], "FX_ZC_Mask001.png")
        self.assertEqual(fields["blend"], "add")
        self.assertEqual(fields["textureUvScale"], [0.3, 1.0])
        self.assertEqual(fields["maskUvOffset"], [0.1, 0.0])
        self.assertEqual(fields["driftX"], -0.4)
        self.assertEqual(meta_tex["trail_texture"]["name"], "FX_tuowei02")
        self.assertEqual(meta_tex["trail_mask_texture"]["name"], "FX_ZC_Mask001")
        self.assertEqual(meta_info["trail_material_name"], "trailMat")

        main_mat = {
            "name": "main",
            "main_tex": {"name": "FX_cf_hudie03"},
            "mask_tex": None,
            "additive": True,
            "alphe": 1.0,
            "drift_x": 0.0,
            "drift_y": 0.0,
            "uv_t_declared": False,
        }
        raw = self._raw(TrailModule={"enabled": True})
        raw["materials"] = [{"fid": 0, "pid": 1}, {"fid": 0, "pid": 2}]
        store = mock.Mock()
        store.get.return_value = object()
        with mock.patch(
            "spine_particle_decoder.particle.describe_material",
            side_effect=[main_mat, mat],
        ) as dm:
            built = build_particle_model(
                store, raw, [], extended=False, uv_drift_from_material=True
            )
        self.assertEqual(dm.call_count, 2)
        tr = built["model"]["trail"]
        self.assertEqual(tr["textureFileName"], "FX_tuowei02.png")
        self.assertEqual(tr["maskFileName"], "FX_ZC_Mask001.png")
        self.assertEqual(tr["textureUvScale"], [0.3, 1.0])
        self.assertEqual(tr["driftX"], -0.4)
        self.assertEqual(built["meta"]["trail_texture"]["name"], "FX_tuowei02")
        self.assertEqual(built["meta"]["trail_mask_texture"]["name"], "FX_ZC_Mask001")


if __name__ == "__main__":
    unittest.main()
