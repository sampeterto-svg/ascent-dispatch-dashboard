// Google Apps Script: daily dispatch cold mail sender (single Gmail account)
// Sheet columns (A-H): list_type | list_date | usdot_number | legal_name | email | mail_status | mail_sent_date | sender_email
// Runs free in Google's cloud. No PC, no cloud host needed.

// ===== CONFIG =====
const COMPANY_NAME   = 'Ascent Transport Solutions';
const SENDER_NAME    = 'Sam';
const WEBSITE        = 'https://ascent-transport.com';
const ONBOARD_URL    = 'https://www.ascent-transport.com/#onboarding';
const DISPATCH_EMAIL = 'dispatch@ascent-transport.com';
const SALES_EMAIL    = 'sales@ascent-transport.com';
const FEE            = 'discussed with our sales team';
const DAILY_LIMIT    = 50;
const SEND_MODE      = 'send';   // 'draft' = Gmail Drafts; 'send' = send now
const SHEET_ID       = '1oIuT68PqSrGumkS8qcjK9WtLRvUmN34Tiq97if4m11E';
const TAB_NAME       = 'FMCSA Carriers';
const FMCSA_API      = 'https://data.transportation.gov/resource/az4n-8mr2.json';
const FETCH_DAYS     = 7;
const FETCH_LIMIT    = 200;

// ===== HELPERS =====
function getSheet_() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  return ss.getSheetByName(TAB_NAME) || ss.getSheets()[0];
}

function getCols_(sheet) {
  const headers = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), 8)).getValues()[0].map(h => String(h).trim());
  const col = {};
  headers.forEach((h, i) => { col[h.toLowerCase().replace(/\s+/g, '_')] = i; });
  return { headers, col };
}

function myEmail_() {
  return Session.getActiveUser().getEmail() || Session.getEffectiveUser().getEmail();
}

function ensureTrackingCols_(sheet, headers, col) {
  const need = ['mail_status', 'mail_sent_date', 'sender_email'];
  let changed = false;
  for (const n of need) {
    if (col[n] === undefined) {
      headers.push(n);
      col[n] = headers.length - 1;
      changed = true;
    }
  }
  if (changed) sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
}

function statusKind(s) {
  const t = String(s || '').trim().toLowerCase();
  if (!t || t === 'pending') return 'pending';
  if (t === 'sent' || t === 'drafted') return 'sent';
  if (t.startsWith('error')) return 'error';
  if (t === 'replied') return 'replied';
  return 'other';
}

// ===== FETCH NEW CARRIERS FROM FMCSA =====
function fetchNewCarriers() {
  const sheet = getSheet_();
  let { headers, col } = getCols_(sheet);
  ensureTrackingCols_(sheet, headers, col);

  const lastRow = sheet.getLastRow();
  const existingDots = new Set();
  const existingEmails = new Set();
  if (lastRow >= 2) {
    const data = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
    data.forEach(r => {
      const d = String(r[col['usdot_number']] || '').trim();
      const e = String(r[col['email']] || '').trim().toLowerCase();
      if (d) existingDots.add(d);
      if (e) existingEmails.add(e);
    });
  }

  const tz = Session.getScriptTimeZone();
  const cutoff = new Date(Date.now() - FETCH_DAYS * 86400000);
  const cutoffStr = Utilities.formatDate(cutoff, tz, 'yyyyMMdd');

  const params = {
    '$select': 'dot_number,legal_name,phy_city,phy_state,power_units,email_address,add_date',
    '$where': "add_date > '" + cutoffStr + "' AND email_address IS NOT NULL AND status_code = 'A'",
    '$order': 'add_date DESC',
    '$limit': String(FETCH_LIMIT)
  };
  const qs = [];
  for (const k in params) qs.push(k + '=' + encodeURIComponent(params[k]));
  const url = FMCSA_API + '?' + qs.join('&');

  let rows;
  try {
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) { Logger.log('FMCSA error ' + res.getResponseCode()); return 0; }
    rows = JSON.parse(res.getContentText());
  } catch (e) { Logger.log('FMCSA fetch failed: ' + e); return 0; }

  const today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  const out = [];
  rows.forEach(r => {
    const dot = String(r.dot_number || '').trim();
    const name = String(r.legal_name || '').trim();
    const mail = String(r.email_address || '').trim().toLowerCase();
    if (!dot || !name || !mail) return;
    if (existingDots.has(dot) || existingEmails.has(mail)) return;
    existingDots.add(dot);
    existingEmails.add(mail);

    const row = new Array(headers.length).fill('');
    row[0] = 'NEW';
    row[col['list_date']] = today;
    row[col['usdot_number']] = dot;
    row[col['legal_name']] = name;
    row[col['email']] = mail;
    row[col['mail_status']] = 'Pending';
    row[col['sender_email']] = '';
    out.push(row);
  });

  if (out.length) sheet.getRange(sheet.getLastRow() + 1, 1, out.length, headers.length).setValues(out);
  Logger.log('FMCSA: added ' + out.length + ' new carriers.');
  return out.length;
}

