# R6-B 实施计划：WebAudio 程序合成音效与游戏即时反馈

## 基线与范围

- 基线：`main = origin/main = d67ce7d7e1729c696a1ab596090964320ba122fb`（2026-12-26 核对，工作区干净）。
- 分支：`feature/r6b-audio-feedback`。
- 现有测试 342 项通过；生产构建 `index-Bku2AIlC.js` 180.53 kB + `index-D4jJowB-.css` 10.54 kB。
- 只做 R6-B：音效 + 声音开关 + 观察中断提示；不做 R6-C/BGM/新内容/依赖/迁移。

## 现有代码映射

| 位置 | 现状 | R6-B 处理 |
|---|---|---|
| `src/main.js:237 updateBoat(dt)` | 每帧算 `sailing`、`stepBoat`、`boat.speed/boostProgress` | 帧末调用 `audio.updateEngine({ speed: boat.speed, boostProgress: boat.boostProgress, dt, active: isSimulationRunning(session) })` |
| `src/main.js:294 updateHerd(dt)` | 捕获 `stepHerd` 的 `herd-success`；挑战中调用 `recordHerdSuccess` | 自由巡航成功：`audio.playHerdSuccess()`（一次，用 `event` 去重）；挑战中不播赶鱼音，改由结算统一播结果音 |
| `src/main.js:392 settleChallenge()` | `settledRunId === runId` 幂等保护；已调 `applyInputGate()` | 在幂等分支内根据 `result.success` 调 `playChallengeSuccess/Failure()`，并 `setGameActive(false)` |
| `src/main.js:415 startRun/pauseRun/resumeRun/returnToMenu` | 已有统一会话函数 | `startRun` 不清声音偏好；`pauseRun`/`returnToMenu`/`visibilitychange` 调 `setGameActive(false)`；`resumeRun` 调 `setGameActive(true)` |
| `src/main.js:497 advanceSimulation(dt)` | 挑战/自由巡航两处 `stepObservation` 调用 + 发现事件处理 | 调用前后抓取当前观察状态（`progressFor(targetSchoolId)`、`targetSchoolId`）比较；中断时只提示一次；发现事件里不重复播（由非静音事件口播一次） |
| `src/main.js:953 start()` 的 `onSplash` | 只转发 `splashSystem.emitSplash` | 追加 `audio.playSplash()`（群级一次，沿用既有群冷却；快速连续时由音频模块限流） |
| `src/main.js:887 createFrameLoop()/frame()` | 仅 `advanceSimulation` | 引擎声在 `pause/menu/result` 由 `setGameActive(false)` 淡出；帧内不再额外创建节点 |
| `src/game/gameplay.js:190 stepObservation()` | 规则、阈值不动 | 不改；只在 `main.js` 前后比较状态做中断提示 |
| `src/game/game-ui.js:68 createGameUI()` | 菜单/挑战/暂停/结算；`elements` 暴露面板 | 增加声音开关 `#sound-toggle`，更新文案/`aria-pressed`；`actions.toggleSound` |
| `index.html` | HUD 顶栏、右侧列、面板 | 顶栏右侧 `reset-camera` 旁加声音按钮；菜单、暂停、结算面板也加声音按钮（同状态同步） |
| `src/styles.css` | 右上列布局 | 声音按钮放顶栏右侧（复位左边），不挤占右上列；`data-state`/`.is-on` 样式 |
| `src/game/challenge-store.js` / `game-session.js` | — | 不改 |

## 新增模块

### `src/game/audio-prefs.js`（纯函数）
- `AUDIO_STORAGE_KEY = 'haidao.audio.v1'`、`emptyAudioPrefs()`、`parseAudioPrefs(raw)`、`loadAudioPrefs(storage)`、`saveAudioPrefs(prefs, storage)`。
- 结构 `{ version: 1, enabled: boolean }`；损坏/缺字段/类型错误/localStorage 异常默认 `enabled:false`。

### `src/game/audio.js`（Web Audio，可注入 `AudioContext` 工厂）
- `createAudioSystem({ audioContextFactory, storage, now } = {})` → `{ setMuted, toggleMuted, isMuted, activateFromGesture, setGameActive, updateEngine, playSplash, playDiscovery, playHerdSuccess, playChallengeSuccess, playChallengeFailure, getState, dispose }`。
- 生命周期：构造时读偏好（默认 false），**不创建 AudioContext**；`activateFromGesture()` 时才创建或 `resume()`；`resume()` 失败 → 安全降级静音并记录 `error`。页面只一个 context；重复调用不新建。
- 引擎节点：固定一组 `oscillator → filter(低通) → gain → masterGain`，在 activate 时创建；每帧只写参数的 `setTargetAtTime`，不新建节点；`updateEngine({speed, boostProgress, dt, active})` 按真实 `speed` 和 `boostProgress` 计算频率/增益；`setGameActive(false)` 平滑淡出。
- 水花：噪声 buffer 一次生成复用，经 bandpass + gain 播放；并发限流（同时间窗口只放一个）；不按每条鱼触发。
- 发现：2–3 个短促上行柔音（约 660→880 Hz 区，不刺耳）用临时 osc/gain，结束后 `stop` + 断开；每局同一鱼种只播一次（由 `main.js` 的发现事件保证，且音频模块对同 species 可去重）。
- 赶鱼成功：温暖和弦（3–4 个音，短、轻）。挑战结果：`playChallengeSuccess` 与 `playChallengeFailure` 各一次；失败为轻柔下行短音。
- 静音时所有 `play*` 直接返回且不建节点；`dispose()` 后 `updateEngine/play*` 为 no-op。
- `getState()`：`enabled/acitve/contextState/nodesCreated/...`，供测试与证据使用（只读）。

