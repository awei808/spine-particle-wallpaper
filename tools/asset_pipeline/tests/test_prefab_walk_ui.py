"""Offline tests for prefab_walk UI Mask / TweenPosition / root-scale handling.

Synthetic fake Unity typetrees (no game assets).  Covers the 2026-12-23 fixes:
  * Mask/RectMask2D descendants get a `mask_rect` (design-UI pixels);
  * `Mask` with `m_ShowMaskGraphic=0` does not emit its own Image layer;
  * NGUI `TweenPosition` becomes per-image `motions`;
  * action-FX `normalize_root_scale` drops a stray root RectTransform scale.
"""

from __future__ import annotations

import unittest

from spine_particle_decoder.prefab_walk import _WalkContext


class FakeType:
    def __init__(self, name: str):
        self.name = name


class FakeObj:
    def __init__(self, name: str, type_name: str, tt: dict):
        self._tt = tt
        self._name = name
        self.type = FakeType(type_name)
        self.path_id = id(self)

    def peek_name(self) -> str:
        return self._name

    def read_typetree(self) -> dict:
        return self._tt


class FakeEnv:
    def __init__(self):
        self.objs: dict[int, FakeObj] = {}
        self.rt_children: dict[int, list[FakeObj]] = {}

    def add(self, name: str, type_name: str, tt: dict) -> FakeObj:
        obj = FakeObj(name, type_name, tt)
        self.objs[obj.path_id] = obj
        return obj

    def obj(self, pid: int):
        return self.objs.get(int(pid))


def _pptr(obj: FakeObj) -> dict:
    return {"m_FileID": 0, "m_PathID": obj.path_id}


def _vector(x=0.0, y=0.0, z=0.0) -> dict:
    return {"x": x, "y": y, "z": z}


def _rt(
    env: FakeEnv,
    *,
    name: str,
    position=(0.0, 0.0),
    size=(100.0, 100.0),
    scale=(1.0, 1.0, 1.0),
):
    go = env.add(
        name,
        "GameObject",
        {"m_Name": name, "m_IsActive": True, "m_Component": []},
    )
    rt = env.add(
        name,
        "RectTransform",
        {
            "m_GameObject": _pptr(go),
            "m_LocalPosition": _vector(0.0, 0.0, 0.0),
            "m_LocalScale": _vector(*scale),
            "m_LocalRotation": {"x": 0.0, "y": 0.0, "z": 0.0, "w": 1.0},
            "m_AnchoredPosition": _vector(position[0], position[1], 0.0),
            "m_SizeDelta": _vector(size[0], size[1], 0.0),
            "m_AnchorMin": {"x": 0.5, "y": 0.5},
            "m_AnchorMax": {"x": 0.5, "y": 0.5},
            "m_Pivot": {"x": 0.5, "y": 0.5},
            "m_Children": [],
        },
    )
    go._tt["m_Component"].append({"component": _pptr(rt)})
    env.rt_children[rt.path_id] = []
    return go, rt


def _attach(go: FakeObj, comp: FakeObj) -> None:
    go._tt["m_Component"].append({"component": _pptr(comp)})


def _link(env: FakeEnv, parent_rt: FakeObj, child_rt: FakeObj) -> None:
    env.rt_children[parent_rt.path_id].append(child_rt)


