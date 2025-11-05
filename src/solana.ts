import { Connection, Keypair, VersionedTransaction, Commitment } from '@solana/web3.js';
import { logger } from './utils/logger';

export function getConnection(rpcUrl: string): Connection {
  return new Connection(rpcUrl, { commitment: 'confirmed' });
}

export type SendTxOptions = {
  connection: Connection;
  keypair: Keypair;
  tx: VersionedTransaction;
  skipPreflight?: boolean;
  maxRetries?: number;
};

// Best practice: gunakan sendRawTransaction + confirm, handle preflight dan kesalahan umum.
export async function signAndSendVTx(opts: SendTxOptions): Promise<string> {
  const { connection, keypair, tx, skipPreflight = false, maxRetries = 3 } = opts;
  try {
    tx.sign([keypair]);
    const raw = tx.serialize();
    const sig = await connection.sendRawTransaction(raw, {
      skipPreflight,
      maxRetries,
    });

    // Confirm transaksi dengan strategy (blockhash + lastValidBlockHeight jika tersedia)
    // Confirm transaksi dengan signature string + commitment
    const res = await connection.confirmTransaction(sig, 'confirmed' as Commitment);
    if (res.value.err) {
      logger.error({ err: res.value.err }, 'Transaction confirmation error');
      throw new Error(`Confirm error: ${JSON.stringify(res.value.err)}`);
    }
    return sig;
  } catch (err: any) {
    const msg = typeof err?.message === 'string' ? err.message : String(err);
    // Deteksi error umum
    if (msg.includes('Blockhash not found')) {
      throw new Error('Race condition: blockhash kadaluarsa. Coba rebuild swap dan resend.');
    }
    if (msg.includes('insufficient funds')) {
      throw new Error('Insufficient funds untuk biaya atau amount swap. Top-up atau kurangi amount.');
    }
    if (msg.includes('slippage')) {
      throw new Error('Slippage melebihi toleransi. Sesuaikan slippage atau retry dengan quote baru.');
    }
    if (msg.includes('Transaction simulation failed') || msg.includes('failed to send transaction')) {
      throw new Error(`Failed preflight / send: ${msg}`);
    }
    throw err;
  }
}