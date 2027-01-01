import test from 'node:test';
import assert from 'node:assert/strict';
import { BOAT_LENGTH } from '../src/game/boat.js';
import * as view from '../src/career-v2/sea-view.js';

const degrees = radians => radians * 180 / Math.PI;
const elevation = ([x, y, z]) => degrees(Math.asin(y));
const azimuth = ([x, , z]) => (degrees(Math.atan2(x, z)) + 360) % 360;

test('白天太阳高、黄昏太阳压低到视线方位附近，夜里换成月光方向；风暴只加深黑暗不改光源', () => {
  const noon = view.getCareerDaylight({ clock: 12 });
  assert.equal(noon.night, 0); assert.equal(noon.dusk, 0); assert.equal(noon.darkness, 0);
  assert.ok(elevation(noon.sun) > 45, `正午太阳高度 ${elevation(noon.sun)}`);
  const dusk = view.getCareerDaylight({ clock: 19 });
  assert.equal(dusk.dusk, 1); assert.equal(dusk.night, 0);
  // 黄昏高光要聚成朝镜头来的反射带，太阳方位必须靠近镜头视线方位 36°，且足够低。
  assert.ok(Math.abs(azimuth(dusk.sun) - 36) < 15, `黄昏太阳方位 ${azimuth(dusk.sun)}`);
  assert.ok(elevation(dusk.sun) < 15, `黄昏太阳高度 ${elevation(dusk.sun)}`);
  const night = view.getCareerDaylight({ clock: 22 });
  assert.equal(night.night, 1); assert.equal(night.dusk, 0); assert.equal(night.darkness, 1);
  assert.ok(Math.abs(azimuth(night.sun) - azimuth(noon.sun)) > 15, '夜里应是另一颗光源（月光）');
  const storm = view.getCareerDaylight({ clock: 12, storm: 1 });
  assert.equal(storm.darkness, 1); assert.equal(storm.night, 0);
  assert.deepEqual(storm.sun, noon.sun, '风暴不移动太阳');
  const stormDusk = view.getCareerDaylight({ clock: 19, storm: 1 });
  assert.deepEqual(stormDusk.sun, dusk.sun, '风暴不能把落日抬回正午');
  assert.equal(stormDusk.dusk, 0, '风暴遮住晚霞');
  assert.equal(view.getCareerDaylight({ clock: 3.99 }).night, 1);
  assert.equal(view.getCareerDaylight({ clock: 4 }).night, 0);
  assert.equal(view.getCareerDaylight({ clock: 19.99 }).night, 0);
  assert.equal(view.getCareerDaylight({ clock: 20 }).night, 1);
  assert.equal(view.getCareerDaylight({ clock: 20 }).dusk, 0, '入夜后不再有黄昏系数');
});

test('岛屿三级表现只按离岸距离切换，与发现或建交状态无关', () => {
  assert.equal(view.careerIslandLevel(0), 'near');
  assert.equal(view.careerIslandLevel(view.ISLAND_LOD.near - 1), 'near');
  assert.equal(view.careerIslandLevel(view.ISLAND_LOD.near), 'mid');
  assert.equal(view.careerIslandLevel(view.ISLAND_LOD.mid - 1), 'mid');
  assert.equal(view.careerIslandLevel(view.ISLAND_LOD.mid), 'far');
  assert.equal(view.careerIslandLevel(view.ISLAND_LOD.far - 1), 'far');
  assert.equal(view.careerIslandLevel(view.ISLAND_LOD.far), null);
  assert.ok(view.ISLAND_LOD.near < view.ISLAND_LOD.mid && view.ISLAND_LOD.mid <= 600);
  // 函数只接收距离：没有任何发现、建交或海图参数可以影响它。
  assert.equal(view.careerIslandLevel.length, 1);
});

