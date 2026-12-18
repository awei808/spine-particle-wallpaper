"""Read-only access to a SoulTide resource root (version.json + APK manifest).

The resource directory is treated as strictly read-only by the pipeline.
``restore`` is the single mutation operation; its CLI is dry-run unless
``--apply`` is passed explicitly, and it never overwrites an existing file.
"""

from __future__ import annotations

import hashlib
import json
import shutil
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable, Optional

from ..errors import SourceError

MANIFEST_FILENAME = "version.json"
ASSET_MAP_FILENAME = "assetMap.clv"
DEFAULT_APK_PREFIX = "assets/Android/"
VERSION_EPOCH = 800000000000000000
_HASH_CHUNK = 1024 * 1024


def _normalize_rel_path(rel: str) -> str:
    """Normalize a manifest-relative POSIX path and reject traversal."""
    rel = rel.replace("\\", "/").strip()
    while rel.startswith("./"):
        rel = rel[2:]
    if not rel or rel.startswith("/") or rel.startswith("~"):
        raise SourceError(f"invalid relative path in manifest: {rel!r}")
    parts = [p for p in rel.split("/") if p not in ("", ".")]
    if any(p == ".." for p in parts):
        raise SourceError(f"path traversal rejected in manifest: {rel!r}")
    return "/".join(parts)


def md5_file(path: Path | str, chunk_size: int = _HASH_CHUNK) -> str:
    """Streaming MD5 (uppercase hex), matching the manifest's Md5 field."""
    digest = hashlib.md5()
    with open(path, "rb") as fh:
        while True:
            chunk = fh.read(chunk_size)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest().upper()


@dataclass(frozen=True)
class BundleEntry:
    """One row of ``version.json`` -> ``AssetBundleList``."""

    name: str
    relative_path: str
    variant: str = ""
    length: int = 0
    md5: str = ""
    last_write_time: str = ""
    last_write_time_second: Optional[int] = None
    tags: tuple[int, ...] = ()

    @property
    def version(self) -> Optional[int]:
        """Resource version derived from LastWriteTimeSecond (or None)."""
        if self.last_write_time_second is None:
            return None
        delta = self.last_write_time_second - VERSION_EPOCH
        # The convention is documented in PLAN §1.1 / the unpack skill; values
        # far outside a plausible version range are left raw.
        return delta if 0 <= delta < 1_000_000 else self.last_write_time_second

    @property
    def md5_upper(self) -> str:
        return self.md5.strip().upper()

    def to_dict(self) -> dict:
        return {
            "name": self.name,
            "relative_path": self.relative_path,
            "variant": self.variant,
            "length": self.length,
            "md5": self.md5,
            "version": self.version,
        }

    @classmethod
    def from_dict(cls, raw: object, index: int = 0) -> "BundleEntry":
        if not isinstance(raw, dict):
            raise SourceError(
                f"version.json AssetBundleList[{index}] is not an object"
            )
        name = raw.get("Name")
        rel = raw.get("RelativePath") or name
        if not isinstance(name, str) or not name.strip():
            raise SourceError(f"version.json AssetBundleList[{index}] has no Name")
        if not isinstance(rel, str) or not rel.strip():
            raise SourceError(
                f"version.json AssetBundleList[{index}] ({name}) has no RelativePath"
            )
        variant = raw.get("Variant") or ""
        if not isinstance(variant, str):
            variant = str(variant)
        length = raw.get("Length", 0)
        try:
            length = int(length or 0)
        except (TypeError, ValueError):
            raise SourceError(
                f"version.json entry {name!r} has invalid Length {length!r}"
            )
        md5 = raw.get("Md5") or ""
        if not isinstance(md5, str):
            md5 = str(md5)
        last_write = raw.get("LastWriteTime") or ""
        last_write_sec = raw.get("LastWriteTimeSecond")
        if last_write_sec is not None:
            try:
                last_write_sec = int(last_write_sec)
            except (TypeError, ValueError):
                last_write_sec = None
        tags_raw = raw.get("Tags") or []
        tags = tuple(int(t) for t in tags_raw if isinstance(t, (int, float))) if isinstance(tags_raw, (list, tuple)) else ()
        return cls(
            name=name.strip(),
            relative_path=_normalize_rel_path(rel),
            variant=variant,
            length=length,
            md5=md5,
            last_write_time=str(last_write),
            last_write_time_second=last_write_sec,
            tags=tags,
        )


