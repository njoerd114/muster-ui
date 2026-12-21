#!/usr/bin/env node
// muster console — a small web UI for managing a muster instance.
// It speaks to muster the way every other client does: MCP over streamable HTTP
// on /mcp, through the meta-tools and muster's core_* management tools. There is
// no separate REST API to depend on and no code shared with muster itself.

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const VERSION = JSON.parse(readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version;
const PROTOCOL_VERSION = '2025-11-25';

const config = {
  host: process.env.HOST || '127.0.0.1',
  port: Number(process.env.PORT || 8080),
  musterUrl: process.env.MUSTER_URL || 'http://localhost:8090/mcp',
  musterToken: loadToken(),
  timeoutMs: Number(process.env.MUSTER_TIMEOUT_MS || 60000),
};

function loadToken() {
  if (process.env.MUSTER_TOKEN) return process.env.MUSTER_TOKEN.trim();
  if (process.env.MUSTER_TOKEN_FILE) {
    try {
      return readFileSync(process.env.MUSTER_TOKEN_FILE, 'utf8').trim();
    } catch (err) {
      console.error(`muster console: cannot read MUSTER_TOKEN_FILE: ${err.message}`);
      process.exit(1);
    }
  }
  return '';
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ── MCP client ───────────────────────────────────────────────────────────────

function textOf(result) {
  if (!result) return '';
  if (typeof result === 'string') return result;
  if (Array.isArray(result.content)) {
    return result.content
      .filter((c) => c && c.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text)
      .join('\n');
  }
  return '';
}

function parseRpcBody(text, contentType, id) {
  if (!text) return null;
  if (contentType.includes('text/event-stream')) {
    let last = null;
    for (const block of text.split(/\r?\n\r?\n/)) {
      const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).replace(/^ /, ''))
        .join('\n');
      if (!data) continue;
      try {
        const message = JSON.parse(data);
        if (message && message.id === id) return message;
        last = message;
      } catch {
        // ignore keep-alives and partial frames
      }
    }
    return last;
  }
  return JSON.parse(text);
}

// muster wraps core tool results in an envelope: {isError, content:[{text}], tool}.
// Meta-tools answer with plain JSON text. Unwrap both into a JS value.
function parseToolPayload(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return { message: text };
  }
  if (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof value.isError === 'boolean' &&
    Array.isArray(value.content)
  ) {
    if (value.isError) throw new Error(textOf(value) || 'Tool call failed');
    return parseToolPayload(textOf(value));
  }
  return value;
}

function unwrapResult(result) {
  const text = textOf(result);
  let parsed;
  let isJson = false;
  try {
    parsed = JSON.parse(text);
    isJson = true;
  } catch {
    // plain-text answer
  }
  if (
    isJson &&
    parsed &&
    typeof parsed === 'object' &&
    typeof parsed.isError === 'boolean' &&
    Array.isArray(parsed.content)
  ) {
    if (parsed.isError) throw new Error(textOf(parsed) || 'Tool call failed');
    return parseToolPayload(textOf(parsed));
  }
  if (result && result.isError) throw new Error(text || 'Tool call failed');
  if (isJson) return parsed;
  return { message: text };
}

class MusterClient {
  constructor({ url, token, timeoutMs }) {
    this.url = url;
    this.token = token;
    this.timeoutMs = timeoutMs;
    this.sessionId = null;
    this.initialized = false;
    this.serverInfo = null;
    this.protocolVersion = PROTOCOL_VERSION;
    this.initPromise = null;
    this.nextId = 0;
  }

  async #post(body, { withSession = true, notification = false } = {}) {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (withSession && this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;
    if (this.initialized) headers['MCP-Protocol-Version'] = this.protocolVersion;
    if (this.token) headers.Authorization = `Bearer ${this.token}`;

