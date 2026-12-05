// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { changedLines, loadCoverage, summarize } from './coverage.mjs';
import { addedLines, diffStats, findTodos } from './diff.mjs';
import { client, GitHubError } from './github.mjs';
import { expand, lines } from './glob.mjs';
import { marker, pct, render, renderSnapshot } from './report.mjs';
import { measure } from './size.mjs';
import { mergeTests, parseTestResults } from './tests.mjs';
import { unzip } from './zip.mjs';

/** @typedef {import('./report.mjs').Measurements} Measurements */
/** @typedef {import('./report.mjs').Snapshot} Snapshot */

const SNAPSHOT_FILE = 'snapshot.json';
const SNAPSHOT_VERSION = 1;

let log = console.log;

/** @param {string} msg */
const warn = (msg) => log(`::warning title=Gnomon::${msg.replace(/\r?\n/g, '%0A')}`);

/** @param {string | undefined} file @param {string} text */
function append(file, text) {
	if (file) fs.appendFileSync(file, `${text}\n`);
}

/**
 * @template T
 * @param {string} what
 * @param {() => T} fn
 * @returns {T | null}
 */
function attempt(what, fn) {
	try {
		return fn();
	} catch (err) {
		warn(`${what} failed: ${err instanceof Error ? err.message : err}`);
		return null;
	}
}

/** @param {NodeJS.ProcessEnv} env @param {string} root @returns {Measurements & { coverageMap: Map<string, Map<number, number>> | null }} */
function collect(env, root) {
	const coveragePatterns = lines(env.GNOMON_COVERAGE);
	const testPatterns = lines(env.GNOMON_TEST_RESULTS);
	const sizeEntries = lines(env.GNOMON_SIZE);

	const coverageMap = coveragePatterns.length
		? attempt('Reading coverage', () => {
				const files = expand(coveragePatterns, root);
				if (!files.length) throw new Error(`no coverage report matched: ${coveragePatterns.join(', ')}`);
				log(`Coverage reports: ${files.join(', ')}`);
				return loadCoverage(files, root);
			})
		: null;

	const tests = testPatterns.length
		? attempt('Reading test results', () => {
				const files = expand(testPatterns, root);
				if (!files.length) throw new Error(`no test results matched: ${testPatterns.join(', ')}`);
				log(`Test results: ${files.join(', ')}`);
				return mergeTests(files.map((f) => parseTestResults(fs.readFileSync(path.join(root, f), 'utf8'))));
			})
		: null;

	const sizes = sizeEntries.length ? attempt('Measuring sizes', () => measure(sizeEntries, root)) : null;

	return { coverage: coverageMap ? summarize(coverageMap) : null, coverageMap, tests, sizes };
}

/** @param {string} dir @returns {Snapshot | null} */
function readSnapshot(dir) {
	const file = path.join(dir, SNAPSHOT_FILE);
	if (!fs.existsSync(file)) return null;
	const snap = JSON.parse(fs.readFileSync(file, 'utf8'));
	return snap.version === SNAPSHOT_VERSION ? snap : null;
}

/** @param {string | undefined} raw */
function optionalNumber(raw) {
	if (!raw?.trim()) return null;
	const n = Number(raw);
	if (!Number.isFinite(n)) throw new Error(`not a number: ${raw}`);
	return n;
}

