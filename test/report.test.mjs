import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fmtBytes, ranges, render } from '../src/report.mjs';

test('ranges groups consecutive lines', () => {
	assert.deepEqual(ranges([9, 3, 5, 4]), [
		[3, 5],
		[9, 9],
	]);
});

test('fmtBytes picks a unit', () => {
	assert.equal(fmtBytes(512), '512 B');
	assert.equal(fmtBytes(2048), '2.0 KB');
	assert.equal(fmtBytes(3 * 1024 * 1024), '3.00 MB');
});

test('render escapes pipes and backticks and names a non-default id', () => {
	const body = render({
		id: 'web',
		head: { coverage: null, tests: null, sizes: [{ label: 'a|b', files: 1, bytes: 10, gzip: 5 }] },
		base: null,
		baseSha: 'a'.repeat(40),
		baseRef: 'master',
		changed: null,
		diff: null,
		todos: [{ file: 'x.ts', line: 1, text: 'const s = `TODO`' }],
		blobUrl: 'https://github.com/o/r/blob/c',
		failures: [],
		notes: [],
	});
	assert.match(body, /^<!-- gnomon:web -->\n### Gnomon report · web/);
	assert.match(body, /Size `a\\\|b`/);
	assert.match(body, /`` const s = `TODO` ``/);
});
