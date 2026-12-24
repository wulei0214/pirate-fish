import test from 'node:test';
import assert from 'node:assert/strict';
import { ISLAND_SHORE, createIslandOutline, getIslandCollisionRadius, HARBOR_ROUTE, ISLAND_LAYOUTS, PORT_LAYOUT, PORT_SHORE_RADIUS } from '../src/game/scene-art.js';
import { ISLANDS } from '../src/game/scene.js';
import { BOAT_COLLISION_MARGIN, START_POSITION } from '../src/game/boat.js';
import { shoreDistanceAt } from '../src/game/seabed-field.js';
import { groundHeightAt } from '../src/game/island-terrain.js';

test('island outline is deterministic and softly irregular', () => {
  const first = createIslandOutline(10, 7, 48);
  const second = createIslandOutline(10, 7, 48);

  assert.equal(first.length, 48);
  assert.deepEqual(first, second);
  assert.ok(first.some(point => Math.abs(Math.hypot(point.x, point.z) - 10) > 0.2));
  assert.ok(first.every(point => Math.hypot(point.x, point.z) >= 8.2 && Math.hypot(point.x, point.z) <= 11.8));
});

test('supporting islands have visibly distinct normalized shore silhouettes', () => {
  const profiles = ['coral', 'rock', 'sand'].map((type, i) => createIslandOutline(12, i + 3, 48, type));
  const normalized = profiles.map(points => points.map(p => Number((Math.hypot(p.x, p.z) / 12).toFixed(4))));
  assert.equal(new Set(normalized.map(values => values.join(','))).size, 3);
  assert.ok(Math.max(...normalized[1]) - Math.min(...normalized[1]) > Math.max(...normalized[2]) - Math.min(...normalized[2]), 'rock ridge should have a more broken outline than the sandbar');
});

test('island collision follows the visible sandy shoreline', () => {
  assert.equal(getIslandCollisionRadius(10), 8.4);
});

test('port island uses a naturally varied shoreline with a sheltered bay and named layout anchors', () => {
  const outline = createIslandOutline(16, 3, 96, 'port');
  const radii = outline.map(point => Math.hypot(point.x, point.z));
  assert.ok(Math.max(...radii) - Math.min(...radii) > 1.5, 'port shoreline should have visible natural variation within the outer collision envelope');
  assert.ok(radii[0] < Math.max(...radii) - 1.5, 'east-facing shoreline should recess into a sheltered bay');
  const layout = ISLANDS.find(island => island.type === 'port')?.layout;
  assert.ok(layout, 'the port island should have explicit layout anchors');
  assert.equal(layout.houses.length, 2);
  assert.equal(layout.palmGroves.length, 2);
  assert.ok(layout.beachPath.length >= 2, 'the beach path should be explicitly anchored');
});

test('port beach edge aligns with the shared shoreline radius and path stays outside the green interior', () => {
  const outline = createIslandOutline(16, 3, 96, 'port');
  const edgeMin = Math.min(...outline.map(point => Math.hypot(point.x, point.z))) * 0.96;
  const edgeMax = Math.max(...outline.map(point => Math.hypot(point.x, point.z))) * 0.96;
  assert.ok(edgeMax <= 16 * PORT_SHORE_RADIUS + 0.05, 'visible sand must not extend far beyond the shared collision and water edge');
  assert.ok(edgeMin >= 16 * 0.66, 'the port outline must retain a navigable natural bay');
  assert.ok(PORT_LAYOUT.beachPath.every(([x, z]) => Math.hypot(x, z) > 16 * 0.78 * 0.86), 'the hand-authored path should stay outside the green land surface');
  assert.equal(PORT_LAYOUT.coralPatches.length, 3, 'port reefs should be sparse named patches, not a full ring');
});

