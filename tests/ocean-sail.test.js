import assert from 'node:assert/strict';
import test from 'node:test';
import { createSailRig } from '../src/career/sail-rig.js';

test('风帆和机帆混合展开船帆，燃油机切换为卷帆', () => {
  const { group, setMode } = createSailRig();
  const deployed = group.getObjectByName('career-sail-deployed');
  const furled = group.getObjectByName('career-sail-furled');
  for (const [mode, isDeployed] of [['engine', false], ['hybrid', true], ['sail', true], ['engine', false]]) {
    setMode(mode);
    assert.equal(deployed.visible, isDeployed);
    assert.equal(furled.visible, !isDeployed);
  }
  group.traverse(object => { object.geometry?.dispose(); object.material?.dispose(); });
});
