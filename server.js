'use strict';

// Ascent Dispatch Dashboard
// Zero-dependency Node server: reads leads from Google Sheet (service account),
// sends mail from multiple Gmail accounts (SMTP + app password), shows everything
// in a browser UI.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const tls = require('tls');

const PORT = Number(process.env.PORT || 3001);
const HOST = process.env.HOST || '0.0.0.0';
const ROOT = __dirname;
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const ACCOUNTS_FILE = path.join(DATA_DIR, 'accounts.json');
const SERVICE_ACCOUNT_FILE = path.join(DATA_DIR, 'service-account.json');
const PUBLIC_DIR = path.join(ROOT, 'public');

const DEFAULT_CONFIG = {
  sheetId: '1oIuT68PqSrGumkS8qcjK9WtLRvUmN34Tiq97if4m11E',
  tabName: 'FMCSA Carriers',
  defaultLimit: 50,
  scheduleTime: '09:00',
  scheduleEnabled: false,
  timezone: 'Asia/Kolkata',
  lastAutoRunDate: '',
  lastRun: null
};

const BRAND = {
  company: 'Ascent Transport Solutions',
  senderName: 'Sam',
  website: 'https://ascent-transport.com',
  onboardUrl: 'https://www.ascent-transport.com/#onboarding',
  dispatchEmail: 'dispatch@ascent-transport.com',
  salesEmail: 'sales@ascent-transport.com',
  fee: 'discussed with our sales team'
};

const SHEETS_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';
const SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const SMTP_HOST = 'smtp.gmail.com';
const SMTP_PORT = 465;

const FINAL_STATUSES = new Set(['sent', 'drafted', 'replied']);

// ===== STATE =====
let config = loadConfig();
let accounts = loadAccounts();
let saToken = '';
let saTokenExpiry = 0;
let sendRunning = false;
let job = null;

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function loadConfig() {
  ensureDataDir();
  let saved = {};
  try {
    if (fs.existsSync(CONFIG_FILE)) saved = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) || {};
  } catch (e) {
    console.error('config read failed:', e.message);
  }
  return { ...DEFAULT_CONFIG, ...saved };
}

function saveConfig() {
  ensureDataDir();
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
}

function loadAccounts() {
  ensureDataDir();
  try {
    if (fs.existsSync(ACCOUNTS_FILE)) {
      const list = JSON.parse(fs.readFileSync(ACCOUNTS_FILE, 'utf8'));
      if (Array.isArray(list)) return list;
    }
  } catch (e) {
    console.error('accounts read failed:', e.message);
  }
  return [];
}

function saveAccounts() {
  ensureDataDir();
  fs.writeFileSync(ACCOUNTS_FILE, JSON.stringify(accounts, null, 2));
}

// ===== SMALL HELPERS =====
function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

function errMessage(e) {
  if (!e) return 'Unknown error';
  if (e.message) return e.message;
  return String(e);
}

function shorten(s, n) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function rangeA1(tab, a1) {
  return "'" + String(tab).replace(/'/g, "''") + "'!" + a1;
}

function ymdInTz(date, tz) {
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz || 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit'
    });
    return fmt.format(date);
  } catch (e) {
    return date.toISOString().slice(0, 10);
  }
}

function nowParts(tz) {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz || 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });
  const p = {};
  fmt.formatToParts(new Date()).forEach(x => { p[x.type] = x.value; });
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

function dateToYmd(v) {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'number') {
    const ms = Math.round((v - 25569) * 86400000);
    const d = new Date(ms);
    return isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})-(\d{1,2})-(\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  const d = new Date(s);
  return isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
}

function statusKind(status) {
  const s = String(status || '').trim().toLowerCase();
  if (!s || s === 'pending') return 'pending';
  if (s === 'sent' || s === 'drafted') return 'sent';
  if (s.startsWith('error')) return 'error';
  if (s === 'replied') return 'replied';
  if (s.startsWith('unsub') || s === 'stop' || s === 'bounced') return 'stop';
  return 'other';
}

function publicConfig() {
  const sa = serviceAccountInfo();
  return {
    hasServiceAccount: !!sa,
    serviceAccountEmail: sa ? sa.email : '',
    sheetId: config.sheetId,
    tabName: config.tabName,
    defaultLimit: Number(config.defaultLimit) || 50,
    scheduleTime: config.scheduleTime,
    scheduleEnabled: !!config.scheduleEnabled,
    timezone: config.timezone,
    lastAutoRunDate: config.lastAutoRunDate || '',
    lastRun: config.lastRun || null
  };
}

// ===== SERVICE ACCOUNT (Sheet access) =====
function loadServiceAccount() {
  try {
    if (!fs.existsSync(SERVICE_ACCOUNT_FILE)) return null;
    const j = JSON.parse(fs.readFileSync(SERVICE_ACCOUNT_FILE, 'utf8'));
    if (!j || !j.client_email || !j.private_key) return null;
    return j;
  } catch (e) {
    return null;
  }
}

