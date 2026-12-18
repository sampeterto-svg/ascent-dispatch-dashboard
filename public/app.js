'use strict';

const $ = (id) => document.getElementById(id);

let status = null;
let pollTimer = null;
let wasRunning = false;
let rowsLoaded = false;
let searchTimer = null;
const rowsState = { filter: 'pending', q: '', page: 1, pageSize: 50, total: 0 };

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

async function api(path, opts) {
  const o = opts || {};
  const res = await fetch(path, {
    method: o.method || 'GET',
    headers: o.body ? { 'Content-Type': 'application/json' } : undefined,
    body: o.body ? JSON.stringify(o.body) : undefined
  });
  let data = {};
  try { data = await res.json(); } catch (e) { /* ignore */ }
  if (!res.ok) throw new Error(data.error || ('Request failed (' + res.status + ')'));
  return data;
}

function showBanner(msg, type) {
  const b = $('banner');
  b.textContent = msg;
  b.className = 'banner ' + (type || 'info');
  clearTimeout(showBanner._t);
  showBanner._t = setTimeout(() => { b.className = 'banner hidden'; }, 8000);
}

function hasSheet() {
  return !!(status && status.config && status.config.hasServiceAccount);
}

function activeAccountsCount() {
  return status ? status.accounts.filter(a => a.enabled).length : 0;
}

async function loadStatus() {
  try {
    status = await api('/api/status');
    render();
  } catch (e) {
    showBanner('Server se connect nahi ho raha: ' + e.message, 'error');
    clearTimeout(pollTimer);
    pollTimer = setTimeout(loadStatus, 5000);
  }
}

function refreshAll() {
  rowsLoaded = false;
  return loadStatus();
}

function render() {
  const c = status.config;
  $('sheetLabel').textContent = `${c.tabName} · ${status.sheet ? status.sheet.totalRows : 0} rows`;

  const pill = $('schedulePill');
  pill.textContent = c.scheduleEnabled ? `Auto: daily ${c.scheduleTime} (${c.timezone})` : 'Auto: off';
  pill.className = 'top-pill' + (c.scheduleEnabled ? ' on' : '');

  renderSetup();
  renderStats();
  renderAccounts();
  renderJob();

  const running = !!(status.job && status.job.running);
  const canSend = hasSheet() && activeAccountsCount() > 0 && !running && !status.sheetError;
  $('btnSendAll').disabled = !canSend;
  $('btnAddAccount').disabled = !hasSheet();

  if (hasSheet() && !rowsLoaded) {
    rowsLoaded = true;
    loadRows();
  } else if (!hasSheet()) {
    $('rowsBody').innerHTML = `<tr><td colspan="8" class="empty">${status.sheetError ? esc(status.sheetError) : 'Settings me Service Account JSON add karein.'}</td></tr>`;
    $('pagerInfo').textContent = '—';
    $('btnPrev').disabled = true;
    $('btnNext').disabled = true;
  }

  if (wasRunning && !running) {
    loadRows();
    if (status.job && status.job.summary) {
      const s = status.job.summary;
      showBanner(`Send complete: ${s.sent} sent, ${s.failed} failed.`, s.failed ? 'warn' : 'success');
    }
  }
  wasRunning = running;

  clearTimeout(pollTimer);
  pollTimer = setTimeout(loadStatus, running ? 2000 : 15000);
}

function renderSetup() {
  const c = status.config;
  const hasAccounts = status.accounts.length > 0;
  const el = $('setupCard');

  if (hasSheet() && hasAccounts) {
    el.className = 'card setup hidden';
    el.innerHTML = '';
    return;
  }

  el.className = 'card setup';
  const steps = [];
  if (!hasSheet()) {
    steps.push(`<li><b>Service Account JSON add karein.</b> Google Cloud me service account banayein, uske JSON key download karein. Us email ko Sheet me <b>Editor</b> share karein. Phir <button class="btn small primary" type="button" data-open-settings>Open Settings</button> me JSON save karein.</li>`);
  } else {
    steps.push(`<li><b>Gmail account add karein.</b> Gmail par 2-Step Verification on karke app password banayein. <button class="btn small primary" type="button" data-open-account>+ Add Gmail Account</button></li>`);
  }

  el.innerHTML = `<h2>Setup (ek baar)</h2>
    <ol class="steps">${steps.join('')}</ol>
    ${hasSheet() ? `<p class="muted small">Sheet service account: <b>${esc(c.serviceAccountEmail)}</b>. Agar Sheet read error aaye to is email ko Sheet me Editor share karein.</p>` : ''}`;
}

