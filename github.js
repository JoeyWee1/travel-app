// Minimal GitHub client: reads every data file at the branch head, and writes several
// files as one commit. Uses the Git Data API so a whole save is a single atomic commit.

const API = 'https://api.github.com';

export class GitHubStore {
  constructor({ owner, repo, branch = 'main', token, pattern = /^(items|trips|fx|proposals)\.json$/ }) {
    this.pattern = pattern;
    this.owner = owner;
    this.repo = repo;
    this.branch = branch;
    this.token = token;
    this.blobCache = new Map();
  }

  async api(path, { method = 'GET', body, timeout = 20000 } = {}) {
    const r = await fetch(`${API}/repos/${this.owner}/${this.repo}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      signal: AbortSignal.timeout(timeout), // a weak signal can otherwise hang for minutes
    });
    if (!r.ok) {
      let msg = `${r.status} ${r.statusText}`;
      try { const j = await r.json(); if (j.message) msg = `${r.status}: ${j.message}`; } catch { /* ignore */ }
      const e = new Error(msg);
      e.status = r.status;
      throw e;
    }
    return r.status === 204 ? null : r.json();
  }

  async head() {
    const ref = await this.api(`/git/ref/heads/${encodeURIComponent(this.branch)}`);
    return ref.object.sha;
  }

  // Returns { sha, files: { path: text } } for the data files at the head of the branch.
  // `known` is the last result: if the branch hasn't moved, nothing is downloaded again.
  async load(known = null) {
    const sha = await this.head();
    if (known?.sha === sha) return known;
    const commit = await this.api(`/git/commits/${sha}`);
    const tree = await this.api(`/git/trees/${commit.tree.sha}?recursive=1`);
    const wanted = tree.tree.filter((e) => e.type === 'blob' && this.pattern.test(e.path));
    const files = {};
    await Promise.all(wanted.map(async (e) => {
      if (!this.blobCache.has(e.sha)) {
        const b = await this.api(`/git/blobs/${e.sha}`, { timeout: 120000 });
        this.blobCache.set(e.sha, decodeBase64(b.content));
      }
      files[e.path] = this.blobCache.get(e.sha);
    }));
    return { sha, files };
  }

  // Commits `changes` ({path: text}) on top of `parentSha`. Throws an error with
  // .conflict = true if the branch moved since parentSha (someone else saved first).
  async commit(parentSha, changes, message) {
    const parent = await this.api(`/git/commits/${parentSha}`);
    const tree = await this.api('/git/trees', {
      method: 'POST',
      timeout: 120000,
      body: {
        base_tree: parent.tree.sha,
        tree: Object.entries(changes).map(([path, content]) => ({ path, mode: '100644', type: 'blob', content })),
      },
    });
    const commit = await this.api('/git/commits', { method: 'POST', body: { message, tree: tree.sha, parents: [parentSha] } });
    try {
      await this.api(`/git/refs/heads/${encodeURIComponent(this.branch)}`, { method: 'PATCH', body: { sha: commit.sha, force: false } });
    } catch (e) {
      if (e.status === 422 || e.status === 409) e.conflict = true;
      throw e;
    }
    return commit.sha;
  }
}

function decodeBase64(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
