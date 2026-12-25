# PIRATE-FISH-R4A 交付报告：船只点状 V 形泡沫尾迹

## 0. 基线与提交

- **实际基线 SHA**：`main` = `origin/main` = `57f2aa7fd5335e33725d8f96c44cf4cad4e2a9c5`（核对时一致、工作区干净，未回退）
- **开发分支**：`feature/r4a-dotted-foam-wake`（自 `57f2aa7` 创建）
- **TASK-00 栈桥碰撞（前置补丁）**：`6b1ee3b` `fix(boat): 栈桥增加碰撞，自动航行被挡住时放弃目标`（`.draft/P3-dock.patch` 经 `git apply --check` 通过后 `git am`；4 文件 +117/−1；测试 174→181）
- **实施提交**：`23fe3f9` `feat(wake): 点状 V 形泡沫尾迹`（新增 `src/game/wake-foam.js` 484 行、`src/main.js` 仅 +24 行 0 删除、新增 `tests/wake-foam.test.js` 20 条；201/201）
- **A/B 决策提交**：`6f8c6c4` `feat(wake): 默认采用仅点状泡沫（B 方案）`（默认 variant B；同步默认断言并加强 A/B 断言；+18/−10）
- **文档提交**：`docs(r4a): 收录 R4A 截图与交付报告`（10 张原始 PNG + 本报告）
- **合并方式**：ff-only 快进合并到 `main`（无独立 merge commit、无冲突、无 force push），并推送 `origin/main` 与功能分支；随后追加一次仅文档的合并核对提交（见 §16 合并与推送核对）
- 报告与截图入库；阶段结束、不启动 R4b。

## 1. 多智能体执行

| 角色 | 承担 | 共享任务 | 结果 |
|---|---|---|---|
| Main（Lead） | 基线核对、Task-00 补丁、分派、A/B 决策、整合、合并推送、最终验收 | — | 完成 |
| Worker-A（worker-a-r4a） | 唯一代码写入者：TASK-01~05 + 构建 + 提交 | task-10 | completed（`23fe3f9`、`6f8c6c4`） |
| Worker-C（worker-c-r4a） | 只读代码：before/after 浏览器证据、A/B 对照、性能 | task-9 / task-11 | completed |
| Worker-B（worker-b-r4a） | 只读独立审查：代码/测试/数学/证据复核 | task-12 | completed（PASS） |

证据（不入库）：`.draft/P3/R4A/`（`before/`、`after/`、`scripts/`、`worker-b/`）；Worker-A 报告 `.draft/P4/R4A/worker-a/`；任务书/补丁解压于 `.draft/P4/R4A/book/`。仓库交付物：`docs/screenshots/r4a/`（10 张原始 PNG）、`docs/reports/R4A交付报告.md`。

## 2. 修改文件（`git diff --stat 57f2aa7..HEAD`：6 文件 +1466/−1）

| 提交 | 文件 | 说明 |
|---|---|---|
| `6b1ee3b`（TASK-00） | `src/game/boat.js` +43、`src/game/scene-art.js` +10、`src/main.js` +12/−1、`tests/dock-collision.test.js` +53（新） | 栈桥细长障碍按船体三点圆（`BOAT_HULL_OFFSETS [-1.6,0,1.6]`、半径 1）碰撞；自动航行被挡住时放弃目标；未改加速度/最高速/转向/既有碰撞逻辑 |
| `23fe3f9` | `src/game/wake-foam.js`（新 484 行） | 点状泡沫系统：单 `InstancedMesh` 容量 128、对象池、V 形切线、扩散/淡出/回收、船侧水花、确定性 RNG、`instanceAlpha` 着色注入、A/B debug |
| | `src/main.js`（仅 +24 行、0 删除） | 初始化创建并 `world.add`（早于 `start()`/首次 `renderUnderwater()`）；`updateBoat` 中紧随 `updateBoatWakeTrail` 调用；debug `getWakeFoamState/getWakeFoamParticles/setWakeVariant/getWakeVariant` |
| | `tests/wake-foam.test.js`（新 20 条） | 覆盖任务书 TASK-05 的 20 项 + main 源码守护 |
| `6f8c6c4` | `wake-foam.js`、`main.js` 注释、`tests/wake-foam.test.js` | 默认 `WAKE_VARIANT_DEFAULT='b'`；默认断言改 B 并加强 A/B 切换断言（未放宽其它断言） |

未改动：`boat-feedback.js`（采样参数/逻辑保持：间距 0.28、寿命 2.8 s、上限 48、speed<0.18 停采、断口 12）、`boat-model.js`（尾带/尾浪臂/船尾泡沫圆/短泡沫条几何与接口未动）、`controls.js`、`view.js`、`water.js`、`boat.js`（仅 TASK-00 补丁）、鱼群/惊散水花/赶鱼/图鉴、资产、依赖（Three 0.170.0 / Vite）、`existing 181 tests` 零改动；无新渲染 Pass/灯光/后处理/外部依赖。

