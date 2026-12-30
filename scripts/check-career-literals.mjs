#!/usr/bin/env node
// 远洋生涯逻辑模块“未登记数值字面量”静态检查。
// 配置表（src/career/config/ 与 config.js）及表现层（app.js、sea-view.js）不在扫描范围；
// 逻辑模块里的数字必须通过 CONFIG 读取，仅允许下方显式登记的结构性常量。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const SCANNED_FILES = Object.freeze([
  'src/career/simulation.js',
  'src/career/helm.js',
  'src/career/gear-controls.js',
  'src/career/map-coords.js',
]);

// 结构性常量：百分比刻度、布尔/序号、PRNG 哈希与 uint32 位移等，不承担玩法参数含义。
// simulation.js：0/1/2 基础序号与份额；15/16/32 与四个 32 位哈希值为 PRNG 混合与 uint32 归一化；
// 0xffffffff 为 uint32 最大值；24 为一日小时数（clock 取模）；11/23/31/59 为独立随机流通道号；100 为百分比刻度。
// helm.js：0/1 为停止与加速度基准。gear-controls.js：0/1/2 为进度边界与隔点抽样步长。
// map-coords.js：0/1 为 MAP_A waypoints 末点数组取值下标。
export const ALLOWED_LITERALS = Object.freeze({
  'src/career/simulation.js': Object.freeze([
    0, 1, 2, 11, 15, 16, 23, 24, 31, 32, 59, 100,
    0x9e3779b9, 0x85ebca6b, 0x7feb352d, 0x846ca68b, 0xffffffff,
  ]),
  'src/career/helm.js': Object.freeze([0, 1]),
  'src/career/gear-controls.js': Object.freeze([0, 1, 2]),
  'src/career/map-coords.js': Object.freeze([0, 1]),
});

const isDigitStart = ch => ch >= '0' && ch <= '9';
const isIdent = ch => /[A-Za-z0-9_$]/.test(ch);

// 返回源码中所有不在注释、字符串、模板字面量文本里的数值字面量（模板 ${} 内的表达式会继续扫描）。
// 扫描范围内的逻辑模块不使用正则字面量；如未来引入需先扩展分词器。
export function scanSource(source) {
  const found = [];
  let i = 0;
  let line = 1;
  const advance = () => {
    const ch = source[i++];
    if (ch === '\n') line += 1;
    return ch;
  };
  const skipLineComment = () => { while (i < source.length && source[i] !== '\n') advance(); };
  const skipBlockComment = () => {
    advance();
    advance();
    while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) advance();
    if (i < source.length) { advance(); advance(); }
  };
  const skipQuoted = quote => {
    advance();
    while (i < source.length) {
      const ch = advance();
      if (ch === '\\') { if (i < source.length) advance(); } else if (ch === quote) break;
    }
  };
  const numberAt = () => {
    const match = /^(?:0[xX][0-9a-fA-F]+|(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?)/.exec(source.slice(i));
    if (!match) return false;
    const raw = match[0];
    const startLine = line;
    for (let k = 0; k < raw.length; k++) advance();
    found.push({ raw, value: Number(raw), line: startLine });
    return true;
  };
  function skipTemplate() {
    advance();
    while (i < source.length) {
      const ch = source[i];
      if (ch === '\\') { advance(); if (i < source.length) advance(); continue; }
      if (ch === '`') { advance(); return; }
      if (ch === '$' && source[i + 1] === '{') { advance(); advance(); scanExpression(); continue; }
      advance();
    }
  }
  function scanExpression() {
    let depth = 1;
    while (i < source.length) {
      const ch = source[i];
      if (ch === '/' && source[i + 1] === '/') { skipLineComment(); continue; }
      if (ch === '/' && source[i + 1] === '*') { skipBlockComment(); continue; }
      if (ch === "'" || ch === '"') { skipQuoted(ch); continue; }
      if (ch === '`') { skipTemplate(); continue; }
      if (ch === '{') { depth += 1; advance(); continue; }
      if (ch === '}') {
        depth -= 1;
        advance();
        if (depth === 0) return;
        continue;
      }
      if ((isDigitStart(ch) || (ch === '.' && isDigitStart(source[i + 1] ?? ''))) && !isIdent(source[i - 1] ?? '')) {
        if (numberAt()) continue;
      }
      advance();
    }
  }
  while (i < source.length) {
    const ch = source[i];
    if (ch === '/' && source[i + 1] === '/') { skipLineComment(); continue; }
    if (ch === '/' && source[i + 1] === '*') { skipBlockComment(); continue; }
    if (ch === "'" || ch === '"') { skipQuoted(ch); continue; }
    if (ch === '`') { skipTemplate(); continue; }
    if ((isDigitStart(ch) || (ch === '.' && isDigitStart(source[i + 1] ?? ''))) && !isIdent(source[i - 1] ?? '')) {
      if (numberAt()) continue;
    }
    advance();
  }
  return found;
}

export function verifySource(file, source, allowed = ALLOWED_LITERALS) {
  const allowedValues = new Set(allowed[file] ?? []);
  return scanSource(source).filter(token => !allowedValues.has(token.value));
}

export function checkCareerLiterals({ root = ROOT, files = SCANNED_FILES, allowed = ALLOWED_LITERALS } = {}) {
  const violations = [];
  for (const file of files) {
    const source = readFileSync(path.join(root, file), 'utf8');
    for (const token of verifySource(file, source, allowed)) violations.push({ file, ...token });
  }
  return { ok: violations.length === 0, violations };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { ok, violations } = checkCareerLiterals();
  if (!ok) {
    for (const v of violations) console.error(`${v.file}:${v.line} 未登记数值字面量 ${v.raw}`);
    console.error(`发现 ${violations.length} 处未登记的数值字面量；请改用 CONFIG 参数或显式登记结构性常量。`);
    process.exitCode = 1;
  } else {
    console.log(`远洋生涯逻辑模块数值字面量检查通过（${SCANNED_FILES.length} 个文件）。`);
  }
}
