# Glowleaf Creator Outreach

Upload a campaign roster (Excel). The system emails every creator their standard fee, reads their replies, negotiates within the approved maximum, chases non-responders once, escalates anything outside the brief to the brand manager, and sends her **one** summary when every invitation is settled.

MESA Term 2 mid-term build — Glowleaf Skincare.

**Live app:** https://glowleaf-creator-outreach-15gi.vercel.app (no login)

The page is a five-page dashboard with no page scrolling. Move between pages with the left navigator (a bottom bar on phones), by scrolling (each page snaps into place), or with keys 1–5:

0. **Upload & data** (first page): upload a roster, download a sample roster, add conversation history, and see every invitation.
1. **Key insights:**
   - KPIs: **cost** (API and processing: Gemini calls plus any fixed hosting), **spend on creators** (agreed fees), **master budget** (click to set), influencers onboarded, win rate, wins and losses, savings against the max, and the disagreement score between the two AI readers. Hover any tile for its definition.
   - The outreach funnel: creators reached, then how many said yes to the offer, counter 1, counter 2 or the final counter, followed by rejected, escalated and still in progress.
   - What needs attention.
2. **Escalations:** every request outside the brief, with its topic, current offer and asks, and a reply link.
3. **Collaborators:** everyone who agreed, with their final fee, scope, posting date, saving against the max, and the email they said yes to.
4. **Learning:** what predicts a deal, wording that works, rates and API usage.

**Master budget:** a ceiling on total agreed creator fees. Set it by clicking its tile, or with `POST /api/settings {"master_budget": 500000}` (`null` removes it). When the next deal would pass the budget, the system stops:
- No counter-offer, agreement or confirmation is sent. The invitation is escalated to the manager with the numbers, and the creator gets a neutral holding reply.
- Uploads are refused and no offers go out.
- Reminders pause, but invitations still move to NO_RESPONSE on schedule.

Real and test uploads are budgeted separately, and demo data doesn't count toward either.

**Test data:**
- Uploads can be marked as test data with the **Test upload** box, or `POST /api/upload?test=1`. Rosters where every address is `@example.com`, `@….test` or similar are marked automatically.
- **Hide test data**, top right on every page, removes test data from every number and page. The API equivalent is `GET /api/status?exclude_test=1`.
- Test rows are tagged **TEST**.

**Demo data** shows how the dashboard looks with a full history: 26 invitations across 2 campaigns, covering every outcome. It's written straight into the database, marked as test, and never emailed. It gets no reminders, no summary and no replies.

```bash
node --env-file=.env.local scripts/seed-demo.mjs seed        # add or refresh
node --env-file=.env.local scripts/seed-demo.mjs remove      # delete it
node --env-file=.env.local scripts/seed-demo.mjs mark-test   # mark all existing uploads as test
```

**Sample rosters:**
- `samples/sample-roster-demo.xlsx` has 8 creators across 2 campaigns, all at `@example.com`. It's safe to upload and is treated as test data. It can also be downloaded from the Upload page.
- To get a roster whose offers come to your own inbox, run `node scripts/make-sample-rosters.mjs --to you@gmail.com --manager you@work.com --out my-test.xlsx`.

**Tour:** first-time visitors get a welcome screen and a 9-step guided tour. The **Tour** button replays it.

**Fast loading:**
- The browser shows its last copy instantly, then refreshes.
- `/api/status` is cached for 10 seconds per server instance and 15 seconds at Vercel's edge, with stale-while-revalidate. Add `?fresh=1` to bypass the cache; the page does this after an upload or import.

**API cost** is an estimate from the token counts Gemini reports. Set the prices with `GEMINI_PRICE_INPUT_PER_M`, `GEMINI_PRICE_OUTPUT_PER_M`, `GEMINI_PRICE_GROUNDED_PER_K` and `USD_INR`, and check them against your Google AI Studio billing.

## For testers and automated tests

Upload the roster `.xlsx` (sheets `Creators` and `Invitations`, columns exactly as in the template). Any of these request formats works:

