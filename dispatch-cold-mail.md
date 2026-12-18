# Daily Dispatch Cold Mail Pack (FMCSA + Google Sheet)

Har mail carrier ki FMCSA details se personal hoti hai. Details Google Sheet se aati hain.
Brackets `[ ]` aapki apni company ki details ke liye hain.

Source: FMCSA Company Census File (data.transportation.gov, dataset `az4n-8mr2`). Ye file roz update hoti hai.

---

## Google Sheet setup (Row 1 = headers)

| Column | Header | Kahan se aata hai |
| --- | --- | --- |
| A | Email | Aapki research / carrier ka contact email |
| B | Contact Name | Aapki research (na mile to `Owner` ya `Dispatch Team` likhiye) |
| C | Legal Name | FMCSA field `LEGAL_NAME` |
| D | DOT Number | FMCSA field `DOT_NUMBER` |
| E | City | FMCSA field `PHY_CITY` (physical city) |
| F | State | FMCSA field `PHY_STATE` (2-letter code, jaise TX) |
| G | Fleet Size | FMCSA field `POWER_UNITS` (power units ki ginti) |
| H | Fleet Phrase | Formula niche diya hai (G se ban jata hai) |
| I | Sender | Is row ke liye kaunsa Gmail account use hoga (jaise acc1@gmail.com) |
| J | Stage | `New`, `Follow-up 1`, `Follow-up 2`, `Replied`, `Completed` |
| K | Last Sent | Aakhri mail bhejne ki date |

**Column H (Fleet Phrase) ka formula** (row 2 ke liye, phir niche drag kariye):

```
=IF(G2="","",IF(G2=1,"your truck",IF(G2=2,"your 2 trucks","your fleet of "&G2&" trucks")))
```

Isse "1 power units" jaisi galat line nahi banti. Sirf un rows ko mail bhejiye jinmein Email, Legal Name, DOT Number, City, State aur Fleet Size bhare hon.

---

## 1. Main Cold Mail — Dispatch Service (carrier ko)

**Subject options:**
- Quick question about {{Legal Name}}'s trucks
- Dispatch help for {{Legal Name}} (USDOT {{DOT Number}})
- {{Fleet Phrase}} in {{City}}, {{State}} — need dispatch help?

**Body:**

> Hi {{Contact Name}},
>
> I came across {{Legal Name}} (USDOT {{DOT Number}}) in {{City}}, {{State}} and saw you run {{Fleet Phrase}}. Are you open to extra loads?
>
> We are Ascent Transport Solutions. We do dispatch for carriers like yours: we find loads, negotiate rates, handle broker paperwork, and track the load. You just drive.
>
> Our fee is discussed with our sales team. No upfront fee.
>
> Dispatch/Sales contact: dispatch@ascent-transport.com | sales@ascent-transport.com | https://ascent-transport.com
>
> If you have a truck available this week, reply with your truck type and current location. I will send you load options today.
>
> Best regards,
> Sam
> Ascent Transport Solutions
> https://ascent-transport.com
>
> Onboarding: https://www.ascent-transport.com/#onboarding

---

## 2. Alternative — Load Offer (agar aap load/brokerage offer kar rahe hain)

**Subject options:**
- Load available: [Origin] to [Destination] — [Date]
- [Truck Type] load ready for {{Legal Name}}
- Load for your {{City}}, {{State}} truck

**Body:**

> Hi {{Contact Name}},
>
> We have a load ready for {{Legal Name}} (USDOT {{DOT Number}}):
>
> - Route: [Origin] to [Destination]
> - Pickup: [Date/Time]
> - Equipment: [Dry Van / Reefer / Flatbed]
> - Rate: [$ Amount]
> - Weight: [Weight]
>
> Can your truck cover this load? Reply YES and I will send the rate confirmation.
>
> Regards,
> Sam
> Ascent Transport Solutions
> https://ascent-transport.com

---

## 3. Follow-up Mail (Stage = Follow-up 1, 3 din baad)

**Subject:** Re: Quick question about {{Legal Name}}'s trucks

> Hi {{Contact Name}},
>
> Just following up on my last mail about {{Legal Name}} (USDOT {{DOT Number}}). We have [X] loads ready in [State] this week and I can check which ones fit {{Fleet Phrase}} out of {{City}}, {{State}}.
>
> Reply with your truck type and current location, and I will share the options.
>
> Best regards,
> Sam
> Ascent Transport Solutions
> https://ascent-transport.com

