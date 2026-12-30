import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT, affectedTests, buildScope, changedFromGit, smokeSuggestions } from '../scripts/test-scope.mjs';

const scope = buildScope();

function fixture(files) {
  const directory = path.join(ROOT, '.draft', 'current', 'test-scope-fixtures');
  mkdirSync(directory, { recursive: true });
  const root = mkdtempSync(path.join(directory, 'scope-'));
  const write = (name, text) => {
    const target = path.join(root, name);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
  };
  for (const [name, text] of Object.entries(files)) write(name, text);
  // 留存草稿供排查，遵守临时文件不永久删除的约定。
  return { root, write };
}

const modules = {
  'src/leaf.js': 'export const value = 1;',
  'src/middle.js': "export { value } from './leaf.js';",
  'src/entry.js': "import { value } from './middle.js'; export default value;",
  'tests/direct.test.js': "import '../src/leaf.js';",
  'tests/transitive.test.js': "import '../src/entry.js';",
  'tests/unrelated.test.js': 'export const unrelated = true;',
};

test('真实仓库：远海模块选中直接测试，且路径示例不使选测脚本测试自选', () => {
  const tests = affectedTests(['src/game/offshore-loop.js'], { graph: scope });
  assert.ok(tests.includes('tests/offshore-loop.test.js'));
  assert.ok(tests.includes('tests/offshore-fuel.test.js'));
  assert.ok(!tests.includes('tests/audio-prefs.test.js'));
  assert.ok(!tests.includes('tests/test-scope.test.js'));
});

test('真实仓库：主循环源码锁、读取辅助函数与目录契约均被关联', () => {
  const tests = affectedTests(['src/main.js'], { graph: scope });
  for (const expected of ['game-flow-source', 'offshore-flow', 'audio-integration', 'lighting']) {
    assert.ok(tests.includes(`tests/${expected}.test.js`), expected);
  }
  assert.ok(!tests.includes('tests/quality.test.js'));
  assert.ok(!tests.includes('tests/test-scope.test.js'));
});

test('真实仓库：测试自身、smoke导入关系和公开资产契约', () => {
  assert.deepEqual(affectedTests(['tests/audio-prefs.test.js'], { graph: scope }), ['tests/audio-prefs.test.js']);
  assert.ok(affectedTests(['scripts/smoke-period.mjs'], { graph: scope }).includes('tests/eco-period-smoke.test.js'));
  assert.ok(affectedTests(['public/models/fish/prototype-colorful-round.glb'], { graph: scope }).includes('tests/assets.test.js'));
  assert.deepEqual(affectedTests(['docs/reports/OFFSHORE-LOOP-01/交付报告.md'], { graph: scope }), []);
});

test('fixture：直接导入、传递重导出、动态导入、测试辅助文件和循环依赖', () => {
  const { root } = fixture({ ...modules,
    'tests/helper.js': "import '../src/leaf.js'; import './cycle.js';",
    'tests/cycle.js': "import './helper.js';",
    'tests/helper-user.test.js': "import './helper.js';",
    'tests/dynamic.test.js': "await import('../src/leaf.js');",
  });
  assert.deepEqual(affectedTests(['src/leaf.js'], { root }), [
    'tests/direct.test.js', 'tests/dynamic.test.js', 'tests/helper-user.test.js', 'tests/transitive.test.js',
  ]);
});

test('fixture：读取源码的URL和read辅助函数建立边，字符串/注释内示例不建立边', () => {
  const { root } = fixture({ ...modules,
    'tests/source.test.js': "import { readFileSync } from 'node:fs'; const source = readFileSync(new URL('../src/leaf.js', import.meta.url));",
    'tests/reader.test.js': "import { readFileSync } from 'node:fs'; const read = p => readFileSync(new URL(`../${p}`, import.meta.url)); read('src/leaf.js');",
    'tests/example.test.js': '// import "../src/leaf.js";\nconst sample = "import \'../src/leaf.js\'";\nconst name = "src/leaf.js";',
  });
  const tests = affectedTests(['src/leaf.js'], { root });
  assert.ok(tests.includes('tests/source.test.js'));
  assert.ok(tests.includes('tests/reader.test.js'));
  assert.ok(!tests.includes('tests/example.test.js'));
});

test('fixture：删除源码保留导入者和源码锁的反向边', () => {
  const { root } = fixture({
    'tests/deleted.test.js': "import '../src/deleted.js';",
    'tests/source.test.js': "readFileSync(new URL('../src/deleted.js', import.meta.url));",
    'tests/other.test.js': '',
  });
  assert.deepEqual(affectedTests(['src/deleted.js'], { root }), ['tests/deleted.test.js', 'tests/source.test.js']);
  assert.deepEqual(affectedTests(['src/gone.js'], { root }), ['tests/deleted.test.js', 'tests/other.test.js', 'tests/source.test.js']);
});

