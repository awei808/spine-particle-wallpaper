"""Synthetic P2 particle decoder / projector tests (2026-12-21).

Covers: per-key curve tangents, Donut / Rectangle / BoxShell / BoxEdge shape
fields, shape direction modifiers, Emission.rateOverDistance, UV Single Row
rowIndex/timeMode decode fixes, Trail textureMode 3/4 + RGB gradients /
TwoGradients, and projector preservation of the new fields.
"""

from __future__ import annotations

import unittest
from unittest import mock

from tools.asset_pipeline.adapters.we_projector import (
    PARTICLE_CONFIG_KEYS,
    _clean_particle_model,
)
from spine_particle_decoder.particle import (
    _curve,
    _trail_config,
    build_particle_model,
    describe_particle_renderer,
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


def _raw_curve(mode=0, a=1.0, b=1.0, keys=None, b_keys=None, pre=2, post=2):
    def kl(ks):
        return [
            {
                "time": t,
                "value": v,
                "inSlope": s[0] if s else 0.0,
                "outSlope": s[1] if s else 0.0,
            }
            for k in (ks or [])
            for t, v, s in [(k[0], k[1], k[2] if len(k) > 2 else None)]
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
    warnings = []
    with mock.patch(
        "spine_particle_decoder.particle.describe_material",
        return_value=_MAT,
    ):
        out = build_particle_model(store, raw, [], warnings=warnings, **kw)
    return out, warnings


class CurveTangentsDecodeTest(unittest.TestCase):
    def test_extended_emits_per_key_tangents(self):
        c = _raw_curve(
            1,
            1.0,
            0.0,
            keys=[(0.0, 0.0, (0.0, 4.0)), (1.0, 1.0, (5.0, 0.0))],
            b_keys=[(0.0, 0.5, (1.0, 2.0)), (0.5, 0.2, (3.0, 4.0))],
        )
        out = _curve(c, 0.0, 0.0, extended=True, min_meta=True)
        self.assertEqual(out["tangentsA"], [[0.0, 4.0], [5.0, 0.0]])
        self.assertEqual(out["tangentsB"], [[1.0, 2.0], [3.0, 4.0]])
        self.assertEqual(out["headSlope"], 0.0)
        self.assertEqual(out["tailSlope"], 0.0)
        legacy = _curve(c, 0.0, 0.0)
        self.assertNotIn("tangentsA", legacy)
        self.assertNotIn("tangentsB", legacy)

    def test_tangents_omitted_for_empty_keys(self):
        out = _curve(
            {"minMaxState": 0, "scalar": 2.0, "maxCurve": {}, "minCurve": {}},
            extended=True,
        )
        self.assertNotIn("tangentsA", out)
        self.assertNotIn("tangentsB", out)


class ShapeP2DecodeTest(unittest.TestCase):
    def test_donut_fields_and_no_fallback_warning(self):
        raw = _particle_raw(
            ShapeModule={
                "enabled": True,
                "type": 17,
                "radius": {"value": 0.45, "mode": 0},
                "donutRadius": 0.15,
                "radiusThickness": 0.5,
                "arc": {"value": 180.0, "mode": 0},
                "angle": 90.0,
                "length": 5.0,
                "randomDirectionAmount": 0.25,
                "sphericalDirectionAmount": 0.5,
                "m_Scale": {"x": 1500.0, "y": 1000.0, "z": 0.1},
                "m_Position": {"x": 1.0, "y": 2.0, "z": 0.0},
                "m_Rotation": {"z": -80.9},
            }
        )
        built, warnings = _build(raw, extended=False)
        shape = built["model"]["shape"]
        self.assertEqual(shape["type"], 17)
        self.assertEqual(shape["radius"], 0.45)
        self.assertAlmostEqual(shape["donutRadius"], 0.15)
        self.assertEqual(shape["radiusThickness"], 0.5)
        self.assertEqual(shape["boxX"], 1500.0)
        self.assertEqual(shape["boxY"], 1000.0)
        self.assertAlmostEqual(shape["boxZ"], 0.1)
        self.assertEqual(shape["offsetX"], 1.0)
        self.assertEqual(shape["offsetY"], 2.0)
        self.assertEqual(shape["rotZ"], -80.9)
        self.assertEqual(shape["arc"], 180.0)
        self.assertEqual(shape["randomDirectionAmount"], 0.25)
        self.assertEqual(shape["sphericalDirectionAmount"], 0.5)
        self.assertFalse(any("falls back to the cone" in w for w in warnings))

    def test_box_shell_edge_rectangle_fields(self):
        for t in (15, 16):
            raw = _particle_raw(
                ShapeModule={
                    "enabled": True,
                    "type": t,
                    "m_Scale": {"x": 10.0, "y": 6.0, "z": 4.0},
                    "boxThickness": {"x": 0.25, "y": 0.5, "z": 0.75},
                }
            )
            built, warnings = _build(raw, extended=False)
            model = built["model"]
            shape = model["shape"]
            self.assertEqual(shape["type"], t)
            self.assertEqual(shape["boxX"], 10.0)
            self.assertEqual(shape["boxY"], 6.0)
            self.assertEqual(shape["boxZ"], 4.0)
            self.assertEqual(shape["boxThickness"], [0.25, 0.5, 0.75])
            self.assertFalse(any("falls back" in w for w in warnings))
        raw = _particle_raw(
            ShapeModule={
                "enabled": True,
                "type": 18,
                "m_Scale": {"x": 10.0, "y": 6.0, "z": 1.0},
            }
        )
        shape = _build(raw, extended=False)[0]["model"]["shape"]
        self.assertEqual(shape["type"], 18)
        self.assertEqual((shape["boxX"], shape["boxY"], shape["boxZ"]), (10.0, 6.0, 1.0))
        self.assertNotIn("boxThickness", shape)
        self.assertNotIn("donutRadius", shape)

    def test_direction_modifiers_only_emitted_when_nonzero_and_enabled(self):
        raw = _particle_raw(
            ShapeModule={
                "enabled": True,
                "type": 5,
                "m_Scale": {"x": 200.0, "y": 300.0},
                "randomDirectionAmount": 1.0,
            }
        )
        shape = _build(raw)[0]["model"]["shape"]
        self.assertEqual(shape["randomDirectionAmount"], 1.0)
        self.assertNotIn("sphericalDirectionAmount", shape)
        raw2 = _particle_raw(
            ShapeModule={
                "enabled": False,
                "type": 5,
                "m_Scale": {"x": 200.0, "y": 300.0},
                "randomDirectionAmount": 1.0,
            }
        )
        shape2 = _build(raw2)[0]["model"]["shape"]
        self.assertNotIn("randomDirectionAmount", shape2)

    def test_mesh_and_sprite_shapes_still_warn_fallback(self):
        for t in (6, 13, 14, 19, 20):
            raw = _particle_raw(
                ShapeModule={"enabled": True, "type": t, "radius": {"value": 1.0}}
            )
            warnings = _build(raw)[1]
            self.assertTrue(
                any("falls back to the cone" in w for w in warnings), (t, warnings)
            )


class EmissionP2DecodeTest(unittest.TestCase):
    def test_rate_over_distance_emitted_when_nonzero(self):
        raw = _particle_raw(
            EmissionModule={
                "enabled": True,
                "rateOverTime": _raw_curve(0, 0.0, 0.0),
                "rateOverDistance": _raw_curve(3, 14.0, 12.0),
                "m_Bursts": [],
            }
        )
        em = _build(raw)[0]["model"]["emission"]
        self.assertIn("rateOverDistance", em)
        ro = em["rateOverDistance"]
        self.assertEqual((ro["mode"], ro["a"], ro["b"]), (3, 14.0, 12.0))

    def test_rate_over_distance_zero_absent(self):
        raw = _particle_raw(
            EmissionModule={
                "enabled": True,
                "rateOverTime": _raw_curve(0, 1.0, 0.0),
                "rateOverDistance": _raw_curve(0, 0.0, 0.0),
                "m_Bursts": [],
            }
        )
        em = _build(raw)[0]["model"]["emission"]
        self.assertNotIn("rateOverDistance", em)


class UVSingleRowDecodeTest(unittest.TestCase):
    def _uv(self, **over):
        uv = {
            "enabled": True,
            "mode": 0,
            "timeMode": 0,
            "fps": 30.0,
            "tilesX": 3,
            "tilesY": 2,
            "animationType": 1,
            "rowMode": 0,
            "rowIndex": 0,
            "cycles": 1.0,
        }
        uv.update(over)
        raw = _particle_raw(UVModule=uv)
        return _build(raw)[0]["model"]["uv"]

    def test_custom_row_index_emitted_for_mode0(self):
        out = self._uv(rowMode=0, rowIndex=1, tilesX=1, tilesY=2)
        self.assertEqual(out["animationType"], 1)
        self.assertEqual(out["rowIndex"], 1)
        self.assertNotIn("rowMode", out)
        self.assertNotIn("timeMode", out)

    def test_random_row_mode_emitted(self):
        out = self._uv(rowMode=1, rowIndex=3)
        self.assertEqual(out["rowMode"], 1)
        self.assertNotIn("rowIndex", out)

    def test_time_mode_reads_timeMode_not_animation_mode(self):
        # `mode=1` (Sprites) must not be mistaken for timeMode=Speed
        out = self._uv(mode=1, timeMode=0)
        self.assertNotIn("timeMode", out)
        out2 = self._uv(mode=0, timeMode=1)
        self.assertEqual(out2["timeMode"], 1)
        self.assertNotIn("fps", out2)
        out3 = self._uv(mode=0, timeMode=2, fps=24.0)
        self.assertEqual(out3["timeMode"], 2)
        self.assertEqual(out3["fps"], 24.0)


def _gradient(keys, alpha=None, mode=1):
    """Build raw Unity Gradient dict: keys = [(t,(r,g,b))], alpha=[(t,a)]."""
    alpha = alpha or [(k[0], 1.0) for k in keys]
    g = {
        "m_NumColorKeys": len(keys),
        "m_NumAlphaKeys": len(alpha),
    }
    for i, (t, rgb) in enumerate(keys):
        g[f"ctime{i}"] = round(t * 65535)
        g[f"key{i}"] = {"r": rgb[0], "g": rgb[1], "b": rgb[2], "a": 1.0}
    for i, (t, a) in enumerate(alpha):
        g[f"atime{i}"] = round(t * 65535)
        k = g.get(f"key{i}", {"r": 1.0, "g": 1.0, "b": 1.0})
        k["a"] = a
        g[f"key{i}"] = k
    return g


class TrailP2DecodeTest(unittest.TestCase):
    def test_texture_modes_3_and_4_retained(self):
        for tm in (3, 4):
            out = _trail_config({"TrailModule": {"enabled": True, "textureMode": tm}})
            self.assertEqual(out["textureMode"], tm)

    def test_gradient_rgb_and_two_gradients(self):
        tr = {
            "enabled": True,
            "colorOverTrail": {
                "minMaxState": 1,
                "maxGradient": _gradient(
                    [(0.0, (1.0, 0.0, 0.0)), (1.0, (0.0, 0.0, 1.0))],
                    alpha=[(0.0, 1.0), (1.0, 0.2)],
                ),
            },
            "colorOverLifetime": {
                "minMaxState": 3,
                "maxGradient": _gradient(
                    [(0.0, (1.0, 1.0, 0.0)), (1.0, (1.0, 0.5, 0.0))],
                    alpha=[(0.0, 1.0), (1.0, 0.0)],
                ),
                "minGradient": _gradient(
                    [(0.0, (0.0, 1.0, 1.0)), (1.0, (0.0, 0.0, 1.0))],
                    alpha=[(0.0, 0.8), (1.0, 0.1)],
                ),
            },
        }
        out = _trail_config({"TrailModule": tr})
        self.assertEqual(out["colorOverTrailAlpha"][0], [0.0, 1.0])
        self.assertEqual(out["colorOverTrailAlpha"][1], [1.0, 0.2])
        self.assertEqual(
            out["colorOverTrailColorKeys"],
            [[0.0, [1.0, 0.0, 0.0]], [1.0, [0.0, 0.0, 1.0]]],
        )
        self.assertNotIn("colorOverTrailMode", out)
        self.assertEqual(out["colorOverLifetimeMode"], 3)
        self.assertEqual(
            out["colorOverLifetimeColorKeys"],
            [[0.0, [1.0, 1.0, 0.0]], [1.0, [1.0, 0.5, 0.0]]],
        )
        self.assertEqual(
            out["colorOverLifetimeColorKeysMin"],
            [[0.0, [0.0, 1.0, 1.0]], [1.0, [0.0, 0.0, 1.0]]],
        )
        self.assertEqual(out["colorOverLifetimeAlphaMin"], [[0.0, 0.8], [1.0, 0.1]])
        self.assertTrue(out["colorOverLifetimeMix"])

    def test_two_colors_uses_solid_max_alpha_and_min_fields(self):
        tr = {
            "enabled": True,
            "colorOverTrail": {
                "minMaxState": 2,
                "maxColor": {"r": 1.0, "g": 0.0, "b": 0.0, "a": 0.8},
                "minColor": {"r": 0.0, "g": 0.0, "b": 1.0, "a": 0.3},
            },
        }
        out = _trail_config({"TrailModule": tr})
        self.assertEqual(out["colorOverTrailMode"], 2)
        self.assertEqual(out["colorOverTrailAlpha"], [[0.0, 0.8], [1.0, 0.8]])
        self.assertEqual(out["colorOverTrailAlphaMin"], [[0.0, 0.3], [1.0, 0.3]])
        self.assertEqual(
            out["colorOverTrailColorKeys"], [[0.0, [1.0, 0.0, 0.0]], [1.0, [1.0, 0.0, 0.0]]]
        )
        self.assertEqual(
            out["colorOverTrailColorKeysMin"], [[0.0, [0.0, 0.0, 1.0]], [1.0, [0.0, 0.0, 1.0]]]
        )
        self.assertTrue(out["colorOverTrailMix"])

    def test_white_trail_gradients_emit_no_color_fields(self):
        tr = {
            "enabled": True,
            "colorOverTrail": {
                "minMaxState": 1,
                "maxGradient": _gradient(
                    [(0.0, (1.0, 1.0, 1.0)), (1.0, (1.0, 1.0, 1.0))],
                    alpha=[(0.0, 1.0), (1.0, 0.0)],
                ),
            },
        }
        out = _trail_config({"TrailModule": tr})
        for key in (
            "colorOverTrailMode",
            "colorOverTrailColorKeys",
            "colorOverTrailColorKeysMin",
            "colorOverTrailAlphaMin",
            "colorOverTrailMix",
        ):
            self.assertNotIn(key, out)


class UvWrapDecodeTest(unittest.TestCase):
    """2026-12-23: per-slot wrap from material Texture2D (not drift-only clamp)."""

    def _build_with(self, mat, *, uv_drift_from_material=True):
        store = mock.Mock()
        store.get.return_value = object()
        with mock.patch(
            "spine_particle_decoder.particle.describe_material",
            return_value=mat,
        ):
            return build_particle_model(
                store,
                _particle_raw(),
                [],
                uv_drift_from_material=uv_drift_from_material,
            )

    def test_material_repeat_wrap_fixes_negative_st_sampling(self):
        # Freesia_S5 shui_ring: texture wrap=repeat, _ST scale=[4,-1], no drift.
        mat = dict(_MAT)
        mat["main_tex"] = {
            "name": "T",
            "wrap": "repeat",
            "scale": [4.0, -1.0],
            "offset": [0.0, 0.0],
        }
        built = self._build_with(mat)
        model = built["model"]
        self.assertEqual(model["uv"]["wrap"], "repeat")
        self.assertEqual(model["textureUvScale"], [4.0, -1.0])
        # main matches uv.wrap legacy value ⇒ no redundant override
        self.assertNotIn("textureWrap", model)

    def test_mask_wrap_override_emitted_when_different(self):
        mat = dict(_MAT)
        mat["main_tex"] = {"name": "T", "wrap": "repeat"}
        mat["mask_tex"] = {"name": "M", "wrap": "clamp"}
        model = self._build_with(mat)["model"]
        self.assertEqual(model["uv"]["wrap"], "repeat")
        self.assertEqual(model["maskWrap"], "clamp")
        self.assertEqual(model["maskFileName"], "M.png")

    def test_texture_wrap_override_emitted_for_drift_with_clamp_texture(self):
        mat = dict(_MAT)
        mat["main_tex"] = {"name": "T", "wrap": "clamp"}
        mat["uv_t_declared"] = True
        mat["drift_x"] = 0.1
        mat["drift_y"] = 0.0
        with mock.patch(
            "spine_particle_decoder.particle.material_uv_drift_enabled",
            return_value=True,
        ):
            model = self._build_with(mat)["model"]
        self.assertEqual(model["uv"]["driftX"], 0.1)
        self.assertEqual(model["uv"]["wrap"], "repeat")
        self.assertEqual(model["textureWrap"], "clamp")

    def test_mask02_fields_and_meta_decoded(self):
        mat = dict(_MAT)
        mat["main_tex"] = {"name": "Noise004", "wrap": "repeat"}
        mat["mask_tex"] = {"name": "mask04", "wrap": "clamp"}
        mat["mask02_tex"] = {
            "name": "Noise01",
            "wrap": "repeat",
            "scale": [0.5, 3.0],
            "offset": [0.25, -0.5],
        }
        mat["mask02_drift_x"] = -1.0
        mat["mask02_drift_y"] = 0.0
        built = self._build_with(mat)
        model = built["model"]
        self.assertEqual(model["mask02FileName"], "Noise01.png")
        self.assertEqual(model["mask02UvScale"], [0.5, 3.0])
        self.assertEqual(model["mask02UvOffset"], [0.25, -0.5])
        self.assertEqual(model["mask02DriftX"], -1.0)
        self.assertNotIn("mask02DriftY", model)
        # uv.wrap=repeat (main wrap) and mask02 wrap=repeat => no override needed
        self.assertNotIn("mask02Wrap", model)
        self.assertEqual(built["meta"]["mask02_texture"]["name"], "Noise01")

    def test_mask02_omitted_without_material_slot(self):
        model = self._build_with(dict(_MAT))["model"]
        for key in (
            "mask02FileName",
            "mask02UvScale",
            "mask02UvOffset",
            "mask02Wrap",
            "mask02DriftX",
            "mask02DriftY",
        ):
            self.assertNotIn(key, model)


class ProjectorP2WhitelistTest(unittest.TestCase):
    def test_renderer_sort_mode_decoded_only_nonzero(self):
        self.assertNotIn("sortMode", describe_particle_renderer({}))
        self.assertNotIn("sortMode", describe_particle_renderer({"m_SortMode": 0}))
        self.assertEqual(describe_particle_renderer({"m_SortMode": 1})["sortMode"], 1)
        self.assertEqual(describe_particle_renderer({"m_SortMode": 6})["sortMode"], 6)

    def test_new_fields_survive_clean_particle_model(self):
        self.assertIn("emitterVelocity", PARTICLE_CONFIG_KEYS)
        self.assertIn("textureWrap", PARTICLE_CONFIG_KEYS)
        self.assertIn("maskWrap", PARTICLE_CONFIG_KEYS)
        for k in (
            "mask02FileName",
            "mask02UvScale",
            "mask02UvOffset",
            "mask02Wrap",
            "mask02DriftX",
            "mask02DriftY",
            "meshExtendU",
        ):
            self.assertIn(k, PARTICLE_CONFIG_KEYS)
        model = {
            "type": "particle",
            "name": "p",
            "emitterVelocity": [3.0, -1.0],
            "textureWrap": "repeat",
            "maskWrap": "clamp",
            "mask02FileName": "Noise01.png",
            "mask02UvScale": [0.5, 3.0],
            "mask02UvOffset": [0.25, -0.5],
            "mask02Wrap": "repeat",
            "mask02DriftX": -1.0,
            "mask02DriftY": 0.25,
            "meshExtendU": 0.5,
            "shape": {
                "type": 17,
                "donutRadius": 0.2,
                "boxThickness": [0.1, 0.2, 0.3],
                "randomDirectionAmount": 0.5,
            },
            "trail": {
                "textureMode": 4,
                "colorOverTrailColorKeys": [[0.0, [1.0, 0.0, 0.0]]],
                "colorOverTrailMix": True,
            },
            "renderer": {"sortMode": 1},
            "emission": {"rateOverDistance": {"mode": 0, "a": 2.0, "b": 0.0}},
        }
        out = _clean_particle_model(model)
        self.assertEqual(out["emitterVelocity"], [3.0, -1.0])
        self.assertEqual(out["textureWrap"], "repeat")
        self.assertEqual(out["maskWrap"], "clamp")
        self.assertEqual(out["mask02FileName"], "Noise01.png")
        self.assertEqual(out["mask02UvScale"], [0.5, 3.0])
        self.assertEqual(out["mask02UvOffset"], [0.25, -0.5])
        self.assertEqual(out["mask02Wrap"], "repeat")
        self.assertEqual(out["mask02DriftX"], -1.0)
        self.assertEqual(out["mask02DriftY"], 0.25)
        self.assertEqual(out["meshExtendU"], 0.5)
        self.assertEqual(out["shape"]["donutRadius"], 0.2)
        self.assertEqual(out["shape"]["boxThickness"], [0.1, 0.2, 0.3])
        self.assertEqual(out["shape"]["randomDirectionAmount"], 0.5)
        self.assertEqual(out["trail"]["textureMode"], 4)
        self.assertEqual(out["trail"]["colorOverTrailColorKeys"], [[0.0, [1.0, 0.0, 0.0]]])
        self.assertTrue(out["trail"]["colorOverTrailMix"])
        self.assertEqual(out["renderer"]["sortMode"], 1)
        self.assertIn("rateOverDistance", out["emission"])


if __name__ == "__main__":
    unittest.main()
