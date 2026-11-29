// State + append-only logs (feedback, outbox).
// Two backends, chosen automatically:
//   - Redis over REST (Upstash / Vercel KV) when KV_REST_API_URL + KV_REST_API_TOKEN
//     (or UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN) are set. Use this on Vercel.
//   - Local JSON files in DATA_DIR otherwise (dev, tests).
// Vercel's /tmp is per-instance and NOT shared, so deploying without Redis will lose state.
import fs from 'node:fs';
import path from 'node:path';

const STATE_KEY = 'glowleaf:state';
const redisUrl = () => process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const redisToken = () => process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
export const usingRedis = () => !!(redisUrl() && redisToken());

async function redis(cmd) {
  const r = await fetch(redisUrl(), {
    method: 'POST',
    headers: { authorization: `Bearer ${redisToken()}`, 'content-type': 'application/json' },
    body: JSON.stringify(cmd),
  });
  if (!r.ok) throw new Error(`Redis HTTP ${r.status}`);
  const j = await r.json();
  if (j.error) throw new Error(`Redis: ${j.error}`);
  return j.result;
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
  if (usingRedis()) {
    const raw = await redis(['GET', STATE_KEY]);
    return normalise(raw ? JSON.parse(raw) : null);
  }
  try {
    return normalise(JSON.parse(fs.readFileSync(stateFile(), 'utf8')));
  } catch {
    return normalise(null);
  }
}

export async function saveState(st) {
  if (usingRedis()) {
    await redis(['SET', STATE_KEY, JSON.stringify(st)]);
    return;
  }
  fs.mkdirSync(dataDir(), { recursive: true });
  const tmp = stateFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(st, null, 2));
  fs.renameSync(tmp, stateFile());
}

export async function appendLog(name, entry) {
  const line = JSON.stringify({ at: new Date().toISOString(), ...entry });
  if (usingRedis()) {
    await redis(['RPUSH', `glowleaf:log:${name}`, line]);
    return;
  }
  fs.mkdirSync(dataDir(), { recursive: true });
  fs.appendFileSync(path.join(dataDir(), name), line + '\n');
}

export async function readLog(name) {
  if (usingRedis()) {
    return ((await redis(['LRANGE', `glowleaf:log:${name}`, 0, -1])) || []).map((l) => JSON.parse(l));
  }
  try {
    return fs.readFileSync(path.join(dataDir(), name), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}
