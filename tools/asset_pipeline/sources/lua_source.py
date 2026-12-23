"""LuaJIT config-table source (``16_luaab/luajit/luajit_base.ab.x64``).

Design notes
------------
* LuaJIT bytecode TextAssets are read as raw bytes and executed with
  ``lupa.luajit21`` (encoding='utf-8').  We never write back scripts; the
  encode/decode helpers here use ``surrogateescape`` so future tools cannot
  silently corrupt IDs (PLAN §1.1 / unpack skill notes).
* ``getI18NValue`` is stubbed to return a marker string containing the real
  argument (e.g. ``\\x01i18n:180905502\\x01``).  Returning an empty string would
  make every text field look empty and hide the actual I18N IDs.
* Sharded tables (CV/Sound/SoulAction/I18N) map IDs through a ``*_Route.lua``
  table of ``[lo, hi, shard]`` ranges and load only the needed shard script.
* Rows are converted lazily (lookup keys -> Lua-side fetch) so resolving a few
  hundred names never materializes all 514k I18N rows.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable, Mapping, Optional

from spine_particle_decoder.ab_reader import AbTextAssetIndex
from ..errors import DependencyError, SourceError

_I18N_PREFIX = "\x01i18n:"
_I18N_SUFFIX = "\x01"
_INSTALL_HINT = (
    "install Python dependencies with: "
    "python -m pip install -r tools/asset_pipeline/requirements.txt"
)
_MAX_LUA_DEPTH = 64
_MAX_I18N_ROUNDS = 8
_MAX_I18N_CHAIN = 12


class LuaTableError(SourceError):
    """A Lua script/table is missing or has an unexpected shape."""


class LuaExecutionError(SourceError):
    """Executing a LuaJIT script raised an error."""


def lua_status() -> tuple[bool, str]:
    """Return ``(available, version_or_error_message)`` without raising."""
    try:
        import lupa  # type: ignore
        from lupa import luajit21  # type: ignore  # noqa: F401

        version = getattr(lupa, "__version__", "unknown")
        return True, f"lupa {version} (luajit21)"
    except Exception as exc:  # pragma: no cover - depends on environment
        return False, f"{type(exc).__name__}: {exc}"


def encode_lua_text(value: str) -> bytes:
    """Lossless str -> bytes for LuaJIT text (never use errors='replace')."""
    return value.encode("utf-8", "surrogateescape")


def decode_lua_text(data: bytes) -> str:
    """Lossless bytes -> str for LuaJIT text."""
    return data.decode("utf-8", "surrogateescape")


def make_i18n_marker(*args: Any) -> str:
    return _I18N_PREFIX + ",".join(str(a) for a in args) + _I18N_SUFFIX


def _coerce_positive_int(value: Any) -> Optional[int]:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if value > 0 else None
    if isinstance(value, float) and value.is_integer() and value > 0:
        return int(value)
    if isinstance(value, str):
        try:
            num = int(value.strip())
            return num if num > 0 else None
        except ValueError:
            return None
    return None


def extract_i18n_id(value: Any) -> Optional[int]:
    """Extract an I18N ID from a marker string or a positive integer."""
    if isinstance(value, str):
        if value.startswith(_I18N_PREFIX) and value.endswith(_I18N_SUFFIX):
            body = value[len(_I18N_PREFIX) : -len(_I18N_SUFFIX)]
            head = body.split(",", 1)[0].strip()
            try:
                num = int(head)
                return num if num > 0 else None
            except ValueError:
                return None
        return _coerce_positive_int(value)
    return _coerce_positive_int(value)


def _is_lua_table(value: Any) -> bool:
    if isinstance(value, (dict, list, tuple, str, bytes, bytearray, int, float, bool)):
        return False
    return hasattr(value, "items") and hasattr(value, "keys")


def lua_to_python(value: Any, depth: int = 0) -> Any:
    """Recursively convert Lua tables to Python list/dict structures.

    Array-like tables (consecutive integer keys 1..n) become lists; other
    tables become dicts preserving their keys.  Integers stay ints; marker
    strings and ordinary strings are untouched.
    """
    if depth > _MAX_LUA_DEPTH:
        raise LuaTableError("Lua table nesting exceeded maximum depth")
    if _is_lua_table(value):
        try:
            keys = list(value.keys())
        except Exception as exc:
            raise LuaTableError(f"cannot enumerate Lua table keys: {exc}") from exc
        if not keys:
            return {}
        if all(isinstance(k, int) and not isinstance(k, bool) for k in keys):
            sorted_keys = sorted(keys)
            if sorted_keys == list(range(1, len(sorted_keys) + 1)):
                return [
                    lua_to_python(value[k], depth + 1) for k in sorted_keys
                ]
        out: dict[Any, Any] = {}
        for key in keys:
            try:
                converted_key = lua_to_python(key, depth + 1)
            except LuaTableError:
                raise
            if isinstance(converted_key, (dict, list)):
                converted_key = repr(converted_key)
            out[converted_key] = lua_to_python(value[key], depth + 1)
        return out
    if isinstance(value, float) and value.is_integer():
        # lupa returns ints already for integral Lua numbers; this is a guard
        # for alternative backends.
        return int(value)
    return value


def _new_lua_runtime() -> Any:
    ok, info = lua_status()
    if not ok:
        raise DependencyError(f"lupa.luajit21 is unavailable ({info}); {_INSTALL_HINT}")
    from lupa.luajit21 import LuaRuntime  # type: ignore

    return LuaRuntime(encoding="utf-8")


def install_i18n_stub(runtime: Any) -> None:
    """Install the recording I18N stub on a Lua runtime's globals."""
    runtime.globals()["getI18NValue"] = make_i18n_marker


