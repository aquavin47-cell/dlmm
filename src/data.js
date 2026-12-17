// Sumber data read-only: Meteora DLMM Data API (publik, tanpa key),
// GMGN token/info + token_kline (key env VPS, berbagi dengan bot
// pullback: pacing + cap finalis menjaga kuota), RPC publik untuk
// akun token terbesar. Tidak ada swap/wallet/signing/LP di sini.
import { randomUUID } from 'node:crypto';

export const numOrNull = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const firstNum = (...vals) => { for (const v of vals) { const n = numOrNull(v); if (n != null) return n; } return null; };
const pctFromRate = (v) => { const n = numOrNull(v); return n == null ? null : n * 100; };

export const QUOTE_MINTS = new Set([
  'So11111111111111111111111111111111111111112', // SOL
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
]);

// ---- Meteora DLMM ----
export function parsePool(p) {
  if (!p?.address || !p.token_x?.address || !p.token_y?.address) return null;
  const xQuote = QUOTE_MINTS.has(p.token_x.address);
  const yQuote = QUOTE_MINTS.has(p.token_y.address);
  if (xQuote === yQuote) return null; // dua-duanya quote / dua-duanya bukan: bukan new token vs SOL/USDC
  const token = xQuote ? p.token_y : p.token_x;
  const quote = xQuote ? p.token_x : p.token_y;
  return {
    pool: p.address, poolName: p.name || null,
    mint: token.address, symbol: token.symbol || token.address.slice(0, 4) + '…',
    quoteSymbol: quote.symbol || null,
    reserveX: p.reserve_x || null, reserveY: p.reserve_y || null,
    poolCreatedAt: firstNum(p.created_at),
    launchpad: p.launchpad || null,
    tvlUsd: firstNum(p.tvl),
    volume30mUsd: firstNum(p.volume?.['30m']),
    volume1hUsd: firstNum(p.volume?.['1h']),
    fees30mUsd: firstNum(p.fees?.['30m']),
    feeTvlRatio30m: firstNum(p.fee_tvl_ratio?.['30m']),
    binStep: firstNum(p.pool_config?.bin_step),
    baseFeePct: firstNum(p.pool_config?.base_fee_pct),
    holders: firstNum(token.holders),
    marketCapUsd: firstNum(token.market_cap),
    priceUsd: firstNum(token.price),
    isBlacklisted: p.is_blacklisted === true,
  };
}
export function prefilterPool(c, now, cfg) {
  const d = cfg.discovery;
  if (!c || c.isBlacklisted) return 'blacklisted';
  if (c.poolCreatedAt == null || now - c.poolCreatedAt > d.maxPoolAgeHours * 3_600_000) return 'pool_tua';
  if (c.tvlUsd == null || c.tvlUsd < d.minPoolTvlUsd) return 'tvl_kecil';
  if (c.volume30mUsd == null || c.volume30mUsd < d.minPoolVolume30mUsd) return 'volume_pool_kecil';
  if (c.marketCapUsd == null || c.marketCapUsd < d.minMarketCapUsd || c.marketCapUsd > d.maxMarketCapUsd) return 'mc_di_luar';
  if (c.holders == null || c.holders < d.minHolders) return 'holders_kecil';
  return null;
}
async function meteoraPage(params, cfg, fetchImpl) {
  const url = new URL('https://dlmm.datapi.meteora.ag/pools');
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  const res = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(cfg.ops.httpTimeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status} Meteora DLMM`);
  const body = await res.json();
  return Array.isArray(body?.data) ? body.data : [];
}
// Union pool terbaru + pool volume 30m tertinggi [Kita]: pool baru
// hampir selalu TVL/volume kecil, pool trending saja melewatkan yang
// baru lahir; dua-duanya dedupe per mint, pool volume terbesar menang.
export async function fetchPools(cfg, now = Date.now(), opts = {}) {
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const queries = [
    { page: 1, page_size: cfg.discovery.newPoolPageSize, sort_by: 'pool_created_at:desc', filter_by: 'is_blacklisted=false' },
    ...Array.from({ length: cfg.discovery.volumePages }, (_, i) => ({
      page: i + 1, page_size: cfg.discovery.volumePageSize, sort_by: 'volume_30m:desc', filter_by: 'is_blacklisted=false',
    })),
  ];
  const byMint = new Map();
  let seen = 0, requests = 0; const errors = [];
  for (const q of queries) {
    try {
      requests += 1;
      const rows = await meteoraPage(q, cfg, fetchImpl);
      seen += rows.length;
      for (const row of rows) {
        const c = parsePool(row);
        if (!c) continue;
        const prev = byMint.get(c.mint);
        if (!prev || (c.volume30mUsd || 0) > (prev.volume30mUsd || 0)) byMint.set(c.mint, c);
      }
    } catch (e) { errors.push(e.message); }
  }
  if (errors.length === queries.length) throw new Error(errors.join('; '));
  const rejects = {};
  const candidates = [];
  for (const c of byMint.values()) {
    const reason = prefilterPool(c, now, cfg);
    if (reason) rejects[reason] = (rejects[reason] || 0) + 1;
    else candidates.push(c);
  }
  candidates.sort((a, b) => (b.volume30mUsd || 0) - (a.volume30mUsd || 0));
  return { candidates, seen, unique: byMint.size, requests, rejects, errors };
}

// ---- GMGN (key berbagi: pacing serial + cooldown reset resmi) ----
let gmgnCooldownUntil = 0, lastGmgnAt = 0, gmgnQueue = Promise.resolve();
export const gmgnStats = { requests: 0, rateLimited: 0, lastError: null };
export function gmgnEnabled(env = process.env) { return Boolean(env.GMGN_API_KEY?.trim()); }
export function _resetDataForTest() { gmgnCooldownUntil = 0; lastGmgnAt = 0; gmgnQueue = Promise.resolve(); gmgnStats.requests = 0; gmgnStats.rateLimited = 0; gmgnStats.lastError = null; }
function gmgnGet(path, params, opts = {}) {
  const run = () => gmgnGetNow(path, params, opts);
  const p = gmgnQueue.then(run, run);
  gmgnQueue = p.catch(() => {});
  return p;
}
async function gmgnGetNow(path, params, { cfg, env = process.env, fetchImpl = globalThis.fetch, sleep } = {}) {
  if (!gmgnEnabled(env)) throw new Error('tanpa_gmgn_key');
  if (Date.now() < gmgnCooldownUntil) throw new Error(`gmgn_cooldown_${Math.ceil((gmgnCooldownUntil - Date.now()) / 1000)}dtk`);
  const wait = Math.max(0, lastGmgnAt + (cfg?.discovery?.gmgnPacingMs || 1000) - Date.now());
  if (wait > 0) await (sleep || (ms => new Promise(r => setTimeout(r, ms))))(wait);
  lastGmgnAt = Date.now();
  const url = new URL(`https://openapi.gmgn.ai${path}`);
  for (const [k, v] of Object.entries({ ...params, chain: 'sol', timestamp: Math.floor(Date.now() / 1000), client_id: randomUUID() })) {
    url.searchParams.set(k, String(v));
  }
  gmgnStats.requests += 1;
  const res = await fetchImpl(url, {
    headers: { 'X-APIKEY': String(env.GMGN_API_KEY).trim(), accept: 'application/json' },
    signal: AbortSignal.timeout(cfg?.ops?.httpTimeoutMs || 15000),
  });
  let body = null; try { body = await res.json(); } catch {}
  if (!res.ok || (body?.code != null && Number(body.code) !== 0)) {
    const status = res.ok ? Number(body?.code) || res.status : res.status;
    if (status === 429) {
      gmgnStats.rateLimited += 1;
      // Ikuti reset resmi GMGN, bukan backoff karangan.
      const headerReset = Number(res.headers?.get?.('x-ratelimit-reset'));
      const resetAt = Number(body?.reset_at);
      const candidates = [headerReset, resetAt].filter(v => Number.isFinite(v) && v > 0)
        .map(v => (v > 1e12 ? v : v * 1000));
      gmgnCooldownUntil = candidates.length ? Math.max(...candidates) + 250 : Date.now() + 30_000;
    } else if ([401, 403].includes(status)) {
      gmgnCooldownUntil = Date.now() + 10 * 60_000;
    }
    const e = new Error(`HTTP ${status} GMGN ${path}`); e.status = status;
    gmgnStats.lastError = e.message;
    throw e;
  }
  return body?.data ?? null;
}
export function parseGmgnInfo(info, now = Date.now()) {
  if (!info || typeof info !== 'object') return null;
  const price = info.price || {}, stat = info.stat || {};
  const createdSec = firstNum(info.creation_timestamp);
  return {
    symbol: info.symbol || null,
    marketCapUsd: firstNum(info.market_cap, price.market_cap),
    liquidityUsd: firstNum(info.liquidity),
    volume1mUsd: firstNum(price.volume_1m),
    volume5mUsd: firstNum(price.volume_5m),
    tokenAgeHours: createdSec ? (now - createdSec * 1000) / 3_600_000 : null,
    createdAtMs: createdSec ? createdSec * 1000 : null,
    devPct: pctFromRate(firstNum(stat.dev_team_hold_rate, stat.creator_hold_rate)),
    bundlerPct: pctFromRate(firstNum(stat.top_bundler_trader_percentage, stat.bundler_hold_rate)),
    sniperPct: pctFromRate(firstNum(stat.top70_sniper_hold_rate, stat.sniper_hold_rate)),
    // Insider %: nama field tidak terverifikasi di API kita; coba
    // beberapa nama, tidak ketemu = tidak terukur (dilabeli, bukan 0).
    insiderPct: pctFromRate(firstNum(stat.insider_hold_rate, stat.top_insider_hold_rate, info.insider_hold_rate)),
    top10Pct: pctFromRate(stat.top_10_holder_rate),
    holders: firstNum(info.holder_count, stat.holder_count),
    // Viewer chart GMGN [Post]: tidak dikenal di API kita; bila suatu
    // hari field-nya muncul, gerbang minViewer langsung berlaku.
    viewer: firstNum(info.viewer_count, info.watch_count, info.viewers, stat.viewer_count),
    smartDegenCount: firstNum(stat.smart_degen_count, info.smart_degen_count),
    renownedCount: firstNum(stat.renowned_count, info.renowned_count),
  };
}
export async function fetchGmgnInfo(mint, opts = {}) {
  return parseGmgnInfo(await gmgnGet('/v1/token/info', { address: mint }, opts), opts.now || Date.now());
}
// Candle 1m sejak token dibuat (maks jendela Wave 1) untuk proxy Wave 1.
export function parseKline1m(payload) {
  const rows = payload?.list || payload?.data?.list || [];
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const r of rows) {
    const t = Number(r.time), c = numOrNull(r.close), h = numOrNull(r.high);
    if (!Number.isFinite(t) || t <= 0 || c == null || c <= 0) continue;
    out.push({ t: t > 1e12 ? t : t * 1000, c, h: h != null && h > 0 ? h : c, v: numOrNull(r.volume) || 0 });
  }
  return out.sort((a, b) => a.t - b.t);
}
export async function fetchKline1m(mint, fromMs, opts = {}) {
  const now = opts.now || Date.now();
  const data = await gmgnGet('/v1/market/token_kline', {
    address: mint, resolution: '1m', from: fromMs, to: now,
  }, opts);
  return parseKline1m(data);
}