    let res;
    try {
      res = await fetch(this.url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const cause = err?.cause;
      const reason =
        cause?.code ||
        (Array.isArray(cause?.errors) && cause.errors[0]?.code) ||
        cause?.message ||
        err?.name ||
        'network error';
      throw new Error(`Could not reach muster at ${displayEndpoint(this.url)} (${reason}).`);
    }

    const text = await res.text();
    const sessionId = res.headers.get('mcp-session-id');

    if (res.status === 401 || res.status === 403) {
      const hint = this.token
        ? 'The configured token was rejected; check MUSTER_TOKEN.'
        : 'Set MUSTER_TOKEN (or MUSTER_TOKEN_FILE) to a token muster accepts.';
      throw new Error(`muster answered HTTP ${res.status}. ${hint}`);
    }
    if (res.status === 404 && withSession && this.initialized && /session/i.test(text)) {
      const err = new Error('MCP session expired');
      err.code = 'session_expired';
      throw err;
    }
    if (!res.ok) {
      const detail = text.trim().slice(0, 500);
      throw new Error(`muster answered HTTP ${res.status}${detail ? `: ${detail}` : ''}.`);
    }
    if (notification || res.status === 202 || res.status === 204) {
      return { message: null, sessionId };
    }
    let message;
    try {
      message = parseRpcBody(text, res.headers.get('content-type') || '', body.id);
    } catch {
      throw new Error('muster returned a response the console could not parse.');
    }
    return { message, sessionId };
  }

  #reset() {
    this.sessionId = null;
    this.initialized = false;
  }

  async ensureSession() {
    if (this.initialized) return;
    if (!this.initPromise) {
      this.initPromise = this.#initialize().finally(() => {
        this.initPromise = null;
      });
    }
    await this.initPromise;
  }

  async #initialize() {
    const id = ++this.nextId;
    const { message, sessionId } = await this.#post(
      {
        jsonrpc: '2.0',
        id,
        method: 'initialize',
        params: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'muster-console', version: VERSION },
        },
      },
      { withSession: false },
    );
    if (message?.error) throw new Error(message.error.message || 'muster refused initialize.');
    this.sessionId = sessionId || null;
    this.serverInfo = message?.result?.serverInfo || null;
    this.protocolVersion = message?.result?.protocolVersion || PROTOCOL_VERSION;
    this.initialized = true;
    await this.#post(
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { notification: true },
    ).catch(() => {});
  }

  async rpc(method, params) {
    await this.ensureSession();
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const id = ++this.nextId;
        const { message } = await this.#post({ jsonrpc: '2.0', id, method, params });
        if (message?.error) throw new Error(message.error.message || 'muster returned an RPC error.');
        return message?.result;
      } catch (err) {
        if (attempt === 0 && err.code === 'session_expired') {
          this.#reset();
          await this.ensureSession();
          continue;
        }
        throw err;
      }
    }
    throw new Error('muster request failed.');
  }

  // Call one of muster's own core_* tools through the call_tool meta-tool.
  async callCore(name, args = {}) {
    const result = await this.rpc('tools/call', {
      name: 'call_tool',
      arguments: { name, arguments: args },
    });
    return unwrapResult(result);
  }

  // Call a meta-tool directly (list_tools, filter_tools, describe_tool, ...).
  async callMeta(name, args = {}) {
    const result = await this.rpc('tools/call', { name, arguments: args });
    return unwrapResult(result);
  }
}

function displayEndpoint(raw) {
  try {
    const url = new URL(raw);
    url.username = '';
    url.password = '';
    return url.toString();
  } catch {
    return raw;
  }
}

const client = new MusterClient({
  url: config.musterUrl,
  token: config.musterToken,
  timeoutMs: config.timeoutMs,
});

// ── helpers for turning tool answers into UI shapes ─────────────────────────

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value && Array.isArray(value.items)) return value.items;
  return [];
}

function isToolNotFound(err) {
  return /not found|unknown tool|tool .*not available/i.test(err?.message || '');
}

function normalizeExecutionSummary(raw) {
  if (!raw || typeof raw !== 'object') return raw;
  return {
    id: raw.execution_id || raw.run_id || raw.id || '',
    workflow: raw.workflow_name || raw.workflow || '',
    status: raw.status || '',
    startedAt: raw.started_at || raw.startedAt || null,
    completedAt: raw.completed_at || raw.ended_at || raw.completedAt || null,
    durationMs: Number.isFinite(raw.duration_ms) ? raw.duration_ms : (raw.durationMs ?? null),
    stepCount: Number.isFinite(raw.step_count) ? raw.step_count : (raw.stepCount ?? null),
    error: raw.error ?? null,
  };
}

