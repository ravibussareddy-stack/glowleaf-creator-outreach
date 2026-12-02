// Demo data: a realistic, finished-looking outreach history so the dashboard can be shown
// before any real campaign has run.
//
// - Written straight into storage. Nobody is emailed, ever: demo invitations carry
//   `demo: true`, which the engine skips for reminders, summaries and replies.
// - Every demo upload is marked `test: true`, so "Hide test data" removes it.
// - Deterministic (seeded), so the same demo looks the same each time.
// - removeDemo() deletes it again.
import { buildResearch } from './research.js';
import { replySignal } from './signals.js';
import { creatorEmail } from './templates.js';

// What the escalated demo creators wrote, so the dashboard can show a real-looking thread.
const ESCALATION_STORY = {
  exclusivity: (fee) => [
    `Hi, thanks for thinking of me, this looks lovely. Before I say yes, does this need exclusivity? I have a skincare partnership running till the end of January, so I can't block other skincare brands for 3 months. If it's just the posts, ₹${fee.toLocaleString('en-IN')} works.`,
  ],
  ad_reuse: (fee, ask) => [
    `Hey! Thanks for reaching out. My rate for this would be around ${Math.round(ask / 1000)}k.`,
    `Okay ₹${fee.toLocaleString('en-IN')} is fine for organic posting. But if your team wants to run these as ads or whitelist them from my handle, that's a separate usage fee, usually 30% for 30 days. Can you confirm whether it's organic only?`,
  ],
};

const CAMPAIGNS = [
  { name: 'Glow Serum Launch', prefix: 'DEMO-GS', deliverables: ['1 Reel and 2 Stories', '1 Reel', '2 Reels', '1 Reel and 1 Post'], post: '2026-12-20', daysAgo: 9 },
  { name: 'Sunscreen Summer Drop', prefix: 'DEMO-SS', deliverables: ['1 Reel and 3 Stories', '1 Reel', '1 Post and 2 Stories'], post: '2027-01-15', daysAgo: 4 },
];
const NAMES = ['Aanya Kapoor', 'Kabir Mehta', 'Ishita Rao', 'Vihaan Shah', 'Meera Pillai', 'Arjun Nair', 'Sara Qureshi', 'Rohan Das', 'Tara Menon', 'Dev Malhotra',
  'Nisha Verma', 'Aarav Joshi', 'Zoya Khan', 'Yash Kulkarni', 'Pia Sen', 'Kunal Bose', 'Riya Bhatt', 'Neel Iyer', 'Anika Gupta', 'Om Reddy', 'Diya Chawla', 'Reyansh Jain', 'Myra Saxena', 'Advait Patel', 'Kiara Thomas', 'Ira Banerjee'];
const NICHES = ['Skincare', 'Beauty', 'Wellness', 'Lifestyle'];

// Outcome plan: [status, counter rounds at the end, first reply minutes, words, said thanks]
const PLAN = [
  ['CONFIRMED', 0, 18, 6, true], ['CONFIRMED', 0, 35, 9, true], ['CONFIRMED', 1, 42, 14, true], ['CONFIRMED', 1, 25, 11, true],
  ['DECLINED', 0, 610, 3, false], ['CONFIRMED', 2, 70, 22, true], ['ESCALATED', 0, 95, 28, true], ['NO_RESPONSE', 0, null, 0, false],
  ['CONFIRMED', 0, 12, 4, true], ['DECLINED', 3, 240, 8, false], ['CONFIRMED', 1, 55, 17, false], ['NEGOTIATING', 1, 80, 12, true],
  ['DECLINED', 0, 900, 5, false], ['CONFIRMED', 3, 130, 19, true], ['CLARIFYING', 0, 300, 4, false], ['NO_RESPONSE', 0, null, 0, false],
  ['CONFIRMED', 0, 22, 7, true], ['DECLINED', 1, 480, 6, false], ['CONFIRMED', 2, 45, 15, true], ['ESCALATED', 1, 150, 31, false],
  ['OFFERED', 0, null, 0, false], ['CONFIRMED', 1, 30, 10, true], ['DECLINED', 2, 720, 9, false], ['NO_RESPONSE', 0, null, 0, false],
  ['CONFIRMED', 0, 15, 5, true], ['NEGOTIATING', 2, 65, 13, true],
];

