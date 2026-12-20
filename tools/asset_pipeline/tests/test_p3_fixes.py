"""Colcher_S2 fixes (2026-12-20): pure-Z cone nodeQuat, slice, Cv_Point, hit areas,
raodong_alphablended fields, synced spines — synthetic fixtures only."""

from __future__ import annotations

import unittest
from unittest import mock

from tools.asset_pipeline.adapters.scene_model import build_scene_model
from tools.asset_pipeline.adapters.we_projector import _build_meshes, build_config_document
from tools.asset_pipeline.decode.particle import _raodong_fields, build_particle_model


class ProjectorP3Test(unittest.TestCase):
    def _scene(self):
        return {
            "schema": 1,
            "canvas": {"width": 1700, "height": 750, "fov": 59.255924, "cameraX": 0.0},
            "textures": [
                {
                    "texture_name": "Bg.png",
                    "width": 100.0,
                    "height": 50.0,
                    "position": {"x": 0.0, "y": 0.0, "z": -1400.0},
                    "slice": {"left": 4.0, "right": 4.0, "bottom": 10.0, "top": 2.0},
                }
            ],
            "spines": [
                {"skeletonFileName": "main.skel", "atlasFileName": "main.atlas", "animationName": "idle", "scale": 1.0, "position": {"x": 0, "y": 0, "z": -1000}, "is_main": True},
                {"skeletonFileName": "grass.skel", "atlasFileName": "grass.atlas", "animationName": "idle", "scale": 1.0, "position": {"x": 0, "y": 0, "z": -900}, "is_main": False, "sync_with_character": True},
                {"skeletonFileName": "butterfly.skel", "atlasFileName": "bf.atlas", "animationName": "animation", "scale": 1.0, "position": {"x": 0, "y": 0, "z": -900}, "is_main": False, "sync_with_character": False},
            ],
            "particles": [],
            "cv_point": {"node": "Cv_Point", "x": 203.46, "y": -238.14},
            "hit_areas": [
                {"node": "Image", "cx": 221.502, "cy": -228.032, "w": 670.045, "h": 1056.632, "zdeg": 0.0}
            ],
            "events": {"schema": 1, "events": []},
            "bgm": {},
            "actionEffects": [],
        }

    def _profile(self):
        return {
            "skin": "Test_S2",
            "template": {
                "width": 1700,
                "height": 750,
                "fov": 59.255924,
                "fitAspect": "width",
                "touch": {
                    "enabled": True,
                    "showZones": False,
                    "zones": [
                        {"id": "hit1", "label": "whole screen", "design": {"x": 0, "y": 0, "w": 1700, "h": 750}}
                    ],
                },
                "subtitle": {"enabled": True, "position": "game", "fontSize": 20},
                "meshes": [],
            },
        }

    def test_cv_point_and_hit_area_fill_subtitle_and_touch(self):
        warnings: list[str] = []
        cfg, _ = build_config_document(self._scene(), self._profile(), warnings)
        self.assertEqual(cfg["subtitle"]["charAnchor"]["u"], 0.619682)
        self.assertEqual(cfg["subtitle"]["charAnchor"]["v"], 0.18248)
        self.assertEqual(cfg["subtitle"]["gameOffset"], {"x": 0, "y": 0})
        zone = cfg["touch"]["zones"][0]
        self.assertEqual(zone["id"], "hit1")
        self.assertEqual(zone["label"], "SoulSpineHitArea #1")
        self.assertAlmostEqual(zone["design"]["x"], 736.479, places=2)
        self.assertAlmostEqual(zone["design"]["y"], 74.716, places=2)
        self.assertAlmostEqual(zone["design"]["w"], 670.045, places=2)
        self.assertAlmostEqual(zone["design"]["h"], 1056.632, places=2)

    def test_explicit_profile_touch_and_anchor_are_preserved(self):
        profile = self._profile()
        profile["config"] = {
            "touch": {"enabled": True, "showZones": False, "zones": [{"id": "custom", "label": "x", "design": {"x": 1, "y": 2, "w": 3, "h": 4}}]},
            "subtitle": {"enabled": True, "position": "game", "charAnchor": {"u": 0.5, "v": 0.5}, "gameOffset": {"x": 1, "y": 2}},
        }
        cfg, _ = build_config_document(self._scene(), profile, [])
        self.assertEqual(cfg["touch"]["zones"][0]["id"], "custom")
        self.assertEqual(cfg["subtitle"]["charAnchor"], {"u": 0.5, "v": 0.5})
        self.assertEqual(cfg["subtitle"]["gameOffset"], {"x": 1, "y": 2})

    def test_meshes_emit_slice_and_sync_with_character(self):
        meshes = _build_meshes(self._scene(), {})
        tex = [m for m in meshes if m["type"] == "texture"][0]
        self.assertEqual(tex["slice"]["left"], 4.0)
        self.assertEqual(tex["slice"]["bottom"], 10.0)
        spines = [m for m in meshes if m["type"] == "spine"]
        self.assertTrue(spines[0].get("isCharacter"))
        self.assertFalse(spines[1].get("isCharacter"))
        self.assertTrue(spines[1].get("syncWithCharacter"))
        self.assertFalse(spines[2].get("isCharacter"))
        self.assertNotIn("syncWithCharacter", spines[2])


