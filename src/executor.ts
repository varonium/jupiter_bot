import Bottleneck from 'bottleneck';
import { AppConfig } from './config';
import { getQuote, selectBestRoute, buildSwapTx, decodeSwapTransaction } from './jupiter';
import { getConnection, signAndSendVTx } from './solana';
import { PublicKey } from '@solana/web3.js';
import { logger } from './utils/logger';
import { inc, getMetrics } from './metrics';
import { sendTelegramMessage } from './notifications/telegram';
import { sendWebhook } from './notifications/webhook';
import { retry } from './utils/retry';

export function createExecutor(cfg: AppConfig) {
  const limiter = new Bottleneck({ minTime: Math.ceil(1000 / Math.max(1, cfg.rateLimitPerSecond)) });
  const connection = getConnection(cfg.rpcUrl);
  let verifiedSet: Set<string> | undefined;

  async function ensureVerifiedList() {
    if (!cfg.requireVerifiedJup) return;
    if (verifiedSet) return;
    try {
      const url = 'https://tokens.jup.ag/tokens?tags=verified';
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Failed to load verified tokens: ${res.status}`);
      const arr = await res.json();
      const s = new Set<string>();
      for (const t of arr) {
        const addr = t?.address || t?.mint || t?.symbol;
        if (typeof addr === 'string') s.add(addr);
      }
      verifiedSet = s;
      logger.info({ count: verifiedSet.size }, 'Loaded Jupiter verified token list');
    } catch (err) {
      logger.warn({ err }, 'Unable to load verified token list; gating will skip this check');
    }
  }

  async function isTokenVerified(mint: string): Promise<boolean> {
    await ensureVerifiedList();
    if (!verifiedSet) return true; // if list not available, do not block
    return verifiedSet.has(mint);
  }

  async function checkMintAuthorities(mint: string): Promise<{ mintAuthorityNull: boolean; freezeAuthorityNull: boolean }> {
    try {
      const info = await connection.getParsedAccountInfo(new PublicKey(mint));
      const parsed: any = info.value?.data as any;
      const details = parsed?.parsed?.info;
      const mintAuthority = details?.mintAuthority ?? null;
      const freezeAuthority = details?.freezeAuthority ?? null;
      return { mintAuthorityNull: mintAuthority === null, freezeAuthorityNull: freezeAuthority === null };
    } catch (err) {
      logger.warn({ err, mint }, 'Failed to fetch mint parsed info');
      // Jika tidak bisa diambil, jangan blok (agar tidak false positive)
      return { mintAuthorityNull: true, freezeAuthorityNull: true };
    }
  }

  async function ensureSafeTokens(mintFrom: string, mintTo: string): Promise<boolean> {
    try {
      if (cfg.requireVerifiedJup) {
        const okA = await isTokenVerified(mintFrom);
        const okB = await isTokenVerified(mintTo);
        if (!okA || !okB) {
          logger.warn({ mintFrom, mintTo }, 'Unsafe: not in Jupiter verified list');
          inc('tokensSkippedUnsafe');
          return false;
        }
      }
      if (cfg.requireMintAuthorityRevoked || cfg.requireFreezeAuthorityNone) {
        const a = await checkMintAuthorities(mintFrom);
        const b = await checkMintAuthorities(mintTo);
        if (cfg.requireMintAuthorityRevoked && (!a.mintAuthorityNull || !b.mintAuthorityNull)) {
          logger.warn({ mintFrom, mintTo }, 'Unsafe: mintAuthority present');
          inc('tokensSkippedUnsafe');
          return false;
        }
        if (cfg.requireFreezeAuthorityNone && (!a.freezeAuthorityNull || !b.freezeAuthorityNull)) {
          logger.warn({ mintFrom, mintTo }, 'Unsafe: freezeAuthority present');
          inc('tokensSkippedUnsafe');
          return false;
        }
      }
      return true;
    } catch (err) {
      logger.warn({ err, mintFrom, mintTo }, 'Token safety check error; allowing by default');
      return true;
    }
  }

  async function notify(text: string) {
    if (cfg.telegram) await sendTelegramMessage(cfg.telegram.token, cfg.telegram.chatId, text);
    if (cfg.webhookUrl) await sendWebhook(cfg.webhookUrl, { message: text, ts: Date.now() });
  }

  function computeEstimatedPnL(inAmountRaw: bigint, outAmountRaw: bigint, backInAmountRaw?: bigint) {
    // Jika ada reverse quote, gunakan untuk estimasi recover; jika tidak, pakai perbandingan nominal raw.
    if (backInAmountRaw !== undefined) {
      const pnlRaw = backInAmountRaw - inAmountRaw;
      const pnlPct = Number(pnlRaw) / Number(inAmountRaw || 1n);
      return { pnlRaw, pnlPct };
    }
    const pnlRaw = outAmountRaw - inAmountRaw; // hanya indikatif bila kedua raw memakai unit yang sama (umumnya tidak). Lebih baik reverse quote.
    const pnlPct = Number(pnlRaw) / Number(inAmountRaw || 1n);
    return { pnlRaw, pnlPct };
  }

  // Konversi persen ke basis points (dibulatkan)
  const tpBps: number | undefined = cfg.takeProfitPct !== undefined ? Math.round(cfg.takeProfitPct * 100) : undefined;
  const slBps: number | undefined = cfg.stopLossPct !== undefined ? Math.round(cfg.stopLossPct * 100) : undefined;

  function evaluateTpSl(inAmountRaw: bigint, backInRaw: bigint): { trigger?: 'TAKE_PROFIT' | 'STOP_LOSS'; pnlRaw: bigint } {
    const pnlRaw = backInRaw - inAmountRaw;
    // Bandingkan dengan threshold dalam bps tanpa floating point
    if (tpBps !== undefined && tpBps > 0) {
      // backIn >= in * (1 + tpBps/10000)
      const lhs = backInRaw * 10000n;
      const rhs = inAmountRaw * BigInt(10000 + tpBps);
      if (lhs >= rhs) return { trigger: 'TAKE_PROFIT', pnlRaw };
    }
    if (slBps !== undefined && slBps > 0) {
      // backIn <= in * (1 - slBps/10000)
      const lhs = backInRaw * 10000n;
      const rhs = inAmountRaw * BigInt(10000 - slBps);
      if (lhs <= rhs) return { trigger: 'STOP_LOSS', pnlRaw };
    }
    return { pnlRaw };
  }

  async function monitorPosition(mintFrom: string, mintTo: string, inAmountRaw: bigint, outAmountRaw: bigint) {
    const intervalMs = cfg.checkIntervalMs ?? 5000;
    const startedAt = Date.now();
    const maxHoldMs = cfg.maxHoldMs;
    // Jalankan loop monitoring di background; berhenti saat trigger terpenuhi atau timeout.
    (async () => {
      while (true) {
        try {
          if (maxHoldMs && Date.now() - startedAt >= maxHoldMs) {
            // Force exit by timeout menggunakan reverse quote
            const backQuote = await limiter.schedule(() => retry(() => getQuote({
              inputMint: mintTo,
              outputMint: mintFrom,
              amount: outAmountRaw,
              slippageBps: cfg.slippageBps,
              preferDirectRoutes: cfg.preferDirectRoutes,
              onlyDirectRoutes: cfg.onlyDirectRoutes,
              restrictIntermediateTokens: cfg.restrictIntermediateTokens,
              jupApiKey: cfg.jupApiKey,
              baseUrl: cfg.jupBaseUrl,
            }), { retries: 2, initialDelayMs: 500, maxDelayMs: 5000 }));
            const backBest = selectBestRoute(backQuote);
            const backInRaw = BigInt(backBest.outAmount);
            if (cfg.simulateOnly) {
              logger.info({ mintFrom, mintTo, backInRaw: backInRaw.toString() }, 'Timeout reached; would exit (simulation only)');
              await notify(`⏲️ Timeout exit (simulation only)\nPair: ${mintTo} -> ${mintFrom}\nRecover: ${backInRaw.toString()}`);
              break;
            }
            try {
              inc('swapsAttempted');
              const swap = await retry(() => buildSwapTx({
                quoteResponse: backBest,
                userPublicKey: cfg.keypair.publicKey,
                wrapAndUnwrapSol: cfg.wrapAndUnwrapSol,
                prioritizationFeeLamports: cfg.prioritizationFeeLamports,
                jupApiKey: cfg.jupApiKey,
                baseUrl: cfg.jupBaseUrl,
              }), { retries: 2, initialDelayMs: 800, maxDelayMs: 6000 });
              const vtx = decodeSwapTransaction(swap.swapTransaction!);
              const sig = await retry(() => signAndSendVTx({ connection, keypair: cfg.keypair, tx: vtx }), {
                retries: 2,
                initialDelayMs: 1500,
                maxDelayMs: 8000,
              });
              logger.info({ signature: sig }, 'Exit swap (timeout) success');
              inc('swapsSucceeded');
              await notify(`✅ Exit swap by timeout\nSig: https://solscan.io/tx/${sig}`);
            } catch (err: any) {
              logger.error({ err }, 'Exit swap (timeout) failed');
              inc('swapsFailed');
              await notify(`❌ Exit swap by timeout failed\nReason: ${String(err?.message || err)}`);
            }
            break;
          }

          // Ambil reverse quote atau estimasi offline
          let backInRaw: bigint;
          if (cfg.offlineSimulation) {
            const slip = BigInt(cfg.slippageBps);
            const backOut = outAmountRaw - (outAmountRaw * slip / 10000n);
            backInRaw = backOut; // offline: asumsi simetris untuk example
          } else {
            const backQuote = await limiter.schedule(() => retry(() => getQuote({
              inputMint: mintTo,
              outputMint: mintFrom,
              amount: outAmountRaw,
              slippageBps: cfg.slippageBps,
              preferDirectRoutes: cfg.preferDirectRoutes,
              onlyDirectRoutes: cfg.onlyDirectRoutes,
              restrictIntermediateTokens: cfg.restrictIntermediateTokens,
              jupApiKey: cfg.jupApiKey,
              baseUrl: cfg.jupBaseUrl,
            }), { retries: 2, initialDelayMs: 500, maxDelayMs: 5000 }));
            const backBest = selectBestRoute(backQuote);
            backInRaw = BigInt(backBest.outAmount);
          }

          const evalRes = evaluateTpSl(inAmountRaw, backInRaw);
          if (evalRes.trigger) {
            if (cfg.simulateOnly) {
              logger.info({ trigger: evalRes.trigger, recover: backInRaw.toString() }, 'TP/SL condition met (simulation only)');
              await notify(`⚖️ ${evalRes.trigger} met (simulation only)\nRecover: ${backInRaw.toString()}\nPnL(raw): ${evalRes.pnlRaw.toString()}`);
              break;
            }
            // Lakukan exit swap
            try {
              const backQuote = await limiter.schedule(() => retry(() => getQuote({
                inputMint: mintTo,
                outputMint: mintFrom,
                amount: outAmountRaw,
                slippageBps: cfg.slippageBps,
                preferDirectRoutes: cfg.preferDirectRoutes,
                onlyDirectRoutes: cfg.onlyDirectRoutes,
                restrictIntermediateTokens: cfg.restrictIntermediateTokens,
                jupApiKey: cfg.jupApiKey,
                baseUrl: cfg.jupBaseUrl,
              }), { retries: 2, initialDelayMs: 500, maxDelayMs: 5000 }));
              const backBest = selectBestRoute(backQuote);
              inc('swapsAttempted');
              const swap = await retry(() => buildSwapTx({
                quoteResponse: backBest,
                userPublicKey: cfg.keypair.publicKey,
                wrapAndUnwrapSol: cfg.wrapAndUnwrapSol,
                prioritizationFeeLamports: cfg.prioritizationFeeLamports,
                jupApiKey: cfg.jupApiKey,
                baseUrl: cfg.jupBaseUrl,
              }), { retries: 2, initialDelayMs: 800, maxDelayMs: 6000 });
              const vtx = decodeSwapTransaction(swap.swapTransaction!);
              const sig = await retry(() => signAndSendVTx({ connection, keypair: cfg.keypair, tx: vtx }), {
                retries: 2,
                initialDelayMs: 1500,
                maxDelayMs: 8000,
              });
              logger.info({ signature: sig, trigger: evalRes.trigger }, 'Exit swap success (TP/SL)');
              inc('swapsSucceeded');
              await notify(`✅ Exit swap (${evalRes.trigger})\nSig: https://solscan.io/tx/${sig}`);
            } catch (err: any) {
              logger.error({ err }, 'Exit swap failed (TP/SL)');
              inc('swapsFailed');
              await notify(`❌ Exit swap failed (${evalRes.trigger})\nReason: ${String(err?.message || err)}`);
            }
            break;
          }
        } catch (err) {
          logger.warn({ err }, 'Monitor loop error; continue');
        }
        await new Promise((res) => setTimeout(res, intervalMs));
      }
    })().catch((err) => logger.error({ err }, 'Monitor bg task failed'));
  }

  async function executePair(mintFrom: string, mintTo: string) {
    return limiter.schedule(async () => {
      try {
        // Anti-rugpull gating: skip early if fails safety checks
        const safe = await ensureSafeTokens(mintFrom, mintTo);
        if (!safe) {
          logger.info({ mintFrom, mintTo }, 'Skip pair due to safety gating');
          return;
        }
        logger.info({ mintFrom, mintTo }, 'Screening passed; proceeding to quote/swap');
        if (cfg.simulateOnly && cfg.offlineSimulation) {
          const inAmount = cfg.amount;
          const slip = BigInt(cfg.slippageBps);
          const outAmount = inAmount - (inAmount * slip / 10000n);
          const backIn = outAmount - (outAmount * slip / 10000n);
          const est = computeEstimatedPnL(inAmount, outAmount, backIn);
          logger.info({ inAmount: inAmount.toString(), outAmount: outAmount.toString(), estPnlRaw: est.pnlRaw.toString(), estPnlPct: est.pnlPct }, 'Offline simulation; no network calls');
          await notify(`🧪 Offline simulated swap\nPair: ${mintFrom} -> ${mintTo}\nIn: ${inAmount}\nOut: ${outAmount}\nEstPnL(raw): ${est.pnlRaw.toString()}\nEstPnL(%): ${(est.pnlPct * 100).toFixed(4)}%`);
          const evalRes = evaluateTpSl(inAmount, backIn);
          if (evalRes.trigger) {
            logger.info({ trigger: evalRes.trigger, recover: backIn.toString() }, 'TP/SL condition met (offline simulation)');
            await notify(`⚖️ ${evalRes.trigger} met (offline simulation)\nRecover: ${backIn.toString()}\nPnL(raw): ${evalRes.pnlRaw.toString()}`);
          }
          return;
        }

        const quote = await retry(() => getQuote({
          inputMint: mintFrom,
          outputMint: mintTo,
          amount: cfg.amount,
          slippageBps: cfg.slippageBps,
          preferDirectRoutes: cfg.preferDirectRoutes,
          onlyDirectRoutes: cfg.onlyDirectRoutes,
          restrictIntermediateTokens: cfg.restrictIntermediateTokens,
          jupApiKey: cfg.jupApiKey,
          baseUrl: cfg.jupBaseUrl,
        }), { retries: 3, initialDelayMs: 500, maxDelayMs: 5000 });

        const best = selectBestRoute(quote);
        logger.info({ inAmount: best.inAmount, outAmount: best.outAmount, mintFrom, mintTo }, 'Best route found');

        if (cfg.maxSpend && BigInt(best.inAmount) > cfg.maxSpend) {
          logger.warn({ inAmount: best.inAmount, maxSpend: cfg.maxSpend.toString() }, 'Skip: inAmount exceeds maxSpend');
          return;
        }

        if (cfg.simulateOnly) {
          // Estimasi PnL menggunakan reverse quote (output->input) dengan amount outAmount
          let backQuote: any = null;
          try {
            backQuote = await retry(() => getQuote({
              inputMint: mintTo,
              outputMint: mintFrom,
              amount: BigInt(best.outAmount),
              slippageBps: cfg.slippageBps,
              preferDirectRoutes: cfg.preferDirectRoutes,
              onlyDirectRoutes: cfg.onlyDirectRoutes,
              restrictIntermediateTokens: cfg.restrictIntermediateTokens,
              jupApiKey: cfg.jupApiKey,
              baseUrl: cfg.jupBaseUrl,
            }), { retries: 2, initialDelayMs: 500, maxDelayMs: 5000 });
          } catch (e) {
            logger.warn({ e }, 'Reverse quote failed for PnL estimation');
          }
          const est = computeEstimatedPnL(BigInt(best.inAmount), BigInt(best.outAmount), backQuote ? BigInt(backQuote.outAmount) : undefined);
          logger.info({ estPnlRaw: est.pnlRaw.toString(), estPnlPct: est.pnlPct }, 'Simulation only; no swap broadcast');
          await notify(`🧪 Simulated swap\nPair: ${mintFrom} -> ${mintTo}\nEstPnL(raw): ${est.pnlRaw.toString()}\nEstPnL(%): ${(est.pnlPct * 100).toFixed(4)}%`);
          if (backQuote) {
            const backInRaw = BigInt(backQuote.outAmount);
            const evalRes = evaluateTpSl(BigInt(best.inAmount), backInRaw);
            if (evalRes.trigger) {
              logger.info({ trigger: evalRes.trigger, recover: backInRaw.toString() }, 'TP/SL condition met (simulation only)');
              await notify(`⚖️ ${evalRes.trigger} met (simulation only)\nRecover: ${backInRaw.toString()}\nPnL(raw): ${evalRes.pnlRaw.toString()}`);
            }
          }
        } else {
          inc('swapsAttempted');
          const swap = await retry(() => buildSwapTx({
            quoteResponse: best,
            userPublicKey: cfg.keypair.publicKey,
            wrapAndUnwrapSol: cfg.wrapAndUnwrapSol,
            prioritizationFeeLamports: cfg.prioritizationFeeLamports,
            jupApiKey: cfg.jupApiKey,
            baseUrl: cfg.jupBaseUrl,
          }), { retries: 2, initialDelayMs: 800, maxDelayMs: 6000 });

          const vtx = decodeSwapTransaction(swap.swapTransaction!);
          const sig = await retry(() => signAndSendVTx({ connection, keypair: cfg.keypair, tx: vtx }), {
            retries: 2,
            initialDelayMs: 1500,
            maxDelayMs: 8000,
          });

          logger.info({ signature: sig }, 'Swap success');
          inc('swapsSucceeded');
          await notify(`✅ Swap success\nPair: ${mintFrom} -> ${mintTo}\nSig: https://solscan.io/tx/${sig}`);
          // Start TP/SL monitoring in background (live mode)
          try {
            await monitorPosition(mintFrom, mintTo, BigInt(best.inAmount), BigInt(best.outAmount));
          } catch (err) {
            logger.warn({ err }, 'Failed to start TP/SL monitor');
          }
        }
      } catch (err: any) {
        logger.error({ err, mintFrom, mintTo }, 'Swap failed');
        inc('swapsFailed');
        await notify(`❌ Swap failed\nPair: ${mintFrom} -> ${mintTo}\nReason: ${String(err?.message || err)}`);
      } finally {
        const m = getMetrics();
        logger.info({ metrics: m }, 'Metrics');
      }
    });
  }

  return { executePair };
}