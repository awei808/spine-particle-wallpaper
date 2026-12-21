"""Unity prefab tree walker (RectTransform / components / sort order / sprites).

Produces a normalised *raw* scene description in UI design pixels (canvas
centre origin, y up): drawable image layers (with sprite metadata), skeleton
nodes (SkeletonDataAsset refs), particle nodes (ParticleSystem / renderer
typetrees) and legacy Animation clips.
"""

from __future__ import annotations

import math
from pathlib import Path
from typing import Any

from ..errors import PipelineError
from .asset_refs import pptr_info, read_typetree, resolve_pptr, script_name
from .bundle_store import BundleEnv, BundleStore

SKIP_PATH_KEYWORDS = ("harmonious",)
SKIP_BG_NAMES = {
    "image_up",
    "image_down",
    "image_left",
    "image_right",
    "image_top",
    "image_bottom",
}


def _limit_edge_of(name: str) -> str | None:
    low = (name or "").lower()
    if low in ("image_up", "image_top"):
        return "top"
    if low in ("image_down", "image_bottom"):
        return "bottom"
    if low == "image_left":
        return "left"
    if low == "image_right":
        return "right"
    return None


def qmul(a: tuple[float, float, float, float], b: tuple[float, float, float, float]) -> tuple[float, float, float, float]:
    x1, y1, z1, w1 = a
    x2, y2, z2, w2 = b
    return (
        w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
        w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2,
        w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2,
        w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2,
    )


def qrot(q: tuple[float, float, float, float], v: tuple[float, float, float]) -> tuple[float, float, float]:
    qx, qy, qz, qw = q
    vx, vy, vz = v
    tx = 2.0 * (qy * vz - qz * vy)
    ty = 2.0 * (qz * vx - qx * vz)
    tz = 2.0 * (qx * vy - qy * vx)
    return (
        vx + qw * tx + (qy * tz - qz * ty),
        vy + qw * ty + (qz * tx - qx * tz),
        vz + qw * tz + (qx * ty - qy * tx),
    )


def z_deg_of(q: tuple[float, float, float, float]) -> float:
    deg = math.degrees(2.0 * math.atan2(q[2], q[3]))
    while deg > 180.0:
        deg -= 360.0
    while deg < -180.0:
        deg += 360.0
    return deg


def _rect_transform_fields(rt: dict[str, Any]) -> dict[str, Any]:
    lp = rt.get("m_LocalPosition") or {}
    sc = rt.get("m_LocalScale") or {}
    lr = rt.get("m_LocalRotation") or {}
    return {
        "local_position": (float(lp.get("x", 0.0)), float(lp.get("y", 0.0)), float(lp.get("z", 0.0))),
        "local_scale": (float(sc.get("x", 1.0)), float(sc.get("y", 1.0)), float(sc.get("z", 1.0))),
        "local_rotation": (
            float(lr.get("x", 0.0)),
            float(lr.get("y", 0.0)),
            float(lr.get("z", 0.0)),
            float(lr.get("w", 1.0)),
        ),
    }


def find_prefab(store: BundleStore, asset_path: str, bundle_rel: str = "03_prefabs/art_prefabs.ab") -> tuple[str, int]:
    be = store.get(bundle_rel)
    p = Path(asset_path.replace("\\", "/"))
    base = p.name.lower()
    parent = p.parent.name.lower()
    suffix_parent = f"/{parent}/{base}" if parent else ""
    hits = be.find_container("/" + base)
    if suffix_parent:
        exact = [h for h in hits if h[0].endswith(suffix_parent)]
        if exact:
            exact.sort(key=len)
            return exact[0]
    if hits:
        # prefer the exact art_prefabs element path if multiple
        hits.sort(key=lambda item: (0 if "/element/" in item[0] else 1, len(item[0])))
        return hits[0]
    go_name = Path(asset_path).stem
    hits = be.find_container_by_go_name(go_name)
    if hits:
        return hits[0]
    raise PipelineError(f"prefab {base!r} not found in {bundle_rel}")


