"""S2 normalisation: decoded prefab scene -> canonical scene_model."""

from __future__ import annotations

import math
from pathlib import Path
from typing import Any

from .action_effects import build_action_effects
from .events_builder import (
    apply_phase_animations,
    build_events,
    collect_animation_names,
)
from spine_particle_decoder.bundle_store import BundleStore
from spine_particle_decoder.particle import animation_rotation_map, build_particle_model
from ..decode.pointer_textures import resolve_pointer_trail_textures
from spine_particle_decoder.prefab_walk import qmul, qrot, z_deg_of
from ..decode.spine_unit import (
    animation_exists,
    animation_names_with_suffix,
    describe_sda,
    pick_animation,
    read_skel_bytes,
)
from ..framing import normalize_explicit_frame_rect
from ..profiles import (
    DEFAULT_PROFILE,
    LEGACY_NO_OVERRIDE_WARNING,
    profile_public_summary,
    profile_warnings,
)
from ..sources.lua_source import LuaTableRepository

_SKIP_IMAGE_NAMES = {
    "image_up",
    "image_down",
    "image_left",
    "image_right",
    "image_top",
    "image_bottom",
}

# ---------------------------------------------------------------------------
# sortingFudge / action-effect ordering helpers
#
# Unity sorts equal-SortedComponentOrder transparent renderers by distance to
# the camera, biased by ParticleSystemRenderer.sortingFudge:
#   * prefab local z smaller  = closer to the camera = drawn in front;
#   * sortingFudge smaller    = biased closer to the camera = drawn in front
#     (Unity docs: "Lower values increase the relative chance that particle
#     systems are drawn over other transparent GameObjects").
#
# This pipeline's config/world z uses the opposite sign convention: the camera
# sits at z = 0 looking down -Z and every layer is negative; transparent
# renderers are drawn far→near by z, so **larger config z = closer = in front**.
# The engine applies `mesh.position.z = layerZ + zShift` with
#   zShift = -(sortingFudge * fudgeToZ)
# (ParticleAnimator.ts), therefore a POSITIVE `fudgeToZ` turns smaller fudge
# into a larger zShift → larger world z → in front.  We also fold the same
# rule into the action-effect z assignment (equal-order layers compare local_z
# first, then fudge within the same local-z plane; smaller = front = larger
# config z) so the pipeline output is already correct even when the runtime
# ignores `fudgeToZ`.
#
# SCOPE / EXPECTATION (2026-12-29):
#   * Action-effect particles already carry statically sorted z; they do NOT
#     emit `renderer.fudgeToZ` (single source of truth, no double bias).
#   * Background particles keep the legacy `(order, dfs)` z layout (§1.9 known
#     limitation: background-only order groups are not re-sorted by prefab z).
#     Their `renderer.fudgeToZ` is therefore a bounded same-z tie-break /
#     within-layer micro-adjustment only — it intentionally does NOT cross
#     layer gaps (|zShift| <= 0.05 * zStep), so the 874/1290 non-zero-fudge
#     systems must NOT be described as fully re-ordered end-to-end.
#   * `sortingFudge == 0` emits no `fudgeToZ` field at all (no meaningless
#     multiplier on renderers that have no bias).
# ---------------------------------------------------------------------------

FUDGE_TO_Z = 0.1  # nominal world-z bias per 1 unit of sortingFudge
FUDGE_TO_Z_MAX_SHIFT_RATIO = 0.05  # cap |fudge * fudgeToZ| at 5% of zStep


def _fudge_to_z(sorting_fudge: float, z_step: float) -> float:
    """Return ``renderer.fudgeToZ`` for ``sorting_fudge`` (0 for fudge == 0).

    Unity's exact dimensionless-fudge-to-distance formula is unpublished, so
    the pipeline picks a documented conversion that:
      * omits the field for zero fudge (returns 0) — no meaningless bias;
      * is strictly monotonic for non-zero fudge: more negative fudge => larger
        positive zShift (``zShift = -(fudge * fudgeToZ)``) => further toward
        the camera;
      * never flings extreme authoring values (9999 / -5000) across many
        layers: |zShift| is bounded by ``0.05 * zStep`` via a smooth rational
        compression, keeping typical fudge values (-1..-4) close to the
        nominal 0.1 world-z-per-fudge.  For background particles this is a
        same-z tie-break / within-layer micro-adjustment, not a cross-layer
        reorder.
    """
    try:
        step_f = float(z_step)
    except (TypeError, ValueError):
        step_f = 10.0
    if not math.isfinite(step_f) or step_f <= 1e-9:
        step_f = 10.0
    try:
        f = abs(float(sorting_fudge))
    except (TypeError, ValueError):
        f = 0.0
    if not math.isfinite(f):
        f = 0.0
    if f <= 1e-12:
        return 0.0
    base = FUDGE_TO_Z
    cap = step_f * FUDGE_TO_Z_MAX_SHIFT_RATIO
    return base / (1.0 + f * base / max(cap, 1e-9))


def _action_effect_depth(item: dict[str, Any]) -> tuple[float, float]:
    """Unity equal-order sort key for an action-effect particle.

    ``meta.ui_wz`` is the prefab-local Z recorded by ``prefab_walk`` (smaller =
    front) and is the primary same-layer key.  ``renderer.sortingFudge`` biases
    rendering within the same local-z plane (smaller = front; Alisa_S3's
    paper-book layers all share local z = 0 and differ only by fudge).  The
    tuple is compared lexicographically: smaller key = closer/front.  Missing
    local z (old cached scene) falls back to 0.
    """
    meta = item.get("meta") or {}
    model = item.get("model") or {}
    local_z = _finite_float(meta.get("ui_wz"), 0.0)
    if local_z is None:
        local_z = 0.0
    renderer = model.get("renderer")
    fudge = 0.0
    if isinstance(renderer, dict):
        value = _finite_float(renderer.get("sortingFudge"), 0.0)
        if value is not None:
            fudge = value
    return (local_z, fudge)


def _action_effect_sort_key(
    item: dict[str, Any],
) -> tuple[float, float, float, str]:
    """Bottom→top ordering: larger local z, then larger fudge, then DFS."""
    meta = item.get("meta") or {}
    model = item.get("model") or {}
    dfs = _finite_float(meta.get("dfs"), 0.0)
    if dfs is None:
        dfs = 0.0
    local_z, fudge = _action_effect_depth(item)
    return (-local_z, -fudge, dfs, str(model.get("name") or ""))


def _s_at(z: float, fov: float, height: float) -> float:
    return 2.0 * abs(z) * math.tan(math.radians(fov / 2.0)) / height


def _candidates_for(selected: dict[str, Any]) -> list[str]:
    deps = list(selected.get("prefab_dependency_bundles") or [])
    if selected.get("prefab_bundles"):
        deps = list(selected.get("prefab_bundles")) + deps
    for x in (
        "03_prefabs/art_prefabs.ab",
        "03_prefabs/ui.ab",
        "15_shader/15_shader_base.ab",
        "05_images/common.ab",
    ):
        if x not in deps:
            deps.append(x)
    seen: set[str] = set()
    out: list[str] = []
    for d in deps:
        if d and d not in seen:
            seen.add(d)
            out.append(d)
    return out


def _spine_is_main_fallback(sp_raw: dict[str, Any]) -> bool:
    """Last-resort main-spine guess when no event animation can decide.

    The authoritative rule is "the skeleton that owns the action animations"
    (see ``build_scene_model``); this fallback only looks at the entity
    hierarchy (``Point_Root/SoulSpineCell/SpineRoot/<char>/<node>``) and the
    character node name, never at arbitrary path keywords.
    """
    if not sp_raw.get("from_entity"):
        return False
    path = str(sp_raw.get("path") or "")
    parts = path.split("/")
    if len(parts) == 5 and parts[:3] == ["Point_Root", "SoulSpineCell", "SpineRoot"]:
        return str(sp_raw.get("node_name") or "").lower().endswith("_person")
    return False


def _cloud_overlay_reason(
    sp_raw: dict[str, Any], skel_name: str | None = None
) -> str | None:
    """Why a raw spine node is the ignored HarmoniousMask cloud overlay.

    Returns ``"path"`` for the generic ``HarmoniousMask`` prefab path segment
    and ``"skeleton"`` for the ``MainUI_Cloud.skel`` fallback; ``None`` for
    normal spine nodes.
    """
    path = str(sp_raw.get("path") or "").replace("\\", "/").strip("/")
    if any(seg.lower() == "harmoniousmask" for seg in path.split("/") if seg):
        return "path"
    name = str(skel_name or sp_raw.get("_skel_name") or "").replace("\\", "/")
    if Path(name).name.lower() == "mainui_cloud.skel":
        return "skeleton"
    return None


def _is_cloud_overlay_spine(sp_raw: dict[str, Any], skel_name: str | None = None) -> bool:
    """Whether a raw spine node is the game's HarmoniousMask cloud overlay.

    The ``HarmoniousMask`` subtree (usually ``MainUI_Cloud`` under
    ``SoulDress_<char>/HarmoniousMask/``) is a game-only anti-censorship layer;
    wallpapers must not ship it.
    """
    return _cloud_overlay_reason(sp_raw, skel_name) is not None


def _select_main_spine(
    spine_entries: list[dict[str, Any]],
    skel_bytes_by_name: dict[str, bytes],
    required_action_anims: list[str],
    hint: str,
    warnings: list[str],
) -> None:
    """Mark exactly one spine entry as the character (``is_main``).

    Priority: explicit profile hint > skeleton owning the action animations >
    entity-hierarchy fallback > first entity spine.  Never uses arbitrary path
    keywords such as ``bg_``/``cloud``/``harmonious``.
    """
    if not spine_entries:
        return
    for entry in spine_entries:
        entry["is_main"] = False
    if hint:
        for entry in spine_entries:
            if hint in (
                entry["skeleton_name"],
                str(entry["raw"].get("node_name") or ""),
            ):
                entry["is_main"] = True
                return
    if required_action_anims:
        scored = []
        for entry in spine_entries:
            raw_b = skel_bytes_by_name.get(entry["skeleton_name"], b"")
            score = sum(
                1 for n in required_action_anims if animation_exists(raw_b, str(n))
            )
            scored.append((score, bool(entry["raw"].get("from_entity")), entry))
        best = max((x[0] for x in scored), default=0)
        if best > 0:
            winners = [e for sc, _fe, e in scored if sc == best]
            fe_winners = [e for e in winners if e["raw"].get("from_entity")]
            if fe_winners:
                winners = fe_winners
            winners[0]["is_main"] = True
            if len(winners) > 1:
                warnings.append(
                    "multiple spines match the action animations ("
                    + ", ".join(e["skeleton_name"] for e in winners)
                    + f"); using {winners[0]['skeleton_name']}"
                )
            return
    for entry in spine_entries:
        if _spine_is_main_fallback(entry["raw"]):
            entry["is_main"] = True
            return
    cand = next(
        (e for e in spine_entries if e["raw"].get("from_entity")),
        spine_entries[0],
    )
    cand["is_main"] = True
    warnings.append(f"no main spine matched; falling back to {cand['skeleton_name']}")


def _unresolvable_projections(
    events: list[Any],
    skel_raw: bytes,
    suffix: str,
    family_id: str,
) -> list[str]:
    """``"<animation> (<event id>)"`` for entries whose renamed animation is not in the skeleton.

    Mirrors the engine's ``resolveEntryAnimation``: ``phaseAnimations[family]``
    first, otherwise ``<animation><suffix>``.
    """
    missing: list[str] = []
    for ev in events:
        if not isinstance(ev, dict):
            continue
        base = ev.get("animation")
        if not isinstance(base, str) or not base:
            continue
        pa = ev.get("phaseAnimations")
        override = pa.get(family_id) if isinstance(pa, dict) else None
        suffix_low = suffix.lower()
        want = (
            override
            if isinstance(override, str) and override
            else (base if base.lower().endswith(suffix_low) else base + suffix)
        )
        if not animation_exists(skel_raw, want):
            missing.append(f"{want!r} ({ev.get('id')})")
    return missing