// ---- RPC publik: akun token terbesar (snapshot wallet besar) ----
async function rpcCall(method, params, { cfg, fetchImpl = globalThis.fetch } = {}) {
  let lastErr = null;
  for (const url of cfg.ops.rpcUrls) {
    try {
      const res = await fetchImpl(url, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(cfg.ops.httpTimeoutMs),
      });
      if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
      const body = await res.json();
      if (body.error) throw new Error(`RPC ${body.error.message || body.error.code}`);
      return body.result;
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('RPC gagal');
}
export function holderSnapshotFromAccounts(accounts, supplyRaw, excludeAddresses, topN, now = Date.now()) {
  if (!Array.isArray(accounts) || !supplyRaw) return null;
  const supply = BigInt(supplyRaw);
  if (supply <= 0n) return null;
  const excl = new Set((excludeAddresses || []).filter(Boolean));
  const rows = accounts
    .filter(a => a?.address && !excl.has(a.address))
    .map(a => ({ address: a.address, amountRaw: String(a.amount || '0') }))
    .sort((a, b) => (BigInt(b.amountRaw) > BigInt(a.amountRaw) ? 1 : -1))
    .slice(0, topN);
  if (!rows.length) return null;
  const sum = rows.reduce((s, r) => s + BigInt(r.amountRaw), 0n);
  const sharePct = Number(sum * 1_000_000n / supply) / 10_000;
  const largestPct = Number(BigInt(rows[0].amountRaw) * 1_000_000n / supply) / 10_000;
  return { at: now, accounts: rows, sumRaw: String(sum), sharePct, largestPct, supplyRaw: String(supply) };
}
export async function fetchHolderSnapshot(mint, excludeAddresses, cfg, opts = {}) {
  const [largest, supply] = await Promise.all([
    rpcCall('getTokenLargestAccounts', [mint, { commitment: 'confirmed' }], { cfg, ...opts }),
    rpcCall('getTokenSupply', [mint, { commitment: 'confirmed' }], { cfg, ...opts }),
  ]);
  return holderSnapshotFromAccounts(largest?.value, supply?.value?.amount, excludeAddresses, cfg.holderWatch.topAccounts, opts.now || Date.now());
}
