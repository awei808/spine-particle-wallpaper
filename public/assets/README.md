## Add spine files into this folder

For example, let's assume your animation project is called `Big_head`. Then, Spine should export at least three files

- Big_head.altas
- Big_head.png
- Big_head.skel

or

- Big_head.altas
- Big_head.png
- Big_head.json

Put all these three files here, in the same level as this README file, no extra folders

## Create a config.json file in this folder

### Template

```
{
  "width": <number>, // the width of the canvas
  "height": <number>, // the height of the canvas
  "meshes": [ // this is an array. you may have more than one animations, e.g. one is for background, another one is for your charactor
    {
      "type": "spine", // use "spine" for spine animation
      "skeletonFileName": <string>, // your skeleton file name in binary, the extension name should be ".skel"
      "jsonFileName": <string>, // your skeleton file name in json, the extension name should be ".json"
      "atlasFileName": <string>, // your atlas file name, the extension name should be ".atlas"
      "animationName": <string>, // the animation name you want to play
      "scale": <number>, // the size of your animation, usually should be 1
      "position": { // the position of your animation in canvas
        "x": <number>,
        "y": <number>,
        "z": <a negative number> // Note: the camera is on (0,0,0), so z should be a nagative value
      },
      "cursorFollow": { // if there is a cursor follow feature in this animation, otherwise you can remove this section
        "animationName": <string>, // the animation name that plays cursor follow animation
        "boneName": <string>, // when cursor is moving, a bone should follow the cursor position. put the bone name here.
        "maxFollowDistance": <number> // sometimes we don't to limit the movement distance (or range) of the bone, put the number here.
      },
      "cursorPress": { // if there is a cursor press feature in this animation, otherwise you can remove this section
        "animationName": <string>, // the animation name that plays cursor press animation
        "boneName": <string>, // when cursor is pressed and moving, a bone should follow the cursor position. put the bone name here.
        "maxFollowDistance": <number> // sometimes we don't to limit the movement distance (or range) of the bone, put the number here.
      }
    }
  ]
}
```

Note:

- you only need to provide either `skeletonFileName` or `jsonFileName`. If `skeletonFileName` is given, then `jsonFileName` can be empty, and vice versa.

#### Example:

Let's assume your animation project is called `Big_head`, and this animation also contains `Road_background` project as a background animation.
The user can also use cursor to control the direction of `Big_head`, and the bone name is `Move_Head`

In this case, your config maybe like:

```
{
  "width": 2048,
  "height": 2048,
  "meshes": [
    {
      "type": "spine",
      "skeletonFileName": "Road_background.skel",
      "atlasFileName": "Road_background.atlas",
      "animationName": "Idle_Default",
      "scale": 1,
      "position": {
        "x": 0,
        "y": 0,
        "z": -1200
      }
    },
    {
      "type": "spine",
      "skeletonFileName": "Big_head.skel",
      "atlasFileName": "Big_head.atlas",
      "animationName": "Idle_Default",
      "scale": 1,
      "position": {
        "x": 0,
        "y": 0,
        "z": -1000
      },
      "cursorFollow": {
        "animationName": "Animation_123",
        "boneName": "Move_Head",
        "maxFollowDistance": 100
      }
    },
  ]
}

```

## Animated Texture Type

The `meshes` array can also contain other type of animations or static images

### Template

```
{
  "type": "texture", // for static image or animated texture, use "texture"
  "scale": <number>, // the size of your texture, usually should be 1
  "position": { // the position of your animation in canvas
    "x": <number>,
    "y": <number>,
    "z": <a negative number> // Note: the camera is on (0,0,0), so z should be a nagative value
  },
  "width": <number>, // texture display width
  "height": <number>, // texture display height
  "textureFileName": <string>, // texture file name
  "tilesHorizontal": <number>, // number of tiles horizontally
  "tilesVertical": <number>, // number of tiles vertically
  "numTiles": <number>, // total number of tiles
  "tileDisplayDuration": <number> // how long should each tile be displayed
}
```

Note: If want to display a static image, then set `tileDisplayDuration` to 0.

## Video Type

The `meshes` array can also play videos

### Template

```
{
  "type": "video", // for video type, use "video"
  "scale": <number>, // the size of your video, usually should be 1
  "position": { // the position of your video in canvas
    "x": <number>,
    "y": <number>,
    "z": <a negative number> // Note: the camera is on (0,0,0), so z should be a nagative value
  },
  "width": <number>, // video display width
  "height": <number>, // video display height
  "videoFileName": <string>, // video file name
}
```

## Projection

`projection` (top level of `config.json`) selects the scene camera model:

- `"perspective"` (default): the existing `PerspectiveCamera` + `fov` + per-layer `s(z)` framing.
  Omitting the key or writing `"perspective"` is bit-identical to older configs.
- `"orthographic"`: `OrthographicCamera` matching the game's `MainCity` `Main Camera`. Every depth
  layer shares one constant `s = 2·|base.z|·tan(fov/2)/designHeight` (world units per design pixel).
  Existing config world coordinates need no changes: the engine anchor-compensates each 2D layer to
  the base plane at runtime (`p' = cam + (p − cam) · k` about the camera axis, size ×
  `k = |base.z| / |z|`; z is unchanged and only affects draw order / depth), and resizes re-sync the
  anchor, so framing matches perspective point-for-point (only perspective foreshortening is
  removed). `fov` is not a camera FOV in this mode; it only calibrates existing config world
  coordinates (changing it changes `s` and the visible world rect, not the design `viewRect`).
  `fitAspect` / `fitAdaptive` / `frameRect` / `cameraX` / `dpr` work as usual.

