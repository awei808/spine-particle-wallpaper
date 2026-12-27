"""Max-frame thumbnail generation for the free-framing settings UI.

``config.frameThumbnail`` points at an ``assets/`` image used as the preview
map background in 「画面调整 → 位置大小选择」.  The thumbnail must show the
full **maximum frame** on the idle pose (no greeting/touch animation, no UI
overlays).  Geometry comes from :mod:`tools.asset_pipeline.frame_geometry`
(single Python mirror of ``src/frameGeometry.ts``).

The thumbnail is rendered by the project's own engine shell from its current
``assets/config.json``, so it uses the same ``projection`` (including
orthographic) as the wallpaper; the injected localStorage payload only pins
free framing / idle state and never overrides ``projection`` (config-only).
Geometry is projection-independent (see :mod:`frame_geometry`).

The browser renderer uses Playwright lazily; callers that cannot render
(missing shell, missing Playwright, timeout) get ``generated: False`` with an
actionable reason instead of a crash.
"""

from __future__ import annotations

import json
import os
import threading
import uuid
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable

from .frame_geometry import frame_bounds, frame_bounds_rect, thumbnail_viewport_size

THUMBNAIL_WIDTH = 850


def thumbnail_filename(slug: str) -> str:
    return f"{slug}_FrameThumb.png"


def _slug_from_project(project_dir: Path, config: dict[str, Any]) -> str:
    return str(project_dir.name)


def _local_storage_payload(cfg: dict[str, Any]) -> dict[str, Any]:
    bounds = frame_bounds_rect(cfg)
    return {
        # Projection comes from config.json only; never pin it in localStorage.
        "fitAdaptive": False,
        "frameFill": "contain",
        # Explicit full max-frame rect: post-P1 the runtime default is
        # design-width based, but the preview map must show the entire max frame.
        "frameRect": bounds,
        "showDisclaimer": False,
        "showArchive": False,
        "panelOpen": False,
        "cornerCollapsed": True,
        # Idle-only capture: disable auto events / idle sequence.
        "resumeKinds": [],
        "touchKinds": [],
        "standbyKinds": [],
        "idleSequenceEnabled": False,
    }


def _local_storage_script(cfg: dict[str, Any]) -> str:
    return (
        "try { localStorage.setItem('wb.swe.settings.v1', "
        + json.dumps(json.dumps(_local_storage_payload(cfg)))
        + "); } catch (e) {}"
    )


class _QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        pass


class _LocalServer:
    def __init__(self, directory: Path) -> None:
        self._directory = directory
        self._server: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None
        self.port = 0

    def __enter__(self) -> "_LocalServer":
        handler = partial(_QuietHandler, directory=str(self._directory))
        self._server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        self.port = int(self._server.server_address[1])
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        return self

    def __exit__(self, *exc: Any) -> None:
        if self._server is not None:
            self._server.shutdown()
            self._server.server_close()
        if self._thread is not None:
            self._thread.join(timeout=2)