@dataclass
class DiskReport:
    total: int
    present: int
    missing: int
    missing_bytes: int
    missing_names: list[str]
    missing_by_version: dict[str, int]
    missing_entries: list[BundleEntry] = field(repr=False)
    size_mismatches: list[dict] = field(default_factory=list)

    def to_dict(self) -> dict:
        return {
            "total": self.total,
            "present": self.present,
            "missing": self.missing,
            "missing_bytes": self.missing_bytes,
            "missing_names": self.missing_names,
            "missing_by_version": self.missing_by_version,
            "size_mismatches": self.size_mismatches,
        }


@dataclass
class ApkEntryResult:
    name: str
    relative_path: str
    member: Optional[str]
    found: bool
    length_ok: Optional[bool]
    md5_ok: Optional[bool]
    expected_size: int
    actual_size: Optional[int]

    def to_dict(self) -> dict:
        return {
            "name": self.name,
            "relative_path": self.relative_path,
            "member": self.member,
            "found": self.found,
            "length_ok": self.length_ok,
            "md5_ok": self.md5_ok,
            "expected_size": self.expected_size,
            "actual_size": self.actual_size,
        }


@dataclass
class ApkReport:
    apk_path: str
    prefix: str
    checked: int
    found: int
    not_found: list[str]
    size_mismatches: list[str]
    md5_mismatches: list[str]
    results: list[ApkEntryResult] = field(repr=False)

    def to_dict(self) -> dict:
        return {
            "apk_path": self.apk_path,
            "prefix": self.prefix,
            "checked": self.checked,
            "found": self.found,
            "not_found": self.not_found,
            "size_mismatches": self.size_mismatches,
            "md5_mismatches": self.md5_mismatches,
        }


@dataclass
class RestoreReport:
    apk_path: str
    root: str
    prefix: str
    dry_run: bool
    planned: int
    planned_bytes: int
    written: int
    skipped_existing: list[str]
    failed: list[str]

    def to_dict(self) -> dict:
        return {
            "apk_path": self.apk_path,
            "root": self.root,
            "prefix": self.prefix,
            "dry_run": self.dry_run,
            "planned": self.planned,
            "planned_bytes": self.planned_bytes,
            "written": self.written,
            "skipped_existing": self.skipped_existing,
            "failed": self.failed,
        }


