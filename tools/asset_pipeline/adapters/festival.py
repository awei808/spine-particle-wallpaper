"""Per-character festival greeting voices (Valentine / Qixi / Spring Festival / Christmas).

Festival greetings are **character-level** assets, not skin-level: every soul has
its own four ``CV/<Char>/<Char>_<Holiday>_Greet.ogg`` clips in
``06_sounds/cv/_<char>.ab`` and the four corresponding CV/Sound/I18N rows in the
game tables.  They are not referenced by the skin's
``CfgSoulSpineActionControlTable``, so the skin event builder never sees them.

The pipeline therefore keeps a separate, character-keyed cache::

    work/festival-voices/<Char>/
      manifest.json   # char aliases, voice rows (text/textTime/audio), source fingerprints
      voice/*.ogg     # four decoded/transcoded greeting clips

``festival-unpack`` fills the cache in bulk; ``project`` / ``batch`` merge the
character's four festival events (plus the audio files) into every generated
wallpaper unless an existing custom event already covers that holiday.

The event/format reference is the deployed S9/S8/S6 wallpapers (Valentine /
Qixi / Spring Festival / Christmas custom events with ``phase: "festival"``,
daily quota and the character's own subtitle text + voice basename).
"""

from __future__ import annotations

import copy
import json
import math
import os
import re
import shutil
import unicodedata
import uuid
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Optional

from .. import PIPELINE_VERSION
from ..decode import audio as audio_mod
from spine_particle_decoder.bundle_store import BundleStore
from ..errors import DependencyError, PipelineError
from ..sources.csv_source import TablesCsvSource
from ..sources.lua_source import I18NResolver, LuaTableRepository

FESTIVAL_SCHEMA = 1
FESTIVAL_MANIFEST = "manifest.json"
FESTIVAL_VOICES_DIR = "voice"
TABLES_AB_REL = "11_tables/11_tables_base.ab"

# Reference dates shared with the deployed S9/S8/S6 wallpapers and the events
# header docs.  Lunar dates drift every year; append the next year's date when
# it is known (Qixi = lunar 7/7, Spring Festival = lunar 1/1).
_QIXI_DATES = [
    "2026-08-19",
    "2027-08-08",
    "2028-08-26",
    "2029-08-16",
    "2030-08-05",
    "2031-08-24",
]
_SPRING_FESTIVAL_DATES = [
    "2026-02-17",
    "2027-02-06",
    "2028-01-26",
    "2029-02-13",
    "2030-02-03",
    "2031-01-23",
]

# Order matters: it is the event order used by the deployed reference wallpapers.
HOLIDAYS: tuple[dict[str, Any], ...] = (
    {
        "key": "valentine",
        "token": "Valentine",
        "display_name": "情人节问候",
        "event_id": "custom:valentine-greet",
        "priority": 50,
        "when": {"calendar": {"month": 2, "day": 14}},
        "note": "节日族：2 月 14 日回到壁纸时优先播（priority 50）；语音/念白取自游戏语音库，每天最多一次",
    },
    {
        "key": "qixi",
        "token": "Qixi",
        "display_name": "七夕问候",
        "event_id": "custom:qixi-greet",
        "priority": 50,
        "when": {"dates": list(_QIXI_DATES)},
        "note": "节日族：七夕=农历七月初七，公历逐年漂移 ⇒ 用 when.dates 列出（每年追加一行）；priority 50",
    },
    {
        "key": "spring-festival",
        "token": "SpringFestival",
        "display_name": "春节问候",
        "event_id": "custom:spring-festival-greet",
        "priority": 60,
        "when": {"dates": list(_SPRING_FESTIVAL_DATES)},
        "note": "节日族：春节=农历正月初一，用 when.dates 列出（每年追加一行）；priority 60",
    },
    {
        "key": "christmas",
        "token": "Christmas",
        "display_name": "圣诞问候",
        "event_id": "custom:christmas-greet",
        "priority": 50,
        "when": {"calendar": {"month": 12, "day": 25}},
        "note": "节日族：12 月 25 日回到壁纸时优先播（priority 50），每天最多一次",
    },
)

HOLIDAY_BY_KEY = {h["key"]: h for h in HOLIDAYS}
_HOLIDAY_BY_TOKEN = {h["token"].lower(): h for h in HOLIDAYS}