---

## 4. Follow-up Mail (Stage = Follow-up 2, 7 din baad — last mail)

**Subject:** Re: Dispatch help for {{Legal Name}} (USDOT {{DOT Number}})

> Hi {{Contact Name}},
>
> Last note from my side. If dispatch support is not needed for {{Legal Name}} right now, no problem. Just reply "later" and I will check back next month.
>
> Best regards,
> Sam
> Ascent Transport Solutions
> https://ascent-transport.com

---

## Daily limit (roz kitne mail bhejne hain)

Gmail ki hard limit se kam bhejiye. Cold mail ke liye safe limit ye hai:

| Account | Gmail ki hard limit | Cold mail ke liye safe limit |
| --- | --- | --- |
| Free Gmail | ~500 mail/din | 50 mail/din per mailbox (warm-up ke baad) |
| Google Workspace (paid) | 2,000 mail/din (trial par 500) | 50 mail/din per mailbox (warm-up ke baad) |
| Naya mailbox / naya domain | Wahi limit | Niche diya warm-up plan follow kariye |

### Warm-up plan (limit dheere-dheere up kariye)

| Hafte | Mail/din per mailbox |
| --- | --- |
| Week 1 | 15-20 |
| Week 2 | 25-30 |
| Week 3 | 35-40 |
| Week 4 aur aage | 50 (max) |

- Ek mailbox par 50 mail/din se upar na badhaiye. Zyada mail chahiye to doosra mailbox add kariye.
- Ye 50 mein follow-up mails bhi ginti hain. Jaise 35 naye mail + 15 follow-up = 50 mail.
- Bounce ya spam complaint aaye to limit wapas kam kar dijiye.
- Limit 24 ghante ke rolling window par ginti hai, midnight par reset nahi hoti.
- Limit cross hone par Gmail 1 se 24 ghante tak sending block kar deta hai.
- Har mail alag bhejiye. Ek mail mein kai carriers ko To/Cc/Bcc mein na daaliye.

**Roz ka target (example):** 35 naye cold mail + 15 follow-up = 50 mail.

---

## Multiple Gmail accounts (ek sheet, kai accounts)

Har account apna 50 mail/din bhejta hai. Setup:

1. Ek master Google Sheet banaiye, sab carriers ki rows daaliye. Har row ke `Sender` column mein woh Gmail account daaliye jo us carrier ko mail bhejega (jaise acc1@gmail.com, acc2@gmail.com).
2. Har Gmail account ke liye Sheet ki ek copy banaiye (File > Make a copy). Har copy mein sirf us account ki rows rakh sakti hain, ya sab rows rakh sakti hain - script Sender filter se sirf apni rows lega.
3. Har copy mein `dispatch-send.gs` paste kariye (Extensions > Apps Script). `SENDER_EMAIL` ko us account ka email set kariye. `SEND_MODE = 'draft'` pehle week ke liye rakhiye.
4. Har sheet mein `Dispatch` menu > `Create daily 9 AM trigger` chalaiye.
5. Har account roz 50 mail bhejega. 3 accounts = 150 mail/din.

**Note:** Google Apps Script ek account se hi chalta hai. Isliye har account ka apna script copy chahiye. Ek script se multiple accounts nahi chal sakte.

---

## Daily routine (roz 30-45 min)

1. Sheet mein naye carriers ki rows add kariye: FMCSA details (Legal Name, DOT Number, City, State, Fleet Size) aur contact Email.
2. Stage = `New` wali rows ko Main Cold Mail bhejiye (roz 50 mail se zyada nahi per mailbox). `{{...}}` ko Sheet ke us row ke values se replace kariye.
3. 3 din baad Stage = `Follow-up 1` wali rows ko Follow-up Mail 1 bhejiye.
4. 7 din baad Stage = `Follow-up 2` wali rows ko Follow-up 2 bhejiye.
5. Jo reply karein, unka Stage = `Replied` kar dijiye aur turant answer dijiye.

**Tips:**
- Mail bhejne se pehle ek baar check kariye ki carrier active hai (FMCSA `STATUS_CODE` = `A`).
- DBA name ho to Legal Name ke saath use kar sakte hain, jaise "{{Legal Name}} ({{DBA Name}})".
- Ek din mein ek hi mail ek carrier ko bhejiye.
- Har mail ke end mein ek chhota opt-out line add kar sakte hain: "If you do not want mails from us, reply STOP."
