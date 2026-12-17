import assert from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import { CONFIG, validateConfig } from '../src/config.js';
import { parsePool, prefilterPool, parseGmgnInfo, parseKline1m, holderSnapshotFromAccounts } from '../src/data.js';
import { evaluateCandidate, waveProxy, holderDelta } from '../src/gates.js';
import { alertText, summaryText } from '../src/miniapp.js';
import { freshState, runCycle } from '../src/index.js';

let n = 0;
const check = (name, fn) => { fn(); n += 1; console.log(`ok ${n} - ${name}`); };
const cfg = CONFIG;
const now = Date.now();

// Bentuk respons Meteora nyata (terverifikasi live 17 Des 2026).
const meteoraRow = {
  address: 'PoolAddr', name: 'TOYS-SOL',
  token_x: { address: 'MintToys', symbol: 'TOYS', holders: 1156, market_cap: 176494, price: 0.001 },
  token_y: { address: 'So11111111111111111111111111111111111111112', symbol: 'SOL', holders: 3820662, market_cap: 3e10 },
  reserve_x: 'ResX', reserve_y: 'ResY', created_at: now - 2 * 3600_000, launchpad: 'pump.fun',
  tvl: 2891, volume: { '30m': 582, '1h': 900 }, fees: { '30m': 12.1 }, fee_tvl_ratio: { '30m': 0.004 },
  pool_config: { bin_step: 150, base_fee_pct: 0.3 }, is_blacklisted: false,
};
check('parsePool Meteora: token non-quote, field pool', () => {
  const c = parsePool(meteoraRow);
  assert.equal(c.mint, 'MintToys'); assert.equal(c.quoteSymbol, 'SOL');
  assert.equal(c.volume30mUsd, 582); assert.equal(c.binStep, 150);
  assert.equal(prefilterPool(c, now, cfg), null);
});
check('prefilter menolak pool tua / TVL kecil / MC di luar', () => {
  const c = parsePool(meteoraRow);
  assert.equal(prefilterPool({ ...c, poolCreatedAt: now - 48 * 3600_000 }, now, cfg), 'pool_tua');
  assert.equal(prefilterPool({ ...c, tvlUsd: 5 }, now, cfg), 'tvl_kecil');
  assert.equal(prefilterPool({ ...c, marketCapUsd: 1000 }, now, cfg), 'mc_di_luar');
});
check('parseGmgnInfo: rate jadi persen, insider/viewer tidak terukur bukan 0', () => {
  const info = parseGmgnInfo({
    symbol: 'TOYS', creation_timestamp: (now - 2 * 3600_000) / 1000, holder_count: 1156,
    price: { volume_5m: 5000, volume_1m: 900 },
    stat: { dev_team_hold_rate: 0, top_bundler_trader_percentage: 0.012, top70_sniper_hold_rate: 0.004, top_10_holder_rate: 0.1647 },
  }, now);
  assert.equal(info.devPct, 0); assert.ok(Math.abs(info.bundlerPct - 1.2) < 1e-9);
  assert.ok(Math.abs(info.top10Pct - 16.47) < 1e-9); assert.equal(info.insiderPct, null); assert.equal(info.viewer, null);
});
check('parseKline1m detik dan milidetik', () => {
  const rows = parseKline1m({ list: [{ time: 1700000000, close: '1.5', high: '1.6', volume: 10 }, { time: 1700000060000, close: 1.7, high: 1.8, volume: 20 }] });
  assert.equal(rows.length, 2); assert.equal(rows[0].t, 1700000000000);
});
check('waveProxy: drawdown besar gugur, masih dekat puncak lolos', () => {
  const up = Array.from({ length: 30 }, (_, i) => ({ t: i, c: 1 + i * 0.03, h: 1 + i * 0.03, v: 1 }));
  assert.equal(waveProxy(up, 2, cfg).pass, true);
  const dumped = [...up, { t: 99, c: 0.8, h: 0.9, v: 1 }];
  assert.equal(waveProxy(dumped, 2, cfg).pass, false);
  assert.equal(waveProxy(up, 20, cfg).pass, false);
});
const goodPool = { ...parsePool(meteoraRow), poolAgeHours: 2 };
const goodInfo = { marketCapUsd: 176494, volume5mUsd: 5000, tokenAgeHours: 2, devPct: 0, bundlerPct: 1, sniperPct: 0.5, insiderPct: null, top10Pct: 16, holders: 1156, viewer: null };
const goodWave = { measured: true, pass: true, reasons: [], drawdownFromPeakPct: 5, candles: 60 };
const goodSnap = { at: now, accounts: [{ address: 'A1', amountRaw: '500' }], sharePct: 5, largestPct: 5 };
check('gerbang lolos dengan label tidak terukur (viewer/cluster/insider)', () => {
  const v = evaluateCandidate(goodPool, goodInfo, goodWave, goodSnap, cfg);
  assert.equal(v.pass, true);
  for (const u of ['viewer_gmgn', 'cluster_bubblemap', 'insider']) assert.ok(v.unmeasured.includes(u), u);
});
check('gerbang menolak dev/bundler/top10/viewer sepi', () => {
  assert.ok(evaluateCandidate(goodPool, { ...goodInfo, devPct: 5 }, goodWave, goodSnap, cfg).reasons.includes('dev_besar'));
  assert.ok(evaluateCandidate(goodPool, { ...goodInfo, bundlerPct: 20 }, goodWave, goodSnap, cfg).reasons.includes('bundler_besar'));
  assert.ok(evaluateCandidate(goodPool, { ...goodInfo, top10Pct: 60 }, goodWave, goodSnap, cfg).reasons.includes('top10_besar'));
  assert.ok(evaluateCandidate(goodPool, { ...goodInfo, viewer: 10 }, goodWave, goodSnap, cfg).reasons.includes('viewer_sepi'));
});
check('holderSnapshot: reserve pool dikeluarkan, share benar', () => {
  const snap = holderSnapshotFromAccounts(
    [{ address: 'ResX', amount: '9000' }, { address: 'A1', amount: '500' }, { address: 'A2', amount: '300' }],
    '10000', ['ResX', 'ResY'], 10, now);
  assert.equal(snap.sharePct, 8); assert.equal(snap.largestPct, 5);
});
check('holderDelta [User]: ngurangin, nambah, stabil', () => {
  const before = { at: now, sharePct: 8, accounts: [{ address: 'A1', amountRaw: '500' }, { address: 'A2', amountRaw: '300' }] };
  const dist = holderDelta(before, { at: now + 31 * 60_000, sharePct: 6, accounts: [{ address: 'A1', amountRaw: '300' }, { address: 'A2', amountRaw: '300' }] }, cfg);
  assert.equal(dist.verdict, 'ngurangin_distribusi'); assert.equal(dist.reducedAccounts, 1);
  const add = holderDelta(before, { at: now + 31 * 60_000, sharePct: 9.5, accounts: [{ address: 'A1', amountRaw: '650' }, { address: 'A2', amountRaw: '300' }] }, cfg);
  assert.equal(add.verdict, 'nambah');
  const flat = holderDelta(before, { at: now + 31 * 60_000, sharePct: 8.1, accounts: before.accounts }, cfg);
  assert.equal(flat.verdict, 'stabil');
});
check('teks alert memuat CA, label tidak terukur, bukan sinyal trading', () => {
  const text = alertText({ stage: 'awal', pool: goodPool, info: goodInfo, wave: goodWave, snapshot: goodSnap, unmeasured: ['viewer_gmgn'] }, cfg);
  assert.ok(text.includes('MintToys')); assert.ok(text.includes('cek manual'));
  assert.ok(text.includes('bukan sinyal LP/trading'));
});
check('config tidak masuk akal ditolak', () => {
  const bad = JSON.parse(JSON.stringify(cfg)); bad.discovery.pollSec = 10;
  assert.throws(() => validateConfig(bad));
  const bad2 = JSON.parse(JSON.stringify(cfg)); bad2.discovery.gmgnPacingMs = 100;
  assert.throws(() => validateConfig(bad2));
});
check('tidak ada Telegram di src (Mini App saja)', () => {
  for (const f of readdirSync(new URL('../src', import.meta.url))) {
    const src = readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
    assert.ok(!/api\.telegram\.org|TELEGRAM_/.test(src), f);
  }
});
check('tidak ada jalur live/wallet/swap di src', () => {
  for (const f of readdirSync(new URL('../src', import.meta.url))) {
    const src = readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
    assert.ok(!/sendTransaction|signTransaction|Keypair|privateKey(?!Path)|swap|addLiquidity|removeLiquidity/.test(src.replace(/tidak ada[^.]*\./gi, '')), f);
  }
});
{
  // Siklus penuh mock: alert awal lalu konfirmasi stabil.
  const state = freshState();
  const sent = [];
  const deps = {
    now, gmgnEnabled: true, env: {},
    fetchPools: async () => ({ candidates: [goodPool], seen: 300, unique: 200, requests: 3, rejects: {}, errors: [] }),
    fetchGmgnInfo: async () => goodInfo,
    fetchKline1m: async () => Array.from({ length: 30 }, (_, i) => ({ t: now - i * 60_000, c: 1 + i * 0.01, h: 1 + i * 0.01, v: 1 })),
    fetchHolderSnapshot: async () => goodSnap,
    onAlert: async (alert) => { sent.push(alert.text); },
  };
  await runCycle(state, cfg, deps);
  assert.equal(state.counters.alertsAwal, 1);
  await runCycle(state, cfg, { ...deps, now: now + 31 * 60_000,
    fetchPools: async () => ({ candidates: [], seen: 300, unique: 200, requests: 3, rejects: {}, errors: [] }) });
  assert.equal(state.counters.alertsKonfirmasi, 1);
  assert.equal(sent.length, 2);
  assert.ok(summaryText(state, cfg).includes('Denominator'));
  n += 1; console.log(`ok ${n} - siklus penuh mock: alert awal + konfirmasi holder`);
}
console.log(`${n} check PASS`);
