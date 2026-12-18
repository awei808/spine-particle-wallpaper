"""Reader for ``assetMap.clv`` (BOM + UTF-8 TSV resource index).

Columns (tab-separated)::

    Name  AssetBundleName  Variant  DependenceList  DepAbList

``DepAbList`` is a comma-separated list of bundle paths (documented as
possibly stale; treat as a hint and verify on disk).  P0 uses this reader for
catalog prefab lookups and the manifest/assetMap sqlite index; P1's
``decode/asset_index.py`` extends the same file with AB object indexing.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Iterator, Optional

from ..errors import SourceError

ASSET_MAP_COLUMNS = ("Name", "AssetBundleName", "Variant", "DependenceList", "DepAbList")

_DRESS_SPINE_RE = re.compile(r"/DressSpine/([^/]+)/")
_DRESS_BG_RE = re.compile(r"/MainCity_Dress_BG/([^/]+)_Background\.prefab$")


class AssetMapError(SourceError):
    """assetMap.clv is missing or malformed."""


def parse_dep_list(value: str) -> tuple[str, ...]:
    """Split a comma-separated bundle list, stripping blanks and deduping."""
    if not value:
        return ()
    seen: set[str] = set()
    out: list[str] = []
    for part in value.split(","):
        item = part.strip()
        if item and item not in seen:
            seen.add(item)
            out.append(item)
    return tuple(out)


@dataclass(frozen=True)
class AssetMapRow:
    name: str
    bundle: str
    variant: str = ""
    dependence_list: str = ""
    dep_bundles: tuple[str, ...] = ()

    def to_dict(self) -> dict:
        return {
            "name": self.name,
            "bundle": self.bundle,
            "variant": self.variant,
            "dependence_list": self.dependence_list,
            "dep_bundles": list(self.dep_bundles),
        }


class AssetMapReader:
    """Streaming reader for assetMap.clv (no full-file dict kept in memory)."""

    def __init__(self, path: Path | str) -> None:
        self.path = Path(path)
        if not self.path.is_file():
            raise AssetMapError(f"assetMap.clv not found: {self.path}")
        self.rows_seen = 0
        self.malformed = 0
        self._header: Optional[list[str]] = None

    def _parse_line(self, line: str) -> Optional[AssetMapRow]:
        raw = line.rstrip("\r\n")
        if not raw.strip():
            return None
        parts = raw.split("\t")
        if len(parts) < 2 or not parts[0].strip() or not parts[1].strip():
            self.malformed += 1
            return None
        parts = parts + [""] * max(0, len(ASSET_MAP_COLUMNS) - len(parts))
        name = parts[0].strip()
        bundle = parts[1].strip()
        variant = parts[2].strip() if len(parts) > 2 else ""
        dep_list = parts[3].strip() if len(parts) > 3 else ""
        dep_bundles_raw = parts[4].strip() if len(parts) > 4 else ""
        deps = parse_dep_list(dep_bundles_raw) or parse_dep_list(dep_list)
        return AssetMapRow(
            name=name,
            bundle=bundle,
            variant=variant,
            dependence_list=dep_list,
            dep_bundles=deps,
        )

    def rows(self) -> Iterator[AssetMapRow]:
        """Yield rows in file order, skipping header and malformed lines."""
        try:
            with open(self.path, "r", encoding="utf-8-sig", newline="") as fh:
                first = True
                for line in fh:
                    if first:
                        first = False
                        header = [p.strip() for p in line.rstrip("\r\n").split("\t")]
                        if header and header[0] == "Name":
                            self._header = header
                            continue
                    row = self._parse_line(line)
                    if row is None:
                        continue
                    self.rows_seen += 1
                    yield row
        except OSError as exc:
            raise AssetMapError(f"cannot read assetMap {self.path}: {exc}") from exc

    def find_prefabs_for_slugs(
        self, slugs: Iterable[str]
    ) -> dict[str, list[AssetMapRow]]:
        """Collect DressSpine prefab / background prefab rows for given slugs.

        Matches:
          * ``Assets/.../ART_Prefabs/Element/DressSpine/<slug>/...prefab``
          * ``Assets/.../ART_Prefabs/Element/MainCity_Dress_BG/<slug>_Background.prefab``
        """
        wanted = {s for s in slugs if s}
        found: dict[str, list[AssetMapRow]] = {s: [] for s in wanted}
        if not wanted:
            return found
        for row in self.rows():
            if not row.name.endswith(".prefab"):
                continue
            slug: Optional[str] = None
            match = _DRESS_SPINE_RE.search(row.name)
            if match:
                slug = match.group(1)
            else:
                match = _DRESS_BG_RE.search(row.name)
                if match:
                    slug = match.group(1)
            if slug and slug in wanted:
                found[slug].append(row)
        return found


__all__ = [
    "ASSET_MAP_COLUMNS",
    "AssetMapError",
    "AssetMapReader",
    "AssetMapRow",
    "parse_dep_list",
]
