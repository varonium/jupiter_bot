# Jupiter Sniper Trading Bot (TypeScript / Node.js)

Bot sniper trading untuk Jupiter (jup.ag) di jaringan Solana. Mendukung mode watchlist untuk sepasang token, opsi monitoring listing baru (stub), ambil quotes via Quote API v6 dan membangun transaksi swap via Swap API v6 lalu sign & kirim dengan `@solana/web3.js`. Memiliki konfigurasi slippage, max spend, prioritization fee, throttling, logging, metrics, dan notifikasi sederhana (Telegram / webhook).

## Fitur
- Watchlist untuk pasangan token (`mint_from`, `mint_to`).
- Monitor new listings secara real-time: polling ke `tokens.jup.ag` + webhook bawaan.
- Ambil quotes via Quote API v6 (`https://quote-api.jup.ag/v6/quote`).
- Bangun transaksi via Swap API v6 (`POST https://quote-api.jup.ag/v6/swap`).
- Sign & kirim transaksi dengan `@solana/web3.js`.
- Konfigurasi: `slippage_bps`, `max_spend`, `prioritization_fee_lamports`, `wrapAndUnwrapSol`.
- Throttling/rate-limit via Bottleneck, retry dengan exponential backoff.
- Logging (pino), metrics sederhana, dan notifikasi (Telegram / webhook).

## Struktur Project
- `src/index.ts` — Entrypoint CLI, mode `watchlist` atau `monitor`.
- `src/config.ts` — Loader ENV + validasi. Mendukung private key dari env/base64/path.
- `src/jupiter.ts` — Integrasi Quote API v6 dan Swap API v6.
- `src/solana.ts` — Koneksi, sign, kirim, dan confirm transaksi Solana.
- `src/watchlist.ts` — Logika watchlist untuk polling dan eksekusi swap.
- `src/listings_monitor.ts` — Monitoring listing baru: polling feed `tokens.jup.ag`, server webhook sederhana (`POST /webhook`), dan opsi subscription on-chain untuk program DEX.
- `src/executor.ts` — Eksekutor swap reusable: ambil quote → bangun swap → tanda tangan → kirim → notifikasi.
- `src/utils/logger.ts` — Logger pino berformat.
- `src/utils/retry.ts` — Retry util dengan exponential backoff.
- `src/metrics.ts` — In-memory counters dan reporter.
- `src/notifications/telegram.ts` — Kirim pesan Telegram via HTTP API.
- `src/notifications/webhook.ts` — Kirim payload ke webhook.
- `test/quoteParser.test.ts` — Unit test parser & seleksi rute terbaik.
- `test/swapSimulation.test.ts` — Mock Swap API dan uji alur error handling.

## Instalasi & Setup
1. Clone/masuk folder project.
2. Node.js 18+ disarankan (ada `fetch` dan ES Modules). Install dependencies:
   - `npm install`
3. Salin `.env.example` ke `.env` dan isi variabelnya:
   - `RPC_URL` (contoh: mainnet-beta atau custom RPC).
   - Private key: gunakan salah satu `PRIVATE_KEY`, `PRIVATE_KEY_BASE64`, atau `PRIVATE_KEY_PATH`.
   - (Opsional) `JUP_API_KEY` jika menggunakan Jupiter Pro/Lite.
   - (Opsional) `TELEGRAM_TOKEN`, `CHAT_ID`, `WEBHOOK_URL` untuk notifikasi.
   - Konfigurasi operasi (`SLIPPAGE_BPS`, `AMOUNT`, `WATCHLIST`, dll).
   - (Opsional) `SIMULATE_ONLY=true` untuk menjalankan tanpa broadcast transaksi; bot akan menghitung estimasi PnL via reverse quote.
   - (Opsional) preferensi rute: `PREFER_DIRECT_ROUTES`, `ONLY_DIRECT_ROUTES`, dan `RESTRICT_INTERMEDIATE_TOKENS` (daftar mint dipisah koma).
   - (Opsional) `JUP_BASE_URL` untuk override endpoint Jupiter (misal untuk proxy/mirror).
   - Mode monitor: `MODE=monitor`, set `WEBHOOK_PORT` (default 8080), dan jika ingin on-chain subscription, set `ENABLE_ONCHAIN_SUBSCRIPTION=true` dengan `DEX_PROGRAMS` (pisahkan dengan `;`).

