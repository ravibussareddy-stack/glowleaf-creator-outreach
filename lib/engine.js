// Orchestrates the whole outreach: upload -> offers -> replies -> reminders -> escalations -> summary.
import { parseWorkbook } from './workbook.js';
import { decide, ACTIVE, TERMINAL } from './negotiate.js';
import { normalisePlaybook, chooseVariant, counterFactors, recordSent, recordOutcome, outcomeFor, improvePlaybook, analyse } from './playbook.js';
import { refreshMarket, evidenceFor, marketRangeFor } from './market.js';
import { computeKpis } from './kpis.js';
import { toneProblems } from './tone.js';
import { composeReply } from './compose.js';
import { flushUsage, usageCost, trackEmail } from './usage.js';
import { applyMasterBudget, budgetStatus, masterBudget, committed, poolReached } from './budget.js';
import { replySignal, analyseSignals } from './signals.js';
import { parseHistoryFile, summariseConversation } from './history.js';
import { classifyReply } from './classify.js';
import { buildResearch } from './research.js';
import { sendMail as defaultMailer } from './mail.js';
import { loadState, saveState, appendLog } from './store.js';
import { addToThread, codeForTopic, escalationFor } from './escalation.js';
import { creatorEmail, managerEscalation, summaryEmail, summaryLine, rosterProblemEmail, rosterHeldEmail } from './templates.js';

// The owner expects every invitation dealt with within ~2 hours of upload:
// offer -> (45 min silence) -> one reminder -> (45 min silence) -> NO_RESPONSE.
const remindAfterMin = () => Number(process.env.REMINDER_AFTER_MINUTES ?? 45);
const noResponseAfterMin = () => Number(process.env.NO_RESPONSE_AFTER_MINUTES ?? 45);
const MAX_OFFER_ATTEMPTS = 3;
const now = () => new Date().toISOString();
const minutesSince = (iso) => (Date.now() - Date.parse(iso)) / 60_000;
const emailOf = (from) => (String(from).match(/<([^>]+)>/)?.[1] ?? String(from)).trim().toLowerCase();

async function safeSend(mailer, msg, meta) {
  try {
    const res = await mailer(msg);
    if (!res?.dryRun) trackEmail();
    await appendLog('outbox.jsonl', { ...meta, to: msg.to, subject: msg.subject, dryRun: !!res?.dryRun, message_id: res?.messageId ?? null });
    return res && typeof res === 'object' ? res : true;
  } catch (e) {
    await appendLog('outbox.jsonl', { ...meta, to: msg.to, subject: msg.subject, error: e.message });
    return false;
  }
}

async function sendCreator(s, kind, fee, mailer, opts = {}) {
  if (s.optout) return false; // never email someone who opted out
  // Replies to a creator are written around what they said (Gemini, strictly checked); else the template.
  let composed = { body: null, source: 'template' };
  if (opts.creatorText && opts.composer) {
    try {
      composed = await opts.composer(kind, s, fee, { creatorText: opts.creatorText, lead: opts.lead, evidence: opts.evidence });
    } catch (e) {
      composed = { body: null, source: 'template', problems: [e.message] };
    }
  }
  const email = creatorEmail(kind, s, fee, { ...opts, body: composed.body });
  // Last check before anything reaches a creator: polite, neutral, no promises.
  const problems = toneProblems(email.text, [s.campaign, s.deliverables, s.name, s.post_deadline, s.niche, String(s.niche || "").toLowerCase()]);
  if (problems.length) {
    s.send_error = `blocked ${kind}: ${problems.join('; ')}`;
    await appendLog('outbox.jsonl', { invite_id: s.invite_id, kind, blocked: problems });
    return false;
  }
  // Thread every email for this invitation under the previous one (ours or the creator's reply).
  const refs = s.thread_refs ?? [];
  if (refs.length) Object.assign(email, { inReplyTo: refs.at(-1), references: refs.slice(-10) });
  const ok = await safeSend(mailer, email, { invite_id: s.invite_id, kind, variant: opts.variant, evidence: opts.evidenceKind, written_by: composed.source, compose_problems: composed.problems });
  if (ok) {
    if (ok.messageId) s.thread_refs = [...refs, ok.messageId].slice(-20);
    s.last_sent_at = now();
    addToThread(s, { dir: 'out', kind, at: s.last_sent_at, subject: email.subject, text: email.text, by: composed.source });
    if (kind === 'offer') s.offer_sent_at ??= s.last_sent_at;
    s.reminded = false;
    s.reminded_at = null;
    s.send_error = null;
  } else {
    s.send_error = `failed to send ${kind}`;
  }
  return ok;
}

