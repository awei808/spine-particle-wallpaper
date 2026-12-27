"""Profile resolution, generated candidate defaults and profile fingerprints.

Manual per-skin profiles live in ``tools/asset_pipeline/profiles/overrides``.
When a skin has no manual profile the pipeline must not silently reuse the
framework defaults and pretend they are calibrated: instead it records a
**deterministic, provenance-marked candidate profile** in a separate generated
store (``work/generated-profiles/overrides/<slug>.json`` by default).

Resolution order (highest first):

1. explicit ``--override <path>`` (single-target CLI runs only)
2. manual per-skin profile ``<profiles_dir>/overrides/<slug>.json``
3. generated candidate profile ``<generated_dir>/overrides/<slug>.json``
   (created deterministically when missing)
4. framework defaults (kept for direct library callers only)

Manual profiles are never written to or overwritten.  The generated store is
ignored by git (``work/`` is local-only) and its contents are deliberately
uncalibrated: candidates use adaptive width framing for desktop viewports
(``canvas.fitAspect="width"``, ``fitAdaptive`` left at its runtime default of
true) and omit ``frameRect`` / do not invent a per-skin ``fov``.  Free framing
remains an explicit user setting / manual profile choice.
"""

from __future__ import annotations

import hashlib
import json
import os
import uuid
from pathlib import Path
from typing import Any

from . import PIPELINE_VERSION
from .adapters.events_builder import _expand_env
from .adapters.jsonc import load_jsonc

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_GENERATED_PROFILES_DIR = REPO_ROOT / "work" / "generated-profiles"
CANDIDATE_PROVENANCE_KIND = "generated_candidate"
PROFILE_FINGERPRINT_VERSION = "profile-v1"

# Neutral framework defaults.  These are deliberately NOT any skin's measured
# calibration: per-skin camera FOV / depth layout belongs in
# ``profiles/overrides/<slug>.json`` (Asuna_S9's fov=59.255924, zBase=-1520,
# mainSpineZ=-1000, bgSpineZ=-1455 live there).  The neutral fov matches the
# engine/frameGeometry fallback (75) so an uncalibrated candidate never
# silently inherits another skin's camera.
DEFAULT_PROFILE = {
    "canvas": {
        "width": 1700,
        "height": 750,
        "fov": 75.0,
        "dpr": "auto",
        "antialias": False,
        "maxFps": 60,
        "fitAspect": "width",
        "cameraX": 0.0,
    },
    "calibration": {
        "zBase": -1000.0,
        "zStep": 10.0,
        "designOffset": {"x": 0.0, "y": 0.0},
        "origin": {"x": 0.0, "y": 0.0},
        "includeSprites": [],
        "excludeSprites": [],
        "includeLimitLayers": False,
        "zLayout": {},
        "mainSpineZ": -500.0,
        "bgSpineZ": -900.0,
    },
}

# Preserved for callers/tests that imported the old warning string; the
# generated-candidate path deliberately does NOT use it as its only notice.
LEGACY_NO_OVERRIDE_WARNING = (
    "no per-skin profile override; canvas/fov/fitAspect use defaults and may not match project golden"
)
CANDIDATE_WARNING_PREFIX = "using generated uncalibrated candidate profile "


def _deep_merge(base: dict[str, Any], extra: dict[str, Any]) -> dict[str, Any]:
    out = dict(base)
    for k, v in extra.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _deep_merge(out[k], v)
        else:
            out[k] = v
    return out


def generated_profiles_root(generated_profiles_dir: Path | str | None) -> Path:
    if generated_profiles_dir is None:
        return DEFAULT_GENERATED_PROFILES_DIR
    return Path(generated_profiles_dir)


def generated_profile_path(
    slug: str, generated_profiles_dir: Path | str | None = None
) -> Path:
    """``<generated_dir>/overrides/<slug>.json`` (the default store)."""
    root = generated_profiles_root(generated_profiles_dir)
    if root.name.lower() == "overrides":
        return root / f"{slug}.json"
    return root / "overrides" / f"{slug}.json"