function serviceAccountInfo() {
  const sa = loadServiceAccount();
  return sa ? { email: sa.client_email, projectId: sa.project_id || '' } : null;
}

function resetServiceAccountToken() {
  saToken = '';
  saTokenExpiry = 0;
}

async function getServiceAccountToken() {
  const sa = loadServiceAccount();
  if (!sa) throw new Error('Pehle Settings me Service Account JSON daalein.');
  if (saToken && Date.now() < saTokenExpiry - 60000) return saToken;

  const now = Math.floor(Date.now() / 1000);
  const tokenUri = sa.token_uri || 'https://oauth2.googleapis.com/token';
  const b64url = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
  const unsigned = b64url({ alg: 'RS256', typ: 'JWT' }) + '.' + b64url({
    iss: sa.client_email,
    scope: SHEETS_SCOPE,
    aud: tokenUri,
    iat: now,
    exp: now + 3600
  });
  let signature;
  try {
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(unsigned);
    signer.end();
    signature = signer.sign(String(sa.private_key).replace(/\\n/g, '\n')).toString('base64url');
  } catch (e) {
    throw new Error('Service Account ki private key galat hai. Naya JSON key download karein.');
  }
  const assertion = unsigned + '.' + signature;

  const res = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion
    })
  });
  let j = {};
  try { j = await res.json(); } catch (e) { /* ignore */ }
  if (!res.ok) {
    if (j.error === 'invalid_grant') {
      throw new Error('Service Account key galat hai ya delete ho gayi. Google Cloud me naya JSON key banayein.');
    }
    throw new Error(j.error_description || j.error || ('Google token error ' + res.status));
  }
  saToken = j.access_token;
  saTokenExpiry = Date.now() + ((Number(j.expires_in) || 3600) * 1000);
  return saToken;
}

function sheetOwner() {
  return serviceAccountInfo();
}