_SOUND_RE = re.compile(
    r"^CV/(?P<dir>[^/]+)/(?P<prefix>[^/]+)_(?P<token>Valentine|Qixi|SpringFestival|Christmas)_Greet\.ogg$",
    re.IGNORECASE,
)


def normalize_character_key(value: Any) -> str:
    """Normalize character names/keys for cross-table matching.

    Catalog ``EnglishName`` values occasionally differ from the CV folder/file
    prefix by punctuation/case (``Ruby·Rose`` vs ``RubyRose``, ``Qiyue`` vs
    ``QiYue``, ``yuu`` vs ``Yuu``) — compare them after NFKC + alnum folding.
    """
    if value is None:
        return ""
    text = unicodedata.normalize("NFKC", str(value)).lower()
    return re.sub(r"[^a-z0-9\u4e00-\u9fff]+", "", text)


def _as_int(value: Any) -> Optional[int]:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, str):
        try:
            return int(value.strip())
        except ValueError:
            return None
    return None


def load_festival_manifest(pkg_dir: Path | str) -> Optional[dict[str, Any]]:
    path = Path(pkg_dir) / FESTIVAL_MANIFEST
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except Exception:
        return None
    if not isinstance(data, dict):
        return None
    out = dict(data)
    out["_package_dir"] = str(Path(pkg_dir))
    return out


def _manifest_alias_norms(manifest: dict[str, Any]) -> set[str]:
    out: set[str] = set()
    for key in ("char_key", "english_name", "english_names"):
        val = manifest.get(key)
        if isinstance(val, list):
            for item in val:
                n = normalize_character_key(item)
                if n:
                    out.add(n)
        else:
            n = normalize_character_key(val)
            if n:
                out.add(n)
    return out


def _manifest_soul_ids(manifest: dict[str, Any]) -> set[str]:
    out: set[str] = set()
    raw = manifest.get("soul_ids")
    if isinstance(raw, list):
        for item in raw:
            if item is not None:
                out.add(str(item))
    sid = manifest.get("soul_id")
    if sid is not None:
        out.add(str(sid))
    return out


def find_festival_manifest_for_selected(
    selected: dict[str, Any], festival_dir: Path | str
) -> Optional[dict[str, Any]]:
    """Find a cached character package matching a catalog skin selection."""
    root = Path(festival_dir)
    if not root.is_dir() or not isinstance(selected, dict):
        return None
    wanted_norms = {
        normalize_character_key(selected.get("english_name")),
        normalize_character_key(selected.get("english_name_slug")),
    }
    wanted_norms.discard("")
    wanted_soul = str(selected.get("soul_id")) if selected.get("soul_id") is not None else ""
    fallback: Optional[dict[str, Any]] = None
    for pkg in sorted(root.iterdir()):
        if not pkg.is_dir() or pkg.name.startswith("."):
            continue
        manifest = load_festival_manifest(pkg)
        if manifest is None:
            continue
        if wanted_norms & _manifest_alias_norms(manifest):
            return manifest
        if wanted_soul and wanted_soul in _manifest_soul_ids(manifest):
            fallback = fallback or manifest
    return fallback


