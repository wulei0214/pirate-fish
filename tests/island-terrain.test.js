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

test('shore transition includes a deeper submerged sand skirt for underwater depth continuity', () => {
  const g = terrain.createShoreGeometry(16, 3, 'port');
  const p = g.getAttribute('position');
  assert.ok(Array.from({ length: p.count }, (_, i) => p.getY(i)).some(y => Math.abs(y + 3.5) < 1e-6));
  g.dispose();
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
