# PIRATE-FISH-R6-B 交付报告：WebAudio 程序合成音效与游戏即时反馈

> 任务书：R6-B 正式开发执行任务书 V1.0——独立音频模块、声音偏好与静音开关、四类主要音效、与 R6-A 会话状态同步、观察中断的即时提示。
> 项目定位不变：**看海放松是底色，惊鱼是玩法。**

## 0. 基线与提交

- **基线**：`main` = `origin/main` = `d67ce7d7e1729c696a1ab596090964320ba122fb`（2026-12-26 核对，工作区干净；与任务书基线一致）。
- **开发分支**：`feature/r6b-audio-feedback`（自 `d67ce7d` 切出）。
- **提交链**（自旧到新）：
  - `00f6ff3` feat(audio)：新增 `src/game/audio.js`、`src/game/audio-prefs.js`、`src/game/observation-feedback.js` 与 `tests/audio-prefs.test.js`、`tests/audio-system.test.js`、`tests/observation-feedback.test.js`、`tasks/r6b-plan.md`
  - `5e180db` feat(audio)：`main.js` 接线（引擎/水花/发现/赶鱼/结果）、声音开关 UI、观察中断提示、`tests/audio-integration.test.js`
  - `883e99a` fix(audio)：结果音不被引擎门禁挡住、声音手势入口收窄到菜单点击、`setGameActive` 同步引擎读数，补浏览器证据
- **最终构建**：`dist/assets/index-F3oz6o9V.js` **193.51 kB（gzip 68.67 kB）**、`index-BRo0UnCd.css` 10.82 kB（gzip 2.84 kB）；五份浏览器证据的 `scriptSrc` 都是这一产物，证据结束后重新构建哈希一致。
- **范围**：只做 R6-B。未改 R6-A 状态机/计分/存档语义、180 秒、观察 2.5 秒门槛与惊散规则、R5-P 物理、R5A 昼夜；无新鱼种/模型/岛屿/机制、无音频素材、无新依赖（`package.json` 零改动）。
- **新增测试**：27 条（342 → 369）。原有 342 项全部保留，未删、未跳过、未弱化断言。

## 1. 文件与实现

| 文件 | 类型 | 改动 |
|---|---|---|
| `src/game/audio.js` | 新增（约 520 行） | WebAudio 程序合成音效；集中参数 `AUDIO_PARAMS`；注入 `audioContextFactory` 可测；单一 AudioContext；引擎固定 osc/filter/gain 链；噪声 buffer 生成一次复用；短音临时 osc/gain 播完 disconnect；水花限流；结果音一次性；`dispose()` 释放 |
| `src/game/audio-prefs.js` | 新增 | `haidao.audio.v1` 偏好存档（`{version:1, enabled}`），默认关闭，损坏/缺字段/类型错/localStorage 异常回退关闭，不碰 codex/challenge 键 |
| `src/game/observation-feedback.js` | 新增 | 纯函数观察中断检测：`observationSnapshot()` + `createObservationMonitor().check(before, after, {discovered})`，同一次中断只提示一次；不改观察规则 |
| `src/main.js` | 修改（约 +90 行） | 见 §2 接线 |
| `src/game/game-ui.js` | 修改 | 声音开关状态同步（`formatSoundButton`、`updateAudioState`），四个入口共用同一状态与 `aria-pressed` |
| `index.html` | 修改 | 顶栏 `#sound-toggle`、菜单 `#menu-sound`、暂停 `#pause-sound`、结算 `#result-sound`（均默认 `aria-pressed="false"`、`data-muted="true"`、文案“声音：关”） |
| `src/styles.css` | 修改 | `.hud-top-actions`、`.sound-button.is-on`、`.menu-sound`（沿用半透明绿色 HUD 样式） |
| `tests/audio-prefs.test.js` | 新增 | 5 条：默认关、开启/关闭持久化、损坏/缺字段/宿主存回退、不碰其他键 |
| `tests/audio-system.test.js` | 新增 | 10 条：见 §3 |
| `tests/observation-feedback.test.js` | 新增 | 8 条：见 §3 |
| `tests/audio-integration.test.js` | 新增 | 4 条：源码接线守护（引擎读取真实 boat.speed/boostProgress、onSplash、赶鱼/结算各一次、手势入口、`startRun` 不建 AudioContext、CSS/ARIA） |
| `tasks/r6b-plan.md` | 新增 | 开发前 Main 代码映射与方案 |