def execute_lua_script(
    script: bytes | str,
    name: str = "<lua>",
    runtime_factory: Any = None,
) -> tuple[Any, Any]:
    """Execute a LuaJIT script and return ``(runtime, lua_table)``.

    Callers may use the raw table for lazy key lookups before the runtime goes
    out of scope.
    """
    runtime = runtime_factory() if runtime_factory is not None else _new_lua_runtime()
    install_i18n_stub(runtime)
    try:
        table = runtime.execute(script)
    except Exception as exc:
        raise LuaExecutionError(
            f"failed to execute LuaJIT script '{name}': "
            f"{type(exc).__name__}: {exc}"
        ) from exc
    if table is None:
        raise LuaExecutionError(
            f"LuaJIT script '{name}' returned nil (expected a config table)"
        )
    return runtime, table


def execute_lua_table(
    script: bytes | str,
    name: str = "<lua>",
    runtime_factory: Any = None,
) -> Any:
    """Execute a script and fully convert its returned table to Python."""
    _runtime, table = execute_lua_script(script, name, runtime_factory)
    return lua_to_python(table)


class LuaJitSource:
    """Bytecode TextAssets in ``luajit_base.ab.x64`` executed via lupa."""

    def __init__(self, ab_path: Path | str) -> None:
        ok, info = lua_status()
        if not ok:
            raise DependencyError(f"lupa.luajit21 is unavailable ({info}); {_INSTALL_HINT}")
        self.ab_path = Path(ab_path)
        self._ab = AbTextAssetIndex(self.ab_path)

    def script_names(self) -> list[str]:
        return self._ab.names()

    def has_script(self, name: str) -> bool:
        return name in self._ab

    def read_blob(self, name: str) -> bytes:
        return self._ab.read_bytes(name)

    def execute_table(self, name: str) -> Any:
        if not self.has_script(name):
            raise LuaTableError(f"Lua script '{name}' not found in {self.ab_path}")
        blob = self.read_blob(name)
        return execute_lua_table(blob, name=name)

    def execute_lookup(self, name: str, keys: Iterable[Any]) -> dict[Any, Any]:
        """Fetch only selected keys from a table, converting those rows."""
        if not self.has_script(name):
            raise LuaTableError(f"Lua script '{name}' not found in {self.ab_path}")
        key_list = list(keys)
        if not key_list:
            return {}
        blob = self.read_blob(name)
        _runtime, table = execute_lua_script(blob, name=name)
        out: dict[Any, Any] = {}
        for key in key_list:
            try:
                value = table[key]
            except Exception:
                value = None
            if value is not None:
                out[key] = lua_to_python(value)
        return out