test('三画布内均有可见的近岸、中景和远景区间，卸载仍在 600 格', () => {
  for (const [width, height] of [[960, 600], [1440, 900], [1920, 1000]]) {
    const pose = view.getCareerCameraPose({ x: 0, z: 0 }, width, height);
    for (const [distance, expected] of [[30, 'near'], [43, 'mid'], [56, 'far']]) {
      // 取屏幕右上对角方向的岸点，留出边缘余量，而非只测场外阈值。
      const angle = Math.PI / 5 + Math.PI / 4;
      const edge = view.projectCareerGround(pose, { x: distance * Math.sin(angle), z: distance * Math.cos(angle) });
      assert.ok(Math.abs(edge.x) < .9 && Math.abs(edge.y) < .9);
      assert.equal(view.careerIslandLevel(distance), expected);
    }
  }
  assert.equal(view.careerIslandLevel(599), 'far');
  assert.equal(view.careerIslandLevel(600), null);
});

test('巡航尾迹按时间从旧到新排列，转弯后折线跟着弯，停船后按寿命消散，跳位不残留', () => {
  const trail = view.createCareerWake(view.WAKE_TRAIL);
  let boat = { x: 0, z: 0, heading: 0, speed: 7 }, now = 0;
  // 直行 2 秒再右转 1.5 秒，每 0.1 秒推进一次。
  for (let i = 0; i < 35; i++) {
    now += .1;
    if (i >= 20) boat = { ...boat, heading: boat.heading + .08 };
    boat = { ...boat, x: boat.x + Math.sin(boat.heading) * .7, z: boat.z + Math.cos(boat.heading) * .7 };
    trail(boat, now, null);
  }
  const points = trail(boat, now, null), meta = trail.meta;
  const alive = points.filter(p => p.w > 0);
  assert.ok(alive.length >= 10, `存活尾迹点 ${alive.length}`);
  // 队列从旧到新：相邻两点间距接近船速 × 采样间隔，且年龄沿数组递减。
  for (let i = 1; i < points.length; i++) {
    if (points[i].w <= 0 || points[i - 1].w <= 0) continue;
    const gap = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    assert.ok(gap > 1.2 && gap < 2.6, `相邻尾迹点间距 ${gap}`);
    assert.ok(meta[i].y <= meta[i - 1].y + 1e-9, '年龄应从旧到新递减');
  }
  // 折线弯了：最新一段方向与最旧一段方向明显不同。
  const dir = (a, b) => Math.atan2(b.x - a.x, b.y - a.y);
  const first = points.findIndex(p => p.w > 0), last = points.length - 1 - [...points].reverse().findIndex(p => p.w > 0);
  assert.ok(Math.abs(Math.sin(dir(points[first], points[first + 1]) - dir(points[last - 1], points[last]))) > .3, '转弯后尾迹应保留弯曲轨迹');
  // 停船：寿命一半时仍有残留，超过寿命后全部消散。
  const stopped = { ...boat, speed: 0 };
  const half = trail(stopped, now + view.WAKE_TRAIL.seconds / 2, null);
  assert.ok(half.some(p => p.w > 0), '寿命一半时尾迹仍在消散中');
  const gone = trail(stopped, now + view.WAKE_TRAIL.seconds + .1, null);
  assert.ok(gone.every(p => p.w === 0), '超过寿命后尾迹应完全消失');
  assert.ok(trail.meta.every(m => m.x === 0 && m.y === 1));
  // 重新起航后跳位（读档、救援回港）：旧尾迹全部清掉，不会在跳转前后拉出一条直线。
  trail({ ...boat, speed: 7 }, now + view.WAKE_TRAIL.seconds + .2, null);
  trail({ ...boat, x: boat.x + 40, speed: 7 }, now + view.WAKE_TRAIL.seconds + .3, null);
  assert.ok(trail({ ...boat, x: boat.x + 40, speed: 7 }, now + view.WAKE_TRAIL.seconds + .31, null).filter(p => p.w > 0).length <= 1);
  assert.ok(trail({ ...boat, x: boat.x + 400, speed: 0 }, now + view.WAKE_TRAIL.seconds + .4, null).every(p => p.w === 0));
});

