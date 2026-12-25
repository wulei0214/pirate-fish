# PIRATE-FISH-R6-A 交付报告：完整游戏一局闭环

## 0. 基线与提交

- **实际基线**：`main` = `origin/main` = `b1a5150ab7927d33391856244fb28d1422e60d0c`（2026-12-25 核对，工作区干净；与任务书基线一致，远端无前进）。
- **开发分支**：`feature/r6a-game-loop`（自 `origin/main` 创建）。
- **提交链**：
  - `66f206d` `feat(session): 游戏会话状态机、挑战计分与最高分存档 (R6-A)`
  - `1f08d3f` `feat(game-loop): 会话状态机、菜单/挑战/暂停/结算、统一模拟时间与完整复位 (R6-A)`
  - `617575d` `fix(ui): Escape 优先关闭图鉴、暂停时忽略图鉴快捷键`
  - `898d097` `test(ui): 同步 Escape 优先关闭图鉴的源码断言`
- **范围**：只做 R6-A 完整一局闭环；未做音频、新鱼种/模型/岛屿/浅湾、经济、升级、天气、迁移、UI 框架或新依赖。

> 执行异常：小尺寸 PowerShell 编辑曾损坏草稿试玩脚本编码（已用 `write` 工具整文件重写）；试玩脚本自身的中文注释断行问题已修正。这些只影响 `.draft/` 草稿，不影响仓库交付物。

## 1. 新增与修改文件

| 文件 | 类型 | 说明 |
|---|---|---|
| `src/game/game-session.js` | 新增（纯函数） | `menu/freeRoam/challenge/paused/result` 状态机；集中 `CHALLENGE_SCORING`(100/250/2)、`STAR_THRESHOLDS`(350/550/750)、`CHALLENGE_DURATION_SECONDS=180`；`createSession/startFreeRoam/startChallenge/pauseSession/resumeSession/recordDiscovery/recordHerdSuccess/tickChallenge/finishChallenge/challengeResult/starsFor/backToMenu/createRunCodex`；不引用 THREE/DOM/storage。 |
| `src/game/challenge-store.js` | 新增（纯函数） | `haidao.challenge.v1` 的 `parse/load/save/bestOf`；损坏/缺字段/超大/负值/无 localStorage 安全回退；失败局不刷新最佳；仅严格更高分覆盖。 |
| `src/game/game-ui.js` | 新增（DOM） | 开始菜单、挑战 HUD（倒计时/分数/发现数/赶鱼/目标）、暂停面板（继续/重开/返回主菜单）、结算面板（成功/失败明细、星级、最高分、再来一局/返回自由巡航）；纯格式化辅助 `formatChallengeClock/formatStars/resultDetailRows/resultTitle/resultSubtitle/formatMenuBest`。 |
| `src/main.js` | 修改 | 会话调度、统一 `simulationTime`、`advanceSimulation()`、`settleChallenge()`、`resetRun()`、`startRun/pauseRun/resumeRun/restartRun/returnToMenu/returnToFreeRoam`、输入门禁、P/Escape 暂停、模块级可见性处理、惰性帧循环 `ensureFrameLoop()`。 |
| `src/game/gameplay-ui.js` | 修改 | `codex`/`herd` 支持传函数以切换本局/永久状态；覆层打开时忽略 B；Escape 关图鉴时阻止冒泡。 |
| `src/game/controls.js` | 修改 | `setEnabled()` / `isInputEnabled()`；禁用时清空 `keys` 与自动航行目标，并忽略键盘/点击/滚轮。 |
| `src/game/fish-school.js` | 修改 | 创建后快照；`reset()` 恢复 90 条鱼全部模拟字段、实例矩阵、锚点/停留、惊散群状态、`systemClock`、`herdSchoolId`、`uTime`；不重建 Mesh/Material。 |
| `src/game/splash-particles.js` | 修改 | 新增 `reset()`：清空粒子与统计、隐藏网格，不重建几何/材质。 |
| `src/game/wake-foam.js` | 修改 | 新增 `reset()`：清空粒子池与尾迹/水花时间基准。 |
| `index.html` / `src/styles.css` | 修改 | 主菜单、挑战 HUD（底部横条）、暂停/结算面板、暂停按钮（右侧）；沿用绿色半透明 HUD 语言，无新依赖。 |
| `tests/game-session.test.js`、`tests/challenge-store.test.js`、`tests/game-ui.test.js`、`tests/game-flow.test.js`、`tests/game-flow-source.test.js` | 新增 | 见 §4。 |
| `tests/ambient-life.test.js`、`tests/day-night.test.js` | 修改 | 仅更新 `main.js` 接线源码守护（统一模拟时间与惰性帧循环），未改业务断言。 |