def _mount_action_particles(
    action_particles: list[dict[str, Any]],
    entity_point_root: dict[str, Any] | None,
    width: float,
    height: float,
    warnings: list[str] | None = None,
    *,
    skip_prefabs: set[str] | None = None,
) -> bool:
    """Mount action-FX prefabs under the entity's ``Point_Root``.

    The game instantiates the action-effect prefab (``CfgEffectTable`` →
    ``CfgEffectEntityTable.PrefabName``) as a child of the SoulAction entity's
    ``Point_Root`` — the node may be inactive until the effect spawns, but its
    transform is what the prefab's local coordinates refer to (Colcher_S2
    ``Colcher_Dress02_Greet`` y≈8367, S8 touch FX y≈1829, Benten_S2 y≈5394 with an
    internal 9.879x container that exactly cancels the Point_Root scale 0.1012).
    So every group is mounted by default.  A golden-pinned profile that needs
    to keep a prefab at its original local coordinates lists it explicitly in
    ``actionEffectMountSkip`` (per-prefab data, never a screen-bounds guess).

    The anchor is the entity ``Point_Root`` (active or not). Entities without one
    fall back to the character spine transform, as the reference toolchain does
    (position + ``ui_per_spine`` scale).

    Hierarchy-scaling particles inherit the mount scale (mean of |sx|,|sy| as
    the engine's localScale is scalar; non-uniform mounts are an approximation);
    Unity scalingMode=Local particles keep their own-scale (already converted
    to design px by design_px_per_world_unit) localScale. Mount Z rotation
    is applied to nodeRotZ (or composed into nodeQuat when present).
    """
    if not action_particles:
        return False
    if not isinstance(entity_point_root, dict):
        if warnings is not None:
            warnings.append(
                "action FX: entity Point_Root is missing and no character spine "
                "transform is available; left unmounted"
            )
        return False
    groups: dict[str, list[dict[str, Any]]] = {}
    for item in action_particles:
        meta = item.get("meta") or {}
        key = str(
            meta.get("effect_prefab")
            or meta.get("effect_id")
            or meta.get("raw_node_name")
            or ""
        )
        groups.setdefault(key, []).append(item)
    mounted_any = False
    for key, group in groups.items():
        if skip_prefabs and key in skip_prefabs:
            continue
        mx = float(entity_point_root.get("x", 0.0))
        my = float(entity_point_root.get("y", 0.0))
        msx = float(entity_point_root.get("sx", 1.0))
        msy = float(entity_point_root.get("sy", 1.0))
        mq = tuple(
            float(v) for v in (entity_point_root.get("wq") or (0.0, 0.0, 0.0, 1.0))
        )
        mount_z_deg = z_deg_of(mq)
        mount_scale = 0.5 * (abs(msx) + abs(msy))
        if mount_scale <= 1e-9:
            mount_scale = 1.0
        for item in group:
            meta = item.get("meta") or {}
            model = item.get("model") or {}
            ux = float(meta.get("ui_x", 0.0))
            uy = float(meta.get("ui_y", 0.0))
            rx, ry, _ = qrot(mq, (ux * msx, uy * msy, 0.0))
            meta["raw_ui_x"] = ux
            meta["raw_ui_y"] = uy
            meta["ui_x"] = mx + rx
            meta["ui_y"] = my + ry
            meta["mounted_point_root"] = True
            if int(meta.get("scaling_mode", 0) or 0) != 1:
                model["localScale"] = round(float(model.get("localScale", 1.0)) * mount_scale, 6)
                if isinstance(model.get("localScaleY"), (int, float)):
                    model["localScaleY"] = round(float(model["localScaleY"]) * mount_scale, 6)
            if abs(mount_z_deg) > 1e-6:
                nq = model.get("nodeQuat")
                if isinstance(nq, (list, tuple)) and len(nq) == 4:
                    qm = qmul(mq, tuple(float(v) for v in nq))
                    model["nodeQuat"] = [qm[0], qm[1], qm[2], qm[3]]
                    ed = model.get("emitDir")
                    if isinstance(ed, (list, tuple)) and len(ed) >= 2:
                        rr = qrot(mq, (float(ed[0]), float(ed[1]), 0.0))
                        model["emitDir"] = [round(rr[0], 6), round(rr[1], 6)]
                else:
                    model["nodeRotZ"] = round(
                        float(model.get("nodeRotZ", 0.0)) + mount_z_deg, 6
                    )
        mounted_any = True
    return mounted_any


def _curve_peak(cfg: dict[str, Any] | None) -> float:
    """Conservative maximum of a decoded ``ParticleMinMax`` (for pool sizing)."""
    if not isinstance(cfg, dict):
        return 0.0

    def num(v: Any) -> float:
        try:
            return float(v)
        except (TypeError, ValueError):
            return 0.0

    mode = int(num(cfg.get("mode", 0)))
    a = num(cfg.get("a", 0.0))
    b = num(cfg.get("b", 0.0))

    def peak(scale: float, keys: Any) -> float:
        if isinstance(keys, list) and keys:
            vals = []
            for k in keys:
                if isinstance(k, (list, tuple)) and len(k) >= 2:
                    vals.append(scale * num(k[1]))
            if vals:
                return max(0.0, max(vals))
        return max(0.0, scale)

    if mode == 0:
        return max(0.0, a)
    if mode == 1:
        return peak(a, cfg.get("keysA"))
    if mode == 2:
        # TwoCurves: both curves share `a` (scalar); `b` is a constant-mode residue.
        return max(peak(a, cfg.get("keysA")), peak(a, cfg.get("keysB")))
    if mode == 3:
        return max(0.0, a, b)
    return max(0.0, abs(a), abs(b))


def _infer_instance_max_num(target_model: dict[str, Any]) -> int | None:
    """Derive ``instanceMaxNum`` for a sub-emitter binding from its target.

    The config contract (``SubEmitterBinding.instanceMaxNum``) asks the data
    layer to avoid copying a template-default ``maxNumParticles`` (often
    1000): per instance only live particles matter,
    ``ceil(1.5 × max(Σburst, rateOverTime × startLifetimeMax))``, clamped to
    ``target.maxNumParticles``. Returns ``None`` when the target model lacks
    the fields needed to estimate, leaving the binding unchanged.
    """
    raw_max = target_model.get("maxNumParticles")
    if isinstance(raw_max, bool) or not isinstance(raw_max, (int, float)):
        return None
    max_n = int(raw_max)
    if max_n < 1:
        return None
    emission = target_model.get("emission")
    if not isinstance(emission, dict):
        return None
    bursts = emission.get("bursts")
    burst_total = 0.0
    if isinstance(bursts, list):
        for b in bursts:
            if isinstance(b, dict):
                burst_total += _curve_peak(b.get("count"))
    rate = _curve_peak(emission.get("rateOverTime"))
    life = _curve_peak(target_model.get("startLifetime"))
    estimated = max(burst_total, rate * life)
    cap = int(math.ceil(1.5 * estimated - 1e-9)) if estimated > 0 else 1
    return max(1, min(max_n, cap))


_SUB_EMITTER_INHERITS = {"color", "size", "rotation", "lifetime", "duration"}
_SUB_EMITTER_RUNTIME_TRIGGERS = {"birth", "death", "manual"}


def _sub_binding_runtime_valid(binding: dict[str, Any]) -> bool:
    """Mirror the TS validator/resolver's binding-level error checks (subset).

    Only used to decide whether a binding may mark its target ``subOnly`` and
    participate in the DAG cycle check. Unsupported collision/trigger bindings
    and structurally invalid bindings are dropped by the runtime, so they must
    not hide an otherwise independently emitted target.
    """
    target = binding.get("target")
    if not isinstance(target, str) or not target:
        return False
    if "trigger" in binding:
        trig = binding.get("trigger")
    else:
        trig = "birth"
    if trig not in _SUB_EMITTER_RUNTIME_TRIGGERS:
        return False
    if "inherit" in binding:
        inh = binding.get("inherit")
        if inh != "nothing" and inh != "all":
            if not isinstance(inh, list) or any(
                k not in _SUB_EMITTER_INHERITS for k in inh
            ):
                return False

    def num_ok(v: Any) -> bool:
        return (
            isinstance(v, (int, float))
            and not isinstance(v, bool)
            and math.isfinite(float(v))
        )

    if "probability" in binding:
        p = binding.get("probability")
        if not num_ok(p) or not (0.0 <= float(p) <= 1.0):
            return False
    if "instances" in binding:
        inst = binding.get("instances")
        if not num_ok(inst) or not (1.0 <= float(inst) <= 64.0):
            return False
    if "instanceMaxNum" in binding:
        im = binding.get("instanceMaxNum")
        if not num_ok(im) or float(im) < 1.0:
            return False
    return True


def _wire_sub_emitters(
    particle_models: list[dict[str, Any]],
    warnings: list[str] | None = None,
) -> None:
    """Resolve ``subEmitters[].target`` PPtr identities to final mesh names.

    The decoder emits Unity PPtr target metadata (``meta.sub_emitter_targets``)
    alongside placeholder names because particle names are de-duplicated later
    (``SubEmitter0_2`` etc.) and action prefabs get a ``fx_<state>_`` prefix.
    Every target referenced by a kept (runtime-valid, acyclic birth/death/manual)
    binding is marked ``subOnly: true`` so it is treated as a template rather
    than an independent emitter; self-references, collision/trigger bindings and
    cycle-closing edges do not hide their target. Missing/stale references warn
    and drop only that binding; non-sub-emitter particles are untouched.
    """
    if not particle_models:
        return
    by_identity: dict[tuple[str, int, Any], dict[str, Any]] = {}
    by_identity_any: dict[tuple[str, int], dict[str, Any]] = {}
    by_name: dict[str, list[dict[str, Any]]] = {}
    for item in particle_models:
        model = item.get("model") or {}
        meta = item.get("meta") or {}
        name = str(model.get("name") or "")
        if name:
            by_name.setdefault(name, []).append(item)
        pid = meta.get("ps_pid")
        if pid:
            try:
                key = (str(meta.get("source_bundle") or ""), int(pid))
            except (TypeError, ValueError):
                continue
            by_identity[(key[0], key[1], meta.get("effect_id"))] = item
            by_identity_any.setdefault(key, item)
    resolved_lists: list[
        tuple[dict[str, Any], list[tuple[dict[str, Any], dict[str, Any]]]]
    ] = []
    for item in particle_models:
        model = item.get("model") or {}
        meta = item.get("meta") or {}
        bindings = model.get("subEmitters")
        if not isinstance(bindings, list) or not bindings:
            continue
        refs = meta.get("sub_emitter_targets")
        if not isinstance(refs, list):
            refs = []
        parent_name = str(model.get("name") or "particle")
        resolved: list[tuple[dict[str, Any], dict[str, Any]]] = []
        for idx, binding in enumerate(bindings):
            if not isinstance(binding, dict):
                continue
            ref = refs[idx] if idx < len(refs) and isinstance(refs[idx], dict) else None
            target_item: dict[str, Any] | None = None
            if ref is not None and ref.get("pid"):
                try:
                    ref_bundle = str(
                        ref.get("bundle") or meta.get("source_bundle") or ""
                    )
                    key = (ref_bundle, int(ref["pid"]))
                except (TypeError, ValueError):
                    key = None
                if key is not None:
                    target_item = by_identity.get(
                        (key[0], key[1], meta.get("effect_id"))
                    ) or by_identity_any.get(key)
            if target_item is None and ref is None:
                # Manually authored / synthetic model without PPtr metadata:
                # fall back to a unique name match.
                raw_target = str(binding.get("target") or "")
                matches = by_name.get(raw_target) or []
                if len(matches) == 1:
                    target_item = matches[0]
            if target_item is None:
                raw_target = str(binding.get("target") or "?")
                pid = (ref or {}).get("pid")
                if warnings is not None:
                    warnings.append(
                        f"particle {parent_name}: sub-emitter target {raw_target!r}"
                        + (f" (pid {pid})" if pid is not None else "")
                        + " cannot be mapped to a mesh in this scene; binding dropped"
                    )
                continue
            target_model = target_item.get("model") or {}
            resolved_binding = dict(binding)
            resolved_binding["target"] = str(target_model.get("name") or "")
            if (
                "instanceMaxNum" not in resolved_binding
                or resolved_binding.get("instanceMaxNum") is None
            ):
                inferred = _infer_instance_max_num(target_model)
                if inferred is not None:
                    resolved_binding["instanceMaxNum"] = inferred
            resolved.append((resolved_binding, target_item))
        if resolved:
            model["subEmitters"] = [rb for rb, _ in resolved]
        else:
            model.pop("subEmitters", None)
        resolved_lists.append((model, resolved))

    # 只有运行时真的会执行的 birth/death/manual 边才把目标标成 subOnly，并且先按
    # 配置顺序剔除闭合环的边（与 TS resolver 同口径）。自引用、collision/trigger、
    # 非法字段绑定的目标不能被误标成模板而整组消失。
    adj: dict[str, list[str]] = {}

    def reaches(start: str, want: str) -> bool:
        if start == want:
            return True
        seen = {start: True}
        todo = [start]
        while todo:
            node = todo.pop()
            for nxt in adj.get(node) or []:
                if nxt == want:
                    return True
                if nxt not in seen:
                    seen[nxt] = True
                    todo.append(nxt)
        return False

    for model, resolved in resolved_lists:
        parent_name = str(model.get("name") or "")
        for resolved_binding, target_item in resolved:
            target_model = target_item.get("model") or {}
            target_name = str(target_model.get("name") or "")
            if not parent_name or not target_name or target_name == parent_name:
                continue
            if not _sub_binding_runtime_valid(resolved_binding):
                continue
            if (
                resolved_binding.get("trigger", "birth")
                not in ("birth", "death", "manual")
            ):
                continue
            if reaches(target_name, parent_name):
                continue
            adj.setdefault(parent_name, []).append(target_name)
            target_model["subOnly"] = True


def _sync_action_sub_emitter_z(
    particle_models: list[dict[str, Any]],
    reproject: Any = None,
) -> None:
    """Make action-effect sub-emitter targets share their parent's config z.

    In Unity a SubEmitter target is a child object (localPosition = 0), so its
    world z equals the parent's; the engine's runtime enforces the same
    invariant when spawning a child (`child.mesh.position.z = parent.z`) and
    `subEmitterConfig` warns `z.mismatch` if the projected configs disagree.
    Because the action-effect z pass now sorts particles by local z/fudge,
    a child with its own fudge would otherwise get a different z than its
    parent; follow the parent chain instead.  Only action-effect particles are
    touched so calibrated background/golden layouts stay byte-identical.

    Changing z also changes the perspective projection scale (`unitScale`) and
    projected x/y, so callers pass a ``reproject(item, z)`` callback to
    recompute them; without it only z/meta are updated (backward compatible).
    """
    if not particle_models:
        return
    by_name: dict[str, dict[str, Any]] = {}
    for item in particle_models:
        model = item.get("model") or {}
        name = str(model.get("name") or "")
        if name:
            by_name[name] = item
    parent_of: dict[str, dict[str, Any]] = {}
    for item in particle_models:
        meta = item.get("meta") or {}
        if not meta.get("action_effect"):
            continue
        model = item.get("model") or {}
        pname = str(model.get("name") or "")
        bindings = model.get("subEmitters")
        if not pname or not isinstance(bindings, list):
            continue
        for binding in bindings:
            if not isinstance(binding, dict):
                continue
            target = str(binding.get("target") or "")
            if target and target != pname and target in by_name:
                parent_of[target] = item
    for item in particle_models:
        meta = item.get("meta") or {}
        model = item.get("model") or {}
        name = str(model.get("name") or "")
        if not meta.get("action_effect") or name not in parent_of:
            continue
        root = item
        seen: set[str] = {name}
        while True:
            root_model = root.get("model") or {}
            root_name = str(root_model.get("name") or "")
            parent = parent_of.get(root_name)
            if parent is None or parent is root:
                break
            parent_name = str((parent.get("model") or {}).get("name") or "")
            if not parent_name or parent_name in seen:
                break
            seen.add(parent_name)
            root = parent
        root_pos = (root.get("model") or {}).get("position")
        root_z = _finite_float(
            root_pos.get("z") if isinstance(root_pos, dict) else None, None
        )
        if root_z is None:
            continue
        if callable(reproject):
            reproject(item, root_z)
            continue
        position = model.get("position")
        if not isinstance(position, dict):
            position = {}
            model["position"] = position
        position["z"] = root_z
        meta["z"] = root_z