function normalizeStep(raw) {
  if (!raw || typeof raw !== 'object') return raw;
  return {
    stepId: raw.step_id || raw.stepId || raw.id || '',
    tool: raw.tool || '',
    status: raw.status || '',
    startedAt: raw.started_at || raw.startedAt || null,
    completedAt: raw.completed_at || raw.ended_at || raw.completedAt || null,
    durationMs: Number.isFinite(raw.duration_ms) ? raw.duration_ms : (raw.durationMs ?? null),
    input: raw.input ?? null,
    result: raw.result ?? null,
    error: raw.error ?? null,
    storedAs: raw.stored_as || raw.storedAs || null,
    allowFailure: raw.allow_failure ?? raw.allowFailure ?? null,
  };
}

function normalizeExecutionDetail(raw) {
  if (!raw || typeof raw !== 'object') return raw;
  const base = normalizeExecutionSummary(raw);
  return {
    ...base,
    input: raw.input ?? null,
    result: raw.result ?? null,
    steps: asArray(raw.steps).map(normalizeStep),
    truncated: Boolean(raw.truncated),
  };
}

// ── API handlers ────────────────────────────────────────────────────────────

async function apiInstance() {
  let connected = false;
  let error = null;
  try {
    await client.ensureSession();
    connected = true;
  } catch (err) {
    error = err.message;
  }
  let summary = {
    mode: null,
    namespace: null,
    host: null,
    port: null,
    transport: null,
    oauthServer: false,
    oauthClient: false,
    oauthProvider: null,
    storage: null,
  };
  if (connected) {
    try {
      const cfg = await client.callCore('core_config_get');
      const agg = cfg?.Aggregator || cfg?.aggregator || {};
      const oauth = agg.OAuth || agg.oauth || {};
      const oauthServer = oauth.Server || oauth.server || {};
      const oauthClient = oauth.MCPClient || oauth.mcpClient || {};
      summary = {
        mode: cfg?.Kubernetes ? 'kubernetes' : 'filesystem',
        namespace: cfg?.Namespace || cfg?.namespace || null,
        host: agg.Host ?? agg.host ?? null,
        port: agg.Port ?? agg.port ?? null,
        transport: agg.Transport ?? agg.transport ?? null,
        oauthServer: Boolean(oauthServer.Enabled ?? oauthServer.enabled),
        oauthClient: Boolean(oauthClient.Enabled ?? oauthClient.enabled),
        oauthProvider: oauthServer.Provider || oauthServer.provider || null,
        storage: oauthServer.Storage?.Type || oauthServer.storage?.type || null,
      };
    } catch (err) {
      if (!error) error = err.message;
    }
  }
  return {
    endpoint: displayEndpoint(config.musterUrl),
    connected,
    error,
    serverName: client.serverInfo?.name || null,
    version: client.serverInfo?.version || null,
    protocolVersion: client.initialized ? client.protocolVersion : null,
    config: summary,
    console: { version: VERSION },
  };
}

const REDACTED = '••••••••';
const SECRET_HEADER_NAME = /^(authorization|proxy-authorization|cookie|x-api-key)$/i;
const SECRET_VALUE_NAME = /(secret|token|password|passwd|api[-_]?key|credential|authorization)/i;

function isSecretKey(kind, key) {
  if (kind === 'headers') return SECRET_HEADER_NAME.test(key) || SECRET_VALUE_NAME.test(key);
  return SECRET_VALUE_NAME.test(key);
}

function maskMap(map, kind) {
  if (!map || typeof map !== 'object') return map;
  const out = {};
  for (const [key, value] of Object.entries(map)) {
    out[key] = isSecretKey(kind, key) ? REDACTED : value;
  }
  return out;
}

// core_mcpserver_get returns env and header values in clear text, including
// Authorization tokens. Mask secret-looking values before they reach a browser.
function redactServer(server) {
  if (!server || typeof server !== 'object') return server;
  const out = { ...server };
  if (out.env) out.env = maskMap(out.env, 'env');
  if (out.headers) out.headers = maskMap(out.headers, 'headers');
  return out;
}

