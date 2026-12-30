// OFFSHORE-LOOP-01：只供本次远海原型使用，不改变既有生态/物种配置。
export const OFFSHORE_SCHOOLS = Object.freeze([
  { id: 6, name: '远海银光群', x: 0, z: -140, speciesId: 'silver', prototypeKey: 'silver-streamline', colorSchoolId: 0 },
  { id: 7, name: '远海余烬群', x: 120, z: 60, speciesId: 'orange', prototypeKey: 'colorful-round', colorSchoolId: 5 },
  { id: 8, name: '远海深靛群', x: -130, z: -80, speciesId: 'indigo', prototypeKey: 'colorful-round', colorSchoolId: 3 },
].map(school => Object.freeze({ ...school, bounds: 160, observable: true, herdable: false, eventEligible: false, offshoreOnly: true })));

export const OFFSHORE_GROUNDS = Object.freeze([
  Object.freeze({ id: 'A', name: '外海砂砾台', x: 15, z: -138, description: '平缓砂砾底 · 较稳定，成熟雄蟹40%，空笼20%',
    weights: Object.freeze({ male: 0.4, undersized: 0.25, female: 0.15, empty: 0.2 }) }),
  Object.freeze({ id: 'B', name: '外礁深水坡', x: 135, z: 58, description: '礁缘过渡 · 变数较多，成熟雄蟹30%，空笼30%',
    weights: Object.freeze({ male: 0.3, undersized: 0.2, female: 0.2, empty: 0.3 }) }),
]);

export const OFFSHORE_SETTINGS = Object.freeze({
  potCount: 2, interactionRadius: 8, maxInteractionSpeed: 1, soakSeconds: 45, haulSeconds: 3, deploySeconds: 1.5,
});
// 原型初值经完整两场返航路线标定：名义路线约101燃油单位，留足航行修正余量。
export const OFFSHORE_FUEL = Object.freeze({ initial: 130, rate: 0.1, boostMultiplier: 1.25, lowThreshold: 25, emergencySpeed: 1.5 });
export const OFFSHORE_RESULTS = Object.freeze({ male: '成熟雄蟹', undersized: '未达规格个体', female: '雌蟹', empty: '空笼' });

export function offshoreFishCount(quality) {
  return ({ high: 5, balanced: 4, mobile: 3 })[quality?.name] ?? 3;
}

export function offshorePort(portIsland, dock) {
  // 沿现有码头向海端外移5格、侧移3格，避开栈桥及浅岸；不建立第二套港口定义。
  const dx = Math.sin(dock.angle), dz = Math.cos(dock.angle);
  return { x: portIsland.x + dock.x + dx * 5 - dz * 3,
    z: portIsland.z + dock.z + dz * 5 + dx * 3, heading: dock.angle };
}
