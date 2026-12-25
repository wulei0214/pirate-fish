# R5-P 任务清单

## Task 1：自动航行目标有效性

- [x] 首个射线命中必须为水面，四岛、建筑、栈桥和浮标遮挡均拒绝。
- [x] 水面目标还需满足安全水深；无效点击（含射线未命中）清除旧目标。
- [x] 开放海域、快速连续点击和途中受阻保持可用。
- [x] 先 RED 后 GREEN，运行 `node --test tests/navigation.test.js`。

## Task 2：船体浅水与浮标碰撞

- [x] 记录并测试真实 GLB 尺寸、吃水与安全水深推导。
- [x] 浅水逐渐减速，不足安全水深时停止继续深入。
- [x] 保留岛岸和栈桥碰撞；浮标不可直接穿过且可绕航。
- [x] 先 RED 后 GREEN，运行 `node --test tests/boat-physics.test.js tests/dock-collision.test.js tests/boost.test.js`。

## Checkpoint：船只物理

- [x] 相关测试通过，全量既有测试无未解释回归。

## Task 3：鱼群真实位置与硬边界

- [x] 逻辑 XZ 不进入陆地，逻辑 y 始终满足海床净空且低于水面。
- [x] 渲染与合法化后的逻辑位置一致，世界边界为硬约束。
- [x] 巡游、惊散、持续惊散、恢复和归队状态机不被替换。
- [x] 先 RED 后 GREEN，运行 `node --test tests/fish-water.test.js tests/boids-m6.test.js`。

## Task 4：浅湾与生态兼容

- [x] HERD_BAY 几何不变，判定与 UI 一致，70%/1 秒/20 秒不变。
- [x] 15/8 鱼五种子赶鱼均达到至少 4/5；另加 R5-P 真实船体物理对照（两档均 ≥4/5）。
- [x] 海鸥、海龟、背景鱼、水母、萤火虫分类与地形安全回归。
- [x] 运行 `node --test tests/herd.test.js tests/bay-terrain.test.js tests/ambient-life.test.js tests/day-night.test.js`。

## Checkpoint：全量验证与交付

- [x] `npm test` 全通过，`npm run build` 成功。
- [x] 浏览器物理采样、截图和 JSON 原始记录齐全。
- [x] 独立审查通过，整改后复核。
- [ ] 合并并推送 main，核对最终 SHA 与工作区；停止，不启动后续阶段。
