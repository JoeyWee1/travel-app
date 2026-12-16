import { Repo } from './github.js';

const DEFAULTS = { owner: '', repo: 'travel-data', branch: 'main', token: '', dashboard: 'https://joeywee1.github.io/travel-app/' };
const f = document.getElementById('f');
const msg = document.getElementById('msg');
const { settings = {} } = await chrome.storage.local.get('settings');
for (const [k, v] of Object.entries({ ...DEFAULTS, ...settings })) if (f[k]) f[k].value = v;

f.addEventListener('submit', async (e) => {
  e.preventDefault();
  const s = Object.fromEntries([...new FormData(f).entries()].map(([k, v]) => [k, String(v).trim()]));
  await chrome.storage.local.set({ settings: s });
  msg.textContent = 'Saved. Testing…'; msg.className = 'small muted';
  try {
    await new Repo(s).check();
    msg.textContent = 'Connected. You can close this page.'; msg.className = 'small ok';
  } catch (ex) {
    msg.textContent = ex.status === 401 ? 'Saved, but GitHub rejected the token (401).' : ex.status === 404 ? 'Saved, but the repo was not found (404). Check the name and that the token can access it.' : `Saved, but: ${ex.message}`;
    msg.className = 'small err';
  }
});
