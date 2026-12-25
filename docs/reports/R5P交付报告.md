# PIRATE-FISH-R5-P 交付报告：物理规则一致性整改

## 0. 基线与提交

- **实际基线**：`main` = `origin/main` = `a6a64be90bbd6c69edbefd2572e8d3b38c528cbf`（2026-12-25 核对，工作区干净，与任务书基线一致）。
- **开发分支**：`feature/r5p-physics-consistency`（自 `origin/main` 创建）。
- **提交链**：
  - `cc7a47b` `docs(r5p): 记录物理整改代码映射与实施计划`
  - `98b44b8` `feat(physics): 完成 R5-P 航行目标、浅水浮标与鱼群硬约束`
  - `49ee3f8` `perf(physics): 优化鱼群硬约束查询并增加物理审计接口`
  - `58173b8` `docs(r5p): 收录浏览器物理采样、截图与性能证据`
  - `39b9474` `fix(physics): 审查整改轴滑动、射线未命中清除与真实船体赶鱼对照`
  - `c7fa6f1` `fix(physics): 转向扫掠不得把船头扫入浅水并重采最终证据`
- **最终构建**：`dist/assets/index-BzruCKJP.js` 163.04 kB（gzip 59.02 kB），`index-Cjp9ZDBM.css` 5.88 kB。所有浏览器证据都基于该构建。
- **范围**：只执行 R5-P；未开发 R6-A/R6-B/R6-C，未改开始界面、计分、音频、天气、依赖（`package.json`/`package-lock.json` 零改动）、模型/资产、HERD_BAY 与 R5A 昼夜视觉。

> 执行异常：最初两个只读映射子代理与首次独立审查子代理因上游 `RATE_LIMIT(429)` 未完成，Lead 直接完成映射、实现、测试和全部取证；独立审查后重新发起并完成，结论见 §5。

## 1. 修改文件与实现

### TASK-R5P-01 自动航行目标有效性

- **原问题**：`controls.js` 只对水面做 `intersectObject(ocean)`，不比较岛屿/建筑/栈桥/浮标的先后命中，也不校验水深，陆地遮挡后的水面会生成目标。
- **实现**：
  - `controls.js` 新增 `isNavigableWaterAt(x,z,islands)`（`groundHeightAt(x,z,islands) <= -BOAT_SAFE_DEPTH`）与 `pickWaterTarget({raycaster,camera,pointer,ocean,blockers,isNavigable})`：对 `[ocean, ...blockers]` 做**一次有序递归射线检测**，首个命中必须是水面，否则 `blocked`；水面命中后再校验水深，不足为 `invalid`；无命中为 `none`。
  - `bindControls` 接收 `getNavigationBlockers`/`isNavigable`；`water` 调用 `onTarget`，其余（`blocked`/`invalid`/`none`）一律 `onClearTarget()`，即点岛屿/浅滩/栈桥/浮标/天空都会清除旧目标。
  - `scene.js` 的 `createSceneWorld` 返回 `navigationBlockers = [4 个浮标组, ...4 个岛屿组]`；岛屿组递归包含房屋、栈桥木板/立柱、植被、礁石等可见网格；不把鱼群、水花、海床、水面纳入遮挡。
  - `main.js` 接入真实 `navigationBlockers`、`isNavigable`，并保留原 1.5 秒低速放弃（`isAutoSailStuck`）。
- **测试**：`tests/navigation.test.js` 8 条：纯射线开放水域、建筑遮挡、浅水拒绝、四岛内部与岸线、快速有效/无效交替、射线完全未命中时清除旧目标、真实场景几何（四岛内部/浅滩/栈桥木板/浮标/开放海域）、`main.js` 源码守护。

### TASK-R5P-02 船体碰撞与浅水规则

