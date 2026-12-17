# Alert DLMM (Mini App saja)

Alert new token di pool Meteora DLMM, tampil di Mini App pola kita
(port **8796**). **Alert saja: bukan trading, bukan live, tanpa
wallet/swap/LP otomatis, tanpa Telegram.** Semua angka di
`config.json`.

## Aturan

Dari post SickNatureLimit (13 Des 2026) — "Petarung New Pair LP"
Meteora DLMM: trending masih hidup, holder sehat, distribusi bersih,
chart masih Wave 1, viewer GMGN ratusan, dev sold ideal 0%,
bundled/insider/sniped ideal 0% left atau sangat kecil. Post hampir
tidak memberi angka, jadi semua ambang dilabeli **[Kita]** di
`config.json`.

Tambahan user (17 Des 2026): wallet besar masih nambah atau sudah
mulai ngurangin sejak Wave 1 — snapshot akun token terbesar saat
kandidat pertama lolos, dicek ulang 30 menit kemudian; alert
konfirmasi (nambah/stabil) atau peringatan distribusi (ngurangin).

Yang **tidak terukur** dari API dan wajib cek manual (dilabeli di
setiap alert, tidak dianggap 0): viewer GMGN (chart GMGN), cluster
BubbleMap (Rick `/bm`), High Volume % dan T20 (Rick `/hs`), insider %
(bila field GMGN tidak ada).

## Cara jalan

Discovery tiap 5 menit [Kita]: Meteora DLMM Data API publik tanpa key
(`dlmm.datapi.meteora.ag/pools`, batas 30 request/detik; kita 3
request/siklus) — union pool terbaru + pool volume 30m tertinggi,
dedupe per mint. Prefilter pool umur ≤24 jam, TVL ≥$50, volume pool
30m ≥$250, MC $30K–$5jt, holders ≥300 [Kita]. Finalis maks 8/siklus
dievaluasi GMGN token/info + candle 1m (proxy Wave 1) + snapshot
akun token terbesar on-chain (reserve pool dikeluarkan). Key GMGN
berbagi dengan bot pullback: pacing 1 detik + cap finalis menjaga
kuota; 429 mengikuti reset resmi GMGN.

Alert tiga tahap di Mini App + log: **awal** (lolos semua gerbang
terukur), **konfirmasi holder** sesudah 30 menit, **peringatan
distribusi** bila wallet besar mengurangi. Cooldown 6 jam per mint
[Kita]. Denominator dan alasan tolak tampil di Mini App dan
keterangan siap salin.

## Deploy VPS

Butuh repo GitHub kosong baru (mis. `dlmm-alert`) untuk push, atau
salin folder ini ke VPS. Di VPS:

```
cd ~/dlmm-alert && npm test
```
```
cp .env.example .env
```

Isi `.env` sendiri di VPS: `GMGN_API_KEY` (salin antar-folder dari
bot pullback, jangan lewat chat). Tanpa key, discovery Meteora tetap
jalan tapi kandidat tidak dievaluasi dan statusnya jujur di Mini App.

```
pm2 start src/index.js --name dlmm-alert
```
```
pm2 logs dlmm-alert --lines 30 --nostream | grep -a dlmm-alert
```
```
pm2 save
```

Mini App: IP VPS port **8796**, reset ketik `RESET`.

## Batas jujur

- Belum ada bukti expectancy: ini alat alert/screening, bukan play
  terbukti. Contoh video post (CONCENTRIC +$39,64) bukan ambang dan
  tidak terverifikasi on-chain.
- Pool DLMM baru hampir selalu TVL/volume kecil (terlihat live
  17 Des 2026: pool terbaru TVL $0–19, volume 30m di bawah $300;
  prefilter lolos hanya 3 dari 182 mint unik). Di market kering
  alert bisa jarang.
- Wave 1 adalah proxy [Kita] (umur token + drawdown dari puncak
  candle 1m), bukan definisi Wave 1 penulis.
- GMGN asli baru terbukti dari log VPS (key hanya ada di VPS).
