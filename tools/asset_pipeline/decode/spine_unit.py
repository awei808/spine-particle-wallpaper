"""Spine 3.8 skeleton / atlas / texture extraction (raw .skel, no JSON conversion)."""

from __future__ import annotations

import math
import struct
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

from ..errors import PipelineError
from spine_particle_decoder.asset_refs import read_typetree, resolve_pptr
from spine_particle_decoder.bundle_store import BundleStore
from .etc2_clean import clean_etc2_spine_pma_v3, detect_pma_etc2_atlas

# Bilinear filtering only reads a 2x2 texel footprint (atlas filter is Linear,
# no mipmaps), so 2 px of RGB bleed is enough to keep edge samples off the
# transparent-black texels created by the PMA -> straight-alpha conversion.
ATLAS_ALPHA_BLEED_RADIUS = 2


def parse_atlas_pages(atlas_text: str) -> list[dict[str, Any]]:
    """Parse Spine 3.8 atlas text into pages with their region rectangles.

    Rectangles follow Spine's runtime interpretation: only ``rotate: true`` /
    ``rotate: 90`` swaps width/height; ``180`` and ``270`` keep the stored
    ``size`` as the on-page bounding box (matching ``TextureAtlas.ts``).
    """
    pages: list[dict[str, Any]] = []
    page: dict[str, Any] | None = None
    region: dict[str, Any] | None = None
    for raw_line in atlas_text.lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        line = raw_line.strip()
        if not line:
            page = None
            region = None
            continue
        if page is None:
            page = {"name": line, "width": 0, "height": 0, "regions": []}
            pages.append(page)
            region = None
            continue
        if ":" in line:
            key, value = line.split(":", 1)
            key = key.strip().lower()
            value = value.strip()
            if region is not None and raw_line[:1].isspace():
                region[key] = value
            elif region is None:
                page[key] = value
            else:
                region[key] = value
            continue
        region = {"name": line}
        page["regions"].append(region)

    out: list[dict[str, Any]] = []
    for p in pages:
        try:
            pw, ph = (int(v.strip()) for v in str(p.get("size", "")).split(",", 1))
        except ValueError:
            pw, ph = 0, 0
        rects: list[tuple[int, int, int, int]] = []
        for r in p.get("regions", []):
            try:
                x, y = (int(v.strip()) for v in str(r.get("xy", "")).split(",", 1))
                w, h = (int(v.strip()) for v in str(r.get("size", "")).split(",", 1))
            except ValueError:
                continue
            rotate = str(r.get("rotate", "false")).strip().lower()
            if rotate in ("true", "90"):
                w, h = h, w
            rects.append((x, y, w, h))
        out.append({"name": str(p.get("name") or ""), "width": pw, "height": ph, "regions": rects})
    return out


def _atlas_page_for_texture(
    pages: list[dict[str, Any]], filename: str
) -> dict[str, Any] | None:
    key = Path(filename).name.lower()
    stem = Path(filename).stem.lower()
    for page in pages:
        pname = Path(str(page.get("name") or "")).name.lower()
        if pname == key or Path(pname).stem == stem:
            return page
    if len(pages) == 1:
        return pages[0]
    return None


def _atlas_regions_for_texture(
    pages: list[dict[str, Any]], filename: str
) -> list[tuple[int, int, int, int]] | None:
    page = _atlas_page_for_texture(pages, filename)
    if page is None:
        return None
    return page.get("regions") or []


