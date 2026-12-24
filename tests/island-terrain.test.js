import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import * as terrain from '../src/game/island-terrain.js';
import { createIslandOutline } from '../src/game/scene-art.js';
import { createSceneWorld, ISLANDS } from '../src/game/scene.js';

test('shore bands join the existing beach and land boundaries without moving the navigable shore', () => {
  assert.equal(typeof terrain.createShoreGeometry, 'function');
  const g = terrain.createShoreGeometry(16, 3, 'port');
  const p = g.getAttribute('position');
  const edge = createIslandOutline(16 * .96, 3, 48, 'port');
  for (let i=0;i<48;i++) {
    assert.ok(Math.abs(p.getX(96+i)-edge[i].x)<1e-5);
    assert.ok(Math.abs(p.getZ(96+i)-edge[i].z)<1e-5);
  }
  const ys=Array.from({length:p.count},(_,i)=>p.getY(i));
  assert.ok(Math.min(...ys)<-.4 && Math.max(...ys)>=.139);
  assert.ok(ys.some(y=>y>0 && y<.04), 'wet sand must meet the water');
  for (const name of ['position','normal','color']) assert.ok([...g.getAttribute(name).array].every(Number.isFinite));
  const n=g.getAttribute('normal');
  assert.ok(Array.from({length:n.count},(_,i)=>n.getY(i)).every(y=>y>0), 'bands face upward');
  g.dispose();
});

test('shore transition ends at ring3 and the world seabed heightfield carries the deep skirt', () => {
  const g = terrain.createShoreGeometry(16, 3, 'port');
  const p = g.getAttribute('position');
  const ys = Array.from({ length: p.count }, (_, i) => p.getY(i));
  assert.ok(Math.min(...ys) >= -0.58 - 1e-6, 'shore rings must stop at ring3 (-0.58)');
  assert.ok(!ys.some(y => Math.abs(y + 3.5) < 1e-6), 'the old -3.5 deep skirt ring must be removed');
  g.dispose();

  const scene = new THREE.Scene();
  const { world } = createSceneWorld(scene, { shadows: false, shadowMapSize: 512 });
  const field = world.getObjectByName('seabed-field');
  assert.ok(field?.isMesh, 'world-level seabed heightfield must exist');
  const geometry = field.geometry;
  assert.equal(geometry.getAttribute('position').count, 161 * 121);
  assert.equal(geometry.index.count / 3, 38400, '160 × 120 grid = 38,400 triangles');
  assert.ok(geometry.index.count / 3 <= 40000, 'heightfield stays inside the 40k triangle budget');
  geometry.computeBoundingBox();
  assert.ok(geometry.boundingBox.min.y <= -3.5 + 1e-6, 'heightfield covers the deep seabed');
  assert.ok(geometry.boundingBox.max.y <= -0.6 + 1e-6, 'heightfield stays at or below the shore ring3 edge');
  assert.ok(geometry.getAttribute('color'), 'heightfield carries depth vertex colours');
  assert.equal(field.receiveShadow, true);
});

test('all four islands have named shore and distinct relief with matching obstacle outlines', () => {
  const scene = new THREE.Scene();
  const {world,obstacles}=createSceneWorld(scene,{shadows:false,shadowMapSize:512});
  const heights=[];
  ISLANDS.forEach((island,i)=>{
    const group=world.getObjectByName(island.name+'-island');
    assert.ok(group.getObjectByName('shore-transition'));
    const relief=group.getObjectByName('island-relief');
    assert.ok(relief, island.type+' needs its own relief');
    relief.geometry.computeBoundingBox();
    heights.push(relief.geometry.boundingBox.max.y);
    assert.deepEqual(obstacles[i].outline,createIslandOutline(island.radius*.96,i+3,48,island.type));
    const pos = relief.geometry.getAttribute('position');
    assert.ok(pos.getY(0) > .4, 'the relief peak must rise above its low boundary');
    assert.ok(Array.from({length:pos.count-1},(_,j)=>pos.getY(j+1)).every(y=>y<=.2), 'relief edges meet the existing ground rather than forming a high rim');
    const normal = relief.geometry.getAttribute('normal');
    assert.ok(Array.from({length:normal.count},(_,j)=>normal.getY(j)).every(y=>y>0));
  });
  assert.equal(new Set(heights.map(y=>y.toFixed(2))).size,4);
});

test('island atmosphere preserves standard lighting and is repeatably attached', () => {
  assert.equal(typeof terrain.applyIslandAtmosphere,'function');
  const root=new THREE.Group();
  const material=new THREE.MeshStandardMaterial({color:'#88aa66'});
  const mesh=new THREE.Mesh(new THREE.BoxGeometry(),material); root.add(mesh);
  terrain.applyIslandAtmosphere(root);
  const once=mesh.material;
  terrain.applyIslandAtmosphere(root);
  assert.equal(mesh.material,once,'must not wrap shaders repeatedly');
  assert.equal(mesh.material.isMeshStandardMaterial,true);
  assert.notEqual(mesh.material,material,'do not patch globally shared non-island material');
  assert.equal(material.userData.islandAtmosphere,undefined);
});

