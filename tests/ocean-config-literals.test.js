import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIG_DOMAINS, CONFIG, PARAMETERS, validateConfig } from '../src/career/config.js';
import { ALLOWED_LITERALS, SCANNED_FILES, checkCareerLiterals, scanSource, verifySource } from '../scripts/check-career-literals.mjs';

test('逻辑模块不存在未登记的数值字面量', () => {
  const { ok, violations } = checkCareerLiterals();
  assert.equal(ok, true, JSON.stringify(violations));
  for (const file of SCANNED_FILES) assert.ok(Object.hasOwn(ALLOWED_LITERALS, file), `缺少字面量白名单：${file}`);
});

test('字面量扫描忽略注释与字符串，但保留模板表达式中的数字', () => {
  const source = [
    '// 注释里的 999 不算',
    'const a = "字符串 777";',
    'const b = `文本 555 ${a + 42} 尾巴 888`;',
    'const c = \'转义 \\\' 333\';',
    'const d = 1.5e2 + 0x10;',
    'const crew = `crew-${1 + 2}`;',
  ].join('\n');
  assert.deepEqual(scanSource(source).map(token => token.value), [42, 150, 16, 1, 2]);
  const violations = verifySource('fixture.js', source, { 'fixture.js': [1, 2] });
  assert.deepEqual(violations.map(v => v.raw), ['42', '1.5e2', '0x10']);
  assert.equal(verifySource('fixture.js', 'const x = 1 + 2;', { 'fixture.js': [1, 2] }).length, 0);
});

test('字面量扫描能区分标识符内数字并给出行号', () => {
  const source = 'const crew1 = 3;\nconst y = crew1 + 4;';
  const tokens = scanSource(source);
  assert.deepEqual(tokens.map(token => [token.raw, token.line]), [['3', 1], ['4', 2]]);
});

test('配置表每行字段完整、领域覆盖全部玩法且与 CONFIG 一一对应', () => {
  const requiredDomains = ['regions', 'supplies', 'economy', 'upgrade', 'ship', 'weather', 'crew', 'grounds', 'species', 'gear', 'navigation', 'initial'];
  assert.deepEqual(Object.keys(CONFIG_DOMAINS).sort(), requiredDomains.slice().sort());
  const ids = new Set();
  for (const [domain, rows] of Object.entries(CONFIG_DOMAINS)) {
    assert.ok(rows.length > 0, `${domain} 领域为空`);
    for (const row of rows) {
      assert.equal(row.domain, domain, `${row.id} 领域标记不一致`);
      assert.ok(typeof row.id === 'string' && row.id.length > 0);
      assert.ok(Number.isFinite(row.value), `${row.id} 数值无效`);
      assert.ok(typeof row.unit === 'string' && row.unit.length > 0, `${row.id} 缺少单位`);
      assert.ok(row.sourceType && typeof row.sourceNote === 'string' && row.sourceNote.length > 0, `${row.id} 缺少来源`);
      assert.ok(Number.isFinite(row.range?.min) && Number.isFinite(row.range?.max) && Number.isFinite(row.range?.step), `${row.id} 缺少范围`);
      assert.ok(row.value >= row.range.min && row.value <= row.range.max, `${row.id} 默认值越界`);
      assert.ok(!ids.has(row.id), `重复参数 id：${row.id}`);
      ids.add(row.id);
      assert.equal(CONFIG[row.id], row.value);
    }
  }
  assert.equal(ids.size, PARAMETERS.length);
  assert.equal(Object.keys(CONFIG).length, PARAMETERS.length);
  assert.equal(validateConfig(CONFIG), true);
});
