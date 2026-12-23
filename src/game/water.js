import * as THREE from 'three';
import { Water as Water2 } from 'three/addons/objects/Water2.js';
import { getIslandShoreRadiusRatio, PORT_SHORE } from './scene-art.js';

export const WATER_PALETTE = Object.freeze({
  lagoon: '#afd8bf', shallow: '#53bdb7', deep: '#216f93', abyss: '#164b72',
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
  uniform mat4 textureMatrix;
  varying vec4 vCoord;
  varying vec3 vToEye;
  varying vec3 vWorld;
  void main() {
    vCoord = textureMatrix * vec4(position, 1.0);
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
  uniform sampler2D tReflectionMap;
  uniform sampler2D tRefractionMap;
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
  varying vec4 vCoord;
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
    float wave = sin(angle * 3.0 + seed * 0.71) * 0.045
      + cos(angle * 5.0 - seed * 0.37) * 0.035
      + sin(angle * 2.0 + seed * 1.13) * 0.02;
    // 与 scene-art.js 的各岛轮廓同步；0/1/2/3 对应自然/港湾/珊瑚/岩岛，4 为沙洲。
    if (isPort > 3.5) return 0.96 * (0.92 + sin(angle * 3.0 + seed * 0.71) * 0.035 + cos(angle * 6.0 - seed * 0.39) * 0.02);
    if (isPort > 2.5) return 0.96 * (0.89 + sin(angle * 2.0 + seed * 0.71) * 0.10 + cos(angle * 3.0 - seed * 0.39) * 0.04);
    if (isPort > 1.5) return 0.96 * (0.86 + sin(angle * 4.0 + seed * 0.71) * 0.055 + cos(angle * 7.0 - seed * 0.39) * 0.025);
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
    return 0.96 * clamp(mix(start.y, end.y, t * t * (3.0 - 2.0 * t)) + wave * 0.45, 0.70, 0.84);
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
    vec3 coord = vCoord.xyz / vCoord.w;
    vec2 uv = clamp(coord.xy + normal.xz * 0.012, vec2(0.002), vec2(0.998));
    vec3 reflected = texture2D(tReflectionMap, vec2(1.0 - uv.x, uv.y)).rgb;
    vec3 refracted = texture2D(tRefractionMap, uv).rgb;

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
    base = mix(base, lagoonColor, (1.0 - smoothstep(0.0, 4.5, noisyDepth)) * 0.7);
    base = mix(base, abyssColor, smoothstep(30.0, 95.0, boatDistance) * (1.0 - shallow) * 0.45);
    base = mix(base, shallowColor, nearBoat * (1.0 - shallow) * 0.3);
    // 深水接近不透明，只在浅水带透出海床，避免均匀浅色底斑铺满外海。
    float transmission = mix(0.02, 0.39, shallow);
    vec3 waterColor = mix(base, refracted * mix(vec3(1.0), base, 0.28), transmission);
    waterColor = mix(waterColor, mix(base, reflected, 0.65), min(fresnel, 0.28));

    vec3 halfway = normalize(sunDirection + toEye);
    float sunDot = max(dot(normal, halfway), 0.0);
    float specular = pow(sunDot, 24.0) * 0.72 + pow(sunDot, 6.0) * 0.28;
    waterColor += vec3(1.0, 0.92, 0.78) * specular * highlightStrength;

    float foamBreakup = smoothstep(0.18, 0.76, fineNoise);
    float shorePulse = sin(t * 0.9 + p.x * 0.11 + p.y * 0.07) * 0.12;
    float shoreFoam = (1.0 - smoothstep(0.06, 0.58, abs(shore - 0.28 - shorePulse)))
      * smoothstep(-0.18, 0.1, shore) * foamBreakup * shallow;
    float surf = (1.0 - smoothstep(0.06, 0.38, abs(shore - 1.05 - shorePulse * 1.6))) * foamBreakup * 0.25 * shallow;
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
      color: { value: null }, reflectivity: { value: 0.035 },
      tReflectionMap: { value: null }, tRefractionMap: { value: null },
      tNormalMap0: { value: null }, tNormalMap1: { value: null },
      textureMatrix: { value: null }, config: { value: new THREE.Vector4() },
      time: { value: 0 }, boatData: { value: new THREE.Vector4(-30, 35, Math.PI, 0) },
      sunDirection: { value: new THREE.Vector3(-50, 70, 30).normalize() },
      waterViewDirection: { value: new THREE.Vector3(0, 1, 0) }, orthographicView: { value: 1 },
      islandData: { value: islands.map(island => new THREE.Vector4(island.x, island.z, island.radius, { port: 1, coral: 2, rock: 3, sand: 4 }[island.type] ?? 0)) },
      portShore: { value: PORT_SHORE.map(([angle, radius]) => new THREE.Vector2(angle, radius)) },
      lagoonColor: { value: new THREE.Color(WATER_PALETTE.lagoon) },
      shallowColor: { value: new THREE.Color(WATER_DEFAULTS.shallowColor) },
      deepColor: { value: new THREE.Color(WATER_DEFAULTS.deepColor) },
      abyssColor: { value: new THREE.Color(WATER_PALETTE.abyss) },
      foamColor: { value: new THREE.Color('#f0f6e9') },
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
  const geometry = new THREE.PlaneGeometry(260, 260, quality.oceanSegments, quality.oceanSegments);
  geometry.rotateX(-Math.PI / 2);
  const shader = createWaterShader({ islands, quality });
  const water = new Water2(geometry, {
    textureWidth: quality.waterTextureSize, textureHeight: quality.waterTextureSize,
    clipBias: 0.003,
    normalMap0: loader.load('/textures/water_normal_0.png'),
    normalMap1: loader.load('/textures/water_normal_1.png'),
    reflectivity: 0.035, scale: quality.waterNormalScale, shader,
  });
  // Water2 不转发自定义 defines，创建后显式应用。
  Object.assign(water.material.defines, shader.defines);
  const renderWater = water.onBeforeRender;
  water.onBeforeRender = function (renderer, scene, camera) {
    camera.getWorldDirection(water.material.uniforms.waterViewDirection.value).negate();
    water.material.uniforms.orthographicView.value = camera.isOrthographicCamera ? 1 : 0;
    renderWater.call(this, renderer, scene, camera);
  };
  water.name = 'ocean-water2';
  return water;
}
