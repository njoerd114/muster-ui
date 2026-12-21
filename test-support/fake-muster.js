// A small fake muster MCP server used by the integration and browser tests.
// It speaks MCP Streamable HTTP and answers the core_* and meta-tools the console calls.

import http from "node:http";


function readAll(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

export function startFakeMuster({ requireToken = '' } = {}) {
  const servers = new Map([
    [
      'files',
      {
        name: 'files',
        namespace: 'default',
        type: 'stdio',
        command: 'npx',
        args: ['-y', 'server'],
        env: { API_KEY: 'secret123', LOG_LEVEL: 'debug' },
        displayName: 'Files & tmp',
        description: 'Local filesystem tools',
        tags: ['local'],
        autoStart: false,
        state: 'Running',
        protocolVersion: '2026-07-28',
        lastAttempt: '2026-12-21T12:00:00Z',
        toolsCount: 18,
        sessionStatus: 'connected',
        approval: { rule: 'Ask' },
      },
    ],
  ]);
  const workflows = [
    {
      name: 'list-dir',
      description: 'List a directory',
      available: true,
      args: { path: { type: 'string', required: true, description: 'The directory to list.' } },
      steps: [
        { id: 'listing', tool: 'x_files_list_directory', args: { path: '{{ .input.path }}' }, output: true },
      ],
      output: { entries: '{{ .results.listing }}' },
    },
  ];
  const events = [
    {
      message: 'MCPServer files updated',
      namespace: 'default',
      reason: 'MCPServerUpdated',
      resource_name: 'files',
      resource_type: 'MCPServer',
      timestamp: '2026-12-21 12:00:00',
      type: 'Normal',
    },
  ];
  let sessionCounter = 0;

  const textResult = (text) => ({ content: [{ type: 'text', text }] });
  const envelope = (value) => {
    const inner = typeof value === 'string' ? value : JSON.stringify(value);
    return textResult(JSON.stringify({ isError: false, content: [{ type: 'text', text: inner }], tool: { name: 'x' } }));
  };
  const toolError = (message) => ({
    content: [
      {
        type: 'text',
        text: JSON.stringify({ isError: true, content: [{ type: 'text', text: message }], tool: { name: 'x' } }),
      },
    ],
    isError: true,
  });

  function callCore(name, args) {
    switch (name) {
      case 'core_config_get':
        return envelope({
          Kubernetes: false,
          Namespace: 'default',
          Aggregator: {
            Host: 'localhost',
            Port: 8090,
            Transport: 'streamable-http',
            OAuth: {
              Server: { Enabled: false, Provider: 'dex', Storage: { Type: 'memory' } },
              MCPClient: { Enabled: false },
            },
          },
        });
      case 'core_mcpserver_list': {
        const list = [...servers.values()];
        return envelope({ mode: 'filesystem', governance: 'governed', mcpServers: list, total: list.length });
      }
      case 'core_mcpserver_get': {
        const server = servers.get(args.name);
        if (!server) return toolError(`MCP server '${args.name}' not found`);
        const { toolsCount, sessionStatus, lastAttempt, ...rest } = server;
        return envelope(rest);
      }
      case 'core_mcpserver_create': {
        if (!args.name || !args.type) return toolError('name and type are required');
        if (servers.has(args.name)) return toolError(`MCP server '${args.name}' already exists`);
        servers.set(args.name, {
          name: args.name,
          namespace: 'default',
          type: args.type,
          ...(args.displayName ? { displayName: args.displayName } : {}),
          ...(args.description ? { description: args.description } : {}),
          ...(args.tags ? { tags: args.tags } : {}),
          ...(args.command ? { command: args.command } : {}),
          ...(args.args ? { args: args.args } : {}),
          ...(args.env ? { env: args.env } : {}),
          ...(args.url ? { url: args.url } : {}),
          ...(args.headers ? { headers: args.headers } : {}),
          ...(args.toolPrefix ? { toolPrefix: args.toolPrefix } : {}),
          ...(args.timeout ? { timeout: args.timeout } : {}),
          approval: { rule: args.preset === 'allow-all' ? 'Allow' : 'Ask' },
          state: 'Stopped',
        });
        return envelope(`MCP server '${args.name}' created successfully`);
      }
      case 'core_mcpserver_update': {
        const server = servers.get(args.name);
        if (!server) return toolError(`MCP server '${args.name}' not found`);
        for (const key of ['displayName', 'description', 'tags', 'autoStart', 'timeout']) {
          if (key in args) server[key] = args[key];
        }
        return envelope(`MCP server '${args.name}' updated successfully`);
      }
      case 'core_mcpserver_connect': {
        const server = servers.get(args.name);
        if (!server) return toolError(`MCP server '${args.name}' not found`);
        for (const key of ['type', 'command', 'args', 'env', 'url', 'headers', 'toolPrefix']) {
          if (key in args) {
            const map = args[key];
            if (map && typeof map === 'object' && Object.values(map).includes('••••••••')) {
              return toolError(`masked placeholder reached muster for ${key}`);
            }
            server[key] = map;
          }
        }
        return envelope(`MCP server '${args.name}' connected`);
      }
      case 'core_mcpserver_set_approval': {
        const server = servers.get(args.name);
        if (!server) return toolError(`MCP server '${args.name}' not found`);
        const rule =
          args.preset === 'allow-all'
            ? 'Allow'
            : args.preset === 'recommended' || args.preset === 'ask-all'
              ? 'Ask'
              : args.approval?.rule || 'Allow';
        const approval = { rule, ...(args.approval?.tools ? { tools: args.approval.tools } : {}) };
        server.approval = approval;
        return envelope({ name: args.name, approval, message: `Approval settings of MCP server '${args.name}' set` });
      }
      case 'core_mcpserver_delete': {
        if (!servers.delete(args.name)) return toolError(`MCP server '${args.name}' not found`);
        return envelope(`MCP server '${args.name}' deleted successfully`);
      }
      case 'core_mcpserver_detect':
        return envelope({
          url: args.url,
          transport: 'streamable-http',
          reachable: true,
          requiresAuth: false,
          serverName: 'fake-mcp',
          serverVersion: '1.0.0',
          detail: 'initialize handshake succeeded over streamable-http',
        });
      case 'core_service_list':
        return envelope({
          services: [{ name: 'mcp-aggregator', service_type: 'Aggregator', state: 'running', health: 'healthy' }],
          total: 1,
        });
      case 'core_service_start':
      case 'core_service_stop':
      case 'core_service_restart': {
        const verb = name.slice('core_service_'.length);
        const server = servers.get(args.name);
        if (!server) return toolError(`service '${args.name}' not found`);
        server.state = verb === 'stop' ? 'Stopped' : 'Running';
        const past = verb === 'stop' ? 'stopped' : verb === 'start' ? 'started' : 'restarted';
        return envelope(`Successfully ${past} service '${args.name}'`);
      }
      case 'core_workflow_list':
        return envelope({ workflows });
      case 'core_workflow_get': {
        const workflow = workflows.find((w) => w.name === args.name);
        if (!workflow) return toolError(`workflow '${args.name}' not found`);
        return envelope({
          workflow,
          yaml: `name: ${workflow.name}\ndescription: ${workflow.description}\nsteps:\n  - id: listing\n    tool: x_files_list_directory\n    args:\n      path: '{{ .input.path }}'\n`,
        });
      }
      // The v5.68 names are deliberately missing: the console must fall back to the newer run_* tools.
      case 'core_workflow_execution_list':
        return toolError('Tool execution failed: workflow execution_list not found');
      case 'core_workflow_execution_get':
        return toolError('Tool execution failed: workflow execution_get not found');
      case 'core_workflow_run_list':
        return envelope({
          runs: [
            {
              run_id: 'run-1234567890abcdef',
              workflow_name: 'list-dir',
              status: 'completed',
              started_at: '2026-12-21T10:00:00Z',
              ended_at: '2026-12-21T10:00:01Z',
              duration_ms: 1234,
              error: null,
            },
          ],
          next_cursor: null,
        });
      case 'core_workflow_run_get':
        return envelope({
          run_id: args.run_id,
          workflow_name: 'list-dir',
          status: 'completed',
          started_at: '2026-12-21T10:00:00Z',
          ended_at: '2026-12-21T10:00:01Z',
          duration_ms: 1234,
          input: { path: '/tmp' },
          result: { entries: 'a' },
          steps: [
            {
              seq: 1,
              step_id: 'listing',
              tool: 'x_files_list_directory',
              status: 'completed',
              started_at: '2026-12-21T10:00:00Z',
              ended_at: '2026-12-21T10:00:01Z',
              duration_ms: 1234,
              input: { path: '/tmp' },
              result: { content: 'a' },
            },
          ],
        });
      case 'core_events':
        return envelope(events);
      case 'core_auth_status':
        return envelope({ servers: [{ name: 'files', status: 'connected', kind: 'none' }] });
      default:
        return toolError(`Tool execution failed: tool not found: ${name}`);
    }
  }

  function callMeta(name, args) {
    if (name === 'list_tools' || name === 'filter_tools') {
      const filtered = Boolean(args.query || args.pattern);
      return textResult(
        JSON.stringify({
          filters: { query: args.query || null, limit: args.limit ?? 50, offset: args.offset ?? 0 },
          total_tools: 2,
          filtered_count: filtered ? 1 : 2,
          total: filtered ? 1 : 2,
          truncated: false,
          tools: [
            {
              name: 'x_files_list_directory',
              summary: 'List a directory',
              server: 'files',
              kind: 'tool',
              approval: { setting: 'ask', source: 'tool' },
            },
          ],
        }),
      );
    }
    if (name === 'describe_tool') {
      return textResult(
        JSON.stringify({
          name: args.name,
          title: 'List Directory',
          description: 'List the files and directories directly inside a path.',
          kind: 'tool',
          server: 'files',
          annotations: { readOnlyHint: true, destructiveHint: false },
          approval: { setting: 'ask', source: 'tool' },
          inputSchema: {
            type: 'object',
            properties: { path: { type: 'string', description: 'The directory to list.' } },
            required: ['path'],
          },
        }),
      );
    }
    return textResult(JSON.stringify({ error: `unknown meta tool ${name}` }));
  }

  const httpServer = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/mcp') {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('not found');
      return;
    }
    if (requireToken && req.headers.authorization !== `Bearer ${requireToken}`) {
      res.writeHead(401, { 'Content-Type': 'text/plain' });
      res.end('unauthorized');
      return;
    }
    let body;
    try {
      body = JSON.parse(await readAll(req));
    } catch {
      res.writeHead(400);
      res.end('bad json');
      return;
    }
    if (body.method === 'initialize') {
      sessionCounter += 1;
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Mcp-Session-Id': `fake-session-${sessionCounter}`,
      });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            protocolVersion: '2025-11-25',
            capabilities: { tools: {} },
            serverInfo: { name: 'muster-aggregator', version: 'v5.68.0-fake' },
          },
        }),
      );
      return;
    }
    if (body.method === 'notifications/initialized') {
      res.writeHead(202);
      res.end();
      return;
    }
    if (req.headers['mcp-session-id'] !== `fake-session-${sessionCounter}`) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Invalid session ID');
      return;
    }
    if (body.method !== 'tools/call') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'method not found' } }));
      return;
    }
    const { name, arguments: args = {} } = body.params || {};
    let result;
    if (name === 'call_tool') {
      result = callCore(args.name, args.arguments || {});
      if (args.name === 'core_mcpserver_detect') {
        // Exercise the console's SSE response handling.
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result })}\n\n`);
        return;
      }
    } else {
      result = callMeta(name, args);
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }));
  });

  return new Promise((resolve) => {
    httpServer.listen(0, '127.0.0.1', () => {
      const { port } = httpServer.address();
      resolve({
        url: `http://127.0.0.1:${port}/mcp`,
        close: () => new Promise((done) => httpServer.close(done)),
      });
    });
  });
}
