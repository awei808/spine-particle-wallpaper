"""Synthetic offline tests for action-FX z ordering, pool separation, fudgeToZ.

Covers the 2026-12-29 §1.10 fixes:
  * action_effects.py models normal / marry action pools by each controller
    field (normal pool still contributes its normal branch even when the same
    id also appears in MarryAction) and preserves prefab local z (``ui_wz``);
  * scene_model.py orders each action-effect group by real sortingFudge
    (smaller fudge = front; DFS tie-break) — Alisa_S3 paper-book layers;
  * any existing same-order layer (not only the character) is the SAME layer:
    prefab local z is the primary key, then sortingFudge within the same
    local-z plane (Ennis_S3 an/glow local z +5 behind the character; Alisa_S3
    book layers local z 0 ordered by fudge); EffectOrder > / < existing orders
    stay strictly front / behind;
  * sub-emitter targets follow their parent's config z AND reprojected
    x/y/unitScale (no z.mismatch, same ui coords ⇒ identical placement);
  * pipeline emits a positive ``renderer.fudgeToZ`` for NON-ZERO-FUDGE
    background particles only (Unity direction under
    ``zShift = -(sortingFudge * fudgeToZ)``); zero fudge emits no field;
    action-effect particles keep their statically ordered z as the single
    source of truth and must not be shifted twice.  Background fudgeToZ is a
    same-z tie-break / within-layer micro-adjustment (legacy `(order, dfs)`
    layout is not re-sorted), not a cross-layer reorder;
  * golden profiles no longer disable fudgeToZ; S8's alignment_only renderer
    has no sortingFudge so it naturally has no fudgeToZ field.

All fixtures are synthetic; no game assets are read.
"""

from __future__ import annotations

import json
import unittest
from pathlib import Path
from unittest import mock

from tools.asset_pipeline.adapters.action_effects import build_action_effects
from tools.asset_pipeline.adapters.scene_model import (
    _action_effect_depth,
    _action_effect_sort_key,
    _fudge_to_z,
    build_scene_model,
)
from tools.asset_pipeline.adapters.we_projector import (
    _build_meshes,
    _clean_particle_model,
)

_ENTITY_PREFIX = "Point_Root/SoulSpineCell/SpineRoot/"


# ---------------------------------------------------------------------------
# action_effects pool / meta tests
# ---------------------------------------------------------------------------


class _FakeRepo:
    def __init__(self, tables: dict[str, dict]):
        self.tables = tables

    def get_single(self, name: str):
        return self.tables.get(name, {})


class _FakeStore:
    def fallback_bundles(self):
        return []


