# R6-A 实施计划

## 基线与范围

- 基线：`main = origin/main = b1a5150ab7927d33391856244fb28d1422e60d0c`（2026-12-25 核对，工作区干净）。
- 分支：`feature/r6a-game-loop`。
- 只做 R6-A 完整一局闭环；不做音频、新鱼/新模型/新岛/新浅湾/经济/天气/迁移。

## 现有代码映射

| 文件 | 现状 | R6-A 处理 |
|---|---|---|
| `src/main.js` | `frame()` 用 `performance.now()/1000` 驱动鱼群/水花/尾迹/昼夜/环境/礁石/水面，`dt` 钳 ≤0.05；加载后直接 `startLoop()` | 引入 `simulationTime` 与 `advanceSimulation()`；按会话状态调度；挑战倒计时用真实 rAF 经过时间；输入门禁；页面隐藏暂停 |
| `src/game/gameplay.js` | `stepObservation()` 只看传入 codex；`stepHerd()` 产真实 `herd-success` | 挑战用独立本局 codex；永久图鉴单独合并 |
| `src/game/gameplay-ui.js` | B/Escape 面板、观察环、浅湾环、Toast，绑定固定 `codex`/`herd` | 改为可切换当前 codex/herd；保留全部现有功能 |
| `src/game/fish-school.js` | 内部 units/anchors/anchorHolds/splashState/systemClock/herdSchoolId，无 reset | 新增创建快照与 `reset()` |
| `src/game/splash-particles.js` | `getParticles()` 只返回存活 | 新增全量快照与 `reset()` |
| `src/game/wake-foam.js` | 粒子数组未暴露 | 新增 `reset()` |
| `src/game/controls.js` | 无输入门禁 | `setEnabled()`/`isInputEnabled()`，禁用时清 `keys`、不生成目标 |
| `src/game/atmosphere.js` | `setTimeOfDay/setSpeed/setPaused/update(time,dt)` | 新局复位于 09:30、1×、未暂停 |
| `src/game/boat-feedback.js` | `createWakeTrail()` 纯对象 | 重开时重建 |
| `index.html` / `src/styles.css` | 顶部 HUD/图鉴/赶鱼/提示/触控/loading | 新增主菜单、挑战 HUD、暂停、结算；沿用绿色半透明语言 |

## 新增模块

1. `src/game/game-session.js`：纯函数状态机（menu/freeRoam/challenge/paused/result），集中计分与星级阈值，`tick(dt)` 以真实经过秒推进 180 秒。
2. `src/game/challenge-store.js`：`haidao.challenge.v1`（version/bestScore/bestStars/bestTime）解析、保存、安全回退。
3. `src/game/game-ui.js`：菜单/挑战 HUD/暂停/结算 DOM 与事件。
4. `tests/game-session.test.js`、`tests/challenge-store.test.js`、`tests/game-flow.test.js`、`tests/fish-reset.test.js`。

## 状态与规则

- `menu → freeRoam`、`menu → challenge`、`freeRoam|challenge → paused → 原模式`、`challenge → result(success|failure)`、`result → challenge`、`result → freeRoam`、`result/paused → menu`。
- 挑战成功 = 本局至少发现 1 种鱼 且 真实 `herd-success`；180 秒耗尽未全部达成 = 失败。
- 计分：发现每新种 100（每局每种一次）、赶鱼成功 250、成功局剩余整秒 ×2；失败不发赶鱼/时间分，保留已得发现分。
- 星级：350/550/750 分。
- 最高分只在成功且高于历史时覆盖。

## 复位清单

船（位置/朝向/速度/转向/加速进度/roll/pitch/autoTarget/stuckTime/镜头距离/加速镜头偏移）、键盘与自动目标、鱼群 90 条全部状态与锚点/停留/惊散/系统时钟/实例矩阵、赶鱼状态、本局图鉴与发现列表、观察环、计时/分数/星级、昼夜 09:30/1×/未暂停、水花与泡沫与尾迹、HUD 文本。永久图鉴与最高分不重置。

## 风险

| 风险 | 处理 |
|---|---|
| 本局与永久图鉴互相覆盖 | 两个独立状态，本局成功时只并入新鱼种 |
| 暂停后仍推进 | 所有动画/模拟使用 `simulationTime`，冻结时不推进 |
| 恢复跳变 | 不用 `performance.now()` 作模拟时间 |
| 重开残留 | 逐系统 `reset()` + 快照对比测试 |
| 既有测试 | 296 条不删不改断言；新增测试覆盖 |
| 性能 | 菜单/HUD 纯 DOM，不新增 Pass/材质/依赖 |