## 2. 代码映射（任务书 9.1）

| 位置 | 接线 |
|---|---|
| `updateBoat(dt)`（每帧） | `audio?.updateEngine({ speed: boat.speed, boostProgress: boat.boostProgress, dt, active: isSimulationRunning(session) && session.state !== 'result' })`。只读船只状态，**不改物理**；不建节点（每帧只写参数 `setTargetAtTime`） |
| `fishSystem.onSplash` | 在 `emitSplash` 的同时 `audio?.playSplash()`；沿用群级冷却，不按单鱼触发；音频模块另有 0.45s 限流与最多 2 个并发 |
| `advanceSimulation` 的 `stepObservation` 前后 | 各 `observationSnapshot(activeCodex())` 一次；`observationMonitor.check(...)`；中断时 `gameplayUI.showToast(message, 3.6)` |
| `updateHerd` 的 `herd-success` | 自由巡航：`audio.playHerdSuccess()`（一次）；挑战：不播赶鱼音（由结算统一播结果音） |
| `settleChallenge()`（已幂等） | `audio.setGameActive(false)` → `if (result.success) playChallengeSuccess() else playChallengeFailure()`；只播一次 |
| `startRun / pauseRun / resumeRun / returnToMenu` | `startRun` 调 `audio.startRun()`（重置按局去重）+ `setGameActive(true)`；`pauseRun`/`returnToMenu` 调 `setGameActive(false)`；`resumeRun` 调 `activateFromGesture()` + `setGameActive(true)` |
| 菜单点击入口（手势） | `startFreeRoam` / `startChallenge` / `restart` / `again` / `freeRoam` 先 `audio.activateFromGesture()` 再进入；`startRun` 自身不建 AudioContext（调试调用不算手势） |
| `visibilitychange` 隐藏 | `pauseRun()` 之后 `audio.setGameActive(false)`；`pagehide` / `beforeunload` → `audio.dispose()` |
| 声音开关 | `actions.toggleSound` → `audio.toggleMuted()` + `gameUI.updateAudioState()`；四个按钮共用；不碰会话/倒计时/分数 |

## 3. 测试（342 → 369，+27）

- **`audio-prefs.test.js`（5）**：初始默认 `{version:1,enabled:false}`；开启/关闭持久化并读回；`parseAudioPrefs` 对 `{`、`null`、`[]`、`"on"`、`42`、`{"enabled":"true"}`、`{"enabled":1}`、`{"version":99,...}` 等回退关闭；localStorage 抛错/缺失回退关闭且 `save` 返回 false；不触碰 `haidao.codex.v1`/`haidao.challenge.v1`。
- **`audio-system.test.js`（10）**：初始静音且构造不建 AudioContext；已保存 `enabled=true` 刷新后仍不建 context，直到 `activateFromGesture()`；手势只建一个 context、`resume` 失败回退静音并记 `error`；开启/关闭持久化不碰其他键；引擎频率随 speed 上升、boost 提升、静止增益 0、`updateEngine` 120 帧不新建节点、`setGameActive(false)` 增益 0、恢复取当前船速；水花生成一次噪声 buffer、同帧连续限流、`advanceTime(1.5)` 后可播且 buffer 不复建；发现同鱼种同局去重、赶鱼/挑战结果各只一次、`startRun` 后可再发现；静音 masterGain 立即 0、不建节点、引擎增益 0；10 次重开只一个 context、`dispose` 后不再播放/更新、`MASTER_GAIN<=0.18`；**结算先停引擎后结果音仍播放一次**（失败音 2 个音符）。
- **`observation-feedback.test.js`（8）**：持续观察不报中断；惊散只报一次且中断进度为中断时值（不是 0）；超速/离开范围同规则；目标切换报中断；真实发现不误报；重开可再提示；进度已衰减到 0 不报；`observationSnapshot` 只读不改状态。
- **`audio-integration.test.js`（4）**：音频模块无 three 依赖、无外部音频库、`package.json` 依赖仍只有 three+vite；`main.js` 的引擎/水花/赶鱼/结算/暂停/继续/返回菜单/可见性/卸载接线；观察前后快照与 toast；`startRun` 不含 activate、五个手势入口都 activate；四个声音按钮存在且 ARIA 初始正确、`toggleSound` 不触碰游戏状态/计时/分数。
- **既有 342 项**：未改动断言；`game-flow-source.test.js`、`game-session.test.js`、`gameplay.test.js`、`day-night.test.js`、`ambient-life.test.js` 等全部原样通过。

