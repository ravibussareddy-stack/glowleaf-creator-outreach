// State + append-only logs (feedback, outbox).
// Two backends, chosen automatically:
//   - Neon Postgres when DATABASE_URL (or POSTGRES_URL) is set. Use this on Vercel.
//     Tables are created automatically on first use.
//   - Local JSON files in DATA_DIR otherwise (dev, tests).
// Vercel's /tmp is per-instance and NOT shared, so deploying without a database would lose state.
import fs from 'node:fs';
import path from 'node:path';
import { neon } from '@neondatabase/serverless';

// Namespace keeps separate data sets (e.g. a self-test) apart in one database.
const ns = () => process.env.GLOWLEAF_NAMESPACE || 'glowleaf';
const stateKey = () => `${ns()}:state`;
const logName = (name) => `${ns()}:${name}`;
const pgUrl = () => process.env.DATABASE_URL || process.env.POSTGRES_URL;
export const usingPostgres = () => !!pgUrl();
export const hasSharedStorage = () => usingPostgres();

let client = null;
let clientUrl = null;
let schemaReady = null;

async function db() {
  if (!client || clientUrl !== pgUrl()) {
    client = neon(pgUrl());
    clientUrl = pgUrl();
    schemaReady = null;
  }
  schemaReady ??= (async () => {
    await client`CREATE TABLE IF NOT EXISTS glowleaf_kv (
      key text PRIMARY KEY,
      value jsonb NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now())`;
    await client`CREATE TABLE IF NOT EXISTS glowleaf_log (
      id bigserial PRIMARY KEY,
      name text NOT NULL,
      at timestamptz NOT NULL DEFAULT now(),
      entry jsonb NOT NULL)`;
    await client`CREATE INDEX IF NOT EXISTS glowleaf_log_name_idx ON glowleaf_log (name, id)`;
  })().catch((e) => {
    schemaReady = null;
    throw e;
  });
  await schemaReady;
  return client;
}

export function dataDir() {
  if (process.env.DATA_DIR) return process.env.DATA_DIR;
  return process.env.VERCEL ? '/tmp/glowleaf-data' : path.join(process.cwd(), 'data');
}
const stateFile = () => path.join(dataDir(), 'state.json');

function normalise(st) {
  st ??= {};
  st.invites ??= {};
  st.batches ??= {};
  return st;
}

// In Postgres each invitation and each upload batch is its own row, and saveState only
// writes rows that changed since loadState. Two uploads (or a reply and an upload) running
// at the same moment therefore don't overwrite each other's invitations.
const snapshots = new WeakMap();
const k = {
  invite: (id) => `${ns()}:invite:${id}`,
  batch: (id) => `${ns()}:batch:${id}`,
  meta: () => `${ns()}:meta`,
  extra: (name) => `${ns()}:${name}`,
};
// Shared documents stored as their own rows: the negotiation playbook and market research.
const EXTRAS = ['playbook', 'market', 'history', 'usage', 'settings'];

function toRows(st) {
  const rows = new Map();
  rows.set(k.meta(), JSON.stringify({ inbox_processed: st.inbox_processed ?? {} }));
  for (const name of EXTRAS) if (st[name] != null) rows.set(k.extra(name), JSON.stringify(st[name]));
  for (const [id, v] of Object.entries(st.invites)) rows.set(k.invite(id), JSON.stringify(v));
  for (const [id, v] of Object.entries(st.batches)) rows.set(k.batch(id), JSON.stringify(v));
  return rows;
}

export async function loadState() {
  if (usingPostgres()) {
    const sql = await db();
    const prefix = `${ns()}:`;
    const rows = await sql`SELECT key, value FROM glowleaf_kv WHERE left(key, ${prefix.length}) = ${prefix}`;
    let st = { invites: {}, batches: {} };
    let legacy = false;
    for (const { key, value } of rows) {
      const rest = key.slice(prefix.length);
      if (rest.startsWith('invite:')) st.invites[rest.slice(7)] = value;
      else if (rest.startsWith('batch:')) st.batches[rest.slice(6)] = value;
      else if (rest === 'meta') st.inbox_processed = value.inbox_processed;
      else if (EXTRAS.includes(rest)) st[rest] = value;
      else if (rest === 'state') legacy = value; // single-document format from an earlier version
    }
    if (legacy && !Object.keys(st.invites).length && !Object.keys(st.batches).length) st = { ...legacy };
    st = normalise(st);
    // A legacy row is migrated on the next save: everything counts as changed.
    snapshots.set(st, legacy ? new Map() : toRows(st));
    return st;
  }
  try {
    return normalise(JSON.parse(fs.readFileSync(stateFile(), 'utf8')));
  } catch {
    return normalise(null);
  }
}

export async function saveState(st) {
  if (usingPostgres()) {
    const sql = await db();
    const before = snapshots.get(st) ?? new Map();
    const after = toRows(st);
    const queries = [];
    for (const [key, value] of after) {
      if (before.get(key) === value) continue;
      queries.push(sql`INSERT INTO glowleaf_kv (key, value) VALUES (${key}, ${value}::jsonb)
                       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`);
    }
    for (const key of before.keys()) {
      if (!after.has(key) && !EXTRAS.some((n) => key === k.extra(n))) queries.push(sql`DELETE FROM glowleaf_kv WHERE key = ${key}`);
    }
    if (!before.size) queries.push(sql`DELETE FROM glowleaf_kv WHERE key = ${stateKey()}`); // drop legacy row
    if (queries.length) await sql.transaction(queries);
    snapshots.set(st, after);
    return;
  }
  fs.mkdirSync(dataDir(), { recursive: true });
  const tmp = stateFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(st, null, 2));
  fs.renameSync(tmp, stateFile());
}

export async function appendLog(name, entry) {
  const row = { at: new Date().toISOString(), ...entry };
  if (usingPostgres()) {
    const sql = await db();
    await sql`INSERT INTO glowleaf_log (name, entry) VALUES (${logName(name)}, ${JSON.stringify(row)}::jsonb)`;
    return;
  }
  fs.mkdirSync(dataDir(), { recursive: true });
  fs.appendFileSync(path.join(dataDir(), name), JSON.stringify(row) + '\n');
}

export async function readLog(name) {
  if (usingPostgres()) {
    const sql = await db();
    const rows = await sql`SELECT entry FROM glowleaf_log WHERE name = ${logName(name)} ORDER BY id`;
    return rows.map((r) => r.entry);
  }
  try {
    return fs.readFileSync(path.join(dataDir(), name), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}
