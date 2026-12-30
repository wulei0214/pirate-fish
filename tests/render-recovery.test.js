import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createWaterShader, renderUnderwater } from '../src/game/water.js';

test('水下渲染抛错时，恢复原先的可见性、渲染目标、阴影和裁剪状态', () => {
  const dry = new THREE.Mesh();
  const hidden = new THREE.Mesh();
  hidden.visible = false;
  const clip = new THREE.Plane();
  clip.constant = 1e6;
  const pass = { dryMeshes: [dry, hidden], target: { width: 32, height: 32 }, size: new THREE.Vector2(), width: 32, clip, planes: [clip] };
  const water = { material: createWaterShader({ islands: [], quality: { name: 'high' } }), visible: true, userData: { underwater: pass } };
  const original = {}, planes = [];
  let target = original;
  const renderer = {
    getDrawingBufferSize: size => size.set(32, 32), shadowMap: { autoUpdate: true },
    clippingPlanes: planes, getRenderTarget: () => target, setRenderTarget: next => { target = next; },
    render() { assert.equal(dry.visible, false); throw new Error('render failure'); },
  };
  assert.throws(() => renderUnderwater(water, renderer, {}, new THREE.OrthographicCamera()), /render failure/);
  assert.equal(water.visible, true);
  assert.equal(dry.visible, true);
  assert.equal(hidden.visible, false);
  assert.equal(renderer.shadowMap.autoUpdate, true);
  assert.equal(target, original);
  assert.equal(clip.constant, 1e6);
  assert.equal(renderer.clippingPlanes, planes);
});