## 3. 对象池结构与容量（TASK-01）

- **单 `InstancedMesh`**，容量固定 **128**；共享几何 `CircleGeometry(0.5, 8)` 放平（rotateX）后按实例矩阵做椭圆缩放（ellipse 0.66–0.92）并旋转；共享 `MeshBasicMaterial`（transparent、depthWrite=false、castShadow=false、`renderOrder=3`、`frustumCulled=false`）；`count` 恒 128。
- **逐实例透明度**：`InstancedBufferAttribute('instanceAlpha')` + `onBeforeCompile` 注入（vertex `attribute float instanceAlpha` → `varying vFoamAlpha`；fragment `diffuseColor.a *= vFoamAlpha`）+ `customProgramCacheKey='wake-foam-instance-alpha-v1'`；实例色 4 种浅白/淡青白（无纯白），峰值 alpha 0.42–0.68。
- **对象池**：128 个预分配粒子槽 + 游标轮转；池满策略 = **拒绝新增并 `dropped++`**（不回收旧粒子、容量不增长；被拒点仍标记已处理避免重复计数）。过期粒子（`age ≥ life`）回收；无活跃粒子时 `visible=false` 且不再重写实例缓冲。
- **确定性**：`mulberry32(seed)`（main 传 `0x7a4e0f`）；时间全部由参数 `now` 传入；模块内无 `Date`/`performance`/`Math.random`；同输入同种子逐字节一致。无效输入（NaN/空数组/非数组）不污染状态。不改 `boat`/`points`（冻结对象通过）。
- **每个采样点只生成一次**：`WeakSet` 按 `boat-feedback` 采样点对象引用去重；采样点对象引用稳定（现有 `updateWakeTrail` 行为）。
- **容量余量**（Worker-B 独立重算，60 seeds，60fps）：6.5 速 10 s 峰值 **100/128**（seed 47）、0 dropped；60 s 长跑峰值 99、0 dropped；理论最坏 ≈ 107/128（余量约 16%）；4.5 速 10 s 峰值 90/128；60/30/120/10 fps 20 s 峰值 99，均 0 dropped。

## 4. 寿命、尺寸、发射频率、水花

| 项 | 参数/实现 |
|---|---|
| 主泡沫直径 | 0.15–0.45（y = 0.035） |
| 主泡沫寿命 | 1.5–2.2 s（`age ≥ life` 回收）；alpha `(1−t)^1.15`；size `1 − 0.4t`（末段约 60%） |
| 每采样点枚数 | speed ≤ 4.5：2–3（第三枚概率 0.45）；speed > 4.5：固定 2 |
| 采样来源 | 既有 `boat-feedback.updateWakeTrail` 采样点（0.28 间距、2.8 s 寿命、48 上限），**不另建采样** |
| 侧向扩散 | 初始 0.06–0.18 → 随年龄 ease-out 增至上限 **1.6**（1.6 为硬上限） |
| 船侧水花（TASK-02） | 仅 `speed > 2.5` 时按航行**距离**发射：每 1.2 单位至多 1 枚（≥1.2 间隔；距离 = `max(speed×dt, 位置位移)`，位置位移按 `speed×0.25s` 封顶防瞬移刷屏）；尺寸 0.08–0.16；寿命 0.55–0.95 s；y=0.04；后向 1.4–2.4 / 侧向 0.95–1.45（Worker-B 用 GLB 实测水线船半宽约 0.49、舷缘最大 0.92 → 侧向 ≥0.95 不压水线船体；Worker-A 报告"半宽约 0.85"偏保守，结论成立）；复用同一池；静止/低速不发射；不改船物理 |
| 观测数据 | after-normal：active 72（70 wake / 2 splash）、emitted 178、dropped 0、points 66、splashes 12；after-slow（speed 1.48）active 8、points 3（稀疏）；after-boost（6.425）active 85（81/4）、emitted 146、dropped 0 |
| 颜色 | 浅白/淡青白 4 色（`#f2fffb` 系等，无高不透明纯白） |

## 5. V 形算法（TASK-01）