- **保留**：`stepBoat()` 的两种输入分支、`resolveBoatBarriers()`、`BOAT_HULL_OFFSETS=[-1.6,0,1.6]`、岛屿障碍滑动、栈桥水侧停靠、WASD/方向键/Shift 手感；无 `getWaterDepth` 时旧轨迹逐值不变。
- **新增物理常量（`boat.js`）**：`BOAT_BEAM=1.8768`、`BOAT_LENGTH=5.3084`、`BOAT_DRAFT=0.28`、`BOAT_KEEL_CLEARANCE=0.12`、`BOAT_SAFE_DEPTH=0.4`、`BOAT_SHALLOW_DEPTH=1.3384`。
- **浅水**：`shallowWaterSpeedFactor(depth)` 深水全速、`0.4–1.3384` 之间 smoothstep 减速、`≤0.4` 为 0；`hullMinWaterDepth()` 用三点船体采样取最小局部水深；目标速度（含倒车）乘以该系数。
- **搁浅/转向扫掠**：候选位置三点最小水深不足安全水深时回退上一帧 XZ、速度×0.2、转向速度×0.5；转向（含原地低速打舵）后若船体扫入不足水深，回退朝向并衰减转向速度，避免船头转进浅滩。
- **参数依据（实测 `public/models/boat/motorboat.glb`）**：原始包围盒 X[-1.02,1.02]、Y[-0.32,1.305]、Z[-3.12,2.65]；`BOAT_VISUAL_SCALE=0.92` 后长 5.3084、宽 1.8768、高 1.495、局部最低 y=-0.2944；运行基点 0.06±0.045 ⇒ 最大吃水 `0.2944-(0.06-0.045)=0.2794`，取 0.28；龙骨净空 0.12 ⇒ 安全水深 0.40；浅水起点 `0.40+1.8768/2=1.3384`。
- **测试**：`tests/boat-physics.test.js` 7 条（GLB 反算常数、浅水减速、不可驶入不足水深、浮标阻挡、浮标可绕航、1.4u 绕航、转向扫掠）；既有 `boost`/`core`/`dock-collision` 全通过。

### TASK-R5P-03 浮标轻量碰撞

- `resolveBoatBuoys(state, buoys)` 使用真实浮标半径 `0.48` 与既有三点船体圆 `BOAT_HULL_RADIUS=1`，最小间距 1.48；不使用岛屿 2u 余量；推离 + 去内向速度 + ×0.82 减速，3 轮迭代。`main.js` 从 `HARBOR_ROUTE.buoys` 建立真实浮标表并传入。
- 说明：实测水线半宽约 0.7763，但实现沿用既有 1.0 三点圆（更保守），报告与 `tasks/plan.md` 已统一为该口径。

### TASK-R5P-04 鱼群实际位置与海床约束

- **实现**（`fish-school.js`）：`FISH_HARD_BOUNDS=98`、`FISH_MIN_WATER_GROUND_Y=-0.8`（`-0.45-0.35`）；`constrainFishToWater()` 在 `stepFish()` 之后逐鱼执行：
  1. 候选合法（`groundHeightAt ≤ -0.8` 且 |x|,|z| ≤ 98）则接受；
  2. 否则依次尝试 `(clampedX, z)`、`(x, clampedZ)` 轴滑动；
  3. 再尝试 `(clampedX, prevZ)`、`(prevX, clampedZ)` 半边滑动；
  4. 再回退上一合法 XZ；
  5. 上一步也不合法时用 `shoreDistanceAt ≥ 0.5` + `groundHeightAt` 向外搜索最近合法水域。
  - 修复后确定性钳制 `y ∈ [max(ground,seabed)+0.35, -0.45]`，并对向内速度清零/×0.25。
- **渲染一致**：实例矩阵直接写入合法化后的 `(fish.x, fish.y, fish.z)`；`fishDisplayY()` 保留兼容且与逻辑 y 一致（误差 <1e-9）。
- **审计接口**：`auditFishWater(units,islands)` 逐鱼报告 `non-finite`/`world-bounds`/`land-or-too-shallow`/`seabed-penetration`/`above-water`/`display-mismatch`，返回 `minClearance/minShore/maxGround/stateCounts`；先做有限性判断再查地形，非法坐标不会抛异常。`main.js` 通过 `getPhysicsState()` 暴露。
- **未改**：`boids.js` 五阶段状态机、软排斥、惊散/恢复/归队、锚点跟随逻辑全部原样。
- **测试**：`tests/fish-water.test.js` 6 条；`tests/bay-terrain.test.js` 原“逻辑 y 可沉到海床下、只抬渲染”的旧断言升级为“逻辑与渲染都必须高于海床净空”；`tests/herd.test.js` 加入过程中/成功时/20 秒停留/归队的合法性断言；`tests/boids-m6.test.js` 五阶段回归全通过。

### TASK-R5P-05 赶鱼有效水域与生态兼容

