# PIRATE-FISH-R4B 交付报告：海鸟、海龟与深水背景鱼影

## 0. 基线与提交

- **实际开发基线 SHA**：`main` = `origin/main` = `863fdd55885318fa3a78ce761b1bb7960bb3fba9`（R4A 最终交付；TASK-00 核验：工作区干净、分支自 `origin/main` 创建、未回退）
- **开发分支**：`feature/r4b-ambient-life`（`git switch -c feature/r4b-ambient-life origin/main`）
- **实施提交（3 个）**：
  - `35f79bd09e715a523fa073f3dd57af0e1b0c94ab` `feat(ambient): 海鸟、海龟与深水背景鱼影 (R4B)`（新 `ambient-life.js` 955 行、`main.js` +13 行 0 删除、新 `tests/ambient-life.test.js` 1431 行）
  - `e198a19d7967e6bb52fe9ca64815154927c0cab4` `feat(ambient): 海鸥路线掠过岛上空，岛面影子可达`（路线修正 + 测试 +160/−20；派生 flapPhase/finPhaseLive）
  - `d13842ee5b1f24bdb9733729ab9937412b928e68` `fix(ambient): 海龟鳍肢不穿海床、整体保持水下`（海龟几何/Shader/起伏修正 + T11 净空测试 + S4 修正；+101/−18）
  - `aaca28b9eb6b8b5645dbde2be8155fbedfe0ea04` `test(ambient): 区分海龟净空测试编号并校正注释`（T10→T11、分组注释、±0.02 注释；仅测试/注释，构建 hash 不变 index-DAU4ojRE.js；249/249）
- **文档提交**：`docs(r4b): 收录 R4B 截图、动态证据与交付报告`（10 张必需 PNG + 6 张动态 PNG + `motion-r4b.json` + 本报告）；随后追加仅文档的合并核对提交（见 §16）
- **合并方式**：ff-only 快进到 `main`，无 merge commit、无冲突、无 force push；推送 `origin/main` 与功能分支
- **最终 main SHA**：见 §16（合并核对提交）
- 最终 `git diff --stat 863fdd5..HEAD`：3 文件 **+2622**（`src/game/ambient-life.js` 982 行新增、`src/main.js` +13、`tests/ambient-life.test.js` 1627 行新增；无删除既有行）

## 1. 执行组织与配额异常

| 角色 | 承担 | 结果 |
|---|---|---|
| Lead（主会话） | 基线与分支、任务分派、路线/海龟问题裁决、**海龟修正实现与测试**、**after 取证重跑**、报告、合并推送、最终验收 | 完成 |
| Worker-A（worker-a-r4b） | 唯一代码写入者：`ambient-life.js`、`main.js` 接线、测试、构建 | 完成前两次（`35f79bd`、`e198a19`）；第三次整改（海龟鳍肢/水下）因 provider **QUOTA 402** 中断，由 Lead 按 Worker-B 审查意见直接完成（`d13842e`） |
| Worker-C（worker-c-r4b） | 只读证据：before 截图/三窗口性能基线；after 截图脚本与首轮采集 | 完成 `task-13`（before 基线）后于 after 采集期间因 QUOTA 402 中断；Lead 用其脚本在最终构建上完整重跑并整理 `after/README.md` |
| Worker-B（worker-b-r4b） | 只读独立审查：代码/数学/证据复核 | 完成**初步审查**（发现路线全水面、海龟鳍肢穿海床/壳擦水面、S4 条件断言等）；最终审查/报告因 QUOTA 402 未完成，另起 `reviewer-r4b` 复审（见 §11） |
| reviewer-r4b | 独立只读复审（替代 Worker-B 终审） | 见 §11 |

> 说明：2026-12-25 15:17 左右子智能体 provider 返回 QUOTA/402，后续子会话全部失败；Lead 按用户「继续」继续直接完成。`task-13`（before 基线）已 completed；`task-14` 在 Worker-A 完成时 completed；`task-15`/`task-16` 由 Lead 接手完成。证据与代码均未回退或跳过门禁。

## 2. 修改文件

| 文件 | 变更 | 说明 |
|---|---|---|
| `src/game/ambient-life.js`（新，982 行） | 统一环境生命模块：`createAmbientLife({world,islands,reefPlan,fishSources,seed})` → `{update(time,dt),getStats(),getState(),dispose(),meshes,uTime}` + 纯函数导出（路线/草床/校验/几何/材质/影子高度/TurtleFinOffset 等） | 固定 seed `0x4b21a7`（`4923815`）；mulberry32；无 Date/performance/Math.random（时间全由参数传入）；不每帧创建 Mesh/Material/Geometry/attribute；失败/无效 time/dt 不写矩阵；不改 boat/鱼 |
| `src/main.js`（+13 行，0 删除） | `import { createAmbientLife } ...`；`let ambientLife`；`start()` 中 `fishSystem` 创建成功后、`startLoop()` 前 `createAmbientLife({world, islands, reefPlan: reef?.plan, fishSources: fishSystem.instancers, seed})` 并 `world.add`；主循环 `ambientLife?.update(t, dt)`；debug `step(dt)` 同步 `ambientLife?.update(performance.now()/1000, dt)`；`getAmbientLifeStats`/`getAmbientLifeState` | 既有语句零改写（`tests/boost.test.js` main 源码守护仍过）；既有 Debug 字段语义不变 |
| `tests/ambient-life.test.js`（新 48 条） | 覆盖 TASK-06 A–E 全部要求：G1–G11（海鸥 11）、S1–S7（影子 7）、T1–T11（海龟 11：T1–T9 + T10 草床回退 + T11 净空）、F1–F10（背景鱼 10）、O1–O9（整体与渲染 9）+ main.js 源码守护 | 与真实 `ISLANDS`/`reef.plan`/`shoreDistanceAt`/`groundHeightAt`/`createFishSystem` 银白几何材质引用验证；既有 201 测试零改动 |

**禁止范围核对**：`wake-foam.js`（含 B 默认）、`boat.js`、`boat-feedback.js`、`boat-model.js`、`fish-school.js`、图鉴/观察/赶鱼、`water.js`、`reef.js`、`scene.js`、`scene-art.js`、`island-terrain.js`、`seabed-field.js`、`quality.js`、`controls.js`、`view.js`、依赖（package.json/lock）、资产/GLB/纹理、后处理/灯光/天气/昼夜/HUD/音频 均**未改**；`main.js` 仅新增 13 行；无新 Pass、无新动态光源、无新外部依赖、无移动端代码。