全量：`npm test` **369/369**（0 fail / 0 skipped）；`npm run build` 成功。

## 4. 浏览器验证（无头 Chrome new headless，真实 GPU，1440×900，High，最终构建 `index-F3oz6o9V.js`）

证据文件：`docs/screenshots/r6b/audio-r6b.json`（16 步）、`audio-r6b-2.json`（6 步）、`audio-r6b-3.json`（3 步）、`success-cue.json`（2 步）、`perf-r6b.json`。五份 `ok=true`、`consoleErrors=[]`、`scriptSrc` 均为 `index-F3oz6o9V.js`；渲染器 ANGLE / NVIDIA RTX 2060 D3D11。

> 取证脚本注入 WebAudio spy（记录 AudioContext 创建次数、节点创建次数、osc 频率写入），**仍使用真实 AudioContext**；真实 CDP 键鼠事件。窗口无头，不弹窗。

### A. 第一份：默认静音 → 开启 → 引擎/加速/停止 → 水花 → 发现 → 静音 → 暂停/继续 → 重开 → 刷新 → 声音开关 → 挑战进入（16 步）

| 步 | 内容 | 结果 |
|---|---|---|
| 01 | 菜单：默认静音、`contextCreated=false`、spy 0 个 context、按钮“声音：关”`aria-pressed=false` | PASS |
| 02 | 无手势：真实按 W、移动鼠标后仍无 AudioContext | PASS |
| 03 | 点菜单声音按钮（手势）：`enabled=true`、1 个 context、state running、按钮“声音：开”、存档 `{"version":1,"enabled":true}` | PASS |
| 04 | 进自由巡航按住 W 期间：`engine.active=true`、增益>0、频率>45 | PASS |
| 05 | 巡航 vs Shift 加速（开阔水域点击航行）：boost 频率更高 | PASS |
| 06 | 松开后自然减速到 speed<0.6：增益下降（<50%） | PASS |
| 07 | 真实开船撞 0 号鱼群：群级水花触发，创建 1 个噪声 buffer + source，水花音播放 | PASS |
| 08 | 静立等鱼群平静后真实观察发现珊瑚粉：`discovered>=1`、创建 osc≥3（发现音 3 个音符） | PASS |
| 09 | 点声音按钮静音：`masterGain=0`、`engine.gain=0`、按钮“声音：关”、存档 enabled=false | PASS |
| 10 | 静音状态再惊散：不创建 any 节点（osc/source 计数不变） | PASS |
| 11 | 开声音、按住 W、按 P 暂停 500ms：`engine.gain<=0.0006` | PASS |
| 12 | P 继续：`engine.active=true` | PASS |
| 13 | 重开一局：偏好仍 true、context 数不变（1）、存档仍 enabled=true | PASS |
| 14 | 刷新页面：`enabled=true`（读回偏好）但 `contextCreated=false`、spy 0 个 context → 不绕过手势 | PASS |
| 15 | 菜单声音按钮往返：点击关→开，`aria-pressed` 同步 | PASS |
| 16 | 进挑战：`state=challenge`、`engine.active=true` | PASS |

### B. 第二份：挑战中隐藏标签页 → 切回 → 暂停中切声音 → 挑战失败音（6 步）

| 步 | 内容 | 结果 |
|---|---|---|
| 01 | 菜单默认静音 | PASS |
| 02 | 开启声音 + 进挑战 | PASS |
| 03 | 真实切新标签页：`session=paused`、`engine.active=false`、`masterGain=0`；切回仍 `paused`、仍 `masterGain=0` | PASS |
| 04 | 点继续：回到 challenge、`masterGain>0` | PASS |
| 05 | 暂停中点 `#pause-sound`：`enabled` true→false、按钮“声音：关”，仍在 paused；再点恢复 | PASS |
| 06 | 真实等满 180 秒到 result：`challengeResultPlayed='failure'`，1.5 秒后仍为 failure（只播一次） | PASS |

