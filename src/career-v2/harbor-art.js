import * as THREE from 'three';

const WOOD = '#ad8055', DARK = '#614334', END_GRAIN = '#d9aa73';
const ROPE = '#e4c591', IRON = '#464a49', BUOY = '#d76239';
const UP = new THREE.Vector3(0, 1, 0);

// 小件一次性烘成顶点色合批，保留每座岛和每个地点原有的独立裁剪。
function batch(shapes) {
  const vertices = [], colors = [];
  const pose = new THREE.Object3D();
  const point = new THREE.Vector3(), color = new THREE.Color();
  function add(geometry, tint, at, scale, rotation) {
    pose.position.fromArray(at);
    pose.scale.fromArray(scale);
    pose.quaternion.copy(rotation);
    pose.updateMatrix();
    color.set(tint);
    const source = geometry.attributes.position;
    const index = geometry.index;
    for (let i = 0; i < (index?.count ?? source.count); i++) {
      point.fromBufferAttribute(source, index ? index.getX(i) : i).applyMatrix4(pose.matrix);
      vertices.push(point.x, point.y, point.z);
      colors.push(color.r, color.g, color.b);
    }
  }
  function piece(shape, tint, at, scale, angle = 0) {
    add(shapes[shape], tint, at, scale, new THREE.Quaternion().setFromAxisAngle(UP, angle));
  }
  function spar(tint, start, end, width, depth = width) {
    const from = new THREE.Vector3().fromArray(start), to = new THREE.Vector3().fromArray(end);
    const direction = to.clone().sub(from);
    add(shapes.box, tint, from.lerp(to, .5).toArray(), [width, direction.length(), depth],
      new THREE.Quaternion().setFromUnitVectors(UP, direction.normalize()));
  }
  function face(tint, ...points) {
    color.set(tint);
    for (const p of points) {
      vertices.push(...p);
      colors.push(color.r, color.g, color.b);
    }
  }
  function bake() {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    return geometry;
  }
  return { piece, spar, face, bake };
}

function wreck(shapes) {
  const { piece, spar, face, bake } = batch(shapes);
  const rim = [[-.78, .79, -2.12], [.77, .64, -2.05], [1.02, .62, -.8], [.63, .31, .69],
    [.25, .19, 1.59], [-.18, .47, 2.16], [-.77, .68, .9], [-1.08, .82, -.54]];
  const keel = rim.map(([x, , z]) => [x * .67, -.22, z * .86]);
  for (let i = 0; i < rim.length; i++) {
    const j = (i + 1) % rim.length;
    const tint = i % 2 ? '#956447' : '#79533c';
    face(tint, keel[i], rim[i], rim[j], keel[i], rim[j], keel[j]);
    if (i !== 3 && i !== 4) spar(END_GRAIN, rim[i], rim[j], .14);
  }
  for (const [z, side, height] of [[-1.52, .76, .56], [-1.02, .8, .4], [-.42, .88, .26], [.21, .64, .20]]) {
    spar(WOOD, [-side, height + .07, z], [side, height, z], .13, .22);
  }
  piece('box', DARK, [-.2, .22, -1.6], [1.08, .15, .9], -.12);
  const mast = [.12, .56, -.69], tip = [.95, 2.55, -1.42];
  spar(DARK, mast, tip, .26);
  spar(END_GRAIN, [.86, 2.34, -1.34], tip, .29);
  spar(WOOD, [-.48, 1.48, -1.64], [.88, 1.76, -1.08], .13);
  face('#b76b50', [-.41, 1.48, -1.59], [.35, 1.63, -1.26], [-.21, .91, -1.44]);
  piece('box', '#a97a50', [1.38, .075, .94], [.36, .15, .92], -.56);
  return bake();
}

function flotsam(shapes) {
  const { piece, spar, bake } = batch(shapes);
  piece('box', DARK, [0, .17, 0], [1.9, .53, 1.35]);
  for (let i = -1; i <= 1; i++) piece('box', i === 0 ? '#70968f' : '#8daf9d', [0, .46, i * .42], [1.81, .12, .407]);
  for (const x of [-.65, .62]) {
    piece('box', ROPE, [x, .53, 0], [.12, .065, 1.40]);
    for (const z of [-.68, .68]) piece('box', ROPE, [x, .24, z], [.12, .59, .048]);
  }
  piece('rock', BUOY, [1.31, .21, .2], [.82, .62, .76]);
  spar(ROPE, [.85, .40, .29], [1.30, .43, .21], .075);
  return bake();
}

function school(shapes) {
  const { piece, bake } = batch(shapes);
  const fish = [[-2.2, -.64, .88], [-.45, -1.60, 1.08], [1.35, -1.95, .82],
    [-1.12, 1.03, .80], [.52, .33, 1.2], [2.03, .97, .88], [.95, 2.04, .66]];
  fish.forEach(([x, z, size], i) => {
    const angle = .54 + .11 * (i - 3);
    const at = (along, y) => [x * 1.12 + Math.sin(angle) * along * size, y, z * 1.12 + Math.cos(angle) * along * size];
    piece('body', '#315e5e', at(0, .066), [.76 * size, .24 * size, 1.72 * size], angle);
    piece('body', i % 3 === 1 ? '#b8dbc5' : '#e9e0be', at(.12, .138), [.49 * size, .13 * size, 1.28 * size], angle);
    piece('fin', '#4e8a81', at(-.79, .064), [1.24 * size, size, 1.08 * size], angle);
  });
  return bake();
}