- 对每个采样点用**前后邻点**求局部切线：中间点 `tangent = next − prev`，链首仅用 `next`；**每个点必须有有效下一邻点**（`distance ≤ 1`）才生成 → 首点与当前尾点等待下一个采样点出现；`distance > 1` 视为断口，不跨断口求切线、不生成（不生成跨断口泡沫）。
- 法线 `(dz/len, −dx/len)`（与轨迹垂直），**不使用船头 heading**；左右两侧 `side = ±1` 各至少 1 枚，第三枚 50% 为中心小泡沫（不扩散）、50% 为偏侧小泡沫（0.3–0.75 偏移）。
- 侧向偏移随年龄增大（ease-out，上限 1.6）；同时 alpha 变淡、size 变小；寿命结束回收；弯道处切线随采样点航迹变化（测试覆盖弯道局部法线）。
- **设计取舍（已记录）**：尾采样点也等下一邻点 → 船尾最近 0.28 单位暂不生成新泡沫（4.5 速 ≤~0.06 s；低速首泡延迟：0.2 速 1.42 s、0.5 速 0.57 s、1 速 0.28 s、2.5 速 0.12 s、4.5 速 0.07 s、6.5 速 0.05 s）；停船时最后 0.28 单位不补生成，但 2.5 s 内全部消散成立。换取中间点全部使用前后双邻点切线。
- 停航再启动：旧泡沫已清零（active 0、visible false、particles 0）→ W 1.5 s 后 active 35、全部 age ≤1.45 s、相对"停点→船位"线段最大偏离 **3.778 u**（≤4 u）、`trailVisible=false` → 无跨断口长白线。

## 6. 连续尾带去留与最终透明度（TASK-03）

- **A**：点状泡沫 + 极淡底衬（`wakeTrail` 材质 opacity = **0.30**，在 0.25–0.35；尾浪臂共用材质随之变淡）。
- **B**：仅点状泡沫（`wakeTrail.visible = false`，尾浪臂随父级隐藏；**`updateBoatWakeTrail` 仍每帧调用，接口保留**；材质 opacity 恢复 0.78）。
- **最终选择：B**（`WAKE_VARIANT_DEFAULT='b'`，默认 `trailVisible=false`、`trailOpacity=0.78`）；`setWakeVariant('a')` 仍可切 A 做对照（debug 用）。
- **选择依据**（同位置同判据 A/B，最终构建重拍，boat 差 0.001 u，camera 相同）：
  - 像素（尾迹通道/连续块）：before 尾迹白像素 764、连续块最大 237 px；A 134 / 最大 45；**B 98 / 最大 18**；A−B 尾迹区亮度 mean **+0.77**、p95 **+6.3**、max 52.6、>10 亮度 **1,246 px**、>20 259 px → A 仍有旧尾带约一半的连续亮带贡献。
  - vision（全图/裁剪）：before 明显连续白带；A 仍可见较淡连续白带、轻微拖影/雾状；**B 仅分离点状泡沫、具 V 形趋势、更干净自然**。
  - 性能：B 相对 A 双 Pass 各少 6 calls / ≈516 tris。
  - 结论：A 仍有白色拖影/雾状模糊 → 按任务书标准选 B；`docs/screenshots/r4a/r4a-variant-a.png`、`r4a-variant-b.png` 保留对照。
- **船尾泡沫圆与短泡沫条**（`boat-model.js` 的 `wake`/`wakeFoam`）：保留原系统、未改动/未删除（当前运行时最大 opacity 仅 0.09/0.065）；B 下未观察到与点状泡沫重复到需要调低（如后续负责人认为需要可只降 `updateBoatWake` 回写系数，不改几何/接口）。

## 7. 接线与不进入水下 Pass（TASK-04）

- `src/main.js:70` 模块初始化阶段创建并 `world.add`（紧随 splash 系统，早于 `start()` 加载与首次 `renderUnderwater()` 的 `dryMeshes` 扫描）；`userData.aboveWater = true` → 进 `dryMeshes`，水下 Pass 跳过。
- `src/main.js:228` `updateBoat()` 中紧随 `updateBoatWakeTrail(...)` 之后调用 `wakeFoam.update(boatWakeTrail.points, time, boat)`——同一 `time = performance.now()/1000`、同一 points 数组；`debug step(dt)` 走 `updateBoat(dt)` 自动生效；主循环正常也生效。
- **main.js 相对 R3.5 仅新增行**（TASK-00 补丁改 1 行 import 属补丁；泡沫提交 +24 行 0 删除；B 默认提交仅改 1 行注释）；`tests/boost.test.js` 的 main.js 源码守护仍通过。
- **运行证据（泡沫自身不进水下 Pass）**：A 变体 vs before 同判据：主 Pass **+1 call / +1,024 tris**、水下 Pass **+0**（51/90,228 与 before 51/90,228 同）；B 默认 vs before：主 −5 calls、水下 −6 calls（**隐藏既有连续尾带** wakeTrail+2 臂导致，两 Pass 各 −6 calls/约 −516 tris；既有尾带未标 `aboveWater`，本就同时出现在两 Pass，属既有性质，不是泡沫进入水下 Pass）；算术闭合：274−6+1=269、196,714−516+1,024=197,222、51−6=45、90,228−516=89,712。
- 无新 Pass/灯光/后处理/依赖；不改物理/Shift/摄像机（`tests/boost.test.js` 23/23、`tests/dock-collision.test.js` 7/7 均通过）。

