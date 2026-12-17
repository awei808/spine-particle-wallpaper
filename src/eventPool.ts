/**
 * @license
 * Spine Wallpaper Engine. This is a Spine animation player for wallpaper engine.
 * Copyright (C) 2023 Spicy Wolf
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

/**
 * 事件**类别池**的派生判据（`TriggerEventKind` → 候选条目）。
 *
 * ## 为什么单独一个纯模块（2026-12-17，P1-6）
 *
 * `index.ts` 过去在 `poolOfKind` 里只判 `kind` + `on` 非空，漏了
 * `enabled !== false`；而档案 `archive.ts` 的 `playable` 与漏斗
 * `eventScheduler.collectCandidates` 的 ① 权限层都判了 `enabled`。
 * 同一份"能不能进池"出现两套口径 ⇒ 用户关掉某类唯一一条时：
 *   - `chatPool.length > 0` 仍为 true ⇒ `hasChat` 误判、`resolveTriggerKinds` 仍保留该类；
 *   - `poolSize` 虚高；
 *   - 启动时"通道候选全为 weight:0"告警把已关条目也算进去（漏报/误报）。
 *
 * 判据只留这一份，`index.ts` 的池、漏斗、档案三处必须同口径。
 * 放在独立模块是为了能在无 DOM 的回归脚本里直接 `import` 验证
 * （`index.ts` 顶层会执行 `main()`，不可直接单测）。
 */

import { DialogueEntry, TriggerEventKind } from './config.type';
import { channelsOf, kindOf } from './eventModel';

/**
 * 单条是否属于某个 `kind` 的**可触发池**。
 *
 * 三个条件必须同时成立，与漏斗 ① 权限层一致：
 *   1. 没被本机事件开关关掉（`enabled !== false`；缺省/true 均视为开启）；
 *   2. `kind` 命中（`kindOf` 的缺省推导与 `eventScheduler` 一致）；
 *   3. `on` 非空（`on: []` = 显式不可达，不进池也不算候选）。
 */
export const isKindPoolEntry = (
  e: DialogueEntry,
  kind: TriggerEventKind
): boolean =>
  !!e && e.enabled !== false && kindOf(e) === kind && channelsOf(e).length > 0;

/** 从事件表（通常已过事件族/动作族筛）里取某个 `kind` 的池 */
export const poolOfKind = (
  entries: readonly DialogueEntry[],
  kind: TriggerEventKind
): DialogueEntry[] => entries.filter((e) => isKindPoolEntry(e, kind));
