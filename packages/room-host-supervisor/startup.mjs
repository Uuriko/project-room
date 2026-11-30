// The readiness probe must honor the supplied signal, including while reading the response.
import { setTimeout as delay } from 'node:timers/promises';

export async function waitForHub({
  probe, report, signal, initialDelayMs = 1000, maximumDelayMs = 60000, probeTimeoutMs = 5000,
}) {
  let backoff = initialDelayMs;
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(probeTimeoutMs);
    const probeSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      await probe(probeSignal);
    } catch (error) {
      signal?.throwIfAborted();
      const retryMs = Math.round(backoff * (0.8 + 0.2 * Math.random()));
      report({ event: 'hub_unreachable', attempt, retryMs, reason: timeout.aborted ? 'timeout' : error.code ?? 'probe_failed' });
      await delay(retryMs, undefined, { signal });
      backoff = Math.min(maximumDelayMs, backoff * 2);
      continue;
    }
    report({ event: 'hub_ready', attempt });
    return;
  }
}
