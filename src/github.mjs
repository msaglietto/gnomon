// @ts-check

export class GitHubError extends Error {
	/** @param {number} status @param {string} message */
	constructor(status, message) {
		super(message);
		this.status = status;
	}
}

/**
 * Minimal REST client over fetch; no dependencies.
 * @param {{ token: string, apiUrl: string, repo: string }} opts
 */
export function client({ token, apiUrl, repo }) {
	/** @param {string} method @param {string} url @param {unknown} [body] */
	async function request(method, url, body) {
		const res = await fetch(url.startsWith('http') ? url : `${apiUrl}${url}`, {
			method,
			headers: {
				accept: 'application/vnd.github+json',
				authorization: `Bearer ${token}`,
				'x-github-api-version': '2022-11-28',
				'user-agent': 'gnomon-action',
				...(body ? { 'content-type': 'application/json' } : {}),
			},
			body: body ? JSON.stringify(body) : undefined,
		});
		if (!res.ok) throw new GitHubError(res.status, `${method} ${url}: ${res.status} ${await res.text()}`);
		return { data: await res.json(), link: res.headers.get('link') ?? '' };
	}

	/** @param {string} url @param {number} maxPages */
	async function paginate(url, maxPages) {
		/** @type {any[]} */
		const all = [];
		/** @type {string | null} */
		let next = url;
		for (let page = 0; next && page < maxPages; page++) {
			const { data, link } = await request('GET', next);
			all.push(...data);
			next = /<([^>]+)>;\s*rel="next"/.exec(link)?.[1] ?? null;
		}
		return all;
	}

	return {
		/** @param {number} pr @returns {Promise<import('./diff.mjs').PullFile[]>} */
		pullFiles: (pr) => paginate(`/repos/${repo}/pulls/${pr}/files?per_page=100`, 30),

		/**
		 * Edits the comment carrying `marker`, or creates one.
		 * @param {number} pr @param {string} marker @param {string} body
		 */
		async upsertComment(pr, marker, body) {
			const comments = await paginate(`/repos/${repo}/issues/${pr}/comments?per_page=100`, 20);
			const existing = comments.find((c) => typeof c.body === 'string' && c.body.includes(marker));
			if (existing) {
				await request('PATCH', `/repos/${repo}/issues/comments/${existing.id}`, { body });
				return { url: existing.html_url, created: false };
			}
			const { data } = await request('POST', `/repos/${repo}/issues/${pr}/comments`, { body });
			return { url: data.html_url, created: true };
		},
	};
}