## 8. 自动化测试与构建

- **`npm test`：201/201 通过**（基线 181：原 174 + TASK-00 新增 7；再加 `tests/wake-foam.test.js` **20** 条；0 fail / 0 skip / 0 取消；约 9–10 s）。`node --test tests/wake-foam.test.js` 20/20；`tests/boat-feedback.test.js` 9/9；`tests/boost.test.js` 23/23；`tests/dock-collision.test.js` 7/7。既有 181 测试零改动、断言未放宽。
- 完整输出：`.draft/P3/R4A/test-output.txt`、`.draft/P3/R4A/build-output.txt`；Worker-A 明细 `.draft/P4/R4A/worker-a/test-output-b-default.txt`、`build-output-b-default.txt`。
- **`npm run build` 成功**：`dist/assets/index-CNfiGed9.js` 114.06 kB（gzip 约 41.7 kB）+ `index-Cjp9ZDBM.css`；仅既有 chunk>500 kB 提示；5194 预览指向该 hash。
- **`tests/wake-foam.test.js` 20 条对应 TASK-05 1–20**：InstancedMesh / 容量 128 / 每点一次（WeakSet）/ 每点 2–3 枚 / 左右 V 形 / 弯道局部法线 / 扩散随年龄单调 ≤1.6 / 变淡变小 / 寿命 1.5–2.2 s / 停船 2.5 s 内活性 0 / 池满不增长 / 同输入同种子一致 / 无效输入无污染 / 不改 boat / 旧采样点不重复 / `aboveWater===true` / 无粒子隐藏 / 水花仅 speed>2.5 / 6.5 速 10 s 含水花无丢弃 / 停航再启动不跨断口；另含 4 色、默认 B、A/B 切换与 main 源码守护断言。

## 9. 浏览器验收（TASK-06）

条件：**可见 Chrome 159**（非 headless）、1440×900 dpr1、High、窗口按 PID `HWND_TOP(0)+SetForegroundWindow` 置前（无 TOPMOST）、`visibility=visible`、`focused=true`、正常 `requestAnimationFrame` 主循环（不冻结、不用 `step()`）、固定种子 `0x2f6e2b1`；每张均 fish flee/pending/recovering=0、splash=0、console 0；相机默认 distance 30、不缩放；固定路线 `setBoatPosition(-12,42)` → `setAutoTarget(28,42)`，normal 判据 `speed≥4.49 && x≥2` 后截图（before 与 after-normal 同判据：boat x 3.235 vs 3.310，Δ0.075 u ≈1.1 px；camera bounds 相同）。

| 截图（`docs/screenshots/r4a/`，原始 1440×900，未缩放/未拼接） | 状态/实测 | 主 Pass / 水下 Pass |
|---|---|---|
| `r4a-before-normal.png` | before（旧连续尾带）：speed 4.495、x=3.235、d=30 | 274 / 196,714；51 / 90,228 |
| `r4a-after-normal.png`（默认 B） | speed 4.495、x=3.310、d=30；active 72（70/2）、emitted 178、dropped 0 | 269 / 197,222；45 / 89,712 |
| `r4a-after-slow.png` | speed 1.480、active 8、points 3、emitted 8（稀疏） | 284 / 207,258；46 / 90,284 |
| `r4a-after-boost.png` | speed 6.425、progress 1、keys [ShiftLeft]、camera 37.876、bounds ±60.602/±37.876；active 85（81/4）、dropped 0 | 294 / 214,654；48 / 91,144 |
| `r4a-after-turn.png` | S+D 转向，航向变化 −60.7°、speed 1.518、active 26、沿弯曲航迹 | 286 / 208,534；46 / 90,284 |
| `r4a-after-stopped.png` | 停船 +263 ms：speed 0、active 29（衰减中）、visible true | 267 / 197,094；45 / 89,712 |
| `r4a-after-stop-2s.png` | 停船约 2.0 s：**active 0、visible false、particles 0**、emitted 200 不再增长 | 266 / 196,070；45 / 89,712 |
| `r4a-variant-a.png` | A：variant a、trailVisible true、trailOpacity 0.30；active 78、boat x=2.860 | 275 / 197,738；51 / 90,228 |
| `r4a-variant-b.png` | B：variant b、trailVisible false、trailOpacity 0.78；active 78、boat x=2.861（Δ0.001 u） | 269 / 197,222；45 / 89,712 |
| `r4a-near-shore.png` | 珊瑚环礁北侧：距岛心 19.72 u、轮廓半径约 9.76 → 碰撞余量约 7.98 u、泡沫扩散 ≤1.6 → 泡沫距碰撞边界 ≥6.36 u；active 66、dropped 0；沙滩/岸线/水边无白块、不铺滩 | 263 / 196,010；42 / 89,996 |

