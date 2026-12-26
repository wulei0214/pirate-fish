# PIRATE-FISH-R6-A 交付报告：完整游戏一局闭环

## 0. 基线与提交

- **实际基线**：`main` = `origin/main` = `b1a5150ab7927d33391856244fb28d1422e60d0c`（2026-12-25 核对，工作区干净；与任务书基线一致，远端未前进）。
- **开发分支**：`feature/r6a-game-loop`。
- **提交链**：
  - `66f206d` `feat(session): 游戏会话状态机、挑战计分与最高分存档 (R6-A)`
  - `1f08d3f` `feat(game-loop): 会话状态机、菜单/挑战/暂停/结算、统一模拟时间与完整复位 (R6-A)`
  - `617575d` `fix(ui): Escape 优先关闭图鉴、暂停时忽略图鉴快捷键`
  - `898d097` `test(ui): 同步 Escape 优先关闭图鉴的源码断言`
  - `620b32e` `fix(session): 本局发现即合入永久图鉴、先赶鱼后发现立即结算、失败局不发赶鱼分 (R6-A 审查整改)`
- **最终构建**：`dist/assets/index-wUXoP5xk.js` **180.36 kB（gzip 64.46 kB）**、`index-pgT8KOVk.css` 10.33 kB；所有入库浏览器证据均采集自该构建。
- **范围**：只做 R6-A；无音频、新鱼种/模型/岛屿/浅湾、经济、升级、天气、迁移、新依赖、UI 框架。

## 1. 文件与实现

| 文件 | 类型 | 说明 |
|---|---|---|
| `src/game/game-session.js` | 新增纯函数 | 五态状态机、计分/星级参数、180 秒计时、成功/失败判定、计分幂等；不引 THREE/DOM/storage |
| `src/game/challenge-store.js` | 新增纯函数 | `haidao.challenge.v1` 的解析/保存/最佳成绩更新与健壮回退 |
| `src/game/game-ui.js` | 新增 DOM | 主菜单、挑战 HUD、暂停面板、结算面板与格式化纯函数 |
| `src/main.js` | 修改 | 会话调度、`simulationTime`、`advanceSimulation`、`settleChallenge`、`startRun/resetRun`、输入门禁、可见性处理、惰性帧循环 |
| `src/game/gameplay-ui.js` | 修改 | `herd` 可传函数；新增 `observationCodex`（图鉴行读永久收藏，观察环读当前模式状态）；覆层打开时忽略 B；Escape 关图鉴并阻止冒泡 |
| `src/game/controls.js` | 修改 | `setEnabled/isInputEnabled`；禁用时清 `keys` 与自动目标，忽略键盘/点击/滚轮 |
| `src/game/fish-school.js` | 修改 | 创建快照 + `reset()`：90 条鱼 16 个字段、实例矩阵、锚点/停留、惊散群状态、`systemClock`、`herdSchoolId`、`uTime` |
| `src/game/splash-particles.js` | 修改 | `reset()` 清空粒子与统计 |
| `src/game/wake-foam.js` | 修改 | `reset()` 清空粒子池与时间基准 |
| `index.html` / `src/styles.css` | 修改 | 菜单、底部挑战 HUD、暂停/结算面板、右侧暂停按钮 |
| `tests/*` | 新增/更新 | 见 §3 |

### 关键规则落实

- **状态与暂停**：`pauseSession` 记 `resumedMode`，`resumeSession` 精确恢复；输入只对 `freeRoam/challenge` 开放。
- **挑战目标**：成功 = 本局发现 ≥1 种 且 真实 `herd-success`；失败 = 180 秒耗尽未全达成。两条路径进入 `result`：
  - 目标全达成（先发现后赶鱼，或**先赶鱼后发现**）→ 立即成功结算；
  - 超时未全达成 → 失败结算。
