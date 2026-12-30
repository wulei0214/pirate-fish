import * as THREE from 'three';

// R4A 点状 V 形泡沫尾迹（PIRATE-FISH-R4A）。
// 只做表现：不参与物理/玩法判定，不修改传入的 boat 与采样点。
// 结构：一个 InstancedMesh（固定 128 实例）+ 一份共享 CircleGeometry + 一份共享材质；
// 逐实例透明度写入 InstancedBufferAttribute('instanceAlpha')，由 onBeforeCompile 注入着色器；
// 随机数由种子生成（mulberry32），时间由调用方传入，所以同输入同种子可复现。
export const WAKE_FOAM_CAPACITY = 128;
export const WAKE_FOAM_Y = 0.035;
export const WAKE_FOAM_MIN_DIAMETER = 0.15;
export const WAKE_FOAM_MAX_DIAMETER = 0.45;
export const WAKE_FOAM_MIN_LIFETIME = 1.5;
export const WAKE_FOAM_MAX_LIFETIME = 2.2;
// 邻点距离 > 1 视为航迹断口：不跨断口求切线，也不跨断口生成。
export const WAKE_FOAM_BREAK_DISTANCE = 1;
// 侧向扩散上限（任务书修订 4：避免贴岸时泡沫铺到沙滩上）。
export const WAKE_FOAM_MAX_SPREAD = 1.6;
// 速度 > 4.5 时每采样点固定 2 枚（保证 128 容量在满速下不溢出）。
export const WAKE_FOAM_THREE_SPEED = 4.5;
// 船侧零星水花：速度阈值、按航行距离的发射间隔、尺寸与寿命。
export const WAKE_SPLASH_MIN_SPEED = 2.5;
export const WAKE_SPLASH_DISTANCE = 1.2;
export const WAKE_SPLASH_MIN_SIZE = 0.08;
export const WAKE_SPLASH_MAX_SIZE = 0.16;
export const WAKE_SPLASH_MIN_LIFETIME = 0.55;
export const WAKE_SPLASH_MAX_LIFETIME = 0.95;
export const WAKE_SPLASH_Y = 0.04;
// 水花位于船侧/船尾：后向 1.4–2.4、侧向 0.95–1.45（船体半宽约 0.85，不遮挡船体）。
export const WAKE_SPLASH_BACK_MIN = 1.4;
export const WAKE_SPLASH_BACK_MAX = 2.4;
export const WAKE_SPLASH_SIDE_MIN = 0.95;
export const WAKE_SPLASH_SIDE_MAX = 1.45;
// 单次 update 的最大步长：标签页休眠后不会一次推进过多水花距离。
export const WAKE_FOAM_MAX_STEP = 0.25;
// 浅白、淡青白：通过实例色 + alpha 叠加，不用高不透明纯白。
export const WAKE_FOAM_COLORS = Object.freeze([0xf2fbff, 0xe6f6fb, 0xdff3f8, 0xeef9ff]);
// TASK-03 A/B 对照：默认 B（仅点状泡沫，隐藏连续尾带；尾浪臂随父级隐藏）；
// A = 保留连续尾带并压到 0.30（可用 setWakeVariant('a') 切回对照）。
export const WAKE_VARIANT_DEFAULT = 'b';
export const WAKE_TRAIL_OPACITY_A = 0.30;
export const WAKE_TRAIL_BASE_OPACITY = 0.78;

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

export function normalizeWakeVariant(variant) {
  return String(variant ?? '').toLowerCase() === 'b' ? 'b' : 'a';
}

// 把 A/B 方案应用到 boat-model.js 的连续尾带（材质 opacity + 可见性）。
// 尾浪臂与中央带共用材质，所以会一起变淡/隐藏；updateBoatWakeTrail 的更新接口保留不动。
export function applyWakeVariant(wakeTrail, variant) {
  if (!wakeTrail || !wakeTrail.material) return false;
  const mode = normalizeWakeVariant(variant);
  wakeTrail.visible = mode !== 'b';
  wakeTrail.material.opacity = mode === 'b' ? WAKE_TRAIL_BASE_OPACITY : WAKE_TRAIL_OPACITY_A;
  return true;
}