def candidate_profile_document(slug: str) -> dict[str, Any]:
    """Deterministic uncalibrated defaults for skins without a manual profile.

    Deliberately omits ``fov`` (inherited framework default, not measured per
    skin) and omits ``frameRect`` (unused with adaptive framing).  Framing is
    adaptive **width** (``fitAspect: "width"``, ``fitAdaptive`` omitted => the
    runtime default true), matching the desktop/PC target; the in-game height
    alignment is a deliberate per-profile choice (mobile 20:9 etc.).  Free
    framing is opt-in via the settings panel or a manual profile.
    """
    calibration = json.loads(json.dumps(DEFAULT_PROFILE["calibration"]))
    return {
        "skin": slug,
        "canvas": {
            "width": DEFAULT_PROFILE["canvas"]["width"],
            "height": DEFAULT_PROFILE["canvas"]["height"],
            "cameraX": DEFAULT_PROFILE["canvas"]["cameraX"],
            "dpr": DEFAULT_PROFILE["canvas"]["dpr"],
            "antialias": DEFAULT_PROFILE["canvas"]["antialias"],
            "maxFps": DEFAULT_PROFILE["canvas"]["maxFps"],
            "fitAspect": "width",
            # Explicit adaptive-width framing: the projector must not need a
            # profile-source branch to ignore a stale scene.json fitAdaptive.
            "fitAdaptive": True,
        },
        # New uncalibrated skins have no golden byte-identity constraint:
        # use the full modern particle schema so curves keep Unity endpoint
        # wrap modes (Loop/PingPong/Clamp) and per-key Hermite tangents.
        # Keep material `_UV_t` drift decoding on, matching the legacy default
        # candidates used before the schema switch.
        "particleSchema": "extended",
        "uvDriftFromMaterial": True,
        "calibration": calibration,
        "_note": (
            "Generated uncalibrated candidate defaults (no manual profile): "
            "adaptive width framing (PC default). Manual profile wins; place "
            "calibration in profiles/overrides/<slug>.json."
        ),
        "_provenance": {
            "schema": 1,
            "kind": CANDIDATE_PROVENANCE_KIND,
            "generator": "tools/asset_pipeline",
            "pipeline_version": PIPELINE_VERSION,
            "calibrated": False,
            "source": "deterministic_defaults",
            "manual_profile": f"profiles/overrides/{slug}.json",
            "manual_profile_present": False,
            "framing": {
                "mode": "adaptive_width",
                "fitAdaptive": True,
                "fitAspect": "width",
                "frameRect": "omitted (unused with adaptive framing)",
                "fov": "inherited framework default (not calibrated)",
            },
            "notes": [
                "No manual per-skin profile; deterministic uncalibrated defaults.",
                "Manual per-skin profile wins if present; this store is regenerated on demand.",
                "Framing uses adaptive width (fitAspect=width) for desktop viewports; free framing is opt-in.",
                "FrameRect is omitted; it is only used by the opt-in free-framing mode.",
                "FOV is not invented/measured for this skin; framework default is inherited.",
            ],
        },
    }


def candidate_profile_bytes(slug: str) -> bytes:
    """Canonical bytes for a generated candidate (sorted keys, stable newline)."""
    doc = candidate_profile_document(slug)
    return (
        json.dumps(doc, ensure_ascii=False, indent=2, sort_keys=True) + "\n"
    ).encode("utf-8")