def _render_with_playwright(
    project_dir: Path,
    cfg: dict[str, Any],
    out_path: Path,
    *,
    width: int,
    timeout_ms: int,
    settle_ms: int,
) -> dict[str, Any]:
    """Render the project's idle max frame to ``out_path`` via Playwright.

    The page loads the project's own config.json, so the capture follows its
    ``projection``; only free-framing / idle localStorage switches are injected.
    """
    try:
        from playwright.sync_api import sync_playwright
    except Exception as exc:  # pragma: no cover - environment dependent
        return {"ok": False, "reason": f"playwright unavailable: {type(exc).__name__}: {exc}"}
    vw, vh = thumbnail_viewport_size(cfg, width)
    script = _local_storage_script(cfg)
    errs: list[str] = []
    locked = False
    with _LocalServer(project_dir) as srv:
        try:
            with sync_playwright() as pw:
                browser = pw.chromium.launch(
                    headless=True,
                    args=[
                        "--use-angle=swiftshader",
                        "--enable-unsafe-swiftshader",
                        "--ignore-gpu-blocklist",
                        "--mute-audio",
                        "--autoplay-policy=no-user-gesture-required",
                    ],
                )
                try:
                    context = browser.new_context(
                        viewport={"width": vw, "height": vh}, device_scale_factor=1
                    )
                    context.add_init_script(script)
                    page = context.new_page()
                    page.on("pageerror", lambda e: errs.append(str(e)))
                    page.goto(
                        f"http://127.0.0.1:{srv.port}/index.html",
                        wait_until="networkidle",
                        timeout=timeout_ms,
                    )
                    page.wait_for_selector("canvas", timeout=timeout_ms)
                    page.wait_for_function(
                        "window.__WB_DIALOGUE__ && typeof window.__WB_DIALOGUE__.lockIdle === 'function'",
                        timeout=timeout_ms,
                    )
                    locked = bool(page.evaluate("window.__WB_DIALOGUE__.lockIdle()"))
                    page.wait_for_timeout(max(0, settle_ms))
                    idle_ok = bool(
                        page.evaluate(
                            "() => { const d = window.__WB_DIALOGUE__;"
                            " return !!d && !d.isBusy() && !d.playing(); }"
                        )
                    )
                    if not idle_ok:
                        page.evaluate("window.__WB_DIALOGUE__.lockIdle()")
                        page.wait_for_timeout(300)
                    page.evaluate(
                        "() => { for (const el of Array.from(document.body.children)) {"
                        " if (el.tagName !== 'CANVAS') el.style.display = 'none'; } }"
                    )
                    page.wait_for_timeout(150)
                    out_path.parent.mkdir(parents=True, exist_ok=True)
                    tmp = out_path.with_name(
                        f".{out_path.stem}.tmp-{uuid.uuid4().hex[:8]}{out_path.suffix}"
                    )
                    try:
                        page.locator("canvas").screenshot(path=str(tmp), type="png")
                        if not tmp.is_file() or tmp.stat().st_size == 0:
                            return {"ok": False, "reason": "screenshot produced no file"}
                        tmp.replace(out_path)
                    finally:
                        tmp.unlink(missing_ok=True)
                    context.close()
                finally:
                    browser.close()
        except Exception as exc:
            return {"ok": False, "reason": f"browser render failed: {type(exc).__name__}: {exc}"}
    return {
        "ok": True,
        "viewport": [vw, vh],
        "bounds": list(frame_bounds(cfg)),
        "idleLocked": locked,
        "pageErrors": errs[:3],
    }


Renderer = Callable[[Path, dict[str, Any], Path], dict[str, Any]]


def generate_frame_thumbnail(
    project_dir: Path | str,
    *,
    slug: str | None = None,
    width: int = THUMBNAIL_WIDTH,
    timeout_ms: int = 90000,
    settle_ms: int = 4500,
    renderer: Renderer | None = None,
) -> dict[str, Any]:
    """Render and write ``assets/<slug>_FrameThumb.png`` for a project.

    Returns ``{"generated": bool, "file": str|None, "reason": str|None, ...}``.
    Does not modify ``config.json``; callers attach ``file`` to the config.
    """
    if int(width) <= 0:
        return {"generated": False, "file": None, "reason": "width must be positive"}
    project = Path(project_dir)
    config_path = project / "assets" / "config.json"
    if not config_path.is_file():
        return {"generated": False, "file": None, "reason": f"missing config: {config_path}"}
    try:
        cfg = json.loads(config_path.read_text(encoding="utf-8-sig"))
        if not isinstance(cfg, dict):
            raise ValueError("config is not an object")
    except Exception as exc:
        return {"generated": False, "file": None, "reason": f"config parse error: {exc}"}
    if not ((project / "index.html").is_file() and (project / "bundle.js").is_file()):
        return {
            "generated": False,
            "file": None,
            "reason": "engine shell missing (index.html/bundle.js)",
        }
    slug_value = slug or _slug_from_project(project, cfg)
    filename = thumbnail_filename(slug_value)
    out_path = project / "assets" / filename
    try:
        if renderer is not None:
            info = renderer(project, cfg, out_path)
        else:
            info = _render_with_playwright(
                project,
                cfg,
                out_path,
                width=width,
                timeout_ms=timeout_ms,
                settle_ms=settle_ms,
            )
    except Exception as exc:
        info = {"ok": False, "reason": f"renderer failed: {type(exc).__name__}: {exc}"}
    if not isinstance(info, dict) or not info.get("ok"):
        reason = (info or {}).get("reason") if isinstance(info, dict) else "renderer failed"
        return {"generated": False, "file": None, "reason": str(reason)}
    if not out_path.is_file():
        return {"generated": False, "file": None, "reason": "renderer reported ok but file is missing"}
    return {
        "generated": True,
        "file": filename,
        "path": str(out_path),
        **{k: v for k, v in info.items() if k != "ok"},
    }


def write_frame_thumbnail_config(config_path: Path | str, filename: str) -> None:
    """Atomically set ``frameThumbnail`` in config.json (UTF-8, 2-space style)."""
    path = Path(config_path)
    cfg = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(cfg, dict):
        raise ValueError(f"config is not an object: {path}")
    cfg["frameThumbnail"] = filename
    data = (json.dumps(cfg, ensure_ascii=False, indent=2) + chr(10)).encode("utf-8")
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