// Put the real value back when the form still carries a masked placeholder, so
// saving the connection form without touching a secret keeps it.
function restoreMasked(submitted, existing) {
  const out = {};
  for (const [key, value] of Object.entries(submitted || {})) {
    if (value === REDACTED) {
      if (existing && typeof existing[key] === 'string') out[key] = existing[key];
    } else {
      out[key] = value;
    }
  }
  return out;
}

async function apiServers() {
  const [list, auth] = await Promise.all([
    client.callCore('core_mcpserver_list', { verbose: true }),
    client.callCore('core_auth_status').catch(() => null),
  ]);
  const servers = asArray(list?.mcpServers).map(redactServer);
  return {
    servers,
    mode: list?.mode || null,
    governance: list?.governance || null,
    total: list?.total ?? servers.length,
    auth: asArray(auth?.servers),
  };
}

async function apiServer(name) {
  const [server, list, auth] = await Promise.all([
    client.callCore('core_mcpserver_get', { name }),
    client.callCore('core_mcpserver_list', { verbose: true }).catch(() => null),
    client.callCore('core_auth_status').catch(() => null),
  ]);
  const listed = asArray(list?.mcpServers).find((s) => s.name === name);
  const merged = { ...(listed || {}), ...server };
  if (listed) {
    for (const [key, value] of Object.entries(listed)) {
      if (merged[key] === undefined || merged[key] === null || merged[key] === '') merged[key] = value;
    }
  }
  const entry = asArray(auth?.servers).find((s) => s.name === name) || null;
  return { server: redactServer(merged), auth: entry };
}

function cleanString(value, max = 4096) {
  if (typeof value !== 'string') return undefined;
  return value.slice(0, max);
}

function cleanStringMap(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const out = {};
  for (const [k, v] of Object.entries(value).slice(0, 100)) {
    const key = String(k).trim();
    if (!key || typeof v !== 'string') continue;
    out[key.slice(0, 256)] = v;
  }
  return out;
}

function cleanStringList(value) {
  if (!Array.isArray(value)) return undefined;
  return value
    .filter((v) => typeof v === 'string')
    .map((v) => v.trim())
    .filter(Boolean)
    .slice(0, 200);
}

function cleanTags(value) {
  const tags = cleanStringList(value);
  if (tags === undefined) return undefined;
  return tags.slice(0, 50);
}

const SERVER_TYPES = new Set(['stdio', 'streamable-http', 'sse']);

function connectionFields(body, type) {
  const out = { type };
  if (type === 'stdio') {
    const command = cleanString(body.command, 1024);
    if (command !== undefined) out.command = command.trim();
    const args = cleanStringList(body.args);
    if (args !== undefined) out.args = args;
    const env = cleanStringMap(body.env);
    if (env !== undefined) out.env = env;
  } else {
    const url = cleanString(body.url, 2048);
    if (url !== undefined) out.url = url.trim();
    const headers = cleanStringMap(body.headers);
    if (headers !== undefined) out.headers = headers;
  }
  const toolPrefix = cleanString(body.toolPrefix, 128);
  if (toolPrefix !== undefined) out.toolPrefix = toolPrefix.trim();
  return out;
}

async function apiCreateServer(body) {
  const name = cleanString(body.name, 253)?.trim();
  if (!name) throw new HttpError(400, 'name is required.');
  const type = cleanString(body.type, 32);
  if (!SERVER_TYPES.has(type)) throw new HttpError(400, 'type must be stdio, streamable-http or sse.');
  const args = { name, ...connectionFields(body, type) };
  if (type === 'stdio' && !args.command) throw new HttpError(400, 'command is required for a stdio server.');
  if (type !== 'stdio' && !args.url) throw new HttpError(400, 'url is required for a remote server.');

  const displayName = cleanString(body.displayName, 200);
  if (displayName !== undefined && displayName.trim()) args.displayName = displayName.trim();
  const description = cleanString(body.description, 2000);
  if (description !== undefined && description.trim()) args.description = description.trim();
  const tags = cleanTags(body.tags);
  if (tags !== undefined && tags.length) args.tags = tags;
  if (typeof body.autoStart === 'boolean') args.autoStart = body.autoStart;
  if (Number.isInteger(body.timeout) && body.timeout > 0) args.timeout = body.timeout;
  args.preset = ['recommended', 'allow-all', 'ask-all'].includes(body.preset)
    ? body.preset
    : 'recommended';

  return client.callCore('core_mcpserver_create', args);
}