```bash
# 1. Normal file upload (multipart/form-data; any field name)
curl -F "file=@samples/valid-roster.xlsx" https://glowleaf-creator-outreach-15gi.vercel.app/api/upload

# 2. Raw file as the request body
curl --data-binary @samples/valid-roster.xlsx -H "Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" \
  https://glowleaf-creator-outreach-15gi.vercel.app/api/upload

# 3. JSON with the file as base64
curl -H "Content-Type: application/json" -d "{\"file_base64\":\"$(base64 -i samples/valid-roster.xlsx)\"}" \
  https://glowleaf-creator-outreach-15gi.vercel.app/api/upload
```

**Valid roster → `200`:**

```json
{ "ok": true, "invites": 4, "sent": 4, "replaced": [],
  "invitations": [ { "invite_id": "INV-001", "creator": "Riya Kapoor", "email": "...", "status": "OFFERED",
                     "offered_fee": 10000, "offer_sent": true, "line": "INV-001 | OFFERED | -" } ],
  "research": { "per_reel": 6923, "per_story": 2077, "...": "..." } }
```

Each creator gets an offer email whose subject starts with the invite ID, e.g. `[INV-001] Collaboration invitation: Glow Serum Launch`. When every invitation is settled, the manager gets `Creator outreach summary` with one line per invitation:

```
INV-001 | CONFIRMED | 12000
INV-002 | DECLINED | -
INV-003 | NO_RESPONSE | -
INV-004 | ESCALATED | -
```

**Invalid roster → `422`, nothing sent to creators.** The response lists every problem, and every manager email found in the file gets `[INV-…] Roster problem: nothing was sent to creators`:

```json
{ "ok": false, "sent": 0, "sent_to_creators": 0, "manager_notified": ["manager@example.com"],
  "errors": ["INV-005 is for creator C999, who is not on the Creators sheet."] }
```

Problems it detects include: a missing sheet, missing columns, an invitation for a creator who isn't on the list, a creator with no or an invalid email, an invitation with no manager email, duplicate IDs, non-numeric fees, a max fee below the standard fee, and an empty or non-Excel file.

**Bad request → `400`** (no file, broken JSON) and **wrong method → `405`**, always as JSON `{ "ok": false, "errors": [...] }`. The app never crashes on bad input.

**Re-running the same roster is allowed:** the invitations with those IDs start again from scratch (`replaced` lists them).

Sample files: [`samples/`](samples): `valid-roster.xlsx` plus one file for each invalid case. Other endpoints: `GET /api/status` (live progress per invitation) and `GET /api/upload` (usage help).

**Copy of every email:** set `MAIL_BCC` (comma-separated) and every email the system sends is blind-copied there. Use this to watch a test run.

## How it works

```
 Upload .xlsx ──► validate ──✗──► manager sees every problem; NOTHING goes to creators
                     │
                     ✓
                     ▼
         [INV-xxx] offer at standard fee ──► creator
                     │
     reply ──► Gmail inbox ──► read over IMAP on every /api/tick (same app password)
                     │
           classify (Gemini + keyword rules → disagreement score)
                     │
           decide (fixed rules + research-based counter ladder, max 3 counters — the AI never sets a fee)
                     │
   ┌─────────┬───────┴───────┬──────────────┬──────────────┐
CONFIRMED  NEGOTIATING     CLARIFYING     ESCALATED       DECLINED
           (offer ≤ max,   (asked once)   (email: [INV-x]
            wait for yes)                  ESCALATION [INV-x])
                     │
  cron-job.org → /api/tick every 15 min: 1 reminder after 45 min silence → NO_RESPONSE after 45 more
                     │
   all settled ──► one email: "[INV-001, …] Creator outreach summary"
                    INV-001 | CONFIRMED | 12000
                    INV-002 | DECLINED | -
                    INV-003 | NO_RESPONSE | -
                    INV-004 | ESCALATED | -
```

## Brief → code