class ActionEffectsPoolTest(unittest.TestCase):
    def _run(self, *, extra_rows: dict[int, dict] | None = None, fields_override: dict | None = None):
        tables = {
            "CfgEffectTable.lua": {
                101: {"EntityID": 1},
                102: {"EntityID": 2},
                103: {"EntityID": 3},
                104: {"EntityID": 4},
            },
            "CfgEffectEntityTable.lua": {
                1: {"PrefabName": "FX_UI/Skin_greet01"},
                2: {"PrefabName": "FX_UI/Skin_greet02"},
                3: {"PrefabName": "FX_UI/Skin_chat"},
                4: {"PrefabName": "FX_UI/Skin_touch1"},
            },
            "CfgSoulSpineActionTable.lua": {
                # normal greet: pre-oath fx 101, post-oath marry fx 102
                11: {
                    "SoulActionState": "greet",
                    "MarryActionState": "greet_marry",
                    "EffectId": 101,
                    "EffectOrder": 3,
                    "MarryEffectId": 102,
                    "MarryEffectOrder": 3,
                },
                12: {
                    "SoulActionState": "chat",
                    "MarryActionState": "chat_marry",
                    "EffectId": 103,
                    "EffectOrder": 4,
                    "MarryEffectId": 103,
                    "MarryEffectOrder": 4,
                },
                14: {"SoulActionState": "touch2"},  # normal touch2: no effect
                15: {
                    "SoulActionState": "touch1",
                    "MarryActionState": "touch1_marry",
                    "EffectId": 104,
                    "EffectOrder": 4,
                    "MarryEffectId": 104,
                    "MarryEffectOrder": 4,
                },
                # MarryAction-only row: its normal EffectId=101 must NOT leak
                # into the pre-oath `touch2` binding.
                16: {
                    "SoulActionState": "touch2",
                    "MarryActionState": "touch2_marry",
                    "EffectId": 101,
                    "EffectOrder": 3,
                    "MarryEffectId": 102,
                    "MarryEffectOrder": 3,
                },
            },
        }
        if extra_rows:
            tables["CfgSoulSpineActionTable.lua"].update(extra_rows)
        catalog = {
            "controllers": {
                "1": {
                    "fields": fields_override
                    or {
                        "SoulAction": 999,
                        "MorningGreetings": 11,
                        "StandbyAction": 12,
                        "TouchFeedback": [14, 15],
                        "MarryAction": [16],
                    }
                }
            }
        }
        repo = _FakeRepo(tables)
        store = _FakeStore()

        def fake_walk(_store, *, bg_asset_path, **_kwargs):
            pname = bg_asset_path.rsplit("/", 1)[-1].replace(".prefab", "")
            if pname == "Skin_greet01":
                raw_pts = [
                    {
                        "node_name": "kuang",
                        "path": "Skin_greet01/effect/kuang",
                        "order": 0,
                        "dfs": 3,
                        "ui_wz": 0.0,
                        "psr": {"m_SortingFudge": -4.0},
                    },
                    {
                        "node_name": "renwu1",
                        "path": "Skin_greet01/effect/renwu1",
                        "order": 0,
                        "dfs": 4,
                        "ui_wz": -1.5,
                        "psr": {"m_SortingFudge": -3.8},
                    },
                ]
            elif pname == "Skin_greet02":
                raw_pts = [
                    {
                        "node_name": "kuang",
                        "path": "Skin_greet02/effect/kuang",
                        "order": 0,
                        "dfs": 3,
                        "ui_wz": 0.0,
                        "psr": {"m_SortingFudge": -4.0},
                    }
                ]
            elif pname == "Skin_chat":
                raw_pts = [
                    {
                        "node_name": "lizi",
                        "path": "Skin_chat/effect/lizi",
                        "order": 0,
                        "dfs": 3,
                        "ui_wz": 0.0,
                        "psr": {"m_SortingFudge": -1.2},
                    }
                ]
            else:
                raw_pts = [
                    {
                        "node_name": "shan_a",
                        "path": "Skin_touch1/effect/shan_a",
                        "order": 0,
                        "dfs": 3,
                        "ui_wz": 0.0,
                        "psr": {"m_SortingFudge": -1.5},
                    }
                ]
            return {"particles": raw_pts, "warnings": []}

        def fake_build(_store, pt_raw, *_args, **_kwargs):
            return {
                "model": {
                    "type": "particle",
                    "name": pt_raw["node_name"],
                    "renderer": {
                        "renderMode": 0,
                        "alignment": 2,
                        "sortingFudge": pt_raw["psr"]["m_SortingFudge"],
                        "flip": [0.0, 0.0, 0.0],
                    },
                    "localScale": 1.0,
                },
                "meta": {
                    "path": pt_raw.get("path", ""),
                    "dfs": pt_raw.get("dfs", 0),
                    "order": pt_raw.get("order", 0),
                    "ui_x": 0.0,
                    "ui_y": 0.0,
                    "local_zdeg": 0.0,
                    "scaling_mode": 0,
                },
            }

        with mock.patch(
            "tools.asset_pipeline.adapters.action_effects.walk_prefab_scene",
            side_effect=fake_walk,
        ), mock.patch(
            "tools.asset_pipeline.adapters.action_effects.build_particle_model",
            side_effect=fake_build,
        ):
            return build_action_effects(
                store,  # type: ignore[arg-type]
                catalog,
                repo,  # type: ignore[arg-type]
                1,
                [],
            )

    def test_normal_and_marry_pools_stay_separate(self):
        out = self._run()
        anims = {
            ae["animation"]: ae["particles"] for ae in out["actionEffects"]
        }
        self.assertEqual(
            sorted(anims),
            [
                "chat",
                "chat_marry",
                "greet",
                "greet_marry",
                "touch1",
                "touch1_marry",
                "touch2_marry",
            ],
        )
        # MarryAction-only row must not create the pre-oath `touch2` binding.
        # Same expected change as Dolores_S3 (322009/322010 are MarryAction
        # only): the legacy pre-oath `touch2` effect binding disappears, while
        # `touch2_marry` stays bound.
        self.assertNotIn("touch2", anims)
        # Pre-oath greet uses greet01; post-oath greet/touch2 use greet02.
        self.assertEqual(anims["greet"], ["fx_greet01_kuang", "fx_greet01_renwu1"])
        self.assertTrue(anims["greet_marry"])
        self.assertTrue(all(n.startswith("fx_greet02_") for n in anims["greet_marry"]))
        self.assertTrue(
            all(n.startswith("fx_greet02_") for n in anims["touch2_marry"])
        )
        # Effect ids / orders stay keyed by the shared effect table.
        self.assertEqual(out["effectOrders"], {"101": 3, "102": 3, "103": 4, "104": 4})

    def test_prefab_local_z_preserved_in_meta(self):
        out = self._run()
        by_name = {
            p["model"]["name"]: p for p in out["particles"]
        }
        self.assertEqual(by_name["fx_greet01_kuang"]["meta"]["ui_wz"], 0.0)
        self.assertEqual(by_name["fx_greet01_renwu1"]["meta"]["ui_wz"], -1.5)
        self.assertEqual(by_name["fx_greet02_kuang"]["meta"]["ui_wz"], 0.0)

    def test_overlapping_normal_and_marry_action_id(self):
        # Andrea_S4 223006 lives in both `chatAction` (normal pool) and
        # `MarryAction`.  Its normal branch must still register even though
        # the id also belongs to the marry pool.
        extra = {
            223006: {
                "SoulActionState": "chat",
                "MarryActionState": "chat_marry",
                "EffectId": 101,
                "EffectOrder": 4,
                "MarryEffectId": 102,
                "MarryEffectOrder": 4,
            },
            # `marry_animation` fallback (catalog-normalized key) must feed the
            # resolved marriage state into the binding, not be a dead path.
            223007: {
                "SoulActionState": "touch1",
                "marry_animation": "greet_marry",
                "EffectId": 104,
                "EffectOrder": 4,
                "MarryEffectId": 102,
                "MarryEffectOrder": 4,
            },
        }
        fields = {
            "SoulAction": 999,
            "chatAction": [223006],
            "TouchFeedback": [223007],
            "MarryAction": [223006],
        }
        out = self._run(extra_rows=extra, fields_override=fields)
        anims = {ae["animation"]: ae["particles"] for ae in out["actionEffects"]}
        self.assertIn("chat", anims)
        self.assertIn("chat_marry", anims)
        self.assertTrue(all(n.startswith("fx_greet01_") for n in anims["chat"]))
        self.assertTrue(
            all(n.startswith("fx_greet02_") for n in anims["chat_marry"])
        )
        self.assertIn("touch1", anims)
        self.assertTrue(
            all(n.startswith("fx_touch1_") for n in anims["touch1"])
        )
        self.assertIn("greet_marry", anims)
        self.assertTrue(
            all(n.startswith("fx_greet02_") for n in anims["greet_marry"])
        )