async function apiUpdateServer(name, body) {
  const args = { name };
  const displayName = cleanString(body.displayName, 200);
  if (displayName !== undefined) args.displayName = displayName.trim();
  const description = cleanString(body.description, 2000);
  if (description !== undefined) args.description = description.trim();
  const tags = cleanTags(body.tags);
  if (tags !== undefined) args.tags = tags;
  if (typeof body.autoStart === 'boolean') args.autoStart = body.autoStart;
  if (Number.isInteger(body.timeout) && body.timeout > 0) args.timeout = body.timeout;
  if (typeof body.suspended === 'boolean') args.suspended = body.suspended;
  return client.callCore('core_mcpserver_update', args);
}

async function apiConnectServer(name, body) {
  const type = cleanString(body.type, 32);
  if (!SERVER_TYPES.has(type)) throw new HttpError(400, 'type must be stdio, streamable-http or sse.');
  const args = { name, ...connectionFields(body, type) };
  if (type === 'stdio' && !args.command) throw new HttpError(400, 'command is required for a stdio server.');
  if (type !== 'stdio' && !args.url) throw new HttpError(400, 'url is required for a remote server.');
  if (args.env || args.headers) {
    const existing = await client.callCore('core_mcpserver_get', { name }).catch(() => null);
    if (args.env) args.env = restoreMasked(args.env, existing?.env);
    if (args.headers) args.headers = restoreMasked(args.headers, existing?.headers);
  }
  return client.callCore('core_mcpserver_connect', args);
}

async function apiSetApproval(name, body) {
  if (['recommended', 'allow-all', 'ask-all'].includes(body.preset)) {
    return client.callCore('core_mcpserver_set_approval', { name, preset: body.preset });
  }
  if (body.approval && typeof body.approval === 'object') {
    return client.callCore('core_mcpserver_set_approval', { name, approval: body.approval });
  }
  if (['Allow', 'Ask', 'Block'].includes(body.rule)) {
    return client.callCore('core_mcpserver_set_approval', { name, approval: { rule: body.rule } });
  }
  throw new HttpError(400, 'Provide a preset (recommended, allow-all, ask-all), an approval object, or a rule.');
}

async function apiServerAction(name, action) {
  if (!['start', 'stop', 'restart'].includes(action)) throw new HttpError(404, 'Unknown action.');
  return client.callCore(`core_service_${action}`, { name });
}

async function apiDetect(body) {
  const url = cleanString(body.url, 2048)?.trim();
  if (!url) throw new HttpError(400, 'url is required.');
  const args = { url };
  const headers = cleanStringMap(body.headers);
  if (headers) args.headers = headers;
  if (Number.isInteger(body.timeout) && body.timeout > 0 && body.timeout <= 60) args.timeout = body.timeout;
  return client.callCore('core_mcpserver_detect', args);
}

async function apiWorkflows() {
  const res = await client.callCore('core_workflow_list');
  return { workflows: asArray(res?.workflows) };
}

async function apiWorkflow(name) {
  const res = await client.callCore('core_workflow_get', { name });
  if (res && res.workflow) return { workflow: res.workflow, yaml: res.yaml || null };
  return { workflow: res, yaml: res?.yaml || null };
}

