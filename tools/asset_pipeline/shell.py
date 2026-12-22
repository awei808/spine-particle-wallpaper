"""Verify that an engine shell supports the current free-framing geometry.

The pipeline generates ``config.fitAdaptive=false`` (free framing) for skins
without a manual profile and omits ``frameRect`` so the runtime computes the
default max-frame rect.  That requires a current shell bundle containing the
new geometry (``maxFrameRectOf`` / ``resolveFrameRectForViewport``); old shells
(e.g. the tracked demo bundle or pre-framing project copies) either ignore
``fitAdaptive`` or treat a missing ``frameRect`` as the plain design canvas.

Verification order (best manifest first, never guess when a manifest exists):

1. a shell/engine manifest (``engine-manifest.json`` / ``shell-manifest.json``,
   or a generated project's ``project_manifest.json`` with a ``shell`` block)
   — authoritative; a bundle sha mismatch is a hard error;
2. ``bundle.js.map`` with source content for ``src/frameGeometry.ts``;
3. a distinctive symbol scan of ``bundle.js`` (last resort, recorded honestly
   as ``bundle_symbols`` in the generated manifest).
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Any

from .errors import PipelineError

FREE_FRAMING_CAPABILITY = "free_framing"
MANIFEST_NAMES = (
    "engine-manifest.json",
    "shell-manifest.json",
    "engine_manifest.json",
    "shell_manifest.json",
)
# Current free-framing geometry exports.  The older N1 shell had fitAdaptive /
# frameRect but lacked the max-frame default geometry.
FREE_FRAMING_SYMBOLS = (
    "fitAdaptive",
    "frameRect",
    "maxFrameRectOf",
    "resolveFrameRectForViewport",
)
_CAP_KEYS = {
    "free_framing",
    "freeframing",
    "fit_adaptive",
    "fitadaptive",
}


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _norm_cap(value: str) -> str:
    return str(value).strip().lower().replace("-", "_").replace(" ", "_")


def _declares_free_framing(doc: Any) -> bool | None:
    """True / False if manifest declares free framing; None if it is silent."""
    found_false = False

    def visit(obj: Any) -> None:
        nonlocal found_false
        if isinstance(obj, dict):
            for raw_k, v in obj.items():
                k = _norm_cap(raw_k)
                if k in _CAP_KEYS:
                    if isinstance(v, bool):
                        if v:
                            raise _FoundTrue()
                        found_false = True
                    elif isinstance(v, str) and _norm_cap(v) in _CAP_KEYS:
                        raise _FoundTrue()
                if k in {"capabilities", "features"}:
                    if isinstance(v, list):
                        for item in v:
                            if isinstance(item, str) and _norm_cap(item) in _CAP_KEYS:
                                raise _FoundTrue()
                            if isinstance(item, dict):
                                visit(item)
                    elif isinstance(v, dict):
                        for kk, vv in v.items():
                            if _norm_cap(kk) in _CAP_KEYS and vv:
                                raise _FoundTrue()
                            if _norm_cap(kk) in _CAP_KEYS and vv is False:
                                found_false = True
                if isinstance(v, (dict, list)):
                    visit(v)
        elif isinstance(obj, list):
            for item in obj:
                visit(item)

    class _FoundTrue(Exception):
        pass

    try:
        visit(doc)
    except _FoundTrue:
        return True
    return False if found_false else None


def _manifest_shell_info(doc: dict[str, Any]) -> dict[str, Any] | None:
    shell = doc.get("shell")
    if isinstance(shell, dict):
        return shell
    return None


def _manifest_sha(doc: dict[str, Any]) -> str | None:
    for container in (doc, doc.get("shell"), doc.get("engine")):
        if not isinstance(container, dict):
            continue
        for key in ("bundle_sha256", "bundleSha256", "sha256"):
            val = container.get(key)
            if isinstance(val, str) and len(val) == 64:
                return val
    return None


def _find_manifest(shell_dir: Path) -> Path | None:
    for name in MANIFEST_NAMES:
        p = shell_dir / name
        if p.is_file():
            return p
    pm = shell_dir / "project_manifest.json"
    if pm.is_file():
        try:
            doc = json.loads(pm.read_text(encoding="utf-8-sig"))
        except Exception:
            return None
        if isinstance(doc, dict) and isinstance(doc.get("shell"), dict):
            return pm
    return None


def _verify_manifest(
    shell_dir: Path, manifest_path: Path, bundle_sha: str | None
) -> tuple[bool, str | None]:
    try:
        doc = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
    except Exception as exc:
        raise PipelineError(
            f"engine shell manifest {manifest_path} is unreadable: {type(exc).__name__}: {exc}. "
            "Fix/remove the manifest or pass a fresh shell built by `npm run build` "
            "(dist/ or a generated project)."
        ) from exc
    if not isinstance(doc, dict):
        raise PipelineError(
            f"engine shell manifest {manifest_path} is not a JSON object; refusing to guess capabilities."
        )
    declared_sha = _manifest_sha(doc)
    if declared_sha and bundle_sha and declared_sha != bundle_sha:
        raise PipelineError(
            f"engine shell manifest {manifest_path} is stale: bundle_sha256={declared_sha} "
            f"does not match bundle.js ({bundle_sha}). Regenerate the shell/project manifest "
            "from the current bundle instead of reusing an old shell copy."
        )
    declared = _declares_free_framing(doc)
    return bool(declared), None if declared else "manifest does not declare free_framing"


def _verify_source_map(shell_dir: Path) -> bool | None:
    """True/False if bundle.js.map contains usable frameGeometry sources; None otherwise."""
    map_path = shell_dir / "bundle.js.map"
    if not map_path.is_file():
        return None
    try:
        doc = json.loads(map_path.read_text(encoding="utf-8-sig"))
    except Exception:
        return None
    if not isinstance(doc, dict):
        return None
    sources = doc.get("sources") or []
    contents = doc.get("sourcesContent") or []
    if not isinstance(sources, list):
        return None
    frame_idx = [
        i
        for i, s in enumerate(sources)
        if isinstance(s, str) and s.replace("\\", "/").endswith("src/frameGeometry.ts")
    ]
    init_idx = [
        i
        for i, s in enumerate(sources)
        if isinstance(s, str) and s.replace("\\", "/").endswith("src/initScene.ts")
    ]
    if not frame_idx:
        # Old shell map with initScene but no frameGeometry is a pre-framing
        # build; if unrelated map structure, let bundle scan decide.
        if init_idx:
            return False
        return None
    if not isinstance(contents, list):
        return None
    text = "\n".join(
        str(contents[i]) for i in frame_idx if i < len(contents) and contents[i]
    )
    init_text = "\n".join(
        str(contents[i]) for i in init_idx if i < len(contents) and contents[i]
    )
    if not text:
        return None
    needed = ("maxFrameRectOf", "resolveFrameRectForViewport")
    ok = all(m in text for m in needed) and (
        "fitAdaptive" in text or "fitAdaptive" in init_text
    )
    return ok


def _verify_bundle_symbols(bundle_path: Path) -> tuple[bool, list[str]]:
    try:
        text = bundle_path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return False, list(FREE_FRAMING_SYMBOLS)
    missing = [m for m in FREE_FRAMING_SYMBOLS if m not in text]
    return (not missing), missing


def _fail(
    shell_dir: Path,
    *,
    reason: str,
    method: str,
    missing: list[str] | None = None,
    stale_hint: str | None = None,
) -> None:
    missing_txt = f" missing={missing}" if missing else ""
    stale_txt = f" {stale_hint}" if stale_hint else ""
    raise PipelineError(
        f"engine shell at {shell_dir} does not support current free-framing geometry: "
        f"{reason}{missing_txt}. (checked via {method}){stale_txt} "
        "Generated configs default missing manual profiles to free framing "
        "(config.fitAdaptive=false, frameRect omitted -> runtime max-frame geometry), "
        "which requires a current bundle with maxFrameRectOf/resolveFrameRectForViewport. "
        "Fix: run `npm run build` and pass `--shell-from dist` (or a freshly generated "
        "project with engine-manifest.json); do not reuse the stale demo/S9 shell or "
        "an old project bundle."
    )


def verify_shell(shell_dir: Path | str, *, require_free_framing: bool = True) -> dict[str, Any]:
    """Verify shell has current free-framing support or raise actionable PipelineError."""
    shell = Path(shell_dir)
    if not shell.is_dir():
        raise PipelineError(
            f"engine shell directory not found: {shell}. Pass --shell-from a directory "
            "containing index.html + bundle.js (e.g. `dist` or a generated project)."
        )
    bundle = shell / "bundle.js"
    if not bundle.is_file():
        raise PipelineError(
            f"engine shell {shell} is missing bundle.js. Point --shell-from at a built "
            "shell directory (e.g. `dist`, which has index.html + bundle.js) or run `npm run build`."
        )
    if not (shell / "index.html").is_file():
        raise PipelineError(
            f"engine shell {shell} is missing index.html. Point --shell-from at a complete "
            "shell directory (e.g. `dist` or a generated project)."
        )
    bundle_sha = _sha256_file(bundle)
    info: dict[str, Any] = {
        "dir": str(shell),
        "bundle": "bundle.js",
        "bundle_sha256": bundle_sha,
        "bundle_size": bundle.stat().st_size,
        "free_framing": False,
        "verification": None,
        "manifest": None,
    }

    manifest = _find_manifest(shell)
    if manifest is not None:
        ok, reason = _verify_manifest(shell, manifest, bundle_sha)
        info["manifest"] = str(manifest)
        info["verification"] = "manifest"
        info["free_framing"] = bool(ok)
        if require_free_framing and not ok:
            _fail(
                shell,
                reason=f"{reason} ({manifest.name})",
                method="manifest",
            )
        return info

    map_ok = _verify_source_map(shell)
    if map_ok is not None:
        info["verification"] = "source_map"
        info["free_framing"] = bool(map_ok)
        if require_free_framing and not map_ok:
            _fail(
                shell,
                reason="bundle.js.map sources lack current free-framing geometry (maxFrameRectOf/resolveFrameRectForViewport)",
                method="source_map",
            )
        return info

    ok, missing = _verify_bundle_symbols(bundle)
    info["verification"] = "bundle_symbols"
    info["free_framing"] = bool(ok)
    if require_free_framing and not ok:
        stale = [m for m in ("fitAdaptive", "frameRect") if m not in missing]
        stale_hint = (
            "The bundle appears to be an older free-framing build without the default "
            "max-frame geometry."
            if stale
            else "The bundle predates free framing entirely."
        )
        _fail(
            shell,
            reason="bundle.js does not contain current free-framing symbols",
            method="bundle_symbols",
            missing=missing,
            stale_hint=stale_hint,
        )
    return info


def write_engine_manifest(
    out_dir: Path | str,
    shell_info: dict[str, Any],
) -> Path:
    """Write a deterministic capability manifest into a generated project.

    Future ``--shell-from <generated project>`` runs verify the manifest and its
    bundle sha instead of guessing from minified bundle symbols.
    """
    out = Path(out_dir)
    capabilities = (
        [FREE_FRAMING_CAPABILITY] if shell_info.get("free_framing") else []
    )
    doc = {
        "schema": 1,
        "generator": "tools/asset_pipeline",
        "capabilities": capabilities,
        "free_framing": bool(shell_info.get("free_framing")),
        "engine": {"capabilities": list(capabilities)},
        "shell": {
            "bundle": "bundle.js",
            "bundle_sha256": shell_info.get("bundle_sha256"),
            "verified_by": shell_info.get("verification"),
        },
    }
    path = out / "engine-manifest.json"
    data = (json.dumps(doc, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode(
        "utf-8"
    )
    if not path.is_file() or path.read_bytes() != data:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(f".{path.name}.tmp")
        tmp.write_bytes(data)
        tmp.replace(path)
    return path