// ===== SHEETS =====
async function sheetsRequest(method, pathAndQuery, body) {
  const doFetch = async (token) => fetch(SHEETS_BASE + pathAndQuery, {
    method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  let token = await getServiceAccountToken();
  let res = await doFetch(token);
  if (res.status === 401) {
    resetServiceAccountToken();
    token = await getServiceAccountToken();
    res = await doFetch(token);
  }
  const text = await res.text();
  let json = {};
  try { json = JSON.parse(text); } catch (e) { /* ignore */ }
  if (!res.ok) {
    const msg = (json.error && json.error.message) || ('Sheets API error ' + res.status);
    throw new Error(msg);
  }
  return json;
}

function friendlySheetError(msg) {
  const m = String(msg || '');
  const sa = serviceAccountInfo();
  if (/Unable to parse range/i.test(m)) {
    return `Sheet tab "${config.tabName}" nahi mila. Settings me tab ka naam theek karein.`;
  }
  if (/permission|PERMISSION_DENIED|caller does not have/i.test(m)) {
    return `Sheet share nahi hua hai. Sheet → Share me ${sa ? sa.email : 'service account email'} ko Editor add karein, phir dobara try karein.`;
  }
  if (/not found/i.test(m) && /spreadsheet/i.test(m)) {
    return 'Sheet ID galat hai. Settings me Sheet ID check karein.';
  }
  if (/has not been used|is disabled|SERVICE_DISABLED/i.test(m)) {
    return m + ' — Google Cloud me Google Sheets API enable karein.';
  }
  return m;
}

function parseSheetValues(values) {
  if (!values || !values.length) return { headers: [], col: {}, rows: [] };
  const headers = (values[0] || []).map(h => String(h == null ? '' : h).trim());
  const col = {
    list_type: 0,
    list_date: 1,
    usdot_number: 2,
    legal_name: 3,
    email: 4,
    mail_status: 5,
    mail_sent_date: 6,
    sender_email: 7
  };
  headers.forEach((h, i) => {
    const key = h.toLowerCase().replace(/\s+/g, '_');
    if (key in col) col[key] = i;
  });

  const rows = [];
  for (let i = 1; i < values.length; i++) {
    const raw = values[i] || [];
    const cell = (idx) => {
      const v = raw[idx];
      return v === null || v === undefined ? '' : String(v).trim();
    };
    const sentYmd = dateToYmd(raw[col.mail_sent_date]);
    const row = {
      rowNum: i + 1,
      listType: cell(col.list_type),
      listDate: cell(col.list_date),
      dot: cell(col.usdot_number),
      legalName: cell(col.legal_name),
      email: cell(col.email).toLowerCase(),
      status: cell(col.mail_status),
      sentDate: sentYmd,
      sender: cell(col.sender_email).toLowerCase()
    };
    if (!row.legalName && !row.email && !row.dot) continue;
    rows.push(row);
  }
  return { headers, col, rows };
}

async function readSheet() {
  if (!sheetOwner()) throw httpError(400, 'Pehle Settings me Service Account JSON daalein.');
  if (!config.sheetId) throw httpError(400, 'Settings me Sheet ID daalein.');
  const tab = config.tabName || 'FMCSA Carriers';
  const rng = rangeA1(tab, 'A1:H');
  let data;
  try {
    data = await sheetsRequest(
      'GET',
      `/${encodeURIComponent(config.sheetId)}/values/${encodeURIComponent(rng)}?majorDimension=ROWS&valueRenderOption=FORMATTED_VALUE`
    );
  } catch (e) {
    throw httpError(502, friendlySheetError(errMessage(e)));
  }
  return parseSheetValues(data.values || []);
}

async function sheetsWrite(rng, values) {
  return sheetsRequest(
    'PUT',
    `/${encodeURIComponent(config.sheetId)}/values/${encodeURIComponent(rng)}?valueInputOption=RAW`,
    { values }
  );
}

async function batchWrite(data) {
  if (!data.length) return;
  return sheetsRequest(
    'POST',
    `/${encodeURIComponent(config.sheetId)}/values:batchUpdate`,
    { valueInputOption: 'RAW', data }
  );
}

async function claimRows(email, count, sheetMaybe) {
  const em = String(email || '').toLowerCase();
  if (!em || count <= 0) return { claimed: 0 };
  const sheet = sheetMaybe || await readSheet();
  const picked = sheet.rows.filter(r => {
    if (!r.email || r.email.indexOf('@') < 1) return false;
    if (statusKind(r.status) !== 'pending') return false;
    if (r.sender) return false;
    return true;
  }).slice(0, count);
  if (!picked.length) return { claimed: 0 };
  const data = picked.map(r => ({
    range: rangeA1(config.tabName, `F${r.rowNum}:H${r.rowNum}`),
    values: [[r.status || 'Pending', '', em]]
  }));
  await batchWrite(data);
  return { claimed: picked.length };
}

// ===== MAIL TEMPLATE + MIME =====
function buildMail(row) {
  const plainName = row.legalName || 'your company';
  const dot = row.dot || 'N/A';
  const name = escapeHtml(plainName);
  const subject = `Quick question about ${plainName}'s trucks`;

  const text = [
    'Hi Owner,',
    '',
    `I came across ${plainName} (USDOT ${dot}) and saw you run trucks. Are you open to extra loads?`,
    '',
    `We are ${BRAND.company}. We do dispatch for carriers like yours: we find loads, negotiate rates, handle broker paperwork, and track the load. You just drive.`,
    '',
    `Our fee is ${BRAND.fee}. No upfront fee.`,
    '',
    `Dispatch/Sales contact: ${BRAND.dispatchEmail} | ${BRAND.salesEmail} | ${BRAND.website}`,
    '',
    'If you have a truck available this week, reply with your truck type and current location. I will send you load options today.',
    '',
    `Onboard now: ${BRAND.onboardUrl}`,
    '',
    'Best regards,',
    BRAND.senderName,
    BRAND.company,
    BRAND.website,
    '',
    'Reply STOP to opt out.'
  ].join('\n');

  const html = `<!doctype html>
<html><body style="margin:0;padding:0;background:#f5f7fb;">
<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#1f2937;max-width:600px;margin:0 auto;padding:26px 22px;background:#ffffff;">
<p style="margin:0 0 14px;">Hi Owner,</p>
<p style="margin:0 0 14px;">I came across <strong>${name}</strong> (USDOT ${escapeHtml(dot)}) and saw you run trucks. Are you open to extra loads?</p>
<p style="margin:0 0 14px;">We are ${BRAND.company}. We do dispatch for carriers like yours: we find loads, negotiate rates, handle broker paperwork, and track the load. You just drive.</p>
<p style="margin:0 0 14px;">Our fee is ${BRAND.fee}. No upfront fee.</p>
<p style="margin:0 0 14px;">Dispatch/Sales contact: <a href="mailto:${BRAND.dispatchEmail}" style="color:#1d4ed8;text-decoration:none;">${BRAND.dispatchEmail}</a> | <a href="mailto:${BRAND.salesEmail}" style="color:#1d4ed8;text-decoration:none;">${BRAND.salesEmail}</a> | <a href="${BRAND.website}" style="color:#1d4ed8;text-decoration:none;">${BRAND.website}</a></p>
<p style="margin:0 0 14px;">If you have a truck available this week, reply with your truck type and current location. I will send you load options today.</p>
<p style="margin:26px 0 22px;"><a href="${BRAND.onboardUrl}" style="display:inline-block;background:#2563eb;color:#ffffff;font-weight:bold;font-size:15px;text-decoration:none;padding:12px 26px;border-radius:8px;">Onboard Now</a></p>
<p style="margin:0;">Best regards,<br><strong>${BRAND.senderName}</strong><br>${BRAND.company}<br><a href="${BRAND.website}" style="color:#1d4ed8;text-decoration:none;">${BRAND.website}</a></p>
<hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px;">
<p style="margin:0;font-size:12px;color:#6b7280;">Reply STOP to opt out.</p>
</div>
</body></html>`;

  return { subject, text, html };
}

function encodeHeader(s) {
  const str = String(s || '');
  if (/^[\x20-\x7E]*$/.test(str)) return str;
  return '=?UTF-8?B?' + Buffer.from(str, 'utf8').toString('base64') + '?=';
}

function buildMime({ fromEmail, to, subject, text, html }) {
  const boundary = 'ascent_' + crypto.randomBytes(10).toString('hex');
  const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
  const lines = [
    `From: ${BRAND.senderName} <${fromEmail}>`,
    `To: <${to}>`,
    `Reply-To: <${BRAND.dispatchEmail}>`,
    `Subject: ${encodeHeader(subject)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64(text),
    `--${boundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64(html),
    `--${boundary}--`,
    ''
  ];
  return lines.join('\r\n');
}

// Kept for older tests: same mail as Gmail API base64url "raw" format.
function buildRawMail(opts) {
  return Buffer.from(buildMime(opts), 'utf8').toString('base64url');
}

// ===== GMAIL SMTP SEND (app password) =====
function dotStuff(s) {
  const m = String(s).replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
  return (m.startsWith('.') ? '.' : '') + m.replace(/\r\n\./g, '\r\n..');
}

function smtpSend(acc, to, subject, text, html, opts) {
  const verifyOnly = !!(opts && opts.verifyOnly);
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host: SMTP_HOST, port: SMTP_PORT, servername: SMTP_HOST });
    socket.setTimeout(30000);
    let buf = '';
    let done = false;
    const queue = [];
    const waiters = [];

    function finish(err, val) {
      if (done) return;
      done = true;
      try { socket.destroy(); } catch (e) { /* ignore */ }
      if (err) reject(err instanceof Error ? err : new Error(String(err)));
      else resolve(val);
    }
    function read() {
      if (queue.length) return Promise.resolve(queue.shift());
      return new Promise((res) => waiters.push(res));
    }
    function send(line) { socket.write(line); }
    function expect(r, codes, errMsg) {
      if (codes.indexOf(r.code) < 0) {
        throw new Error(errMsg ? errMsg(r) : ('Gmail SMTP error: ' + r.line));
      }
    }

    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        if (/^\d{3}-/.test(line)) continue;
        if (/^\d{3} /.test(line)) {
          const r = { code: Number(line.slice(0, 3)), line };
          const w = waiters.shift();
          if (w) w(r); else queue.push(r);
        }
      }
    });
    socket.on('timeout', () => finish(new Error('Gmail SMTP timeout. Internet connection check karein.')));
    socket.on('error', (e) => finish(new Error('Gmail SMTP connect nahi hua: ' + e.message)));
    socket.on('close', () => { if (!done) finish(new Error('Gmail SMTP connection band ho gaya.')); });

    (async () => {
      let r = await read();
      expect(r, [220]);
      send('EHLO localhost\r\n'); r = await read(); expect(r, [250]);
      send('AUTH LOGIN\r\n'); r = await read();
      expect(r, [334], (x) => 'Gmail ne AUTH LOGIN accept nahi kiya: ' + x.line);
      send(Buffer.from(String(acc.email)).toString('base64') + '\r\n'); r = await read(); expect(r, [334]);
      send(Buffer.from(String(acc.appPassword)).toString('base64') + '\r\n'); r = await read();
      if (r.code !== 235) {
        throw new Error('Gmail login fail. App password galat hai ya 2-Step Verification off hai. Naya app password banayein.');
      }
      if (verifyOnly) {
        send('QUIT\r\n');
        finish(null, { ok: true });
        return;
      }
      send('MAIL FROM:<' + acc.email + '>\r\n'); r = await read();
      expect(r, [250], (x) => 'Gmail ne sender reject kiya: ' + x.line);
      send('RCPT TO:<' + to + '>\r\n'); r = await read();
      if (r.code !== 250 && r.code !== 251) {
        throw new Error('Gmail ne is address ko reject kiya (' + to + '): ' + r.line);
      }
      send('DATA\r\n'); r = await read();
      expect(r, [354], (x) => 'Gmail ne DATA accept nahi kiya: ' + x.line);
      const mime = buildMime({ fromEmail: acc.email, to, subject, text, html });
      send(dotStuff(mime) + '\r\n.\r\n'); r = await read();
      if (r.code !== 250) throw new Error('Gmail ne mail reject kiya: ' + r.line);
      send('QUIT\r\n');
      finish(null, { ok: true });
    })().catch((e) => finish(e));
  });
}

