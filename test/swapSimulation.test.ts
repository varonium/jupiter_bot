import { describe, it, expect } from 'vitest';
import { buildSwapTx, QuoteResponseV6 } from '../src/jupiter';
import { PublicKey } from '@solana/web3.js';

const fakeQuote: QuoteResponseV6 = {
  inputMint: 'So11111111111111111111111111111111111111112',
  outputMint: 'EPjFWdd5AufqSSqeM2qGDbzsM7Yw5fMNd6Z6fF7i6uF',
  inAmount: '1000000',
  outAmount: '123456',
  otherAmountThreshold: '120000',
  swapMode: 'ExactIn',
  slippageBps: 50,
  routePlan: [{ outAmount: '123456', priceImpactPct: 0.002 }],
};

describe('swap simulation (mock API)', () => {
  it('handles non-200 swap response with error', async () => {
    const fetchImpl = async () => {
      return {
        ok: false,
        status: 400,
        text: async () => 'invalid quote',
      } as any;
    };
    await expect(
      buildSwapTx({
        quoteResponse: fakeQuote,
        userPublicKey: new PublicKey('So11111111111111111111111111111111111111112'),
        wrapAndUnwrapSol: true,
        fetchImpl,
      })
    ).rejects.toThrow(/Swap API error/);
  });

  it('returns swapTransaction on success', async () => {
    const txBase64 = Buffer.from('hello').toString('base64');
    const fetchImpl = async () => {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ swapTransaction: txBase64 }),
      } as any;
    };
    const res = await buildSwapTx({
      quoteResponse: fakeQuote,
      userPublicKey: new PublicKey('So11111111111111111111111111111111111111112'),
      wrapAndUnwrapSol: true,
      fetchImpl,
    });
    expect(res.swapTransaction).toBe(txBase64);
  });
});