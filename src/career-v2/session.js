import { act, saveSnapshot, stepVoyage } from './voyage.js';

const url = '/api/career-v2/save';
async function exchange(options) {
  try {
    const r = await fetch(url, { ...options, cache: 'no-store', signal: AbortSignal.timeout(10000) });
    const type = r.headers.get('content-type') ?? '';
    if (!type.includes('application/json')) return { ok: false, code: 'disconnected' };
    return await r.json();
  } catch { return { ok: false, code: 'connection' }; }
}

export const loadProgress = () => exchange();
const saveProgress = body => exchange({ method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export function createSession({ initial, revision, write = saveProgress }) {
  let state = initial;
  let busy = false, pending = null, dirty = false, lastSaved = null, blocked = null, background = null;
  const canAdvance = () => !blocked && (!pending || (pending.autosave && busy));
  const isHelm = action => ['gear', 'sail', 'pilot'].includes(action?.type);

  async function flush() {
    if (blocked || !pending || busy) return { ok: false, code: blocked ?? 'busy' };
    const entry = pending;
    busy = true;
    let result;
    try { result = await write(entry.payload); }
    catch { result = { ok: false, code: 'connection' }; }
    finally { busy = false; }
    if (result.ok) {
      revision = result.revision;
      const newerSave = result.replayed && !result.latest;
      if (newerSave) state = result.state;
      else if (!entry.autosave) state = entry.candidate;
      // 定时落盘保存的是发出时的快照，不会覆盖写盘期间的操船、鱼线或渔获。
      dirty = !!entry.autosave && !newerSave && state !== entry.candidate;
      lastSaved = Date.now(); pending = null;
    } else if (['stale', 'unsupported-version', 'corrupt'].includes(result.code)) {
      pending = null; blocked = result.code;
    } else if (['invalid', 'id-reused', 'write-failed'].includes(result.code)) {
      // 服务器明确未采纳请求；丢弃候选，不影响原场景，玩家可继续或重做。
      pending = null;
    }
    return result;
  }

  function submit(candidate, autosave = false) {
    pending = { candidate, autosave, payload: { revision, operationId: crypto.randomUUID(), state: saveSnapshot(candidate) } };
    return flush();
  }

  return {
    get state() { return state; }, get revision() { return revision; }, get busy() { return busy; },
    get pending() { return !!pending; }, get canAdvance() { return canAdvance(); },
    get blocked() { return blocked; }, get lastSaved() { return lastSaved; },
    async perform(action) {
      // 港口、交易等写操作仍串行；小舵、车钟和帆不必等待定时写盘。
      if (background && !isHelm(action)) await background;
      if (blocked) return { ok: false, code: blocked };
      if (!(isHelm(action) ? canAdvance() : !pending && !busy)) return { ok: false, code: 'retry-pending' };
      const result = act(state, action);
      if (!result.ok) return result;
      if (result.save) return submit(result.state);
      state = result.state; dirty = true;
      return result;
    },
    advance(input, dt) {
      if (!canAdvance()) return;
      const next = stepVoyage(state, input, dt);
      if (state !== next) {
        if (state.trip && !next.trip && next.lastReceipt?.kind === 'rescue') return background ? undefined : submit(next);
        state = next; dirty = true;
      }
    },
    async autosave() {
      if (blocked) return { ok: false, code: blocked };
      if (pending || busy) return { ok: false, code: 'retry-pending' };
      if (!dirty && revision !== 0) return { ok: true };
      background = submit(state, true);
      try { return await background; }
      finally { background = null; }
    },
    retry: flush,
  };
}
