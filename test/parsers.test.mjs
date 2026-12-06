import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { changedLines, parseCobertura, parseLcov, resolvePath, summarize } from '../src/coverage.mjs';
import { addedLines, diffStats, findTodos } from '../src/diff.mjs';
import { globToRegExp } from '../src/glob.mjs';
import { mergeTests, parseTestResults } from '../src/tests.mjs';

const fixture = (name) => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

test('flutter lcov: package-relative paths and line hits', () => {
	const records = parseLcov(fixture('flutter-lcov.info'));
	assert.deepEqual(
		records.map((r) => r.file),
		['lib/src/module_a.dart', 'lib/src/module_b.dart', 'lib/src/module_c.dart', 'lib/src/module_d.dart'],
	);
	assert.equal(records[0].lines.get(8), 2);
});

test('pytest cobertura: filenames resolve against <source>, empty classes kept', () => {
	const records = parseCobertura(fixture('pytest-cobertura.xml'));
	const calc = records.find((r) => r.file === 'calc.py');
	assert.ok(calc);
	assert.equal(calc.candidates[0], '/home/runner/work/app/app/pkg/calc.py');
	assert.deepEqual([...calc.lines], [[1, 1], [2, 1], [5, 1], [6, 0], [7, 0], [8, 0]]);
});

test('cobertura: method-level lines are not double counted', () => {
	const xml = `<coverage><sources><source>/src</source></sources><packages><package><classes>
	<class filename="a.js"><methods><method><lines><line number="1" hits="5"/></lines></method></methods>
	<lines><line number="1" hits="5"/><line number="2" hits="0"/></lines></class></classes></package></packages></coverage>`;
	const [rec] = parseCobertura(xml);
	assert.deepEqual([...rec.lines], [[1, 5], [2, 0]]);
});

test('resolvePath: absolute inside repo, package-relative, foreign absolute', () => {
	const root = '/repo';
	const files = new Set(['/repo/packages/web/src/a.ts', '/repo/pkg/calc.py']);
	const exists = (p) => files.has(p);
	assert.equal(resolvePath('/repo/pkg/calc.py', '/repo/coverage', root, exists), 'pkg/calc.py');
	assert.equal(resolvePath('src/a.ts', '/repo/packages/web/coverage', root, exists), 'packages/web/src/a.ts');
	assert.equal(resolvePath('/app/pkg/calc.py', '/repo', root, exists), 'pkg/calc.py');
	assert.equal(resolvePath('nope.ts', '/repo/coverage', root, exists), null);
});

test('junit: vitest and pytest counts and duration', () => {
	const vitest = parseTestResults(fixture('vitest-junit.xml'));
	assert.deepEqual({ ...vitest, duration: Math.round(vitest.duration * 1000) }, { total: 22, passed: 22, failed: 0, skipped: 0, duration: 41 });
	const pytest = parseTestResults(fixture('pytest-junit.xml'));
	assert.deepEqual(pytest, { total: 3, passed: 1, failed: 1, skipped: 1, duration: 0.024 });
});

test('dart json reporter: hidden loading tests are excluded', () => {
	const t = parseTestResults(fixture('flutter-results.json'));
	assert.equal(t.total, 59);
	assert.equal(t.passed, 59);
	assert.ok(t.duration > 0);
	assert.equal(mergeTests([t, t]).total, 118);
});

test('addedLines numbers lines in the new file', () => {
	const patch = '@@ -1,3 +1,4 @@\n a\n-b\n+B\n+C\n c\n@@ -10,2 +11,3 @@\n x\n+y\n\\ No newline at end of file';
	assert.deepEqual(addedLines(patch), [
		{ line: 2, text: 'B' },
		{ line: 3, text: 'C' },
		{ line: 12, text: 'y' },
	]);
});

test('changedLines counts only executable added lines in covered files', () => {
	const cov = new Map([['src/a.ts', new Map([[2, 1], [3, 0], [4, 0]])]]);
	const r = changedLines(cov, [
		{ file: 'src/a.ts', added: [1, 2, 3] },
		{ file: 'README.md', added: [1] },
	]);
	assert.deepEqual(r, { covered: 1, total: 2, files: [{ file: 'src/a.ts', covered: 1, total: 2, uncovered: [3] }] });
	assert.deepEqual(summarize(cov), { covered: 1, total: 3, files: { 'src/a.ts': { covered: 1, total: 3 } } });
});

test('diffStats and TODOs', () => {
	const files = [
		{ filename: 'a.ts', status: 'modified', additions: 2, deletions: 1, patch: '@@ -1 +1,2 @@\n-x\n+// TODO: later\n+ok' },
		{ filename: 'big.json', status: 'added', additions: 9000, deletions: 0 },
	];
	assert.deepEqual(diffStats(files), { files: 2, additions: 9002, deletions: 1, truncated: true });
	assert.deepEqual(findTodos(files, /\bTODO\b/), [{ file: 'a.ts', line: 1, text: '// TODO: later' }]);
});

test('globToRegExp', () => {
	assert.ok(globToRegExp('**/lcov.info').test('lcov.info'));
	assert.ok(globToRegExp('**/lcov.info').test('packages/a/coverage/lcov.info'));
	assert.ok(globToRegExp('dist/*.js').test('dist/app.js'));
	assert.ok(!globToRegExp('dist/*.js').test('dist/sub/app.js'));
});

test('junit: a ">" inside an attribute does not end the tag', () => {
	const xml = '<testsuites><testcase name="a &lt;b> c" time="1"/><testcase name="d"><failure message="x > y"/></testcase></testsuites>';
	assert.deepEqual(parseTestResults(xml), { total: 2, passed: 1, failed: 1, skipped: 0, duration: 1 });
});

test('expand follows symlinked directories (kcov output) without looping', async () => {
	const { expand } = await import('../src/glob.mjs');
	const os = await import('node:os');
	const path = await import('node:path');
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-glob-'));
	fs.mkdirSync(path.join(root, 'kcov-out/mod.123'), { recursive: true });
	fs.writeFileSync(path.join(root, 'kcov-out/mod.123/cobertura.xml'), '<coverage/>');
	fs.symlinkSync('mod.123', path.join(root, 'kcov-out/coverage-mod'));
	fs.symlinkSync('..', path.join(root, 'kcov-out/mod.123/loop'));
	// A link and its target are one directory: listed once, so a report is not merged twice.
	const found = expand(['kcov-out/**/cobertura.xml'], root);
	assert.equal(found.length, 1);
	assert.match(found[0], /^kcov-out\/(coverage-mod|mod\.123)\/cobertura\.xml$/);
	fs.rmSync(path.join(root, 'kcov-out/mod.123'), { recursive: true });
	fs.mkdirSync(path.join(root, 'real/mod'), { recursive: true });
	fs.writeFileSync(path.join(root, 'real/mod/cobertura.xml'), '<coverage/>');
	fs.rmSync(path.join(root, 'kcov-out/coverage-mod'));
	fs.symlinkSync(path.join(root, 'real/mod'), path.join(root, 'kcov-out/coverage-mod'));
	assert.deepEqual(expand(['kcov-out/**/cobertura.xml'], root), ['kcov-out/coverage-mod/cobertura.xml']);
	fs.rmSync(root, { recursive: true, force: true });
});