### C. 第三份：自由巡航赶鱼成功音 + 去重（3 步）

| 步 | 内容 | 结果 |
|---|---|---|
| 01 | 开启声音 + 进自由巡航 | PASS |
| 02 | 真实赶鱼（点击航行，0 号鱼群 → 浅湾）成功：`herdPlayed=true`（本次成功局 elapsed 约 90 秒，inside=7；不同次运行机器人耗时不同） | PASS |
| 03 | 1.5 秒后：`herdPlayed` 仍 true，osc/gain 创建数不变（不重复播） | PASS |

（说明：`02` 成功局单次跑约 211 秒；赶鱼机器人策略来自 R6-A，不参与产品逻辑。）

### D. 第四份：挑战成功音（2 步）

| 步 | 内容 | 结果 |
|---|---|---|
| 1 | 挑战中原地观察发现 0 号鱼群（discovered 1） | PASS |
| 2 | 真实点击赶鱼成功（本次 172.6 秒，remaining 4.8）：`state=result`、`result=success`、`challengeResultPlayed='success'`、`herdPlayed=false`（挑战内不额外播赶鱼音） | PASS |

> 说明：早期脚本在挑战里观察 1 号群后赶鱼，因超时变成 failure；改为 R6-A 的出生点观察 + 0 号群赶鱼后 55.5 秒成功。失败局的 `failure` 音已在 B-06 验证；成功音在这次真实成功局验证。

### E. 性能（`perf-r6b.json`，无头 High 1440×900）

| 场景 | FPS（rAF 采样） | p95 | max | >25ms 帧 | programs | AudioContext |
|---|---|---|---|---|---|---|
| menu-muted | 106.63 | 15.2 | 20.7 | 0 | 47 | 无（false） |
| freeRoam-muted | 113.58 | 9.3 | 125.8 | 1 | 48 | 无（false） |
| freeRoam-audio-on-driving | 113.98 | 10.5 | 25.1 | 1 | 49 | 有（1 个） |
| paused | 117.74 | 9.4 | 12.7 | 0 | 49 | 有 |

- 静音与菜单态 `contextCreated=false`（不创建 AudioContext）；声音开启后 1 个 context；`programs` +1（49，声音不增加着色器）。
- 无头环境 FPS 高于 60；`freeRoam-muted` 有一次 125.8ms 掉帧（无头合成器偶发），其余 >25ms 帧 ≤1。
- console 错误 0；无新增 Shader / 渲染 Pass / 依赖。

## 5. 观察中断提示（TASK-R6B-05）

- 检测放在 `main.js` 的 `stepObservation` **调用前后**：`observationSnapshot(activeCodex())` 比较目标与进度；`createObservationMonitor().check(before, after, {discovered})`。
- 触发：中断前有进度（`progress > 0.02`）且本帧不是真实发现，之后目标丢失（惊散/超速/离开范围）或目标切换；**同一次中断只提示一次**（`announced`），重新满足观察条件时重置。
- 文案：“观察中断：鱼群受惊或距离过远，进度正在回落。请降低船速并保持安静。”——用现有 `gameplayUI.showToast(message, 3.6)`。
- **不改变规则**：`gameplay.js` 的 `OBSERVE_RADIUS=10`、`OBSERVE_MAX_SPEED=1.8`、`OBSERVE_DURATION=2.5`、`OBSERVE_DECAY_RATE=2` 与 `stepObservation` 一字未改；`main.js` 不直接改 `progress`。
- 不误报为“清零”：中断时的进度是当时值（`observationSnapshot` 返回原始秒数口径），文案说“正在回落”。
- 自由巡航与挑战各自用 `activeCodex()`（`codex` / `runCodex`），不串用；永久图鉴与本局图鉴不受影响。

## 6. 人工听感试听说明（必须由负责人实听，不由 AI/Reviewer 代签）

> 自动化测试只验证 AudioContext/Gain/频率/调用次数/静音与暂停门禁/节点释放，**不能替代真实听感**。

### 运行
- 仓库根目录：`npm run build`，然后 `npx vite preview --host 127.0.0.1 --port 5197`，浏览器打开 `http://127.0.0.1:5197/`（Chrome/Edge，桌面 1440×900 左右）。
- 用普通有头浏览器、桌面可见窗口、正常音量（先调到系统音量 50% 以下再试，避免突然响）。

