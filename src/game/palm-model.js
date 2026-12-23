import * as THREE from 'three';
import { applyIslandAtmosphere } from './island-terrain.js';

export const PALM_MODEL_PATH = '/models/environment/palm-tree.glb';

export async function loadPalmVisual(palmGroups) {
  if (!palmGroups.length) return 'glb';
  try {
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
    const { scene } = await new GLTFLoader().loadAsync(PALM_MODEL_PATH);
    for (const palm of palmGroups) {
      for (const child of [...palm.children]) {
        child.traverse(object => {
          if (object.isMesh) object.geometry.dispose();
        });
        palm.remove(child);
      }
      const visual = scene.clone(true);
      visual.name = 'palm-tree-glb';
      visual.traverse(object => {
        if (object.isMesh) {
          object.castShadow = true;
          object.receiveShadow = true;
        }
      });
      palm.add(visual);
      applyIslandAtmosphere(visual);
      palm.userData.crown = visual.getObjectByName('Crown');
      palm.userData.modelSource = 'glb';
    }
    return 'glb';
  } catch (error) {
    console.warn('GLB palm failed to load, keeping generated fallback', error);
    for (const palm of palmGroups) palm.userData.modelSource = 'fallback';
    return 'fallback';
  }
}
