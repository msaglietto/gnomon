import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { unzip } from '../src/zip.mjs';

test('unzip reads a deflated entry', () => {
	const entries = unzip(fs.readFileSync(new URL('./fixtures/baseline.zip', import.meta.url)));
	assert.equal(JSON.parse(entries.get('snapshot.json').toString()).coverage.total, 5);
});

test('unzip handles entries written with data descriptors (streamed zip)', () => {
	const streamed = Buffer.from('UEsDBC0ACAAIAAinhV0AAAAA//////////8BABQALQEAEAAAAAAAAAAAAAAAAAAAAAAAjY6xDoMwDET/5eYsDF2y9VMsctBIgUixW1Wg/Dsu9APwdO+s83nHh01zXRGHAH0JItLNQUDj5IFF1Ngcx0Yxpqe5+f1x9esyE3G/NNPZY9WkID4Cplyovu7dXaq5Xt+l+Ct54x/6AVBLBwhXDhl5ZwAAAAAAAAClAAAAAAAAAFBLAQIeAy0ACAAIAAinhV1XDhl5ZwAAAKUAAAABAAAAAAAAAAEAAACwEQAAAAAtUEsFBgAAAAABAAEALwAAALIAAAAAAA==', 'base64');
	assert.equal(JSON.parse(unzip(streamed).get('-').toString()).version, 1);
});

test('unzip rejects non-zip input', () => {
	assert.throws(() => unzip(Buffer.from('not a zip at all, definitely not')), /not a zip/);
});
