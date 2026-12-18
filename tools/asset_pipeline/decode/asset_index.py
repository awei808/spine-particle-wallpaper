"""SQLite resource index (P0: manifest + assetMap; P1 extends with objects).

Creates ``work/asset-cache/index.sqlite`` with:

* ``meta(key, value)``      schema / versions / generated_at
* ``bundles(...)``          one row per ``version.json`` AssetBundleList entry
                            + present / actual_size on disk
* ``assets(...)``           streamed rows from ``assetMap.clv`` (asset -> bundle
                            and dependency bundle list)

No game assets are copied; only metadata is indexed.
"""

from __future__ import annotations

import json
import os
import sqlite3
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from .. import PIPELINE_VERSION
from ..errors import SourceError
from ..sources.asset_map import AssetMapReader
from ..sources.resource_root import ResourceRoot

_BATCH = 2000


@dataclass
class IndexReport:
    db_path: str
    catalog_path: Optional[str]
    manifest_total: int
    manifest_present: int
    manifest_missing: int
    missing_bytes: int
    missing_by_version: dict
    size_mismatches: int
    asset_map_rows: int
    asset_map_malformed: int
    catalog_skins: Optional[int]
    catalog_warnings: Optional[int]
    warnings: list[str]

    def to_dict(self) -> dict:
        return {
            "db_path": self.db_path,
            "catalog_path": self.catalog_path,
            "manifest_total": self.manifest_total,
            "manifest_present": self.manifest_present,
            "manifest_missing": self.manifest_missing,
            "missing_bytes": self.missing_bytes,
            "missing_by_version": self.missing_by_version,
            "size_mismatches": self.size_mismatches,
            "asset_map_rows": self.asset_map_rows,
            "asset_map_malformed": self.asset_map_malformed,
            "catalog_skins": self.catalog_skins,
            "catalog_warnings": self.catalog_warnings,
            "warnings": self.warnings,
        }


def write_json_atomic(path: Path | str, data: object) -> Path:
    """Write UTF-8 JSON via a sibling temp file + replace."""
    out = Path(path)
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(out.name + ".tmp")
    try:
        tmp.write_text(
            json.dumps(data, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        os.replace(tmp, out)
    except Exception:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        raise
    return out


def build_index(
    root: ResourceRoot,
    out_db: Path | str,
    asset_map_path: Path | str,
    catalog: Optional[dict] = None,
    catalog_out: Path | str | None = None,
) -> IndexReport:
    """Build the sqlite index + optionally write the catalog JSON."""
    out_path = Path(out_db)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = out_path.with_name(out_path.name + ".tmp")
    try:
        tmp_path.unlink(missing_ok=True)
    except OSError:
        pass

    disk = root.disk_report()
    reader = AssetMapReader(asset_map_path)
    warnings: list[str] = []

    conn: Optional[sqlite3.Connection] = None
    try:
        conn = sqlite3.connect(str(tmp_path))
        cur = conn.cursor()
        cur.executescript(
            """
            CREATE TABLE meta (
                key TEXT PRIMARY KEY,
                value TEXT
            );
            CREATE TABLE bundles (
                name TEXT PRIMARY KEY,
                relative_path TEXT NOT NULL,
                variant TEXT,
                length INTEGER,
                md5 TEXT,
                version INTEGER,
                present INTEGER NOT NULL,
                actual_size INTEGER
            );
            CREATE TABLE assets (
                asset_name TEXT NOT NULL,
                bundle TEXT NOT NULL,
                variant TEXT,
                dependence_list TEXT,
                dep_bundles TEXT
            );
            CREATE INDEX idx_bundles_relative_path ON bundles(relative_path);
            CREATE INDEX idx_assets_bundle ON assets(bundle);
            CREATE INDEX idx_assets_name ON assets(asset_name);
            """
        )

        meta = {
            "schema": "1",
            "pipeline_version": PIPELINE_VERSION,
            "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "source_name": root.root.name,
            "game_version": root.meta.get("game_version", ""),
            "resource_version": str(root.meta.get("resource_version", "")),
            "encrypt_key": str(root.meta.get("encrypt_key", "")),
            "manifest_entries_total": str(disk.total),
            "manifest_present": str(disk.present),
            "manifest_missing": str(disk.missing),
            "manifest_missing_bytes": str(disk.missing_bytes),
            "manifest_entries_skipped": str(root.meta.get("entries_skipped", 0)),
            "asset_map_source": Path(asset_map_path).name,
        }
        cur.executemany(
            "INSERT INTO meta(key, value) VALUES (?, ?)", list(meta.items())
        )

        bundle_rows = []
        for entry in root.entries:
            path = root.path_for(entry)
            present = path.is_file()
            actual_size = None
            if present:
                try:
                    actual_size = path.stat().st_size
                except OSError as exc:
                    warnings.append(f"cannot stat {entry.name}: {exc}")
            bundle_rows.append(
                (
                    entry.name,
                    entry.relative_path,
                    entry.variant,
                    entry.length,
                    entry.md5,
                    entry.version,
                    1 if present else 0,
                    actual_size,
                )
            )
        cur.executemany(
            "INSERT INTO bundles(name, relative_path, variant, length, md5, version,"
            " present, actual_size) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            bundle_rows,
        )

        batch = []
        for row in reader.rows():
            batch.append(
                (
                    row.name,
                    row.bundle,
                    row.variant,
                    row.dependence_list,
                    ",".join(row.dep_bundles),
                )
            )
            if len(batch) >= _BATCH:
                cur.executemany(
                    "INSERT INTO assets(asset_name, bundle, variant, dependence_list,"
                    " dep_bundles) VALUES (?, ?, ?, ?, ?)",
                    batch,
                )
                batch.clear()
        if batch:
            cur.executemany(
                "INSERT INTO assets(asset_name, bundle, variant, dependence_list,"
                " dep_bundles) VALUES (?, ?, ?, ?, ?)",
                batch,
            )
        conn.commit()
        cur.close()
        conn.close()
        conn = None
        os.replace(tmp_path, out_path)
    except Exception as exc:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        if isinstance(exc, SourceError):
            raise
        raise SourceError(f"failed to build index {out_path}: {exc}") from exc

    catalog_written: Optional[str] = None
    catalog_skins: Optional[int] = None
    catalog_warnings: Optional[int] = None
    if catalog is not None and catalog_out is not None:
        write_json_atomic(catalog_out, catalog)
        catalog_written = str(Path(catalog_out))
        catalog_skins = len(catalog.get("skins", []))
        catalog_warnings = len(catalog.get("warnings", []))
    elif catalog is not None:
        catalog_skins = len(catalog.get("skins", []))
        catalog_warnings = len(catalog.get("warnings", []))
    if disk.size_mismatches:
        warnings.append(
            f"{len(disk.size_mismatches)} bundle(s) have on-disk size != manifest Length"
        )
    if reader.malformed:
        warnings.append(f"{reader.malformed} malformed assetMap row(s) skipped")

    return IndexReport(
        db_path=str(out_path),
        catalog_path=catalog_written,
        manifest_total=disk.total,
        manifest_present=disk.present,
        manifest_missing=disk.missing,
        missing_bytes=disk.missing_bytes,
        missing_by_version=disk.missing_by_version,
        size_mismatches=len(disk.size_mismatches),
        asset_map_rows=reader.rows_seen,
        asset_map_malformed=reader.malformed,
        catalog_skins=catalog_skins,
        catalog_warnings=catalog_warnings,
        warnings=warnings,
    )


__all__ = ["IndexReport", "build_index", "write_json_atomic"]
