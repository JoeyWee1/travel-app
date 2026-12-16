const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
const { settings = {} } = await chrome.storage.local.get('settings');

if (!settings.owner || !settings.token) $('msg').innerHTML = '<span class="err">Not connected yet: open Settings.</span>';

chrome.runtime.sendMessage({ type: 'pageSelection', tabId: tab?.id }, (r) => {
  void chrome.runtime.lastError;
  const t = (r?.text || '').replace(/\s+/g, ' ').trim();
  if (t && t.length < 150 && !$('query').value) $('query').value = t;
});

$('f').addEventListener('submit', (e) => {
  e.preventDefault();
  $('go').disabled = true;
  $('msg').textContent = 'Looking it up…';
  $('msg').className = 'small muted';
  chrome.runtime.sendMessage({ type: 'propose', query: $('query').value, hint: $('hint').value.trim(), url: tab?.url || '', title: tab?.title || '' }, (r) => {
    $('go').disabled = false;
    if (!r) { $('msg').textContent = chrome.runtime.lastError?.message || 'No answer'; $('msg').className = 'small err'; return; }
    $('msg').textContent = r.ok ? r.summary : r.error;
    $('msg').className = `small ${r.ok ? 'ok' : 'err'}`;
    if (r.ok) { $('query').value = ''; $('hint').value = ''; }
  });
});

$('open').addEventListener('click', (e) => { e.preventDefault(); chrome.tabs.create({ url: `${(settings.dashboard || 'https://joeywee1.github.io/travel-app/').replace(/#.*$/, '')}#proposals` }); });
$('settings').addEventListener('click', (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); });

async function showLog() {
  const { log = [] } = await chrome.storage.local.get('log');
  const icon = { ok: '✓', skipped: '=', error: '!', working: '…' };
  $('log').innerHTML = log.length ? log.slice(0, 8).map((x) => `<li><b>${icon[x.status] || ''} ${esc(x.name || x.query)}</b><br><span class="small ${x.status === 'error' ? 'err' : 'muted'}">${esc(x.status === 'working' ? 'Looking it up…' : x.summary || '')}</span></li>`).join('') : '<li class="muted small">Nothing yet.</li>';
}
showLog();
chrome.storage.onChanged.addListener((c) => { if (c.log) showLog(); });