> Keamanan: Jangan pernah commit private key. Gunakan vault (contoh: `sops`, `AWS KMS`, `GCP Secret Manager`) atau environment secure di VPS/CI.

## Menjalankan Lokal
- Development: `npm run dev`
- Build: `npm run build`
- Start dari build: `npm run start`
- Test unit: `npm run test`

Contoh `.env` watchlist SOL->USDC:
```
MODE=watchlist
WATCHLIST=So11111111111111111111111111111111111111112:EPjFWdd5AufqSSqeM2qGDbzsM7Yw5fMNd6Z6fF7i6uF
AMOUNT=1000000
SLIPPAGE_BPS=50
WRAP_AND_UNWRAP_SOL=true
```

## Deploy ke VPS (Ubuntu contoh)
1. Install Node.js 18+ dan Git.
2. Copy repo ke VPS (`git clone` atau `rsync`).
3. Isi `.env` di VPS (gunakan `nano` atau upload via SFTP).
4. Install deps: `npm install`.
5. Jalankan: `npm run dev` (foreground) atau gunakan process manager (PM2/Systemd):
   - PM2: `npm i -g pm2 && pm2 start npm --name jupiter-bot -- run dev && pm2 save`.
6. Monitoring logs: `pm2 logs jupiter-bot`.

## Mode Monitoring (Feeds)
- Webhook (disarankan): jalankan bot dengan `MODE=monitor`; bot membuka HTTP server pada `WEBHOOK_PORT` dan menerima `POST /webhook` dengan payload berisi pasangan mint:
  - Format dukungan: `{ mintFrom, mintTo }` atau `{ tokenA: { mint }, tokenB: { mint } }` atau `{ mints: [mintA, mintB] }`.
  - Contoh curl:
    - `curl -X POST http://localhost:8080/webhook -H 'content-type: application/json' -d '{"mintFrom":"So111...12","mintTo":"EPjF...uF"}'`
  
  Polling feed Jupiter tokens: bot memanggil `https://tokens.jup.ag/tokens` secara berkala dan mendeteksi token baru berdasarkan `LISTINGS_TAGS` dan usia `LISTINGS_MAX_AGE_MS`. Token yang baru terdeteksi akan dijadwalkan untuk screening + auto-swap dari `LISTINGS_BASE_MINT`.
- On-chain subscription (opsional): set `ENABLE_ONCHAIN_SUBSCRIPTION=true` dan isi `DEX_PROGRAMS` dengan program IDs (Raydium, Orca, Meteora). Bot akan subscribe logs dan mencatat event (parsing mints dari logs perlu disesuaikan per DEX).

## Simulasi & PnL (Estimasi)
- Aktifkan `SIMULATE_ONLY=true` untuk tidak mengirim transaksi ke jaringan. Bot tetap mengambil quote, memilih rute, lalu menghitung estimasi PnL menggunakan reverse quote (output→input) untuk jumlah `outAmount`.
- Output log/notifikasi akan menyertakan:
  - `estPnlRaw`: selisih dalam unit raw input token (indikatif).
  - `estPnl(%)`: persentase terhadap input.
- Cocok untuk backtest konfigurasi slippage, preferensi rute, dan rate-limit tanpa risiko dana.

> Catatan: Simulasi standar tetap membutuhkan koneksi ke Quote API Jupiter. Jika koneksi/DNS ke `quote-api.jup.ag` bermasalah, gunakan `OFFLINE_SIMULATION=true` bersama `SIMULATE_ONLY=true` untuk simulasi tanpa panggilan jaringan (menggunakan estimasi berbasis slippage).

## Take-Profit / Stop-Loss (TP/SL)
- Variabel ENV:
  - `TAKE_PROFIT_PCT` — contoh `1.5` untuk 1.5% profit target.
  - `STOP_LOSS_PCT` — contoh `0.75` untuk 0.75% batas rugi.
  - `CHECK_INTERVAL_MS` — interval cek reverse quote (default `5000`).
  - `MAX_HOLD_MS` — waktu maksimum menahan posisi, setelah lewat akan exit paksa.
  - `COOL_DOWN_MS` — cooldown pasca exit (opsional, belum digunakan).