@dataclass(frozen=True)
class ShardRange:
    lo: int
    hi: int
    shard: int

    def contains(self, key: int) -> bool:
        return self.lo <= key <= self.hi

    def to_dict(self) -> dict:
        return {"lo": self.lo, "hi": self.hi, "shard": self.shard}


def parse_shard_ranges(route_value: Any) -> list[ShardRange]:
    """Parse a ``*_Route.lua`` table converted to Python."""
    rows: list[Any]
    if isinstance(route_value, list):
        rows = route_value
    elif isinstance(route_value, dict):
        rows = [route_value[k] for k in sorted(route_value)]
    else:
        raise LuaTableError(
            f"route table has unexpected type {type(route_value).__name__}"
        )
    ranges: list[ShardRange] = []
    for idx, row in enumerate(rows):
        if isinstance(row, (list, tuple)) and len(row) >= 3:
            raw = row[:3]
        elif isinstance(row, dict):
            raw = [row.get(k) for k in (1, 2, 3)] if 1 in row else [
                row.get("1"),
                row.get("2"),
                row.get("3"),
            ]
        else:
            raise LuaTableError(f"route row #{idx + 1} is not a range triple")
        lo = _coerce_positive_int(raw[0])
        hi = _coerce_positive_int(raw[1])
        shard = _coerce_positive_int(raw[2])
        if lo is None or hi is None or shard is None:
            raise LuaTableError(
                f"route row #{idx + 1} has non-integer values: {raw!r}"
            )
        ranges.append(ShardRange(lo=lo, hi=hi, shard=shard))
    return ranges


class LuaTableRepository:
    """High-level access to single-file and route-sharded config tables."""

    def __init__(self, backend: Any) -> None:
        self.backend = backend
        self._single_cache: dict[str, Any] = {}
        self._ranges_cache: dict[str, list[ShardRange]] = {}
        self._row_cache: dict[tuple[str, int], Any] = {}

    def script_names(self) -> list[str]:
        return list(self.backend.script_names())

    def has_script(self, name: str) -> bool:
        return bool(self.backend.has_script(name))

    def _require_script(self, name: str) -> None:
        if not self.has_script(name):
            raise LuaTableError(
                f"Lua script '{name}' not found in source "
                f"({len(self.script_names())} scripts available)"
            )

    def get_single(self, script_name: str) -> Any:
        """Load a non-sharded table (e.g. ``CfgSoulTable.lua``), cached."""
        name = script_name if script_name.endswith(".lua") else script_name + ".lua"
        if name in self._single_cache:
            return self._single_cache[name]
        self._require_script(name)
        table = self.backend.execute_table(name)
        self._single_cache[name] = table
        return table

    def shard_ranges(self, prefix: str) -> list[ShardRange]:
        """Ranges from ``<prefix>_Route.lua`` (e.g. prefix ``CfgCVTable``)."""
        if prefix in self._ranges_cache:
            return self._ranges_cache[prefix]
        route_name = f"{prefix}_Route.lua"
        self._require_script(route_name)
        route = self.get_single(route_name)
        ranges = parse_shard_ranges(route)
        self._ranges_cache[prefix] = ranges
        return ranges

    def _shard_for(self, prefix: str, key: int) -> Optional[int]:
        for item in self.shard_ranges(prefix):
            if item.contains(key):
                return item.shard
        return None

    def lookup_many(self, prefix: str, keys: Iterable[Any]) -> dict[int, Any]:
        """Resolve keys from a route-sharded table (``CfgCVTable`` etc.)."""
        int_keys: list[int] = []
        for raw in keys:
            key = _coerce_positive_int(raw)
            if key is not None and key not in int_keys:
                int_keys.append(key)
        if not int_keys:
            return {}
        result: dict[int, Any] = {}
        by_shard: dict[int, list[int]] = {}
        for key in int_keys:
            cached_key = (prefix, key)
            if cached_key in self._row_cache:
                result[key] = self._row_cache[cached_key]
                continue
            shard = self._shard_for(prefix, key)
            if shard is None:
                result[key] = None
                self._row_cache[cached_key] = None
                continue
            by_shard.setdefault(shard, []).append(key)
        for shard, shard_keys in by_shard.items():
            shard_name = f"{prefix}_{shard}.lua"
            self._require_script(shard_name)
            fetched = self.backend.execute_lookup(shard_name, shard_keys)
            for key in shard_keys:
                value = fetched.get(key)
                result[key] = value
                self._row_cache[(prefix, key)] = value
        return result

    def lookup_one(self, prefix: str, key: Any) -> Any:
        num = _coerce_positive_int(key)
        if num is None:
            return None
        return self.lookup_many(prefix, [num]).get(num)


