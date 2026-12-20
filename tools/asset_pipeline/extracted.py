"""Persistent extracted-source cache (``work/extracted/<slug>/``).

The asset pipeline splits into two phases so that regenerating wallpapers does
not re-open AssetBundles / LuaJIT tables on every run:

1. **unpack** (or ``extract --assets-out``) reads the game resources once and
   writes a self-contained per-skin package:

   ``work/extracted/<slug>/scene.json``    decoded scene model (same schema as ``work/raw``)
   ``work/extracted/<slug>/assets/``       decoded PNG / skeleton / atlas / OGG files
   ``work/extracted/<slug>/manifest.json`` metadata + source/profile fingerprints

2. **project / batch** copies the decoded assets from the package and rebuilds
   ``config.json`` / ``events.jsonc`` / ``project_manifest.json`` without
   touching the game resource root.

The cache is local-only: ``work/`` is gitignored and game assets must never be
committed.  Validation here is intentionally conservative: a changed pipeline
version, selected skin, profile/override, or modified source file invalidates
the package so callers can re-unpack from the source tree.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any, Optional

from . import PIPELINE_VERSION
from .adapters.events_builder import _expand_env
from .adapters.jsonc import load_jsonc

SCHEMA = 1
SCENE_FILE = "scene.json"
ASSETS_DIRNAME = "assets"
MANIFEST_FILE = "manifest.json"


def _sha1_text(text: str) -> str:
    return hashlib.sha1(text.encode("utf-8")).hexdigest()


def sha1_json(obj: Any) -> str:
    """Stable SHA1 over a JSON-serialisable value (sorted keys, compact)."""
    try:
        text = json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    except TypeError:
        text = json.dumps(
            obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str
        )
    return _sha1_text(text)


def selected_fingerprint(selected: dict[str, Any]) -> str:
    """Identity of the skin selection a package was extracted for."""
    identity = {
        k: selected.get(k)
        for k in (
            "slug",
            "skin_key",
            "dress_id",
            "display_name",
            "runtime",
            "control_id",
            "soul_res_id",
            "prefab_bundles",
            "prefab_dependency_bundles",
        )
    }
    if not any(identity.get(k) is not None for k in ("slug", "skin_key", "dress_id")):
        identity = selected
    return sha1_json(identity)


def _profile_override_path(
    slug: str,
    profiles_dir: Path,
    override_path: Path | str | None,
) -> Optional[Path]:
    candidates: list[Path] = []
    if override_path:
        candidates.append(Path(override_path))
    candidates.append(profiles_dir / "overrides" / f"{slug}.json")
    for p in candidates:
        if p.is_file():
            return p
    return None


def _hash_file_into(h: Any, path: Path, label: str) -> None:
    h.update(label.encode("utf-8") + b"\0")
    if not path.is_file():
        h.update(b"missing\0")
        return
    try:
        data = path.read_bytes()
    except OSError:
        h.update(b"unreadable\0")
        return
    h.update(str(path.name).encode("utf-8") + b"\0")
    h.update(str(len(data)).encode("ascii") + b"\0")
    h.update(data)


def profile_fingerprint(
    slug: str,
    *,
    profiles_dir: Path | str,
    override_path: Path | str | None = None,
    repo_root: Path | str | None = None,
) -> str:
    """Fingerprint everything a skin's profile injects into extraction.

    Covers ``base.config.template.json``, the per-skin override (explicit or
    ``profiles/overrides/<slug>.json``) and the external JSONC files referenced
    by ``customEventsFrom`` / ``eventOverridesFrom``.
    """
    pdir = Path(profiles_dir)
    root = Path(repo_root) if repo_root else Path.cwd()
    h = hashlib.sha1()
    h.update(b"profile-v1\0")
    h.update(str(slug).encode("utf-8") + b"\0")
    _hash_file_into(h, pdir / "base.config.template.json", "base")
    ov = _profile_override_path(slug, pdir, override_path)
    if ov is None:
        h.update(b"override\0missing\0")
    else:
        _hash_file_into(h, ov, "override")
        try:
            data = load_jsonc(ov)
        except Exception:
            data = {}
        if isinstance(data, dict):
            for key in ("customEventsFrom", "eventOverridesFrom"):
                src = data.get(key)
                if not isinstance(src, str) or not src:
                    continue
                expanded = _expand_env(src)
                if not expanded:
                    h.update(f"{key}\0empty\0".encode("utf-8"))
                    continue
                p = Path(expanded)
                if not p.is_absolute():
                    p = root / p
                _hash_file_into(h, p, key)
    return h.hexdigest()


def file_fingerprint(path: Path | str) -> dict[str, int]:
    st = Path(path).stat()
    return {"size": int(st.st_size), "mtime_ns": int(st.st_mtime_ns)}


def source_file_key(path: Path | str, root: Path | str) -> str:
    """Key stored in ``manifest.source_files``: resource-root relative when possible."""
    p = Path(path)
    try:
        return p.resolve().relative_to(Path(root).resolve()).as_posix()
    except Exception:
        return str(p.resolve())


def package_paths(out_root: Path | str, slug: str) -> dict[str, Path]:
    pkg = Path(out_root) / slug
    return {
        "dir": pkg,
        "scene": pkg / SCENE_FILE,
        "assets": pkg / ASSETS_DIRNAME,
        "manifest": pkg / MANIFEST_FILE,
    }


def load_manifest(pkg_dir: Path | str) -> Optional[dict[str, Any]]:
    path = Path(pkg_dir) / MANIFEST_FILE
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except Exception:
        return None
    return data if isinstance(data, dict) else None


def validate_extracted_package(
    pkg_dir: Path | str,
    *,
    slug: str,
    selected: dict[str, Any],
    profiles_dir: Path | str,
    override_path: Path | str | None = None,
    repo_root: Path | str | None = None,
    require_audio: bool = False,
) -> tuple[bool, str]:
    """Return ``(valid, reason)`` for a cached extracted package.

    Missing source files do **not** invalidate the package (the cache stays
    usable when the game resource root is unavailable); present files whose
    size/mtime changed do, so an updated resource tree triggers a re-unpack.
    """
    pkg = Path(pkg_dir)
    manifest = load_manifest(pkg)
    if manifest is None:
        return False, "manifest missing or unreadable"
    if manifest.get("schema") != SCHEMA:
        return False, f"schema mismatch: {manifest.get('schema')!r}"
    if manifest.get("pipeline_version") != PIPELINE_VERSION:
        return (
            False,
            f"pipeline version changed: {manifest.get('pipeline_version')!r} != {PIPELINE_VERSION!r}",
        )
    if manifest.get("slug") != slug:
        return False, f"slug mismatch: {manifest.get('slug')!r}"
    if manifest.get("selected_hash") != selected_fingerprint(selected):
        return False, "selected skin changed"
    try:
        expected_profile = profile_fingerprint(
            slug,
            profiles_dir=profiles_dir,
            override_path=override_path,
            repo_root=repo_root,
        )
    except Exception:
        expected_profile = None
    if expected_profile is not None and manifest.get("profile_fingerprint") != expected_profile:
        return False, "profile/override changed"
    if not (pkg / SCENE_FILE).is_file():
        return False, f"{SCENE_FILE} missing"
    if not (pkg / ASSETS_DIRNAME).is_dir():
        return False, f"{ASSETS_DIRNAME}/ missing"
    if require_audio and not manifest.get("audio_resolved"):
        return False, "audio was not extracted"

    root_raw = manifest.get("resource_root")
    source_files = manifest.get("source_files")
    if isinstance(root_raw, str) and isinstance(source_files, dict):
        root = Path(root_raw)
        for rel, fp in source_files.items():
            if not isinstance(fp, dict):
                continue
            p = Path(rel)
            if not p.is_absolute():
                p = root / p
            try:
                st = p.stat()
            except OSError:
                # Source unavailable: the cached package is still self-contained.
                continue
            if int(fp.get("size", -1)) != int(st.st_size) or int(fp.get("mtime_ns", -1)) != int(st.st_mtime_ns):
                return False, f"source file changed: {rel}"
    return True, "ok"
