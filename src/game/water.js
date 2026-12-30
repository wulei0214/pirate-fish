import * as THREE from 'three';
import { getIslandShoreRadiusRatio, PORT_SHORE } from './scene-art.js';
import { getSunDirection } from './lighting.js';

export const WATER_PALETTE = Object.freeze({
  lagoon: '#c2ecd9', shallow: '#5cc9bd', deep: '#1d7092', abyss: '#124662',
});
export const WATER_ART = Object.freeze({ caustic: 0.075, wavelet: 0.065, foamOpacity: 0.32 });
export const WATER_SHORE_RADIUS = 0.96 * getIslandShoreRadiusRatio('port');
export const WATER_DEFAULTS = Object.freeze({
  waveSpeed: 0.65, waveStrength: 0.14,
  deepColor: WATER_PALETTE.deep, shallowColor: WATER_PALETTE.shallow,
  foamStrength: WATER_ART.foamOpacity, highlightStrength: 0.08,
});
const PARAMETER_LIMITS = { waveSpeed: 3, waveStrength: 1, foamStrength: 1, highlightStrength: 0.5 };

const VERTEX = /* glsl */`
  #include <common>
  #include <fog_pars_vertex>
  #include <logdepthbuf_pars_vertex>
  varying vec3 vToEye;
  varying vec3 vWorld;
  void main() {
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorld = worldPosition.xyz;
    vToEye = cameraPosition - worldPosition.xyz;
    vec4 mvPosition = viewMatrix * worldPosition;
    gl_Position = projectionMatrix * mvPosition;
    #include <logdepthbuf_vertex>
    #include <fog_vertex>
  }
`;

