import test from 'node:test';
import assert from 'node:assert/strict';
import { getQualityProfile } from '../src/game/quality.js';

test('quality profile lowers pixel ratio, shadows and fish count on constrained mobile devices', () => {
  const profile = getQualityProfile({ width: 390, dpr: 3, cores: 4, memory: 4, saveData: true });
  assert.equal(profile.name, 'mobile');
  assert.equal(profile.shadows, false);
  assert.equal(profile.pixelRatio, 1.25);
  assert.equal(profile.waterTextureSize, 192);
  assert.equal(profile.waterNormalScale, 3.8);
  assert.ok(profile.fishPerSchool < 15);
  assert.ok(profile.animatedFishPerSchool < profile.fishPerSchool);
});

test('quality profile keeps a higher visual budget on desktop devices', () => {
  const profile = getQualityProfile({ width: 1440, dpr: 1, cores: 12, memory: 16, saveData: false });
  assert.equal(profile.name, 'high');
  assert.equal(profile.shadows, true);
  assert.equal(profile.fishPerSchool, 15);
  assert.equal(profile.waterTextureSize, 320);
  assert.equal(profile.waterNormalScale, 4.5);
});

test('balanced quality uses a moderate Water2 reflection texture size', () => {
  const profile = getQualityProfile({ width: 900, dpr: 1, cores: 8, memory: 8, saveData: false });
  assert.equal(profile.name, 'balanced');
  assert.equal(profile.waterTextureSize, 256);
  assert.equal(profile.waterNormalScale, 4.2);
});

test('desktop tiers render at 60 fps with a sharp underwater pass', () => {
  const high = getQualityProfile({ width: 1920, dpr: 1, cores: 8, memory: 8 });
  const balanced = getQualityProfile({ width: 1920, dpr: 2, cores: 8, memory: 8 });
  const mobile = getQualityProfile({ width: 390, dpr: 3, cores: 8, memory: 8 });
  assert.deepEqual([high.targetFps, balanced.targetFps, mobile.targetFps], [60, 60, 30]);
  assert.deepEqual([high.underwaterMaxWidth, balanced.underwaterMaxWidth, mobile.underwaterMaxWidth], [1920, 1536, 768]);
});
