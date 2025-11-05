import { logger } from './utils/logger';
import { inc } from './metrics';
import { PublicKey, VersionedTransaction } from '@solana/web3.js';

// Quote API v6: https://quote-api.jup.ag/v6/quote
// Swap API v6:  POST https://quote-api.jup.ag/v6/swap

export type QuoteParams = {
  inputMint: string;
  outputMint: string;
  amount: bigint; // raw amount (u64)
  slippageBps: number;
  platformFeeBps?: number;
  restrictIntermediateTokens?: string[];
  preferDirectRoutes?: boolean;
  onlyDirectRoutes?: boolean;
  swapMode?: 'ExactIn' | 'ExactOut';
  jupApiKey?: string;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
};

export type RoutePlanStep = {
  // Minimal fields used
  outAmount: string; // string u64
  priceImpactPct?: number; // optional
};

export type QuoteResponseV6 = {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  otherAmountThreshold: string;
  swapMode: 'ExactIn' | 'ExactOut';
  slippageBps: number;
  routePlan: RoutePlanStep[];
};

export async function getQuote(params: QuoteParams): Promise<QuoteResponseV6> {
  const {
    inputMint,
    outputMint,
    amount,
    slippageBps,
    platformFeeBps,
    restrictIntermediateTokens,
    preferDirectRoutes,
    onlyDirectRoutes,
    swapMode = 'ExactIn',
    jupApiKey,
    fetchImpl = fetch,
    baseUrl = 'https://quote-api.jup.ag',
  } = params;
  const q = new URL(baseUrl + '/v6/quote');
  q.searchParams.set('inputMint', inputMint);
  q.searchParams.set('outputMint', outputMint);
  q.searchParams.set('amount', amount.toString());
  q.searchParams.set('slippageBps', slippageBps.toString());
  q.searchParams.set('swapMode', swapMode);
  if (platformFeeBps !== undefined) q.searchParams.set('platformFeeBps', String(platformFeeBps));
  if (restrictIntermediateTokens && restrictIntermediateTokens.length > 0) {
    q.searchParams.set('restrictIntermediateTokens', restrictIntermediateTokens.join(','));
  }
  if (preferDirectRoutes) q.searchParams.set('preferDirectRoutes', 'true');
  if (onlyDirectRoutes) q.searchParams.set('onlyDirectRoutes', 'true');

  const headers: Record<string, string> = { 'accept': 'application/json' };
  if (jupApiKey) headers['x-api-key'] = jupApiKey;

  const resp = await fetchImpl(q.toString(), { headers });
  if (!resp.ok) {
    const txt = await resp.text();
    throw new Error(`Quote API error ${resp.status}: ${txt}`);
  }
  inc('quotesFetched');
  const data = (await resp.json()) as QuoteResponseV6;
  return data;
}

export function selectBestRoute(q: QuoteResponseV6): QuoteResponseV6 {
  // Jupiter sudah memberi outAmount total, tapi kita gunakan routePlan untuk sanity.
  // Jika ada beberapa rute, gunakan outAmount terbesar, tiebreak priceImpactPct terendah.
  const best = q; // default gunakan respons utama
  // Di API V6, respons adalah untuk rute terbaik. Tetap return apa adanya.
  return best;
}

export type SwapParams = {
  quoteResponse: QuoteResponseV6;
  userPublicKey: PublicKey;
  wrapAndUnwrapSol: boolean;
  prioritizationFeeLamports?: number;
  jupApiKey?: string;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
};

export type SwapApiResponseV6 = {
  swapTransaction?: string; // base64
  // optional additional fields
  lastValidBlockHeight?: number;
  recentBlockhash?: string;
  error?: string;
};

export async function buildSwapTx(params: SwapParams): Promise<SwapApiResponseV6> {
  const { quoteResponse, userPublicKey, wrapAndUnwrapSol, prioritizationFeeLamports, jupApiKey, fetchImpl = fetch, baseUrl = 'https://quote-api.jup.ag' } = params;

  const url = baseUrl + '/v6/swap';
  const body = {
    quoteResponse,
    userPublicKey: userPublicKey.toBase58(),
    wrapAndUnwrapSol,
    // Field fee: Jupiter mendukung prioritas. Jika tersedia, gunakan.
    prioritizationFeeLamports,
  };
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'accept': 'application/json',
  };
  if (jupApiKey) headers['x-api-key'] = jupApiKey;

  const resp = await fetchImpl(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const txt = await resp.text();
  if (!resp.ok) {
    logger.error({ status: resp.status, body: txt }, 'Swap API error');
    throw new Error(`Swap API error ${resp.status}: ${txt}`);
  }
  const data = JSON.parse(txt) as SwapApiResponseV6;
  if (!data.swapTransaction) {
    throw new Error(`Swap API returned no transaction. Body: ${txt}`);
  }
  return data;
}

export function decodeSwapTransaction(base64: string): VersionedTransaction {
  const bytes = Buffer.from(base64, 'base64');
  return VersionedTransaction.deserialize(bytes);
}