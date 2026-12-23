"""Synthetic P1 particle decoder / projector / sub-emitter wiring tests.

Covers the new real-use P1 fields decoded from Unity ParticleSystem typetrees:
separate-axis size/rotation curves, 3D start rotation, ring buffer/culling/
simulation-space metadata, trail flags/modes, CustomData streams/components,
and enabled SubModule PPtr bindings + ``subOnly`` inference. All fixtures are
synthetic; no game assets are read or embedded.
"""

from __future__ import annotations

import json
import unittest
from types import SimpleNamespace
from unittest import mock

from tools.asset_pipeline.adapters.scene_model import (
    _curve_peak,
    _wire_sub_emitters,
    build_scene_model,
)
from tools.asset_pipeline.adapters.we_projector import (
    _build_meshes,
    _clean_particle_model,
)
from spine_particle_decoder import particle as particle_mod
from spine_particle_decoder.particle import (
    _custom_data_cfg,
    _rotation_separate_axes_fields,
    _size_module_cfg,
    _start_rotation_3d_fields,
    _sub_emitter_config,
    _trail_config,
    build_particle_model,
)


def _curve_raw(
    mode: int = 0,
    a: float = 1.0,
    b: float = 1.0,
    keys: list[tuple[float, float]] | None = None,
    b_keys: list[tuple[float, float]] | None = None,
) -> dict:
    def klist(ks):
        return [{"time": t, "value": v} for t, v in (ks or [])]

    return {
        "minMaxState": mode,
        "scalar": a,
        "minScalar": b,
        "maxCurve": {"m_Curve": klist(keys)},
        "minCurve": {"m_Curve": klist(b_keys)},
    }