## 3. 海鸥（TASK-02）

- **数量/网格**：`GULL_COUNT=5`，**1 个 `InstancedMesh`**（count 5，共享 1 个合并 `BufferGeometry` 51 三角/只，实测 255 三角）+ 1 个共享材质（MeshBasicMaterial vertexColors/DoubleSide，`onBeforeCompile` 顶点 Shader 拍翅 + `customProgramCacheKey='ambient-gull-flap-v1'`）；`castShadow=false`、`frustumCulled=false`、`userData.aboveWater=true`。几何：身体/头/喙/尾/左右内翼/左右外翼合并；顶点属性 `wing`（1=翼部）/`wingSide`（±1），每实例 `InstancedBufferAttribute('aFlapPhase')`。**不逐只 Mesh、不重建几何**。
- **拍翅**：Shader `gullPhase = uTime*5.2 + aFlapPhase`；`transformed.y += sin(gullPhase)*wing*pivot*0.55`（pivot=max(|x|−0.12,0)）；`z += wing*wingSide*cos(gullPhase)*pivot*0.12`；`uTime` 由模块 `update(time)` 写入共享 uniform；5 只相位不同（`wingPhase` 常量 0.6336/3.9699/1.2375/0.15?/…，派生 `flapPhase=time*5.2+wingPhase` 暴露于 getState）；真实可见 Chrome 下 4 相位截图 + 8.02s motion：每只 flapPhase 推进 41.69 rad；headless 预检 + 可见浏览器 console 0（Shader 实际编译）。
- **三条路线**（弧长参数化，水平速度恒 4 u/s；1440 点/路线扫描；全部在 `SEABED_FIELD` 内、另经 40,000 点独立复核）：

| 路线 | 中心 | 形状/参数 | 周长 | over-land 占比（ground>0 / >0.1） | ground 范围 | shore 范围 | 掠过的岛 |
|---|---|---|---|---|---|---|---|
| sandbar | (-56, 14) | 椭圆 rx8 / rz16 | 77.507 | 32.3% / 17.8% | −1.614 … 0.137 | −5.24 … 5.28 | 棕榈沙洲 |
| harbor | (-22, 17) | 圆 r9.5 | 59.690 | **100%** / 57.4% | 0.064 … 0.116 | −5.02 … −2.60 | 主港岛 |
| coral-rock | (22, −1) | 椭圆 rx16 / rz28 | 140.812 | 42.8%（珊瑚 16.1% + 岩脊 26.7%）/ 12.2% | −3.437 … 0.129 | −5.47 … 13.99 | 珊瑚环礁 + 岩脊岛 |

  - 5 只分配：2 / 1 / 2（同路线相位差 0.4165/0.5277 圈 >0.3 圈，不同时重叠）；路线两两最小距离 16.58 / 54.83 / 20.61 u（不相交）；高度实测 6.70–9.19（6–10 内，且 ≥6 要求）；速度实测 3.989–4.005（motion avg 3.999–4.000）；无瞬移（步长 ≤ speed·dt·1.06）、航向连续（最大跳变 0.0417 rad）。
  - **与任务书参考半径的偏差**：沙洲 rx14.5→8、主港 r18→9.5、大环 21/35→16/28——为满足"四岛上空"与 TASK-02.4/TASK-07 岛面影子可达（参考半径 18–30 仅参考，须按世界边界/岛屿验证）。主港环线 100% 陆地、无水面段（水面影子由 sandbar/coral-rock 两条路线提供，各保留 67.7%/57.2% 水面段）。
  - 不穿模型：最低翼尖世界 y ≈ 5.80（6.696−0.803×1.12），高于棕榈顶 ≈4.4、岩石浮雕顶 3.09、房屋 ≈2 → 净空 ≥1.6 u；不参与碰撞/惊散。
- **演化**：`35f79bd` 旧路线全程水面（Worker-C 实测 overLand=0、max ground −0.80~−1.30、shadow.y 恒 0.03）→ `e198a19` 修正为当前三路线（岛面影子可达；Worker-C/Worker-B 独立确认）。

## 4. 海鸥影子（TASK-02.4）

- **第二 InstancedMesh**：`ambient-gull-shadows`，count 5（最多 5），几何 `CircleGeometry(1,8)` × 贴地旋转 = 8 三角/个（实测 40）；材质 `MeshBasicMaterial({color:0x244045, transparent:true, opacity:0.18, depthWrite:false})`、`renderOrder=2`、`onBeforeCompile` 注入 `aShadowAlpha` 逐实例乘法（每只 alpha 因子 0.78–1.0 → 有效 0.1404–0.18）；`userData.aboveWater=true`；`castShadow=false`；无实时阴影贴图、无新灯光。
- **位置/高度**：`gullShadowYAt(x,z,islands) = max(0.03, groundHeightAt(x,z,islands)+0.03)`——水面 = **0.03**；岛面 = **groundHeightAt+0.03**（每帧按海鸥当前 XZ 查询）；影子 XZ 跟随海鸥（motion 中 `shadowSyncMaxErr=0`）；椭圆随海鸥朝向旋转（scaleX 1.42–1.69 实测）；越高影子略大且略淡（6→10：scale 0.85→1.15×基数、alpha 0.18→0.1404）。
- 证据：`r4b-gull-shadow-water.png`（overWater=true、ground −1.473、shadow.y=0.03）、`r4b-gull-shadow-island.png`（陆地段：sandbar ground 0.082/shadow.y 0.112、harbor 0.114/0.144、rock 0.022/0.052、0.086/0.116；overWater=false）；motion 8.02s 中每只 overLand 17–41 样本、shadowY 0.03–0.167。
- 已知非阻塞：影子为平片，在低模斜坡上局部可能被地形高于 2 cm 以上部分遮埋（Worker-B 独立检查：harbor 15.1%、sandbar 36.5%、coral 48.6%，最大 6 cm；RELIEF 0 采样）；保留 offset 0.03 的"不漂浮"口径，截图选用较平陆地样本；未改 offset。

## 5. 海龟（TASK-03）

