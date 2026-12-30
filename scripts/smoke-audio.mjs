import assert from 'node:assert/strict';
import { startClassicMode } from './smoke-classic-menu.mjs';

// 仅在隔离页面注入浏览器层故障；节点、总线、按钮与存档均使用生产实现。
export async function checkAudio({ page, url, shot }) {
  const history = [];
  await page.evaluateOnNewDocument(() => {
    const probe = window.audioProbe = { contexts: 0, resumes: 0, oscillators: 0, gains: 0, faults: [] };
    function fail(kind) {
      if (probe.fail !== kind) return;
      probe.fail = null;
      probe.faults.push(kind);
      throw new DOMException(`injected ${kind}`, 'NotSupportedError');
    }
    window.AudioContext = class extends window.AudioContext {
      constructor(...args) {
        super(...args);
        window.currentAudio = this;
        probe.contexts++;
      }
      async resume() { probe.resumes++; fail('resume'); return super.resume(); }
      createOscillator() { probe.oscillators++; fail('oscillator'); return super.createOscillator(); }
      createBiquadFilter() { fail('filter'); return super.createBiquadFilter(); }
      createGain() { if (++probe.gains === 3) fail('gain'); return super.createGain(); }
    };
  });
  const open = async () => {
    await page.goto(url);
    await page.waitForSelector('#loading', { hidden: true, timeout: 45000 });
    assert.equal(await page.evaluate(() => '__pirateGame' in window), false);
  };
  const snapshot = async (action, runtime, text) => {
    await page.waitForSelector(`#menu-sound[data-runtime="${runtime}"]`, { timeout: 5000 });
    const row = await page.evaluate(() => {
      const buttons = {};
      for (const id of ['menu-sound', 'sound-toggle', 'pause-sound', 'result-sound']) {
        const el = document.getElementById(id);
        buttons[id] = { text: el.textContent, pressed: el.getAttribute('aria-pressed'), muted: el.dataset.muted, runtime: el.dataset.runtime };
      }
      return { buttons, probe: window.audioProbe, context: window.currentAudio?.state ?? null,
        saved: JSON.parse(localStorage.getItem('haidao.audio.v1'))?.enabled ?? false };
    });
    assert.equal(row.saved, runtime !== 'off', action);
    for (const [id, button] of Object.entries(row.buttons)) {
      assert.deepEqual(button, { text, pressed: String(row.saved), muted: String(!row.saved), runtime }, `${action}: ${id}`);
    }
    history.push({ action, ...row });
    return row.probe;
  };
  await open();
  assert.equal((await snapshot('新配置', 'off', '声音：关')).contexts, 0);
  await page.click('#menu-sound');
  await snapshot('菜单开启', 'running', '声音：开');
  await open();
  assert.equal((await snapshot('重新载入，偏好已开', 'idle', '声音待激活（点击开启）')).contexts, 0);
  await shot('audio-idle');
  await page.click('#menu-sound');
  await snapshot('菜单激活', 'running', '声音：开');
  await startClassicMode(page);
  await page.evaluate(() => currentAudio.suspend());
  await snapshot('原生 suspend', 'suspended', '声音暂停（点击恢复）');
  await shot('audio-suspended');
  await page.click('#sound-toggle');
  await snapshot('顶栏恢复', 'running', '声音：开');
  await page.click('#pause-button');
  await page.evaluate(async () => { await currentAudio.suspend(); audioProbe.fail = 'resume'; });
  await snapshot('暂停面板 suspend', 'suspended', '声音暂停（点击恢复）');
  await page.click('#pause-sound');
  const failed = await snapshot('注入 resume reject', 'unavailable', '声音不可用（点击关闭）');
  assert.deepEqual(failed.faults, ['resume']);
  await page.click('#pause-resume');
  const implicit = await snapshot('继续游戏不能暗中重试', 'unavailable', '声音不可用（点击关闭）');
  assert.equal(implicit.resumes, failed.resumes);
  await shot('audio-unavailable');
  await page.click('#sound-toggle');
  await snapshot('明确关闭', 'off', '声音：关');
  await page.click('#sound-toggle');
  await snapshot('重新开启并重试', 'running', '声音：开');

  for (const fault of ['oscillator', 'filter', 'gain']) {
    await open();
    await page.evaluate(kind => { audioProbe.fail = kind; }, fault);
    await startClassicMode(page);
    await page.evaluate(async () => { for (let i = 0; i < 40; i++) await new Promise(requestAnimationFrame); });
    const degraded = await snapshot(`注入引擎 ${fault} 后 40 rAF`, 'running', '声音：开（引擎音不可用）');
    assert.equal(degraded.oscillators, 1, '同一上下文不应逐帧重建引擎');
    assert.deepEqual(degraded.faults, [fault]);
    if (fault === 'gain') await shot('audio-engine');
    await page.evaluate(() => currentAudio.close());
    await snapshot('关闭旧上下文', 'unavailable', '声音不可用（点击关闭）');
    await page.click('#sound-toggle');
    await snapshot('关闭偏好', 'off', '声音：关');
    await page.click('#sound-toggle');
    const rebuilt = await snapshot('新上下文重建', 'running', '声音：开');
    assert.equal(rebuilt.contexts, 2);
    assert.equal(rebuilt.oscillators, 2);
  }
  return history;
}
