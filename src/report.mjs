// @ts-check

/** @typedef {import('./coverage.mjs').CoverageSummary} CoverageSummary */
/** @typedef {import('./tests.mjs').TestSummary} TestSummary */
/** @typedef {import('./size.mjs').SizeEntry} SizeEntry */
/** @typedef {{ coverage: CoverageSummary | null, tests: TestSummary | null, sizes: SizeEntry[] | null }} Measurements */
/** @typedef {Measurements & { version: number, sha: string, ref: string, createdAt: string }} Snapshot */
/**
 * @typedef {object} ReportInput
 * @property {string} id
 * @property {Measurements} head
 * @property {Snapshot | null} base
 * @property {string} baseSha the PR's base commit
 * @property {string} baseRef
 * @property {ReturnType<typeof import('./coverage.mjs').changedLines> | null} changed
 * @property {ReturnType<typeof import('./diff.mjs').diffStats> | null} diff
 * @property {{ file: string, line: number, text: string }[] | null} todos
 * @property {string} blobUrl e.g. https://github.com/o/r/blob/<head sha>
 * @property {string[]} failures threshold failures
 * @property {string[]} notes
 */

export const marker = (/** @type {string} */ id) => `<!-- gnomon:${id} -->`;

const num = (/** @type {number} */ n) => n.toLocaleString('en-US');
const short = (/** @type {string} */ sha) => sha.slice(0, 7);
const cell = (/** @type {string} */ s) => s.replace(/\|/g, '\\|');
const plural = (/** @type {number} */ n, /** @type {string} */ word) => `${num(n)} ${word}${n === 1 ? '' : 's'}`;

/** @param {number} covered @param {number} total */
export function pct(covered, total) {
	return total === 0 ? null : (100 * covered) / total;
}

/** @param {number | null} p */
const fmtPct = (p, digits = 2) => (p === null ? 'n/a' : `${p.toFixed(digits)}%`);

/** @param {number} delta @param {string} unit @param {number} digits */
function signed(delta, unit, digits) {
	const rounded = Number(delta.toFixed(digits));
	if (rounded === 0) return 'no change';
	const arrow = rounded > 0 ? '▲' : '▼';
	return `${rounded > 0 ? '+' : '−'}${Math.abs(rounded).toFixed(digits)}${unit} ${arrow}`;
}

/** @param {number} s */
const fmtSeconds = (s) => `${s.toFixed(s < 10 ? 2 : 1)} s`;