| Rule in the brief | Where |
|---|---|
| Missing sheet, unknown creator, creator with no email, invite with no manager email → tell manager, send nothing | `lib/workbook.js`, `lib/engine.js#startCampaign` |
| Offer the standard fee | `startCampaign` |
| Creator asks for more → up to **3 counter-offers** anchored on roster research, stepping toward their ask | `lib/research.js`, `lib/negotiate.js#counterLadder` |
| Creator names the **same fee twice** and it is within the max → confirm at that fee straight away (no more stretching) | `lib/negotiate.js` (`asks` history) |
| After 3 counters with no yes: ask ≤ max → agree to the ask (creator still confirms with a yes); ask > max → polite no | `lib/negotiate.js` |
| Never above max; for an over-max ask the 3rd counter **is** the max | `counterLadder` + hard `min(offer, max)` guard |
| Emails polite, neutral, no promises | `lib/templates.js` (a test checks for promise wording) |
| Deal only on a clear yes to a specific fee | `negotiate.js` — CONFIRMED only from an `accept` |
| Exclusivity / ad reuse → don't agree or refuse; manager decides | `negotiate.js` → ESCALATED + `[INV-x] ESCALATION [INV-x]` email |
| Unclear → ask once, then treat as no | `negotiate.js` (`clarify_count`) |
| No reply → one reminder, then NO_RESPONSE, never contacted again | `engine.js#tick` |
| "Don't email me" → never emailed again | `optout` flag, checked before every send |
| Every subject starts with `[INV-xxx]` | `lib/templates.js`, enforced in `lib/mail.js` |
| One summary when all are settled | `engine.js#sendDueSummaries` |

## Rate research and the counter ladder

When you upload a roster, the system works out market rates from the roster itself (`lib/research.js`):

1. Each invitation's deliverables are converted into **content units**: reel/video = 1, short = 0.8, post/carousel = 0.6, story = 0.3. For example, "1 Reel and 2 Stories" = 1.6 units.
2. **Average price per unit** = sum of standard fees ÷ sum of units. This is worked out per niche when the niche has 2 or more creators, and across the whole roster otherwise. The upload response shows the implied price per reel, post and story.
3. **Benchmark** for an invitation = price per unit × its units. It is compared with the creator's standard (minimum) fee.

When a creator asks for more than the current offer, the system makes up to 3 counter-offers:

- They step from a floor to a cap. The cap is the creator's ask or the approved max, whichever is lower. Research can lift the floor above the standard fee, but only up to halfway to the cap. So a benchmark above the max can't flatten the ladder, and the creator's own ask is never offered in round 1.
- Offers are rounded to ₹500, or to ₹100 when the gap between the standard fee and the cap is under ₹2,000.
- The steps sit at 0, 50% and 75% of the way from floor to cap. If the creator's standard fee is already at or above the benchmark, the first step is 25% instead of 0, so the system concedes slowly.
- If the ask is above the max, the 3rd counter is the max.
- If the creator says yes at any point, the deal is confirmed at that offer.
- If the creator names the same fee a second time and it is within the max, the deal is confirmed at that fee immediately. The asks don't have to be consecutive.
- After 3 counters with no yes: if the ask is within the max, the system agrees to it and the creator confirms with a yes. If the ask is above the max, the creator gets a polite no.

Examples (standard ₹10,000, max ₹14,000):
- Creator asks ₹12,000 → counter ₹10,500 → creator asks ₹12,000 again → `CONFIRMED | 12000`.
- Creator asks ₹13,500 → ₹11,000; asks ₹13,000 → ₹11,500; asks ₹12,800 → ₹12,000; asks ₹12,600 → agree ₹12,600 → creator says yes → `CONFIRMED | 12600`.

### Market research from the web (supports the numbers)

Every `/api/tick` also checks market rates for the niches being negotiated (`lib/market.js`):
- **Gemini with Google Search** finds published Indian creator rate cards: fee ranges per reel, story and post, with the web sources used. Answers without sources or with impossible numbers are thrown away. Results are cached per niche for 7 days.
- **It never sets a fee.** The fee ladder and the approved max do that.
- **Counter-offer emails** add one factual sentence of evidence, and only when our offer meets the figure quoted. The figure is the market midpoint, or the campaign's own roster benchmark. The roster benchmark is quoted only when it averages at least 3 creators; with fewer, it is mostly the creator's own fee. It never quotes a number that argues for a higher ask.
- **Escalation emails and the dashboard** show the market range next to the roster benchmark, so the manager can see when the roster sits below the market.

## Past conversation history (feedback repo)

On the dashboard, **Add conversation history** takes earlier creator conversations, several files at once, by drag-and-drop or picker. The endpoint is `POST /api/history`.