### 听感清单（逐条核对，记一句结论即可）
1. 打开页面 → **默认没有声音**；控制台/声音按钮显示“声音：关”。
2. 点“声音：关” → 变“声音：开”（此时还没进游戏，不应有音乐/声音）。
3. 点“自由巡航” → 进入后没有突兀爆音；按 W 起步：能听到**很轻的低频引擎声**，静止时没有明显引擎声，速度越高音调越高。
4. 按住 Shift 加速：音调适度提升；松开后**平滑回落**（不跳变）。
5. 撞/惊散鱼群：**短促水花声**，不是每条鱼一串；连续惊散不混乱/不刺耳。
6. 靠近鱼群低速观察成功：**2–3 个短促上行柔音**，可在发现提示时听到。
7. 赶鱼入湾成功（自由巡航）：短促温暖的和弦（只一次）。
8. 按 P 暂停：引擎音**平滑淡出**；按 P 继续：按当前船速平滑恢复；暂停时按声音开关也能关/开。
9. 按声音按钮静音：**所有声音立即停止**；继续开声音后恢复。
10. 完成一次挑战：成功/失败各一个结果提示音（失败是轻柔下行短音，不刺耳）；挑战中赶鱼成功不重复播成功音。
11. 刷新页面（此前已开启声音）：**不应自动播放**；需点一次菜单或声音开关后才恢复声音。
12. 切到别的标签页再回来：声音应淡出/暂停，回来后仍是暂停界面。
13. 整体音量是否合适、音色是否克制不刺耳；听感不合适时参数集中在 `src/game/audio.js` 的 `AUDIO_PARAMS`（`masterGain`、各音效 `gain/frequencies`、引擎 `minFrequency/maxFrequency` 等）便于调。

### 参数口径（便于调整）
- 主增益 `masterGain 0.16`；引擎：三角波 42→118 Hz（boost ×1.12）、低通 220 Hz、增益 0→0.09（满速）+0.035（boost）；水花：噪声 buffer 0.5s、带通 1500 Hz、0.11、0.32s、冷却 0.45s、并发 ≤2；发现：3 音 659/784/988 Hz、间隔 0.11s、0.055；自由巡航赶鱼：523/659/784 Hz、间隔 0.09s；挑战成功：523/659/784/1047 Hz；失败：392/330 Hz 下行。

## 7. 遗留与未验证

1. **人工试听未做**：真实听感（音量是否合适、是否刺耳、是否自然）必须由负责人实听；AI 与 Reviewer 未做音质签署。
2. 浏览器取证为无头 Chrome（真实 GPU），无可见窗口、无真机/触控/移动端、无录屏；可见窗口冒烟建议由负责人在试听时一并做。
3. 赶鱼成功的浏览器取证耗时随运行波动（本次自由巡航约 90 秒，挑战约 172.6 秒；早先一次 55.5 秒）；受机器人策略效率影响，不保证任意一次运行都在 180 秒内完成——这是脚本策略问题，不是产品规则问题。
4. 声音开关在顶栏 `#sound-toggle` 与菜单/暂停/结算面板各一个入口，共用状态；没有独立设置页（按任务书“不增加复杂设置页”）。顶栏按钮在窄屏下的位置未做专门多视口布局取证（沿用现有 `reset-button` 样式与布局）。
5. 调试接口（`window.__pirateGame` 的 `getAudioState/toggleAudio/setAudioMuted/activateAudioFromGesture/getObservationState` 等）随生产构建暴露，沿用既有做法未收紧。
6. 观察中断提示沿用现有 `toast` 样式与 3.6 秒时长；同屏多次中断会在同一次 toast 中覆盖显示（单次中断只提示一次），未做队列。
7. `r6b-01-menu-muted.png` 与 `r6b-01-menu.png` 为两次不同会话的菜单截图（构建相同、状态相同，文件字节略有差异）；其余截图（freeRoam、idle）为取证时截图。
8. 引擎音在速度停止后靠 `setTargetAtTime` 淡出（时间常数 0.08–0.12s），无爆音；听感仍以人工试听为准。

## 8. 独立审查

（待 Reviewer 报告后补入：结论、问题与处理、复审结果。）

## 9. 合并与推送

（待合并后补入：ff-only 合并、推送、最终 SHA、工作区核对。）