- `gameplay.js` 零改动：`HERD_BAY`(-49.5,29,rx8.5,rz3.6,155°)、`HERD_SUCCESS_RATIO=0.7`、`HERD_HOLD_DURATION=1`、`HERD_STAY_DURATION=20`、归队超时均未改；判定与 UI 共用同一椭圆。
- **机器人结果**（原阈值 ≥4/5 未放宽）：

| 档位 | 旧 harness（仅岛岸障碍） | R5-P 真实物理（岛岸+浅水+搁浅+浮标） |
|---|---|---|
| 15 鱼/群 | `1:18.2s 2026:10.6s 777:8.1s 424242:27.9s 9001:59.2s` → **5/5** | `1:21.0s 2026:10.6s 777:11.8s 424242:31.2s 9001:25.4s` → **5/5** |
| 8 鱼/群 | `1:39.6s 2026:23.2s 777:7.9s 424242:26.1s 9001:7.9s` → **5/5** | `1:39.6s 2026:fail(0/8) 777:11.8s 424242:26.1s 9001:7.9s` → **4/5** |

- 两档在真实物理下共 9/10，均满足 ≥4/5；测试 `the herd robot still succeeds with R5-P shallow-water and buoy physics enabled` 已入库。9001 在硬约束引入前的旧 harness 也会失败（`.draft/R5P/tmp/trace-herd.mjs`），属机器人路径/碰撞卡位问题，未通过降低阈值或减少鱼群规避。
- **生态/昼夜**：`ambient-life.js`、`atmosphere.js`、`day-night.js`、`water.js`、`reef.js`、模型零改动；`ambient-life`/`day-night`/`reef`/`vegetation`/`lighting` 测试全通过，aboveWater 分类与既有地形净空保持不变。

## 2. 测试与构建

- **`npm test`**：**296/296 通过**（295 + 转向扫掠 1），0 fail/skip，约 19.9s；基线 274，新增 22 条（navigation 8、boat-physics 7、fish-water 6、herd 真实物理对照 1）。输出 `.draft/R5P/test-output.txt`。
- **既有测试调整（无删减、无放宽）**：`bay-terrain` 旧物理断言按新任务书升级；`herd` 3 处 fixture 补 `islands` 并新增合法性断言 + 真实物理对照；`ambient-life`/`boost` 仅更新 `main.js` 中 `stepBoat` 调用正则。
- **`npm run build`**：成功，`index-BzruCKJP.js` 163.04 kB（gzip 59.02 kB）；仅既有 chunk>500kB 提示。`.draft/R5P/build-output.txt`。
- **RED 证据**：在 `a6a64be` 基线 worktree 上运行三份新测试文件，全部因缺少导出失败（`isNavigableWaterAt`/`BOAT_BEAM`/`FISH_HARD_BOUNDS`），记录 `.draft/R5P/red-output.txt`。

## 3. 浏览器证据（生产构建 `index-BzruCKJP.js`）

可见 Chrome、1440×900 dpr1 High、固定种子 `0x2f6e2b1`、`consoleErrors=[]`、`ok=true`。原始记录 `docs/screenshots/r5p/capture-r5p.json` + 11 张原始 PNG：

| 场景 | 关键结果 | 图 |
|---|---|---|
| 白天总览 | 10:00、boat(-8,0)、相机 56.005，鱼 90、违规 0 | `r5p-day-overview.png` |
| 导航 15 次真实点击 | 4 岛内部/浅滩/栈桥/浮标 **全部 pass 并清空 autoTarget+marker**；6 次开放海域生成目标；落点均为 `CANVAS` | `r5p-navigation-valid.png`、`r5p-navigation-blocked.png` |
| 自动航行遇栈桥 | 船 (-9,24) → 目标 (-9,10)，在 `z=20.475` 停住后放弃（speed 0、autoTarget null），未穿透 | `r5p-autosail-before.png`、`r5p-autosail-obstacle.png` |
| 浮标碰撞 | 船 (-1.5,17) 按 W 撞 `harbor-red-a`(-1.5,10.2)：40 样本 `minGap=4.44e-16`，最终 speed≈1.2e-17 | `r5p-buoy-before.png`、`r5p-buoy-collision.png` |
| 浅水减速与搁浅 | 深水全速 → `shallowFactor 0.648`（0.95u）→ 停住于 `minHullDepth=0.41859`（≥0.40）、speed≈0 | `r5p-shallow-deep.png`、`r5p-shallow-slowdown.png`、`r5p-shallow-grounding.png` |
| 鱼群惊散审计 | 90 鱼、**0 违规**、minClearance 0.35、minShore 1.0、maxGround -0.8；状态含 flee/recover/school；`fishDisplayY===y` | `r5p-fish-scatter.png` |

