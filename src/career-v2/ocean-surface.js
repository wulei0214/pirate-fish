import * as THREE from 'three';
import { createIslandOutline, ISLAND_SHORE } from '../game/scene-art.js';

// 按极角查实际沙滩折线的射线交点，不把港湾填成椭圆。每段 8 个样点；
// RG 分别保存半径的高、低字节，硬件线性过滤后再解码，跨接缝也连续。
export function createCoastMap(islands) {
  const steps = 48, width = steps * 8;
  const pixels = new Uint8Array(width * islands.length * 4);
  for (const [row, island] of islands.entries()) {
    const { radius, type, seed } = island;
    const rim = createIslandOutline(radius * ISLAND_SHORE.shoreBeach, seed, steps, type);
    for (let i = 0; i < width; i++) {
      const a = i / width * 2 * Math.PI, j = Math.floor(i / 8);
      const p = rim[j], q = rim[(j + 1) % steps];
      const r = (p.x * q.z - p.z * q.x) / (Math.cos(a) * (q.z - p.z) - Math.sin(a) * (q.x - p.x));
      const encoded = Math.round(r * 1024);
      pixels.set([encoded >> 8, encoded & 255, 0, 255], (row * width + i) * 4);
    }
  }
  const map = new THREE.DataTexture(pixels, width, islands.length, THREE.RGBAFormat);
  map.wrapS = THREE.RepeatWrapping;
  map.minFilter = map.magFilter = THREE.LinearFilter;
  map.generateMipmaps = false;
  map.needsUpdate = true;
  return map;
}

// 使用原有定时采样的世界坐标轨迹，另加当前船艉作活动末端。每帧只更新固定容量缓冲。
export function createWakeProfile(sample, { count, seconds }) {
  const pool = () => Array.from({ length: count + 1 }, () => new THREE.Vector4());
  const center = pool(), edges = pool(), bounds = new THREE.Vector4();
  const result = { center, edges, bounds, count: 0, boost: 0 };
  let lastTime, lastSpeed = 0, lastSign = 0, previousX, previousZ;
  function append(x, z, direction, strength, age) {
    const i = result.count++;
    const spread = .54 + (1.6 + 10.8 * strength) * age;
    const dx = Math.cos(direction) * spread, dz = -Math.sin(direction) * spread;
    center[i].set(x, z, age, strength);
    edges[i].set(x + dx, z + dz, x - dx, z - dz);
    bounds.x = Math.min(bounds.x, x - Math.abs(dx) - 3);
    bounds.y = Math.min(bounds.y, z - Math.abs(dz) - 3);
    bounds.z = Math.max(bounds.z, x + Math.abs(dx) + 3);
    bounds.w = Math.max(bounds.w, z + Math.abs(dz) + 3);
  }
  return (boat, now, docked) => {
    const { x, z, heading, speed = 0 } = boat;
    const sign = Math.sign(speed), thrust = Math.min(1, Math.abs(speed) / 7);
    const dt = now - lastTime;
    const reset = docked || lastTime == null || dt < 0 || dt > seconds || Math.hypot(x - previousX, z - previousZ) > 8;
    if (reset) {
      sample(boat, now, true);
      result.boost = lastSign = 0;
    } else if (dt > 0) {
      const acceleration = Math.min(1, Math.max(0, (thrust - lastSpeed) / dt * 2.6));
      result.boost += (acceleration - result.boost) * -Math.expm1(-dt * 4);
    }
    const restart = !reset && thrust > .08 && (lastSpeed <= .08 || sign !== lastSign);
    if (!docked && thrust > .08) lastSign = sign;
    previousX = x; previousZ = z; lastTime = now; lastSpeed = thrust;
    const marks = sample(boat, now, docked, restart);
    result.count = 0;
    bounds.set(x, z, x, z);
    for (let i = 0; i < marks.length; i++) {
      if (marks[i].w <= 0) continue;
      const { x: strength, y: age } = sample.meta[i];
      append(marks[i].x, marks[i].y, marks[i].z, strength, age);
      // 负号只标记不与前一个采样相连，旧段仍保持原有扩散和衰减。
      if (sample.startsSegment(i)) center[result.count - 1].w = -strength;
    }
    // 采样帧的最后一点已经位于船艉，不再追加重合的零长度段。
    if (!docked && thrust > .08 && (!result.count || center[result.count - 1].z > 0)) {
      const direction = speed < 0 ? heading + Math.PI : heading;
      append(x - Math.sin(direction) * 2.45, z - Math.cos(direction) * 2.45, direction, thrust, 0);
    }
    return result;
  };
}