def fit_image_to_atlas_page(
    img: Image.Image, page: dict[str, Any] | None
) -> tuple[Image.Image, dict[str, Any] | None]:
    """Resize a decoded texture to the atlas page's declared ``size:``.

    Unity imports non-power-of-two textures with ``ToNearest`` scaling: the
    atlas PNG is resampled to the nearest POT dimensions (e.g. 1921x1413 ->
    2048x1024), while the ``.atlas`` text keeps the authored ``size: 1921,1413``
    and region coordinates.  The game's Spine runtime normalizes UVs by the
    page size from the atlas text, so the game renders correctly; our runtime
    (``TextureAtlas.ts``) instead overwrites the page size with the real PNG
    dimensions and normalizes UVs by those, so an extracted POT PNG samples the
    wrong regions (torn/duplicated texture fragments).  Scaling the PNG back to
    the declared page size restores the atlas text's coordinate system; the
    resize runs on the PMA buffer (linear premultiplied space) before
    unpremultiplication.

    Returns ``(img, info)`` where ``info`` is ``None`` when no resize was
    needed.  Multi-page atlases are matched by page name; an unmatched page in
    a multi-page atlas is left untouched.
    """
    if not page:
        return img, None
    try:
        pw = int(page.get("width") or 0)
        ph = int(page.get("height") or 0)
    except (TypeError, ValueError):
        return img, None
    if pw <= 0 or ph <= 0 or img.size == (pw, ph):
        return img, None
    old_w, old_h = img.size
    resample = getattr(Image, "Resampling", Image).LANCZOS
    out = img.resize((pw, ph), resample)
    return out, {"from": [old_w, old_h], "to": [pw, ph]}


def bleed_rgb_into_transparent(
    rgba: np.ndarray,
    regions: list[tuple[int, int, int, int]],
    radius: int = ATLAS_ALPHA_BLEED_RADIUS,
) -> int:
    """Fill RGB of ``alpha == 0`` pixels from visible neighbors, per region.

    Alpha is never modified and pixels that were already visible keep their
    exact RGB.  Color propagation is weighted by the source alpha so the
    near-zero-alpha black texels left by un-premultiplying (A=1 rounds to
    RGB=0) do not bleed into the transparent fringe.  Returns the number of
    transparent pixels filled.  Deterministic (fixed scan/mask order).
    """
    if rgba.ndim != 3 or rgba.shape[2] != 4:
        raise ValueError("expected an HxWx4 RGBA array")
    if radius <= 0:
        return 0
    height, width = rgba.shape[:2]
    changed = 0
    for rx, ry, rw, rh in regions:
        x0 = max(0, int(rx))
        y0 = max(0, int(ry))
        x1 = min(width, int(rx) + int(rw))
        y1 = min(height, int(ry) + int(rh))
        if x1 <= x0 or y1 <= y0:
            continue
        sub = rgba[y0:y1, x0:x1]
        alpha = sub[:, :, 3].astype(np.float32)
        visible = alpha > 0
        if not visible.any() or visible.all():
            continue
        work = sub[:, :, :3].astype(np.float32)
        weights = np.where(visible, alpha, 0.0).astype(np.float32)
        filled = visible.copy()
        sub_h, sub_w = alpha.shape
        for _ in range(radius):
            pad_rgb = np.pad(work, ((1, 1), (1, 1), (0, 0)), mode="constant")
            pad_filled = np.pad(filled, ((1, 1), (1, 1)), mode="constant")
            pad_weights = np.pad(weights, ((1, 1), (1, 1)), mode="constant")
            acc = np.zeros_like(work)
            acc_w = np.zeros((sub_h, sub_w), dtype=np.float32)
            max_w = np.zeros((sub_h, sub_w), dtype=np.float32)
            for dy in range(3):
                for dx in range(3):
                    if dx == 1 and dy == 1:
                        continue
                    mask = pad_filled[dy : dy + sub_h, dx : dx + sub_w]
                    ww = pad_weights[dy : dy + sub_h, dx : dx + sub_w] * mask
                    acc += pad_rgb[dy : dy + sub_h, dx : dx + sub_w] * ww[:, :, None]
                    acc_w += ww
                    np.maximum(max_w, ww, out=max_w)
            new = (~filled) & (acc_w > 0)
            if not new.any():
                break
            work[new] = acc[new] / acc_w[new][:, None]
            weights[new] = max_w[new]
            filled |= new
        targets = (sub[:, :, 3] == 0) & filled
        if targets.any():
            rgb_view = sub[:, :, :3]
            rgb_view[targets] = np.clip(np.rint(work[targets]), 0, 255).astype(rgba.dtype)
            changed += int(targets.sum())
    return changed


