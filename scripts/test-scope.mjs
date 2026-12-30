#!/usr/bin/env node
// 按改动文件推导受影响的单元测试与浏览器冒烟建议，默认不跑全量回归。
// 用法：
//   npm run test:related -- --run                    # 工作区相对 HEAD 的改动
//   npm run test:related -- --base main --run        # 当前分支相对 main 的全部改动
//   npm run test:related -- --run src/game/boat.js   # 指定文件
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const posix = p => p.split(path.sep).join('/');
const relOf = (root, abs) => posix(path.relative(root, abs));
const isDocumentation = rel => /^(docs|\.draft|draft)\//.test(rel) || /\.(md|txt)$/i.test(rel);
const isGlobalChange = rel => /(^|\/)(config|configs)\//i.test(rel) || /(^|\/)(package\.json|[^/]*lock[^/]*|[^/]*config[^/]*|\.[^/]+rc(?:\.[^/]+)?)$/i.test(rel);

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

// 字符串整体作为 token，避免测试中的源码样例和注释污染依赖图。
function tokens(text) {
  return [...text.matchAll(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|[\w$]+|[^\s]/g)]
    .filter(m => !m[0].startsWith('//') && !m[0].startsWith('/*'))
    .map(m => ({ value: /^["'`]/.test(m[0]) ? m[0].slice(1, -1) : m[0], string: /^["'`]/.test(m[0]) }));
}

function resolveImport(fromFile, spec) {
  if (!spec.startsWith('.')) return null;
  const base = path.resolve(path.dirname(fromFile), spec);
  for (const candidate of [base, base + '.js', base + '.mjs', path.join(base, 'index.js')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  // 删除的模块也必须保留反向边；无扩展名且已删除时由调用方兜底。
  return base;
}

function references(file, text, root) {
  // shortcut: 仅识别字面量导入/URL及本项目read辅助函数；新增别名、复杂拼接时补规则或跑全量。
  const list = tokens(text);
  const targets = new Set();
  const readers = new Set(['readFileSync', 'readFile']);
  // 本项目源码锁使用 const read = p => readFileSync(new URL(`../${p}`, import.meta.url))。
  for (let i = 0; i < list.length; i += 1) {
    if (list[i].value !== 'const' || list[i + 2]?.value !== '=') continue;
    const end = list.findIndex((t, j) => j > i && t.value === ';' && !t.string);
    if (list.slice(i + 3, end < 0 ? list.length : end).some(t => !t.string && t.value === 'readFileSync')) readers.add(list[i + 1].value);
  }
  for (let i = 0; i < list.length; i += 1) {
    const token = list[i];
    if (token.string) continue;
    if ((token.value === 'import' && list[i + 1]?.value !== '.') ||
        (token.value === 'export' && ['{', '*'].includes(list[i + 1]?.value))) {
      for (let j = i + 1; j < list.length && j < i + 80; j += 1) {
        if (!list[j].string && list[j].value === ';') break;
        if (!list[j].string) continue;
        const target = resolveImport(file, list[j].value);
        if (target) targets.add(target);
        break;
      }
    }
    const isURL = token.value === 'URL' && list[i - 1]?.value === 'new';
    if ((isURL || readers.has(token.value)) && list[i + 1]?.value === '(' && list[i + 2]?.string) {
      const ref = list[i + 2].value;
      if (ref.includes('${') || ref.includes('://')) continue;
      if (ref.startsWith('.')) targets.add(path.resolve(path.dirname(file), ref));
      else if (/^(src|tests|scripts|public)\//.test(ref) || ref === 'index.html') targets.add(path.resolve(root, ref));
    }
  }
  return targets;
}

export function buildScope(root = ROOT) {
  const testsDir = path.join(root, 'tests');
  const srcDir = path.join(root, 'src');
  const scriptsDir = path.join(root, 'scripts');
  const publicDir = path.join(root, 'public');
  const codeFiles = [...walk(srcDir), ...walk(testsDir), ...walk(scriptsDir)]
    .filter(f => /\.(js|mjs|css)$/.test(f));
  const publicFiles = walk(publicDir);
  const known = new Set([...codeFiles, ...publicFiles]);
  const raw = new Map(codeFiles.map(f => [f, readFileSync(f, 'utf8')]));
  const directoryReaders = new Set(codeFiles.filter(file => {
    const list = tokens(raw.get(file));
    const calls = new Set(list.filter((token, i) => !token.string && list[i + 1]?.value === '(').map(token => token.value));
    return calls.has('readdirSync') && calls.has('readFileSync');
  }));
  const deps = new Map();
  const reverse = new Map();
  for (const file of codeFiles) {
    const targets = references(file, raw.get(file), root);
    deps.set(file, targets);
    for (const target of targets) {
      if (!reverse.has(target)) reverse.set(target, new Set());
      reverse.get(target).add(file);
    }
  }
  const tests = walk(testsDir).filter(f => f.endsWith('.test.js'));
  return { root, testsDir, srcDir, scriptsDir, publicDir, codeFiles, publicFiles, known, raw, deps, reverse, tests, directoryReaders };
}

export function affectedTests(changed, { root = ROOT, graph = buildScope(root) } = {}) {
  root = graph.root;
  const selected = new Set();
  for (const input of changed) {
    const abs = path.resolve(root, input.replaceAll('\\', '/'));
    const rel = relOf(root, abs);
    if (!rel || rel.startsWith('..')) continue;
    if (isDocumentation(rel)) continue;
    const related = new Set();
    if (graph.tests.includes(abs)) related.add(abs);
    const queue = [abs];
    const seen = new Set();
    while (queue.length) {
      const current = queue.pop();
      if (seen.has(current)) continue;
      seen.add(current);
      for (const user of graph.reverse.get(current) || []) {
        if (graph.tests.includes(user)) related.add(user);
        queue.push(user);
      }
    }
    const hasDependency = related.size > 0;
    // 遍历源码目录的契约测试不声明单一文件依赖。
    for (const testFile of graph.tests) {
      if (rel.startsWith('src/') && graph.directoryReaders.has(testFile)) related.add(testFile);
    }
    // 资产改动由资产契约测试统一兜底（测试用例里通过模板字符串拼路径，普通文本匹配查不到）。
    if (rel.startsWith('public/')) {
      const assetTest = path.join(root, 'tests', 'assets.test.js');
      if (existsSync(assetTest)) related.add(assetTest);
    }
    // 每个未知改动独立兜底，不能被同批其他文件已选中的测试掩盖。
    const globalChange = isGlobalChange(rel);
    const unknownSource = rel.startsWith('src/') && !graph.known.has(abs) && !graph.reverse.has(abs);
    const uncovered = !hasDependency && !rel.startsWith('public/');
    for (const file of globalChange || unknownSource || uncovered || !related.size ? graph.tests : related) selected.add(file);
  }
  return [...selected].map(abs => relOf(root, abs)).sort();
}

const SMOKE_RULES = [
  { match: isGlobalChange, commands: ['npm run smoke', 'npm run smoke:offshore'] },
  { match: p => /^src\/game\/offshore-|^scripts\/smoke-offshore\.mjs$/.test(p), commands: ['npm run smoke:offshore'] },
  {
    match: p => /^(src\/(main|boot)\.js|index\.html|src\/styles\.css|src\/game\/(fish-school|boat|controls|game-session|gameplay|game-ui|gameplay-ui|view|quality)\.js)$/.test(p),
    commands: ['npm run smoke', 'npm run smoke:offshore'],
  },
  {
    match: p => /^(src\/game\/(eco-|fish-trails|trail-ui|auto-sail|boat-feedback|boat-model|palm-model|scene|scene-art|water|island-terrain|seabed-field|reef|lighting|atmosphere|day-night|ambient-life|wake-foam|splash-particles|render-budget|boids|audio|audio-prefs|observation-feedback)|public\/)/.test(p),
    commands: ['npm run smoke'],
  },
  { match: p => /^scripts\/smoke-(audio|layout|pilot|performance|ecology|period)\.mjs$/.test(p), commands: ['npm run smoke'] },
  { match: p => /^scripts\/browser-smoke\.mjs$/.test(p), commands: ['npm run smoke'] },
];

export function smokeSuggestions(changed) {
  const commands = [];
  for (const input of changed) {
    const p = posix(input).replaceAll('\\', '/');
    if (isDocumentation(p)) continue;
    for (const rule of SMOKE_RULES) {
      if (!rule.match(p)) continue;
      for (const command of rule.commands) if (!commands.includes(command)) commands.push(command);
    }
  }
  return commands;
}

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' });
}

export function changedFromGit(root = ROOT, base = null) {
  const comparison = base ? git(root, ['merge-base', 'HEAD', base]).trim() : 'HEAD';
  const diff = args => git(root, ['diff', '--name-only', '-z', '--relative', '--no-renames', ...args, '--', '.']).split('\0').filter(Boolean);
  const tracked = [...diff([comparison]), ...diff(['--cached']), ...diff([])];
  const untracked = git(root, ['ls-files', '-z', '--others', '--exclude-standard', '--', '.']).split('\0').filter(Boolean);
  return [...new Set([...tracked, ...untracked].map(posix))];
}

function parseArgs(argv) {
  const options = { run: false, json: false, help: false, base: null, files: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--run') options.run = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--base') {
      options.base = argv[++i];
      if (!options.base || options.base.startsWith('--')) throw new Error('--base 需要一个 Git 引用');
    }
    else if (arg.startsWith('--base=')) {
      options.base = arg.slice('--base='.length);
      if (!options.base) throw new Error('--base 需要一个 Git 引用');
    }
    else if (arg.startsWith('--')) throw new Error(`未知参数：${arg}`);
    else options.files.push(arg);
  }
  return options;
}

const USAGE = `按改动文件选择相关单元测试（默认只列出，不运行）

用法：
  npm run test:related -- [--run] [--base <ref>]
  npm run test:related -- [--run] <文件...>

选项：
  --run          运行选中的测试文件（node --test）
  --base <ref>   相对 merge-base(HEAD, ref)，含暂存/未暂存/未跟踪；默认 HEAD
  --json         输出 JSON（含 changed/tests/smoke）
  --help         显示本说明

例子：
  npm run test:related -- --run
  npm run test:related -- --base main --run
  npm run test:related -- --run src/game/offshore-loop.js
`;

function main(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(error.message);
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    console.log(USAGE);
    return;
  }
  let changed;
  try {
    changed = options.files.length ? options.files : changedFromGit(ROOT, options.base);
  } catch (error) {
    console.error(`无法计算改动文件：${error.message}`);
    process.exitCode = 2;
    return;
  }
  const graph = buildScope(ROOT);
  const tests = affectedTests(changed, { graph });
  const smoke = smokeSuggestions(changed);
  const result = { changed, tests, smoke };
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`改动文件 ${changed.length} 个${options.files.length ? '' : `（基线 ${options.base ?? 'HEAD'}）`}`);
    for (const file of changed) console.log(`  - ${file}`);
    console.log(`\n受影响单元测试 ${tests.length} 个：`);
    for (const file of tests) console.log(`  - ${file}`);
    if (changed.length && !tests.length) console.log('  （文档/草稿改动无需单测；若仓库没有测试文件，请人工确认验证方式）');
    if (smoke.length) {
      console.log('\n建议浏览器冒烟：');
      for (const command of smoke) console.log(`  - ${command}`);
    } else {
      console.log('\n无浏览器冒烟建议。');
    }
    if (tests.length) console.log(`\n运行命令：node --test ${tests.join(' ')}`);
  }
  if (options.run) {
    if (!tests.length) {
      console.log('\n没有选中的单元测试，未运行测试。');
      return;
    }
    const run = spawnSync(process.execPath, ['--test', ...tests], { cwd: ROOT, stdio: 'inherit' });
    process.exitCode = run.status ?? 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