/** @param {NodeJS.ProcessEnv} env @param {Record<string, string | number>} outputs */
function setOutputs(env, outputs) {
	for (const [k, v] of Object.entries(outputs)) append(env.GITHUB_OUTPUT, `${k}=${v}`);
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {{ log?: (line: string) => void }} [opts]
 */
export async function run(env = process.env, opts = {}) {
	log = opts.log ?? console.log;
	const root = env.GITHUB_WORKSPACE || process.cwd();
	const id = env.GNOMON_ID?.trim() || 'default';
	const eventName = env.GITHUB_EVENT_NAME ?? '';
	const event = env.GITHUB_EVENT_PATH ? JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8')) : {};
	const baselineDir = env.GNOMON_BASELINE_DIR || path.join(root, '.gnomon');

	const { coverageMap, ...head } = collect(env, root);
	if (head.tests) setOutputs(env, { 'tests-failed': head.tests.failed });
	if (head.coverage) setOutputs(env, { coverage: pct(head.coverage.covered, head.coverage.total)?.toFixed(2) ?? '' });

	const pr = event.pull_request;
	if (!pr || !eventName.startsWith('pull_request')) {
		/** @type {Snapshot} */
		const snap = {
			version: SNAPSHOT_VERSION,
			sha: env.GITHUB_SHA ?? '',
			ref: env.GITHUB_REF_NAME ?? '',
			createdAt: new Date().toISOString(),
			...head,
		};
		fs.mkdirSync(baselineDir, { recursive: true });
		fs.writeFileSync(path.join(baselineDir, SNAPSHOT_FILE), JSON.stringify(snap));
		append(env.GITHUB_STEP_SUMMARY, renderSnapshot(id, head));
		const branch = env.GNOMON_BASELINE_BRANCH?.trim() || event.repository?.default_branch;
		const save = Boolean(branch) && env.GITHUB_REF === `refs/heads/${branch}`;
		setOutputs(env, { save: String(save) });
		log(save ? `Baseline for ${branch} written to ${baselineDir}` : `Not saving a baseline: ${env.GITHUB_REF} is not refs/heads/${branch}`);
		return 0;
	}

	const baseSha = pr.base.sha;
	const baseRef = pr.base.ref;
	const notes = [];
	const api = client({
		token: env.GNOMON_TOKEN ?? '',
		apiUrl: env.GITHUB_API_URL || 'https://api.github.com',
		repo: env.GITHUB_REPOSITORY ?? '',
	});

	let base = attempt('Reading cached baseline', () => readSnapshot(baselineDir));
	if (base) {
		log(`Baseline from cache: ${base.sha}`);
	} else {
		// The cache drops entries unused for 7 days; the artifact outlives it.
		try {
			const buf = await api.latestArtifact(`gnomon-baseline-${id}`, baseRef, baseSha);
			const json = buf && unzip(buf).get(SNAPSHOT_FILE);
			const snap = json ? JSON.parse(json.toString('utf8')) : null;
			base = snap?.version === SNAPSHOT_VERSION ? snap : null;
			if (base) log(`Baseline from artifact: ${base.sha}`);
		} catch (err) {
			const denied = err instanceof GitHubError && (err.status === 403 || err.status === 401);
			warn(
				denied
					? 'Could not read baseline artifacts: give the job `permissions: actions: read`.'
					: `Could not read baseline artifacts: ${err instanceof Error ? err.message : err}`,
			);
		}
	}
	if (!base) {
		notes.push(
			`No baseline for \`${baseRef}\` yet. It is saved when this action runs on a push to \`${baseRef}\`, so merging this PR seeds it.`,
		);
	} else if (base.sha !== baseSha) {
		notes.push(`Compared with the latest baseline on \`${baseRef}\` (\`${base.sha.slice(0, 7)}\`), not this PR's base (\`${baseSha.slice(0, 7)}\`).`);
	}

	/** @type {import('./diff.mjs').PullFile[] | null} */
	let files = null;
	try {
		files = await api.pullFiles(pr.number);
	} catch (err) {
		warn(`Could not list PR files, so diff, TODOs and changed-line coverage are skipped: ${err instanceof Error ? err.message : err}`);
	}

	const todoPattern = new RegExp(env.GNOMON_TODO_PATTERN?.trim() || '\\b(TODO|FIXME|HACK|XXX)\\b');
	const diff = files ? diffStats(files) : null;
	if (diff?.truncated) notes.push('GitHub omitted the diff of some large files; they are left out of changed-line coverage and TODOs.');
	const todos = files ? findTodos(files, todoPattern) : null;
	const changed =
		files && coverageMap
			? changedLines(
					coverageMap,
					files.filter((f) => f.status !== 'removed').map((f) => ({ file: f.filename, added: addedLines(f.patch).map((a) => a.line) })),
				)
			: null;

	const failures = [];
	const failUnderChanged = optionalNumber(env.GNOMON_FAIL_UNDER_CHANGED);
	const changedPct = changed ? pct(changed.covered, changed.total) : null;
	if (failUnderChanged !== null && changedPct !== null && changedPct < failUnderChanged) {
		failures.push(`Changed-line coverage is ${changedPct.toFixed(1)}%, below the required ${failUnderChanged}%.`);
	}
	const maxDrop = optionalNumber(env.GNOMON_MAX_COVERAGE_DROP);
	const nowPct = head.coverage ? pct(head.coverage.covered, head.coverage.total) : null;
	const wasPct = base?.coverage ? pct(base.coverage.covered, base.coverage.total) : null;
	if (maxDrop !== null && nowPct !== null && wasPct !== null && wasPct - nowPct > maxDrop) {
		failures.push(`Line coverage dropped ${(wasPct - nowPct).toFixed(2)} pp, more than the allowed ${maxDrop} pp.`);
	}

	const server = env.GITHUB_SERVER_URL || 'https://github.com';
	const body = render({
		id,
		head,
		base,
		baseSha,
		baseRef,
		changed,
		diff,
		todos,
		blobUrl: `${server}/${env.GITHUB_REPOSITORY}/blob/${pr.head.sha}`,
		failures,
		notes,
	});

	append(env.GITHUB_STEP_SUMMARY, body);
	setOutputs(env, {
		'coverage-delta': nowPct !== null && wasPct !== null ? (nowPct - wasPct).toFixed(2) : '',
		'changed-coverage': changedPct?.toFixed(2) ?? '',
	});

	if (env.GNOMON_COMMENT !== 'false') {
		try {
			const { url, created } = await api.upsertComment(pr.number, marker(id), body);
			log(`${created ? 'Created' : 'Updated'} comment ${url}`);
		} catch (err) {
			warn(
				`Could not comment on the PR (the job needs \`permissions: pull-requests: write\`; PRs from forks get a read-only token). The report is in the job summary. ${err instanceof Error ? err.message : err}`,
			);
		}
	}

	for (const f of failures) log(`::error title=Gnomon::${f}`);
	return failures.length ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
	run().then(
		(code) => process.exit(code),
		(err) => {
			console.log(`::error title=Gnomon::${err instanceof Error ? err.stack : err}`);
			process.exit(1);
		},
	);
}
