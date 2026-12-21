import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import os from 'node:os';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  parseRpcBody,
  unwrapResult,
  normalizeExecutionSummary,
  normalizeExecutionDetail,
  redactServer,
  restoreMasked,
} from '../server.js';
import { startFakeMuster } from '../test-support/fake-muster.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = path.join(__dirname, '..', 'server.js');

// ── unit tests for the MCP client helpers ───────────────────────────────────

test('parseRpcBody reads a JSON response and an SSE stream', () => {
  const json = parseRpcBody('{"jsonrpc":"2.0","id":7,"result":{"ok":true}}', 'application/json', 7);
  assert.equal(json.result.ok, true);

  const sse = [
    'event: message',
    'data: {"jsonrpc":"2.0","method":"notifications/progress"}',
    '',
    'event: message',
    'data: {"jsonrpc":"2.0","id":8,"result":{"content":[]}}',
    '',
  ].join('\n');
  const parsed = parseRpcBody(sse, 'text/event-stream', 8);
  assert.deepEqual(parsed.result, { content: [] });
});

test('unwrapResult unwraps nested core-tool envelopes and raises tool errors', () => {
  const inner = JSON.stringify({ mode: 'filesystem', total: 2 });
  const envelope = JSON.stringify({ isError: false, content: [{ type: 'text', text: inner }], tool: { name: 'x' } });
  const result = { content: [{ type: 'text', text: envelope }] };
  assert.deepEqual(unwrapResult(result), { mode: 'filesystem', total: 2 });

  const failed = JSON.stringify({
    isError: true,
    content: [{ type: 'text', text: 'MCP server nope not found' }],
    tool: { name: 'x' },
  });
  assert.throws(
    () => unwrapResult({ content: [{ type: 'text', text: failed }], isError: true }),
    /MCP server nope not found/,
  );

  const plain = unwrapResult({ content: [{ type: 'text', text: 'Workflow created successfully' }] });
  assert.deepEqual(plain, { message: 'Workflow created successfully' });
});

test('secret-looking env and header values are masked and restored', () => {
  const redacted = redactServer({
    headers: { Authorization: 'Bearer topsecret', 'X-Api-Version': '2026-01-01', 'X-API-Key': 'k' },
    env: { API_KEY: 'secret123', LOG_LEVEL: 'debug', DB_PASSWORD: 'pw' },
  });
  assert.equal(redacted.headers.Authorization, '••••••••');
  assert.equal(redacted.headers['X-Api-Version'], '2026-01-01');
  assert.equal(redacted.headers['X-API-Key'], '••••••••');
  assert.equal(redacted.env.API_KEY, '••••••••');
  assert.equal(redacted.env.LOG_LEVEL, 'debug');
  assert.equal(redacted.env.DB_PASSWORD, '••••••••');

  assert.deepEqual(
    restoreMasked({ API_KEY: '••••••••', LOG_LEVEL: 'info' }, { API_KEY: 'secret123', LOG_LEVEL: 'debug' }),
    { API_KEY: 'secret123', LOG_LEVEL: 'info' },
  );
  assert.deepEqual(restoreMasked({ API_KEY: '••••••••' }, {}), {});
});

test('execution normalizers accept the v5.68 and the newer run shapes', () => {
  const oldSummary = normalizeExecutionSummary({
    execution_id: 'abc',
    workflow_name: 'list-dir',
    status: 'completed',
    started_at: '2026-12-21T10:00:00Z',
    duration_ms: 1200,
    step_count: 2,
  });
  assert.equal(oldSummary.id, 'abc');
  assert.equal(oldSummary.workflow, 'list-dir');
  assert.equal(oldSummary.stepCount, 2);

  const newDetail = normalizeExecutionDetail({
    run_id: 'run-1',
    workflow_name: 'pod-triage',
    status: 'failed',
    started_at: '2026-12-21T10:00:00Z',
    ended_at: '2026-12-21T10:00:05Z',
    duration_ms: 5000,
    input: { namespace: 'payments' },
    error: 'boom',
    steps: [{ seq: 1, step_id: 'pods', tool: 'x_kubernetes_list', status: 'completed', duration_ms: 42, input: {}, result: { items: [] } }],
  });
  assert.equal(newDetail.id, 'run-1');
  assert.equal(newDetail.completedAt, '2026-12-21T10:00:05Z');
  assert.equal(newDetail.steps[0].stepId, 'pods');
  assert.equal(newDetail.steps[0].durationMs, 42);
});

// ── console server harness ──────────────────────────────────────────────────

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

