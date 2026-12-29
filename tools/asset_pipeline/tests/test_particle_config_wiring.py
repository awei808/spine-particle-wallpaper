"""Main-repo wiring for the 2026-12-29 particle batch (B1-B4).

Covers:
  * we_projector whitelist keeps randomSeed/autoRandomSeed/dissolve/dissolveWrap
    (including nested dissolve / trail fields);
  * scene_model textureAliases updates nested dissolve/trail/raodong slots and
    existing_textures supplies all particle texture slots for pointerTrail;
  * export_scene_assets exports dissolve / trail_mask02 / trail_raodong textures
    (and existing trail/mask slots) and matches aliased config fields;
  * golden / skeleton validators require the new nested texture files.
"""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from PIL import Image

from tools.asset_pipeline.adapters.scene_model import (
    _apply_particle_texture_aliases,
    _collect_existing_particle_textures,
)
from tools.asset_pipeline.adapters import we_projector
from tools.asset_pipeline.adapters.we_projector import (
    _build_meshes,
    _clean_particle_model,
    export_scene_assets,
)
from tools.asset_pipeline.validate.golden import _particle_texture_files
from tools.asset_pipeline.validate.skeleton import validate_project


class _TexObj:
    type = type("T", (), {"name": "Texture2D"})()

    def __init__(self, color):
        self._color = color

    def read(self):
        return type("Read", (), {"image": Image.new("RGBA", (2, 2), self._color)})()


class _Bundle:
    def __init__(self):
        self._objs = {}

    def obj(self, pid):
        if pid not in self._objs:
            self._objs[pid] = _TexObj((pid % 250, 80, 160, 255))
        return self._objs[pid]


class _Store:
    def __init__(self):
        self._bundles = {}

    def get(self, rel):
        if rel not in self._bundles:
            self._bundles[rel] = _Bundle()
        return self._bundles[rel]


def _particle_model():
    return {
        "type": "particle",
        "name": "p",
        "textureFileName": "OldMain.png",
        "maskFileName": "OldMask.png",
        "mask02FileName": "OldMask02.png",
        "raodong": {"textureFileName": "OldRd.png", "strength": 0.2},
        "dissolve": {
            "textureFileName": "OldDissolve.png",
            "rongjie": 0.1,
            "edgeWidth": -0.08,
            "ruanying": 1.0,
            "alpha": 0.9,
            "mainColor": [2.0, 2.0, 2.0, 1.0],
            "edgeColor": [4.7, 3.6, 7.1, 0.8],
            "rongjieUvScale": [0.5, 0.5],
        },
        "dissolveWrap": "repeat",
        "randomSeed": 0,
        "autoRandomSeed": False,
        "trail": {
            "enabled": True,
            "textureFileName": "OldTrail.png",
            "maskFileName": "OldTrailMask.png",
            "mask02FileName": "OldTrailM02.png",
            "mask02UvScale": [0.5, 2.0],
            "mask02DriftX": -1.0,
            "raodong": {"textureFileName": "OldTrailRd.png", "strength": 0.1},
        },
    }


def _particle_meta():
    def tex(name, pid):
        return {"name": name, "bundle": "b.ab", "pid": pid, "wrap": "repeat"}

    return {
        "main_texture": tex("OldMain", 1),
        "mask_texture": tex("OldMask", 2),
        "mask02_texture": tex("OldMask02", 3),
        "raodong_texture": tex("OldRd", 4),
        "dissolve_texture": tex("OldDissolve", 5),
        "trail_texture": tex("OldTrail", 6),
        "trail_mask_texture": tex("OldTrailMask", 7),
        "trail_mask02_texture": tex("OldTrailM02", 8),
        "trail_raodong_texture": tex("OldTrailRd", 9),
    }