function rng(seed) {
  let x = seed >>> 0;
  return () => ((x = (x * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

export function buildDemo(now = Date.now()) {
  const rand = rng(20261201);
  const pick = (a) => a[Math.floor(rand() * a.length)];
  const round500 = (n) => Math.round(n / 500) * 500;
  const invites = {};
  const batches = {};
  let n = 0;
  for (const [ci, c] of CAMPAIGNS.entries()) {
    const count = ci === 0 ? 16 : 10;
    const created = new Date(now - c.daysAgo * 86_400_000).toISOString();
    const rows = [];
    for (let k = 0; k < count; k++, n++) {
      const [status, rounds, replyMin, words, thanks] = PLAN[n];
      const std = round500(6000 + rand() * 14000);
      const max = round500(std * (1.2 + rand() * 0.25));
      rows.push({
        invite_id: `${c.prefix}-${String(k + 1).padStart(2, '0')}`, creator_id: `DC${n + 1}`, name: NAMES[n], email: `${NAMES[n].toLowerCase().replace(/\s+/g, '.')}@example.com`,
        niche: NICHES[n % NICHES.length], standard_fee: std, max_fee: max, campaign: c.name, deliverables: pick(c.deliverables), post_deadline: c.post,
        manager_email: 'manager@example.com', _plan: { status, rounds, replyMin, words, thanks },
      });
    }
    const research = buildResearch(rows);
    const batchId = `B-DEMO-${ci + 1}`;
    batches[batchId] = { invite_ids: rows.map((r) => r.invite_id), created_at: created, summary_sent_at: null, research: research.summary, test: true, demo: true };

    for (const r of rows) {
      const { status, rounds, replyMin, words, thanks } = r._plan;
      const t0 = Date.parse(created) + rand() * 3_600_000;
      const at = (min) => new Date(t0 + min * 60_000).toISOString();
      // Fees along the counter ladder, never above the max.
      const ladder = [r.standard_fee, ...[0.25, 0.5, 0.75].map((p) => round500(r.standard_fee + (r.max_fee - r.standard_fee) * p))];
      ladder[3] = Math.min(ladder[3], r.max_fee);
      const offered = ladder[Math.min(rounds, 3)];
      const askBase = round500(r.max_fee * (status === 'DECLINED' && rounds ? 1.35 : 1.08));
      const asks = Array.from({ length: rounds + (status === 'NEGOTIATING' ? 0 : 0) }, (_, i) => round500(askBase - i * 500));
      const replied = replyMin != null;
      const signals = [];
      if (replied) {
        const msgs = Math.max(1, rounds + (status === 'CONFIRMED' && rounds ? 1 : status === 'CONFIRMED' ? 1 : 1));
        for (let m = 0; m < msgs; m++) {
          const sentAt = at(m * (replyMin + 30));
          const text = `${thanks ? 'Thanks. ' : ''}${'word '.repeat(Math.max(1, words - (thanks ? 1 : 0))).trim()}${rounds && m < rounds ? ' 12000?' : ''}`;
          signals.push(replySignal({ last_sent_at: sentAt, counter_rounds: m }, text, at(m * (replyMin + 30) + replyMin)));
        }
      }
      const settled = ['CONFIRMED', 'DECLINED', 'NO_RESPONSE', 'ESCALATED'].includes(status);
      const confirmedFee = status === 'CONFIRMED' ? (rounds === 3 && rand() < 0.5 ? asks.at(-1) && Math.min(asks.at(-1), r.max_fee) : offered) : null;
      const end = replied ? at(signals.length * (replyMin + 30)) : at(95);
      const notes = {
        CONFIRMED: [`creator said yes to ${confirmedFee}`],
        DECLINED: [rounds ? `after ${rounds} counters creator still asks ${asks.at(-1)}; polite no` : 'creator declined'],
        NO_RESPONSE: ['no reply after one reminder'],
        ESCALATED: [rounds ? 'creator raised ad reuse that the brief does not cover' : 'creator raised exclusivity that the brief does not cover'],
        NEGOTIATING: [`counter ${rounds}/3: creator asked ${asks.at(-1)}, we offered ${offered}`],
        CLARIFYING: ['reply unclear; asked once for clarification'],
        OFFERED: [],
      }[status];
      const { _plan, ...inv } = r;
      invites[r.invite_id] = {
        ...inv,
        batch: batchId,
        demo: true,
        research: research.byInvite[r.invite_id],
        status,
        offered_fee: offered,
        counter_rounds: rounds,
        creator_ask: asks.at(-1) ?? null,
        asks,
        final_agreed: false,
        clarify_count: status === 'CLARIFYING' ? 1 : 0,
        confirmed_fee: confirmedFee,
        optout: false,
        reminded: status === 'NO_RESPONSE',
        reminded_at: status === 'NO_RESPONSE' ? at(45) : null,
        offer_sent_at: at(0),
        last_sent_at: replied ? end : at(0),
        last_reply_at: replied ? end : null,
        settled_at: settled ? end : null,
        escalated_at: status === 'ESCALATED' ? end : null,
        send_error: null,
        reply_signals: signals,
        disagreements: signals.map((_, i) => (words > 25 && i === 0 ? 0.5 : rand() < 0.12 ? 0.5 : 0)),
        notes,
      };
      if (status === 'ESCALATED') {
        const code = rounds ? 'ad_reuse' : 'exclusivity';
        const s = invites[r.invite_id];
        const said = ESCALATION_STORY[code](offered, asks[0] ?? r.max_fee);
        const out = (kind, fee, min) => { const e = creatorEmail(kind, s, fee); return { dir: 'out', kind, at: at(min), subject: e.subject, text: e.text, by: 'template' }; };
        const thread = [out('offer', r.standard_fee, 0)];
        let t = replyMin;
        if (rounds) { thread.push({ dir: 'in', kind: null, at: at(t), subject: null, text: said[0], by: null }); thread.push(out('counter', offered, t + 1)); t += replyMin + 30; }
        thread.push({ dir: 'in', kind: null, at: at(t), subject: null, text: said.at(-1), by: null });
        thread.push(out('holding', offered, t + 1));
        s.thread = thread;
        s.escalation = { code, detail: notes[0], creator_message: said.at(-1) };
        s.escalated_at = s.settled_at = s.last_sent_at = s.last_reply_at = at(t + 1);
      }
    }
    // A finished campaign has had its summary sent.
    if (rows.every((r) => !['NEGOTIATING', 'CLARIFYING', 'OFFERED'].includes(invites[r.invite_id].status))) batches[batchId].summary_sent_at = new Date(now - 86_400_000).toISOString();
  }
  return { invites, batches };
}

/** Add (or refresh) the demo data in a loaded state. */
export function seedDemo(st, now = Date.now()) {
  removeDemo(st);
  const { invites, batches } = buildDemo(now);
  Object.assign(st.invites, invites);
  Object.assign(st.batches, batches);
  return { invitations: Object.keys(invites).length, uploads: Object.keys(batches).length };
}

export function removeDemo(st) {
  let removed = 0;
  for (const [id, s] of Object.entries(st.invites)) if (s.demo) { delete st.invites[id]; removed++; }
  for (const [id, b] of Object.entries(st.batches)) if (b.demo) delete st.batches[id];
  return removed;
}
