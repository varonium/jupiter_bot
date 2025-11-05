import Bottleneck from 'bottleneck';
import { AppConfig } from './config';
import { logger } from './utils/logger';
import { createExecutor } from './executor';

export async function runWatchlist(cfg: AppConfig) {
  const limiter = new Bottleneck({ minTime: Math.ceil(1000 / Math.max(1, cfg.rateLimitPerSecond)) });
  const { executePair } = createExecutor(cfg);

  logger.info({ cfg: { mode: cfg.mode, watchlist: cfg.watchlist } }, 'Starting watchlist mode');

  async function tick() {
    for (const pair of cfg.watchlist) {
      await limiter.schedule(() => executePair(pair.mintFrom, pair.mintTo));
    }
  }

  await tick();
  const interval = setInterval(() => tick().catch((err) => logger.error({ err }, 'Tick error')), cfg.pollIntervalMs);
  return () => clearInterval(interval);
}