# ---------------------------------------------------------------------------
# scene_model synthetic builder
# ---------------------------------------------------------------------------


class _Repo:
    def lookup_one(self, prefix: str, key):
        return None

    def get_single(self, name: str):
        return {}


class _SceneBuilder:
    def __init__(self):
        self.spine_names: dict[int, str] = {}

    def spine(
        self,
        name: str,
        *,
        pid: int,
        order: int = 3,
        dfs: int,
        ui_wz: float = 0.0,
        from_entity: bool = True,
    ) -> dict:
        self.spine_names[pid] = name
        node = name.split("/")[-1]
        return {
            "node_name": node,
            "path": f"{_ENTITY_PREFIX}SoulDress_X/{name}",
            "order": order,
            "dfs": dfs,
            "ui_x": 0.0,
            "ui_y": 0.0,
            "ui_wz": ui_wz,
            "wsx": 0.86,
            "wsy": 0.86,
            "from_entity": from_entity,
            "sda": {"bundle": "b.ab", "pid": pid},
            "starting_animation": "idle",
        }

    def image(
        self,
        seq: int,
        sprite: str,
        *,
        order: int,
        dfs: int,
        from_entity: bool = False,
        ui_wz: float | None = None,
    ) -> dict:
        node = f"Image_{seq}"
        record = {
            "node_name": node,
            "path": f"Root/BG/{node}",
            "order": order,
            "dfs": dfs,
            "image_seq": seq,
            "active": True,
            "component": "Image",
            "ui_x": 0.0,
            "ui_y": 0.0,
            "ui_w": 100.0,
            "ui_h": 50.0,
            "wscale": (1.0, 1.0),
            "color": [1, 1, 1, 1],
            "zdeg": 0.0,
            "image_type": 0,
            "border": [0, 0, 0, 0],
            "sprite": {"name": sprite, "bundle": "b.ab", "pid": seq},
        }
        if from_entity:
            record["from_entity"] = True
        if ui_wz is not None:
            record["ui_wz"] = ui_wz
        return record

    def particle(
        self,
        node: str,
        *,
        order: int,
        dfs: int,
        sorting_fudge: float = -2.5,
        ui_wz: float = 0.0,
    ) -> dict:
        return {
            "node_name": node,
            "path": f"Root/BG/FX/{node}",
            "order": order,
            "dfs": dfs,
            "ui_x": 0.0,
            "ui_y": 0.0,
            "ui_wz": ui_wz,
            "_test_sorting_fudge": sorting_fudge,
        }

    def action(
        self,
        name: str,
        *,
        fudge: float = 0.0,
        ui_wz: float = 0.0,
        ui_x: float = 0.0,
        ui_y: float = 0.0,
        effect_order: int = 3,
        dfs: int = 1,
        sub_emitters: list[dict] | None = None,
    ) -> dict:
        model = {
            "type": "particle",
            "name": name,
            "renderer": {
                "renderMode": 0,
                "alignment": 2,
                "sortingFudge": fudge,
                "flip": [0.0, 0.0, 0.0],
            },
            "localScale": 1.0,
        }
        if sub_emitters:
            model["subEmitters"] = sub_emitters
        return {
            "model": model,
            "meta": {
                "action_effect": True,
                "ui_x": ui_x,
                "ui_y": ui_y,
                "ui_wz": ui_wz,
                "path": f"FX_UI/Test/{name}",
                "dfs": dfs,
                "order": 0,
                "local_zdeg": 0.0,
                "effect_order": effect_order,
                "effect_animations": ["greet"],
                "effect_prefab": "FX_UI/Test",
                "effect_id": 1,
                "scaling_mode": 0,
                "raw_node_name": name,
            },
            "effect_id": 1,
        }

    def build(
        self,
        *,
        images: list[dict],
        spines: list[dict],
        particles: list[dict] | None = None,
        action_particles: list[dict] | None = None,
        profile_extra: dict | None = None,
    ) -> dict:
        raw = {
            "images": images,
            "spines": spines,
            "particles": particles or [],
            "animations": [],
            "warnings": [],
            "order_nodes": [],
            # Point_Root order 3 = character layer order.
            "point_root": {"order": 3},
        }
        profile = {
            "canvas": {
                "width": 1700,
                "height": 750,
                "fov": 29.990158,
                "cameraX": 0.0,
            },
            "calibration": {},
            "template": {},
        }
        profile.update(profile_extra or {})
        selected_doc = {
            "skin_key": "T",
            "slug": "T",
            "runtime": "spine",
            "control_id": None,
            "prefabs": [],
        }
        action_info = {
            "actionEffects": [],
            "particles": action_particles or [],
            "bindings": {},
            "effectOrders": {},
            "warnings": [],
        }

        def fake_describe(_store, _bundle, pid, _cands):
            name = self.spine_names.get(int(pid), f"spine_{pid}")
            return {
                "scale": 0.01,
                "skeleton": {"name": name.split("/")[-1] + ".skel"},
                "atlas": {"name": name.split("/")[-1] + ".atlas"},
            }

        def fake_particle(_store, raw_pt, *_args, **_kwargs):
            fudge = float(raw_pt.get("_test_sorting_fudge", -2.5))
            return {
                "model": {
                    "type": "particle",
                    "name": raw_pt["node_name"],
                    "renderer": {
                        "renderMode": 0,
                        "alignment": 2,
                        "sortingFudge": fudge,
                        "flip": [0.0, 0.0, 0.0],
                    },
                    "localScale": 1.0,
                },
                "meta": {},
            }

        with mock.patch(
            "tools.asset_pipeline.adapters.scene_model.build_action_effects",
            return_value=action_info,
        ), mock.patch(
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
        ), mock.patch(
            "tools.asset_pipeline.adapters.scene_model.build_particle_model",
            side_effect=fake_particle,
        ):
            return build_scene_model(
                store=None,  # type: ignore[arg-type]
                raw_prefab=raw,
                selected=selected_doc,
                catalog={},
                repo=_Repo(),
                profile=profile,
                base_dir=Path("."),
            )


