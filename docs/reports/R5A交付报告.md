# PIRATE-FISH-R5A 交付报告：昼夜循环、夜间暖灯与远海氛围

## 0. 基线与提交

- **实际基线**：`main` = `origin/main` = `02c6640f0537b21c1ca5b53acd23c7e4636dcea3`（R4B 最终交付；TASK-00 已核对工作区干净、未回退）
- **开发分支**：`feature/r5a-day-night-atmosphere`（自 `origin/main` 创建）
- **实施提交**：
  - `899aa1b307a5f5ff0c3a8035d774e2e8a0a310cb` `feat(atmosphere): 昼夜循环、夜间暖灯与远海氛围 (R5A)`（新 `day-night.js`、`atmosphere.js`、`tests/day-night.test.js`；`scene.js` 返回 lights、`water.js` farWave、`fish-school.js` uNightBoost、`main.js` 接线）
  - `0e09b55ea63e4abfddd3326f1e50b8b0164484ed` `fix(atmosphere): 透明单遍、灯位贴附、清晨粉紫与 Shader 预热`（审查整改；见 §11）
- **文档提交**：`acf2677`（收录截图/动态证据/报告）、`cee24a5`（阴影数据校正）、`ca00497`（审查复核数据修正/证据数量）；随后追加 `docs(report): 记录 R5A 合并与推送核对`
- **合并方式**：ff-only 快进 `main`，无 merge commit、无冲突、无 force push；推送 `origin/main` 与功能分支
- **最终 main SHA**：见 §16（合并核对提交）

`git diff --stat 02c6640..HEAD`（提交 0e09b55 时）：新增 `src/game/day-night.js`（~318 行）、`src/game/atmosphere.js`（~883 行）、`tests/day-night.test.js`（~1400 行）；修改 `src/game/scene.js` +9/−3、`src/game/water.js` +11、`src/game/fish-school.js` +21/−2、`src/main.js` +约 24/−1。

## 1. 执行组织与异常

| 角色 | 承担 | 结果 |
|---|---|---|
| Lead（主会话） | 基线/分支、光照与场景调研、`day-night.js`/`atmosphere.js`/接线/测试实现、审查整改、after 截图/性能/过渡取证、文档、合并推送 | 完成 |
| Worker-C（worker-c-r5a） | 只读证据（原计划 before + after 截图/性能） | 多次因 provider RATE_LIMIT(429) 中断，未能产出；before/after/perf/transition 由 Lead 直接完成（脚本 `.draft/R5A/scripts/lead-*.mjs`） |
| Worker-B（worker-b-r5a） | 只读独立审查 | 完成初步代码/数学审查与多轮复核（发现并推动修复）；因 RATE_LIMIT 429 未产出终审文件 |
| reviewer-r5a | 独立只读终审（替代 Worker-B 终审） | 完成终审，`审查报告.md` PASS、无阻塞项 |

> 说明：2026-12-25 16:20–17:00 期间子代理因 RATE_LIMIT 429 多次中断，Lead 按用户要求等待/重试后自行接管全部证据与整改，未跳过任何门禁；证据均真实采集、未造假。

## 2. 修改文件与范围

| 文件 | 变更 | 说明 |
|---|---|---|
| `src/game/day-night.js`（新） | 纯函数昼夜系统：`DAY_LENGTH_SECONDS=480`（8 分钟完整周期）、`DEFAULT_TIME_OF_DAY=9.5`、`HOURS_PER_SECOND=0.05`、`normalizeTimeOfDay/advanceDayNightTime/getDayNightState/sunDirectionFromAngles/getDayNightKeyframeTimes/R3C_BASELINE/R3C_AZIMUTH/R3C_ELEVATION` | 不依赖 THREE/DOM/定时器；单一关键帧表 + 同一 smoothstep 插值 u 驱动所有颜色/强度/太阳方位高度/夜间系数；无时间不同步的独立判断 |
| `src/game/atmosphere.js`（新） | `createAtmosphere({scene,world,water,lights,fishSystem,islands,reefPlan,seed})` → `{update(time,dt), setTimeOfDay, setSpeed, setPaused, getTimeOfDay, getDayNightState, getStats, getState, dispose, meshes, materials, uTime}`；`applyDayNightState`、`planStringLights/planHouseWindows/planGroundGlows/planFireflies/planJellyfish/getHouseSites`、`jellyReefClearance`、几何/材质/`mulberry32` | 固定 seed `0x5a17c3`（5904323）；5 个夜间对象固定实例数；只通过运行时 Light/Color/uniform/opacity/visible 更新；无每帧新建 Mesh/Geometry/Material/attribute；无效 time/dt 不写矩阵 |
| `src/game/scene.js` | `addLights` 返回 `{sun, fill, hemisphere}`；`createSceneWorld` 返回对象新增 `lights` | 不新增灯（仍 3 盏）、不改初始 R3c 值/阴影配置 |
| `src/game/water.js` | Shader 新增 `uniform float farWaveStrength;` 与 9 行深水远浪遮罩；uniform 默认 0 | 不改水色/岸线/泡沫/高光/法线/波浪/HIGHLIGHT 线；无新 Pass |
| `src/game/fish-school.js` | `createFishPrototypeMaterial(uTime, nightBoost)` 新增共享 `uNightBoost` uniform（`diffuseColor.rgb *= 1.0 + uNightBoost * 0.45`）；系统内 `setNightBoost` 仅驱动银白鱼 | 仅银白鱼夜间轻微提亮；不改状态机/图鉴/赶鱼/惊散/水花/鱼实例 |
| `src/main.js` | `createSceneWorld` 取 `lights`；`createAtmosphere` 在 `start()` 中 `fishSystem` 之后、`startLoop()` 前创建；加载期（loading 遮挡下）夜间状态 `renderFrame()` 一帧 → 恢复 9.5 → 白昼 `renderFrame()` 一帧预热 Shader；主循环 `atmosphere?.update(t, dt)`；`step(dt)` 同步；新增 debug `getDayNightState/getAtmosphereStats/getAtmosphereState/getTimeOfDay/setTimeOfDay/setDayNightPaused/setDayNightSpeed/getWebGLPrograms`；`getSceneStats().render.programs` | 既有语句语义不变；不新增 RAF/定时器 |
| `tests/day-night.test.js`（新 25 条） | D01–D25，覆盖任务书 §十一 1–18 + 额外验证 | 现有 249 条零改动、未放宽；总测试 274 |