function renderStats() {
  const s = status.sheet;
  if (!s) {
    ['statPending', 'statSentToday', 'statSentTotal', 'statErrors'].forEach(id => { $(id).textContent = '—'; });
    if (status.sheetError) {
      $('statPendingSub').textContent = status.sheetError;
    } else if (!hasSheet()) {
      $('statPendingSub').textContent = 'Service Account JSON add karein';
    }
    return;
  }
  $('statPending').textContent = s.pendingReady;
  $('statPendingSub').textContent = `${s.pendingUnassigned} unassigned · ${s.noEmail} no email`;
  $('statSentToday').textContent = s.sentToday;
  $('statSentTodaySub').textContent = status.today || 'aaj';
  $('statSentTotal').textContent = s.sentTotal;
  $('statSentTotalSub').textContent = `${s.withEmail} emails in sheet`;
  $('statErrors').textContent = s.errors;
  $('statErrorsSub').textContent = s.errors ? 'Error rows filter dekhein' : 'koi error nahi';
}

function renderAccounts() {
  const el = $('accountsList');
  if (!status.accounts.length) {
    el.innerHTML = '<div class="empty-box">Abhi koi Gmail account add nahi hua. Upar diye setup steps follow karein.</div>';
    return;
  }
  el.innerHTML = status.accounts.map(a => {
    const pct = Math.min(100, Math.round((a.sentToday / Math.max(1, a.dailyLimit)) * 100));
    const badges = [];
    if (!a.hasPassword) badges.push('<span class="badge red">No app password</span>');
    if (!a.enabled) badges.push('<span class="badge grey">Paused</span>');
    return `<div class="account ${a.enabled ? '' : 'paused'}">
      <div class="acc-top">
        <div class="acc-id">
          <span class="acc-email">${esc(a.email)}</span>
          ${badges.join(' ')}
        </div>
        <label class="switch"><input type="checkbox" data-toggle="${esc(a.email)}" ${a.enabled ? 'checked' : ''}><span>Active</span></label>
      </div>
      <div class="acc-stats">
        <div class="acc-stat"><span>Sent today</span><b>${a.sentToday} / ${a.dailyLimit}</b><div class="bar"><i style="width:${pct}%"></i></div></div>
        <div class="acc-stat"><span>Assigned pending</span><b>${a.assignedPending}</b></div>
        <div class="acc-stat"><span>Total sent</span><b>${a.sentTotal}</b></div>
      </div>
      <div class="acc-actions">
        <label class="inline-label">Daily limit <input type="number" min="1" max="500" value="${a.dailyLimit}" data-limit="${esc(a.email)}"></label>
        <button class="btn small" type="button" data-send="${esc(a.email)}" ${a.enabled ? '' : 'disabled'}>Send now</button>
        <button class="btn small ghost" type="button" data-assign="${esc(a.email)}">Assign ${status.config.defaultLimit} rows</button>
        <button class="btn small danger" type="button" data-remove="${esc(a.email)}">Remove</button>
      </div>
    </div>`;
  }).join('');
}

