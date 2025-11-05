import 'dotenv/config';
import { z } from 'zod';
import { Keypair } from '@solana/web3.js';
import fs from 'fs';

const EnvSchema = z.object({
  RPC_URL: z.string().url(),
  PRIVATE_KEY: z.string().optional(),
  PRIVATE_KEY_BASE64: z.string().optional(),
  PRIVATE_KEY_PATH: z.string().optional(),
  GENERATE_LOCAL_KEYPAIR: z.string().optional(),
  JUP_API_KEY: z.string().optional(),
  JUP_BASE_URL: z.string().optional(),
  TELEGRAM_TOKEN: z.string().optional(),
  CHAT_ID: z.string().optional(),
  WEBHOOK_URL: z.string().optional(),
  MODE: z.enum(['watchlist', 'monitor']).default('watchlist'),
  WATCHLIST: z.string().optional(),
  AMOUNT: z.string().default('0'),
  SLIPPAGE_BPS: z.string().default('50'),
  PRIORITIZATION_FEE_LAMPORTS: z.string().default('0'),
  WRAP_AND_UNWRAP_SOL: z.string().default('true'),
  SIMULATE_ONLY: z.string().optional(),
  PREFER_DIRECT_ROUTES: z.string().optional(),
  ONLY_DIRECT_ROUTES: z.string().optional(),
  RESTRICT_INTERMEDIATE_TOKENS: z.string().optional(),
  OFFLINE_SIMULATION: z.string().optional(),
  // Take-Profit / Stop-Loss & monitoring
  TAKE_PROFIT_PCT: z.string().optional(),
  STOP_LOSS_PCT: z.string().optional(),
  CHECK_INTERVAL_MS: z.string().optional(),
  MAX_HOLD_MS: z.string().optional(),
  COOL_DOWN_MS: z.string().optional(),
  // Anti-rugpull gating (opsional)
  REQUIRE_VERIFIED_JUP: z.string().optional(),
  REQUIRE_MINT_AUTHORITY_REVOKED: z.string().optional(),
  REQUIRE_FREEZE_AUTHORITY_NONE: z.string().optional(),
  RATE_LIMIT_PER_SECOND: z.string().default('5'),
  POLL_INTERVAL_MS: z.string().default('5000'),
  MAX_SPEND: z.string().optional(),
  WEBHOOK_PORT: z.string().optional(),
  ENABLE_ONCHAIN_SUBSCRIPTION: z.string().optional(),
  DEX_PROGRAMS: z.string().optional(),
  // Listings monitoring
  LISTINGS_BASE_MINT: z.string().optional(),
  LISTINGS_TAGS: z.string().optional(),
  LISTINGS_MAX_AGE_MS: z.string().optional(),
  AUTO_SWAP_ON_LISTING: z.string().optional(),
});

export type AppConfig = {
  rpcUrl: string;
  keypair: Keypair;
  jupApiKey?: string;
  jupBaseUrl?: string;
  telegram?: { token: string; chatId: string };
  webhookUrl?: string;
  webhookPort?: number;
  mode: 'watchlist' | 'monitor';
  watchlist: Array<{ mintFrom: string; mintTo: string }>;
  amount: bigint; // raw amount
  slippageBps: number;
  prioritizationFeeLamports: number;
  wrapAndUnwrapSol: boolean;
  simulateOnly?: boolean;
  preferDirectRoutes?: boolean;
  onlyDirectRoutes?: boolean;
  restrictIntermediateTokens?: string[];
  offlineSimulation?: boolean;
  rateLimitPerSecond: number;
  pollIntervalMs: number;
  maxSpend?: bigint;
  enableOnchainSubscription?: boolean;
  dexPrograms?: string[];
  // TP/SL & monitoring
  takeProfitPct?: number; // percent, supports decimals; rounded to bps internally
  stopLossPct?: number;   // percent, supports decimals; rounded to bps internally
  checkIntervalMs?: number; // interval for TP/SL checks
  maxHoldMs?: number;       // optional timeout to force exit
  coolDownMs?: number;      // optional cooldown after exit
  // Anti-rugpull gating
  requireVerifiedJup?: boolean;
  requireMintAuthorityRevoked?: boolean;
  requireFreezeAuthorityNone?: boolean;
  // Listings monitoring
  listingsBaseMint?: string;
  listingsTags?: string[];
  listingsMaxAgeMs?: number;
  autoSwapOnListing?: boolean;
};

function parseKeypairFromEnv(env: z.infer<typeof EnvSchema>): Keypair {
  const shouldGen = (env.GENERATE_LOCAL_KEYPAIR || 'false').toLowerCase() === 'true';
  if (shouldGen) {
    const kp = Keypair.generate();
    // Jika path disediakan, tulis ke file agar konsisten pada run berikutnya.
    if (env.PRIVATE_KEY_PATH) {
      try {
        const arr = Array.from(kp.secretKey);
        fs.writeFileSync(env.PRIVATE_KEY_PATH, JSON.stringify(arr));
      } catch (_) {
        // ignore write failures
      }
    }
    return kp;
  }
  if (env.PRIVATE_KEY_PATH && fs.existsSync(env.PRIVATE_KEY_PATH)) {
    const raw = fs.readFileSync(env.PRIVATE_KEY_PATH, 'utf-8');
    const arr = JSON.parse(raw) as number[];
    return Keypair.fromSecretKey(Uint8Array.from(arr));
  }
  if (env.PRIVATE_KEY_BASE64 && env.PRIVATE_KEY_BASE64.length > 0) {
    const bytes = Buffer.from(env.PRIVATE_KEY_BASE64, 'base64');
    return Keypair.fromSecretKey(Uint8Array.from(bytes));
  }
  if (env.PRIVATE_KEY && env.PRIVATE_KEY.length > 0) {
    // Mendukung JSON array [..] atau base58/base64
    if (env.PRIVATE_KEY.trim().startsWith('[')) {
      const arr = JSON.parse(env.PRIVATE_KEY) as number[];
      return Keypair.fromSecretKey(Uint8Array.from(arr));
    }
    try {
      const bytes = Buffer.from(env.PRIVATE_KEY, 'base64');
      if (bytes.length > 0) return Keypair.fromSecretKey(Uint8Array.from(bytes));
    } catch (_) {
      // ignore
    }
  }
  throw new Error('PRIVATE_KEY tidak ditemukan. Gunakan PRIVATE_KEY_PATH atau PRIVATE_KEY_BASE64 atau PRIVATE_KEY.');
}

