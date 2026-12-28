"""Offline tests: atlas page ``size:`` vs PNG dimensions (extraction + validation).

Unity's NPOT import (ToNearest) resizes a Spine atlas PNG to POT dimensions
while the ``.atlas`` text keeps the authored ``size:`` and region coordinates.
The game runtime normalizes UVs by the atlas page size; our web runtime
(``TextureAtlas.ts``) normalizes by the real PNG dimensions, so extraction must
scale the PNG back to the declared page size, and ``validate`` must reject a
mismatch (an engine-unrecoverable structural error).
"""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import numpy as np
from PIL import Image

from tools.asset_pipeline.decode.spine_unit import (
    extract_spine_unit,
    fit_image_to_atlas_page,
    parse_atlas_pages,
)
from tools.asset_pipeline.validate.skeleton import validate_project

PAGE_TMPL = (
    "{name}\n"
    "size: {w},{h}\n"
    "format: RGBA8888\n"
    "filter: Linear,Linear\n"
    "repeat: none\n"
    "r\n"
    "  rotate: false\n"
    "  xy: 0, 0\n"
    "  size: 2, 2\n"
    "  orig: 2, 2\n"
    "  offset: 0, 0\n"
    "  index: -1\n"
)


class _FakeObj:
    def __init__(self, *, script: Any = None, image: Image.Image | None = None):
        self._script = script
        self._image = image

    def read(self) -> SimpleNamespace:
        return SimpleNamespace(m_Script=self._script, image=self._image)


class _FakeEnv:
    def __init__(self, objects: dict[int, _FakeObj]):
        self.objects = objects

    def obj(self, pid: int):
        return self.objects.get(int(pid))


class _FakeStore:
    def __init__(self, env: _FakeEnv):
        self.env = env

    def get(self, _rel):
        return self.env


def _solid_image(size: tuple[int, int], color=(255, 0, 0, 255)) -> Image.Image:
    return Image.new("RGBA", size, color)


class FitImageToAtlasPageTest(unittest.TestCase):
    def test_resizes_mismatched_png_to_declared_page_size(self):
        page = {"name": "Tex.png", "width": 4, "height": 2, "regions": []}
        src = _solid_image((8, 8), (255, 0, 0, 255))
        out, info = fit_image_to_atlas_page(src, page)
        self.assertEqual(out.size, (4, 2))
        self.assertEqual(info, {"from": [8, 8], "to": [4, 2]})

    def test_matching_png_is_untouched(self):
        page = {"name": "Tex.png", "width": 8, "height": 8, "regions": []}
        src = _solid_image((8, 8), (10, 20, 30, 255))
        out, info = fit_image_to_atlas_page(src, page)
        self.assertIs(out, src)
        self.assertIsNone(info)

    def test_missing_or_zero_page_size_is_noop(self):
        src = _solid_image((8, 8))
        for page in (None, {}, {"width": 0, "height": 0}, {"width": "x", "height": 2}):
            out, info = fit_image_to_atlas_page(src, page)
            self.assertIs(out, src)
            self.assertIsNone(info)


