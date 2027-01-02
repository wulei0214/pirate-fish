import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { BOAT_MODEL_PATH, BOAT_VISUAL_SCALE } from '../src/game/boat-model.js';
import { sampleCareerSeaHeight } from '../src/career-v2/sea-view.js';
import { WORLD } from '../src/career-v2/world.js';
import { addMooring, createHullMotion, shadeWetHull } from '../src/career-v2/hull-motion.js';

const boat = Object.freeze({ x: 0, z: 0, heading: 0, speed: 0 });
const flat = { boat, time: 0, wave: 0, docked: null, heightAt: () => 0 };

test('船首沿 +Z，纵横摇随航向旋转，平面升降不改变吃水', () => {
  const heightAt = (x, z) => .34 + .06 * x + .04 * z;
  const north = createHullMotion()({ ...flat, heightAt });
  const east = createHullMotion()({ ...flat, heightAt, boat: { ...boat, heading: Math.PI / 2 } });
  assert.ok(north.pitch < -.03 && north.roll > .05);
  assert.ok(east.pitch < -.05 && east.roll < -.03);
  const rest = createHullMotion()(flat);
  assert.ok(Math.abs(north.y - rest.y - .34) < 1e-6);
  assert.ok(rest.y < 0 && rest.y > -.08);
});

test('前进加速比同速巡航更抬艏，停车复平；跨正负 π 的小转舵不反打', () => {
  const step = createHullMotion();
  step(flat);
  const fast = { ...boat, speed: 1.7 };
  for (let i = 1; i < 30; i++) step({ ...flat, time: i / 30, boat: { ...boat, speed: 1.7 * i / 30 } });
  const thrust = step({ ...flat, time: 1, boat: fast });
  const cruise = createHullMotion()({ ...flat, time: 1, boat: fast });
  assert.ok(thrust.pitch < cruise.pitch - .01 && cruise.pitch < 0);
  for (let i = 1; i <= 90; i++) step({ ...flat, time: 1 + i / 30 });
  assert.ok(Math.abs(step({ ...flat, time: 4 }).pitch) < .001);
  step({ ...flat, time: 5, boat: { ...boat, heading: Math.PI - .01, speed: 7 } });
  const turn = step({ ...flat, time: 5.05, boat: { ...boat, heading: -Math.PI + .01, speed: 7 } });
  assert.ok(turn.roll > 0 && turn.roll < .09);
});

test('暂停不追帧，救援、回拨与跨区读档不继承旧姿态', () => {
  const step = createHullMotion();
  step(flat);
  const input = { ...flat, boat: { ...boat, heading: .08, speed: 7 }, time: .1 };
  const pose = { ...step(input) };
  assert.ok(pose.pitch < 0 && pose.roll > 0);
  assert.deepEqual(step({ ...input, heightAt: () => .9 }), pose);
  for (const next of [
    { ...flat, boat: { ...boat, x: 50 }, time: .1 },
    { ...flat, time: 0 },
    { ...flat, docked: 'home', boat: WORLD.islands[0].berth, time: .1 },
  ]) {
    step(input);
    assert.deepEqual(step(next), createHullMotion()(next));
  }
});

