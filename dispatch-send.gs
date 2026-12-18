// Google Apps Script: daily dispatch cold mail sender + tracking + FMCSA fetch + multi-account
// Sheet columns: list_type | list_date | usdot_number | legal_name | email | mail_status | mail_sent_date | sender_email

// ===== CONFIG =====
const COMPANY_NAME   = 'Ascent Transport Solutions';
const SENDER_NAME    = 'Sam';
const WEBSITE        = 'https://ascent-transport.com';
const FEE_PERCENT    = 'discussed with our sales team';
const DAILY_LIMIT    = 50;
const SEND_MODE      = 'send';    // 'draft' = Gmail Drafts; 'send' = send now
const SHEET_ID       = '1oIuT68PqSrGumkS8qcjK9WtLRvUmN34Tiq97if4m11E';
const FMCSA_API      = 'https://data.transportation.gov/resource/az4n-8mr2.json';
const FETCH_DAYS     = 7;         // last N days ke naye carriers
const FETCH_LIMIT    = 200;       // ek baar me max itne naye rows

// ===== TEMPLATES =====
const T = {
  'New': {
    subject: "Quick question about {{Legal Name}}'s trucks",
    body: `Hi {{Contact Name}},

I came across {{Legal Name}} (USDOT {{DOT Number}}) and saw you run trucks. Are you open to extra loads?

We are ${COMPANY_NAME}. We do dispatch for carriers like yours: we find loads, negotiate rates, handle broker paperwork, and track the load. You just drive.

Our fee is ${FEE_PERCENT}. No upfront fee.

Dispatch/Sales contact: dispatch@ascent-transport.com | sales@ascent-transport.com | ${WEBSITE}

If you have a truck available this week, reply with your truck type and current location. I will send you load options today.

Best regards,
${SENDER_NAME}
${COMPANY_NAME}
${WEBSITE}

Onboarding: https://www.ascent-transport.com/#onboarding`
  },
  'Follow-up 1': {
    subject: "Re: Quick question about {{Legal Name}}'s trucks",
    body: `Hi {{Contact Name}},

Just following up on my last mail about {{Legal Name}} (USDOT {{DOT Number}}). If you have a truck available this week, reply with your truck type and current location, and I will share load options.

Best regards,
${SENDER_NAME}
${COMPANY_NAME}
${WEBSITE}

Onboarding: https://www.ascent-transport.com/#onboarding`
  },
  'Follow-up 2': {
    subject: "Re: Dispatch help for {{Legal Name}} (USDOT {{DOT Number}})",
    body: `Hi {{Contact Name}},

Last note from my side. If dispatch support is not needed for {{Legal Name}} right now, no problem. Just reply "later" and I will check back next month.

Best regards,
${SENDER_NAME}
${COMPANY_NAME}
${WEBSITE}`
  }
};

// ===== HELPERS =====
function getSheet_() {
  const ss = SpreadsheetApp.openById(SHEET_ID);
  return ss.getSheetByName('FMCSA Carriers') || ss.getSheets()[0];
}

function getCols_(sheet) {
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(h => String(h).trim());
  const col = {};
  headers.forEach((h, i) => { col[h] = i; });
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
  if (changed) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  }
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
    if (res.getResponseCode() !== 200) {
      Logger.log('FMCSA error: ' + res.getResponseCode());
      return 0;
    }
    rows = JSON.parse(res.getContentText());
  } catch (e) {
    Logger.log('FMCSA fetch failed: ' + e);
    return 0;
  }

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

  if (out.length) {
    sheet.getRange(sheet.getLastRow() + 1, 1, out.length, headers.length).setValues(out);
  }
  Logger.log('FMCSA: added ' + out.length + ' new carriers (add_date > ' + cutoffStr + ').');
  return out.length;
}

// ===== CLAIM UNASSIGNED ROWS FOR AN ACCOUNT =====
function claimRows_(sheet, headers, col, email, count) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return 0;

  const data = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  const rowsToClaim = [];

  for (let r = 0; r < data.length && rowsToClaim.length < count; r++) {
    const row = data[r];
    const to = String(row[col['email']] || '').trim();
    if (!to) continue;
    const status = String(row[col['mail_status']] || '').trim();
    if (status === 'Sent' || status === 'Drafted' || status === 'Replied') continue;
    const sender = String(row[col['sender_email']] || '').trim();
    if (sender) continue;
    rowsToClaim.push(r + 2);
  }

  rowsToClaim.forEach(rowNum => {
    sheet.getRange(rowNum, col['sender_email'] + 1).setValue(email);
    if (col['mail_status'] !== undefined) {
      sheet.getRange(rowNum, col['mail_status'] + 1).setValue('Pending');
    }
  });
  return rowsToClaim.length;
}

