import { logger } from '../utils/logger';

export async function sendWebhook(url: string, payload: unknown) {
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      logger.warn({ status: resp.status }, 'Webhook send failed');
    }
  } catch (err) {
    logger.warn({ err }, 'Webhook notification error');
  }
}