def validate_festival_package(
    pkg_dir: Path | str,
    *,
    root: Path | str | None = None,
    require_audio: bool = True,
) -> tuple[bool, str]:
    """Check a character festival package's manifest, files and source fingerprints."""
    pkg = Path(pkg_dir)
    raw_path = pkg / FESTIVAL_MANIFEST
    if not raw_path.is_file():
        return False, "manifest missing"
    try:
        manifest = json.loads(raw_path.read_text(encoding="utf-8-sig"))
    except Exception as exc:
        return False, f"manifest unreadable: {exc}"
    if not isinstance(manifest, dict):
        return False, "manifest is not an object"
    if manifest.get("schema") != FESTIVAL_SCHEMA:
        return False, f"schema mismatch: {manifest.get('schema')!r}"
    if manifest.get("pipeline_version") != PIPELINE_VERSION:
        return (
            False,
            f"pipeline version changed: {manifest.get('pipeline_version')!r} != {PIPELINE_VERSION!r}",
        )
    voices = manifest.get("voices")
    if not isinstance(voices, list) or not voices:
        return False, "voices missing"
    if require_audio and not manifest.get("audio_resolved"):
        return False, "audio was not extracted"
    for voice in voices:
        if not isinstance(voice, dict):
            continue
        rel = voice.get("file")
        if not rel:
            if require_audio:
                return False, f"voice {voice.get('holiday')!r} has no audio file"
            continue
        if not (pkg / str(rel)).is_file():
            return False, f"voice file missing: {rel}"
    root_raw = manifest.get("resource_root")
    source_files = manifest.get("source_files")
    check_root: Optional[Path] = None
    if root is not None and Path(root).is_dir():
        check_root = Path(root)
    elif isinstance(root_raw, str) and root_raw and Path(root_raw).is_dir():
        check_root = Path(root_raw)
    if check_root is not None and isinstance(source_files, dict):
        for rel, fp in source_files.items():
            if not isinstance(fp, dict):
                continue
            p = Path(rel)
            if not p.is_absolute():
                p = check_root / p
            try:
                st = p.stat()
            except OSError:
                continue  # source unavailable: cached package stays usable
            if int(fp.get("size", -1)) != int(st.st_size) or int(fp.get("mtime_ns", -1)) != int(st.st_mtime_ns):
                return False, f"source file changed: {rel}"
    return True, "ok"


def build_festival_characters(
    sound_rows: Iterable[dict[str, str]],
    cv_rows: Iterable[dict[str, str]],
    resolver: Optional[Any] = None,
    catalog: Optional[dict[str, Any]] = None,
) -> dict[str, dict[str, Any]]:
    """Join Sound/CV rows into per-character festival greeting records.

    Returns ``{char_key: {"char_key", "voices": {holiday: record}, ...}}``.
    """
    cv_by_sound: dict[str, list[dict[str, str]]] = defaultdict(list)
    for row in cv_rows:
        sid = str(row.get("SoundID") or "").strip()
        if sid:
            cv_by_sound[sid].append(row)

    matches: list[tuple[dict[str, str], re.Match[str], str, str]] = []
    raw_texts: list[Any] = []
    for row in sound_rows:
        fname = str(row.get("FileName") or "").strip()
        match = _SOUND_RE.match(fname)
        if not match:
            continue
        token = match.group("token").lower()
        if token not in _HOLIDAY_BY_TOKEN:
            continue
        sid = str(row.get("Id") or "").strip()
        holiday = _HOLIDAY_BY_TOKEN[token]["key"]
        matches.append((row, match, holiday, sid))
        for cv in cv_by_sound.get(sid, []):
            if cv.get("Text") not in (None, ""):
                raw_texts.append(cv.get("Text"))

    resolved: dict[Any, Optional[str]] = {}
    if raw_texts and resolver is not None:
        if hasattr(resolver, "resolve_many"):
            resolved = resolver.resolve_many(raw_texts)
        else:
            for raw in raw_texts:
                try:
                    resolved[raw] = resolver.resolve(raw)
                except Exception:
                    resolved[raw] = None

    chars: dict[str, dict[str, Any]] = {}
    for row, match, holiday, sid in matches:
        char_key = match.group("dir")
        file_name = str(row.get("FileName") or "")
        basename = file_name.replace("\\", "/").rsplit("/", 1)[-1]
        candidates = sorted(cv_by_sound.get(sid, []), key=lambda r: _as_int(r.get("Id")) or 0)
        chosen_cv: Optional[dict[str, str]] = None
        chosen_text: Optional[str] = None
        for cv in candidates:
            raw = cv.get("Text")
            if raw in resolved:
                text = resolved.get(raw)
            elif isinstance(raw, str) and raw and not raw.startswith("\x01"):
                text = raw
            else:
                text = None
            if isinstance(text, str):
                text = text.strip()
                if text and text != "空":
                    chosen_cv, chosen_text = cv, text
                    break
        if chosen_cv is None and candidates:
            chosen_cv = candidates[0]
            chosen_text = ""
        if chosen_cv is None:
            continue
        cv_id = _as_int(chosen_cv.get("Id"))
        sound_id = _as_int(sid)
        entry = {
            "holiday": holiday,
            "token": match.group("token"),
            "sound_id": sound_id if sound_id is not None else sid,
            "cv_id": cv_id if cv_id is not None else chosen_cv.get("Id"),
            "file_name": file_name,
            "basename": basename,
            "text": chosen_text or "",
            "cv_text_time": _as_int(chosen_cv.get("TextTime")) or 0,
            "sound_name": str(row.get("SoundName") or ""),
        }
        char = chars.setdefault(
            char_key,
            {
                "char_key": char_key,
                "voices": {},
                "soul_ids": [],
                "english_names": [char_key],
                "display_names": [],
            },
        )
        char["voices"].setdefault(holiday, entry)

    # Attach catalog character aliases (soul ids / localized names / EnglishName).
    if isinstance(catalog, dict):
        by_norm: dict[str, str] = {normalize_character_key(key): key for key in chars}
        for sid, soul in sorted((catalog.get("souls") or {}).items()):
            if not isinstance(soul, dict):
                continue
            norm = normalize_character_key(soul.get("english_name"))
            char_key = by_norm.get(norm)
            if not char_key:
                continue
            char = chars[char_key]
            soul_id = _as_int(sid)
            if soul_id is not None and soul_id not in char["soul_ids"]:
                char["soul_ids"].append(soul_id)
            en = soul.get("english_name")
            if isinstance(en, str) and en and en not in char["english_names"]:
                char["english_names"].append(en)
            name = soul.get("name")
            if isinstance(name, str) and name and name not in char["display_names"]:
                char["display_names"].append(name)
    return chars


