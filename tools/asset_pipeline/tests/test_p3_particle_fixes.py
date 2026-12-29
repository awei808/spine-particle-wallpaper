"""P3 particle approximation fixes: decoder/projection/fixture checks (2026-12-21).

Covers ShapeModule.alignToDirection / randomPositionAmount (+ boxZ), Noise quality
and remapEnabled/remap/remapY/remapZ decoding, projector preservation, manual
sub-emitter template marking, and consistency of the synthetic Unity 2022.3
reference fixture JSON.
"""

from __future__ import annotations

import json
import unittest
from pathlib import Path
from unittest import mock

from tools.asset_pipeline.adapters.scene_model import _wire_sub_emitters
from tools.asset_pipeline.adapters.we_projector import _clean_particle_model
from spine_particle_decoder.particle import build_particle_model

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


def _raw_curve(mode=0, a=1.0, b=1.0, keys=None, b_keys=None, pre=2, post=2):
    def kl(ks):
        return [
            {
                "time": k[0],
                "value": k[1],
                "inSlope": k[2] if len(k) > 2 else 0.0,
                "outSlope": k[3] if len(k) > 3 else 0.0,
            }
            for k in (ks or [])
        ]

    return {
        "minMaxState": mode,
        "scalar": a,
        "minScalar": b,
        "maxCurve": {"m_Curve": kl(keys), "m_PreInfinity": pre, "m_PostInfinity": post},
        "minCurve": {"m_Curve": kl(b_keys), "m_PreInfinity": pre, "m_PostInfinity": post},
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
        "ShapeModule": {"enabled": True, "type": 10, "radius": {"value": 1.0}},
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


class ShapeP3DecodeTest(unittest.TestCase):
    def test_align_and_random_position_fields(self):
        raw = _particle_raw(
            ShapeModule={
                "enabled": True,
                "type": 5,
                "m_Scale": {"x": 10.0, "y": 2.0, "z": 0.5},
                "alignToDirection": True,
                "randomPositionAmount": 0.13,
            }
        )
        shape = _build(raw)[0]["model"]["shape"]
        self.assertTrue(shape["alignToDirection"])
        self.assertEqual(shape["randomPositionAmount"], 0.13)
        self.assertEqual(shape["boxZ"], 0.5)
        # extended schema keeps the same fields
        shape_ext = _build(raw, extended=True)[0]["model"]["shape"]
        self.assertTrue(shape_ext["alignToDirection"])
        self.assertEqual(shape_ext["randomPositionAmount"], 0.13)
        self.assertEqual(shape_ext["boxZ"], 0.5)

    def test_absent_or_false_fields_omitted(self):
        raw = _particle_raw(
            ShapeModule={
                "enabled": True,
                "type": 5,
                "m_Scale": {"x": 10.0, "y": 2.0, "z": 0.5},
                "alignToDirection": False,
                "randomPositionAmount": 0.0,
            }
        )
        shape = _build(raw)[0]["model"]["shape"]
        self.assertNotIn("alignToDirection", shape)
        self.assertNotIn("randomPositionAmount", shape)
        # Box(5) always emits boxZ (m_Scale.z volume, even when default/unit)
        self.assertEqual(shape["boxZ"], 0.5)

    def test_disabled_shape_does_not_emit_new_fields(self):
        raw = _particle_raw(
            ShapeModule={
                "enabled": False,
                "type": 5,
                "alignToDirection": True,
                "randomPositionAmount": 1.0,
            }
        )
        shape = _build(raw)[0]["model"]["shape"]
        self.assertNotIn("alignToDirection", shape)
        self.assertNotIn("randomPositionAmount", shape)


class NoiseP3DecodeTest(unittest.TestCase):
    def _noise(self, **over):
        noise = {
            "enabled": True,
            "strength": _raw_curve(0, 1.0, 0.0),
            "frequency": 0.5,
            "damping": False,
            "quality": 2,
            "positionAmount": {"scalar": 1.0},
            "remapEnabled": False,
            "remap": _raw_curve(1, 1.0, 0.0, keys=[(0.0, -1.0), (1.0, 1.0)]),
            "remapY": _raw_curve(1, 1.0, 0.0, keys=[(0.0, -1.0), (1.0, 1.0)]),
            "remapZ": _raw_curve(1, 1.0, 0.0, keys=[(0.0, -1.0), (1.0, 1.0)]),
        }
        noise.update(over)
        raw = _particle_raw(NoiseModule=noise)
        return _build(raw)[0]["model"]["noise"]

    def test_remap_disabled_does_not_emit_remap_fields(self):
        out = self._noise()
        self.assertNotIn("remapEnabled", out)
        self.assertNotIn("remap", out)
        self.assertNotIn("remapY", out)
        self.assertNotIn("remapZ", out)
        self.assertEqual(out["quality"], 2)

    def test_remap_enabled_emits_curves(self):
        out = self._noise(
            remapEnabled=True,
            remap=_raw_curve(1, 2.0, 0.0, keys=[(0.0, -1.0), (1.0, 1.0)]),
            remapY=_raw_curve(0, 0.5, 0.0),
            remapZ=_raw_curve(1, 1.0, 0.0, keys=[(0.0, 0.0), (1.0, 2.0)]),
        )
        self.assertTrue(out["remapEnabled"])
        self.assertEqual(out["remap"]["mode"], 1)
        self.assertEqual(out["remap"]["a"], 2.0)
        self.assertEqual(out["remap"]["keysA"], [[0.0, -1.0], [1.0, 1.0]])
        self.assertEqual(out["remapY"]["mode"], 0)
        self.assertEqual(out["remapY"]["a"], 0.5)
        self.assertEqual(out["remapZ"]["keysA"], [[0.0, 0.0], [1.0, 2.0]])

    def test_quality_values_decoded(self):
        for q in (0, 1, 2):
            out = self._noise(quality=q)
            self.assertEqual(out["quality"], q)


class ProjectorP3Test(unittest.TestCase):
    def test_clean_particle_model_keeps_new_nested_fields(self):
        model = {
            "type": "particle",
            "name": "p",
            "shape": {
                "type": 5,
                "boxX": 10.0,
                "boxY": 2.0,
                "boxZ": 1.0,
                "randomPositionAmount": 0.13,
                "alignToDirection": True,
            },
            "noise": {
                "enabled": True,
                "quality": 1,
                "remapEnabled": True,
                "remap": {"mode": 1, "a": 1, "b": 0, "keysA": [[0, -1], [1, 1]], "keysB": []},
                "remapY": {"mode": 0, "a": 0.5, "b": 0, "keysA": [], "keysB": []},
            },
        }
        out = _clean_particle_model(model)
        self.assertEqual(out["shape"]["randomPositionAmount"], 0.13)
        self.assertTrue(out["shape"]["alignToDirection"])
        self.assertEqual(out["noise"]["quality"], 1)
        self.assertTrue(out["noise"]["remapEnabled"])
        self.assertEqual(out["noise"]["remap"]["keysA"], [[0, -1], [1, 1]])
        self.assertEqual(out["noise"]["remapY"]["a"], 0.5)


class ManualSubEmitterAdapterTest(unittest.TestCase):
    def _item(self, name, pid, sub_emitters=None):
        model = {"type": "particle", "name": name}
        if sub_emitters is not None:
            model["subEmitters"] = sub_emitters
        meta = {"ps_pid": pid, "source_bundle": "b.ab"}
        return {"model": model, "meta": meta}

    def test_manual_binding_marks_target_and_participates_in_cycle(self):
        parent = self._item(
            "mp", 1, [{"target": "mt", "trigger": "manual", "inherit": "nothing"}]
        )
        target = self._item("mt", 2)
        warnings: list[str] = []
        _wire_sub_emitters([parent, target], warnings)
        self.assertEqual(warnings, [])
        self.assertTrue(target["model"]["subOnly"])
        self.assertIn("subEmitters", parent["model"])

        # manual edge closes a cycle with a birth edge -> drop cycle-closing edge
        a = self._item("ma", 3, [{"target": "mb", "trigger": "manual"}])
        b = self._item("mb", 4, [{"target": "ma", "trigger": "birth"}])
        warnings2: list[str] = []
        _wire_sub_emitters([a, b], warnings2)
        self.assertEqual(warnings2, [])
        self.assertTrue(b["model"]["subOnly"])
        self.assertNotIn("subOnly", a["model"])
        self.assertEqual(len(a["model"]["subEmitters"]), 1)


class UnityReferenceFixtureTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.path = (
            Path(__file__).resolve().parents[3]
            / "packages"
            / "spine-particle-runtime"
            / "tests"
            / "fixtures"
            / "unity_particle_reference_2022_3.json"
        )
        cls.fixture = json.loads(cls.path.read_text(encoding="utf-8"))

    def test_meta_and_required_sections(self):
        self.assertEqual(self.fixture["meta"]["unity_version"], "2022.3.62f2")
        for key in (
            "shape_align_to_direction",
            "shape_random_position_amount",
            "noise_quality",
            "noise_remap",
            "curves_hermite",
            "shapes_donut_boxshell",
            "trail_texture_modes",
            "rate_over_distance",
            "ring_buffer",
            "sub_emitter_inherit_duration",
            "prewarm_sub_emitter",
        ):
            self.assertIn(key, self.fixture)

    def test_align_cases_and_random_position_invariants(self):
        cases = self.fixture["shape_align_to_direction"]["projected_basis_cases"]
        self.assertGreaterEqual(len(cases), 4)
        for c in cases:
            self.assertEqual(len(c["screen_basis_x"]), 2)
            self.assertEqual(len(c["screen_basis_y"]), 2)
            for v in c["screen_basis_x"] + c["screen_basis_y"]:
                self.assertTrue(-1.0001 <= v <= 1.0001)
        rpa_cases = self.fixture["shape_random_position_amount"]["cases"]
        for c in rpa_cases:
            self.assertEqual(len(c["shape_scale"]), 3)
            if "offset_half_extents" in c:
                self.assertEqual(len(c["offset_half_extents"]), 3)
                for i, off in enumerate(c["offset_half_extents"]):
                    self.assertAlmostEqual(abs(off), abs(c["shape_scale"][i]))
            else:
                # offset_half_extents = amount * shape_scale on every axis
                expected = [abs(s * c["amount"]) for s in c["shape_scale"]]
                for i, (lo, hi) in enumerate(c["observed_ring_xyz"]):
                    base = c["radius"] * abs(c["shape_scale"][i])
                    self.assertLessEqual(abs(lo), base + expected[i] + 0.01)
                    self.assertLessEqual(abs(hi), base + expected[i] + 0.01)

    def test_noise_remap_formula_consistent_with_samples(self):
        remap = self.fixture["noise_remap"]
        dt = remap["steps"]
        base = remap["samples"]["base_displacement"]
        identity = remap["samples"]["identity_curve_0_to_1"]
        linear = remap["samples"]["linear_curve_minus1_to_1"]
        const2 = remap["samples"]["constant_2"]
        for i in range(len(base)):
            for j in range(3):
                n = max(-1.0, min(1.0, base[i][j] / dt))
                self.assertAlmostEqual(linear[i][j], base[i][j], delta=1e-8)
                self.assertAlmostEqual(linear[i][j], n * dt, delta=1e-5)
                self.assertAlmostEqual(
                    identity[i][j], ((n + 1.0) / 2.0) * dt, delta=1e-5
                )
                self.assertAlmostEqual(const2[i][j], 2.0 * dt, delta=1e-5)

    def test_inherit_duration_and_prewarm_fixture_values(self):
        dur = self.fixture["sub_emitter_inherit_duration"]
        obs = dur["observed_at_parent_age_over_life_0_2"]
        self.assertAlmostEqual(obs["startSpeed"], 2.0)
        self.assertAlmostEqual(obs["startSize"], 3.0)
        self.assertAlmostEqual(obs["startLifetime"], 3.0)
        self.assertAlmostEqual(obs["startRotation_deg"], 114.591667, places=3)
        self.assertTrue(obs["same_with_inherit_duration_bit"])
        self.assertEqual(dur["observed_birth_pr_0"]["startSpeed"], 0.0)
        self.assertEqual(dur["observed_death_pr_1"]["startSpeed"], 10.0)
        pre = self.fixture["prewarm_sub_emitter"]
        self.assertTrue(pre["parent_prewarm"])
        self.assertGreater(pre["immediate_after_play"]["child_particles"], 0)

    def test_trail_and_motion_fixtures(self):
        rr = self.fixture["trail_texture_modes"]["RepeatPerSegment"]
        self.assertEqual(rr["mode"], 3)
        self.assertEqual(rr["uv_step_per_segment"], 1.0)
        st = self.fixture["trail_texture_modes"]["Static"]
        self.assertEqual(st["mode"], 4)
        self.assertTrue(st["historical_u_frozen"])
        ro = self.fixture["rate_over_distance"]
        self.assertEqual(ro["emitted"], 2)
        self.assertEqual(ro["fractional_birth_positions"], [0.5, 1.0])
        shp = self.fixture["shapes_donut_boxshell"]
        self.assertEqual(shp["donut"]["rxy_range"], [3.0, 7.0])
        self.assertEqual(shp["box_shell"]["direction"], [0.0, 0.0, 1.0])


if __name__ == "__main__":
    unittest.main()
