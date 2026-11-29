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

export async function loadState() {
  if (usingPostgres()) {
    const sql = await db();
    const rows = await sql`SELECT value FROM glowleaf_kv WHERE key = ${stateKey()}`;
    return normalise(rows[0]?.value ?? null);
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
    await sql`INSERT INTO glowleaf_kv (key, value) VALUES (${stateKey()}, ${JSON.stringify(st)}::jsonb)
              ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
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
