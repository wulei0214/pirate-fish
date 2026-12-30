// 仅在独立生产构建中插入取证接缝，沿用游戏的水下、主通道和相机参数。
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { build, preview } from 'vite';
import { chromium } from 'playwright-core';

const out = resolve('.draft/current/M05/seabed-batch', new Date().toISOString().replaceAll(':', '-'));
const outDir = resolve(out, 'dist');
const port = Number(process.env.SEABED_PORT ?? 5367);
const executablePath = [process.env.CHROME_PATH,
  resolve(process.env.LOCALAPPDATA, 'Google/Chrome/Application/chrome.exe'),
  resolve(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
].find(path => path && existsSync(path));
assert.ok(executablePath, '请用 CHROME_PATH 指向本机 Chrome');
mkdirSync(out, { recursive: true });

function replaceOnce(code, source, replacement) {
  assert.equal(code.split(source).length, 2, `取证接缝未唯一匹配：${source}`);
  return code.replace(source, replacement);
}

await build({ build: { outDir }, plugins: [{
  name: 'map-a-seabed-measurement',
  enforce: 'pre',
  transform(code, id) {
    if (!id.endsWith('/src/main.js')) return;
    code = replaceOnce(code, 'createSceneWorld(scene, quality, selectedWorld)',
      'createSceneWorld(scene, quality, selectedWorld, { optimizeSeabed: bootQuery.has("optimizeSeabed") })');
    code = replaceOnce(code, '      localCenters: selectedWorld', `      rng: (() => {
        let state = 0x5a17c3;
        return () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 0x100000000;
      })(),
      localCenters: selectedWorld`);
    code = replaceOnce(code, 'const seabedMesh =', `
      let seabedSample = null;
      const draw = renderer.renderBufferDirect;
      renderer.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
        const target = this.getRenderTarget();
        const pass = target === null ? 'main' : target === ocean.userData.underwater.target ? 'underwater' : null;
        const role = object.userData.seabedRole;
        const { calls, triangles } = this.info.render;
        draw.call(this, camera, scene, geometry, material, object, group);
        if (seabedSample && pass && role && this.info.render.calls > calls) {
          const submitted = this.info.render.triangles - triangles;
          const { baseTriangles, visibleIslands } = object.userData;
          seabedSample[pass].push({ name: object.name, role,
            calls: this.info.render.calls - calls, triangles: submitted,
            ...(visibleIslands && { baseTriangles, transitionTriangles: submitted - baseTriangles, islands: [...visibleIslands] }) });
        }
      };
      const seabedPose = { x: 135, z: 58, distance: 30 };
      window.captureSeabed = (x, z, distance = 30, pixels = false) => new Promise(resolve => {
        Object.assign(seabedPose, { x, z, distance, pixels, resolve });
      });
      const seabedMesh =`);
    code = replaceOnce(code, 'getCameraPose({ x: 135, z: 58 }, DEFAULT_CAMERA_DISTANCE, innerWidth / innerHeight)',
      'getCameraPose(seabedPose, seabedPose.distance, innerWidth / innerHeight)');
    code = replaceOnce(code, '  renderer.info.reset();\n  renderUnderwater(',
      `  if (seabedPose.resolve) {
        Object.assign(camera, getOrthographicBounds(seabedPose.distance, innerWidth / innerHeight));
        camera.updateProjectionMatrix();
        seabedSample = { main: [], underwater: [] };
      }
      renderer.info.reset();
      renderUnderwater(`);
    code = replaceOnce(code, '  return framePasses;', `
      if (seabedSample) {
        const { resolve, pixels } = seabedPose;
        const image = pixels ? canvas.toDataURL('image/png') : null;
        const dimensions = [innerWidth, innerHeight, devicePixelRatio];
         const { main, underwater, total } = framePasses;
         resolve({ draws: seabedSample, framePasses: { main, underwater, total }, image, dimensions });
        seabedPose.resolve = seabedSample = null;
      }
      return framePasses;`);
    return replaceOnce(code, 'if (!trial.paused && dt > 0)', 'if (!sampleSeabed && !trial.paused && dt > 0)');
  },
}] });

const server = await preview({ build: { outDir }, preview: { host: '127.0.0.1', port, strictPort: true } });
const base = server.resolvedUrls.local[0];
const tiers = [['high', 1440, 900], ['balanced', 960, 600], ['mobile', 390, 844]];
const views = [['远海B', 135, 58], ['远海A', 0, -140], ['近港', -30, 35], ['银湾', -48, 39],
  ['海草床', -82, 58], ['珊瑚外坡', 75, 62], ['岩脊背风湾', 33, -68], ['沙洲外浅滩', -115, 4], ['沉船礁', 32, 16]];
const versions = [['classic', ''], ['legacy-a', '&map=a'], ['candidate-a', '&map=a&optimizeSeabed=1']];
const passes = ['main', 'underwater'];
const errors = [];
const rows = [];
const imagePairs = {};
const totals = draws => Object.fromEntries(passes.map(pass => [pass,
  draws[pass].reduce((sum, draw) => ({ calls: sum.calls + draw.calls, triangles: sum.triangles + draw.triangles }), { calls: 0, triangles: 0 })]));
const delta = (a, b) => Object.fromEntries(passes.map(pass => [pass, {
  calls: a[pass].calls - b[pass].calls, triangles: a[pass].triangles - b[pass].triangles,
}]));

let browser;
let graphics;
try {
  browser = await chromium.launch({ executablePath, headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const browserVersion = browser.version();
  for (const [quality, width, height] of tiers) {
    for (const [version, url] of versions) {
      const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1, hasTouch: quality === 'mobile', isMobile: quality === 'mobile' });
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
      await page.goto(`${base}?seine=1&survey=seabed&quality=${quality}${url}`);
      await page.waitForSelector('#loading', { state: 'hidden', timeout: 45000 });
      assert.equal(await page.locator('#startup-error').isVisible(), false, errors.join('; '));
      assert.equal(await page.evaluate(() => '__pirateGame' in window), false);
      graphics ??= await page.evaluate(() => {
        const gl = document.querySelector('#game-canvas').getContext('webgl2');
        const debug = gl.getExtension('WEBGL_debug_renderer_info');
        return gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
      });
      for (const [view, x, z] of views) {
        const pixels = version !== 'classic';
        const sample = await page.evaluate(({ x, z, pixels }) => window.captureSeabed(x, z, 30, pixels), { x, z, pixels });
        assert.deepEqual(sample.dimensions, [width, height, 1]);
        for (const pass of passes) assert.ok(sample.framePasses[pass].calls > 0);
        if (sample.image) {
          const buffer = Buffer.from(sample.image.split(',')[1], 'base64');
          writeFileSync(resolve(out, `${quality}-${version}-${view}.png`), buffer);
          const key = `${quality}-${view}`;
          if (version === 'legacy-a') (imagePairs[key] ??= {}).before = sample.image;
          else {
            imagePairs[key].metrics = await page.evaluate(async ({ before, after }) => {
              const images = await Promise.all([before, after].map(async src => {
                const image = new Image(); image.src = src; await image.decode();
                const canvas = document.createElement('canvas');
                canvas.width = image.width; canvas.height = image.height;
                const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0);
                return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
              }));
              let changed = 0, maximumChannelDelta = 0, over8 = 0;
              for (let i = 0; i < images[0].length; i += 4) {
                let value = 0;
                for (let channel = 0; channel < 3; channel++) {
                  value = Math.max(value, Math.abs(images[0][i + channel] - images[1][i + channel]));
                }
                if (value) changed++;
                if (value > 8) over8++;
                maximumChannelDelta = Math.max(maximumChannelDelta, value);
              }
              return { pixels: images[0].length / 4, changed, over8, maximumChannelDelta };
            }, { before: imagePairs[key].before, after: sample.image });
            delete imagePairs[key].before;
          }
        }
        rows.push({ quality, width, height, version, view, x, z, distance: 30,
          draws: sample.draws, seabed: totals(sample.draws), frame: sample.framePasses });
      }
      await page.close();
    }
  }

  const pairs = rows.filter(row => row.version === 'candidate-a').map(row => {
    const classic = rows.find(other => other.quality === row.quality && other.view === row.view && other.version === 'classic');
    const legacy = rows.find(other => other.quality === row.quality && other.view === row.view && other.version === 'legacy-a');
    return { quality: row.quality, view: row.view, vsClassic: delta(row.seabed, classic.seabed), vsLegacyA: delta(row.seabed, legacy.seabed) };
  });
  const failures = pairs.filter(pair => passes.some(pass => pair.vsClassic[pass].calls > 0 || pair.vsClassic[pass].triangles > 0));
  writeFileSync(resolve(out, '海床配对.json'), JSON.stringify({ base, browserVersion, graphics, errors, pairs, failures, imagePairs, rows }, null, 2));
  console.log(out);
  console.log(JSON.stringify({ browserVersion, graphics, viewPairs: pairs.length, budgetFailures: failures,
    imagePairs: Object.keys(imagePairs).length,
    maximumChannelDelta: Math.max(...Object.values(imagePairs).map(({ metrics }) => metrics.maximumChannelDelta)),
  }, null, 2));
  assert.deepEqual(errors, []);
  assert.equal(pairs.length, 27);
  assert.equal(Object.keys(imagePairs).length, pairs.length);
  for (const row of rows.filter(row => row.version === 'candidate-a')) {
    const { metrics } = imagePairs[`${row.quality}-${row.view}`];
    assert.equal(metrics.over8, 0, `${row.quality} ${row.view} 像素差`);
    if (['远海A', '远海B'].includes(row.view)) assert.equal(metrics.changed, 0);
    if (['近港', '沙洲外浅滩'].includes(row.view)) assert.ok(metrics.maximumChannelDelta <= 1);
    for (const pass of passes) {
      const batches = row.draws[pass].filter(draw => draw.role === 'batch');
      assert.equal(batches.length, 1, `${row.quality} ${row.view} ${pass}`);
      const [batch] = batches;
      assert.equal(batch.calls, 1);
      assert.equal(batch.baseTriangles, 72);
      if (['远海A', '远海B'].includes(row.view)) assert.equal(batch.transitionTriangles, 0);
      if (row.view === '沙洲外浅滩' && row.quality === 'mobile') {
        assert.deepEqual(batch.islands, ['棕榈沙洲']);
        assert.equal(batch.transitionTriangles, 2628);
      }
    }
  }
  if (failures.length) process.exitCode = 1;
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