- **停船 2.5 s**：页面内 40 ms 观察器首次 `active=0 && visible=false && particles=0` 在停船后 **1,570.3 ms**（≤2,500 ✓）；停船约 2.0 s 截图已清空；清空后 600 ms `emitted=200` 稳定（Worker-B 独立重算 6 seeds hiddenAfter 1.97–2.12 s，≤2.5 ✓）。
- **短停再启动**：见 §5（停点→重启无跨断口长白线，clean=true）。
- **视觉复核**（Worker-C + Worker-B 独立看 10 张 + 像素/裁剪）：普通巡航清晰点状 V 形（无连续白带）；低速稀疏但可见；满加速仍是分离小点、不成雾带（严格尾迹通道 59 px/14 块/最大 25 px，旧尾带为 764/237）；转向沿弯曲航迹；停船自然消散；近岸无白块；水花稀疏不挡船；鱼/水花/图鉴/HUD 正常，无黑块/裁切/贴图缺失。
- **异常处理记录**：首轮 after boost 性能窗口遇一次窗口失焦（blur 清空 keys → Shift 丢失）→ 已给性能脚本加"预跑/采样输入丢失检测 + 整窗重跑（≤4 次，attempts 入 JSON）"并重跑；最终 normal/boost 均 attempt 1、progress 1、speed max 6.485、`boostingAll=true`；首轮数据丢弃。

## 10. 性能与预算（TASK-07）

可见 Edge 137、1440×900 dpr1、High、targetFps 60、RTX 2060（ANGLE D3D11）、窗口置前（HWND_TOP(0)，无 TOPMOST）、`visibility+focused`、console 0；before（`6b1ee3b`）与 after（`6f8c6c4`，默认 B）同路线/输入（键盘方向组合，10 s 窗口，含 2 次 ≥90° 急转弯，船速全程 >0）：normal 起点 (-16,52) W 预跑 1600 ms；boost 起点 (-18,54) Shift+W 预跑 1800 ms，Shift 全程按住。

| 窗口 | FPS（帧/时长） | 渲染帧间隔 median/p95/max/std ms（>25ms） | 主 Pass calls / tris | 水下 Pass calls / tris |
|---|---|---|---|---|
| normal before | 60.03（602/10.028s） | 16.7/16.9/17.2/0.167（0） | 272–302 / 196,274–211,438 | 51–52 / 89,916–90,752 |
| normal **after** | **60.03**（602/10.028s） | 16.7/16.9/17.2/0.147（0） | **267–297** / 197,094–212,210 | **45–46** / 89,712–90,284 |
| boost before | 60.01（601/10.015s） | 16.7/16.9/17.3/0.151（0） | 272–305 / 196,466–212,758 | 51–54 / 90,108–91,708 |
| boost **after** | **60.00**（602/10.033s） | 16.7/16.8/17.2/0.117（0） | **267–300** / 197,094–213,290 | **45–48** / 89,712–91,144 |

- rAF 间隔 before/after 均 median 8.3 / p95 8.7 / max 9.0、>25 ms 0（std 0.194–0.207）；FPS 均 ≥ 60（≥59 门槛 ✓）；帧间隔 p95/max 无退化；无掉帧尖峰、无卡键（keys 结束 `[]`、`boostingAfterRelease=false`）。
- **预算与口径**：
  - 泡沫自身增量（A vs before 同判据）：**单 Pass draw call +1（仅主 Pass，≤4 ✓）；水下 +0；整帧 +1（≤8 ✓）；三角 +1,024（128×8，≤8,000 ✓）；新增 Pass 0；新增依赖 0**。
  - 最终 B vs before 整体：主 **−5 calls**（−6 隐藏尾带 +1 泡沫）、水下 **−6 calls**、整帧 **−11**；三角：主 **+508**（区间 +532~+820，视位置/尾带点数/鱼群帧差）、水下 −204~−564（隐藏旧尾带所致）。**calls 的下降来自隐藏既有连续尾带，不是泡沫的减量**；泡沫自身增量按上一行口径。
  - 与预算对照：即使不算尾带隐藏，泡沫自身也满足 ≤4/≤8/≤8,000、水下 0、新 Pass 0。