class _WalkContext:
    def __init__(
        self,
        store: BundleStore,
        bundle_rel: str,
        bundle_env: BundleEnv,
        candidates: list[str],
        *,
        from_entity: bool = False,
    ) -> None:
        self.store = store
        self.bundle_rel = bundle_rel
        self.bundle_env = bundle_env
        self.candidates = candidates
        self.from_entity = from_entity
        self.images: list[dict[str, Any]] = []
        self.spines: list[dict[str, Any]] = []
        self.particles: list[dict[str, Any]] = []
        self.animations: list[dict[str, Any]] = []
        self.ordered_objects: list[dict[str, Any]] = []
        self.point_root: dict[str, Any] | None = None
        self.spine_scale_local: tuple[float, float, float] | None = None
        self.entity_point_root: dict[str, Any] | None = None
        self.cv_point: dict[str, Any] | None = None
        self.hit_areas: list[dict[str, Any]] = []
        self.warnings: list[str] = []
        self._node_seq = 0
        self._image_seq = 0

    def walk(
        self,
        go_pid: int,
        depth: int,
        ppos: tuple[float, float, float],
        pscale: tuple[float, float, float],
        pq: tuple[float, float, float, float],
        parent_rect_size: tuple[float, float],
        parent_pivot: tuple[float, float],
        path: str,
        cur_order: int | None,
        parent_active: bool = True,
    ) -> None:
        go = self.bundle_env.obj(go_pid)
        if go is None:
            return
        go_tt = read_typetree(go)
        name = str(go_tt.get("m_Name", "") or "")
        low = name.lower()
        active = bool(go_tt.get("m_IsActive", True))
        effective_active = parent_active and active
        cur_path = f"{path}/{name}" if path else name
        low_path = cur_path.lower()
        if any(k in low_path for k in SKIP_PATH_KEYWORDS):
            return
        rt_obj = None
        rt_kind = ""
        lr = (0.0, 0.0, 0.0, 1.0)
        ls = (1.0, 1.0, 1.0)
        lp = (0.0, 0.0, 0.0)
        comps: list[tuple[str, Any, dict[str, Any], str]] = []
        for c in go_tt.get("m_Component", []) or []:
            cp = c.get("component", c)
            cfid = int(cp.get("m_FileID", 0) or 0)
            cpid = int(cp.get("m_PathID", 0) or 0)
            if cfid != 0 or cpid == 0:
                continue
            co = self.bundle_env.obj(cpid)
            if co is None:
                continue
            ctn = co.type.name
            if ctn in ("Transform", "RectTransform"):
                rt_kind = ctn
                rt_obj = co
                continue
            if ctn == "CanvasRenderer":
                continue
            try:
                ctt = read_typetree(co)
            except Exception:
                ctt = {}
            if ctn == "MonoBehaviour":
                sn = script_name(
                    self.store, self.bundle_rel, self.bundle_env, ctt.get("m_Script"), self.candidates
                )
                comps.append((ctn, co, ctt, sn))
            else:
                comps.append((ctn, co, ctt, ""))

        is_rect = rt_kind == "RectTransform"
        rect_w = rect_h = 0.0
        piv = (0.5, 0.5)
        exact_lx = exact_ly = 0.0
        lz = 0.0
        cdx = cdy = 0.0
        rt_tt: dict[str, Any] = {}
        if rt_obj is not None:
            rt_tt = read_typetree(rt_obj)
            f = _rect_transform_fields(rt_tt)
            lp = f["local_position"]
            ls = f["local_scale"]
            lr = f["local_rotation"]
            if is_rect:
                ap = rt_tt.get("m_AnchoredPosition") or {}
                sd = rt_tt.get("m_SizeDelta") or {}
                amin = rt_tt.get("m_AnchorMin") or {}
                amax = rt_tt.get("m_AnchorMax") or {}
                pv = rt_tt.get("m_Pivot") or {}
                piv = (float(pv.get("x", 0.5)), float(pv.get("y", 0.5)))
                if depth == 0:
                    rect_w = float(sd.get("x", 0.0))
                    rect_h = float(sd.get("y", 0.0))
                    exact_lx = exact_ly = 0.0
                else:
                    pw, ph = parent_rect_size
                    ppvx, ppvy = parent_pivot
                    aminx = float(amin.get("x", 0.5))
                    aminy = float(amin.get("y", 0.5))
                    amaxx = float(amax.get("x", 0.5))
                    amaxy = float(amax.get("y", 0.5))
                    rect_w = pw * (amaxx - aminx) + float(sd.get("x", 0.0))
                    rect_h = ph * (amaxy - aminy) + float(sd.get("y", 0.0))
                    ax = (aminx + (amaxx - aminx) * piv[0] - ppvx) * pw
                    ay = (aminy + (amaxy - aminy) * piv[1] - ppvy) * ph
                    exact_lx = ax + float(ap.get("x", 0.0))
                    exact_ly = ay + float(ap.get("y", 0.0))
                    lz = lp[2]
                cdx = (0.5 - piv[0]) * rect_w
                cdy = (0.5 - piv[1]) * rect_h
            else:
                exact_lx, exact_ly, lz = lp
        rx, ry, rz = qrot(pq, (exact_lx * pscale[0], exact_ly * pscale[1], lz * pscale[2]))
        wx, wy, wz = ppos[0] + rx, ppos[1] + ry, ppos[2] + rz
        wsx, wsy, wsz = pscale[0] * ls[0], pscale[1] * ls[1], pscale[2] * ls[2]
        wq = qmul(pq, lr)
        zdeg = z_deg_of(wq)
        cdxw, cdyw, _ = qrot(wq, (cdx * wsx, cdy * wsy, 0.0))
        img_cx, img_cy = wx + cdxw, wy + cdyw

        mono_ord: int | None = None
        canv_ord: int | None = None
        sg_ord: int | None = None
        spin_deg_per_sec: float | None = None
        for ctn, co, ctt, sn in comps:
            if ctn == "MonoBehaviour" and sn == "TweenRotation":
                try:
                    dur = float(ctt.get("duration", 0.0) or 0.0)
                    frm = ctt.get("from") or {}
                    to = ctt.get("to") or {}
                    if dur > 1e-6:
                        spin_deg_per_sec = (float(to.get("z", 0.0)) - float(frm.get("z", 0.0))) / dur
                except Exception:
                    pass
            if ctn == "Canvas":
                try:
                    if ctt.get("m_OverrideSorting") or int(ctt.get("m_SortingOrder", 0) or 0) != 0:
                        canv_ord = int(ctt.get("m_SortingOrder", 0) or 0)
                except Exception:
                    pass
            elif ctn == "SortingGroup":
                try:
                    sg_ord = int(ctt.get("m_SortingOrder", 0) or 0)
                except Exception:
                    pass
            elif ctn == "MonoBehaviour":
                if "Order" in ctt and ctt.get("m_Enabled", 1):
                    try:
                        mono_ord = int(ctt["Order"])
                    except Exception:
                        pass
        node_order = (
            mono_ord
            if mono_ord is not None
            else (sg_ord if sg_ord is not None else (canv_ord if canv_ord is not None else cur_order))
        )

        self._node_seq += 1
        node_dfs = self._node_seq

        if (
            not self.from_entity
            and depth == 1
            and name == "Point_Root"
            and effective_active
        ):
            self.point_root = {
                "wx": wx,
                "wy": wy,
                "wz": wz,
                "wsx": wsx,
                "wsy": wsy,
                "wsz": wsz,
                "wq": wq,
                "rect_size": (rect_w, rect_h) if is_rect else parent_rect_size,
                "pivot": piv if is_rect else parent_pivot,
                "order": node_order if node_order is not None else 3,
            }

        # --- subtitle anchor / click hit area ---------------------------------
        # 背景 prefab 的 `Point_Root/Cv_Point` 是游戏对话气泡锚点（2026-12-20）：
        # 以前被 SKIP_PATH_KEYWORDS 跳过 ⇒ 未校准皮肤只能用模板默认（S9 的锚点），
        # 字幕气泡横向偏出。记录它在 prefab 根坐标系中的位置供 projector 换算。
        if name.lower() == "cv_point" and not self.from_entity and effective_active:
            self.cv_point = {
                "node": name,
                "path": cur_path,
                "x": round(wx, 4),
                "y": round(wy, 4),
            }
        is_hit_path = "hitarea" in low_path
        if is_hit_path and effective_active:
            # `SoulSpineHitArea/Image` 是透明 RaycastTarget：记录命中矩形（中心 + 世界尺寸）。
            for ctn, co, ctt, sn in comps:
                if ctn != "MonoBehaviour":
                    continue
                if not ctt.get("m_RaycastTarget") or not is_rect or rect_w <= 0 or rect_h <= 0:
                    continue
                col = ctt.get("m_Color") or {}
                self.hit_areas.append(
                    {
                        "node": name,
                        "path": cur_path,
                        "cx": round(img_cx, 4),
                        "cy": round(img_cy, 4),
                        "w": round(rect_w * abs(wsx), 4),
                        "h": round(rect_h * abs(wsy), 4),
                        "zdeg": round(zdeg, 4),
                        "color_alpha": float(col.get("a", 1.0)),
                    }
                )

        # --- components ----------------------------------------------------
        node_has_spine = False
        for ctn, co, ctt, sn in comps:
            if is_hit_path:
                # 命中区下的透明 Image 不是绘制层；已经记录为 hit_area
                continue
            if not effective_active:
                # Still record inactive Image nodes so a profile can opt in;
                # all other components are ignored.
                if ctn == "MonoBehaviour" and "m_Sprite" in ctt and sn == "Image":
                    self._record_image(
                        name, cur_path, node_order, node_dfs, wx, wy, wsx, wsy, wq, is_rect,
                        rect_w, rect_h, piv, cdxw, cdyw, img_cx, img_cy, co, ctt, sn, active,
                        spin_deg_per_sec,
                    )
                continue
            if ctn == "SpriteRenderer":
                if ctt.get("m_Enabled", 1):
                    self._record_sprite_renderer(
                        name, cur_path, node_order, node_dfs, wx, wy, wz, wsx, wsy, wq, img_cx, img_cy,
                        co, ctt, active,
                    )
                continue
            if ctn == "MonoBehaviour":
                if "m_Sprite" in ctt and sn in ("Image", "RawImage") and ctt.get("m_Enabled", 1):
                    self._record_image(
                        name, cur_path, node_order, node_dfs, wx, wy, wsx, wsy, wq, is_rect,
                        rect_w, rect_h, piv, cdxw, cdyw, img_cx, img_cy, co, ctt, sn, active,
                        spin_deg_per_sec,
                    )
                elif sn == "RawImage" and ctt.get("m_Enabled", 1):
                    # RawImage binds a Texture2D directly (no Sprite asset).
                    self._record_image(
                        name, cur_path, node_order, node_dfs, wx, wy, wsx, wsy, wq, is_rect,
                        rect_w, rect_h, piv, cdxw, cdyw, img_cx, img_cy, co, ctt, sn, active,
                        spin_deg_per_sec,
                    )
                elif "skeletonDataAsset" in ctt and ctt.get("m_Enabled", 1):
                    node_has_spine = True
                    sref = ctt.get("skeletonDataAsset")
                    sda_obj, sda_rel, _sda_env = resolve_pptr(
                        self.store, self.bundle_rel, self.bundle_env, sref, self.candidates
                    )
                    sda_name = ""
                    if sda_obj is not None:
                        sda_tt = read_typetree(sda_obj)
                        sda_name = str(sda_tt.get("m_Name", "") or "")
                    self.spines.append(
                        {
                            "node_name": name,
                            "path": cur_path,
                            "order": node_order,
                            "dfs": node_dfs,
                            "active": active,
                            "ui_x": wx,
                            "ui_y": wy,
                            "ui_wz": wz,
                            "wsx": wsx,
                            "wsy": wsy,
                            "wsz": wsz,
                            "wq": wq,
                            "zdeg": zdeg,
                            "from_entity": self.from_entity,
                            "script": sn,
                            "is_graphic": "Graphic" in (sn or ""),
                            "sda": (
                                {
                                    "bundle": sda_rel,
                                    "pid": int(getattr(sda_obj, "path_id", 0)) if sda_obj is not None else 0,
                                    "name": sda_name,
                                }
                                if sda_obj is not None
                                else None
                            ),
                            "flip_x": bool(ctt.get("initialFlipX", 0))
                            or wsx < 0.0
                            or qrot(wq, (1.0, 0.0, 0.0))[0] < -0.5,
                            "flip_y": bool(ctt.get("initialFlipY", 0))
                            or wsy < 0.0
                            or qrot(wq, (0.0, 1.0, 0.0))[1] < -0.5,
                            "starting_animation": ctt.get("startingAnimation") or ctt.get("_animationName"),
                            "node_scale": (wsx, wsy),
                            "pivot_offset": None,
                        }
                    )
                continue
            if ctn == "ParticleSystem":
                self._record_particle_components(
                    name, cur_path, node_order, node_dfs, wx, wy, wz, wsx, wsy, wsz, wq, lr,
                    ls, comps, co, ctt, active,
                )
                continue
            if ctn == "Animation":
                self._record_animation(name, cur_path, node_order, node_dfs, co, ctt)

        if (
            not self.from_entity
            and depth == 2
            and path.endswith("Point_Root")
            and name == "Spine_Scale"
            and effective_active
        ):
            self.spine_scale_local = ls

        self.ordered_objects.append(
            {
                "name": name,
                "path": cur_path,
                "order": node_order,
                "dfs": node_dfs,
                "active": effective_active,
                "ui_x": wx,
                "ui_y": wy,
                "wz": wz,
                "wsx": wsx,
                "wsy": wsy,
                "wq": wq,
                "depth": depth,
                "is_rect": is_rect,
                "rect_w": rect_w,
                "rect_h": rect_h,
                "pivot": piv,
            }
        )

        children = rt_tt.get("m_Children") if rt_tt else None
        if children:
            for ch in children:
                cfid = int(ch.get("m_FileID", 0) or 0)
                cpid = int(ch.get("m_PathID", 0) or 0)
                if cfid != 0 or not cpid:
                    continue
                ct = self.bundle_env.obj(cpid)
                if ct is None or ct.type.name not in ("Transform", "RectTransform"):
                    continue
                ctt = read_typetree(ct)
                cg_pptr = ctt.get("m_GameObject") or {}
                cg = int(cg_pptr.get("m_PathID", 0) or 0)
                if not cg:
                    continue
                csz = (rect_w, rect_h) if is_rect else parent_rect_size
                cpiv = piv if is_rect else parent_pivot
                self.walk(
                    cg,
                    depth + 1,
                    (wx, wy, wz),
                    (wsx, wsy, wsz),
                    wq,
                    csz,
                    cpiv,
                    cur_path,
                    node_order,
                    effective_active,
                )

    # ------------------------------------------------------------------
    def _resolve_sprite(self, co: Any, ctt: dict[str, Any]) -> dict[str, Any] | None:
        sref = ctt.get("m_Sprite")
        sp_obj, sp_rel, sp_env = resolve_pptr(
            self.store, self.bundle_rel, self.bundle_env, sref, self.candidates
        )
        if sp_obj is None or sp_obj.type.name != "Sprite":
            return None
        stt = read_typetree(sp_obj)
        rect = stt.get("m_Rect") or {}
        rd = stt.get("m_RD") or {}
        tr = rd.get("textureRect") or {}
        off = rd.get("textureRectOffset") or {}
        piv = stt.get("m_Pivot") or {}
        bd = stt.get("m_Border") or {}
        return {
            "name": str(stt.get("m_Name", "") or sp_obj.peek_name() or ""),
            "bundle": sp_rel,
            "pid": int(getattr(sp_obj, "path_id", 0)),
            "m_rect": {
                "width": float(rect.get("width", 0.0)),
                "height": float(rect.get("height", 0.0)),
            },
            "texture_rect": {
                "x": float(tr.get("x", 0.0)),
                "y": float(tr.get("y", 0.0)),
                "width": float(tr.get("width", 0.0)),
                "height": float(tr.get("height", 0.0)),
            },
            "texture_rect_offset": {
                "x": float(off.get("x", 0.0)),
                "y": float(off.get("y", 0.0)),
            },
            "pivot": {
                "x": float(piv.get("x", 0.5)),
                "y": float(piv.get("y", 0.5)),
            },
            "pixels_to_units": float(stt.get("m_PixelsToUnits", 100.0) or 100.0),
            "border": [
                float(bd.get("x", 0.0)),
                float(bd.get("y", 0.0)),
                float(bd.get("z", 0.0)),
                float(bd.get("w", 0.0)),
            ],
        }

    def _raw_image_sprite(self, ctt: dict[str, Any]) -> dict[str, Any] | None:
        """Describe a ``RawImage`` (``m_Texture`` + ``m_UVRect``) like a Sprite.

        Unity UV origin is bottom-left; ``crop`` is the sub-rectangle of the
        texture the RawImage displays, in texels with a top-left origin, so the
        projector can cut the exported PNG to exactly what is on screen.
        """
        tref = ctt.get("m_Texture") or {}
        if not tref or int(tref.get("m_PathID", 0) or 0) == 0:
            return None
        tobj, trel, _env = resolve_pptr(self.store, self.bundle_rel, self.bundle_env, tref, self.candidates)
        if tobj is None or tobj.type.name != "Texture2D":
            return None
        ttt = read_typetree(tobj)
        w = float(ttt.get("m_Width", 0) or 0)
        h = float(ttt.get("m_Height", 0) or 0)
        if w <= 0.0 or h <= 0.0:
            return None
        name = str(ttt.get("m_Name") or tobj.peek_name() or f"raw_{tobj.path_id}")
        uv = ctt.get("m_UVRect") or {}
        ux, uy = float(uv.get("x", 0.0) or 0.0), float(uv.get("y", 0.0) or 0.0)
        uw, uh = float(uv.get("width", 1.0) or 0.0), float(uv.get("height", 1.0) or 0.0)
        if uw <= 0.0 or uh <= 0.0:
            ux, uy, uw, uh = 0.0, 0.0, 1.0, 1.0
        crop = None
        if abs(ux) > 1e-6 or abs(uy) > 1e-6 or abs(uw - 1.0) > 1e-6 or abs(uh - 1.0) > 1e-6:
            crop = [round(ux * w, 3), round((1.0 - uy - uh) * h, 3), round(uw * w, 3), round(uh * h, 3)]
        return {
            "name": name,
            "bundle": trel,
            "pid": int(tobj.path_id),
            "m_rect": {"width": uw * w, "height": uh * h},
            "texture_rect": {"x": 0.0, "y": 0.0, "width": uw * w, "height": uh * h},
            "texture_rect_offset": {"x": 0.0, "y": 0.0},
            "pivot": {"x": 0.5, "y": 0.5},
            "pixels_to_units": 100.0,
            "border": [0.0, 0.0, 0.0, 0.0],
            "crop": crop,
        }

    def _record_image(
        self,
        name: str,
        cur_path: str,
        order: int | None,
        dfs: int,
        wx: float,
        wy: float,
        wsx: float,
        wsy: float,
        wq: tuple[float, float, float, float],
        is_rect: bool,
        rect_w: float,
        rect_h: float,
        piv: tuple[float, float],
        cdxw: float,
        cdyw: float,
        img_cx: float,
        img_cy: float,
        co: Any,
        ctt: dict[str, Any],
        sn: str,
        active: bool,
        spin_deg_per_sec: float | None = None,
    ) -> None:
        sp = self._raw_image_sprite(ctt) if sn == "RawImage" else self._resolve_sprite(co, ctt)
        if sp is None:
            return
        self._image_seq += 1
        seq = self._image_seq
        if not is_rect or rect_w <= 0.0 or rect_h <= 0.0:
            return
        mw = sp["m_rect"]["width"] or rect_w
        mh = sp["m_rect"]["height"] or rect_h
        tr = sp["texture_rect"]
        sx = abs(wsx) * (rect_w / mw) if mw else abs(wsx)
        sy = abs(wsy) * (rect_h / mh) if mh else abs(wsy)
        tr_w = tr["width"] if tr["width"] > 0 else mw
        tr_h = tr["height"] if tr["height"] > 0 else mh
        vis_w = tr_w * sx
        vis_h = tr_h * sy
        # offset of the trimmed sprite centre inside the RectTransform (y up)
        ldx = ((tr["x"] + tr_w / 2.0) - mw / 2.0) * sx
        ldy = ((tr["y"] + tr_h / 2.0) - mh / 2.0) * sy
        odx, ody, _ = qrot(wq, (ldx, ldy, 0.0))
        cx = img_cx + odx
        cy = img_cy + ody
        col = ctt.get("m_Color") or {}
        self.images.append(
            {
                "node_name": name,
                "path": cur_path,
                "order": order if order is not None else 0,
                "dfs": dfs,
                "image_seq": seq,
                "active": active,
                "component": sn,
                "sprite": sp,
                "ui_x": cx,
                "ui_y": cy,
                "ui_w": vis_w,
                "ui_h": vis_h,
                "rect_w": rect_w,
                "rect_h": rect_h,
                "wscale": (wsx, wsy),
                "zdeg": z_deg_of(wq),
                "color": [
                    float(col.get("r", 1.0)),
                    float(col.get("g", 1.0)),
                    float(col.get("b", 1.0)),
                    float(col.get("a", 1.0)),
                ],
                "image_type": int(ctt.get("m_Type", 0) or 0),
                "border": sp["border"],
                "crop": sp.get("crop"),
                "spin_deg_per_sec": float(spin_deg_per_sec) if spin_deg_per_sec is not None else 0.0,
                "limit_edge": _limit_edge_of(name),
            }
        )

    def _record_sprite_renderer(
        self,
        name: str,
        cur_path: str,
        order: int | None,
        dfs: int,
        wx: float,
        wy: float,
        wz: float,
        wsx: float,
        wsy: float,
        wq: tuple[float, float, float, float],
        img_cx: float,
        img_cy: float,
        co: Any,
        ctt: dict[str, Any],
        active: bool,
    ) -> None:
        sp = self._resolve_sprite(co, ctt)
        if sp is None:
            return
        self._image_seq += 1
        seq = self._image_seq
        # SpriteRenderer: size in world units = sprite rect / ppu * scale
        sx = -wsx if ctt.get("m_FlipX", False) else wsx
        sy = -wsy if ctt.get("m_FlipY", False) else wsy
        # UnityPy image dimensions are needed for trimmed size; read lazily in projector.
        w_px = (sp["m_rect"]["width"] or sp["texture_rect"]["width"]) / max(1e-6, sp["pixels_to_units"])
        h_px = (sp["m_rect"]["height"] or sp["texture_rect"]["height"]) / max(1e-6, sp["pixels_to_units"])
        vis_w = w_px * abs(sx)
        vis_h = h_px * abs(sy)
        px = (0.5 - sp["pivot"]["x"]) * w_px * sx
        py = (0.5 - sp["pivot"]["y"]) * h_px * sy
        odx, ody, _ = qrot(wq, (px, py, 0.0))
        col = ctt.get("m_Color") or {}
        self.images.append(
            {
                "node_name": name,
                "path": cur_path,
                "order": order if order is not None else 0,
                "dfs": dfs,
                "image_seq": seq,
                "active": active,
                "component": "SpriteRenderer",
                "sprite": sp,
                "ui_x": wx + odx,
                "ui_y": wy + ody,
                "ui_w": vis_w,
                "ui_h": vis_h,
                "rect_w": vis_w,
                "rect_h": vis_h,
                "wscale": (wsx, wsy),
                "zdeg": z_deg_of(wq),
                "color": [
                    float(col.get("r", 1.0)),
                    float(col.get("g", 1.0)),
                    float(col.get("b", 1.0)),
                    float(col.get("a", 1.0)),
                ],
                "image_type": 0,
                "border": sp["border"],
                "flip_x": bool(ctt.get("m_FlipX", False)),
                "flip_y": bool(ctt.get("m_FlipY", False)),
            }
        )

    def _record_particle_components(
        self,
        name: str,
        cur_path: str,
        order: int | None,
        dfs: int,
        wx: float,
        wy: float,
        wz: float,
        wsx: float,
        wsy: float,
        wsz: float,
        wq: tuple[float, float, float, float],
        lq: tuple[float, float, float, float],
        local_scale: tuple[float, float, float],
        comps: list[tuple[str, Any, dict[str, Any], str]],
        ps_obj: Any,
        ps_tt: dict[str, Any],
        active: bool,
    ) -> None:
        psr_tt: dict[str, Any] = {}
        psr_obj = None
        for ctn, co, ctt, _sn in comps:
            if ctn == "ParticleSystemRenderer":
                psr_tt = ctt
                psr_obj = co
                break
        if psr_obj is None:
            return
        em = ps_tt.get("EmissionModule") or {}
        if not em.get("enabled", False):
            return
        mats = []
        for m in psr_tt.get("m_Materials") or []:
            info = pptr_info(self.bundle_env, m)
            if info:
                mats.append(info)
        mesh_ref = pptr_info(self.bundle_env, psr_tt.get("m_Mesh"))
        # local transform z-rotation (golden nodeRotZ is local, not inherited)
        local_z = z_deg_of(lq)
        self.particles.append(
            {
                "node_name": name,
                "path": cur_path,
                "order": order if order is not None else 0,
                "dfs": dfs,
                "active": active,
                "ui_x": wx,
                "ui_y": wy,
                "ui_wz": wz,
                "wsx": wsx,
                "wsy": wsy,
                "wsz": wsz,
                "wq": wq,
                "lq": lq,
                "local_scale": (float(local_scale[0]), float(local_scale[1]), float(local_scale[2])),
                "scaling_mode": int(ps_tt.get("scalingMode", 0) or 0),
                "local_zdeg": local_z,
                "ps": ps_tt,
                "ps_pid": int(getattr(ps_obj, "path_id", 0) or 0),
                "psr": psr_tt,
                "materials": mats,
                "mesh": mesh_ref,
                "source_bundle": self.bundle_rel,
            }
        )

    def _record_animation(
        self,
        name: str,
        cur_path: str,
        order: int | None,
        dfs: int,
        co: Any,
        ctt: dict[str, Any],
    ) -> None:
        clip_ref = ctt.get("m_Animation")
        if not clip_ref or int(clip_ref.get("m_PathID", 0) or 0) == 0:
            anims = ctt.get("m_Animations") or []
            if anims:
                clip_ref = anims[0]
        info = pptr_info(self.bundle_env, clip_ref)
        if not info:
            return
        self.animations.append(
            {
                "node_name": name,
                "path": cur_path,
                "order": order if order is not None else 0,
                "dfs": dfs,
                "clip": info,
                "source_bundle": self.bundle_rel,
            }
        )