export function createHarborArt() {
  const shapes = {
    box: new THREE.BoxGeometry(), round: new THREE.CylinderGeometry(.46, .5, 1, 6),
    rock: new THREE.IcosahedronGeometry(.5), body: new THREE.OctahedronGeometry(.5),
    fin: new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([
      0, .016, .18, -.29, 0, -.27, 0, .027, -.18, 0, .016, .18, 0, .027, -.18, .29, 0, -.27,
    ], 3)),
  };
  const paint = new THREE.MeshStandardMaterial({ side: THREE.DoubleSide, vertexColors: true, roughness: .92 });
  const glow = new THREE.MeshBasicMaterial({ vertexColors: true });
  const landmarks = { wreck: wreck(shapes), float: flotsam(shapes), fish: school(shapes) };

  // parent 为岛心局部组；localGround 接收岛心局部坐标。
  function decorateIsland(island, parent, localGround) {
    const { dock, dockBarrier } = island;
    const pier = new THREE.Group();
    pier.name = 'harbor-fittings';
    pier.position.set(dock.x, 0, dock.z);
    pier.rotation.y = dock.angle;
    const length = Math.hypot(dockBarrier.bx - dockBarrier.ax, dockBarrier.bz - dockBarrier.az);
    const side = dockBarrier.halfWidth;
    const { piece, spar, bake } = batch(shapes);
    const accent = { home: '#c87649', coral: '#568f85', rock: '#829598', sand: '#b88b52' }[island.id];
    for (const x of [-.84 * side, .84 * side]) {
      piece('box', DARK, [x, .374, 0], [.17, .21, .96 * length]);
      piece('box', END_GRAIN, [x, .549, 0], [.12, .08, .95 * length]);
      for (const f of [-.40, -.13, .13, .40]) {
        piece('box', WOOD, [x, .38, f * length], [.24, .77, .25]);
        piece('box', END_GRAIN, [x, .77, f * length], [.23, .07, .24]);
      }
    }
    spar(ROPE, [.84 * side, .73, .13 * length], [.84 * side, .64, .26 * length], .06);
    spar(ROPE, [.84 * side, .64, .26 * length], [.84 * side, .73, .40 * length], .06);

    // 渔具和岸石往岛心退开，让出栈桥入口和船位；以岛的地表高度压脚。
    const cos = Math.cos(dock.angle), sin = Math.sin(dock.angle);
    const ground = (x, z) => localGround(dock.x + x * cos + z * sin, dock.z - x * sin + z * cos);
    for (const [x, z, size] of [[-4.0, -9.5, 1.8], [-4.9, -8.1, 1.05], [-5.7, -9.7, 1.12], [4.7, -8.8, 1.55], [5.5, -8.1, .93]]) {
      const base = ground(x, z);
      piece('rock', '#a4987f', [x, base + .15, z], [size, size * .72, size * .88], x);
      piece('rock', '#73946c', [x + .38, base + .23, z - .54], [size * .7, size * .63, size * .67], z);
    }
    const deck = ground(2, -7.2);
    piece('box', WOOD, [2.17, deck + .30, -7.2], [1.38, .64, 1.1], .11);
    piece('box', accent, [2.17, deck + .64, -7.2], [1.39, .12, 1.12], .11);
    piece('round', DARK, [3.24, deck + .37, -7.9], [.82, .8, .82]);
    for (const y of [.20, .61]) piece('round', IRON, [3.24, deck + y, -7.9], [.85, .095, .85]);
    piece('round', ROPE, [1.85, deck + .73, -7.3], [.48, .13, .48]);
    if (island.id === 'home') {
      const lamps = batch(shapes);
      for (const f of [-.34, .24]) {
        const x = .54 * side, z = f * length;
        piece('box', DARK, [x, 1.23, z], [.19, 1.46, .19]);
        spar(DARK, [x, 1.92, z], [x - .42, 1.92, z], .13);
        piece('round', IRON, [x - .34, 1.74, z], [.62, .14, .62]);
        piece('round', DARK, [x - .34, 1.38, z], [.43, .09, .43]);
        lamps.piece('round', '#ffd27b', [x - .34, 1.55, z], [.40, .32, .40]);
      }
      pier.add(new THREE.Mesh(lamps.bake(), glow));
    }
    pier.add(new THREE.Mesh(bake(), paint));
    parent.add(pier);
  }

  // parent 已在地点坐标；礁石、海鸟、水纹和交互仍由调用方负责。
  function decorateSite(site, parent) {
    if (!Object.hasOwn(landmarks, site.kind)) return;
    const mesh = new THREE.Mesh(landmarks[site.kind], paint);
    mesh.name = `harbor-${site.kind}`;
    mesh.rotation.y = Math.sin(site.x * .27 + site.z * .19) * .37;
    parent.add(mesh);
  }

  return { decorateIsland, decorateSite };
}