- 转弯：after normal 100.8°/99.9°（≥90° 用时 3,863/3,853 ms、峰值偏航 34.0/33.8°/s、最低速 1.26）；after boost 99.9°/100.2°（3,567/3,486 ms、36.7°/s、最低速 1.82）；`turnCount90=2`；normal speed 1.26–4.4928、boost 1.82–6.485、`boostProgress` 恒 1、`boostingAll=true`；安全距离 normal 岛岸 ≥13.39 u / 鱼群 ≥26.81 u，boost 12.02/25.07 u；fish/splash 0。

## 11. Worker-B 独立审查（摘要）

- 报告：`F:\DSH\blender-demo\海盗惊鱼\.draft\P3\R4A\worker-b\审查报告.md`（初步 `初步审查发现.md`、复核脚本 `verify-after.mjs`、`pixel-verify*.py`、`runtime-check.mjs`、`probe-trail-calls.mjs`、`recompute.mjs`）。
- **结论：PASS（R4A-01..14；R4A-15 待 Lead 合并推送后核对——本报告 §16 完成后即满足），无阻塞问题，无需 Worker-A 修复。**
- 独立核实（自己读代码/JSON/PNG、独立重算）：
  - 范围：`git diff 57f2aa7..HEAD` 仅 6 文件（TASK-00 补丁 4 个 + wake-foam.js/测试新增；main.js 接线）；boat-model/boat-feedback/controls/view/water/鱼/水花/赶鱼/依赖未改；既有 181 测试零改动。
  - 默认 B 落地：`WAKE_VARIANT_DEFAULT='b'`；默认 `trailVisible=false`/`trailOpacity=0.78`；`setWakeVariant('a')` → true/0.30；测试改动仅同步默认断言并加强 A/B 断言。
  - 独立复跑：`npm test` 201/201；wake-foam 20/20、boost 23/23、boat-feedback 9/9、dock-collision 7/7；构建 `index-CNfiGed9.js` 114,063 B、5194 一致。
  - 独立无头运行时复核：默认 variant b / trailVisible false / opacity 0.78；切 A true/0.30；航行 active 44、dropped 0；停船 2.5 s 后 active 0/visible false/particles 0；console 0。
  - 像素独立复算完全复现：before 764/6/237 → A 134/14/45 → B 98/14/18；A−B mean +0.77、p95 +6.28、>10 1,246 px；A→B 双 Pass 各 −6 calls/−516 tris；同位置静止探针确认隐藏既有尾带贡献 12 calls（tris 不变），非泡沫增量。
  - 泡沫自身：A vs before 主 +1 call/+1,024 tris、水下 +0；B vs before 主 −5、水下 −6、整帧 −11；算术闭合（274−6+1=269、196,714−516+1,024=197,222、51−6=45、90,228−516=89,712）。
  - 停船 1,570.3 ms 清空（≤2,500）；after-stop-2s active 0/visible false/particles 0、emitted 200 稳定；短停重启 active 35、age ≤1.45 s、最大偏离 3.778 u（≤4）、clean；近岸距岛心 19.723 u、轮廓约 9.75–9.77 u、碰撞余量约 7.96–7.98 u、泡沫余量 ≥6.36–6.38 u、无白块。
  - 性能：normal 60.03→60.03、boost 60.01→60.00 fps；帧间隔 p95/max 不变、>25 ms 0；after normal/boost 均 attempt 1、visibilityAll true、console 0；转弯 100.8/99.9、99.9/100.2°；船速全程 >0；fish/splash 0。
  - 10 张 PNG 与草稿 SHA-256 10/10 一致；全图/铺图 vision 复核（A 仍有淡连续带、B 仅点状 V 形）。
- 非阻塞观察/遗留（已并入 §13）：README 的像素表引用的 `tmp/analyze-ab.py`/`ab-pixel-analysis.json` 是另一套指标（8 邻域/最长连续列），不能直接产出该表（Worker-B 已独立复现表格数据，不影响结论）；`normalizeWakeVariant` 未知值回退 `'a'`（默认已 B，仅 debug API）；尾点等待设计取舍；船尾圆/短条未改；A/B 截图非同帧（Δ0.001 u）；仅桌面 1440×900。

## 12. 三层区分：实际执行 / 源码推断 / 未验证

**实际执行并验证**：`npm test` 201/201（Lead、Worker-A、Worker-B）；`npm run build` 成功；可见 Chrome 的 10 张原始截图与逐张状态/passes/wake 计数；A/B 切换（setWakeVariant）与双 Pass 差；停船 2.5 s 观察器（1,570.3 ms 清空）；短停再启动；近岸距离/无白块；可见 Edge 的 before/after normal & boost 10 s 性能（FPS、帧间隔、双 Pass、console、卡键、转弯角度/速度）；Worker-B 独立重算（池峰值 60 seeds、停船 hiddenAfter、A/B 像素、双 Pass 算术）；10 张 PNG SHA 一致。