def discover_festival_characters(
    root: Path | str,
    repo: LuaTableRepository,
    catalog: Optional[dict[str, Any]] = None,
) -> dict[str, dict[str, Any]]:
    """Read Sound/CV tables from the game resources and discover festival voices."""
    root_path = Path(root)
    tables_ab = root_path / TABLES_AB_REL
    if not tables_ab.is_file():
        raise PipelineError(f"tables bundle not found: {tables_ab}")
    table_src = TablesCsvSource.from_ab(tables_ab)
    sound_rows = table_src.get("Sound").rows
    cv_rows = table_src.get("CV").rows
    resolver = I18NResolver(repo)
    return build_festival_characters(sound_rows, cv_rows, resolver, catalog)


def find_festival_character(
    chars: dict[str, dict[str, Any]], selected: dict[str, Any]
) -> Optional[dict[str, Any]]:
    wanted = {
        normalize_character_key(selected.get("english_name")),
        normalize_character_key(selected.get("english_name_slug")),
    }
    wanted.discard("")
    for char in chars.values():
        norms = {
            normalize_character_key(char.get("char_key")),
            *{normalize_character_key(x) for x in (char.get("english_names") or [])},
        }
        if wanted & norms:
            return char
    soul_id = str(selected.get("soul_id")) if selected.get("soul_id") is not None else ""
    if soul_id:
        for char in chars.values():
            if soul_id in {str(x) for x in (char.get("soul_ids") or [])}:
                return char
    return None


def filter_festival_characters(
    chars: dict[str, dict[str, Any]],
    catalog: Optional[dict[str, Any]],
    only: Optional[str],
) -> list[dict[str, Any]]:
    """Filter discovered characters by ``--only`` (skin slug / character name / char key)."""
    all_chars = [chars[k] for k in sorted(chars)]
    if not only:
        return all_chars
    text = str(only).strip()
    lower = text.lower()
    wanted_norms: set[str] = {normalize_character_key(text)}
    wanted_soul_ids: set[str] = set()
    if isinstance(catalog, dict):
        try:
            from ..sources.catalog import find_skins

            for skin in find_skins(catalog, text):
                n = normalize_character_key(skin.get("english_name"))
                if n:
                    wanted_norms.add(n)
                if skin.get("soul_id") is not None:
                    wanted_soul_ids.add(str(skin.get("soul_id")))
        except Exception:
            pass
    out: list[dict[str, Any]] = []
    for char in all_chars:
        char_norms = {
            normalize_character_key(char.get("char_key")),
            *{normalize_character_key(x) for x in (char.get("english_names") or [])},
            *{normalize_character_key(x) for x in (char.get("display_names") or [])},
        }
        hay = [
            str(char.get("char_key") or ""),
            *(char.get("english_names") or []),
            *(char.get("display_names") or []),
        ]
        if wanted_norms & char_norms:
            out.append(char)
            continue
        if wanted_soul_ids and wanted_soul_ids & {str(x) for x in (char.get("soul_ids") or [])}:
            out.append(char)
            continue
        if any(
            lower in str(item).lower()
            or normalize_character_key(item) == normalize_character_key(text)
            for item in hay
        ):
            out.append(char)
    return out