export function loadConfig(): AppConfig {
  const parsed = EnvSchema.parse(process.env);
  const keypair = parseKeypairFromEnv(parsed);
  const watchlist: Array<{ mintFrom: string; mintTo: string }> = [];
  if (parsed.WATCHLIST && parsed.WATCHLIST.length > 0) {
    // Format: mintFrom:mintTo;mintFrom2:mintTo2
    for (const pair of parsed.WATCHLIST.split(';')) {
      const [mintFrom, mintTo] = pair.split(':');
      if (mintFrom && mintTo) watchlist.push({ mintFrom, mintTo });
    }
  }
  return {
    rpcUrl: parsed.RPC_URL,
    keypair,
    jupApiKey: parsed.JUP_API_KEY || undefined,
    jupBaseUrl: parsed.JUP_BASE_URL || undefined,
    telegram: parsed.TELEGRAM_TOKEN && parsed.CHAT_ID ? { token: parsed.TELEGRAM_TOKEN, chatId: parsed.CHAT_ID } : undefined,
    webhookUrl: parsed.WEBHOOK_URL || undefined,
    webhookPort: parsed.WEBHOOK_PORT ? Number(parsed.WEBHOOK_PORT) : undefined,
    mode: parsed.MODE,
    watchlist,
    amount: BigInt(parsed.AMOUNT || '0'),
    slippageBps: Number(parsed.SLIPPAGE_BPS),
    prioritizationFeeLamports: Number(parsed.PRIORITIZATION_FEE_LAMPORTS),
    wrapAndUnwrapSol: (parsed.WRAP_AND_UNWRAP_SOL || 'true').toLowerCase() === 'true',
    simulateOnly: (parsed.SIMULATE_ONLY || 'false').toLowerCase() === 'true',
    preferDirectRoutes: (parsed.PREFER_DIRECT_ROUTES || 'false').toLowerCase() === 'true',
    onlyDirectRoutes: (parsed.ONLY_DIRECT_ROUTES || 'false').toLowerCase() === 'true',
    restrictIntermediateTokens: parsed.RESTRICT_INTERMEDIATE_TOKENS ? parsed.RESTRICT_INTERMEDIATE_TOKENS.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
    offlineSimulation: (parsed.OFFLINE_SIMULATION || 'false').toLowerCase() === 'true',
    rateLimitPerSecond: Number(parsed.RATE_LIMIT_PER_SECOND),
    pollIntervalMs: Number(parsed.POLL_INTERVAL_MS),
    maxSpend: parsed.MAX_SPEND ? BigInt(parsed.MAX_SPEND) : undefined,
    enableOnchainSubscription: (parsed.ENABLE_ONCHAIN_SUBSCRIPTION || 'false').toLowerCase() === 'true',
    dexPrograms: parsed.DEX_PROGRAMS ? parsed.DEX_PROGRAMS.split(';').filter(Boolean) : undefined,
    // TP/SL & monitoring
    takeProfitPct: parsed.TAKE_PROFIT_PCT ? Number(parsed.TAKE_PROFIT_PCT) : undefined,
    stopLossPct: parsed.STOP_LOSS_PCT ? Number(parsed.STOP_LOSS_PCT) : undefined,
    checkIntervalMs: parsed.CHECK_INTERVAL_MS ? Number(parsed.CHECK_INTERVAL_MS) : undefined,
    maxHoldMs: parsed.MAX_HOLD_MS ? Number(parsed.MAX_HOLD_MS) : undefined,
    coolDownMs: parsed.COOL_DOWN_MS ? Number(parsed.COOL_DOWN_MS) : undefined,
    // Anti-rugpull gating
    requireVerifiedJup: (parsed.REQUIRE_VERIFIED_JUP || 'false').toLowerCase() === 'true',
    requireMintAuthorityRevoked: (parsed.REQUIRE_MINT_AUTHORITY_REVOKED || 'false').toLowerCase() === 'true',
    requireFreezeAuthorityNone: (parsed.REQUIRE_FREEZE_AUTHORITY_NONE || 'false').toLowerCase() === 'true',
    // Listings monitoring
    listingsBaseMint: parsed.LISTINGS_BASE_MINT || 'EPjFWdd5AufqSSqeM2qGDbzsM7Yw5fMNd6Z6fF7i6uF',
    listingsTags: parsed.LISTINGS_TAGS ? parsed.LISTINGS_TAGS.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
    listingsMaxAgeMs: parsed.LISTINGS_MAX_AGE_MS ? Number(parsed.LISTINGS_MAX_AGE_MS) : undefined,
    autoSwapOnListing: (parsed.AUTO_SWAP_ON_LISTING || 'true').toLowerCase() === 'true',
  };
}