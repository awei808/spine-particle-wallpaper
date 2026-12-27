"""Build ``events.jsonc`` from Lua action/CV/Sound tables + profile overrides."""

from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any

from ..errors import PipelineError
from ..sources.lua_source import I18NResolver, LuaTableRepository
from .jsonc import load_jsonc

DEFAULT_GREETING_RANGES = {
    "morning": {"start": 5, "end": 12},
    "noon": {"start": 12, "end": 18},
    "evening": {"start": 18, "end": 5},
}

ACTION_SLOTS = (
    ("MorningGreetings", "greet", "resume", "morning"),
    ("NoonGreetings", "greet", "resume", "noon"),
    ("EveningGreetings", "greet", "resume", "evening"),
    ("StandbyAction", "chat", "standby", None),
)

_ENV_PATTERN = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}")


def _as_int(v: Any) -> int | None:
    if isinstance(v, bool):
        return None
    if isinstance(v, int):
        return v
    if isinstance(v, float) and v.is_integer():
        return int(v)
    if isinstance(v, str):
        try:
            return int(v.strip())
        except ValueError:
            return None
    return None


def _expand_env(value: str) -> str:
    def repl(m: re.Match[str]) -> str:
        name = m.group(1)
        default = m.group(2)
        if name in os.environ:
            return os.environ[name]
        return default if default is not None else ""

    return _ENV_PATTERN.sub(repl, value)


def _profile_subtitle(override: dict[str, Any]) -> dict[str, Any]:
    cfg = override.get("config")
    if isinstance(cfg, dict) and isinstance(cfg.get("subtitle"), dict):
        return cfg["subtitle"]
    sub = override.get("subtitle")
    return sub if isinstance(sub, dict) else {}


def _resolve_action_audio(
    repo: LuaTableRepository,
    resolver: I18NResolver,
    cv_id: int | None,
    warnings: list[str],
    *,
    voice_mode: str = "full",
) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if not cv_id:
        return out
    try:
        cv = repo.lookup_one("CfgCVTable", cv_id)
    except Exception as exc:
        warnings.append(f"CV {cv_id} lookup failed: {type(exc).__name__}: {exc}")
        cv = None
    if not isinstance(cv, dict):
        warnings.append(f"CV {cv_id} not found")
        return out
    raw_text = cv.get("Text")
    text = resolver.resolve(raw_text) if raw_text is not None else None
    if text is not None:
        out["text"] = text
    tt = _as_int(cv.get("TextTime"))
    if tt is not None:
        out["textTime"] = tt
    sound_id = _as_int(cv.get("SoundID"))
    if sound_id:
        try:
            snd = repo.lookup_one("CfgSoundTable", sound_id)
        except Exception as exc:
            warnings.append(f"Sound {sound_id} lookup failed: {type(exc).__name__}: {exc}")
            snd = None
        if isinstance(snd, dict) and snd.get("FileName"):
            fname = str(snd["FileName"])
            if voice_mode == "basename":
                fname = fname.replace("\\", "/").rsplit("/", 1)[-1]
            out["voice"] = fname
        else:
            warnings.append(f"Sound {sound_id} missing FileName")
    return out