- **永久图鉴与本局发现分离**：挑战的观察用独立 `runCodex`（永久已解锁鱼种也能重新观察计分）；本局发现当场用 `mergeRunDiscoveries()` 合并进永久图鉴并持久化（只增不减，不重复）；图鉴面板展示永久收藏，观察环用当前模式的 `observationCodex`；重开只清 `runCodex`。
- **计分**：发现每种 100（每局一次）、真实赶鱼成功 250、成功局剩余整秒 ×2（`floor(remaining)`）。
  - 失败局最终分数 = 已发现鱼种数 × 100（**不发赶鱼分与剩余时间分**）。
  - 完成耗时 / `bestTime` = 整局挑战 elapsed（赶鱼阶段用时单存 `herdElapsed`）。
- **最高分**：仅成功且严格更高分才覆盖；`haidao.challenge.v1` 独立键；损坏/缺字段/负值/超大/无存储均安全回退。
  - **勘误（R6-A 终审整改，2026-12-26）**：本行只对 `bestScore/bestStars` 成立。`bestTime` 是与最高分**独立**的另一条记录 = 所有成功挑战中最短的整局完成时间：分数更低或持平但完成更快的局也会刷新它；分数更高但更慢的局只刷新最高分、保留历史更快时间。以 [R6A-POST 交付报告](R6A-POST交付报告.md) §1「存档语义」为准。
- **统一模拟时间**：`advanceSimulation(dt)` 仅在 `isSimulationRunning` 时 `simulationTime += dt`；棕榈/浮标/船/鱼/水花/观察/赶鱼/礁石/昼夜/环境生物/镜头/水面全部用同一 `t`；没有任何系统再读墙钟。
- **挑战倒计时**：用 rAF 真实经过秒 `wallDt`；渲染节流跳过的帧不消费 `lastWall`（开发中发现并修复的计时变慢缺陷）。
- **可见性**：模块级 `visibilitychange` 先 `pauseRun()`（清输入/自动目标）再停帧；可见时 `ensureFrameLoop()?.resume()` 恢复帧循环，但游戏保持 `paused` 由玩家继续。帧循环可自愈：`ensureFrameLoop()` 复用同一实例，不再每帧重建。
- **重开**：`startRun()` 统一复位船、输入、鱼群、锚点、赶鱼状态、本局图鉴、计时/分数、镜头、水花、泡沫、尾迹、昼夜 09:30/1×/未暂停、HUD；不重建 Mesh/Material。
  - **补充（R6-A 终审整改，2026-12-26）**：`startRun()` 现在同时调用 `resetCodexObservation(codex)`，清掉自由巡航上一局的观察进度与当前目标（`codex.progress / targetSchoolId / targetSpeciesId`）；永久图鉴 `codex.discovered` 与存档 `haidao.codex.v1` 不动。此前自由巡航的观察进度会跨局累计。

## 2. 审查意见的处理（reviewer-r6a 首轮 → 整改）

| 编号 | 首轮问题 | 处理 |
|---|---|---|
| B-1 | 挑战计分写 `session.discovered`，图鉴行读 `runCodex`，两套状态未对齐 | 发现事件：`recordDiscovery` + 防御性同步 `runCodex.discovered` + `mergeRunDiscoveries` 立即合并永久；图鉴面板/按钮/`rows` 改读永久 `codex`，观察环/进度读 `activeCodex`；`getCodexState` 增加 `permanent/runDiscovered`。 |
| B-2 | 先赶鱼成功后才发现鱼种不结算（要等 180 秒且无时间奖励） | `recordDiscovery` 在 `herdSuccess` 为真时立即 `finishChallenge`；新增 2 条单测（先赶鱼后发现 / 正常顺序）。 |
| B-3 | 新增源码测试在并发下偶发失败 | `game-flow-source.test.js` 改为 `sliceBetween` 解析关键函数体，去掉跨行距离正则；全量连续 10 轮 331/331，`--test-concurrency=1` 一次 331/331。 |
| B-4 | 完成耗时/bestTime 语义 | 已修并提交：`finishedElapsed` = 整局 elapsed，`herdElapsed` 单存；证据 `bestTime=116`（180−63.74≈116.26）。 |
| B-5 | `backToMenu` 不清本局字段 | `backToMenu` 调用 `resetRunFields`；新增单测。 |
| B-6 | 失败局保留赶鱼 250 分 | 失败分支 `score = discovered.length × 100`；更新断言并新增“仅赶鱼无发现 → 失败 0 分”断言。 |
| WARN-1 | D19 丢失“对象先于首帧”保护 | 恢复为“`atmosphere` 先于 `start()` 内首个 `renderFrame()` 创建”。 |
| 其他 | 12/13 截图同帧、隐藏证据属旧构建、blur 不暂停 | 证据已用最终构建重采；隐藏证据重采于 `index-wUXoP5xk.js`；blur 不暂停符合任务书（只要求标签页隐藏）。 |

