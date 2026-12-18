"""Spine 3.8 skeleton / atlas / texture extraction (raw .skel, no JSON conversion)."""

from __future__ import annotations

import struct
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

from ..errors import PipelineError
from .asset_refs import read_typetree, resolve_pptr
from .bundle_store import BundleStore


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
    """
    if not name:
        return False
    raw = name.encode("utf-8")
    pat = _varint(len(raw) + 1) + raw
    if pat in skel_raw:
        return True
    return raw in skel_raw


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
        "sda": {"bundle": bundle_rel, "pid": int(sda_pid), "name": str(tt.get("m_Name") or "")},
        "scale": scale,
        "skeleton": {
            "name": skel_name,
            "bundle": skel_rel,
            "pid": int(skel_obj.path_id),
            "container_path": skel_cpath,
        },
        "atlas": atlas,
        "textures": textures,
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
) -> dict[str, Any]:
    """Write .skel / .atlas / .png files into ``out_dir``."""
    out_dir.mkdir(parents=True, exist_ok=True)
    skel_raw = read_skel_bytes(store, info)
    skel_name = info["skeleton"]["name"] or "skeleton.skel"
    if not skel_name.lower().endswith(".skel"):
        skel_name = Path(skel_name).stem + ".skel"
    (out_dir / skel_name).write_bytes(skel_raw)

    atlas_txt = read_atlas_text(store, info)
    atlas_name = info["atlas"]["name"] or (Path(skel_name).stem + ".atlas")
    if not atlas_name.lower().endswith(".atlas"):
        atlas_name = Path(atlas_name).stem + ".atlas"
    # Golden atlas files use CRLF line endings.
    atlas_txt = atlas_txt.replace("\r\n", "\n").replace("\n", "\r\n")
    (out_dir / atlas_name).write_text(atlas_txt, encoding="utf-8", newline="")

    texture_files: list[str] = []
    for tex in info.get("textures", []):
        be = store.get(tex["bundle"])
        obj = be.obj(tex["pid"])
        if obj is None:
            continue
        img = obj.read().image
        if img is None:
            continue
        img = img.convert("RGBA")
        if pma_unpremultiply:
            arr = np.asarray(img, dtype=np.float32)
            rgb = arr[:, :, :3]
            alpha = arr[:, :, 3:4]
            safe = np.maximum(alpha, 1.0)
            un = np.clip(rgb * 255.0 / safe, 0.0, 255.0)
            arr2 = arr.copy()
            arr2[:, :, :3] = np.where(alpha > 0.0, un, rgb)
            img = Image.fromarray(np.rint(arr2).astype(np.uint8), "RGBA")
        tname = tex["name"] or "texture"
        fname = tname if tname.lower().endswith(".png") else tname + ".png"
        img.save(out_dir / fname, "PNG")
        texture_files.append(fname)
    return {
        "skeleton": skel_name,
        "atlas": atlas_name,
        "textures": texture_files,
        "skel_bytes_len": len(skel_raw),
    }