const FRAGMENT = /* glsl */`
  #include <common>
  #include <fog_pars_fragment>
  #include <logdepthbuf_pars_fragment>
  uniform sampler2D tUnderwater;
  uniform sampler2D tUnderwaterDepth;
  uniform vec2 resolution;
  uniform float cameraRange;
  uniform vec3 skyColor;
  uniform sampler2D tNormalMap0;
  uniform sampler2D tNormalMap1;
  uniform vec4 config;
  uniform float time;
  uniform float waveSpeed;
  uniform float waveStrength;
  uniform float foamStrength;
  uniform float highlightStrength;
  uniform float reflectivity;
  uniform vec4 islandData[4];
  uniform vec2 portShore[12];
  uniform vec4 boatData;
  uniform vec3 sunDirection;
  uniform vec3 waterViewDirection;
  uniform float orthographicView;
  uniform vec3 lagoonColor;
  uniform vec3 shallowColor;
  uniform vec3 deepColor;
  uniform vec3 abyssColor;
  uniform vec3 foamColor;
  uniform float farWaveStrength;
  varying vec3 vToEye;
  varying vec3 vWorld;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float noise2(vec2 p) {
    vec2 cell = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash21(cell), hash21(cell + vec2(1.0, 0.0)), f.x),
      mix(hash21(cell + vec2(0.0, 1.0)), hash21(cell + vec2(1.0)), f.x), f.y);
  }
  float shoreRadiusRatio(float angle, float seed, float isPort) {
    // 与 scene-art.js 的 getIslandOutlineRadius 保持同一组公式（R3-A 轮廓升级后同步）。
    float wave = sin(angle * 3.0 + seed * 0.71) * 0.05
      + cos(angle * 5.0 - seed * 0.37) * 0.038
      + sin(angle * 2.0 + seed * 1.13) * 0.022
      + cos(angle * 7.0 + seed * 0.6) * 0.016;
    // 与 scene-art.js 的各岛轮廓同步；0/1/2/3 对应自然/港湾/珊瑚/岩岛，4 为沙洲。
    if (isPort > 3.5) {
      float body = 0.92 + sin(angle * 3.0 + seed * 0.71) * 0.04 + cos(angle * 6.0 - seed * 0.39) * 0.022
        + sin(angle * 8.0 + seed * 0.6) * 0.016;
      return 0.96 * body * (1.0 + 0.10 * cos(2.0 * angle + seed * 0.07));
    }
    if (isPort > 2.5) return 0.96 * (0.89 + sin(angle * 2.0 + seed * 0.71) * 0.10 + cos(angle * 3.0 - seed * 0.39) * 0.045 + sin(angle * 7.0 + seed * 0.9) * 0.025);
    if (isPort > 1.5) return 0.96 * (0.86 + sin(angle * 4.0 + seed * 0.71) * 0.06 + cos(angle * 7.0 - seed * 0.39) * 0.03 + sin(angle * 9.0 + seed * 1.1) * 0.022);
    if (isPort < 0.5) return 0.96 * (0.92 + wave);
    float a = mod(angle + 6.28318530718, 6.28318530718);
    vec2 start = portShore[0];
    vec2 end = portShore[1];
    for (int j = 0; j < 11; j++) {
      if (a >= portShore[j].x && a <= portShore[j + 1].x) {
        start = portShore[j]; end = portShore[j + 1]; break;
      }
    }
    float t = (a - start.x) / (end.x - start.x);
    return 0.96 * clamp(mix(start.y, end.y, t * t * (3.0 - 2.0 * t)) + wave * 0.45
      + sin(angle * 6.0 + seed * 0.9) * 0.016 + cos(angle * 9.0 - seed * 0.5) * 0.010, 0.70, 0.84);
  }
  vec2 slope(vec3 texel) {
    return (texel.rg * 2.0 - 1.0) / max(texel.b, 0.5);
  }
  void main() {
    #include <logdepthbuf_fragment>
    vec2 p = vWorld.xz;
    float t = time * waveSpeed;
    // 颜色噪声固定在世界空间，避免整片浅滩跟着时间漂移。
    float depthNoise = noise2(p * 0.085);
    float fineNoise = noise2(p * 0.62 + vec2(t * 0.08, -t * 0.05));
    #if WATER_LOW_COST == 0
      fineNoise = fineNoise * 0.7 + noise2(p * 1.47 + vec2(-t * 0.11, t * 0.04)) * 0.3;
    #endif
    float warp = (depthNoise - 0.5) * 0.12 + (fineNoise - 0.5) * 0.035;
    float frequency = config.w / 180.0;
    mat2 rotation = mat2(0.6, 0.8, -0.8, 0.6);
    vec2 uvA = p * frequency + vec2(t * 0.013, t * 0.004) + vec2(warp, -warp);
    vec2 uvB = rotation * p * frequency * 2.37 + vec2(-t * 0.009, t * 0.016) - warp;
    vec2 a = slope(texture2D(tNormalMap0, uvA).rgb);
    vec2 b = slope(texture2D(tNormalMap1, uvB).rgb);
    // 把第二层斜率转回世界方向，而非只旋转纹理坐标。
    b = vec2(0.6 * b.x + 0.8 * b.y, -0.8 * b.x + 0.6 * b.y);
    vec2 ripples = a * 0.68 + b * 0.32;
    #if WATER_LOW_COST == 0
      vec2 c = slope(texture2D(tNormalMap0, -uvB * 1.73 + vec2(t * 0.007, 0.31)).rgb);
      ripples += c * 0.14;
    #endif
    vec3 normal = normalize(vec3(ripples.x * waveStrength, 1.0, ripples.y * waveStrength));
    // 正交相机所有像素共享视线；透视相机才使用逐像素 eye 向量。
    vec3 toEye = normalize(mix(vToEye, waterViewDirection, orthographicView));
    float fresnel = reflectivity + (1.0 - reflectivity) * pow(1.0 - max(dot(toEye, normal), 0.0), 5.0);
    // 正交相机的深度是线性的：水底深度减水面深度 = 视线穿过的水层厚度。
    vec2 screenUv = gl_FragCoord.xy / resolution;
    // 水越浅扰动越小：否则水线被法线贴图搅糊，岛边像一圈雾。
    float rawThickness = max(texture2D(tUnderwaterDepth, screenUv).r - gl_FragCoord.z, 0.0) * cameraRange;
    vec2 uv = clamp(screenUv + normal.xz * 0.012 * smoothstep(0.2, 2.0, rawThickness), vec2(0.002), vec2(0.998));
    float thickness = max(texture2D(tUnderwaterDepth, uv).r - gl_FragCoord.z, 0.0) * cameraRange;
    float clarity = min(exp(-thickness * 0.42), 0.92);
    // 深水海床块淡出：只在厚度 2.4–3.4 的区间过渡，避免深水透出灰色海床块。
    float seabedFade = 1.0 - smoothstep(2.4, 3.4, thickness);
    vec3 underwater = texture2D(tUnderwater, uv).rgb;

    float shore = 1000.0;
    for (int i = 0; i < 4; i++) {
      vec2 offset = p - islandData[i].xy;
      float ratio = shoreRadiusRatio(atan(offset.y, offset.x), float(i) + 3.0, islandData[i].w);
      shore = min(shore, length(offset) - islandData[i].z * ratio);
    }
    float outside = max(shore, 0.0);
    float noisyDepth = max(0.0, outside + (depthNoise - 0.5) * 3.2);
    float shallow = 1.0 - smoothstep(1.0, 13.0, noisyDepth);
    float boatDistance = length(p - boatData.xy);
    float nearBoat = 1.0 - smoothstep(10.0, 34.0, boatDistance + (depthNoise - 0.5) * 4.0);
    vec3 base = mix(shallowColor, deepColor, smoothstep(4.0, 28.0, noisyDepth));
    base = mix(base, lagoonColor, (1.0 - smoothstep(0.0, 3.0, noisyDepth)) * 0.4);
    base = mix(base, abyssColor, smoothstep(30.0, 95.0, boatDistance) * (1.0 - shallow) * 0.45);
    base = mix(base, shallowColor, nearBoat * (1.0 - shallow) * 0.3);
    // 越浅越透：鱼、珊瑚、水下沙坡可见；深处由水色和深度衰减吞没。
    vec3 waterColor = mix(base, underwater * mix(vec3(1.0), base * 1.6, 0.22), clarity * seabedFade);
    waterColor = mix(waterColor, skyColor, min(fresnel, 0.28));

    vec3 halfway = normalize(sunDirection + toEye);
    float sunDot = max(dot(normal, halfway), 0.0);
    float specular = pow(sunDot, 24.0) * 0.72 + pow(sunDot, 6.0) * 0.28;
    waterColor += vec3(1.0, 0.92, 0.78) * specular * highlightStrength;

    float swell = noise2(p * 0.03 + vec2(t * 0.045, t * 0.027)) * 0.65
      + noise2(mat2(0.6, 0.8, -0.8, 0.6) * p * 0.071 - vec2(t * 0.05, 0.0)) * 0.35;
    waterColor *= 1.0 + (swell - 0.5) * 0.22 * (1.0 - shallow * 0.6);

    // R5a 远海氛围：仅深水、远离船岸的低频低对比缓慢纹理；farWaveStrength=0 时完全关闭。
    float farDepthMask = smoothstep(16.0, 34.0, noisyDepth);
    float farBoatMask = smoothstep(16.0, 44.0, boatDistance);
    vec2 farP = mat2(0.82, 0.57, -0.57, 0.82) * p;
    float farA = noise2(farP * 0.020 + vec2(t * 0.010, t * 0.004));
    float farB = noise2(farP * 0.047 - vec2(t * 0.007, t * 0.006));
    float farWave = smoothstep(0.42, 0.82, farA * 0.6 + farB * 0.4);
    waterColor *= 1.0 + (farWave - 0.35) * 0.12 * farWaveStrength * farDepthMask * farBoatMask * (1.0 - shallow);

    float foamBreakup = smoothstep(0.18, 0.76, fineNoise);
    float shorePulse = sin(t * 0.9 + p.x * 0.11 + p.y * 0.07) * 0.12;
    float shoreFoam = (1.0 - smoothstep(0.06, 0.58, abs(shore - 0.28 - shorePulse)))
      * smoothstep(-0.18, 0.1, shore) * foamBreakup * shallow;
    float surf = (1.0 - smoothstep(0.06, 0.38, abs(shore - 1.05 - shorePulse * 1.6))) * foamBreakup * 0.55 * shallow;
    // 船壳接水线是局部椭圆近似，只读取位置/朝向/速度，不生成碰撞或修改船。
    vec2 delta = p - boatData.xy;
    vec2 forward = vec2(sin(boatData.z), cos(boatData.z));
    vec2 local = vec2(dot(delta, vec2(forward.y, -forward.x)), dot(delta, forward));
    float hull = length(local / vec2(0.85, 2.2));
    float contact = smoothstep(0.88, 1.03, hull) * (1.0 - smoothstep(1.03, 1.32, hull));
    float speed = clamp(abs(boatData.w) / 4.5, 0.0, 1.0);
    float boatFoam = contact * (0.12 + speed * 0.75) * (0.45 + foamBreakup * 0.55);
    float foam = max(max(shoreFoam, surf), boatFoam);
    waterColor = mix(waterColor, foamColor, min(foam * foamStrength, 0.45));
    // 贴岸的一条清晰白沫线，勾出岛的轮廓；跟随 foamStrength，设 0 即关闭。
    float lip = (1.0 - smoothstep(0.07, 0.24, abs(shore - 0.14 - shorePulse * 0.5))) * (0.3 + 0.7 * foamBreakup);
    waterColor = mix(waterColor, foamColor, min(lip * foamStrength * 2.3, 0.72));
    gl_FragColor = vec4(waterColor, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

export function createWaterShader({ islands, quality }) {
  return {
    name: 'PirateWater2Shader',
    defines: { WATER_LOW_COST: quality.name === 'mobile' ? 1 : 0 },
    uniforms: {
      reflectivity: { value: 0.035 },
      tUnderwater: { value: null }, tUnderwaterDepth: { value: null },
      resolution: { value: new THREE.Vector2(1, 1) }, cameraRange: { value: 500 },
      skyColor: { value: new THREE.Color('#bfe6ee') },
      tNormalMap0: { value: null }, tNormalMap1: { value: null },
      config: { value: new THREE.Vector4() },
      time: { value: 0 }, boatData: { value: new THREE.Vector4(-30, 35, Math.PI, 0) },
      sunDirection: { value: new THREE.Vector3().fromArray(getSunDirection()) },
      waterViewDirection: { value: new THREE.Vector3(0, 1, 0) }, orthographicView: { value: 1 },
      islandData: { value: islands.map(island => new THREE.Vector4(island.x, island.z, island.radius, { port: 1, coral: 2, rock: 3, sand: 4 }[island.type] ?? 0)) },
      portShore: { value: PORT_SHORE.map(([angle, radius]) => new THREE.Vector2(angle, radius)) },
      lagoonColor: { value: new THREE.Color(WATER_PALETTE.lagoon) },
      shallowColor: { value: new THREE.Color(WATER_DEFAULTS.shallowColor) },
      deepColor: { value: new THREE.Color(WATER_DEFAULTS.deepColor) },
      abyssColor: { value: new THREE.Color(WATER_PALETTE.abyss) },
      foamColor: { value: new THREE.Color('#f0f6e9') },
      farWaveStrength: { value: 0 },
      ...Object.fromEntries(Object.keys(PARAMETER_LIMITS).map(key => [key, { value: WATER_DEFAULTS[key] }])),
    },
    vertexShader: VERTEX, fragmentShader: FRAGMENT,
  };
}

export function getWaterParameters(water) {
  const u = water.material.uniforms;
  return Object.fromEntries(Object.keys(WATER_DEFAULTS).map(key => [key,
    key.endsWith('Color') ? `#${u[key].value.getHexString()}` : u[key].value,
  ]));
}