def _sorted_voice_entries(char: dict[str, Any]) -> list[tuple[dict[str, Any], dict[str, Any]]]:
    voices = char.get("voices") or {}
    pairs: list[tuple[dict[str, Any], dict[str, Any]]] = []
    for defn in HOLIDAYS:
        voice = voices.get(defn["key"])
        if isinstance(voice, dict):
            pairs.append((defn, voice))
    return pairs


def _source_files_for(
    root: Path,
    entries: Iterable[tuple[str, Path | str]],
) -> dict[str, dict[str, int]]:
    out: dict[str, dict[str, int]] = {}
    root_resolved = root.resolve()
    for rel, raw_path in entries:
        p = Path(raw_path)
        try:
            st = p.stat()
        except OSError:
            continue
        key = rel
        try:
            key = p.resolve().relative_to(root_resolved).as_posix()
        except Exception:
            key = rel
        out[key] = {"size": int(st.st_size), "mtime_ns": int(st.st_mtime_ns)}
    return out


def extract_festival_character(
    char: dict[str, Any],
    *,
    root: Path | str,
    asset_map_path: Path | str | None,
    ffmpeg_exe: str | None,
    out_root: Path | str,
    store: BundleStore,
    audio_map: dict[str, str] | None = None,
    lua_ab: Path | str | None = None,
    tables_ab: Path | str | None = None,
) -> dict[str, Any]:
    """Decode/transcode one character's festival greetings into the cache."""
    root_path = Path(root)
    out_root_path = Path(out_root)
    char_key = str(char.get("char_key") or "character")
    out_root_path.mkdir(parents=True, exist_ok=True)
    tmp_dir = out_root_path / f".{char_key}.tmp-{uuid.uuid4().hex[:8]}"
    if tmp_dir.exists():
        shutil.rmtree(tmp_dir, ignore_errors=True)
    voice_out_dir = tmp_dir / FESTIVAL_VOICES_DIR
    voice_out_dir.mkdir(parents=True, exist_ok=True)

    warnings: list[str] = []
    skipped_audio: list[dict[str, Any]] = []
    used_bundles: set[str] = set()
    manifest_voices: list[dict[str, Any]] = []
    audio_ok = True

    try:
        if audio_map is None:
            if asset_map_path and Path(asset_map_path).is_file():
                audio_map = audio_mod.build_audio_map(asset_map_path)
            else:
                audio_map = {}
        for defn, voice in _sorted_voice_entries(char):
            holiday = defn["key"]
            basename = str(voice.get("basename") or "")
            file_name = str(voice.get("file_name") or "")
            text = str(voice.get("text") or "")
            if not basename or not file_name:
                warnings.append(f"festival {holiday}: missing file name in table")
                audio_ok = False
                continue
            dest = voice_out_dir / basename
            record: dict[str, Any] = {
                "holiday": holiday,
                "token": defn["token"],
                "display_name": defn["display_name"],
                "sound_id": voice.get("sound_id"),
                "cv_id": voice.get("cv_id"),
                "file_name": file_name,
                "basename": basename,
                "file": None,
                "text": text,
                "cv_text_time": int(voice.get("cv_text_time") or 0),
                "duration": 0.0,
                "text_time": 0,
                "bundle": None,
                "bytes": 0,
            }
            try:
                found = audio_mod.find_audio_clip(store, audio_map, file_name)
                if found is None:
                    raise PipelineError(f"AudioClip not found for {file_name}")
                bundle, clip_obj = found
                used_bundles.add(str(bundle))
                wav, duration = audio_mod.read_clip_wav_and_duration(clip_obj)
                audio_mod.transcode_wav_to_ogg(wav, dest, ffmpeg_exe or "", quality=5.0)
                text_time = int(voice.get("cv_text_time") or 0)
                if duration > 0:
                    text_time = max(text_time, int(math.ceil(duration)))
                if text_time <= 0:
                    text_time = 6
                record.update(
                    {
                        "file": f"{FESTIVAL_VOICES_DIR}/{basename}",
                        "duration": round(float(duration), 4),
                        "text_time": text_time,
                        "bundle": str(bundle),
                        "bytes": int(dest.stat().st_size),
                    }
                )
            except DependencyError as exc:
                audio_ok = False
                skipped_audio.append({"holiday": holiday, "voice": file_name, "reason": str(exc)})
            except PipelineError as exc:
                audio_ok = False
                skipped_audio.append({"holiday": holiday, "voice": file_name, "reason": str(exc)})
            except Exception as exc:  # noqa: BLE001 - isolate one clip failure
                audio_ok = False
                skipped_audio.append(
                    {
                        "holiday": holiday,
                        "voice": file_name,
                        "reason": f"{type(exc).__name__}: {exc}",
                    }
                )
            manifest_voices.append(record)

        source_entries: list[tuple[str, Path]] = [
            (bundle, root_path / bundle) for bundle in sorted(used_bundles)
        ]
        if asset_map_path and Path(asset_map_path).is_file():
            source_entries.append(("assetMap.clv", Path(asset_map_path)))
        if lua_ab and Path(lua_ab).is_file():
            source_entries.append((Path(lua_ab).name, Path(lua_ab)))
        if tables_ab and Path(tables_ab).is_file():
            source_entries.append((TABLES_AB_REL, Path(tables_ab)))
        source_files = _source_files_for(root_path, source_entries)

        manifest: dict[str, Any] = {
            "schema": FESTIVAL_SCHEMA,
            "pipeline_version": PIPELINE_VERSION,
            "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "char_key": char_key,
            "english_names": list(char.get("english_names") or [char_key]),
            "display_names": list(char.get("display_names") or []),
            "soul_ids": list(char.get("soul_ids") or []),
            "resource_root": str(root_path),
            "audio_resolved": bool(
                audio_ok
                and not skipped_audio
                and len(manifest_voices) == len(HOLIDAYS)
                and all(v.get("file") for v in manifest_voices)
            ),
            "voices": manifest_voices,
            "skipped_audio": skipped_audio,
            "warnings": warnings,
            "source_files": source_files,
        }
        (tmp_dir / FESTIVAL_MANIFEST).write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        pkg_dir = out_root_path / char_key
        if pkg_dir.exists():
            backup = out_root_path / f".{char_key}.old-{uuid.uuid4().hex[:8]}"
            os.replace(pkg_dir, backup)
            try:
                os.replace(tmp_dir, pkg_dir)
            except Exception:
                if not pkg_dir.exists():
                    os.replace(backup, pkg_dir)
                raise
            shutil.rmtree(backup, ignore_errors=True)
        else:
            os.replace(tmp_dir, pkg_dir)
    except Exception:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise
    manifest["_package_dir"] = str(pkg_dir)
    return manifest