## 3. 测试与构建

- **`npm test`：331/331 通过**（基线 296 + 新增 35），0 fail/skip；稳定性：连续 10 轮全量 331/331、`--test-concurrency=1` 一次 331/331（`.draft/R6A/stability.txt`）。
- **`npm run build` 成功**：`index-wUXoP5xk.js` 180.36 kB，gzip 64.46 kB；只有既有 chunk>500kB 提示。
- **R5-P 296 项保留**：未删/跳过/降低阈值；仅 2 个既有文件的 `main.js` 接线源码守护随新架构更新（`ambient-life` O6/O9、`day-night` D19），业务断言不变；赶鱼 15/8 鱼阈值与 R5-P 真实物理对照照旧通过。
- **新增测试 35 条**：
  - `game-session.test.js`（16）：状态机、计时、暂停恢复原模式、成功/失败条件、重复发现、失败保留发现分、仅赶鱼无发现失败 0 分、先赶鱼后发现立即结算、时间奖励整秒、星级边界、结算幂等（含二次 `finishChallenge` 不重复发奖）、backToMenu 清空、纯函数依赖；
  - `challenge-store.test.js`（6）：空/正常/更高/失败不覆盖/脏数据/存储异常；
  - `game-ui.test.js`（4）：倒计时、星级/最高分、成功明细、失败未完成目标；
  - `game-flow.test.js`（4）：90 条鱼全字段+锚点+实例矩阵复位、10 次复位不增 Mesh、水花/泡沫 reset、船状态重建；
  - `game-flow-source.test.js`（6）：统一模拟时间与冻结门禁、发现/计分/图鉴三方一致与即时合并、输入门禁、P/Escape 优先级与捕获阶段、DOM 面板、样式与无新依赖。

## 4. 浏览器真实试玩（第 11.2 节）

**条件**：可见 Chrome、1440×900 dpr1 High、生产构建 `index-wUXoP5xk.js`、真实 CDP 键盘/鼠标、固定随机种子。原始记录 `docs/screenshots/r6a/gameplay-r6a.json`（19 步全 pass、`ok=true`、`consoleErrors=[]`）与 11 张 PNG。

| 步骤 | 真实操作 | 结果 |
|---|---|---|
| 01–03 | 观察主菜单 → 点“自由巡航” → 按住 W | 菜单正常、输入禁用；进入 `freeRoam`；船真实移动且 `remaining` 恒 180 |
| 04–05 | P 暂停 → 点“返回主菜单” | 暂停记住 `freeRoam`；回菜单输入禁用 |
| 06 | 点“3分钟惊鱼挑战” | `challenge`，剩余 ≈180，90 条鱼 |
| 07 | 等待 3 秒 | 倒计时按真实时间下降 |
| 08–09 | P 暂停后按住 W 1.5s | 计时、船位、昼夜、鱼群状态逐字段不变 |
| 10 | P 继续 | 回到 `challenge` |
| 11 | 开局原地等待（§5.3：出生点距 0 号鱼群 9.49u ≤10u） | 约 2.5 秒后 `stepObservation` 真实发现银光鱼；本局/计分/图鉴行/永久收藏一致（`permanent=['silver']`） |
| 12 | 真实点“赶鱼”按钮 + 按既有机器人策略点击水域 | 鱼群 12/15 入湾，真实 `herd-success`，立即成功结算 |
| 13 | 观察结算面板 | `result=success`、分数 **476**、**1 星**、最高分 `{bestScore:476,bestStars:1,bestTime:116}`（116 = 180−63.73）、永久图鉴保留 |
| 14–15 | 点“再来一局” | 新局余量 ≈180、分数 0、本局发现 0、船回 (-30,35)、90 条鱼、锚点复位、赶鱼 idle、昼夜 09:30、无残留输入/目标；永久图鉴保留 |
| 16 | 不做目标，真实等 180 秒 | 自然超时失败：`result=failure`、分数 100（仅发现分）、`herd=false`、最高分仍 476 |
| 17 | 点“返回自由巡航” | 进入 `freeRoam` |
| 18 | 连切/重开 10 次 | 网格恒 205、每局 90 鱼、船 (-30,35)、`remaining` 满值附近、赶鱼 idle、程序数恒 52 |
| 19 | 刷新 | 仍为菜单，永久图鉴与最高分保留 |