/** Validate the workbook, send the opening offer to every clean row, and hold rows with problems. */
// Rosters where every creator has a placeholder address (example.com, .test, ...) are test data.
const TEST_EMAIL = /@(example\.(com|org|net)|[^@]+\.(test|example|invalid|localhost))$/i;
export const looksLikeTestRoster = (invites) => invites.length > 0 && invites.every((i) => TEST_EMAIL.test(String(i.email || '')));

export async function startCampaign(buffer, { mailer = defaultMailer, test = false } = {}) {
  const parsed = parseWorkbook(buffer);
  if (!parsed.ok) {
    // Nothing goes to creators. Tell every manager we could find in the file what is wrong.
    const managers = parsed.contacts?.managers ?? [];
    const notified = [];
    for (const m of managers) {
      if (await safeSend(mailer, rosterProblemEmail(m, parsed.contacts.inviteIds, parsed.errors), { invite_id: parsed.contacts.inviteIds.join(','), kind: 'roster_problem' })) {
        notified.push(m);
      }
    }
    await appendLog('feedback.jsonl', { event: 'upload_rejected', errors: parsed.errors, managers_notified: notified });
    return { ok: false, errors: parsed.errors, sent: 0, sent_to_creators: 0, manager_notified: notified };
  }

  const held = parsed.held ?? [];
  const all = [...parsed.invites, ...held];
  const st = await loadState();
  // Re-using invite IDs (e.g. running the same test roster again) starts them afresh.
  // The new upload replaces those invitations; older uploads keep only their other invitations.
  const replaced = all.filter((i) => st.invites[i.invite_id]).map((i) => i.invite_id);
  for (const id of replaced) {
    for (const [bid, b] of Object.entries(st.batches)) {
      if (!b.invite_ids.includes(id)) continue;
      b.invite_ids = b.invite_ids.filter((x) => x !== id);
      if (!b.invite_ids.length) delete st.batches[bid];
    }
  }

  const research = buildResearch(parsed.invites);
  const batch = `B-${Date.now()}`;
  const isTest = !!test || looksLikeTestRoster(all.filter((i) => i.email));
  // Master budget reached: no new offers go out.
  const budget = masterBudget(st);
  const spent = committed(st, isTest ? 'test' : 'real');
  if (parsed.invites.length && budget != null && spent >= budget) {
    const fmt = (n) => `₹${Number(n).toLocaleString('en-IN')}`;
    await appendLog('feedback.jsonl', { event: 'upload_refused_budget', budget, committed: spent });
    return { ok: false, sent: 0, sent_to_creators: 0, budget_reached: true, errors: [`Master budget reached: ${fmt(spent)} of ${fmt(budget)} already agreed${isTest ? ' (test uploads)' : ''}. No offers were sent. Raise the master budget on the dashboard to continue.`] };
  }
  st.batches[batch] = { invite_ids: all.map((i) => i.invite_id), created_at: now(), summary_sent_at: null, research: research.summary, test: isTest };
  for (const inv of parsed.invites) {
    st.invites[inv.invite_id] = {
      ...inv,
      batch,
      research: research.byInvite[inv.invite_id],
      status: 'OFFERED',
      offered_fee: inv.standard_fee,
      counter_rounds: 0,
      creator_ask: null,
      asks: [],
      final_agreed: false,
      clarify_count: 0,
      confirmed_fee: null,
      optout: false,
      reminded: false,
      reminded_at: null,
      last_sent_at: null,
      last_reply_at: null,
      send_error: null,
      notes: [],
    };
  }
  // Rows with problems: nothing goes to the creator; the manager decides (Escalations page).
  for (const h of held) {
    const { problems, ...inv } = h;
    const at = now();
    st.invites[inv.invite_id] = {
      ...inv,
      batch,
      research: null,
      status: 'ESCALATED',
      offered_fee: null,
      counter_rounds: 0,
      creator_ask: null,
      asks: [],
      final_agreed: false,
      clarify_count: 0,
      confirmed_fee: null,
      optout: false,
      reminded: false,
      reminded_at: null,
      last_sent_at: null,
      last_reply_at: null,
      send_error: null,
      escalated_at: at,
      settled_at: at,
      escalation: { code: 'roster_problem', detail: problems.join(' '), creator_message: null },
      notes: [`held at upload: ${problems.join(' ')}`],
    };
  }
  flushUsage(st);
  await saveState(st); // persist before sending, so a crash mid-send never loses the roster

  let sent = 0;
  for (const inv of parsed.invites) {
    const s = st.invites[inv.invite_id];
    if (await sendCreator(s, 'offer', s.offered_fee, mailer)) sent++;
  }
  flushUsage(st);
  await saveState(st);
  // One email per manager about held rows. A held row with no usable manager address
  // goes to every manager named in the file; with none at all, it is on the dashboard only.
  const notified = [];
  if (held.length) {
    const managers = [...new Set(all.map((i) => i.manager_email.toLowerCase()).filter(Boolean))];
    for (const m of managers) {
      const mine = held.filter((h) => !h.manager_email || h.manager_email.toLowerCase() === m);
      if (!mine.length) continue;
      if (await safeSend(mailer, rosterHeldEmail(m, mine, parsed.notes ?? [], sent, all.length), { invite_id: mine.map((h) => h.invite_id).join(','), kind: 'roster_problem' })) notified.push(m);
    }
  }
  await appendLog('feedback.jsonl', { event: 'campaign_started', batch, invites: parsed.invites.length, sent, replaced, research: research.summary, held: held.map((h) => ({ invite_id: h.invite_id, problems: h.problems })), notes: parsed.notes ?? [], managers_notified: notified });
  return {
    ok: true,
    errors: [],
    batch,
    invites: parsed.invites.length,
    sent,
    replaced,
    test: isTest,
    held: held.map((h) => ({ invite_id: h.invite_id, problems: h.problems })),
    notes: parsed.notes ?? [],
    manager_notified: notified,
    invitations: parsed.invites.map((i) => {
      const s = st.invites[i.invite_id];
      return { invite_id: s.invite_id, creator: s.name, email: s.email, status: s.status, offered_fee: s.offered_fee, offer_sent: !!s.last_sent_at, line: summaryLine(s) };
    }),
    research: research.summary,
    next: 'Replies are read from the inbox every 15 minutes. The manager gets "Creator outreach summary" once every invitation is settled.',
  };
}