test('风暴航行：实船甲板边缘不进水，中部龙骨不露底', async () => {
  const data = await readFile(new URL(`../public${BOAT_MODEL_PATH}`, import.meta.url));
  const { scene } = await new GLTFLoader().parseAsync(new Uint8Array(data).buffer, '');
  const deck = scene.getObjectByName('Deck').geometry.attributes.position;
  const rim = [];
  for (let i = 0; i < deck.count; i++) {
    const v = new THREE.Vector3().fromBufferAttribute(deck, i).multiplyScalar(BOAT_VISUAL_SCALE);
    if (!rim.some(p => p.equals(v))) rim.push(v);
  }
  assert.ok(rim.length >= 10);
  const step = createHullMotion(), hull = new THREE.Object3D(), p = new THREE.Vector3();
  const state = { x: 215, z: -355, speed: 0, heading: 0 };
  for (let i = 0; i < 1200; i++) {
    const time = i / 30;
    state.speed = Math.min(7, time * 3.4);
    state.heading += .8 * Math.sin(.65 * time) / 30;
    state.x += Math.sin(state.heading) * state.speed / 30;
    state.z += Math.cos(state.heading) * state.speed / 30;
    const heightAt = (x, z) => sampleCareerSeaHeight(x, z, time, 5, state);
    const { y, pitch, roll } = step({ boat: state, time, wave: 5, heightAt });
    hull.position.set(state.x, y, state.z);
    hull.rotation.set(pitch, state.heading, roll, 'YXZ');
    hull.updateMatrix();
    for (const v of rim) {
      p.copy(v).applyMatrix4(hull.matrix);
      assert.ok(p.y > heightAt(p.x, p.z), `第 ${i} 帧甲板进水`);
    }
    p.set(0, -.2944, 0).applyMatrix4(hull.matrix);
    assert.ok(p.y < heightAt(p.x, p.z) - .12);
  }
});

test('标准材质沿用水面波形和实时 uniform，不给船壳叠加第二层几何', () => {
  const material = new THREE.MeshStandardMaterial();
  const uniforms = { boat: { value: new THREE.Vector2() }, wave: { value: 1 }, time: { value: 0 }, waveGuards: { value: [] } };
  const shader = { ...THREE.ShaderLib.standard, uniforms: {} };
  const waveShader = 'vec3 seaSurface(vec2 p, vec2 b, float t, float w){return vec3(w);} float offshoreWave(vec2 p,float pad){return 1.;}';
  shadeWetHull(material, uniforms, waveShader, 7);
  material.onBeforeCompile(shader);
  for (const [key, ref] of Object.entries(uniforms)) assert.equal(shader.uniforms[key], ref);
  assert.ok(shader.fragmentShader.includes(waveShader));
  assert.notEqual(shader.vertexShader, THREE.ShaderLib.standard.vertexShader);
  assert.notEqual(shader.fragmentShader, THREE.ShaderLib.standard.fragmentShader);
});

test('四个泊位只绘制一批系缆，接到外端木桩和舷缘，离港无绳', () => {
  const scene = new THREE.Scene();
  const update = addMooring(scene, { box: new THREE.BoxGeometry() });
  assert.equal(scene.children.length, 1);
  const lines = scene.children[0];
  assert.ok(lines.isInstancedMesh);
  const mat = new THREE.Matrix4(), end = new THREE.Vector3();
  for (const { id, berth, dockBarrier: d } of WORLD.islands) {
    update({ docked: id, boat: berth });
    assert.ok(lines.visible);
    scene.updateMatrixWorld(true);
    const dock = [], rail = [];
    for (let i = 0; i < lines.count; i++) {
      lines.getMatrixAt(i, mat);
      for (const sign of [-1, 1]) {
        end.set(0, sign * .5, 0).applyMatrix4(mat).applyMatrix4(lines.matrixWorld);
        assert.ok(end.y > .14 && end.y < .83);
        const dx = end.x - berth.x, dz = end.z - berth.z;
        const side = dx * Math.cos(berth.heading) - dz * Math.sin(berth.heading);
        const along = dx * Math.sin(berth.heading) + dz * Math.cos(berth.heading);
        if (Math.abs(along + 5.55) < .1 && Math.abs(Math.abs(side - 3.2) - d.halfWidth * .84) < .08 && end.y > .65) dock.push(side);
        if (Math.abs(along + 1.104) < .05 && Math.abs(side - .87) < .05 && Math.abs(end.y - .388) < .05) rail.push(along);
        if (Math.abs(along + 1.932) < .05 && Math.abs(side - .74) < .05 && Math.abs(end.y - .351) < .05) rail.push(along);
      }
    }
    assert.equal(dock.length, 2);
    assert.equal(rail.length, 2);
    update({ docked: null, boat: berth });
    assert.equal(lines.visible, false);
  }
});