export function setWaterParameters(water, patch) {
  // 先整体校验，避免一个错误参数把已运行的 Shader 改成半更新状态。
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.hasOwn(WATER_DEFAULTS, key)) throw new TypeError(`Unknown water parameter: ${key}`);
    if (key.endsWith('Color')) {
      if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) throw new TypeError(`${key} requires #RRGGBB`);
    } else if (!Number.isFinite(value) || value < 0 || value > PARAMETER_LIMITS[key]) {
      throw new RangeError(`${key} requires 0..${PARAMETER_LIMITS[key]}`);
    }
  }
  for (const [key, value] of Object.entries(patch)) {
    if (key.endsWith('Color')) water.material.uniforms[key].value.set(value);
    else water.material.uniforms[key].value = value;
  }
  return getWaterParameters(water);
}

export function setWaterDetail(water, detail) {
  if (detail !== 'low' && detail !== 'standard') throw new TypeError('Water detail requires low or standard');
  const next = detail === 'low' ? 1 : 0;
  if (water.material.defines.WATER_LOW_COST !== next) {
    water.material.defines.WATER_LOW_COST = next;
    water.material.needsUpdate = true;
  }
  return detail;
}

export function updateWater(water, time, boat) {
  water.material.uniforms.time.value = time;
  water.material.uniforms.boatData.value.set(boat.x, boat.z, boat.heading, boat.speed);
}