/** Process one reply from a creator. */
export async function handleReply({ invite_id, from, body, message_id }, { mailer = defaultMailer, classifier = classifyReply, composer = composeReply } = {}) {
  const st = await loadState();
  const s = st.invites[invite_id];
  if (!s) return { ok: false, error: `Unknown invitation ${invite_id}.` };
  if (s.demo) return { ok: false, error: `${invite_id} is demo data and does not take replies.` };
  if (from && emailOf(from) !== s.email.toLowerCase()) {
    return { ok: false, error: `Sender does not match the creator on ${invite_id}.` };
  }
  s.last_reply_at = now();
  addToThread(s, { dir: 'in', at: s.last_reply_at, text: body });
  // The creator's reply joins the thread, so our answer sits right under it in Gmail.
  if (message_id) s.thread_refs = [...(s.thread_refs ?? []), message_id].slice(-20);
  if (!ACTIVE.has(s.status)) {
    await appendLog('feedback.jsonl', { event: 'reply_after_close', invite_id, status: s.status, reply: String(body).slice(0, 1000) });
    flushUsage(st);
  await saveState(st);
    return { ok: true, ignored: true, status: s.status };
  }

  // Reply signals (numbers only, no text): reply time, hour, length, tone markers.
  s.reply_signals = [...(s.reply_signals ?? []), replySignal(s, body)].slice(-20);

  const c = await classifier(body, s);
  // The rules decide; the master budget can only hold a decision back, never loosen it.
  const d = applyMasterBudget(st, s, decide(s, c));
  // Disagreement between the two readers, kept per invitation for the dashboard.
  if (Number.isFinite(c.disagreement)) s.disagreements = [...(s.disagreements ?? []), c.disagreement].slice(-20);
  const pb = (st.playbook = normalisePlaybook(st.playbook));

  // Improvement loop: the creator's reply is the outcome of our last counter-offer wording.
  const outcome = s.pending_counter ? outcomeFor(d.status) : null;
  if (outcome) {
    const ev = recordOutcome(pb, s.pending_counter, outcome, { invite_id, next_ask: d.creator_ask });
    await appendLog('feedback.jsonl', { event: 'counter_outcome', ...ev });
    s.pending_counter = null;
  }

  s.status = d.status;
  s.offered_fee = d.offered_fee;
  s.counter_rounds = d.counter_rounds;
  s.creator_ask = d.creator_ask;
  s.asks = d.asks;
  s.final_agreed = d.final_agreed;
  s.clarify_count = d.clarify_count;
  if (d.fee !== null) s.confirmed_fee = d.fee;
  if (d.optout) s.optout = true;
  if (TERMINAL.has(s.status)) s.settled_at ??= now();
  s.notes.push(d.note);

  // Feedback log: every reply, how it was read, and what we decided. Use it to review and tune.
  await appendLog('feedback.jsonl', {
    event: 'reply',
    invite_id,
    reply: String(body).slice(0, 2000),
    classification: c,
    decision: { status: d.status, send: d.send, fee: d.fee, offered_fee: d.offered_fee, counter_rounds: d.counter_rounds, creator_ask: d.creator_ask, note: d.note },
  });

  if (d.send === 'counter' || d.send === 'counter_final') {
    await sendCounter(st, s, d.send, mailer, undefined, { creatorText: body, composer });
  } else if (d.send) {
    await sendCreator(s, d.send, d.send === 'confirm' ? d.fee : s.offered_fee, mailer, { creatorText: body, composer });
  }
  if (d.escalate) {
    s.escalated_at = now();
    s.escalation = { code: d.budget_hold ? 'master_budget' : codeForTopic(c.topic), detail: d.note, creator_message: String(body).slice(0, 4000) };
    await safeSend(mailer, managerEscalation(s, d.note, body), { invite_id, kind: 'escalation' });
  }

  await sendDueSummaries(st, mailer);
  flushUsage(st);
  await saveState(st);
  return { ok: true, invite_id, status: s.status, note: d.note, classification: c };
}

