"""CSV data source backed by ``11_tables/11_tables_base.ab`` (or a dir).

The 150 CSV TextAssets are exported by the game's data tables (Soul, Dress,
SoulRes, CV, Sound, SoulAction, ...).  They are a convenient fallback /
cross-check for the LuaJIT config tables; both sources are read-only.
"""

from __future__ import annotations

import csv
import io
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterator, Optional

from ..errors import SourceError
from spine_particle_decoder.ab_reader import AbTextAssetIndex

DEFAULT_TABLES_BUNDLE_REL = "11_tables/11_tables_base.ab"


class CsvSourceError(SourceError):
    """A CSV table could not be loaded or looked up."""


def parse_bool(value: Optional[str]) -> bool:
    """Interpret the mixed TRUE/FALSE/true/false/0/1 CSV booleans."""
    if value is None:
        return False
    return str(value).strip().lower() in ("true", "1", "yes")


def _parse_csv(name: str, text: str) -> "CsvTable":
    if text.startswith("\ufeff"):
        text = text.lstrip("\ufeff")
    reader = csv.reader(io.StringIO(text, newline=""))
    try:
        raw_rows = list(reader)
    except csv.Error as exc:
        raise CsvSourceError(f"CSV '{name}' parse error: {exc}") from exc
    raw_rows = [r for r in raw_rows if any(cell != "" for cell in r)]
    if not raw_rows:
        return CsvTable(name=name, header=(), rows=[])
    header = [h.strip() for h in raw_rows[0]]
    if not header or not any(header):
        raise CsvSourceError(f"CSV '{name}' has an empty header row")
    rows: list[dict[str, str]] = []
    width = len(header)
    for raw in raw_rows[1:]:
        if len(raw) < width:
            raw = raw + [""] * (width - len(raw))
        row = {header[i]: raw[i] for i in range(width)}
        rows.append(row)
    return CsvTable(name=name, header=tuple(header), rows=rows)


@dataclass
class CsvTable:
    """Parsed CSV table: header + dict rows (values remain raw strings)."""

    name: str
    header: tuple[str, ...]
    rows: list[dict[str, str]]
    _by_id: Optional[dict[str, dict[str, str]]] = field(
        default=None, repr=False, compare=False
    )

    @property
    def columns(self) -> tuple[str, ...]:
        return self.header

    @property
    def row_count(self) -> int:
        return len(self.rows)

    def has_column(self, column: str) -> bool:
        return column in self.header

    def column(self, column: str) -> list[str]:
        if column not in self.header:
            raise CsvSourceError(
                f"CSV '{self.name}' has no column '{column}' "
                f"(columns: {', '.join(self.header[:12])}...)"
            )
        return [row.get(column, "") for row in self.rows]

    def iter_rows(self) -> Iterator[dict[str, str]]:
        return iter(self.rows)

    def get_by_id(self, row_id: object) -> Optional[dict[str, str]]:
        """Lookup by the conventional ``Id`` column (string-compared)."""
        if self._by_id is None:
            if "Id" not in self.header:
                raise CsvSourceError(
                    f"CSV '{self.name}' has no 'Id' column for lookup"
                )
            self._by_id = {row.get("Id", ""): row for row in self.rows}
        return self._by_id.get(str(row_id))

    def to_preview(self, limit: int = 3) -> dict:
        return {
            "name": self.name,
            "rows": self.row_count,
            "header": list(self.header[:12]),
            "sample": self.rows[:limit],
        }


def parse_csv_text(name: str, text: str) -> CsvTable:
    """Parse CSV text (BOM + CRLF tolerant) into a :class:`CsvTable`."""
    return _parse_csv(name, text)


class TablesCsvSource:
    """Lazy access to all CSV tables from a bundle or an extracted directory."""

    def __init__(
        self,
        ab_path: Path | str | None = None,
        csv_dir: Path | str | None = None,
    ) -> None:
        if (ab_path is None) == (csv_dir is None):
            raise CsvSourceError(
                "TablesCsvSource requires exactly one of ab_path or csv_dir"
            )
        self._ab_path = Path(ab_path) if ab_path is not None else None
        self._csv_dir = Path(csv_dir) if csv_dir is not None else None
        self._index: Optional[AbTextAssetIndex] = None
        self._dir_names: dict[str, Path] = {}
        self._cache: dict[str, CsvTable] = {}
        if self._csv_dir is not None:
            if not self._csv_dir.is_dir():
                raise CsvSourceError(f"CSV directory not found: {self._csv_dir}")
            for p in sorted(self._csv_dir.iterdir()):
                if p.is_file():
                    name = p.stem if p.suffix.lower() in (".csv", ".txt") else p.name
                    self._dir_names[name] = p

    @classmethod
    def from_ab(cls, ab_path: Path | str) -> "TablesCsvSource":
        return cls(ab_path=ab_path)

    @classmethod
    def from_dir(cls, csv_dir: Path | str) -> "TablesCsvSource":
        return cls(csv_dir=csv_dir)

    def _ensure_ab(self) -> AbTextAssetIndex:
        if self._index is None:
            assert self._ab_path is not None
            self._index = AbTextAssetIndex(self._ab_path)
        return self._index

    def table_names(self) -> list[str]:
        if self._csv_dir is not None:
            return sorted(self._dir_names)
        return self._ensure_ab().names()

    def has_table(self, name: str) -> bool:
        if self._csv_dir is not None:
            return name in self._dir_names
        return name in self._ensure_ab()

    def get(self, name: str) -> CsvTable:
        cached = self._cache.get(name)
        if cached is not None:
            return cached
        if self._csv_dir is not None:
            path = self._dir_names.get(name)
            if path is None:
                raise CsvSourceError(
                    f"CSV table '{name}' not found in {self._csv_dir} "
                    f"({len(self._dir_names)} tables available)"
                )
            try:
                text = path.read_text(encoding="utf-8-sig")
            except OSError as exc:
                raise CsvSourceError(f"cannot read CSV {path}: {exc}") from exc
        else:
            index = self._ensure_ab()
            try:
                raw = index.read_bytes(name)
            except SourceError as exc:
                raise CsvSourceError(
                    f"CSV table '{name}' not found in {self._ab_path}: {exc}"
                ) from exc
            try:
                text = raw.decode("utf-8-sig")
            except UnicodeDecodeError as exc:
                raise CsvSourceError(
                    f"CSV table '{name}' is not valid UTF-8: {exc}"
                ) from exc
        table = parse_csv_text(name, text)
        self._cache[name] = table
        return table

    def lookup(self, table_name: str, row_id: object) -> Optional[dict[str, str]]:
        return self.get(table_name).get_by_id(row_id)

    def stats(self) -> dict:
        return {
            "source": str(self._ab_path or self._csv_dir),
            "kind": "ab" if self._ab_path is not None else "directory",
            "tables": len(self.table_names()),
        }


__all__ = [
    "CsvSourceError",
    "CsvTable",
    "TablesCsvSource",
    "parse_bool",
    "parse_csv_text",
    "DEFAULT_TABLES_BUNDLE_REL",
]
