// @ts-check

/** @typedef {{ line: number, text: string }} AddedLine */
/** @typedef {{ filename: string, status: string, additions: number, deletions: number, patch?: string }} PullFile */

/**
 * Lines added by a unified-diff patch as GitHub's PR files API returns it
 * (hunks only, no file headers), numbered in the new file.
 * @param {string | undefined} patch
 * @returns {AddedLine[]}
 */
export function addedLines(patch) {
	/** @type {AddedLine[]} */
	const added = [];
	if (!patch) return added;
	let next = 0;
	for (const line of patch.split('\n')) {
		const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
		if (hunk) next = Number(hunk[1]);
		else if (line.startsWith('+')) added.push({ line: next++, text: line.slice(1) });
		else if (line.startsWith('-') || line.startsWith('\\')) continue;
		else next++;
	}
	return added;
}

/** @param {PullFile[]} files */
export function diffStats(files) {
	let additions = 0;
	let deletions = 0;
	for (const f of files) {
		additions += f.additions;
		deletions += f.deletions;
	}
	const truncated = files.some((f) => f.status !== 'removed' && f.additions > 0 && !f.patch);
	return { files: files.length, additions, deletions, truncated };
}

/**
 * @param {PullFile[]} files
 * @param {RegExp} pattern
 */
export function findTodos(files, pattern) {
	const todos = [];
	for (const f of files) {
		for (const { line, text } of addedLines(f.patch)) {
			if (pattern.test(text)) todos.push({ file: f.filename, line, text: text.trim() });
		}
	}
	return todos;
}
