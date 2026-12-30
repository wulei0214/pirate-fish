import { HARBOR_ROUTE, PORT_LAYOUT } from './scene-art.js';

export const CLASSIC_ISLANDS = [
  { name: '主港岛', x: -22, z: 17, radius: 16, type: 'port', color: '#79c566', layout: PORT_LAYOUT },
  { name: '珊瑚环礁', x: 18, z: 17, radius: 12, type: 'coral', color: '#7bdc91' },
  { name: '岩脊岛', x: 21, z: -19, radius: 14, type: 'rock', color: '#8ebf91' },
  { name: '棕榈沙洲', x: -56, z: 14, radius: 12, type: 'sand', color: '#8edb83' },
];

export const CLASSIC_FIELD = Object.freeze({
  minX: -75, maxX: 45, minZ: -45, maxZ: 45,
  segmentsX: 160, segmentsZ: 120,
});

export const CLASSIC_WORLD = Object.freeze({
  id: 'classic', islands: CLASSIC_ISLANDS, harborRoute: HARBOR_ROUTE, field: CLASSIC_FIELD,
});

// 保留数组接口，让旧的水深调用通过同一岛屿数组读取当前覆盖矩形。
export function islandsWithField(islands, field) {
  if ((islands.field ?? CLASSIC_FIELD) === field) return islands;
  return Object.defineProperty(islands.slice(), 'field', { value: field });
}

const fieldA = Object.freeze({ ...CLASSIC_FIELD, minX: -130, maxX: 100, minZ: -95, maxZ: 75 });
const positionsA = [[-22, 17], [52, 42], [64, -58], [-96, 30]];
const islandsA = CLASSIC_ISLANDS.map((island, index) => {
  const [x, z] = positionsA[index];
  return Object.freeze({ ...island, x, z, seed: index + 3 });
});

export const MAP_A = Object.freeze({
  id: 'a',
  islands: Object.freeze(islandsWithField(islandsA, fieldA)),
  harborRoute: Object.freeze({
    name: HARBOR_ROUTE.name,
    waypoints: Object.freeze([[-3.6, 20.1], [0.2, 20.1], [2.8, 17.2], [6, 13.2], [10, 10.2]].map(Object.freeze)),
    buoys: Object.freeze([]),
  }),
  // B 场从珊瑚环礁北侧进港，避开码头东端，最后抵达航次的实际港口。
  offshoreReturnWaypoints: Object.freeze([[110, 24], [58, 11], [10, 13], [0.2, 20.1]].map(Object.freeze)),
  herdBay: Object.freeze({ x: -37, z: 29, rx: 8.5, rz: 3.6, rotation: Math.PI / 3 }),
  field: fieldA,
  grounds: Object.freeze([
    { id: 'silver-bay', name: '银湾', x: -48, z: 39, schoolId: 0 },
    { id: 'seagrass-bed', name: '海草床', x: -82, z: 58, schoolId: 1 },
    { id: 'coral-slope', name: '珊瑚外坡', x: 75, z: 62, schoolId: 2 },
    { id: 'rock-lee-bay', name: '岩脊背风湾', x: 33, z: -68, schoolId: 3 },
    { id: 'sandbar-shallows', name: '沙洲外浅滩', x: -115, z: 4, schoolId: 4 },
    { id: 'wreck-reef', name: '沉船礁', x: 32, z: 16, schoolId: 5 },
  ].map(Object.freeze)),
});
