export type MetricCounters = {
  quotesFetched: number;
  swapsAttempted: number;
  swapsSucceeded: number;
  swapsFailed: number;
  tokensSkippedUnsafe: number;
};

const counters: MetricCounters = {
  quotesFetched: 0,
  swapsAttempted: 0,
  swapsSucceeded: 0,
  swapsFailed: 0,
  tokensSkippedUnsafe: 0,
};

export function inc<K extends keyof MetricCounters>(key: K, by = 1) {
  counters[key] += by;
}

export function getMetrics(): MetricCounters {
  return { ...counters };
}

export function resetMetrics() {
  counters.quotesFetched = 0;
  counters.swapsAttempted = 0;
  counters.swapsSucceeded = 0;
  counters.swapsFailed = 0;
  counters.tokensSkippedUnsafe = 0;
}