class ResourceRoot:
    """Parsed ``version.json`` manifest + read-only disk helpers."""

    def __init__(self, root: Path | str, manifest_path: Path | str | None = None):
        self.root = Path(root)
        if not self.root.exists():
            raise SourceError(f"resource root does not exist: {self.root}")
        if not self.root.is_dir():
            raise SourceError(f"resource root is not a directory: {self.root}")
        self.manifest_path = (
            Path(manifest_path) if manifest_path is not None else self.root / MANIFEST_FILENAME
        )
        if not self.manifest_path.is_file():
            raise SourceError(f"version.json not found under {self.root}")
        try:
            data = json.loads(self.manifest_path.read_text(encoding="utf-8-sig"))
        except json.JSONDecodeError as exc:
            raise SourceError(
                f"invalid JSON in {self.manifest_path}: {exc.msg} "
                f"(line {exc.lineno}:{exc.colno})"
            ) from exc
        except OSError as exc:
            raise SourceError(f"cannot read {self.manifest_path}: {exc}") from exc
        if not isinstance(data, dict):
            raise SourceError(f"{self.manifest_path}: top-level JSON must be an object")
        raw_list = data.get("AssetBundleList")
        if not isinstance(raw_list, list):
            raise SourceError(
                f"{self.manifest_path}: missing AssetBundleList array"
            )
        entries: list[BundleEntry] = []
        skipped = 0
        for idx, raw in enumerate(raw_list):
            try:
                entries.append(BundleEntry.from_dict(raw, idx))
            except SourceError:
                # A single malformed entry is skipped and surfaced via meta.
                skipped += 1
        self.entries = entries
        self.by_name = {e.name: e for e in entries}
        variants = data.get("AssetBundleVariantList") or []
        self.meta = {
            "game_version": str(data.get("ApplicableGameVersion", "")),
            "resource_version": data.get("InternalResourceVersion"),
            "is_encrypt": bool(data.get("isEncrypt", False)),
            "encrypt_key": data.get("EncryptKey"),
            "entries_total": len(entries),
            "entries_skipped": skipped,
            "variant_list": variants if isinstance(variants, list) else [],
        }

    def path_for(self, entry: BundleEntry) -> Path:
        rel = _normalize_rel_path(entry.relative_path)
        path = self.root / Path(*rel.split("/"))
        if not path.exists() and entry.variant and not rel.endswith("." + entry.variant):
            alt = self.root / Path(*f"{rel}.{entry.variant}".split("/"))
            if alt.exists():
                return alt
        return path

    def entry_for(self, name: str) -> Optional[BundleEntry]:
        entry = self.by_name.get(name)
        if entry is not None:
            return entry
        for candidate in self.entries:
            if candidate.relative_path == name:
                return candidate
        return None

    def disk_report(self) -> DiskReport:
        missing: list[BundleEntry] = []
        size_mismatches: list[dict] = []
        present = 0
        for entry in self.entries:
            path = self.path_for(entry)
            if path.is_file():
                present += 1
                try:
                    actual_size = path.stat().st_size
                except OSError:
                    actual_size = None
                if actual_size is not None and entry.length and actual_size != entry.length:
                    size_mismatches.append(
                        {
                            "name": entry.name,
                            "expected": entry.length,
                            "actual": actual_size,
                        }
                    )
            else:
                missing.append(entry)
        by_version: dict[str, int] = {}
        for entry in missing:
            key = str(entry.version if entry.version is not None else "unknown")
            by_version[key] = by_version.get(key, 0) + 1
        ordered_versions = dict(
            sorted(by_version.items(), key=lambda kv: (-kv[1], kv[0]))
        )
        return DiskReport(
            total=len(self.entries),
            present=present,
            missing=len(missing),
            missing_bytes=sum(e.length for e in missing),
            missing_names=[e.name for e in missing],
            missing_by_version=ordered_versions,
            missing_entries=missing,
            size_mismatches=size_mismatches,
        )

    def present_bundle_names(self) -> set[str]:
        """Bundle names (manifest Name and RelativePath) currently on disk."""
        present: set[str] = set()
        for entry in self.entries:
            if self.path_for(entry).is_file():
                present.add(entry.name)
                present.add(entry.relative_path)
        return present

    def verify_entry_md5(self, entry: BundleEntry) -> tuple[bool, str]:
        path = self.path_for(entry)
        if not path.is_file():
            return False, f"missing: {entry.name}"
        try:
            actual = md5_file(path)
        except OSError as exc:
            return False, f"read error: {exc}"
        if entry.md5_upper and actual != entry.md5_upper:
            return False, f"md5 mismatch: expected {entry.md5_upper}, got {actual}"
        return True, "ok"

    def verify_present_md5(
        self, limit: int | None = None, max_bytes: int | None = None
    ) -> dict:
        """Verify MD5 for present entries (optionally bounded for quick checks)."""
        checked = 0
        mismatches: list[dict] = []
        errors: list[str] = []
        for entry in self.entries:
            path = self.path_for(entry)
            if not path.is_file():
                continue
            if max_bytes is not None and entry.length > max_bytes:
                continue
            ok, detail = self.verify_entry_md5(entry)
            checked += 1
            if not ok:
                if detail.startswith("md5 mismatch"):
                    mismatches.append({"name": entry.name, "detail": detail})
                else:
                    errors.append(f"{entry.name}: {detail}")
            if limit is not None and checked >= limit:
                break
        return {
            "checked": checked,
            "mismatches": mismatches,
            "errors": errors,
        }