class I18NResolver:
    """Resolve I18N marker strings / IDs to display text (with RefId hops)."""

    def __init__(self, repo: LuaTableRepository, prefix: str = "CfgI18NTable") -> None:
        self.repo = repo
        self.prefix = prefix

    @staticmethod
    def normalize_text(text: str) -> str:
        return text.replace("{$br}", "\n").strip()

    def resolve(self, value: Any) -> Optional[str]:
        iid = extract_i18n_id(value)
        if iid is None:
            if isinstance(value, str) and not value.startswith("\x01"):
                return value or None
            return None
        return self.resolve_ids([iid]).get(iid)

    def resolve_many(self, values: Iterable[Any]) -> dict[Any, Optional[str]]:
        values = list(values)
        raw_to_id: dict[Any, int] = {}
        for value in values:
            iid = extract_i18n_id(value)
            if iid is not None:
                raw_to_id[value] = iid
        resolved = self.resolve_ids(set(raw_to_id.values()))
        out: dict[Any, Optional[str]] = {}
        for raw, iid in raw_to_id.items():
            out[raw] = resolved.get(iid)
        for value in values:
            if value in out:
                continue
            if isinstance(value, str) and not value.startswith("\x01"):
                out[value] = value or None
            elif value is None or value == 0:
                out[value] = None
        return out

    def resolve_ids(self, ids: Iterable[int]) -> dict[int, Optional[str]]:
        wanted = {i for i in (_coerce_positive_int(x) for x in ids) if i is not None}
        if not wanted:
            return {}
        rows: dict[int, Any] = {}
        results: dict[int, Optional[str]] = {}
        refs: dict[int, int] = {}
        frontier = set(wanted)
        for _ in range(_MAX_I18N_ROUNDS):
            need = frontier - set(rows)
            if not need:
                break
            fetched = self.repo.lookup_many(self.prefix, sorted(need))
            rows.update(fetched)
            next_refs: set[int] = set()
            for iid in need:
                row = rows.get(iid)
                if not isinstance(row, dict):
                    results[iid] = None
                    continue
                if row.get("Str") is not None:
                    results[iid] = self.normalize_text(str(row["Str"]))
                elif row.get("RefId") is not None:
                    ref = _coerce_positive_int(row["RefId"])
                    if ref is None:
                        results[iid] = None
                    else:
                        refs[iid] = ref
                        if ref not in rows and ref not in results:
                            next_refs.add(ref)
                else:
                    results[iid] = None
            frontier = next_refs
            if not frontier:
                break
        # Resolve RefId chains (and refs pointing at already-fetched rows).
        for start in list(rows.keys()) + list(wanted):
            if start in results:
                continue
            chain: list[int] = []
            cur = start
            seen: set[int] = set()
            while cur not in results and cur not in seen and len(chain) < _MAX_I18N_CHAIN:
                seen.add(cur)
                chain.append(cur)
                if cur in refs:
                    cur = refs[cur]
                else:
                    results[cur] = None
                    break
            base = results.get(cur)
            for node in reversed(chain):
                results.setdefault(node, base)
        return {iid: results.get(iid) for iid in wanted}


__all__ = [
    "DependencyError",
    "I18NResolver",
    "LuaExecutionError",
    "LuaJitSource",
    "LuaTableError",
    "LuaTableRepository",
    "ShardRange",
    "decode_lua_text",
    "encode_lua_text",
    "execute_lua_script",
    "execute_lua_table",
    "extract_i18n_id",
    "install_i18n_stub",
    "lua_status",
    "lua_to_python",
    "make_i18n_marker",
    "parse_shard_ranges",
]