def ensure_festival_manifest(
    selected: dict[str, Any],
    festival_dir: Path | str,
    *,
    root: Path | str | None = None,
    catalog: Optional[dict[str, Any]] = None,
    repo: Optional[LuaTableRepository] = None,
    store: Optional[BundleStore] = None,
    asset_map_path: Path | str | None = None,
    ffmpeg_exe: str | None = None,
    lua_ab: Path | str | None = None,
    force: bool = False,
    require_audio: bool = True,
) -> tuple[Optional[dict[str, Any]], str]:
    """Return a cached/extracted festival manifest for ``selected``.

    Returns ``(manifest, status)`` where status is ``cached``, ``extracted``
    or ``missing``.
    """
    festival_root = Path(festival_dir)
    if not force:
        existing = find_festival_manifest_for_selected(selected, festival_root)
        if existing is not None:
            pkg_dir = Path(str(existing.get("_package_dir") or ""))
            ok, _reason = validate_festival_package(
                pkg_dir, root=root, require_audio=require_audio
            )
            if ok:
                return existing, "cached"
    if root is None:
        return None, "missing"
    root_path = Path(root)
    if not root_path.is_dir():
        return None, "missing"
    if require_audio and not ffmpeg_exe:
        return None, "missing"
    if repo is None:
        lua_path = Path(lua_ab) if lua_ab else root_path / "16_luaab/luajit/luajit_base.ab.x64"
        if not lua_path.is_file():
            raise PipelineError(f"LuaJIT resource bundle not found: {lua_path}")
        from ..sources.lua_source import LuaJitSource

        repo = LuaTableRepository(LuaJitSource(lua_path))
    chars = discover_festival_characters(root_path, repo, catalog)
    char = find_festival_character(chars, selected)
    if char is None:
        return None, "missing"
    created_store = False
    if store is None:
        store = BundleStore(root_path, max_envs=4)
        created_store = True
    try:
        amap_path = Path(asset_map_path) if asset_map_path else root_path / "assetMap.clv"
        audio_map = audio_mod.build_audio_map(amap_path) if amap_path.is_file() else {}
        manifest = extract_festival_character(
            char,
            root=root_path,
            asset_map_path=amap_path if amap_path.is_file() else None,
            ffmpeg_exe=ffmpeg_exe,
            out_root=festival_root,
            store=store,
            audio_map=audio_map,
            lua_ab=lua_ab or root_path / "16_luaab/luajit/luajit_base.ab.x64",
            tables_ab=root_path / TABLES_AB_REL,
        )
        return manifest, "extracted"
    finally:
        if created_store:
            try:
                store.close()
            except Exception:
                pass