def _detect_apk_prefix(
    archive: zipfile.ZipFile, entries: Iterable[BundleEntry]
) -> str:
    names = set(archive.namelist())
    for entry in entries:
        rel = entry.relative_path
        direct = DEFAULT_APK_PREFIX + rel
        if direct in names:
            return DEFAULT_APK_PREFIX
        suffix = "/" + rel
        matches = sorted(n for n in names if n.endswith(suffix) and n.startswith("assets/"))
        if matches:
            return matches[0][: -len(rel)]
    return DEFAULT_APK_PREFIX


def inspect_apk(
    apk_path: Path | str,
    entries: Iterable[BundleEntry],
    apk_prefix: str | None = None,
    verify_md5: bool = False,
    limit: int | None = None,
) -> ApkReport:
    """Read-only check of manifest entries inside an APK's zip central directory."""
    path = Path(apk_path)
    if not path.is_file():
        raise SourceError(f"APK not found: {path}")
    entry_list = list(entries)
    if limit is not None:
        entry_list = entry_list[: max(0, limit)]
    try:
        archive = zipfile.ZipFile(path, "r")
    except (OSError, zipfile.BadZipFile) as exc:
        raise SourceError(f"cannot open APK {path}: {exc}") from exc
    with archive:
        prefix = apk_prefix
        if prefix is None:
            prefix = _detect_apk_prefix(archive, entry_list)
        if prefix and not prefix.endswith("/"):
            prefix += "/"
        prefix = prefix or ""
        name_set = set(archive.namelist())
        results: list[ApkEntryResult] = []
        not_found: list[str] = []
        size_mismatches: list[str] = []
        md5_mismatches: list[str] = []
        for entry in entry_list:
            member = prefix + entry.relative_path
            if member not in name_set:
                not_found.append(entry.name)
                results.append(
                    ApkEntryResult(
                        entry.name,
                        entry.relative_path,
                        member,
                        False,
                        None,
                        None,
                        entry.length,
                        None,
                    )
                )
                continue
            info = archive.getinfo(member)
            actual_size = info.file_size
            length_ok = (not entry.length) or actual_size == entry.length
            if not length_ok:
                size_mismatches.append(entry.name)
            md5_ok: Optional[bool] = None
            if verify_md5 and entry.md5_upper:
                digest = hashlib.md5()
                with archive.open(member, "r") as fh:
                    while True:
                        chunk = fh.read(_HASH_CHUNK)
                        if not chunk:
                            break
                        digest.update(chunk)
                md5_ok = digest.hexdigest().upper() == entry.md5_upper
                if not md5_ok:
                    md5_mismatches.append(entry.name)
            results.append(
                ApkEntryResult(
                    entry.name,
                    entry.relative_path,
                    member,
                    True,
                    length_ok,
                    md5_ok,
                    entry.length,
                    actual_size,
                )
            )
        return ApkReport(
            apk_path=str(path),
            prefix=prefix,
            checked=len(entry_list),
            found=sum(1 for r in results if r.found),
            not_found=not_found,
            size_mismatches=size_mismatches,
            md5_mismatches=md5_mismatches,
            results=results,
        )


