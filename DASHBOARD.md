# Ascent Dispatch Dashboard (Sheet + multiple Gmail accounts)

Ye dashboard Apps Script wale purane "har account ke liye alag script" method ki jagah leta hai.
Ek hi jagah se sab dikhta hai: pending leads, sent mail, errors, har Gmail account ka daily count.
Sheet (`fmcsa deta` → tab `FMCSA Carriers`) se hi data padha aur update kiya jata hai.

## Cheezein

- Node.js 18+ (is machine par Node 24 hai). Koi npm package nahi chahiye.
- Google Cloud project (ek baar banana hai) — sirf Sheets API + service account.
- Gmail accounts: 2-Step Verification + app password.
- `data/` folder me `config.json`, `accounts.json`, `service-account.json` banate hain. Ye git me nahi jate.

## Start kaise karein

```bash
node server.js
```

Server `http://localhost:3001` par chalta hai. Freebuff me preview kholte hi dashboard dikh jata hai.
`PORT`, `HOST` env se badal sakte hain. `node server.js` ko lagatar chalte rehna chahiye
(24/7 daily auto ke liye apne PC/VPS par bhi chala sakte hain).

## Google Cloud setup (ek baar)

1. https://console.cloud.google.com kholein → naya project banayein.
2. **APIs & Services → Library**: `Google Sheets API` enable karein.
3. **IAM & Admin → Service Accounts → Create service account**:
   - Naam kuch bhi dein (role ki zaroorat nahi).
   - Account khule par **Keys → Add key → Create new key → JSON**. File download hogi.
4. Google Sheet → **Share** → us service account ke email (file me `client_email`) ko **Editor** add karein.
   "Notify people" hata dein.
5. Dashboard → **Settings** → Service Account JSON file choose karke ya JSON paste karke **Save Service Account** dabayein.
   Dashboard ab Sheet padh lega. Koi OAuth, Test users, publish — kuch nahi.

## Gmail accounts add karna

Har account ke liye:
1. `myaccount.google.com` → Security → **2-Step Verification** on karein.
2. Search me "App passwords" → naya app password banayein (naam: "Dispatch Dashboard").
3. Dashboard → **+ Add Gmail Account** → Gmail address + 16-digit app password daalein.
   Dashboard app password test karta hai (SMTP login). Pass ho to account add ho jaata hai.
4. 4–5 accounts add karein. Har account apna daily limit (default 50) mail bhejta hai.

App password ek baar dikhta hai. Gmail ka password badalne par app password band ho jaata hai — naya add karein.
Agar account remove karna hai to us account ke pending rows unassigned ho jayenge.

## Roz ka kaam

- **Send Daily Now**: sab active accounts ko aaj ka quota (default 50 per account) bhejta hai.
- Kisi ek account ka **Send now**: sirf usi account se bhejta hai.
- **Assign N rows**: unassigned pending rows us account ko de deta hai.
- Sheet Leads table me Pending / Sent / Error rows dekh sakte hain, search kar sakte hain, Error row ko Retry kar sakte hain.
- **Settings**: Sheet ID/tab, daily limit, auto send time (default 09:00 Asia/Kolkata), time zone.

## Auto send (roz)

Settings me "Daily auto send on" tick karein. Server chalte rehne par roz `scheduleTime` par mail chali jati hai.
Server band ho to mail nahi jati — server wapas chalne par usi din ka schedule miss ho gaya to next day chalega.

## Email format

- Subject: `Quick question about <Legal Name>'s trucks`
- HTML mail: Onboard Now button → https://www.ascent-transport.com/#onboarding,
  signature `Sam / Ascent Transport Solutions / https://ascent-transport.com`,
  contact `dispatch@ascent-transport.com | sales@ascent-transport.com`,
  footer `Reply STOP to opt out.` (Reply-To dispatch@ascent-transport.com)
- Har row ke send hone par Sheet columns F–H update hote hain: `mail_status`, `mail_sent_date`, `sender_email`.

## Purana Apps Script

`dispatch-send.gs` ab zaroori nahi hai. Dashboard wahi kaam Sheet se karta hai, bina kisi per-account script ke.
Google Cloud OAuth client, Test users, Publish app — kuch nahi chahiye.