async function startConsole(env) {
  const port = await freePort();
  const child = spawn(process.execPath, [SERVER_PATH], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    try {
      const res = await fetch(`${base}/healthz`);
      if (res.ok) break;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return {
    base,
    output: () => output,
    stop: () =>
      new Promise((resolve) => {
        child.once('exit', resolve);
        child.kill('SIGTERM');
      }),
  };
}

async function jsonFetch(url, options = {}) {
  const res = await fetch(url, {
    method: options.method || 'GET',
    headers: options.body ? { 'Content-Type': 'application/json', ...(options.headers || {}) } : options.headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data, headers: res.headers };
}

// ── integration tests ───────────────────────────────────────────────────────

test('console API drives muster core tools end to end', async (t) => {
  const fake = await startFakeMuster();
  const consoleServer = await startConsole({ MUSTER_URL: fake.url });
  t.after(async () => {
    await consoleServer.stop();
    await fake.close();
  });

  await t.test('instance reports connection, version and safe config summary', async () => {
    const { status, data } = await jsonFetch(`${consoleServer.base}/api/instance`);
    assert.equal(status, 200);
    assert.equal(data.connected, true);
    assert.equal(data.version, 'v5.68.0-fake');
    assert.equal(data.config.mode, 'filesystem');
    assert.equal(data.config.oauthServer, false);
    assert.equal(data.endpoint, fake.url);
    const packageVersion = JSON.parse(readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version;
    assert.equal(data.console.version, packageVersion);
  });

  await t.test('servers list, detail merges runtime fields, and static assets are served', async () => {
    const list = await jsonFetch(`${consoleServer.base}/api/servers`);
    assert.equal(list.status, 200);
    assert.equal(list.data.servers.length, 1);
    assert.equal(list.data.servers[0].name, 'files');

    const detail = await jsonFetch(`${consoleServer.base}/api/servers/files`);
    assert.equal(detail.status, 200);
    assert.equal(detail.data.server.toolsCount, 18);
    assert.equal(detail.data.server.env.API_KEY, '••••••••');
    assert.equal(detail.data.server.env.LOG_LEVEL, 'debug');
    assert.equal(detail.data.auth.status, 'connected');

    const index = await fetch(`${consoleServer.base}/`);
    assert.equal(index.status, 200);
    assert.match(await index.text(), /muster console/);
    assert.match(index.headers.get('content-security-policy') || '', /default-src 'self'/);

    const missingAsset = await fetch(`${consoleServer.base}/missing.css`);
    assert.equal(missingAsset.status, 404);

    const fallback = await fetch(`${consoleServer.base}/some/client/route`);
    assert.equal(fallback.status, 200);
    assert.match(await fallback.text(), /muster console/);
  });

  await t.test('server lifecycle: create, validate errors, update, connect, approval, start, delete', async () => {
    const invalid = await jsonFetch(`${consoleServer.base}/api/servers`, {
      method: 'POST',
      body: { name: 'bad', type: 'stdio' },
    });
    assert.equal(invalid.status, 400);
    assert.match(invalid.data.error, /command is required/);

    const created = await jsonFetch(`${consoleServer.base}/api/servers`, {
      method: 'POST',
      body: {
        name: 'remote',
        type: 'streamable-http',
        url: 'https://example.com/mcp',
        displayName: 'Remote',
        description: 'A remote server',
        tags: ['demo', 'remote'],
        preset: 'allow-all',
        timeout: 20,
        headers: { Authorization: 'Bearer topsecret', 'X-Api-Version': '2026-01-01' },
      },
    });
    assert.equal(created.status, 200);
    assert.match(created.data.message, /created successfully/);

    const maskedRemote = await jsonFetch(`${consoleServer.base}/api/servers/remote`);
    assert.equal(maskedRemote.data.server.headers.Authorization, '••••••••');
    assert.equal(maskedRemote.data.server.headers['X-Api-Version'], '2026-01-01');

    const updated = await jsonFetch(`${consoleServer.base}/api/servers/remote`, {
      method: 'PATCH',
      body: { displayName: 'Remote 2', description: 'Updated', tags: ['demo'], autoStart: true },
    });
    assert.equal(updated.status, 200);

    const connected = await jsonFetch(`${consoleServer.base}/api/servers/remote/connect`, {
      method: 'POST',
      body: {
        type: 'streamable-http',
        url: 'https://example.com/mcp2',
        headers: { Authorization: '••••••••', 'X-Test': 'yes' },
      },
    });
    assert.equal(connected.status, 200);

    const connectedStdio = await jsonFetch(`${consoleServer.base}/api/servers/files/connect`, {
      method: 'POST',
      body: {
        type: 'stdio',
        command: 'npx',
        args: ['-y', 'server'],
        env: { API_KEY: '••••••••', LOG_LEVEL: 'info' },
      },
    });
    assert.equal(connectedStdio.status, 200);

    const approval = await jsonFetch(`${consoleServer.base}/api/servers/remote/approval`, {
      method: 'POST',
      body: { approval: { rule: 'Ask', tools: { read: 'Allow', write: 'Block' } } },
    });
    assert.equal(approval.status, 200);
    assert.equal(approval.data.approval.tools.write, 'Block');

    const badApproval = await jsonFetch(`${consoleServer.base}/api/servers/remote/approval`, {
      method: 'POST',
      body: {},
    });
    assert.equal(badApproval.status, 400);

    const started = await jsonFetch(`${consoleServer.base}/api/servers/remote/start`, { method: 'POST' });
    assert.equal(started.status, 200);
    assert.match(started.data.message, /Started|started|Successfully/);

    const afterStart = await jsonFetch(`${consoleServer.base}/api/servers/remote`);
    assert.equal(afterStart.data.server.displayName, 'Remote 2');
    assert.equal(afterStart.data.server.url, 'https://example.com/mcp2');
    assert.equal(afterStart.data.server.state, 'Running');

    const removed = await jsonFetch(`${consoleServer.base}/api/servers/remote`, { method: 'DELETE' });
    assert.equal(removed.status, 200);
    const gone = await jsonFetch(`${consoleServer.base}/api/servers/remote`);
    assert.equal(gone.status, 502);
    assert.match(gone.data.error, /not found/);
  });

  await t.test('detect reads an SSE response', async () => {
    const detected = await jsonFetch(`${consoleServer.base}/api/servers/detect`, {
      method: 'POST',
      body: { url: 'http://localhost:8090/mcp' },
    });
    assert.equal(detected.status, 200);
    assert.equal(detected.data.transport, 'streamable-http');
    assert.equal(detected.data.serverName, 'fake-mcp');
  });

  await t.test('workflows, executions fallback and execution detail', async () => {
    const workflows = await jsonFetch(`${consoleServer.base}/api/workflows`);
    assert.equal(workflows.data.workflows[0].name, 'list-dir');

    const workflow = await jsonFetch(`${consoleServer.base}/api/workflows/list-dir`);
    assert.equal(workflow.data.workflow.name, 'list-dir');
    assert.match(workflow.data.yaml, /steps:/);

    const executions = await jsonFetch(`${consoleServer.base}/api/executions`);
    assert.equal(executions.status, 200);
    assert.equal(executions.data.executions[0].id, 'run-1234567890abcdef');
    assert.equal(executions.data.executions[0].workflow, 'list-dir');

    const detail = await jsonFetch(`${consoleServer.base}/api/executions/run-1234567890abcdef`);
    assert.equal(detail.status, 200);
    assert.equal(detail.data.execution.steps[0].stepId, 'listing');
    assert.equal(detail.data.execution.input.path, '/tmp');
  });

  await t.test('catalogue tools, describe, events, services, auth', async () => {
    const all = await jsonFetch(`${consoleServer.base}/api/tools?limit=5`);
    assert.equal(all.data.tools.length, 1);
    assert.equal(all.data.totalTools, 2);

    const filtered = await jsonFetch(`${consoleServer.base}/api/tools?q=directory&limit=5`);
    assert.equal(filtered.data.filteredCount, 1);

    const tool = await jsonFetch(`${consoleServer.base}/api/tools/x_files_list_directory`);
    assert.equal(tool.data.title, 'List Directory');
    assert.equal(tool.data.inputSchema.properties.path.type, 'string');

    const events = await jsonFetch(`${consoleServer.base}/api/events?limit=10`);
    assert.equal(events.data.events[0].reason, 'MCPServerUpdated');

    const services = await jsonFetch(`${consoleServer.base}/api/services`);
    assert.equal(services.data.services[0].name, 'mcp-aggregator');

    const auth = await jsonFetch(`${consoleServer.base}/api/auth`);
    assert.equal(auth.data.servers[0].name, 'files');
  });

  await t.test('cross-origin mutations are refused', async () => {
    const refused = await jsonFetch(`${consoleServer.base}/api/servers`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example' },
      body: { name: 'x', type: 'streamable-http', url: 'https://example.com/mcp' },
    });
    assert.equal(refused.status, 403);
    assert.match(refused.data.error, /Cross-origin/);
  });
});

test('console reports a missing token clearly and works with MUSTER_TOKEN', async (t) => {
  const fake = await startFakeMuster({ requireToken: 's3cret' });

  const withoutToken = await startConsole({ MUSTER_URL: fake.url });
  const instance = await jsonFetch(`${withoutToken.base}/api/instance`);
  assert.equal(instance.data.connected, false);
  assert.match(instance.data.error, /MUSTER_TOKEN/);
  const servers = await jsonFetch(`${withoutToken.base}/api/servers`);
  assert.equal(servers.status, 502);
  assert.match(servers.data.error, /MUSTER_TOKEN/);
  await withoutToken.stop();

  const withToken = await startConsole({ MUSTER_URL: fake.url, MUSTER_TOKEN: 's3cret' });
  const okInstance = await jsonFetch(`${withToken.base}/api/instance`);
  assert.equal(okInstance.data.connected, true);
  const okServers = await jsonFetch(`${withToken.base}/api/servers`);
  assert.equal(okServers.status, 200);
  assert.equal(okServers.data.servers[0].name, 'files');
  await withToken.stop();

  const tokenDir = mkdtempSync(path.join(os.tmpdir(), 'muster-console-token-'));
  const tokenFile = path.join(tokenDir, 'token');
  writeFileSync(tokenFile, 's3cret\n');
  const withTokenFile = await startConsole({ MUSTER_URL: fake.url, MUSTER_TOKEN_FILE: tokenFile });
  t.after(async () => {
    await withTokenFile.stop();
    rmSync(tokenDir, { recursive: true, force: true });
    await fake.close();
  });
  const fileInstance = await jsonFetch(`${withTokenFile.base}/api/instance`);
  assert.equal(fileInstance.data.connected, true);
});