function renderJob() {
  const j = status.job;
  const c = status.config;
  const badge = $('jobBadge');
  const body = $('jobBody');

  if (j && j.running) {
    badge.className = 'badge green';
    badge.textContent = 'Sending...';
    const pct = j.accountsTotal ? Math.round((j.accountsDone / j.accountsTotal) * 100) : 0;
    body.innerHTML = `<div class="job-progress">
        <div class="job-line"><span class="spinner"></span><b>${j.mode === 'auto' ? 'Auto send' : 'Manual send'}</b> — ${esc(j.current || 'starting...')}</div>
        <div class="bar big"><i style="width:${pct}%"></i></div>
        <div class="job-nums"><span>Sent: <b>${j.sent}</b></span><span>Failed: <b>${j.failed}</b></span><span>Accounts: <b>${j.accountsDone}/${j.accountsTotal}</b></span></div>
      </div>
      <div class="job-log">${j.log && j.log.length ? j.log.map(esc).join('<br>') : 'Log...'}</div>`;
    return;
  }

  badge.className = 'badge grey';
  badge.textContent = j && j.error ? 'Error' : 'Idle';

  let html = '';
  if (j && j.error) html += `<p class="error-line">Last send error: ${esc(j.error)}</p>`;

  const run = c.lastRun;
  if (run) {
    const when = run.at ? new Date(run.at).toLocaleString() : '';
    html += `<div class="run-summary">
      <div class="job-nums"><span>Last run: <b>${esc(run.mode || 'manual')}</b> · ${esc(when)}</span></div>
      <div class="job-nums"><span>Sent: <b>${run.sent || 0}</b></span><span>Failed: <b>${run.failed || 0}</b></span></div>
      ${run.error ? `<p class="error-line">${esc(run.error)}</p>` : ''}
      ${(run.accounts || []).length ? `<div class="job-log">${run.accounts.map(a => esc(`${a.email}: ${a.sent || 0} sent, ${a.failed || 0} failed${a.error ? ' — error: ' + a.error : (a.message ? ' — ' + a.message : '')}`)).join('<br>')}</div>` : ''}
    </div>`;
  } else {
    html += '<div class="empty-box">Abhi koi mail send nahi hui. "Send Daily Now" dabayein.</div>';
  }

  html += `<div class="schedule-note">${c.scheduleEnabled
    ? `Auto send: daily <b>${esc(c.scheduleTime)}</b> (${esc(c.timezone)})`
    : 'Auto send: off (Settings me on karein)'}</div>`;
  body.innerHTML = html;
}

async function loadRows() {
  const body = $('rowsBody');
  body.innerHTML = '<tr><td colspan="8" class="empty">Loading...</td></tr>';
  try {
    const params = new URLSearchParams({
      filter: rowsState.filter,
      q: rowsState.q,
      page: String(rowsState.page),
      pageSize: String(rowsState.pageSize)
    });
    const data = await api('/api/rows?' + params.toString());
    rowsState.total = data.total;
    rowsState.page = data.page;
    if (!data.rows.length) {
      body.innerHTML = '<tr><td colspan="8" class="empty">Koi row nahi mili.</td></tr>';
    } else {
      body.innerHTML = data.rows.map(rowHtml).join('');
    }
    const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
    $('pagerInfo').textContent = `${data.total} rows · Page ${data.page} of ${pages}`;
    $('btnPrev').disabled = data.page <= 1;
    $('btnNext').disabled = data.page >= pages;
  } catch (e) {
    body.innerHTML = `<tr><td colspan="8" class="empty error-line">${esc(e.message)}</td></tr>`;
    $('pagerInfo').textContent = '—';
    $('btnPrev').disabled = true;
    $('btnNext').disabled = true;
  }
}

function rowHtml(r) {
  const st = r.status || 'Pending';
  const cls = {
    pending: 'badge amber',
    sent: 'badge green',
    error: 'badge red',
    replied: 'badge blue',
    stop: 'badge grey',
    other: 'badge grey'
  }[r.kind] || 'badge grey';
  const action = r.kind === 'error'
    ? `<button class="btn small ghost" type="button" data-retry="${r.rowNum}">Retry</button>`
    : '';
  return `<tr>
    <td class="muted">${r.rowNum}</td>
    <td class="name">${esc(r.legalName)}</td>
    <td>${esc(r.dot)}</td>
    <td class="email">${esc(r.email || '—')}</td>
    <td><span class="${cls}" title="${esc(st)}">${esc(st.length > 26 ? st.slice(0, 25) + '…' : st)}</span></td>
    <td>${esc(r.sentDate || '—')}</td>
    <td class="email">${esc(r.sender || '—')}</td>
    <td>${action}</td>
  </tr>`;
}

