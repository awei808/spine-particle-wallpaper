"""P1 bounded LRU bundle store with fast UnityFS container access.

UnityPy's ``env.container`` triggers ``parse_preload_table`` which dereferences
every preload pointer; on ``art_prefabs.ab`` (688k objects) that takes minutes.
The SerializedFile constructor already parses the raw container table, so this
module reads ``sf._container.container`` directly instead.
"""

from __future__ import annotations

import gc
import io
import json
import os
from collections import OrderedDict
from pathlib import Path
from typing import Any

from .ab_reader import AbReadError, strip_bundle_prefix


class BundleEnv:
    """Wrapper over one loaded UnityPy environment."""

    def __init__(self, path: Path, env: Any) -> None:
        from UnityPy.files.SerializedFile import SerializedFile

        self.path = path
        self.env = env
        self.sf = None
        self.name = ""
        self.objects: dict[int, Any] = {}
        self.container: dict[str, int] = {}
        for cab, f in (getattr(env, "cabs", None) or {}).items():
            if isinstance(f, SerializedFile):
                self.sf = f
                self.name = getattr(f, "name", "") or cab
                self.objects = getattr(f, "objects", {}) or {}
                try:
                    ch = f._container
                    for cpath, info in ch.container:
                        try:
                            pid = int(info.asset.path_id)
                        except Exception:
                            pid = 0
                        if pid:
                            self.container.setdefault(cpath.lower(), pid)
                except Exception:
                    pass
                break
        if self.sf is None:
            raise AbReadError(f"no SerializedFile found in {path.name}")

    def obj(self, path_id: int) -> Any:
        return self.objects.get(int(path_id))

    def find_container(self, suffix: str) -> list[tuple[str, int]]:
        low = suffix.lower()
        return [(p, pid) for p, pid in self.container.items() if p.endswith(low)]

    def find_container_by_go_name(self, name: str) -> list[tuple[str, int]]:
        out: list[tuple[str, int]] = []
        low = name.lower()
        for p, pid in self.container.items():
            if not p.endswith(".prefab"):
                continue
            o = self.objects.get(pid)
            if o is None:
                continue
            try:
                nm = o.peek_name()
            except Exception:
                nm = None
            if nm and nm.lower() == low:
                out.append((p, pid))
        return out