async function apiExecutions(query) {
  const limit = clampInt(query.get('limit'), 50, 1, 200);
  const offset = clampInt(query.get('offset'), 0, 0, 100000);
  const workflowName = query.get('workflow_name') || undefined;
  const status = query.get('status') || undefined;

  const oldArgs = { limit, offset };
  if (workflowName) oldArgs.workflow_name = workflowName;
  if (status) oldArgs.status = status;

  let raw;
  let modern = false;
  try {
    raw = await client.callCore('core_workflow_execution_list', oldArgs);
  } catch (err) {
    if (!isToolNotFound(err)) throw err;
    const newArgs = { limit };
    if (workflowName) newArgs.workflow_name = workflowName;
    if (status) newArgs.status = status;
    raw = await client.callCore('core_workflow_run_list', newArgs);
    modern = true;
  }
  const list = modern ? asArray(raw?.runs) : asArray(raw?.executions);
  return {
    executions: list.map(normalizeExecutionSummary),
    total: modern ? null : (raw?.total ?? list.length),
    limit: modern ? limit : (raw?.limit ?? limit),
    offset: modern ? 0 : (raw?.offset ?? offset),
    hasMore: modern ? Boolean(raw?.next_cursor) : Boolean(raw?.has_more),
    nextCursor: modern ? (raw?.next_cursor || null) : null,
  };
}

async function apiExecution(id) {
  let raw;
  try {
    raw = await client.callCore('core_workflow_execution_get', {
      execution_id: id,
      include_steps: true,
    });
  } catch (err) {
    if (!isToolNotFound(err)) throw err;
    raw = await client.callCore('core_workflow_run_get', { run_id: id, include_steps: true });
  }
  const detail = normalizeExecutionDetail(raw?.execution || raw);
  return { execution: detail };
}

async function apiTools(query) {
  const q = (query.get('q') || '').trim();
  const limit = clampInt(query.get('limit'), 50, 1, 200);
  const offset = clampInt(query.get('offset'), 0, 0, 100000);
  let res;
  if (q) {
    const args = { limit, offset };
    if (q.includes('*')) args.pattern = q;
    else args.query = q;
    res = await client.callMeta('filter_tools', args);
  } else {
    res = await client.callMeta('list_tools', { limit, offset });
  }
  return {
    tools: asArray(res?.tools),
    totalTools: res?.total_tools ?? null,
    filteredCount: res?.filtered_count ?? null,
    total: res?.total ?? null,
    truncated: Boolean(res?.truncated),
    filters: res?.filters ?? null,
    toolset: res?.toolset ?? null,
    serversRequiringAuth: asArray(res?.servers_requiring_auth),
  };
}

async function apiTool(name) {
  return client.callMeta('describe_tool', { name });
}

async function apiEvents(query) {
  const limit = clampInt(query.get('limit'), 50, 1, 200);
  const args = { limit };
  const resourceType = query.get('resourceType');
  if (resourceType) args.resourceType = resourceType;
  const res = await client.callCore('core_events', args);
  return { events: asArray(res?.events ?? res) };
}

async function apiServices() {
  const res = await client.callCore('core_service_list');
  return { services: asArray(res?.services) };
}

async function apiAuth() {
  const res = await client.callCore('core_auth_status');
  return { servers: asArray(res?.servers) };
}

function clampInt(value, fallback, min, max) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

// ── HTTP plumbing ───────────────────────────────────────────────────────────

const routes = [
  ['GET', /^\/api\/instance$/, () => apiInstance()],
  ['GET', /^\/api\/servers$/, () => apiServers()],
  ['POST', /^\/api\/servers$/, (m, req, body) => apiCreateServer(body)],
  ['POST', /^\/api\/servers\/detect$/, (m, req, body) => apiDetect(body)],
  ['GET', /^\/api\/servers\/([^/]+)$/, (m) => apiServer(decodeURIComponent(m[1]))],
  ['PATCH', /^\/api\/servers\/([^/]+)$/, (m, req, body) => apiUpdateServer(decodeURIComponent(m[1]), body)],
  ['DELETE', /^\/api\/servers\/([^/]+)$/, (m) => client.callCore('core_mcpserver_delete', { name: decodeURIComponent(m[1]) })],
  ['POST', /^\/api\/servers\/([^/]+)\/connect$/, (m, req, body) => apiConnectServer(decodeURIComponent(m[1]), body)],
  ['POST', /^\/api\/servers\/([^/]+)\/approval$/, (m, req, body) => apiSetApproval(decodeURIComponent(m[1]), body)],
  ['POST', /^\/api\/servers\/([^/]+)\/(start|stop|restart)$/, (m) => apiServerAction(decodeURIComponent(m[1]), m[2])],
  ['GET', /^\/api\/workflows$/, () => apiWorkflows()],
  ['GET', /^\/api\/workflows\/([^/]+)$/, (m) => apiWorkflow(decodeURIComponent(m[1]))],
  ['GET', /^\/api\/executions$/, (m, req) => apiExecutions(new URL(req.url, 'http://local').searchParams)],
  ['GET', /^\/api\/executions\/([^/]+)$/, (m) => apiExecution(decodeURIComponent(m[1]))],
  ['GET', /^\/api\/tools$/, (m, req) => apiTools(new URL(req.url, 'http://local').searchParams)],
  ['GET', /^\/api\/tools\/([^/]+)$/, (m) => apiTool(decodeURIComponent(m[1]))],
  ['GET', /^\/api\/events$/, (m, req) => apiEvents(new URL(req.url, 'http://local').searchParams)],
  ['GET', /^\/api\/services$/, () => apiServices()],
  ['GET', /^\/api\/auth$/, () => apiAuth()],
];

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new HttpError(413, 'Request body is too large.');
    chunks.push(chunk);
  }
  if (!size) return {};
  let parsed;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Request body must be valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'Request body must be a JSON object.');
  }
  return parsed;
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