function openSettings() {
  const c = status.config;
  $('setSheetId').value = c.sheetId || '';
  $('setTabName').value = c.tabName || '';
  $('setDefaultLimit').value = c.defaultLimit;
  $('setScheduleTime').value = c.scheduleTime || '09:00';
  $('setTimezone').value = c.timezone || 'Asia/Kolkata';
  $('setScheduleEnabled').checked = !!c.scheduleEnabled;

  const sa = c.serviceAccountEmail;
  $('saStatus').textContent = sa ? ('Connected: ' + sa) : 'Not connected. JSON paste karein.';
  $('saStatus').className = sa ? 'muted' : 'warn-line';
  $('btnRemoveServiceAccount').style.display = sa ? '' : 'none';
  $('setServiceAccountJson').value = '';
  $('settingsModal').showModal();
}

function openAccountModal() {
  if (!hasSheet()) {
    showBanner('Pehle Settings me Service Account JSON add karein.', 'warn');
    openSettings();
    return;
  }
  $('accEmail').value = '';
  $('accPassword').value = '';
  $('accountModal').showModal();
}

// ===== EVENTS =====
$('btnSettings').addEventListener('click', openSettings);
$('btnCloseSettings').addEventListener('click', () => $('settingsModal').close());
$('btnCancelSettings').addEventListener('click', () => $('settingsModal').close());

$('settingsForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const body = {
    sheetId: $('setSheetId').value.trim(),
    tabName: $('setTabName').value.trim(),
    defaultLimit: Number($('setDefaultLimit').value),
    scheduleTime: $('setScheduleTime').value,
    timezone: $('setTimezone').value.trim(),
    scheduleEnabled: $('setScheduleEnabled').checked
  };
  try {
    await api('/api/settings', { method: 'POST', body });
    $('settingsModal').close();
    showBanner('Settings save ho gaye.', 'success');
    await refreshAll();
  } catch (e) {
    showBanner(e.message, 'error');
  }
});

$('btnSaveServiceAccount').addEventListener('click', async () => {
  let text = $('setServiceAccountJson').value.trim();
  const file = $('saFile').files && $('saFile').files[0];
  if (!text && file) {
    text = await new Promise((res) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result || ''));
      r.onerror = () => res('');
      r.readAsText(file);
    });
  }
  if (!text) {
    showBanner('JSON paste karein ya file choose karein.', 'warn');
    return;
  }
  try {
    const r = await api('/api/service-account', { method: 'POST', body: { json: text } });
    $('setServiceAccountJson').value = '';
    $('saFile').value = '';
    if (r.sheetOk) {
      showBanner('Service Account save ho gaya. Sheet access OK.', 'success');
    } else {
      showBanner('Service Account save ho gaya. Sheet read abhi fail: ' + (r.warning || 'Sheet share check karein.'), 'warn');
    }
    await refreshAll();
  } catch (e) {
    showBanner(e.message, 'error');
  }
});

$('saFile').addEventListener('change', (e) => {
  const file = e.target.files && e.target.files[0];
  if (!file) return;
  const r = new FileReader();
  r.onload = () => { $('setServiceAccountJson').value = String(r.result || ''); };
  r.readAsText(file);
});

$('btnRemoveServiceAccount').addEventListener('click', async () => {
  if (!confirm('Service Account remove karein? Sheet access band ho jayega.')) return;
  try {
    await api('/api/service-account/remove', { method: 'POST', body: {} });
    showBanner('Service Account remove ho gaya.', 'success');
    await refreshAll();
  } catch (e) {
    showBanner(e.message, 'error');
  }
});

$('btnSendAll').addEventListener('click', async () => {
  if (!confirm('Sab active Gmail accounts se aaj ka daily send start karein?')) return;
  try {
    await api('/api/send', { method: 'POST', body: {} });
    showBanner('Daily send start ho gaya.', 'success');
    await loadStatus();
  } catch (e) {
    showBanner(e.message, 'error');
  }
});

$('btnAddAccount').addEventListener('click', openAccountModal);