// ===== CLAIM UNASSIGNED ROWS FOR AN ACCOUNT =====
function claimRows_(sheet, headers, col, email, count) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return 0;
  const data = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  const toClaim = [];
  for (let r = 0; r < data.length && toClaim.length < count; r++) {
    const row = data[r];
    const to = String(row[col['email']] || '').trim();
    if (!to) continue;
    const status = String(row[col['mail_status']] || '').trim();
    if (status === 'Sent' || status === 'Drafted' || status === 'Replied') continue;
    const sender = String(row[col['sender_email']] || '').trim();
    if (sender) continue;
    toClaim.push(r + 2);
  }
  toClaim.forEach(rowNum => {
    sheet.getRange(rowNum, col['sender_email'] + 1).setValue(email);
    if (col['mail_status'] !== undefined) sheet.getRange(rowNum, col['mail_status'] + 1).setValue('Pending');
  });
  return toClaim.length;
}

// ===== BUILD MAIL (HTML + plain) =====
function buildMail(legalName, dot) {
  const name = legalName || 'your company';
  const subject = "Quick question about " + name + "'s trucks";

  const text = [
    'Hi Owner,',
    '',
    'I came across ' + name + ' (USDOT ' + dot + ') and saw you run trucks. Are you open to extra loads?',
    '',
    'We are ' + COMPANY_NAME + '. We do dispatch for carriers like yours: we find loads, negotiate rates, handle broker paperwork, and track the load. You just drive.',
    '',
    'Our fee is ' + FEE + '. No upfront fee.',
    '',
    'Dispatch/Sales contact: ' + DISPATCH_EMAIL + ' | ' + SALES_EMAIL + ' | ' + WEBSITE,
    '',
    'If you have a truck available this week, reply with your truck type and current location. I will send you load options today.',
    '',
    'Onboard now: ' + ONBOARD_URL,
    '',
    'Best regards,',
    SENDER_NAME,
    COMPANY_NAME,
    WEBSITE,
    '',
    'Reply STOP to opt out.'
  ].join('\n');

  const html = '<!doctype html><html><body style="margin:0;padding:0;background:#f5f7fb;">' +
    '<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#1f2937;max-width:600px;margin:0 auto;padding:26px 22px;background:#ffffff;">' +
    '<p style="margin:0 0 14px;">Hi Owner,</p>' +
    '<p style="margin:0 0 14px;">I came across <strong>' + escapeHtml_(name) + '</strong> (USDOT ' + escapeHtml_(dot) + ') and saw you run trucks. Are you open to extra loads?</p>' +
    '<p style="margin:0 0 14px;">We are ' + COMPANY_NAME + '. We do dispatch for carriers like yours: we find loads, negotiate rates, handle broker paperwork, and track the load. You just drive.</p>' +
    '<p style="margin:0 0 14px;">Our fee is ' + FEE + '. No upfront fee.</p>' +
    '<p style="margin:0 0 14px;">Dispatch/Sales contact: <a href="mailto:' + DISPATCH_EMAIL + '" style="color:#1d4ed8;text-decoration:none;">' + DISPATCH_EMAIL + '</a> | <a href="mailto:' + SALES_EMAIL + '" style="color:#1d4ed8;text-decoration:none;">' + SALES_EMAIL + '</a> | <a href="' + WEBSITE + '" style="color:#1d4ed8;text-decoration:none;">' + WEBSITE + '</a></p>' +
    '<p style="margin:0 0 14px;">If you have a truck available this week, reply with your truck type and current location. I will send you load options today.</p>' +
    '<p style="margin:26px 0 22px;"><a href="' + ONBOARD_URL + '" style="display:inline-block;background:#2563eb;color:#ffffff;font-weight:bold;font-size:15px;text-decoration:none;padding:12px 26px;border-radius:8px;">Onboard Now</a></p>' +
    '<p style="margin:0;">Best regards,<br><strong>' + SENDER_NAME + '</strong><br>' + COMPANY_NAME + '<br><a href="' + WEBSITE + '" style="color:#1d4ed8;text-decoration:none;">' + WEBSITE + '</a></p>' +
    '<hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0 12px;">' +
    '<p style="margin:0;font-size:12px;color:#6b7280;">Reply STOP to opt out.</p>' +
    '</div></body></html>';

  return { subject, text, html };
}