test('fixture：package/lock/config、未知源码和无覆盖文件独立全量兜底', () => {
  const { root } = fixture({ ...modules, 'src/orphan.js': 'export const orphan = 1;' });
  const graph = buildScope(root);
  const all = ['tests/direct.test.js', 'tests/transitive.test.js', 'tests/unrelated.test.js'];
  for (const name of ['package.json', 'package-lock.json', 'pnpm-lock.yaml', 'vite.config.js', '.npmrc', 'config/custom.json', 'src/new.js', 'src/orphan.js', 'tools/unknown.mjs']) {
    assert.deepEqual(affectedTests(['src/leaf.js', name], { graph }), all, name);
  }
  assert.deepEqual(affectedTests(['docs/package.json', '.draft/example.js', 'README.md'], { graph }), []);
});

test('fixture：目录扫描测试不能遮住已知孤立源码的覆盖缺口', () => {
  const { root } = fixture({ ...modules,
    'src/orphan.js': 'export const orphan = 1;',
    'tests/directory.test.js': "readdirSync('src'); readFileSync(file);",
  });
  const graph = buildScope(root);
  assert.equal(affectedTests(['src/orphan.js'], { graph }).length, graph.tests.length);
});

test('Git：中文、空格、暂存/未暂存/未跟踪、删除与merge-base均正确，子目录路径相对项目', () => {
  const { root, write } = fixture({
    'project/暂存 空格.js': 'old',
    'project/未暂存.js': 'old',
    'project/删除.js': 'old',
    'project/暂存后还原.js': 'old',
    'outside.js': 'old',
  });
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '--quiet');
  git('add', '.');
  const commit = message => {
    const tree = git('write-tree');
    const hash = git('-c', 'user.name=fixture', '-c', 'user.email=fixture@localhost', 'commit-tree', tree,
      ...(message === 'initial' ? [] : ['-p', 'HEAD']), '-m', message);
    git('update-ref', 'HEAD', hash);
    return hash;
  };
  const initial = commit('initial');
  write('project/分支改动.js', 'branch'); git('add', '.'); commit('branch');
  // 构造分叉的另一条引用；仅fixture内部写对象/引用，不切换真实项目分支。
  const otherTree = git('write-tree');
  const other = git('-c', 'user.name=fixture', '-c', 'user.email=fixture@localhost', 'commit-tree', otherTree, '-p', initial, '-m', 'other');
  git('update-ref', 'refs/heads/comparison', other);
  write('project/暂存 空格.js', 'staged');
  write('project/暂存后还原.js', 'staged'); git('add', '.');
  write('project/暂存后还原.js', 'old');
  write('project/未暂存.js', 'working');
  git('update-index', '--force-remove', 'project/删除.js');
  write('project/未跟踪 中文.js', 'new');
  write('outside.js', 'outside changed');
  const project = path.join(root, 'project');
  assert.deepEqual(changedFromGit(project).sort(), ['删除.js', '暂存 空格.js', '暂存后还原.js', '未暂存.js', '未跟踪 中文.js'].sort());
  assert.deepEqual(changedFromGit(project, 'comparison').sort(), ['分支改动.js', '删除.js', '暂存 空格.js', '暂存后还原.js', '未暂存.js', '未跟踪 中文.js'].sort());
});

test('冒烟建议按影响面给出对应命令', () => {
  assert.deepEqual(smokeSuggestions(['src/game/offshore-loop.js']), ['npm run smoke:offshore']);
  assert.ok(smokeSuggestions(['src/game/audio.js']).includes('npm run smoke'));
  assert.deepEqual(smokeSuggestions(['src/game/boat.js']), ['npm run smoke', 'npm run smoke:offshore']);
  assert.deepEqual(smokeSuggestions(['docs/reports/OFFSHORE-LOOP-01/交付报告.md']), []);
});

test('依赖配置与启动入口建议完整冒烟，文档配置样例不触发', () => {
  const full = ['npm run smoke', 'npm run smoke:offshore'];
  for (const file of ['package.json', 'package-lock.json', 'pnpm-lock.yaml', 'vite.config.js', 'config/custom.json', '.npmrc', 'src/boot.js']) {
    assert.deepEqual(smokeSuggestions([file]), full, file);
  }
  assert.deepEqual(smokeSuggestions(['package.json', 'vite.config.js', 'src/boot.js']), full);
  assert.deepEqual(smokeSuggestions(['docs/vite.config.js', '.draft/package.json', 'config-guide.md']), []);
});
