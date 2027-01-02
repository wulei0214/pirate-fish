import * as THREE from 'three';
import { createIslandOutline, ISLAND_SHORE } from '../game/scene-art.js';

const TAU = Math.PI * 2, SEGMENTS = 48;
const { sin, cos, hypot, exp } = Math;
const { smoothstep, lerp } = THREE.MathUtils;

// 03 四岛；01/07 房舍。局部坐标以岛心为原点，-Z 面是临镜头的门廊。
const HOMES = {
  port: [
    // x, z, 比例, 朝向, 墙, 瓦, 台地标高
    [-5.5, 1.7, 1.46, .25, '#f6dbab', '#b25237', 2.82], [3.3, 4.3, 1.12, -.14, '#efc38d', '#367d78', 2.27],
    [9, -5, 1, .42, '#f4d8ac', '#d9783e', 1], [-1.1, -6, .91, -.32, '#f6cca0', '#ae503a', 1.18],
    [-11.4, 7.4, .92, .15, '#f6e0b5', '#d78548', 3.95],
  ],
  sand: [[3.4, -2.5, 1.03, .28, '#f4ce93', '#b57b42', .64]],
};

// 成簇布在屋侧和较平的台地，避开交互泊位；环礁树带在潟湖两侧而非岛心。
const GROVES = {
  port: [[-13,-4,1.4],[-10,-7,1.09],[-16,-7,.9],[-16,1,1.16],[-7,-10,.89],
    [10,8,1.24],[14,6,.96],[6,11,1.14],[2,13,.87],[-5,12,1.13]],
  coral: [[-12,-6,1.16],[-8,-10,1],[-4,-13,.78],[-14,1,.85],[8,11,1.07],[12,7,.84],[14,3,1.12],[7,-12,.89]],
  rock: [[-12,-5,1.08],[-9,-8,.86],[-15,-2,.94],[-7,-12,.74],[12,7,.97],[16,4,.81],[10,11,.74]],
  sand: [[-10,-3,1.27],[-6,-5,.97],[-13,-6,.8],[-3,-2,.85],[9,4,1.1],[13,2,.87]],
};