- **数量/网格**：`TURTLE_COUNT=2`，**1 个 `InstancedMesh`**（count 2）+ 1 合并 `BufferGeometry` 102 三角/只（实测 204）+ 1 共享材质（MeshBasic vertexColors；`onBeforeCompile` 鳍肢 Shader + cache key `ambient-turtle-fin-v1`）；**不设 aboveWater**（进入主+水下 Pass）；`castShadow=false`；单几何含壳体/腹部/头/4 鳍/尾；`fin/finSide` 顶点属性 + 每实例 `InstancedBufferAttribute('aFinPhase')`。
- **草床来源与选路**（`reef.plan.grassBeds` 按 `bedId` 分组→中心/最大半径→最近岛心归属→只接受 coral/sand→按岛分别取第一个通过 0.8–7.5 浅水校验的草床，否则换同岛其他草床；全部 18 片草床枚举可由 Worker-B 脚本复核）：

| 海龟 | 岛屿 | bedId | 草床株数 | 中心 (x,z) | rmax | 选定半径 | 全环 shore 采样 | 说明 |
|---|---|---|---|---|---|---|---|---|
| 0 | 珊瑚环礁 | `grass-6` | 28 | (23.77945, 31.64430) | 2.36035 | 2.46 | 0.864–5.864（4096 点细采 0.863–5.864） | 珊瑚岛唯一通过草床 |
| 1 | 棕榈沙洲 | `grass-14` | 27 | (-46.83006, 25.66154) | 2.50520 | 2.66 | 1.119–6.455（细采 1.118–6.456） | 沙洲 grass-14 先于 grass-17 通过 |

  - 珊瑚环礁最近岛只 `grass-6` 通过（grass-5/7/8/9 不满足）；棕榈沙洲 `grass-14`/`grass-17` 通过、按序选 `grass-14`；主港/岩脊草床按类型排除；两龟最小距 65.74 u；路线不越界/不沙滩/不深海（全环 0.8–7.5 内）。
- **运动**：速度 **0.55 u/s**（motion avg 0.55）；闭合圆环绕草床中心；heading = 路径切线（连续，航向变化 −102.7° / −95°/8s）；两只相位不同；**y = `groundHeightAt(x,z,islands) + 0.35` 每帧按当前 x/z 查询** + 轻微起伏 ±0.02（0.9 rad/s）；yBase 随路线变化（−1.37~−0.94 / −1.78~−1.00），运行 y −1.30~−0.58 / −1.45~−0.66（实测）；不穿岛/海床、不离开浅水。
- **鳍肢动画**：顶点 Shader `turtleWave=sin(uTime*2.1+aFinPhase+z*1.2)`；**只向上划**：`y += (0.5+0.5*turtleWave)*fin*pivot*0.30`；`z += fin*finSide*turtleWave*pivot*0.10`；与导出纯函数 `turtleFinOffset(x,fin,finSide,wave)` 同式（测试 T9/T10 复用）；无可视逐只 Mesh/无额外 Draw Call。
- **审查整改（`d13842e`）**：Worker-B 发现旧版（e198a19）鳍肢下摆穿海床 −0.38/−0.40 u、grass-6 壳顶/鳍尖擦水面（+0.023/+0.086 理论上限）。整改：鳍只上划（原 ±0.55 下摆→0..0.30 上划）；壳体 top 0.40→**0.32**（scale y 0.30→0.25，y 0.10→0.07）、腹部上移（−0.14→−0.11）、头抬高略收短（[0,0,0.95]→[0,0.06,0.80]，scale y 0.8→0.75）、鳍 y −0.03→0、厚 0.045→0.04、海龟 scale 1/0.92→**0.95/0.90**、bob ±0.04→±0.02。独立审计（Lead 脚本 `.draft/P3/R4B/lead/turtle-audit.mjs`，完整路线×3000 采样×全部顶点、按真实 shader 位移 + 实际 xz `groundHeightAt`）：**grass-6 最小净空 0.0364（躯体，头下缘）/鳍 0.0595；grass-14 鳍 0.0404 / 躯体 0.0778**；整只龟最高点 **−0.1015（grass-6）/ −0.178（grass-14）**（全程水面以下）。测试新增 T10（同式公式 + 真实 groundHeightAt 采样）断言鳍/躯体净空 ≥0.02、最高点 ≤−0.05。
- 尺寸：长 ≈2.0 u（头部 z 至尾部）vs 银白鱼 1.74 u，明显大于普通鱼；仍远小于珊瑚区（不遮一片珊瑚）——近景见 `r4b-turtle-coral.png`/`r4b-turtle-sandbar.png` 及 3× 裁剪（Lead 目视可辨椭圆壳/头/鳍）。

## 6. 深水背景鱼影（TASK-04）

- **2 组 × 5 = 10 条**（`AMBIENT_FISH_SITES`：southwest(-66,-24)、northeast(36,34)），**1 个 `InstancedMesh`**（count 10）；**geometry/material 与 `fishSystem.instancers` 中 `silver-streamline` 完全同一引用**（`===`；GLB 300 三角/条 → 3,000；共享鱼尾 Shader 的 `uTime`，由 fishSystem.update 每帧驱动；Node 回退几何 70 三角）；自有 `instanceMatrix/instanceColor`（低对比蓝青灰实例色 `#6f8a92/#5f7c86/#7d97a0/#587780/#6a8790`，默认 seed 用 3 色 `5f7c86/6a8790/7d97a0`，HSL≈H194–200°/S14–18%/L42–56% vs 银白 #f7fafc L98%）；**不设 aboveWater**（进入主+水下 Pass）。
- **位置验证**（独立脚本/测试）：站心 `shoreDistanceAt` = 28.62（SW）/14.53（NE）≥10；轨道最坏 = 25.62/11.44（≥10）；轨道 bbox SW x[-69,-63] z[-27,-21]、NE x[33,39] z[31,37] 均在 `SEABED_FIELD`（x −75..45, z −45..45）内；距 6 个正式鱼群最小 **50.6 / 24.0**（≥12）；距 `HARBOR_ROUTE` 68.2/37.1（≥15）；距 `START_POSITION` 66.1/63.0（≥20）；两组相距 111.67 u；距最近珊瑚/礁台 7.3 u、海草 7.5 u（不重叠）。
- **运动/深度**：每条约 0.9–3.0 u 小轨道绕群心、速度 0.2–0.45 u/s（实测 0.224–0.438）、heading 随速度方向、个体相位/半径/方向略异；`y = max(groundHeightAt(x,z,islands)+0.55, -1.8) + bob`（−1.86~−1.74 实测；两站 ground≈−3.5 → yBase=−1.8）；不穿海床、不浮水面、不展开大范围重叠；缓慢连续。
- **严格隔离**：背景鱼仅存在于独立数组/自建 InstancedMesh，**不进入** `fishSystem.units`、`getSchoolStatus()`、图鉴发现/观察、`stepHerd()`、警觉/惊散/回游状态机、R1C 水花、碰撞；1000 次 update 后 `fishSystem.getStats/units/instancers/instanceMatrix/instanceColor/uTime` 与更新前全等；无 `onSplash` 触发；motion 8.02 s：fish total 90、flee/pending/recovering 0、splash 0、codex ring false、herd 不变、school 6 群。
- 证据：`r4b-background-fish-1.png`（SW：x[-68.67,-64.27]、z[-25.92,-21.67]）、`r4b-background-fish-2.png`（NE：x[34.51,38.76]、z[33.23,36.57]）、`r4b-background-fish-1-2.png`（另一时刻位置变化）；`motion-r4b.json` 逐样本位置/heading/colorHex；`all-life-detail` 同框可见深色鱼影。