**仅源码/数学推断（未逐一截图实测）**：池容量余量对更长航行（60 s）的理论峰值（Worker-B 模拟 99/128，非浏览器 60 s 实测）；尾点 0.28 单位延迟不补生成的视觉影响（已由慢速/停船截图间接确认可接受）；"水花不挡船"基于 GLB 水线半宽核算 + 视觉。

**尚未经过真实设备/人工验证**：仅桌面 1440×900 dpr1 High（任务书范围）；未做移动端/真机/其它分辨率（R4A 明确只做桌面）；未由真人用物理键鼠试玩（输入为 CDP 真实事件）；A/B 及画面 02/03/06 的主观"清晰/自然/层次"最终以项目所有者看图为准；长时（>60 s）峰值仅模拟；`step(dt)` 不按 dt 重算泡沫年龄（真实时间基准，debug 用，截图/性能用真实主循环）。

## 13. 未完成事项 / 待确认 / 限制

1. **尾点延迟设计取舍**：每个采样点都要等到下一邻点才生成泡沫（含尾点）→ 低速首泡延迟 1.4–1.6 s（0.2 速）、停船最后 0.28 u 不补生成；2.5 s 内全消散成立。换取中间点全部使用前后双邻点切线（首点等待为任务书明确要求）。如需"尾点立刻生成/低速首泡更快"可改为尾点用单侧 prev 切线，但会牺牲双邻点切线；本轮保留现设计，待负责人裁定。
2. **船尾泡沫圆/短泡沫条未改**（boat-model.js 未动；opacity 0.09/0.065）；B 下未观察到需降低的重复；如负责人认为需要可只降 `updateBoatWake` 回写系数（不删系统、不改接口/几何）。
3. **A/B 选择 B**：A 仍可见淡连续白带（像素/vision 证据）→ 按任务书选 B；A 仍可通过 debug `setWakeVariant('a')` 复现对照。最终画面（R4A-02/03/06）以项目所有者看图为准。
4. **before/after-normal 位置差** 0.075 u（同判据轮询/截图延迟内）；A/B 船位差 0.001 u；相机 bounds 完全相同；A/B 非同帧（鱼/水波/粒子有动画噪声）。
5. **既有连续尾带未标 aboveWater**：它在 before/A 时同时绘制进两个 Pass（被裁剪但计 call）；B 隐藏后双 Pass calls 各少 6——这是既有尾带性质，非泡沫进入水下 Pass；泡沫自身 aboveWater + A vs before 水下 +0 证明不进水下。
6. **首轮 after boost 性能窗口失焦**：blur 清空 keys → Shift 丢失；已加输入丢失检测与整窗重跑（attempts 入 JSON），最终 attempt 1 干净数据；首轮数据丢弃。
7. **README 像素分析脚本引用不一致**（草稿）：Worker-B 已独立复现表格数据（before 764/6/237 → A 134/14/45 → B 98/14/18；A−B mean +0.77、p95 +6.28）；不影响结论，草稿脚本未对齐。
8. 仅桌面 1440×900；无移动端/真机/真实触摸、无物理键鼠人工试玩；`r4a-after-stopped` 含衰减中的泡沫（设计：寿命 1.5–2.2 s），2.0 s 截图已清空；`r4a-after-slow` 泡沫稀疏但仍可见（active 8）。
9. 阶段结束：不启动 R4b、不顺带改其他资产；等待项目所有者与 GPT 检查远端代码、截图和证据。

## 14. 验收表（任务书 §八）

