export function getQualityProfile({ width = globalThis.innerWidth ?? 1280, dpr = globalThis.devicePixelRatio ?? 1, cores = globalThis.navigator?.hardwareConcurrency ?? 8, memory = globalThis.navigator?.deviceMemory ?? 8, saveData = globalThis.navigator?.connection?.saveData ?? false } = {}) {
  const constrained = saveData || cores <= 4 || memory <= 4;
  const mobile = width <= 700;
  if (constrained || mobile) {
    return {
      name: 'mobile',
      pixelRatio: Math.min(dpr, 1.25),
      antialias: false,
      shadows: false,
      shadowMapSize: 512,
      oceanSegments: 32,
      waterTextureSize: 192,
      underwaterMaxWidth: 768,
      targetFps: 30,
      waterNormalScale: 3.8,
      fishPerSchool: 8,
      animatedFishPerSchool: 3,
      splashCapacity: 32,
      maxLights: 2,
    };
  }
  if (width <= 1100 || dpr > 1.5) {
    return {
      name: 'balanced',
      pixelRatio: Math.min(dpr, 1.5),
      antialias: true,
      shadows: true,
      shadowMapSize: 1024,
      oceanSegments: 48,
      waterTextureSize: 256,
      underwaterMaxWidth: 1536,
      targetFps: 60,
      waterNormalScale: 4.2,
      fishPerSchool: 10,
      animatedFishPerSchool: 5,
      splashCapacity: 64,
      maxLights: 3,
    };
  }
  return {
    name: 'high',
    pixelRatio: Math.min(dpr, 1.75),
    antialias: true,
    shadows: true,
    shadowMapSize: 1536,
    oceanSegments: 64,
      waterTextureSize: 320,
      underwaterMaxWidth: 1920,
      targetFps: 60,
      waterNormalScale: 4.5,
    fishPerSchool: 15,
    animatedFishPerSchool: 6,
    splashCapacity: 96,
    maxLights: 3,
  };
}