// 创建泡沫系统：world 通常为场景根/世界分组；mesh 在首帧 renderUnderwater() 扫描前已标记 aboveWater。
export function createWakeFoamSystem({ world = null, seed = 1 } = {}) {
  const capacity = WAKE_FOAM_CAPACITY;
  const random = mulberry32(seed);

  // 扁平圆片：固定 8 三角/实例（128 × 8 = 1,024 三角）；rotateX(-90°) 后位于 XZ 平面、法线朝上。
  const geometry = new THREE.CircleGeometry(0.5, 8);
  geometry.rotateX(-Math.PI / 2);
  const alphaArray = new Float32Array(capacity);
  const alphaAttribute = new THREE.InstancedBufferAttribute(alphaArray, 1);
  alphaAttribute.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('instanceAlpha', alphaAttribute);

  // 共享材质：逐实例透明度由 onBeforeCompile 注入（vec3 实例色乘到 rgb，instanceAlpha 乘到 a）。
  const material = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 1,
    depthWrite: false,
  });
  material.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float instanceAlpha;\nvarying float vFoamAlpha;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFoamAlpha = instanceAlpha;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vFoamAlpha;')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.a *= vFoamAlpha;');
  };
  material.customProgramCacheKey = () => 'wake-foam-instance-alpha-v1';

  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.name = 'wake-foam';
  mesh.count = capacity;
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.renderOrder = 3;
  // 水面以上对象：renderUnderwater() 首次扫描时会把它放进 dryMeshes，水下 Pass 不再绘制。
  mesh.userData.aboveWater = true;
  mesh.visible = false;

  const dummy = new THREE.Object3D();
  const color = new THREE.Color();

  // 固定对象池：一次性预分配 128 个粒子记录，运行期不再新建对象/材质/Mesh。
  const particles = Array.from({ length: capacity }, (_, index) => {
    dummy.position.set(0, -50, 0);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(0, 0, 0);
    dummy.updateMatrix();
    mesh.setMatrixAt(index, dummy.matrix);
    color.setHex(WAKE_FOAM_COLORS[index % WAKE_FOAM_COLORS.length]);
    mesh.setColorAt(index, color);
    return {
      index,
      alive: false,
      kind: 'wake',
      birth: 0,
      life: 0,
      x: 0, y: WAKE_FOAM_Y, z: 0,
      originX: 0, originZ: 0,
      normalX: 0, normalZ: 0,
      side: 0,
      offsetStart: 0, offsetMax: 0, offset: 0,
      baseSize: 0, size: 0,
      alphaPeak: 0, alpha: 0,
      ellipse: 1, yaw: 0,
      vx: 0, vz: 0,
      age: 0,
    };
  });
  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  world?.add(mesh);

  // 采样点引用稳定：用 WeakSet 保证每个采样点只生成一次（含跨帧重复传入旧点）。
  const seenPoints = new WeakSet();
  let cursor = 0;
  let active = 0;
  let activeWake = 0;
  let activeSplash = 0;
  let emitted = 0;
  let dropped = 0;
  let splashes = 0;
  let pointsGenerated = 0;
  let lastNow = null;
  let splashDistance = 0;
  let lastBoatX = null;
  let lastBoatZ = null;

  function isValidPoint(point) {
    return Boolean(point) && typeof point === 'object'
      && Number.isFinite(point.x) && Number.isFinite(point.z) && Number.isFinite(point.time);
  }

  function findFreeSlot() {
    for (let offset = 0; offset < capacity; offset += 1) {
      const index = (cursor + offset) % capacity;
      if (!particles[index].alive) {
        cursor = (index + 1) % capacity;
        return particles[index];
      }
    }
    return null;
  }

  // 为单个采样点生成 2–3 枚 V 形泡沫；找不到空槽时拒绝新增并计数 dropped（池容量不增长）。
  function emitWakePuffs(point, normalX, normalZ, speed, now) {
    const three = speed <= WAKE_FOAM_THREE_SPEED && random() < 0.45;
    const count = speed > WAKE_FOAM_THREE_SPEED ? 2 : (three ? 3 : 2);
    const firstSide = random() < 0.5 ? -1 : 1;
    let spawned = 0;
    for (let n = 0; n < count; n += 1) {
      let side;
      let offsetStart;
      let offsetMax;
      let baseSize;
      if (n < 2) {
        // 左右各至少一枚：沿局部法线的两侧，初始贴近中轴、随年龄向外扩散。
        side = n === 0 ? firstSide : -firstSide;
        offsetStart = 0.06 + random() * 0.12;
        offsetMax = 0.75 + random() * (WAKE_FOAM_MAX_SPREAD - 0.75);
        // 大小不一：直径 0.15–0.45，略偏向小颗粒。
        baseSize = WAKE_FOAM_MIN_DIAMETER
          + (WAKE_FOAM_MAX_DIAMETER - WAKE_FOAM_MIN_DIAMETER) * Math.pow(random(), 1.35);
      } else if (random() < 0.5) {
        // 第三枚：中心小泡沫（不横向扩散）。
        side = 0;
        offsetStart = 0;
        offsetMax = 0;
        baseSize = WAKE_FOAM_MIN_DIAMETER + random() * 0.1;
      } else {
        // 第三枚：偏侧小泡沫（扩散幅度更小）。
        side = random() < 0.5 ? -1 : 1;
        offsetStart = 0.05 + random() * 0.1;
        offsetMax = 0.3 + random() * 0.45;
        baseSize = WAKE_FOAM_MIN_DIAMETER + random() * 0.12;
      }
      const particle = findFreeSlot();
      if (!particle) {
        dropped += 1;
        continue;
      }
      particle.alive = true;
      particle.kind = 'wake';
      particle.birth = now;
      particle.life = WAKE_FOAM_MIN_LIFETIME + random() * (WAKE_FOAM_MAX_LIFETIME - WAKE_FOAM_MIN_LIFETIME);
      particle.originX = point.x;
      particle.originZ = point.z;
      particle.normalX = normalX;
      particle.normalZ = normalZ;
      particle.side = side;
      particle.offsetStart = offsetStart;
      particle.offsetMax = offsetMax;
      particle.offset = offsetStart;
      particle.baseSize = baseSize;
      particle.size = baseSize;
      particle.alphaPeak = 0.42 + random() * 0.26;
      particle.alpha = particle.alphaPeak;
      particle.ellipse = 0.66 + random() * 0.26;
      particle.yaw = random() * Math.PI * 2;
      particle.vx = 0;
      particle.vz = 0;
      particle.age = 0;
      particle.x = point.x + normalX * side * offsetStart;
      particle.z = point.z + normalZ * side * offsetStart;
      particle.y = WAKE_FOAM_Y;
      emitted += 1;
      spawned += 1;
    }
    return spawned;
  }

  // 采样点逐点生成：必须有有效的下一邻点才生成（尾点/孤立点等待）；
  // 局部切线取前后邻点（首点只用下一邻点），邻点距离 > 1 视为断口。
  function emitFromPoints(points, now, boat) {
    const speed = Number.isFinite(boat?.speed) ? Math.abs(boat.speed) : 0;
    let spawned = 0;
    for (let i = 0; i < points.length; i += 1) {
      const point = points[i];
      if (!isValidPoint(point) || seenPoints.has(point)) continue;
      const next = points[i + 1];
      if (!isValidPoint(next)) continue;
      if (!(Math.hypot(next.x - point.x, next.z - point.z) <= WAKE_FOAM_BREAK_DISTANCE)) continue;
      const prev = points[i - 1];
      let usePrev = false;
      if (isValidPoint(prev)) {
        usePrev = Math.hypot(point.x - prev.x, point.z - prev.z) <= WAKE_FOAM_BREAK_DISTANCE;
      }
      let dx;
      let dz;
      if (usePrev) {
        dx = next.x - prev.x;
        dz = next.z - prev.z;
      } else {
        dx = next.x - point.x;
        dz = next.z - point.z;
      }
      let length = Math.hypot(dx, dz);
      if (!(length > 1e-6)) {
        // 前后邻点重合（异常输入）：退回单侧切线；仍退化则继续等待，不标记已生成。
        dx = next.x - point.x;
        dz = next.z - point.z;
        length = Math.hypot(dx, dz);
        if (!(length > 1e-6)) continue;
      }
      const normalX = dz / length;
      const normalZ = -dx / length;
      spawned += emitWakePuffs(point, normalX, normalZ, speed, now);
      pointsGenerated += 1;
      // 池满被拒绝的点也算已处理：每个采样点只尝试一次，dropped 已计数。
      seenPoints.add(point);
    }
    return spawned;
  }

  // 船侧零星水花：speed > 2.5 时按航行距离累积，每 1.2 单位至多发射一枚；
  // 位置由 heading 求后向/侧向偏移，复用同一对象池；不写 boat。
  function emitSplashes(boat, now, dt) {
    const speed = Number.isFinite(boat?.speed) ? Math.abs(boat.speed) : 0;
    const validPosition = Boolean(boat) && Number.isFinite(boat.x) && Number.isFinite(boat.z);
    // 航行距离 = 时间步长内的航速位移；同时兼顾调试 step(dt) 快速步进时
    // 实际位置位移大于真实时间步长的情况（按 speed × 0.25 s 封顶，避免瞬移刷屏）。
    let moved = 0;
    if (validPosition) {
      if (lastBoatX !== null) moved = Math.min(Math.hypot(boat.x - lastBoatX, boat.z - lastBoatZ), speed * WAKE_FOAM_MAX_STEP);
      lastBoatX = boat.x;
      lastBoatZ = boat.z;
    } else {
      lastBoatX = null;
      lastBoatZ = null;
    }
    if (!(speed > WAKE_SPLASH_MIN_SPEED) || !validPosition || !Number.isFinite(boat.heading)) {
      splashDistance = 0;
      return 0;
    }
    splashDistance += Math.max(speed * dt, moved);
    if (splashDistance < WAKE_SPLASH_DISTANCE) return 0;
    // 清零而不是保留余量：保证相邻两次水花的航行距离 ≥ 1.2（每 1.2 单位至多一次）。
    splashDistance = 0;
    const forwardX = Math.sin(boat.heading);
    const forwardZ = Math.cos(boat.heading);
    const rightX = Math.cos(boat.heading);
    const rightZ = -Math.sin(boat.heading);
    const side = random() < 0.5 ? -1 : 1;
    const back = WAKE_SPLASH_BACK_MIN + random() * (WAKE_SPLASH_BACK_MAX - WAKE_SPLASH_BACK_MIN);
    const lateral = WAKE_SPLASH_SIDE_MIN + random() * (WAKE_SPLASH_SIDE_MAX - WAKE_SPLASH_SIDE_MIN);
    const originX = boat.x - forwardX * back + rightX * side * lateral;
    const originZ = boat.z - forwardZ * back + rightZ * side * lateral;
    const particle = findFreeSlot();
    if (!particle) {
      dropped += 1;
      return 0;
    }
    const drift = 0.25 + random() * 0.35;
    particle.alive = true;
    particle.kind = 'splash';
    particle.birth = now;
    particle.life = WAKE_SPLASH_MIN_LIFETIME + random() * (WAKE_SPLASH_MAX_LIFETIME - WAKE_SPLASH_MIN_LIFETIME);
    particle.originX = originX;
    particle.originZ = originZ;
    particle.normalX = rightX * side;
    particle.normalZ = rightZ * side;
    particle.side = side;
    particle.offsetStart = 0;
    particle.offsetMax = 0;
    particle.offset = 0;
    particle.baseSize = WAKE_SPLASH_MIN_SIZE + random() * (WAKE_SPLASH_MAX_SIZE - WAKE_SPLASH_MIN_SIZE);
    particle.size = particle.baseSize;
    particle.alphaPeak = 0.5 + random() * 0.22;
    particle.alpha = particle.alphaPeak;
    particle.ellipse = 0.82 + random() * 0.18;
    particle.yaw = random() * Math.PI * 2;
    particle.vx = rightX * side * drift;
    particle.vz = rightZ * side * drift;
    particle.age = 0;
    particle.x = originX;
    particle.z = originZ;
    particle.y = WAKE_SPLASH_Y;
    emitted += 1;
    splashes += 1;
    return 1;
  }

  function writeParticles(now) {
    let aliveCount = 0;
    let wakeCount = 0;
    let splashCount = 0;
    for (let i = 0; i < capacity; i += 1) {
      const particle = particles[i];
      if (!particle.alive) {
        dummy.position.set(0, -50, 0);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(0, 0, 0);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
        alphaArray[i] = 0;
        continue;
      }
      const age = Math.max(0, now - particle.birth);
      const t = Math.min(1, age / particle.life);
      if (particle.kind === 'wake') {
        // 侧向偏移随年龄增大（ease-out），最大不超过 WAKE_FOAM_MAX_SPREAD。
        const ease = 1 - (1 - t) * (1 - t);
        particle.offset = particle.offsetStart + (particle.offsetMax - particle.offsetStart) * ease;
        particle.x = particle.originX + particle.normalX * particle.side * particle.offset;
        particle.z = particle.originZ + particle.normalZ * particle.side * particle.offset;
        // 变淡 + 略微变小（寿命末段仍保留约 60% 尺寸，alpha 已趋近 0）。
        particle.size = particle.baseSize * (1 - 0.4 * t);
        particle.alpha = particle.alphaPeak * Math.pow(1 - t, 1.15);
        particle.y = WAKE_FOAM_Y;
        wakeCount += 1;
      } else {
        particle.offset = 0;
        particle.x = particle.originX + particle.vx * age;
        particle.z = particle.originZ + particle.vz * age;
        particle.size = particle.baseSize * (1 - 0.35 * t);
        particle.alpha = particle.alphaPeak * Math.pow(1 - t, 1.1);
        particle.y = WAKE_SPLASH_Y;
        splashCount += 1;
      }
      particle.age = age;
      dummy.position.set(particle.x, particle.y, particle.z);
      dummy.rotation.set(0, particle.yaw, 0);
      // 共享圆片按椭圆缩放：x 为长轴直径（= 标称直径），z 为短轴。
      dummy.scale.set(particle.size, 1, particle.size * particle.ellipse);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      alphaArray[i] = particle.alpha;
      aliveCount += 1;
    }
    mesh.instanceMatrix.needsUpdate = true;
    alphaAttribute.needsUpdate = true;
    active = aliveCount;
    activeWake = wakeCount;
    activeSplash = splashCount;
    mesh.visible = aliveCount > 0;
  }

  // 主更新：points 来自 boat-feedback 的 updateWakeTrail（同一数组、同一时间基准 now）。
  // 无效 now（NaN/非数）或时间倒退时不做任何改动；非数组 points 只推进已有粒子，不生成新泡沫。
  function update(points, now, boat = null) {
    if (!Number.isFinite(now)) return getStats();
    if (lastNow !== null && now < lastNow) return getStats();
    const dt = lastNow === null ? 0 : Math.min(WAKE_FOAM_MAX_STEP, now - lastNow);
    lastNow = now;

    // 1) 先按 now 回收到期粒子，腾出的空槽本帧即可复用。
    let aliveBefore = 0;
    for (const particle of particles) {
      if (!particle.alive) continue;
      particle.age = now - particle.birth;
      if (particle.age >= particle.life) {
        particle.alive = false;
        continue;
      }
      aliveBefore += 1;
    }

    // 2) 采样点新泡沫 → 3) 船侧水花（复用同一池）。
    let spawned = 0;
    if (Array.isArray(points)) spawned += emitFromPoints(points, now, boat);
    spawned += emitSplashes(boat, now, dt);

    // 没有存活粒子、没有新发射且网格已隐藏时无需重写实例缓冲。
    if (aliveBefore === 0 && spawned === 0 && !mesh.visible) return getStats();
    writeParticles(now);
    return getStats();
  }

  function getParticles() {
    const list = [];
    for (const particle of particles) {
      if (!particle.alive) continue;
      list.push({
        index: particle.index,
        kind: particle.kind,
        x: particle.x, y: particle.y, z: particle.z,
        originX: particle.originX, originZ: particle.originZ,
        normalX: particle.normalX, normalZ: particle.normalZ,
        side: particle.side,
        offset: particle.offset,
        offsetStart: particle.offsetStart, offsetMax: particle.offsetMax,
        age: particle.age, life: particle.life, birth: particle.birth,
        size: particle.size, baseSize: particle.baseSize,
        alpha: particle.alpha, alphaPeak: particle.alphaPeak,
        ellipse: particle.ellipse, yaw: particle.yaw,
      });
    }
    return list;
  }

  function getStats() {
    return {
      capacity,
      active,
      activeWake,
      activeSplash,
      emitted,
      dropped,
      splashes,
      pointsGenerated,
      visible: mesh.visible,
      aboveWater: mesh.userData.aboveWater === true,
      meshCount: mesh.count,
    };
  }

  // R6-A：新一局复位——清空粒子池与尾迹时间基准，不重建 Mesh/几何/材质。
  function reset() {
    for (const particle of particles) {
      particle.alive = false;
      particle.age = 0;
      particle.alpha = 0;
      particle.birth = 0;
    }
    active = 0;
    activeWake = 0;
    activeSplash = 0;
    emitted = 0;
    dropped = 0;
    splashes = 0;
    pointsGenerated = 0;
    lastNow = null;
    splashDistance = 0;
    lastBoatX = null;
    lastBoatZ = null;
    mesh.visible = false;
    const dummy = new THREE.Object3D();
    dummy.position.set(0, -50, 0);
    dummy.scale.set(0, 0, 0);
    dummy.updateMatrix();
    for (let i = 0; i < capacity; i += 1) {
      mesh.setMatrixAt(i, dummy.matrix);
      alphaArray[i] = 0;
    }
    mesh.instanceMatrix.needsUpdate = true;
    alphaAttribute.needsUpdate = true;
    return getStats();
  }

  function dispose() {
    world?.remove(mesh);
    mesh.dispose();
    geometry.dispose();
    material.dispose();
  }

  return { mesh, capacity, update, getStats, getParticles, reset, dispose };
}