def build_builtin_events(
    repo: LuaTableRepository,
    catalog: dict[str, Any],
    control_id: int,
    greeting_ranges: dict[str, Any] | None = None,
    *,
    profile: dict[str, Any] | None = None,
    action_table: dict[str, Any] | None = None,
    out_meta: dict[str, Any] | None = None,
) -> tuple[list[dict[str, Any]], list[str]]:
    """``out_meta`` (optional) receives ``synthesizedFamily`` when the profile
    declares no action family although the controller has ``MarryAction`` rows:
    the rows are still tagged ``phase: "postMarry"``, and the projector has to
    declare that family in ``subtitle.eventFamilies`` for the engine to see it."""
    profile = profile or {}
    warnings: list[str] = []
    meta = out_meta if out_meta is not None else {}
    ctrl = (catalog.get("controllers") or {}).get(str(control_id))
    if not isinstance(ctrl, dict):
        raise PipelineError(f"controlId {control_id} not present in catalog")
    fields = ctrl.get("fields") or {}
    actions = catalog.get("actions") or {}
    resolver = I18NResolver(repo)
    subtitle = _profile_subtitle(profile)
    ranges = greeting_ranges or subtitle.get("greetingRanges") or DEFAULT_GREETING_RANGES
    events: list[dict[str, Any]] = []
    seen: set[int] = set()
    ev_cfg = profile.get("events") if isinstance(profile.get("events"), dict) else {}
    voice_mode = str(ev_cfg.get("voiceMode") or "full")
    label_overrides = ev_cfg.get("labelOverrides") if isinstance(ev_cfg.get("labelOverrides"), dict) else {}

    families = subtitle.get("eventFamilies") if isinstance(subtitle.get("eventFamilies"), list) else []
    action_family = next(
        (f for f in families if isinstance(f, dict) and f.get("matchSuffix")),
        None,
    )
    fallback_family = next(
        (f for f in families if isinstance(f, dict) and f.get("fallback")),
        {"id": "normal"},
    )
    has_action_family = action_family is not None
    marry_ids = {
        aid
        for aid in (
            _as_int(x) for x in (fields.get("MarryAction") or [])
        )
        if aid is not None
    }
    if not has_action_family and marry_ids:
        # Defaults preserve the historical postMarry/_marry synthesis; a
        # profile can override id/suffix/labels via events.synthesizedFamily.
        synth_cfg = (
            ev_cfg.get("synthesizedFamily")
            if isinstance(ev_cfg.get("synthesizedFamily"), dict)
            else {}
        )
        action_family = {
            "id": str(synth_cfg.get("id") or "postMarry"),
            "matchSuffix": str(synth_cfg.get("matchSuffix") or "_marry"),
        }
        for key in ("label", "actionLabel"):
            if isinstance(synth_cfg.get(key), str) and synth_cfg[key]:
                action_family[key] = synth_cfg[key]
        has_action_family = True
        meta["synthesizedFamily"] = dict(action_family)

    def emit(aid: int, kind: str, channel: str, when_key: str | None, *, is_marry: bool = False) -> None:
        if aid in seen:
            return
        seen.add(aid)
        act = actions.get(str(aid)) or {}
        anim = act.get("animation")
        cv_fields = _resolve_action_audio(
            repo, resolver, _as_int(act.get("cv_id")), warnings, voice_mode=voice_mode
        )
        label = label_overrides.get(str(aid)) or action_overrides_label(act)
        if not label:
            raw_name = act.get("action_name_i18n_id")
            label = resolver.resolve(raw_name) if raw_name is not None else None
        ev: dict[str, Any] = {"id": f"game:{aid}", "actionId": aid}
        if label:
            ev["label"] = str(label)
        ev["on"] = [channel]
        ev["kind"] = kind
        if has_action_family:
            fam_id = action_family.get("id") if is_marry else fallback_family.get("id")
            if fam_id:
                ev["phase"] = str(fam_id)
        if when_key and when_key in ranges:
            r = ranges[when_key]
            ev["when"] = {"time": {"start": _as_int(r.get("start")), "end": _as_int(r.get("end"))}}
        if anim:
            ev["animation"] = str(anim)
        if "text" in cv_fields:
            ev["text"] = cv_fields["text"]
        if "textTime" in cv_fields:
            ev["textTime"] = cv_fields["textTime"]
        if "voice" in cv_fields:
            ev["voice"] = cv_fields["voice"]
        events.append(ev)

    def action_overrides_label(act: dict[str, Any]) -> str | None:
        nm = act.get("action_name")
        return str(nm) if nm else None

    for field, kind, channel, when_key in ACTION_SLOTS:
        if field in fields:
            aid = _as_int(fields.get(field))
            if aid:
                emit(aid, kind, channel, when_key)
    for item in fields.get("MarryAction") or []:
        aid = _as_int(item)
        if aid:
            emit(aid, "touch", "touch", None, is_marry=True)
    touch = fields.get("TouchFeedback")
    if isinstance(touch, list):
        for item in touch:
            aid = _as_int(item)
            if aid:
                emit(aid, "touch", "touch", None)
    return events, warnings