| Format | What it expects |
|---|---|
| `.csv` `.tsv` `.xlsx` `.xls` | One row per message. Columns are matched loosely: `conversation_id`/`thread`, `sender`/`from`/`role`, `timestamp`/`date`, `message`/`text`/`body`. Optional: `outcome`, `final_fee`, `standard_fee`, `max_fee`, `niche`. |
| `.json` | `[{ id, outcome, final_fee, messages: [{ from, at, text }] }]`, or a flat list of messages |
| `.txt` | Transcripts like `[2026-10-02 10:00] Brand: …`, or WhatsApp exports like `02/10/2026, 10:00 am - Name: …`. Separate conversations with `=== Conversation: … ===` and add `Outcome: CONFIRMED 12000` lines if you know the result. |
| `.eml` `.mbox` | Exported emails. They are grouped into threads by `[INV-…]` or by subject, and quoted earlier messages are removed. |

**Who said what:** a message is the brand's if it comes from your Gmail or mentions "glowleaf", or if its sender is labelled brand, us or manager. Otherwise, in a two-person thread, whoever spoke first is the brand.

**Outcome:** taken from the file. If the file doesn't give one, it is read from the last creator message, and the import notes that it was inferred.

**How it's used:**
- **Feedback repo:** the full conversation goes into the `history.jsonl` log in Neon, for review and tuning. The text is never shown on the public dashboard.
- **What predicts a deal:** reply time, hour, words, thanks, questions and outcome are added to the correlation analysis next to live negotiations.
- **Wording loop:** past counter-offers (the round, the gap to the ask, and what the creator did next) are added to the factor tables. Brand messages that got a yes, with numbers removed, are given to Gemini as examples when it writes new wording. New wording must still pass the tone rule.
- **Duplicates:** importing the same conversation twice is ignored.
- **Bad files:** a file that can't be read is reported and doesn't block the others.

**Sample files** for every format are in [`samples/history/`](samples/history), generated by `node scripts/make-history-samples.mjs`.

## Reply signals: what predicts a deal

`lib/signals.js` stores a few numbers for every reply, never the text:
- minutes since our last email
- the hour and weekday in India time
- the word count
- whether the creator asked a question, said thanks or named a fee

**Analysis:** one row per settled negotiation. The outcome is 1 for CONFIRMED and 0 for DECLINED; escalated and no-reply invitations are left out. Each signal is compared with the outcome using **Spearman's rank correlation**, which suits skewed values like reply times. A p-value comes from Fisher's z.

**Labels:**
- |r| ≥ 0.5 is strong, ≥ 0.3 moderate, otherwise weak.
- Nothing is called a finding until at least 8 negotiations have settled.

**On the dashboard:**
- the strongest link, in one line
- median reply time, words per reply, and the busiest reply window
- a bar per signal: blue means more deals, orange means fewer

## Tone: polite, neutral, no promises

`lib/tone.js` defines one rule that every email to a creator must pass:
- a courtesy phrase;
- no "will", "future", "guarantee", "look forward" or other promises;
- no hype, urgency, or mention of exclusivity or ads;
- no exclamation marks.

The engine checks each email just before sending and blocks any that fail. Text copied from the roster, such as the campaign name and deliverables, is the manager's wording and is not checked. AI-written counter-offer phrases must pass the same rule before they can be used, and a test runs every template through it.

## Negotiation learning loop

`lib/playbook.js` learns which **wording** of a counter-offer gets accepted. It never changes the fee.

1. Each counter-offer uses one phrase variant. Four are built in: `direct`, `appreciation`, `research` and `scope`. The situation is recorded with it: round, gap to the creator's ask, offer against the benchmark, niche, and whether research evidence was quoted.
2. The creator's next move is the outcome: **accepted**, countered again, lost (declined or escalated), or no reply.
3. **Thompson sampling** picks the variant. Each variant has a Beta(1 + accepted, 1 + not accepted) belief, so variants that work are used more while new ones still get tried.
4. **Improvement step:** after every 6 resolved counters, at most every 12 hours (or now with `/api/tick?improve=1`), the loop:
   - retires variants that are clearly worse than the best one, after at least 8 outcomes each, keeping at least 2 active;
   - sends the factor analysis to **Gemini** and asks for 2 new phrasings that build on what worked.