async function gmailSend(acc, to, subject, text, html) {
  if (!acc.appPassword) throw new Error(`${acc.email}: app password save nahi hai. Account dobara add karein.`);
  return smtpSend(acc, to, subject, text, html);
}

// ===== ACCOUNTS =====
function getAccount(email) {
  const em = String(email || '').trim().toLowerCase();
  return accounts.find(a => String(a.email || '').toLowerCase() === em) || null;
}

function enabledAccounts() {
  return accounts.filter(a => a.enabled !== false && a.email);
}

async function handleAddAccount(body) {
  const b = body || {};
  const email = String(b.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw httpError(400, 'Gmail address galat hai.');
  const appPassword = String(b.appPassword || '').replace(/\s+/g, '');
  if (!appPassword) throw httpError(400, 'App password daalein.');

  const existing = getAccount(email);
  const prevPassword = existing ? existing.appPassword : '';
  const acc = existing || {
    email,
    enabled: true,
    dailyLimit: Number(config.defaultLimit) || 50,
    addedAt: new Date().toISOString()
  };
  acc.appPassword = appPassword;
  try {
    await smtpSend(acc, '', '', '', '', { verifyOnly: true });
  } catch (e) {
    acc.appPassword = prevPassword;
    throw httpError(400, errMessage(e));
  }
  if (!existing) accounts.push(acc);
  saveAccounts();
  return { ok: true, email };
}

function handleAccountToggle(body) {
  const acc = getAccount(body.email);
  if (!acc) throw httpError(404, 'Account nahi mila.');
  acc.enabled = !!body.enabled;
  saveAccounts();
  return { ok: true, enabled: acc.enabled };
}

function handleAccountLimit(body) {
  const acc = getAccount(body.email);
  if (!acc) throw httpError(404, 'Account nahi mila.');
  const n = Number(body.dailyLimit);
  if (!Number.isFinite(n) || n < 1 || n > 500) throw httpError(400, 'Daily limit 1 se 500 ke beech rakhein.');
  acc.dailyLimit = Math.floor(n);
  saveAccounts();
  return { ok: true, dailyLimit: acc.dailyLimit };
}

async function handleRemoveAccount(body) {
  const acc = getAccount(body.email);
  if (!acc) throw httpError(404, 'Account nahi mila.');
  const email = acc.email.toLowerCase();
  accounts = accounts.filter(a => a.email.toLowerCase() !== email);
  saveAccounts();

  let released = 0;
  if (sheetOwner()) {
    try {
      const { rows } = await readSheet();
      const pending = rows.filter(r => r.sender === email && statusKind(r.status) === 'pending');
      if (pending.length) {
        const data = pending.map(r => ({
          range: rangeA1(config.tabName, `H${r.rowNum}`),
          values: [['']]
        }));
        await batchWrite(data);
        released = pending.length;
      }
    } catch (e) { /* release failure is not fatal */ }
  }
  return { ok: true, released };
}

async function handleAssign(body) {
  if (!sheetOwner()) throw httpError(400, 'Pehle Settings me Service Account JSON daalein.');
  const acc = getAccount(body.email);
  if (!acc) throw httpError(404, 'Account nahi mila.');
  const count = Math.min(500, Math.max(1, Number(body.count) || Number(acc.dailyLimit) || Number(config.defaultLimit) || 50));
  const r = await claimRows(acc.email, count);
  return { ok: true, claimed: r.claimed };
}

// ===== SEND LOGIC =====
async function sendForAccount(acc) {
  const email = String(acc.email || '').toLowerCase();
  const limit = Math.max(1, Number(acc.dailyLimit || config.defaultLimit || 50));
  const today = ymdInTz(new Date(), config.timezone || 'Asia/Kolkata');

  let sheet = await readSheet();
  const sentToday = sheet.rows.filter(r =>
    r.sender === email && r.sentDate === today && statusKind(r.status) === 'sent'
  ).length;
  const quota = limit - sentToday;
  if (quota <= 0) {
    return {
      email: acc.email, sent: 0, failed: 0, errors: [], claimed: 0,
      message: `Aaj ka limit pura (${sentToday}/${limit}).`
    };
  }

  const assignedPending = sheet.rows.filter(r =>
    r.sender === email && r.email.indexOf('@') > 0 && statusKind(r.status) === 'pending'
  ).length;
  let claimed = 0;
  if (assignedPending < quota) {
    const c = await claimRows(email, quota - assignedPending, sheet);
    claimed = c.claimed;
    if (claimed) sheet = await readSheet();
  }

  const queue = sheet.rows.filter(r =>
    r.sender === email && r.email.indexOf('@') > 0 && statusKind(r.status) === 'pending'
  );
  if (!queue.length) {
    return {
      email: acc.email, sent: 0, failed: 0, errors: [], claimed,
      message: sentToday
        ? `Aaj ${sentToday}/${limit} bhej chuke. Naye pending rows nahi hain.`
        : 'Is account ke liye koi pending row nahi hai.'
    };
  }

  let sent = 0;
  let failed = 0;
  const errors = [];

  for (const row of queue) {
    if (sent >= quota) break;
    if (failed >= 5) break;
    try {
      const mail = buildMail(row);
      await gmailSend(acc, row.email, mail.subject, mail.text, mail.html);
      await sheetsWrite(rangeA1(config.tabName, `F${row.rowNum}:H${row.rowNum}`), [['Sent', today, email]]);
      sent++;
    } catch (e) {
      failed++;
      const msg = shorten(errMessage(e), 120);
      errors.push({ row: row.rowNum, email: row.email, error: msg });
      try {
        await sheetsWrite(rangeA1(config.tabName, `F${row.rowNum}:H${row.rowNum}`), [['Error: ' + msg, '', email]]);
      } catch (e2) { /* ignore write error */ }
      if (/app password|login fail/i.test(msg)) break;
    }
  }

  return {
    email: acc.email, sent, failed, errors, claimed,
    message: failed >= 5 ? 'Kai errors aaye, isliye ruk gaya. Error rows dekhein.' : ''
  };
}

function startDailySend({ mode, onlyAccount }) {
  if (sendRunning) {
    throw httpError(409, 'Ek send abhi chal raha hai. Thoda ruk kar dobara try karein.');
  }
  if (!sheetOwner()) throw httpError(400, 'Pehle Settings me Service Account JSON daalein (Sheet access ke liye).');

  let list = enabledAccounts();
  if (onlyAccount) {
    const em = String(onlyAccount).trim().toLowerCase();
    list = list.filter(a => a.email.toLowerCase() === em);
    if (!list.length) throw httpError(404, 'Ye account active nahi hai ya mila nahi.');
  } else if (!list.length) {
    throw httpError(400, 'Koi active Gmail account nahi hai. Pehle account add karein.');
  }

  sendRunning = true;
  job = {
    running: true,
    mode: mode || 'manual',
    onlyAccount: onlyAccount || null,
    startedAt: new Date().toISOString(),
    current: '',
    accountsTotal: list.length,
    accountsDone: 0,
    sent: 0,
    failed: 0,
    log: [],
    finishedAt: null,
    error: null,
    summary: null
  };

  runDaily({ mode: mode || 'manual', list })
    .catch((e) => {
      const msg = errMessage(e);
      job.error = msg;
      job.log.push('Error: ' + msg);
      job.finishedAt = new Date().toISOString();
      config.lastRun = { at: new Date().toISOString(), mode: job.mode, sent: job.sent, failed: job.failed, error: msg, accounts: [] };
      saveConfig();
    })
    .finally(() => {
      job.running = false;
      if (!job.finishedAt) job.finishedAt = new Date().toISOString();
      sendRunning = false;
    });
}

async function runDaily({ mode, list }) {
  const results = [];
  for (const acc of list) {
    job.current = acc.email;
    try {
      const r = await sendForAccount(acc);
      results.push(r);
      job.sent += r.sent;
      job.failed += r.failed;
      job.accountsDone++;
      job.log.push(`${acc.email}: ${r.sent} sent, ${r.failed} failed${r.message ? ' — ' + r.message : ''}`);
      (r.errors || []).forEach(e => job.log.push(`  row ${e.row} (${e.email}): ${e.error}`));
    } catch (e) {
      const msg = errMessage(e);
      job.accountsDone++;
      job.failed++;
      job.log.push(`${acc.email}: error — ${msg}`);
      results.push({ email: acc.email, sent: 0, failed: 0, error: msg, errors: [] });
    }
    if (job.log.length > 200) job.log = job.log.slice(-200);
  }
  job.current = '';
  const summary = {
    at: new Date().toISOString(),
    mode,
    sent: job.sent,
    failed: job.failed,
    accounts: results.map(r => ({
      email: r.email,
      sent: r.sent,
      failed: r.failed,
      message: r.message || '',
      error: r.error || ''
    }))
  };
  config.lastRun = summary;
  saveConfig();
  job.summary = summary;
  job.running = false;
  job.finishedAt = new Date().toISOString();
}

// ===== SCHEDULER =====
async function schedulerTick() {
  if (!config.scheduleEnabled || sendRunning) return;
  try {
    const parts = nowParts(config.timezone || 'Asia/Kolkata');
    if (parts.time >= config.scheduleTime && config.lastAutoRunDate !== parts.date) {
      config.lastAutoRunDate = parts.date;
      saveConfig();
      console.log(`[auto ${parts.date} ${parts.time}] daily send start`);
      try {
        startDailySend({ mode: 'auto', onlyAccount: null });
      } catch (e) {
        const msg = errMessage(e);
        console.error('[auto] start failed:', msg);
        config.lastRun = { at: new Date().toISOString(), mode: 'auto', sent: 0, failed: 0, error: msg, accounts: [] };
        saveConfig();
      }
    }
  } catch (e) {
    console.error('scheduler error:', errMessage(e));
  }
}

// ===== API HANDLERS =====
async function buildStatus() {
  const owner = sheetOwner();
  const out = {
    config: publicConfig(),
    accounts: [],
    sheet: null,
    sheetError: null,
    job: job ? { ...job } : null,
    running: sendRunning
  };

  let rows = null;
  if (owner) {
    try {
      rows = (await readSheet()).rows;
    } catch (e) {
      out.sheetError = errMessage(e);
    }
  }

  const today = ymdInTz(new Date(), config.timezone || 'Asia/Kolkata');
  const map = new Map();
  accounts.forEach(a => {
    const em = String(a.email || '').toLowerCase();
    if (!em) return;
    map.set(em, {
      email: a.email,
      enabled: a.enabled !== false,
      dailyLimit: Math.max(1, Number(a.dailyLimit || config.defaultLimit || 50)),
      addedAt: a.addedAt || '',
      hasPassword: !!a.appPassword,
      sentToday: 0,
      assignedPending: 0,
      sentTotal: 0
    });
  });

  if (rows) {
    const s = { totalRows: rows.length, withEmail: 0, pendingReady: 0, pendingUnassigned: 0, sentTotal: 0, sentToday: 0, errors: 0, noEmail: 0 };
    rows.forEach(r => {
      const hasEmail = r.email.indexOf('@') > 0;
      const kind = statusKind(r.status);
      if (hasEmail) s.withEmail++; else s.noEmail++;
      if (hasEmail && kind === 'pending') {
        s.pendingReady++;
        if (!r.sender) s.pendingUnassigned++;
      }
      if (kind === 'sent') {
        s.sentTotal++;
        if (r.sentDate === today) s.sentToday++;
      }
      if (kind === 'error') s.errors++;
      const m = r.sender ? map.get(r.sender) : null;
      if (m) {
        if (kind === 'sent') {
          m.sentTotal++;
          if (r.sentDate === today) m.sentToday++;
        }
        if (hasEmail && kind === 'pending') m.assignedPending++;
      }
    });
    out.sheet = s;
  }

  out.accounts = Array.from(map.values()).sort((a, b) => String(a.addedAt).localeCompare(String(b.addedAt)));
  out.today = today;
  return out;
}

function handleSettings(body) {
  const b = body || {};
  const beforeEnabled = !!config.scheduleEnabled;

  if (typeof b.sheetId === 'string' && b.sheetId.trim()) config.sheetId = b.sheetId.trim();
  if (typeof b.tabName === 'string' && b.tabName.trim()) config.tabName = b.tabName.trim();
  if (b.defaultLimit !== undefined) {
    const n = Number(b.defaultLimit);
    if (Number.isFinite(n) && n >= 1 && n <= 500) config.defaultLimit = Math.floor(n);
  }
  if (typeof b.scheduleTime === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(b.scheduleTime)) {
    config.scheduleTime = b.scheduleTime;
  }
  if (typeof b.timezone === 'string' && b.timezone.trim()) {
    const tz = b.timezone.trim();
    try {
      new Intl.DateTimeFormat('en-GB', { timeZone: tz });
      config.timezone = tz;
    } catch (e) {
      throw httpError(400, 'Time zone galat hai (jaise Asia/Kolkata).');
    }
  }
  if (b.scheduleEnabled !== undefined) config.scheduleEnabled = !!b.scheduleEnabled;

  // Enabling auto after today's scheduled time -> first run is tomorrow.
  if (!beforeEnabled && config.scheduleEnabled) {
    const parts = nowParts(config.timezone);
    if (parts.time >= config.scheduleTime) config.lastAutoRunDate = parts.date;
  }
  saveConfig();
  return { ok: true, config: publicConfig() };
}

async function handleServiceAccount(body) {
  const text = String((body && body.json) || '').trim();
  if (!text) throw httpError(400, 'Service Account JSON paste karein ya file choose karein.');
  let j;
  try {
    j = JSON.parse(text);
  } catch (e) {
    throw httpError(400, 'JSON galat hai. Poori key file ka content paste karein.');
  }
  if (!j || j.type !== 'service_account' || !j.client_email || !j.private_key) {
    throw httpError(400, 'Ye service account key file nahi lagti. Google Cloud → Service account → Keys → JSON key banayein.');
  }
  ensureDataDir();
  fs.writeFileSync(SERVICE_ACCOUNT_FILE, JSON.stringify(j, null, 2));
  resetServiceAccountToken();

  let sheetOk = false;
  let warning = '';
  try {
    await readSheet();
    sheetOk = true;
  } catch (e) {
    warning = errMessage(e);
  }
  return { ok: true, email: j.client_email, sheetOk, warning };
}

function handleRemoveServiceAccount() {
  try {
    if (fs.existsSync(SERVICE_ACCOUNT_FILE)) fs.unlinkSync(SERVICE_ACCOUNT_FILE);
  } catch (e) { /* ignore */ }
  resetServiceAccountToken();
  return { ok: true };
}

async function handleRows(req, res, url) {
  if (!sheetOwner()) throw httpError(400, 'Pehle Settings me Service Account JSON daalein.');
  const { rows } = await readSheet();

  const filter = url.searchParams.get('filter') || 'all';
  const q = (url.searchParams.get('q') || '').trim().toLowerCase();
  const pageSize = Math.min(200, Math.max(10, Number(url.searchParams.get('pageSize')) || 50));
  const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
  const today = ymdInTz(new Date(), config.timezone || 'Asia/Kolkata');

  let list = rows.map(r => ({ ...r, kind: statusKind(r.status) }));
  if (filter === 'pending') {
    list = list.filter(r => r.email.indexOf('@') > 0 && r.kind === 'pending');
  } else if (filter === 'sent') {
    list = list.filter(r => r.kind === 'sent').reverse();
  } else if (filter === 'today') {
    list = list.filter(r => r.kind === 'sent' && r.sentDate === today).reverse();
  } else if (filter === 'error') {
    list = list.filter(r => r.kind === 'error').reverse();
  } else if (filter === 'noemail') {
    list = list.filter(r => r.email.indexOf('@') < 1);
  }

  if (q) {
    list = list.filter(r => [r.legalName, r.email, r.dot, r.sender, r.status, r.listType]
      .join(' ').toLowerCase().includes(q));
  }

  const total = list.length;
  const start = (page - 1) * pageSize;
  const pageRows = list.slice(start, start + pageSize).map(r => ({
    rowNum: r.rowNum,
    legalName: r.legalName,
    dot: r.dot,
    email: r.email,
    status: r.status || 'Pending',
    kind: r.kind,
    sentDate: r.sentDate || '',
    sender: r.sender
  }));
  sendJson(res, 200, { rows: pageRows, total, page, pageSize });
}

async function handleResetRow(body) {
  if (!sheetOwner()) throw httpError(400, 'Pehle Settings me Service Account JSON daalein.');
  const rowNum = Number(body.rowNum);
  if (!rowNum || rowNum < 2) throw httpError(400, 'Row galat hai.');
  const rng = rangeA1(config.tabName, `F${rowNum}:H${rowNum}`);
  const cur = await sheetsRequest('GET', `/${encodeURIComponent(config.sheetId)}/values/${encodeURIComponent(rng)}?valueRenderOption=FORMATTED_VALUE`);
  const vals = (cur.values && cur.values[0]) || [];
  const kind = statusKind(vals[0]);
  if (kind !== 'error') throw httpError(400, 'Sirf Error rows ko retry kar sakte hain.');
  await sheetsWrite(rng, [['Pending', '', String(vals[2] || '').trim().toLowerCase()]]);
  return { ok: true };
}

// ===== HTTP PLUMBING =====
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 1000000) {
        reject(httpError(413, 'Request bahut bada hai.'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { resolve({}); }
    });
    req.on('error', reject);
  });
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function serveFile(res, name) {
  const safe = path.basename(name);
  const file = path.join(PUBLIC_DIR, safe);
  fs.readFile(file, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(safe).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    });
    res.end(buf);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;

    if (req.method === 'GET' && (p === '/' || p === '/index.html')) return serveFile(res, 'index.html');
    if (req.method === 'GET' && (p === '/app.js' || p === '/style.css')) return serveFile(res, p.slice(1));
    if (req.method === 'GET' && p === '/api/status') return sendJson(res, 200, await buildStatus());
    if (req.method === 'GET' && p === '/api/rows') return await handleRows(req, res, url);

    if (req.method === 'POST' && p.startsWith('/api/')) {
      const body = await readBody(req);
      let out;
      if (p === '/api/settings') out = handleSettings(body);
      else if (p === '/api/service-account') out = await handleServiceAccount(body);
      else if (p === '/api/service-account/remove') out = handleRemoveServiceAccount(body);
      else if (p === '/api/accounts/add') out = await handleAddAccount(body);
      else if (p === '/api/send') {
        startDailySend({ mode: 'manual', onlyAccount: body.account ? String(body.account) : null });
        out = { ok: true, started: true };
      } else if (p === '/api/accounts/toggle') out = handleAccountToggle(body);
      else if (p === '/api/accounts/limit') out = handleAccountLimit(body);
      else if (p === '/api/accounts/remove') out = await handleRemoveAccount(body);
      else if (p === '/api/accounts/assign') out = await handleAssign(body);
      else if (p === '/api/rows/reset') out = await handleResetRow(body);
      else throw httpError(404, 'Route nahi mila.');
      return sendJson(res, 200, out);
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (e) {
    const status = e && e.status ? e.status : 500;
    if (status >= 500) console.error('[error]', errMessage(e));
    sendJson(res, status, { error: errMessage(e) || 'Server error' });
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`Ascent Dispatch Dashboard running on http://${HOST}:${PORT}`);
  });
  setInterval(schedulerTick, 30000);
}

module.exports = {
  parseSheetValues,
  buildMail,
  buildMime,
  buildRawMail,
  dotStuff,
  dateToYmd,
  statusKind,
  ymdInTz,
  nowParts
};