## 7. 模块接口、水下 Pass 与主循环（TASK-01/05）

- **`createAmbientLife({world,islands,reefPlan,fishSources,seed})`** 返回 `{update(time,dt), getStats(), getState(), dispose(), meshes, uTime}`；固定 seed 默认 `0x4b21a7`（4923815），同 seed 同初始布局（`getState` 位置/相位一致），不同 seed 不同；无效 time/dt（NaN/∞/负/缺省等 7 组）不写矩阵/状态，有效更新可恢复；反复 update 不新增 Mesh/Geometry/Material/attribute（引用稳定）；`dispose()` 仅移除自身 4 网格并 dispose 自有 4 几何/材质/attributes，**不 dispose 共享银白鱼几何/材质**（测试 O8；共享引用 dispose 事件 0），幂等。
- **`aboveWater` 与 Pass 分类**：`ambient-gulls`、`ambient-gull-shadows` 显式 `userData.aboveWater=true` → 首次 `renderUnderwater()` 扫描进 `dryMeshes`（仅主 Pass 绘制，水下 Pass 排除）；`ambient-turtles`、`ambient-fish` **不设** → 留在水下 Pass（同时在主 Pass 场景中，与鱼群一致）；`getStats().aboveWater` = gulls/gullShadows true、turtles/ambientFish false。
- **初始化时序**：`main.js` 在 `start()` 的 `Promise.all(loadBoatVisual, createFishSystem, loadPalmVisual)` 之后、`startLoop()` 之前创建（`fishSystem` 已就绪，`reef?.plan` 已含），`world.add` 发生在首帧 `renderUnderwater()` 首次扫描之前 → 分类生效；`reef` null 时传入 `undefined` 优雅降级（无草床→无海龟；背景鱼仍创建）。
- **更新**：正常主循环 `ambientLife?.update(t, dt)`（`t` 与鱼/水同一 `performance.now()/1000` 时间源；在 `reef?.update(t)` 附近；不改既有船/鱼/水花/水面更新顺序语义）；`debug step(dt)` 也调用 `ambientLife?.update(performance.now()/1000, dt)`；不新增 RAF/定时器；每只鸟/龟无独立循环；测试 O6 验证同一时间序列下 `update` 与 `step` 结果一致。
- **Debug API**：新增 `window.__pirateGame.getAmbientLifeStats()`（seed、gullCount=5、turtleCount=2、ambientFishCount=10、gullMeshCount/gullShadowMeshCount/turtleMeshCount/ambientFishMeshCount=1、gullShadowCount=5、aboveWater{gulls,gullShadows,turtles,ambientFish}、triangles{gull 51,gullShadow 8,turtle 102,ambientFish 300,main 3499,underwater 3204}、drawCalls{main 4,underwater 2}、derived、lastTime/lastDt/updated/updateCount/disposed）、`getAmbientLifeState()`（time/updatedAt/seed；gulls[]（index/route/routeId/position/heading/theta/distance/phase/phaseOffset/speed/wingPhase/**flapPhase**/altitudeBase/altitudeAmplitude/scale/groundHeight/aboveGround/shoreDistance/overWater）；gullShadows[]（index/position/y/heading/scaleX/scaleZ/alpha/opacity）；turtles[]（index/bedId/island/islandType/center/radius/radiusMax/position/x/y/yBase/z/heading/angle/phase/phaseOffset/speed/finPhase/**finPhaseLive**/scale/shoreMin/shoreMax/shoreDistance/groundHeight）；ambientFish[]（index/group/siteX/siteZ/site/position/heading/angle/phase/phaseOffset/radius/speed/direction/scale/color/colorHex）；routes[]/turtleRoutes[]/fishSites[]）；不改既有 Debug 字段语义。

## 8. 自动化测试与构建

- **`npm test`：249/249 通过**（既有 201 零改动 + `tests/ambient-life.test.js` **48** 条：G11 + S7 + T10 + F10 + O9；0 fail/skip/todo；约 9 s）。输出：`.draft/P3/R4B/test-output.txt`（Lead 最终运行，含 249 行/通过数）；`.draft/P3/R4B/after/README.md` 记录 246→248→249 迭代。
- 测试覆盖（任务书 TASK-06 A–E）：海鸥 5/3 路线/分配/世界范围与四岛覆盖/高度 6–10/速度≈4/不重叠/相位/同时间基准/不修改船鱼（G1–G11）；影子 5/同步/groundHeightAt/水陆高度/透明度尺寸/aboveWater（S1–S7）；海龟 2/草床选择（grass-6/grass-14，按 bedId、最近岛、coral+sand）/全环浅水/高度公式/速度/朝向/无 NaN/不陆不深/不改船鱼碰撞图鉴（T1–T11：T1–T9 + T10 草床回退 + T11 净空/水下）；背景鱼 2 组 10/共享银白几何材质/单网格/深水与距离/隔离/颜色/尾 Shader（F1–F10）；整体 4 网格/实例数/aboveWater/不改 fishSystem.getStats/update vs step/seed 复现/不增 Mesh/dispose 不毁共享资源（O1–O9）。
- **`npm run build` 成功**：`dist/assets/index-DAU4ojRE.js` **131.79 kB**（gzip 48.91 kB）+ `index-Cjp9ZDBM.css` 5.88 kB；仅既有 chunk>500 kB 提示；5194 预览指向 `index-DAU4ojRE.js`；构建输出 `.draft/P3/R4B/build-output.txt`。
- 迭代测试数：35f79bd 构建后 246/246；e198a19 后 248/248；d13842e 后 **249/249**（T11 净空、S4 真实陆地断言）；aaca28b 后仍 **249/249**（测试改名/注释，构建 hash 不变）。