export function createWater({ islands, quality }) {
  const loader = new THREE.TextureLoader();
  const loadNormal = url => {
    const texture = loader.load(url);
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    return texture;
  };
  const geometry = new THREE.PlaneGeometry(900, 900, quality.oceanSegments, quality.oceanSegments);
  geometry.rotateX(-Math.PI / 2);
  const shader = createWaterShader({ islands, quality });
  const material = new THREE.ShaderMaterial({ ...shader, fog: true });
  material.uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {}]);
  Object.assign(material.uniforms, shader.uniforms);
  material.uniforms.tNormalMap0.value = loadNormal('/textures/water_normal_0.png');
  material.uniforms.tNormalMap1.value = loadNormal('/textures/water_normal_1.png');
  material.uniforms.config.value.set(0, 0, 0, quality.waterNormalScale);

  const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
  target.depthTexture = new THREE.DepthTexture(1, 1);
  material.uniforms.tUnderwater.value = target.texture;
  material.uniforms.tUnderwaterDepth.value = target.depthTexture;

  const water = new THREE.Mesh(geometry, material);
  water.name = 'ocean-water';
  water.isWater = true;
  const clip = new THREE.Plane(new THREE.Vector3(0, -1, 0), ABOVE_EVERYTHING);
  water.userData.underwater = { target, clip, planes: [clip], size: new THREE.Vector2(), width: quality.underwaterMaxWidth };
  return water;
}