// 海平面穿过与海图同源的沙滩线；岸内横跨整岛的缓坡、脊线和潟湖都在同一连续曲面上。
function terrainFor(island, houses) {
  const { radius, seed, type, dock } = island;
  const outline = createIslandOutline(radius * ISLAND_SHORE.shoreBeach, seed, SEGMENTS, type);
  const rings = [.08, .16, .24, .31, .38, .445, .51, .57, .63, .69, .75, .81, .865, .91, .955, 1, 1.09];
  const positions = [], colors = [], indices = [];
  const sand = new THREE.Color(type === 'coral' ? '#f7e8c1' : '#f2d297');
  const wet = new THREE.Color(type === 'rock' ? '#887f6c' : '#b18a5b');
  const grass = new THREE.Color({port: '#82ae56', coral: '#68af76', rock: '#829865', sand: '#adc473'}[type]);
  const stone = new THREE.Color('#716d69'), tint = new THREE.Color();
  function vertex(x, z, r) {
    const n = .52 * sin(.39 * x + .24 * z + seed) + .32 * cos(.53 * z - .3 * x) + .16 * sin(.87 * x - .7 * z);
    const hump = (cx, cz, w, d) => exp(-(((x - cx) / w) ** 2 + ((z - cz) / d) ** 2));
    const inland = smoothstep(1 - r, .04, .32);
    const landing = smoothstep(hypot(x - dock.x, z), 5, 11);
    let y = .36 * smoothstep(1 - r, 0, .19), green, rock = 0;
    if (type === 'port') {
      y += inland * (6.1 * hump(-5, 10, 10, 7) + 3.5 * hump(9, 9, 7, 8) + 2.2 * hump(-12, -4, 7, 8) + .54 + .46 * n);
      green = smoothstep(1 - r + .085 * n, .155, .28);
      // 从栈桥通往村落的土径，沿低地绕开两侧屋基。
      const path = Math.abs(z + 1.2 + 1.65 * sin(.31 * x));
      green *= 1 - .75 * (1 - smoothstep(path, .45, 2)) * smoothstep(x, -9, -4);
    } else if (type === 'coral') {
      const pool = r + .065 * sin(.29 * z) - .05 * sin(.48 * x) - .08 * x / radius;
      y += inland * (1.15 + .72 * n) * smoothstep(pool, .4, .59);
      y = lerp(-1.1, y, smoothstep(pool, .26, .435));
      green = smoothstep(pool, .46, .60) * smoothstep(1 - r + .07 * n, .16, .27);
    } else if (type === 'rock') {
      const ridge = x + .32 * z - 2 - 1.2 * sin(.46 * z);
      const shelf = Math.abs(ridge) + .31 * Math.abs(z - 2) - 1.1 * n;
      y += inland * (.82 + .52 * n + 2.6 * (1 - smoothstep(shelf, 10, 13))
        + 3.2 * (1 - smoothstep(shelf, 6, 8)) + (5.2 + 1.3 * cos(z * .52)) * (1 - smoothstep(shelf, 2.7, 5)));
      green = smoothstep(1 - r + .08 * n, .13, .22);
      rock = smoothstep(y, 1.45, 3.2) * (.96 - .31 * smoothstep(y, 10, 12));
    } else {
      const dune = hump(-7, -3, 11, 4) + .7 * hump(8, 3, 8, 3);
      y += inland * (.13 + dune * (.94 + .25 * n));
      green = smoothstep(dune + .14 * n, .29, .68) * inland;
    }
    y = lerp(.32 * smoothstep(1 - r, 0, .16), y, landing);
    // 栈桥货箱和木桶共用一块水平地面，避免后排货物被斜坡吞没。
    const yard = hypot(x - dock.x + 7.6 * sin(dock.angle), z + 2.6 * sin(dock.angle));
    y = lerp(.42, y, smoothstep(yard, 2.5, 4.5));
    for (const [hx, hz, size, , , , height] of houses) {
      const blend = smoothstep(hypot(x - hx, z - hz) / size, 2.9, 4.8);
      y = lerp(height, y, blend);
      green *= .45 + .55 * blend;
    }
    if (r > 1) y = -ISLAND_SHORE.shoreWaterDepth;
    tint.copy(sand).lerp(grass, Math.min(1, green) * landing).lerp(stone, rock)
      .lerp(wet, 1 - smoothstep(y, .015, .15)).multiplyScalar(1 + .14 * n);
    positions.push(x, y, z);
    colors.push(tint.r, tint.g, tint.b);
  }
  vertex(0, 0, 0);
  for (const [ring, r] of rings.entries()) {
    for (const [i, p] of outline.entries()) {
      vertex(p.x * r, p.z * r, r);
      const a = 1 + ring * SEGMENTS + i, b = 1 + ring * SEGMENTS + (i + 1) % SEGMENTS;
      if (!ring) indices.push(0, b, a);
      else indices.push(a - SEGMENTS, b - SEGMENTS, a, b - SEGMENTS, b, a);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();

  // 将地物投到相邻岸线向量的局部基底，在与索引一致的三角面内插值。
  // 位于扇区边界的树石也能连续取高，不受射线擦过共边时的舍入误差影响。
  function ground(x, z) {
    const i = Math.floor(((Math.atan2(z, x) + TAU) % TAU) * SEGMENTS / TAU) % SEGMENTS;
    const j = (i + 1) % SEGMENTS, p = outline[i], q = outline[j];
    const det = p.x*q.z - q.x*p.z;
    const u = (x*q.z - z*q.x) / det, v = (z*p.x - x*p.z) / det;
    const k = rings.findIndex(r => r >= u + v);
    if (k < 0) throw new RangeError(`装饰落在地表外：${island.id} ${x},${z}`);
    const height = (ring, column) => positions[4 + 3 * (ring * SEGMENTS + column)];
    const outer = rings[k], inner = rings[k-1] ?? 0, t = (u + v - inner) / (outer - inner);
    const c = height(k,j), d = height(k,i);
    if (!k) return (1-t)*positions[1] + (u*d + v*c)/outer;
    const a = height(k-1,i), b = height(k-1,j);
    return u <= outer*t ? lerp(b,c,t) + (d-c)*u/outer : lerp(a,d,t) + (b-a)*v/inner;
  }
  return { geometry, ground, outline };
}

// 静态小件按岛合并，玻璃单独合并，昼夜只改一份发光材质。
function batch() {
  const positions = [], colors = [], tint = new THREE.Color();
  function face(color, a, b, c, d) {
    tint.set(color);
    positions.push(...a, ...b, ...c);
    if (d) positions.push(...a, ...c, ...d);
    for (let i = 0; i < (d ? 6 : 3); i++) colors.push(tint.r, tint.g, tint.b);
  }
  function bake(parent, name, material) {
    if (!positions.length) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    parent.add(mesh);
  }
  return { face, bake };
}

function local(x, y, z, scale, angle) {
  const dx = scale * cos(angle), dz = scale * sin(angle);
  return (u, h, v) => [x + u * dx + v * dz, y + h * scale, z + v * dx - u * dz];
}

function box(face, at, tint, x, y, z, w, h, d) {
  const corners = dy => [[-1,-1],[1,-1],[1,1],[-1,1]].map(([i,j]) => at(x + i*w/2, y + dy*h/2, z + j*d/2));
  const base = corners(-1), top = corners(1);
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    face(tint, base[i], top[i], top[j], base[j]);
  }
  face(tint, ...base);
  face(tint, ...top.reverse());
}

function cottage([x, z, scale, angle, wall, roof], ground, face, pane, detail) {
  const at = local(x, ground(x, z), z, scale, angle);
  const beam = '#754632', trim = '#ffe7b6';
  const block = (...args) => box(face, at, ...args);
  block('#8d7966', 0, -.2, 0, 3.8, 1.08, 2.96);
  block(wall, 0, 1.42, 0, 3.56, 2.22, 2.7);
  const rows = detail === 'near' ? 4 : 1;
  const tile = new THREE.Color(roof);
  for (const side of [-1, 1]) {
    const v = side * 1.35;
    face(wall, at(-1.78, 2.53, v), at(0, 3.75, v), at(1.78, 2.53, v));
    // 两坡错压瓦排、厚檐和挑出的脊瓦，避免四棱尖帽。
    const slope = (r, v, lift = 0) => at(side * r * 2.08, 3.75 - 1.43 * r + lift, v);
    for (let j = 0; j < rows; j++) {
      const a = j / rows, b = (j + 1) / rows;
      const shade = tile.clone().multiplyScalar(j % 2 ? .9 : 1.07);
      face(shade, slope(a, -1.68), slope(a, 1.68), slope(b, 1.68, .04), slope(b, -1.68, .04));
      face(beam, slope(b, -1.68, .04), slope(b, 1.68, .04), slope(b, 1.68, -.02), slope(b, -1.68, -.02));
    }
    for (const end of [-1.68, 1.68]) {
      face(beam, slope(0, end), slope(1, end, .04), slope(1, end, -.16), slope(0, end, -.16));
    }
    face(beam, slope(1, -1.68), slope(1, 1.68), slope(1, 1.68, -.16), slope(1, -1.68, -.16));
    const u = side * 1.03;
    face(beam, at(u-.42,.82,-1.36), at(u+.42,.82,-1.36), at(u+.42,1.79,-1.36), at(u-.42,1.79,-1.36));
    pane('#ffffff', at(u-.32,.94,-1.38), at(u+.32,.94,-1.38), at(u+.32,1.69,-1.38), at(u-.32,1.69,-1.38));
    const edge = side * 1.79;
    face(beam, at(edge,.82,-.55), at(edge,.82,.55), at(edge,1.8,.55), at(edge,1.8,-.55));
    pane('#ffffff', at(edge*1.01,.94,-.43), at(edge*1.01,.94,.43), at(edge*1.01,1.69,.43), at(edge*1.01,1.69,-.43));
    if (detail === 'near') {
      block(trim, u, .86, -1.42, .99, .12, .17);
      block(beam, u, 1.29, -1.4, .075, .78, .06);
      block(beam, 1.73*side, 1.32, -1.34, .16, 2.04, .15);
    }
  }
  block(beam, 0, 1.1, -1.37, .95, 1.67, .10);
  if (detail === 'far') return;
  block(roof, 0, 3.76, 0, .28, .19, 3.54);
  block('#af7551', 0, 1.05, -1.44, .7, 1.48, .08);
  block('#ac8d6c', 0, .04, -1.68, 1.43, .45, .57);
  block('#a97757', 1, 3.27, .68, .45, 1.54, .51);
  block('#704735', 1, 4.02, .68, .59, .19, .63);
}

function palmsFor(near, palm, grove, ground) {
  const poses = grove.map(([x,z,size], i) => {
    const pose = new THREE.Object3D();
    pose.position.set(x, ground(x,z) - .055, z);
    pose.rotation.set(.08 * sin(i), i * 2.4, .1 * cos(i), 'YXZ');
    pose.scale.setScalar(size);
    pose.updateMatrix();
    return pose.matrix;
  });
  palm.traverse(part => {
    if (!part.isMesh) return;
    const trees = new THREE.InstancedMesh(part.geometry, part.material, poses.length);
    const matrix = new THREE.Matrix4();
    poses.forEach((pose, i) => trees.setMatrixAt(i, matrix.multiplyMatrices(pose, part.matrixWorld)));
    near.add(trees);
  });
}

// 中远景保留同一簇树干、叶尖和间隙，不把树冠缩成圆点或圆锥。
function palmSilhouette(face, at, count) {
  for (let i = 0; i < 3; i++) {
    const a = TAU * i / 3, b = TAU * (i+1) / 3;
    const trunk = (angle, t) => at(.23*t + (.22-.09*t)*cos(angle), 3.45*t, (.22-.09*t)*sin(angle));
    face('#8a6345', trunk(a,0), trunk(a,1), trunk(b,1), trunk(b,0));
  }
  for (let i = 0; i < count; i++) {
    const a = i * TAU / count, h = 3.52 + .13 * sin(4*a), reach = 2.53 + .28*cos(3*a);
    const leaf = (r, w, y) => at(.23 + r*cos(a) - w*sin(a), y, r*sin(a) + w*cos(a));
    face(i%2 ? '#477b49' : '#639745', leaf(0,0,3.4), leaf(1.33,.52,h), leaf(reach,0,h-.97), leaf(1.33,-.52,h));
  }
}

// 成片斜断面和压进沙坡的湿石脚；不同高度错开，不把岸石排成一圈围墙。
function ledge(face, at, h, color) {
  const rim = [[-1,.16],[-.55,-.69],[.42,-.78],[1,-.14],[.72,.55],[-.34,.64]];
  const foot = rim.map(([x,z]) => at(x, -.56*h, z));
  const cap = rim.map(([x,z]) => at(.71*x + .13, (.79+.15*x-.12*z)*h, .8*z));
  const stone = new THREE.Color(color);
  for (let i = 0; i < rim.length; i++) {
    const j = (i+1)%rim.length;
    face(stone.clone().multiplyScalar(.53+.11*(i%3)), foot[i], cap[i], cap[j], foot[j]);
    if (i > 0 && j) face(stone, cap[0], cap[j], cap[i]);
  }
}

function scrub(face, at, count) {
  for (let i = 0; i < count; i++) {
    const a = i * 2.4, h = .84 + .38*sin(a*3), r = .92 + .27*cos(a*2);
    const tip = at(r*cos(a), h, r*sin(a)), stem = at(0,-.14,0);
    const edge = s => at(.52*r*cos(a) - s*sin(a), h*.8, .52*r*sin(a) + s*cos(a));
    face(i%2 ? '#5f923e' : '#388055', stem, edge(-.32), tip, edge(.32));
  }
}

function landscape(island, { outline, ground }, face, detail, palm) {
  const { type, dock, seed } = island;
  const near = detail === 'near', far = detail === 'far';
  const stone = { port: '#ac9a79', coral: '#d99c7b', rock: '#837f7a', sand: '#c7a274' }[type];
  const grove = GROVES[type];
  for (const [i, [x,z,size]] of grove.entries()) {
    if (!near || !palm) palmSilhouette(face, local(x, ground(x,z)-.055, z, size, i*2.4), far ? 6 : 9);
    if (!far) {
      for (let j = 0; j < (near ? 3 : 1); j++) {
        const u = x + cos(i+j*2)*1.25, v = z + sin(i+j*2)*1.25;
        const y = ground(u,v);
        if (y > .12) scrub(face, local(u,y,v, size*(.95-.2*j), i+j), near ? 8 : 5);
      }
    }
  }
  for (const [i, p] of outline.entries()) {
    const cluster = .65*sin(i*TAU*5/SEGMENTS + seed) + .35*cos(i*TAU*3/SEGMENTS);
    if (cluster < (type === 'rock' ? -.21 : type === 'sand' ? .61 : .25) || hypot(p.x-dock.x,p.z) < 8) continue;
    const scale = (type === 'rock' ? 2.55 : 1.53) * (.78 + .38*cluster);
    for (let j = 0; j < (near ? 3 : 1); j++) {
      const r = .938 + .045*sin(2*i+seed) + .026*j;
      const next = outline[(i+1)%SEGMENTS];
      const x = lerp(p.x,next.x,.26*j)*r, z = lerp(p.z,next.z,.26*j)*r;
      const y = ground(x,z);
      ledge(face, local(x,y,z,scale*(1-.35*j),i+j), .61+.55*cluster, stone);
    }
    if (near) {
      const x = p.x*.78, z = p.z*.78;
      scrub(face, local(x,ground(x,z),z,.89+.31*cluster,i), 8);
    }
  }
  if (type === 'rock') {
    for (const [x,z,size,h] of [[-3,-5,3.6,1.4],[3,-9,3.1,1.2],[1,3,3.4,1.3],[-5,9,3,1.1],[6,1,3.6,1.44],[9,-3,2.4,1.33]]) {
      ledge(face, local(x,ground(x,z)-.65,z,size,.24), h, '#8f8d84');
    }
  }
}

export function makeIsland(island, scene, art, palm, harborArt, makeDock) {
  const houses = HOMES[island.type] ?? [];
  const terrain = terrainFor(island, houses);
  const { geometry, ground } = terrain;
  const near = new THREE.Group(), mid = new THREE.Group(), far = new THREE.Group();
  const windows = houses.length ? [new THREE.MeshStandardMaterial({ color: '#39716f', emissive: '#ffac53', side: THREE.DoubleSide })] : [];
  for (const [detail, root] of Object.entries({ near, mid, far })) {
    root.position.set(island.x, 0, island.z);
    scene.add(root);
    const land = new THREE.Mesh(geometry, art.terrain);
    land.name = 'island-terrain';
    root.add(land);
    const props = batch(), glass = batch();
    landscape(island, terrain, props.face, detail, palm);
    for (const h of houses) cottage(h, ground, props.face, glass.face, detail);
    if (root !== near) {
      const { dock, dockBarrier: d } = island;
      const at = local(dock.x, 0, dock.z, 1, dock.angle);
      box(props.face, at, '#b37f4d', 0, .47, 0, 2*d.halfWidth, .15, hypot(d.bx-d.ax, d.bz-d.az));
    }
    props.bake(root, 'island-scenery', art.terrain);
    glass.bake(root, 'cottage-windows', windows[0]);
  }
  if (palm) palmsFor(near, palm, GROVES[island.type], ground);
  makeDock(island, near, art);
  harborArt.decorateIsland(island, near, ground);
  near.traverse(object => {
    if (!object.isMesh) return;
    object.receiveShadow = true;
    object.castShadow = object.geometry !== geometry || island.type === 'rock' || island.type === 'port';
  });
  return { island, near, mid, far, windows };
}
