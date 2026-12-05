// @ts-check
import fs from 'node:fs';
import path from 'node:path';

/** @typedef {Map<number, number>} LineHits line number -> hit count */
/** @typedef {{ file: string, candidates: string[], lines: LineHits }} FileRecord */
/** @typedef {{ covered: number, total: number }} Count */
/** @typedef {{ covered: number, total: number, files: Record<string, Count> }} CoverageSummary */

/** @param {string} s */
export function decodeXml(s) {
	return s
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, "'")
		.replace(/&amp;/g, '&');
}

/** @param {string} attrs @param {string} name */
export function attr(attrs, name) {
	const m = new RegExp(`\\b${name}="([^"]*)"`).exec(attrs);
	return m ? decodeXml(m[1]) : undefined;
}

/**
 * LCOV tracefile. Only line records (DA) are read; branch data is ignored.
 * @param {string} text
 * @returns {FileRecord[]}
 */
export function parseLcov(text) {
	/** @type {FileRecord[]} */
	const records = [];
	/** @type {FileRecord | null} */
	let current = null;
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (line.startsWith('SF:')) {
			const file = line.slice(3);
			current = { file, candidates: [file], lines: new Map() };
			records.push(current);
		} else if (line.startsWith('DA:') && current) {
			const [n, hits] = line.slice(3).split(',');
			const num = Number(n);
			if (Number.isFinite(num)) current.lines.set(num, (current.lines.get(num) ?? 0) + (Number(hits) || 0));
		} else if (line === 'end_of_record') {
			current = null;
		}
	}
	return records;
}

/**
 * Cobertura XML (pytest-cov, kcov, jest, coverlet...). Class `filename`s are
 * relative to one of the `<source>` entries.
 * @param {string} text
 * @returns {FileRecord[]}
 */
export function parseCobertura(text) {
	const sources = [...text.matchAll(/<source>([\s\S]*?)<\/source>/g)].map((m) => decodeXml(m[1].trim()));
	/** @type {Map<string, FileRecord>} */
	const byFile = new Map();
	for (const m of text.matchAll(/<class\b((?:[^>"\x27]|"[^"]*"|\x27[^\x27]*\x27)*?)(?:\/>|>([\s\S]*?)<\/class>)/g)) {
		const file = attr(m[1], 'filename');
		if (!file) continue;
		let record = byFile.get(file);
		if (!record) {
			const candidates = [...sources.map((s) => path.posix.join(s.replace(/\\/g, '/'), file)), file];
			record = { file, candidates, lines: new Map() };
			byFile.set(file, record);
		}
		const body = (m[2] ?? '').replace(/<methods>[\s\S]*?<\/methods>/g, '');
		for (const l of body.matchAll(/<line\b((?:[^>"\x27]|"[^"]*"|\x27[^\x27]*\x27)*?)\/?>/g)) {
			const num = Number(attr(l[1], 'number'));
			const hits = Number(attr(l[1], 'hits')) || 0;
			if (Number.isFinite(num)) record.lines.set(num, (record.lines.get(num) ?? 0) + hits);
		}
	}
	return [...byFile.values()];
}

/** @param {string} text */
export function parseCoverage(text) {
	return text.trimStart().startsWith('<') ? parseCobertura(text) : parseLcov(text);
}

/**
 * Maps a path from a coverage report to a repo-relative path.
 * Relative paths are tried against the report's directory and each parent up
 * to the repo root (covers package-relative paths in monorepos). Absolute
 * paths outside the repo (e.g. built in a container) are matched by dropping
 * leading segments until a file in the repo is found.
 * @param {string} file
 * @param {string} reportDir absolute directory of the report
 * @param {string} root absolute repo root
 * @param {(p: string) => boolean} [exists]
 */
export function resolvePath(file, reportDir, root, exists = fs.existsSync) {
	const f = file.replace(/\\/g, '/');
	const rootPosix = root.replace(/\\/g, '/').replace(/\/$/, '');
	if (path.posix.isAbsolute(f) || /^[A-Za-z]:\//.test(f)) {
		if (f.startsWith(`${rootPosix}/`)) return f.slice(rootPosix.length + 1);
		const segs = f.split('/').filter(Boolean);
		for (let i = 1; i < segs.length; i++) {
			const cand = segs.slice(i).join('/');
			if (exists(path.join(root, cand))) return cand;
		}
		return null;
	}
	let dir = reportDir;
	for (;;) {
		const cand = path.join(dir, f);
		if (exists(cand)) return path.relative(root, cand).split(path.sep).join('/');
		if (path.resolve(dir) === path.resolve(root)) break;
		const parent = path.dirname(dir);
		if (parent === dir || !path.resolve(parent).startsWith(path.resolve(root))) break;
		dir = parent;
	}
	return null;
}

/**
 * Reads and merges coverage reports; hits for the same line are summed.
 * @param {string[]} reportFiles repo-relative report paths
 * @param {string} root
 * @param {(p: string) => boolean} [exists]
 * @returns {Map<string, LineHits>}
 */
export function loadCoverage(reportFiles, root, exists) {
	/** @type {Map<string, LineHits>} */
	const merged = new Map();
	for (const rel of reportFiles) {
		const abs = path.join(root, rel);
		const records = parseCoverage(fs.readFileSync(abs, 'utf8'));
		for (const record of records) {
			let key = null;
			for (const cand of record.candidates) {
				key = resolvePath(cand, path.dirname(abs), root, exists);
				if (key) break;
			}
			key ??= path.posix.normalize(record.file.replace(/\\/g, '/'));
			const target = merged.get(key) ?? new Map();
			for (const [n, hits] of record.lines) target.set(n, (target.get(n) ?? 0) + hits);
			merged.set(key, target);
		}
	}
	return merged;
}

/** @param {LineHits} lines @returns {Count} */
function count(lines) {
	let covered = 0;
	for (const hits of lines.values()) if (hits > 0) covered++;
	return { covered, total: lines.size };
}

/** @param {Map<string, LineHits>} coverage @returns {CoverageSummary} */
export function summarize(coverage) {
	/** @type {Record<string, Count>} */
	const files = {};
	let covered = 0;
	let total = 0;
	for (const [file, lines] of [...coverage].sort(([a], [b]) => a.localeCompare(b))) {
		const c = count(lines);
		files[file] = c;
		covered += c.covered;
		total += c.total;
	}
	return { covered, total, files };
}

/**
 * Coverage of the lines a PR adds. Only lines the coverage tool considers
 * executable count; files absent from the report are left out.
 * @param {Map<string, LineHits>} coverage
 * @param {{ file: string, added: number[] }[]} changes
 */
export function changedLines(coverage, changes) {
	const files = [];
	let covered = 0;
	let total = 0;
	for (const { file, added } of changes) {
		const lines = coverage.get(file);
		if (!lines) continue;
		/** @type {number[]} */
		const uncovered = [];
		let fileCovered = 0;
		let fileTotal = 0;
		for (const n of added) {
			const hits = lines.get(n);
			if (hits === undefined) continue;
			fileTotal++;
			if (hits > 0) fileCovered++;
			else uncovered.push(n);
		}
		if (fileTotal === 0) continue;
		files.push({ file, covered: fileCovered, total: fileTotal, uncovered });
		covered += fileCovered;
		total += fileTotal;
	}
	return { covered, total, files };
}
