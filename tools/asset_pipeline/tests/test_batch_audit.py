"""Fixes from the 2026-12-19 batch audit (synthetic fixtures only, no game data)."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from tools.asset_pipeline.adapters.events_builder import build_builtin_events
from tools.asset_pipeline.adapters.events_builder import write_events_jsonc
from tools.asset_pipeline.adapters.we_projector import (
    _build_meshes,
    _export_sprite,
    cropped_file_name,
    declare_synthesized_family,
)
from tools.asset_pipeline.cli import _batch_targets, _unexpected_batch_failure
from spine_particle_decoder.material import _is_grab_pass, _material_alphe, _material_tint
from spine_particle_decoder.particle import _curve_is_zero
from tools.asset_pipeline.decode.spine_unit import _varint, animation_exists, pick_animation
from tools.asset_pipeline.tests.test_p1_decode import _Repo
from tools.asset_pipeline.validate.skeleton import validate_project


def _shader(name: str, props: list[str]) -> dict:
    return {"name": name, "properties": sorted(props), "props": [], "additive": "Additive" in name}


def _col(r: float, g: float, b: float, a: float) -> dict:
    return {"r": r, "g": g, "b": b, "a": a}


def _skel(*names: bytes) -> bytes:
    return b"".join(_varint(len(n) + 1) + n for n in names)


class MaterialSemanticsTest(unittest.TestCase):
    def test_material_tint_follows_compiled_shader_semantics(self):
        # Both Legacy blend modes double the tint (S8 golden: 1.358491 = 2 x 0.6792456).
        artist = {"_TintColor": _col(0.6792456, 0.6792456, 0.6792456, 0.5019608), "_Alphe": 1.5}
        add = _shader("Legacy Shaders/Particles/Additive", ["_InvFade", "_MainTex", "_TintColor"])
        blended = _shader("Legacy Shaders/Particles/Alpha Blended", ["_InvFade", "_MainTex", "_TintColor"])
        tint, note = _material_tint(add, artist, {"_Alphe": 1.5})
        self.assertIsNone(note)
        self.assertEqual(tint[:3], [1.358491] * 3)
        self.assertEqual(_material_tint(blended, artist, {})[0], tint)
        # Unity's default 0.5 grey is neutral -> no key -> calibrated configs stay identical
        self.assertIsNone(_material_tint(add, {"_TintColor": _col(0.5, 0.5, 0.5, 0.5)}, {})[0])
        # A stale _Alphe on a Legacy material is ignored; a declared one is honoured.
        self.assertEqual(_material_alphe(add, {"_Alphe": 1.5}), 1.0)
        uv = _shader("FX_qqc/UVliudong", ["_Alphe", "_Color", "_Texture", "_mask", "_offon"])
        self.assertEqual(_material_alphe(uv, {"_Alphe": 1.5}), 1.5)
        self.assertEqual(_material_tint(uv, {"_Color": _col(1, 1, 1, 0.706)}, {})[0], [1.0, 1.0, 1.0, 0.706])
        # FX_qqc/Particle_Add: 2 x _Color on rgb, alpha forced to 1
        add2 = _shader("FX_qqc/Particle_Add", ["_Color", "_Texture"])
        self.assertEqual(_material_tint(add2, {"_Color": _col(1, 1, 1, 1)}, {})[0], [2.0, 2.0, 2.0, 1.0])
        # Mobile shaders are tex * vertexColor: saved colours are leftovers.
        mobile = _shader("Mobile/Particles/Additive", ["_MainTex"])
        self.assertIsNone(_material_tint(mobile, artist, {})[0])
        # raodong: _color on rgb/alpha, _qiangdu on rgb only.
        rao = _shader("FX_qqc/raodong_alphablended", ["_color", "_qiangdu", "_Dffuse", "_mask"])
        self.assertEqual(
            _material_tint(rao, {"_color": _col(1, 1, 1, 0.4)}, {"_qiangdu": 2.0})[0],
            [2.0, 2.0, 2.0, 0.4],
        )
        # Unknown shader: assume the Unity convention and say so.
        unknown = _shader("Custom/Whatever", ["_MainTex", "_TintColor"])
        t, n = _material_tint(unknown, {"_TintColor": _col(1, 1, 1, 1)}, {})
        self.assertEqual(t, [2.0, 2.0, 2.0, 2.0])
        self.assertIn("not verified", n)
        # Unparsed shader data: fail open (no tint, no note).
        self.assertEqual(_material_tint({"name": "X", "properties": None}, {}, {}), (None, None))

    def test_only_real_grab_pass_shaders_are_skipped(self):
        self.assertTrue(_is_grab_pass("FX_qqc/niuqu"))
        self.assertTrue(_is_grab_pass("FX_qqc/Distort2"))
        self.assertTrue(_is_grab_pass("FX_qqc/FakeRefraction"))
        # wobbles its own texture UVs only; it never reads the screen
        self.assertFalse(_is_grab_pass("FX_qqc/distort_additive"))
        self.assertFalse(_is_grab_pass("Legacy Shaders/Particles/Additive"))


class SkeletonLookupTest(unittest.TestCase):
    def test_animation_lookup_is_exact_and_falls_back_safely(self):
        raw = _skel(b"idle_marry", b"animation")
        # no bare-substring hit: "idle" must not be found inside idle_marry
        self.assertFalse(animation_exists(raw, "idle"))
        self.assertTrue(animation_exists(raw, "animation"))
        # accessory skeleton: the prefab says "idle" but it only has "animation"
        self.assertEqual(pick_animation(raw, "idle"), "animation")
        self.assertEqual(pick_animation(raw, "animation"), "animation")
        self.assertEqual(pick_animation(_skel(b"idle"), None), "idle")
        self.assertIsNone(pick_animation(b"\x00", "idle"))

    def test_all_zero_curves_are_dropped(self):
        self.assertTrue(_curve_is_zero({"mode": 0, "a": 0.0, "b": 0.0, "keysA": [], "keysB": []}))
        two_zero = {
            "mode": 2,
            "a": 1.0,
            "b": 0.0,
            "keysA": [[0.0, 0.0], [1.0, 0.0]],
            "keysB": [[0.0, 0.0], [1.0, 0.0]],
        }
        self.assertTrue(_curve_is_zero(two_zero))
        self.assertFalse(_curve_is_zero({"mode": 2, "a": 1.0, "b": 0.0, "keysA": [[0.0, 0.0], [1.0, 0.5]], "keysB": []}))


class ProjectorAuditTest(unittest.TestCase):
    def test_cropped_sprite_export_writes_sub_rect(self):
        from PIL import Image

        img = Image.new("RGBA", (8, 4), (255, 0, 0, 255))
        img.paste(Image.new("RGBA", (2, 2), (0, 255, 0, 255)), (4, 1))

        class _Store:
            def get(self, _rel):
                obj = type(
                    "Obj",
                    (),
                    {
                        "type": type("T", (), {"name": "Texture2D"})(),
                        "read": lambda self: type("R", (), {"image": img})(),
                    },
                )()
                return type("BE", (), {"obj": lambda self, _pid: obj})()

        self.assertEqual(cropped_file_name("tex.png", None), "tex.png")
        with tempfile.TemporaryDirectory() as td:
            out = Path(td)
            name = _export_sprite(_Store(), "b.ab", 7, "tex", out, crop=[4, 1, 2, 2])
            self.assertEqual(name, "tex__c4_1_2_2.png")
            cut = Image.open(out / name)
            self.assertEqual(cut.size, (2, 2))
            self.assertEqual(cut.getpixel((0, 0)), (0, 255, 0, 255))
            # the uncropped export keeps its own file
            self.assertEqual(_export_sprite(_Store(), "b.ab", 7, "tex", out), "tex.png")

    def test_synthesized_action_family_is_declared_once(self):
        doc = {
            "schema": 1,
            "events": [{"id": "game:1", "phase": "postMarry"}],
            "synthesizedFamily": {"id": "postMarry", "matchSuffix": "_marry"},
        }
        cfg = {"subtitle": {"eventFamilies": [{"id": "normal", "fallback": True, "default": True}]}}
        fam = declare_synthesized_family(cfg, doc)
        self.assertEqual(fam["id"], "postMarry")
        self.assertEqual(fam["label"], "誓约后事件")
        self.assertIsNone(declare_synthesized_family(cfg, doc))
        self.assertEqual(len(cfg["subtitle"]["eventFamilies"]), 2)
        # a profile that already declares an action family is left alone
        declared = {
            "subtitle": {
                "eventFamilies": [
                    {"id": "postMarry", "matchSuffix": "_marry"},
                    {"id": "normal", "fallback": True},
                ]
            }
        }
        self.assertIsNone(declare_synthesized_family(declared, doc))
        self.assertEqual(len(declared["subtitle"]["eventFamilies"]), 2)
        self.assertIsNone(declare_synthesized_family({"subtitle": {}}, {"schema": 1, "events": []}))

    def test_build_meshes_declares_the_character_by_default(self):
        def spine(name: str, is_main: bool) -> dict:
            return {
                "skeletonFileName": name,
                "atlasFileName": name.replace(".skel", ".atlas"),
                "animationName": "idle",
                "scale": 1,
                "position": {"x": 0.0, "y": 0.0, "z": -1.0},
                "is_main": is_main,
            }

        scene = {"textures": [], "spines": [spine("main.skel", True), spine("bj.skel", False)], "particles": []}
        self.assertEqual([m.get("isCharacter") for m in _build_meshes(scene, {})], [True, False])
        # calibrated goldens that predate the field pin the switch off
        self.assertNotIn("isCharacter", _build_meshes(scene, {"emitIsCharacter": False})[0])

    def test_events_builder_reports_the_synthesized_family(self):
        catalog = {"controllers": {"7": {"fields": {"MarryAction": [70], "TouchFeedback": [71]}}}, "actions": {}}
        meta: dict = {}
        events, _ = build_builtin_events(_Repo(), catalog, 7, out_meta=meta)
        self.assertEqual(meta["synthesizedFamily"], {"id": "postMarry", "matchSuffix": "_marry"})
        self.assertTrue(all(e.get("phase") == "normal" for e in events if e["id"] == "game:71"))
        self.assertTrue(any(e.get("phase") == "postMarry" for e in events if e["id"] == "game:70"))

    def test_unresolvable_action_projections_are_found(self):
        from tools.asset_pipeline.adapters.scene_model import _unresolvable_projections

        # Colcher_S3: the skeleton has idle_marry but no touch1_marry
        skel = _skel(b"idle", b"idle_marry", b"touch1", b"touch2_marry", b"chat2_marry")
        events = [
            {"id": "game:1", "animation": "touch1"},
            {"id": "game:2", "animation": "touch2"},
            {"id": "game:3", "animation": "chat", "phaseAnimations": {"postMarry": "chat2_marry"}},
            {"id": "game:4", "animation": "touch2_marry"},
            {"id": "game:5"},
        ]
        self.assertEqual(_unresolvable_projections(events, skel, "_marry", "postMarry"), ["'touch1_marry' (game:1)"])
        full = _skel(b"touch1_marry", b"touch2_marry", b"chat2_marry")
        self.assertEqual(_unresolvable_projections(events, full, "_marry", "postMarry"), [])

    def test_batch_targets_filter_only_to_generatable_spine_rows(self):
        def skin(slug: str, runtime: str, control: int | None, has_control: bool = True) -> dict:
            return {
                "slug": slug,
                "runtime": runtime,
                "control_id": control,
                "has_spine_control": has_control,
            }

        catalog = {
            "skins": [
                skin("Live_S1", "live2d", 1),
                skin("NoControl", "spine", None),
                skin("Asuna_S9", "spine", 604),
            ]
        }
        self.assertEqual([s["slug"] for s in _batch_targets(catalog, "Live_S1")], [])
        self.assertEqual([s["slug"] for s in _batch_targets(catalog, None)], ["Asuna_S9"])

    def test_unexpected_batch_failure_is_persisted(self):
        with tempfile.TemporaryDirectory() as td:
            state = _unexpected_batch_failure(
                {"slug": "Asuna_S9", "runtime": "spine", "control_id": 604},
                Path(td),
                RuntimeError("boom"),
            )
            self.assertEqual(state["status"], "failed")
            self.assertIn("RuntimeError: boom", state["error"])
            saved = json.loads((Path(td) / "Asuna_S9.json").read_text(encoding="utf-8"))
            self.assertEqual(saved["status"], "failed")

    def test_duplicate_slugs_are_reported(self):
        from tools.asset_pipeline.cli import _duplicate_slugs

        def skin(slug: str, control: int) -> dict:
            return {"slug": slug, "runtime": "spine", "control_id": control, "has_spine_control": True}

        catalog = {
            "skins": [
                skin("Asuna_S9", 604),
                skin("Asuna_S9", 605),
                skin("Colcher_S2", 201),
                dict(skin("Live", 1), runtime="live2d"),
            ]
        }
        self.assertEqual(_duplicate_slugs(catalog), {"Asuna_S9": ["604", "605"]})


class ValidatorAuditTest(unittest.TestCase):
    def test_validate_project_catches_runtime_breakers(self):
        with tempfile.TemporaryDirectory() as td:
            proj = Path(td) / "p"
            assets = proj / "assets"
            assets.mkdir(parents=True)
            (assets / "main.skel").write_bytes(_skel(b"idle", b"touch1"))
            (assets / "bj.skel").write_bytes(_skel(b"animation"))
            for f in ("main.atlas", "bj.atlas"):
                (assets / f).write_text("x.png\n", encoding="utf-8")
            # the validator checks atlas page PNGs exist/are readable
            from PIL import Image

            Image.new("RGBA", (1, 1), (255, 255, 255, 255)).save(assets / "x.png")

            def spine(name: str, anim: str, is_char: bool) -> dict:
                return {
                    "type": "spine",
                    "skeletonFileName": name,
                    "atlasFileName": name.replace(".skel", ".atlas"),
                    "animationName": anim,
                    "scale": 1,
                    "position": {"x": 0.0, "y": 0.0, "z": -1.0},
                    "isCharacter": is_char,
                }

            def write(cfg: dict, events: list) -> None:
                (assets / "config.json").write_text(json.dumps(cfg), encoding="utf-8")
                write_events_jsonc(assets / "events.jsonc", events)

            def errors() -> str:
                return " ".join(validate_project(proj)["errors"])

            base = {"width": 10, "height": 10, "touch": {"enabled": True, "zones": []}}
            good_event = [{"id": "game:1", "on": ["touch"], "animation": "touch1", "text": "hi"}]
            # accessory spine starts on an animation its skeleton does not have + dangling actionEffects
            bad = dict(
                base,
                meshes=[spine("main.skel", "idle", True), spine("bj.skel", "idle", False)],
                actionEffects=[{"animation": "touch1", "particles": ["fx_missing"]}],
            )
            write(bad, good_event)
            joined = errors()
            self.assertIn("animationName not found", joined)
            self.assertIn("fx_missing", joined)
            rep = validate_project(proj)
            self.assertEqual(rep["checks"]["spineMeshes"]["badAnimationName"][0]["skeleton"], "bj.skel")
            # no spine is the character -> touch would never fire
            write(
                dict(base, meshes=[spine("main.skel", "idle", False), spine("bj.skel", "animation", False)]),
                good_event,
            )
            self.assertIn("no spine mesh is the character", errors())
            # healthy project
            ok = dict(base, meshes=[spine("main.skel", "idle", True), spine("bj.skel", "animation", False)])
            write(ok, good_event)
            self.assertEqual(errors(), "")
            # an event animation the skeleton lacks is rejected
            write(ok, [{"id": "game:2", "on": ["touch"], "animation": "greet", "text": "x"}])
            self.assertIn("skeleton animation not found", errors())
            # voices: absent audio is only an error when audio was supposed to be produced
            voiced = [{"id": "game:3", "on": ["touch"], "animation": "touch1", "text": "x", "voice": "line.ogg"}]
            write(ok, voiced)
            (proj / "project_manifest.json").write_text(json.dumps({"audio_resolved": False}), encoding="utf-8")
            rep = validate_project(proj)
            self.assertTrue(rep["ok"], rep["errors"])
            self.assertFalse(rep["checks"]["voices"]["checked"])
            self.assertTrue(any("audio was not resolved" in w for w in rep["warnings"]))
            (proj / "project_manifest.json").write_text(json.dumps({"audio_resolved": True}), encoding="utf-8")
            self.assertIn("missing voice files", errors())


if __name__ == "__main__":
    unittest.main()