# --------------------------------------------------------------------------
# Projection hook: merge festival events + audio into a generated wallpaper
# --------------------------------------------------------------------------


def ensure_festival_family(cfg: dict[str, Any], events: list[dict[str, Any]]) -> None:
    """Declare the ``festival`` family and make sure ``phases`` allows it."""
    if not any(isinstance(e, dict) and e.get("phase") == "festival" for e in events):
        return
    sub = cfg.get("subtitle")
    if not isinstance(sub, dict):
        sub = {}
        cfg["subtitle"] = sub
    families = sub.get("eventFamilies")
    if not isinstance(families, list):
        families = []
        sub["eventFamilies"] = families
    if not any(isinstance(f, dict) and f.get("id") == "festival" for f in families):
        families.append({"id": "festival", "label": "节日事件", "default": True})
    phases = sub.get("phases")
    if isinstance(phases, list) and "festival" not in phases:
        phases.append("festival")


def _voice_basenames(events: Iterable[dict[str, Any]]) -> set[str]:
    out: set[str] = set()
    for ev in events:
        if not isinstance(ev, dict):
            continue
        candidates = [ev.get("voice")]
        for var in ev.get("variants") or []:
            if isinstance(var, dict):
                candidates.append(var.get("voice"))
        for candidate in candidates:
            if isinstance(candidate, str) and candidate:
                out.add(candidate.replace("\\", "/").rsplit("/", 1)[-1].lower())
    return out


def _greet_animation(
    events: Iterable[dict[str, Any]],
    available_animations: Iterable[str] | None = None,
) -> str:
    """Animation a festival greeting should play: the skin's own greet animation.

    Priority:
      1. literal ``greet`` when any skeleton of the skin actually has it
         (``available_animations`` comes from ``animation_exists`` on the
         scene's skeletons in ``we_projector``);
      2. the first ``kind == "greet"`` event whose animation starts with
         ``greet`` (e.g. ``greet1`` / ``greet2`` on skins without ``greet``);
      3. the animation of the first ``kind == "greet"`` event;
      4. literal ``greet`` when the skin has no greet event at all.

    Call before festival events are appended, otherwise this picks a festival
    event itself.
    """
    available = {str(name) for name in (available_animations or ()) if str(name)}
    if "greet" in available:
        return "greet"
    first_any: str | None = None
    first_greet_prefixed: str | None = None
    for ev in events:
        if not isinstance(ev, dict) or ev.get("kind") != "greet":
            continue
        anim = ev.get("animation")
        if not isinstance(anim, str) or not anim:
            continue
        if first_any is None:
            first_any = anim
        if first_greet_prefixed is None and anim.startswith("greet"):
            first_greet_prefixed = anim
    return first_greet_prefixed or first_any or "greet"