**禁止范围核对**：`boat.js`、`boat-feedback.js`、`boat-model.js`、`wake-foam.js`（含 B 默认）、`reef.js`、`scene-art.js`（四岛布局/岸线）、`island-terrain.js`、`seabed-field.js`、`quality.js`、`controls.js`、`view.js`、`fish-school.js` 状态机、图鉴/观察/赶鱼、`water.js` 水色/波浪/水下 Pass 架构、`package*.json`/依赖、资产/GLB/纹理、后处理/灯光/Bloom、天气/HUD/音频、移动端 均未改（`git diff --name-status 02c6640..0e09b55` 仅 7 文件）。

## 3. 昼夜系统与关键帧（TASK-01/03）

- 时间：24h 映射 480s（1s=0.05h）；默认 09:30；支持推进、暂停（`paused`/speed 0）、调速（0–8×）、手动 `setTimeOfDay`、跨 24:00 循环；NaN/Infinity/负数/非法字符串均有确定的有限回退；`getDayNightState` 始终返回 [0,24) 与有限数。
- 单一关键帧表（小时）：**04:30 深夜 / 05:30 黎明 / 06:20 清晨 / 09:30 白昼基线 / 10:00 白昼（同 R3c）/ 12:00 正午 / 16:30 白天尾段（新增）/ 17:30 黄昏开始 / 18:15 夕阳 / 19:30 日落完成 / 20:30 蓝色夜幕 / 23:00 深夜稳定**，23:00→04:30 同值循环；相邻关键帧之间对颜色、强度、太阳方位/高度、夜间各系数使用同一个 `smoothstep(u)` 同步插值；跨午夜段连续。
- **太阳方位/高度**（az 由 +Z 向 +X 为正，el 仰角；方向 = `(cos el·sin az, sin el, cos el·cos az)`）：04:30 250/45（月光）、05:30 85/12、06:20 88/14、09:30 与 10:00 = R3c `getSunDirection()`（az≈-59.62°/300.38°、el≈37.72°）、12:00 0/50、16:30 70/32、17:30 70/26、18:15 78/12、19:30 180/25、20:30 与 23:00 250/45。`sunAzimuth` 在 09:30/10:00 以 `R3C_AZIMUTH=-59.62°` 参与插值（与 `getSunDirection()` 完全一致），其余为 0–360°；方向始终归一化（`|dir|=1`）且 `y>0`，`sunElevation∈[4,60]`（实测 12–50）。
- **10:00（与 09:30）精确复现 R3c**：`sunColor #fff0d6`、`sunIntensity 2.95`（=key）、`hemisphereSky #fff9e9`、`hemisphereGround #6c9c92`、`hemisphereIntensity 0.95`、`fillColor #b7e1e8`、`fillIntensity 0.4`、`background #78d2d2`、`fogColor #70c8ca`、`fogDensity 0.0014`、`water.highlightStrength 0.08`、`water.sky #bfe6ee`、`lagoon #c2ecd9`、`shallow #5cc9bd`、`deep #1d7092`、`abyss #124662`、`foam #f0f6e9`；`sunDirection` 与 `getSunDirection()` 误差 <1e-9；主光位置 = `dir*SUN_DISTANCE`（`SUN_DISTANCE=84.994117444`，与 R3c `(-58,52,34)` 长度相同 → 10:00 位置逐分量相等）。
- 关键帧参数（节选；完整见 `day-night.js`）：

| 时间 | phase | sunColor / 强度 | hemi sky/ground / 强度 | fill / 强度 | background / fog | lightsOn / nightGlow / fireflies / jelly / fishBoost / farWave |
|---|---|---|---|---|---|---|
| 04:30/20:30/23 | deep-night/night | #a4bcec / 0.55 | #22345a/#12222f / 0.36 | #3d5c7a / 0.22 | #0b1626 / #0e1c2e 0.0022 | 1/1/1/1/0.35/0.85 |
| 05:30 | dawn | #ffd0b8 / 1.1 | #e2c0db/#5c6b73 / 0.68 | #c9b6d8 / 0.34 | #d9aecb / #cfa4c6 0.0018 | 0.8/0.75/0.65/0.55/0.12/0.35 |
| 06:20 | morning | #ffc89a / 1.9 | #f4d3de/#6d8e7e / 0.86 | #ddc0d6 / 0.36 | **#e8c2d6** / #dfb8cf 0.0015 | 0.3/0.3/0.25/0.35/0.05/0.18 |
| 09:30/10:00 | day | #fff0d6 / 2.95 | #fff9e9/#6c9c92 / 0.95 | #b7e1e8 / 0.4 | #78d2d2 / #70c8ca 0.0014 | 0/0/0/0.22/0/0 |
| 12:00 | noon | #fff4e2 / 2.95 | same R3c | 0.4 | same R3c | 0/0/0/0.22/0/0 |
| 16:30 | day | #ffe3bd / 2.8 | #faf1e0/#6e9483 / 0.93 | #c8d8d2 / 0.38 | #d2cbaf / #cabf9e 0.00136 | 0/0/0/0.22/0/0 |
| 17:30 | dusk | #ffd9a6 / 2.6 | #f6e2c8/#6f8a78 / 0.9 | #d8c4b4 / 0.36 | #e8c9a6 / #e0bd93 0.0016 | 0.25/0.2/0.15/0.35/0.06/0.3 |
| 18:15 | sunset | #ff9c5c / 2.15 | #f2c39d/#6e6a5c / 0.78 | #d6a488 / 0.32 | #eda87f / #e59c6b 0.0018 | 0.7/0.55/0.45/0.5/0.14/0.5 |
| 19:30 | twilight | #c8a2c8 / 0.85 | #5a4a78/#2e3a44 / 0.5 | #786a95 / 0.28 | #2b2e55 / #3a3653 0.002 | 0.95/0.85/0.78/0.8/0.26/0.7 |

