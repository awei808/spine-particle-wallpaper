"""Offline tests for prefab-z ordering inside draw_schedule (synthetic fixtures).

Covers the 2026-12-28 z-order fix:
  * same-order entity nodes use real prefab z (smaller z = closer/front)
  * HarmoniousMask clouds are ignored (game-only overlay, not emitted)
  * missing z falls back to legacy DFS ordering
  * manual spineOrder / fixedZ stay authoritative
  * cross-order ordering still follows SortedComponentOrder``order``
"""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tools.asset_pipeline.adapters.scene_model import (
    _prefab_order_z_by_path,
    _slot_prefab_z,
    _sort_draw_schedule_slots,
    build_scene_model,
)
from tools.asset_pipeline.adapters.we_projector import (
    _build_meshes,
    _copy_extracted_assets,
    project_scene,
)

_ENTITY_PREFIX = "Point_Root/SoulSpineCell/SpineRoot/"


class _Repo:
    def lookup_one(self, prefix: str, key):
        if prefix == "CfgCVTable":
            return {"Id": key, "Text": f"line-{key}", "SoundID": 100, "TextTime": 5}
        if prefix == "CfgSoundTable":
            return {"Id": key, "FileName": "CV/Test/voice.ogg", "Loop": True}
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
        ui_wz: float | None = None,
        path: str | None = None,
        from_entity: bool = True,
    ) -> dict:
        self.spine_names[pid] = name
        node = name.split("/")[-1]
        record = {
            "node_name": node,
            "path": path
            if path is not None
            else f"{_ENTITY_PREFIX}SoulDress_X/{name}",
            "order": order,
            "dfs": dfs,
            "ui_x": 0.0,
            "ui_y": 0.0,
            "wsx": 0.86,
            "wsy": 0.86,
            "from_entity": from_entity,
            "sda": {"bundle": "b.ab", "pid": pid},
            "starting_animation": "idle",
        }
        if ui_wz is not None:
            record["ui_wz"] = ui_wz
        return record

    def image(
        self,
        seq: int,
        sprite: str,
        *,
        order: int = 3,
        dfs: int,
        ui_wz: float | None = None,
        node_name: str | None = None,
        path: str | None = None,
        from_entity: bool = True,
    ) -> dict:
        node = node_name or f"Image_{seq}"
        record = {
            "node_name": node,
            "path": path if path is not None else f"{_ENTITY_PREFIX}SoulDress_X/{node}",
            "order": order,
            "dfs": dfs,
            "image_seq": seq,
            "active": True,
            "component": "SpriteRenderer" if from_entity else "Image",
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
        order: int = 3,
        dfs: int,
        ui_wz: float | None = None,
        path: str | None = None,
        from_entity: bool = True,
    ) -> dict:
        record = {
            "node_name": node,
            "path": path if path is not None else f"{_ENTITY_PREFIX}SoulDress_X/{node}",
            "order": order,
            "dfs": dfs,
            "ui_x": 0.0,
            "ui_y": 0.0,
        }
        if from_entity:
            record["from_entity"] = True
        if ui_wz is not None:
            record["ui_wz"] = ui_wz
        return record

    def build(
        self,
        *,
        images: list[dict] | None = None,
        spines: list[dict] | None = None,
        particles: list[dict] | None = None,
        order_nodes: list[dict] | None = None,
        point_root: dict | None = None,
        spine_scale_local: list[float] | None = None,
        calibration: dict | None = None,
        selected: dict | None = None,
        store=None,
    ) -> dict:
        raw = {
            "images": images or [],
            "spines": spines or [],
            "particles": particles or [],
            "animations": [],
            "warnings": [],
            "order_nodes": order_nodes or [],
        }
        if point_root is not None:
            raw["point_root"] = point_root
        if spine_scale_local is not None:
            raw["spine_scale_local"] = spine_scale_local
        profile = {
            "canvas": {"width": 1700, "height": 750, "fov": 29.990158, "cameraX": 0.0},
            "calibration": calibration or {},
            "template": {},
        }
        selected_doc = {
            "skin_key": "T",
            "slug": "T",
            "runtime": "spine",
            "control_id": None,
            "prefabs": [],
        }
        if selected:
            selected_doc.update(selected)

        def fake_describe(_store, _bundle, pid, _cands):
            name = self.spine_names.get(int(pid), f"spine_{pid}")
            return {
                "scale": 0.01,
                "skeleton": {"name": name.split("/")[-1] + ".skel"},
                "atlas": {"name": name.split("/")[-1] + ".atlas"},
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
                store=store,  # type: ignore[arg-type]
                raw_prefab=raw,
                selected=selected_doc,
                catalog={},
                repo=_Repo(),
                profile=profile,
                base_dir=Path("."),
            )