## 9. 浏览器桌面视觉与动态验收（TASK-07）

条件：可见 **Chrome 159**（非 headless）、1440×900 dpr1、High、正常 rAF 主循环、窗口按 PID 置前（`HWND_TOP(0)`+`SetForegroundWindow`，无 TOPMOST）、`visible+focused`、固定种子 `0x2f6e2b1`；最终构建 `d13842e` / `index-DAU4ojRE.js`；`capture-after.json`：`ok=true`、`consoleErrors=[]`、`runs=1`、全部 15 张 `errors=0`、`fish.total=90` 且 `fled/pending/recovering=0`、`codex.ringVisible=false`、`herd` 不变。

**10 张必需原始 PNG（`docs/screenshots/r4b/`）+ 6 张动态额外 PNG（同目录）**：
- `r4b-before-full.png`（R4a 863fdd5 构建，同机位 boat(-8,0)/distance 56.005/lookAt(-4,-7)；main 321/226,686、uw 50/91,360；无环境生命，预期）
- `r4b-after-full.png`（同机位同参数；main 325/230,185、uw 52/94,564；可见三类环境生命）
- `r4b-gull-flight.png`（沙洲路线海鸥特写，zoom 20；翼/身/头可辨，flapPhase 随时间）
- `r4b-gull-shadow-water.png`（overWater=true 水面段 + shadow.y 0.03，鸟与水面椭圆影子同框）
- `r4b-gull-shadow-island.png`（陆地段：sandbar/harbor/coral-rock 多只 overWater=false、shadow.y=ground+0.03>0.03；鸟与岛面影子同框）
- `r4b-turtle-coral.png`（grass-6 珊瑚海龟，位置 (23.76,−1.382,34.10)、shore 5.85；3× 裁剪可辨壳/头/鳍）
- `r4b-turtle-sandbar.png`（grass-14 沙洲海龟，位置 (−47.20,−0.526,23.03)、shore 1.33；可辨）
- `r4b-background-fish-1.png`（西南深水 5 条，位置/颜色记录）
- `r4b-background-fish-2.png`（东北深水 5 条）
- `r4b-all-life-detail.png`（组合：海鸥 + 深色背景鱼（NE 方向）+ 海龟在画面内（30 距离下海龟仅约 30 px、不显眼；海龟特写见上两张）；Lead 复核：gulls + dark fish 可辨，turtle 小）
- 动态额外：`r4b-gull-phase-1..4.png`（同鸟 4 相位，翅膀形态不同）、`r4b-turtle-coral-2.png`（另一时刻位置）、`r4b-background-fish-1-2.png`（另一时刻位置）；`motion-r4b.json`（8.02s/41 样本，约 200ms）— 入库于 `docs/screenshots/r4b/motion-r4b.json`。
- 入库存档的原始证据索引：`docs/screenshots/r4b/`（16 PNG + motion JSON；与 `.draft/P3/R4B/` 源逐字节 SHA 一致）；`capture-after.json`/`before`/`after` 全量 JSON 留 `.draft/P3/R4B/`（不入库），after/README 记录全部数据。

**动态定量（motion-r4b.json）**：海鸥 avgSpeed 3.999–4.000（min 3.989/max 4.005）、flapPhase 8 s 推进 41.69 rad、shadow XZ 同步误差 0、shadowY 0.03–0.167、overLand 17–41 样本/只；海龟 avgSpeed 0.55、heading 变化 −102.7°/−95°、finPhaseLive 推进 16.83 rad、y −1.295..−0.576 / −1.45..−0.664；背景鱼 speed 0.224–0.438、radius 1.66–2.80；fish 90/flee 0/pending 0/recovering 0/splash 0；school 6；codex/herd 不变。Lead + vision 复核：gull-flight 展翼清晰、shadow-water 鸟+贴水影子、shadow-island 鸟+贴地影子、turtle 两张 3× 裁剪可辨壳/头/鳍、bg fish 低对比深色小鱼可辨、after-full 三类可见、无裁切/黑块/UI 遮挡；stills 全部 1440×900。
- 无 5–10s 录屏：采用任务书允许的"海鸥多个飞行相位 + 海龟两位置 + 背景鱼不同时间位置 + motion JSON"（原位图 + JSON 入库）；未验证项如实列 §12/§13。

## 10. 性能与预算（TASK-08）

可见 **Edge 137**、1440×900 dpr1、High、targetFps60、RTX 2060（ANGLE D3D11）、置前（`HWND_TOP(0)`，无 TOPMOST）、`visible+focused`；before = 863fdd5 构建（R4A 最终 B），after = d13842e；三窗口各 10 s、路线/输入/机位完全相同（normal：起点 (-16,52) W 预跑 1600ms，10s 内 2 次 ≥90° 急转（S+D/D/S+A），结束 S；still：(-8,0)+wheel 743→distance 56.005，静止 10s；island：绕珊瑚环礁 (18,17) R=18.5、12 个 30° 路径点顺时针、预跑 1800ms）。

| 窗口 | FPS before → after | 帧间隔 median/p95/max/std ms（>25ms） | 主 Pass calls / tris before → after | 水下 Pass calls / tris before → after |
|---|---|---|---|---|
| normal | 60.01 → **60.01** | 16.7/16.8/17.0/0.075 (0) → 16.7/16.8/17.1/0.096 (0) | 267–297 / 197,094–212,210 → **271–301 / 200,593–215,709**（+4 / +3,499） | 45–46 / 89,712–90,284 → **47–48 / 92,916–93,488**（+2 / +3,204） |
| still | 60.00 → **60.03** | 16.7/16.8/25.2/0.498 (1) → 16.7/16.8/17.8/0.104 (0) | 321 / 226,686 → **325 / 230,185**（+4 / +3,499） | 50 / 91,360 → **52 / 94,564**（+2 / +3,204） |
| island | 60.06 → **59.95** | 16.7/16.8/16.9/0.076 (0) → 16.7/16.8/17.0/0.078 (0) | 237–293 / 191,024–212,982 → **241–297 / 194,523–216,481**（+4 / +3,499） | 35–48 / 89,376–90,500 → **37–50 / 92,580–93,704**（+2 / +3,204） |

