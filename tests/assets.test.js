import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../public/', import.meta.url);

function readGlbJson(relativePath) {
  const buffer = fs.readFileSync(new URL(relativePath, root));
  assert.equal(buffer.toString('ascii', 0, 4), 'glTF');
  assert.equal(buffer.readUInt32LE(4), 2);
  const jsonLength = buffer.readUInt32LE(12);
  assert.equal(buffer.toString('ascii', 16, 20), 'JSON');
  return JSON.parse(buffer.toString('utf8', 20, 20 + jsonLength));
}

test('boat is a real binary glTF with hull, cabin, glazing and motor meshes', () => {
  const gltf = readGlbJson('models/boat/motorboat.glb');
  const nodeNames = gltf.nodes.map(node => node.name);
  for (const required of [
    'Hull', 'HullAccent', 'Deck', 'DeckPlanks', 'Gunwale', 'BowRail', 'Benches',
    'Cabin', 'Roof', 'RoofSkylight', 'Windows', 'Motor', 'Propeller',
  ]) {
    assert.ok(nodeNames.includes(required), `missing boat node: ${required}`);
  }
  assert.ok(gltf.meshes.length >= 13);
  assert.ok(gltf.bufferViews.every(view => view.byteOffset + view.byteLength <= gltf.buffers[0].byteLength));
});

test('two fish prototype GLBs contain 3D vertex-coloured geometry and no swim animation clips', () => {
  for (const name of ['prototype-silver-streamline', 'prototype-colorful-round']) {
    const gltf = readGlbJson(`models/fish/${name}.glb`);
    const primitive = gltf.meshes[0]?.primitives?.[0];
    assert.ok(primitive, `${name} has a mesh`);
    assert.ok(primitive.attributes.POSITION !== undefined);
    assert.ok(primitive.attributes.NORMAL !== undefined);
    assert.ok(primitive.attributes.COLOR_0 !== undefined);
    assert.ok(gltf.accessors[primitive.attributes.POSITION].count > 100, `${name} has real geometry`);
    assert.equal(gltf.animations?.length ?? 0, 0, `${name} relies on the vertex sway shader, not clips`);
  }
});

test('six original fish GLBs remain in the repo as the prototype fallback', () => {
  const species = ['reef-blue', 'sun-yellow', 'coral-pink', 'deep-indigo', 'mint-stripe', 'ember-orange'];
  for (const name of species) {
    const gltf = readGlbJson(`models/fish/${name}.glb`);
    const body = gltf.meshes.find(mesh => mesh.name.endsWith('Body'));
    assert.ok(body, `${name} has a body mesh`);
    assert.ok(gltf.meshes.length >= 2, `${name} has body and tail meshes`);
  }
});

test('palm tree GLB has a reusable trunk, articulated crown and detailed fronds', () => {
  const gltf = readGlbJson('models/environment/palm-tree.glb');
  const nodeNames = gltf.nodes.map(node => node.name);
  for (const required of ['PalmTreeRoot', 'Trunk', 'Crown', 'Fronds', 'Coconuts']) {
    assert.ok(nodeNames.includes(required), `missing palm node: ${required}`);
  }
  assert.ok(gltf.meshes.length >= 4);
  const vertexCount = gltf.meshes.flatMap(mesh => mesh.primitives)
    .reduce((total, primitive) => total + gltf.accessors[primitive.attributes.POSITION].count, 0);
  assert.ok(vertexCount > 1200, `palm crown should carry detailed fronds, got ${vertexCount} vertices`);
});

test('water normal maps are present for Water2', () => {
  for (const name of ['water_normal_0.png', 'water_normal_1.png']) {
    const buffer = fs.readFileSync(new URL(`textures/${name}`, root));
    assert.ok(buffer.length > 50000, `${name} is a real texture`);
    assert.equal(buffer.toString('ascii', 1, 4), 'PNG');
  }
});
