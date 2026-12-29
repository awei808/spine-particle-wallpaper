# Agents

Guidance for AI coding agents (Claude Code, Cursor, WorkBuddy, Copilot, …) working in this repository.

## What this repo is

An **interactive Wallpaper Engine wallpaper framework** built on top of a Spine 3.8
rendering core. It turns a Spine character (typically unpacked from a Unity mobile game)
into a desktop wallpaper with layered scenes, touch action sets, voice lines + subtitle
bubbles, BGM, pointer trails, adaptive framing, and a built-in settings panel.

- Derived from [`spicy-wolf/spine-wallpaper-engine`](https://github.com/spicy-wolf/spine-wallpaper-engine)
  (GPL-3.0). The scene/rendering core (`src/initScene.ts`, `src/animator/`, `src/config.type.ts`)
  is preserved from upstream; the interactive layer is new.
- License: **GPL-3.0** (see `LICENSE.txt`). Spine runtime is under the **Spine Runtimes
  License Agreement** (see `LICENSE.spine.txt`). Attribution lives in `NOTICE.md`.
- `public/assets/*` is local-only (gitignored; only docs and `config.example.json` are
  tracked). The `demo/S9_盛夏游乐场/` sample project is the one deliberate tracked
  exception: its S9 assets ship in-repo (committed 2026-10-24) as showcase + tutorial,
  with the license/disclaimer in `demo/README.md` §五. Do not add other game assets on top.

## Repository layout

```
src/
  index.ts          Assembly + main loop
  initScene.ts      * Scene, camera, aspect-ratio / DPI fitting (SINGLE SOURCE OF TRUTH for framing);
                    `projection: 'orthographic'` (opt-in, default perspective is bit-identical) and the
                    projection bridge `getProjection()` / `getUnitScale()` / `layerCompensation(z)` /
                    `getCameraAnchor()` / `registerLayerAnchor` (ortho constant `s`, `k = |base.z| / |z|`,
                    anchor `p' = cam + (p - cam) * k`; perspective null / 1)
  frameGeometry.ts  Pure design-frame / fit-rect geometry (shared with the settings panel and the Python
                    mirror); `resolveProjection` is the single normalizer (only explicit 'orthographic' enables ortho);
                    `orthoLayerCompensation(z, baseZ, projection)` is the single `k = |base.z| / |z|` source;
                    `anchorCompensatePosition(x, y, camX, camY, k)` is the single anchor-position formula
  audioMaster.ts    * Unified pause/resume control point for BGM + voice
  bgmPlayer.ts      BGM player (registers with audioMaster)
  voicePlayer.ts    Voice-line player (resumes from paused position; registers with audioMaster)
  voiceBubble.ts    Subtitle bubble (follows a character anchor)
  dialogue.ts       Voice scheduling: family registry, action-phase projection, legacy pools
  eventModel.ts     * Event identity (EventKey) + normalizeEventTable (THE single normalizer:
                    legacy greet/chat/touch pools are inferred into per-entry on/kind/when)
                    + variant picking (whole-package random).
                    `on` is a GROUPING label only since 2026-10-21 — it no longer limits
                    which channel can reach an entry (`on: []` still means unreachable)
  eventsFile.ts     * Reads `assets/events.jsonc` (JSONC: //, /* */, trailing commas, BOM).
                    THE ONLY event source since 2026-10-19 — no fallback to config.
                    Comment stripping is offset-preserving so parse errors report the real
                    file's line:column
  eventPool.ts      * Shared `kind` pool eligibility (`enabled !== false` + kind + `on`
                    non-empty). Used by index.ts so pool counts / `hasChat` / weight:0
                    warning match archive.ts and eventScheduler.collectCandidates.
  eventOverrides.ts * Per-user event SWITCHES (localStorage `wb.events.state.v1@<scope>`:
                    `{enabled: {key: boolean}}`). `applyEventState` is the only merge point and
                    must run BEFORE normalize. It NEVER creates/edits/deletes an event
  conditions.ts     * Condition AST: compile / inspect / describe (pure, injectable clock)
  eventScheduler.ts * selectEvent (priority tier + weighted random) + eventLog state
                    (cooldown / quota / mutex group; quota.day|ever persisted in localStorage).
                    The funnel's only per-entry permission test is `enabled` + `on` non-empty
                    + `kind` being one of the user-checked kinds — `on` is NOT a channel gate
  eventValidate.ts  * 16-code validation, 3 dispositions (reject / coerce / report);
                    wiring point is the funnel in index.ts, NOT the consumers
  touch.ts          Hit zones + action gating (mutual exclusion / interrupt rules);
                    takes a `pick(zoneId)` callback — it does NOT select entries itself
  touchZones.ts     * THE hit-zone data layer: normalize / validate / hit-test / overlap
                    arbitration. A zone may be authored either as `design:{x,y,w,h}`
                    (design-canvas pixels, denominator = `config.width × config.height`,
                    top-left origin) or as `u0..v1` **plus `fit`/`aspect`** (fractions of the
                    aligned frame: `fit:'width'` default ⇒  visible w = design w,  visible
                    h = design w / A; `aspect` = the viewport aspect you measured on, default
                    = design aspect). BOTH are turned into design-canvas pixels and projected
                    at assembly, then re-projected on resize via `normalizeZones(raw, fit)`
                    — so zones follow the framing instead of being glued to the screen
                    (that glue was the 2026-10-22 bug: switching 按宽/按高 moved the character
                    but not the zones). `u/v` → design px is `fitRectToDesign`, the inverse is
                    `designRectToFit`, and the 高⇄宽 conversion is `convertFitRect`
                    (a single uniform scale `k = (Wd/Hd)/A` about `(0.5,1)`).
                    **Calling `normalizeZones` without a `fit` drops every `design` zone**
                    with `E_ZONE_GEOM` (and passes `u/v` through raw) — that is exactly how
                    `_regress/77`'s C4 once kept passing while silently testing a single zone;
                    `_regress/102` pins the conversion math. Why it matters: with
                    `fitAspect:'width'` the visible WIDTH is constant but the visible HEIGHT
                    follows the aspect, so a hand measured at v=0.128 (1700×750) sits at
                    v≈0.316 on 1920×1080. **Never convert measured pixels to `u/v`** — write
                    `design` pixels, or write `u/v` AND record the `fit`/`aspect` you measured on.
  touchZoneOverlay.ts  Visual overlay for hit zones
  pointerTrail.ts   Cursor trail (deliberately separate from scene particles)
  settingsPanel.ts  Built-in settings panel (6 tabs — the last one, "壁纸独立设置", is
                    config-gated: only built when config.wallpaperSettings declares items)
                    + the separate debug panel (with trigger chips for every animation /
                    dialogue entry). Both are opened from the TOP-RIGHT ENTRY COLUMN this
                    module also owns: a collapse/expand toggle plus five round buttons in
                    the SAME ORDER as the WE property list — settings (gear), mute,
                    debug (bug), disclaimer (shield), archive (book). Each button is an
                    inline SVG (CEF has no reliable icon font) and highlights while its
                    panel is open; the mute one only swaps volume, it does NOT write config.
                    The WHOLE column has exactly ONE visibility switch, the WE property
                    `showCornerButtons` ("显示右上角按钮", the first item in the property
                    panel). There is deliberately no per-button `showSettings` any more —
                    it was removed on 2026-10-17 as a redundant second switch over the same
                    column; stale keys are silently ignored.
  storageScope.ts   * Per-project localStorage scope (2026-12-29): every persistent key
                    (`wb.swe.settings.v1`, `wb.events.state.v1`, `wb.swe.eventlog.v1`) is
                    suffixed with `@<slug>-<hash>` derived from `location.pathname` so WE
                    web wallpapers no longer share one store; legacy global keys are
                    migrated once via per-key claim/tombstone keys
                    (`wb.swe.storage.legacyClaim.v1.<baseKey>`); no `location` ⇒ legacy keys
  settingsStore.ts  Settings read/write + overrides (scoped via storageScope)
  uiScale.ts        Panel scaling
  archive.ts        Archive panel
  disclaimer.ts     Disclaimer dialog
  wePauseSignal.ts  * Single installation point for WE `setPaused`; `armPauseSignal()`
                    (called at index.ts module top-level) installs/records it before
                    `createAudioMaster()` so an early `setPaused(true)` is not lost.
                    `subscribePause()` replays the current paused state on subscribe.
  idleSequence.ts   Ambient action sequence
  probe.ts / probeHud.ts  Debug probe + HUD (__WB_DIALOGUE__ / __WB_FX__ snapshot APIs)
  animator/         texture / spine / video layer animators; ParticleAnimator.ts is a thin
                    compatibility re-export of packages/spine-particle-runtime/src/ParticleAnimator.ts
  config.type.ts    Config TypeScript types (particle types are owned by the particle submodule
                    and re-exported here)
packages/
  threejs-spine-3.8-runtime-es6/   Git SUBMODULE — required for build
  spine-particle-runtime/          Git SUBMODULE — standalone Unity particle runtime + Python
                                   typetree decoder (public awei808/spine-particle-runtime);
                                   imported by src/animator/ParticleAnimator.ts, src/subEmitterConfig.ts,
                                   tools/asset_pipeline Python wrappers and src/initScene.ts bridge
public/assets/     Assets + config.json (gitignored except README*.md + config.example.json)
dist/              Build output (gitignored)
demo/              Tracked S9 sample WE project (assets + config.json + events.jsonc +
                    bundle.js + project.json) — showcase + "start from zero" tutorial
pages/             GitHub Pages showcase shell (index.html + README; assembled from demo
                    by scripts/deployPages.ts)
scripts/           Offline CLIs (voiceManifest.ts, validateEvents.ts, migrateEvents.ts,
                    deployWe.ts — copies dist/ into a Wallpaper Engine project dir; it does
                    NOT write project.json when one already exists, and `--audio-check`
                    repoints that project's `file` to audio-check.html so the self-test runs
                    inside WE's own CEF instead of a normal browser; packEngine.ts =
                    `npm run pack`; deployPages.ts = `npm run deploy:pages`)
_regress/          Regression scripts (run with ts-node); 83~90 = custom-event system
docs/              Project documentation (Chinese): README.md = index, TODO.md = only
                    backlog, design/ = current design truth, reports/ = closed
                    investigations, research/ = evaluations, archive/ = closed docs
public/audio-check.html  Audio-format self-test page (canPlayType + real decode +
                    a MediaRecorder-generated AAC/MP4 round-trip) — used to answer
                    "can WE's CEF decode m4a" without needing an m4a sample
```

## Documentation

- `docs/README.md` — the docs index (what is current truth, what is history, how to add/move docs).
- `docs/TODO.md` — the only open TODO list.
- References in code comments / cross-folder docs must use repo-root-relative paths
  (`docs/design/<PLAN_file>.md`, `docs/TODO.md`); do not point to the old `docx/` path.

## Setup & build — read this before running anything

> **Deploying to Wallpaper Engine?** The former authoritative procedure for the three
> shipped skins — the external project's deployment doc (`02_部署与发布.md`, not in this repo) → 「三个壁纸工程的标准部署」
> (source→target paths, the `21_` full-sync commands, festival voice file locations, the
> "new year has no voice line" rule; **not part of this repository**) — was **lost in the
> 2026-12 cleanup** of the external source-asset working copy, together with the unpacked
> resources, generator/verification scripts and source project trees.
> What is left locally:
>
> - deployed WE projects under `<WE>/projects/myprojects/`: `星见亚砂-盛夏游乐场9.21`
>   (S9, bundle matches current `dist/`) and `蝶语吟花S6` (bundle matches current `dist/`;
>   D1/D2 workarounds withdrawn); `星语心恋S8` (still on the 2026-10-23 engine bundle);
> - `scripts/deployWe.ts` — copies `dist/` into a WE project dir; does NOT write
>   `project.json` when one exists; `--audio-check` repoints `file` to `audio-check.html`;
> - `npm run pack` (`scripts/packEngine.ts`) — builds a standalone engine package;
> - `demo/S9_盛夏游乐场/` — self-contained S9 sample.
>
> Reconstruct any other deploy procedure from the deployed projects; do not cite the
> deleted doc or the `21_` scripts as if they still exist.

```bash
git clone --recurse-submodules https://github.com/awei808/spine-particle-wallpaper.git
cd spine-particle-wallpaper
npm ci
npm start          # webpack dev server (opens browser)
npm run build      # emits dist/bundle.js
```

**CRITICAL:** `packages/threejs-spine-3.8-runtime-es6` and `packages/spine-particle-runtime` are
**git submodules**. A plain `git clone` without `--recurse-submodules` (or
`git submodule update --init --recursive` afterwards) leaves them empty and the build
**fails**. Always verify both submodules are present before building.

Notes:

- `dist/` and `public/assets/*` are gitignored by design. `dist/bundle.js` is a build artifact.
- `npm run format` runs Prettier over the tree; `ts-loader` + webpack handle TS compilation.
- **Local dev assets must be a REAL project's `config.json` + `assets/`** (this working copy carries a
  full 22-layer scene with its own `config.json`, voice/BGM and an `index.html`). Do **not** develop or
  review framing against a hand-made one-background sample config: with `fitAspect: 'height'` a single
  background layer runs out of artwork around aspect 1.65 ~ 1.68, so an ordinary maximised browser
  window (~2.0) then reports black bars that are _technically correct_ while looking like a regression.
  Backgrounds differ per scene, so the numbers do not transfer between configs — always measure on the
  assets you actually ship.

## Config-driven changes (NO rebuild needed)

Voice lines, trigger conditions, and several runtime switches are driven entirely by the
`subtitle` block of `public/assets/config.json`. Editing it does **not** require a rebuild —
copy `config.example.json` to `config.json`, edit, reload.

Top-level `projection` (`'perspective'` default | `'orthographic'`) selects the camera model:
orthographic uses the game's constant `s` and anchor-compensates every 2D layer to the base plane
(position `p' = cam + (p - cam) * k` about the shared `camX / camY`, size × `k = |base.z| / |z|`,
z unchanged; config world coordinates need no edit); `fov` is only the calibration source for
existing world coordinates. Top-level `spine`
(`trackModel`: `'overlay'` default | `'single'` | `'replace'`; `mixIn` / `mixOut` in seconds,
priority config > skeleton `defaultMix` > legacy `0.25`) selects the Spine track model and fade
durations; in `overlay` mode an explicit `mixIn` / skeleton `defaultMix` drives a
`TrackEntry.alpha` 0→1 ramp on `state.update(delta)`, while omitting it keeps the old behavior.
Both are config-only (edit + reload; no panel switch), and omitting them keeps old behavior
bit-for-bit. Pipeline-generated projects (`tools/asset_pipeline`) write
`"projection": "orthographic"` by default (since 2026-12-27) unless a profile / template sets
`config.projection` explicitly (e.g. `"perspective"` to opt back out); hand-authored configs still
default to perspective. They also default to `spine.trackModel: "replace"` and
`subtitle.touchFeedbackMode: "game"` (template + `build_config_document` `setdefault`; explicit
profile / template values win; old cached `scene.json` reprojects with the same defaults, and its
`mixIn` / `mixOut` stay absent until `unpack --force` refreshes `spineMix`). Fields/rules:
`docs/design/PLAN_基础设定与游戏对齐_2026-12-27.md`.

**Per-project storage (2026-12-29):** WE web wallpapers share one origin, so `localStorage`
is NOT per-wallpaper. `src/storageScope.ts` derives a stable scope from `location.pathname`
(directory basename + FNV-1a hash, e.g. `Akaset_S4-3f2a9c1d8b4e6a70`) and suffixes every
persistent key (`wb.swe.settings.v1@<scope>`, `wb.events.state.v1@<scope>`,
`wb.swe.eventlog.v1@<scope>`). Legacy unsuffixed keys are migrated once per base key using a
per-key claim/tombstone (`wb.swe.storage.legacyClaim.v1.<baseKey>`) so two projects cannot
both copy the same shared value; "restore defaults" only clears the current project's scoped
keys (event log history is separate). No `window.location` (Node regressions) ⇒ legacy keys.

**Since 2026-10-19 `assets/events.jsonc` is the only truth** (see
`docs/design/PLAN_事件配置文件_2026-10-19.md`). Events — built-in and custom alike — live in that one
JSONC file, so authors get comments, diffs and offline validation; `config.json` keeps only
environment parameters (subtitle styling, hit zones, volumes…). `subtitle.dialogues` is a
**legacy field**: the engine ignores it (and `src/eventsFile.ts` has no fallback), the
migration tool removes it.

**The settings panel no longer authors events.** Its tab is 「事件开关」 and only toggles each
entry on/off (per-machine, `localStorage`). Adding / removing / editing an event = editing the
file. Never add authoring UI back into the panel: WE's CEF has no reliable IME focus, and a
half-capable editor is exactly what produced the "state the engine cannot see" bugs.

```jsonc
// assets/events.jsonc
{ "schema": 1,
  "events": [
    { "id": "game:64001", "actionId": 64001, "animation": "greet",
      "on": ["resume"], "kind": "greet",
      "when": { "time": { "start": 5, "end": 12 } },   // 05:00–12:00 (start>end ⇒ crosses midnight)
      "text": "…", "voice": "CV/…/x.ogg", "textTime": 6 },
    { "id": "game:64004", "actionId": 64004, "animation": "chat",
      "on": ["standby"], "kind": "chat", "text": "…" },
    { "id": "game:64005", "actionId": 64005, "animation": "touch1",
      "on": ["touch"], "kind": "touch", "text": "…" },
    { "id": "custom:valentine", "displayName": "情人节问候", "animation": "greet",
      "on": ["resume"], "kind": "greet", "phase": "festival",
      "when": { "calendar": { "month": 2, "day": 14 } },
      "pick": { "priority": 50, "quota": { "max": 1, "per": "day" } },
      "variants": [ { "text": "…", "voice": "…" } ] },  // whole-package random
    { "id": "custom:spring-festival", "displayName": "春节问候", "animation": "greet",
      "on": ["resume"], "kind": "greet", "phase": "festival",
      "when": { "dates": ["2026-02-17", "2027-02-06"] } }  // lunar: list the dates
  ] }
```

…and `config.json` keeps the **environment / user-switch** half (never per-event data):

```jsonc
"subtitle": {
  "touchFeedbackMode": "immediate", // legacy | immediate | queue | none | game (game: only trackModel replace)
  "standbyKinds": ["chat"],         // what may fire after a long idle: chat | greet | touch
  "touchKinds": ["touch"],          // what a hit-zone click may fire: chat | greet | touch
  "resumeKinds": ["greet"],         // what the four auto signals may fire (startup/visible/focus/resume)
  "eventFamilies": [                 // which families exist; add only what the project really uses
    { "id": "normal", "label": "普通事件", "fallback": true, "default": true },
    { "id": "festival", "label": "节日事件", "default": true },
    { "id": "custom", "label": "自定义事件", "default": true, "keyPrefix": "custom:" }
  ]
}
```

Field semantics live in `config.type.ts` (`DialogueEntry`) and
`docs/design/PLAN_自定义事件系统_2026-10-18.md`; the file format itself is documented **inside**
`public/assets/events.jsonc` (header comment block — keep it there, it is the only doc an
author ever opens).

Tools:
- `scripts/migrateEvents.ts <assetsDir> --to-file [--write]` — move `subtitle.dialogues` into
  `events.jsonc` (with the header) and drop it from config; refuses to overwrite with an empty
  table, so it is safe to re-run.
- `scripts/validateEvents.ts <assetsDir>` — offline check (reads `events.jsonc` first).
- `_regress/91` — parser/JSONC; `_regress/89` — switch state. Both are `ts-node`, no DOM.

The three `*Kinds` fields are **structurally identical multi-selects**, one per trigger channel,
with **deliberately different defaults** so that upgrading changes nothing:

| Field          | Channel     | Trigger                                                     | Default     |
| -------------- | ----------- | ----------------------------------------------------------- | ----------- |
| `resumeKinds`  | `'resume'`  | startup delay / page visible / focus gain / WE pause-resume | `["greet"]` |
| `touchKinds`   | `'touch'`   | any hit-zone click (user action)                            | `["touch"]` |
| `standbyKinds` | `'standby'` | idle longer than `standbyIdleMs`                            | `["chat"]`  |

`*Kinds` is **required reading** for event scheduling. Each kind draws from **its own pool**
(entries whose `kind` matches), and a candidate must also list that channel in `on` — the
only funnel is `index.ts`'s `resolveEvent` → `eventScheduler.resolveEventFrom`
(permission → condition → quota/cooldown → priority tier + weighted random). When more than one
kind is enabled the pools are **merged into one pool** and picked uniformly
(`dialogue.mergeKindPools`), so classes are weighted by entry count. An empty array disables that
entry point.

The old boolean `greetInTouchPool` was **removed**; "clicks may also trigger greetings" is now
`touchKinds: ["touch", "greet"]` **plus** those entries listing `on: ["touch"]`. The legacy
booleans `standbyGreetEnabled` / `standbyTouchEnabled` are still read but only affect the
`standby` channel.

`subtitle.touchFeedbackMode: "game"` (2026-12-27) is the game's `SoulSpineCell` state machine:
touch while a touch/greet action plays is skipped, touch while a standby action plays immediately
replaces it, it never queues, and automatic sources are unchanged. It is only supported with
`spine.trackModel: "replace"`; `overlay` / `single` warn once and fall back to `legacy`.
Pipeline-generated projects default to `spine.trackModel: "replace"` + `touchFeedbackMode: "game"`
(engine config defaults remain `overlay` + `legacy`, bit-identical); `_regress/148` pins it.

Custom events created from the panel live **outside** config.json (the legacy overlay key is
`wb.swe.events.v1`, `{added, disabled}`; current builds scope all persistent keys per project via
`storageScope.ts` — see the storage note below) merged by `eventOverrides.ts` before
normalization. `disabled` is applied last on purpose (a custom event you switched off must stay
off). The panel page is **zero-keyboard** — animation/particle/condition are point-and-click and
`text`/`voice` are inherited from an existing entry; adding free-text input is v2 (PLAN §7).

**`pick.weight: 0` means "manual only" and it must NOT occupy a priority tier.** `selectEvent`
therefore filters `weight:0` out **before** computing the top tier. Doing it the other way round
("pick the top tier, then drop zero-weight entries") lets one `{priority: 80, weight: 0}` entry
kill the whole channel: the tier contains only that entry, becomes empty after filtering, and the
funnel returns `null` — with **no log at all** (click is detected, pools look full,
`firedCount`/`skippedCount` stay 0). That shipped once (2026-10-18, the `custom:hold-hand`
sample); `_regress/86` A6b/A6c pin it, and `index.ts` warns at startup when an entire channel is
manual-only.

**Event families are a config-declared registry** (`subtitle.eventFamilies`, since 2026-10-15),
and since 2026-10-17 they carry **two orthogonal jobs** — do not merge them again:

| Job                                | Field                                                             | Scope                                                                    |
| ---------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Which **families** may fire at all | `subtitle.phases` (panel「事件族」)                               | **global** — every channel; `[]` ⇒ every pool empty, nothing can trigger |
| Which **animation set** plays      | `subtitle.actionPhase` (panel「spine 动作族显示」, single-select) | **global**: idle / greet / standby / touch / idle-sequence               |

The two gates are **AND**. `phases` used to be `touchPhases` and used to apply to the touch
channel only (2026-10-17: renamed + widened); the old key is still read **only when `phases` is
absent**, so old configs and localStorage overrides keep working. One pool set serves all
channels (`KIND_POOLS`) — do **not** reintroduce a touch-only pool set, and note that
`pickGreetingEntry` (the single-`greet` path) must be fed `phasedDialogues`, otherwise it
bypasses the gate.

An entry's family = explicit `DialogueEntry.phase` → per-family **`keyPrefix`** on the event key
(`"custom:"` ⇒ every `custom:*` entry lands in that family without writing `phase`; added
2026-10-21) → per-family `matchSuffix` on the animation name → the `fallback` family. The prefix
sits **before** the suffix on purpose: the event key is a provenance statement, the animation
suffix is only a heuristic. A family **with** `matchSuffix` is an _action family_: it is the only
source of the single-select's options (`FamilyRegistry.actionIds`), and that suffix is the rename
rule (`greet` → `greet_marry`). Entries that need a non-suffix name (S8's `chat` →
`chat2_marry`) declare `DialogueEntry.phaseAnimations[<familyId>] = "<name>"`. Because a family
can be resolved without any `phase` field, `validateEvents` takes an optional
`familyOf` callback — judging `W_FAMILY_NOT_ENABLED` by `e.phase` alone silently misses
prefix-resolved entries.

Lunar festivals cannot be expressed as `calendar.month/day` (Spring Festival drifts across
Jan 21 – Feb 20). Use the `when.dates` leaf: `{"dates": ["2026-02-17", "2027-02-06"]}` —
`"MM-DD"` = every year, `"YYYY-MM-DD"` = that year only. The engine ships **no** lunar
conversion table; authors append the next year's date. A malformed `dates` leaf evaluates
**false** (unlike `time`, which fails open) so a typo cannot mean "festival every day".

`actionPhase` defaults to **the first action family** (`""` = explicit "no rename"), and entries
belonging to _another_ action family are excluded from every pool (`isEntryVisibleInPhase`)
⇒ oath wallpapers get 6 touch entries pre-oath (`TouchFeedback`) and 9 post-oath (+`MarryAction`),
matching the game. The per-line rename, the table projection and the visibility test live in
`dialogue.ts` (`resolveEntryAnimation` / `projectDialoguesToActionPhase` /
`isEntryVisibleInPhase`); `archive.ts`, the debug chips and `__WB_DIALOGUE__.trigger` **must**
reuse that projection — a second copy of the rename logic is how "the archive says `greet_marry`
but it plays `greet`" happens.

**`preMarry` no longer exists** (2026-10-17): pre-oath and normal share one candidate pool in the
game, so those entries are plain `normal`. Never reintroduce hardcoded family names — see
`dialogue.ts` (`buildFamilyRegistry` / `resolveDialoguePhase`) and `config.type.ts`
(`EventFamily`, `SubtitleConfig.actionPhase`). **Undeclared ⇒ one built-in family `normal`**
(no action family ⇒ neither panel row is built, nothing is renamed); **`[]` ⇒ no event families
at all**. Two traps: `AnimationState.addAnimation` **throws** on an unknown name, so renames must
be validated against the skeleton (`resolveIdleAnimation` + `touch.ts`'s guard), and `isIdle()`
keys off `idleNames`, so a renamed idle must be passed to `createTouchController` too.

The **archive panel** (`src/archive.ts`) renders the _effective_ config as a table:
event / trigger condition / animation / **particle FX** / line / voice. Two hard rules:

- **Never re-derive anything locally.** Pools come from `dialogue.*` (`resolveTriggerKinds` /
  `buildPool` / `mergeKindPools`), and the FX column comes from `index.ts`'s
  `actionEffectNames` (the flattened form of `actionEffectIndex`, rebuilt in the same place).
  A second copy of either judgement is exactly how the panel starts silently lying about
  behaviour. ⚠️ The touch channel has **two** pool sets (`pools` = fallback family only,
  used by standby/resume; `touchPools` = filtered by `touchPhases`) — quoting the wrong one
  in the notes is a real bug that shipped once (it said "池 3 条" next to 6 table rows).
- **Trigger conditions stay terse and family-free** (2026-10-17). Event-family text is
  deliberately absent from the condition column — a line's family is shown by the `#id`
  badge suffix in the _line_ column instead. The note list under the table is kept to
  ~5 short lines: WE does not forward the wheel, so anything longer just pushes the card
  into overflow.
- **Three paging views** (2026-10-21): 全部 / 按事件族 / 按通道分组, each of the latter two
  with a second row of sub-tabs. Paging **filters rows only** — it never re-derives or
  rewrites a cell; the sole inputs are `Row.grp` (resume / standby / touch / sequence /
  custom / bgm) and `Row.fam` (from `dialogue.resolveDialoguePhase`, the same call that
  builds the badge suffix). `rowCount()` reports the **current view's** row count.

Other config knobs (meshes, layers, `minAspect` / `maxAspect`, `dpr: "auto"`, panel
`fitAspect`) are described in `public/assets/README.md`.

## Architecture invariants (respect these — breaking them causes silent regressions)

1. **Audio master is the ONLY pause control point.** `src/audioMaster.ts` owns pause/resume
   for both BGM and voice. Do NOT add new `subscribePause` / visibility listeners in
   `bgmPlayer.ts` or `voicePlayer.ts` — register with the master instead. Voice must resume
   from where it was paused.
2. **`wePauseSignal.ts` is the ONLY place that assigns WE `setPaused`.** It uses a single
   assignment + reference counting so multiple subscribers can't clobber each other. Add new
   pause subscribers via `subscribePause()`, never by reassigning the handler. The wallpaper
   must create an empty `window.wallpaperPropertyListener` object itself before anything
   subscribes. `armPauseSignal()` runs at `index.ts` module top-level so an early
   `setPaused(true)` is recorded before `createAudioMaster()` exists; `subscribePause`
   replays the current state on subscribe. `audioMaster` also reads `document.hidden`.
3. **`initScene.ts` is the single source of truth for framing/aspect fitting.** Visible width
   at design aspect is locked to the bottom-most (`z` smallest) texture layer; `fov` does NOT
   change it. To reframe, **move the mesh's `y`, not the FOV** — changing FOV shifts every
   layer's z-plane compensation at once.
   **There is NO aspect gate any more (2026-10-10).** `minAspect` / `maxAspect` are deprecated and
   ignored; the canvas is **always the full viewport** (no clamping, no letterbox). Instead the fit
   computes, per frame, the visible rect and every `texture`/`video` layer's coverage **projected to
   screen NDC** (each layer divided by _its own_ `|z|·tan(fov/2)·aspect` in x and `|z|·tan(fov/2)` in
   y — perspective means a deep layer covers less screen than a near one of the same world size), then
   subtracts per side. Any side short by more than `LEAK_EPS` (0.5 px) raises the red `__fitErr` bar,
   which names the leaking sides in pixels. Never reintroduce an aspect-ratio proxy for this: a
   mismatch between the proxy and reality is _silent_ black at the edges.
4. **Config and bundle must be updated in pairs.** A `config.json` change that affects framing
   (e.g. `fitAspect`, `fov`, `cameraX`, `dpr`) only takes effect with a matching bundle reload.
5. **Frame-driven fades freeze on WE pause.** WE web wallpaper stops `requestAnimationFrame`
   on pause, but `Date.now()` keeps advancing. Any opacity/audio fade that is frame-driven
   will freeze mid-transition when paused — drive audio fades with `setTimeout` instead.
6. **Projection is opt-in in config.json and has one constant.** `projection` absent / `'perspective'` stays
   bit-identical (pipeline-generated configs write `"orthographic"` by default since 2026-12-27;
   hand-authored configs omitting it stay perspective); `frameGeometry.resolveProjection` is the only mode normalizer. In orthographic
   mode the single world-units-per-design-pixel constant `s` comes ONLY from `initScene`'s
   `getUnitScale()` projection bridge (`projectionBridgeOf` / `FitViewMetrics.unitScale`); every
   2D layer is **anchor-compensated** to the base plane through `orthoLayerCompensation`
   (`initScene.layerCompensation(z)`, size × `k = |base.z| / |z|`) and `anchorCompensatePosition`
   (`p' = cam + (p - cam) * k`, z unchanged). The orthographic camera shares `camX / camY / halfH`
   with perspective; any new code that moves a layer must register `registerLayerAnchor` /
   `syncLayerAnchors` (or apply the equivalent delta) so resize does not lose the anchor; animators
   must not derive `k` themselves. The particle runtime must not rely on `cam.fov` in orthographic
   mode or recompute a z-dependent `s(z)` (use `visibleRectAtZ` / the ortho camera frustum), and
   every `prefab unit → world unit` conversion must go through `resolveParticleUnitScale` (never
   `meshConfig.unitScale` directly).
7. **Game world-unit baseline is the UI form path (37.5), not the scene path.** `gameFraming.unit_scale`
   derives `design_px_per_world_unit = reference_resolution.y / (2 × ui_camera.orthographic_size)
   = 750 / (2 × 10) = 37.5` (`world_units_per_prefab_unit = 0.0266667`) from `base.apk`
   `assets/bin/Data/data.unity3d` `level0/UICamera` + `mainui.prefab` CanvasScaler; Local particle
   `localScale = own × 37.5` (the old own>5 UI-px branch is gone, warning only) and
   `gravityUnitScale = 37.5` (never multiplied by own/parent scale). The MainCity `Main Camera`
   (ortho 37.5) + `Weather` path is scene-world metadata only (`scene_world_* = 0.1 / 10`); legacy
   30 is disproved and kept only for old `scene.json` files. Missing APK falls back to
   `builtin_fallback` 37.5 (`UI_CAMERA_ORTHOGRAPHIC_SIZE_FALLBACK = 10.0`) with a warning.

## Wallpaper Engine web-wallpaper constraints (easy to forget)

- **No keyboard input, no wheel forwarding** from WE to the page.
- **Native form controls crash on the first frame** in WE's CEF — the settings panel is
  self-drawn (canvas/DOM), not `<input>`/`<select>` where avoidable.
- **Large `backdrop-filter` areas cause high crash rates** — keep blur to small surfaces only.
- Resolution is determined solely by the CEF viewport × `config.dpr`; it is NOT tied to any
  fixed canvas size in code.

## Code conventions

- TypeScript throughout; `tsconfig.json` has `"strict": true` and includes `src/`,
  `scripts/` and `_regress/` — verify with `npm run typecheck`.
- Run `npm run format` (Prettier) before committing.
- Do **not** hardcode absolute local paths in scripts — accept `argv[N]`, `env.WK_*`, or
  relative defaults so the tooling is portable.

## Regression

`_regress/*_回归_*.ts` are offline ts-node scripts; run **`npm test`** (= `npm run build`
then `scripts/runRegress.ts`, 78 scripts, exit-code gated) or one file with
`npx ts-node --transpile-only _regress/<name>.ts`. CI lives in `.github/workflows/ci.yml`
(submodule build → `npm run typecheck` → `npm test`). The runner falls back from
`public/assets` (local-only) to tracked `demo/S9_盛夏游乐场/assets` for CI. Probe-based
browser runs (`__WB_DIALOGUE__`, `__WB_FX__` in `src/probe.ts`) remain separate manual
tools.

## Licensing red lines (do not violate)

- Never commit game assets, audio, or text into `public/assets/` (it is gitignored anyway).
- Preserve `NOTICE.md` and the GPL-3.0 + Spine runtime license headers.
- When adding a new Spine/physics/audio dependency, confirm its license is compatible with
  GPL-3.0 distribution.

## Commit & push conventions

- Keep commits focused; follow the existing conventional-commit style already in the history.
- Preserve upstream attribution in `NOTICE.md` when modifying derived core files.
- `main` is the default branch; push to `origin` (`awei808/spine-particle-wallpaper`).