/** @param {number} bytes */
export function fmtBytes(bytes) {
	const abs = Math.abs(bytes);
	if (abs < 1024) return `${bytes} B`;
	if (abs < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

/** @param {number} delta */
function signedBytes(delta) {
	if (delta === 0) return 'no change';
	return `${delta > 0 ? '+' : '−'}${fmtBytes(Math.abs(delta))} ${delta > 0 ? '▲' : '▼'}`;
}

/** @param {TestSummary} t */
function fmtTests(t) {
	const parts = [];
	if (t.failed) parts.push(`**${num(t.failed)} failed**`);
	parts.push(`${num(t.passed)} passed`);
	if (t.skipped) parts.push(`${num(t.skipped)} skipped`);
	return parts.join(', ');
}

/** Groups sorted line numbers into ranges: [3,4,5,9] -> [[3,5],[9,9]]. @param {number[]} ns */
export function ranges(ns) {
	/** @type {[number, number][]} */
	const out = [];
	for (const n of [...ns].sort((a, b) => a - b)) {
		const last = out.at(-1);
		if (last && n === last[1] + 1) last[1] = n;
		else out.push([n, n]);
	}
	return out;
}

/** @param {string} text */
function code(text) {
	const t = text.length > 100 ? `${text.slice(0, 100)}…` : text;
	return t.includes('`') ? `\`\` ${t} \`\`` : `\`${t}\``;
}

/** @param {ReportInput} r */
export function render(r) {
	const { head, base } = r;
	const baseLabel = base ? `Base (\`${short(base.sha)}\`)` : 'Base';
	const rows = [];

	if (head.coverage) {
		const now = pct(head.coverage.covered, head.coverage.total);
		const was = base?.coverage ? pct(base.coverage.covered, base.coverage.total) : null;
		rows.push([
			'Line coverage',
			`${fmtPct(now)} (${num(head.coverage.covered)} / ${num(head.coverage.total)})`,
			was === null ? '—' : fmtPct(was),
			now !== null && was !== null ? signed(now - was, ' pp', 2) : '—',
		]);
	}
	if (r.changed) {
		const p = pct(r.changed.covered, r.changed.total);
		rows.push([
			'Changed lines covered',
			r.changed.total ? `${fmtPct(p, 1)} (${num(r.changed.covered)} / ${num(r.changed.total)})` : 'no executable lines changed',
			'',
			'',
		]);
	}
	if (head.tests) {
		const bt = base?.tests;
		rows.push([
			'Tests',
			fmtTests(head.tests),
			bt ? fmtTests(bt) : '—',
			bt ? (head.tests.total === bt.total ? 'no change' : `${head.tests.total > bt.total ? '+' : '−'}${plural(Math.abs(head.tests.total - bt.total), 'test')}`) : '—',
		]);
		if (head.tests.duration !== null) {
			const was = bt?.duration ?? null;
			rows.push([
				'Test time',
				fmtSeconds(head.tests.duration),
				was === null ? '—' : fmtSeconds(was),
				was === null ? '—' : signed(head.tests.duration - was, ' s', head.tests.duration < 10 ? 2 : 1),
			]);
		}
	}
	for (const s of head.sizes ?? []) {
		const b = base?.sizes?.find((x) => x.label === s.label);
		const change = b ? signedBytes(s.bytes - b.bytes) : '—';
		const rel = b && b.bytes && s.bytes !== b.bytes ? ` (${s.bytes > b.bytes ? '+' : '−'}${Math.abs(((s.bytes - b.bytes) / b.bytes) * 100).toFixed(1)}%)` : '';
		rows.push([
			`Size \`${cell(s.label)}\``,
			s.files ? `${fmtBytes(s.bytes)} (${fmtBytes(s.gzip)} gzip)` : 'no files matched',
			b ? `${fmtBytes(b.bytes)} (${fmtBytes(b.gzip)} gzip)` : '—',
			change + rel,
		]);
	}
	if (r.diff) {
		rows.push(['Diff', `${plural(r.diff.files, 'file')}, +${num(r.diff.additions)} / −${num(r.diff.deletions)}`, '', '']);
	}
	if (r.todos) rows.push(['New TODOs', num(r.todos.length), '', '']);

	const out = [marker(r.id), `### Gnomon report${r.id === 'default' ? '' : ` · ${r.id}`}`, ''];
	if (r.failures.length) out.push(...r.failures.map((f) => `> [!CAUTION]\n> ${f}`), '');
	if (rows.length) {
		out.push(`| | This PR | ${baseLabel} | Change |`, '|---|--:|--:|--:|');
		for (const row of rows) out.push(`| ${row.join(' | ')} |`);
		out.push('');
	}
	for (const note of r.notes) out.push(`> ${note}`, '');

	const changedFiles = r.changed?.files ?? [];
	if (changedFiles.length) {
		const uncovered = changedFiles.reduce((n, f) => n + f.uncovered.length, 0);
		out.push(
			`<details><summary>Coverage of changed files (${plural(changedFiles.length, 'file')}, ${plural(uncovered, 'changed line')} not covered)</summary>`,
			'',
			'| File | Changed lines covered | File coverage | Not covered |',
			'|---|--:|--:|---|',
		);
		const sorted = [...changedFiles].sort((a, b) => b.uncovered.length - a.uncovered.length || a.file.localeCompare(b.file));
		for (const f of sorted) {
			const after = head.coverage?.files[f.file];
			const before = base?.coverage?.files[f.file];
			const afterPct = after ? fmtPct(pct(after.covered, after.total), 1) : 'n/a';
			const fileCov = before ? `${fmtPct(pct(before.covered, before.total), 1)} → ${afterPct}` : afterPct;
			const links = ranges(f.uncovered)
				.map(([a, b]) => `[${a === b ? `L${a}` : `L${a}–${b}`}](${r.blobUrl}/${f.file}#L${a}${a === b ? '' : `-L${b}`})`)
				.join(', ');
			out.push(`| \`${cell(f.file)}\` | ${f.covered} / ${f.total} | ${fileCov} | ${links || '—'} |`);
		}
		out.push('', '</details>', '');
	}
	if (r.todos?.length) {
		out.push(`<details><summary>New TODOs (${r.todos.length})</summary>`, '');
		for (const t of r.todos) out.push(`- [\`${t.file}:${t.line}\`](${r.blobUrl}/${t.file}#L${t.line}) ${code(t.text)}`);
		out.push('', '</details>', '');
	}
	out.push('<sub>Generated by <a href="https://github.com/msaglietto/gnomon">Gnomon</a></sub>');
	return out.join('\n');
}

/** Step summary for pushes, where there is nothing to compare against. @param {string} id @param {Measurements} m */
export function renderSnapshot(id, m) {
	const out = [`### Gnomon baseline${id === 'default' ? '' : ` · ${id}`}`, ''];
	if (m.coverage) out.push(`- Line coverage: ${fmtPct(pct(m.coverage.covered, m.coverage.total))} (${num(m.coverage.covered)} / ${num(m.coverage.total)})`);
	if (m.tests) out.push(`- Tests: ${fmtTests(m.tests)}${m.tests.duration !== null ? ` in ${fmtSeconds(m.tests.duration)}` : ''}`);
	for (const s of m.sizes ?? []) out.push(`- Size \`${s.label}\`: ${fmtBytes(s.bytes)} (${fmtBytes(s.gzip)} gzip, ${plural(s.files, 'file')})`);
	return out.join('\n');
}