class ExtractAtlasResizeTest(unittest.TestCase):
    def _info(self, textures: list[tuple[str, int]]) -> dict[str, Any]:
        return {
            "skeleton": {"name": "Test.skel", "bundle": "b.ab", "pid": 1, "container_path": "x"},
            "atlas": {"name": "Test.atlas", "bundle": "b.ab", "pid": 2, "container_path": "x"},
            "textures": [
                {"name": name, "bundle": "b.ab", "pid": pid, "container_path": "x"}
                for name, pid in textures
            ],
        }

    def _extract(
        self,
        out_dir: Path,
        atlas_text: str,
        textures: dict[int, Image.Image],
        infos,
        warnings: list[str] | None = None,
    ):
        objects = {
            1: _FakeObj(script=b"\x05idle"),
            2: _FakeObj(script=atlas_text),
            **{pid: _FakeObj(image=img) for pid, img in textures.items()},
        }
        store = _FakeStore(_FakeEnv(objects))
        return extract_spine_unit(
            store,
            self._info(infos),
            out_dir,
            pma_unpremultiply=True,
            alpha_bleed_px=0,
            etc2_clean=False,
            warnings=warnings,
        )

    def test_resizes_pot_png_back_to_atlas_page_and_reports_it(self):
        atlas = PAGE_TMPL.format(name="Tex.png", w=4, h=2)
        # 8x8 POT-decoded texture: left half red, right half blue
        src = np.zeros((8, 8, 4), dtype=np.uint8)
        src[:, :4] = (255, 0, 0, 255)
        src[:, 4:] = (0, 0, 255, 255)
        with tempfile.TemporaryDirectory() as td:
            out = Path(td)
            result = self._extract(out, atlas, {3: Image.fromarray(src, "RGBA")}, [("Tex", 3)])
            self.assertEqual(result["textures"], ["Tex.png"])
            self.assertEqual(
                result["atlas_resizes"], [{"file": "Tex.png", "from": [8, 8], "to": [4, 2]}]
            )
            saved = Image.open(out / "Tex.png").convert("RGBA")
            self.assertEqual(saved.size, (4, 2))
            arr = np.asarray(saved)
            # left half still red, right half still blue under normalized mapping
            self.assertGreater(int(arr[0, 0, 0]), 200)
            self.assertLess(int(arr[0, 0, 2]), 30)
            self.assertLess(int(arr[0, 3, 0]), 30)
            self.assertGreater(int(arr[0, 3, 2]), 200)
            # atlas text is kept verbatim (CRLF) and declares the output size
            pages = parse_atlas_pages((out / "Test.atlas").read_text(encoding="utf-8"))
            self.assertEqual((pages[0]["width"], pages[0]["height"]), (4, 2))

    def test_matching_png_is_not_resized_or_reported(self):
        atlas = PAGE_TMPL.format(name="Tex.png", w=8, h=8)
        src = _solid_image((8, 8), (100, 50, 25, 255))
        with tempfile.TemporaryDirectory() as td:
            out = Path(td)
            result = self._extract(out, atlas, {3: src}, [("Tex", 3)])
            self.assertEqual(result["atlas_resizes"], [])
            saved = Image.open(out / "Tex.png").convert("RGBA")
            self.assertEqual(saved.size, (8, 8))
            self.assertEqual(saved.getpixel((0, 0)), (100, 50, 25, 255))

    def test_resize_runs_in_premultiplied_space_before_unpremultiply(self):
        atlas = PAGE_TMPL.format(name="Tex.png", w=4, h=2)
        # PMA color (100,50,25,A=128) = straight (199,99,49)
        src = _solid_image((8, 8), (100, 50, 25, 128))
        with tempfile.TemporaryDirectory() as td:
            out = Path(td)
            self._extract(out, atlas, {3: src}, [("Tex", 3)])
            px = Image.open(out / "Tex.png").convert("RGBA").getpixel((1, 0))
            self.assertTrue(abs(px[0] - 199) <= 2, px)
            self.assertTrue(abs(px[1] - 99) <= 2, px)
            self.assertTrue(abs(px[2] - 49) <= 2, px)
            self.assertTrue(abs(px[3] - 128) <= 2, px)

    def test_multipage_atlas_resizes_each_page_independently(self):
        atlas = PAGE_TMPL.format(name="PageA.png", w=8, h=8) + "\n" + PAGE_TMPL.format(
            name="PageB.png", w=4, h=4
        )
        src_a = _solid_image((4, 4), (255, 0, 0, 255))
        src_b = _solid_image((4, 4), (0, 255, 0, 255))
        with tempfile.TemporaryDirectory() as td:
            out = Path(td)
            result = self._extract(
                out,
                atlas,
                {3: src_a, 4: src_b},
                [("PageA", 3), ("PageB", 4)],
            )
            self.assertEqual(
                result["atlas_resizes"], [{"file": "PageA.png", "from": [4, 4], "to": [8, 8]}]
            )
            with Image.open(out / "PageA.png") as im_a, Image.open(out / "PageB.png") as im_b:
                self.assertEqual(im_a.size, (8, 8))
                self.assertEqual(im_b.size, (4, 4))
                self.assertEqual(im_b.convert("RGBA").getpixel((0, 0)), (0, 255, 0, 255))

    def test_multipage_unmatched_texture_warns_and_is_left_untouched(self):
        atlas = PAGE_TMPL.format(name="PageA.png", w=8, h=8) + "\n" + PAGE_TMPL.format(
            name="PageB.png", w=4, h=4
        )
        src = _solid_image((2, 2), (1, 2, 3, 255))
        warnings: list[str] = []
        with tempfile.TemporaryDirectory() as td:
            out = Path(td)
            result = self._extract(
                out, atlas, {3: src}, [("Unmatched", 3)], warnings=warnings
            )
            self.assertEqual(result["atlas_resizes"], [])
            self.assertEqual(len(warnings), 1)
            self.assertIn("Test.atlas", warnings[0])
            self.assertIn("Unmatched.png", warnings[0])
            self.assertIn("2-page atlas", warnings[0])
            with Image.open(out / "Unmatched.png") as im:
                self.assertEqual(im.size, (2, 2))


