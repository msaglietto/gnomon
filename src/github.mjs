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

	/** Artifact downloads redirect to a signed blob URL, which must be fetched without the token. @param {string} url */
	async function download(url) {
		let res = await fetch(url, {
			headers: { authorization: `Bearer ${token}`, 'user-agent': 'gnomon-action' },
			redirect: 'manual',
		});
		const location = res.headers.get('location');
		if (res.status >= 300 && res.status < 400 && location) res = await fetch(location);
		if (!res.ok) throw new GitHubError(res.status, `GET ${url}: ${res.status}`);
		return Buffer.from(await res.arrayBuffer());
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
		 * Zip of the newest unexpired artifact `name` saved from `branch`,
		 * preferring the one built from `sha`.
		 * @param {string} name @param {string} branch @param {string} sha
		 */
		async latestArtifact(name, branch, sha) {
			const { data } = await request('GET', `/repos/${repo}/actions/artifacts?name=${encodeURIComponent(name)}&per_page=100`);
			/** @type {any[]} */
			const found = data.artifacts.filter((/** @type {any} */ a) => !a.expired && a.workflow_run?.head_branch === branch);
			const pick = found.find((a) => a.workflow_run.head_sha === sha) ?? found[0];
			return pick ? download(pick.archive_download_url) : null;
		},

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
