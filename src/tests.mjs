// @ts-check
import { attr } from './coverage.mjs';

/** @typedef {{ total: number, passed: number, failed: number, skipped: number, duration: number | null }} TestSummary duration in seconds */

/** @returns {TestSummary} */
function empty() {
	return { total: 0, passed: 0, failed: 0, skipped: 0, duration: null };
}

/**
 * JUnit XML (Vitest, Jest, pytest, cargo-nextest, node --test, Go via gotestsum...).
 * Counts `<testcase>` elements so nested suites are not double-counted.
 * @param {string} text
 * @returns {TestSummary}
 */
export function parseJunit(text) {
	const s = empty();
	let caseTime = 0;
	for (const m of text.matchAll(/<testcase\b((?:[^>"\x27]|"[^"]*"|\x27[^\x27]*\x27)*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
		const body = m[2] ?? '';
		s.total++;
		if (/<(failure|error)\b/.test(body)) s.failed++;
		else if (/<skipped\b/.test(body)) s.skipped++;
		else s.passed++;
		caseTime += Number(attr(m[1], 'time')) || 0;
	}
	const root = /<testsuites\b((?:[^>"\x27]|"[^"]*"|\x27[^\x27]*\x27)*?)>/.exec(text);
	const rootTime = root ? Number(attr(root[1], 'time') ?? NaN) : NaN;
	const suiteTimes = [...text.matchAll(/<testsuite\b((?:[^>"\x27]|"[^"]*"|\x27[^\x27]*\x27)*?)>/g)].map((m) => Number(attr(m[1], 'time') ?? NaN));
	const suiteTime = suiteTimes.length && suiteTimes.every(Number.isFinite) ? suiteTimes.reduce((a, b) => a + b, 0) : NaN;
	s.duration = Number.isFinite(rootTime) ? rootTime : Number.isFinite(suiteTime) ? suiteTime : caseTime;
	return s;
}

/**
 * Dart/Flutter machine reporter (`flutter test --file-reporter json:out.json`):
 * one JSON event per line.
 * @param {string} text
 * @returns {TestSummary}
 */
export function parseDartJson(text) {
	const s = empty();
	let lastTime = 0;
	for (const line of text.split(/\r?\n/)) {
		if (!line.trim()) continue;
		let event;
		try {
			event = JSON.parse(line);
		} catch {
			continue;
		}
		if (typeof event.time === 'number') lastTime = Math.max(lastTime, event.time);
		if (event.type !== 'testDone' || event.hidden) continue;
		s.total++;
		if (event.skipped) s.skipped++;
		else if (event.result === 'success') s.passed++;
		else s.failed++;
	}
	s.duration = lastTime / 1000;
	return s;
}

/** @param {string} text */
export function parseTestResults(text) {
	return text.trimStart().startsWith('<') ? parseJunit(text) : parseDartJson(text);
}

/** @param {TestSummary[]} parts @returns {TestSummary} */
export function mergeTests(parts) {
	const s = empty();
	for (const p of parts) {
		s.total += p.total;
		s.passed += p.passed;
		s.failed += p.failed;
		s.skipped += p.skipped;
		if (p.duration !== null) s.duration = (s.duration ?? 0) + p.duration;
	}
	return s;
}