def _slot_matches(mapping: dict[str, Any], keys: list[str]) -> Any:
    if not mapping:
        return None
    for k in keys:
        if k and k in mapping:
            return mapping[k]
    return None


def _finite_float(value: Any, default: float | None = None) -> float | None:
    if isinstance(value, bool) or value is None:
        return default
    try:
        out = float(value)
    except (TypeError, ValueError):
        return default
    return out if math.isfinite(out) else default


def _entity_rel_path(path: Any) -> str:
    """Strip the mount prefix from an entity-prefab node path.

    The entity prefab is walked under
    ``<point_root>/SoulSpineCell/SpineRoot/<entity root>/...``; walking the
    entity prefab standalone (origin, scale 1) yields paths without the mount
    prefix, so the two are matched on the suffix after ``SpineRoot/``.
    """
    text = str(path or "").replace("\\", "/")
    marker = "/SoulSpineCell/SpineRoot/"
    idx = text.find(marker)
    if idx < 0:
        return ""
    return text[idx + len(marker):]


def _prefab_order_z_by_path(raw_prefab: dict[str, Any]) -> dict[str, float]:
    """World z of every walked prefab node, keyed by its hierarchy path.

    ``prefab_walk`` records ``wz`` for every node in ``order_nodes`` (images
    included — unlike spine/particle records, image records do not carry
    ``ui_wz`` yet).  Values are in the background prefab's world space, the
    same space an entity prefab is mounted into.
    """
    out: dict[str, float] = {}
    for node in raw_prefab.get("order_nodes") or []:
        if not isinstance(node, dict):
            continue
        path = str(node.get("path") or "")
        z = _finite_float(node.get("wz"))
        if path and z is not None:
            out[path] = z
    return out


def _slot_prefab_z(
    slot: dict[str, Any],
    order_z_by_path: dict[str, float],
    entity_z_by_path: dict[str, float],
) -> float | None:
    """Real prefab z for a draw slot, or ``None`` when unknown.

    Fresh decodes carry ``ui_wz`` on spine/particle records (and will on image
    records once the decoder records it); background image records are
    resolved through ``order_nodes`` by path.  Older/odd raw documents have no
    z anywhere — those keep the legacy DFS ordering.
    """
    item = slot.get("item") if isinstance(slot.get("item"), dict) else {}
    for key in ("ui_wz", "wz"):
        z = _finite_float(item.get(key))
        if z is not None:
            return z
    path = str(item.get("path") or "")
    if path and path in order_z_by_path:
        return order_z_by_path[path]
    rel = _entity_rel_path(path)
    if rel and rel in entity_z_by_path:
        return entity_z_by_path[rel]
    return None


def _entity_prefab_z_by_path(
    store: Any,
    raw_prefab: dict[str, Any],
    selected: dict[str, Any],
    calib: dict[str, Any],
    candidates: list[str],
    needed_paths: list[str],
    warnings: list[str] | None = None,
) -> dict[str, float]:
    """Mounted world z of entity-prefab nodes, keyed by entity-relative path.

    Entity image records do not carry a z field yet, so when an entity image
    participates in an order group that is re-sorted by real z, re-walk the
    entity prefab standalone (at the origin, unit scale) and transform its
    world positions into the mounted space:

        p_mount = point_root.pos + qrot(point_root.wq, base_scale * p_entity)
        base_scale = point_root.ws * spine_scale_local

    Mirrors ``prefab_walk.mount_entity``; fails soft to an empty map so
    missing z falls back to DFS (legacy behaviour).
    """
    if store is None or not needed_paths:
        return {}
    root_name = ""
    for path in needed_paths:
        rel = _entity_rel_path(path)
        if not rel:
            continue
        if not root_name:
            root_name = rel.split("/")[0]
    if not root_name:
        return {}
    entity_asset: str | None = None
    for pf in selected.get("prefabs") or []:
        if not isinstance(pf, dict):
            continue
        asset = str(pf.get("asset") or "").replace("\\", "/")
        if asset.lower().endswith("/" + root_name.lower() + ".prefab"):
            entity_asset = asset
            break
    if not entity_asset:
        return {}
    try:
        from spine_particle_decoder.prefab_walk import walk_prefab_scene

        ent_raw = walk_prefab_scene(
            store,
            bg_asset_path=entity_asset,
            entity_asset_path=None,
            candidates=list(candidates),
            point_root_name=str(calib.get("pointRootName") or "Point_Root"),
            spine_scale_name=str(calib.get("spineScaleName") or "Spine_Scale"),
            cv_point_name=str(calib.get("cvPointName") or "Cv_Point"),
        )
    except Exception as exc:
        if warnings is not None:
            msg = (
                f"entity prefab z walk failed for {root_name} ({entity_asset}): "
                f"{type(exc).__name__}: {exc}; entity layers fall back to DFS ordering"
            )
            if msg not in warnings:
                warnings.append(msg)
        return {}
    raw_root = raw_prefab.get("point_root") if isinstance(raw_prefab.get("point_root"), dict) else {}
    ssl_raw = raw_prefab.get("spine_scale_local")
    ssl = (
        list(ssl_raw)
        if isinstance(ssl_raw, (list, tuple)) and len(ssl_raw) >= 3
        else [0.1, 0.1, 1.0]
    )
    base_scale = (
        _finite_float(ssl[0], 0.1),
        _finite_float(ssl[1], 0.1),
        _finite_float(ssl[2], 1.0),
    )
    base = (
        _finite_float(raw_root.get("wsx"), 1.0) * base_scale[0],
        _finite_float(raw_root.get("wsy"), 1.0) * base_scale[1],
        _finite_float(raw_root.get("wsz"), 1.0) * base_scale[2],
    )
    origin_z = _finite_float(raw_root.get("wz"), 0.0)
    wq_raw = raw_root.get("wq")
    if isinstance(wq_raw, (list, tuple)) and len(wq_raw) >= 4:
        wq = tuple(
            _finite_float(v, d)
            for v, d in zip(wq_raw[:4], (0.0, 0.0, 0.0, 1.0))
        )
    else:
        wq = (0.0, 0.0, 0.0, 1.0)
    out: dict[str, float] = {}
    for node in ent_raw.get("order_nodes") or []:
        if not isinstance(node, dict):
            continue
        path = str(node.get("path") or "")
        nz = _finite_float(node.get("wz"))
        if not path or nz is None:
            continue
        _, _, rz = qrot(
            wq,
            (
                _finite_float(node.get("ui_x"), 0.0) * base[0],
                _finite_float(node.get("ui_y"), 0.0) * base[1],
                nz * base[2],
            ),
        )
        out[path] = origin_z + rz
    return out


def _sort_draw_schedule_slots(
    slots: list[dict[str, Any]],
    order_z_by_path: dict[str, float],
    entity_z_by_path: dict[str, float],
) -> list[dict[str, Any]]:
    """Order draw_schedule slots bottom→top.

    Primary key stays ``order`` (Unity SortedComponentOrder) and across-order
    semantics are unchanged.  Inside an order group that contains entity-prefab
    nodes (``from_entity``), real prefab z replaces the pre-order ``dfs``:
    Unity Canvas draws smaller local/world z closer to the camera (front), so
    bottom→top is descending raw z, with ``dfs`` only as a tie-break.  Groups
    without entity nodes keep the legacy ``(order, dfs)`` order — background
    prefabs already author their layer order and their particles' z offsets are
    out of scope here.  A raw document with no ``from_entity`` flags at all
    (synthetic/legacy) applies the same-order z rule to every group.

    Nodes without z info keep legacy DFS placement relative to their neighbours
    (an unknown slot inherits the nearest known z in old DFS order, so a group
    that is entirely unknown sorts exactly as before).
    """
    if not slots:
        return []
    z_by_idx: dict[int, float | None] = {}
    entity_orders: set[int] = set()
    walked_slots = False
    for idx, slot in enumerate(slots):
        z_by_idx[idx] = _slot_prefab_z(slot, order_z_by_path, entity_z_by_path)
        item = slot.get("item") if isinstance(slot.get("item"), dict) else {}
        if "from_entity" in item:
            # Walked prefab records carry the key for background nodes too
            # (`from_entity: False`), so its mere presence means this is a
            # walked project, not a synthetic raw document.
            walked_slots = True
            if item.get("from_entity"):
                try:
                    entity_orders.add(int(slot.get("order", 0) or 0))
                except (TypeError, ValueError):
                    pass
    by_order: dict[int, list[int]] = {}
    for idx, slot in enumerate(slots):
        try:
            order = int(slot.get("order", 0) or 0)
        except (TypeError, ValueError):
            order = 0
        by_order.setdefault(order, []).append(idx)
    # A walked project marks every slot with `from_entity` (True for entity
    # prefab nodes, False for background nodes): only entity order groups are
    # re-sorted by z, background-only groups keep legacy (order, dfs).  Only a
    # synthetic/legacy raw document with no `from_entity` key anywhere follows
    # the generic same-order z rule.
    affected_orders = entity_orders if walked_slots else set(by_order)
    z_sorted_orders: set[int] = set()
    for order, idxs in by_order.items():
        if order not in affected_orders:
            continue
        if not any(z_by_idx[i] is not None for i in idxs):
            continue
        z_sorted_orders.add(order)
        ordered = sorted(
            idxs,
            key=lambda i: (_finite_float(slots[i].get("dfs"), 0.0) or 0.0, i),
        )
        last: float | None = None
        for i in ordered:
            if z_by_idx[i] is not None:
                last = z_by_idx[i]
            elif last is not None:
                z_by_idx[i] = last
        nxt: float | None = None
        for i in reversed(ordered):
            if z_by_idx[i] is not None:
                nxt = z_by_idx[i]
            elif nxt is not None:
                z_by_idx[i] = nxt
        for i in ordered:
            if z_by_idx[i] is None:
                z_by_idx[i] = 0.0

    def _key(idx: int) -> tuple[int, float, float]:
        slot = slots[idx]
        try:
            order = int(slot.get("order", 0) or 0)
        except (TypeError, ValueError):
            order = 0
        dfs = _finite_float(slot.get("dfs"), 0.0) or 0.0
        if order in z_sorted_orders:
            z = z_by_idx[idx]
            return (order, -float(z if z is not None else 0.0), dfs)
        return (order, 0.0, dfs)

    return [slots[i] for i in sorted(range(len(slots)), key=_key)]


def _explicit_marry_animation(row: Any) -> str | None:
    """The explicit post-marry animation name on an action-table row, if any."""
    if not isinstance(row, dict):
        return None
    raw = row.get("MarryActionState") or row.get("marry_animation")
    return raw if isinstance(raw, str) and raw else None


def _scene_canvas(
    canvas: dict[str, Any],
    width: float,
    height: float,
    fov: float,
    camera_x: float,
    warnings: list[str] | None = None,
) -> dict[str, Any]:
    """Projected canvas keys; free-framing fields only when explicitly set.

    ``frameRect`` is omitted unless a profile explicitly provides a dict (the
    runtime computes its design-width-based default rect when the key is
    absent).  ``fov`` is the same value used for mesh projection, never
    derived per skin.
    """
    out: dict[str, Any] = {
        "width": int(width),
        "height": int(height),
        "fov": fov,
        "cameraX": camera_x,
        "dpr": canvas.get("dpr", "auto"),
        "antialias": bool(canvas.get("antialias", False)),
        "maxFps": canvas.get("maxFps", 60),
        "fitAspect": canvas.get("fitAspect", "width"),
    }
    if isinstance(canvas.get("fitAdaptive"), bool):
        out["fitAdaptive"] = canvas["fitAdaptive"]
    if isinstance(canvas.get("frameFill"), str) and canvas["frameFill"] in (
        "contain",
        "cover",
    ):
        out["frameFill"] = canvas["frameFill"]
    if "frameRect" in canvas:
        rect = normalize_explicit_frame_rect(canvas.get("frameRect"))
        if rect is not None:
            out["frameRect"] = rect
        elif warnings is not None:
            warnings.append(
                "ignoring invalid scene canvas frameRect (must be finite x/y and positive w/h)"
            )
    return out


def _scaler_fit_fields(
    scaler: dict[str, Any],
    width: float,
    height: float,
    warnings: list[str],
    *,
    label: str = "prefab CanvasScaler",
) -> dict[str, Any]:
    """Map a parsed CanvasScaler to the pre-existing framing metadata fields."""
    design_canvas = {"width": int(round(width)), "height": int(round(height))}
    mode = scaler.get("ui_scale_mode")
    screen_mode = scaler.get("screen_match_mode")
    match = scaler.get("match_width_or_height")
    ref = scaler.get("reference_resolution") if isinstance(scaler.get("reference_resolution"), dict) else {}
    rw = ref.get("x")
    rh = ref.get("y")
    fit_aspect: str | None = None
    fit_exact: bool | None = None
    if mode == 1 and screen_mode in (0, None) and isinstance(match, (int, float)):
        if 0 <= float(match) <= 1:
            fit_aspect = "height" if float(match) >= 0.5 else "width"
            fit_exact = float(match) in (0.0, 1.0)
    elif screen_mode in (1, 2):
        # Expand / Shrink scaling is not the engine's linear width/height fit;
        # keep raw fields so callers can still inspect the game reference.
        fit_aspect = None
        fit_exact = False
    matches_design = bool(
        isinstance(rw, (int, float))
        and isinstance(rh, (int, float))
        and abs(float(rw) - width) <= 1e-6
        and abs(float(rh) - height) <= 1e-6
    )
    if (
        isinstance(rw, (int, float))
        and isinstance(rh, (int, float))
        and float(rw) > 0
        and float(rh) > 0
        and not matches_design
    ):
        warnings.append(
            f"{label} reference resolution {rw}x{rh} differs from "
            f"design canvas {int(round(width))}x{int(round(height))}"
        )
    return {
        "node_path": scaler.get("node_path"),
        "ui_scale_mode": mode,
        "screen_match_mode": screen_mode,
        "match_width_or_height": match,
        "reference_resolution": {"x": rw, "y": rh},
        "reference_pixels_per_unit": scaler.get("reference_pixels_per_unit"),
        "fit_aspect": fit_aspect,
        "fit_aspect_exact": fit_exact,
        "matches_design_canvas": matches_design,
        "design_canvas": design_canvas,
    }