Pipeline-generated projects (`tools/asset_pipeline`) default to writing
`"projection": "orthographic"` since 2026-12-27; hand-authored `config.json` files (or configs
omitting the key) still default to `"perspective"` (pipeline projects can opt back out with an
explicit profile `config.projection: "perspective"`).

Note: the pipeline's particle world-unit baseline (UI form path) is **37.5 design px per world
unit** for `scalingMode=Local` `localScale` / `gravityUnitScale` (from `base.apk`
`level0/UICamera` orthographic size 10 + `mainui.prefab` CanvasScaler 750; `0.0266667` world
units per prefab unit). The MainCity `Main Camera` scene path (`0.1 / 10`) is scene-world metadata
only, and the legacy 30 is disproved (kept only for old cached `scene.json`). This is independent
of the engine's projection constant `s` above; see `docs/design/PLAN_基础设定与游戏对齐_2026-12-27.md` §4.

Takes effect after editing `config.json` and reloading (there is no settings-panel switch).
Fields and math: `docs/design/PLAN_基础设定与游戏对齐_2026-12-27.md`.

## Touch feedback mode

`subtitle.touchFeedbackMode` decides what a click on a hit zone does while an action is playing:

- `"legacy"` (default): while a touch action plays, clicks are ignored; while a greeting/chat
  action (`greet` / `standby`) plays, a click replaces it with the new touch action.
- `"immediate"`: a click always interrupts and plays the new action.
- `"queue"`: a click waits for the current action to finish (1-slot pending queue; `single`
  model uses the Spine track queue).
- `"none"`: clicks do nothing while busy.
- `"game"`: the game's state machine (2026-12-27). While a `touch` or `greet` action plays, a click
  is ignored (counted as skipped); while a `standby` action plays, the click immediately replaces
  it (`setAnimation(0, …, false)` + `mixIn` under `replace`); when idle it plays; it **never
  queues**. Automatic sources (greet / standby / text-only events) are unchanged (rejected while
  busy). `"game"` is only supported with `spine.trackModel: "replace"`; with `"overlay"` or
  `"single"` it logs one warning and falls back to `"legacy"` (no silent behaviour change).

`npm`-free / hand-authored configs that omit the field keep the old `"legacy"` behaviour.
Pipeline-generated projects (`tools/asset_pipeline`) default to
`"spine": {"trackModel": "replace"}` and `subtitle.touchFeedbackMode: "game"` since 2026-12-27
(override explicitly in a profile `config` to opt out).

## Spine track / mix

The optional top-level `spine` block controls the Spine track model and fade durations:

- `trackModel`: `"overlay"` (default) plays actions on track 2 over the track-0 idle;
  `"single"` queues an action with `addAnimation(0, ...)` after the current track-0 item;
  `"replace"` immediately replaces track 0 with `setAnimation(0, action, false)` + `mixIn`
  (the game's single-track model). An active `idleSequence` always forces `"single"`.
- `mixIn` / `mixOut`: fade-in / fade-out duration in seconds (`>= 0`; `0` = hard cut). Each is
  resolved independently with priority: explicit `spine.mixIn` / `spine.mixOut` > skeleton/state
  `defaultMix` > legacy `0.25`. In `overlay` mode an explicit `spine.mixIn` or a skeleton/state
  `defaultMix > 0` drives the entry fade with a `TrackEntry.alpha` 0→1 ramp (advanced on
  `state.update(delta)`, so it freezes with WE pause; `mixBlend = first` during the fade and `setup`
  after; `mixDuration` is still written for queued relay actions). With no explicit value or no
  skeleton `defaultMix`, the old behavior is kept (no ramp, `alpha = 1`, `mixBlend = setup`, no
  `mixDuration` written on entry); `mixIn = 0` is a hard cut (no ramp, `mixDuration = 0`).

| `trackModel`      | Start                                   | Track | Entry mix                                                       |
| ----------------- | --------------------------------------- | ----- | --------------------------------------------------------------- |
| `"overlay"` (def) | immediate `addAnimation(2, ...)` on idle | 2     | alpha 0→1 ramp when explicit `spine.mixIn` / skeleton `defaultMix > 0`; else 0 |
| `"single"`        | queued after the current track-0 item   | 0     | always `mixIn`                                                  |
| `"replace"`       | immediate `setAnimation(0, act, false)` | 0     | always `mixIn`                                                  |

Known limits: `AttachmentTimeline` / `DrawOrderTimeline` are not alpha-interpolated (they still
switch discretely during the fade); the ramp is not multiplied by `state.timeScale` (currently 1).

Omit the whole `spine` block to keep the old behavior; changes take effect after reloading
`config.json` (no panel switch). Pipeline-generated projects default to
`spine.trackModel: "replace"` plus `subtitle.touchFeedbackMode: "game"` (template + `setdefault`;
explicit profile/template values win, and old cached `scene.json` reprojects with the same
defaults). The template does **not** write `mixIn` / `mixOut`: they come from the skin's SDA
`defaultMix` via `apply_spine_mix`; an old cached `scene.json` without `spineMix` leaves them
absent (engine falls back to `0.25`) until refreshed with `unpack --force` (or
`batch --refresh-extracted`). Details: `docs/design/PLAN_基础设定与游戏对齐_2026-12-27.md`.