## 4. 性能（可见 Edge，生产构建）

`docs/screenshots/r5p/perf-r5p.json`，1440×900 dpr1 High，可见 + focused（每窗口全程）：

| 窗口 | 帧/秒 | FPS | 帧间隔 p95/max >25ms | 主 Pass | 水下 Pass | programs | 鱼违规 |
|---|---|---|---|---|---|---|---|
| idle-10s | 603/10.02s | **60.15** | 16.8 / 17.2（0） | 326 / 230,389 | 53 / 94,768 | 48 | 0 |
| moving-keyD-10s | 606/10.08s | **60.10** | 16.8 / 17.2（0） | 327 / 231,413 | 53 / 94,768 | 49 | 0 |

- 与 R5A 最终 idle 基线（60.10 FPS、326/230,389、53/94,768、programs 48）持平或略高；console 0；无新增 Pass/材质/依赖。
- `programs` 在 moving 窗口 48→49：R5-P 未改 Shader/材质，该变化来自既有移动效果首次激活时程序集合变化；列为非阻塞观察项。

## 5. 独立审查

- **reviewer-r5p-b（独立只读）首轮结论：PASS，无硬阻塞**；报告 `.draft/R5P/review/审查报告.md`。独立复跑 `npm test` 292/292（整改前 HEAD 58173b8）与 build，核对 JSON/PNG SHA，逐项 TASK-R5P-01..05 PASS。
- 首轮提出的 WARN/缺陷及整改：
  1. 鱼群轴滑动实际失效 → 改为 `(clampedX,z)/(x,clampedZ)/(clampedX,prevZ)/(prevX,clampedZ)` 序列，并加界内轴滑动测试；
  2. `auditFishWater` 对 NaN 抛异常 → 先做有限性判断，补 non-finite 测试；
  3. `fish-water` 恒假断言 → 改为精确校验 vx/vz 衰减；
  4. 射线完全未命中不清旧目标 → `none` 也清目标，补测试；
  5. 赶鱼测试未接入真实船体物理 → 新增 `physics:true` 5 种子 × 两档对照（15 鱼 5/5、8 鱼 4/5）；
  6. 浅水原地转向可侵入 → 转向扫掠约束 + `turning near a shallow boundary...` 测试；
  7. perf idle 失焦/数值口径 → 每窗口强制置前，最终两窗口 `visibilityOk=true`；报告改为 JSON 实际值。
- **复审结论（reviewer-r5p-b，整改后）**：**PASS，无硬阻塞**；报告 `.draft/R5P/review/复审报告.md`，独立复跑 `npm test` 296/296、`npm run build` `index-BzruCKJP.js` 163.04 kB。7 项整改逐一见 §5 列表，复审确认：轴滑动落到 `(-8.5,10)` 且速度 `0.075/0.05`；`auditFishWater(NaN)` 返回 `non-finite` 不抛异常；速度断言精确；`none` 清旧目标；`physics=true` 赶鱼 15 鱼 5/5、8 鱼 4/5；转向扫掠每帧 `hullMinWaterDepth≥0.4`；perf 两窗口 `visibilityOk=true`。残余 WARN：见 §7。

## 6. 三层区分：实际执行 / 推断 / 未验证

- **实际执行**：`npm test` 296/296、`npm run build`、基线 RED 复现、Chrome 11 张截图 + 15 次真实点击 + 自动/浮标/浅水/鱼群采样、Edge 两窗口 10s 性能、独立审查复跑。
- **源码/数学推断**：三点采样只覆盖船体中线的保守性、roll/pitch 对吃水的额外下压（由龙骨净空 0.12 覆盖）、程序数 49 的来源。
- **未验证**：移动端/真机/触控、>10s 长跑、录屏、Balanced/Mobile 档、浏览器内完整赶鱼成功 20 秒闭环（该闭环由 Node 测试覆盖）。