test('island green shares the shore ring0 outline and undulates instead of being a flat plane', () => {
  const scene = new THREE.Scene();
  const { world } = createSceneWorld(scene, { shadows: false, shadowMapSize: 512 });
  ISLANDS.forEach((island, index) => {
    const style = island.type === 'port' ? 'port' : island.type;
    const group = world.getObjectByName(`${island.name}-island`);
    const greens = [];
    group.traverse(object => { if (object.isMesh && object.name === 'island-green') greens.push(object); });
    assert.equal(greens.length, 1, `${island.name} should have exactly one layered green mesh`);
    const green = greens[0];
    const position = green.geometry.getAttribute('position');
    const outline = createIslandOutline(island.radius * terrain.ISLAND_TERRAIN.shoreInner, index + 4, 48, style);
    // 7 个径向环，最后一环（fraction 1.0）即 ring0 边界
    const boundaryStart = 1 + 6 * 48;
    for (let i = 0; i < 48; i += 1) {
      assert.ok(Math.abs(position.getX(boundaryStart + i) - outline[i].x) < 1e-5, 'green boundary x must match ring0');
      assert.ok(Math.abs(position.getZ(boundaryStart + i) - outline[i].z) < 1e-5, 'green boundary z must match ring0');
      assert.ok(Math.abs(position.getY(boundaryStart + i) - 0.14) < 1e-6, 'green edge meets ring0 at y=0.14');
    }
    const shore = group.getObjectByName('shore-transition');
    const shorePosition = shore.geometry.getAttribute('position');
    for (let i = 0; i < 48; i += 1) {
      assert.ok(Math.abs(shorePosition.getX(i) - position.getX(boundaryStart + i)) < 1e-5, 'shore ring0 shares the green outline');
      assert.ok(Math.abs(shorePosition.getZ(i) - position.getZ(boundaryStart + i)) < 1e-5);
      assert.ok(Math.abs(shorePosition.getY(i) - 0.14) < 1e-6);
    }
    let minY = Infinity;
    let maxY = -Infinity;
    let maxError = 0;
    for (let i = 0; i < position.count; i += 1) {
      const y = position.getY(i);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      const ground = terrain.groundHeightAt(island.x + position.getX(i), island.z + position.getZ(i), ISLANDS);
      maxError = Math.max(maxError, Math.abs(y - ground));
    }
    assert.ok(maxY - minY > 0.03, `${island.name} green must undulate, y range ${maxY - minY}`);
    assert.ok(maxY <= 0.14 + 1e-6 && minY > 0.02, 'green stays above the waterline and does not rise above ring0');
    assert.ok(maxError < 0.05, `green mesh should follow groundHeightAt, error ${maxError}`);
    assert.ok(Math.abs(terrain.groundHeightAt(island.x, island.z, ISLANDS) - 0.14) < 0.01, 'green centre stays calm at ring0 height');
    const color = green.geometry.getAttribute('color');
    const distinct = new Set();
    for (let i = 0; i < color.count; i += 3) {
      distinct.add([color.getX(i), color.getY(i), color.getZ(i)].map(value => value.toFixed(3)).join(','));
    }
    assert.ok(distinct.size > 6, `green should carry patch colour variation, got ${distinct.size}`);
    assert.ok(position.count <= 400, 'green mesh stays low-poly');
  });
});

test('wet sand and dry sand keep a visible colour difference on the widened beach', () => {
  for (const [type, seed, radius] of [['port', 3, 16], ['coral', 4, 12], ['rock', 5, 14], ['sand', 6, 12]]) {
    const geometry = terrain.createShoreGeometry(radius, seed, type, type);
    const color = geometry.getAttribute('color');
    const mean = ring => {
      const sum = [0, 0, 0];
      for (let i = ring * 48; i < (ring + 1) * 48; i += 1) {
        sum[0] += color.getX(i);
        sum[1] += color.getY(i);
        sum[2] += color.getZ(i);
      }
      return sum.map(value => value / 48);
    };
    const luminance = c => c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
    const edge = mean(0);
    const dry = mean(1);
    const wet = mean(2);
    assert.ok(luminance(dry) - luminance(wet) > 0.08, `${type}: dry sand should be clearly lighter than wet sand`);
    assert.ok(luminance(edge) <= luminance(dry) + 0.02, `${type}: sand near the green should not outshine dry sand`);
    geometry.dispose();
  }
});

test('island relief rims follow the undulating green surface instead of floating', () => {
  const scene = new THREE.Scene();
  const { world } = createSceneWorld(scene, { shadows: false, shadowMapSize: 512 });
  ISLANDS.forEach(island => {
    const group = world.getObjectByName(`${island.name}-island`);
    const relief = group.getObjectByName('island-relief');
    const position = relief.geometry.getAttribute('position');
    let maxError = 0;
    for (let i = 1; i < position.count; i += 1) {
      const ground = terrain.groundHeightAt(island.x + position.getX(i), island.z + position.getZ(i), ISLANDS);
      maxError = Math.max(maxError, Math.abs(position.getY(i) - ground));
      assert.ok(position.getY(i) <= 0.2, 'relief rim stays low');
    }
    assert.ok(maxError < 0.01, `${island.name} relief rim should sit exactly on the green surface, error ${maxError}`);
  });
});