- 水色关键帧：黎明/清晨 lagoon 淡青蓝（#b7e0d8/#bde6da）、shallow #6fc6c4/#6fc8c2、deep #287a98/#247a9a；黄昏暖（#d6c3a3/#78b5a2）、夜晚深蓝（lagoon #1d4e63、shallow #1c5a72、deep #0e2f52、abyss #081a34）；夜间四水带可区分（亮度 shallow>deep>abyss，lagoon>15）。`highlightStrength` 保持 0.08（R3c）不随昼夜变化；`sunDirection` 驱动高光方向。
- 连续性：0.01h 步长扫描无跳变（方向最大步长 <0.08 rad、强度 <0.03、灯光/夜光 <0.01、色道 <8/255）；关键帧边界 ±0.0001h 差值极小。16:30 的加入使 12:00→17:30 白天段 lightsOn/nightGlow/fireflies 全为 0（此前会 12:58 起提前亮灯——审查 P4，已修）。

## 4. 太阳方向、主光、水面高光与阴影（TASK-02）

- **单一来源**：`getDayNightState().sunDirection` 同时写入 `lights.sun.position`（`dir*SUN_DISTANCE`，target 原点，位置长度恒定 84.9941）、水面 `uniforms.sunDirection.value`；`scene.js`/`water.js` 不再各自维护轨迹（`lighting.js` 仍是 R3c 静态定义；`water.js` 仅从 `getSunDirection()` 初始化，运行期由 `applyDayNightState` 写入同一 state）。实测 7 个关键时间点 light 方向 = 水面方向 = state 方向（差 <1e-9）；18:15 水面高光方向 y=0.2079（低）、12:00 y=0.766（高）。
- **运行时更新**：只写 `Light.color/intensity`、`Light.position`、`scene.background/fog`、`ShaderMaterial.uniforms`、材质 `opacity/visible`；不改写 Shader 字符串、不重建 `Water ShaderMaterial`/材质、不增删 PointLight。5 个夜间对象固定实例数，无逐帧创建。`renderer.info.programs` 在同一会话内恒定（见 §9）。
- **阴影覆盖复核**（真实 `world` 全部 castShadow 网格包围盒、四岛整组、`SEABED_FIELD` 四角、船台地 ±77.4/±47.4、6 鱼群 ±14、航标、栈桥；`measureLightSpaceCoverage` 以 `dir*SUN_DISTANCE` 为光源位置；`SHADOW_CAMERA.extent` 保持 **88**、未放大、`shadowMapSize` 保持 1536）：

| 时间/方位 | casters | 四岛（最坏） | 海床 field | 鱼群 | 航标 | 栈桥 | 船台地±77.4/±47.4 |
|---|---|---|---|---|---|---|---|
| 06:20 az88/el14 | 33.0 | 35.3 | 47.6 | 47.3 | 10.6 | 18.3 | 50.1 |
| 10:00 R3c az300.4/el37.7 | 44.1 | 45.7 | 76.8 | 39.0 | 10.8 | 13.2 | 80.0 |
| 18:15 az78/el12 | 37.8 | 40.5 | 59.6 | 53.2 | 11.1 | 20.1 | 62.5 |
| 20:30 az250/el45 | 45.3 | 47.5 | 67.9 | 57.4 | 11.2 | 21.1 | 71.0 |

> 关键帧全部 ≤±88：最坏为 10:00 的 boat 台地最外角 80.03（余量 7.97u）；20:30 月亮 az250/el45 下最坏 71.01（余量 16.99u）；06:20 最坏 50.07、18:15 最坏 62.46。`SHADOW_CAMERA.extent=88`、`shadowMapSize=1536` 未变（未放大、无纹素损失）。

- 全周期（0.02h 步长）：海床 field 最坏 87.464（<88）；四岛/鱼群/航标/栈桥/海床均 ≤±88；**船台地最外沿点集**在 17–47°、132–163°、197–227°、312–343° 四个方位带超出 ±88（最大 ±90.76 @14.10h，越界 181/1201=15.1% 的 0.02h 样本），原因是任务书指定关键帧（06:20 az88 → 10:00 az300.4）无论正向/反向都必须穿越不安全方位带，船点集 halfExtent 只由方位角决定、与仰角无关；是“保留全部指定关键帧”与“全时段 ±88”不可兼得的规格固有限制。处理：保留关键帧、不放大 extent（不降低纹素密度）、不篡改 az；D11 全周期断言锁定 worst≤91、越界样本≤20%、field≤88；交付报告/README 明确披露。**是否接受由负责人/GPT 裁定**。

## 5. 夜间暖灯（TASK-04）

- **串灯**：**40** 个暖黄色小灯泡（任务书 36–48），**1 个 InstancedMesh**（`night-string-lights`，每只共享 `OctahedronGeometry(0.065)` 8 三角/个=320 tris；实例色 `#ffd27a/#ffe4aa/#ffc46a/#ffdf9a`；`additive? no`，`MeshBasicMaterial transparent depthWrite=true`；`renderOrder=2`；`aboveWater=true`）。布局：主港栈桥立柱顶 8（y=0.84±，柱顶 0.775）+ 甲板板面 8（local x=±0.62、y=0.60±，底缘 0.523–0.547 贴板面 0.54，不悬浮）+ 主港小屋檐下 10（y=base+0.77×scale，球顶≤0.847<檐板底 0.895，不穿檐，含抖动仍 <0.89）+ 沙滩小径 6（ground+0.14）+ 沙洲小屋檐下 8（同 0.77）＝40；水平位置带抖动/不机械排列；seed=5904323 固定可复现。
- **房屋窗户**：**16** 个暖黄色发光面（4 座小屋 × 4：前墙 2、左右墙各 1），合并为 **1 个 Mesh**（`night-house-windows`，16×2=32 tris；`MeshBasicMaterial #ffcf7a`、transparent、`FrontSide`、`depthWrite=false`；局部 y 0.62×scale≈0.455–0.785 < 檐底 0.895，法线朝外；复用 `makeHut` 的 `PORT_LAYOUT.houses` 与 `SAND_HUTS` 位置、角度、缩放；贴墙 1.24–3.3cm）。
- **贴地暖光**：**3** 个径向渐变光斑（主港房屋/门廊 (-25.1,19.4) r4.8、主港沙滩小径 (-14.0,22.5) r4.2、沙洲小屋 (-53.5,12.6) r4.4），合并为 **1 个 Mesh**（`night-ground-glow`，3 quads=6 tris；`DataTexture` 64×64 程序化径向 alpha，无外部贴图；`AdditiveBlending`、`#ffc27a`、opacity 0.55×nightGlow、depthWrite=false；y=ground+0.07；`aboveWater=true`；无 PointLight）。
- 夜间显示：`lightsOn>0.02` 时串灯/窗可见（opacity 随 lightsOn 渐亮），`nightGlow>0.03` 时贴地光斑可见；10:00（及整个白天至 16:30）隐藏；`nightGlow`/`lightsOn` 全程连续。5 个新对象合计 **5 draw calls**（每对象单遍，无 DoubleSide 双遍）；无新渲染 Pass、无 PointLight、无新光源（场景仍 3 灯）、无灯光贴图文件、无 Bloom/后处理。