test('默认尾迹（船艉湍流）行为不变：停船 2.7 秒后消散', () => {
  const churn = view.createCareerWake();
  const boat = { x: 12, z: 8, heading: 0, speed: 7 };
  churn(boat, 10, null);
  assert.ok(churn(boat, 10)[0].w > 0);
  assert.ok(churn({ ...boat, speed: 0 }, 13, null).every(p => p.w === 0));
});

test('三画布下船首前 31 格加滞后落在罗盘带之下、前 30 格加滞后落在屏边灯牌带之下', () => {
  // 与 smoke-career-v2 / ui08 同口径：罗盘带底边 106 px，屏边灯牌中心 ≥ 122 px、半高 13.5 px。
  for (const [width, height] of [[960, 600], [1440, 900], [1920, 1000]]) {
    const heading = Math.PI / 5, dx = Math.sin(heading), dz = Math.cos(heading), lag = view.CAREER_CAMERA_LAG_LIMIT;
    const pose = view.getCareerCameraPose({ x: -dx * lag, z: -dz * lag }, width, height);
    const smoke = view.projectCareerGround(pose, { x: dx * (BOAT_LENGTH / 2 + 31), z: dz * (BOAT_LENGTH / 2 + 31) });
    const unit = view.projectCareerGround(pose, { x: dx * (BOAT_LENGTH / 2 + 30), z: dz * (BOAT_LENGTH / 2 + 30) });
    assert.ok((1 - smoke.y) * height / 2 > 106, `${width}×${height} 罗盘带遮挡`);
    assert.ok((1 - unit.y) * height / 2 > 135.5, `${width}×${height} 灯牌带遮挡`);
    // 放大不弱于原公式（原 48° 取景 halfHeight 48.36 / 37.67 / 36.07）。
    assert.ok(pose.halfHeight <= (height === 600 ? 48.36 : height === 900 ? 37.67 : 36.07) + 1e-9, `${width}×${height} 取景不应比基线更远`);
  }
});

test('海面噪声纹理可无缝平铺，梯度与值都在合法范围内', () => {
  const { detail, noise } = view.createSeaNoiseTextures(64);
  const size = detail.image.width;
  for (const [texture, label] of [[detail, '梯度'], [noise, '值']]) {
    const data = texture.image.data;
    assert.ok(data.every(v => v >= 0 && v <= 255), `${label}纹理字节范围`);
    assert.equal(texture.wrapS, texture.wrapT, '平铺环绕');
    // 周期场：第 0 列与最后一列的差异不应超过相邻列的典型差异。
    for (let c = 0; c < 4; c++) {
      let seam = 0, neighbor = 0;
      for (let j = 0; j < size; j++) {
        seam = Math.max(seam, Math.abs(data[(j * size) * 4 + c] - data[(j * size + size - 1) * 4 + c]));
        neighbor = Math.max(neighbor, Math.abs(data[(j * size + 1) * 4 + c] - data[(j * size) * 4 + c]));
      }
      assert.ok(seam <= neighbor + 12, `${label}纹理通道 ${c} 接缝跳变 ${seam} > 邻差 ${neighbor}`);
    }
  }
  detail.dispose(); noise.dispose();
});

test('真实噪声纹理的雨点区间既能触发也不过密', () => {
  const { detail, noise } = view.createSeaNoiseTextures();
  try {
    const alpha = noise.image.data.filter((_, index) => index % 4 === 3);
    const above = threshold => alpha.filter(value => value / 255 > threshold).length / alpha.length;
    assert.ok(above(view.RAIN_POINT_START) > .005 && above(view.RAIN_POINT_START) < .08);
    assert.ok(above(view.RAIN_POINT_END) > 0 && view.RAIN_POINT_END > view.RAIN_POINT_START);
  } finally { detail.dispose(); noise.dispose(); }
});