## 2. 实现要点

### 会话状态机（第 3 章）

- 状态 `menu/freeRoam/challenge/paused/result`；`pauseSession` 记录 `resumedMode`，`resumeSession` 精确恢复暂停前模式。
- 成功条件 = 本局发现 ≥1 种 且 真实 `herd-success`；失败 = 180 秒耗尽未全部达成。
- 目标达成后 `recordHerdSuccess` 立即进入 `result` 并结算；超时由 `tickChallenge(realSeconds)` 进入失败结算。
- 结算幂等：`finishChallenge` 对已结算 session 直接返回；`main.js` 用 `settledRunId === runId` 保护，避免同局重复并入永久图鉴/最高分。
- 输入门禁：`isInputEnabled` 只对 `freeRoam/challenge` 为真；`applyInputGate()` 调用 `controls.setEnabled()`，禁用时清 `keys`、`autoTarget`、`stuckTime`、指针标记。

### 开始界面与模式（第 4 章）

- 加载完成后显示主菜单（现有场景为背景的 DOM 叠层），含标题、副标题“看海放松是底色，惊鱼是玩法。”、自由巡航与 3分钟惊鱼挑战两个入口、操作说明与历史最高分。
- 自由巡航无倒计时（`remaining` 恒为 180 但不推进）；挑战设置 180 秒并显示倒计时、分数、已发现数、赶鱼状态、两条目标与初始提示；不自动完成任何目标。

### 挑战目标与发现状态分离（第 5 章）

- 永久图鉴 `codex`（`CODEX_STORAGE_KEY`）与每局 `runCodex` 完全独立；挑战的 `stepObservation(runCodex, …)` 不受永久图鉴已解锁影响，因此永久已解锁鱼种在新挑战仍可观察并计分。
- 本局发现进入 `session.discovered`（每种一次）；结算时 `mergeRunDiscoveries()` 只把新鱼种并入永久图鉴并持久化。
- 重开只清空 `runCodex` 与 `session`，不触碰永久图鉴。

### 计分、星级与最高分（第 6 章）

- 发现每种 100（每局每种一次；银光鱼双群仍只 1 次）、赶鱼成功 250、成功局剩余整秒 ×2；失败局保留发现/赶鱼已得分数但不发时间奖励（时间奖励只在 `finishChallenge` 成功时计算）。
- 星级阈值 350/550/750 集中定义。
- `bestOf` 只在成功且分数严格更高时更新；`haidao.challenge.v1` 独立键，`version/bestScore/bestStars/bestTime`；解析对损坏 JSON、类型错误、负值、超大值、缺失字段回退；localStorage 异常时以内存值继续游戏。

### 暂停、统一时间源与可见性（第 7 章）

- 新增 `simulationTime`；`advanceSimulation(dt)` 仅在 `isSimulationRunning(session)` 为真时推进，并统一驱动棕榈/浮标摆动、船、鱼群、水花、观察、赶鱼、`reef`、`atmosphere`、`ambientLife`、镜头、水面。
- 停顿时 `simulationTime` 不前进，所有时间驱动系统静止；恢复后从原 `simulationTime` 继续，不使用 `performance.now()` 造成跳变。
- 挑战倒计时用 rAF 真实经过秒（`wallDt`）推进，不受物理 `dt≤0.05` 限制；被渲染节流跳过的帧不消费 `lastWall`，避免倒计时变慢（这是开发中发现的真实缺陷并修复）。
- 暂停按钮 + `P` 切换 + `Escape`（图鉴打开时只关图鉴不暂停；关闭后 Escape 暂停；捕获阶段处理保证优先级）。
- 页面隐藏：模块级 `visibilitychange` 先暂停当前一局、清空输入/自动目标并停帧；恢复可见时帧循环重新驱动，但游戏保持 `paused`，由玩家主动继续。

### 真正重开（第 8 章）

- `startRun(mode)` / `resetRun()` 统一复位：船（`START_POSITION`、朝向、速度、转向速度、加速进度、roll/pitch、自动目标、`stuckTime`）、键盘、镜头距离与加速镜头偏移、鱼群 `reset()`（90 条全字段、锚点/停留、惊散群状态、`systemClock`、`herdSchoolId`、实例矩阵、`uTime`）、赶鱼状态（自由与挑战两份）、本局图鉴与发现、观察进度环、计时/分数/星级、昼夜 09:30 + 1× + 未暂停、水花与泡沫与尾迹、HUD。
- 永久图鉴与最高分不重置。