- Cara kerja:
  - Setelah swap berhasil (live), bot memonitor reverse quote (token keluaran → token awal) untuk jumlah `outAmount` dan mengevaluasi TP/SL secara periodik.
  - Jika `SIMULATE_ONLY=true`, bot tidak broadcast exit swap, namun tetap mengevaluasi kondisi dan mencatat/log notifikasi “would exit”.
  - Jika `OFFLINE_SIMULATION=true`, evaluasi TP/SL memakai estimasi berbasis slippage (deterministik, tanpa jaringan).
- Catatan implementasi:
  - Persentase TP/SL didukung desimal dan dibulatkan ke basis points secara internal untuk perbandingan aman pada `bigint`.
  - Exit swap menggunakan rute reverse terbaik dari Jupiter (online), dengan retry & rate-limit yang sama seperti swap masuk.

## Listings Monitor (Konfigurasi)
- ENV:
  - `MODE=monitor` untuk mengaktifkan fitur ini.
  - `LISTINGS_BASE_MINT` — mint dasar untuk membeli token baru (default USDC `EPjFWdd5...`).
  - `LISTINGS_TAGS` — filter tags dari feed Jupiter (mis. `new`, `verified`).
  - `LISTINGS_MAX_AGE_MS` — batas usia token yang diproses (ms, default 10 menit).
  - `AUTO_SWAP_ON_LISTING` — langsung eksekusi swap otomatis jika token lolos screening.
- Alur:
  - Saat token baru terdeteksi, bot log “Detected new token listing” dan “Scheduling screening + auto-swap”.
  - Screening dilakukan oleh executor (anti-rugpull gating: verified list Jupiter, mint authority, freeze authority).
  - Jika lolos, bot lanjut mengambil quote, membangun swap, kirim transaksi, dan memulai monitoring TP/SL.

## Anti-Rugpull Gating (Opsional)
- Variabel ENV:
  - `REQUIRE_VERIFIED_JUP` — hanya izinkan token di daftar terverifikasi Jupiter (membutuhkan internet ke `tokens.jup.ag`).
  - `REQUIRE_MINT_AUTHORITY_REVOKED` — mint authority harus null (dicabut); dicek via RPC parsed account.
  - `REQUIRE_FREEZE_AUTHORITY_NONE` — freeze authority harus null; dicek via RPC parsed account.
- Perilaku:
  - Cek dilakukan sebelum mengambil quote atau simulasi. Jika gagal, bot men-skip pasangan dan menambah metrik `tokensSkippedUnsafe`.
  - Jika daftar verified tidak bisa dimuat, cek tersebut diabaikan agar tidak memblokir seluruh operasi.
- Catatan:
  - Beberapa token besar dapat memiliki freeze authority aktif; gunakan flag ini dengan pertimbangan agar tidak memblokir token yang kamu inginkan.

## Endpoint & Dokumentasi Jupiter
- Quote API v6: `GET https://quote-api.jup.ag/v6/quote?inputMint=...&outputMint=...&amount=...&slippageBps=...`
  - Docs: https://docs.jup.ag/reference/quote-api
- Swap API v6: `POST https://quote-api.jup.ag/v6/swap`
  - Docs: https://docs.jup.ag/reference/swap-api
- SDK: https://docs.jup.ag/ (jika memakai SDK Jupiter; di sini kita pakai API v6 langsung)

## Provider Indexer (opsional)
- Helius Webhooks: dapat dikonfigurasi untuk mengirim event on-chain (program DEX) ke `WEBHOOK_URL` kamu. Integrasikan webhook provider untuk latensi rendah dan reliabilitas tinggi.

## Catatan Operasional & Error Handling
- Retry dengan exponential backoff untuk call HTTP dan pengiriman transaksi.
- Tangani: race conditions (nonce/blockhash), failed preflight, insufficient funds, slippage exceed.
- Jika swap gagal: log alasan dari respons API/cluster, dan pilih retry/skip tergantung konfigurasi.
- Rate-limit konservatif pada polling quotes agar tidak kena batas.

## Lisensi
- Internal project. Jangan commit secrets. Gunakan sesuai kebutuhan operasional.