/** Send a counter-offer using the playbook's wording plus research evidence, and track it. */
async function sendCounter(st, s, kind, mailer, rng, extra = {}) {
  const pb = (st.playbook = normalisePlaybook(st.playbook));
  const fee = s.offered_fee;
  const variant = kind === 'counter' ? chooseVariant(pb, rng) : { id: 'final-max', text: null };
  const evidence = evidenceFor(s, fee, st.market);
  s.market_range = marketRangeFor(s, st.market);
  const ok = await sendCreator(s, kind, fee, mailer, { ...extra, lead: variant.text, evidence: evidence.text, variant: variant.id, evidenceKind: evidence.kind });
  if (ok) {
    s.pending_counter = counterFactors(s, { variant: variant.id, fee, kind, evidence: evidence.kind });
    s.last_counter = { variant: variant.id, evidence: evidence.kind, fee };
    recordSent(pb, s.pending_counter);
  }
  return ok;
}

/** Run periodically: one reminder after silence, then NO_RESPONSE; then send any due summaries. */
// cron-job.org gives up after 30 s; optional research is skipped once this much time is used.
const RESEARCH_CUTOFF_MS = 12_000;

export async function tick({ mailer = defaultMailer, researcher, generator, improve = false, startedAt = Date.now() } = {}) {
  const st = await loadState();
  let reminders = 0;
  let noResponse = 0;
  let offersRetried = 0;
  for (const s of Object.values(st.invites)) {
    if (!ACTIVE.has(s.status) || s.optout || s.demo) continue; // demo data is never emailed

    // The opening offer never went out (e.g. Gmail error): retry it, and after
    // MAX_OFFER_ATTEMPTS failures hand it to the manager so the summary is not blocked forever.
    if (!s.last_sent_at) {
      s.offer_attempts = (s.offer_attempts ?? 1) + 1;
      if (await sendCreator(s, 'offer', s.offered_fee, mailer)) {
        offersRetried++;
      } else if (s.offer_attempts >= MAX_OFFER_ATTEMPTS) {
        s.status = 'ESCALATED';
        s.escalated_at = now();
        s.settled_at = now();
        const reason = `the offer email to ${s.email} could not be sent after ${s.offer_attempts} attempts`;
        s.escalation = { code: 'undeliverable', detail: reason, creator_message: null };
        s.notes.push(reason);
        await appendLog('feedback.jsonl', { event: 'offer_undeliverable', invite_id: s.invite_id });
        await safeSend(mailer, managerEscalation(s, reason, '(no message: the creator was never reached)'), { invite_id: s.invite_id, kind: 'escalation' });
      }
      continue;
    }

    if (!s.reminded) {
      if (minutesSince(s.last_sent_at) >= remindAfterMin() && poolReached(st, s)) {
        // Master budget reached: no more chasing. Counted as reminded so it still settles on time.
        s.reminded = true;
        s.reminded_at = now();
        s.notes.push('reminder not sent: master budget reached');
      } else if (minutesSince(s.last_sent_at) >= remindAfterMin()) {
        if (await sendCreator(s, 'reminder', s.offered_fee, mailer)) {
          s.reminded = true;
          s.reminded_at = now();
          reminders++;
        }
      }
    } else if (minutesSince(s.reminded_at) >= noResponseAfterMin()) {
      s.status = 'NO_RESPONSE';
      s.settled_at = now();
      s.notes.push('no reply after one reminder');
      if (s.pending_counter) {
        const pb = (st.playbook = normalisePlaybook(st.playbook));
        await appendLog('feedback.jsonl', { event: 'counter_outcome', ...recordOutcome(pb, s.pending_counter, 'no_reply', { invite_id: s.invite_id }) });
        s.pending_counter = null;
      }
      await appendLog('feedback.jsonl', { event: 'no_response', invite_id: s.invite_id });
      noResponse++;
    }
  }
  const summaries = await sendDueSummaries(st, mailer);

  // Research and learning. Best effort: a failure here never blocks the outreach above.
  let research = null;
  let learning = null;
  try {
    const niches = [...new Set(Object.values(st.invites).filter((s) => ACTIVE.has(s.status)).map((s) => (s.niche || '').trim().toLowerCase()).filter(Boolean))];
    research = Date.now() - startedAt > RESEARCH_CUTOFF_MS
      ? { skipped: 'out of time; runs on a later check' }
      : await refreshMarket(st, { researcher, niches, limit: 1 });
  } catch (e) {
    research = { error: e.message };
  }
  try {
    st.playbook = normalisePlaybook(st.playbook);
    learning = await improvePlaybook(st.playbook, { generator, force: improve });
    if (learning.ran) await appendLog('feedback.jsonl', { event: 'playbook_improved', ...learning });
  } catch (e) {
    learning = { error: e.message };
  }

  flushUsage(st);
  await saveState(st);
  return { ok: true, reminders, noResponse, offersRetried, summaries, research, learning };
}

