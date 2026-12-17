import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDotEnv } from './env.js';
loadDotEnv();
// Semua angka ada di config.json (akar proyek). Env hanya key/token
// yang diisi user di VPS, tidak pernah masuk repo/chat/log.
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
export function loadConfig(path = join(ROOT, 'config.json')) {
  const cfg = JSON.parse(readFileSync(path, 'utf8'));
  validateConfig(cfg);
  if (process.env.MINIAPP_PORT?.trim()) {
    const port = Number(process.env.MINIAPP_PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('MINIAPP_PORT tidak valid');
    cfg.ops.miniappPort = port;
  }
  return cfg;
}
export function validateConfig(cfg) {
  const need = [
    ['discovery', 'pollSec'], ['discovery', 'newPoolPageSize'], ['discovery', 'volumePages'],
    ['discovery', 'volumePageSize'], ['discovery', 'maxPoolAgeHours'], ['discovery', 'minPoolTvlUsd'],
    ['discovery', 'minPoolVolume30mUsd'], ['discovery', 'minMarketCapUsd'], ['discovery', 'maxMarketCapUsd'],
    ['discovery', 'minHolders'], ['discovery', 'gmgnFinalistsPerCycle'], ['discovery', 'gmgnPacingMs'],
    ['gates', 'minTokenVolume5mUsd'], ['gates', 'minHolders'], ['gates', 'maxTop10Pct'],
    ['gates', 'maxLargestWalletPct'], ['gates', 'maxDevPct'], ['gates', 'maxBundlerPct'],
    ['gates', 'maxSniperPct'], ['gates', 'maxInsiderPct'], ['gates', 'maxTokenAgeHours'],
    ['gates', 'maxDrawdownFromPeakPct'], ['gates', 'minViewer'],
    ['holderWatch', 'recheckAfterMin'], ['holderWatch', 'watchHours'], ['holderWatch', 'topAccounts'],
    ['holderWatch', 'distributionShareDropPp'], ['holderWatch', 'distributionBalanceDropPct'],
    ['holderWatch', 'addingShareGainPp'], ['holderWatch', 'addingBalanceGainPct'],
    ['alert', 'cooldownHoursPerMint'], ['alert', 'maxStoredAlerts'], ['alert', 'maxStoredCandidates'],
    ['ops', 'miniappPort'], ['ops', 'httpTimeoutMs'], ['ops', 'heartbeatSec'],
  ];
  for (const [sec, key] of need) {
    if (!cfg?.[sec] || !Number.isFinite(Number(cfg[sec][key]))) throw new Error(`config.json: ${sec}.${key} wajib angka`);
  }
  for (const [sec, key] of need) {
    if (Number(cfg[sec][key]) < 0) throw new Error(`config.json: ${sec}.${key} tidak boleh negatif`);
  }
  if (cfg.discovery.minMarketCapUsd >= cfg.discovery.maxMarketCapUsd) throw new Error('config.json: MC min wajib < MC maks');
  if (cfg.discovery.pollSec < 60) throw new Error('config.json: pollSec wajib >=60 (kuota GMGN berbagi key dengan bot lain)');
  if (cfg.discovery.gmgnPacingMs < 700) throw new Error('config.json: gmgnPacingMs wajib >=700 (bucket Free GMGN 5 unit/detik)');
  if (cfg.discovery.gmgnFinalistsPerCycle > 20) throw new Error('config.json: gmgnFinalistsPerCycle wajib <=20 (kuota GMGN berbagi)');
  if (cfg.ops.miniappPort < 1 || cfg.ops.miniappPort > 65535) throw new Error('config.json: miniappPort tidak valid');
  if (!Array.isArray(cfg.ops.rpcUrls) || !cfg.ops.rpcUrls.length) throw new Error('config.json: ops.rpcUrls wajib array tidak kosong');
  return cfg;
}
export const CONFIG = loadConfig();
export const ROOT_DIR = ROOT;
