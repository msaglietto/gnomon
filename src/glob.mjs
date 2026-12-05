// @ts-check
import fs from 'node:fs';
import path from 'node:path';

const SKIPPED_DIRS = new Set(['.git', 'node_modules']);

/** @param {string} pattern */
export function globToRegExp(pattern) {
	let re = '';
	for (let i = 0; i < pattern.length; i++) {
		const c = pattern[i];
		if (c === '*' && pattern[i + 1] === '*') {
			if (pattern[i + 2] === '/') {
				re += '(?:.*/)?';
				i += 2;
			} else {
				re += '.*';
				i += 1;
			}
		} else if (c === '*') re += '[^/]*';
		else if (c === '?') re += '[^/]';
		else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
	}
	return new RegExp(`^${re}$`);
}

/** Leading path segments that contain no wildcard, so the walk can start there. */
function staticPrefix(/** @type {string} */ pattern) {
	const parts = pattern.split('/');
	const fixed = [];
	for (const part of parts.slice(0, -1)) {
		if (/[*?]/.test(part)) break;
		fixed.push(part);
	}
	return fixed.join('/');
}

/**
 * @param {string} absDir
 * @param {string} relDir
 * @param {(rel: string) => void} onFile
 * @param {boolean} enterSkipped
 */
function walk(absDir, relDir, onFile, enterSkipped) {
	let entries;
	try {
		entries = fs.readdirSync(absDir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
		if (entry.isDirectory()) {
			if (!enterSkipped && SKIPPED_DIRS.has(entry.name)) continue;
			walk(path.join(absDir, entry.name), rel, onFile, enterSkipped);
		} else if (entry.isFile()) {
			onFile(rel);
		}
	}
}

/**
 * Expands glob patterns (`*`, `**`, `?`) relative to `root`. A pattern without
 * wildcards is returned as-is when it exists, so it may name a directory.
 * `.git` and `node_modules` are skipped unless the pattern names them.
 * @param {string[]} patterns
 * @param {string} root
 * @returns {string[]} sorted, repo-relative, `/`-separated paths
 */
export function expand(patterns, root) {
	/** @type {Set<string>} */
	const found = new Set();
	for (const raw of patterns) {
		const pattern = raw.trim().replace(/^\.\//, '').replace(/\/$/, '');
		if (!pattern) continue;
		if (!/[*?]/.test(pattern)) {
			if (fs.existsSync(path.join(root, pattern))) found.add(pattern);
			continue;
		}
		const re = globToRegExp(pattern);
		const base = staticPrefix(pattern);
		const enterSkipped = [...SKIPPED_DIRS].some((d) => pattern.includes(d));
		walk(path.join(root, base), base, (rel) => re.test(rel) && found.add(rel), enterSkipped);
	}
	return [...found].sort();
}

/**
 * All files under a path (the path itself when it is a file).
 * @param {string} rel
 * @param {string} root
 */
export function filesUnder(rel, root) {
	const abs = path.join(root, rel);
	if (fs.statSync(abs).isFile()) return [rel];
	/** @type {string[]} */
	const files = [];
	walk(abs, rel, (f) => files.push(f), true);
	return files.sort();
}

/** Splits a multi-line action input into non-empty trimmed lines. */
export function lines(/** @type {string | undefined} */ value) {
	return (value ?? '')
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter((l) => l && !l.startsWith('#'));
}