def _tex_z(scene: dict, sprite: str) -> float:
    for t in scene["textures"]:
        if t["sprite_name"] == sprite:
            return float(t["position"]["z"])
    raise AssertionError(f"texture {sprite} not found")


def _spine_z(scene: dict, skeleton: str) -> float:
    for s in scene["spines"]:
        if s["skeletonFileName"] == skeleton:
            return float(s["position"]["z"])
    raise AssertionError(f"spine {skeleton} not found")


def _particle_z(scene: dict, name: str) -> float:
    for p in scene["particles"]:
        if p["model"]["name"] == name:
            return float(p["model"]["position"]["z"])
    raise AssertionError(f"particle {name} not found")


class PrefabZOrderTest(unittest.TestCase):
    def setUp(self):
        self.b = _SceneBuilder()

    # ① same order, entity children local z decides front/back (Dreizehn_S4).
    def test_same_order_entity_spines_and_images_sorted_by_real_z(self):
        spine = self.b.spine
        image = self.b.image
        scene = self.b.build(
            images=[
                image(1, "Front", dfs=20, ui_wz=-2.0, node_name="Image_01"),
                image(2, "Sofa", dfs=21, ui_wz=2.0, node_name="Image_02"),
            ],
            spines=[
                spine("FrontSpine", pid=1, dfs=17, ui_wz=-10.0),
                spine("Main", pid=2, dfs=19, ui_wz=0.0),
                spine("BG_02_MR", pid=3, dfs=22, ui_wz=1.0),
                spine("BG_01_MR", pid=4, dfs=23, ui_wz=1.0),
            ],
        )
        z_sofa = _tex_z(scene, "Sofa")
        z_front = _tex_z(scene, "Front")
        z_main = _spine_z(scene, "Main.skel")
        z_bg02 = _spine_z(scene, "BG_02_MR.skel")
        z_bg01 = _spine_z(scene, "BG_01_MR.skel")
        z_front_spine = _spine_z(scene, "FrontSpine.skel")
        # Bottom → top (config z ascending): +2 sofa, +1 BG_MR (dfs order),
        # character 0, -2 front image, -10 front spine.
        self.assertLess(z_sofa, z_bg02)
        self.assertLess(z_bg02, z_bg01)
        self.assertLess(z_bg01, z_main)
        self.assertLess(z_main, z_front)
        self.assertLess(z_front, z_front_spine)

    # ①b entity image z is resolved by re-walking the entity prefab standalone
    # (image records do not carry ui_wz in raw_prefab yet).
    def test_entity_image_without_ui_wz_uses_entity_walk_z(self):
        spine = self.b.spine
        image = self.b.image
        fake_entity_raw = {
            "order_nodes": [
                {
                    "path": "SoulDress_X/Main/Image_01",
                    "ui_x": 0.0,
                    "ui_y": 0.0,
                    "wz": -2.0,
                },
                {
                    "path": "SoulDress_X/Main/Image_02",
                    "ui_x": 0.0,
                    "ui_y": 0.0,
                    "wz": 2.0,
                },
            ]
        }
        with mock.patch(
            "spine_particle_decoder.prefab_walk.walk_prefab_scene",
            return_value=fake_entity_raw,
        ) as walk_mock:
            scene = self.b.build(
                images=[
                    image(
                        1,
                        "Front",
                        dfs=20,
                        node_name="Image_01",
                        path=f"{_ENTITY_PREFIX}SoulDress_X/Main/Image_01",
                    ),
                    image(
                        2,
                        "Sofa",
                        dfs=21,
                        node_name="Image_02",
                        path=f"{_ENTITY_PREFIX}SoulDress_X/Main/Image_02",
                    ),
                ],
                spines=[spine("Main", pid=2, dfs=19, ui_wz=0.0)],
                point_root={"wx": 1.0, "wy": 2.0, "wz": 0.0, "wsx": 1.0, "wsy": 1.0, "wsz": 1.0},
                spine_scale_local=[0.1, 0.1, 1.0],
                selected={"prefabs": [{"asset": "Assets/03_Prefabs/Art/DressSpine/X/SoulDress_X.prefab"}]},
                store=object(),
            )
        walk_mock.assert_called_once()
        z_main = _spine_z(scene, "Main.skel")
        self.assertLess(_tex_z(scene, "Sofa"), z_main)
        self.assertLess(z_main, _tex_z(scene, "Front"))

    def test_entity_image_entity_walk_failure_warns_and_falls_back(self):
        spine = self.b.spine
        image = self.b.image
        with mock.patch(
            "spine_particle_decoder.prefab_walk.walk_prefab_scene",
            side_effect=RuntimeError("walk boom"),
        ):
            scene = self.b.build(
                images=[
                    image(
                        1,
                        "Img",
                        dfs=20,
                        node_name="Image_01",
                        path=f"{_ENTITY_PREFIX}SoulDress_X/Main/Image_01",
                    )
                ],
                spines=[spine("Main", pid=2, dfs=19, ui_wz=0.0)],
                point_root={"wx": 0.0, "wy": 0.0, "wz": 0.0, "wsx": 1.0, "wsy": 1.0, "wsz": 1.0},
                spine_scale_local=[0.1, 0.1, 1.0],
                selected={"prefabs": [{"asset": "Assets/03_Prefabs/Art/DressSpine/X/SoulDress_X.prefab"}]},
                store=object(),
            )
        self.assertIn("Img", [t["sprite_name"] for t in scene["textures"]])
        self.assertTrue(
            any("entity prefab z walk failed" in w and "walk boom" in w for w in scene["warnings"])
        )

    # ② HarmoniousMask cloud overlay is never emitted and does not move other
    # layers' z values.
    def test_harmonious_mask_cloud_ignored_and_other_layers_z_unchanged(self):
        spine = self.b.spine
        image = self.b.image
        main = spine("Main", pid=2, dfs=20, ui_wz=0.0)
        cloud_kwargs = dict(pid=1, dfs=18, ui_wz=-10.0)
        cloudy = self.b.build(
            images=[
                image(1, "Bg", order=1, dfs=1, ui_wz=0.0, from_entity=False),
                image(2, "After", order=4, dfs=30, ui_wz=0.0, from_entity=False),
            ],
            spines=[
                spine(
                    "Cloud",
                    path=f"{_ENTITY_PREFIX}SoulDress_N/HarmoniousMask/SoulDress_Cloud_Person",
                    **cloud_kwargs,
                ),
                main,
            ],
        )
        kept = self.b.build(
            images=[
                image(1, "Bg", order=1, dfs=1, ui_wz=0.0, from_entity=False),
                image(2, "After", order=4, dfs=30, ui_wz=0.0, from_entity=False),
            ],
            spines=[
                spine(
                    "Cloud",
                    path=f"{_ENTITY_PREFIX}SoulDress_N/Other/SoulDress_Cloud_Person",
                    **cloud_kwargs,
                ),
                spine("Main", pid=2, dfs=20, ui_wz=0.0),
            ],
        )
        self.assertNotIn("Cloud.skel", [s["skeletonFileName"] for s in cloudy["spines"]])
        self.assertNotIn(
            "HarmoniousMask",
            " ".join(str(s.get("path") or "") for s in cloudy["spines"]),
        )
        self.assertTrue(
            any(
                "ignored 1 HarmoniousMask" in w
                and "Cloud" in w
                and "path contains HarmoniousMask" in w
                for w in cloudy.get("warnings") or []
            )
        )
        self.assertIn("Cloud.skel", [s["skeletonFileName"] for s in kept["spines"]])
        # Config meshes built from the scene must not contain the cloud either.
        self.assertFalse(
            any(
                m.get("type") == "spine" and m.get("skeletonFileName") == "Cloud.skel"
                for m in _build_meshes(cloudy, {"emitIsCharacter": True})
            )
        )
        # Every non-cloud spine/texture keeps the exact same z as before.
        self.assertEqual(_spine_z(cloudy, "Main.skel"), _spine_z(kept, "Main.skel"))
        self.assertEqual(_tex_z(cloudy, "Bg"), _tex_z(kept, "Bg"))
        self.assertEqual(_tex_z(cloudy, "After"), _tex_z(kept, "After"))

    def test_mainui_cloud_skeleton_fallback_ignored_without_mask_path(self):
        spine = self.b.spine
        scene = self.b.build(
            spines=[
                spine(
                    "MainUI_Cloud",
                    pid=1,
                    dfs=18,
                    ui_wz=-10.0,
                    path=f"{_ENTITY_PREFIX}SoulDress_N/Other/SoulDress_Cloud_Person",
                ),
                spine("Main", pid=2, dfs=20, ui_wz=0.0),
            ]
        )
        self.assertNotIn("MainUI_Cloud.skel", [s["skeletonFileName"] for s in scene["spines"]])
        self.assertIn("Main.skel", [s["skeletonFileName"] for s in scene["spines"]])
        self.assertTrue(
            any(
                "ignored 1 HarmoniousMask" in w
                and "MainUI_Cloud" in w
                and "MainUI_Cloud.skel fallback" in w
                for w in scene.get("warnings") or []
            )
        )

    # ③ missing z info falls back to legacy DFS order.
    def test_missing_z_falls_back_to_dfs(self):
        spine = self.b.spine
        image = self.b.image
        scene = self.b.build(
            images=[image(1, "Chair", dfs=3, node_name="Image_01")],
            spines=[
                spine("Main", pid=1, dfs=4),
                spine("Evil", pid=2, dfs=5),
            ],
        )
        self.assertLess(_tex_z(scene, "Chair"), _spine_z(scene, "Main.skel"))
        self.assertLess(_spine_z(scene, "Main.skel"), _spine_z(scene, "Evil.skel"))

    def test_helper_falls_back_to_dfs_when_group_has_no_z(self):
        slots = [
            {"kind": "spine", "order": 3, "dfs": 5.0, "item": {"node_name": "B"}},
            {"kind": "spine", "order": 3, "dfs": 3.0, "item": {"node_name": "A"}},
        ]
        ordered = _sort_draw_schedule_slots(slots, {}, {})
        self.assertEqual([s["item"]["node_name"] for s in ordered], ["A", "B"])

    def test_background_only_order_group_keeps_dfs(self):
        # In a real (entity-aware) scene only entity order groups use z; a
        # background-only group keeps its authored DFS layer order.
        slots = [
            {"kind": "particle", "order": 4, "dfs": 1.0, "item": {"ui_wz": 0.0, "name": "p0"}},
            {"kind": "particle", "order": 4, "dfs": 2.0, "item": {"ui_wz": -90.0, "name": "p1"}},
            {
                "kind": "spine",
                "order": 3,
                "dfs": 3.0,
                "item": {"ui_wz": 0.0, "name": "main", "from_entity": True},
            },
        ]
        ordered = _sort_draw_schedule_slots(slots, {}, {})
        self.assertEqual([s["item"]["name"] for s in ordered], ["main", "p0", "p1"])

    def test_synthetic_raw_without_entity_flags_uses_z_generically(self):
        slots = [
            {"kind": "particle", "order": 4, "dfs": 1.0, "item": {"ui_wz": -90.0, "name": "front"}},
            {"kind": "particle", "order": 4, "dfs": 2.0, "item": {"ui_wz": 0.0, "name": "back"}},
        ]
        ordered = _sort_draw_schedule_slots(slots, {}, {})
        # Generic same-order rule: larger raw z is further back (drawn first).
        self.assertEqual([s["item"]["name"] for s in ordered], ["back", "front"])

    def test_walked_background_only_from_entity_false_keeps_dfs(self):
        # A walked project with only background nodes still carries the
        # `from_entity: False` key on every record; it must NOT be mistaken
        # for a synthetic raw document and re-sort background groups by z.
        slots = [
            {"kind": "particle", "order": 4, "dfs": 1.0, "item": {"ui_wz": -90.0, "name": "p0", "from_entity": False}},
            {"kind": "particle", "order": 4, "dfs": 2.0, "item": {"ui_wz": 0.0, "name": "p1", "from_entity": False}},
        ]
        ordered = _sort_draw_schedule_slots(slots, {}, {})
        self.assertEqual([s["item"]["name"] for s in ordered], ["p0", "p1"])

    def test_slot_z_uses_order_nodes_for_background_images(self):
        order_z = _prefab_order_z_by_path(
            {"order_nodes": [{"path": "Root/Layer/Image_1", "wz": 4.5}]}
        )
        slot = {"item": {"path": "Root/Layer/Image_1"}}
        self.assertEqual(_slot_prefab_z(slot, order_z, {}), 4.5)

    # ④ manual spineOrder stays authoritative even when raw z disagrees.
    def test_manual_spine_order_overrides_z(self):
        spine = self.b.spine
        scene = self.b.build(
            spines=[
                # z ordering would put A in front of B (A z=-10 < B z=0).
                spine("A", pid=1, dfs=10, ui_wz=-10.0),
                spine("B", pid=2, dfs=11, ui_wz=0.0),
            ],
            calibration={
                "zLayout": {
                    "mode": "draw_schedule",
                    "spineOrder": ["B.skel", "A.skel"],
                }
            },
        )
        # spineOrder [B, A] = B bottom, A top, regardless of raw z.
        self.assertLess(_spine_z(scene, "B.skel"), _spine_z(scene, "A.skel"))

    def test_fixed_z_is_still_pinned(self):
        image = self.b.image
        scene = self.b.build(
            images=[
                image(1, "A", dfs=1, ui_wz=5.0, order=1, from_entity=False),
                image(2, "B", dfs=2, ui_wz=-5.0, order=1, from_entity=False),
            ],
            calibration={
                "zLayout": {
                    "mode": "draw_schedule",
                    "start": -1000.0,
                    "step": 10.0,
                    "fixedZ": {"texture:B": -1234.0},
                }
            },
        )
        self.assertEqual(_tex_z(scene, "B"), -1234.0)
        self.assertEqual(_tex_z(scene, "A"), -1000.0)

    # ⑤ cross-order ordering still follows ``order``.
    def test_cross_order_stays_by_order(self):
        spine = self.b.spine
        scene = self.b.build(
            spines=[
                # order 1 has a smaller raw z (would be "closer") yet must stay
                # below order 2.
                spine("LowOrder", pid=1, order=1, dfs=1, ui_wz=-100.0),
                spine("HighOrder", pid=2, order=2, dfs=2, ui_wz=100.0),
            ]
        )
        self.assertLess(_spine_z(scene, "LowOrder.skel"), _spine_z(scene, "HighOrder.skel"))

    def test_dreizehn_particle_follows_z_inside_entity_group(self):
        spine = self.b.spine
        scene = self.b.build(
            spines=[
                spine("Main", pid=1, dfs=2, ui_wz=0.0),
                spine("FrontSpine", pid=2, dfs=3, ui_wz=-10.0),
            ],
            particles=[
                self.b.particle("fx", order=3, dfs=4, ui_wz=-3.0, from_entity=True),
            ],
        )
        # -3 sits between character 0 and the -10 front layer.
        self.assertLess(_spine_z(scene, "Main.skel"), _particle_z(scene, "fx"))
        self.assertLess(_particle_z(scene, "fx"), _spine_z(scene, "FrontSpine.skel"))


