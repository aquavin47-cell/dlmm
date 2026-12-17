import { createServer } from 'node:http';
// Mini App read-only + reset ketik RESET. Badge ALERT SAJA, bukan
// trading/live, tanpa tombol settings. Keterangan siap salin fallback
// HTTP (textarea + execCommand, refresh dijeda saat salin manual).
export const fmt = (n, d = 2) => n == null || !Number.isFinite(Number(n)) ? 'tidak terukur' : Number(n).toLocaleString('id-ID', { maximumFractionDigits: d });
export const usd = (n) => n == null ? 'tidak terukur' : `$${fmt(n, 0)}`;
export const pct = (n) => n == null ? 'tidak terukur' : `${fmt(n, 2)}%`;

export function alertText(a, cfg) {
  const p = a.pool, i = a.info || {}, w = a.wave || {}, d = a.holderDelta;
  const stage = a.stage === 'awal' ? 'ALERT DLMM BARU'
    : a.stage === 'konfirmasi' ? 'KONFIRMASI HOLDER DLMM' : 'PERINGATAN DISTRIBUSI DLMM';
  const lines = [
    `${stage}: ${p.symbol}-${p.quoteSymbol || 'SOL'} (Meteora DLMM)`,
    `Token: ${p.mint}`,
    `Pool: ${p.pool}`,
    `MC ${usd(i.marketCapUsd ?? p.marketCapUsd)} · holders ${fmt(i.holders ?? p.holders, 0)} · umur token ${i.tokenAgeHours == null ? 'tidak terukur' : fmt(i.tokenAgeHours, 1) + ' jam'} · umur pool ${p.poolAgeHours == null ? 'tidak terukur' : fmt(p.poolAgeHours, 1) + ' jam'}${p.launchpad ? ` · launchpad ${p.launchpad}` : ''}`,
    `Trending: volume token 5m ${usd(i.volume5mUsd)} · volume pool 30m ${usd(p.volume30mUsd)} · fee pool 30m ${usd(p.fees30mUsd)} · TVL pool ${usd(p.tvlUsd)} · bin step ${fmt(p.binStep, 0)} · base fee ${pct(p.baseFeePct)}`,
    `Holder: top10 ${pct(i.top10Pct)} · wallet terbesar ${pct(a.snapshot?.largestPct)} · dev ${pct(i.devPct)} · bundler ${pct(i.bundlerPct)} · sniper ${pct(i.sniperPct)} · insider ${pct(i.insiderPct)}`,
    `Wave 1 (proxy [Kita]): drawdown dari puncak ${pct(w.drawdownFromPeakPct)} · candle 1m ${fmt(w.candles, 0)}`,
  ];
  if (d?.measured) {
    lines.push(`Wallet besar sejak snapshot awal (${d.minutesBetween} menit): ${d.verdict.replaceAll('_', ' ')} · saldo akun terlacak ${d.balanceChangePct == null ? 'tidak terukur' : (d.balanceChangePct >= 0 ? '+' : '') + fmt(d.balanceChangePct, 1) + '%'} · share top ${d.shareChangePp == null ? 'tidak terukur' : (d.shareChangePp >= 0 ? '+' : '') + fmt(d.shareChangePp, 2) + 'pp'} · akun mengurangi ${d.reducedAccounts}/${d.trackedAccounts}, menambah ${d.addedAccounts}/${d.trackedAccounts}`);
  } else if (a.stage === 'awal') {
    lines.push(`Wallet besar: snapshot awal diambil, dicek ulang ${cfg.holderWatch.recheckAfterMin} menit lagi (nambah/stabil/ngurangin).`);
  }
  lines.push(
    `Belum terukur, cek manual: ${(a.unmeasured || []).join(', ') || '-'} (viewer ratusan di chart GMGN, cluster BubbleMap Rick /bm, High Volume % + T20 Rick /hs)`,
    `Alert saja, bukan sinyal LP/trading. Aturan post SickNatureLimit + ambang [Kita] di config; belum ada bukti expectancy.`,
  );
  return lines.join('\n');
}