const ABOVE_EVERYTHING = 1e6;
const WATER_CLIP_HEIGHT = 0.02;

export function renderUnderwater(water, renderer, scene, camera) {
  const pass = water.userData.underwater;
  const { target, clip, planes, size, width: maxWidth } = pass;
  // 整体高于水面的网格（树冠、房屋、栈桥面等）在水下通道里直接跳过，省 draw call。
  // 首帧时模型已全部加载，只扫描一次。
  if (!pass.dryMeshes) {
    const box = new THREE.Box3();
    pass.dryMeshes = [];
    scene.traverse(object => {
      if (!object.isMesh) return;
      // 完全高于水面的网格在水下 pass 里只会被裁剪面整片丢弃：
      // 非实例网格按包围盒判断（0.02 即裁剪面高度），实例网格（灌木 / 花带 / 棕榈）由场景显式标记。
      if (object.userData.aboveWater === true) { pass.dryMeshes.push(object); return; }
      if (!object.isInstancedMesh && box.setFromObject(object).min.y > 0.02) pass.dryMeshes.push(object);
    });
  }
  const u = water.material.uniforms;
  renderer.getDrawingBufferSize(size);
  const width = Math.max(1, Math.min(size.x, maxWidth));
  const height = Math.max(1, Math.round(width * size.y / size.x));
  if (target.width !== width || target.height !== height) target.setSize(width, height);
  u.resolution.value.copy(size);
  u.cameraRange.value = camera.far - camera.near;
  camera.getWorldDirection(u.waterViewDirection.value).negate();
  u.orthographicView.value = camera.isOrthographicCamera ? 1 : 0;

  const previousPlanes = renderer.clippingPlanes;
  const previousHeight = clip.constant;
  const previousVisibility = water.visible;
  const previousTarget = renderer.getRenderTarget();
  const previousShadowUpdate = renderer.shadowMap.autoUpdate;
  const hidden = pass.dryMeshes.filter(mesh => mesh.visible);
  try {
    renderer.clippingPlanes = planes;
    clip.constant = WATER_CLIP_HEIGHT;
    water.visible = false;
    renderer.shadowMap.autoUpdate = false;
    for (const mesh of hidden) mesh.visible = false;
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
  } finally {
    for (const mesh of hidden) mesh.visible = true;
    water.visible = previousVisibility;
    renderer.shadowMap.autoUpdate = previousShadowUpdate;
    renderer.clippingPlanes = previousPlanes;
    clip.constant = previousHeight;
    renderer.setRenderTarget(previousTarget);
  }
}
