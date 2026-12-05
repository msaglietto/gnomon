// @ts-check
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { expand, filesUnder } from './glob.mjs';

/** @typedef {{ label: string, files: number, bytes: number, gzip: number }} SizeEntry */

/**
 * Each entry is `pattern` or `label=pattern`; a directory counts every file in it.
 * @param {string[]} entries
 * @param {string} root
 * @returns {SizeEntry[]}
 */
export function measure(entries, root) {
	return entries.map((entry) => {
		const eq = entry.indexOf('=');
		const label = eq > 0 ? entry.slice(0, eq).trim() : entry;
		const pattern = eq > 0 ? entry.slice(eq + 1).trim() : entry;
		const files = new Set(expand([pattern], root).flatMap((p) => filesUnder(p, root)));
		let bytes = 0;
		let gzip = 0;
		for (const f of files) {
			const buf = fs.readFileSync(path.join(root, f));
			bytes += buf.length;
			gzip += zlib.gzipSync(buf, { level: 9 }).length;
		}
		return { label, files: files.size, bytes, gzip };
	});
}
