import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, rename } from 'node:fs/promises';
import path from 'node:path';

const fail = code => ({ ok: false, code });
const snapshot = (revision, state) => ({ ok: true, revision, state });
const slotQueues = new Map();
const isRecord = value => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const isRevision = value => Number.isSafeInteger(value) && value >= 0;
const isOperationId = value => typeof value === 'string' && value.length <= 256 && value.trim().length > 0;

// 对 JSON 对象键排序，避免同一请求仅因键顺序不同就被判断为不同操作。
function canonicalJson(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string' || Number.isFinite(value)) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${Array.from(value, canonicalJson).join(',')}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  throw new TypeError('Expected a JSON value');
}

const digest = text => createHash('sha256').update(text).digest('hex');

function inSlot(root, run) {
  const operation = (slotQueues.get(root) ?? Promise.resolve()).then(run);
  const tail = operation.catch(() => {});
  slotQueues.set(root, tail);
  return operation.finally(() => {
    if (slotQueues.get(root) === tail) slotQueues.delete(root);
  });
}

async function stageFile(file, text) {
  const pending = `${file}.${randomUUID()}.tmp`;
  const handle = await open(pending, 'wx');
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  return pending;
}

export function createCareerV2FileStore(directory, { validateState = isRecord } = {}) {
  const root = path.resolve(directory);
  const primary = path.join(root, 'career-v2.json');
  const previous = path.join(root, 'career-v2.previous.json');
  const queueKey = process.platform === 'win32' ? root.toLowerCase() : root;

  function validSave(save) {
    if (!isRecord(save)) return false;
    const { version, revision, watermark, state, operations } = save;
    if (version !== 2 || !isRevision(revision) || revision === 0 || !Array.isArray(operations)
      || !isRevision(watermark) || watermark < revision || operations.length === 0
      || !isRecord(state) || validateState(state) !== true) return false;
    const ids = new Set();
    let lastBase = -1;
    for (const entry of operations) {
      if (!isRecord(entry) || !isOperationId(entry.id) || ids.has(entry.id)
        || !isRevision(entry.baseRevision) || entry.baseRevision <= lastBase || entry.baseRevision >= revision
        || typeof entry.digest !== 'string' || !/^[a-f0-9]{64}$/.test(entry.digest)) return false;
      ids.add(entry.id);
      lastBase = entry.baseRevision;
    }
    return operations.at(-1).digest === digest(canonicalJson(state));
  }

  async function readFileSave(file) {
    let text;
    try {
      if (!(await lstat(file)).isFile()) return fail('unavailable');
      text = await readFile(file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return fail('missing');
      return fail('unavailable');
    }
    try {
      const save = JSON.parse(text);
      if (Number.isInteger(save?.version) && save.version > 0 && save.version !== 2) {
        return fail('unsupported-version');
      }
      if (!validSave(save)) return fail('corrupt');
      return { ok: true, save };
    } catch {
      return fail('corrupt');
    }
  }

  async function readCurrent() {
    const main = await readFileSave(primary);
    if (main.ok || main.code === 'unsupported-version' || main.code === 'unavailable') return main;
    const backup = await readFileSave(previous);
    if (backup.ok) return { ...backup, recovered: true };
    if (backup.code !== 'missing') return backup;
    if (main.code === 'missing') return { ok: true, save: { revision: 0, watermark: 0, state: null, operations: [] } };
    return main;
  }

  return {
    read: () => inSlot(queueKey, async () => {
      const current = await readCurrent();
      if (!current.ok) return current;
      const result = snapshot(current.save.revision, current.save.state);
      return current.recovered ? { ...result, recovered: true } : result;
    }),
    async write(input) {
      if (!isRecord(input)) return fail('invalid');
      const { revision, operationId, state } = input;
      if (!isRevision(revision) || !isOperationId(operationId) || !isRecord(state)) return fail('invalid');
      let text;
      try {
        text = canonicalJson(state);
        if (validateState(JSON.parse(text)) !== true) return fail('invalid');
      } catch {
        return fail('invalid');
      }
      const stateDigest = digest(text);
      return inSlot(queueKey, async () => {
        const current = await readCurrent();
        if (!current.ok) return current;
        const old = current.save;
        const entry = old.operations.find(entry => entry.id === operationId);
        if (entry) {
          if (entry.baseRevision !== revision || entry.digest !== stateDigest) return fail('id-reused');
          return { ...snapshot(old.revision, old.state), replayed: true, latest: entry === old.operations.at(-1) };
        }
        if (revision !== old.revision) return fail('stale');
        try {
          let watermark = old.watermark;
          if (revision > 0 && !current.recovered) {
            const backup = await readFileSave(previous);
            if (backup.code === 'unsupported-version') return backup;
            if (backup.code === 'unavailable') return fail('write-failed');
            if (backup.ok) watermark = Math.max(watermark, backup.save.watermark);
          }
          const nextRevision = watermark + 1;
          if (!isRevision(nextRevision)) return fail('write-failed');
          const next = {
            version: 2, revision: nextRevision, watermark: nextRevision, state: JSON.parse(text),
            operations: [...old.operations, { id: operationId, baseRevision: revision, digest: stateDigest }],
          };
          await mkdir(root, { recursive: true });
          const pending = await stageFile(primary, JSON.stringify(next));
          // 先在有效备份中预留新修订号，避免恢复后重新接受迟到的旧快照。
          if (revision > 0) {
            await rename(await stageFile(previous, JSON.stringify({ ...old, watermark: nextRevision })), previous);
          }
          await rename(pending, primary);
          return snapshot(next.revision, next.state);
        } catch {
          return fail('write-failed');
        }
      });
    },
  };
}
