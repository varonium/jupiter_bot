export type RetryOptions = {
  retries: number;
  initialDelayMs?: number;
  maxDelayMs?: number;
  factor?: number;
  jitter?: boolean;
};

export async function retry<T>(fn: () => Promise<T>, opts: RetryOptions): Promise<T> {
  const {
    retries,
    initialDelayMs = 500,
    maxDelayMs = 10_000,
    factor = 2,
    jitter = true,
  } = opts;
  let attempt = 0;
  let lastErr: unknown;
  let delay = initialDelayMs;
  while (attempt <= retries) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt === retries) break;
      const jittered = jitter ? Math.floor(delay * (0.7 + Math.random() * 0.6)) : delay;
      await new Promise((res) => setTimeout(res, Math.min(jittered, maxDelayMs)));
      delay = Math.min(delay * factor, maxDelayMs);
      attempt += 1;
    }
  }
  throw lastErr;
}