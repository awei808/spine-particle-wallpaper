"""AssetBundle reader helpers (P0: iqigam prefix + lazy TextAsset index).

SoulTide bundles are prefixed with a 6-byte ``iqigam`` marker (see
``version.json`` → ``EncryptKey``).  UnityPy itself is imported lazily so
``--help`` and pure unit tests keep working without third-party packages.
"""

from __future__ import annotations

import io
from pathlib import Path
from typing import Any, Iterable

from ..errors import DependencyError, SourceError

BUNDLE_MAGIC = b"iqigam"
BUNDLE_PREFIX_LEN = 6
UNITYFS_MAGIC = b"UnityFS"

_INSTALL_HINT = (
    "install Python dependencies with: "
    "python -m pip install -r tools/asset_pipeline/requirements.txt"
)


class AbReadError(SourceError):
    """An AssetBundle could not be read or did not look like a UnityFS bundle."""


def unitypy_status() -> tuple[bool, str]:
    """Return ``(available, version_or_error_message)`` without raising."""
    try:
        import UnityPy  # type: ignore

        return True, str(getattr(UnityPy, "__version__", "unknown"))
    except Exception as exc:  # pragma: no cover - depends on environment
        return False, f"{type(exc).__name__}: {exc}"


def strip_bundle_prefix(raw: bytes, prefix_len: int = BUNDLE_PREFIX_LEN) -> bytes:
    """Strip the ``iqigam`` prefix from a bundle payload.

    Raises :class:`AbReadError` when the payload has neither the known prefix
    nor a plain ``UnityFS`` header, instead of silently feeding garbage to
    UnityPy.
    """
    if raw.startswith(BUNDLE_MAGIC):
        payload = raw[prefix_len:]
    elif raw.startswith(UNITYFS_MAGIC):
        payload = raw
    else:
        head = raw[:16].hex(" ")
        raise AbReadError(
            f"unrecognized bundle header ({head or 'empty'}); expected "
            f"'{BUNDLE_MAGIC.decode()}' prefix or '{UNITYFS_MAGIC.decode()}'"
        )
    if not payload.startswith(UNITYFS_MAGIC):
        raise AbReadError(
            "bundle payload does not start with UnityFS after prefix stripping"
        )
    return payload


def load_ab_env(path: Path | str) -> Any:
    """Load a SoulTide AssetBundle into a UnityPy environment.

    The payload is kept in memory as an ``io.BytesIO`` stream (no temporary
    file is written to the source tree).  Callers must avoid keeping many
    environments alive at once (PLAN §5.4); P1 adds an LRU wrapper.
    """
    bundle_path = Path(path)
    if not bundle_path.is_file():
        raise AbReadError(f"AssetBundle not found: {bundle_path}")
    ok, info = unitypy_status()
    if not ok:
        raise DependencyError(f"UnityPy is unavailable ({info}); {_INSTALL_HINT}")
    try:
        raw = bundle_path.read_bytes()
    except OSError as exc:
        raise AbReadError(f"cannot read AssetBundle {bundle_path}: {exc}") from exc
    payload = strip_bundle_prefix(raw)
    try:
        import UnityPy  # type: ignore

        return UnityPy.load(io.BytesIO(payload))
    except Exception as exc:
        raise AbReadError(
            f"UnityPy failed to load {bundle_path}: {type(exc).__name__}: {exc}"
        ) from exc


class AbTextAssetIndex:
    """Lazy name -> TextAsset index for a single bundle.

    Only object names are indexed up front (``peek_name`` when available);
    script/text bytes are decoded on demand by :meth:`read_bytes`.  This keeps
    ``luajit_base.ab.x64`` (60 MB, 3676 scripts) cheap to open.
    """

    def __init__(self, path: Path | str) -> None:
        self.path = Path(path)
        self._env = load_ab_env(self.path)
        self._objects: dict[str, Any] = {}
        self._built = False

    def _build(self) -> None:
        if self._built:
            return
        for obj in self._env.objects:
            try:
                if obj.type.name != "TextAsset":
                    continue
            except Exception:
                continue
            name: str | None = None
            try:
                peek = getattr(obj, "peek_name", None)
                if callable(peek):
                    name = peek()
            except Exception:
                name = None
            if not name:
                try:
                    name = obj.read().m_Name
                except Exception:
                    continue
            if name:
                self._objects[str(name)] = obj
        self._built = True

    def names(self) -> list[str]:
        """Sorted list of TextAsset names in the bundle."""
        self._build()
        return sorted(self._objects)

    def __contains__(self, name: object) -> bool:
        self._build()
        return name in self._objects

    def __len__(self) -> int:
        self._build()
        return len(self._objects)

    def read_bytes(self, name: str) -> bytes:
        """Return raw bytes of a TextAsset, preserving non-UTF-8 code bytes.

        UnityPy may expose ``m_Script`` as ``str`` (decoded with surrogateescape
        semantics) or ``bytes``.  Re-encoding with ``surrogateescape`` is the
        only lossless round-trip for LuaJIT bytecode; never use ``replace``.
        """
        self._build()
        obj = self._objects.get(name)
        if obj is None:
            raise AbReadError(
                f"TextAsset '{name}' not found in {self.path.name} "
                f"({len(self._objects)} text assets indexed)"
            )
        try:
            data = obj.read()
            script = data.m_Script
        except Exception as exc:
            raise AbReadError(
                f"failed to read TextAsset '{name}' from {self.path.name}: "
                f"{type(exc).__name__}: {exc}"
            ) from exc
        if isinstance(script, str):
            return script.encode("utf-8", "surrogateescape")
        if isinstance(script, (bytes, bytearray, memoryview)):
            return bytes(script)
        raise AbReadError(
            f"TextAsset '{name}' produced unexpected m_Script type "
            f"{type(script).__name__}"
        )

    def read_text(self, name: str, encoding: str = "utf-8-sig") -> str:
        """Decode a text Asset (e.g. CSV) strictly enough to catch damage."""
        return self.read_bytes(name).decode(encoding)


def iter_text_asset_names(path: Path | str) -> Iterable[str]:
    """Convenience wrapper returning the names of TextAssets in a bundle."""
    return AbTextAssetIndex(path).names()