- rAF after：normal 8.3/8.5/8.9、still 8.3/8.5/9.4、island 8.3/8.5/8.7；>25ms 全 0；attempts 全 1；`visibilityAll=true`、结束 `keysAll=true`、visible+focused；**consoleErrors=[]**；每 100ms 采样 `ambient` 恒 5/2/10、4 网格、aboveWater 标记正确——**环境生命全程未隐藏**。
- **预算核算**（真实 `renderer.info` 双 Pass 口径）：主 +4 calls（≤4 ✓）/水下 +2 calls（≤4 ✓）/整帧 +6 calls（≤8 ✓）；三角形主 **+3,499**、水下 +3,204（各 ≤8,000 ✓）= 海鸥 51×5 + 影子 8×5 + 海龟 102×2 + 银白鱼 300×10（公式）；新渲染 Pass 0；新动态光源 0；新外部依赖 0。
- **帧率**：最低 59.95 fps（≥29.9 ✓）；相对 R4a 基线 normal 0.00%、still +0.05%、island −0.18%（持续退化 ≤15% ✓）；帧间隔 p95 无退化；island 窗口的鱼惊散/水花（既有环礁鱼群）在 before/after 同量级，非环境生命造成；环境生命未加入惊散/水花（motion 验证 fish 90/flee 0/splash 0）。

## 11. Worker-B 独立审查

- **初步审查（worker-b-r4b，`35f79bd`/`e198a19` 时期）**：`.draft/P3/R4B/worker-b/初步审查-笔记.md`；结论：代码层面 TASK-01/03/04/05/06 通过；TASK-02 在 `35f79bd` **失败**（三条路线全程水面、岛面影子不可达；独立 40,000 点/路线采样 + 2000 次 update 的 10,000 影子样本均 y=0.03、overWater=true）→ `e198a19` 修复并独立复核通过；独立重算三角/预算 3,499/3,204（真实 GLB，Node fallback 1,199/904）、草床枚举（grass-6/grass-14）、背景鱼位置/距离/颜色/隔离、dispose、无效输入、测试数量与断言；**问题清单**：①海龟鳍肢 shader 下摆穿海床 −0.380/−0.396 与壳顶/鳍尖擦水面 +0.023/+0.086（要求修）；②岛面影子平片斜坡局部遮埋（低风险，不建议改 0.03）；③S4 条件断言被跳过、注释 60/100 与实际 51/102 不符（要求修）；④未覆盖 RELIEF/棕榈净空与鳍肢相对海床（补测试）。
- **Lead 整改（`d13842e`）**：①海龟 Shader 只上划 + 几何/起伏/scale 调整 → Lead 审计（`.draft/P3/R4B/lead/turtle-audit.mjs`，完整路线 3000 采样×全部顶点）最小净空 0.0364/0.0404（≥0.02）、最高点 −0.1015/−0.178（≤−0.05），新增 T11 断言（同式 + 真实 groundHeightAt）；②保留 0.03 offset、选平稳陆地样本截图；③S4 改为真实陆地样本（≥5）、注释改 51/102；④新增 T11 净空/水下断言。
- **最终独立复审（reviewer-r4b，替代终审）**：报告 `.draft/P3/R4B/worker-b/审查报告.md`。**结论：R4B-01..16 全部 PASS，无阻塞问题**；R4B-17 待 Lead 合并/推送（本报告 §16 完成后满足）。独立实跑/重算：`npm test` 249/249、`npm run build` → `index-DAU4ojRE.js` 131,788 B、5194 一致；独立 14,400 点/路线复核 over-land 32.28%/100%/42.78%、四岛覆盖、高度 6.696–9.189、速度误差 ≤0.0022、路线间距 16.58/54.83/20.61；6,005 运行时样本 overWater 2,926/overLand 3,079、shadow y [0.03,0.1671]、同步误差 0；**海龟 N=4000×306 顶点独立重算**：grass-6 最小净空 0.0363 / 鳍 0.0595 / 最高 −0.1015；grass-14 最小 0.0404 / 体 0.0778 / 最高 −0.1780；旧 35f79bd landPct 全 0、e198a19 旧龟 minFin −0.3726/−0.3901、maxY +0.0163 复核确认；背景鱼 worst shore 11.58、距 6 群 24.13、航道 37.24、出生点 63.14、跨组 114.47、yBase −1.8、共享引用相等、600 次更新 fishSystem 快照全等、splash 0、dispose 不释放共享；性能三窗口 60.01→60.01、60.00→60.03、60.06→59.95、+4/+2/+6 calls、+3,499/+3,204 tris、ambient 100/100 样本 5/2/10 未隐藏、console 0；16 PNG + motion JSON SHA 与源一致、capture 15 shots/ok/errors 0/failedChecks=[]/runs=1/scriptSrc 一致、motion 12 checks 全 true。**非阻塞项**：T10 重名（已在 aaca28b 改为 T11）、±0.02 注释（已修）、README/报告断言标签 O5/O6→F8/F9/O8（已修）、`getStats()` 每帧小对象（非 Mesh/几何，无 FPS 退化）、影子斜坡遮埋（保留 0.03）、`all-life-detail` 宽裁切下海龟/鱼影不显眼（另两张特写 + 3× 裁剪可辨）。
- 审查结论：**R4B-01..16 PASS；R4B-17 合并推送后满足（§16）**。

## 12. 三层区分：实际执行 / 源码推断 / 未验证

**实际执行并验证**：`npm test` 249/249（Lead 实跑；Worker-A 246/248 阶段亦实跑）；`npm run build` 成功（index-DAU4ojRE.js）；可见 Chrome 15 张截图 + 8.02s motion 41 样本（gull 速度/相位/影子同步、turtle 位置/速度/航向、bg fish 速度/位置、fish 90 无惊散）；可见 Edge 三窗口 before/after 性能（60.01/60.00/60.06 → 60.01/60.03/59.95；双 Pass 增量 +4/+2/+6 calls、+3,499/+3,204 tris；console 0；attempts 1；实例 5/2/10 未隐藏）；headless 构建自检（console 0、meshes 196→200、tris 3499/3204、岛面/水面影子可达）；Lead 海龟净空审计（全顶点×3000 采样、真实地形）；Worker-B 初步独立复核（路线/草床/背景鱼/隔离性/三角/测试/预算）；Lead vision 复核（10 张必需图 + 3× 裁剪）。

**仅源码/数学推断**：>10 s 长时运行稳定性、池/无分配在极长时下（仅测试/无头 1000 次 update）；翼尖/棕榈净空（离线几何 + 高度计算，非逐帧视觉逐物验证，最低翼尖 y≈5.80 高于棕榈顶≈4.4）；影子平片斜坡遮埋比例（离线地形采样，非逐帧截图）；`turtleFinOffset` 与 GLSL 同式为手工对齐（测试正则核对 shader 字符串；headless 无 GLSL 编译错误 + 可见 Chrome console 0 佐证）；Node 回退几何（70 tri）与真实 GLB（300 tri）差异只影响无浏览器测试的绝对三角数（真实预算按 GLB 300 计）。