function escapeHtml_(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
}

// ===== SEND DAILY =====
function sendDaily() {
  fetchNewCarriers();

  const sheet = getSheet_();
  let { headers, col } = getCols_(sheet);
  ensureTrackingCols_(sheet, headers, col);
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) { Logger.log('No data rows.'); return; }

  const need = ['email', 'legal_name', 'usdot_number', 'mail_status', 'mail_sent_date', 'sender_email'];
  for (const n of need) {
    if (col[n] === undefined) { Logger.log('Missing column: ' + n); return; }
  }

  const email = myEmail_();
  const tz = Session.getScriptTimeZone();
  const today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');

  // reload rows after fetch
  const allRows = sheet.getRange(2, 1, sheet.getLastRow() - 1, headers.length).getValues();

  const sentToday = allRows.filter(r => {
    const d = r[col['mail_sent_date']];
    const s = String(r[col['mail_status']] || '');
    const sd = String(r[col['sender_email']] || '').trim().toLowerCase();
    if (!d) return false;
    let dd = d;
    try { dd = Utilities.formatDate(new Date(d), tz, 'yyyy-MM-dd'); } catch (e) { dd = String(d); }
    return dd === today && sd === email.toLowerCase() && (s === 'Sent' || s === 'Drafted');
  }).length;

  // claim unassigned rows if needed
  const assignedLeft = allRows.filter(r => {
    const s = String(r[col['sender_email']] || '').trim();
    const st = String(r[col['mail_status']] || '').trim();
    const to = String(r[col['email']] || '').trim();
    return to && s.toLowerCase() === email.toLowerCase() && st !== 'Sent' && st !== 'Drafted' && st !== 'Replied';
  }).length;
  if (assignedLeft < DAILY_LIMIT) {
    claimRows_(sheet, headers, col, email, DAILY_LIMIT - assignedLeft);
  }

  const finalRows = sheet.getRange(2, 1, sheet.getLastRow() - 1, headers.length).getValues();
  let sent = 0;

  for (let r = 0; r < finalRows.length; r++) {
    if (sentToday + sent >= DAILY_LIMIT) break;
    const row = finalRows[r];
    const rowNum = r + 2;
    const to = String(row[col['email']] || '').trim();
    if (!to) continue;

    const sender = String(row[col['sender_email']] || '').trim().toLowerCase();
    if (sender !== email.toLowerCase()) continue;

    const status = String(row[col['mail_status']] || '').trim();
    if (status === 'Sent' || status === 'Drafted' || status === 'Replied') continue;

    const legalName = String(row[col['legal_name']] || '').trim();
    const dot = String(row[col['usdot_number']] || '').trim();

    const mail = buildMail(legalName, dot);
    try {
      GmailApp.sendEmail(to, mail.subject, mail.text, {
        name: SENDER_NAME,
        replyTo: DISPATCH_EMAIL,
        htmlBody: mail.html
      });
      sheet.getRange(rowNum, col['mail_status'] + 1).setValue('Sent');
      sheet.getRange(rowNum, col['mail_sent_date'] + 1).setValue(today);
      sheet.getRange(rowNum, col['sender_email'] + 1).setValue(email);
      sent++;
      Logger.log('Sent to ' + to + ' (row ' + rowNum + ')');
    } catch (e) {
      sheet.getRange(rowNum, col['mail_status'] + 1).setValue('Error: ' + e);
      Logger.log('Error row ' + rowNum + ': ' + e);
    }
  }

  Logger.log('Done for ' + email + '. ' + sent + ' mails sent (limit ' + DAILY_LIMIT + ').');
}

// ===== MENU + TRIGGER =====
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Dispatch')
    .addItem('Send daily now', 'sendDaily')
    .addItem('Fetch FMCSA leads now', 'fetchNewCarriers')
    .addItem('Create daily 9 AM trigger', 'createTrigger')
    .addToUi();
}

function createTrigger() {
  const triggers = ScriptApp.getProjectTriggers();
  triggers.forEach(t => { if (t.getHandlerFunction() === 'sendDaily') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('sendDaily')
    .timeBased()
    .everyDays(1)
    .atHour(9)
    .create();
  SpreadsheetApp.getUi().alert('Daily trigger created for 9 AM. Mail will send automatically every day.');
}