**真实标签页切换**（`docs/screenshots/r6a/real-hidden-r6a.json`，`ok=true`）：开第二个标签页把游戏页真实置为 hidden → 游戏 `paused`（`pausedFrom=challenge`）、输入清空、计时冻结；切回可见 → 帧循环恢复（101→309 帧）但游戏仍在 `paused`、倒计时不变；点击“继续游戏”后计时恢复。隐藏瞬间 `remaining 178.4999 → 178.4833`、帧 101→102 为隐藏生效前最后一帧。

**图鉴/暂停按键优先级**（`docs/screenshots/r6a/probe7-keys.json`，`ok=true`）：图鉴开时 Escape 只关图鉴仍在 `challenge`；图鉴关后 Escape 暂停；暂停时 B 不打开图鉴；P 恢复。

## 5. 性能

`docs/screenshots/r6a/perf-r6a.json`，可见 Edge、1440×900 dpr1 High、`index-wUXoP5xk.js`，每窗口 10 秒：

| 窗口 | FPS | 帧间隔 p95 / max | >25ms | 主 Pass calls/tris | 水下 calls/tris | programs |
|---|---|---|---|---|---|---|
| menu | 60.10 | 16.8 / 17.2 | 0 | 303 / 215,749 | 51 / 94,552 | 47 |
| challenge | 60.15 | 16.8 / 25.0 | 0 | 303 / 215,749 | 51 / 94,552 | 48 |
| paused | 60.10 | 16.8 / 17.3 | 0 | 303 / 215,749 | 51 / 94,552 | 48 |

- 三个状态均 60 FPS 量级，无 25ms 以上帧，console 0；无新增 Pass/材质/依赖。

## 6. 遗留与未验证

1. 挑战成功结算后，原有 20 秒停留与归队规则保留在代码里但不在结算画面演示（场景冻结）；与任务书“结算冻结场景”一致，未删规则。
2. 星级阈值 350/550/750 为任务书初始值：样本 1 星 476 分、失败 100/0 分；未做多位真人多轮分布校准（任务书要求“至少一次真实玩家或等价人工操控试玩记录”——本阶段以真实键鼠操作完成，但真人主观手感未评估）。
3. 赶鱼在浏览器内用点击水域的机器人策略（与 `tests/herd.test.js` 同一套 approach/push 策略）；真人胜率与 2 分钟内的操作节奏未统计。
4. 仅桌面 1440×900 High；未验证移动端/真机/触控、Balanced/Mobile 档、>10s 长跑、录屏、多标签页同时打开同一游戏。
5. `dist` 在审查期间曾被 Reviewer 重建；最终已由 Lead 重新构建并统一为 `index-wUXoP5xk.js`，所有证据来自该产物。
6. 调试接口（`window.__pirateGame` 的 `pauseGame/resumeGame/restartGame/startChallengeMode/resetRun` 等）随生产构建暴露，沿用既有做法，未在本阶段收紧。

## 7. 独立审查