def _varint(value: int) -> bytes:
    out = bytearray()
    while True:
        b = value & 0x7F
        value >>= 7
        if value:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def animation_exists(skel_raw: bytes, name: str) -> bool:
    """Heuristic Spine 3.8 binary animation-name check.

    Animation names are stored as length-prefixed UTF-8 strings.  We search for
    the exact length-prefixed encoding anywhere in the skeleton payload.

    Only the length-prefixed form counts.  The bare-substring fallback that used
    to run afterwards turned ``"idle"`` into a hit on a skeleton that only has
    ``idle_marry`` (and ``"touch1"`` into a hit on ``touch10``): an animation the
    skeleton does not have then reached ``config.json``, and the runtime's
    ``addAnimation`` throws on unknown names.  Every animation the skeleton
    really has is in its string table with exactly this encoding, so the strict
    form has no false negatives (checked against all generated projects).
    """
    if not name:
        return False
    raw = name.encode("utf-8")
    return (_varint(len(raw) + 1) + raw) in skel_raw


def pick_animation(skel_raw: bytes, preferred: str | None) -> str | None:
    """First animation that exists in the skeleton, ``preferred`` first.

    Falls back through the names the game's spines use for their loop animation
    (``idle`` for characters, ``animation`` for accessory skeletons such as
    ``*_BJ_01``); ``None`` when nothing is found, so the caller can report it
    instead of writing a name the runtime would reject.
    """
    for cand in [preferred, "idle", "animation"]:
        if cand and animation_exists(skel_raw, cand):
            return cand
    return None


def animation_names_with_suffix(skel_raw: bytes, suffix: str) -> set[str]:
    """Find animation names ending with ``suffix`` using length-prefixed scans."""
    if not suffix:
        return set()
    import re

    suf = re.escape(suffix.encode("utf-8"))
    cands = {
        m.group(0).decode("ascii", "ignore")
        for m in re.finditer(rb"[A-Za-z0-9_]{1,40}" + suf, skel_raw)
    }
    return {c for c in cands if animation_exists(skel_raw, c)}


def _container_path_for_pid(env: Any, pid: int) -> str | None:
    for p, cpid in env.container.items():
        if int(cpid) == int(pid):
            return p
    return None


def _json_safe_scalar(value: Any) -> Any:
    """JSON-safe representation of a raw typetree scalar (for provenance)."""
    if value is None or isinstance(value, (str, bool)):
        return value
    if isinstance(value, (int, float)):
        try:
            out = float(value)
        except (TypeError, ValueError):
            return str(value)
        return out if math.isfinite(out) else str(value)
    return str(value)


def _pair_name(value: Any) -> str | None:
    if isinstance(value, str):
        return value
    if isinstance(value, dict):
        for key in ("m_Name", "name"):
            if isinstance(value.get(key), str):
                return value[key]
    if value is None:
        return None
    return str(value)


def _pair_duration(value: Any) -> float | str | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        out = float(value)
        return out if math.isfinite(out) else str(out)
    if isinstance(value, str):
        try:
            out = float(value)
        except ValueError:
            return value
        return out if math.isfinite(out) else value
    return str(value)


