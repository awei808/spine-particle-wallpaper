"""P0 particle-module fixes (2026-12-21): Color over Lifetime RGB, TwoGradients,
gravityModifier curve, startDelay curve, and decoder verification for Noise.

Synthetic fixtures only; real prefab scans live under ignored ``work/audit``.
"""

from __future__ import annotations

import unittest
from unittest import mock

from tools.asset_pipeline.adapters.we_projector import (
    _build_meshes,
    _clean_particle_model,
)
from spine_particle_decoder.particle import (
    _color_module_cfg,
    _curve,
    _curve_is_zero,
    _scalar_curve_value,
    build_particle_model,
)


def _gradient(max_keys, min_keys=None, mode=1):
    """Build a raw Unity MinMaxGradient dict for ColorModule.gradient."""

    def one(keys):
        # Unity stores color+alpha keys in one `key{i}` array; the two key
        # counts decide how many entries each channel reads.
        d = {
            "m_NumColorKeys": len(keys),
            "m_NumAlphaKeys": len(keys),
        }
        for i, (t, rgb, a) in enumerate(keys):
            d[f"ctime{i}"] = round(t * 65535)
            d[f"atime{i}"] = round(t * 65535)
            d[f"key{i}"] = {"r": rgb[0], "g": rgb[1], "b": rgb[2], "a": a}
        return d

    out = {
        "minMaxState": mode,
        "maxGradient": one(max_keys),
    }
    if min_keys is not None:
        out["minGradient"] = one(min_keys)
    return out