def walk_prefab_scene(
    store: BundleStore,
    *,
    bg_asset_path: str,
    entity_asset_path: str | None,
    candidates: list[str],
) -> dict[str, Any]:
    """Walk the background prefab and (optionally) the SoulAction entity prefab."""
    bundle_rel = "03_prefabs/art_prefabs.ab"
    bundle_env = store.get(bundle_rel)
    path, root_pid = find_prefab(store, bg_asset_path, bundle_rel)
    ctx = _WalkContext(store, bundle_rel, bundle_env, candidates)
    ctx.walk(root_pid, 0, (0.0, 0.0, 0.0), (1.0, 1.0, 1.0), (0.0, 0.0, 0.0, 1.0), (1700.0, 750.0), (0.5, 0.5), "", 0)

    point_root = ctx.point_root
    spine_scale = ctx.spine_scale_local or (0.1, 0.1, 1.0)

    if entity_asset_path and point_root is not None:
        try:
            ent_path, ent_pid = find_prefab(store, entity_asset_path, bundle_rel)
            ent_ctx = _WalkContext(store, bundle_rel, bundle_env, candidates, from_entity=True)
            base_scale = (
                point_root["wsx"] * spine_scale[0],
                point_root["wsy"] * spine_scale[1],
                point_root["wsz"] * spine_scale[2],
            )
            ent_ctx.walk(
                ent_pid,
                0,
                (point_root["wx"], point_root["wy"], point_root["wz"]),
                base_scale,
                point_root["wq"],
                point_root["rect_size"],
                point_root["pivot"],
                "Point_Root/SoulSpineCell/SpineRoot",
                point_root.get("order"),
            )
            for sp in ent_ctx.spines:
                sp["from_entity"] = True
                ctx.spines.append(sp)
            for im in ent_ctx.images:
                im["from_entity"] = True
                ctx.images.append(im)
            for pt in ent_ctx.particles:
                pt["from_entity"] = True
                ctx.particles.append(pt)
            ctx.hit_areas.extend(ent_ctx.hit_areas)
            # Action-FX spawn anchor ("Point_Root" inside the SoulAction entity).
            # Captured even when the node is INACTIVE: the game only activates it
            # while an effect is instantiated, but its transform is what the FX
            # prefab is parented to — requiring `active` left every such skin
            # unmounted (FX stayed at their local y of several thousand).
            for o in ent_ctx.ordered_objects:
                if str(o.get("name") or "") == "Point_Root":
                    ctx.entity_point_root = {
                        "x": float(o.get("ui_x", 0.0)),
                        "y": float(o.get("ui_y", 0.0)),
                        "sx": float(o.get("wsx", 1.0)),
                        "sy": float(o.get("wsy", 1.0)),
                        "wq": tuple(float(v) for v in (o.get("wq") or (0.0, 0.0, 0.0, 1.0))),
                        "order": int(o.get("order", 0) or 0),
                        "active": bool(o.get("active", True)),
                        "path": str(o.get("path") or ""),
                    }
                    break
            ctx.animations.extend(ent_ctx.animations)
            ctx.warnings.extend(ent_ctx.warnings)
        except Exception as exc:
            ctx.warnings.append(f"entity prefab walk failed: {type(exc).__name__}: {exc}")

    return {
        "prefab_path": path,
        "prefab_bundle": bundle_rel,
        "root_pid": root_pid,
        "images": ctx.images,
        "spines": ctx.spines,
        "particles": ctx.particles,
        "animations": ctx.animations,
        "order_nodes": ctx.ordered_objects,
        "point_root": point_root,
        "entity_point_root": ctx.entity_point_root,
        "cv_point": ctx.cv_point,
        "hit_areas": ctx.hit_areas,
        "spine_scale_local": list(spine_scale),
        "warnings": ctx.warnings,
    }