def _build_scene(
    *,
    root_scale=(2.0, 2.0, 1.0),
    normalize_root_scale=True,
    normalize_root_scale_if_inverse_of=None,
):
    env = FakeEnv()
    script_image = env.add("Image", "MonoScript", {"m_Name": "Image"})
    script_mask = env.add("Mask", "MonoScript", {"m_Name": "Mask"})
    script_tween = env.add("TweenPosition", "MonoScript", {"m_Name": "TweenPosition"})
    sprite = env.add(
        "Sky",
        "Sprite",
        {
            "m_Name": "Sky",
            "m_Rect": {"width": 100.0, "height": 100.0},
            "m_RD": {
                "textureRect": {"x": 0.0, "y": 0.0, "width": 100.0, "height": 100.0},
                "textureRectOffset": {"x": 0.0, "y": 0.0},
            },
            "m_Pivot": {"x": 0.5, "y": 0.5},
            "m_Border": {"x": 0.0, "y": 0.0, "z": 0.0, "w": 0.0},
            "m_PixelsToUnits": 100.0,
        },
    )

    def image_comp(tag: str):
        return env.add(
            tag,
            "MonoBehaviour",
            {
                "m_Enabled": 1,
                "m_Script": _pptr(script_image),
                "m_Sprite": _pptr(sprite),
                "m_Color": {"r": 1.0, "g": 1.0, "b": 1.0, "a": 1.0},
                "m_Type": 0,
            },
        )

    root_go, root_rt = _rt(
        env, name="Root", size=(100.0, 100.0), scale=root_scale
    )
    mask_go, mask_rt = _rt(env, name="Mask", size=(200.0, 100.0))
    _attach(mask_go, image_comp("mask_image"))
    _attach(
        mask_go,
        env.add(
            "mask_comp",
            "MonoBehaviour",
            {
                "m_Enabled": 1,
                "m_Script": _pptr(script_mask),
                "m_ShowMaskGraphic": 0,
            },
        ),
    )

    anim_go, anim_rt = _rt(
        env, name="Anim1", position=(10.0, 5.0), size=(100.0, 100.0)
    )
    _attach(anim_go, image_comp("anim_image"))
    _attach(
        anim_go,
        env.add(
            "tween",
            "MonoBehaviour",
            {
                "m_Enabled": 1,
                "m_Script": _pptr(script_tween),
                "method": 0,
                "style": 1,
                "duration": 10.0,
                "delay": 0.0,
                "from": _vector(10.0, 5.0, 0.0),
                "to": _vector(110.0, 5.0, 0.0),
            },
        ),
    )

    _link(env, root_rt, mask_rt)
    _link(env, mask_rt, anim_rt)
    for parent_pid, children in env.rt_children.items():
        parent = env.obj(parent_pid)
        parent._tt["m_Children"] = [
            {"m_FileID": 0, "m_PathID": c.path_id} for c in children
        ]

    ctx = _WalkContext(
        None,  # type: ignore[arg-type]
        "03_prefabs/art_prefabs.ab",
        env,  # type: ignore[arg-type]
        [],
        normalize_root_scale=normalize_root_scale,
        normalize_root_scale_if_inverse_of=normalize_root_scale_if_inverse_of,
    )
    ctx.walk(
        root_go.path_id,
        0,
        (0.0, 0.0, 0.0),
        (1.0, 1.0, 1.0),
        (0.0, 0.0, 0.0, 1.0),
        (1700.0, 750.0),
        (0.5, 0.5),
        "",
        0,
    )
    return ctx


class PrefabWalkUiTest(unittest.TestCase):
    def test_mask_graphic_skipped_and_motion_emitted(self):
        ctx = _build_scene()
        # Only the Anim1 image (not the Mask node's hidden Image).
        self.assertEqual(len(ctx.images), 1)
        im = ctx.images[0]
        self.assertEqual(im["node_name"], "Anim1")
        # Root scale 2 normalized to 1 -> ui coords stay 10/5, not 20/10.
        self.assertAlmostEqual(im["ui_x"], 10.0, places=5)
        self.assertAlmostEqual(im["ui_y"], 5.0, places=5)
        self.assertEqual(im["mask_rect"]["cx"], 0.0)
        self.assertEqual(im["mask_rect"]["cy"], 0.0)
        self.assertAlmostEqual(im["mask_rect"]["half_w"], 100.0, places=5)
        self.assertAlmostEqual(im["mask_rect"]["half_h"], 50.0, places=5)
        self.assertEqual(len(im["motions"]), 1)
        mv = im["motions"][0]
        self.assertAlmostEqual(mv["dx"], 100.0, places=5)
        self.assertAlmostEqual(mv["duration"], 10.0, places=5)
        self.assertEqual(mv["style"], 1)
        self.assertTrue(any("root scale" in w for w in ctx.warnings))

    def test_root_scale_kept_when_not_normalizing(self):
        ctx = _build_scene(normalize_root_scale=False)
        self.assertEqual(len(ctx.images), 1)
        im = ctx.images[0]
        self.assertAlmostEqual(im["ui_x"], 20.0, places=5)
        self.assertAlmostEqual(im["ui_y"], 10.0, places=5)
        self.assertAlmostEqual(im["mask_rect"]["half_w"], 200.0, places=5)
        self.assertAlmostEqual(im["motions"][0]["dx"], 200.0, places=5)
        self.assertFalse(any("root scale" in w for w in ctx.warnings))

    def test_root_scale_normalized_only_when_inverse_of_spine_scale(self):
        # root scale 2.0 == 1 / 0.5: the known mounting artifact (Freesia_S5)
        ctx = _build_scene(
            normalize_root_scale=False, normalize_root_scale_if_inverse_of=0.5
        )
        self.assertAlmostEqual(ctx.images[0]["ui_x"], 10.0, places=5)
        self.assertTrue(any("root scale" in w for w in ctx.warnings))
        # an intentional root scale unrelated to the spine scale is preserved
        ctx2 = _build_scene(
            normalize_root_scale=False, normalize_root_scale_if_inverse_of=0.3
        )
        self.assertAlmostEqual(ctx2.images[0]["ui_x"], 20.0, places=5)
        self.assertFalse(any("root scale" in w for w in ctx2.warnings))