/** When every invitation in an upload is dealt with, email each manager one summary. */
async function sendDueSummaries(st, mailer) {
  let count = 0;
  for (const b of Object.values(st.batches)) {
    if (b.summary_sent_at || b.demo) continue;
    const invites = b.invite_ids.map((id) => st.invites[id]);
    if (invites.some((s) => ACTIVE.has(s.status))) continue;
    const byManager = new Map();
    for (const s of invites) {
      if (!s.manager_email) continue; // held at upload with no manager address: nobody to send it to
      if (!byManager.has(s.manager_email)) byManager.set(s.manager_email, []);
      byManager.get(s.manager_email).push(s);
    }
    let allSent = true;
    for (const [mgr, list] of byManager) {
      const msg = summaryEmail(mgr, list);
      allSent = (await safeSend(mailer, msg, { invite_id: list.map((s) => s.invite_id).join(','), kind: 'summary' })) && allSent;
    }
    if (allSent) {
      b.summary_sent_at = now();
      count++;
    }
  }
  return count;
}

/** Live view for the manager: who is where, and who is still being chased. */
export async function getStatus({ excludeTest = false, state } = {}) {
  const st = state ?? (await loadState());
  return Object.entries(st.batches)
    .filter(([, b]) => !(excludeTest && b.test))
    .sort(([, a], [, b]) => String(a.created_at).localeCompare(String(b.created_at)))
    .map(([id, b]) => ({
      batch_id: id,
      created_at: b.created_at,
      summary_sent_at: b.summary_sent_at,
      test: !!b.test,
      demo: !!b.demo,
      research: b.research ?? null,
      invitations: b.invite_ids.map((iid) => st.invites[iid]).filter(Boolean).map((s) => ({
        line: summaryLine(s),
        invite_id: s.invite_id,
        creator: s.name,
        status: s.status,
        still_being_chased: ACTIVE.has(s.status),
        offered_fee: s.offered_fee,
        confirmed_fee: s.confirmed_fee,
        creator_ask: s.creator_ask,
        counter_rounds: s.counter_rounds,
        benchmark_fee: s.research?.benchmark_fee,
        standard_fee: s.standard_fee,
        max_fee: s.max_fee,
        niche: s.niche,
        deliverables: s.deliverables,
        asks: s.asks ?? [],
        last_counter: s.last_counter ?? null,
        reminded: s.reminded,
        last_sent_at: s.last_sent_at,
        last_reply_at: s.last_reply_at,
        email: s.email,
        campaign: s.campaign,
        post_deadline: s.post_deadline,
        offer_sent_at: s.offer_sent_at ?? null,
        escalated_at: s.escalated_at ?? null,
        settled_at: s.settled_at ?? null,
        disagreements: s.disagreements ?? [],
        notes: s.notes,
        test: !!b.test,
        escalation: escalationFor(s),
        // The full email thread only where the manager has to act (keeps the status payload small).
        thread: s.status === 'ESCALATED' ? s.thread ?? [] : undefined,
      })),
    }));
}