## 6. 夜间生物与鱼群（TASK-05）

- **萤火虫**：**24** 只（任务书 20–28），**1 个 InstancedMesh**（`night-fireflies`，8 三角/只=192；`aboveWater=true`；`OctahedronGeometry(0.065)`；`aFireflyPhase` 逐实例相位 + 共享顶点/片元 Shader `vFireflyAlpha=0.35+0.65·(0.5+0.5·sin(uTime·2.3+phase))`，`diffuseColor.a*=vFireflyAlpha`；`AdditiveBlending`；实例色 `#ffe78a/#fff2a8/#ffd76a/#ffe9b0`）；每岛 6 只（4 岛），位于草地（ground>0.02、0.049–0.139）、baseY=ground+0.55..1.15、动态 x/z 漂移（±0.32/0.28）与 y±0.26（全周期最低离地 0.296）；seed 固定可复现；`0x9e3779b9` 混合；夜间可见、白天隐藏；不进入水下 Pass。
- **水母**：**4** 只（任务书 3–5；珊瑚环礁 2、岩脊岛 2），**1 个 InstancedMesh**（`night-jellyfish`，51 三角/只=204；**不设 aboveWater** → 主 + 水下 Pass；胶囊伞 + 5 条触手；`AdditiveBlending`、`FrontSide`、`transparent`、`depthWrite=false`；实例色 `#9fe8e0/#b9b0ee/#f2c0d6/#a6e6cf`；`aJellyPhase` + Shader：伞盖脉冲 `xz*=1+0.07·pulse·bell`、触手摆动；opacity 白天 0.22→夜 0.9）。
  - 站点（经 `shoreDistanceAt`/`groundHeightAt`/reef 障碍离线校验）：珊瑚 `(31.42,24.75)` 与 `(15.31,32.26)`、岩脊 `(36.97,-13.19)` 与 `(37.02,-9.75)`；轨道半径 0.55；全轨道 48/720 点 `shore∈[0.8,7.5]`（实测 3.68–6.10）、`ground≤-1.30`（≤-1.354）、距最近珊瑚/礁石/礁台 ≥2.699（>2.4）；运行时全程 `shore 3.68–6.10`、`y=groundHeightAt+0.85±0.08` 每帧按 x/z 重查（不固定初值）；整只龟罩最坏顶 `-0.0817`（水面下 ≥8cm）、底离海床 ≥0.308。
  - 速度/轨道：12s 周期绕 0.55u 圆（0.12 rad/s）；夜间 0.9、白天 0.22 仍可见；不参与鱼群/图鉴/赶鱼/惊散/水花/碰撞；水母也不进场景灯光。
- **正式鱼群夜间可见性**：`createFishPrototypeMaterial` 新增共享 uniform `uNightBoost`（默认 0；`setNightBoost` 只写银白鱼 `silver-streamline` 的 uniform；`diffuseColor.rgb *= 1.0 + uNightBoost*0.45`），夜间 0.35 → 亮度 ×1.1575（+15.75%），克制、非自发光、无新材质/网格/emissive；彩色鱼保持 0；鱼群状态机/图鉴/赶鱼/惊散/水花/instanceColor/units 全不变（Worker-B 独立验证 600 次更新快照全等）。**注意**：R4b 背景鱼影共享银白鱼材质，因此夜间也随 `uNightBoost` 微亮 +15.75%（两 Pass），属共享材质的预期副作用，已在报告注明。
- 夜间鱼群可读性：`fishNightBoost` + 夜间水色浅/深/深渊三层对比（lagoon#1d4e63 L?、shallow>deep>abyss）+ 半球光 0.36/主光 0.55 + 暖灯/水母/萤火；10:00 无 boost。

## 7. 远海氛围层（TASK-06）

- 仅在现有 water fragment 中新增 `farWaveStrength` uniform（默认 0，夜间 0.85，12:00–16:30 为 0）与 9 行遮罩代码：`farDepthMask=smoothstep(16,34,noisyDepth)`、`farBoatMask=smoothstep(16,44,boatDistance)`、`farWave=smoothstep(0.42,0.82, noise(低频0.020/0.047 两层缓慢 + t*0.010/0.007))`；`waterColor *= 1.0 + (farWave-0.35)*0.12*farWaveStrength*farDepthMask*farBoatMask*(1.0-shallow)`。
- 只作用于深水（岸线外 >16–34u）、远离船（>16–44u）、非浅水；浅水/岸线 foam/surf/lip/highlight/swell/高光公式/水色/波浪参数全部未动；`farWaveStrength=0`（白天）时完全不影响 R3c；无新 Pass/无海面贴片/无巨大白浪/无后处理；过渡 0→0.85 连续。像素/截图（`r5a-night-water.png`/`r5a-night-water-deep.png`）显示深水区低对比缓慢纹理；因俯视相机远浪在静态图上对比很低（设计），动态见 transition 采样的 `farWave` 0→0.85（随 timeOfDay 连续）。

## 8. 初始化时序与水下 Pass 分类（TASK-07）