### 结算界面（第 9 章）

- 成功：挑战成功、最终分数、星级、本局发现数、赶鱼完成、完成耗时、剩余时间奖励、是否刷新最高分。
- 失败：挑战失败、最终分数、未完成目标（缺哪条列哪条）、已发现数、赶鱼状态，提供“再来一局”“返回自由巡航”。
- 暂停面板：继续游戏、重新开始、返回主菜单。

### 主循环调度（第 10 章）

- `frame()`：菜单/暂停/结算只渲染不推进模拟；自由巡航推进全部系统但无倒计时；挑战推进全部系统并用真实 rAF 时间推进 180 秒。
- 发现事件由 `stepObservation` 真实事件接入会话；赶鱼成功由 `updateHerd` 捕获的 `herd-success` 真实事件接入；结算统一走 `settleChallenge()`。

## 3. 测试与构建

- **`npm test`：328/328 通过**（基线 296 + 新增 32），0 fail/skip；输出 `.draft/R6A/test-output.txt`。
- **`npm run build` 成功**：`dist/assets/index-8pU3XBC-.js` **180.18 kB（gzip 64.38 kB）**、`index-pgT8KOVk.css` 10.33 kB；仅既有 chunk>500kB 提示；`.draft/R6A/build-output.txt`。
- **R5-P 296 项既有测试全部保留**：未删除/跳过/降低断言；`tests/ambient-life.test.js` 与 `tests/day-night.test.js` 只更新 `main.js` 接线源码守护（统一模拟时间、惰性帧循环），业务断言不变；赶鱼 15/8 鱼机器人阈值与 R5-P 真实物理对照均照旧通过。

### 新增测试覆盖（第 11.1 节逐项）

- `tests/game-session.test.js`（13 条）：初始菜单、自由巡航、挑战、180 秒计时、暂停冻结/恢复原模式、成功条件（缺一不可）、重复发现不重复计分、失败保留发现分、无发现只有赶鱼仍失败、时间奖励仅成功且整秒、星级阈值与钳制、结算后不可重复领奖、再来一局/返回自由巡航/返回菜单、结算幂等、纯函数无 DOM/storage 依赖。
- `tests/challenge-store.test.js`（6 条）：空存档、正常覆盖仅更高分、失败不覆盖、损坏/缺字段/错误类型/超大负值回退、保存容错、localStorage 抛错降级。
- `tests/game-ui.test.js`（4 条）：倒计时格式、星级与最高分格式、成功明细、失败未完成目标明细。
- `tests/game-flow.test.js`（4 条）：鱼群 90 条全字段 + 锚点 + 实例矩阵复位、连续 10 次复位不增 Mesh/保持材质、水花与泡沫 `reset()`、船状态可由 `START_POSITION` 重建。
- `tests/game-flow-source.test.js`（5 条）：统一模拟时间、暂停/恢复门禁清输入、可见性暂停、结算幂等与同帧兜底、菜单/HUD/结算 DOM 与样式、图鉴与暂停的 Escape 优先级、无新依赖。
- 时间奖励整秒用 `finishedRemaining` 计算。

## 4. 浏览器真实试玩与证据（第 11.2 节）

**条件**：可见 Chrome、1440×900 dpr1 High、生产构建、真实 CDP 键盘/鼠标事件、固定随机种子。原始记录：`docs/screenshots/r6a/gameplay-r6a.json`（19 步全 pass，`ok=true`，`consoleErrors=[]`）；截图见 `docs/screenshots/r6a/`。