def parse_sda_mix(tt: dict[str, Any]) -> dict[str, Any]:
    """Extract Unity ``SkeletonDataAsset`` mix metadata from its typetree.

    The game stores the default animation mix in the SDA MonoBehaviour
    (``defaultMix = 0.2``; Spine 3.8's ``SkeletonData``/.skel does not carry
    it, so the runtime cannot recover it from the skeleton).  Per-pair
    overrides live in the parallel ``fromAnimation / toAnimation / duration``
    arrays; the game ships them empty, so they are recorded as metadata only
    when non-empty.

    ``default_mix`` keeps the raw finite numeric value (``0.20000000298023224``
    for the game's float32 0.2).  Validity (finite and ``>= 0``) is reported
    separately in ``default_mix_valid`` / ``default_mix_status`` so callers can
    record provenance for invalid values too.
    """
    raw = tt.get("defaultMix")
    value: float | None = None
    if isinstance(raw, (int, float)) and not isinstance(raw, bool):
        f = float(raw)
        if math.isfinite(f):
            value = f
    if value is None:
        status = "missing" if raw is None else (
            "not_finite" if isinstance(raw, (int, float)) and not isinstance(raw, bool) else "not_a_number"
        )
        valid = False
    elif value < 0.0:
        status = "negative"
        valid = False
    else:
        status = "ok"
        valid = True
    out: dict[str, Any] = {
        "default_mix": value,
        "default_mix_valid": valid,
        "default_mix_status": status,
    }
    if value is None and raw is not None:
        out["default_mix_raw"] = _json_safe_scalar(raw)
    from_anims = tt.get("fromAnimation")
    to_anims = tt.get("toAnimation")
    durations = tt.get("duration")
    from_list = from_anims if isinstance(from_anims, list) else []
    to_list = to_anims if isinstance(to_anims, list) else []
    dur_list = durations if isinstance(durations, list) else []
    if from_list or to_list or dur_list:
        n = max(len(from_list), len(to_list), len(dur_list))
        pairs: list[dict[str, Any]] = []
        for i in range(n):
            pairs.append(
                {
                    "fromAnimation": _pair_name(from_list[i]) if i < len(from_list) else None,
                    "toAnimation": _pair_name(to_list[i]) if i < len(to_list) else None,
                    "duration": _pair_duration(dur_list[i]) if i < len(dur_list) else None,
                }
            )
        out["mix_pairs"] = pairs
    return out


def describe_sda(
    store: BundleStore,
    bundle_rel: str,
    sda_pid: int,
    candidates: list[str],
) -> dict[str, Any]:
    """Resolve a SkeletonDataAsset into skel/atlas/texture descriptors."""
    be = store.get(bundle_rel)
    sda_obj = be.obj(sda_pid)
    if sda_obj is None:
        raise PipelineError(f"SkeletonDataAsset {sda_pid} not found in {bundle_rel}")
    tt = read_typetree(sda_obj)
    mix_info = parse_sda_mix(tt)
    sda_cpath = _container_path_for_pid(be, int(sda_pid))
    scale = float(tt.get("scale", 0.01) or 0.01)
    skel_ref = tt.get("skeletonJSON")
    skel_obj, skel_rel, skel_env = resolve_pptr(store, bundle_rel, be, skel_ref, candidates)
    if skel_obj is None or skel_env is None:
        raise PipelineError(
            f"skeletonJSON of SDA {tt.get('m_Name') or sda_pid} could not be resolved"
        )
    skel_tt = read_typetree(skel_obj)
    skel_name = str(skel_tt.get("m_Name") or skel_obj.peek_name() or "")
    skel_cpath = _container_path_for_pid(skel_env, int(skel_obj.path_id)) or ""
    unit_dir = skel_cpath.rsplit("/", 1)[0].lower() if "/" in skel_cpath else ""
    stem = Path(skel_cpath).name
    for suffix in (".skel.bytes", ".skel", ".json"):
        if stem.lower().endswith(suffix):
            stem = stem[: -len(suffix)]
            break
    stem_low = stem.lower()

    atlas = None
    textures = []
    for cpath, pid in sorted(skel_env.container.items()):
        if unit_dir and not cpath.lower().startswith(unit_dir + "/"):
            continue
        base = cpath.rsplit("/", 1)[-1]
        if base.lower().endswith(".atlas.txt"):
            if atlas is None or base.lower().startswith(stem_low):
                a_obj = skel_env.obj(pid)
                a_tt = read_typetree(a_obj) if a_obj is not None else {}
                a_name = str(a_tt.get("m_Name") or a_obj.peek_name() or (stem + ".atlas"))
                atlas = {
                    "name": a_name,
                    "bundle": skel_rel,
                    "pid": int(pid),
                    "container_path": cpath,
                }
        elif base.lower().endswith(".png") and base.lower().startswith(stem_low):
            t_obj = skel_env.obj(pid)
            t_tt = read_typetree(t_obj) if t_obj is not None else {}
            t_name = str(t_tt.get("m_Name") or t_obj.peek_name() or Path(base).stem)
            textures.append(
                {
                    "name": t_name,
                    "bundle": skel_rel,
                    "pid": int(pid),
                    "container_path": cpath,
                }
            )
    if atlas is None:
        # fall back to any atlas in the same bundle
        for cpath, pid in sorted(skel_env.container.items()):
            if cpath.lower().endswith(".atlas.txt"):
                a_obj = skel_env.obj(pid)
                a_tt = read_typetree(a_obj) if a_obj is not None else {}
                atlas = {
                    "name": str(a_tt.get("m_Name") or a_obj.peek_name() or (stem + ".atlas")),
                    "bundle": skel_rel,
                    "pid": int(pid),
                    "container_path": cpath,
                }
                break
    if not textures:
        for cpath, pid in sorted(skel_env.container.items()):
            if cpath.lower().endswith(".png") and (not unit_dir or cpath.lower().startswith(unit_dir + "/")):
                t_obj = skel_env.obj(pid)
                t_tt = read_typetree(t_obj) if t_obj is not None else {}
                textures.append(
                    {
                        "name": str(t_tt.get("m_Name") or t_obj.peek_name() or Path(cpath).stem),
                        "bundle": skel_rel,
                        "pid": int(pid),
                        "container_path": cpath,
                    }
                )
    if not skel_name:
        skel_name = stem + ".skel"
    if not atlas:
        raise PipelineError(f"atlas TextAsset not found for Spine unit {stem}")
    return {
        "sda": {
            "bundle": bundle_rel,
            "pid": int(sda_pid),
            "name": str(tt.get("m_Name") or ""),
            "container_path": sda_cpath,
        },
        "scale": scale,
        "skeleton": {
            "name": skel_name,
            "bundle": skel_rel,
            "pid": int(skel_obj.path_id),
            "container_path": skel_cpath,
        },
        "atlas": atlas,
        "textures": textures,
        **mix_info,
    }


