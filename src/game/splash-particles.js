import * as THREE from 'three';

// R1c-01 鱼群惊散水花：轻量实例化粒子。
// 一个 InstancedMesh（1 个主 Pass draw call）、固定容量对象池、确定性随机（mulberry32）。
// 只做表现：不参与任何玩法判定，不做后处理、不新增全屏 pass。
export const SPLASH_CAPACITY = Object.freeze({ high: 96, balanced: 64, mobile: 32 });
export const SPLASH_BURST_SIZE = Object.freeze({ high: 20, balanced: 14, mobile: 10 });

export const SPLASH_MIN_LIFETIME = 0.45;
export const SPLASH_MAX_LIFETIME = 0.9;
// 尺寸：任务书建议 0.06–0.16 世界单位；本机固定机位约 15 px/单位，0.08–0.18 仍只是 2–5 px 的小水珠，
// 但能在 60 fps 运动中被看见（见交付报告的截图与像素统计）。
export const SPLASH_MIN_SIZE = 0.08;
export const SPLASH_MAX_SIZE = 0.18;
export const SPLASH_MIN_SPEED = 0.9;
export const SPLASH_MAX_SPEED = 2.2;
export const SPLASH_MIN_RISE = 0.8;
export const SPLASH_MAX_RISE = 1.8;
export const SPLASH_GRAVITY = 3.6;
export const SPLASH_DRAG = 0.9;
export const SPLASH_Y_START = 0.02;
export const SPLASH_Y_MIN = 0.012;
export const SPLASH_Y_STRETCH = 1.7;
// 群级惊散水花冷却（秒）：同一群一次连续惊散只发一次水花；离开威胁后重新惊散可再次触发。
export const SPLASH_GROUP_COOLDOWN = 1.0;
// 一次 update 的最大步长：标签页休眠等异常时间不会让粒子瞬移或产生 NaN。
export const SPLASH_MAX_STEP = 0.25;
export const SPLASH_COLORS = Object.freeze([0xffffff, 0xe8faff, 0xd2f3ff]);