/**
 * Everything the dashboard shows: KPIs, batches, the learning loop, research and API cost.
 * excludeTest: leave out uploads marked as test data (mock rosters, demo data, test runs).
 */
export async function getDashboard({ excludeTest = false } = {}) {
  const st = await loadState();
  const pb = normalisePlaybook(st.playbook);
  const batches = await getStatus({ excludeTest, state: st });
  const live = batches.flatMap((b) => b.invitations.map((i) => st.invites[i.invite_id]));
  for (const b of batches) {
    for (const i of b.invitations) i.market_range = marketRangeFor(st.invites[i.invite_id], st.market);
    b.kpis = computeKpis(b.invitations.map((i) => st.invites[i.invite_id]));
  }
  const testBatches = Object.values(st.batches).filter((b) => b.test);
  return {
    kpis: computeKpis(live),
    batches,
    test_data: {
      hidden: excludeTest,
      uploads: testBatches.length,
      invitations: testBatches.reduce((a, b) => a + b.invite_ids.length, 0),
    },
    playbook: analyse(pb),
    api_cost: usageCost(st.usage),
    generated_at: new Date().toISOString(),
    signals: analyseSignals(live, st.history?.conversations ?? []),
    settings: { master_budget: masterBudget(st) },
    budget: budgetStatus(st),
    history: historyOverview(st.history),
    market: Object.values(st.market ?? {}),
  };
}

const MAX_HISTORY_CONVERSATIONS = 3000;
const MAX_HISTORY_EVENTS = 3000;

