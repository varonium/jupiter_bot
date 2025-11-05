import { describe, it, expect } from 'vitest';
import { selectBestRoute, QuoteResponseV6 } from '../src/jupiter';

describe('quote parser & best route selection', () => {
  it('returns the provided quote as best (API v6 default)', () => {
    const sample: QuoteResponseV6 = {
      inputMint: 'So11111111111111111111111111111111111111112',
      outputMint: 'EPjFWdd5AufqSSqeM2qGDbzsM7Yw5fMNd6Z6fF7i6uF',
      inAmount: '1000000',
      outAmount: '123456',
      otherAmountThreshold: '120000',
      swapMode: 'ExactIn',
      slippageBps: 50,
      routePlan: [{ outAmount: '123456', priceImpactPct: 0.002 }],
    };
    const best = selectBestRoute(sample);
    expect(best.outAmount).toBe('123456');
  });
});