function mulberry32(seed) {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const lerp = (from, to, t) => from + (to - from) * t;

export function splashTier(quality = {}) {
  return quality && SPLASH_CAPACITY[quality.name] ? quality.name : 'high';
}

export function splashCapacityFor(quality = {}) {
  const tier = splashTier(quality);
  const limit = SPLASH_CAPACITY[tier];
  const wanted = Number.isFinite(quality?.splashCapacity) ? Math.floor(quality.splashCapacity) : limit;
  // 档位是硬上限：即便外部传入更大的容量，也不能超过 high/balanced/mobile 的活动粒子上限。
  return Math.max(1, Math.min(wanted, limit));
}

export function splashBurstSizeFor(quality = {}) {
  return SPLASH_BURST_SIZE[splashTier(quality)];
}

// 创建水花系统：world 通常为场景根/世界分组；quality 取 quality.js 的档位对象（含 splashCapacity）。
export function createSplashSystem({ world = null, quality = { name: 'high' }, seed = 1 } = {}) {
  const capacity = splashCapacityFor(quality);
  const burstSize = Math.min(splashBurstSizeFor(quality), capacity);
  const random = mulberry32(seed);

  // 八面体小水珠：8 三角/粒；isInstancedMesh 复用同一份 geometry / material。
  const geometry = new THREE.OctahedronGeometry(1, 0);
  const material = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
  });
  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.name = 'fish-splash';
  mesh.count = capacity;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.renderOrder = 4;
  // 水面以上对象：renderUnderwater() 首次扫描时会把它放进 dryMeshes，水下 Pass 不再重复绘制。
  mesh.userData.aboveWater = true;
  mesh.visible = false;
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  for (let i = 0; i < capacity; i += 1) {
    dummy.position.set(0, -50, 0);
    dummy.scale.setScalar(0);
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
    color.setHex(SPLASH_COLORS[Math.floor(random() * SPLASH_COLORS.length) % SPLASH_COLORS.length]);
    mesh.setColorAt(i, color);
  }
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  world?.add(mesh);

  const particles = Array.from({ length: capacity }, () => ({
    alive: false,
    x: 0, y: 0, z: 0,
    vx: 0, vy: 0, vz: 0,
    age: 0, life: 0, size: 0,
    spin: 0, yaw: 0,
  }));
  let cursor = 0;
  let active = 0;
  let bursts = 0;
  let emitted = 0;
  let dropped = 0;
  let lastBurst = null;

  function writeMatrices() {
    dummy.rotation.set(0, 0, 0);
    for (let i = 0; i < capacity; i += 1) {
      const particle = particles[i];
      if (particle.alive) {
        const t = Math.min(1, particle.age / particle.life);
        // 逐渐缩小：生命周期末段缩到 0；纵向略拉长，像小水珠。
        const scale = particle.size * Math.pow(1 - t, 0.8);
        dummy.position.set(particle.x, particle.y, particle.z);
        dummy.rotation.set(0, particle.yaw, 0);
        dummy.scale.set(scale, scale * SPLASH_Y_STRETCH, scale);
      } else {
        dummy.position.set(0, -50, 0);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(0, 0, 0);
      }
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  // 发射一次水花（群级 burst）。返回真正生成的粒子数；无效坐标/参数安全忽略。
  function emitSplash({ x, z, y = SPLASH_Y_START, count = burstSize } = {}) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return 0;
    const startY = Number.isFinite(y) ? Math.max(SPLASH_Y_MIN, Math.min(0.12, y)) : SPLASH_Y_START;
    const wanted = Number.isFinite(count) ? Math.max(1, Math.min(capacity, Math.round(count))) : burstSize;
    let spawned = 0;
    for (let n = 0; n < wanted; n += 1) {
      // 找空槽；容量耗尽时直接放弃本次多余粒子（活动粒子数永不超过容量），不新建任何对象。
      let slot = -1;
      for (let offset = 0; offset < capacity; offset += 1) {
        const index = (cursor + offset) % capacity;
        if (!particles[index].alive) { slot = index; break; }
      }
      if (slot < 0) { dropped += 1; continue; }
      cursor = (slot + 1) % capacity;
      const particle = particles[slot];
      const angle = random() * Math.PI * 2;
      const speed = lerp(SPLASH_MIN_SPEED, SPLASH_MAX_SPEED, random());
      particle.alive = true;
      particle.x = x;
      particle.z = z;
      particle.y = startY + random() * 0.025;
      particle.vx = Math.cos(angle) * speed;
      particle.vz = Math.sin(angle) * speed;
      particle.vy = lerp(SPLASH_MIN_RISE, SPLASH_MAX_RISE, random());
      particle.age = 0;
      particle.life = lerp(SPLASH_MIN_LIFETIME, SPLASH_MAX_LIFETIME, random());
      particle.size = lerp(SPLASH_MIN_SIZE, SPLASH_MAX_SIZE, random());
      particle.spin = (random() - 0.5) * 3;
      particle.yaw = random() * Math.PI * 2;
      active += 1;
      spawned += 1;
    }
    if (spawned > 0) {
      bursts += 1;
      emitted += spawned;
      lastBurst = { x, z, y: startY, count: spawned };
      mesh.visible = true;
      writeMatrices();
    }
    return spawned;
  }

  // 推进粒子：向外扩散 + 短暂上扬（重力回落）+ 逐渐缩小 + 到期回收。
  function update(dt) {
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, SPLASH_MAX_STEP) : 0;
    if (step <= 0) return;
    if (active === 0 && !mesh.visible) return;
    const drag = Math.exp(-SPLASH_DRAG * step);
    let alive = 0;
    for (const particle of particles) {
      if (!particle.alive) continue;
      particle.age += step;
      if (particle.age >= particle.life) {
        particle.alive = false;
        continue;
      }
      particle.vx *= drag;
      particle.vz *= drag;
      particle.vy -= SPLASH_GRAVITY * step;
      particle.x += particle.vx * step;
      particle.z += particle.vz * step;
      particle.y += particle.vy * step;
      if (particle.y < SPLASH_Y_MIN) particle.y = SPLASH_Y_MIN;
      particle.yaw += particle.spin * step;
      alive += 1;
    }
    active = alive;
    writeMatrices();
    mesh.visible = active > 0;
  }

  function getParticles() {
    const list = [];
    for (let i = 0; i < capacity; i += 1) {
      const particle = particles[i];
      if (!particle.alive) continue;
      list.push({
        index: i,
        x: particle.x, y: particle.y, z: particle.z,
        vx: particle.vx, vy: particle.vy, vz: particle.vz,
        age: particle.age, life: particle.life, size: particle.size,
      });
    }
    return list;
  }

  function getStats() {
    return {
      capacity,
      burstSize,
      active,
      bursts,
      emitted,
      dropped,
      visible: mesh.visible,
      meshCount: mesh.count,
      aboveWater: mesh.userData.aboveWater === true,
      lastBurst: lastBurst ? { ...lastBurst } : null,
    };
  }

  // R6-A：清空全部活动粒子与统计，供新一局复位；不重建 Mesh/几何/材质。
  function reset() {
    for (const particle of particles) particle.alive = false;
    active = 0;
    bursts = 0;
    emitted = 0;
    dropped = 0;
    lastBurst = null;
    mesh.visible = false;
    const dummy = new THREE.Object3D();
    dummy.scale.set(0, 0, 0);
    dummy.updateMatrix();
    for (let i = 0; i < capacity; i += 1) mesh.setMatrixAt(i, dummy.matrix);
    mesh.instanceMatrix.needsUpdate = true;
    return getStats();
  }

  function dispose() {
    world?.remove(mesh);
    geometry.dispose();
    material.dispose();
  }

  return { mesh, capacity, burstSize, emitSplash, update, getStats, getParticles, reset, dispose };
}