class ColorModuleRgbTest(unittest.TestCase):
    def test_mode1_white_rgb_emits_no_color_keys(self):
        col = {
            "enabled": True,
            "gradient": _gradient(
                [(0.0, (1, 1, 1), 0.0), (1.0, (1, 1, 1), 1.0)]
            ),
        }
        out = _color_module_cfg(col, False)
        self.assertNotIn("colorKeys", out)
        self.assertNotIn("colorKeysMin", out)
        self.assertEqual(out["alphaSource"], "colorModule")

    def test_mode1_nonwhite_rgb_emits_color_keys_with_independent_time(self):
        col = {
            "enabled": True,
            "gradient": _gradient(
                [(0.0, (1, 0, 0), 0.0), (1.0, (0, 0, 1), 1.0)]
            ),
        }
        out = _color_module_cfg(col, False)
        self.assertEqual(
            out["colorKeys"],
            [[0.0, [1.0, 0.0, 0.0]], [1.0, [0.0, 0.0, 1.0]]],
        )
        self.assertNotIn("colorKeysMin", out)
        self.assertNotIn("colorMix", out)

    def test_two_gradients_emits_rgb_and_alpha_min_for_legacy_profile(self):
        col = {
            "enabled": True,
            "gradient": _gradient(
                [(0.0, (1, 1, 1), 0.0), (1.0, (1, 1, 1), 1.0)],
                min_keys=[(0.0, (0, 1, 0), 0.2), (1.0, (0, 0, 1), 0.8)],
                mode=3,
            ),
        }
        out = _color_module_cfg(col, False)
        self.assertEqual(out["colorKeys"][0][1], [1.0, 1.0, 1.0])
        self.assertEqual(out["colorKeysMin"][0][1], [0.0, 1.0, 0.0])
        self.assertEqual(out["colorKeysMin"][1][1], [0.0, 0.0, 1.0])
        self.assertTrue(out["colorMix"])
        self.assertTrue(out["alphaMix"])
        self.assertEqual(out["alphaKeysMin"], [[0.0, 0.2], [1.0, 0.8]])
        self.assertEqual(out["alphaKeys"], [[0.0, 0.0], [1.0, 1.0]])

    def test_mode0_color_uses_max_color_constant(self):
        col = {
            "enabled": True,
            "gradient": {
                "minMaxState": 0,
                "minColor": {"r": 0.0, "g": 0.0, "b": 1.0, "a": 0.2},
                "maxColor": {"r": 1.0, "g": 0.5, "b": 0.0, "a": 0.75},
                # stale gradient arrays must be ignored in Color mode
                "maxGradient": {
                    "m_NumColorKeys": 2,
                    "m_NumAlphaKeys": 2,
                    "ctime0": 0,
                    "ctime1": 65535,
                    "atime0": 0,
                    "atime1": 65535,
                    "key0": {"r": 0, "g": 1, "b": 0, "a": 0.0},
                    "key1": {"r": 0, "g": 1, "b": 0, "a": 1.0},
                },
            },
        }
        out = _color_module_cfg(col, False)
        self.assertEqual(out["mode"], 0)
        self.assertEqual(out["alphaKeys"], [[0.0, 0.75], [1.0, 0.75]])
        self.assertEqual(out["colorKeys"], [[0.0, [1.0, 0.5, 0.0]], [1.0, [1.0, 0.5, 0.0]]])

    def test_mode2_two_colors_encodes_pickable_constants(self):
        col = {
            "enabled": True,
            "gradient": {
                "minMaxState": 2,
                "minColor": {"r": 0.0, "g": 0.0, "b": 1.0, "a": 0.2},
                "maxColor": {"r": 1.0, "g": 0.0, "b": 0.0, "a": 1.0},
            },
        }
        out = _color_module_cfg(col, False)
        self.assertEqual(out["mode"], 2)
        self.assertEqual(out["alphaKeys"], [[0.0, 1.0], [1.0, 1.0]])
        self.assertEqual(out["alphaKeysMin"], [[0.0, 0.2], [1.0, 0.2]])
        self.assertTrue(out["alphaMix"])
        self.assertEqual(out["colorKeys"][0][1], [1.0, 0.0, 0.0])
        self.assertEqual(out["colorKeysMin"][0][1], [0.0, 0.0, 1.0])
        self.assertTrue(out["colorMix"])

    def test_mode4_random_color_keeps_gradient_and_mode_marker(self):
        col = {
            "enabled": True,
            "gradient": _gradient(
                [(0.0, (1, 0, 0), 1.0), (1.0, (0, 0, 1), 1.0)], mode=4
            ),
        }
        out = _color_module_cfg(col, False)
        self.assertEqual(out["mode"], 4)
        self.assertEqual(out["colorKeys"], [[0.0, [1.0, 0.0, 0.0]], [1.0, [0.0, 0.0, 1.0]]])
        self.assertNotIn("colorKeysMin", out)
        self.assertNotIn("colorMix", out)

    def test_disabled_module_never_emits_rgb(self):
        col = {
            "enabled": False,
            "gradient": _gradient(
                [(0.0, (1, 0, 0), 0.0), (1.0, (0, 0, 1), 1.0)]
            ),
        }
        out = _color_module_cfg(col, False)
        self.assertNotIn("colorKeys", out)
        self.assertEqual(out["alphaSource"], "disabled")
        legacy = _color_module_cfg(col, False, respect_disabled=False)
        self.assertEqual(legacy["alphaSource"], "constant")

    def test_color_and_alpha_key_times_are_independent(self):
        # Color keys use slots 0..1 at ctime; alpha keys use slots 0..2 at atime.
        raw = {
            "minMaxState": 1,
            "maxGradient": {
                "m_NumColorKeys": 2,
                "m_NumAlphaKeys": 3,
                "ctime0": 0,
                "ctime1": 65535,
                "atime0": 0,
                "atime1": 32768,
                "atime2": 65535,
                "key0": {"r": 1.0, "g": 0.0, "b": 0.0, "a": 0.1},
                "key1": {"r": 0.0, "g": 0.0, "b": 1.0, "a": 0.2},
                "key2": {"r": 1.0, "g": 1.0, "b": 1.0, "a": 0.9},
            },
        }
        out = _color_module_cfg({"enabled": True, "gradient": raw}, False)
        self.assertEqual(
            out["colorKeys"],
            [[0.0, [1.0, 0.0, 0.0]], [1.0, [0.0, 0.0, 1.0]]],
        )
        self.assertEqual(out["alphaKeys"][0], [0.0, 0.1])
        self.assertAlmostEqual(out["alphaKeys"][1][0], 0.5, places=4)
        self.assertEqual(out["alphaKeys"][1][1], 0.2)
        self.assertEqual(out["alphaKeys"][2], [1.0, 0.9])

    def test_disabled_two_gradients_legacy_keeps_max_alpha_only(self):
        col = {
            "enabled": False,
            "gradient": _gradient(
                [(0.0, (1, 1, 1), 0.0), (1.0, (1, 1, 1), 1.0)],
                min_keys=[(0.0, (1, 1, 1), 0.2), (1.0, (1, 1, 1), 0.4)],
                mode=3,
            ),
        }
        legacy = _color_module_cfg(col, False, respect_disabled=False)
        self.assertEqual(legacy["alphaSource"], "constant")
        self.assertNotIn("alphaKeysMin", legacy)
        self.assertNotIn("alphaMix", legacy)
        # extended profiles keep their previous behavior for golden compatibility
        ext = _color_module_cfg(col, True)
        self.assertIn("alphaKeysMin", ext)
        self.assertTrue(ext["alphaMix"])

    def test_two_gradients_fills_missing_white_side(self):
        raw = {
            "minMaxState": 3,
            "maxGradient": {"m_NumColorKeys": 0, "m_NumAlphaKeys": 0},
            "minGradient": {
                "m_NumColorKeys": 2,
                "m_NumAlphaKeys": 2,
                "ctime0": 0,
                "ctime1": 65535,
                "atime0": 0,
                "atime1": 65535,
                "key0": {"r": 0.0, "g": 0.0, "b": 1.0, "a": 1.0},
                "key1": {"r": 0.0, "g": 0.0, "b": 1.0, "a": 1.0},
            },
        }
        out = _color_module_cfg({"enabled": True, "gradient": raw}, False)
        self.assertEqual(
            out["colorKeys"],
            [[0.0, [1.0, 1.0, 1.0]], [1.0, [1.0, 1.0, 1.0]]],
        )
        self.assertEqual(
            out["colorKeysMin"],
            [[0.0, [0.0, 0.0, 1.0]], [1.0, [0.0, 0.0, 1.0]]],
        )
        self.assertTrue(out["colorMix"])