def _particle_raw(**ps_over) -> dict:
    ps = {
        "scalingMode": 0,
        "EmissionModule": {
            "enabled": True,
            "rateOverTime": {"minMaxState": 0, "scalar": 1.0},
        },
        "InitialModule": {
            "enabled": True,
            "maxNumParticles": 8,
            "startLifetime": _curve_raw(0, 1.0, 1.0),
            "startSpeed": _curve_raw(0, 0.0, 0.0),
            "startSize": _curve_raw(0, 1.0, 1.0),
            "startRotation": _curve_raw(0, 0.25, 0.0),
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


def _build(raw: dict, **kw):
    store = mock.Mock()
    store.get.return_value = object()
    with mock.patch(
        "spine_particle_decoder.particle.describe_material",
        return_value=_MAT,
    ):
        return build_particle_model(store, raw, [], **kw)


class SizeAndRotationSeparateAxesTest(unittest.TestCase):
    def test_curve_peak_two_curves_uses_shared_scalar(self):
        # mode 2 shares `a` for both curves; `b` residue must not affect peak
        cfg = {
            "mode": 2,
            "a": 50.0,
            "b": 0.0,
            "keysA": [[0.0, 1.0]],
            "keysB": [[0.0, 0.5]],
        }
        self.assertAlmostEqual(_curve_peak(cfg), 50.0, places=6)

    def test_size_separate_axes_emitted_only_when_enabled(self):
        size_m = {
            "enabled": True,
            "separateAxes": True,
            "curve": _curve_raw(1, 1.0, 1.0, [(0.0, 1.0), (1.0, 0.5)]),
            "y": _curve_raw(1, 2.0, 2.0, [(0.0, 1.0), (1.0, 0.25)]),
            "z": _curve_raw(0, 0.75, 0.0),
        }
        out = _size_module_cfg(size_m, False)
        self.assertTrue(out["enabled"])
        self.assertEqual(out["curve"]["a"], 1.0)
        self.assertTrue(out["separateAxes"])
        self.assertEqual(out["y"]["a"], 2.0)
        self.assertEqual(out["y"]["keysA"], [[0.0, 1.0], [1.0, 0.25]])
        self.assertEqual(out["z"]["a"], 0.75)
        # disabled module with stale separateAxes must stay legacy-shaped
        disabled = _size_module_cfg(dict(size_m, enabled=False), False)
        self.assertEqual(set(disabled), {"enabled", "curve"})
        # absent separateAxes stays legacy-shaped even when enabled
        plain = _size_module_cfg({"enabled": True, "curve": _curve_raw()}, False)
        self.assertEqual(set(plain), {"enabled", "curve"})

        raw = _particle_raw(
            SizeModule={
                "enabled": True,
                "separateAxes": True,
                "curve": _curve_raw(0, 1.0, 0.0),
                "y": _curve_raw(0, 2.0, 0.0),
                "z": _curve_raw(0, 3.0, 0.0),
            }
        )
        model = _build(raw, extended=False)["model"]
        self.assertEqual(model["sizeModule"]["y"]["a"], 2.0)
        self.assertEqual(model["sizeModule"]["z"]["a"], 3.0)

        raw_disabled = _particle_raw(
            SizeModule={"enabled": False, "separateAxes": True, "y": _curve_raw(0, 2.0)}
        )
        model_disabled = _build(raw_disabled, extended=False)["model"]
        self.assertNotIn("separateAxes", model_disabled["sizeModule"])
        self.assertNotIn("y", model_disabled["sizeModule"])

    def test_rotation_separate_axes_emits_x_y_with_rotationcurve_as_z(self):
        rot_m = {
            "enabled": True,
            "separateAxes": True,
            "curve": _curve_raw(0, 0.5, 0.0),
            "x": _curve_raw(0, 0.25, 0.0),
            "y": _curve_raw(1, 1.0, 1.0, [(0.0, 0.0), (1.0, 2.0)]),
        }
        out = _rotation_separate_axes_fields(rot_m, False)
        self.assertTrue(out["rotationSeparateAxes"])
        self.assertEqual(out["rotationCurveX"]["a"], 0.25)
        self.assertEqual(out["rotationCurveY"]["keysA"][1], [1.0, 2.0])
        self.assertEqual(
            _rotation_separate_axes_fields(dict(rot_m, enabled=False), False), {}
        )
        self.assertEqual(
            _rotation_separate_axes_fields(dict(rot_m, separateAxes=False), False), {}
        )
        raw = _particle_raw(RotationModule=rot_m)
        model = _build(raw, extended=False)["model"]
        self.assertEqual(model["rotationCurve"]["a"], 0.5)  # existing Z curve
        self.assertTrue(model["rotationSeparateAxes"])
        self.assertEqual(model["rotationCurveX"]["a"], 0.25)

    def test_rotation3d_emits_axes_and_z_falls_back_to_start_rotation(self):
        init = {
            "rotation3D": True,
            "startRotation": _curve_raw(0, 0.25, 0.0),
            "startRotationX": _curve_raw(0, 1.5, 0.0),
            "startRotationY": _curve_raw(3, 0.5, -0.5),
        }
        fields = _start_rotation_3d_fields(init, False)
        self.assertTrue(fields["startRotation3D"])
        self.assertEqual(fields["startRotationX"]["a"], 1.5)
        self.assertEqual(fields["startRotationY"]["mode"], 3)
        self.assertEqual(fields["startRotationY"]["b"], -0.5)
        # serialized typetrees have no startRotationZ; legacy startRotation is Z
        self.assertEqual(fields["startRotationZ"]["a"], 0.25)
        # explicit startRotationZ wins when present
        explicit = dict(init, startRotationZ=_curve_raw(0, 2.0, 0.0))
        self.assertEqual(
            _start_rotation_3d_fields(explicit, False)["startRotationZ"]["a"], 2.0
        )
        # default / 2D systems add nothing
        self.assertEqual(_start_rotation_3d_fields({}, False), {})
        self.assertEqual(_start_rotation_3d_fields({"rotation3D": False}, False), {})

        raw = _particle_raw(InitialModule={
            "enabled": True,
            "maxNumParticles": 4,
            "startLifetime": _curve_raw(),
            "startSpeed": _curve_raw(0, 0.0, 0.0),
            "startSize": _curve_raw(),
            "startRotation": _curve_raw(0, -0.2, 0.0),
            "startRotationX": _curve_raw(0, 1.2, 0.0),
            "startRotationY": _curve_raw(0, -0.4, 0.0),
            "rotation3D": True,
            "startColor": {"minMaxState": 0, "maxColor": {"r": 1, "g": 1, "b": 1, "a": 1}},
        })
        model = _build(raw, extended=False)["model"]
        self.assertTrue(model["startRotation3D"])
        self.assertEqual(model["startRotationZ"]["a"], -0.2)
        self.assertEqual(model["startRotationX"]["a"], 1.2)
        self.assertEqual(model["startRotationY"]["a"], -0.4)


class RingBufferCullingAndSpaceTest(unittest.TestCase):
    def test_non_default_metadata_emitted_and_defaults_omitted(self):
        raw = _particle_raw(
            ringBufferMode=2,
            ringBufferLoopRange={"x": 0.125, "y": 0.875},
            cullingMode=3,
            moveWithTransform=1,
        )
        model = _build(raw, extended=False)["model"]
        self.assertEqual(model["ringBufferMode"], 2)
        self.assertEqual(model["ringBufferLoopRange"], [0.125, 0.875])
        self.assertEqual(model["cullingMode"], 3)
        self.assertEqual(model["simulationSpace"], "world")

        baseline = _build(_particle_raw(), extended=False)["model"]
        for key in (
            "ringBufferMode",
            "ringBufferLoopRange",
            "cullingMode",
            "simulationSpace",
        ):
            self.assertNotIn(key, baseline)

    def test_custom_simulation_space_is_warned_not_guessed(self):
        warnings: list[str] = []
        raw = _particle_raw(moveWithTransform=2)
        built = _build(raw, extended=False, warnings=warnings)
        self.assertNotIn("simulationSpace", built["model"])
        self.assertIn(
            "moveWithTransform=2 (Custom simulation space)", built["meta"]["unsupported"]
        )
        self.assertTrue(any("moveWithTransform=2" in w for w in warnings))

    def test_ring_buffer_loop_range_missing_is_optional(self):
        model = _build(_particle_raw(ringBufferMode=1), extended=False)["model"]
        self.assertEqual(model["ringBufferMode"], 1)
        self.assertNotIn("ringBufferLoopRange", model)


class TrailConfigP1Test(unittest.TestCase):
    def test_default_trail_keeps_legacy_key_set(self):
        out = _trail_config({"TrailModule": {"enabled": True}})
        self.assertEqual(
            set(out),
            {
                "enabled",
                "lifetime",
                "minVertexDistance",
                "width",
                "textureMode",
                "colorOverTrailAlpha",
                "colorOverLifetimeAlpha",
                "maxPoints",
            },
        )
        self.assertEqual(out["textureMode"], 0)

    def test_non_default_flags_modes_and_explicit_zero_ratio(self):
        out = _trail_config(
            {
                "TrailModule": {
                    "enabled": True,
                    "mode": 1,
                    "ratio": 0.0,
                    "ribbonCount": 2,
                    "textureMode": 2,
                    "worldSpace": True,
                    "dieWithParticles": False,
                    "sizeAffectsWidth": True,
                    "sizeAffectsLifetime": True,
                    "inheritParticleColor": False,
                    "attachRibbonsToTransform": True,
                    "splitSubEmitterRibbons": True,
                    "generateLightingData": True,
                }
            }
        )
        self.assertEqual(out["mode"], 1)
        self.assertIn("ratio", out)
        self.assertEqual(out["ratio"], 0.0)  # explicit 0 must not collapse to 1
        self.assertEqual(out["ribbonCount"], 2)
        self.assertEqual(out["textureMode"], 2)
        self.assertTrue(out["worldSpace"])
        self.assertIs(out["dieWithParticles"], False)
        self.assertTrue(out["sizeAffectsWidth"])
        self.assertTrue(out["sizeAffectsLifetime"])
        self.assertIs(out["inheritParticleColor"], False)
        self.assertTrue(out["attachRibbonsToTransform"])
        self.assertTrue(out["splitSubEmitterRibbons"])
        self.assertTrue(out["generateLightingData"])
        # explicit default values stay omitted
        defaults = _trail_config(
            {
                "TrailModule": {
                    "enabled": True,
                    "mode": 0,
                    "ratio": 1.0,
                    "ribbonCount": 1,
                    "worldSpace": False,
                    "dieWithParticles": True,
                    "sizeAffectsWidth": False,
                    "sizeAffectsLifetime": False,
                    "inheritParticleColor": True,
                }
            }
        )
        for key in (
            "mode",
            "ratio",
            "ribbonCount",
            "worldSpace",
            "dieWithParticles",
            "sizeAffectsWidth",
            "sizeAffectsLifetime",
            "inheritParticleColor",
        ):
            self.assertNotIn(key, defaults)

    def test_trail_max_points_scales_with_particle_lifetime_multiplier(self):
        """Unity 实测：trail 有效寿命 = lifetime × 粒子寿命；60fps 需要足够点数。"""
        hudie = _trail_config(
            {"TrailModule": {"enabled": True, "lifetime": {"scalar": 0.1}}},
            {"mode": 0, "a": 12.0, "b": 7.0, "keysA": [], "keysB": []},
        )
        self.assertEqual(hudie["lifetime"], 0.1)
        self.assertEqual(hudie["maxPoints"], 81)
        trail01 = _trail_config(
            {"TrailModule": {"enabled": True, "lifetime": {"scalar": 0.5}}},
            {"mode": 3, "a": 8.0, "b": 10.0, "keysA": [], "keysB": []},
        )
        self.assertEqual(trail01["maxPoints"], 308)
        # 无 startLifetime 时：0.5s×1s×60=30 → 最小 64
        self.assertEqual(
            _trail_config({"TrailModule": {"enabled": True}})["maxPoints"], 64
        )


class CustomDataP1Test(unittest.TestCase):
    def test_vector0_0_only_preserves_legacy_shape(self):
        cd = {
            "enabled": True,
            "mode0": 1,
            "mode1": 0,
            "vectorComponentCount0": 4,
            "vectorComponentCount1": 4,
            "vector0_0": _curve_raw(1, 0.3, 0.0, [(0.0, 1.0), (1.0, -1.0)]),
            "vector0_1": _curve_raw(0, 0.0, 0.0),
            "vector1_0": _curve_raw(0, 0.0, 0.0),
        }
        out = _custom_data_cfg(cd, {"offon": 1.0}, False)
        self.assertEqual(set(out), {"enabled", "offon", "curve"})
        self.assertEqual(out["curve"]["a"], 0.3)

    def test_extra_streams_and_components_decoded(self):
        cd = {
            "enabled": True,
            "mode0": 1,
            "mode1": 1,
            "vectorComponentCount0": 4,
            "vectorComponentCount1": 4,
            "vector0_0": _curve_raw(1, 1.0, 0.0, [(0.0, -1.0), (1.0, 1.0)]),
            "vector0_1": _curve_raw(0, 0.07, 0.0),
            "vector0_2": _curve_raw(0, 0.0, 0.0),
            "vector1_0": _curve_raw(0, 1.14, 0.0),
            "vector1_3": _curve_raw(0, 0.63, 0.0),
        }
        out = _custom_data_cfg(cd, {"offon": 0.0}, False)
        self.assertEqual(out["componentCounts"], [4, 4])
        self.assertEqual(out["modes"], [1, 1])
        self.assertEqual(
            set(out["vectors"]),
            {"vector0_0", "vector0_1", "vector1_0", "vector1_3"},
        )
        self.assertEqual(out["vectors"]["vector0_1"]["a"], 0.07)
        self.assertEqual(out["vectors"]["vector1_0"]["a"], 1.14)
        # legacy alias stays vector0_0
        self.assertEqual(out["curve"]["a"], 1.0)

    def test_only_non_first_component_active(self):
        # NankungLin_S2 dianxian01 shape: only vector0_2 non-zero
        out = _custom_data_cfg(
            {
                "enabled": True,
                "mode0": 1,
                "mode1": 0,
                "vectorComponentCount0": 4,
                "vectorComponentCount1": 4,
                "vector0_2": _curve_raw(1, 1.0, 0.0, [(0.0, -1.0), (1.0, 1.0)]),
            },
            {"offon": 0.0},
            False,
        )
        self.assertEqual(set(out["vectors"]), {"vector0_2"})
        self.assertNotIn("vector0_0", out["vectors"])

    def test_disabled_module_never_emits_new_fields(self):
        out = _custom_data_cfg(
            {
                "enabled": False,
                "mode0": 0,
                "mode1": 0,
                "vector0_0": _curve_raw(0, 1.0, 0.0),
                "vector1_2": _curve_raw(0, 2.0, 0.0),
            },
            {"offon": 0.0},
            False,
        )
        self.assertEqual(set(out), {"enabled", "offon", "curve"})

    def test_custom_mode_or_count_metadata_preserved_without_extra_vectors(self):
        out = _custom_data_cfg(
            {
                "enabled": True,
                "mode0": 2,
                "mode1": 0,
                "vectorComponentCount0": 4,
                "vectorComponentCount1": 4,
                "vector0_0": _curve_raw(0, 1.0, 0.0),
            },
            {"offon": 0.0},
            False,
        )
        self.assertEqual(out["modes"], [2, 0])
        self.assertEqual(out["componentCounts"], [4, 4])


class _Obj:
    def __init__(self, pid: int, type_name: str | None = None):
        self.path_id = pid
        self.type = SimpleNamespace(name=type_name) if type_name else None


class SubEmitterDecodeTest(unittest.TestCase):
    def _fixtures(self):
        ps101 = _Obj(101, "ParticleSystem")
        go201 = _Obj(201)
        bad102 = _Obj(102, "Texture2D")
        objs = {101: ps101, 102: bad102, 201: go201}
        trees = {
            101: {"m_GameObject": {"m_PathID": 201}},
            201: {"m_Name": "SubEmitter0"},
            102: {"m_GameObject": {"m_PathID": 201}},
        }

        def resolve(_store, bundle, env, pptr, _cands):
            pid = int((pptr or {}).get("m_PathID", 0) or 0)
            if pid in objs:
                return objs[pid], bundle, env
            return None, None, None

        return resolve, (lambda obj: trees.get(obj.path_id, {}))

    def _call(self, sub_m, warnings):
        resolve, read_tt = self._fixtures()
        env = object()
        with mock.patch.object(particle_mod, "resolve_pptr", side_effect=resolve), mock.patch.object(
            particle_mod, "read_typetree", side_effect=read_tt
        ):
            return _sub_emitter_config(
                mock.Mock(), "x.ab", env, sub_m, [], warnings, "node"
            )

    def test_enabled_bindings_inherit_probability_and_enabled_filter(self):
        warnings: list[str] = []
        bindings, targets = self._call(
            {
                "enabled": True,
                "subEmitters": [
                    {"emitter": {"m_FileID": 0, "m_PathID": 0}, "type": 0},
                    {
                        "emitter": {"m_FileID": 0, "m_PathID": 101},
                        "type": 2,
                        "properties": 3,
                        "emitProbability": 0.5,
                    },
                ],
            },
            warnings,
        )
        self.assertEqual(warnings, [])
        self.assertEqual(
            bindings,
            [
                {
                    "target": "SubEmitter0",
                    "trigger": "death",
                    "inherit": ["color", "size"],
                    "probability": 0.5,
                }
            ],
        )
        self.assertEqual(
            targets, [{"bundle": "x.ab", "pid": 101, "name": "SubEmitter0"}]
        )

        # module disabled => every entry ignored even with a valid PPtr
        warnings2: list[str] = []
        b2, t2 = self._call(
            {
                "enabled": False,
                "subEmitters": [
                    {"emitter": {"m_FileID": 0, "m_PathID": 101}, "type": 0}
                ],
            },
            warnings2,
        )
        self.assertEqual((b2, t2, warnings2), ([], [], []))

    def test_null_skipped_and_stale_or_wrong_pptr_warned(self):
        warnings: list[str] = []
        bindings, targets = self._call(
            {
                "enabled": True,
                "subEmitters": [
                    {"emitter": {"m_FileID": 0, "m_PathID": 0}, "type": 0},
                    {"emitter": {"m_FileID": 0, "m_PathID": 999}, "type": 0},
                    {"emitter": {"m_FileID": 0, "m_PathID": 102}, "type": 0},
                    {"emitter": {"m_FileID": 0, "m_PathID": 101}, "type": 9},
                ],
            },
            warnings,
        )
        self.assertEqual(bindings, [])
        self.assertEqual(targets, [])
        self.assertEqual(len(warnings), 3)
        self.assertTrue(any("stale/unresolved" in w for w in warnings))
        self.assertTrue(any("not a ParticleSystem" in w for w in warnings))
        self.assertTrue(any("trigger type 9" in w for w in warnings))

    def test_build_particle_model_emits_bindings_and_meta(self):
        resolve, read_tt = self._fixtures()
        warnings: list[str] = []
        raw = _particle_raw(
            SubModule={
                "enabled": True,
                "subEmitters": [
                    {"emitter": {"m_FileID": 0, "m_PathID": 101}, "type": 0}
                ],
            }
        )
        store = mock.Mock()
        store.get.return_value = object()
        with mock.patch.object(particle_mod, "resolve_pptr", side_effect=resolve), mock.patch.object(
            particle_mod, "read_typetree", side_effect=read_tt
        ), mock.patch.object(particle_mod, "describe_material", return_value=_MAT):
            built = build_particle_model(store, raw, [], extended=False, warnings=warnings)
        model = built["model"]
        self.assertEqual(
            model["subEmitters"], [{"target": "SubEmitter0", "trigger": "birth"}]
        )
        self.assertEqual(
            built["meta"]["sub_emitter_targets"],
            [{"bundle": "x.ab", "pid": 101, "name": "SubEmitter0"}],
        )
        self.assertFalse(any("not wired yet" in w for w in warnings))

        # disabled module with the same real PPtr emits nothing and no warning
        warnings2: list[str] = []
        raw2 = _particle_raw(
            SubModule={
                "enabled": False,
                "subEmitters": [
                    {"emitter": {"m_FileID": 0, "m_PathID": 101}, "type": 0}
                ],
            }
        )
        with mock.patch.object(particle_mod, "resolve_pptr", side_effect=resolve), mock.patch.object(
            particle_mod, "read_typetree", side_effect=read_tt
        ), mock.patch.object(particle_mod, "describe_material", return_value=_MAT):
            built2 = build_particle_model(store, raw2, [], extended=False, warnings=warnings2)
        self.assertNotIn("subEmitters", built2["model"])
        self.assertEqual(warnings2, [])


class WireSubEmittersTest(unittest.TestCase):
    def _item(self, name, pid, **model_extra):
        model = {"type": "particle", "name": name, **model_extra}
        meta = {"ps_pid": pid, "source_bundle": "b.ab"}
        return {"model": model, "meta": meta}

    def test_duplicate_target_names_resolve_by_pptr_identity(self):
        parent_a = self._item(
            "glow",
            1,
            subEmitters=[{"target": "SubEmitter0", "trigger": "birth"}],
        )
        parent_a["meta"]["sub_emitter_targets"] = [
            {"bundle": "b.ab", "pid": 201, "name": "SubEmitter0"}
        ]
        target_a = self._item("SubEmitter0", 201)
        parent_b = self._item(
            "glow_2",
            2,
            subEmitters=[{"target": "SubEmitter0", "trigger": "birth"}],
        )
        parent_b["meta"]["sub_emitter_targets"] = [
            {"bundle": "b.ab", "pid": 202, "name": "SubEmitter0"}
        ]
        target_b = self._item("SubEmitter0_2", 202)
        items = [parent_a, target_a, parent_b, target_b]
        warnings: list[str] = []
        _wire_sub_emitters(items, warnings)
        self.assertEqual(warnings, [])
        self.assertEqual(parent_a["model"]["subEmitters"][0]["target"], "SubEmitter0")
        self.assertEqual(parent_b["model"]["subEmitters"][0]["target"], "SubEmitter0_2")
        self.assertTrue(target_a["model"]["subOnly"])
        self.assertTrue(target_b["model"]["subOnly"])
        self.assertNotIn("subOnly", parent_a["model"])
        self.assertNotIn("subOnly", parent_b["model"])

    def test_instance_max_num_is_inferred_from_target_emission_when_absent(self):
        parent = self._item(
            "glow",
            1,
            subEmitters=[
                {"target": "bursty", "trigger": "birth"},
                {"target": "streamy", "trigger": "birth"},
                {"target": "explicit", "trigger": "birth", "instanceMaxNum": 7},
            ],
        )
        parent["meta"]["sub_emitter_targets"] = [
            {"bundle": "b.ab", "pid": 201, "name": "bursty"},
            {"bundle": "b.ab", "pid": 202, "name": "streamy"},
            {"bundle": "b.ab", "pid": 203, "name": "explicit"},
        ]
        curve = lambda mode, a, b=0.0: {
            "mode": mode, "a": a, "b": b, "keysA": [], "keysB": []
        }
        bursty = self._item(
            "bursty",
            201,
            maxNumParticles=1000,
            startLifetime=curve(0, 1.0),
            emission={
                "rateOverTime": curve(0, 0.0),
                "bursts": [{"time": 0.0, "count": curve(0, 5.0)}],
            },
        )
        streamy = self._item(
            "streamy",
            202,
            maxNumParticles=100,
            startLifetime=curve(3, 1.0, 4.0),
            emission={
                "rateOverTime": curve(0, 10.0),
                "bursts": [{"time": 0.0, "count": curve(0, 2.0)}],
            },
        )
        explicit = self._item(
            "explicit",
            203,
            maxNumParticles=1000,
            startLifetime=curve(0, 1.0),
            emission={"rateOverTime": curve(0, 0.0), "bursts": []},
        )
        warnings: list[str] = []
        _wire_sub_emitters([parent, bursty, streamy, explicit], warnings)
        self.assertEqual(warnings, [])
        p_bindings = parent["model"]["subEmitters"]
        self.assertEqual(p_bindings[0]["instanceMaxNum"], 8)   # ceil(1.5*5)
        self.assertEqual(p_bindings[1]["instanceMaxNum"], 60)  # ceil(1.5*10*4)
        self.assertEqual(p_bindings[2]["instanceMaxNum"], 7)   # explicit preserved
        # model without target emission remains unchanged (hand-authored configs)
        bare = self._item(
            "bare",
            204,
            subEmitters=[{"target": "tiny", "trigger": "birth"}],
        )
        tiny = self._item("tiny", 205)
        bare["meta"]["sub_emitter_targets"] = [
            {"bundle": "b.ab", "pid": 205, "name": "tiny"}
        ]
        _wire_sub_emitters([bare, tiny], warnings)
        self.assertNotIn("instanceMaxNum", bare["model"]["subEmitters"][0])

    def test_only_executed_acyclic_bindings_mark_target_sub_only(self):
        # 自引用、collision 与环上被丢弃的边不能让目标/父被误标 subOnly；
        # P3 起 manual 可执行（triggerManualSubEmitter）⇒ 目标应标 subOnly
        selfp = self._item(
            "selfp",
            10,
            subEmitters=[{"target": "selfp", "trigger": "birth"}],
        )
        manual_p = self._item(
            "manualp",
            11,
            subEmitters=[{"target": "manualt", "trigger": "manual"}],
        )
        manual_t = self._item("manualt", 12)
        coll_p = self._item(
            "collp",
            13,
            subEmitters=[{"target": "collt", "trigger": "collision"}],
        )
        coll_t = self._item("collt", 14)
        cyc_a = self._item(
            "cyca",
            15,
            subEmitters=[{"target": "cycb", "trigger": "birth"}],
        )
        cyc_b = self._item(
            "cycb",
            16,
            subEmitters=[{"target": "cyca", "trigger": "birth"}],
        )
        warnings: list[str] = []
        _wire_sub_emitters(
            [selfp, manual_p, manual_t, coll_p, coll_t, cyc_a, cyc_b],
            warnings,
        )
        self.assertEqual(warnings, [])
        self.assertNotIn("subOnly", selfp["model"])
        self.assertTrue(selfp["model"]["subEmitters"])
        self.assertTrue(manual_t["model"]["subOnly"])
        self.assertNotIn("subOnly", coll_t["model"])
        # a→b kept (marks b), b→a closes cycle and is not applied (a stays top-level)
        self.assertNotIn("subOnly", cyc_a["model"])
        self.assertTrue(cyc_b["model"]["subOnly"])

    def test_same_ps_pid_in_different_effects_resolves_by_effect_id(self):
        def item(name, pid, effect_id=None):
            model = {"type": "particle", "name": name}
            meta = {"ps_pid": pid, "source_bundle": "b.ab"}
            if effect_id is not None:
                meta["effect_id"] = effect_id
            return {"model": model, "meta": meta}

        pa = item("fx_a_glow", 10, 101)
        pb = item("fx_b_glow", 10, 102)
        for p, target in ((pa, "fx_a_SubEmitter0"), (pb, "fx_b_SubEmitter0")):
            p["model"]["subEmitters"] = [{"target": "SubEmitter0", "trigger": "birth"}]
            p["meta"]["sub_emitter_targets"] = [
                {"bundle": "b.ab", "pid": 201, "name": "SubEmitter0"}
            ]
        ta = item("fx_a_SubEmitter0", 201, 101)
        tb = item("fx_b_SubEmitter0", 201, 102)
        warnings: list[str] = []
        _wire_sub_emitters([pa, ta, pb, tb], warnings)
        self.assertEqual(warnings, [])
        self.assertEqual(pa["model"]["subEmitters"][0]["target"], "fx_a_SubEmitter0")
        self.assertEqual(pb["model"]["subEmitters"][0]["target"], "fx_b_SubEmitter0")
        self.assertTrue(ta["model"]["subOnly"])
        self.assertTrue(tb["model"]["subOnly"])

    def test_target_outside_collected_scene_warns_and_drops_binding(self):
        parent = self._item(
            "glow",
            1,
            subEmitters=[{"target": "SubEmitter0", "trigger": "birth"}],
        )
        parent["meta"]["sub_emitter_targets"] = [
            {"bundle": "b.ab", "pid": 999, "name": "SubEmitter0"}
        ]
        warnings: list[str] = []
        _wire_sub_emitters([parent], warnings)
        self.assertNotIn("subEmitters", parent["model"])
        self.assertNotIn("subOnly", parent["model"])
        self.assertEqual(len(warnings), 1)
        self.assertIn("cannot be mapped to a mesh", warnings[0])

    def test_bad_bundle_identity_does_not_match_same_pid_other_bundle(self):
        parent = self._item(
            "glow",
            1,
            subEmitters=[{"target": "SubEmitter0", "trigger": "birth"}],
        )
        parent["meta"]["sub_emitter_targets"] = [
            {"bundle": "other.ab", "pid": 201, "name": "SubEmitter0"}
        ]
        target = self._item("SubEmitter0", 201)
        warnings: list[str] = []
        _wire_sub_emitters([parent, target], warnings)
        self.assertNotIn("subEmitters", parent["model"])
        self.assertNotIn("subOnly", target["model"])
        self.assertEqual(len(warnings), 1)


class SceneModelDuplicatePathIntegrationTest(unittest.TestCase):
    def test_duplicate_names_and_paths_remapped_after_dedupe(self):
        raw = {
            "images": [],
            "spines": [],
            "animations": [],
            "warnings": [],
            "particles": [
                {"node_name": "glow", "path": "Root/A/glow", "order": 1, "dfs": 1,
                 "ui_x": 0.0, "ui_y": 0.0, "ps_pid": 1},
                {"node_name": "SubEmitter0", "path": "Root/A/glow/SubEmitter0",
                 "order": 1, "dfs": 2, "ui_x": 0.0, "ui_y": 0.0, "ps_pid": 201},
                {"node_name": "glow", "path": "Root/B/glow", "order": 1, "dfs": 3,
                 "ui_x": 0.0, "ui_y": 0.0, "ps_pid": 2},
                {"node_name": "SubEmitter0", "path": "Root/B/glow/SubEmitter0",
                 "order": 1, "dfs": 4, "ui_x": 0.0, "ui_y": 0.0, "ps_pid": 202},
                {"node_name": "orphan", "path": "Root/C/orphan", "order": 1, "dfs": 5,
                 "ui_x": 0.0, "ui_y": 0.0, "ps_pid": 3},
            ],
        }
        profile = {
            "canvas": {"width": 1700, "height": 750, "fov": 29.990158, "cameraX": 0.0},
            "calibration": {},
            "template": {},
        }
        refs = {
            1: (True, 201),
            2: (True, 202),
            3: (True, 999),  # target not present in the collected scene
            201: (False, None),
            202: (False, None),
        }

        def fake_build(_store, raw_pt, *_args, **_kwargs):
            inherits_sub, tpid = refs[int(raw_pt["ps_pid"])]
            model = {
                "type": "particle",
                "name": str(raw_pt["node_name"]),
                "renderer": {"alignment": 0},
                "localScale": 1.0,
            }
            if inherits_sub:
                model["subEmitters"] = [{"target": "SubEmitter0", "trigger": "birth"}]
            meta = {
                "ps_pid": int(raw_pt["ps_pid"]),
                "source_bundle": "x.ab",
                "path": raw_pt["path"],
            }
            if inherits_sub:
                meta["sub_emitter_targets"] = [
                    {"bundle": "x.ab", "pid": tpid, "name": "SubEmitter0"}
                ]
            return {"model": model, "meta": meta}

        with mock.patch(
            "tools.asset_pipeline.adapters.scene_model.build_particle_model",
            side_effect=fake_build,
        ):
            scene = build_scene_model(
                store=None,  # type: ignore[arg-type]
                raw_prefab=raw,
                selected={"skin_key": "T", "slug": "T", "runtime": "spine", "control_id": None},
                catalog={},
                repo=object(),  # only used by events builder; empty catalog path
                profile=profile,
                base_dir=__import__("pathlib").Path("."),
            )
        by_path = {p["meta"]["path"]: p for p in scene["particles"]}
        names = {p["meta"]["path"]: p["model"]["name"] for p in scene["particles"]}
        self.assertEqual(names["Root/B/glow"], "glow_2")
        self.assertEqual(names["Root/B/glow/SubEmitter0"], "SubEmitter0_2")
        # each parent targets its own same-named child by PPtr identity
        self.assertEqual(
            by_path["Root/A/glow"]["model"]["subEmitters"][0]["target"],
            names["Root/A/glow/SubEmitter0"],
        )
        self.assertEqual(
            by_path["Root/B/glow"]["model"]["subEmitters"][0]["target"],
            names["Root/B/glow/SubEmitter0"],
        )
        self.assertTrue(by_path["Root/A/glow/SubEmitter0"]["model"]["subOnly"])
        self.assertTrue(by_path["Root/B/glow/SubEmitter0"]["model"]["subOnly"])
        # orphan parent's target is outside the collected scene: warned + dropped
        self.assertNotIn("subEmitters", by_path["Root/C/orphan"]["model"])
        self.assertTrue(
            any("cannot be mapped to a mesh" in w for w in scene["warnings"])
        )


class ProjectorP1WhitelistTest(unittest.TestCase):
    def _full_model(self):
        return {
            "type": "particle",
            "name": "p",
            "sizeModule": {
                "enabled": True,
                "curve": {"mode": 0, "a": 1.0, "b": 1.0, "keysA": [], "keysB": []},
                "separateAxes": True,
                "y": {"mode": 0, "a": 2.0, "b": 2.0, "keysA": [], "keysB": []},
                "z": {"mode": 0, "a": 3.0, "b": 3.0, "keysA": [], "keysB": []},
            },
            "rotationSeparateAxes": True,
            "rotationCurveX": {"mode": 0, "a": 0.1, "b": 0.0, "keysA": [], "keysB": []},
            "rotationCurveY": {"mode": 0, "a": 0.2, "b": 0.0, "keysA": [], "keysB": []},
            "startRotation3D": True,
            "startRotationX": {"mode": 0, "a": 1.0, "b": 0.0, "keysA": [], "keysB": []},
            "startRotationY": {"mode": 0, "a": 2.0, "b": 0.0, "keysA": [], "keysB": []},
            "startRotationZ": {"mode": 0, "a": 3.0, "b": 0.0, "keysA": [], "keysB": []},
            "ringBufferMode": 2,
            "ringBufferLoopRange": [0.0, 1.0],
            "cullingMode": 3,
            "simulationSpace": "world",
            "customData": {
                "enabled": True,
                "offon": 1.0,
                "curve": {"mode": 1, "a": 1.0, "b": 0.0, "keysA": [], "keysB": []},
                "componentCounts": [4, 4],
                "modes": [1, 1],
                "vectors": {
                    "vector0_1": {"mode": 0, "a": 0.07, "b": 0.0, "keysA": [], "keysB": []}
                },
            },
            "trail": {
                "enabled": True,
                "textureMode": 2,
                "worldSpace": True,
                "dieWithParticles": False,
                "inheritParticleColor": False,
                "sizeAffectsWidth": True,
                "ratio": 0.0,
            },
            "subEmitters": [{"target": "SubEmitter0", "trigger": "birth"}],
            "subOnly": True,
            "meta_only": {"drop": True},
        }

    def test_clean_particle_keeps_every_p1_field_and_nested_payload(self):
        model = self._full_model()
        clean = _clean_particle_model(model)
        for key in (
            "sizeModule",
            "rotationSeparateAxes",
            "rotationCurveX",
            "rotationCurveY",
            "startRotation3D",
            "startRotationX",
            "startRotationY",
            "startRotationZ",
            "ringBufferMode",
            "ringBufferLoopRange",
            "cullingMode",
            "simulationSpace",
            "customData",
            "trail",
            "subEmitters",
            "subOnly",
        ):
            self.assertIn(key, clean)
        self.assertNotIn("meta_only", clean)
        self.assertEqual(clean["sizeModule"]["y"]["a"], 2.0)
        self.assertEqual(clean["sizeModule"]["z"]["a"], 3.0)
        self.assertEqual(clean["customData"]["vectors"]["vector0_1"]["a"], 0.07)
        self.assertEqual(clean["trail"]["ratio"], 0.0)
        self.assertFalse(clean["trail"]["dieWithParticles"])
        self.assertTrue(clean["trail"]["worldSpace"])
        self.assertEqual(clean["subEmitters"][0]["target"], "SubEmitter0")
        # projector integration preserves the same keys
        meshes = _build_meshes(
            {"textures": [], "spines": [], "particles": [{"model": model}]}, {}
        )
        self.assertEqual(len(meshes), 1)
        mesh = meshes[0]
        for key in (
            "rotationSeparateAxes",
            "startRotation3D",
            "ringBufferMode",
            "cullingMode",
            "simulationSpace",
            "subEmitters",
            "subOnly",
        ):
            self.assertIn(key, mesh)
        self.assertEqual(mesh["customData"]["modes"], [1, 1])
        self.assertEqual(mesh["trail"]["inheritParticleColor"], False)

    def test_old_particle_output_keys_unchanged_without_p1_features(self):
        built = _build(_particle_raw(), extended=False)
        model = built["model"]
        for key in (
            "rotationSeparateAxes",
            "rotationCurveX",
            "rotationCurveY",
            "startRotation3D",
            "startRotationX",
            "startRotationY",
            "startRotationZ",
            "ringBufferMode",
            "ringBufferLoopRange",
            "cullingMode",
            "simulationSpace",
            "subEmitters",
            "subOnly",
        ):
            self.assertNotIn(key, model)
        self.assertEqual(set(model["sizeModule"]), {"enabled", "curve"})
        self.assertEqual(set(model["customData"]), {"enabled", "offon", "curve"})


if __name__ == "__main__":
    unittest.main()
