"""Regression tests for Spine timeScale projection and particle localScaleY passthrough."""

import unittest

from tools.asset_pipeline import PIPELINE_VERSION
from tools.asset_pipeline.adapters.we_projector import (
    PARTICLE_CONFIG_KEYS,
    _build_meshes,
    _clean_particle_model,
)


class TimeScaleAndLocalScaleYProjectionTest(unittest.TestCase):
    def test_particle_local_scale_y_survives_config_whitelist(self):
        self.assertIn("localScaleY", PARTICLE_CONFIG_KEYS)
        cleaned = _clean_particle_model({"type": "particle", "localScale": 62.89, "localScaleY": 15.21})
        self.assertEqual(cleaned["localScaleY"], 15.21)
        # Uniform scale without localScaleY stays absent (byte-identical legacy config)
        cleaned_uni = _clean_particle_model({"type": "particle", "localScale": 30.0})
        self.assertNotIn("localScaleY", cleaned_uni)

    def test_spine_time_scale_projected_only_when_non_default(self):
        scene = {
            "textures": [],
            "particles": [],
            "images": [],
            "spines": [
                {
                    "skeletonFileName": "bg03.skel",
                    "atlasFileName": "bg03.atlas",
                    "animationName": "idle",
                    "scale": 1.23,
                    "position": {"x": 0.0, "y": 0.0, "z": -900.0},
                    "is_main": False,
                    "time_scale": 0.005,
                },
                {
                    "skeletonFileName": "main.skel",
                    "atlasFileName": "main.atlas",
                    "animationName": "idle",
                    "scale": 2.0,
                    "position": {"x": 0.0, "y": 0.0, "z": -800.0},
                    "is_main": True,
                    "time_scale": 1.0,
                },
            ],
        }
        meshes = _build_meshes(scene, {})
        sp_meshes = [m for m in meshes if m["type"] == "spine"]
        self.assertEqual(len(sp_meshes), 2)
        self.assertEqual(sp_meshes[0]["timeScale"], 0.005)
        self.assertNotIn("timeScale", sp_meshes[1])

    def test_pipeline_version_bumped_to_invalidate_stale_extracted_scene(self):
        # p1.5 adds time_scale (SkeletonGraphic) and localScaleY (non-uniform sizeY);
        # stale work/extracted/<slug> scene.json from p1.4 must be re-unpacked by batch.
        self.assertNotEqual(PIPELINE_VERSION, "p1.4")


if __name__ == "__main__":
    unittest.main()
