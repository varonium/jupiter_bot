import { logger } from '../utils/logger';

// Mengirim pesan Telegram menggunakan HTTP API
// Docs: https://core.telegram.org/bots/api#sendmessage
export async function sendTelegramMessage(token: string, chatId: string, text: string) {
  try {
    const url = `https://api.telegram.org/bot${token}/sendMessage`;
    const body = {
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    };
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!resp.ok) {
      logger.warn({ status: resp.status }, 'Telegram sendMessage failed');
    }
  } catch (err) {
    logger.warn({ err }, 'Telegram notification error');
  }
}