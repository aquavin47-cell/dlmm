// Alert new token DLMM (Meteora) -> Mini App saja (tanpa Telegram).
// ALERT SAJA: tidak ada wallet, swap, LP otomatis, atau jalur live.
import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { CONFIG, ROOT_DIR } from './config.js';
import { fetchPools, fetchGmgnInfo, fetchKline1m, fetchHolderSnapshot, gmgnEnabled, gmgnStats } from './data.js';
import { evaluateCandidate, waveProxy, holderDelta } from './gates.js';
import { alertText, startMiniApp } from './miniapp.js';

const STATE_VERSION = 'dlmm-alert-1';
export function freshState() {
  return {
    version: STATE_VERSION,
    counters: { cycles: 0, poolsSeen: 0, poolsUnique: 0, prefilterPassed: 0, evaluated: 0,
      alertsAwal: 0, alertsKonfirmasi: 0, alertsDistribusi: 0, rejects: {} },
    feed: { status: 'mulai', meteoraRequests: 0, gmgnEnabled: false, gmgnReason: null, gmgnRequests: 0,
      gmgnRateLimited: 0, lastError: null, lastCycleAt: null },
    alerts: [], watch: {}, alertedAt: {},
  };
}
export function loadState(cfg = CONFIG) {
  const path = join(ROOT_DIR, cfg.ops.stateFile);
  try {
    if (!existsSync(path)) return freshState();
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    if (!raw || raw.version !== STATE_VERSION) return freshState();
    const s = freshState();
    return { ...s, ...raw, counters: { ...s.counters, ...(raw.counters || {}) },
      feed: { ...s.feed, ...(raw.feed || {}) },
      alerts: Array.isArray(raw.alerts) ? raw.alerts : [],
      watch: raw.watch && typeof raw.watch === 'object' ? raw.watch : {},
      alertedAt: raw.alertedAt && typeof raw.alertedAt === 'object' ? raw.alertedAt : {} };
  } catch { return freshState(); }
}
let saveSeq = 0;
export function saveState(state, cfg = CONFIG) {
  const path = join(ROOT_DIR, cfg.ops.stateFile);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${++saveSeq}.tmp`;
  writeFileSync(tmp, JSON.stringify(state));
  renameSync(tmp, path);
}
const log = (m) => console.log(`[dlmm-alert] ${new Date().toISOString()} ${m}`);

export async function emitAlert(state, cfg, alert, deps = {}) {
  alert.text = alertText(alert, cfg);
  alert.at = deps.now || Date.now();
  state.alerts.push(alert);
  if (state.alerts.length > cfg.alert.maxStoredAlerts) state.alerts.splice(0, state.alerts.length - cfg.alert.maxStoredAlerts);
  if (deps.onAlert) await deps.onAlert(alert);
  log(`ALERT ${alert.stage} ${alert.pool.symbol} ${alert.pool.mint} tampil di Mini App`);
  return alert;
}

export async function runCycle(state, cfg, deps = {}) {
  const now = deps.now || Date.now();
  const fetchPoolsFn = deps.fetchPools || fetchPools;
  const fetchInfoFn = deps.fetchGmgnInfo || fetchGmgnInfo;
  const fetchKlineFn = deps.fetchKline1m || fetchKline1m;
  const fetchSnapshotFn = deps.fetchHolderSnapshot || fetchHolderSnapshot;
  state.counters.cycles += 1;
  state.feed.lastCycleAt = now;
  const gmgnOn = deps.gmgnEnabled ?? gmgnEnabled(deps.env || process.env);
  state.feed.gmgnEnabled = gmgnOn;
  state.feed.gmgnReason = gmgnOn ? 'aktif' : 'tanpa_api_key';

  // 1) Pantauan holder yang jatuh tempo dicek ulang [User].
  for (const [mint, w] of Object.entries(state.watch)) {
    if (now - w.snapshot.at > cfg.holderWatch.watchHours * 3_600_000) { delete state.watch[mint]; continue; }
    if (w.confirmedAt || now - w.snapshot.at < cfg.holderWatch.recheckAfterMin * 60_000) continue;
    try {
      const after = await fetchSnapshotFn(mint, w.excludeAddresses, cfg, { now, fetchImpl: deps.fetchImpl });
      const delta = holderDelta(w.snapshot, after, cfg);
      w.confirmedAt = now; w.lastDelta = delta; w.lastSnapshot = after;
      const stage = delta.verdict === 'ngurangin_distribusi' ? 'distribusi' : 'konfirmasi';
      if (stage === 'distribusi') state.counters.alertsDistribusi += 1; else state.counters.alertsKonfirmasi += 1;
      await emitAlert(state, cfg, { stage, pool: w.pool, info: w.info, wave: w.wave,
        snapshot: after, holderDelta: delta, unmeasured: w.unmeasured }, deps);
    } catch (e) {
      state.feed.lastError = `snapshot holder ${w.pool.symbol}: ${e.message}`;
    }
  }

  // 2) Discovery pool DLMM.
  let discovery;
  try {
    discovery = await fetchPoolsFn(cfg, now, { fetchImpl: deps.fetchImpl });
  } catch (e) {
    state.feed.lastError = e.message;
    state.feed.status = `discovery Meteora gagal: ${e.message}`;
    return state;
  }
  state.feed.meteoraRequests += discovery.requests;
  state.counters.poolsSeen += discovery.seen;
  state.counters.poolsUnique += discovery.unique;
  state.counters.prefilterPassed += discovery.candidates.length;
  for (const [k, v] of Object.entries(discovery.rejects)) {
    state.counters.rejects[k] = (state.counters.rejects[k] || 0) + v;
  }
  if (discovery.errors?.length) state.feed.lastError = discovery.errors.join('; ');

  if (!gmgnOn) {
    state.feed.status = `menunggu GMGN_API_KEY di .env VPS; prefilter lolos ${discovery.candidates.length} kandidat belum dievaluasi`;
    return state;
  }
  // 3) Evaluasi finalis (cap kuota GMGN berbagi key).
  const cooldownMs = cfg.alert.cooldownHoursPerMint * 3_600_000;
  const finalists = discovery.candidates
    .filter(c => !state.watch[c.mint] && !(state.alertedAt[c.mint] && now - state.alertedAt[c.mint] < cooldownMs))
    .slice(0, cfg.discovery.gmgnFinalistsPerCycle);
  let evaluatedNow = 0, alertsNow = 0;
  for (const pool of finalists) {
    pool.poolAgeHours = pool.poolCreatedAt ? (now - pool.poolCreatedAt) / 3_600_000 : null;
    try {
      const info = await fetchInfoFn(pool.mint, { cfg, now, fetchImpl: deps.fetchImpl, env: deps.env });
      const fromMs = info?.createdAtMs || (now - cfg.gates.maxTokenAgeHours * 3_600_000);
      const candles = await fetchKlineFn(pool.mint, Math.max(fromMs, now - cfg.gates.maxTokenAgeHours * 3_600_000), { cfg, now, fetchImpl: deps.fetchImpl, env: deps.env });
      const wave = waveProxy(candles, info?.tokenAgeHours, cfg);
      const excludeAddresses = [pool.reserveX, pool.reserveY];
      const snapshot = await fetchSnapshotFn(pool.mint, excludeAddresses, cfg, { now, fetchImpl: deps.fetchImpl }).catch(() => null);
      state.counters.evaluated += 1; evaluatedNow += 1;
      const verdict = evaluateCandidate(pool, info, wave, snapshot, cfg);
      if (!verdict.pass) {
        for (const r of verdict.reasons) state.counters.rejects[r] = (state.counters.rejects[r] || 0) + 1;
        continue;
      }
      state.alertedAt[pool.mint] = now;
      state.counters.alertsAwal += 1; alertsNow += 1;
      if (snapshot) {
        state.watch[pool.mint] = { mint: pool.mint, pool, info, wave, snapshot,
          excludeAddresses, unmeasured: verdict.unmeasured, confirmedAt: null };
      }
      await emitAlert(state, cfg, { stage: 'awal', pool, info, wave, snapshot,
        holderDelta: null, unmeasured: verdict.unmeasured }, deps);
    } catch (e) {
      state.feed.lastError = `evaluasi ${pool.symbol}: ${e.message}`;
      state.counters.rejects.evaluasi_gagal = (state.counters.rejects.evaluasi_gagal || 0) + 1;
    }
  }
  state.feed.gmgnRequests = gmgnStats.requests;
  state.feed.gmgnRateLimited = gmgnStats.rateLimited;
  if (gmgnStats.lastError) state.feed.lastError = gmgnStats.lastError;
  state.feed.status = `siklus selesai: pool terlihat ${discovery.seen}, unik ${discovery.unique}, prefilter lolos ${discovery.candidates.length}, dievaluasi ${evaluatedNow}, alert baru ${alertsNow}, dipantau ${Object.keys(state.watch).length}`;
  log(state.feed.status);
  return state;
}

async function demo() {
  const cfg = CONFIG;
  const now = Date.now();
  const state = freshState();
  const pool = { pool: 'PoolDemo1111111111111111111111111111111111', poolName: 'DEMO-SOL', mint: 'DemoMint111111111111111111111111111111111', symbol: 'DEMO', quoteSymbol: 'SOL',
    reserveX: 'ReserveX', reserveY: 'ReserveY', poolCreatedAt: now - 3600_000, launchpad: 'pump.fun',
    tvlUsd: 42000, volume30mUsd: 180000, volume1hUsd: 300000, fees30mUsd: 900, binStep: 100, baseFeePct: 1, holders: 2400, marketCapUsd: 850000 };
  const sent = [];
  const deps = {
    now, gmgnEnabled: true, env: {},
    fetchPools: async () => ({ candidates: [pool], seen: 300, unique: 210, requests: 3, rejects: { pool_tua: 180 }, errors: [] }),
    fetchGmgnInfo: async () => ({ symbol: 'DEMO', marketCapUsd: 850000, volume5mUsd: 42000, tokenAgeHours: 2.5, createdAtMs: now - 2.5 * 3600_000,
      devPct: 0, bundlerPct: 1.2, sniperPct: 0.4, insiderPct: null, top10Pct: 16.5, holders: 2400, viewer: null }),
    fetchKline1m: async () => Array.from({ length: 60 }, (_, i) => ({ t: now - (60 - i) * 60_000, c: 1 + i * 0.02, h: 1 + i * 0.02, v: 1000 })),
    fetchHolderSnapshot: async () => ({ at: now, accounts: [{ address: 'A1', amountRaw: '500' }, { address: 'A2', amountRaw: '300' }],
      sumRaw: '800', sharePct: 8, largestPct: 5, supplyRaw: '10000' }),
    onAlert: async (alert) => { sent.push(alert.text); },
  };
  await runCycle(state, cfg, deps);
  if (state.counters.alertsAwal !== 1 || sent.length !== 1) throw new Error('demo: alert awal tidak terkirim');
  // 31 menit kemudian wallet besar mengurangi -> peringatan distribusi.
  const later = now + 31 * 60_000;
  await runCycle(state, cfg, { ...deps, now: later,
    fetchPools: async () => ({ candidates: [], seen: 300, unique: 200, requests: 3, rejects: {}, errors: [] }),
    fetchHolderSnapshot: async () => ({ at: later, accounts: [{ address: 'A1', amountRaw: '300' }, { address: 'A2', amountRaw: '300' }],
      sumRaw: '600', sharePct: 6, largestPct: 3, supplyRaw: '10000' }) });
  if (state.counters.alertsDistribusi !== 1 || sent.length !== 2) throw new Error('demo: peringatan distribusi tidak terkirim');
  console.log('[dlmm-alert] DEMO PASS');
  console.log(sent[0]);
  console.log('---');
  console.log(sent[1]);
}

async function smoke() {
  const cfg = CONFIG;
  const state = freshState();
  await runCycle(state, cfg, { gmgnEnabled: false, env: {} });
  console.log(`[dlmm-alert] SMOKE ${state.feed.status}`);
  console.log(`[dlmm-alert] tolak: ${JSON.stringify(state.counters.rejects)}`);
}

async function main() {
  const cfg = CONFIG;
  if (process.argv.includes('--demo')) return demo();
  if (process.argv.includes('--smoke')) return smoke();
  let state = loadState(cfg);
  const server = await startMiniApp(() => state, cfg, () => { state = freshState(); saveState(state, cfg); log('reset Mini App: data alert dibersihkan'); });
  log(`mulai: Mini App port ${cfg.ops.miniappPort}, poll ${cfg.discovery.pollSec}dtk, GMGN ${gmgnEnabled() ? 'aktif' : 'tanpa key (discovery saja)'}, ALERT SAJA di Mini App bukan trading`);
  const cycle = async () => {
    try { await runCycle(state, cfg); } catch (e) { state.feed.lastError = e.message; log(`siklus gagal: ${e.message}`); }
    saveState(state, cfg);
  };
  await cycle();
  setInterval(cycle, cfg.discovery.pollSec * 1000);
  setInterval(() => log(`heartbeat: ${state.feed.status}`), cfg.ops.heartbeatSec * 1000);
  process.on('SIGTERM', () => { saveState(state, cfg); server.close(); process.exit(0); });
}
// Main detection sadar pm2 (argv[1] menunjuk wrapper pm2).
const isMain = Boolean(process.env.pm_id) || process.argv[1]?.endsWith('src/index.js') || process.argv[1]?.endsWith('index.js');
if (isMain) main().catch(e => { console.error(`[dlmm-alert] fatal: ${e.message}`); process.exit(1); });
