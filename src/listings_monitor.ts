import Bottleneck from 'bottleneck';
import { AppConfig } from './config';
import { logger } from './utils/logger';
import { createServer } from 'http';
import { createExecutor } from './executor';
import { getConnection } from './solana';
import { PublicKey } from '@solana/web3.js';

type JupToken = {
  address?: string;
  mint?: string;
  symbol?: string;
  createdAt?: number;
  tags?: string[];
};

type MaybePair = { mintFrom: string; mintTo: string };

function extractPairsFromWebhook(payload: any): MaybePair[] {
  const pairs: MaybePair[] = [];
  // Generic formats we support:
  // 1) { mintFrom, mintTo }
  if (payload?.mintFrom && payload?.mintTo) {
    pairs.push({ mintFrom: String(payload.mintFrom), mintTo: String(payload.mintTo) });
  }
  // 2) { tokenA: { mint }, tokenB: { mint } }
  if (payload?.tokenA?.mint && payload?.tokenB?.mint) {
    pairs.push({ mintFrom: String(payload.tokenA.mint), mintTo: String(payload.tokenB.mint) });
  }
  // 3) { mints: [mintA, mintB] }
  if (Array.isArray(payload?.mints) && payload.mints.length >= 2) {
    pairs.push({ mintFrom: String(payload.mints[0]), mintTo: String(payload.mints[1]) });
  }
  return pairs;
}

export async function runListingsMonitor(cfg: AppConfig) {
  const limiter = new Bottleneck({ minTime: Math.ceil(1000 / Math.max(1, cfg.rateLimitPerSecond)) });
  const { executePair } = createExecutor(cfg);
  logger.info('Starting listings monitor');

  // Helper: fetch tokens from Jupiter tokens endpoint
  async function fetchTokens(tags?: string[]): Promise<JupToken[]> {
    try {
      const base = 'https://tokens.jup.ag/tokens';
      const url = tags && tags.length > 0 ? `${base}?tags=${encodeURIComponent(tags.join(','))}` : base;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Failed to fetch tokens: ${res.status}`);
      const arr = await res.json();
      return Array.isArray(arr) ? arr : [];
    } catch (err) {
      logger.warn({ err }, 'Fetch tokens failed');
      return [];
    }
  }

  // Real-time polling for new listings
  const seen = new Set<string>();
  async function seedSeen() {
    const tokens = await fetchTokens(cfg.listingsTags);
    for (const t of tokens) {
      const addr = String(t.address || t.mint || t.symbol || '');
      if (addr) seen.add(addr);
    }
    logger.info({ initialSeen: seen.size }, 'Seeded seen tokens');
  }

  async function pollNewListings() {
    const tokens = await fetchTokens(cfg.listingsTags);
    const now = Date.now();
    const maxAgeMs = cfg.listingsMaxAgeMs ?? 10 * 60 * 1000; // default 10m
    for (const t of tokens) {
      const addr = String(t.address || t.mint || t.symbol || '');
      if (!addr || seen.has(addr)) continue;
      const ageOk = typeof t.createdAt === 'number' ? (now - t.createdAt <= maxAgeMs) : true;
      if (!ageOk) {
        seen.add(addr);
        continue;
      }
      // Mark as seen to avoid duplicate processing
      seen.add(addr);
      // Log detection
      logger.info({ mint: addr, tags: t.tags || [], createdAt: t.createdAt }, 'Detected new token listing');
      // Auto-swap using configured base mint -> new token, with safety gating in executor
      if (cfg.autoSwapOnListing) {
        const base = cfg.listingsBaseMint || 'EPjFWdd5AufqSSqeM2qGDbzsM7Yw5fMNd6Z6fF7i6uF';
        logger.info({ base, target: addr }, 'Scheduling screening + auto-swap for new listing');
        await limiter.schedule(() => executePair(base, addr));
      }
    }
  }

  // Webhook HTTP server
  const port = cfg.webhookPort ?? 8080;
  const server = createServer(async (req, res) => {
    if (req.method === 'POST' && req.url === '/webhook') {
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const raw = Buffer.concat(chunks).toString('utf-8');
        const payload = raw.length ? JSON.parse(raw) : {};
        const pairs = extractPairsFromWebhook(payload);
        logger.info({ pairs, payloadShape: Object.keys(payload || {}) }, 'Webhook received');
        for (const p of pairs) {
          await limiter.schedule(() => executePair(p.mintFrom, p.mintTo));
        }
        res.statusCode = 200;
        res.end(JSON.stringify({ ok: true, processed: pairs.length }));
      } catch (err) {
        logger.error({ err }, 'Webhook handler error');
        res.statusCode = 400;
        res.end(JSON.stringify({ ok: false }));
      }
      return;
    }
    res.statusCode = 404;
    res.end('not found');
  });
  server.listen(port, () => logger.info({ port }, 'Webhook server listening'));

  // Seed seen set and start polling
  await seedSeen();
  const poller = setInterval(() => pollNewListings().catch((err) => logger.error({ err }, 'Poll listings error')), cfg.pollIntervalMs);

  // Optional: On-chain subscription for DEX programs
  if (cfg.enableOnchainSubscription && cfg.dexPrograms && cfg.dexPrograms.length > 0) {
    const connection = getConnection(cfg.rpcUrl);
    for (const program of cfg.dexPrograms) {
      try {
        const pk = new PublicKey(program);
        // Subscribe logs for the specific program public key
        connection.onLogs(pk, async (logs) => {
          // TODO: decode logs to find token mints. For now, heuristic/parsing stub.
          logger.info({ program, logs: logs.logs.slice(0, 5) }, 'Program logs received');
          // If you can parse mints from logs.meta, push to executePair here.
        }, 'confirmed');
        logger.info({ program }, 'Subscribed on-chain logs');
      } catch (err) {
        logger.warn({ err, program }, 'Failed to subscribe logs');
      }
    }
  }

  return () => {
    try { server.close(); } catch (_) {}
    try { clearInterval(poller); } catch (_) {}
  };
}