def festival_event(
    defn: dict[str, Any],
    voice: dict[str, Any],
    event_id: str | None = None,
    animation: str = "greet",
) -> dict[str, Any]:
    return {
        "id": event_id or str(defn["event_id"]),
        "displayName": str(defn["display_name"]),
        "note": str(defn["note"]),
        "on": ["resume"],
        "kind": "greet",
        "phase": "festival",
        "when": copy.deepcopy(defn["when"]),
        "pick": {"priority": int(defn["priority"]), "quota": {"max": 1, "per": "day"}},
        "animation": animation,
        "text": str(voice.get("text") or ""),
        "textTime": int(voice.get("text_time") or 0) or 6,
        "voice": str(voice.get("basename") or ""),
    }


def apply_festival_voices(
    cfg: dict[str, Any],
    events: list[dict[str, Any]],
    manifest: Optional[dict[str, Any]],
    *,
    assets_dir: Path | str,
    resolve_audio: bool,
    exported: dict[str, Any],
    warnings: list[str],
    available_animations: Iterable[str] | None = None,
) -> bool:
    """Add character festival events + copy cached voices into a wallpaper.

    Holidays already referenced by an existing event (e.g. the hand-authored
    S9/S8/S6 custom events) are left untouched, so calibrated goldens stay
    byte-identical.  Returns ``False`` if a needed festival audio file could
    not be materialised.
    """
    if not isinstance(manifest, dict):
        return True
    voices = manifest.get("voices")
    if not isinstance(voices, list) or not voices:
        return True
    assets_path = Path(assets_dir)
    pkg_raw = manifest.get("_package_dir")
    pkg_dir = Path(str(pkg_raw)) if pkg_raw else None
    voice_by_holiday: dict[str, dict[str, Any]] = {}
    for item in voices:
        if isinstance(item, dict) and isinstance(item.get("holiday"), str):
            voice_by_holiday[item["holiday"]] = item

    present = _voice_basenames(events)
    greet_animation = _greet_animation(events, available_animations)
    audio_ok = True
    added_any = False
    for defn in HOLIDAYS:
        key = defn["key"]
        voice = voice_by_holiday.get(key)
        if voice is None:
            warnings.append(
                f"festival voice {key} missing from character cache "
                f"{manifest.get('char_key')}; holiday skipped"
            )
            continue
        basename = str(voice.get("basename") or "")
        text = str(voice.get("text") or "")
        if not basename or not text.strip():
            warnings.append(f"festival voice {key}: empty basename/text in cache; holiday skipped")
            continue
        covered = basename.lower() in present
        src_rel = voice.get("file")
        src = (pkg_dir / str(src_rel)) if (pkg_dir is not None and src_rel) else None
        if resolve_audio:
            if src is None or not src.is_file():
                if not covered:
                    warnings.append(
                        f"festival voice {key}: cached audio missing ({basename}); holiday skipped"
                    )
                    audio_ok = False
                    continue
                warnings.append(
                    f"festival voice {key}: cached audio missing; existing event kept ({basename})"
                )
            else:
                dest = assets_path / "voice" / basename
                if not dest.is_file():
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(src, dest)
                    exported.setdefault("audio", []).append(
                        {
                            "source": voice.get("file_name") or basename,
                            "bundle": voice.get("bundle"),
                            "out": str(dest),
                            "file": f"voice/{basename}",
                            "festival": key,
                            "bytes": int(dest.stat().st_size),
                        }
                    )
        if covered:
            continue
        existing_ids = {
            str(e.get("id")) for e in events if isinstance(e, dict) and e.get("id")
        }
        event_id = str(defn["event_id"])
        if event_id in existing_ids:
            event_id = f"custom:festival-{key}-greet"
            suffix = 2
            while event_id in existing_ids:
                event_id = f"custom:festival-{key}-greet-{suffix}"
                suffix += 1
        events.append(festival_event(defn, voice, event_id=event_id, animation=greet_animation))
        added_any = True
    if added_any or any(isinstance(e, dict) and e.get("phase") == "festival" for e in events):
        ensure_festival_family(cfg, events)
    return audio_ok


__all__ = [
    "FESTIVAL_MANIFEST",
    "FESTIVAL_SCHEMA",
    "HOLIDAYS",
    "apply_festival_voices",
    "build_festival_characters",
    "discover_festival_characters",
    "ensure_festival_family",
    "ensure_festival_manifest",
    "extract_festival_character",
    "festival_event",
    "filter_festival_characters",
    "find_festival_character",
    "find_festival_manifest_for_selected",
    "load_festival_manifest",
    "normalize_character_key",
    "validate_festival_package",
]