/**
 * Import past conversations into the feedback repo.
 * files: [{ name, buffer }]. Each file is parsed on its own, so one bad file never blocks the rest.
 * Kept: full text → feedback log "history.jsonl" (database only); text-free summaries → shared
 * state, used by the reply-signal analysis and the wording loop. Re-importing the same
 * conversation is ignored (matched by a hash of its messages).
 */
export async function importHistory(files) {
  const st = await loadState();
  st.history ??= { conversations: [], files: [] };
  const pb = (st.playbook = normalisePlaybook(st.playbook));
  pb.history_events ??= [];
  pb.history_examples ??= [];
  const seen = new Set(st.history.conversations.map((c) => c.hash));
  const brandHints = [process.env.GMAIL_USER, 'glowleaf'].filter(Boolean).map((x) => x.toLowerCase());
  const results = [];

  for (const f of files) {
    const res = { name: f.name, format: null, conversations: 0, added: 0, duplicates: 0, messages: 0, counters: 0, outcomes: {}, inferred_outcomes: 0, error: null };
    try {
      const parsed = await parseHistoryFile(f.name, f.buffer, { brandHints });
      res.format = parsed.format;
      res.conversations = parsed.conversations.length;
      for (const c of parsed.conversations) {
        const sum = summariseConversation(c, f.name);
        res.messages += c.messages.length;
        if (seen.has(sum.hash)) { res.duplicates++; continue; }
        seen.add(sum.hash);
        st.history.conversations.push({ ...sum, imported_at: now() });
        res.added++;
        res.outcomes[sum.status ?? 'UNKNOWN'] = (res.outcomes[sum.status ?? 'UNKNOWN'] ?? 0) + 1;
        if (sum.outcome_inferred) res.inferred_outcomes++;
        for (const ev of sum.counter_events) {
          const { phrase, ...event } = ev;
          pb.history_events.push({ ...event, source_file: f.name });
          if (phrase) pb.history_examples.push(phrase);
          res.counters++;
        }
        // Feedback repo: the full conversation, for review and future tuning.
        await appendLog('history.jsonl', { event: 'history_conversation', file: f.name, format: parsed.format, id: c.id, hash: sum.hash, outcome: sum.status, outcome_inferred: sum.outcome_inferred, final_fee: c.final_fee ?? null, niche: c.niche ?? null, messages: c.messages });
      }
    } catch (e) {
      res.error = e.message;
    }
    results.push(res);
    st.history.files.push({ ...res, at: now() });
  }

  if (st.history.conversations.length > MAX_HISTORY_CONVERSATIONS) st.history.conversations.splice(0, st.history.conversations.length - MAX_HISTORY_CONVERSATIONS);
  if (pb.history_events.length > MAX_HISTORY_EVENTS) pb.history_events.splice(0, pb.history_events.length - MAX_HISTORY_EVENTS);
  pb.history_examples = [...new Set(pb.history_examples)].slice(-40);
  st.history.files = st.history.files.slice(-50);
  // New evidence: let the next tick run a learning step.
  pb.resolved_since_improve += results.reduce((a, r) => a + r.counters, 0);
  flushUsage(st);
  await saveState(st);
  await appendLog('feedback.jsonl', { event: 'history_imported', files: results.map(({ name, format, added, duplicates, counters, error }) => ({ name, format, added, duplicates, counters, error })) });

  return {
    ok: results.some((r) => !r.error),
    files: results,
    added: results.reduce((a, r) => a + r.added, 0),
    total_conversations: st.history.conversations.length,
  };
}

function historyOverview(h) {
  const convs = h?.conversations ?? [];
  const outcomes = {};
  for (const c of convs) outcomes[c.status ?? 'UNKNOWN'] = (outcomes[c.status ?? 'UNKNOWN'] ?? 0) + 1;
  return {
    conversations: convs.length,
    messages: convs.reduce((a, c) => a + (c.messages || 0), 0),
    counters: convs.reduce((a, c) => a + (c.counter_events?.length || 0), 0),
    outcomes,
    files: (h?.files ?? []).slice(-8).reverse().map(({ name, format, added, duplicates, error, at }) => ({ name, format, added, duplicates, error, at })),
  };
}