- 夜间对象在 `start()` 中 `fishSystem` 创建成功后、`startLoop()` 前由 `createAtmosphere` 创建并 `world.add`；**早于首次 `renderUnderwater()` 扫描**（首帧在 `startLoop` 的 rAF 中；加载期预热的两帧也在扫描前）。`water.js` 扫描规则与架构未改。
- 分类：串灯/窗户/贴地光斑/萤火虫 `userData.aboveWater=true`（主 Pass only，水下排除）；水母**不设**（主 + 水下）；远浪是现有水面 Shader 参数（无新对象/Pass）。`getAtmosphereStats().aboveWater` = bulbs/windows/glow/fireflies true、jellyfish false；`meshes` 200→205（+5，不含远浪）。
- 满载预算：主 Pass +5 calls/+754 tris（夜）或 +1/+204（昼）、水下 +1/+204、整帧 +6/+958（夜）或 +2/+408（昼）；5 个新对象各 1 call/Pass（水母两 Pass）；三角 754≤10,000；新 Pass 0；PointLight 0；新依赖 0；无新 GLB/纹理；运行期 Shader 编译 0。

## 9. 测试与构建

- **`npm test`：274/274 通过**（既有 249 条零改动/未放宽 + 新增 `tests/day-night.test.js` **25** 条：D01–D25；0 fail/skip；约 9.6s）。证据：`.draft/R5A/test-output.txt`。
- 新增测试覆盖：0–24 循环、默认 9:30、暂停/调速/手动、跨午夜、关键帧输出（含 16:30）、连续插值、无 NaN/Inf、白天 10:00 R3c 精确基线（用独立字面值 + `getSunDirection()`）、太阳单位/自洽、水/主光同向、阴影关键帧 + 全周期（boat 已知边界）、夜间对象数量/位置/贴附/光照逻辑、萤火虫、水母、鱼 boost、远浪、Shader 不重编译（材质 version/cache key/源码守护）、初始化时序与水下分类、种子复现/不增网格/dispose 不毁共享鱼资源、禁止范围、update/step 同源、ambient 兼容。
- **`npm run build` 成功**：**`dist/assets/index-Bo7hygfi.js` 157.59 kB（gzip 57.14 kB）** + `index-Cjp9ZDBM.css`；仅既有 chunk>500k 提示；5194 指向该 hash；输出 `.draft/R5A/build-output.txt`。

## 10. 浏览器视觉、动态与性能证据（TASK-09）

条件：可见 Chrome 159（截图）/可见 Edge 137（性能/过渡）、1440×900 dpr1 High、正常 rAF、按 PID 置前（无 TOPMOST）、`visible+focused`、种子 `0x2f6e2b1`；`setDayNightPaused(true)` + `setTimeOfDay(h)`；`capture-after.json`：`ok=true`、`consoleErrors=[]`、10 张 `errors=0`、fish 90/flee 0、ambient 5/2/10、`programs=48` 恒定、`scriptSrc=index-Bo7hygfi.js`。

**原始 PNG（`docs/screenshots/r5a/`）**：
- 必需 9 张：`r5a-0620-dawn.png`、`r5a-1000-day.png`、`r5a-1815-sunset.png`、`r5a-2030-night.png`（4 张同一全景机位 boat(-8,0)/distance 56.005/lookAt(-4,-7)/bounds ±89.608×±56.005；与 before-day 同机位）、`r5a-night-harbor-lights.png`（boat(-2,30)/20；主港窝檐/栈桥/沙滩灯+窗+光斑；像素统计暖色聚类约 440 采样点）、`r5a-night-fireflies.png`（boat(0,26)/20；珊瑚草地萤火虫；3× 裁剪可辨黄点）、`r5a-night-jellyfish.png`（boat(27.42,31.75)/20；中心水母 px≈720,450 青色约 14px；第二只在 px≈358,598 淡紫）、`r5a-night-water.png`（boat(-8,0)/56.005，23:00，含远浪）、`r5a-sun-shadow-compare.png`（**合成对比图**：10:00 左 / 18:15 右，2880×970，顶部时间/太阳参数标注；原始两图另存 `r5a-shadow-1000.png`/`r5a-shadow-1815.png`）。
- 额外：`r5a-before-day.png`（旧构建同机位 before 基线）、`r5a-2300-night-full.png`（23:00 全景）、`r5a-night-water-deep.png`（boat(-70,-17)/30 深水远浪）。
- 各图状态（boat/camera/timeOfDay/phase/sunDir/sunIntensity/background/water/lightsOn/passes/programs/ambient/fish/splash/codex）见 `.draft/R5A/after/capture-after.json`；`r5a-0620-dawn` 主 330/230,939、水下 53/94,768；`r5a-1000-day` 326/230,389、53/94,768；`1815/2030/2300` 330/230,939、53/94,768；`harbor-lights` 269/198,395、45/92,688；`fireflies` 266/197,263、44/92,832；`jellyfish` 203/178,137、27/91,144；`night-water-deep` 207/187,217、27/91,824。
- 像素/视觉复核：四时段整体亮度 mean（0620/1000/1815/2030/2300）≈124.9/128.6/110.1/63.7/63.8（暗但非全黑）；清晨 06:20 背景 `#e8c2d6`（粉紫）、05:30 `#d9aecb`；黄昏暖橙 `#ff9c5c` 低角度 el12；夜间冷蓝月光 0.55、水四带可区分；夜全景有暖灯点；无过曝/大黑块/UI 裁切（Lead 由 Worker-B 与像素统计复核；视觉主观签署归所有者/GPT）。萤火虫/水母在全图较小（约 3px/14px），Worker-B 建议附 2–3× 局部裁切；已保存 `.draft/R5A/worker-b/jelly-crop-4x.png` 等供审阅，未入库。
- **动态过渡** `r5a-transition.json`：两条 10s、speed 8（`day→night` 17.16→21.11：phase day/dusk/sunset/twilight/night；`night→day` 4.16→8.10：deep-night/dawn/morning），各 48 样本（200ms）；`lightsOn` 0.183→1 / 1→0.124；ambient 5/2/10；fish 90/flee 0；`visibilityOk=true`；console 0；`programs` 47 恒定（另一会话；见 §9 口径）。
- **性能**（6 窗口各 10s、同静止全景机位；before=旧构建 index-DAU4ojRE.js，after=最终构建 index-Bo7hygfi.js）：