| 编号 | 验收内容 | 结果 | 依据 |
|---|---|---|---|
| R4A-01 | 基于原有采样系统 | **PASS** | 仅消费 `boat-feedback.updateWakeTrail` 采样点（WeakSet 引用）；`boat-feedback.js` 未改（间距 0.28/寿命 2.8/上限 48/speed<0.18 停采）；测试 3/15/20 |
| R4A-02 | 清晰的点状 V 形 | **PASS**（待所有者看图） | after-normal/boost/turn 截图；连续块最大 before 237 → B 18 px；仅分离点状、V 形趋势；旧连续带已隐藏；A/B 对照保留 |
| R4A-03 | 尺寸、透明度层次自然 | **PASS**（待所有者看图） | 直径 0.15–0.45、alpha 峰值 0.42–0.68、实例色 4 种浅白/淡青白（无纯白）、size `1−0.4t` 淡出；slow/boost 各密度可见；无纯白高不透明 |
| R4A-04 | 颗粒向两侧扩散 | **PASS** | 左右各≥1、第三枚中心/偏侧；侧向 ease-out ≤1.6；测试 5/7；截图 V 形 |
| R4A-05 | 停航 2.5 秒内全部消散 | **PASS** | 观察器 1,570.3 ms 清空；after-stop-2s active 0/visible false/particles 0、emitted 200 稳定；重算 1.97–2.12 s；测试 10 |
| R4A-06 | 船侧水花稀疏、不遮挡 | **PASS**（待所有者看图） | speed>2.5 按距离每 ≥1.2 u 至多 1 枚、size 0.08–0.16、寿命 0.55–0.95 s；侧向 ≥0.95 vs 水线船半宽 0.49；activeSplash 2–4；测试 18；截图 |
| R4A-07 | 不影响物理与 R3.5 加速 | **PASS** | boat/controls/view 未改；boost 23/23、dock 7/7；after-boost speed 6.425–6.485、progress 1、distance 37.876；不改 boat（测试 14）；性能窗口 keys 结束 [] |
| R4A-08 | 不进入水下 Pass | **PASS** | `userData.aboveWater=true`（源码+运行时）；A vs before 水下 +0 call/+0 tri（51/90,228）；测试 16；B 水下降低来自既有尾带隐藏 |
| R4A-09 | draw call 与三角预算达标 | **PASS** | 泡沫自身：单 Pass +1 call（≤4）、整帧 +1（≤8）、+1,024 tris（≤8,000）、水下 0、新 Pass 0、依赖 0；B vs before 主 −5/水下 −6/整帧 −11 |
| R4A-10 | 原 9 条尾迹测试通过 | **PASS** | `tests/boat-feedback.test.js` 9/9（文件未改） |
| R4A-11 | 新增测试通过 | **PASS** | `tests/wake-foam.test.js` 20/20（TASK-05 1–20 对应） |
| R4A-12 | 全量测试与构建通过 | **PASS** | 201/201；`npm run build` 成功（`index-CNfiGed9.js` 114.06 kB） |
| R4A-13 | 控制台无错误 | **PASS** | 10 张截图、A/B、停船、近岸、4 个性能窗口 console 均 0；Worker-B 无头复核 0 |
| R4A-14 | Worker-B 审查通过 | **PASS** | §11；报告 PASS（无阻塞问题） |
| R4A-15 | 已合并推送远端 `main` | **PASS** | §16 合并与推送核对（ff-only + push，origin/main = 最终记录提交；本地=远端、工作区干净） |

## 15. 交付物对照（任务书 §七）

- 基线 / 实施 / 合并 / 最终 SHA：§0 + §16
- 修改文件：§2
- 对象池结构与容量：§3
- 寿命、尺寸、发射频率：§4
- V 形算法：§5
- 连续尾带去留及最终透明度：§6（选 B；A 对照 0.30；B 隐藏、opacity 0.78、接口保留；船尾圆/短条未改）
- A/B 截图与选择依据：§6 + §9（`r4a-variant-a/b.png`、像素/vision 数据）
- 测试与构建输出：§8（`.draft/P3/R4A/test-output.txt`、`build-output.txt`）
- 双 Pass 性能数据：§10
- Worker-B 审查报告：§11（`.draft/P3/R4A/worker-b/审查报告.md`）
- 未解决问题：§13

## 16. 合并与推送核对

- 基线：`main` = `origin/main` = `57f2aa7fd5335e33725d8f96c44cf4cad4e2a9c5`（2026-12-25 核对一致；未回退、未覆盖任何提交）
- 实施提交：`23fe3f9`（实现）、`6f8c6c4`（默认 B）＋ TASK-00 `6b1ee3b`
- 交付提交（10 张截图 + 本报告）：`94599ca4e5d386e84c955768d48f37721a7acb61`（`docs(r4a): 收录 R4A 截图与交付报告`）
- 合并方式：**ff-only 快进**，无独立 merge commit、无冲突、无 force push；合并前分支 HEAD = 94599ca，合并后 main = 94599ca
- 推送：`git push origin main` → `57f2aa7..94599ca  main -> main`；`feature/r4a-dotted-foam-wake` 分支同时推送（new branch）
- **最终 Main SHA（合并推送时）= 94599ca4e5d386e84c955768d48f37721a7acb61**
- 随后仅在 `main` 上追加本段核对记录（只改 `docs/reports/R4A交付报告.md`，不改代码/测试/截图，提交信息 `docs(report): 记录 R4A 合并与推送核对`），使 `main` 前进到该记录提交；当前 `origin/main` 即该记录提交（`git rev-parse origin/main` 可核对），其父为 94599ca
- 合并后核对（`git fetch origin; git status --short; git rev-parse HEAD; git rev-parse origin/main; git log -5 --oneline --decorate`）：工作区干净；本地 `main` 与 `origin/main` 指向同一提交；R4A-15 满足；阶段结束，不启动 R4b


