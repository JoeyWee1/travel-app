// Reads and writes single files in the travel-data repo with the GitHub contents API.

const API = 'https://api.github.com';

export class Repo {
  constructor({ owner, repo, branch = 'main', token }) { Object.assign(this, { owner, repo, branch, token }); }

  async call(path, { method = 'GET', body, raw = false } = {}) {
    const r = await fetch(`${API}/repos/${this.owner}/${this.repo}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
    if (!r.ok) {
      let msg = `${r.status} ${r.statusText}`;
      try { const j = await r.json(); if (j.message) msg = `${r.status}: ${j.message}`; } catch { /* ignore */ }
      const e = new Error(msg);
      e.status = r.status;
      throw e;
    }
    return raw ? r.text() : r.json();
  }

  async check() {
    const info = await this.call('');
    if (!info.permissions?.push) throw new Error('This token can read the repo but not write to it. Give it Contents: Read and write.');
    return info;
  }

  // Returns parsed JSON, or `fallback` if the file does not exist.
  async readJson(path, fallback) {
    try { return JSON.parse(await this.call(`/contents/${path}?ref=${encodeURIComponent(this.branch)}`, { raw: true })); } catch (e) {
      if (e.status === 404) return fallback;
      throw e;
    }
  }

  // Reads the file, lets `change(data)` edit it, writes it back. Retries if someone else
  // saved in between (GitHub refuses a write whose sha is stale).
  async update(path, fallback, change, message) {
    for (let attempt = 0; attempt < 5; attempt++) {
      let sha, data;
      try {
        const f = await this.call(`/contents/${path}?ref=${encodeURIComponent(this.branch)}`);
        sha = f.sha;
        data = JSON.parse(f.content ? decode(f.content) : await this.call(`/contents/${path}?ref=${encodeURIComponent(this.branch)}`, { raw: true }));
      } catch (e) {
        if (e.status !== 404) throw e;
        data = structuredClone(fallback);
      }
      const result = await change(data);
      if (result === false) return false;
      try {
        await this.call(`/contents/${path}`, { method: 'PUT', body: { message, content: encode(JSON.stringify(data, null, 2) + '\n'), branch: this.branch, ...(sha ? { sha } : {}) } });
        return true;
      } catch (e) {
        if (e.status === 409 || e.status === 422) continue;
        throw e;
      }
    }
    throw new Error('GitHub kept refusing the save (someone else was saving). Try again.');
  }
}

function decode(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

function encode(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