class PrefabWalkGlobalOrderTest(unittest.TestCase):
    """Background + entity walks share one global pre-order `dfs` counter."""

    def test_shared_seq_and_after_children_hook(self):
        env = FakeEnv()
        bg_root, bg_root_rt = _rt(env, name="BgRoot")
        pt_go, pt_rt = _rt(env, name="Point_Root")
        scale_go, scale_rt = _rt(env, name="Spine_Scale")
        mid_go, mid_rt = _rt(env, name="Mid")
        _link(env, bg_root_rt, pt_rt)
        _link(env, pt_rt, scale_rt)
        _link(env, bg_root_rt, mid_rt)

        ent_root, ent_root_rt = _rt(env, name="SoulDress")
        chair_go, chair_rt = _rt(env, name="Chair")
        person_go, person_rt = _rt(env, name="Person")
        _link(env, ent_root_rt, chair_rt)
        _link(env, ent_root_rt, person_rt)
        for parent_pid, children in env.rt_children.items():
            parent = env.obj(parent_pid)
            parent._tt["m_Children"] = [
                {"m_FileID": 0, "m_PathID": c.path_id} for c in children
            ]

        seq = [0]
        events = []
        ent_holder = {}

        def after_children(path, name, depth, order):
            events.append(name)
            if name == "Point_Root":
                ent_ctx = _WalkContext(
                    None,  # type: ignore[arg-type]
                    "03_prefabs/art_prefabs.ab",
                    env,  # type: ignore[arg-type]
                    [],
                    from_entity=True,
                    seq=seq,
                )
                ent_ctx.walk(
                    ent_root.path_id,
                    0,
                    (0.0, 0.0, 0.0),
                    (1.0, 1.0, 1.0),
                    (0.0, 0.0, 0.0, 1.0),
                    (100.0, 100.0),
                    (0.5, 0.5),
                    "Point_Root/SoulSpineCell/SpineRoot",
                    3,
                )
                ent_holder["ctx"] = ent_ctx

        ctx = _WalkContext(
            None,  # type: ignore[arg-type]
            "03_prefabs/art_prefabs.ab",
            env,  # type: ignore[arg-type]
            [],
            seq=seq,
            after_children=after_children,
        )
        ctx.walk(
            bg_root.path_id,
            0,
            (0.0, 0.0, 0.0),
            (1.0, 1.0, 1.0),
            (0.0, 0.0, 0.0, 1.0),
            (100.0, 100.0),
            (0.5, 0.5),
            "",
            0,
        )

        bg_dfs = {o["name"]: o["dfs"] for o in ctx.ordered_objects}
        ent_dfs = {o["name"]: o["dfs"] for o in ent_holder["ctx"].ordered_objects}
        # Background: BgRoot=1, Point_Root=2, Spine_Scale=3; entity mounted after
        # Point_Root's children: SoulDress=4, Chair=5, Person=6; Mid=7.
        self.assertEqual(bg_dfs, {"BgRoot": 1, "Point_Root": 2, "Spine_Scale": 3, "Mid": 7})
        self.assertEqual(ent_dfs, {"SoulDress": 4, "Chair": 5, "Person": 6})
        # Hook runs after children (Spine_Scale before Point_Root).
        self.assertLess(events.index("Spine_Scale"), events.index("Point_Root"))
        self.assertEqual(seq[0], 7)


if __name__ == "__main__":
    unittest.main()