class ParticleDecoderP3Test(unittest.TestCase):
    def _raw(self, shape_type, **over):
        ps = {
            "scalingMode": 0,
            "EmissionModule": {"enabled": True, "rateOverTime": {"minMaxState": 0, "scalar": 0.0}},
            "InitialModule": {
                "maxNumParticles": 4,
                "startLifetime": {"minMaxState": 0, "scalar": 1.0},
                "startSpeed": {"minMaxState": 0, "scalar": 0.0},
                "startSize": {"minMaxState": 0, "scalar": 1.0},
                "startColor": {"minMaxState": 0, "maxColor": {"r": 1, "g": 1, "b": 1, "a": 1}},
            },
            "ShapeModule": {"enabled": True, "type": shape_type, "m_Scale": {"x": 1.0, "y": 1.0, "z": 1.0}},
        }
        raw = {
            "node_name": "p",
            "path": "P/p",
            "wsx": 1.0,
            "wsy": 1.0,
            "local_scale": [1.0, 1.0, 1.0],
            "wq": (0.0, 0.0, -0.142537, 0.9897895),
            "lq": (0.0, 0.0, -0.142537, 0.9897895),
            "ps": ps,
            "psr": {},
            "materials": [{"fid": 0, "pid": 1}],
            "source_bundle": "x.ab",
        }
        raw.update(over)
        return raw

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
        with mock.patch("tools.asset_pipeline.decode.particle.describe_material", return_value=mat):
            return build_particle_model(store, raw, [], **kw)

    def test_pure_z_cone_keeps_node_quat_for_3d_axis_projection(self):
        built = self._build(self._raw(4))
        self.assertIsNotNone(built)
        q = built["model"].get("nodeQuat")
        self.assertIsNotNone(q)
        self.assertAlmostEqual(q[2], -0.142537, places=5)
        self.assertAlmostEqual(q[3], 0.9897895, places=5)

    def test_pure_z_box_does_not_emit_node_quat(self):
        built = self._build(self._raw(5))
        self.assertAlmostEqual(built["model"]["nodeRotZ"], -16.389357, places=4)
        self.assertNotIn("nodeQuat", built["model"])

    def test_local_rotation_profile_flag_keeps_old_behavior(self):
        built = self._build(self._raw(4), node_rotation="local")
        self.assertNotIn("nodeQuat", built["model"])


class RaodongFieldsTest(unittest.TestCase):
    def test_quse_and_power_emitted_only_when_non_default(self):
        rd = {
            "texture": {"name": "Mask"},
            "texture_is_main": False,
            "uv_scale": [1.0, 1.0],
            "uv_offset": [0.0, 0.0],
            "drift": [0.2, 0.1],
            "strength": 0.01,
            "rotater": 0.0,
            "mask_strength": 1.0,
            "quse": -1.0,
            "power": 1.0,
        }
        out = _raodong_fields({"raodong": rd})
        self.assertEqual(out["quse"], -1.0)
        self.assertNotIn("power", out)
        self.assertEqual(out["textureFileName"], "Mask.png")

        rd2 = dict(rd, quse=0.0, power=1.5)
        out2 = _raodong_fields({"raodong": rd2})
        self.assertNotIn("quse", out2)
        self.assertEqual(out2["power"], 1.5)


if __name__ == "__main__":
    unittest.main()
