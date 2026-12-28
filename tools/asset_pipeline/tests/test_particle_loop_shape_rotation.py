"""Synthetic decoder/projector tests for batch particle fixes (2026-12-28).

Covers:
  * Unity ``ParticleSystem.looping`` prefab truth emitted for *every* particle
    (not only action FX), while ``looping=true`` stays omitted for config /
    golden byte-compatibility;
  * profile ``particleOverrides`` null value removes a field (Freesia_S6
    hua01/hua02 keep the historical default-true looping without a new key);
  * ``ShapeModule.m_Rotation`` x/y (3D Euler) decoded as ``rotX/rotY`` (+
    full TRS block when tilted) while zero rotation stays omitted.
"""

from __future__ import annotations

import unittest
from pathlib import Path
from unittest import mock

from tools.asset_pipeline.adapters.scene_model import build_scene_model
from tools.asset_pipeline.adapters.we_projector import _clean_particle_model
from spine_particle_decoder.particle import (
    build_particle_model,
    shape_box_fields,
)

_MAT = {
    "name": "m",
    "main_tex": {"name": "T"},
    "mask_tex": None,
    "additive": False,
    "alphe": 1.0,
    "drift_x": 0.0,
    "drift_y": 0.0,
    "uv_t_declared": False,
}


def _raw_curve(mode=0, a=1.0, b=1.0):
    return {
        "minMaxState": mode,
        "scalar": a,
        "minScalar": b,
        "maxCurve": {"m_Curve": []},
        "minCurve": {"m_Curve": []},
    }