def load_custom_events(
    override: dict[str, Any],
    base_dir: Path,
    warnings: list[str] | None = None,
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    inline = override.get("customEvents")
    if isinstance(inline, list):
        out.extend(e for e in inline if isinstance(e, dict))
    src = override.get("customEventsFrom")
    if isinstance(src, str) and src:
        expanded = _expand_env(src)
        if expanded:
            p = Path(expanded)
            if not p.is_absolute():
                p = base_dir / p
            if p.is_file():
                try:
                    data = load_jsonc(p)
                except Exception as exc:
                    if warnings is not None:
                        warnings.append(f"customEventsFrom parse failed: {p}: {exc}")
                    data = {}
                if isinstance(data, dict):
                    for e in data.get("events") or []:
                        if isinstance(e, dict) and str(e.get("id", "")).startswith("custom:"):
                            out.append(e)
            elif warnings is not None:
                warnings.append(f"customEventsFrom file not found: {p}")
    seen: set[str] = set()
    deduped: list[dict[str, Any]] = []
    for e in out:
        eid = str(e.get("id") or "")
        if eid and eid not in seen:
            seen.add(eid)
            deduped.append(e)
    return deduped


def load_event_manual_overrides(
    override: dict[str, Any],
    base_dir: Path,
    warnings: list[str] | None = None,
) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    src = override.get("eventOverridesFrom")
    if not isinstance(src, str) or not src:
        return out
    expanded = _expand_env(src)
    if not expanded:
        return out
    p = Path(expanded)
    if not p.is_absolute():
        p = base_dir / p
    if not p.is_file():
        if warnings is not None:
            warnings.append(f"eventOverridesFrom file not found: {p}")
        return out
    try:
        data = load_jsonc(p)
    except Exception as exc:
        if warnings is not None:
            warnings.append(f"eventOverridesFrom parse failed: {p}: {exc}")
        return out
    if isinstance(data, dict):
        for e in data.get("events") or []:
            if not isinstance(e, dict):
                continue
            eid = str(e.get("id") or "")
            if not eid:
                continue
            fields = {k: e[k] for k in ("label", "displayName", "note") if k in e}
            if fields:
                out[eid] = fields
    return out


def apply_manual_event_overrides(events: list[dict[str, Any]], manual: dict[str, dict[str, Any]]) -> None:
    for ev in events:
        eid = str(ev.get("id") or "")
        fields = manual.get(eid)
        if not fields:
            continue
        for k, v in fields.items():
            ev[k] = v


def build_events(
    repo: LuaTableRepository,
    catalog: dict[str, Any],
    control_id: int,
    override: dict[str, Any] | None = None,
    *,
    base_dir: Path | None = None,
    action_table: dict[str, Any] | None = None,
) -> dict[str, Any]:
    override = override or {}
    subtitle = _profile_subtitle(override)
    ranges = subtitle.get("greetingRanges")
    meta: dict[str, Any] = {}
    builtin, warnings = build_builtin_events(
        repo, catalog, control_id, ranges, profile=override, action_table=action_table, out_meta=meta
    )
    custom = load_custom_events(override, base_dir or Path.cwd(), warnings)
    events = builtin + custom
    apply_manual_event_overrides(
        events, load_event_manual_overrides(override, base_dir or Path.cwd(), warnings)
    )
    doc: dict[str, Any] = {"schema": 1, "events": events, "warnings": warnings}
    if meta.get("synthesizedFamily"):
        doc["synthesizedFamily"] = meta["synthesizedFamily"]
    return doc


def apply_phase_animations(
    events: list[dict[str, Any]],
    action_table: dict[str, Any] | None,
    skeleton_animations: set[str],
    family_id: str,
    suffix: str,
    warnings: list[str],
) -> None:
    """Add ``phaseAnimations`` using the action row's explicit marry animation.

    The game table's ``MarryActionState`` is the authoritative post-marry
    animation name (e.g. Colcher_S3 lists ``touch_marry`` for a ``touch1``
    action).  Only when that name is absent from the skeleton do we fall back
    to the older ``<base><suffix>`` / similar-``_marry``-name heuristic (S8's
    ``chat2_marry``).  When the suffix rule already resolves to the same name
    no override is emitted (keeps calibrated outputs byte-identical).
    """
    if not action_table or not family_id or not suffix:
        return
    suffix_low = suffix.lower()
    for ev in events:
        aid = _as_int(ev.get("actionId"))
        if not aid:
            continue
        row = action_table.get(aid)
        if row is None:
            row = action_table.get(str(aid))
        if not isinstance(row, dict):
            continue
        marry_raw = row.get("MarryActionState") or row.get("marry_animation")
        if not marry_raw:
            continue
        base = ev.get("animation")
        if not isinstance(base, str) or not base:
            continue
        expected = base if base.lower().endswith(suffix_low) else base + suffix
        explicit = str(marry_raw) if isinstance(marry_raw, str) else None
        if explicit and explicit in skeleton_animations:
            if explicit == expected:
                continue
            ev["phaseAnimations"] = {family_id: explicit}
            continue
        if expected in skeleton_animations:
            continue
        cands = sorted(
            {
                n
                for n in skeleton_animations
                if n.lower().endswith(suffix_low)
                and n.lower().startswith(base.lower())
                and n != expected
            },
            key=lambda s: (len(s), s),
        )
        if not cands:
            if explicit:
                warnings.append(
                    f"event {ev.get('id')}: marry animation {explicit!r} from action table "
                    f"is not in the skeleton, and {expected!r} / no {suffix!r} alternative found"
                )
            else:
                warnings.append(
                    f"event {ev.get('id')}: animation {expected!r} missing and no {suffix!r} alternative found"
                )
            continue
        if len(cands) > 1:
            warnings.append(
                f"event {ev.get('id')}: multiple {suffix!r} candidates for {base!r}: {cands}; picked {cands[0]}"
            )
        ev["phaseAnimations"] = {family_id: cands[0]}


def write_events_jsonc(path: Path, events: list[dict[str, Any]]) -> None:
    header = (
        "// ════════════════════════════════════════════════════════════════════\n"
        "//  事件表 —— 由 tools/asset_pipeline 生成（schema 1）\n"
        "//  · 支持 // 与 /* */ 注释、允许行尾多余逗号\n"
        "//  · 编辑后可用 scripts/validateEvents.ts <assetsDir> --strict 自检\n"
        "// ════════════════════════════════════════════════════════════════════\n"
    )
    payload = {"schema": 1, "events": events}
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        header + json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )


def collect_voice_files(events: list[dict[str, Any]]) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []
    for ev in events:
        v = ev.get("voice")
        if isinstance(v, str) and v and v not in seen:
            seen.add(v)
            out.append(v)
        for var in ev.get("variants") or []:
            if isinstance(var, dict):
                v2 = var.get("voice")
                if isinstance(v2, str) and v2 and v2 not in seen:
                    seen.add(v2)
                    out.append(v2)
    return out


def collect_animation_names(events: list[dict[str, Any]]) -> list[str]:
    seen: set[str] = set()
    out: list[str] = []

    def add(v: Any) -> None:
        if isinstance(v, str) and v and v not in seen:
            seen.add(v)
            out.append(v)

    for ev in events:
        add(ev.get("animation"))
        pa = ev.get("phaseAnimations")
        if isinstance(pa, dict):
            for v in pa.values():
                add(v)
        for var in ev.get("variants") or []:
            if isinstance(var, dict):
                add(var.get("animation"))
    return out