def _unit_scale_block(
    baseline: Any,
    *,
    source: str,
    design_px_per_world_unit: float,
    profile_override: bool = False,
    override_value: float | None = None,
    local_scale_ui_px_hint: float = 5.0,
) -> dict[str, Any]:
    """Provenance block telling derived / profile-override / legacy apart."""
    base = baseline if isinstance(baseline, dict) else {}
    base_unit = base.get("unit_scale") if isinstance(base.get("unit_scale"), dict) else {}
    derived = base_unit.get("design_px_per_world_unit")
    if not isinstance(derived, (int, float)) and isinstance(base.get("design_px_per_world_unit"), (int, float)):
        derived = base.get("design_px_per_world_unit")
    world_units = base_unit.get("world_units_per_prefab_unit")
    if not isinstance(world_units, (int, float)) and isinstance(base.get("world_units_per_prefab_unit"), (int, float)):
        world_units = base.get("world_units_per_prefab_unit")
    baseline_source = base_unit.get("source") or (
        "derived_from_ui_camera" if isinstance(derived, (int, float)) else "legacy_default"
    )
    return {
        "source": source,
        "baseline_source": baseline_source,
        "baseline_available": bool(base.get("available")),
        "formula": base_unit.get("formula")
        or "reference_resolution.y/(2*ui_camera.orthographic_size)",
        "world_units_per_prefab_unit": world_units,
        "ui_camera_source": base_unit.get("ui_camera_source"),
        "ui_camera_orthographic_size": base_unit.get("ui_camera_orthographic_size"),
        "scene_world_units_per_prefab_unit": base_unit.get(
            "scene_world_units_per_prefab_unit"
        ),
        "scene_world_design_px_per_world_unit": base_unit.get(
            "scene_world_design_px_per_world_unit"
        ),
        "derived_design_px_per_world_unit": derived,
        "design_px_per_world_unit": float(design_px_per_world_unit),
        "legacy_design_px_per_world_unit": float(
            base_unit.get("legacy_design_px_per_world_unit", 30.0)
        ),
        "profile_override": bool(profile_override),
        "profile_override_value": override_value,
        "local_scale_ui_px_hint": float(local_scale_ui_px_hint),
        "self_check": base_unit.get("self_check"),
    }


