import { defineRows } from './shared.js';

export const REGION_ROWS = defineRows('regions', [
  ['legDistance', 145, '海里', 50, 350, 1, '单程跨区设计距离'],
  ['areaLimit', 165, '千克/海区·航次', 30, 240, 1, '有限渔量用于单航次风险与收益'],
  ['maxHours', 92, '小时', 60, 144, 1, '单航次最晚救援时间'],
  ['startHour', 8, '游戏小时', 0, 23, 1, '生涯初始时刻'],
  ['portHours', 2, '小时', 1, 12, 1, '回港结算包含舱内整备时间'],
  ['hourSeconds', 2.5, '秒/游戏小时', 1, 4, .1, '游戏小时换算为真实秒的时钟步长'],
  ['gateReach', 16, '格', 4, 40, 1, '航道入口按钮判定半径'],
  ['dockReach', 10, '格', 3, 30, 1, '靠港按钮判定半径'],
  ['dockSpeedLimit', 3, '节', .5, 8, .5, '靠港允许的最大船速'],
  ['groundReach', 24, '格', 8, 60, 1, '海上作业按钮的渔场距离上限'],
]);