test('opening layout places the palm sandbar as a separate island on the left of the port island', () => {
  const port = ISLANDS.find(island => island.name === '主港岛');
  const sandbar = ISLANDS.find(island => island.name === '棕榈沙洲');
  assert.ok(sandbar.x < port.x - port.radius * 0.9, 'sandbar should be visibly left of the port island');
  assert.ok(Math.abs(sandbar.z - port.z) < port.radius * 0.65, 'sandbar should share the opening shoreline band');
  const clearance = getIslandCollisionRadius(port.radius) + getIslandCollisionRadius(sandbar.radius) + 2 * 2;
  assert.ok(Math.hypot(sandbar.x - port.x, sandbar.z - port.z) > clearance + 2, 'opening must leave a navigable channel between the islands');
  for (const island of ISLANDS) {
    assert.ok(Math.hypot(START_POSITION.x - island.x, START_POSITION.z - island.z) > getIslandCollisionRadius(island.radius) + BOAT_COLLISION_MARGIN, `${island.name} should not displace the boat at spawn`);
  }
});

test('reef anchors are shallow-water cluster centres on all four islands, including the rock ridge', () => {
  const layouts = { port: PORT_LAYOUT, coral: ISLAND_LAYOUTS.coral, rock: ISLAND_LAYOUTS.rock, sand: ISLAND_LAYOUTS.sand };
  let platformAnchors = 0;
  for (const island of ISLANDS) {
    const layout = layouts[island.type];
    assert.ok(Array.isArray(layout.coralPatches) && layout.coralPatches.length >= 3, `${island.name} needs shallow coral cluster anchors`);
    assert.ok(Array.isArray(layout.seaGrassPatches) && layout.seaGrassPatches.length >= 3, `${island.name} needs sea grass bed anchors`);
    for (const [lx, lz] of [...layout.coralPatches, ...layout.seaGrassPatches]) {
      const distance = shoreDistanceAt(island.x + lx, island.z + lz, ISLANDS);
      assert.ok(distance > 0.8 && distance < 7.5, `${island.name} anchor (${lx},${lz}) should sit in the shallow shelf band, got d=${distance}`);
    }
    for (const [lx, lz] of layout.platformPatches ?? []) {
      platformAnchors += 1;
      const distance = shoreDistanceAt(island.x + lx, island.z + lz, ISLANDS);
      assert.ok(distance >= 2.5 && distance <= 7.5, `${island.name} platform anchor should be on the outer shallow shelf, got d=${distance}`);
    }
  }
  assert.equal(platformAnchors, 3, 'exactly three independent reef platform anchors');
  assert.ok(ISLAND_LAYOUTS.rock.coralPatches.length >= 3, 'the rock ridge island must have coral anchors too');
});

test('each supporting island has named vegetation and reef or rock clusters', () => {
  for (const type of ['coral', 'rock', 'sand']) {
    const layout = ISLAND_LAYOUTS[type];
    assert.ok(layout, `${type} should have a hand-authored layout`);
    assert.ok(layout.palmGroves.length >= 1, `${type} should use named palm groves`);
    assert.ok(layout.palmGroves.every(grove => grove.palms.length >= 2), `${type} groves should group palms`);
    assert.ok((layout.coralPatches?.length ?? 0) + (layout.rockPatches?.length ?? 0) >= 2, `${type} should have grouped reef or rock accents`);
    assert.ok(layout.shrubPatches.length >= 1, `${type} should have named shrub clusters`);
  }
});

test('harbor route has safe ordered markers through open water', () => {
  assert.equal(HARBOR_ROUTE.name, '主港出海航道');
  assert.ok(HARBOR_ROUTE.waypoints.length >= 5, 'route should guide the boat from dock to open sea');
  assert.ok(HARBOR_ROUTE.buoys.length >= 3, 'route should show several visual waterway cues');
  for (const buoy of HARBOR_ROUTE.buoys) {
    assert.ok(Number.isFinite(buoy.x) && Number.isFinite(buoy.z));
    for (const island of ISLANDS) {
      const boatClearance = getIslandCollisionRadius(island.radius) + 2;
      const distance = Math.hypot(buoy.x - island.x, buoy.z - island.z);
      assert.ok(distance >= boatClearance + buoy.radius + 1.5, `${island.name} overlaps buoy ${buoy.id}`);
    }
  }
  for (let i = 1; i < HARBOR_ROUTE.waypoints.length; i += 1) {
    assert.ok(Math.hypot(HARBOR_ROUTE.waypoints[i][0] - HARBOR_ROUTE.waypoints[i - 1][0], HARBOR_ROUTE.waypoints[i][1] - HARBOR_ROUTE.waypoints[i - 1][1]) > 0);
  }
});