5. Every new phrase must pass `checkPhrase()` before it is ever sent:
   - it starts with "Thank you" and contains `{fee}` once;
   - it has no numbers, no currency symbols and no exclamation marks;
   - it makes no promises ("will", "future", "guarantee"…) and mentions no exclusivity, ads or urgency;
   - it is 30–260 characters long.

   Rejected phrases are logged.

The dashboard shows every variant's acceptance, the factor tables and plain-language insights. Every outcome is also written to the `feedback` log (`counter_outcome`, `playbook_improved`).

## Natural replies

Replies to a creator are written around what they actually said, so they read like a person and not a form letter (`lib/compose.js`). For example:

> **Creator:** "I would like 28000 in fees"
> **Reply:** "Thanks for letting us know. We're not able to do ₹28,000, but we can offer ₹15,500. If you're comfortable with that, just reply with a yes."

**Gemini writes the words. It decides nothing.** The kind of reply and the exact fee come from the negotiation rules. Every draft is checked before it can be sent:
- The exact fee appears, and the only other amounts allowed are the creator's own numbers and the research figure.
- It follows the shared tone rule: polite, neutral, no promises, no hype, no exclamation marks.
- It doesn't mention automation, budgets or rules.
- It doesn't restate the posting date, repeat the creator's name, or use stock phrases like "a simple yes".
- A reply that needs a yes asks for one.
- A holding reply (exclusivity or ads) neither agrees nor refuses.

If a draft fails, Gemini gets one retry with the problems listed. After that, or if Gemini is unavailable, the template is used. The templates were also rewritten to be short and conversational. Each email in the outbox log records whether Gemini or the template wrote it.

**Other human touches:**
- **Greeting:** "Hi <first name>".
- **Sign-off:** the manager can put their own name on it with `MAIL_SIGNER_NAME`. The default is the team.
- **Timing:** replies can wait a few minutes, varying per message, instead of arriving within seconds. Set `REPLY_DELAY_MIN`/`REPLY_DELAY_MAX`, for example 3 and 9. The default is 0, which answers on the next run.
- **Turning it off:** `COMPOSE_WITH_AI=0` switches back to templates only.

## Email threads

Every email a creator receives about an invitation uses the same subject, `[INV-xxx] Collaboration invitation: <campaign>`: the offer, reminder, counter-offers, confirmation and closing note.

Each email also carries `In-Reply-To` and `References` headers pointing at the previous message, including the creator's own reply when it came from the inbox. So Gmail shows the whole negotiation as one conversation, for the creator and in the BCC copy. Manager emails (escalation, roster problem, summary) are separate threads on purpose.

## Messy replies (typos, slang, Hinglish, vague)

Both readers are built for how creators actually write:

- **Keyword rules** (`normaliseReply` in `lib/classify.js`) handle:
  - stretched letters ("yesss") and emoji (👍);
  - slang ("lgtm", "kool", "okie dokie");
  - Hinglish ("haan", "theek hai", "chalega", "nahi", "thoda badhao");
  - negations ("not ok", "doesn't work");
  - vague phrases ("will check n revert", "not sure tbh");
  - typos of key words, within 1–2 letters ("acepted", "confrimed", "exclsuive");
  - Indian amounts: `12k`, `12.5K`, `1.2L`, `1 lakh`, `₹12,000/-`, `Rs.12000`, `INR 15000`, `twelve thousand`, `1,20,000`.
- **Gemini** gets the same guidance in its prompt.
- **The disagreement score** compares meaning, not labels. "Yes at ₹13,500" and "I'd like ₹13,500" are the same request.

**Test set:** `test/fixtures/messy-replies.js` holds 53 real-world-style replies.
- `npm test` checks the keyword rules against all of them offline. It also checks that vague replies never commit money.
- `node --env-file=.env.local scripts/eval-classifier.mjs` runs them through live Gemini and the combined reader, then checks what the negotiation would do.

Latest run: rules 100%, Gemini 100%, combined 100%; the action was right for 53/53 replies, with 0 wrong.

## The AI parts