- **首轮**（reviewer-r6a，对象 `1f08d3f → 898d097` + 未提交改动）：逐章 3 WARN｜4 PASS｜5 FAIL｜6 WARN｜7 PASS｜8 PASS｜9 PASS｜10 PASS｜11 WARN｜13 PASS；结论“不阻塞合并但 6 个必须处理项”。报告 `.draft/R6A/review/审查报告.md`。
- Lead 整改提交 `620b32e`（B-1/B-2/B-3/B-5/B-6 + WARN-1）。
- **复审结论：PASS，无阻塞项，可合并**（对象 `c9c69fd`；报告 `.draft/R6A/review/复审报告.md`）。独立复跑 `npm test` 331/331、全量并发 10 轮 10/10、单跑 `game-flow-source.test.js` 6/6；`npm run build` 产物与证据 `scriptSrc` 同为 `index-wUXoP5xk.js`；浏览器探针改用起点原地等待后，B-1 五方（`discovered/score/runDiscovered/permanent/rows`）一致。
- 逐项：B-1～B-6 与 WARN-1 全部 PASS（细节：永久预置 silver 仍可被观察并计分；先赶鱼后发现立即结算 `remaining 170/bonus 340/score 690`；失败局仅赶鱼 → 0 分、发现 2 种 → 200 分；`backToMenu` 字段全清；观察规则时间线 0.53→惊散归零→重新累积→发现）；第 3/4/5/6/7/8/9/10/11/13 章全 PASS。
- 复审遗留（非阻塞）：观察进度会被鱼群惊散清零（R5-P 既有规则，建议 HUD 提示）；真实窗口失焦也会触发自动暂停（自动化取证须先抬窗）；调试口随生产发布；`r6a-12-herd.png` 与 `r6a-13-success.png` 仍是同一帧；`getCodexState().rows` 现恒为永久收藏，判断本局发现请用 `runDiscovered`。

## 8. 验收对照

| 编号 | 验收内容 | 结果 | 依据 |
|---|---|---|---|
| R6A-01 | 会话状态机五态、暂停恢复原模式、输入门禁 | PASS | `game-session.test.js`、`game-flow-source.test.js`、浏览器 01–10 |
| R6A-02 | 开始界面两模式、自由巡航无倒计时、挑战 180 秒 | PASS | 浏览器 01–07、`game-ui.js` |
| R6A-03 | 两个主要目标真实完成、不自动完成 | PASS | 浏览器 11–16、单测 |
| R6A-04 | 永久图鉴与本局发现分离；永久已解锁可再观察；即时合并 | PASS | 浏览器 11/14/16/19、单测、源码 |
| R6A-05 | 计分 100/250/2、失败不发赶鱼/时间分、星级 350/550/750 | PASS | 单测、浏览器 13/16 |
| R6A-06 | 最高分 `haidao.challenge.v1` 健壮性 | PASS | `challenge-store.test.js`、浏览器 13/16/19 |
| R6A-07 | 暂停冻结全部系统、统一模拟时间、隐藏自动暂停 | PASS | 浏览器 09、真实切页证据、源码 |
| R6A-08 | 完整重开（船/鱼 90/锚点/赶鱼/图鉴/计时/昼夜/粒子） | PASS | `game-flow.test.js`、浏览器 14/15/18 |
| R6A-09 | 结算界面成功/失败明细与操作 | PASS | `game-ui.test.js`、截图 12/13/16 |
| R6A-10 | 主循环按会话调度 | PASS | 源码、浏览器 01–10 |
| R6A-11 | 331 项测试通过、构建成功、R5-P 不降级 | PASS | 331/331（10 轮稳定、串行一次）、build |
| R6A-12 | 真实浏览器证据与性能 | PASS | 19 步 + 切页 + 按键 JSON，3 状态 60 FPS |
| R6A-13 | 禁止事项（音频/新内容/依赖/迁移） | PASS | `package.json` 0 改动、无新资产/音频 |

## 9. 独立复审与合并

- 复审：**PASS，无阻塞项**（reviewer-r6a，`.draft/R6A/review/复审报告.md`）。
- 合并方式：**ff-only 快进** `feature/r6a-game-loop` → `main`（`b1a5150..c9c69fd`），无 merge commit、无冲突、无 force push。
- 推送：`git push origin main` → `b1a5150..c9c69fd main -> main`；功能分支 `feature/r6a-game-loop` 同时推送。
- 合并后在 `main` 复跑：`npm test` 331/331、`npm run build` 成功（`index-wUXoP5xk.js` 180.36 kB）。
- **最终 `main` = `origin/main` = `c9c69fd9b06994fd4555cc0ca70ca122a5b994d9`**；工作区干净；阶段结束，未启动 R6-B/R6-C。
