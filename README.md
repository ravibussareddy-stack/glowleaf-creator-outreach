# Glowleaf Creator Outreach

Upload a campaign roster (Excel). The system emails every creator their standard fee, reads their replies, negotiates within the approved maximum, chases non-responders once, escalates anything outside the brief to the brand manager, and sends her **one** summary when every invitation is settled.

MESA Term 2 mid-term build — Glowleaf Skincare.

## How it works

```
 Upload .xlsx ──► validate ──✗──► manager sees every problem; NOTHING goes to creators
                     │
                     ✓
                     ▼
         [INV-xxx] offer at standard fee ──► creator
                     │
     reply ──► Gmail ──► Apps Script ──► /api/reply
                     │
           classify (Gemini + keyword rules → disagreement score)
                     │
           decide (fixed rules in lib/negotiate.js — the AI never sets a fee)
                     │
   ┌─────────┬───────┴───────┬──────────────┬──────────────┐
CONFIRMED  NEGOTIATING     CLARIFYING     ESCALATED       DECLINED
           (offer ≤ max,   (asked once)   (email: [INV-x]
            wait for yes)                  ESCALATION [INV-x])
                     │
  cron → /api/tick every 15 min: 1 reminder after 45 min silence → NO_RESPONSE after 45 more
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
| Ask ≤ max → can agree (we offer it, then wait for an explicit yes) | `lib/negotiate.js` |
| Ask > max → come back **once** with max, never above; still more → polite no | `lib/negotiate.js` (+ hard `min(offer, max)` guard) |
| Deal only on a clear yes to a specific fee | `negotiate.js` — CONFIRMED only from an `accept` |
| Exclusivity / ad reuse → don't agree or refuse; manager decides | `negotiate.js` → ESCALATED + `[INV-x] ESCALATION [INV-x]` email |
| Unclear → ask once, then treat as no | `negotiate.js` (`clarify_count`) |
| No reply → one reminder, then NO_RESPONSE, never contacted again | `engine.js#tick` |
| "Don't email me" → never emailed again | `optout` flag, checked before every send |
| Every subject starts with `[INV-xxx]` | `lib/templates.js`, enforced in `lib/mail.js` |
| One summary when all are settled | `engine.js#sendDueSummaries` |

## The AI parts

- **Gemini** (`lib/classify.js`) labels each reply: `accept / counter / decline / question / unclear`, the fee named, the topic (exclusivity / ad reuse), opt-out, confidence. It only *labels*. Fixed rules decide what to do.
- **Disagreement score**: a second, keyword-based reader labels the same reply. The score adds 0.5 if the two disagree on intent, 0.5 if both find a fee and the fees differ, and 0.5 if Gemini's confidence is under 0.6. At **≥ 0.5** the reply counts as unclear, so the creator is asked to clarify and no money is committed. Opt-out and exclusivity/ad-reuse signals from *either* reader always count.
- **Feedback log**: every reply, both labels, the score and the decision are appended to `feedback` (Redis list `glowleaf:log:feedback.jsonl`, or `data/feedback.jsonl` locally). Review it to tune prompts and rules.

## Deploy (Vercel)

1. Import this repo in Vercel (framework preset: **Other**).
2. **Storage → Marketplace → Upstash Redis** (free). This sets `KV_REST_API_URL` / `KV_REST_API_TOKEN`. **Required:** uploads are refused on Vercel without it, because function instances don't share `/tmp`.
3. Environment variables (see `.env.example`):
   `GMAIL_USER`, `GMAIL_APP_PASSWORD` (Google Account → Security → App passwords), `GEMINI_API_KEY`, `UPLOAD_TOKEN`, `REPLY_WEBHOOK_SECRET`, `CRON_SECRET`.
4. Deploy, then open `https://<app>.vercel.app`, enter `UPLOAD_TOKEN` and upload the roster.
5. **Replies:** install `scripts/gmail-forwarder.gs` as a Google Apps Script on the same Gmail account (instructions at the top of the file). It forwards new `[INV-…]` replies to `/api/reply` every 5 minutes.
6. **Reminders:** handled by the Vercel cron job in `vercel.json`, which calls `/api/tick` every 15 minutes. Vercel adds `Authorization: Bearer <CRON_SECRET>` automatically once `CRON_SECRET` is set. A 15-minute schedule needs a Vercel plan that allows sub-daily crons (Pro). On Hobby, point an external cron service (e.g. cron-job.org) at `GET /api/tick` with the same header instead.

## API

| Endpoint | Auth header | Body |
|---|---|---|
| `POST /api/upload` | `x-upload-token` | `{ "file_base64": "…" }` |
| `POST /api/reply` | `x-webhook-secret` | `{ "subject": "Re: [INV-001] …", "from": "…", "body": "…" }` |
| `GET /api/tick` | `Authorization: Bearer <CRON_SECRET>` | — |
| `GET /api/status` | `x-upload-token` | — (who is settled, who is still being chased) |

## Local

```bash
npm install
npm test
```

With no Gmail credentials, emails are not sent. They are written to `data/outbox_dryrun.jsonl` instead.

## Known limits

- State is a single JSON document. Two replies processed at the same instant could overwrite each other. That is fine at Glowleaf's volume (about 15 creators per campaign); move to per-invite keys or Postgres if volume grows.
- Escalated invitations are closed in the system; the manager replies to the creator herself.
- Without `GEMINI_API_KEY`, replies are labelled by keyword rules only. That is weaker on free-form text, but the money rules still hold.