class GravityAndDelayDecoderTest(unittest.TestCase):
    def _raw(self, **ps_over):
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
            "ShapeModule": {"enabled": True, "type": 10, "m_Scale": {"x": 1.0, "y": 1.0, "z": 1.0}},
        }
        ps.update(ps_over)
        return {
            "node_name": "p",
            "path": "P/p",
            "wsx": 1.0,
            "local_scale": [1.0, 1.0, 1.0],
            "wq": (0.0, 0.0, 0.0, 1.0),
            "lq": (0.0, 0.0, 0.0, 1.0),
            "ps": ps,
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

    def test_gravity_modifier_two_constants_and_curve_are_emitted(self):
        raw = self._raw()
        raw["ps"]["InitialModule"]["gravityModifier"] = {
            "minMaxState": 3,
            "scalar": 0.2,
            "minScalar": 0.1,
        }
        model = self._build(raw, extended=False)["model"]
        self.assertEqual(model["gravityModifierCurve"]["mode"], 3)
        self.assertEqual(model["gravityModifierCurve"]["a"], 0.2)
        self.assertEqual(model["gravityModifierCurve"]["b"], 0.1)
        # old fallback remains for older consumers
        self.assertAlmostEqual(model["gravityModifier"], 0.15, places=6)
        # UI Canvas inverse scale (default 30 design px per Unity world unit)
        self.assertEqual(model["gravityUnitScale"], 30.0)
        model24 = self._build(raw, extended=False, ui_canvas_inverse_scale=24)["model"]
        self.assertEqual(model24["gravityUnitScale"], 24.0)

        raw2 = self._raw()
        raw2["ps"]["InitialModule"]["gravityModifier"] = {
            "minMaxState": 1,
            "scalar": 0.7,
            "minScalar": 0.0,
            "maxCurve": {
                "m_Curve": [
                    {"time": 0.0, "value": 1.0},
                    {"time": 1.0, "value": 0.2},
                ]
            },
        }
        model2 = self._build(raw2, extended=False)["model"]
        self.assertEqual(model2["gravityModifierCurve"]["mode"], 1)
        self.assertEqual(model2["gravityModifierCurve"]["keysA"], [[0.0, 1.0], [1.0, 0.2]])
        self.assertAlmostEqual(model2["gravityModifierCurve"]["a"], 0.7, places=6)

    def test_curve_is_zero_is_mode_aware(self):
        # mode 3 ignores residual keys; scalars are authoritative
        self.assertFalse(
            _curve_is_zero(
                {"mode": 3, "a": 1.5, "b": 1.0, "keysA": [[0.0, 0.0]], "keysB": [[0.0, 0.0]]}
            )
        )
        self.assertTrue(
            _curve_is_zero({"mode": 3, "a": 0.0, "b": 0.0, "keysA": [[0.0, 1.0]]})
        )
        # mode 2 TwoCurves shares `a` (scalar) for both curves; `b` is a
        # constant-mode residue and must not turn a zero curve non-zero.
        self.assertTrue(
            _curve_is_zero(
                {"mode": 2, "a": 0.0, "b": 0.5, "keysA": [[0.0, 1.0]], "keysB": []}
            )
        )
        self.assertTrue(
            _curve_is_zero(
                {"mode": 2, "a": 0.0, "b": 0.0, "keysA": [[0.0, 1.0]], "keysB": []}
            )
        )
        self.assertFalse(
            _curve_is_zero(
                {"mode": 2, "a": 0.5, "b": 0.0, "keysA": [[0.0, 0.0]], "keysB": []}
            )
        )
        self.assertFalse(
            _curve_is_zero(
                {
                    "mode": 2,
                    "a": 0.5,
                    "b": 0.0,
                    "keysA": [[0.0, 0.0]],
                    "keysB": [[0.0, 1.0]],
                }
            )
        )
        # mode 1: scalar multiplies keys
        self.assertTrue(_curve_is_zero({"mode": 1, "a": 0.0, "keysA": [[0.0, 1.0]]}))
        self.assertFalse(
            _curve_is_zero({"mode": 1, "a": 0.5, "keysA": [[0.0, 1.0], [1.0, 0.2]]})
        )
        # mode 0: only `a` is evaluated; minScalar residue ignored
        self.assertTrue(_curve_is_zero({"mode": 0, "a": 0.0, "b": 0.5}))
        # Serialized endpoint modes (0 PingPong / 1 Loop / 2 Clamp / 3 Default)
        # only wrap or clamp existing key values: all-zero keys stay zero and
        # endpoint slope metadata never creates a Linear extrapolation.
        for pre, post in ((1, 1), (0, 0), (2, 2), (3, 3)):
            self.assertTrue(
                _curve_is_zero(
                    {
                        "mode": 1,
                        "a": 1.0,
                        "keysA": [[0.5, 0.0]],
                        "pre": pre,
                        "post": post,
                        "headSlope": 2.0,
                        "tailSlope": 2.0,
                    }
                )
            )

    def test_scalar_curve_value_modes_and_min_curve_metadata(self):
        self.assertAlmostEqual(
            _scalar_curve_value(
                {
                    "minMaxState": 1,
                    "scalar": 0.7,
                    "maxCurve": {"m_Curve": [{"time": 0.0, "value": 1.0}]},
                }
            ),
            0.7,
        )
        self.assertAlmostEqual(
            _scalar_curve_value(
                {
                    "minMaxState": 2,
                    "scalar": 0.4,
                    "minScalar": 0.2,
                    "maxCurve": {"m_Curve": [{"time": 0.0, "value": 0.5}]},
                    "minCurve": {"m_Curve": [{"time": 0.0, "value": 1.0}]},
                }
            ),
            (0.4 * 0.5 + 0.4 * 1.0) / 2.0,
        )
        c = {
            "minMaxState": 2,
            "scalar": 1.0,
            "maxCurve": {
                "m_Curve": [{"time": 0.0, "value": 1.0, "inSlope": 0.0, "outSlope": 0.0}],
                "m_PreInfinity": 2,
                "m_PostInfinity": 2,
            },
            "minCurve": {
                "m_Curve": [
                    {"time": 0.5, "value": 0.0, "inSlope": 3.0, "outSlope": 4.0}
                ],
                "m_PreInfinity": 1,
                "m_PostInfinity": 1,
            },
        }
        out = _curve(c, 0.0, 0.0, extended=True, min_meta=True)
        self.assertEqual(out["preB"], 1)
        self.assertEqual(out["postB"], 1)
        self.assertEqual(out["headSlopeB"], 3.0)
        self.assertEqual(out["tailSlopeB"], 4.0)

    def test_gravity_modifier_mode3_with_residual_zero_keys_still_emits_curve(self):
        raw = self._raw()
        raw["ps"]["InitialModule"]["gravityModifier"] = {
            "minMaxState": 3,
            "scalar": 0.2,
            "minScalar": 0.1,
            "maxCurve": {"m_Curve": [{"time": 0.0, "value": 0.0}]},
            "minCurve": {"m_Curve": [{"time": 0.0, "value": 0.0}]},
        }
        model = self._build(raw, extended=False)["model"]
        self.assertIn("gravityModifierCurve", model)
        self.assertEqual(model["gravityModifierCurve"]["a"], 0.2)
        self.assertEqual(model["gravityModifierCurve"]["b"], 0.1)

    def test_gravity_modifier_mode2_two_curves_emits_curve(self):
        raw = self._raw()
        raw["ps"]["InitialModule"]["gravityModifier"] = {
            "minMaxState": 2,
            "scalar": 1.0,
            "minScalar": 0.2,
            "maxCurve": {
                "m_Curve": [
                    {"time": 0.0, "value": 0.4},
                    {"time": 1.0, "value": 0.8},
                ]
            },
            "minCurve": {
                "m_Curve": [
                    {"time": 0.0, "value": 0.5, "inSlope": 3.0, "outSlope": 0.0},
                    {"time": 1.0, "value": 1.0, "inSlope": 0.0, "outSlope": 4.0},
                ],
                "m_PreInfinity": 1,
                "m_PostInfinity": 1,
            },
        }
        model = self._build(raw, extended=False)["model"]
        curve = model["gravityModifierCurve"]
        self.assertEqual(curve["mode"], 2)
        self.assertEqual(curve["a"], 1.0)
        self.assertEqual(curve["b"], 1.0)  # shared scalar, minScalar residue ignored
        self.assertEqual(curve["keysA"][1], [1.0, 0.8])
        self.assertEqual(curve["keysB"][1], [1.0, 1.0])
        # full extrapolation metadata for the new curve field (even on legacy profiles)
        self.assertEqual(curve["pre"], 2)
        self.assertEqual(curve["preB"], 1)
        self.assertEqual(curve["postB"], 1)
        self.assertEqual(curve["headSlopeB"], 3.0)
        self.assertEqual(curve["tailSlopeB"], 4.0)

    def test_gravity_modifier_mode0_residue_min_scalar_is_ignored(self):
        raw = self._raw()
        raw["ps"]["InitialModule"]["gravityModifier"] = {
            "minMaxState": 0,
            "scalar": 0.0,
            "minScalar": 0.1,
        }
        model = self._build(raw, extended=True)["model"]
        self.assertEqual(model["gravityModifier"], 0.0)
        self.assertNotIn("gravityModifierCurve", model)
        self.assertNotIn("gravityUnitScale", model)

    def test_start_delay_mode0_residue_vs_mode3_random(self):
        raw = self._raw(startDelay={"minMaxState": 0, "scalar": 0.9, "minScalar": 0.0})
        model = self._build(raw, extended=False)["model"]
        self.assertAlmostEqual(model["startDelay"], 0.9)
        self.assertNotIn("startDelayCurve", model)

        raw3 = self._raw(startDelay={"minMaxState": 3, "scalar": 1.5, "minScalar": 1.0})
        model3 = self._build(raw3, extended=False)["model"]
        self.assertAlmostEqual(model3["startDelay"], 1.5)
        self.assertEqual(model3["startDelayCurve"]["mode"], 3)
        self.assertEqual(model3["startDelayCurve"]["a"], 1.5)
        self.assertEqual(model3["startDelayCurve"]["b"], 1.0)

    def test_projector_whitelist_keeps_new_particle_fields(self):
        model = {
            "type": "particle",
            "startDelayCurve": {"mode": 3, "a": 1.5, "b": 1.0},
            "gravityModifierCurve": {"mode": 3, "a": 0.2, "b": 0.1},
            "gravityUnitScale": 30.0,
            "colorModule": {
                "enabled": True,
                "mode": 4,
                "alphaKeys": [[0.0, 1.0]],
                "colorKeys": [[0.0, [1.0, 0.0, 0.0]]],
                "alphaSource": "colorModule",
            },
        }
        cleaned = _clean_particle_model(model)
        self.assertIn("startDelayCurve", cleaned)
        self.assertIn("gravityModifierCurve", cleaned)
        self.assertEqual(cleaned.get("gravityUnitScale"), 30.0)
        # Integration through _build_meshes keeps nested colorModule fields too
        meshes = _build_meshes({"textures": [], "spines": [], "particles": [{"model": model}]}, {})
        self.assertEqual(len(meshes), 1)
        self.assertEqual(meshes[0]["colorModule"]["mode"], 4)
        self.assertEqual(meshes[0]["colorModule"]["colorKeys"][0][1], [1.0, 0.0, 0.0])

    def test_noise_size_and_rotation_amount_are_decoded_for_legacy_profile(self):
        raw = self._raw()
        raw["ps"]["NoiseModule"] = {
            "enabled": True,
            "strength": {"minMaxState": 0, "scalar": 0.1},
            "frequency": 0.2,
            "positionAmount": {"scalar": 0.0},
            "sizeAmount": {"minMaxState": 0, "scalar": 0.5, "minScalar": 0.0},
            "rotationAmount": {"minMaxState": 0, "scalar": 0.3, "minScalar": 0.0},
        }
        model = self._build(raw, extended=False)["model"]
        self.assertEqual(model["noise"]["sizeAmount"]["a"], 0.5)
        self.assertEqual(model["noise"]["rotationAmount"]["a"], 0.3)


if __name__ == "__main__":
    unittest.main()
