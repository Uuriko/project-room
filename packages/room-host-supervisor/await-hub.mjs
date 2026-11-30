import { writeSync } from 'node:fs';
import { resolve } from 'node:path';
import { waitForHub } from './startup.mjs';

const endpoint = new URL('/api/health', process.argv[2]);
await waitForHub({
  probe: async signal => {
    const response = await fetch(endpoint, { signal, redirect: 'error' });
    if (!response.ok) {
      await response.body?.cancel();
      throw Object.assign(new Error('Hub health failed'), { code: 'http_' + response.status });
    }
    const health = await response.json();
    if (health.status !== 'ok') throw new Error('Hub not ready');
  },
  report: event => writeSync(2, JSON.stringify(event) + '\n'),
});

const [binary, ...args] = process.argv.slice(3);
process.execve(resolve(binary), [binary, ...args], process.env);