**未验证/限制**：仅桌面 1440×900 dpr1 High；无移动端/真机/触摸、无物理键鼠人工试玩（CDP 真实键盘事件）；无 5–10s 录屏（采用多相位/多位置 + motion JSON）；无 >10s 长跑；`r4b-all-life-detail` 距离 30 下海龟较小/不显眼（特写见 turtle-coral/sandbar）；海鸥/海龟/背景鱼"自然感/是否成为主角"的主观画面签署归项目所有者与 GPT；未验证 Balanced/Mobile 画质档（quality.js 未改，环境生命不随档位变化，仅 high 实测）；Subagent 配额异常导致 task-15/16 由 Lead 接手（R4B-16 由 reviewer-r4b 复审，见 §16）。

## 13. 遗留问题 / 偏差 / 未解决

1. **子智能体配额（QUOTA 402）**：15:17 起 Worker-A/C/B 子会话全部失败；`task-14` 完成，`task-15`（after 证据）与 `task-16`（终审）由 Lead 接手完成；最终独立复审判定见 §16；若 reviewer 也受配额影响未完成，将如实标 R4B-16 待补，不冒充独立 PASS。
2. **路线半径偏差**（沙洲 rx8/rz16、主港 r9.5、大环 rx16/rz28 vs 参考 18–30）：为满足四岛上空 + 岛面影子；主港环线 100% 陆地无水面段（水面影子由另两条路线提供）；掠岛段高度 6.7–9.2 高于棕榈/房屋（≥1.6 u 净空），观感由所有者/ GPT 看图确认。
3. **海龟尺寸/位置**：grass-6 位于珊瑚环礁北侧浅水（中心距岛心 15.7 u），grass-14 位于沙洲北侧（距岛心 14.7 u），均为岛"附近"的有效草床（按最近岛归属）；若负责人期望"紧贴岛岸"可另选/调半径，当前满足任务书"草床数据 + 0.8–7.5 + 不越界"，route 半径 2.46/2.66 为实际草床范围。
4. **影子斜坡遮埋**：平片在低模斜坡局部被遮（36–49% 陆地采样 >2 cm、最大 6 cm）；保留 0.03 offset；`gull-shadow-island.png` 用较平陆地样本；如要求任意坡面完全不遮，需改 offset（0.08–0.12）或改用贴地网格，属后续产品取舍。
5. **`r4b-all-life-detail`**：广角（distance 30）下组合图可见海鸥 + 深色背景鱼；海龟在画面内（约 30 px）但不显眼（3× 裁剪/特写见 turtle 两张）；若需海龟清晰可辨的组合图可另拍 near-turtle 视角（当前 10 张 + 6 动态已满足清单，未再做额外重拍）。
6. **测试命名（已修）**：审查指出的新增海龟净空测试与既有 `T10 草床回退` 重名 → 已在 `aaca28b` 改名 `T11` 并修正分组注释（T1–T9 + T10 草床回退 + T11 净空，共 11 条）；`ambient-life.js` 的 ±0.02 注释同步修正；构建 hash 不变、test 249/249。
7. **before/after 采集噪声**：before still 窗口 1 帧 >25 ms（25.2 ms）为基线噪声；after still 0 帧 >25 ms；attempts 全 1。
8. **旧构建证据作废**：`35f79bd`/`e198a19` 的 after 截图/数据不采用（路线/海龟修正前）；仅 `d13842e`/`index-DAU4ojRE.js` 入库并记录；`after/_previous-runs/` 保留旧 JSON 备查（不入库）。
9. **未做**：5–10s 录屏（可选）、>10s 长跑、移动端/真机、Balanced/Mobile 档、`step(dt)` 实时调参下的环境生命语义细化；阶段结束，不启动 R5、不改天气/昼夜/HUD/音频/水面；等待负责人与 GPT 独立审查。

## 14. 验收表（任务书 §十四）