$('setupCard').addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  if (btn.hasAttribute('data-open-settings')) openSettings();
  if (btn.hasAttribute('data-open-account')) openAccountModal();
});

$('btnCloseAccount').addEventListener('click', () => $('accountModal').close());
$('btnCancelAccount').addEventListener('click', () => $('accountModal').close());

$('accountForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const body = {
    email: $('accEmail').value.trim(),
    appPassword: $('accPassword').value.trim()
  };
  try {
    await api('/api/accounts/add', { method: 'POST', body });
    $('accountModal').close();
    showBanner('Gmail account add ho gaya. App password test pass hua.', 'success');
    await refreshAll();
  } catch (e) {
    showBanner(e.message, 'error');
  }
});

$('accountsList').addEventListener('click', async (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  const sendEmail = btn.getAttribute('data-send');
  const assignEmail = btn.getAttribute('data-assign');
  const removeEmail = btn.getAttribute('data-remove');
  try {
    if (sendEmail) {
      if (!confirm(`Sirf ${sendEmail} se aaj ka pending mail bhejein?`)) return;
      await api('/api/send', { method: 'POST', body: { account: sendEmail } });
      showBanner('Send start ho gaya.', 'success');
      await loadStatus();
      loadRows();
    } else if (assignEmail) {
      const r = await api('/api/accounts/assign', {
        method: 'POST',
        body: { email: assignEmail, count: status.config.defaultLimit }
      });
      showBanner(
        r.claimed ? `${r.claimed} pending rows ${assignEmail} ko di gayi.` : 'Koi unassigned pending row nahi mili.',
        r.claimed ? 'success' : 'info'
      );
      await loadStatus();
      loadRows();
    } else if (removeEmail) {
      if (!confirm(`${removeEmail} remove karein? Is account ke pending rows unassigned ho jayenge.`)) return;
      const r = await api('/api/accounts/remove', { method: 'POST', body: { email: removeEmail } });
      showBanner(`Account remove ho gaya. ${r.claimed ? r.claimed : r.released} pending rows unassigned hue.`, 'success');
      await refreshAll();
    }
  } catch (err) {
    showBanner(err.message, 'error');
  }
});

$('accountsList').addEventListener('change', async (e) => {
  const t = e.target;
  try {
    if (t.matches('input[data-toggle]')) {
      await api('/api/accounts/toggle', {
        method: 'POST',
        body: { email: t.getAttribute('data-toggle'), enabled: t.checked }
      });
      showBanner(t.checked ? 'Account active hai.' : 'Account pause ho gaya.', 'success');
      await loadStatus();
    } else if (t.matches('input[data-limit]')) {
      await api('/api/accounts/limit', {
        method: 'POST',
        body: { email: t.getAttribute('data-limit'), dailyLimit: Number(t.value) }
      });
      showBanner('Daily limit save ho gaya.', 'success');
      await loadStatus();
    }
  } catch (err) {
    showBanner(err.message, 'error');
    await loadStatus();
  }
});

$('rowsBody').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-retry]');
  if (!btn) return;
  try {
    await api('/api/rows/reset', { method: 'POST', body: { rowNum: Number(btn.getAttribute('data-retry')) } });
    showBanner('Row wapas Pending ho gayi. Ab dobara send ho sakti hai.', 'success');
    await loadStatus();
    loadRows();
  } catch (err) {
    showBanner(err.message, 'error');
  }
});

$('filter').addEventListener('change', (e) => {
  rowsState.filter = e.target.value;
  rowsState.page = 1;
  loadRows();
});

$('search').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    rowsState.q = e.target.value.trim();
    rowsState.page = 1;
    loadRows();
  }, 300);
});

$('btnRefresh').addEventListener('click', async () => {
  await loadStatus();
  loadRows();
});

$('btnPrev').addEventListener('click', () => {
  if (rowsState.page > 1) {
    rowsState.page--;
    loadRows();
  }
});

$('btnNext').addEventListener('click', () => {
  rowsState.page++;
  loadRows();
});

window.addEventListener('focus', () => {
  if (status) loadStatus();
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && status) loadStatus();
});

// ===== INIT =====
(function init() {
  loadStatus();
})();
