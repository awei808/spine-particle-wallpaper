"""Helpers to resolve Unity PPtr references across AssetBundles."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from .bundle_store import BundleEnv, BundleStore


def cab_for_pptr(bundle_env: BundleEnv, pptr: dict[str, Any] | None) -> str | None:
    if not pptr:
        return None
    fid = int(pptr.get("m_FileID", 0) or 0)
    if fid == 0:
        return bundle_env.name
    exts = getattr(bundle_env.sf, "externals", None) or []
    if 1 <= fid <= len(exts):
        return Path(exts[fid - 1].path).name
    return None


def pptr_info(bundle_env: BundleEnv, pptr: dict[str, Any] | None) -> dict[str, Any] | None:
    if not pptr:
        return None
    pid = int(pptr.get("m_PathID", 0) or 0)
    if pid == 0:
        return None
    fid = int(pptr.get("m_FileID", 0) or 0)
    return {"fid": fid, "pid": pid, "cab": cab_for_pptr(bundle_env, pptr)}


def resolve_pptr(
    store: BundleStore,
    bundle_rel: str,
    bundle_env: BundleEnv,
    pptr: dict[str, Any] | None,
    candidates: list[str],
) -> tuple[Any, str | None, BundleEnv | None]:
    """Resolve a PPtr to ``(object_reader, target_bundle_rel, target_bundle_env)``."""
    if not pptr:
        return None, None, None
    pid = int(pptr.get("m_PathID", 0) or 0)
    if pid == 0:
        return None, None, None
    fid = int(pptr.get("m_FileID", 0) or 0)
    if fid == 0:
        return bundle_env.obj(pid), bundle_rel, bundle_env
    cab = cab_for_pptr(bundle_env, pptr)
    if not cab:
        return None, None, None
    target_rel = store.resolve_cab(cab, candidates)
    if not target_rel:
        return None, None, None
    target = store.get(target_rel)
    return target.obj(pid), target_rel, target


def read_typetree(obj: Any) -> dict[str, Any]:
    try:
        tt = obj.read_typetree()
        return tt if isinstance(tt, dict) else {}
    except Exception:
        return {}


def script_name(
    store: BundleStore,
    bundle_rel: str,
    bundle_env: BundleEnv,
    script_pptr: dict[str, Any] | None,
    candidates: list[str],
) -> str:
    if not script_pptr:
        return ""
    pid = int(script_pptr.get("m_PathID", 0) or 0)
    if pid == 0:
        return ""
    if int(script_pptr.get("m_FileID", 0) or 0) == 0:
        obj = bundle_env.obj(pid)
        if obj is None:
            return ""
        try:
            tt = read_typetree(obj)
            n = tt.get("m_Name")
            if isinstance(n, str):
                return n
        except Exception:
            pass
        try:
            return str(obj.peek_name() or "")
        except Exception:
            return ""
    return ""