def _particle_raw(**ps_over):
    ps = {
        "scalingMode": 0,
        "EmissionModule": {
            "enabled": True,
            "rateOverTime": _raw_curve(0, 1.0, 1.0),
        },
        "InitialModule": {
            "enabled": True,
            "maxNumParticles": 8,
            "startLifetime": _raw_curve(0, 1.0, 1.0),
            "startSpeed": _raw_curve(0, 0.0, 0.0),
            "startSize": _raw_curve(0, 1.0, 1.0),
            "startRotation": _raw_curve(0, 0.25, 0.0),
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
        "wsy": 1.0,
        "local_scale": [1.0, 1.0, 1.0],
        "wq": (0.0, 0.0, 0.0, 1.0),
        "lq": (0.0, 0.0, 0.0, 1.0),
        "ps": ps,
        "psr": {},
        "ps_pid": 777,
        "materials": [{"fid": 0, "pid": 1}],
        "source_bundle": "x.ab",
    }


def _build(raw, **kw):
    store = mock.Mock()
    store.get.return_value = object()
    warnings: list[str] = []
    with mock.patch(
        "spine_particle_decoder.particle.describe_material",
        return_value=_MAT,
    ):
        out = build_particle_model(store, raw, [], warnings=warnings, **kw)
    return out, warnings


class LoopingDecodeTest(unittest.TestCase):
    def test_non_looping_emitted_for_all_schemas(self):
        raw = _particle_raw(looping=False)
        for extended in (False, True):
            model = _build(raw, extended=extended)[0]["model"]
            self.assertIs(model.get("looping"), False)

    def test_looping_true_and_absent_stay_omitted(self):
        for raw in (_particle_raw(looping=True), _particle_raw()):
            for extended in (False, True):
                model = _build(raw, extended=extended)[0]["model"]
                self.assertNotIn("looping", model)

    def test_action_effect_keeps_one_shot_semantics(self):
        looping = _particle_raw(looping=True)
        m1, w1 = _build(looping, is_action_effect=True)
        self.assertIs(m1["model"].get("looping"), False)
        self.assertIs(m1["model"].get("autoplay"), False)
        self.assertTrue(any("prefab loops" in w for w in w1))

        one_shot = _particle_raw(looping=False)
        m2, w2 = _build(one_shot, is_action_effect=True)
        self.assertIs(m2["model"].get("looping"), False)
        self.assertFalse(any("prefab loops" in w for w in w2))

    def test_projector_keeps_looping_false(self):
        cleaned = _clean_particle_model(
            {"type": "particle", "name": "wind01", "looping": False}
        )
        self.assertIs(cleaned.get("looping"), False)

    def test_profile_override_null_removes_field(self):
        raw = {
            "images": [],
            "spines": [],
            "particles": [
                {
                    "node_name": "p1",
                    "path": "Root/FX/p1",
                    "order": 1,
                    "dfs": 2,
                    "ui_x": 10.0,
                    "ui_y": 20.0,
                }
            ],
            "animations": [],
            "warnings": [],
        }
        profile = {
            "canvas": {
                "width": 1700,
                "height": 750,
                "fov": 29.990158,
                "cameraX": 0.0,
            },
            "calibration": {
                "particleOverrides": {
                    "p1": {"looping": None, "localScale": 0.5},
                }
            },
            "template": {},
        }
        fake_built = {
            "model": {
                "type": "particle",
                "name": "p1",
                "looping": False,
                "localScale": 1.0,
                "renderer": {"alignment": 2},
            },
            "meta": {},
        }

        class _Repo:
            def lookup_one(self, prefix, key):
                return None

            def get_single(self, name):
                return {}

        with mock.patch(
            "tools.asset_pipeline.adapters.scene_model.build_particle_model",
            return_value=fake_built,
        ):
            scene = build_scene_model(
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
        model = scene["particles"][0]["model"]
        self.assertNotIn("looping", model)
        self.assertEqual(model.get("localScale"), 0.5)

    def test_freesia_s6_profile_pins_hua_looping(self):
        import json

        override = (
            Path(__file__).resolve().parents[1]
            / "profiles"
            / "overrides"
            / "Freesia_S6.json"
        )
        data = json.loads(override.read_text(encoding="utf-8"))
        po = data["calibration"]["particleOverrides"]
        self.assertIsNone(po["hua01"].get("looping"))
        self.assertIsNone(po["hua02"].get("looping"))


def _shape_raw(**shape_over):
    shape = {
        "enabled": True,
        "type": 4,
        "angle": 20.0,
        "radius": {"value": 242.0},
        "length": 5.0,
        "radiusThickness": 0.0,
        "arc": {"value": 360.0},
        "arcMode": 0,
        "m_Scale": {"x": 0.5, "y": 1.0, "z": 1.0},
        "m_Position": {"x": 0.0, "y": 0.0, "z": 0.0},
        "m_Rotation": {"x": 90.0, "y": 0.0, "z": 0.0},
    }
    shape.update(shape_over)
    return _particle_raw(ShapeModule=shape)


class ShapeRotationDecodeTest(unittest.TestCase):
    def test_rot_x_emitted_with_full_trs_extended_and_legacy(self):
        raw = _shape_raw()
        ext = _build(raw, extended=True)[0]["model"]["shape"]
        self.assertEqual(ext["rotX"], 90.0)
        self.assertNotIn("rotY", ext)
        self.assertEqual(ext["rotZ"], 0.0)
        self.assertEqual(ext["offsetX"], 0.0)
        self.assertEqual(ext["offsetY"], 0.0)
        self.assertEqual((ext["boxX"], ext["boxY"], ext["boxZ"]), (0.5, 1.0, 1.0))

        legacy = _build(raw, extended=False)[0]["model"]["shape"]
        self.assertEqual(legacy["rotX"], 90.0)
        self.assertNotIn("rotY", legacy)
        self.assertEqual(legacy["rotZ"], 0.0)
        self.assertEqual((legacy["boxX"], legacy["boxY"], legacy["boxZ"]), (0.5, 1.0, 1.0))

    def test_zero_rotation_fields_omitted(self):
        raw = _shape_raw(m_Rotation={"x": 0.0, "y": 0.0, "z": 0.0})
        ext = _build(raw, extended=True)[0]["model"]["shape"]
        self.assertNotIn("rotX", ext)
        self.assertNotIn("rotY", ext)
        legacy = _build(raw, extended=False)[0]["model"]["shape"]
        self.assertNotIn("rotX", legacy)
        self.assertNotIn("rotY", legacy)
        self.assertNotIn("boxZ", legacy)

    def test_disabled_shape_rotation_not_emitted(self):
        raw = _shape_raw(enabled=False)
        for extended in (False, True):
            shape = _build(raw, extended=extended)[0]["model"]["shape"]
            self.assertNotIn("rotX", shape)
            self.assertNotIn("rotY", shape)

    def test_shape_box_fields_rotation_and_boxz(self):
        shape = {
            "enabled": True,
            "type": 4,
            "m_Scale": {"x": 1.5, "y": 2.0, "z": 3.0},
            "m_Position": {"x": 2.0, "y": 3.0},
            "m_Rotation": {"x": 30.0, "y": -15.0, "z": 45.0},
        }
        ext = shape_box_fields(shape, extended=True)
        self.assertEqual(ext["rotX"], 30.0)
        self.assertEqual(ext["rotY"], -15.0)
        self.assertEqual(ext["rotZ"], 45.0)
        # existing unit-scale extended shape without tilt stays unchanged
        plain = shape_box_fields(
            {
                "enabled": True,
                "type": 4,
                "m_Scale": {"x": 1.5, "y": 1.5},
                "m_Rotation": {"z": 45.0},
            },
            extended=True,
        )
        self.assertEqual(
            plain,
            {"boxX": 1.5, "boxY": 1.5, "offsetX": 0.0, "offsetY": 0.0, "rotZ": 45.0},
        )
        legacy = shape_box_fields(shape, extended=False)
        self.assertEqual(legacy["boxX"], 1.5)
        self.assertEqual(legacy["boxY"], 2.0)
        self.assertEqual(legacy["rotX"], 30.0)
        self.assertEqual(legacy["rotY"], -15.0)
        self.assertEqual(legacy["rotZ"], 45.0)


if __name__ == "__main__":
    unittest.main()