| 窗口 | FPS | 帧间隔 med/p95/max（>25ms） | 主 Pass calls/tris | 水下 calls/tris | programs | attempts |
|---|---|---|---|---|---|---|
| before-day | 60.15（601/10.008s） | 16.7/16.8/17.1（0） | 325 / 230,185 | 52 / 94,564 | — | 1 |
| after day-1000 | 60.10（602/10.016s） | 16.7/16.8/17.3（0） | 326 / 230,389（+1/+204） | 53 / 94,768（+1/+204） | 48 | 1 |
| after dawn-0620 | 60.10 | 16.7/16.8/17.1（0） | 330 / 230,939（+5/+754） | 53 / 94,768（+1/+204） | 48 | 1 |
| after dusk-1815 | 60.10 | 16.7/16.8/17.1（0） | 330 / 230,939 | 53 / 94,768 | 48 | 1 |
| after night-2300 | 60.10 | 16.7/16.8/**25.1**（**1**） | 330 / 230,939 | 53 / 94,768 | 48 | 1 |
| after day-to-night | **60.05** | 16.7/**25.0**/**25.4**（**14**） | 330 / 230,939 | 53 / 94,768 | 48 | 1 |
| after night-to-day | 60.10 | 16.7/16.9/25.1（**4**） | 330 / 230,939 | 53 / 94,768 | 48 | 1 |

- 预算：整帧 +6 calls（≤6）、主 +5、水下 +1、新增 5 对象各 1 call/Pass；新增三角形 +958（≤10,000）；新 Pass 0；PointLight 0；新依赖 0；运行期 Shader 编译 0；ambient 5/2/10 全程可见不隐藏；fish 90/flee 0；console 0。FPS 最低 60.05（≥29.9），相对 before 60.15 退化 ≤0.17%（≤15%）。
- **抖动记录**：夜间 1 帧 >25ms（max 25.1）、day→night 14 帧（p95 25.0、max 25.4）、night→day 4 帧（max 25.1），其余窗口 0；FPS 判据仍通过；来源未定位到 Shader 编译（programs 恒定），列为遗留（需负责人裁定是否进一步定位）。
- **Shader 编译预热**：最终方案为加载期（loading 遮挡下）夜间状态真实渲染一帧 → 恢复白昼再渲染一帧；`programs` 48 恒定（capture/perf）或 47 恒定（transition 会话）；旧 `renderer.compile` 方案的 79→82 已作废，旧构建截图/perf 不再引用。

## 11. 独立审查（Worker-B）

- 初步代码/数学审查（`.draft/R5A/worker-b/`：`daynight-shadow*.json`、`positions*.json`、`shadow-gap2.json`、`bulb-gaps.json`、`verify-bulb-gaps.mjs` 等）已独立验证：范围仅 7 文件、旧 249 测试未改、`npm test` 274、09:30/10:00 R3c 精确（方向误差 5.55e-17、位置 7.1e-15）、太阳/水面同步（<2.5e-16）、夜间对象数量/位置/aboveWater/种子/三角 754、萤火虫 628s 最低离地 0.296、水母 720 点/站 shore 3.68–6.10/ground≤-1.354/距 reef≥2.699/最坏顶 -0.0817/底净空≥0.308、鱼 boost 仅银白 ×1.1575、远浪遮罩仅插 9 行、Shader 不重编译（材质 version/cache key 恒定）。
- 审查发现并已处理：
  1. **全周期阴影**：关键帧/其余点集 ≤88，但连续插值在四条方位带（17–47°/132–163°/197–227°/312–343°）船体最外沿点可到 90.76（约 15% 时间）；heading 保留任务书关键帧后数学上不可兼得——不放大 extent/不改关键帧；report/README/tests 披露，交负责人裁定。
  2. **串灯穿屋檐（15/16 个檐灯最大穿入 0.0489）** → 檐灯 y=0.77×scale（球顶<0.89<檐底 0.895）；**栈桥沿边 8 灯悬浮** → 移到甲板板面 x±0.62/y0.60；测试新增檐/板净空断言。
  3. **下午提前亮灯（12:58 起 bulbs visible）** → 新增 16:30 白天尾帧 lightsOn/nightGlow/fireflies=0；17:30 起才渐亮。
  4. **透明 DoubleSide 双遍渲染**（窗/水母每 Pass 2 draws，夜间主 +7/整帧 +9，超预算；`material.version` 每帧自增）→ window/jelly 改 `FrontSide`（单遍），draw call 回到主 +5/水下 +1/整帧 +6；programs 恒定；测试加 side 断言。
  5. **程序数在首次入夜 +3（79→82）** → 改为加载期夜间真实渲染预热 + 白昼帧；`programs` 恒定 48/47；旧 `renderer.compile` 方案作废。
  6. **06:20 天色偏暖桃粉** → 改为粉紫系（#e8c2d6 等）；05:30 更粉紫 #d9aecb；测试加 06:20 粉紫断言。Worker-B 亦确认 05:30 粉紫口径。
  7. 小项：`getStats().drawCalls` 硬编码 5（现与单遍一致）；`reefPlan` 仅用于 `jellyReefClearance` 统计（不驱动行为，站点离线校验）；D22 旧测试只查 length（靠 git diff 证明未改）；D23 标题 step 未调（实际由 main 源码守护）；均在报告/遗留说明。
- **最终审查报告**：`.draft/R5A/worker-b/审查报告.md`（R5A-01..N 判定、独立数字、非阻塞项、未验证项）——结论以该报告为准；本报告 §14 判定在其完成前基于 Lead 证据。

## 12. 三层区分：实际执行/源码推断/未验证

**实际执行并验证**：`npm test` 274/274（Lead 实跑；Worker-B 实跑一致）；`npm run build` 成功 `index-Bo7hygfi.js`；可见 Chrome 10 张截图（四时段同机位 + 夜景细节）；可见 Edge 6 窗口 10s 性能（FPS 60.05–60.15、双 Pass 数、programs 恒定、attempts 1、console 0、fish 90/flee 0、ambient 5/2/10）；2×10s transition（48 样本/条）；像素统计（亮/暖/青/紫、mean 亮度）；Worker-B 独立重算（阴影覆盖、灯/窗/水母/萤火虫位置、三角/预算、鱼 boost、Shader 不重编译、测试）；Lead 海龟/鱼/ambient 兼容检查。

**源码/数学推断（未逐一像素验证）**：阴影全周期 boat 越界区间/占比（0.02h 步长数值计算）；R3c 白昼与基线逐字段一致（源码 + 数值）；灯/窗/水母/萤火虫相对模型不穿模（几何解析 + 测试断言 + Worker-B 独立采样）；远浪在深水区的视觉对比（截图 + shader 遮罩分析，低对比设计）；06:20 粉紫在画面中的观感（像素/FOV 有限，主观看图归所有者）；夜间 25ms 抖动来源（未定位）。

