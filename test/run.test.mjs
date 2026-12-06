import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { run as runMain } from '../src/main.mjs';

const logs = [];
const run = (e) => runMain(e, { log: (l) => logs.push(l) });

/** Fake GitHub API: PR files over two pages, comments kept in memory. */
function fakeGitHub() {
	const comments = [];
	const calls = [];
	const blobAuth = [];
	const state = { artifacts: true };
	const server = http.createServer((req, res) => {
		let body = '';
		req.on('data', (c) => (body += c));
		req.on('end', () => {
			calls.push(`${req.method} ${req.url}`);
			const send = (status, data, headers = {}) => {
				res.writeHead(status, { 'content-type': 'application/json', ...headers });
				res.end(JSON.stringify(data));
			};
			const base = `http://127.0.0.1:${server.address().port}`;
			if (req.url === '/repos/o/r/pulls/7/files?per_page=100') {
				return send(
					200,
					[{ filename: 'src/a.js', status: 'modified', additions: 3, deletions: 0, patch: '@@ -1,2 +1,5 @@\n one\n+two // TODO: tidy\n+three\n+four\n five' }],
					{ link: `<${base}/repos/o/r/pulls/7/files?per_page=100&page=2>; rel="next"` },
				);
			}
			if (req.url === '/repos/o/r/pulls/7/files?per_page=100&page=2') {
				return send(200, [{ filename: 'README.md', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-a\n+b' }]);
			}
			if (req.url === '/repos/o/r/actions/artifacts?name=gnomon-baseline-default&per_page=100') {
				if (state.artifacts === 'denied') return send(403, { message: 'Resource not accessible by integration' });
				if (!state.artifacts) return send(200, { artifacts: [] });
				return send(200, {
					artifacts: [
						{ expired: false, workflow_run: { head_branch: 'feature', head_sha: 'e'.repeat(40) }, archive_download_url: `${base}/dl/0` },
						{ expired: false, workflow_run: { head_branch: 'master', head_sha: 'd'.repeat(40) }, archive_download_url: `${base}/dl/1` },
					],
				});
			}
			if (req.url === '/dl/1') {
				res.writeHead(302, { location: `${base}/blob/1` });
				return res.end();
			}
			if (req.url === '/blob/1') {
				blobAuth.push(req.headers.authorization);
				res.writeHead(200, { 'content-type': 'application/zip' });
				return res.end(fs.readFileSync(new URL('./fixtures/baseline.zip', import.meta.url)));
			}
			if (req.method === 'GET' && req.url.startsWith('/repos/o/r/issues/7/comments')) return send(200, comments);
			if (req.method === 'POST' && req.url === '/repos/o/r/issues/7/comments') {
				const c = { id: 99, html_url: 'https://example/c/99', body: JSON.parse(body).body };
				comments.push(c);
				return send(201, c);
			}
			if (req.method === 'PATCH' && req.url === '/repos/o/r/issues/comments/99') {
				comments[0].body = JSON.parse(body).body;
				return send(200, comments[0]);
			}
			send(404, { message: 'not found' });
		});
	});
	return { server, comments, calls, blobAuth, state };
}

let ws;
let gh;
let apiUrl;

before(async () => {
	ws = fs.mkdtempSync(path.join(os.tmpdir(), 'gnomon-'));
	fs.mkdirSync(path.join(ws, 'src'));
	fs.mkdirSync(path.join(ws, 'coverage'));
	fs.mkdirSync(path.join(ws, 'dist'));
	fs.writeFileSync(path.join(ws, 'src/a.js'), 'one\ntwo\nthree\nfour\nfive\n');
	fs.writeFileSync(path.join(ws, 'dist/app.js'), 'x'.repeat(5000));
	// Absolute SF path, as node --test and coverage.py write them.
	fs.writeFileSync(
		path.join(ws, 'coverage/lcov.info'),
		`SF:${path.join(ws, 'src/a.js')}\nDA:1,1\nDA:2,1\nDA:3,0\nDA:4,0\nDA:5,1\nend_of_record\n`,
	);
	fs.writeFileSync(
		path.join(ws, 'junit.xml'),
		'<testsuites time="1.5"><testsuite><testcase name="a"/><testcase name="b"><skipped/></testcase></testsuite></testsuites>',
	);
	gh = fakeGitHub();
	await new Promise((r) => gh.server.listen(0, '127.0.0.1', r));
	apiUrl = `http://127.0.0.1:${gh.server.address().port}`;
});

after(() => {
	gh.server.close();
	fs.rmSync(ws, { recursive: true, force: true });
});

function env(eventName, event, extra = {}) {
	const eventPath = path.join(ws, `${eventName}.json`);
	fs.writeFileSync(eventPath, JSON.stringify(event));
	for (const f of ['summary.md', 'output.txt']) fs.writeFileSync(path.join(ws, f), '');
	return {
		GITHUB_WORKSPACE: ws,
		GITHUB_EVENT_NAME: eventName,
		GITHUB_EVENT_PATH: eventPath,
		GITHUB_REPOSITORY: 'o/r',
		GITHUB_API_URL: apiUrl,
		GITHUB_SERVER_URL: 'https://github.com',
		GITHUB_SHA: 'b'.repeat(40),
		GITHUB_REF_NAME: 'master',
		GITHUB_STEP_SUMMARY: path.join(ws, 'summary.md'),
		GITHUB_OUTPUT: path.join(ws, 'output.txt'),
		GNOMON_TOKEN: 't',
		GNOMON_COVERAGE: 'coverage/**/lcov.info',
		GNOMON_TEST_RESULTS: 'junit.xml',
		GNOMON_SIZE: 'bundle=dist',
		GNOMON_BASELINE_DIR: path.join(ws, 'baseline'),
		...extra,
	};
}

const prEvent = { pull_request: { number: 7, base: { sha: 'a'.repeat(40), ref: 'master' }, head: { sha: 'c'.repeat(40) } } };

test('push to the default branch writes a baseline and asks to save it', async () => {
	const code = await run(env('push', { repository: { default_branch: 'master' } }, { GITHUB_REF: 'refs/heads/master' }));
	assert.equal(code, 0);
	const snap = JSON.parse(fs.readFileSync(path.join(ws, 'baseline/snapshot.json'), 'utf8'));
	assert.equal(snap.sha, 'b'.repeat(40));
	assert.deepEqual([snap.coverage.covered, snap.coverage.total], [3, 5]);
	assert.equal(snap.sizes[0].bytes, 5000);
	assert.match(fs.readFileSync(path.join(ws, 'summary.md'), 'utf8'), /Line coverage: 60\.00%/);
	assert.match(fs.readFileSync(path.join(ws, 'output.txt'), 'utf8'), /^save=true$/m);
});

test('push to another branch does not ask to save', async () => {
	await run(env('push', { repository: { default_branch: 'master' } }, { GITHUB_REF: 'refs/heads/feature', GNOMON_BASELINE_DIR: path.join(ws, 'other') }));
	assert.match(fs.readFileSync(path.join(ws, 'output.txt'), 'utf8'), /^save=false$/m);
});

test('PR compares with the baseline and creates, then updates, one comment', async () => {
	// Pretend the PR added a test and grew the bundle.
	fs.writeFileSync(path.join(ws, 'src/a.js'), 'one\ntwo\nthree\nfour\nfive\n');
	fs.writeFileSync(
		path.join(ws, 'coverage/lcov.info'),
		`SF:${path.join(ws, 'src/a.js')}\nDA:1,1\nDA:2,1\nDA:3,1\nDA:4,0\nDA:5,1\nend_of_record\n`,
	);
	fs.writeFileSync(path.join(ws, 'dist/app.js'), 'x'.repeat(6024));

	assert.equal(await run(env('pull_request', prEvent)), 0);
	assert.equal(gh.comments.length, 1);
	const body = gh.comments[0].body;
	assert.match(body, /<!-- gnomon:default -->/);
	assert.match(body, /\| Line coverage \| 80\.00% \(4 \/ 5\) \| 60\.00% \| \+20\.00 pp ▲ \|/);
	assert.match(body, /\| Changed lines covered \| 66\.7% \(2 \/ 3\)/);
	assert.match(body, /\| Tests \| 1 passed, 1 skipped \| 1 passed, 1 skipped \| no change \|/);
	assert.match(body, /\| Size `bundle` \| 5\.9 KB .*\+1\.0 KB ▲ \(\+20\.5%\)/);
	assert.match(body, /\| Diff \| 2 files, \+4 \/ −1 \|/);
	assert.match(body, /\[L4\]\(https:\/\/github\.com\/o\/r\/blob\/c{40}\/src\/a\.js#L4\)/);
	assert.match(body, /src\/a\.js:2`\]\(.*#L2\) `two \/\/ TODO: tidy`/);
	assert.match(body, /not this PR's base/);
	assert.match(fs.readFileSync(path.join(ws, 'output.txt'), 'utf8'), /coverage-delta=20\.00\nchanged-coverage=66\.67/);

	assert.equal(await run(env('pull_request', prEvent)), 0);
	assert.equal(gh.comments.length, 1, 'second run edits the same comment');
	assert.ok(gh.calls.includes('PATCH /repos/o/r/issues/comments/99'));
});

test('thresholds fail the step but still report', async () => {
	const code = await run(env('pull_request', prEvent, { GNOMON_FAIL_UNDER_CHANGED: '90' }));
	assert.equal(code, 1);
	assert.match(gh.comments[0].body, /\[!CAUTION\][\s\S]*66\.7%, below the required 90%/);
});

test('without a cached baseline, the newest artifact from the base branch is used', async () => {
	fs.rmSync(path.join(ws, 'baseline'), { recursive: true });
	assert.equal(await run(env('pull_request', prEvent, { GNOMON_COMMENT: 'false' })), 0);
	const summary = fs.readFileSync(path.join(ws, 'summary.md'), 'utf8');
	assert.match(summary, /\| Line coverage \| 80\.00% \(4 \/ 5\) \| 20\.00% \| \+60\.00 pp ▲ \|/);
	assert.match(summary, /latest baseline on `master` \(`ddddddd`\)/);
	assert.deepEqual(gh.blobAuth, [undefined], 'the token is not sent to blob storage');
});

test('no baseline and missing inputs degrade to notes and warnings', async () => {
	gh.state.artifacts = false;
	const code = await run(env('pull_request', prEvent, { GNOMON_COVERAGE: 'nothing/*.info', GNOMON_COMMENT: 'false' }));
	assert.equal(code, 0);
	const summary = fs.readFileSync(path.join(ws, 'summary.md'), 'utf8');
	assert.match(summary, /No baseline for `master` yet/);
	assert.doesNotMatch(summary, /Line coverage/);
	assert.match(summary, /\| Tests \| 1 passed, 1 skipped \| — \| — \|/);
});

test('a token without actions: read gets a clear warning, not a failure', async () => {
	gh.state.artifacts = 'denied';
	logs.length = 0;
	assert.equal(await run(env('pull_request', prEvent, { GNOMON_COMMENT: 'false' })), 0);
	assert.ok(logs.some((l) => l.includes('give the job `permissions: actions: read`')));
	assert.match(fs.readFileSync(path.join(ws, 'summary.md'), 'utf8'), /No baseline for `master` yet/);
});