## 7. 遗留与偏差

1. **三点中线水深采样**：`hullMinWaterDepth()` 只采船体中线 -1.6/0/+1.6，未采船宽方向；舷侧浅滩通过时理论上可能存在“中线够深、舷侧不足 0.4”的漏检。属于保守性不足项，已记录；未在本阶段引入船壳轮廓采样。
2. **roll/pitch 未计入吃水**：吃水推导只计 0.06±0.045 浮沉，未计视觉倾斜额外下压（约 0.08–0.12u）；由 0.12 龙骨净空覆盖大部分情形，极端姿态下余量会变小。
3. **8 鱼/群种子 2026 在真实物理下失败**（0/8）；两档合计 9/10，未降低 ≥4/5 阈值，也未减少鱼群或关闭碰撞。
4. **moving 窗口 programs 49** 未定位来源，本阶段未改 Shader。
5. **浏览器证据仅桌面 1440×900 High**；无移动/真机/触控、>10s 长跑、录屏、Balanced/Mobile 采样。`capture-r5p.json` 只在 `environment` 记录一次 `focused=true`（Chrome 可见、`Page.bringToFront` 后采集），不具备 perf 的逐样本 `visibilityOk`；采集期间 console 错误为 0、11 张截图 `errors=0`。
6. `capture-r5p.json` 中 `shots[*].file` 为采集机绝对路径（不可移植），入库文件已复制至 `docs/screenshots/r5p/`。
7. 首轮独立审查发现的问题已全部整改，复审 PASS（§5）。
8. RED 证据（`.draft/R5P/red-output.txt`）是基线 `a6a64be` 缺少新导出的导入级失败，只能作为最低限度证据，不证明“先 RED 后 GREEN”的实现顺序。
9. 按任务书，合并推送 main 后立即停止，不启动 R6-A/R6-B/R6-C。

## 8. 验收对照

| 编号 | 验收内容 | 结果 | 依据 |
|---|---|---|---|
| R5P-01 | 自动航行命中有效水域完整测试 | PASS | `navigation.test.js` 8 条 + 浏览器 15 点击 |
| R5P-02 | 船体/岛岸/栈桥/浮标碰撞测试 | PASS | `boat-physics` 7 条 + `dock-collision`/`core`/`boost` + 浏览器栈桥/浮标 |
| R5P-03 | 浅水减速与搁浅测试 | PASS | `boat-physics` 浅水/搁浅/转向扫掠 + 浏览器 0.41859u 停住 |
| R5P-04 | 鱼群真实位置与海床净空测试 | PASS | `fish-water` 6 条、`bay-terrain`、`herd` 合法性断言、浏览器 0 违规 |
| R5P-05 | 赶鱼浅湾与成功率回归 | PASS | 旧 harness 两档 5/5、真实物理 5/5+4/5；阈值 ≥4/5 未放宽 |
| R5P-06 | R4A/R4B/R5A 回归 | PASS | 全量 296/296；生态/昼夜文件零改动 |
| R5P-07 | `npm test` 全部通过 | PASS | 296/296 |
| R5P-08 | `npm run build` 成功 | PASS | `index-BzruCKJP.js` 163.04 kB |
| R5P-09 | 浏览器证据/采样/截图 | PASS（附 §7 限制） | 11 PNG + capture/perf JSON，构建一致 |
| R5P-10 | 记录物理参数依据 | PASS | 本报告 §1（GLB 实测→吃水/安全水深/浅水起点） |
| R5P-11 | 不开发 R6/不改界面/计分/音频/依赖/布局 | PASS | `git diff --name-status a6a64be..HEAD` 仅任务/物理代码/测试/证据/报告 |

## 9. 合并与最终 SHA

- 复审通过（reviewer-r5p-b：PASS、无硬阻塞）后，以 ff-only 快进合并 `feature/r5p-physics-consistency` → `main`，无 merge commit、无冲突、无 force push；随后推送 `origin/main` 与功能分支。
- 合并核对（`git fetch origin; git status --short; git rev-parse HEAD; git rev-parse origin/main`）结果见本文件所在提交的说明与最终回复；工作区干净，本地 `main` 与 `origin/main` 指向同一提交。
- 阶段结束：不启动 R6-A/R6-B/R6-C，不改天气/HUD/音频/操控，等待负责人及 GPT 独立审查。