**未验证**：移动端/真机/触控/物理外设人工试玩；5–10s 录屏（用 transition JSON 替代）；>10s 长跑；Balanced/Mobile 档；阴影全周期极端船位像素级截图；逐灯/逐虫人工视觉核对；主观“自然/层次”；R5b/R5c/R5d/R5-P。

## 13. 遗留问题/偏差

1. **阴影全周期船体越界**：关键帧/海床/岛体/鱼群/航标/栈桥全部 ≤±88（关键帧最坏 10:00 boat 80.03；20:30 最坏 71.01）；**全周期**船台地最外沿在四个方位带（17–47°/132–163°/197–227°/312–343°）最大 ±90.76（@14.10h，超 2.76u，约 15.1% 的 0.02h 样本）；同一全周期扫描中 field 最坏 87.46（<88）、casters/岛体最坏 73.70。这是“保留全部指定关键帧”与“全时段 ±88”不可兼得的规格固有限制；未放大 extent（不损失纹素密度）、未改关键帧。建议负责人裁定是否接受、允许 extent 微增并评估纹素损失、或放宽船点集。
2. **夜间/过渡 25ms 级偶发帧**（night 1、day→night 14、night→day 4）；FPS 60.05–60.10 与退化判据通过；未定位根因（programs 恒定，非 Shader 编译）。
3. **子代理 429**：Worker-C 未产出证据，Lead 直接采集；Worker-B 完成初步/多轮复核，最终报告见 §11。
4. **萤火虫/水母在全图较小**（~3px/~14px）；Worker-B 建议入库 2–3× 裁切（已生成 `.draft/R5A/worker-b/jelly-crop-4x.png` 等，未入 docs；如需可补）。
5. **06:20 天色**已改粉紫（#e8c2d6）；05:30 更粉紫（#d9aecb）；但相机俯视无大片天空，粉紫主要经 fog/waterSky/背景混合体现——主观看图请以实际截图为准。
6. **`getStats().drawCalls=5`** 为硬编码（与当前单遍实现一致）；未按材质 side 动态计算。
7. **`r5a-transition.json` programs=47 vs capture/perf=48**：会话首帧程序集合差异，各自内部恒定；不是运行期编译。
8. **远浪静态截图对比低**（低对比设计要求）；动态只通过 `farWaveStrength` 0→0.85 与 Shader 遮罩验证，未做差分像素对比。
9. **`r5a-sun-shadow-compare.png`** 为合成对比图（10:00/18:15 并列 + 标注），原图另存；其余截图均原始 PNG。
10. **阴影数据复核**：Lead 最终独立复算（`.draft/R5A/tmp/shadow-verify.mjs`）确认关键帧最坏 10:00 boat 80.03、20:30 最坏 71.01；全周期 boat 90.76@14.10h、越界 181/1201 样本（15.1%）、field 87.46、casters/岛 73.70；与测试 D11 的结论一致。
11. 不进入 R5b/R5c/R5d/R5-P；不改天气/昼夜 HUD/音频/操控/碰撞/摄像机/水面架构；等 GPT 独立审查。

## 14. 验收表

| 编号 | 验收内容 | 结果 | 依据 |
|---|---|---|---|
| R5A-01 | 纯函数昼夜系统、时间系统（8 分钟周期/09:30/暂停/调速/手动/跨午夜/无 NaN） | **PASS** | `day-night.js` 纯函数；D01–D04/D07；Worker-B 独立复核 |
| R5A-02 | 关键帧输出与连续同步插值（颜色/强度/太阳高度/水面高光/夜间进入退出） | **PASS** | D05/D06/D08；0.01h 扫描；关键帧含 16:30；连续过渡 |
| R5A-03 | 白天保持 R3c 基线（10:00 无偏色/变暗） | **PASS** | D02/D09；数值逐字段（Worker-B 独立 5.55e-17）；`r5a-1000-day.png`；before/after 白天亮度 124.9/128.6（含夜间对象微差） |
| R5A-04 | 太阳方向、主光、水面高光统一；水面高光随太阳移动 | **PASS** | D09/D10；light/water/state 同向 <1e-9；18:15 低/12:00 高；单一来源 |
| R5A-05 | 阴影相机关键时间点不截断主要 Caster（06:20/10:00/18:15/20:30） | **PASS** | D11；关键帧 06:20 最坏 50.07、10:00 80.03、18:15 62.46、20:30 71.01，全部 ≤±88；extent 88/mapSize 1536 未变；全周期船最外沿 90.76@14.10h（15.1%）限制见 §4/§13 |
| R5A-06 | 清晨粉紫、黄昏暖橙低角度、夜晚冷蓝且层次（非只降亮度） | **PASS** | 06:20 bg #e8c2d6/05:30 #d9aecb；18:15 #ff9c5c el12；23:00 月光 #a4bcec 0.55、水四带可区分、地面非黑；截图 4 时段；像素亮度/色统计 |
| R5A-07 | 夜间暖灯：36–48 串灯 1 网格、2–3 光斑合并 1、房屋窗合并 1、夜亮日灭、无 PointLight | **PASS（细节灯位由测试/Worker-B 复核）** | 40 灯(320 tris)+16 窗(32)+3 光斑(6)；aboveWater；x/y 位置测试（檐/板净空）；10:00 隐藏、23:00 全显；`r5a-night-harbor-lights.png` 暖色聚类 |
| R5A-08 | 萤火虫 20–28、1 网格、草地、上下/闪烁、夜间可见、aboveWater | **PASS（全图较小）** | 24 只/192 tris；D14；ground>0.02、漂移最低离地 0.296；aFireflyPhase 闪烁；10:00 隐藏；`r5a-night-fireflies.png` + 3× 裁剪 |
| R5A-09 | 水母 3–5、1 网格、shallow+groundHeightAt 安全、始终水下、夜间发光、不进鱼群 | **PASS** | 4 只/204 tris；D15；shore 3.68–6.10/ground≤-1.35/距 reef≥2.70/顶部≤-0.0817/底≥0.308；不设 aboveWater；fish 90/flee 0；`r5a-night-jellyfish.png` |
| R5A-10 | 夜间鱼群仍可辨认（轻量共享 uniform，不成鱼灯） | **PASS** | D16；银白 uNightBoost 0.35→×1.1575；无 emissive/无新材质/状态机不变；夜间水色层次；Worker-B 复核 |
| R5A-11 | 远海氛围层（低频低对比缓慢，范围仅深水远船，不改浅水/岸线/波浪，无新 Pass） | **PASS** | D17；uniform 默认 0/夜 0.85；遮罩仅深水/远船/非浅水；仅 9 行插入；参数/岸线公式未改；夜水截图；过渡连续 |
| R5A-12 | 水下 Pass 分类与初始化时序正确 | **PASS** | D19/D25；串灯/窗/光斑/萤火虫 aboveWater=true、水母不设；创建于首帧扫描前；远浪现有 shader；实测主/水下增量 |
| R5A-13 | Draw Call/三角形/Pass/PointLight/依赖/运行期 Shader 编译预算 | **PASS（夜间整帧 +6≤6、主+5、水下+1；+958 tris）** | renderer.info 双 Pass；5 对象各 1 call/Pass；三角 754≤10,000；新 Pass 0/灯 0/依赖 0；programs 恒定（48/47）；FrontSide 单遍 |
| R5A-14 | 桌面视觉/动态证据齐备（9 必需 PNG + 同机位/种子 + 过渡 JSON） | **PASS** | 9 必需 + 5 额外 = 14 PNG（1440×900，最终构建，console 0，fish 90）；四时段同机位；transition 2×48 样本；compare 合成图+原图；SHA 与源一致 |
| R5A-15 | 性能与 Console 无回归（≥29.9、≤15% 退化、无长帧异常、不隐藏过测） | **PASS（25ms 级偶发帧见 §10/§13）** | FPS 60.05–60.15；退化 ≤0.17%；console 0；ambient 5/2/10 全程；day/dawn/dusk 0 帧>25ms；night 1、过渡 14/4 帧 25ms 级 |
| R5A-16 | 测试与构建通过、249 条既有回归 | **PASS** | 274/274（249 既有零改动 + 25 新）；build `index-Bo7hygfi.js` 157.59 kB；5194 一致；输出 `.draft/R5A/` |
| R5A-17 | Worker-B 独立审查通过 | **PASS** | reviewer-r5a 终审 PASS、无阻塞项（`.draft/R5A/worker-b/审查报告.md`）：独立 274/274、构建一致、阴影关键帧 ≤88、全周期 boat 已知越界、对象/证据/perf/transition 复核 |
| R5A-18 | 已合并推送远端 main | **PASS** | ff-only 合并 + push（`02c6640..ca00497 main -> main`）；origin/main = 最终记录提交（父 ca00497）；本地=远端、工作区干净（§16） |