| 步骤 | 真实操作 | 结果 |
|---|---|---|
| 01 | 加载后观察 | 主菜单显示，`state=menu`，输入禁用 |
| 02 | 点击“自由巡航” | `freeRoam`，菜单隐藏，输入开放 |
| 03 | 按住 W 1.2s | 船真实移动且 `remaining` 恒为 180（无倒计时） |
| 04–05 | P 暂停 → 点击“返回主菜单” | 暂停记住 `freeRoam`；回菜单输入禁用 |
| 06 | 点击“3分钟惊鱼挑战” | `challenge`，剩余约 180，90 条鱼 205 网格 |
| 07 | 真实等待 3 秒 | 倒计时按真实时间下降 |
| 08–09 | P 暂停后按住 W 1.5s | 暂停期间倒计时、船位、昼夜、鱼群状态全部不变 |
| 10 | P 继续 | 恢复 `challenge` |
| 11 | 真实点击撤离 → 等鱼群平静 → 低速靠近停留 | `stepObservation` 真实判定 2.5 秒后本局发现 1 种鱼（`codex.permanent` 仍为空） |
| 12 | 真实点击“赶鱼”按钮 + 按机器人策略点击水域 | 鱼群 13/15 入湾，真实 `herd-success`，立即成功结算 |
| 13 | 观察结算面板 | `result=success`，分数 488，1 星，最高分与永久图鉴写入 |
| 14–15 | 点击“再来一局”并观察 | 新局 `remaining≈180`、分数 0、本局发现 0、船回 (-30,35)、90 条鱼、锚点复位、昼夜 09:30、无残留输入/目标，永久图鉴保留 |
| 16 | 不做任何目标，真实等待 180 秒 | 超时自然失败结算 `result=failure`，保留发现分 100，最高分仍为 488 |
| 17 | 点击“返回自由巡航” | 进入 `freeRoam` |
| 18 | 连续切换/重开 10 次 | 网格恒 205、每局 90 条鱼、船 (-30,35)、`remaining=180`、赶鱼 idle、程序数恒定 52 |
| 19 | 刷新页面 | 仍为菜单，永久图鉴与最高分保留（localStorage 读取） |

**真实标签页切换**（`docs/screenshots/r6a/real-hidden-r6a.json`，`ok=true`）：打开第二个标签页把游戏页置于真实 hidden → 游戏 `paused`（`pausedFrom=challenge`）、输入清空、计时冻结；切回游戏页 → 帧循环恢复（帧数继续增长）但游戏仍为 `paused` 且倒计时不变；点击“继续游戏”按钮后计时与昼夜继续推进。

**图鉴/暂停按键优先级**（`docs/screenshots/r6a/probe7-keys.json`，`ok=true`）：图鉴打开时 Escape 只关闭图鉴且仍在 `challenge`；图鉴关闭后 Escape 暂停；暂停时 B 不打开图鉴；P 恢复。

## 5. 性能（第 11.3 节）

`docs/screenshots/r6a/perf-r6a.json`，可见 Edge、1440×900 dpr1 High、生产构建、每窗口 10 秒：

| 窗口 | FPS | 帧间隔 p95/max | >25ms 帧 | 主 Pass | 水下 Pass | programs |
|---|---|---|---|---|---|---|
| menu | 60.05 | 20.1 / 29 | 7 | 303 / 215,749 | 51 / 94,700 | 47 |
| challenge | 60.18 | 20.8 / 36 | 3 | 303 / 215,749 | 51 / 94,700 | 48 |
| paused | 60.17 | 17.6 / 28.8 | 2 | 303 / 215,749 | 51 / 94,700 | 48 |

- 三个复合/静帧状态均保持 60 FPS 量级，未因菜单/HUD/暂停产生明显退化；console 0；无新增 Pass/材质/依赖。
- 不足：25ms 级偶发帧（menu 7、challenge 3、paused 2）未定位根因，FPS 判据仍通过。

## 6. 独立审查

（待独立 Reviewer 结论后补入。）

## 7. 遗留与未验证

1. 挑战成功后的原有 20 秒停留与归队规则未删除，但在成功结算时场景已冻结，停留/归队不在结算画面中继续演示（保持既有规则代码不变，等待负责人确认是否符合预期）。
2. 星级阈值（350/550/750）为首版初始参数：真实试玩样本为 1 星（488 分）、失败局 100 分；未做多位真人/多轮数据分布校准，见遗留建议。
3. 25ms 级偶发帧来源未定位；仅桌面 1440×900 High，未验证移动端/真机/触控、Balanced/Mobile 档、>10s 连续长跑与录屏。
4. 赶鱼在浏览器内依赖真实点击的机器人策略；15/8 鱼成功率为 Node 机器人口径（R5-P 既有测试保持通过），非真人胜率统计。
5. 未验证：浏览器后台标签页长时间挂起（真实设备休眠）、多窗口同时打开游戏。
6. `gameplay-r6a.json` 中部分步骤的 `state` 字段记录了点击后瞬间的余量（如 `remaining` 略小于 180），属真实计时推进。

## 8. 验收对照

（待独立审查通过后补入最终结论与合并信息。）