def _particle(scene: dict, name: str) -> dict:
    for item in scene["particles"]:
        if item["model"].get("name") == name:
            return item["model"]
    raise AssertionError(f"particle {name} not found")


def _particle_meta(scene: dict, name: str) -> dict:
    for item in scene["particles"]:
        if item["model"].get("name") == name:
            return item["meta"]
    raise AssertionError(f"particle {name} not found")


def _spine_z(scene: dict, skeleton: str) -> float:
    for sp in scene["spines"]:
        if sp["skeletonFileName"] == skeleton:
            return float(sp["position"]["z"])
    raise AssertionError(f"spine {skeleton} not found")


def _effective_z(model: dict) -> float:
    """z after ParticleAnimator's `mesh.z = layerZ - sortingFudge * fudgeToZ`."""
    renderer = model.get("renderer") or {}
    fudge = float(renderer.get("sortingFudge") or 0.0)
    fudge_to_z = float(renderer.get("fudgeToZ") or 0.0)
    return float(model["position"]["z"]) - fudge * fudge_to_z


class ActionEffectZOrderTest(unittest.TestCase):
    def setUp(self):
        self.b = _SceneBuilder()
        self.images = [
            self.b.image(1, "Behind", order=2, dfs=1),
            self.b.image(2, "Ahead", order=4, dfs=2),
        ]
        self.spines = [self.b.spine("Main_Person", pid=1, order=3, dfs=1, ui_wz=0.0)]

    def test_alisa_paper_book_layers_sorted_by_sorting_fudge(self):
        fudges = [
            ("fx_greet01_kuang", -4.0, 3),
            ("fx_greet01_renwu1", -3.8, 4),
            ("fx_greet01_renwu2", -3.6, 5),
            ("fx_greet01_renwu3", -3.4, 6),
            ("fx_greet01_bendi1", -3.2, 7),
            ("fx_greet01_bendi2", -3.0, 8),
            ("fx_greet01_sedi1", -2.9, 9),
            ("fx_greet01_sedi2", -2.9, 10),
        ]
        actions = [
            self.b.action(
                name,
                fudge=fudge,
                ui_wz=0.0,
                effect_order=3,
                dfs=dfs,
            )
            for name, fudge, dfs in fudges
        ]
        scene = self.b.build(
            images=self.images,
            spines=self.spines,
            action_particles=actions,
        )
        z = {name: _particle(scene, name)["position"]["z"] for name, _, _ in fudges}
        z_char = _spine_z(scene, "Main_Person.skel")
        # Smaller fudge = closer/front = larger config z.  Alisa order:
        # sedi (pure beige board) -> bendi -> renwu -> kuang (frame).
        expected_bottom_to_top = [
            "fx_greet01_sedi1",
            "fx_greet01_sedi2",
            "fx_greet01_bendi2",
            "fx_greet01_bendi1",
            "fx_greet01_renwu3",
            "fx_greet01_renwu2",
            "fx_greet01_renwu1",
            "fx_greet01_kuang",
        ]
        zs = [z[n] for n in expected_bottom_to_top]
        self.assertEqual(zs, sorted(zs), f"z not sorted bottom→top: {z}")
        # All paper-book layers are in front of the character (fudge < 0).
        for name in expected_bottom_to_top:
            self.assertGreater(z[name], z_char, name)
        # Equal fudge ties break by prefab DFS order.
        self.assertLess(z["fx_greet01_sedi1"], z["fx_greet01_sedi2"])

    def test_ennis_same_layer_local_z_and_sub_emitter_z_follow_parent(self):
        actions = [
            self.b.action("fx_chat_an", fudge=0.0, ui_wz=5.0, effect_order=3, dfs=3),
            self.b.action(
                "fx_chat_trail0",
                fudge=-3.0,
                ui_wz=0.0,
                effect_order=3,
                dfs=4,
                ui_x=120.0,
                ui_y=-45.0,
                sub_emitters=[
                    {"target": "fx_chat_SubEmitter0", "trigger": "birth"}
                ],
            ),
            self.b.action(
                "fx_chat_SubEmitter0",
                fudge=-5.0,
                ui_wz=0.0,
                effect_order=3,
                dfs=5,
                ui_x=120.0,
                ui_y=-45.0,
            ),
            self.b.action("fx_chat_glow", fudge=0.0, ui_wz=5.0, effect_order=3, dfs=6),
        ]
        scene = self.b.build(
            images=self.images,
            spines=self.spines,
            action_particles=actions,
        )
        z_char = _spine_z(scene, "Main_Person.skel")
        an = _particle(scene, "fx_chat_an")
        glow = _particle(scene, "fx_chat_glow")
        trail = _particle(scene, "fx_chat_trail0")
        sub = _particle(scene, "fx_chat_SubEmitter0")
        z_an = an["position"]["z"]
        z_glow = glow["position"]["z"]
        z_trail = trail["position"]["z"]
        z_sub = sub["position"]["z"]
        # local z=+5 > character 0 => both vignette/glow are BEHIND the character.
        self.assertLess(z_an, z_char)
        self.assertLess(z_glow, z_char)
        self.assertLess(z_an, z_glow)  # DFS tie-break (dfs 3 before 6)
        # trail0 local z=0 + fudge -3 => in front of the character.
        self.assertGreater(z_trail, z_char)
        # Sub-emitter follows its parent's z (engine z.mismatch invariant),
        # not its own fudge-derived slot.
        self.assertEqual(z_sub, z_trail)
        # Same prefab ui coordinates ⇒ reprojected x/y/unitScale must match.
        self.assertEqual(sub["position"], trail["position"])
        self.assertEqual(sub["unitScale"], trail["unitScale"])
        self.assertEqual(_particle_meta(scene, "fx_chat_trail0")["ui_x"],
                         _particle_meta(scene, "fx_chat_SubEmitter0")["ui_x"])
        self.assertEqual(_particle_meta(scene, "fx_chat_trail0")["ui_y"],
                         _particle_meta(scene, "fx_chat_SubEmitter0")["ui_y"])
        # Action particles are statically ordered: NO runtime fudgeToZ, so the
        # engine's zShift is 0 and effective z equals the static z exactly.
        for model in (an, glow, trail, sub):
            self.assertNotIn("fudgeToZ", model["renderer"])
            self.assertEqual(_effective_z(model), model["position"]["z"])
        self.assertLess(_effective_z(an), z_char)
        self.assertGreater(_effective_z(trail), z_char)
        self.assertEqual(_effective_z(sub), _effective_z(trail))
        # Local z propagated through meta / _raw_pt_of.
        self.assertEqual(_particle_meta(scene, "fx_chat_an").get("ui_wz"), 5.0)
        self.assertEqual(_particle_meta(scene, "fx_chat_glow").get("ui_wz"), 5.0)

    def test_effect_order_greater_or_less_than_character_is_strict(self):
        actions = [
            # < character order: must be behind even with very negative local z.
            self.b.action("fx_below", fudge=0.0, ui_wz=-50.0, effect_order=2, dfs=1),
            # > character order: must be in front even with very positive local z.
            self.b.action("fx_above", fudge=0.0, ui_wz=50.0, effect_order=4, dfs=1),
        ]
        scene = self.b.build(
            images=self.images,
            spines=self.spines,
            action_particles=actions,
        )
        z_char = _spine_z(scene, "Main_Person.skel")
        self.assertLess(_particle(scene, "fx_below")["position"]["z"], z_char)
        self.assertGreater(_particle(scene, "fx_above")["position"]["z"], z_char)

    def test_same_layer_local_z_is_primary_over_fudge(self):
        actions = [
            # Real Freesia_S5 shape: local z=+1 but fudge -99 still belongs to
            # the +z side of the character (TODO §1.10 local-z>0 list).
            self.b.action(
                "fx_local1_neg", fudge=-99.0, ui_wz=1.0, effect_order=3, dfs=1
            ),
            self.b.action(
                "fx_local0_pos", fudge=1.0, ui_wz=0.0, effect_order=3, dfs=2
            ),
            self.b.action(
                "fx_local0_neg", fudge=-1.0, ui_wz=0.0, effect_order=3, dfs=3
            ),
        ]
        scene = self.b.build(
            images=self.images,
            spines=self.spines,
            action_particles=actions,
        )
        z_char = _spine_z(scene, "Main_Person.skel")
        self.assertLess(_particle(scene, "fx_local1_neg")["position"]["z"], z_char)
        self.assertLess(_particle(scene, "fx_local0_pos")["position"]["z"], z_char)
        self.assertGreater(_particle(scene, "fx_local0_neg")["position"]["z"], z_char)
        self.assertLess(
            _particle(scene, "fx_local0_pos")["position"]["z"],
            _particle(scene, "fx_local0_neg")["position"]["z"],
        )

    def test_same_layer_applies_to_any_effect_order(self):
        # An existing z-sorted order-4 entity layer (not the character layer)
        # participates in the same-layer local_z/fudge ordering.
        spines = [
            self.b.spine("Main_Person", pid=1, order=3, dfs=1, ui_wz=0.0),
            self.b.spine("Acc_Spine", pid=2, order=4, dfs=2, ui_wz=5.0),
        ]
        actions = [
            # local z 10 > 5 => behind the order-4 anchor (still > character).
            self.b.action("fx_eo4_back", fudge=0.0, ui_wz=10.0, effect_order=4, dfs=1),
            # local z 5, fudge -2 => front of anchor (same local z, smaller fudge).
            self.b.action("fx_eo4_fudge", fudge=-2.0, ui_wz=5.0, effect_order=4, dfs=2),
            # local z 0 < 5 => front of anchor and front of fx_eo4_fudge.
            self.b.action("fx_eo4_front", fudge=0.0, ui_wz=0.0, effect_order=4, dfs=3),
        ]
        scene = self.b.build(
            images=[self.b.image(1, "Behind", order=2, dfs=1)],
            spines=spines,
            action_particles=actions,
        )
        z_char = _spine_z(scene, "Main_Person.skel")
        z_anchor = _spine_z(scene, "Acc_Spine.skel")
        z_back = _particle(scene, "fx_eo4_back")["position"]["z"]
        z_fudge = _particle(scene, "fx_eo4_fudge")["position"]["z"]
        z_front = _particle(scene, "fx_eo4_front")["position"]["z"]
        self.assertLess(z_back, z_anchor)
        self.assertGreater(z_fudge, z_anchor)
        self.assertGreater(z_front, z_fudge)
        self.assertGreater(z_back, z_char)

    def test_background_only_nonmonotonic_order_group_uses_legacy_gap(self):
        # Mist_S3 shape: order-5 background-only group keeps legacy DFS order,
        # so its prefab depths (2, 0, 5, -1) are NOT monotonic along config z.
        # Anchors must not be enabled for this group; action FX stay in the
        # legacy gap above every order<=5 layer instead of being inserted
        # after the wrong (caihong) anchor.
        particles = [
            self.b.particle("p_yumao", order=5, dfs=1, sorting_fudge=0.0, ui_wz=2.0),
            self.b.particle("p_guangxian", order=5, dfs=2, sorting_fudge=0.0, ui_wz=0.0),
            self.b.particle("p_caihong", order=5, dfs=3, sorting_fudge=0.0, ui_wz=5.0),
            self.b.particle("p_lizi", order=5, dfs=4, sorting_fudge=0.0, ui_wz=-1.0),
        ]
        actions = [
            self.b.action(
                "fx_chat_yumao_1", fudge=0.0, ui_wz=0.0, effect_order=5, dfs=1
            )
        ]
        scene = self.b.build(
            images=[self.b.image(1, "Behind", order=2, dfs=1)],
            spines=self.spines,
            particles=particles,
            action_particles=actions,
        )
        bg_z = [
            _particle(scene, n)["position"]["z"]
            for n in ("p_yumao", "p_guangxian", "p_caihong", "p_lizi")
        ]
        # Background-only group preserved DFS z order.
        self.assertEqual(bg_z, sorted(bg_z))
        z_action = _particle(scene, "fx_chat_yumao_1")["position"]["z"]
        # Legacy gap logic puts the action above all layers with order <= 5
        # (in particular above p_lizi, not between p_caihong and p_lizi).
        self.assertGreater(z_action, max(bg_z))

    def test_fudge_to_z_only_on_background_particles(self):
        scene = self.b.build(
            images=self.images,
            spines=self.spines,
            particles=[
                self.b.particle("bg_fx", order=1, dfs=1, sorting_fudge=-2.5),
                self.b.particle("bg_zero", order=1, dfs=2, sorting_fudge=0.0),
            ],
            action_particles=[
                self.b.action(
                    "fx_action", fudge=-4.0, ui_wz=0.0, effect_order=3, dfs=1
                ),
                self.b.action(
                    "fx_action0", fudge=0.0, ui_wz=0.0, effect_order=3, dfs=2
                ),
            ],
        )
        bg = _particle(scene, "bg_fx")
        bg_zero = _particle(scene, "bg_zero")
        act = _particle(scene, "fx_action")
        act_zero = _particle(scene, "fx_action0")
        # Non-zero-fudge background particles get the runtime fudgeToZ
        # conversion; fudge == 0 must not emit a meaningless field.
        self.assertIn("fudgeToZ", bg["renderer"])
        self.assertGreater(bg["renderer"]["fudgeToZ"], 0.0)
        self.assertNotIn("fudgeToZ", bg_zero["renderer"])
        # Action particles are already statically ordered: no fudgeToZ, so
        # effective z == static z (no second sortingFudge application).
        for model in (act, act_zero):
            self.assertNotIn("fudgeToZ", model["renderer"])
            self.assertEqual(_effective_z(model), model["position"]["z"])
        # Background effective z still moves in the Unity direction: smaller
        # fudge -> larger positive zShift -> larger world z (front).
        shift = -(bg["renderer"]["sortingFudge"] * bg["renderer"]["fudgeToZ"])
        self.assertGreater(shift, 0.0)
        self.assertAlmostEqual(_effective_z(bg), bg["position"]["z"] + shift)
        # Sanity: effective action z stays inside the same layer gap (>= char).
        z_char = _spine_z(scene, "Main_Person.skel")
        self.assertGreater(_effective_z(act), z_char)

    def test_background_same_z_tie_broken_by_fudge_to_z(self):
        # Two background particles share literally the same config z (tie);
        # fudgeToZ must break that tie in the Unity direction: smaller fudge
        # (-4) gets a larger positive zShift -> larger world z -> front.
        profile_extra = {
            "calibration": {
                "particleOverrides": {
                    "bg_back": {
                        "position": {"x": 0.0, "y": 0.0, "z": -1000.0}
                    },
                    "bg_front": {
                        "position": {"x": 0.0, "y": 0.0, "z": -1000.0}
                    },
                }
            }
        }
        scene = self.b.build(
            images=self.images,
            spines=self.spines,
            particles=[
                self.b.particle("bg_back", order=1, dfs=1, sorting_fudge=-2.0),
                self.b.particle("bg_front", order=1, dfs=2, sorting_fudge=-4.0),
            ],
            profile_extra=profile_extra,
        )
        back = _particle(scene, "bg_back")
        front = _particle(scene, "bg_front")
        self.assertEqual(back["position"]["z"], -1000.0)
        self.assertEqual(front["position"]["z"], -1000.0)
        self.assertIn("fudgeToZ", back["renderer"])
        self.assertIn("fudgeToZ", front["renderer"])
        self.assertGreater(back["renderer"]["fudgeToZ"], 0.0)
        self.assertGreater(front["renderer"]["fudgeToZ"], 0.0)
        eff_back = _effective_z(back)
        eff_front = _effective_z(front)
        self.assertNotEqual(eff_back, eff_front)
        self.assertGreater(eff_front, eff_back)
        # Bounded within-layer micro-adjustment (no cross-layer jump).
        self.assertLess(abs(eff_front - eff_back), 0.5)

    def test_golden_profiles_keep_fudge_to_z_and_s8_has_no_field(self):
        # Production overrides must not disable the global fix.
        from tools.asset_pipeline.profiles import load_profile

        root = Path(__file__).resolve().parents[3]
        profiles_dir = Path(__file__).resolve().parents[1] / "profiles"
        for slug in ("Freesia_S6", "Asuna_S8", "Asuna_S9"):
            raw = json.loads(
                (profiles_dir / "overrides" / f"{slug}.json").read_text(encoding="utf-8")
            )
            self.assertNotIn("emitFudgeToZ", raw)
            profile = load_profile(
                slug,
                profiles_dir=profiles_dir,
                repo_root=root,
                persist_generated=False,
            )
            self.assertNotIn("emitFudgeToZ", profile)
        # Golden S6/S9-like profiles emit fudgeToZ for non-zero-fudge background
        # particles.
        scene = self.b.build(
            images=self.images,
            spines=self.spines,
            particles=[self.b.particle("bg_fx", order=1, dfs=1, sorting_fudge=-2.0)],
            action_particles=[
                self.b.action("fx_action", fudge=-2.0, ui_wz=0.0, effect_order=3, dfs=1)
            ],
        )
        scene["actionEffects"] = [
            {"animation": "greet", "particles": ["fx_action"]}
        ]
        meshes = _build_meshes(scene, {})
        by_name = {m["name"]: m for m in meshes if m.get("type") == "particle"}
        self.assertGreater(by_name["bg_fx"]["renderer"]["fudgeToZ"], 0.0)
        self.assertNotIn("fudgeToZ", by_name["fx_action"]["renderer"])
        # S8's alignment_only renderer carries no sortingFudge -> no field.
        s8_scene = {
            "textures": [],
            "spines": [],
            "particles": [
                {
                    "model": {
                        "type": "particle",
                        "name": "bg_s8",
                        "position": {"x": 0.0, "y": 0.0, "z": -1000.0},
                        "renderer": {"alignment": 2},
                    },
                    "meta": {},
                }
            ],
        }
        s8_meshes = _build_meshes(s8_scene, {"particleRendererStyle": "alignment_only"})
        self.assertNotIn("fudgeToZ", s8_meshes[0]["renderer"])