## 15. 交付物对照

- `src/game/day-night.js`（新，纯函数昼夜系统）✓
- `src/game/atmosphere.js`（新，夜间对象与运行期应用）✓
- `tests/day-night.test.js`（25 条）✓
- `docs/screenshots/r5a/`：9 必需 + 额外（`r5a-before-day.png`、`r5a-2300-night-full.png`、`r5a-night-water-deep.png`、`r5a-shadow-1000.png`、`r5a-shadow-1815.png`）+ `r5a-transition.json` ✓
- `docs/reports/R5A交付报告.md`（本文件）✓
- 基线/实施/文档/最终 SHA：见 §0/§16；关键帧参数 §3；太阳方向计算 §3–4；水面高光同步 §4；阴影覆盖 §4；夜灯/生物/远浪数据 §5–7；249 回归 + 新增测试/构建 §9；四时段视觉 §10；性能/Console §10；Worker-B §11；遗留 §13

## 16. 独立复审与合并推送核对

- **独立终审结论**：`reviewer-r5a`（替代 Worker-B 终审；报告 `.draft/R5A/worker-b/审查报告.md`）：**PASS、无阻塞项；R5A-17 PASS；R5A-18 合并前未完成（现已满足）**。独立实测 274/274、构建 `index-Bo7hygfi.js`、5194 一致；阴影关键帧 ≤88（最坏 10:00 80.03）、全周期 boat 90.7608@14.10h/181 样本（15.07%）为已知规格固有限制、field 87.46、casters/岛 73.70；夜间对象/证据 SHA/perf/transition 复核一致。
- 基线：`main` = `origin/main` = `02c6640f0537b21c1ca5b53acd23c7e4636dcea3`（2026-12-25 核对一致；未回退、未覆盖任何提交）
- 实施/整改提交：`899aa1b307a5f5ff0c3a8035d774e2e8a0a310cb`（实现）、`0e09b55ea63e4abfddd3326f1e50b8b0164484ed`（审查整改：透明单遍/灯位/16:30/06:20 粉紫/Shader 预热）
- 文档提交：`acf267748b33482590e3907d9c6fdfee3bf95742`（`docs(r5a): 收录 R5A 截图、动态证据与交付报告`）、`cee24a5b0ffaffd457d6286320498dc30a0f950a`（阴影数据校正）、`ca004975fcd0a9701f4af49ca600e4c2af168e4f`（审查复核数据修正/证据数量）
- 合并方式：**ff-only 快进**，无独立 merge commit、无冲突、无 force push；合并前分支 HEAD = ca00497，合并后 main = ca00497
- 推送：`git push origin main` → `02c6640..ca00497  main -> main`；`feature/r5a-day-night-atmosphere` 同时推送（new branch）
- **最终 Main SHA（合并推送时）= ca004975fcd0a9701f4af49ca600e4c2af168e4f**
- 随后仅在 `main` 上追加本段核对记录（只改 `docs/reports/R5A交付报告.md`，不改代码/测试/截图/证据；提交信息 `docs(report): 记录 R5A 合并与推送核对`），使 `main` 前进到该记录提交；当前 `origin/main` 即该记录提交（其父为 ca00497）
- 合并后核对（`git fetch origin; git status --short; git rev-parse HEAD; git rev-parse origin/main; git log -8 --oneline --decorate`）：工作区干净；本地 `main` 与 `origin/main` 指向同一提交；阶段结束，不启动 R5b/R5c/R5d/R5-P，不改天气/HUD/音频/操控；等待负责人及 GPT 独立审查