| 编号 | 验收内容 | 结果 | 依据 |
|---|---|---|---|
| R4B-01 | 海鸥 5 只，单 InstancedMesh | **PASS** | G1/O2；运行时 meshes +4（196→200）；getStats gullCount=5/gullMeshCount=1；`ambient-gulls` count 5；51 tri×5 |
| R4B-02 | 3 条有效巡航路线 | **PASS** | G4/G5/G6/G11/S7；sandbar/harbor/coral-rock 三闭环，四岛覆盖，over-land 32.3/100/42.8%，在 SEABED_FIELD 内，间距 16.58/54.83/20.61；独立 40k 点复核 |
| R4B-03 | 海鸥拍翅和方向运动正常 | **PASS** | 拍翅 Shader（G3/G9/G10；可见 Chrome 4 相位图 + flapPhase 8s 推进 41.69 rad）；速度 3.989–4.005；heading 切线、无瞬移 0.0417 rad；console 0 |
| R4B-04 | 海鸥影子同步、位置正确 | **PASS（待所有者看图）** | S1–S7；shadow XZ err 0；水面 0.03 / 岛面 groundHeightAt+0.03（实测岛面 0.052–0.167）；overWater 可达（岛面 69/水面 71 样本，无头）+ 截图两张；aboveWater true |
| R4B-05 | 海龟 2 只，各自位于指定浅水草床 | **PASS** | T1/T2/T3/T10（草床回退）；grass-6（珊瑚）/grass-14（沙洲），草床分组/最近岛/全环 shore 0.8–7.5（0.864–5.864 / 1.119–6.455）；运行时 turtleCount=2、bedId 正确 |
| R4B-06 | 海龟高度、速度、航向正确 | **PASS** | T4/T5/T6/T8/T9/**T11 净空**；y=ground+0.35 每帧（±0.02 起伏）；速度 0.55；heading 切线；全顶点净空 0.0364–0.0778、全程水下（最高 −0.1015/−0.178）；motion 验证 |
| R4B-07 | 背景鱼影 1–2 群，低对比 | **PASS（待所有者看图）** | F1/F3/F4/F5/F6；2 组 5+5=10；色 #5f7c86/#6a8790/#7d97a0（L42–56% vs 银白 98%）；可见 Chrome 两张 + 另一时刻 |
| R4B-08 | 背景鱼影复用现有鱼原型，不进入正式鱼群系统 | **PASS** | F2（geometry/material `===` silver-streamline；单网格 count10）；F8/F9（不修改 fishSystem stats/units/schools/uTime；insplash 0；不进 getSchoolStatus/图鉴/stepHerd/碰撞/水花）；隔离性独立复核 |
| R4B-09 | 环境生命不影响正式鱼群、图鉴和赶鱼 | **PASS** | F8/F9/O8（隔离：不修改 fishSystem/不进网格/共享资源不释放）；motion/截图 fish total 90、fled/pending/recovering 0、splash 0、codex ring false、herd 不变、school 6 群；既有 201 测试零改动全过；boat/controls/view 未改 |
| R4B-10 | 水下 Pass 分类正确 | **PASS** | aboveWater gulls/shadows=true、turtles/fish 未设；main.js 创建早于首帧 renderUnderwater 扫描；实测主 +4/水下 +2（still 321→325/50→52；tris +3,499/+3,204）；无头/水下图一致；F9 断言 |
| R4B-11 | InstancedMesh 数量和 Draw Call 预算达标 | **PASS** | 4 个新 InstancedMesh（gull 1/shadow 1/turtle 1/fish 1）；主 +4（≤4）、水下 +2（≤4）、整帧 +6（≤8）；新 Pass 0；新灯光 0；新依赖 0；实测三窗口一致 |
| R4B-12 | 三角形预算达标 | **PASS** | 主 +3,499、水下 +3,204（各 ≤8,000）= 51×5 + 8×5 + 102×2 + 300×10；getStats 实测；Node 回退 1,199/904 另记 |
| R4B-13 | 桌面浏览器动态视觉证据齐备 | **PASS** | 10 张必需 PNG（1440×900，可见 Chrome，最终构建）+ 6 动态 PNG + `motion-r4b.json`（8.02s/41 样本）+ capture-after/README；gull 相位/影子同步、turtle 两位置/非静态、bg fish 两时刻、fish 90 未惊散；无录屏（采用允许的替代证据） |
| R4B-14 | 性能和 Console 无回归 | **PASS** | 可见 Edge 三窗口：60.01/60.00/60.06 → 60.01/60.03/59.95；退化 0/+0.05/−0.18%（≤15%）；帧间隔 p95 16.8 均；>25ms 0/0/0（before still 1 帧噪声）；FPS ≥59.95 ≥29.9；console 0；实例 5/2/10 未隐藏 |
| R4B-15 | 测试和构建通过 | **PASS** | `npm test` 249/249（既有 201 零改动 + 新增 48）；`npm run build` 成功 `index-DAU4ojRE.js` 131.79 kB；5194 一致；既有测试未删未放宽 |
| R4B-16 | Worker-B 独立审查通过 | **PASS** | reviewer-r4b 独立复审（.draft/P3/R4B/worker-b/审查报告.md）：R4B-01..16 全部 PASS、无阻塞问题；独立重算 14,400 点路线、4,000 采样×306 顶点海龟净空（0.0363/0.0404；最高 −0.1015/−0.178）、背景鱼/隔离/dispose/三角/预算/证据 SHA 全部复核通过；非阻塞项（T10 重名、注释、断言标签等）已修/已记 §13 |
| R4B-17 | 已合并并推送远端 Main | **PASS（见 §16）** | ff-only 合并 + push；`origin/main` = 最终记录提交；本地=远端、工作区干净 |

## 15. 交付物对照（任务书 §十三）

- `src/game/ambient-life.js`（新，982 行）✓
- `tests/ambient-life.test.js`（新 48 条）✓
- `docs/screenshots/r4b/`：10 张必需原始 PNG + 6 张动态 PNG + `motion-r4b.json` ✓
- `docs/reports/R4B交付报告.md`（本文件）✓
- 实际基线 SHA：863fdd5 ✓；实施提交 SHA：35f79bd → e198a19 → d13842e ✓；最终 main SHA：§16；海鸥数量/路线/速度 §3；海龟数量/草床/路线/高度 §5；背景鱼位置/数量/颜色/复用 §6；InstancedMesh 数量 §7/§3–6；aboveWater 与水下 Pass 分类 §7/§10；完整测试/构建输出 §8（`.draft/P3/R4B/test-output.txt`、`build-output.txt`）；截图/录屏 §9；双 Pass calls/tris §10；性能前后对比 §10；Worker-B 审查 §11 + §16；遗留 §13

## 16. 独立复审与合并推送核对

- **独立复审结论**：eviewer-r4b（独立只读，报告 .draft/P3/R4B/worker-b/审查报告.md）：**R4B-01..16 全部 PASS、无阻塞问题**；R4B-17 待合并/推送（现已满足）。非阻塞项（T10 重名、±0.02 注释、断言标签、getStats() 小对象、影子斜坡遮埋、all-life-detail 海龟不显眼）已修或见 §13。
- 基线：main = origin/main = 863fdd55885318fa3a78ce761b1bb7960bb3fba9（2026-12-25 核对一致；未回退、未覆盖任何提交）
- 实施提交：35f79bd（实现）、e198a19（海鸥路线覆盖岛上空）、d13842e（海龟鳍肢不穿海床/整体水下）、aca28b（测试编号/注释；构建 hash 不变）
- 交付提交（16 张 PNG + motion JSON + 本报告）：e98b086e5dfc94707863bc41ddf05b710983ddf5（docs(r4b): 收录 R4B 截图、动态证据与交付报告）
- 合并方式：**ff-only 快进**，无独立 merge commit、无冲突、无 force push；合并前分支 HEAD = e98b086，合并后 main = e98b086
- 推送：git push origin main → 863fdd5..e98b086  main -> main；eature/r4b-ambient-life 同时推送（new branch）
- **最终 Main SHA（合并推送时）= e98b086e5dfc94707863bc41ddf05b710983ddf5**
- 随后仅在 main 上追加本段核对记录（只改 docs/reports/R4B交付报告.md，不改代码/测试/截图/证据；提交信息 docs(report): 记录 R4B 合并与推送核对），使 main 前进到该记录提交；当前 origin/main 即该记录提交（git rev-parse origin/main 可核对），其父为 e98b086
- 合并后核对（git fetch origin; git status --short; git rev-parse HEAD; git rev-parse origin/main; git log -7 --oneline --decorate）：工作区干净；本地 main 与 origin/main 指向同一提交；R4B-17 满足；阶段结束，不启动 R5、不改天气/昼夜/HUD/音频/水面，等待负责人与 GPT 独立审查


