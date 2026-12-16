// Jeeves Travel extension: right-click a highlighted place name (or press Alt+Shift+P) and it
// is looked up and saved to proposals.json in travel-data. Approve it in the dashboard's
// Proposals tab.
import { buildProposal, findDuplicate, cleanSelection } from './lookup.js';
import { Repo } from './github.js';

const DEFAULTS = { owner: '', repo: 'travel-data', branch: 'main', token: '', dashboard: 'https://joeywee1.github.io/travel-app/' };
const getSettings = async () => ({ ...DEFAULTS, ...(await chrome.storage.local.get('settings')).settings });

chrome.runtime.onInstalled.addListener(async (d) => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'propose', title: 'Propose “%s” for Jeeves Travel', contexts: ['selection'] });
  });
  if (d.reason === 'install') chrome.runtime.openOptionsPage();
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'propose') proposeFromTab(tab, info.selectionText);
});

chrome.commands.onCommand.addListener(async (cmd, tab) => {
  if (cmd !== 'propose-selection') return;
  tab = tab || (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  proposeFromTab(tab, '');
});

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg.type === 'propose') { propose(msg).then(reply, (e) => reply({ ok: false, error: e.message })); return true; }
  if (msg.type === 'pageSelection') { pageInfo(msg.tabId).then(reply, () => reply(null)); return true; }
  return false;
});

// The selection and the paragraph around it (which helps pick the right "Ponte Vecchio").
async function pageInfo(tabId) {
  const [res] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      const sel = window.getSelection();
      const text = sel ? sel.toString() : '';
      let el = sel && sel.rangeCount ? sel.getRangeAt(0).commonAncestorContainer : null;
      if (el && el.nodeType !== 1) el = el.parentElement;
      while (el && el.parentElement && (el.innerText || '').length < 200 && el !== document.body) el = el.parentElement;
      const heading = document.querySelector('h1')?.innerText || '';
      return { text, context: `${heading}\n${(el?.innerText || '').slice(0, 1500)}` };
    },
  });
  return res?.result || null;
}

async function proposeFromTab(tab, selectionText) {
  let info = null;
  try { info = await pageInfo(tab.id); } catch { /* chrome:// pages, PDFs, the web store */ }
  const query = cleanSelection(info?.text || selectionText);
  if (!query) { notify('Highlight a place name first', 'Then right-click it, or press Alt+Shift+P.'); return; }
  const r = await propose({ query, context: info?.context || '', url: tab.url, title: tab.title });
  if (!r.ok && !r.notified) notify(`Couldn't propose “${query}”`, r.error);
}

let running = Promise.resolve();
export function propose(args) {
  // One at a time, so a burst of highlights doesn't trip Nominatim's limit or GitHub's sha check.
  const job = running.then(() => doPropose(args));
  running = job.catch(() => {});
  return job;
}

async function doPropose({ query, hint = '', context = '', url = '', title = '' }) {
  const settings = await getSettings();
  if (!settings.owner || !settings.token) {
    chrome.runtime.openOptionsPage();
    return { ok: false, error: 'Connect the extension to GitHub first (the settings page is open).' };
  }
  await logEntry({ query, status: 'working', at: Date.now() });
  setBadge('…', '#888');
  try {
    const p = await buildProposal({ query, hint, context, url, title });
    const repo = new Repo(settings);
    const items = (await repo.readJson('items.json', { items: [] })).items || [];
    const existing = findDuplicate(items, p.item);
    if (existing) p.duplicateOf = { id: existing.id, name: existing.name };
    let already = null;
    await repo.update('proposals.json', { proposals: [] }, (data) => {
      data.proposals = data.proposals || [];
      already = findDuplicate(data.proposals.map((x) => x.item), p.item);
      if (already) return false;
      data.proposals.push(p);
      return true;
    }, `Propose "${p.item.name}" (via Chrome extension)`);
    const where = [p.item.location.region, p.item.location.country].filter(Boolean).join(', ');
    const summary = already ? 'already waiting in Proposals' : `${cap(p.item.type)}${where ? ` · ${where}` : ' · location not found'}${existing ? ' · you already have this one' : ''}`;
    await logEntry({ query, status: already ? 'skipped' : 'ok', name: p.item.name, summary, at: Date.now() });
    setBadge(already ? '=' : '✓', already ? '#888' : '#00876c');
    notify(already ? `“${p.item.name}” is already proposed` : `Proposed “${p.item.name}”`, summary);
    return { ok: true, proposal: p, summary, notified: true };
  } catch (e) {
    const error = e.status === 401 ? 'GitHub rejected the token (401). Check the extension settings.' : e.status === 404 ? 'travel-data not found (404). Check the username, repo and that the token can access it.' : e.message;
    await logEntry({ query, status: 'error', summary: error, at: Date.now() });
    setBadge('!', '#c8312f');
    notify(`Couldn't propose “${query}”`, error);
    return { ok: false, error, notified: true };
  }
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function setBadge(text, color) {
  chrome.action.setBadgeBackgroundColor({ color });
  chrome.action.setBadgeText({ text });
  if (text !== '…') setTimeout(() => chrome.action.setBadgeText({ text: '' }), 4000);
}

function notify(title, message) {
  chrome.notifications.create({ type: 'basic', iconUrl: 'icons/icon-128.png', title, message: message || '', priority: 0 });
}

// The popup shows the last few proposals made from this browser.
async function logEntry(e) {
  const { log = [] } = await chrome.storage.local.get('log');
  const i = log.findIndex((x) => x.query === e.query && x.status === 'working');
  if (i >= 0) log[i] = e; else log.unshift(e);
  await chrome.storage.local.set({ log: log.slice(0, 15) });
}