- **Gemini** (`lib/classify.js`) labels each reply: `accept / counter / decline / question / unclear`, the fee named, the topic (exclusivity / ad reuse), opt-out, confidence. It only *labels*. Fixed rules decide what to do.
- **Disagreement score**: a second, keyword-based reader labels the same reply. The score adds 0.5 if the two disagree on intent, 0.5 if both find a fee and the fees differ, and 0.5 if Gemini's confidence is under 0.6. At **≥ 0.5** the reply counts as unclear, so the creator is asked to clarify and no money is committed. Opt-out and exclusivity/ad-reuse signals from *either* reader always count.
- **Feedback log**: every reply, both labels, the score and the decision are appended to `feedback` (Postgres table `glowleaf_log`, rows named `glowleaf:feedback.jsonl`; or `data/feedback.jsonl` locally). Review it to tune prompts and rules.

## Deploy (Vercel)

1. Import this repo in Vercel (framework preset: **Other**).
2. **Storage: Neon Postgres.** Set `DATABASE_URL` to the Neon connection string (the pooled one, ending in `sslmode=require`). Tables are created automatically on first use. **Required:** uploads are refused on Vercel without it, because function instances don't share `/tmp`. To check the database end to end without sending email, run `node --env-file=.env.local scripts/selftest-db.mjs`; it uses a separate `selftest` namespace.
3. Environment variables (see `.env.example`):
   `GMAIL_USER`, `GMAIL_APP_PASSWORD` (Google Account → Security → App passwords), `GEMINI_API_KEY` (or several: `GEMINI_API_KEY1`, `GEMINI_API_KEY2`, …; each is tried in turn if one fails or hits a rate limit), `GEMINI_MODEL` (optional, default `gemini-3.8-flash`), `REPLY_WEBHOOK_SECRET`, `CRON_SECRET`.
4. Deploy, then open `https://<app>.vercel.app` and upload the roster (no password).
5. **Replies:** nothing to install. Every `/api/tick` reads the Gmail inbox over IMAP with the same `GMAIL_USER` + `GMAIL_APP_PASSWORD` (`lib/inbox.js`). It handles replies whose subject carries `[INV-…]` and only takes them from that invitation's creator. Each message is handled once, and the mailbox is never changed. Replies are therefore picked up within about 15 minutes.
6. **Reminders:** create a job on **cron-job.org** that calls `GET https://<app>.vercel.app/api/tick` **every 15 minutes**, with the header `Authorization: Bearer <CRON_SECRET>`. A test run should return `{"ok":true,…}`; a `401` means the header doesn't match. The daily Vercel cron in `vercel.json` is only a backup, because Hobby allows one run per day. Don't make the cron-job.org schedule daily: the 45-minute reminder and no-response steps, and the summary, only move forward when the tick runs.

## API

| Endpoint | Auth header | Body |
|---|---|---|
| `POST /api/upload` | none | `{ "file_base64": "…" }` |
| `POST /api/reply` | `x-webhook-secret` | `{ "subject": "Re: [INV-001] …", "from": "…", "body": "…" }`. Optional: replies are read from Gmail automatically; use this for manual testing or another inbound source. |
| `GET /api/tick` | `Authorization: Bearer <CRON_SECRET>` | Optional `?improve=1` runs a learning step now |
| `POST /api/history` | none | `{ "files": [{ "name": "chats.csv", "file_base64": "…" }] }` or multipart with several files |
| `GET /api/status` | none | Returns `{ kpis, batches, playbook, market }`: everything the dashboard shows |

## Local

```bash
npm install
npm test
```

With no Gmail credentials, emails are not sent. They are written to `data/outbox_dryrun.jsonl` instead.

## Known limits

- Each invitation is its own database row. The playbook and market research are shared rows, so two ticks running at the same instant could drop one learning outcome. That doesn't matter at Glowleaf's volume.
- The learning loop needs volume. With about 15 creators per campaign it takes a few campaigns before acceptance differences between wordings are meaningful. Until then, the variants are explored evenly.
- Market research depends on what the web publishes. Ranges are wide and usually aimed at larger creators, which is why they are evidence only.
- Escalated invitations are closed in the system; the manager replies to the creator herself.
- Without any Gemini key (or if every key fails), replies are labelled by keyword rules only. That is weaker on free-form text, but the money rules still hold.
- If an opening offer can't be sent, it is retried on the next two ticks. If all 3 attempts fail, the invitation is escalated to the manager, so the summary isn't blocked.
