import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, resolve, sep } from 'node:path';
import { lstat, realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';
import { createCareerV2FileStore } from './career-v2-file-store.mjs';
import { createSaveHandler } from './career-v2-http.mjs';
import { validateVoyage } from '../src/career-v2/voyage.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const test = args[0] === '--test';
const suppliedId = test ? args[1] : undefined;
if ((!test && args.length) || args.length > 2 || (suppliedId && !/^[a-z0-9-]{1,60}$/i.test(suppliedId))) {
  throw new Error('用法：npm run play 或 npm run play -- --test [隔离ID]');
}
const commonDir = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root, encoding: 'utf8' }).trim();
const checkoutRoot = resolve(dirname(commonDir));
const saveRoot = resolve(checkoutRoot, 'saves');
const directory = test ? resolve(saveRoot, 'test', suppliedId ?? randomUUID()) : resolve(saveRoot, 'play');
const repository = await realpath(checkoutRoot);
const hostPath = path => process.platform === 'win32' ? path.toLowerCase() : path;
for (let here = directory; hostPath(here) !== hostPath(checkoutRoot); here = dirname(here)) {
  try {
    const info = await lstat(here);
    const actual = await realpath(here);
    if (!info.isDirectory() || info.isSymbolicLink() || !hostPath(actual).startsWith(`${hostPath(repository)}${sep}`)) {
      throw new Error('存档目录未指向项目内的普通目录，拒绝启动');
    }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}
const store = createCareerV2FileStore(directory, { validateState: validateVoyage });
const buildOptions = { outDir: resolve(root, '.draft/current/v4试玩构建', randomUUID()), emptyOutDir: false };
// 每个启动进程用独立构建目录；避免测试重启或后续构建覆盖已启动试玩。
await build({ root, build: buildOptions });
const server = await preview({ root, build: buildOptions, plugins: [{
  name: 'haidao-career-v2-save',
  configurePreviewServer(app) {
    app.middlewares.use(createSaveHandler(store));
    app.middlewares.use((req, res, next) => {
      if (req.method !== 'GET' || req.url !== '/?view=follow') return next();
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>海岛惊鱼 · 试玩入口</title><style>body{background:#14353d;color:#ffe3b8;font:1.15rem system-ui;max-width:32rem;margin:12vh auto;padding:1rem}a{color:#ffe3b8;display:block;margin:1em 0}</style>
<main><h1>海岛惊鱼 · 近航试玩</h1><a href="/career.html?view=follow">进入试玩</a><a href="/">返回经典主菜单</a></main></html>`);
    });
  },
}], preview: { host: '127.0.0.1', port: test ? 5422 : 5421, strictPort: true, open: false, cors: false } });
const url = new URL('career.html?view=follow', server.resolvedUrls.local[0]);
console.log(`海岛惊鱼 ${test ? '隔离测试' : '本地试玩'}：${url.href}\nV2 存档：${directory}`);