def read_skel_bytes(store: BundleStore, info: dict[str, Any]) -> bytes:
    be = store.get(info["skeleton"]["bundle"])
    obj = be.obj(info["skeleton"]["pid"])
    if obj is None:
        raise PipelineError(f"skeleton TextAsset missing: {info['skeleton']}")
    try:
        data = obj.read().m_Script
    except Exception as exc:
        raise PipelineError(f"cannot read skeleton bytes: {exc}") from exc
    if isinstance(data, str):
        return data.encode("utf-8", "surrogateescape")
    return bytes(data)


def read_atlas_text(store: BundleStore, info: dict[str, Any]) -> str:
    be = store.get(info["atlas"]["bundle"])
    obj = be.obj(info["atlas"]["pid"])
    if obj is None:
        raise PipelineError(f"atlas TextAsset missing: {info['atlas']}")
    data = obj.read().m_Script
    if isinstance(data, bytes):
        return data.decode("utf-8", "surrogateescape")
    return str(data)


def extract_spine_unit(
    store: BundleStore,
    info: dict[str, Any],
    out_dir: Path,
    *,
    pma_unpremultiply: bool = True,
    alpha_bleed_px: int = ATLAS_ALPHA_BLEED_RADIUS,
    etc2_clean: bool = True,
    warnings: list[str] | None = None,
) -> dict[str, Any]:
    """Write .skel / .atlas / .png files into ``out_dir``.

    Order matters:

    1. raw source image is PMA and may carry ETC2_RGBA8 4x4 block artifacts;
       ``etc2_clean.py`` (V4.4) repairs them in PMA space first
       (ghost texels / RGB>A / transparent-edge mixed blocks / EAC halo tails);
    2. PMA -> straight alpha unpremultiply (runtime blends SrcAlpha/OneMinusSrcAlpha);
    3. RGB alpha bleed into fully transparent texels inside each atlas region
       (``bleed_rgb_into_transparent``) so bilinear filtering no longer mixes
       straight-alpha edge color with transparent black.

    Both asset-side steps are deliberate differences from the game's original
    PMA pipeline; see tools/asset_pipeline/README.md §“Spine 图集直通 alpha RGB
    外扩（与游戏实现的差异）” and docs/reports/ISSUE_Spine图集灰线_2026-12-19.md.
    """
    out_dir.mkdir(parents=True, exist_ok=True)
    skel_raw = read_skel_bytes(store, info)
    skel_name = info["skeleton"]["name"] or "skeleton.skel"
    if not skel_name.lower().endswith(".skel"):
        skel_name = Path(skel_name).stem + ".skel"
    (out_dir / skel_name).write_bytes(skel_raw)

    atlas_txt = read_atlas_text(store, info)
    atlas_pages = parse_atlas_pages(atlas_txt)
    atlas_name = info["atlas"]["name"] or (Path(skel_name).stem + ".atlas")
    if not atlas_name.lower().endswith(".atlas"):
        atlas_name = Path(atlas_name).stem + ".atlas"
    # Golden atlas files use CRLF line endings.
    atlas_txt = atlas_txt.replace("\r\n", "\n").replace("\n", "\r\n")
    (out_dir / atlas_name).write_text(atlas_txt, encoding="utf-8", newline="")

    texture_files: list[str] = []
    etc2_reports: list[dict[str, Any]] = []
    atlas_resizes: list[dict[str, Any]] = []
    for tex in info.get("textures", []):
        be = store.get(tex["bundle"])
        obj = be.obj(tex["pid"])
        if obj is None:
            continue
        img = obj.read().image
        if img is None:
            continue
        img = img.convert("RGBA")
        tname = tex["name"] or "texture"
        fname = tname if tname.lower().endswith(".png") else tname + ".png"
        page = _atlas_page_for_texture(atlas_pages, fname)
        if page is None and len(atlas_pages) > 1 and warnings is not None:
            warnings.append(
                f"atlas {atlas_name}: texture {fname} matches no page in a "
                f"{len(atlas_pages)}-page atlas; PNG size not reconciled with atlas page size"
            )
        if etc2_clean:
            src_arr = np.asarray(img, dtype=np.uint8)
            det = detect_pma_etc2_atlas(src_arr)
            if det.get("needs_clean"):
                cleaned, stats = clean_etc2_spine_pma_v3(src_arr)
                img = Image.fromarray(cleaned, "RGBA")
                etc2_reports.append({"file": fname, "detect": det, "stats": stats})
        img, resize_info = fit_image_to_atlas_page(img, page)
        if resize_info is not None:
            atlas_resizes.append({"file": fname, **resize_info})
        if pma_unpremultiply:
            arr = np.asarray(img, dtype=np.float32)
            rgb = arr[:, :, :3]
            alpha = arr[:, :, 3:4]
            safe = np.maximum(alpha, 1.0)
            un = np.clip(rgb * 255.0 / safe, 0.0, 255.0)
            arr2 = arr.copy()
            arr2[:, :, :3] = np.where(alpha > 0.0, un, rgb)
            arr_u8 = np.rint(arr2).astype(np.uint8)
            if alpha_bleed_px > 0:
                regions = _atlas_regions_for_texture(atlas_pages, fname)
                if regions is None:
                    regions = [(0, 0, arr_u8.shape[1], arr_u8.shape[0])]
                bleed_rgb_into_transparent(arr_u8, regions, alpha_bleed_px)
            img = Image.fromarray(arr_u8, "RGBA")
        img.save(out_dir / fname, "PNG")
        texture_files.append(fname)
    return {
        "skeleton": skel_name,
        "atlas": atlas_name,
        "textures": texture_files,
        "skel_bytes_len": len(skel_raw),
        "etc2_clean": etc2_reports,
        "atlas_resizes": atlas_resizes,
    }
