import { defineRows } from './shared.js';

// MAP_A 岩脊岛西岸布景，偏移量以岛心为原点；与旧海图一起定版，不随存档数值改变。
export const OCEAN_DOCK_LAYOUT = Object.freeze({ x: -11.9, z: 0, angle: -Math.PI / 2 });

export const NAVIGATION_ROWS = defineRows('navigation', [
  ['helmSteerRate', 1.45, '弧度/秒', .2, 5, .01, '手动舵机最大转向角速度'],
  ['helmAccelRate', 3, '1/秒', .5, 12, .1, '手动推进加速响应'],
  ['helmBrakeRate', 7, '1/秒', 1, 20, .1, '手动刹停响应'],
  ['helmReverseFactor', .32, '比例', .05, 1, .01, '倒车最大速度相对正车的比例'],
  ['helmEngineSpeed', 18, '格/秒', 2, 40, 1, '机航手动推进上限'],
  ['helmHybridSpeed', 15, '格/秒', 2, 40, 1, '混合推进手动上限'],
  ['helmSailSpeed', 11, '格/秒', 2, 40, 1, '帆航手动推进上限'],
  ['navigationMargin', 6, '格', 0, 30, 1, '导航边界相对海图范围的内缩'],
  ['islandClearance', 1, '格', 0, 6, .1, '岛屿陆地核心碰撞的额外余量'],
  ['dockClearance', 1.2, '格', 0, 6, .1, '栈桥胶囊避碰的额外余量'],
]);
