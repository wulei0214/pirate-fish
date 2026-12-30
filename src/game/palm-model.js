import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { applyIslandAtmosphere } from './island-terrain.js';

export const PALM_MODEL_PATH = '/models/environment/palm-tree.glb';

// 把 GLB 的 4 个 mesh 合并成 2 个：树干 1 个、树冠（Fronds + Leaflets + Coconuts）1 个。
// 这样 32 棵棕榈 = 64 draw call（基线 20 棵 × 4 = 80），增加树木数量反而减少 draw call；
// 每棵棕榈仍是独立 group，main.js 的逐棵风动（整体摆 + 树冠摆）保持不变。
function finishGeometry(mesh) {
  const geometry = mesh.geometry.clone();
  let source = geometry;
  if (geometry.index) {
    source = geometry.toNonIndexed();
    geometry.dispose();
  }
  for (const name of ['uv', 'uv1', 'uv2', 'tangent']) if (source.getAttribute(name)) source.deleteAttribute(name);
  if (!source.getAttribute('normal')) source.computeVertexNormals();
  if (!source.getAttribute('color')) {
    const materialColor = mesh.material?.color ?? new THREE.Color('#ffffff');
    const position = source.getAttribute('position');
    const colors = new Float32Array(position.count * 3);
    for (let i = 0; i < position.count; i += 1) {
      colors[i * 3] = materialColor.r;
      colors[i * 3 + 1] = materialColor.g;
      colors[i * 3 + 2] = materialColor.b;
    }
    source.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  }
  return source;
}

function collectPalmParts(scene) {
  const trunkNode = scene.getObjectByName('Trunk');
  const crownNodes = ['Fronds', 'Leaflets', 'Coconuts'].map(name => scene.getObjectByName(name)).filter(Boolean);
  if (!trunkNode || !crownNodes.length) return null;
  const trunkGeometry = finishGeometry(trunkNode);
  const crownParts = crownNodes.map(node => finishGeometry(node));
  const crownGeometry = mergeGeometries(crownParts, false);
  for (const part of crownParts) part.dispose();
  if (!crownGeometry) return null;
  crownGeometry.computeBoundingSphere();
  return { trunkGeometry, crownGeometry };
}

export async function loadPalmVisual(palmGroups) {
  if (!palmGroups.length) return 'glb';
  try {
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
    const { scene } = await new GLTFLoader().loadAsync(PALM_MODEL_PATH);
    const parts = collectPalmParts(scene);
    if (!parts) throw new Error('palm GLB is missing Trunk or crown meshes');
    const trunkMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
    const crownMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0 });
    let sharedMaterials = null;
    for (const palm of palmGroups) {
      for (const child of [...palm.children]) {
        child.traverse(object => {
          if (object.isMesh) object.geometry.dispose();
        });
        palm.remove(child);
      }
      const visual = new THREE.Group();
      visual.name = 'palm-tree-glb';
      const trunk = new THREE.Mesh(parts.trunkGeometry, trunkMaterial);
      trunk.name = 'PalmTrunk';
      trunk.userData.aboveWater = true;
      trunk.castShadow = true;
      trunk.receiveShadow = true;
      const crown = new THREE.Group();
      crown.name = 'Crown';
      crown.position.set(0, 3.48, 0);
      const crownMesh = new THREE.Mesh(parts.crownGeometry, crownMaterial);
      crownMesh.name = 'PalmCrown';
      crownMesh.userData.aboveWater = true;
      crownMesh.castShadow = true;
      crownMesh.receiveShadow = true;
      crown.add(crownMesh);
      visual.add(trunk);
      visual.add(crown);
      palm.add(visual);
      applyIslandAtmosphere(visual);
      if (!sharedMaterials) sharedMaterials = [trunk.material, crownMesh.material];
      // 每棵棕榈共享同一份 atmosphere 材质，避免 32 × 2 份重复材质
      trunk.material = sharedMaterials[0];
      crownMesh.material = sharedMaterials[1];
      palm.userData.crown = crown;
      palm.userData.modelSource = 'glb';
    }
    return 'glb';
  } catch (error) {
    console.warn('GLB palm failed to load, keeping generated fallback', error);
    for (const palm of palmGroups) palm.userData.modelSource = 'fallback';
    return 'fallback';
  }
}