class BundleStore:
    """LRU cache of :class:`BundleEnv` keyed by repository-relative path."""

    def __init__(
        self,
        root: Path | str,
        max_envs: int = 8,
        cache_path: Path | str | None = None,
    ) -> None:
        self.root = Path(root)
        self.max_envs = max(2, int(max_envs))
        self._envs: OrderedDict[str, BundleEnv] = OrderedDict()
        self.cab_to_rel: dict[str, str] = {}
        self.rel_to_cabs: dict[str, list[str]] = {}
        self._scanned: set[str] = set()
        # Source bundles actually opened by this store -> size/mtime fingerprint,
        # persisted in the extracted package manifest for staleness checks.
        self.touched_files: dict[str, dict[str, int]] = {}
        self.cache_path = Path(cache_path) if cache_path else None
        self.warnings: list[str] = []
        if self.cache_path and self.cache_path.is_file():
            try:
                data = json.loads(self.cache_path.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    self.cab_to_rel = dict(data.get("cab_to_rel") or {})
                    self.rel_to_cabs = dict(data.get("rel_to_cabs") or {})
                    self._scanned = set(self.rel_to_cabs)
            except Exception:
                pass

    def _abs(self, rel: str | Path) -> Path:
        p = Path(rel)
        return p if p.is_absolute() else self.root / p

    def _rel(self, path: Path) -> str:
        try:
            return path.resolve().relative_to(self.root.resolve()).as_posix()
        except Exception:
            return str(path)

    def _record_touch(self, p: Path) -> None:
        try:
            st = p.stat()
        except OSError:
            return
        self.touched_files[self._rel(p)] = {
            "size": int(st.st_size),
            "mtime_ns": int(st.st_mtime_ns),
        }

    def load_ephemeral(self, rel: str | Path) -> Any:
        p = self._abs(rel)
        if not p.is_file():
            raise AbReadError(f"AssetBundle not found: {p}")
        self._record_touch(p)
        raw = p.read_bytes()
        payload = strip_bundle_prefix(raw)
        import UnityPy  # type: ignore

        return UnityPy.load(io.BytesIO(payload))

    def get(self, rel: str | Path) -> BundleEnv:
        p = self._abs(rel)
        key = self._rel(p)
        if key in self._envs:
            self._envs.move_to_end(key)
            return self._envs[key]
        env_raw = self.load_ephemeral(p)
        be = BundleEnv(p, env_raw)
        self._envs[key] = be
        if be.name:
            self.cab_to_rel.setdefault(be.name, key)
            self.rel_to_cabs.setdefault(key, [be.name])
            self._scanned.add(key)
        while len(self._envs) > self.max_envs:
            _, old = self._envs.popitem(last=False)
            try:
                del old.env
            except Exception:
                pass
            del old
            gc.collect()
        return be

    def put_meta(self, rel: str, names: list[str]) -> None:
        key = self._rel(self._abs(rel))
        self.rel_to_cabs[key] = list(names)
        self._scanned.add(key)
        for n in names:
            if n:
                self.cab_to_rel.setdefault(n, key)

    def index_cab_names(self, rel: str | Path) -> list[str]:
        key = self._rel(self._abs(rel))
        if key in self.rel_to_cabs:
            return self.rel_to_cabs[key]
        if key in self._envs:
            be = self._envs[key]
            names = [be.name] if be.name else []
            self.put_meta(key, names)
            return names
        p = self._abs(rel)
        if not p.is_file():
            self.put_meta(key, [])
            return []
        try:
            env = self.load_ephemeral(p)
            names = [
                getattr(f, "name", "")
                for f in (getattr(env, "cabs", None) or {}).values()
            ]
            names = [n for n in names if n]
            del env
            gc.collect()
        except Exception as exc:
            self.warnings.append(
                f"cannot scan bundle {key}: {type(exc).__name__}: {exc}"
            )
            names = []
        self.put_meta(key, names)
        return names

    def resolve_cab(
        self, cab: str, candidates: list[str] | tuple[str, ...] = ()
    ) -> str | None:
        if not cab:
            return None
        if cab in self.cab_to_rel:
            rel = self.cab_to_rel[cab]
            if self._abs(rel).is_file():
                return rel
        for rel in candidates:
            if not rel:
                continue
            key = self._rel(self._abs(rel))
            if key in self._scanned:
                if cab in self.rel_to_cabs.get(key, []):
                    return key
                continue
            names = self.index_cab_names(rel)
            if cab in names:
                return key
        return None

    def save_cab_cache(self) -> None:
        if not self.cache_path:
            return
        try:
            self.cache_path.parent.mkdir(parents=True, exist_ok=True)
            cab_to_rel = dict(self.cab_to_rel)
            rel_to_cabs = dict(self.rel_to_cabs)
            # Merge with the on-disk copy so parallel workers do not drop each
            # other's mappings.
            if self.cache_path.is_file():
                try:
                    data = json.loads(self.cache_path.read_text(encoding="utf-8"))
                    if isinstance(data, dict):
                        for k, v in (data.get("cab_to_rel") or {}).items():
                            cab_to_rel.setdefault(k, v)
                        for k, v in (data.get("rel_to_cabs") or {}).items():
                            rel_to_cabs.setdefault(k, v)
                except Exception:
                    pass
            tmp = self.cache_path.with_name(
                f"{self.cache_path.name}.{os.getpid()}.tmp"
            )
            tmp.write_text(
                json.dumps(
                    {"cab_to_rel": cab_to_rel, "rel_to_cabs": rel_to_cabs},
                    ensure_ascii=False,
                    indent=1,
                ),
                encoding="utf-8",
            )
            os.replace(tmp, self.cache_path)
        except Exception:
            pass

    def fallback_bundles(self) -> list[str]:
        """All bundles under effect/shader/model/common subtrees (cached)."""
        cached = getattr(self, "_fallback_cache", None)
        if cached is not None:
            return cached
        out: list[str] = []
        for sub in ("14_effect", "15_shader", "04_models", "common"):
            base = self.root / sub
            if not base.is_dir():
                continue
            for p in sorted(base.rglob("*.ab")):
                try:
                    rel = p.relative_to(self.root).as_posix()
                except Exception:
                    continue
                if rel not in out:
                    out.append(rel)
        self._fallback_cache = out
        return out

    def close(self) -> None:
        self._envs.clear()
        gc.collect()
