// Gerbang alert dari post SickNatureLimit + tambahan user.
// [Post] trending hidup, holder sehat, distribusi bersih, Wave 1,
// viewer ratusan, dev/bundled/insider/sniped ideal 0%.
// [User] wallet besar nambah/ngurang sejak Wave 1.
// [Kita] semua ambang angka (post tidak memberi angka) di config.json.
// Field tidak terukur TIDAK dianggap 0 dan tidak menggugurkan,
// tapi wajib dilabeli di alert supaya user cek manual.
export function waveProxy(candles, tokenAgeHours, cfg) {
  const g = cfg.gates;
  if (!Array.isArray(candles) || candles.length < 3) return { measured: false, reason: 'candle_kurang' };
  const peak = Math.max(...candles.map(c => c.h));
  const last = candles[candles.length - 1].c;
  if (!(peak > 0) || !(last > 0)) return { measured: false, reason: 'harga_tidak_sah' };
  const drawdownPct = (1 - last / peak) * 100;
  const reasons = [];
  if (tokenAgeHours != null && tokenAgeHours > g.maxTokenAgeHours) reasons.push('umur_token_lewat_wave1');
  if (drawdownPct > g.maxDrawdownFromPeakPct) reasons.push('drawdown_dari_puncak');
  return {
    measured: true, pass: reasons.length === 0, reasons,
    drawdownFromPeakPct: drawdownPct, candles: candles.length,
    peakMultipleFromFirst: candles[0].c > 0 ? peak / candles[0].c : null,
  };
}

export function evaluateCandidate(pool, info, wave, snapshot, cfg) {
  const g = cfg.gates;
  const reasons = [], unmeasured = [];
  // Trending hidup [Post], ambang [Kita]
  if (info?.volume5mUsd == null) unmeasured.push('volume5m_token');
  else if (info.volume5mUsd < g.minTokenVolume5mUsd) reasons.push('trending_lemah');
  // Holder sehat [Post]
  const holders = info?.holders ?? pool.holders;
  if (holders == null) unmeasured.push('holders');
  else if (holders < g.minHolders) reasons.push('holders_kecil');
  if (info?.top10Pct == null) unmeasured.push('top10');
  else if (info.top10Pct > g.maxTop10Pct) reasons.push('top10_besar');
  unmeasured.push('high_volume_pct', 'top20'); // tidak ada di API, cek Rick /hs
  // Distribusi bersih [Post]: cluster BubbleMap tidak ada di API
  unmeasured.push('cluster_bubblemap'); // cek Rick /bm
  if (snapshot?.largestPct == null) unmeasured.push('wallet_terbesar');
  else if (snapshot.largestPct > g.maxLargestWalletPct) reasons.push('wallet_terbesar_besar');
  // Dev/bundled/insider/sniped ideal 0% [Post], batas sangat kecil [Kita]
  const checks = [
    ['dev', info?.devPct, g.maxDevPct], ['bundler', info?.bundlerPct, g.maxBundlerPct],
    ['sniper', info?.sniperPct, g.maxSniperPct], ['insider', info?.insiderPct, g.maxInsiderPct],
  ];
  for (const [name, value, max] of checks) {
    if (value == null) unmeasured.push(name);
    else if (value > max) reasons.push(`${name}_besar`);
  }
  // Wave 1 [Post], proxy [Kita]
  if (!wave?.measured) unmeasured.push('wave1');
  else if (!wave.pass) reasons.push(...wave.reasons);
  // Viewer ratusan [Post]; tidak terukur di API = cek manual chart GMGN
  if (info?.viewer == null) unmeasured.push('viewer_gmgn');
  else if (info.viewer < g.minViewer) reasons.push('viewer_sepi');
  return { pass: reasons.length === 0, reasons, unmeasured };
}

// [User] wallet besar sejak Wave 1: bandingkan snapshot akun token
// terbesar awal vs sekarang. Akun yang sama dilacak per alamat;
// akun baru masuk top tidak menutupi akun lama yang mengurangi.
export function holderDelta(before, after, cfg) {
  const w = cfg.holderWatch;
  if (!before?.accounts?.length || !after?.accounts?.length) return { measured: false };
  const afterByAddr = new Map(after.accounts.map(a => [a.address, BigInt(a.amountRaw)]));
  let beforeSum = 0n, afterSumSame = 0n, reduced = 0, added = 0;
  for (const a of before.accounts) {
    const b = BigInt(a.amountRaw);
    const nowAmt = afterByAddr.get(a.address) ?? 0n;
    beforeSum += b; afterSumSame += nowAmt;
    if (nowAmt < b) reduced += 1; else if (nowAmt > b) added += 1;
  }
  const balanceChangePct = beforeSum > 0n
    ? Number((afterSumSame - beforeSum) * 1_000_000n / beforeSum) / 10_000 : null;
  const shareChangePp = (after.sharePct != null && before.sharePct != null)
    ? after.sharePct - before.sharePct : null;
  let verdict = 'stabil';
  if ((shareChangePp != null && shareChangePp <= -w.distributionShareDropPp)
    || (balanceChangePct != null && balanceChangePct <= -w.distributionBalanceDropPct)) verdict = 'ngurangin_distribusi';
  else if ((shareChangePp != null && shareChangePp >= w.addingShareGainPp)
    || (balanceChangePct != null && balanceChangePct >= w.addingBalanceGainPct)) verdict = 'nambah';
  return {
    measured: true, verdict, balanceChangePct, shareChangePp,
    reducedAccounts: reduced, addedAccounts: added, trackedAccounts: before.accounts.length,
    minutesBetween: Math.round((after.at - before.at) / 60_000),
  };
}