class ValidateAtlasPageSizeTest(unittest.TestCase):
    def _project(self, root: Path, atlas_text: str, pngs: dict[str, tuple[int, int]]) -> Path:
        assets = root / "assets"
        assets.mkdir(parents=True)
        cfg = {
            "width": 1700,
            "height": 750,
            "fov": 59.255924,
            "fitAspect": "width",
            "meshes": [
                {
                    "type": "spine",
                    "skeletonFileName": "Test.skel",
                    "atlasFileName": "Test.atlas",
                    "animationName": "idle",
                    "isCharacter": True,
                }
            ],
        }
        (assets / "config.json").write_text(json.dumps(cfg), encoding="utf-8")
        (assets / "events.jsonc").write_text(
            json.dumps({"schema": 1, "events": [{"id": "custom:a", "on": ["touch"], "text": "hi"}]}),
            encoding="utf-8",
        )
        (assets / "Test.skel").write_bytes(b"\x05idle")
        (assets / "Test.atlas").write_text(atlas_text, encoding="utf-8")
        for name, size in pngs.items():
            Image.new("RGBA", size, (255, 255, 255, 255)).save(assets / name)
        return root

    def test_matching_sizes_pass(self):
        atlas = PAGE_TMPL.format(name="Test.png", w=16, h=8)
        with tempfile.TemporaryDirectory() as td:
            proj = self._project(Path(td) / "p", atlas, {"Test.png": (16, 8)})
            rep = validate_project(proj)
            self.assertTrue(rep["ok"], rep["errors"])
            pages = rep["checks"]["atlasPages"]["pages"]
            self.assertEqual(pages[0]["ok"], True)
            self.assertEqual(pages[0]["png"], [16, 8])

    def test_mismatched_size_is_structural_error(self):
        atlas = PAGE_TMPL.format(name="SoulDress_Test.png", w=1921, h=1413)
        with tempfile.TemporaryDirectory() as td:
            proj = self._project(Path(td) / "p", atlas, {"SoulDress_Test.png": (2048, 1024)})
            rep = validate_project(proj)
            self.assertFalse(rep["ok"])
            self.assertIn(
                "atlas page size 1921x1413 != png 2048x1024 (SoulDress_Test.png)",
                rep["errors"],
            )
            self.assertEqual(
                rep["checks"]["atlasPages"]["mismatches"],
                ["atlas page size 1921x1413 != png 2048x1024 (SoulDress_Test.png)"],
            )

    def test_multipage_atlas_checks_every_page(self):
        atlas = PAGE_TMPL.format(name="PageA.png", w=8, h=8) + "\n" + PAGE_TMPL.format(
            name="PageB.png", w=540, h=230
        )
        with tempfile.TemporaryDirectory() as td:
            proj = self._project(
                Path(td) / "p", atlas, {"PageA.png": (8, 8), "PageB.png": (512, 256)}
            )
            rep = validate_project(proj)
            self.assertFalse(rep["ok"])
            self.assertEqual(
                rep["errors"],
                ["atlas page size 540x230 != png 512x256 (PageB.png)"],
            )
            ok_flags = [p["ok"] for p in rep["checks"]["atlasPages"]["pages"]]
            self.assertEqual(ok_flags, [True, False])

    def test_missing_page_png_is_structural_error(self):
        atlas = PAGE_TMPL.format(name="Test.png", w=16, h=8)
        with tempfile.TemporaryDirectory() as td:
            proj = self._project(Path(td) / "p", atlas, {})
            rep = validate_project(proj)
            self.assertFalse(rep["ok"])
            msg = "missing atlas page PNG: Test.png (atlas Test.atlas)"
            self.assertIn(msg, rep["errors"])
            page = rep["checks"]["atlasPages"]["pages"][0]
            self.assertEqual(page["ok"], False)
            self.assertTrue(page["missing"])
            self.assertIsNone(page["png"])

    def test_corrupt_page_png_is_structural_error(self):
        atlas = PAGE_TMPL.format(name="Test.png", w=16, h=8)
        with tempfile.TemporaryDirectory() as td:
            proj = self._project(Path(td) / "p", atlas, {"Test.png": (16, 8)})
            (proj / "assets" / "Test.png").write_bytes(b"\x89PNG\r\n\x1a\nnot a png")
            rep = validate_project(proj)
            self.assertFalse(rep["ok"])
            errs = [e for e in rep["errors"] if e.startswith("atlas page PNG unreadable:")]
            self.assertEqual(len(errs), 1)
            self.assertIn("Test.png", errs[0])
            self.assertIn("Test.atlas", errs[0])
            page = rep["checks"]["atlasPages"]["pages"][0]
            self.assertEqual(page["ok"], False)
            self.assertIn("error", page)

    def test_legacy_page_without_size_line_is_skipped(self):
        atlas = "Test.png\n" + "r\n  rotate: false\n  xy: 0, 0\n  size: 2, 2\n"
        with tempfile.TemporaryDirectory() as td:
            proj = self._project(Path(td) / "p", atlas, {"Test.png": (16, 8)})
            rep = validate_project(proj)
            self.assertTrue(rep["ok"], rep["errors"])
            self.assertEqual(rep["checks"]["atlasPages"]["pages"], [])


if __name__ == "__main__":
    unittest.main()
