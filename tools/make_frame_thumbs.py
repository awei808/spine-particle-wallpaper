#!/usr/bin/env python3
"""Generate max-frame thumbnails of generated wallpapers via Playwright.

Runs each wallpaper in a fresh browser context (fresh localStorage) with
fitAdaptive:false so the free-frame view shows the full max frame when the
viewport aspect equals the max-frame aspect. Captures only the WebGL canvas.

★ Thumbnail must show **idle** (待机动作), not a greeting/touch action:
auto events are disabled through localStorage overrides and the page is
explicitly locked to idle via `__WB_DIALOGUE__.lockIdle()` as soon as the
engine is ready (before boot greeting), then we wait for the picture to
settle before screenshotting.
"""
import json
import math
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
WP_ROOT = ROOT / "build" / "wallpapers"
OUT_DIR = ROOT / "work" / "frame_thumbs"
BASE_URL = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8841"
TARGET_W = int(sys.argv[2]) if len(sys.argv) > 2 else 850
SLUGS = sys.argv[3:] or [
    "Asuna_S9",
    "Asuna_S8",
    "Freesia_S6",
    "Colcher_S2",
    "Akaset_S4",
]


def frame_bounds(cfg: dict) -> tuple[float, float, float, float]:
    """Mirror frameGeometry.maxFrameRectOf (bottom-most texture coverage)."""
    W = cfg.get("width", 1700)
    H = cfg.get("height", 750)
    fov = cfg.get("fov", 75)
    cam_x = cfg.get("cameraX", 0)
    tan_half = math.tan(math.radians(fov) / 2)
    layers = []
    for m in cfg.get("meshes") or []:
        if not isinstance(m, dict) or m.get("type") != "texture" or not isinstance(m.get("position"), dict):
            continue
        layers.append(m)
    if not layers:
        return (0.0, 0.0, W, H)
    b = min(layers, key=lambda m: m["position"]["z"])
    w = (b.get("width") or 1) * (b.get("scale") or 1)
    h = (b.get("height") or 1) * (b.get("scale") or 1)
    z = abs(b["position"]["z"])
    half_h = z * tan_half
    bottom = b["position"]["y"] - h / 2
    cam_y = half_h + bottom if half_h + bottom > 0 else 0
    px_world = (2 * half_h) / H
    x0 = W / 2 + (b["position"]["x"] - w / 2 - cam_x) / px_world
    x1 = W / 2 + (b["position"]["x"] + w / 2 - cam_x) / px_world
    y0 = H / 2 - (b["position"]["y"] + h / 2 - cam_y) / px_world
    y1 = H / 2 - (b["position"]["y"] - h / 2 - cam_y) / px_world
    return (min(x0, x1), min(y0, y1), abs(x1 - x0), abs(y1 - y0))


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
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
        for slug in SLUGS:
            cfg_path = WP_ROOT / slug / "assets" / "config.json"
            if not cfg_path.is_file():
                print(f"[skip] {slug}: no config at {cfg_path}")
                continue
            cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
            bx, by, bw, bh = frame_bounds(cfg)
            vw = TARGET_W
            vh = max(1, round(vw * bh / bw))
            context = browser.new_context(viewport={"width": vw, "height": vh}, device_scale_factor=1)
            context.add_init_script(
                "try { localStorage.setItem('wb.swe.settings.v1', JSON.stringify({"
                "fitAdaptive:false, frameFill:'contain', showDisclaimer:false, "
                "showArchive:false, panelOpen:false, cornerCollapsed:true, "
                # 缩略图必须拍待机动作：先关掉全部事件通道与常驻序列，防止任何自动动作触发
                "resumeKinds:[], touchKinds:[], standbyKinds:[], idleSequenceEnabled:false"
                "})); } catch (e) {}"
            )
            page = context.new_page()
            errs = []
            page.on("pageerror", lambda e: errs.append(str(e)))
            url = f"{BASE_URL}/{slug}/index.html"
            page.goto(url, wait_until="networkidle", timeout=90000)
            page.wait_for_selector("canvas", timeout=60000)
            # 引擎资源就绪后立刻强制锁定待机（取消动作/排队/常驻序列 + 清定时器 + 锁事件闸门），
            # 避免开机问候（greetingDelayMs 后触发）被截进缩略图。
            page.wait_for_function(
                "window.__WB_DIALOGUE__ && typeof window.__WB_DIALOGUE__.lockIdle === 'function'",
                timeout=60000,
            )
            locked = page.evaluate("window.__WB_DIALOGUE__.lockIdle()")
            if not locked:
                print(f"[warn] {slug}: lockIdle() 返回 false（骨架未切回常驻动画）")
            page.wait_for_timeout(4500)
            idle_ok = page.evaluate(
                "() => { const d = window.__WB_DIALOGUE__;"
                " return !!d && !d.isBusy() && !d.playing(); }"
            )
            if not idle_ok:
                page.evaluate("window.__WB_DIALOGUE__.lockIdle()")
                page.wait_for_timeout(500)
                idle_ok = page.evaluate(
                    "() => { const d = window.__WB_DIALOGUE__;"
                    " return !!d && !d.isBusy() && !d.playing(); }"
                )
            if not idle_ok:
                print(f"[warn] {slug}: 截图前仍未处于待机（busy/playing 非空）")
            # Hide every overlay (corner buttons, bubbles, panels, fit error…) so
            # the screenshot contains only the WebGL canvas.
            page.evaluate(
                """() => {
                  for (const el of Array.from(document.body.children)) {
                    if (el.tagName !== 'CANVAS') {
                      el.style.display = 'none';
                    }
                  }
                }"""
            )
            page.wait_for_timeout(300)
            out = OUT_DIR / f"{slug}.png"
            page.locator("canvas").screenshot(path=str(out))
            # Sanity: mean/std of pixels to detect a blank frame.
            from PIL import Image
            import numpy as np

            arr = np.asarray(Image.open(out).convert("RGB"), dtype=np.float32)
            print(
                f"[thumb] {slug:12s} {vw}x{vh} bounds=({bx:.1f},{by:.1f},{bw:.1f},{bh:.1f}) "
                f"idleLocked={locked} idleOk={idle_ok} "
                f"mean={arr.mean():.1f} std={arr.std():.1f} errs={len(errs)} -> {out}"
            )
            if errs:
                print("  pageerrors:", errs[:3])
            context.close()
        browser.close()


if __name__ == "__main__":
    main()
