"""Build ``events.jsonc`` from Lua action/CV/Sound tables + profile overrides."""

from __future__ import annotations

import json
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


def _resolve_action_audio(
    repo: LuaTableRepository,
    resolver: I18NResolver,
    cv_id: int | None,
    warnings: list[str],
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
            out["voice"] = str(snd["FileName"])
        else:
            warnings.append(f"Sound {sound_id} missing FileName")
    return out


def build_builtin_events(
    repo: LuaTableRepository,
    catalog: dict[str, Any],
    control_id: int,
    greeting_ranges: dict[str, Any] | None = None,
) -> tuple[list[dict[str, Any]], list[str]]:
    warnings: list[str] = []
    ctrl = (catalog.get("controllers") or {}).get(str(control_id))
    if not isinstance(ctrl, dict):
        raise PipelineError(f"controlId {control_id} not present in catalog")
    fields = ctrl.get("fields") or {}
    actions = catalog.get("actions") or {}
    resolver = I18NResolver(repo)
    ranges = greeting_ranges or DEFAULT_GREETING_RANGES
    events: list[dict[str, Any]] = []
    seen: set[int] = set()

    def emit(aid: int, kind: str, channel: str, when_key: str | None) -> None:
        if aid in seen:
            return
        seen.add(aid)
        act = actions.get(str(aid)) or {}
        anim = act.get("animation")
        cv_fields = _resolve_action_audio(repo, resolver, _as_int(act.get("cv_id")), warnings)
        label = act.get("action_name")
        if not label:
            raw_name = act.get("action_name_i18n_id")
            label = resolver.resolve(raw_name) if raw_name is not None else None
        ev: dict[str, Any] = {
            "id": f"game:{aid}",
            "actionId": aid,
        }
        if label:
            ev["label"] = str(label)
        ev["on"] = [channel]
        ev["kind"] = kind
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

    for field, kind, channel, when_key in ACTION_SLOTS:
        if field in fields:
            aid = _as_int(fields.get(field))
            if aid:
                emit(aid, kind, channel, when_key)
    touch = fields.get("TouchFeedback")
    if isinstance(touch, list):
        for item in touch:
            aid = _as_int(item)
            if aid:
                emit(aid, "touch", "touch", None)
    return events, warnings


def load_custom_events(override: dict[str, Any], base_dir: Path) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    inline = override.get("customEvents")
    if isinstance(inline, list):
        out.extend(e for e in inline if isinstance(e, dict))
    src = override.get("customEventsFrom")
    if isinstance(src, str) and src:
        p = Path(src)
        if not p.is_absolute():
            p = base_dir / p
        if p.is_file():
            data = load_jsonc(p)
            if isinstance(data, dict):
                for e in data.get("events") or []:
                    if isinstance(e, dict) and str(e.get("id", "")).startswith("custom:"):
                        out.append(e)
    # de-dupe by id preserving first
    seen: set[str] = set()
    deduped: list[dict[str, Any]] = []
    for e in out:
        eid = str(e.get("id") or "")
        if eid and eid not in seen:
            seen.add(eid)
            deduped.append(e)
    return deduped


def build_events(
    repo: LuaTableRepository,
    catalog: dict[str, Any],
    control_id: int,
    override: dict[str, Any] | None = None,
    *,
    base_dir: Path | None = None,
) -> dict[str, Any]:
    override = override or {}
    ranges = (override.get("subtitle") or {}).get("greetingRanges")
    builtin, warnings = build_builtin_events(repo, catalog, control_id, ranges)
    custom = load_custom_events(override, base_dir or Path.cwd())
    return {"schema": 1, "events": builtin + custom, "warnings": warnings}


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
        for key in ("voice",):
            v = ev.get(key)
            if isinstance(v, str) and v and v not in seen:
                seen.add(v)
                out.append(v)
        for var in ev.get("variants") or []:
            if isinstance(var, dict):
                v = var.get("voice")
                if isinstance(v, str) and v and v not in seen:
                    seen.add(v)
                    out.append(v)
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
