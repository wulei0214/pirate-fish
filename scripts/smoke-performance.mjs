import assert from 'node:assert/strict';
import { getQualityProfile } from '../src/game/quality.js';
import { startClassicMode } from './smoke-classic-menu.mjs';

// 只读 CDP 堆查询：复用页面已加载的 Three 模块，不依赖压缩后的导出名或游戏调试接口。
async function instances(page, type) {
  const prototype = await page.evaluateHandle(async type => {
    const bundle = performance.getEntriesByType('resource').find(e => /\/assets\/three-.*\.js$/.test(e.name));
    const exports = await import(bundle.name);
    return Object.values(exports).find(value => typeof value === 'function' && String(value).includes(`this.is${type}=`)).prototype;
  }, type);
  try { return await page.queryObjects(prototype); }
  finally { await prototype.dispose(); }
}

export async function readBoat(page) {
  const groups = await instances(page, 'Group');
  try {
    return await groups.evaluate(list => {
      const boats = list.filter(group => group.name === 'player-motorboat' && group.parent);
      if (boats.length !== 1) throw new Error(`场景内玩家船数量异常：${boats.length}`);
      const { position, rotation } = boats[0];
      return { x: position.x, z: position.z, heading: rotation.y };
    });
  } finally { await groups.dispose(); }
}

// 在同一次真实点击的捕获/冒泡阶段读场景，免去两次跨帧取样带来的正常惯性位移。
export async function checkExit(page) {
  const scenes = await instances(page, 'Scene');
  const snapshots = await scenes.evaluateHandle(list => {
    const scene = list.find(item => item.getObjectByName('player-motorboat'));
    const boat = scene.getObjectByName('player-motorboat');
    const fish = scene.getObjectByName('fish-silver-streamline');
    const water = scene.getObjectByName('ocean-water');
    const light = scene.children.find(item => item.isDirectionalLight);
    const ring = scene.getObjectByName('codex-observation-ring');
    const result = [];
    const sample = event => result.push({
      trusted: event.isTrusted, trailHidden: document.querySelector('#trail-hud').hidden,
      observing: ring.visible, progress: ring.material.uniforms.uProgress.value,
      world: { x: boat.position.x, z: boat.position.z, heading: boat.rotation.y,
        seconds: water.material.uniforms.time.value, sun: light.position.toArray(), intensity: light.intensity,
        fish: Array.from(fish.instanceMatrix.array), audio: document.querySelector('#sound-toggle').dataset.runtime,
        codex: JSON.parse(localStorage.getItem('haidao.codex.v1')) },
    });
    document.addEventListener('click', sample, { capture: true, once: true });
    document.addEventListener('click', sample, { once: true });
    return result;
  });
  await page.click('#exit-trail');
  const [before, after] = await snapshots.jsonValue();
  await snapshots.dispose();
  await scenes.dispose();
  assert.ok(before.trusted && after.trusted && !before.trailHidden && after.trailHidden);
  assert.deepEqual(after.world, before.world, '退出时世界、位姿、鱼群、永久图鉴或声音发生跳变');
  assert.ok(before.world.seconds > 0 && before.world.fish.length > 0);
  assert.equal(after.observing, false);
  assert.equal(after.progress, 0);
  await page.waitForSelector('#herd-toggle', { visible: true });
  return { before, after, next: await readBoat(page) };
}

export async function samplePerformance({ page, url }) {
  const samples = {};
  for (const [name, width, height] of [['high', 1440, 900], ['balanced', 960, 600], ['mobile', 390, 844]]) {
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    await page.goto(url);
    await page.waitForSelector('#loading', { hidden: true, timeout: 45000 });
    const environment = await page.evaluate(() => ({
      width: innerWidth, height: innerHeight, dpr: devicePixelRatio, cores: navigator.hardwareConcurrency,
      memory: navigator.deviceMemory, saveData: navigator.connection?.saveData, debug: '__pirateGame' in window,
      entry: document.querySelector('script[type=module]').src.split('/').pop(),
    }));
    const quality = getQualityProfile(environment);
    assert.equal(quality.name, name, '设备实际选档不符，不能作为该档证据');
    assert.equal(environment.debug, false);
    const renderers = await instances(page, 'WebGLRenderer');
    await startClassicMode(page);
    const data = await renderers.evaluate(async list => {
      const renderer = list.find(item => item.domElement === document.querySelector('#game-canvas'));
      const gl = renderer.getContext();
      const info = gl.getExtension('WEBGL_debug_renderer_info');
      const gpu = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
      const stats = renderer.info.render;
      // 水下目标先画，切回默认帧缓冲时读累计值；第二遍（含阴影）取整帧差值。
      // 只旁听原生调用，不改目标、时钟或绘制参数。跳过限帧时没有 render，不计帧。
      const bind = gl.bindFramebuffer;
      let underwater;
      gl.bindFramebuffer = function (target, buffer) {
        if (!buffer && target === gl.FRAMEBUFFER && stats.calls && !underwater) {
          underwater = { calls: stats.calls, triangles: stats.triangles };
        }
        return bind.call(this, target, buffer);
      };
      const frames = [];
      const start = performance.now();
      try {
        while (performance.now() - start < 6000) {
          const t = await new Promise(requestAnimationFrame);
          if (underwater && t - start >= 1000) {
            const main = { calls: stats.calls - underwater.calls, triangles: stats.triangles - underwater.triangles };
            if (main.calls <= 0 || main.triangles <= 0 || underwater.triangles <= 0) throw new Error('未捕获完整双 Pass');
            frames.push({ t, underwater, main });
          }
          underwater = null;
        }
      } finally { gl.bindFramebuffer = bind; }
      const duration = frames.at(-1).t - frames[0].t;
      const ranges = {};
      for (const pass of ['underwater', 'main']) {
        ranges[pass] = {};
        for (const metric of ['calls', 'triangles']) {
          const values = frames.map(f => f[pass][metric]).sort((a, b) => a - b);
          ranges[pass][metric] = { min: values[0], median: values[Math.floor(values.length / 2)], max: values.at(-1) };
        }
      }
      return { gpu, shadows: renderer.shadowMap.enabled, antialias: gl.getContextAttributes().antialias,
        frames: frames.length, durationMs: duration, fps: (frames.length - 1) * 1000 / duration, ...ranges,
        intervalsMs: frames.slice(1).map((frame, i) => +(frame.t - frames[i].t).toFixed(2)) };
    });
    await renderers.dispose();
    assert.equal(data.shadows, quality.shadows);
    assert.equal(data.antialias, quality.antialias);
    assert.ok(data.durationMs > 4000 && data.fps > 0);
    samples[name] = { environment, targetFps: quality.targetFps, ...data };
    console.log(name, data.fps.toFixed(2), 'fps', data.underwater, data.main);
  }
  return samples;
}