def _write_bytes_atomic(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp-{os.getpid()}-{uuid.uuid4().hex[:8]}")
    try:
        tmp.write_bytes(data)
        os.replace(tmp, path)
    except Exception:
        try:
            tmp.unlink()
        except OSError:
            pass
        raise


# Pre-2026-12-27 framework defaults (S9-derived values that used to be baked
# into every generated candidate).  Only used to recognise and migrate old
# canonical candidate files; new candidates use the neutral DEFAULT_PROFILE.
_LEGACY_DEFAULT_CANVAS = {"fov": 59.255924}
_LEGACY_DEFAULT_CALIBRATION = {
    "zBase": -1520.0,
    "mainSpineZ": -1000.0,
    "bgSpineZ": -1455.0,
}


def _apply_legacy_defaults(doc: dict[str, Any]) -> dict[str, Any]:
    doc["canvas"].update(_LEGACY_DEFAULT_CANVAS)
    doc["calibration"].update(_LEGACY_DEFAULT_CALIBRATION)
    return doc


def _legacy_free_candidate_document(slug: str) -> dict[str, Any]:
    """Exact pre-2026-12-23 canonical candidate document (for migration only)."""
    doc = _apply_legacy_defaults(candidate_profile_document(slug))
    canvas = dict(doc["canvas"])
    canvas.pop("fitAspect", None)
    canvas["fitAdaptive"] = False
    doc["canvas"] = canvas
    doc["_note"] = (
        "Generated uncalibrated candidate defaults (no manual profile). "
        "Manual profile wins; place calibration in profiles/overrides/<slug>.json."
    )
    prov = doc["_provenance"]
    prov["framing"] = {
        "mode": "free",
        "fitAdaptive": False,
        "frameRect": "omitted (runtime default max-frame geometry)",
        "fov": "inherited framework default (not calibrated)",
    }
    prov["notes"] = [
        "No manual per-skin profile; deterministic uncalibrated defaults.",
        "Manual per-skin profile wins if present; this store is regenerated on demand.",
        "FrameRect is omitted so the runtime computes default free-framing geometry.",
        "FOV is not invented/measured for this skin; framework default is inherited.",
    ]
    return doc


def _legacy_adaptive_candidate_document(slug: str) -> dict[str, Any]:
    """Exact pre-2026-12-27 adaptive-width candidate document (for migration only).

    The old canonical candidate omitted ``canvas.fitAdaptive`` and relied on a
    projector branch keyed on ``_profile_source`` to ignore a stale
    ``fitAdaptive:false`` in an extracted scene.json.  The new canonical
    document writes ``fitAdaptive:true`` explicitly, so the branch can go away.
    """
    doc = _apply_legacy_defaults(candidate_profile_document(slug))
    doc["canvas"].pop("fitAdaptive", None)
    return doc


def _is_legacy_adaptive_candidate(data: dict[str, Any]) -> bool:
    if not isinstance(data, dict):
        return False
    slug = data.get("skin")
    if not isinstance(slug, str) or not slug:
        return False
    expected = _legacy_adaptive_candidate_document(slug)
    actual = json.loads(json.dumps(data))
    for doc in (actual, expected):
        prov = doc.get("_provenance")
        if isinstance(prov, dict):
            prov.pop("pipeline_version", None)
    return actual == expected


def _is_legacy_free_candidate(data: dict[str, Any]) -> bool:
    """True only for the exact canonical pre-2026-12-23 free-framing candidate.

    Full-document comparison: any local edit (extra top-level key, canvas
    calibration, config/events reference, etc.) makes this False, so edited
    candidates are never overwritten.  ``pipeline_version`` is ignored because
    the legacy store may have been written by an earlier pipeline version.
    """
    if not isinstance(data, dict):
        return False
    slug = data.get("skin")
    if not isinstance(slug, str) or not slug:
        return False
    expected = _legacy_free_candidate_document(slug)
    actual = json.loads(json.dumps(data))
    for doc in (actual, expected):
        prov = doc.get("_provenance")
        if isinstance(prov, dict):
            prov.pop("pipeline_version", None)
    return actual == expected


def ensure_generated_candidate(
    slug: str,
    path: Path,
    *,
    persist: bool = True,
) -> dict[str, Any]:
    """Load a generated candidate, creating it deterministically when missing.

    An existing valid JSON dict is honoured (so a locally edited candidate is
    what the fingerprint sees); a missing/invalid file is written from the
    canonical ``candidate_profile_bytes`` only when ``persist`` is true.  The
    old canonical free-framing candidate is migrated to the adaptive-width
    default; edited candidates are never overwritten.  It never writes
    anywhere except ``path`` (the generated store).
    """
    if path.is_file():
        try:
            data = json.loads(path.read_text(encoding="utf-8-sig"))
            if (
                isinstance(data, dict)
                and not _is_legacy_free_candidate(data)
                and not _is_legacy_adaptive_candidate(data)
            ):
                return data
        except Exception:
            pass
    doc = candidate_profile_document(slug)
    if persist:
        _write_bytes_atomic(path, candidate_profile_bytes(slug))
    return doc


def resolve_profile_source(
    slug: str,
    *,
    profiles_dir: Path | str,
    override_path: Path | str | None = None,
    generated_profiles_dir: Path | str | None = None,
) -> tuple[str, Path]:
    """Return ``(source_kind, override_path)`` following precedence.

    ``source_kind`` is one of ``explicit_override`` / ``manual_profile`` /
    ``generated_candidate``.  For generated candidates the returned path may
    not exist yet; callers either persist it (``load_profile``) or hash the
    canonical bytes (``profile_fingerprint``).
    """
    pdir = Path(profiles_dir)
    if override_path:
        p = Path(override_path)
        if p.is_file():
            return "explicit_override", p
    manual = pdir / "overrides" / f"{slug}.json"
    if manual.is_file():
        return "manual_profile", manual
    return "generated_candidate", generated_profile_path(slug, generated_profiles_dir)


def load_profile(
    slug: str,
    *,
    profiles_dir: Path | str,
    override_path: Path | str | None = None,
    generated_profiles_dir: Path | str | None = None,
    persist_generated: bool = True,
    repo_root: Path | str | None = None,
) -> dict[str, Any]:
    """Load the effective profile; generate a candidate when no manual profile."""
    profile = json.loads(json.dumps(DEFAULT_PROFILE))
    base_template = Path(profiles_dir) / "base.config.template.json"
    if base_template.is_file():
        try:
            tpl = json.loads(base_template.read_text(encoding="utf-8-sig"))
            if isinstance(tpl, dict):
                profile["template"] = tpl
        except Exception:
            pass

    source, path = resolve_profile_source(
        slug,
        profiles_dir=profiles_dir,
        override_path=override_path,
        generated_profiles_dir=generated_profiles_dir,
    )
    if source == "generated_candidate":
        data = ensure_generated_candidate(slug, path, persist=persist_generated)
    else:
        data = load_jsonc(path)
        if not isinstance(data, dict):
            data = {}
    profile = _deep_merge(profile, data)
    profile["_override_path"] = str(path)
    profile["_profile_source"] = source
    profile["_profile_calibrated"] = source in ("explicit_override", "manual_profile")
    if source == "generated_candidate":
        profile["_generated_profile_path"] = str(path)
    try:
        profile["_profile_fingerprint"] = profile_fingerprint(
            slug,
            profiles_dir=profiles_dir,
            override_path=override_path,
            generated_profiles_dir=generated_profiles_dir,
            repo_root=repo_root,
        )
    except Exception:
        pass
    return profile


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
    _hash_bytes_into(h, data, path.name)


def _hash_bytes_into(h: Any, data: bytes, name: str) -> None:
    h.update(name.encode("utf-8") + b"\0")
    h.update(str(len(data)).encode("ascii") + b"\0")
    h.update(data)


def _hash_custom_event_refs(
    h: Any, data: dict[str, Any] | None, root: Path
) -> None:
    if not isinstance(data, dict):
        return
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


def profile_fingerprint(
    slug: str,
    *,
    profiles_dir: Path | str,
    override_path: Path | str | None = None,
    repo_root: Path | str | None = None,
    generated_profiles_dir: Path | str | None = None,
) -> str:
    """Fingerprint everything a skin's profile injects into extraction.

    Covers ``base.config.template.json``, the resolved manual/explicit override
    or generated candidate (including its provenance) and the external JSONC
    files referenced by ``customEventsFrom`` / ``eventOverridesFrom``.
    Manual profiles keep the v1 hash shape/labels so existing calibrated caches
    stay valid; candidates hash the generated file (or canonical bytes when the
    file has not been materialised yet — same fingerprint either way).
    """
    pdir = Path(profiles_dir)
    root = Path(repo_root) if repo_root else Path.cwd()
    h = hashlib.sha1()
    h.update(f"{PROFILE_FINGERPRINT_VERSION}\0".encode("utf-8"))
    h.update(str(slug).encode("utf-8") + b"\0")
    _hash_file_into(h, pdir / "base.config.template.json", "base")

    source, path = resolve_profile_source(
        slug,
        profiles_dir=pdir,
        override_path=override_path,
        generated_profiles_dir=generated_profiles_dir,
    )
    data: dict[str, Any] | None = None
    if source == "generated_candidate":
        if path.is_file():
            try:
                parsed = load_jsonc(path)
                data = parsed if isinstance(parsed, dict) else None
            except Exception:
                data = None
            if isinstance(data, dict) and (
                _is_legacy_free_candidate(data) or _is_legacy_adaptive_candidate(data)
            ):
                # Migrate the fingerprint to the new canonical bytes so an old
                # extracted package built with a legacy candidate default is
                # invalidated even before ensure_generated_candidate rewrites
                # the file.
                h.update(b"generated_candidate\0")
                _hash_bytes_into(h, candidate_profile_bytes(slug), path.name)
            else:
                _hash_file_into(h, path, "generated_candidate")
        else:
            # Hash canonical bytes with the same shape as an on-disk file so
            # a cache built before the candidate was written stays valid.
            h.update(b"generated_candidate\0")
            _hash_bytes_into(h, candidate_profile_bytes(slug), path.name)
    else:
        _hash_file_into(h, path, "override")
        try:
            parsed = load_jsonc(path)
            data = parsed if isinstance(parsed, dict) else None
        except Exception:
            data = None

    _hash_custom_event_refs(h, data, root)
    return h.hexdigest()


def profile_public_summary(profile: dict[str, Any] | None) -> dict[str, Any]:
    """JSON-safe provenance summary for manifests/state/logs."""
    profile = profile or {}
    source = profile.get("_profile_source")
    if not source:
        source = "manual_profile" if profile.get("_override_path") else "framework_default"
    candidate = source == "generated_candidate"
    calibrated = bool(profile.get("_profile_calibrated", bool(profile.get("_override_path"))))
    if candidate:
        calibrated = False
    prov = profile.get("_provenance")
    summary: dict[str, Any] = {
        "source": source,
        "calibrated": calibrated,
        "candidate": candidate,
        "path": profile.get("_override_path"),
        "fingerprint": profile.get("_profile_fingerprint"),
    }
    if isinstance(prov, dict):
        summary["provenance"] = prov
    return summary


def profile_warnings(profile: dict[str, Any] | None) -> list[str]:
    """Honest provenance warnings for generated candidates (never manual)."""
    summary = profile_public_summary(profile)
    if not summary.get("candidate"):
        return []
    path = summary.get("path") or "generated candidate profile"
    return [
        CANDIDATE_WARNING_PREFIX
        + f"{path} (adaptive width framing fitAspect=width; not a manual calibration)"
    ]


def apply_profile_warnings(
    warnings: list[str], profile: dict[str, Any] | None
) -> list[str]:
    """Replace stale profile-provenance notices with the current source's.

    Removes the legacy no-override line and any prior generated-candidate
    notice (a path may be relative in an extract and absolute when later
    reprojected), then appends the honest notice for the resolved profile.
    """
    out = [
        w
        for w in warnings
        if w != LEGACY_NO_OVERRIDE_WARNING
        and not (isinstance(w, str) and w.startswith(CANDIDATE_WARNING_PREFIX))
    ]
    for w in profile_warnings(profile):
        if w not in out:
            out.append(w)
    return out