class ParticleConfigWiringTest(unittest.TestCase):
    def test_b1_whitelist_keeps_seed_dissolve_and_nested_trail_fields(self):
        model = _particle_model()
        cleaned = _clean_particle_model(model)
        self.assertEqual(cleaned["randomSeed"], 0)
        self.assertIs(cleaned["autoRandomSeed"], False)
        self.assertEqual(cleaned["dissolve"], model["dissolve"])
        self.assertEqual(cleaned["dissolve"]["textureFileName"], "OldDissolve.png")
        self.assertEqual(cleaned["dissolveWrap"], "repeat")
        self.assertEqual(cleaned["trail"]["mask02FileName"], "OldTrailM02.png")
        self.assertEqual(
            cleaned["trail"]["raodong"]["textureFileName"], "OldTrailRd.png"
        )
        # Integration through _build_meshes keeps the same fields.
        meshes = _build_meshes({"particles": [{"model": model}]}, {})
        self.assertEqual(meshes[0]["dissolve"], model["dissolve"])
        self.assertIs(meshes[0]["autoRandomSeed"], False)
        self.assertEqual(meshes[0]["trail"]["mask02FileName"], "OldTrailM02.png")

    def test_b4_scene_model_texture_aliases_cover_nested_slots(self):
        model = _particle_model()
        meta = _particle_meta()
        aliases = {
            "OldMain": "NewMain",
            "OldMask": "NewMask",
            "OldMask02": "NewMask02",
            "OldRd": "NewRd",
            "OldDissolve": "NewDissolve",
            "OldTrail": "NewTrail",
            "OldTrailMask": "NewTrailMask",
            "OldTrailM02": "NewTrailM02",
            "OldTrailRd": "NewTrailRd",
        }
        _apply_particle_texture_aliases(model, meta, aliases)
        self.assertEqual(meta["main_texture"]["name"], "NewMain")
        self.assertEqual(meta["dissolve_texture"]["name"], "NewDissolve")
        self.assertEqual(meta["trail_raodong_texture"]["name"], "NewTrailRd")
        self.assertEqual(model["textureFileName"], "NewMain.png")
        self.assertEqual(model["maskFileName"], "NewMask.png")
        self.assertEqual(model["mask02FileName"], "NewMask02.png")
        self.assertEqual(model["raodong"]["textureFileName"], "NewRd.png")
        self.assertEqual(model["dissolve"]["textureFileName"], "NewDissolve.png")
        self.assertEqual(model["trail"]["textureFileName"], "NewTrail.png")
        self.assertEqual(model["trail"]["maskFileName"], "NewTrailMask.png")
        self.assertEqual(model["trail"]["mask02FileName"], "NewTrailM02.png")
        self.assertEqual(
            model["trail"]["raodong"]["textureFileName"], "NewTrailRd.png"
        )
        # Missing nested containers do not create bogus fields; meta name still aliases.
        m2 = {"textureFileName": "OldMain.png"}
        meta2 = {"main_texture": {"name": "OldMain"}, "dissolve_texture": {"name": "OldDissolve"}}
        _apply_particle_texture_aliases(m2, meta2, aliases)
        self.assertEqual(meta2["dissolve_texture"]["name"], "NewDissolve")
        self.assertNotIn("dissolve", m2)

        existing = _collect_existing_particle_textures([{"meta": meta}])
        for expected in (
            "newmain",
            "newmask",
            "newmask02",
            "newrd",
            "newdissolve",
            "newtrail",
            "newtrailmask",
            "newtrailm02",
            "newtrailrd",
        ):
            self.assertIn(expected, existing)

    def test_b2_export_exports_all_slots_and_matches_aliased_config(self):
        model = _particle_model()
        meta = _particle_meta()
        aliases = {
            "OldMain": "NewMain",
            "OldMask": "NewMask",
            "OldMask02": "NewMask02",
            "OldRd": "NewRd",
            "OldDissolve": "NewDissolve",
            "OldTrail": "NewTrail",
            "OldTrailMask": "NewTrailMask",
            "OldTrailM02": "NewTrailM02",
            "OldTrailRd": "NewTrailRd",
        }
        _apply_particle_texture_aliases(model, meta, aliases)
        expected = [
            "NewMain.png",
            "NewMask.png",
            "NewMask02.png",
            "NewRd.png",
            "NewDissolve.png",
            "NewTrail.png",
            "NewTrailMask.png",
            "NewTrailM02.png",
            "NewTrailRd.png",
        ]
        meshes = _build_meshes({"particles": [{"model": model}]}, {})
        m = meshes[0]
        config_names = [
            m["textureFileName"],
            m["maskFileName"],
            m["mask02FileName"],
            m["raodong"]["textureFileName"],
            m["dissolve"]["textureFileName"],
            m["trail"]["textureFileName"],
            m["trail"]["maskFileName"],
            m["trail"]["mask02FileName"],
            m["trail"]["raodong"]["textureFileName"],
        ]
        self.assertEqual(config_names, expected)

        with tempfile.TemporaryDirectory() as td:
            out = Path(td)
            with mock.patch.object(
                we_projector, "_copy_ui_theme_assets", return_value=[]
            ):
                result = export_scene_assets(
                    {"particles": [{"meta": meta}]},
                    out,
                    cfg={"subtitle": {}},
                    store=_Store(),
                    resolve_audio=False,
                )
            self.assertEqual(result["warnings"], [])
            for name in expected:
                self.assertTrue((out / name).is_file(), name)
                self.assertIn(name, result["exported"]["particle_textures"])
            self.assertEqual(
                set(result["exported"]["particle_textures"]), set(expected)
            )

    def test_b2_export_keeps_existing_trail_and_mask_chain(self):
        meta = _particle_meta()
        # only main + trail slots, no dissolve/mask02/raodong
        subset = {
            "main_texture": dict(meta["main_texture"], name="Main"),
            "trail_texture": dict(meta["trail_texture"], name="Trail"),
            "trail_mask_texture": dict(meta["trail_mask_texture"], name="TrailMask"),
        }
        with tempfile.TemporaryDirectory() as td:
            out = Path(td)
            with mock.patch.object(
                we_projector, "_copy_ui_theme_assets", return_value=[]
            ):
                result = export_scene_assets(
                    {"particles": [{"meta": subset}]},
                    out,
                    cfg={"subtitle": {}},
                    store=_Store(),
                    resolve_audio=False,
                )
            self.assertEqual(
                set(result["exported"]["particle_textures"]),
                {"Main.png", "Trail.png", "TrailMask.png"},
            )

    def test_b4_validators_require_new_nested_particle_textures(self):
        names = [
            "main.png",
            "mask.png",
            "mask02.png",
            "raodong.png",
            "dissolve.png",
            "trail.png",
            "trail_mask.png",
            "trail_mask02.png",
            "trail_raodong.png",
        ]
        model = {
            "type": "particle",
            "name": "p",
            "textureFileName": "main.png",
            "maskFileName": "mask.png",
            "mask02FileName": "mask02.png",
            "raodong": {"textureFileName": "raodong.png"},
            "dissolve": {"textureFileName": "dissolve.png"},
            "trail": {
                "enabled": True,
                "textureFileName": "trail.png",
                "maskFileName": "trail_mask.png",
                "mask02FileName": "trail_mask02.png",
                "raodong": {"textureFileName": "trail_raodong.png"},
            },
        }
        self.assertEqual(set(_particle_texture_files(model)), set(names))

        with tempfile.TemporaryDirectory() as td:
            proj = Path(td) / "p"
            assets = proj / "assets"
            assets.mkdir(parents=True)
            cfg = {
                "width": 10,
                "height": 10,
                "touch": {"enabled": False, "zones": []},
                "meshes": [model],
            }
            (assets / "config.json").write_text(json.dumps(cfg), encoding="utf-8")
            (assets / "events.jsonc").write_text(
                '{"schema": 1, "events": []}', encoding="utf-8"
            )
            rep = validate_project(proj)
            self.assertEqual(
                set(rep["checks"]["mesh_files"]["missing"]), set(names)
            )
            for name in names:
                Image.new("RGBA", (2, 2), (255, 255, 255, 255)).save(
                    assets / name
                )
            rep2 = validate_project(proj)
            self.assertEqual(rep2["checks"]["mesh_files"]["missing"], [])


if __name__ == "__main__":
    unittest.main()