test('R3-A outlines add irregular harmonics while keeping area and island identity', () => {
  const profiles = {};
  for (const [type, radius, seed] of [['port', 16, 3], ['coral', 12, 4], ['rock', 14, 5], ['sand', 12, 6]]) {
    const outline = createIslandOutline(radius * ISLAND_SHORE.shoreBeach, seed, 96, type);
    const ratios = outline.map(point => Math.hypot(point.x, point.z) / (radius * ISLAND_SHORE.shoreBeach));
    const mean = ratios.reduce((sum, value) => sum + value, 0) / ratios.length;
    const range = Math.max(...ratios) - Math.min(...ratios);
    profiles[type] = { mean, range };
    assert.ok(range > 0.12, `${type} beach outline should be visibly irregular, range ${range}`);
    assert.ok(mean > 0.78 && mean < 0.94, `${type} mean beach radius should stay close to its original size, got ${mean}`);
  }
  // 棕榈沙洲保持东西向拉长的狭长轮廓
  const sand = createIslandOutline(12 * ISLAND_SHORE.shoreBeach, 6, 96, 'sand');
  const xSpan = Math.max(...sand.map(point => Math.abs(point.x)));
  const zSpan = Math.max(...sand.map(point => Math.abs(point.z)));
  assert.ok(xSpan > zSpan * 1.08, `sandbar should be elongated east-west, x ${xSpan} vs z ${zSpan}`);
  // 岩脊岛轮廓最破碎，主港岛保留海湾凹陷
  assert.ok(profiles.rock.range > profiles.coral.range, 'rock ridge keeps the most broken outline');
  const port = createIslandOutline(16, 3, 96, 'port');
  const radii = port.map(point => Math.hypot(point.x, point.z));
  assert.ok(radii[0] < Math.max(...radii) - 1.5, 'port keeps its sheltered bay');
});

test('R3-A vegetation anchors reach 32 palms and 52 shrub clusters and stay on dry ground', () => {
  const layouts = { port: PORT_LAYOUT, coral: ISLAND_LAYOUTS.coral, rock: ISLAND_LAYOUTS.rock, sand: ISLAND_LAYOUTS.sand };
  let palms = 0;
  let shrubs = 0;
  for (const island of ISLANDS) {
    const layout = layouts[island.type];
    assert.ok(Array.isArray(layout.seaGrassPatches), `${island.name} keeps its underwater sea grass anchors`);
    for (const grove of layout.palmGroves) {
      for (const [lx, lz] of grove.palms) {
        palms += 1;
        assert.ok(groundHeightAt(island.x + lx, island.z + lz, ISLANDS) > 0.0, `${island.name} palm (${lx},${lz}) must be on dry ground`);
      }
    }
    for (const [patchIndex, patch] of layout.shrubPatches.entries()) {
      for (let i = 0; i < patch.count; i += 1) {
        const angle = i * 2.25 + patchIndex * 1.1;
        const px = patch.x + Math.cos(angle) * (0.35 + (i % 2) * 0.42);
        const pz = patch.z + Math.sin(angle) * (0.28 + (i % 3) * 0.3);
        shrubs += 1;
        assert.ok(groundHeightAt(island.x + px, island.z + pz, ISLANDS) > 0.0, `${island.name} shrub (${px.toFixed(2)},${pz.toFixed(2)}) must be on dry ground`);
      }
    }
  }
  assert.equal(palms, 32, 'four islands carry 32 palms');
  assert.equal(shrubs, 52, 'four islands carry 52 shrub clusters');
  assert.equal(PORT_LAYOUT.palmGroves.length, 2, 'port keeps two named palm groves');
  assert.equal(PORT_LAYOUT.coralPatches.length, 3, 'port keeps exactly three coral anchors');
});