async function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  let filePath = path.resolve(PUBLIC_DIR, `.${rel}`);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403, SECURITY_HEADERS);
    res.end('Forbidden');
    return;
  }
  let data;
  try {
    data = await readFile(filePath);
  } catch {
    if (path.extname(rel)) {
      res.writeHead(404, SECURITY_HEADERS);
      res.end('Not found');
      return;
    }
    // SPA fallback: unknown routes serve the shell.
    filePath = path.join(PUBLIC_DIR, 'index.html');
    try {
      data = await readFile(filePath);
    } catch {
      res.writeHead(500, SECURITY_HEADERS);
      res.end('UI assets are missing');
      return;
    }
    rel = '/index.html';
  }
  const ext = path.extname(filePath).toLowerCase();
  const cache = ext === '.woff2' ? 'public, max-age=86400' : 'no-cache';
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'Content-Type': CONTENT_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': cache,
  });
  res.end(data);
}

async function handleRequest(req, res) {
  const url = new URL(req.url, 'http://local');
  const pathname = url.pathname;

  if (req.method === 'GET' && (pathname === '/healthz' || pathname === '/readyz')) {
    sendJson(res, 200, { status: 'ok' });
    return;
  }

  if (pathname.startsWith('/api/')) {
    const mutating = req.method !== 'GET' && req.method !== 'HEAD';
    if (mutating && !sameOrigin(req)) {
      sendJson(res, 403, { error: 'Cross-origin requests are not allowed.' });
      return;
    }
    for (const [method, pattern, handler] of routes) {
      if (method !== req.method) continue;
      const match = pathname.match(pattern);
      if (!match) continue;
      try {
        const body = mutating ? await readJsonBody(req) : {};
        const result = await handler(match, req, body);
        sendJson(res, 200, result ?? { ok: true });
      } catch (err) {
        if (err instanceof HttpError) {
          sendJson(res, err.status, { error: err.message });
        } else {
          const message = err?.message || 'Unexpected error';
          sendJson(res, 502, { error: message });
        }
      }
      return;
    }
    sendJson(res, 404, { error: 'Not found' });
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { ...SECURITY_HEADERS, Allow: 'GET, HEAD' });
    res.end('Method not allowed');
    return;
  }
  await serveStatic(req, res, pathname);
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    console.error('muster console: request failed:', err?.message || err);
    if (!res.headersSent) {
      res.writeHead(500, { ...SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    }
    res.end('Internal server error');
  });
});

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  server.listen(config.port, config.host, () => {
    console.log(
      `muster console ${VERSION} on http://${config.host}:${config.port} → muster ${displayEndpoint(config.musterUrl)}`,
    );
  });

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      server.close(() => process.exit(0));
    });
  }
}

export {
  parseRpcBody,
  parseToolPayload,
  unwrapResult,
  normalizeExecutionSummary,
  normalizeExecutionDetail,
  redactServer,
  restoreMasked,
  MusterClient,
};
