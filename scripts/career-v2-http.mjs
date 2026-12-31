import { validateVoyage } from '../src/career-v2/voyage.js';

const endpoint = '/api/career-v2/save';
const maxBytes = 128 * 1024;
const limits = { stale: 409, 'id-reused': 409, invalid: 400, 'unsupported-version': 409, corrupt: 422, 'write-failed': 503, unavailable: 503 };

async function jsonBody(req) {
  let size = 0, over = false;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= maxBytes) chunks.push(chunk);
    else over = true;
  }
  if (over) return { error: 413 };
  try { return { data: JSON.parse(Buffer.concat(chunks).toString('utf8')) }; }
  catch { return { error: 400 }; }
}

export function createSaveHandler(store) {
  return async (req, res, next) => {
    if (req.url?.split('?')[0] !== endpoint) return next();
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin' });
      res.end(JSON.stringify(body));
    };
    if (req.url !== endpoint) return send(400, { ok: false, code: 'invalid' });
    const host = req.headers.host;
    if (!/^127\.0\.0\.1:\d+$/.test(host ?? '')) return send(403, { ok: false, code: 'origin' });
    const sameOrigin = `http://${host}`;
    const origin = req.headers.origin;
    if ((origin && origin !== sameOrigin) || ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) {
      return send(403, { ok: false, code: 'origin' });
    }
    try {
      let result;
      if (req.method === 'GET') result = await store.read();
      else if (req.method === 'PUT') {
        if (origin !== sameOrigin) return send(403, { ok: false, code: 'origin' });
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) return send(415, { ok: false, code: 'invalid' });
        if (Number(req.headers['content-length']) > maxBytes) return send(413, { ok: false, code: 'invalid' });
        const { error, data } = await jsonBody(req);
        if (error) return send(error, { ok: false, code: 'invalid' });
        if (!data || Object.keys(data).sort().join(',') !== 'operationId,revision,state'
          || typeof data.operationId !== 'string' || !/^[0-9a-f-]{36}$/i.test(data.operationId)
          || !Number.isSafeInteger(data.revision) || data.revision < 0 || !validateVoyage(data.state)) {
          return send(400, { ok: false, code: 'invalid' });
        }
        result = await store.write(data);
      } else return send(405, { ok: false, code: 'method' });
      return send(result.ok ? 200 : limits[result.code] ?? 503, result);
    } catch {
      return send(503, { ok: false, code: 'unavailable' });
    }
  };
}