### 观察中断检测（放 `src/game/observation-feedback.js` 纯函数 + `main.js` 接线）
- `createObservationMonitor()`：记录 `lastTargetSchoolId/lastProgress/announced`，`check({ observationState, previous } 或 before/after)` 返回 `{ interrupted:boolean, reason, progress }`。
- 触发条件：中断前已有进度（>0.02 或 `targetSchoolId` 非空）→ 中断后该群进度在回落或目标消失/变化，且不是“刚发现”事件（发现时 `targetSchoolId` 被清为 null 但进度曾达 1，会带 `discovered` 事件，需排除）。同一次中断只提示一次（重新满足观察条件后重置 `announced`）。
- 文案：“观察中断：鱼群受惊或距离过远，进度正在回落。请降低船速并保持安静。”——用现有 `gameplayUI.showToast(text, 3.5)` 显示；不进 HUD 文本，不写存档。

## 会话同步（任务书第五章）

- 音频 `setGameActive(active)`：`menu`/`paused`/`result` 传 false，`freeRoam`/`challenge` 传 true；`pauseRun()`、`returnToMenu()`、`visibilitychange` 自动暂停都走 false；`resumeRun()`、`startRun()` 走 true；`settleChallenge()` 走 false + 结果音。
- 事件：`onSplash` → `playSplash`；真实 discovered → `playDiscovery`；`herd-success`（自由巡航）→ `playHerdSuccess`；结算 → `playChallengeSuccess/Failure` 各一次。
- 引擎由 `updateEngine` 每帧根据 `boat.speed/boostProgress` 调用；`paused/menu/result` 不推进模拟，但 audio 的 `setGameActive(false)` 已淡出；`setGameActive(true)` 后从当前 speed 平滑恢复。

## 测试（新增）

- `tests/audio-prefs.test.js`：默认关、开启/关闭持久化、损坏/缺字段/non-boolean/localStorage 异常回退、不碰 codex/challenge 键。
- `tests/audio-system.test.js`（注入假 AudioContext/AudioParam/Node）：
  - 初始默认静音、构造不建 AudioContext；手势 activate 建唯一 context；resume 失败安全降级；
  - 引擎：频率随 speed 上升、boost 提升、active=false 淡出到 0、不新建节点（记录 created counts）；
  - 水花：一次播放、并发限流、噪声 buffer 复用；
  - 发现/赶鱼/结果：各一次，重复调用去重；静音时全部无声且不建节点；
  - 多局 start/pause/restart 不重复建 context；dispose 后不再播放/更新、关闭 context；
  - 偏好 enabled=true 读回后仍不自动建 context，直到手势。
- `tests/observation-feedback.test.js`：中断边界 + 单次提示 + 不改观察规则/2.5s 门槛。
- `tests/audio-integration.test.js`：源码守护 `main.js` 接线点（updateBoat/onSplash/updateHerd/settleChallenge/pauseRun/resumeRun/startRun/returnToMenu/visibilitychange/观察前后比较）与 `index.html` 声音按钮/`aria-pressed`。
- 既有 342 项不删不改断言。

## 风险

| 风险 | 处理 |
|---|---|
| 首帧自动播放 | 构造+读偏好都不建 context；只有用户手势（声音开关/菜单点击）才 activate |
| 每帧建节点 | 引擎用固定 osc/filter/gain；测试统计节点创建次数 |
| 音效重复（发现/赶鱼/结果） | 发现/赶鱼按事件一次性；结算用已幂等的 `settleChallenge` + `settledRunId` |
| 静音仍有输出 | 所有 `play*` 与引擎先查 `enabled`/active；masterGain=0 |
| 中断提示刷屏/误报 | monitor 单次标记 + 排除 discovered 事件；不把回落写成清零 |
| 与 R6-A 状态机冲突 | 只在 `pauseRun/resumeRun/startRun/returnToMenu/settleChallenge` 调用音频接口，不改状态机规则 |
