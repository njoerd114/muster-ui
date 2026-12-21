// Starts a fake muster MCP server and a console server for browser tests.

import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startFakeMuster } from '../../test-support/fake-muster.js';

const SERVER_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'server.js');

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

export async function startHarness() {
  const fake = await startFakeMuster();
  const port = await freePort();
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      MUSTER_URL: fake.url,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));

  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`${base}/healthz`);
      if (res.ok) {
        ready = true;
        break;
      }
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!ready) {
    child.kill('SIGTERM');
    await fake.close();
    throw new Error(`console did not start:\n${output}`);
  }

  return {
    base,
    output: () => output,
    async stop() {
      await new Promise((resolve) => {
        child.once('exit', resolve);
        child.kill('SIGTERM');
      });
      await fake.close();
    },
  };
}