def _game_framing_metadata(
    scaler: Any,
    width: float,
    height: float,
    warnings: list[str],
    *,
    baseline: Any = None,
    unit_scale: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Record the game's framing baseline (UI form canvas + UI camera + scene).

    Priority: the real game baseline read from ``03_prefabs/ui.ab`` +
    ``base.apk`` ``level0/UICamera`` (+ ``01_scenes/maincity.ab`` metadata)
    wins over the legacy skin-prefab CanvasScaler.  Without any baseline
    (old ``scene.json`` / offline CI / no sources at all) the pre-existing
    behaviour is preserved verbatim: ``available=False`` and the legacy 30.0
    design-px-per-world-unit default (backward compatibility only; 30 has
    been disproved, the UI form truth is 37.5).  All legacy keys keep their
    names and meanings; the new keys (canvas, ui_camera, scene_camera,
    scene_world_*, unit_scale, …) are purely additive.
    """
    design_canvas = {"width": int(round(width)), "height": int(round(height))}
    base = baseline if isinstance(baseline, dict) else {}
    baseline_available = bool(base.get("available"))
    game_scaler = base.get("canvas_scaler") if isinstance(base.get("canvas_scaler"), dict) else None
    if baseline_available and game_scaler is not None:
        fields = _scaler_fit_fields(
            game_scaler, width, height, warnings, label="game CanvasScaler"
        )
        out: dict[str, Any] = {
            "available": True,
            "source": "game_mainui_prefab",
            **fields,
        }
    elif isinstance(scaler, dict):
        fields = _scaler_fit_fields(
            scaler, width, height, warnings, label="prefab CanvasScaler"
        )
        out = {
            "available": True,
            "source": "prefab_canvas_scaler",
            **fields,
        }
    else:
        reason = "prefab walk found no CanvasScaler component"
        if isinstance(base.get("reason"), str) and base["reason"]:
            reason = f"{reason}; game framing: {base['reason']}"
        out = {
            "available": False,
            "source": "prefab_canvas_scaler_unavailable",
            "reason": reason,
            "fit_aspect": None,
            "match_width_or_height": None,
            "reference_resolution": None,
            "design_canvas": design_canvas,
        }

    derived = base.get("design_px_per_world_unit")
    if unit_scale is None:
        if isinstance(derived, (int, float)) and float(derived) > 0:
            base_unit = base.get("unit_scale") if isinstance(base.get("unit_scale"), dict) else {}
            unit_scale = _unit_scale_block(
                base,
                source=str(base_unit.get("source") or "derived_from_ui_camera"),
                design_px_per_world_unit=float(derived),
            )
        else:
            unit_scale = _unit_scale_block(
                base,
                source="legacy_default",
                design_px_per_world_unit=30.0,
            )
    out.update(
        {
            "canvas": base.get("canvas"),
            "ui_camera": base.get("ui_camera"),
            "scene_camera": base.get("scene_camera"),
            "world_canvas": base.get("world_canvas"),
            "spine_root": base.get("spine_root"),
            "point_root": base.get("point_root"),
            "serialized_files": list(base.get("serialized_files") or []),
            "world_units_per_prefab_unit": base.get("world_units_per_prefab_unit"),
            "worldUnitsPerPrefabUnit": base.get("world_units_per_prefab_unit"),
            "design_px_per_world_unit": base.get("design_px_per_world_unit"),
            "designPxPerWorldUnit": base.get("design_px_per_world_unit"),
            "scene_world_units_per_prefab_unit": base.get(
                "scene_world_units_per_prefab_unit"
            ),
            "scene_world_design_px_per_world_unit": base.get(
                "scene_world_design_px_per_world_unit"
            ),
            "sources": base.get("sources"),
            "unit_scale": unit_scale,
        }
    )
    return out


def _build_spine_mix_metadata(
    spines: list[dict[str, Any]],
) -> dict[str, Any] | None:
    """Summarize the main spine's SkeletonDataAsset mix metadata.

    Only the character spine (``is_main``) determines ``config.spine.mixIn`` /
    ``mixOut``.  Old ``scene.json`` / mocked unit_info lack ``default_mix``
    entirely -> ``None`` (projector writes nothing, preserving legacy 0.25).
    ``mixPairs`` is emitted only when the SDA's per-pair arrays are non-empty.
    """
    main = next(
        (sp for sp in spines if isinstance(sp, dict) and sp.get("is_main")), None
    )
    if main is None:
        return None
    unit_info = main.get("unit_info") if isinstance(main.get("unit_info"), dict) else {}
    if "default_mix" not in unit_info and "default_mix_valid" not in unit_info:
        return None
    sda = unit_info.get("sda") if isinstance(unit_info.get("sda"), dict) else {}
    status = unit_info.get("default_mix_status")
    if not isinstance(status, str) or not status:
        status = "ok" if unit_info.get("default_mix_valid") else "missing"
    meta: dict[str, Any] = {
        "available": bool(unit_info.get("default_mix_valid")),
        "defaultMix": unit_info.get("default_mix"),
        "defaultMixStatus": status,
        "source": {
            "skeleton": main.get("skeletonFileName"),
            "nodeName": main.get("node_name") or main.get("node"),
            "nodePath": main.get("path"),
            "sdaName": sda.get("name"),
            "sdaBundle": sda.get("bundle"),
            "sdaPid": sda.get("pid"),
            "sdaContainerPath": sda.get("container_path"),
        },
    }
    if unit_info.get("default_mix_raw") is not None:
        meta["defaultMixRaw"] = unit_info.get("default_mix_raw")
    if unit_info.get("mix_pairs"):
        meta["mixPairs"] = unit_info.get("mix_pairs")
    return meta


def _apply_particle_texture_aliases(
    model: dict[str, Any],
    meta: dict[str, Any],
    tex_aliases: dict[str, Any] | None,
) -> None:
    """Apply ``calibration.textureAliases`` to particle meta + config paths.

    Covers the main material slots and the nested trail / dissolve / raodong
    slots added in the 2026-12-29 particle batch.  The alias is written both
    into ``meta[<meta_key>]["name"]`` (used by the asset exporter) and into
    the matching config field (``alias + ".png"``), so config.json and the
    exported PNG stay in sync.
    """
    if not isinstance(tex_aliases, dict) or not tex_aliases:
        return
    specs = (
        ("main_texture", ("textureFileName",)),
        ("mask_texture", ("maskFileName",)),
        ("mask02_texture", ("mask02FileName",)),
        ("raodong_texture", ("raodong", "textureFileName")),
        ("dissolve_texture", ("dissolve", "textureFileName")),
        ("trail_texture", ("trail", "textureFileName")),
        ("trail_mask_texture", ("trail", "maskFileName")),
        ("trail_mask02_texture", ("trail", "mask02FileName")),
        ("trail_raodong_texture", ("trail", "raodong", "textureFileName")),
    )
    for meta_key, field_path in specs:
        tex = meta.get(meta_key)
        if not isinstance(tex, dict):
            continue
        tname = str(tex.get("name") or "")
        if tname not in tex_aliases:
            continue
        alias = str(tex_aliases[tname])
        tex["name"] = alias
        cur: Any = model
        ok = True
        for part in field_path[:-1]:
            nxt = cur.get(part) if isinstance(cur, dict) else None
            if not isinstance(nxt, dict):
                ok = False
                break
            cur = nxt
        if ok and isinstance(cur, dict):
            cur[field_path[-1]] = alias + ".png"


def _collect_existing_particle_textures(
    particle_models: list[dict[str, Any]],
) -> dict[str, dict[str, Any]]:
    """Collect particle texture descriptors (lowercase name keyed) for pointerTrail reuse."""
    existing_textures: dict[str, dict[str, Any]] = {}
    for pt in particle_models:
        meta = pt.get("meta") or {}
        for key in (
            "main_texture",
            "mask_texture",
            "mask02_texture",
            "raodong_texture",
            "dissolve_texture",
            "trail_texture",
            "trail_mask_texture",
            "trail_mask02_texture",
            "trail_raodong_texture",
        ):
            tex = meta.get(key)
            if isinstance(tex, dict) and tex.get("name"):
                existing_textures[str(tex["name"]).lower()] = dict(tex)
    return existing_textures


def build_scene_model(
    store: BundleStore,
    raw_prefab: dict[str, Any],
    selected: dict[str, Any],
    catalog: dict[str, Any],
    repo: LuaTableRepository,
    profile: dict[str, Any],
    *,
    base_dir: Path,
    game_framing_baseline: dict[str, Any] | None = None,
) -> dict[str, Any]:
    default_canvas = DEFAULT_PROFILE["canvas"]
    default_calib = DEFAULT_PROFILE["calibration"]
    canvas = dict(profile.get("canvas") or default_canvas)
    calib = dict(profile.get("calibration") or default_calib)
    width = float(canvas.get("width", default_canvas["width"]))
    height = float(canvas.get("height", default_canvas["height"]))
    fov = float(canvas.get("fov", default_canvas["fov"]))
    camera_x = float(canvas.get("cameraX", default_canvas["cameraX"]))
    offset_x = float((calib.get("designOffset") or {}).get("x", 0.0))
    offset_y = float((calib.get("designOffset") or {}).get("y", 0.0))
    origin = calib.get("origin") or {}
    if "x" in origin or "y" in origin:
        origin_x = float(origin.get("x", 0.0))
        origin_y = float(origin.get("y", 0.0))
    else:
        origin_x, origin_y = camera_x, 0.0
    z_layout = calib.get("zLayout") or {}
    particle_z_step = float(
        z_layout.get("step", calib.get("zStep", default_calib["zStep"]))
    )
    warnings: list[str] = list(raw_prefab.get("warnings") or [])
    game_baseline = (
        game_framing_baseline if isinstance(game_framing_baseline, dict) else None
    )
    if game_baseline:
        for gw in game_baseline.get("warnings") or []:
            if isinstance(gw, str) and gw not in warnings:
                warnings.append(gw)
    unsupported: list[dict[str, Any]] = []
    include_sprites = set(calib.get("includeSprites") or [])
    exclude_sprites = set(calib.get("excludeSprites") or [])
    include_limit = bool(calib.get("includeLimitLayers", False))
    particle_schema = str(profile.get("particleSchema") or calib.get("particleSchema") or "legacy")
    extended_particles = particle_schema == "extended"
    renderer_style = str(
        profile.get("particleRendererStyle") or calib.get("particleRendererStyle") or "full"
    )
    particle_overrides = (
        calib.get("particleOverrides") if isinstance(calib.get("particleOverrides"), dict) else {}
    )
    rotate_self_particles = {
        str(x)
        for x in (
            profile.get("rotateSelfParticles", calib.get("rotateSelfParticles", [])) or []
        )
        if str(x)
    }
    noise_curve_extended = profile.get(
        "noiseCurveExtended", calib.get("noiseCurveExtended", extended_particles)
    )
    # Material `_UV_t` drift is a property of the material declaration
    # (`uv_t_declared`), not of the particle schema version: default it on for
    # every schema.  Golden profiles that need the old behaviour pin false.
    uv_drift_from_material = profile.get(
        "uvDriftFromMaterial", calib.get("uvDriftFromMaterial", True)
    )
    omit_null_scene_mask = bool(
        profile.get("omitNullMaskScene", calib.get("omitNullMaskScene", False))
    )
    schema_overrides = profile.get("particleSchemaOverrides") or calib.get("particleSchemaOverrides") or {}
    emit_trail_field = bool(profile.get("particleTrailField", calib.get("particleTrailField", False)))
    shape_box_fields_all = bool(
        profile.get("shapeBoxFieldsAll", calib.get("shapeBoxFieldsAll", False))
    )
    # Design px per Unity world unit for Local particle scaling and
    # gravityUnitScale.  UI form path truth: UICamera ortho 10 + CanvasScaler
    # reference height 750 => 37.5.  Precedence: explicit profile/calibration
    # override > game framing derivation (derived_from_ui_camera, or
    # builtin_fallback 37.5 when the APK is unavailable) > legacy 30.0 ONLY
    # when there is no gameFraming/baseline at all (old scene.json backward
    # compatibility; 30 has been disproved).
    explicit_unit_raw: float | None = None
    for holder in (profile, calib):
        if isinstance(holder, dict) and holder.get("uiCanvasInverseScale") is not None:
            try:
                explicit_unit_raw = float(holder["uiCanvasInverseScale"])
            except (TypeError, ValueError):
                explicit_unit_raw = None
            if explicit_unit_raw is not None:
                break
    derived_design_px: float | None = None
    baseline_unit_source: str | None = None
    if game_baseline:
        bu = game_baseline.get("unit_scale")
        if isinstance(bu, dict):
            if isinstance(bu.get("source"), str) and bu.get("source"):
                baseline_unit_source = str(bu["source"])
            cand = bu.get("design_px_per_world_unit")
        else:
            cand = None
        if not isinstance(cand, (int, float)):
            cand = game_baseline.get("design_px_per_world_unit")
        if isinstance(cand, (int, float)) and math.isfinite(float(cand)) and float(cand) > 0:
            derived_design_px = float(cand)
    if explicit_unit_raw is not None:
        ui_canvas_inverse_scale = explicit_unit_raw
        unit_scale_source = "profile_override"
    elif derived_design_px is not None:
        ui_canvas_inverse_scale = derived_design_px
        unit_scale_source = baseline_unit_source or "derived_from_ui_camera"
    else:
        ui_canvas_inverse_scale = 30.0
        unit_scale_source = "legacy_default"
    if (
        unit_scale_source == "profile_override"
        and derived_design_px is not None
        and abs(ui_canvas_inverse_scale - derived_design_px) > 1e-6
    ):
        warnings.append(
            f"profile override uiCanvasInverseScale={ui_canvas_inverse_scale:g} "
            f"overrides game-derived design_px_per_world_unit={derived_design_px:g}"
        )
    local_scale_ui_px_hint = float(
        profile.get(
            "localScaleUiPxHint",
            calib.get("localScaleUiPxHint", 5.0),
        )
    )
    unit_scale_effective = _unit_scale_block(
        game_baseline,
        source=unit_scale_source,
        design_px_per_world_unit=ui_canvas_inverse_scale,
        profile_override=explicit_unit_raw is not None,
        override_value=explicit_unit_raw,
        local_scale_ui_px_hint=local_scale_ui_px_hint,
    )
    normalize_action_root_scale = bool(
        profile.get(
            "normalizeActionRootScale",
            calib.get("normalizeActionRootScale", False),
        )
    )
    # Unity semantics for every profile: a disabled ColorModule must not apply
    # stale serialized alpha keys (Lilyiro_S4 fire / Freesia_S5 lizi flicker).
    # Golden profiles that relied on the residual gradient pin false explicitly.
    respect_color_module_enabled = bool(
        profile.get(
            "respectColorModuleEnabled",
            calib.get("respectColorModuleEnabled", True),
        )
    )
    # Material colour multiplier (Unity `_TintColor` etc.) -> engine `tint`.
    # On by default (Unity semantics); golden-pinned profiles turn it off.
    material_tint = bool(profile.get("materialTint", calib.get("materialTint", True)))
    # Explicit per-prefab opt-out from Point_Root mounting (golden-pinned
    # prefabs only; the game always parents action FX to Point_Root).
    action_fx_mount_skip_raw = profile.get(
        "actionEffectMountSkip", calib.get("actionEffectMountSkip", [])
    )
    if isinstance(action_fx_mount_skip_raw, str):
        action_fx_mount_skip_raw = [action_fx_mount_skip_raw]
    action_fx_mount_skip = {str(x) for x in (action_fx_mount_skip_raw or [])}
    # Emitter orientation: the node's world rotation (Unity semantics) or the
    # older local Z angle (pinned by the S9 demo golden).
    node_rotation = str(profile.get("particleNodeRotation", calib.get("particleNodeRotation", "world")))

    def project(ui_x: float, ui_y: float, z: float) -> tuple[float, float, float]:
        s = _s_at(z, fov, height)
        return (
            origin_x + (ui_x + offset_x) * s,
            origin_y + (ui_y + offset_y) * s,
            s,
        )

    action_table = None
    try:
        action_table = repo.get_single("CfgSoulSpineActionTable.lua")
    except Exception:
        action_table = None

    # ---------------- events / actions --------------------------------
    control_id = selected.get("control_id")
    events_doc = {"schema": 1, "events": [], "warnings": []}
    profile_source = profile.get("_profile_source")
    if profile_source == "generated_candidate":
        # Deterministic uncalibrated defaults: do NOT pretend they are a
        # manual/golden calibration.  Framing uses adaptive width (``fitAspect``
        # default ``width``, ``fitAdaptive`` default true) and is recorded in
        # provenance/state; free framing is opt-in.
        for w in profile_warnings(profile):
            if w not in warnings:
                warnings.append(w)
    elif not profile.get("_override_path"):
        unsupported.append(
            {
                "feature": "per_skin_framing",
                "detail": "no profiles/overrides/<slug>.json; using default canvas/fov/fitAspect",
            }
        )
        warnings.append(LEGACY_NO_OVERRIDE_WARNING)
    if control_id:
        try:
            events_doc = build_events(
                repo,
                catalog,
                int(control_id),
                profile,
                base_dir=base_dir,
                action_table=action_table if isinstance(action_table, dict) else None,
            )
            warnings.extend(events_doc.get("warnings") or [])
        except Exception as exc:
            warnings.append(f"event build failed: {type(exc).__name__}: {exc}")
    else:
        warnings.append("skin has no control_id; events.jsonc will be empty")

    # ---------------- bgm ---------------------------------------------
    bgm_info: dict[str, Any] = {}
    soul_res_id = selected.get("soul_res_id")
    if soul_res_id:
        try:
            tbl = repo.get_single("CfgSoulResTable.lua")
            row = tbl.get(int(soul_res_id)) if isinstance(tbl, dict) else None
            if isinstance(row, dict) and row.get("SpineBGM"):
                snd = repo.lookup_one("CfgSoundTable", int(row["SpineBGM"]))
                if isinstance(snd, dict) and snd.get("FileName"):
                    bgm_info = {
                        "sound_id": int(row["SpineBGM"]),
                        "file_name": str(snd["FileName"]),
                        "basename": Path(str(snd["FileName"])).name,
                        "loop": bool(snd.get("Loop", True)),
                    }
        except Exception as exc:
            warnings.append(f"BGM lookup failed: {type(exc).__name__}: {exc}")

    # ---------------- resolve spines (needed for phase-anim checks) ----
    spine_candidates = _candidates_for(selected)
    if store is not None and hasattr(store, "fallback_bundles"):
        for rel in store.fallback_bundles():
            if rel not in spine_candidates:
                spine_candidates.append(rel)
    spine_entries: list[dict[str, Any]] = []
    skel_bytes_by_name: dict[str, bytes] = {}
    ignored_cloud_spines: list[tuple[str, str, str]] = []
    for sp_raw in raw_prefab.get("spines") or []:
        sda = sp_raw.get("sda")
        if not sda or not sda.get("bundle") or not sda.get("pid"):
            warnings.append(f"spine node {sp_raw.get('path')} has no resolvable SDA")
            continue
        try:
            unit_info = describe_sda(store, sda["bundle"], int(sda["pid"]), spine_candidates)
        except Exception as exc:
            warnings.append(
                f"spine SDA resolve failed for {sp_raw.get('node_name')}: {type(exc).__name__}: {exc}"
            )
            continue
        skel_name = unit_info["skeleton"]["name"]
        if not skel_name.lower().endswith(".skel"):
            skel_name = Path(skel_name).stem + ".skel"
        atlas_name = unit_info["atlas"]["name"]
        if not atlas_name.lower().endswith(".atlas"):
            atlas_name = Path(atlas_name).stem + ".atlas"
        sp_raw["_skel_name"] = skel_name
        cloud_reason = _cloud_overlay_reason(sp_raw, skel_name)
        if cloud_reason is not None:
            # Game-only anti-censorship overlay: never part of a wallpaper.
            # Keep its raw node out of `spine_entries` (and therefore out of
            # the emitted `spines` list, `is_main` selection and animation
            # checks).  Its draw_schedule slot still occupies a rank in the
            # slot list below, so every other layer keeps its existing z value.
            ignored_cloud_spines.append(
                (
                    cloud_reason,
                    str(sp_raw.get("node_name") or sp_raw.get("_skel_name") or "(unnamed)"),
                    str(sp_raw.get("path") or ""),
                )
            )
            continue
        skel_bytes = read_skel_bytes(store, unit_info)
        # Only emit an animation the skeleton really has: the runtime throws on
        # unknown names.  Accessory skeletons (`*_BJ_01/02/03`) ship a single
        # `animation` while their prefab still says `startingAnimation: idle`.
        animation = sp_raw.get("starting_animation")
        if animation and not animation_exists(skel_bytes, animation):
            warnings.append(
                f"spine {skel_name}: prefab animation {animation!r} is not in the skeleton; using a fallback"
            )
            animation = None
        if not animation:
            animation = pick_animation(skel_bytes, None)
        if not animation:
            animation = str(sp_raw.get("starting_animation") or "idle")
            unsupported.append(
                {
                    "feature": "skeleton_without_known_animation",
                    "detail": f"{skel_name}: none of idle/animation exists; config keeps {animation!r}",
                }
            )
        skel_bytes_by_name[skel_name] = skel_bytes
        spine_entries.append(
            {
                "raw": sp_raw,
                "unit_info": unit_info,
                "skeleton_name": skel_name,
                "atlas_name": atlas_name,
                "animation": animation,
                "is_main": False,
            }
        )
    if ignored_cloud_spines:
        shown: list[str] = []
        for reason, node, path in ignored_cloud_spines[:3]:
            if reason == "path":
                shown.append(f"{node} [path contains HarmoniousMask: {path or '(no path)'}]")
            else:
                shown.append(f"{node} [MainUI_Cloud.skel fallback, path: {path or '(no path)'}]")
        more = (
            f"; +{len(ignored_cloud_spines) - 3} more"
            if len(ignored_cloud_spines) > 3
            else ""
        )
        warnings.append(
            f"ignored {len(ignored_cloud_spines)} HarmoniousMask cloud overlay spine(s) "
            "(MainUI_Cloud is not part of the wallpaper): " + "; ".join(shown) + more
        )
    # Main spine = the skeleton that owns the action animations (the character
    # skeleton); accessory skeletons only carry idle/animation.  A profile may
    # pin it explicitly via ``calibration.mainSpine`` (skeleton or node name).
    _select_main_spine(
        spine_entries,
        skel_bytes_by_name,
        collect_animation_names(events_doc.get("events") or []),
        str(calib.get("mainSpine") or profile.get("mainSpine") or ""),
        warnings,
    )

    # A synthesized action family is only real when the main skeleton ships the
    # corresponding animation set: with no `<suffix>` animation at all the
    # engine would rename every entry to names the skeleton does not have
    # (`addAnimation` throws on unknown names), so keep the rows as plain
    # fallback-family events instead.
    synth = events_doc.get("synthesizedFamily")
    if isinstance(synth, dict) and events_doc.get("events"):
        _suffix = str(synth.get("matchSuffix") or "")
        _main = next((s["skeleton_name"] for s in spine_entries if s["is_main"]), None)
        _raw = skel_bytes_by_name.get(_main or "", b"")
        _variants = animation_names_with_suffix(_raw, _suffix) if (_raw and _suffix) else set()
        if not _variants and _raw and isinstance(action_table, dict):
            # Explicit MarryActionState names are authoritative even when they
            # do not end with the conventional `_marry` suffix.
            for ev in events_doc["events"]:
                if not isinstance(ev, dict) or ev.get("phase") != synth.get("id"):
                    continue
                aid = ev.get("actionId")
                row = action_table.get(aid)
                if row is None and aid is not None:
                    row = action_table.get(str(aid))
                explicit = _explicit_marry_animation(row)
                if explicit and animation_exists(_raw, explicit):
                    _variants.add(explicit)
                    break
        if not _variants:
            for ev in events_doc["events"]:
                if isinstance(ev, dict) and ev.get("phase") == synth.get("id"):
                    ev.pop("phase", None)
                    ev.pop("phaseAnimations", None)
            events_doc.pop("synthesizedFamily", None)
            events_doc.setdefault("warnings", []).append(
                f"controller has MarryAction rows but the main skeleton "
                f"{_main or '(none)'} has no animation ending with {_suffix!r}; "
                "they stay ordinary events and no action family is declared"
            )

    # phaseAnimations for action families (e.g. S8 chat -> chat2_marry)
    subtitle = profile.get("config", {}).get("subtitle") if isinstance(profile.get("config"), dict) else None
    if not isinstance(subtitle, dict):
        subtitle = profile.get("subtitle") if isinstance(profile.get("subtitle"), dict) else {}
    families = subtitle.get("eventFamilies") if isinstance(subtitle.get("eventFamilies"), list) else []
    action_family = next((f for f in families if isinstance(f, dict) and f.get("matchSuffix")), None)
    if action_family is None and isinstance(events_doc.get("synthesizedFamily"), dict):
        # marry skin without a profile family: same rename pass for the family
        # the events builder synthesized (the projector declares it in config)
        action_family = events_doc["synthesizedFamily"]
    if action_family and events_doc.get("events"):
        suffix = str(action_family.get("matchSuffix") or "")
        fam_id = str(action_family.get("id") or "")
        main_skel = next((s["skeleton_name"] for s in spine_entries if s["is_main"]), None)
        skel_raw = skel_bytes_by_name.get(main_skel or "", b"")
        skel_names = animation_names_with_suffix(skel_raw, suffix) if skel_raw else set()
        # Explicit MarryActionState animations are authoritative; include them
        # even if a skin names them without the usual `_marry` suffix.
        if skel_raw and isinstance(action_table, dict):
            for row in action_table.values():
                explicit = _explicit_marry_animation(row)
                if (
                    explicit
                    and explicit not in skel_names
                    and animation_exists(skel_raw, explicit)
                ):
                    skel_names.add(explicit)
        apply_phase_animations(
            events_doc["events"],
            action_table if isinstance(action_table, dict) else None,
            skel_names,
            fam_id,
            suffix,
            warnings,
        )
        # The engine renames EVERY entry for the selected action family and
        # silently drops an action whose animation the skeleton lacks.  A
        # synthesized family therefore only survives when the whole table still
        # resolves (explicit `phaseAnimations` from MarryActionState count too;
        # e.g. Colcher_S3 maps touch1 -> touch_marry).
        synth_doc = events_doc.get("synthesizedFamily")
        if (
            action_family is synth_doc
            and isinstance(synth_doc, dict)
            and skel_raw
        ):
            unresolvable = _unresolvable_projections(
                events_doc["events"], skel_raw, suffix, fam_id
            )
            if unresolvable:
                for ev in events_doc["events"]:
                    if not isinstance(ev, dict):
                        continue
                    ev.pop("phaseAnimations", None)
                    if ev.get("phase") == fam_id:
                        ev.pop("phase", None)
                events_doc.pop("synthesizedFamily", None)
                warnings.append(
                    f"synthesized action family {fam_id!r} dropped: the main skeleton lacks "
                    + ", ".join(unresolvable[:6])
                    + "; the marry rows stay ordinary events"
                )

    # ---------------- z scheduling / textures --------------------------
    limit_layer_paths = [
        str(x).lower() for x in (calib.get("limitLayerPaths") or []) if str(x)
    ]
    limit_layer_nodes = {
        str(x).lower() for x in (calib.get("limitLayerNodes") or []) if str(x)
    }

    def _is_limit_image(im: dict[str, Any]) -> bool:
        node_low = str(im.get("node_name") or "").lower()
        path_low = str(im.get("path") or "").lower()
        return (
            bool(im.get("limit_edge"))
            or node_low in _SKIP_IMAGE_NAMES
            or node_low in limit_layer_nodes
            or any(p in path_low for p in limit_layer_paths)
        )

    def _texture_model(im: dict[str, Any], z: float) -> dict[str, Any] | None:
        sp = im.get("sprite") or {}
        sp_name = str(sp.get("name") or "")
        if not sp_name:
            return None
        wx, wy, s = project(float(im.get("ui_x", 0.0)), float(im.get("ui_y", 0.0)), z)
        model: dict[str, Any] = {
            "texture_name": sp_name + ".png",
            "sprite_name": sp_name,
            "bundle": sp.get("bundle"),
            "pid": sp.get("pid"),
            "width": round(float(im.get("ui_w", 0.0)) * s, 2),
            "height": round(float(im.get("ui_h", 0.0)) * s, 2),
            "position": {"x": round(wx, 2), "y": round(wy, 2), "z": z},
            "ui_rect": {
                "cx": float(im.get("ui_x", 0.0)),
                "cy": float(im.get("ui_y", 0.0)),
                "w": float(im.get("ui_w", 0.0)),
                "h": float(im.get("ui_h", 0.0)),
            },
            "node": im.get("node_name"),
            "order": im.get("order"),
            "dfs": im.get("dfs"),
            "image_seq": im.get("image_seq"),
            "active": bool(im.get("active", True)),
            "color": im.get("color"),
            "zdeg": im.get("zdeg", 0.0),
            "image_type": im.get("image_type", 0),
            "border": im.get("border"),
            "source_path": im.get("path"),
        }
        # RawImage nodes address a sub-rect of their texture (m_UVRect, top-left
        # texels); the projector crops the exported PNG to it.
        if sp.get("crop"):
            model["crop"] = [int(round(float(v))) for v in sp["crop"]]
        if im.get("limit_edge") and include_limit:
            model["limitEdge"] = im["limit_edge"]
        # Unity UI `Image.m_Type = 1 (Sliced)`：四角/四边固定、中间拉伸（2026-12-20）。
        # 旧管线只导出 rect 尺寸、引擎整张 Plane 拉伸 ⇒ 例如 Colcher_S2 的
        # Image_Up_Shadow（border [10,149,10,3]）渐变被纵向拉长、顶部明显变亮。
        # border 顺序 = Sprite.m_Border (left, bottom, right, top)，单位=精灵像素；
        # 九宫格切片不随 rect 大小缩放（只随 Image 节点世界缩放 wsx/wsy），世界单位再乘 s。
        try:
            border = im.get("border") or [0.0, 0.0, 0.0, 0.0]
            if int(im.get("image_type", 0) or 0) == 1 and len(border) >= 4 and max(
                float(v) for v in border[:4]
            ) > 1e-9 and not sp.get("crop"):
                wsx, wsy = im.get("wscale") or (1.0, 1.0)
                mrect = sp.get("m_rect") or {}
                mw = float(mrect.get("width", 0.0) or 0.0)
                mh = float(mrect.get("height", 0.0) or 0.0)
                if mw > 0.0 and mh > 0.0:
                    bl, bb, br, bt = (float(v) for v in border[:4])
                    model["slice"] = {
                        "left": round(bl * abs(float(wsx)) * s, 4),
                        "right": round(br * abs(float(wsx)) * s, 4),
                        "bottom": round(bb * abs(float(wsy)) * s, 4),
                        "top": round(bt * abs(float(wsy)) * s, 4),
                        "uLeft": round(bl / mw, 6),
                        "uRight": round(1.0 - br / mw, 6),
                        "vBottom": round(bb / mh, 6),
                        "vTop": round(1.0 - bt / mh, 6),
                    }
        except (TypeError, ValueError, IndexError):
            pass
        spin = float(im.get("spin_deg_per_sec", 0.0) or 0.0)
        if abs(spin) > 1e-9:
            model["spinDegPerSec"] = round(spin, 6)
        # Unity UI Mask / RectMask2D clipping region (2026-12-23).  The walker
        # keeps it in UI design pixels; convert to world units at this layer's
        # z with the same projection as the layer centre.
        mask_rect = im.get("mask_rect")
        if isinstance(mask_rect, dict):
            hw = float(mask_rect.get("half_w", 0.0) or 0.0) * s
            hh = float(mask_rect.get("half_h", 0.0) or 0.0) * s
            if hw > 1e-6 and hh > 1e-6:
                model["clipRect"] = {
                    "cx": round(
                        origin_x + (float(mask_rect.get("cx", 0.0)) + offset_x) * s, 4
                    ),
                    "cy": round(
                        origin_y + (float(mask_rect.get("cy", 0.0)) + offset_y) * s, 4
                    ),
                    "halfW": round(hw, 4),
                    "halfH": round(hh, 4),
                    "rotation": round(float(mask_rect.get("deg", 0.0) or 0.0), 4),
                }
        # NGUI TweenPosition on the node or an ancestor: translation delta in
        # world units over `duration` seconds, starting from the static
        # `position` (which reflects the prefab's initial/from local position).
        raw_motions = im.get("motions") or []
        if isinstance(raw_motions, list) and raw_motions:
            converted: list[dict[str, Any]] = []
            for mv in raw_motions:
                if not isinstance(mv, dict):
                    continue
                dur = float(mv.get("duration", 0.0) or 0.0)
                if dur <= 1e-6:
                    continue
                entry: dict[str, Any] = {
                    "dx": round(float(mv.get("dx", 0.0) or 0.0) * s, 4),
                    "dy": round(float(mv.get("dy", 0.0) or 0.0) * s, 4),
                    "duration": round(dur, 6),
                    "style": int(mv.get("style", 0) or 0),
                }
                delay = float(mv.get("delay", 0.0) or 0.0)
                if abs(delay) > 1e-9:
                    entry["delay"] = round(delay, 6)
                converted.append(entry)
            if len(converted) == 1:
                model["motion"] = converted[0]
            elif converted:
                model["motions"] = converted
        if bool(profile.get("emitTextureScaleX", calib.get("emitTextureScaleX", False))):
            model["scaleX"] = 1
        return model

    raw_images = sorted(
        raw_prefab.get("images") or [], key=lambda im: (im.get("order", 0), im.get("dfs", 0))
    )
    # Always use the prefab's own SortedComponentOrder `order`/`dfs` draw
    # sequence unless a profile explicitly asks for the legacy layout.  Adding
    # any zLayout key (e.g. a spine map) must not silently switch the whole
    # scene to the old S9 algorithm.
    mode = str(z_layout.get("mode") or "draw_schedule")
    if mode not in ("draw_schedule", "legacy"):
        warnings.append(f"unknown zLayout.mode {mode!r}; using draw_schedule")
        mode = "draw_schedule"
    textures: list[dict[str, Any]] = []
    spine_z_by_node: dict[str, float] = {}
    particle_z_by_slot: dict[str, float] = {}
    particle_z_by_path: dict[str, float] = {}
    # Per-slot (order, config z, prefab-local z) for action-FX same-layer
    # insertion: EffectOrder == character order must share the layer and be
    # ordered against existing layers by real prefab local z.
    draw_schedule_slot_infos: list[dict[str, Any]] = []

    if mode == "draw_schedule":
        slots: list[dict[str, Any]] = []
        for im in raw_images:
            slots.append(
                {
                    "kind": "texture",
                    "order": int(im.get("order", 0) or 0),
                    "dfs": float(im.get("dfs", 0) or 0),
                    "item": im,
                    "id": f"texture:{im.get('sprite', {}).get('name')}:{im.get('node_name')}",
                    "keys": [
                        f"texture:{(im.get('sprite') or {}).get('name')}",
                        f"texture:{(im.get('sprite') or {}).get('name')}:{im.get('node_name')}",
                        str(im.get("node_name") or ""),
                    ],
                }
            )
        # Deliberately use the raw spine list (ignored HarmoniousMask clouds
        # included): their slots still occupy a z rank, exactly like skipped
        # limit images, so every emitted spine/layer keeps its previous z value.
        bg_spines = [s for s in raw_prefab.get("spines") or [] if not s.get("from_entity")]
        ent_spines = [s for s in raw_prefab.get("spines") or [] if s.get("from_entity")]
        for sp in bg_spines:
            skel = str(sp.get("_skel_name") or sp.get("node_name") or "")
            slots.append(
                {
                    "kind": "spine",
                    "order": int(sp.get("order", 0) or 0),
                    "dfs": float(sp.get("dfs", 0) or 0),
                    "item": sp,
                    "id": f"spine:{skel}",
                    "keys": [f"spine:{skel}", str(sp.get("node_name") or "")],
                }
            )
        spine_order = z_layout.get("spineOrder") if isinstance(z_layout.get("spineOrder"), list) else []
        spine_order_idx = {str(x): i for i, x in enumerate(spine_order)}
        point_order = int((raw_prefab.get("point_root") or {}).get("order", 3) or 3)
        for idx, sp in enumerate(ent_spines):
            skel = str(sp.get("_skel_name") or sp.get("node_name") or "")
            node = str(sp.get("node_name") or "")
            if spine_order:
                # Explicit per-skin override (calibrated profiles such as S8).
                sub_idx = spine_order_idx.get(skel)
                if sub_idx is None:
                    sub_idx = spine_order_idx.get(node)
                if sub_idx is None:
                    sub_idx = idx
                slot_order = point_order
                slot_dfs = float(sub_idx)
            else:
                # Uncalibrated skins: keep the walk's global (order, dfs) so
                # entity nodes stay interleaved with background nodes by the
                # prefab's actual hierarchy + SortedComponentOrder.
                raw_order = sp.get("order")
                raw_dfs = sp.get("dfs")
                slot_order = int(raw_order) if raw_order is not None else point_order
                slot_dfs = float(raw_dfs) if raw_dfs is not None else float(idx)
            slots.append(
                {
                    "kind": "spine",
                    "order": slot_order,
                    "dfs": slot_dfs,
                    "item": sp,
                    "id": f"spine:{skel}",
                    "keys": [f"spine:{skel}", node],
                }
            )
        for pt in raw_prefab.get("particles") or []:
            node = str(pt.get("node_name") or "")
            slots.append(
                {
                    "kind": "particle",
                    "order": int(pt.get("order", 0) or 0),
                    "dfs": float(pt.get("dfs", 0) or 0),
                    "item": pt,
                    "path": str(pt.get("path") or ""),
                    "id": f"particle:{node}",
                    "keys": [f"particle:{node}", node],
                }
            )
        if spine_order:
            # Explicit per-skin spineOrder pins the entity spine layout
            # (calibrated golden, e.g. S8): keep the legacy (order, dfs)
            # sequence so the manual map stays authoritative even when raw z
            # would order the nodes differently.
            slots.sort(key=lambda x: (x["order"], x["dfs"]))
            for slot in slots:
                slot["prefab_z"] = None
        else:
            order_z_by_path = _prefab_order_z_by_path(raw_prefab)
            missing_entity_paths: list[str] = []
            for slot in slots:
                item = slot["item"]
                if not item.get("from_entity"):
                    continue
                if _slot_prefab_z(slot, order_z_by_path, {}) is None:
                    path = str(item.get("path") or "")
                    if path:
                        missing_entity_paths.append(path)
            entity_z_by_path = (
                _entity_prefab_z_by_path(
                    store,
                    raw_prefab,
                    selected,
                    calib,
                    _candidates_for(selected),
                    missing_entity_paths,
                    warnings,
                )
                if missing_entity_paths
                else {}
            )
            for slot in slots:
                slot["prefab_z"] = _slot_prefab_z(
                    slot, order_z_by_path, entity_z_by_path
                )
            slots = _sort_draw_schedule_slots(
                slots, order_z_by_path, entity_z_by_path
            )
        # When draw_schedule is selected implicitly for an uncalibrated skin,
        # honour legacy calibration.zBase/zStep if a profile customised them.
        start = float(z_layout.get("start", calib.get("zBase", default_calib["zBase"])))
        step = float(z_layout.get("step", calib.get("zStep", default_calib["zStep"])))
        fixed_z = z_layout.get("fixedZ") if isinstance(z_layout.get("fixedZ"), dict) else {}
        fixed_ids = set(str(x) for x in (z_layout.get("fixedIds") or []))
        rank = 0
        final_seq: list[dict[str, Any]] = []
        for slot in slots:
            val = _slot_matches(fixed_z, slot["keys"] + [slot["id"]])
            is_fixed = val is not None or any(k in fixed_ids for k in [slot["id"]] + slot["keys"])
            if is_fixed and val is not None:
                z = float(val)
            else:
                z = start + step * rank
                rank += 1
            slot["z"] = z
            final_seq.append(slot)
            if slot["kind"] == "texture":
                im = slot["item"]
                sp_name = str((im.get("sprite") or {}).get("name") or "")
                is_limit = _is_limit_image(im)
                if is_limit and not include_limit:
                    continue
                if not im.get("active", True) and sp_name not in include_sprites:
                    continue
                if sp_name in exclude_sprites:
                    continue
                tm = _texture_model(im, z)
                if tm:
                    textures.append(tm)
            elif slot["kind"] == "spine":
                spine_z_by_node[str(slot["item"].get("node_name") or "")] = z
            elif slot["kind"] == "particle":
                p_node = str(slot["item"].get("node_name") or "")
                p_path = str(slot.get("path") or "")
                # Duplicate node names exist (e.g. several `glow1/glow2` under
                # different parents); keep a unique per-path z and only use the
                # node-name map as a fallback.
                if p_path:
                    particle_z_by_path[p_path] = z
                particle_z_by_slot.setdefault(p_node, z)
        last_seq_z = start + step * (rank - 1) if rank > 0 else start
        # (order, z) of every scheduled layer, bottom first — action FX are
        # interleaved into this sequence by their `EffectOrder` (see below).
        draw_schedule_slots = sorted(
            ((int(s["order"]), float(s["z"])) for s in final_seq), key=lambda t: t[1]
        )
        # Which order groups were actually re-sorted by prefab z in
        # `_sort_draw_schedule_slots`?  Only entity-participating order groups
        # (or synthetic raw documents without `from_entity` flags) are z-sorted;
        # background-only order groups keep their legacy DFS order, so their
        # config z does NOT imply monotonic prefab depth.
        if spine_order:
            z_sorted_orders: set[int] = set()
        else:
            walked_slots = any(
                "from_entity" in (s.get("item") or {}) for s in final_seq
            )
            entity_orders = {
                int(s["order"])
                for s in final_seq
                if (s.get("item") or {}).get("from_entity")
            }
            all_orders = {int(s["order"]) for s in final_seq}
            affected_orders = entity_orders if walked_slots else all_orders
            z_sorted_orders = {
                order
                for order in affected_orders
                if any(
                    s.get("prefab_z") is not None
                    for s in final_seq
                    if int(s["order"]) == order
                )
            }
        draw_schedule_slot_infos = [
            {
                "order": int(s["order"]),
                "z": float(s["z"]),
                "prefab_z": s.get("prefab_z"),
                "z_sorted": int(s["order"]) in z_sorted_orders,
                "fudge": (
                    (
                        _finite_float(
                            ((s.get("item") or {}).get("psr") or {}).get(
                                "m_SortingFudge"
                            ),
                            0.0,
                        )
                        or 0.0
                    )
                    if s.get("kind") == "particle"
                    else 0.0
                ),
            }
            for s in final_seq
        ]
    else:
        texture_z_base = float(calib.get("zBase", default_calib["zBase"]))
        texture_z_step = float(calib.get("zStep", default_calib["zStep"]))
        draw_schedule_slots = []
        for im in raw_images:
            sp_name = str((im.get("sprite") or {}).get("name") or "")
            if not sp_name:
                continue
            is_limit = _is_limit_image(im)
            if is_limit and not include_limit:
                continue
            is_active = bool(im.get("active", True))
            if sp_name in exclude_sprites:
                continue
            if not is_active and sp_name not in include_sprites:
                continue
            seq = int(im.get("image_seq", 0))
            z = texture_z_base + texture_z_step * (seq - 1)
            tm = _texture_model(im, z)
            if tm:
                textures.append(tm)
        # Legacy layouts have no shared draw sequence: action FX (if any) go on
        # top of the last texture. Previously this name was left unbound here and
        # any legacy-mode skin with action effects crashed with UnboundLocalError.
        last_seq_z = max((t["position"]["z"] for t in textures), default=texture_z_base) + texture_z_step
    if not textures:
        warnings.append("no texture layers were extracted")
    last_texture_z = min(
        (t["position"]["z"] for t in textures), default=float(calib.get("zBase", default_calib["zBase"]))
    )

    # ---------------- build final spines -------------------------------
    spines: list[dict[str, Any]] = []
    required_action_anims = collect_animation_names(events_doc.get("events") or [])
    for entry in spine_entries:
        sp_raw = entry["raw"]
        skel_name = entry["skeleton_name"]
        z = spine_z_by_node.get(str(sp_raw.get("node_name") or ""))
        if z is None:
            spine_z_map = z_layout.get("spine") if isinstance(z_layout.get("spine"), dict) else {}
            z = _slot_matches(spine_z_map, [skel_name, str(sp_raw.get("node_name") or "")])
            if z is None:
                z = float(calib.get("mainSpineZ", default_calib["mainSpineZ"])) if entry["is_main"] else float(
                    calib.get("bgSpineZ", default_calib["bgSpineZ"])
                )
        z = float(z)
        s = _s_at(z, fov, height)
        mult = 100.0 if sp_raw.get("is_graphic") else 1.0
        sda_scale = float(entry["unit_info"].get("scale", 0.01) or 0.01)
        ui_per_spine = abs(float(sp_raw.get("wsx", 1.0))) * sda_scale * mult
        scale = ui_per_spine * s
        wx, wy, _ = project(float(sp_raw.get("ui_x", 0.0)), float(sp_raw.get("ui_y", 0.0)), z)
        # 非主角骨架若自带与事件动作同名的全套动画（如 Colcher_S2 前景草），
        # 游戏里会随角色动作同步切换；生成 `syncWithCharacter: true` 让引擎镜像动作。
        sync_with_character = False
        if not entry["is_main"] and required_action_anims:
            _raw = skel_bytes_by_name.get(skel_name, b"")
            sync_with_character = bool(_raw) and all(
                animation_exists(_raw, str(n)) for n in required_action_anims
            )
        spines.append(
            {
                "skeletonFileName": skel_name,
                "atlasFileName": entry["atlas_name"],
                "animationName": entry["animation"],
                "scale": round(scale, 6),
                "position": {"x": round(wx, 4), "y": round(wy, 4), "z": z},
                "is_main": bool(entry["is_main"]),
                "sync_with_character": sync_with_character,
                "is_graphic": bool(sp_raw.get("is_graphic")),
                "node": sp_raw.get("node_name"),
                "path": sp_raw.get("path"),
                "order": sp_raw.get("order"),
                "dfs": sp_raw.get("dfs"),
                "flip_x": bool(sp_raw.get("flip_x")),
                "flip_y": bool(sp_raw.get("flip_y")),
                "time_scale": float(sp_raw.get("time_scale") or 1.0),
                "ui_per_spine": ui_per_spine,
                "ui_x": float(sp_raw.get("ui_x", 0.0)),
                "ui_y": float(sp_raw.get("ui_y", 0.0)),
                "sda_scale": sda_scale,
                "unit_info": entry["unit_info"],
                "node_name": sp_raw.get("node_name"),
                "skel_animations": {"idle": animation_exists(skel_bytes_by_name.get(skel_name, b""), "idle")},
            }
        )
    spines.sort(key=lambda sp: (0 if sp["is_main"] else 1, sp.get("order", 0) or 0, sp.get("dfs", 0) or 0))
    spine_mix = _build_spine_mix_metadata(spines)

    # ---------------- legacy animation group rotation ------------------
    anim_node_paths: list[tuple[str, str, float]] = []
    for anim_raw in raw_prefab.get("animations") or []:
        deg_map = animation_rotation_map(store, anim_raw, spine_candidates)
        anim_path = anim_raw.get("path") or ""
        for rel_path, deg in deg_map.items():
            full = f"{anim_path}/{rel_path}" if rel_path else anim_path
            anim_node_paths.append((full, anim_raw.get("node_name") or "", float(deg)))

    mat_cache: dict[str, Any] = {}

    def _apply_particle_overrides(model: dict[str, Any], name: str) -> None:
        ov = particle_overrides.get(name)
        if not isinstance(ov, dict):
            return
        for k, v in ov.items():
            if str(k).startswith("_"):
                continue
            if v is None:
                # Explicit null removes a field the decoder now emits from
                # prefab truth (e.g. Freesia_S6 hua01/hua02 keep the historical
                # default-true looping without adding a new config key).
                model.pop(k, None)
            else:
                model[k] = v

    def _finalize_particle(
        model: dict[str, Any],
        meta: dict[str, Any],
        z: float,
        raw_pt: dict[str, Any],
    ) -> dict[str, Any]:
        s = _s_at(z, fov, height)
        wx, wy, _ = project(float(raw_pt.get("ui_x", 0.0)), float(raw_pt.get("ui_y", 0.0)), z)
        model["unitScale"] = round(s, 6)
        model["position"] = {"x": round(wx, 2), "y": round(wy, 2), "z": z}
        p_path = str(raw_pt.get("path") or "")
        for anim_path, _node, deg in anim_node_paths:
            if p_path == anim_path or p_path.startswith(anim_path + "/"):
                gr: dict[str, Any] = {"pivotX": 0.0, "pivotY": 0.0, "degPerSec": round(deg, 6)}
                if str(model.get("name") or "") in rotate_self_particles:
                    gr["rotateSelf"] = True
                model["groupRotation"] = gr
                break
        _apply_particle_overrides(model, str(model.get("name") or ""))
        # Action-effect particles already have their z ordered statically by
        # (local_z, sortingFudge, dfs) (or pinned by a profile).  Emitting a
        # runtime fudgeToZ for them would apply sortingFudge a second time and
        # push them out of their authored slot — keep a single source of truth
        # by restricting fudgeToZ to background particles.  Background fudgeToZ
        # is bounded to a same-z tie-break / within-layer micro-adjustment (the
        # legacy background `(order, dfs)` layout is intentionally untouched),
        # and fudge == 0 emits no field at all.
        if not meta.get("action_effect"):
            renderer = model.get("renderer")
            if isinstance(renderer, dict) and "sortingFudge" in renderer:
                fudge = _finite_float(renderer.get("sortingFudge"), 0.0)
                if fudge is None:
                    fudge = 0.0
                if abs(fudge) > 1e-12:
                    renderer["fudgeToZ"] = round(
                        _fudge_to_z(fudge, particle_z_step), 10
                    )
                else:
                    renderer.pop("fudgeToZ", None)
        meta = dict(meta)
        meta["z"] = z
        meta["ui_x"] = float(raw_pt.get("ui_x", 0.0))
        meta["ui_y"] = float(raw_pt.get("ui_y", 0.0))
        # Provenance (scene.json only; stripped before config.json): tells a
        # derived 37.5 (UI camera) / builtin fallback from a profile override or
        # legacy 30 default.
        meta["design_px_per_world_unit"] = ui_canvas_inverse_scale
        meta["scale_source"] = unit_scale_source
        return {"model": model, "meta": meta}

    def _reproject_particle(item: dict[str, Any], z: float) -> None:
        """Recompute projected x/y/unitScale after a particle's z changed."""
        model = item["model"]
        meta = item["meta"]
        s = _s_at(z, fov, height)
        wx, wy, _ = project(
            float(meta.get("ui_x", 0.0)), float(meta.get("ui_y", 0.0)), z
        )
        model["unitScale"] = round(s, 6)
        model["position"] = {"x": round(wx, 2), "y": round(wy, 2), "z": z}
        meta["z"] = z
        # Profile particleOverrides are authoritative: re-apply them after
        # reprojecting so an explicit override position/unitScale on a
        # sub-emitter target is not clobbered by following its parent's z.
        _apply_particle_overrides(model, str(model.get("name") or ""))
        pos = model.get("position")
        if isinstance(pos, dict):
            z_override = _finite_float(pos.get("z"), None)
            if z_override is not None:
                meta["z"] = z_override

    particle_models: list[dict[str, Any]] = []
    particle_group_layout = (
        z_layout.get("particleGroups") if isinstance(z_layout.get("particleGroups"), dict) else {}
    )
    group_counts: dict[str, int] = {}
    for pt_raw in raw_prefab.get("particles") or []:
        raw_node_name = str(pt_raw.get("node_name") or "")
        schema_override = str(schema_overrides.get(raw_node_name, "") or "")
        item_extended = (
            schema_override == "extended"
            if schema_override in ("legacy", "extended")
            else extended_particles
        )
        try:
            built = build_particle_model(
                store,
                pt_raw,
                spine_candidates,
                material_cache=mat_cache,
                extended=item_extended,
                renderer_style=renderer_style,
                noise_curve_extended=noise_curve_extended,
                uv_drift_from_material=uv_drift_from_material,
                emit_trail_field=emit_trail_field,
                shape_box_fields_all=shape_box_fields_all,
                ui_canvas_inverse_scale=ui_canvas_inverse_scale,
                local_scale_ui_px_hint=local_scale_ui_px_hint,
                respect_color_module_enabled=respect_color_module_enabled,
                material_tint=material_tint,
                node_rotation=node_rotation,
                warnings=warnings,
            )
        except Exception as exc:
            warnings.append(
                f"particle {pt_raw.get('node_name')} decode failed: {type(exc).__name__}: {exc}"
            )
            continue
        if not built:
            continue
        model = dict(built["model"])
        meta = built["meta"]
        if omit_null_scene_mask and model.get("maskFileName") is None:
            model.pop("maskFileName", None)
        _apply_particle_texture_aliases(
            model, meta, calib.get("textureAliases") or {}
        )
        name = str(model.get("name") or "")
        p_path_key = str(pt_raw.get("path") or "")
        z = particle_z_by_path.get(p_path_key) if p_path_key else None
        if z is None:
            z = particle_z_by_slot.get(name)
        if z is None:
            order_key = str(pt_raw.get("order", 0))
            idx = group_counts.get(order_key, 0)
            group_counts[order_key] = idx + 1
            layout = particle_group_layout.get(order_key)
            if isinstance(layout, dict) and "start" in layout and "step" in layout:
                z = float(layout["start"]) + float(layout["step"]) * idx
            else:
                if isinstance(layout, dict):
                    warnings.append(
                        f"particleGroups[{order_key!r}] needs explicit start and step; "
                        "using last texture z + 1"
                    )
                z = last_texture_z + 1.0 + idx
        particle_models.append(_finalize_particle(model, meta, float(z), pt_raw))

    # ---------------- action effects -----------------------------------
    main_spine_for_fx = next(
        (sp for sp in spines if sp.get("is_main")), spines[0] if spines else None
    )
    main_ui_per_spine = (
        abs(float(main_spine_for_fx.get("ui_per_spine") or 0.0))
        if main_spine_for_fx is not None
        else None
    )
    action_info = build_action_effects(
        store,
        catalog,
        repo,
        int(control_id) if control_id else None,
        spine_candidates,
        extended=extended_particles,
        renderer_style=renderer_style,
        material_cache=mat_cache,
        noise_curve_extended=noise_curve_extended,
        uv_drift_from_material=uv_drift_from_material,
        ui_canvas_inverse_scale=ui_canvas_inverse_scale,
        local_scale_ui_px_hint=local_scale_ui_px_hint,
        respect_color_module_enabled=respect_color_module_enabled,
        material_tint=material_tint,
        node_rotation=node_rotation,
        normalize_root_scale=normalize_action_root_scale,
        normalize_root_scale_if_inverse_of=main_ui_per_spine,
    )
    warnings.extend(action_info.get("warnings") or [])
    action_particles = action_info.get("particles") or []
    # Anchor: the entity's Point_Root (active or not). Entities without one use
    # the character spine transform (position + ui-per-spine-unit scale), which
    # is the only other node the game could parent the FX to.
    fx_anchor = raw_prefab.get("entity_point_root")
    if action_particles and not isinstance(fx_anchor, dict):
        main_sp = next((sp for sp in spines if sp.get("is_main")), spines[0] if spines else None)
        if main_sp is not None:
            ups = abs(float(main_sp.get("ui_per_spine") or 1.0))
            fx_anchor = {
                "x": float(main_sp.get("ui_x", 0.0)),
                "y": float(main_sp.get("ui_y", 0.0)),
                "sx": ups,
                "sy": ups,
                "wq": (0.0, 0.0, 0.0, 1.0),
                "fallback": "character_spine",
            }
            warnings.append(
                "action FX: entity prefab has no Point_Root; anchored to the character "
                f"spine transform ({main_sp.get('node_name')} @ scale {ups:.5f})"
            )
    _mount_action_particles(
        action_particles,
        fx_anchor,
        width,
        height,
        warnings,
        skip_prefabs=action_fx_mount_skip,
    )
    for item in action_particles:
        _apply_particle_texture_aliases(
            item["model"], item["meta"], calib.get("textureAliases") or {}
        )
        if item["model"].get("maskFileName") is None:
            item["model"].pop("maskFileName", None)
    if action_particles:
        ap_cfg = z_layout.get("actionParticles") if isinstance(z_layout.get("actionParticles"), dict) else {}
        ap_mode = str(ap_cfg.get("mode") or "append")
        order_list = [str(x) for x in (ap_cfg.get("order") or [])]
        by_name = {str(p["model"].get("name") or ""): p for p in action_particles}
        ordered: list[dict[str, Any]] = []
        if order_list:
            for n in order_list:
                if n in by_name:
                    ordered.append(by_name.pop(n))
            ordered.extend(
                p for p in action_particles if str(p["model"].get("name")) in by_name
            )
        else:
            ordered = list(action_particles)

        def _raw_pt_of(item: dict[str, Any]) -> dict[str, Any]:
            return {
                "ui_x": float(item["meta"].get("ui_x", 0.0)),
                "ui_y": float(item["meta"].get("ui_y", 0.0)),
                "ui_wz": item["meta"].get("ui_wz"),
                "path": str(item["meta"].get("path") or ""),
                "node_name": item["model"].get("name"),
                "local_zdeg": item["meta"].get("local_zdeg", 0.0),
            }

        if ap_mode == "anchor":
            anchor = str(ap_cfg.get("anchor") or "")
            base_z = None
            for sp in spines:
                if (
                    sp["skeletonFileName"] == anchor
                    or sp.get("node_name") == anchor
                    or sp.get("node") == anchor
                ):
                    base_z = sp["position"]["z"]
                    break
            if base_z is None:
                base_z = float(calib.get("mainSpineZ", default_calib["mainSpineZ"]))
            off = float(ap_cfg.get("offset", 1.0))
            step = float(ap_cfg.get("step", 0.1))
            for idx, item in enumerate(ordered):
                z = float(base_z) + off + step * idx
                particle_models.append(_finalize_particle(item["model"], item["meta"], z, _raw_pt_of(item)))
        elif not ap_cfg and mode == "draw_schedule" and draw_schedule_slots:
            # No profile pin ⇒ follow the game's sort order:
            #   * EffectOrder > existing layer orders → strictly in front of them;
            #   * EffectOrder < existing layer orders → strictly behind them;
            #   * EffectOrder == an existing layer's order → SAME sorting layer:
            #     Unity breaks the tie by prefab local z (smaller = front),
            #     then sortingFudge within the same local-z plane (smaller =
            #     front).  This applies to every order, not only the character
            #     layer: Ennis_S3's +5-local-z vignette/glow at EffectOrder 3
            #     stay behind the character, and order-4 FX sort against existing
            #     order-4 layers the same way.
            # Inside each group, order bottom→top by (local_z, sortingFudge)
            # (larger = further back) with DFS as the tie-break — this fixes
            # Alisa_S3's paper-book layers where sedi (fudge -2.9) used to
            # cover bendi/renwu/kuang (fudge -4).
            # EffectOrder <= 0 keeps the legacy "above everything" fallback.
            fx_step = float(z_layout.get("step", calib.get("zStep", default_calib["zStep"])))
            by_order: dict[int, list[dict[str, Any]]] = {}
            for item in ordered:
                by_order.setdefault(int(item["meta"].get("effect_order", 0) or 0), []).append(item)
            slot_infos = draw_schedule_slot_infos or [
                {"order": o, "z": z, "prefab_z": None}
                for o, z in draw_schedule_slots
            ]
            all_slot_z = [z for _, z in draw_schedule_slots]
            z_by_item: dict[int, float] = {}

            def _allocate(
                gap_items: list[dict[str, Any]], z_lo: float, z_hi: float
            ) -> None:
                if z_hi <= z_lo:
                    z_hi = z_lo + fx_step
                if z_hi <= z_lo:
                    z_hi = z_lo + 1e-6
                sorted_items = sorted(gap_items, key=_action_effect_sort_key)
                dz = (z_hi - z_lo) / (len(sorted_items) + 1)
                for i, it in enumerate(sorted_items):
                    z_by_item[id(it)] = z_lo + dz * (i + 1)

            for eo in sorted(by_order):
                items = by_order[eo]
                if eo <= 0:
                    top = draw_schedule_slots[-1][1]
                    sorted_items = sorted(items, key=_action_effect_sort_key)
                    for i, it in enumerate(sorted_items):
                        z_by_item[id(it)] = top + 0.5 * (i + 1)
                    continue
                anchors = sorted(
                    (s for s in slot_infos if int(s["order"]) == eo),
                    key=lambda s: float(s["z"]),
                )
                anchor_depths: list[tuple[float, float]] = []
                for anchor in anchors:
                    d = _finite_float(anchor.get("prefab_z"), 0.0)
                    af = _finite_float(anchor.get("fudge"), 0.0)
                    anchor_depths.append(
                        (d if d is not None else 0.0, af if af is not None else 0.0)
                    )
                if anchors:
                    # Anchors are only valid when the order group was actually
                    # sorted by prefab z/fudge AND the resulting depths are
                    # monotonic along config z.  Background-only order groups
                    # keep legacy DFS order (non-monotonic depths; e.g.
                    # Mist_S3 EffectOrder=5 yumao/guangxian/caihong/lizi), so
                    # they must fall back to the legacy order<=eo gap logic
                    # instead of being treated as real anchors.
                    depths_monotonic = all(
                        anchor_depths[i] >= anchor_depths[i + 1]
                        for i in range(len(anchor_depths) - 1)
                    )
                    if not (
                        depths_monotonic
                        and all(bool(a.get("z_sorted")) for a in anchors)
                    ):
                        anchors = []
                        anchor_depths = []
                if anchors:
                    lower = [
                        float(s["z"])
                        for s in slot_infos
                        if int(s["order"]) < eo
                    ]
                    upper = [
                        float(s["z"])
                        for s in slot_infos
                        if int(s["order"]) > eo
                    ]
                    base_lower = (
                        max(lower)
                        if lower
                        else float(anchors[0]["z"]) - fx_step
                    )
                    base_upper = (
                        min(upper)
                        if upper
                        else float(anchors[-1]["z"]) + fx_step
                    )
                    gaps: dict[int, list[dict[str, Any]]] = {}
                    for item in items:
                        depth = _action_effect_depth(item)
                        gap = 0
                        while (
                            gap < len(anchor_depths)
                            and anchor_depths[gap] >= depth
                        ):
                            gap += 1
                        gaps.setdefault(gap, []).append(item)
                    for gap, gap_items in gaps.items():
                        if gap == 0:
                            z_lo = base_lower
                            z_hi = float(anchors[0]["z"])
                        elif gap >= len(anchors):
                            z_lo = float(anchors[-1]["z"])
                            z_hi = base_upper
                        else:
                            z_lo = float(anchors[gap - 1]["z"])
                            z_hi = float(anchors[gap]["z"])
                        _allocate(gap_items, z_lo, z_hi)
                    continue
                below = [
                    float(s["z"]) for s in slot_infos if int(s["order"]) <= eo
                ]
                above = [
                    float(s["z"]) for s in slot_infos if int(s["order"]) > eo
                ]
                z_lo = (
                    max(below)
                    if below
                    else (min(all_slot_z) - fx_step if all_slot_z else -fx_step)
                )
                z_hi = min(above) if above else z_lo + fx_step
                _allocate(items, z_lo, z_hi)
            for item in ordered:
                z = z_by_item.get(id(item))
                if z is None:
                    z = last_seq_z + 0.5 * (ordered.index(item) + 1)
                particle_models.append(
                    _finalize_particle(item["model"], item["meta"], z, _raw_pt_of(item))
                )
        else:
            # Profile-pinned `append` (S6 golden) or a legacy zLayout: above every
            # scheduled layer. `last_seq_z` is defined for both layout modes.
            start_z = last_seq_z
            step = float(ap_cfg.get("step", z_layout.get("step", 10.0)))
            for idx, item in enumerate(ordered):
                z = start_z + step * (idx + 1)
                particle_models.append(_finalize_particle(item["model"], item["meta"], z, _raw_pt_of(item)))
        if order_list:
            order_idx = {n: i for i, n in enumerate(order_list)}
            for ae in action_info.get("actionEffects") or []:
                plist = ae.get("particles") if isinstance(ae, dict) else None
                if isinstance(plist, list):
                    ae["particles"] = sorted(
                        plist, key=lambda n: (order_idx.get(str(n), 10**9), str(n))
                    )

    # ---------------- pointerTrail source textures ---------------------
    existing_textures = _collect_existing_particle_textures(particle_models)
    extra_textures = resolve_pointer_trail_textures(
        store, profile, existing_textures, spine_candidates, warnings
    )

    # 背景粒子节点重名（如 Colcher_S2 多个父节点下的 glow1/glow2）会让探针/档案
    # 无法区分、`particleByName` 后者覆盖前者；给重复项加 _2/_3 后缀保证唯一。
    _used_particle_names: set[str] = set()
    for item in particle_models:
        model = item.get("model") or {}
        base = str(model.get("name") or "particle")
        name = base
        if name in _used_particle_names:
            idx = 2
            while f"{base}_{idx}" in _used_particle_names:
                idx += 1
            name = f"{base}_{idx}"
            model["name"] = name
        _used_particle_names.add(name)
        # Duplicate node names only get their `_2/_3` suffix here, after
        # `_finalize_particle`; re-apply overrides by the final unique name so
        # profiles can target the deduplicated entry (Asuna_S6 `particle2_2`).
        _apply_particle_overrides(model, name)
    _wire_sub_emitters(particle_models, warnings)
    _sync_action_sub_emitter_z(
        particle_models, reproject=_reproject_particle
    )

    scene = {
        "schema": 1,
        "skin_key": selected.get("skin_key") or selected.get("slug"),
        "slug": selected.get("slug") or selected.get("skin_key"),
        "display_name": selected.get("display_name"),
        "dress_id": selected.get("dress_id"),
        "runtime": selected.get("runtime"),
        "control_id": control_id,
        "soul_res_id": soul_res_id,
        "canvas": _scene_canvas(canvas, width, height, fov, camera_x, warnings),
        "profile_provenance": profile_public_summary(profile),
        "calibration": calib,
        "textures": textures,
        "spines": spines,
        "spineMix": spine_mix,
        "particles": particle_models,
        "actionEffects": action_info.get("actionEffects") or [],
        "extra_textures": extra_textures,
        "cv_point": raw_prefab.get("cv_point"),
        "gameFraming": _game_framing_metadata(
            raw_prefab.get("canvas_scaler"),
            width,
            height,
            warnings,
            baseline=game_baseline,
            unit_scale=unit_scale_effective,
        ),
        "hit_areas": raw_prefab.get("hit_areas") or [],
        "events": events_doc,
        "bgm": bgm_info,
        "required_animations": collect_animation_names(events_doc.get("events") or []),
        "prefab": {
            "path": raw_prefab.get("prefab_path"),
            "bundle": raw_prefab.get("prefab_bundle"),
            "root_pid": raw_prefab.get("root_pid"),
        },
        "warnings": warnings,
        "unsupported": unsupported,
    }
    return scene