export function summaryText(state, cfg, ts = Date.now()) {
  const c = state.counters, f = state.feed;
  const when = new Date(ts).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const rejects = Object.entries(c.rejects || {}).sort((x, y) => y[1] - x[1]).slice(0, 10)
    .map(([k, v]) => `${k}=${v}`).join(', ');
  const lines = [
    `Alert DLMM — ${when} WIB`,
    `Denominator: siklus ${c.cycles} · pool terlihat ${c.poolsSeen} · unik ${c.poolsUnique} · lolos prefilter ${c.prefilterPassed} · dievaluasi GMGN ${c.evaluated} · alert awal ${c.alertsAwal} · konfirmasi ${c.alertsKonfirmasi} · peringatan distribusi ${c.alertsDistribusi}`,
    `Status: ${f.status || '-'}`,
    `Tolak terbanyak: ${rejects || '-'}`,
    `Feed: Meteora ${f.meteoraRequests} request · GMGN ${f.gmgnEnabled ? 'aktif' : 'mati (' + (f.gmgnReason || '-') + ')'} ${f.gmgnRequests} request rate-limited ${f.gmgnRateLimited}${f.lastError ? ` · error terakhir ${f.lastError}` : ''}`,
    `Dipantau holder-nya: ${Object.keys(state.watch || {}).length} mint`,
    ...(state.alerts.length ? [`Alert terakhir:\n${[...state.alerts].slice(-5).reverse().map(a => a.text).join('\n---\n')}`] : ['Belum ada alert.']),
    `Definisi: pool DLMM umur <=${cfg.discovery.maxPoolAgeHours} jam, TVL >=${usd(cfg.discovery.minPoolTvlUsd)}, volume pool 30m >=${usd(cfg.discovery.minPoolVolume30mUsd)} [Kita]; trending volume token 5m >=${usd(cfg.gates.minTokenVolume5mUsd)} [Kita]; holders >=${cfg.gates.minHolders}, top10 <=${cfg.gates.maxTop10Pct}%, wallet terbesar <=${cfg.gates.maxLargestWalletPct}% [Kita]; dev <=${cfg.gates.maxDevPct}%, bundler <=${cfg.gates.maxBundlerPct}%, sniper <=${cfg.gates.maxSniperPct}%, insider <=${cfg.gates.maxInsiderPct}% (ideal 0% [Post], batas [Kita]); Wave 1 proxy umur token <=${cfg.gates.maxTokenAgeHours} jam + drawdown puncak <=${cfg.gates.maxDrawdownFromPeakPct}% [Kita]; viewer >=${cfg.gates.minViewer} [Post] bila terukur; wallet besar dicek ulang ${cfg.holderWatch.recheckAfterMin} menit [User].`,
    `Alert saja, bukan trading/live, belum ada bukti expectancy.`,
  ];
  return lines.join('\n');
}
export function publicState(state, cfg, ts = Date.now()) {
  return {
    mode: 'ALERT', updatedAt: ts, counters: state.counters, feed: state.feed,
    alerts: [...state.alerts].slice(-50).reverse(),
    watch: Object.values(state.watch || {}),
    summary: summaryText(state, cfg, ts),
  };
}
export const MINIAPP_PAGE = `<!doctype html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Alert DLMM</title>
<style>body{font-family:system-ui;background:#0b0f17;color:#e8edf5;margin:0;padding:16px}
.badge{background:#14532d;color:#bbf7d0;padding:2px 10px;border-radius:99px;font-size:13px}
.warn{background:#713f12;color:#fde68a;padding:2px 10px;border-radius:99px;font-size:13px}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:14px 0}
.card{background:#141b29;border-radius:14px;padding:14px}.card small{color:#93a4bd}
.card b{font-size:20px;display:block;margin-top:4px}
button{background:#1d2739;color:#e8edf5;border:0;border-radius:99px;padding:8px 18px}
pre{white-space:pre-wrap;background:#141b29;padding:14px;border-radius:14px}
.row{background:#141b29;border-radius:12px;padding:10px 14px;margin:8px 0;font-size:14px;word-break:break-all;white-space:pre-wrap}
input{background:#141b29;color:#fff;border:1px solid #334155;border-radius:8px;padding:8px}</style>
</head><body>
<h2 style="display:inline">Alert DLMM</h2> <span class="badge">ALERT SAJA</span> <span class="warn">BUKAN TRADING</span>
<span id="clock" style="float:right;color:#93a4bd"></span>
<div id="dash"></div>
<div id="summaryBox"><h3>Keterangan ringkas</h3><pre id="sum">memuat…</pre>
<button id="copyBtn" onclick="copySummary(this)">Salin keterangan</button>
<span id="copyMsg" role="status" aria-live="polite" style="margin-left:8px;font-size:14px"></span>
<div id="sumManual" style="display:none;margin-top:10px">
<textarea id="sumText" readonly rows="12" style="width:100%;box-sizing:border-box;background:#141b29;color:#e8edf5;border:1px solid #334155;border-radius:12px;padding:12px;font-size:16px;line-height:1.45"></textarea>
<button onclick="selectManual()" style="margin-top:8px">Pilih semua teks</button>
<button onclick="closeManual()" style="margin-top:8px">Tutup kotak salin manual</button></div>
<h3>Reset data</h3><input id="rst" placeholder="ketik RESET"> <button onclick="resetData()">Reset data</button></div>
<script>
let paused=false,lastSummary='';
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
async function load(){
  document.getElementById('clock').textContent=new Date().toLocaleTimeString('id-ID');
  if(paused)return;
  try{
    const s=await(await fetch('/api/state')).json();
    lastSummary=s.summary||'';
    const c=s.counters||{},f=s.feed||{};
    document.getElementById('dash').innerHTML=
      '<div class="grid">'
      +'<div class="card"><small>Alert awal</small><b>'+(c.alertsAwal||0)+'</b></div>'
      +'<div class="card"><small>Dievaluasi GMGN</small><b>'+(c.evaluated||0)+'</b></div>'
      +'<div class="card"><small>Pool terlihat</small><b>'+(c.poolsSeen||0)+'</b></div>'
      +'<div class="card"><small>Dipantau holder</small><b>'+((s.watch||[]).length)+'</b></div></div>'
      +'<div class="row">'+esc(f.status||'-')+'</div>'
      +(f.lastError?'<div class="row" style="color:#f87171">'+esc(f.lastError)+'</div>':'')
      +'<h3>Alert terakhir</h3>'
      +((s.alerts||[]).map(a=>'<div class="row">'+esc(a.text)+'</div>').join('')||'<div class="row">Belum ada alert.</div>');
    document.getElementById('sum').textContent=lastSummary;
  }catch(e){document.getElementById('sum').textContent='gagal memuat: '+e.message}
}
async function copySummary(btn){
  const msg=document.getElementById('copyMsg');
  try{await navigator.clipboard.writeText(lastSummary);msg.textContent='tersalin';return}catch(e){}
  const ta=document.getElementById('sumText');ta.value=lastSummary;
  document.getElementById('sumManual').style.display='block';paused=true;
  ta.focus();ta.select();
  let ok=false;try{ok=document.execCommand('copy')}catch(e){}
  msg.textContent=ok?'tersalin':'salin manual dari kotak teks (refresh dijeda)';
}
function selectManual(){const ta=document.getElementById('sumText');ta.focus();ta.select()}
function closeManual(){document.getElementById('sumManual').style.display='none';paused=false;load()}
async function resetData(){
  if(document.getElementById('rst').value!=='RESET'){alert('ketik RESET dulu');return}
  await fetch('/api/reset',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({confirm:'RESET'})});
  document.getElementById('rst').value='';load();
}
load();setInterval(load,5000);
</script></body></html>`;
export function startMiniApp(getState, cfg, onReset) {
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(MINIAPP_PAGE); return;
    }
    if (path === '/api/state' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(publicState(getState(), cfg))); return;
    }
    if (path === '/api/reset' && req.method === 'POST') {
      let body = ''; for await (const chunk of req) body += chunk;
      let ok = false; try { ok = JSON.parse(body).confirm === 'RESET'; } catch {}
      if (!ok) { res.writeHead(400, { 'content-type': 'application/json' }); res.end('{"error":"ketik RESET"}'); return; }
      onReset();
      res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); return;
    }
    res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":"tidak ada"}');
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(cfg.ops.miniappPort, () => resolve(server));
  });
}