// ===== ADD NEW GMAIL ACCOUNT (assign rows) =====
function addAccount() {
  const ui = SpreadsheetApp.getUi();
  const res = ui.prompt('Add Gmail account', 'Naya Gmail address likhein:', ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  const email = res.getResponseText().trim().toLowerCase();
  if (!email || email.indexOf('@') < 1) { ui.alert('Email galat hai.'); return; }

  const sheet = getSheet_();
  let { headers, col } = getCols_(sheet);
  ensureTrackingCols_(sheet, headers, col);

  const n = claimRows_(sheet, headers, col, email, DAILY_LIMIT);
  ui.alert(n + ' rows ' + email + ' ko de di gayi hain.\n\nAb us Gmail account me ye script copy karein, authorize karein aur same trigger lagayein.');
}

// ===== SEND DAILY MAIL =====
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
  const today = new Date();

  const rows = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  const sentToday = rows.filter(r => {
    const d = r[col['mail_sent_date']];
    const s = String(r[col['mail_status']] || '');
    const sd = String(r[col['sender_email']] || '').trim().toLowerCase();
    if (!d) return false;
    const dd = new Date(d);
    return dd.toDateString() === today.toDateString() && sd === email.toLowerCase() && (s === 'Sent' || s === 'Drafted');
  }).length;

  // agar is account ke paas rows nahi hain to unassigned rows claim karo
  const assignedLeft = rows.filter(r => {
    const s = String(r[col['sender_email']] || '').trim();
    const st = String(r[col['mail_status']] || '').trim();
    const to = String(r[col['email']] || '').trim();
    return to && s.toLowerCase() === email.toLowerCase() && st !== 'Sent' && st !== 'Drafted' && st !== 'Replied';
  }).length;
  if (assignedLeft < DAILY_LIMIT) {
    claimRows_(sheet, headers, col, email, DAILY_LIMIT - assignedLeft);
  }

  // rows reload karo claim ke baad
  const allRows = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  let sent = 0;

  for (let r = 0; r < allRows.length; r++) {
    if (sentToday + sent >= DAILY_LIMIT) break;

    const row = allRows[r];
    const rowNum = r + 2;
    const to = String(row[col['email']] || '').trim();
    if (!to) continue;

    const sender = String(row[col['sender_email']] || '').trim().toLowerCase();
    if (sender !== email.toLowerCase()) continue;

    const status = String(row[col['mail_status']] || '').trim();
    if (status === 'Sent' || status === 'Drafted' || status === 'Replied') continue;

    const legalName = String(row[col['legal_name']] || '').trim();
    const dot = String(row[col['usdot_number']] || '').trim();

    const vars = {
      '{{Contact Name}}': 'Owner',
      '{{Legal Name}}': legalName,
      '{{DOT Number}}': dot
    };
    let subject = T['New'].subject;
    let body = T['New'].body;
    for (const k in vars) {
      subject = subject.split(k).join(vars[k]);
      body = body.split(k).join(vars[k]);
    }

    try {
      if (SEND_MODE === 'send') {
        GmailApp.sendEmail(to, subject, body, { name: SENDER_NAME, replyTo: email });
      } else {
        GmailApp.createDraft(to, subject, body, { name: SENDER_NAME, replyTo: email });
      }
      sheet.getRange(rowNum, col['mail_status'] + 1).setValue(SEND_MODE === 'send' ? 'Sent' : 'Drafted');
      sheet.getRange(rowNum, col['mail_sent_date'] + 1).setValue(today);
      sheet.getRange(rowNum, col['sender_email'] + 1).setValue(email);
      sent++;
      Logger.log((SEND_MODE === 'send' ? 'Sent' : 'Drafted') + ' to ' + to + ' (row ' + rowNum + ')');
    } catch (e) {
      sheet.getRange(rowNum, col['mail_status'] + 1).setValue('Error: ' + e);
      Logger.log('Error row ' + rowNum + ': ' + e);
    }
  }

  Logger.log('Done for ' + email + '. ' + sent + ' mails processed (limit ' + DAILY_LIMIT + ').');
}

// ===== MENU + TRIGGER =====
function onOpen() {
  SpreadsheetApp.getUi().createMenu('Dispatch')
    .addItem('Send daily now', 'sendDaily')
    .addItem('Fetch FMCSA leads now', 'fetchNewCarriers')
    .addItem('Add Gmail account (assign rows)', 'addAccount')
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
  SpreadsheetApp.getUi().alert('Daily trigger created for 9 AM.');
}