class CloudAssetCopyTest(unittest.TestCase):
    def test_copy_extracted_assets_skips_cloud_files_and_cleans_stale(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            src = root / "src"
            dst = root / "dst"
            (src / "voice").mkdir(parents=True)
            (src / "bg.png").write_bytes(b"bg")
            (src / "MainUI_Cloud.skel").write_bytes(b"cloud-skel")
            (src / "MainUI_Cloud.atlas").write_text("cloud-atlas", encoding="utf-8")
            (src / "MainUI_Cloud.png").write_bytes(b"cloud-png")
            (src / "HarmoniousMask").mkdir()
            (src / "HarmoniousMask" / "sprites.png").write_bytes(b"mask")
            (src / "voice" / "line.ogg").write_bytes(b"ogg")
            # Existing destination residue from an older project build.
            dst.mkdir()
            (dst / "MainUI_Cloud.skel").write_bytes(b"stale")
            (dst / "MainUI_Cloud.png").write_bytes(b"stale")
            (dst / "keep.png").write_bytes(b"keep")

            _copy_extracted_assets(src, dst, resolve_audio=False)

            self.assertTrue((dst / "bg.png").is_file())
            self.assertTrue((dst / "keep.png").is_file())
            self.assertFalse((dst / "voice").exists())
            names = {p.name for p in dst.rglob("*") if p.is_file()}
            self.assertNotIn("MainUI_Cloud.skel", names)
            self.assertNotIn("MainUI_Cloud.atlas", names)
            self.assertNotIn("MainUI_Cloud.png", names)
            self.assertFalse(any("harmoniousmask" in n.lower() for n in names))

    def test_project_from_old_extracted_skips_cloud_files_and_meshes(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            extracted = root / "extracted" / "T_Cloud" / "assets"
            extracted.mkdir(parents=True)
            (extracted / "bg.png").write_bytes(b"bg")
            (extracted / "MainUI_Cloud.skel").write_bytes(b"cloud-skel")
            (extracted / "MainUI_Cloud.atlas").write_text("MainUI_Cloud.png\n", encoding="utf-8")
            (extracted / "MainUI_Cloud.png").write_bytes(b"cloud-png")
            manifest = {
                "schema": 1,
                "slug": "T_Cloud",
                "audio_resolved": False,
                "asset_warnings": [],
                "exported": {
                    "textures": ["bg.png"],
                    "spines": [
                        {
                            "skeleton": "MainUI_Cloud.skel",
                            "atlas": "MainUI_Cloud.atlas",
                            "textures": ["MainUI_Cloud.png"],
                        }
                    ],
                    "particle_textures": [],
                    "theme_assets": [],
                    "audio": [],
                    "skipped_audio": [],
                    "pointer_trail_textures": [],
                },
            }
            scene = {
                "schema": 1,
                "slug": "T_Cloud",
                "canvas": {"width": 1700, "height": 750, "fov": 59.25, "fitAspect": "width"},
                "textures": [
                    {
                        "texture_name": "bg.png",
                        "width": 100.0,
                        "height": 50.0,
                        "position": {"x": 0.0, "y": 0.0, "z": -10.0},
                    }
                ],
                "spines": [
                    {
                        "skeletonFileName": "MainUI_Cloud.skel",
                        "atlasFileName": "MainUI_Cloud.atlas",
                        "animationName": "idle",
                        "scale": 1.0,
                        "position": {"x": 0.0, "y": 0.0, "z": -5.0},
                        "is_main": False,
                        "path": f"{_ENTITY_PREFIX}SoulDress_X/HarmoniousMask/SoulDress_Cloud_Person",
                    }
                ],
                "particles": [],
                "events": {"schema": 1, "events": []},
                "warnings": [],
            }
            out = root / "out"
            project_scene(
                scene,
                out,
                store=None,
                profile={"template": {}, "canvas": {}},
                extracted_assets=extracted,
                extracted_manifest=manifest,
                resolve_audio=False,
            )
            cfg = json.loads((out / "assets" / "config.json").read_text(encoding="utf-8"))
            self.assertEqual([m["type"] for m in cfg["meshes"]], ["texture"])
            self.assertEqual(cfg["meshes"][0]["textureFileName"], "bg.png")
            names = {p.name for p in (out / "assets").rglob("*") if p.is_file()}
            self.assertNotIn("MainUI_Cloud.skel", names)
            self.assertNotIn("MainUI_Cloud.atlas", names)
            self.assertNotIn("MainUI_Cloud.png", names)


if __name__ == "__main__":
    unittest.main()