class FudgeConversionTest(unittest.TestCase):
    def test_direction_and_extreme_bound(self):
        z_step = 10.0
        ftz = {
            f: _fudge_to_z(f, z_step)
            for f in (-5000.0, -100.0, -10.0, -4.0, -2.9, -1.0, 0.0, 100.0, 9999.0)
        }
        self.assertEqual(ftz[0.0], 0.0)
        for value, v in ftz.items():
            if value == 0.0:
                continue
            self.assertGreater(v, 0.0)
            self.assertLessEqual(abs(value * v), z_step * 0.05 + 1e-9)
        # Smaller fudge => larger zShift (more front) under the engine formula.
        shifts = {f: -(f * v) for f, v in ftz.items()}
        self.assertEqual(shifts[0.0], 0.0)
        self.assertGreater(shifts[-4.0], shifts[-2.9])
        self.assertGreater(shifts[-2.9], shifts[-1.0])
        self.assertGreater(shifts[-10.0], shifts[-4.0])
        self.assertGreater(shifts[-100.0], shifts[-10.0])
        self.assertLess(shifts[100.0], 0.0)
        self.assertLess(shifts[9999.0], 0.0)

    def test_effective_depth_and_sort_key(self):
        front = {"meta": {"ui_wz": 0.0, "dfs": 3}, "model": {"renderer": {"sortingFudge": -4.0}}}
        back = {"meta": {"ui_wz": 5.0, "dfs": 3}, "model": {"renderer": {"sortingFudge": 0.0}}}
        self.assertLess(_action_effect_depth(front), _action_effect_depth(back))
        # Bottom→top sort: larger depth (further back) sorts first.
        self.assertLess(_action_effect_sort_key(back), _action_effect_sort_key(front))

    def test_clean_particle_model_keeps_renderer_fudge_to_z(self):
        cleaned = _clean_particle_model(
            {
                "type": "particle",
                "name": "p",
                "renderer": {
                    "sortingFudge": -2.0,
                    "fudgeToZ": _fudge_to_z(-2.0, 10.0),
                },
            }
        )
        self.assertGreater(cleaned["renderer"]["fudgeToZ"], 0.0)

    def test_projector_fallback_only_for_background_particles(self):
        scene = {
            "textures": [],
            "spines": [],
            "actionEffects": [
                {"animation": "chat", "particles": ["fx_by_name", "fx_by_meta"]}
            ],
            "particles": [
                {
                    "model": {
                        "type": "particle",
                        "name": "bg",
                        "position": {"x": 0.0, "y": 0.0, "z": -1000.0},
                        "renderer": {"sortingFudge": -2.0},
                    },
                    "meta": {},
                },
                {
                    "model": {
                        "type": "particle",
                        "name": "bg_zero",
                        "position": {"x": 0.0, "y": 0.0, "z": -1005.0},
                        "renderer": {"sortingFudge": 0.0},
                    },
                    "meta": {},
                },
                {
                    "model": {
                        "type": "particle",
                        "name": "fx_by_name",
                        "position": {"x": 0.0, "y": 0.0, "z": -990.0},
                        "renderer": {"sortingFudge": -3.0},
                    },
                    "meta": {},
                },
                {
                    "model": {
                        "type": "particle",
                        "name": "fx_by_meta",
                        "position": {"x": 0.0, "y": 0.0, "z": -980.0},
                        "renderer": {"sortingFudge": -5.0},
                    },
                    "meta": {"action_effect": True},
                },
            ],
        }
        meshes = _build_meshes(scene, {"calibration": {"zStep": 10.0}})
        by_name = {m["name"]: m for m in meshes}
        rd = by_name["bg"]["renderer"]
        self.assertEqual(rd["fudgeToZ"], round(_fudge_to_z(-2.0, 10.0), 10))
        self.assertGreater(rd["fudgeToZ"], 0.0)
        # Zero-fudge background emits no field.
        self.assertNotIn("fudgeToZ", by_name["bg_zero"]["renderer"])
        # Old cached scene fallback must skip action effects by name and meta.
        self.assertNotIn("fudgeToZ", by_name["fx_by_name"]["renderer"])
        self.assertNotIn("fudgeToZ", by_name["fx_by_meta"]["renderer"])


if __name__ == "__main__":
    unittest.main()