def restore_plan(
    root: ResourceRoot,
    apk_path: Path | str,
    apk_prefix: str | None = None,
    verify_md5: bool = False,
    limit: int | None = None,
) -> tuple[ApkReport, list[BundleEntry]]:
    """Inspect which missing manifest bundles exist in the APK (no writes)."""
    disk = root.disk_report()
    missing = disk.missing_entries
    if limit is not None:
        missing = missing[: max(0, limit)]
    report = inspect_apk(
        apk_path, missing, apk_prefix=apk_prefix, verify_md5=verify_md5
    )
    found_names = {r.name for r in report.results if r.found and r.length_ok}
    if verify_md5:
        found_names &= {
            r.name for r in report.results if r.md5_ok is not False
        }
    plan = [e for e in missing if e.name in found_names]
    return report, plan


def apply_restore(
    root: ResourceRoot,
    apk_path: Path | str,
    entries: Iterable[BundleEntry],
    apk_prefix: str | None = None,
    verify_md5: bool = True,
) -> RestoreReport:
    """Copy missing bundles from the APK into the resource root.

    Safety rules (PLAN §5.2): only missing destinations are written, existing
    files are never overwritten, each write is atomic (``.part`` + replace),
    and MD5/size are verified before the temporary file is promoted.
    """
    path = Path(apk_path)
    if not path.is_file():
        raise SourceError(f"APK not found: {path}")
    entry_list = list(entries)
    skipped_existing: list[str] = []
    failed: list[str] = []
    written = 0
    planned_bytes = sum(e.length for e in entry_list)
    with zipfile.ZipFile(path, "r") as archive:
        prefix = apk_prefix
        if prefix is None:
            prefix = _detect_apk_prefix(archive, entry_list)
        if prefix and not prefix.endswith("/"):
            prefix += "/"
        prefix = prefix or ""
        name_set = set(archive.namelist())
        for entry in entry_list:
            dest = root.path_for(entry)
            if dest.exists():
                skipped_existing.append(entry.name)
                continue
            member = prefix + entry.relative_path
            if member not in name_set:
                failed.append(f"{entry.name}: not in APK ({member})")
                continue
            info = archive.getinfo(member)
            if entry.length and info.file_size != entry.length:
                failed.append(
                    f"{entry.name}: size mismatch in APK "
                    f"(expected {entry.length}, got {info.file_size})"
                )
                continue
            tmp = dest.with_name(dest.name + ".restore.part")
            try:
                dest.parent.mkdir(parents=True, exist_ok=True)
                digest = hashlib.md5()
                with archive.open(member, "r") as src, open(tmp, "wb") as out:
                    while True:
                        chunk = src.read(_HASH_CHUNK)
                        if not chunk:
                            break
                        digest.update(chunk)
                        out.write(chunk)
                if verify_md5 and entry.md5_upper and digest.hexdigest().upper() != entry.md5_upper:
                    raise SourceError(
                        f"md5 mismatch: expected {entry.md5_upper}, "
                        f"got {digest.hexdigest().upper()}"
                    )
                if entry.length and tmp.stat().st_size != entry.length:
                    raise SourceError(
                        f"size mismatch after extract: {tmp.stat().st_size}"
                    )
                if dest.exists():
                    skipped_existing.append(entry.name)
                    tmp.unlink(missing_ok=True)
                    continue
                tmp.replace(dest)
                written += 1
            except Exception as exc:  # noqa: BLE001 - report per-entry failure
                try:
                    tmp.unlink(missing_ok=True)
                except OSError:
                    pass
                failed.append(f"{entry.name}: {exc}")
    return RestoreReport(
        apk_path=str(path),
        root=str(root.root),
        prefix=prefix,
        dry_run=False,
        planned=len(entry_list),
        planned_bytes=planned_bytes,
        written=written,
        skipped_existing=skipped_existing,
        failed=failed,
    )


def copy_file_atomic(src: Path | str, dest: Path | str) -> None:
    """Small helper used by tests/tools to write derived files atomically."""
    src_path, dest_path = Path(src), Path(dest)
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest_path.with_name(dest_path.name + ".tmp")
    shutil.copyfile(src_path, tmp)
    tmp.replace(dest_path)
