// muster console — a dependency-free single-page UI over the console API.

// ── DOM helper ──────────────────────────────────────────────────────────────

function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props) {
    for (const [key, value] of Object.entries(props)) {
      if (value === null || value === undefined || value === false) continue;
      if (key.startsWith('on') && typeof value === 'function') {
        el.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (key === 'class') {
        el.className = value;
      } else if (key === 'value') {
        el.value = value;
      } else if (key === 'checked') {
        el.checked = Boolean(value);
      } else if (key === 'disabled') {
        el.disabled = Boolean(value);
      } else if (value === true) {
        el.setAttribute(key, '');
      } else {
        el.setAttribute(key, String(value));
      }
    }
  }
  appendChildren(el, children);
  return el;
}

function appendChildren(el, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) {
      appendChildren(el, child);
    } else if (child instanceof Node) {
      el.append(child);
    } else {
      el.append(document.createTextNode(String(child)));
    }
  }
}

function fill(el, ...children) {
  el.replaceChildren();
  appendChildren(el, children);
}

let idSeq = 0;
function nextId() {
  return `f${++idSeq}`;
}

// ── API & routing ───────────────────────────────────────────────────────────

async function api(path, options = {}) {
  let res;
  try {
    res = await fetch(path, {
      method: options.method || 'GET',
      headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    throw new Error('Could not reach the console server.');
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    // empty or non-JSON body
  }
  if (!res.ok) {
    throw new Error(data?.error || `Request failed (HTTP ${res.status}).`);
  }
  return data;
}

function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [pathPart, queryPart] = raw.split('?');
  const segs = pathPart.split('/').filter(Boolean).map(decodeURIComponent);
  const query = new URLSearchParams(queryPart || '');
  const [a, b] = segs;
  if (!a) return { view: 'overview', query };
  if (a === 'servers') return b ? { view: 'server', name: b, query } : { view: 'servers', query };
  if (a === 'workflows') return b ? { view: 'workflow', name: b, query } : { view: 'workflows', query };
  if (a === 'executions') return b ? { view: 'execution', id: b, query } : { view: 'executions', query };
  if (a === 'catalogue') return { view: 'catalogue', query };
  if (a === 'tools') return b ? { view: 'tool', name: b, query } : { view: 'catalogue', query };
  if (a === 'events') return { view: 'events', query };
  return { view: 'overview', query };
}

function navKeyFor(view) {
  if (view === 'server') return 'servers';
  if (view === 'workflow' || view === 'executions' || view === 'execution') return 'workflows';
  if (view === 'tool') return 'catalogue';
  return view;
}

function setActiveNav(view) {
  const key = navKeyFor(view);
  for (const a of document.querySelectorAll('.nav a[data-nav]')) {
    if (a.dataset.nav === key) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}

function enc(value) {
  return encodeURIComponent(value);
}

// ── formatting helpers ──────────────────────────────────────────────────────

function fmtClock(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function fmtDate(value) {
  if (!value) return '—';
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(value)) {
    return value.slice(0, 16);
  }
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fmtDuration(ms) {
  if (ms === null || ms === undefined || Number.isNaN(Number(ms))) return '—';
  const n = Number(ms);
  if (n < 1000) return `${n}ms`;
  if (n < 60000) return `${(n / 1000).toFixed(1)}s`;
  const mins = Math.floor(n / 60000);
  const secs = Math.round((n % 60000) / 1000);
  return `${mins}m ${secs}s`;
}

function fmtNum(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '—';
  return Number(n).toLocaleString();
}

function truncate(text, max = 160) {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1)}…`;
}

function serverStateKind(state) {
  const s = String(state || '').toLowerCase();
  if (s === 'running' || s === 'connected') return 'ok';
  if (s === 'starting' || s === 'connecting') return 'thread';
  if (s === 'failed' || s === 'error') return 'warn';
  return 'muted';
}

function execStateKind(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'completed') return 'ok';
  if (['inprogress', 'running', 'queued', 'waiting'].includes(s)) return 'thread';
  if (s === 'failed') return 'warn';
  return 'muted';
}

function healthKind(health) {
  const s = String(health || '').toLowerCase();
  if (s === 'healthy') return 'ok';
  if (s === 'unhealthy' || s === 'failed') return 'warn';
  return 'muted';
}

function stateChip(kind, label) {
  return h('span', { class: `state state--${kind}` }, label || '—');
}

function approvalSummary(approval) {
  if (!approval) return 'Allow · all tools';
  const rule = approval.rule || 'Allow';
  const count = approval.tools ? Object.keys(approval.tools).length : 0;
  if (count) return `${rule} · ${count} tool${count === 1 ? '' : 's'}`;
  return `${rule} · all tools`;
}

const REDACTED = '••••••••';

function hasRedacted(map) {
  return Object.values(map || {}).includes(REDACTED);
}

function isRunningState(state) {
  const s = String(state || '').toLowerCase();
  return s === 'running' || s === 'connected';
}

// ── shared UI pieces ────────────────────────────────────────────────────────

function stateChipForServer(server) {
  const state = server.state || (server.suspended ? 'Suspended' : 'Unknown');
  return stateChip(serverStateKind(state), state);
}

function pageHead({ title, sub, back, actions = [] }) {
  const left = h('div', {});
  if (back) left.append(h('a', { class: 'back', href: back.href }, `← ${back.label}`));
  left.append(h('h1', {}, title));
  if (sub) left.append(h('p', { class: 'page-head__sub' }, sub));
  const right = h('div', { class: 'page-actions' });
  appendChildren(right, actions);
  return h('div', { class: 'page-head' }, left, right);
}

function freshStamp() {
  const stamp = h('span', { class: 'fresh', 'aria-live': 'off' }, 'loading…');
  app.currentStamp = stamp;
  return stamp;
}

function markFresh(stamp) {
  stamp.textContent = `updated ${fmtClock(new Date())}`;
  if (app.currentStamp === stamp) app.currentStamp = null;
}

function refreshButton() {
  return h(
    'button',
    {
      class: 'btn btn--sm',
      type: 'button',
      onclick: (e) => withBusy(e.currentTarget, () => refresh()),
    },
    'Refresh',
  );
}

function skeleton(rows = 3) {
  const row = () =>
    h(
      'div',
      { class: 'sk-row', 'aria-hidden': 'true' },
      h('span', { class: 'sk' }),
      h('span', { class: 'sk' }),
      h('span', { class: 'sk' }),
      h('span', { class: 'sk' }),
    );
  return h('div', { class: 'sk-rows' }, Array.from({ length: rows }, row));
}

function emptyState(title, text, action) {
  const el = h('div', { class: 'empty' }, h('strong', {}, title));
  if (text) el.append(h('span', {}, text));
  if (action) el.append(h('div', {}, action));
  return el;
}

function errorNotice(err, onRetry) {
  const message = err?.message || String(err);
  const needsToken = /MUSTER_TOKEN|HTTP 401|HTTP 403|token/i.test(message);
  const unreachable = /Could not reach muster at/.test(message);
  const hint = needsToken
    ? 'Give the console a token muster accepts: set MUSTER_TOKEN or MUSTER_TOKEN_FILE, then restart the console.'
    : unreachable
      ? "Check that MUSTER_URL points at muster's /mcp endpoint and that the console can reach it."
      : null;
  return h(
    'div',
    { class: 'notice', role: 'alert' },
    h('strong', {}, needsToken || unreachable ? 'Could not reach muster' : 'Request failed'),
    h('div', {}, message),
    hint ? h('div', { class: 'hint' }, hint) : null,
    onRetry
      ? h(
          'div',
          { class: 'notice__actions' },
          h('button', { class: 'btn btn--sm', type: 'button', onclick: onRetry }, 'Retry'),
        )
      : null,
  );
}

function toast(message, kind = 'ok') {
  const el = h('div', { class: `toast toast--${kind}`, role: kind === 'err' ? 'alert' : 'status' }, message);
  const host = document.getElementById('toasts');
  host.append(el);
  setTimeout(() => el.remove(), kind === 'err' ? 7000 : 4200);
}

async function withBusy(button, fn, busyLabel = 'Working…') {
  const previous = button.textContent;
  button.disabled = true;
  button.textContent = busyLabel;
  try {
    return await fn();
  } finally {
    button.disabled = false;
    button.textContent = previous;
  }
}

async function runAction(fn, okMessage = 'Done.') {
  try {
    const res = await fn();
    const message = typeof res === 'string' ? res : res?.message || okMessage;
    toast(message, 'ok');
    await refresh();
  } catch (err) {
    toast(err.message, 'err');
  }
}

function linkRow(tr, href) {
  tr.classList.add('is-link');
  tr.addEventListener('click', (event) => {
    if (event.target.closest('a,button,select,input,textarea,label')) return;
    location.hash = href;
  });
  return tr;
}

function kvList(entries) {
  const dl = h('dl', { class: 'kv' });
  for (const [key, value] of entries) {
    if (value === undefined) continue;
    dl.append(h('dt', {}, key));
    dl.append(h('dd', {}, value));
  }
  return dl;
}

function codeBlock(text, { head, hint } = {}) {
  const frag = h('div', {});
  if (head) {
    frag.append(h('div', { class: 'code-head' }, h('span', {}, head), hint ? h('span', { class: 'code-head__hint' }, hint) : null));
  }
  frag.append(h('pre', { class: 'code' }, h('code', {}, text)));
  return frag;
}

function jsonCode(value) {
  let text;
  try {
    text = JSON.stringify(value, null, 2);
  } catch {
    text = String(value);
  }
  return codeBlock(text ?? '—');
}

// ── dialog ──────────────────────────────────────────────────────────────────

function openDialog({
  title,
  content,
  submitLabel = 'Save',
  cancelLabel = 'Cancel',
  danger = false,
  wide = false,
  onSubmit,
  hideCancel = false,
}) {
  const dialog = document.getElementById('dialog');
  dialog.className = `dialog${wide ? ' dialog--wide' : ''}`;
  dialog.replaceChildren();

  const closeBtn = h(
    'button',
    { class: 'dialog__close', type: 'button', 'aria-label': 'Close', onclick: () => dialog.close() },
    '×',
  );
  const head = h('div', { class: 'dialog__head' }, h('h2', { id: 'dialog-title' }, title), closeBtn);
  const body = h('div', { class: 'dialog__body' });
  const errBox = h('div', { class: 'form__error', role: 'alert', hidden: true });
  body.append(content, errBox);

  const foot = h('div', { class: 'dialog__foot' });
  if (!hideCancel) {
    foot.append(
      h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, cancelLabel),
    );
  }
  const submit = h(
    'button',
    { class: `btn ${danger ? 'btn--danger' : 'btn--primary'}`, type: 'submit' },
    submitLabel,
  );
  foot.append(submit);

  const form = h('form', { class: 'dialog__form', novalidate: true }, body, foot);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    errBox.hidden = true;
    submit.disabled = true;
    const label = submit.textContent;
    submit.textContent = 'Working…';
    try {
      await onSubmit();
      dialog.close();
    } catch (err) {
      errBox.textContent = err?.message || String(err);
      errBox.hidden = false;
    } finally {
      submit.disabled = false;
      submit.textContent = label;
    }
  });

  dialog.append(head, form);
  dialog.onclick = (event) => {
    if (event.target === dialog) dialog.close();
  };
  dialog.showModal();
  const first = content.querySelector('input:not([type=checkbox]), select, textarea');
  if (first) first.focus();
  return dialog;
}

function confirmDialog({ title, text, confirmLabel = 'Confirm', danger = true, onConfirm }) {
  const content = h('p', { class: 'dialog__text' }, text);
  return openDialog({
    title,
    content,
    submitLabel: confirmLabel,
    danger,
    onSubmit: onConfirm,
  });
}

// ── form pieces ─────────────────────────────────────────────────────────────

function field(labelText, control, { required = false, hint } = {}) {
  const wrap = h('div', { class: 'field' });
  const labelable = ['INPUT', 'SELECT', 'TEXTAREA'].includes(control.tagName);
  if (labelable) {
    if (!control.id) control.id = nextId();
    wrap.append(
      h('label', { for: control.id }, labelText, required ? h('span', { class: 'req' }, '*') : null),
    );
  } else {
    wrap.append(h('span', { class: 'label' }, labelText, required ? h('span', { class: 'req' }, '*') : null));
  }
  wrap.append(control);
  if (hint) wrap.append(h('span', { class: 'hint' }, hint));
  return wrap;
}

function input({ value = '', placeholder = '', type = 'text', name, min, max } = {}) {
  return h('input', {
    class: 'input',
    type,
    value: value ?? '',
    placeholder,
    name,
    min,
    max,
    autocomplete: 'off',
    spellcheck: 'false',
  });
}

function textarea({ value = '', placeholder = '', rows = 4, tall = false } = {}) {
  return h('textarea', {
    class: `textarea${tall ? ' textarea--tall' : ''}`,
    rows,
    placeholder,
    spellcheck: 'false',
  }, value ?? '');
}

function select(options, value) {
  const el = h('select', { class: 'select' });
  for (const opt of options) {
    const o = h('option', { value: opt.value }, opt.label);
    if (opt.value === value) o.selected = true;
    el.append(o);
  }
  return el;
}

function segmented(options, initial, onChange, { disabledValues = [] } = {}) {
  let current = initial;
  const buttons = new Map();
  const wrap = h('div', { class: 'seg', role: 'group' });
  function setValue(value) {
    current = value;
    for (const [v, b] of buttons) b.setAttribute('aria-pressed', String(v === current));
  }
  for (const opt of options) {
    const btn = h(
      'button',
      {
        type: 'button',
        'aria-pressed': String(opt.value === current),
        disabled: disabledValues.includes(opt.value),
        onclick: () => {
          setValue(opt.value);
          onChange(current);
        },
      },
      opt.label,
    );
    buttons.set(opt.value, btn);
    wrap.append(btn);
  }
  return {
    el: wrap,
    setValue,
    get value() {
      return current;
    },
  };
}

function parseLines(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

function parseKeyValues(text, separator) {
  const out = {};
  for (const line of parseLines(text)) {
    const idx = line.indexOf(separator);
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + separator.length).trim();
    if (key) out[key] = value;
  }
  return out;
}

function serializeKeyValues(obj, separator) {
  if (!obj) return '';
  return Object.entries(obj)
    .map(([k, v]) => `${k}${separator}${v}`)
    .join('\n');
}

function tagsFromText(text) {
  return parseLines(String(text || '').replace(/,/g, '\n'));
}

// ── shared views ────────────────────────────────────────────────────────────

function settledBlock(result, render) {
  if (result.status === 'rejected') return errorNotice(result.reason, () => refresh());
  return render(result.value);
}

function eventItem(event, { compact = false } = {}) {
  const warn = String(event.type || '').toLowerCase() === 'warning';
  return h(
    'li',
    { class: 'event' },
    h('span', { class: 'event__time', title: event.timestamp || '' }, fmtDate(event.timestamp)),
    h(
      'div',
      { class: 'event__head' },
      stateChip(warn ? 'warn' : 'muted', event.type || 'Normal'),
      h(
        'span',
        { class: 'event__resource' },
        `${event.resource_type || 'resource'}${event.resource_name ? `/${event.resource_name}` : ''}`,
      ),
      event.namespace ? h('span', {}, event.namespace) : null,
      h('span', { class: 'event__reason' }, event.reason || ''),
    ),
    h(
      'p',
      { class: `event__msg${warn ? ' event__msg--warn' : ''}`, title: compact ? event.message || '' : null },
      compact ? truncate(event.message, 170) : event.message || '',
    ),
  );
}

function serverTable(servers, { compact = false } = {}) {
  const head = h(
    'tr',
    {},
    h('th', { scope: 'col' }, 'Server'),
    h('th', { scope: 'col' }, 'State'),
    h('th', { scope: 'col' }, 'Type'),
    h('th', { scope: 'col', class: 'num' }, 'Tools'),
    h('th', { scope: 'col' }, 'Approval'),
    compact ? null : h('th', { scope: 'col' }, 'Tags'),
  );
  const body = h('tbody', {});
  for (const server of servers) {
    const href = `#/servers/${enc(server.name)}`;
    const tr = h(
      'tr',
      {},
      h(
        'td',
        {},
        h('span', { class: 'name' }, h('a', { href }, server.displayName || server.name)),
        server.displayName ? h('span', { class: 'sub' }, server.name) : null,
      ),
      h('td', {}, stateChipForServer(server)),
      h('td', { class: 'mono' }, server.type || '—'),
      h('td', { class: 'num' }, server.toolsCount !== undefined ? fmtNum(server.toolsCount) : '—'),
      h('td', {}, approvalSummary(server.approval)),
      compact
        ? null
        : h(
            'td',
            {},
            server.tags && server.tags.length
              ? h('div', { class: 'tags' }, server.tags.map((t) => h('span', { class: 'tag' }, t)))
              : h('span', { class: 'dash' }, '—'),
          ),
    );
    linkRow(tr, href);
    body.append(tr);
  }
  return h('div', { class: 'table-wrap' }, h('table', { class: 'table' }, h('thead', {}, head), body));
}

function executionStatusChip(status) {
  return stateChip(execStateKind(status), status || 'unknown');
}

// ── overview ────────────────────────────────────────────────────────────────

async function renderOverview(main, route, token) {
  const stamp = freshStamp();
  fill(main, 
    pageHead({
      title: 'Overview',
      sub: 'This muster instance, the MCP servers behind it, and what it has done lately.',
      actions: [stamp, refreshButton()],
    }),
    h('div', { class: 'panel' }, skeleton(4)),
  );
  document.title = 'Overview · muster console';

  const results = await Promise.allSettled([
    api('/api/instance'),
    api('/api/servers'),
    api('/api/services'),
    api('/api/workflows'),
    api('/api/tools?limit=1'),
    api('/api/events?limit=6'),
  ]);
  if (token !== app.viewToken) return;

  const [instRes, serversRes, servicesRes, workflowsRes, toolsRes, eventsRes] = results;
  if (instRes.status === 'rejected') {
    fill(main, 
      pageHead({ title: 'Overview', sub: 'This muster instance, the MCP servers behind it, and what it has done lately.', actions: [stamp, refreshButton()] }),
      errorNotice(instRes.reason, () => refresh()),
    );
    return;
  }
  const inst = instRes.value;
  updateSidebar(inst);
  if (!inst.connected) {
    fill(main, 
      pageHead({ title: 'Overview', sub: 'This muster instance, the MCP servers behind it, and what it has done lately.', actions: [stamp, refreshButton()] }),
      errorNotice(new Error(inst.error || 'muster is not reachable.'), () => refresh()),
    );
    return;
  }

  const servers = serversRes.status === 'fulfilled' ? serversRes.value.servers : [];
  const services = servicesRes.status === 'fulfilled' ? servicesRes.value.services : [];
  const workflows = workflowsRes.status === 'fulfilled' ? workflowsRes.value.workflows : [];
  const tools = toolsRes.status === 'fulfilled' ? toolsRes.value : null;
  const events = eventsRes.status === 'fulfilled' ? eventsRes.value.events : [];

  const runningServers = servers.filter((s) => isRunningState(s.state)).length;
  const availableWorkflows = workflows.filter((w) => w.available).length;
  const healthyServices = services.filter((s) => String(s.state).toLowerCase() === 'running' && String(s.health || '').toLowerCase() === 'healthy').length;

  const figures = h(
    'div',
    { class: 'figures' },
    h(
      'div',
      { class: 'figure' },
      h('span', { class: 'figure__label' }, 'MCP servers running'),
      h(
        'span',
        { class: `figure__value${runningServers < servers.length ? ' figure__value--warn' : ''}` },
        fmtNum(runningServers),
        h('span', { class: 'figure__unit' }, `of ${servers.length}`),
      ),
    ),
    h(
      'div',
      { class: 'figure' },
      h('span', { class: 'figure__label' }, 'Tools in catalogue'),
      h('span', { class: 'figure__value' }, tools?.totalTools !== null && tools?.totalTools !== undefined ? fmtNum(tools.totalTools) : '—'),
    ),
    h(
      'div',
      { class: 'figure' },
      h('span', { class: 'figure__label' }, 'Workflows available'),
      h(
        'span',
        { class: `figure__value${availableWorkflows < workflows.length ? ' figure__value--warn' : ''}` },
        fmtNum(availableWorkflows),
        h('span', { class: 'figure__unit' }, `of ${workflows.length}`),
      ),
    ),
    h(
      'div',
      { class: 'figure' },
      h('span', { class: 'figure__label' }, 'Services healthy'),
      h(
        'span',
        { class: `figure__value${healthyServices < services.length ? ' figure__value--warn' : ''}` },
        fmtNum(healthyServices),
        h('span', { class: 'figure__unit' }, `of ${services.length}`),
      ),
    ),
  );

  // Servers panel
  const serversPanel = h(
    'section',
    { class: 'panel panel--notch' },
    h(
      'div',
      { class: 'panel__head' },
      h('h2', {}, 'MCP servers'),
      h('span', { class: 'meta' }, serversRes.status === 'fulfilled' ? `${servers.length} registered` : 'unavailable'),
    ),
    settledBlock(serversRes, ({ servers: list }) =>
      list.length
        ? serverTable(list.slice(0, 5), { compact: true })
        : emptyState(
            'No MCP servers registered yet',
            'Register the first server so agents can discover and call its tools.',
            h('button', { class: 'btn btn--sm btn--primary', type: 'button', onclick: () => (location.hash = '#/servers?new=1') }, 'New server'),
          ),
    ),
    serversRes.status === 'fulfilled'
      ? servers.length > 5
        ? h('div', { class: 'panel__foot' }, h('span', {}, `Showing 5 of ${servers.length}`), h('a', { href: '#/servers' }, 'View all →'))
        : servers.length
          ? h('div', { class: 'panel__foot' }, h('span', {}, 'Connected servers are health-checked and reconnected automatically'), h('a', { href: '#/servers' }, 'Manage →'))
          : null
      : null,
  );

  // Services panel
  const servicesPanel = h(
    'section',
    { class: 'panel' },
    h(
      'div',
      { class: 'panel__head' },
      h('h2', {}, 'Services'),
      h('span', { class: 'meta' }, servicesRes.status === 'fulfilled' ? `${services.length} managed` : 'unavailable'),
    ),
    settledBlock(servicesRes, ({ services: list }) =>
      list.length
        ? h(
            'div',
            { class: 'table-wrap' },
            h(
              'table',
              { class: 'table' },
              h(
                'thead',
                {},
                h('tr', {}, h('th', { scope: 'col' }, 'Service'), h('th', { scope: 'col' }, 'Kind'), h('th', { scope: 'col' }, 'State'), h('th', { scope: 'col' }, 'Health')),
              ),
              h(
                'tbody',
                {},
                list.map((svc) =>
                  h(
                    'tr',
                    {},
                    h('td', {}, h('span', { class: 'name' }, svc.name)),
                    h('td', { class: 'mono' }, svc.service_type || '—'),
                    h('td', {}, stateChip(serverStateKind(svc.state), svc.state || '—')),
                    h('td', {}, stateChip(healthKind(svc.health), svc.health || '—')),
                  ),
                ),
              ),
            ),
          )
        : emptyState('No services', 'The aggregator service should be listed here.'),
    ),
  );

  // Instance terminal
  const cfg = inst.config || {};
  const termLine = (...parts) => h('div', {}, ...parts);
  const instanceTerm = h(
    'div',
    { class: 'term' },
    h('div', { class: 'term__bar' }, h('span'), h('span'), h('span'), h('b', {}, 'instance · muster'), h('i', {}, cfg.mode || 'muster')),
    h(
      'pre',
      { class: 'term__body' },
      h('code', {},
        termLine(h('span', { class: 't-prompt' }, '$ '), 'muster status'),
        termLine(h('span', { class: 't-key' }, 'endpoint   '), inst.endpoint),
        termLine(h('span', { class: 't-key' }, 'version    '), `${inst.serverName || 'muster'} ${inst.version || ''}`.trim()),
        termLine(h('span', { class: 't-key' }, 'protocol   '), inst.protocolVersion || '—'),
        termLine(
          h('span', { class: 't-key' }, 'mode       '),
          `${cfg.mode || '—'}${cfg.namespace ? ` · namespace ${cfg.namespace}` : ''}`,
        ),
        termLine(
          h('span', { class: 't-key' }, 'oauth      '),
          `server ${cfg.oauthServer ? 'on' : 'off'}${cfg.oauthProvider ? ` (${cfg.oauthProvider})` : ''} · mcp client ${cfg.oauthClient ? 'on' : 'off'}`,
        ),
        cfg.storage ? termLine(h('span', { class: 't-key' }, 'storage    '), cfg.storage) : null,
        h('span', { class: 't-ok' }, '● connected'),
      ),
    ),
  );

  // Events panel
  const eventsPanel = h(
    'section',
    { class: 'panel' },
    h(
      'div',
      { class: 'panel__head' },
      h('h2', {}, 'Recent events'),
      h('span', { class: 'meta' }, eventsRes.status === 'fulfilled' ? (events.length ? `last ${events.length}` : 'none') : 'unavailable'),
    ),
    settledBlock(eventsRes, ({ events: list }) =>
      list.length
        ? h('ul', { class: 'events' }, list.map((event) => eventItem(event, { compact: true })))
        : emptyState('No events yet', 'Changes to servers and workflows are recorded here.'),
    ),
    h('div', { class: 'panel__foot' }, h('span', {}, 'From core_events'), h('a', { href: '#/events' }, 'All events →')),
  );

  fill(main, 
    pageHead({
      title: 'Overview',
      sub: `${inst.serverName || 'muster'} ${inst.version || ''} · ${cfg.mode || 'filesystem'} mode · ${servers.length} server${servers.length === 1 ? '' : 's'} · ${tools?.totalTools ?? '—'} tools`.trim(),
      actions: [stamp, refreshButton()],
    }),
    figures,
    h(
      'div',
      { class: 'cols cols--wide-left' },
      h('div', { class: 'stack' }, serversPanel, servicesPanel, instanceTerm),
      h('div', { class: 'stack' }, eventsPanel),
    ),
  );
  markFresh(stamp);
}

// ── MCP servers ─────────────────────────────────────────────────────────────

function connectionBuilder(initial, { mode }) {
  const state = {
    type: initial.type || (mode === 'kubernetes' ? 'streamable-http' : 'stdio'),
  };

  const command = input({ value: initial.command || '', placeholder: 'npx' });
  const args = textarea({
    value: (initial.args || []).join('\n'),
    placeholder: '-y\n@modelcontextprotocol/server-filesystem\n/tmp',
    rows: 4,
  });
  const env = textarea({
    value: serializeKeyValues(initial.env, '='),
    placeholder: 'KEY=value',
    rows: 3,
  });
  const url = input({ value: initial.url || '', placeholder: 'https://mcp.internal/mcp' });
  const headers = textarea({
    value: serializeKeyValues(initial.headers, ': '),
    placeholder: 'X-Api-Version: 2026-01-01',
    rows: 3,
  });
  const toolPrefix = input({ value: initial.toolPrefix || '', placeholder: 'optional' });

  const detectBtn = h('button', { class: 'btn btn--sm', type: 'button' }, 'Detect transport');
  const detectResult = h('span', { class: 'hint detect-result' });
  detectBtn.addEventListener('click', async () => {
    if (!url.value.trim()) {
      detectResult.className = 'hint detect-result hint--warn';
      detectResult.textContent = 'Enter a URL first.';
      return;
    }
    await withBusy(detectBtn, async () => {
      try {
        const res = await api('/api/servers/detect', { method: 'POST', body: { url: url.value.trim() } });
        const parts = [res.transport || 'unknown'];
        if (res.reachable === false) parts.push('not reachable');
        if (res.requiresAuth) parts.push('requires auth');
        if (res.serverName) parts.push(`${res.serverName}${res.serverVersion ? ` ${res.serverVersion}` : ''}`);
        detectResult.className = 'hint detect-result';
        detectResult.textContent = parts.join(' · ') + (res.detail ? ` — ${res.detail}` : '');
        if (res.transport === 'streamable-http' || res.transport === 'sse') {
          state.type = res.transport;
          seg.setValue(res.transport);
          applyType();
        }
      } catch (err) {
        detectResult.className = 'hint detect-result hint--warn';
        detectResult.textContent = err.message;
      }
    }, 'Detecting…');
  });

  const stdioGroup = h(
    'div',
    { class: 'form' },
    field('Command', command, { required: true, hint: 'Executable the aggregator starts.' }),
    field('Arguments', args, { hint: 'One argument per line.' }),
    field('Environment', env, {
      hint: hasRedacted(initial.env)
        ? 'KEY=value, one per line. A masked value is kept as it is; replace it to change it, remove the line to delete it.'
        : 'KEY=value, one per line.',
    }),
  );
  const remoteGroup = h(
    'div',
    { class: 'form' },
    field('URL', url, { required: true, hint: 'Endpoint muster connects to (streamable-http or sse).' }),
    h('div', { class: 'btn-row' }, detectBtn, detectResult),
    field('Headers', headers, {
      hint: hasRedacted(initial.headers)
        ? 'Name: value, one per line. A masked value is kept as it is; replace it to change it, remove the line to delete it.'
        : 'Name: value, one per line. Credentials belong in a Secret (headersFrom).',
    }),
  );

  const seg = segmented(
    [
      { value: 'stdio', label: 'stdio' },
      { value: 'streamable-http', label: 'streamable-http' },
      { value: 'sse', label: 'sse' },
    ],
    state.type,
    (value) => {
      state.type = value;
      applyType();
    },
    { disabledValues: mode === 'kubernetes' ? ['stdio'] : [] },
  );

  function applyType() {
    stdioGroup.hidden = state.type !== 'stdio';
    remoteGroup.hidden = state.type === 'stdio';
  }
  applyType();

  const el = h(
    'div',
    { class: 'form' },
    field('Type', seg.el, {
      hint: mode === 'kubernetes' ? 'Kubernetes mode refuses stdio servers; register remote servers by URL.' : null,
    }),
    stdioGroup,
    remoteGroup,
    field('Tool prefix', toolPrefix, { hint: 'Namespaces this server\'s tools as x_<prefix>_<tool>.' }),
  );

  return {
    el,
    read() {
      const base = { type: state.type, toolPrefix: toolPrefix.value.trim() };
      if (state.type === 'stdio') {
        if (!command.value.trim()) throw new Error('Command is required for a stdio server.');
        return {
          ...base,
          command: command.value.trim(),
          args: parseLines(args.value),
          env: parseKeyValues(env.value, '='),
        };
      }
      if (!url.value.trim()) throw new Error('URL is required for a remote server.');
      return {
        ...base,
        url: url.value.trim(),
        headers: parseKeyValues(headers.value, ':'),
      };
    },
  };
}

function openCreateServerDialog(mode, onCreated) {
  const name = input({ placeholder: 'filesystem' });
  const displayName = input({ placeholder: 'Filesystem' });
  const connection = connectionBuilder({}, { mode });
  const description = textarea({ placeholder: 'What this server provides', rows: 2 });
  const tags = input({ placeholder: 'local, dev' });
  const timeout = input({ type: 'number', min: '1', placeholder: '30' });
  const autoStart = h('input', { type: 'checkbox' });
  const preset = select(
    [
      { value: 'recommended', label: 'recommended' },
      { value: 'allow-all', label: 'allow-all' },
      { value: 'ask-all', label: 'ask-all' },
    ],
    'recommended',
  );

  const content = h(
    'div',
    { class: 'form' },
    h('div', { class: 'form__row' }, field('Name', name, { required: true }), field('Display name', displayName)),
    connection.el,
    field('Description', description),
    h(
      'div',
      { class: 'form__row' },
      field('Tags', tags, { hint: 'Comma-separated, e.g. local, dev' }),
      field('Timeout (seconds)', timeout, { hint: 'Connection and call timeout; empty uses the default.' }),
    ),
    h(
      'div',
      { class: 'form__row' },
      field('Approval preset', preset, { hint: 'Tools the server lists now get explicit settings; new tools follow the rule.' }),
      h('div', { class: 'field' }, h('span', { class: 'label' }, 'Lifecycle'), h('label', { class: 'check' }, autoStart, 'Start automatically')),
    ),
  );

  openDialog({
    title: 'New MCP server',
    content,
    submitLabel: 'Create server',
    wide: true,
    onSubmit: async () => {
      const serverName = name.value.trim();
      if (!serverName) throw new Error('Name is required.');
      const conn = connection.read();
      const payload = {
        name: serverName,
        displayName: displayName.value.trim(),
        description: description.value.trim(),
        tags: tagsFromText(tags.value),
        preset: preset.value,
        autoStart: autoStart.checked,
        ...conn,
      };
      if (timeout.value) payload.timeout = Number.parseInt(timeout.value, 10);
      const res = await api('/api/servers', { method: 'POST', body: payload });
      toast(res?.message || `MCP server '${serverName}' created.`, 'ok');
      if (onCreated) onCreated(serverName);
    },
  });
}

async function renderServers(main, route, token) {
  const stamp = freshStamp();
  const newButton = h(
    'button',
    { class: 'btn btn--primary', type: 'button' },
    'New server',
  );
  const head = pageHead({
    title: 'MCP servers',
    sub: 'Registered MCP servers, their state and the tools they expose through muster.',
    actions: [stamp, refreshButton(), newButton],
  });
  const content = h('div', { class: 'panel panel--notch' }, skeleton(3));
  fill(main, head, content);
  document.title = 'MCP servers · muster console';

  const res = await api('/api/servers').catch((err) => err);
  if (token !== app.viewToken) return;
  if (res instanceof Error) {
    fill(main, head, errorNotice(res, () => refresh()));
    return;
  }
  const servers = res.servers;
  const mode = res.mode || app.instance?.config?.mode || 'filesystem';
  const running = servers.filter((s) => isRunningState(s.state)).length;
  const sub = h(
    'span',
    {},
    `${servers.length} registered · ${running} running · ${mode} mode`,
    mode === 'kubernetes' ? ' — Kubernetes mode refuses stdio servers; register remote servers by URL.' : '',
  );
  const head2 = pageHead({
    title: 'MCP servers',
    sub,
    actions: [stamp, refreshButton(), newButton],
  });
  newButton.onclick = () => openCreateServerDialog(mode, (serverName) => {
    location.hash = `#/servers/${enc(serverName)}`;
  });

  if (route.query.get('new') === '1') {
    history.replaceState(null, '', '#/servers');
    openCreateServerDialog(mode, (serverName) => {
      location.hash = `#/servers/${enc(serverName)}`;
    });
  }

  const search = input({ placeholder: 'Filter by name, description or tag', type: 'search' });
  search.setAttribute('aria-label', 'Filter servers');
  const count = h('span', { class: 'result-meta', 'aria-live': 'polite' });
  const tableHost = h('div', {});

  function drawTable() {
    const q = search.value.trim().toLowerCase();
    const filtered = q
      ? servers.filter((s) =>
          [s.name, s.displayName, s.description, ...(s.tags || [])]
            .filter(Boolean)
            .some((v) => String(v).toLowerCase().includes(q)),
        )
      : servers;
    count.textContent = q ? `Showing ${filtered.length} of ${servers.length}` : `${servers.length} server${servers.length === 1 ? '' : 's'}`;
    if (!servers.length) {
      tableHost.replaceChildren(
        emptyState(
          'No MCP servers registered yet',
          'Register a server so agents can discover and call its tools through /mcp.',
          h('button', { class: 'btn btn--sm btn--primary', type: 'button', onclick: () => newButton.click() }, 'New server'),
        ),
      );
      return;
    }
    if (!filtered.length) {
      tableHost.replaceChildren(emptyState('No servers match', `Nothing matches “${search.value.trim()}”.`));
      return;
    }
    tableHost.replaceChildren(serverTable(filtered));
  }

  search.addEventListener('input', drawTable);
  drawTable();

  const panel = h(
    'section',
    { class: 'panel panel--notch' },
    h('div', { class: 'toolbar' }, h('div', { class: 'search' }, search), count),
    tableHost,
  );
  fill(main, head2, panel);
  markFresh(stamp);
}

async function renderServer(main, route, token) {
  const name = route.name;
  const stamp = freshStamp();
  const head = pageHead({
    back: { href: '#/servers', label: 'MCP servers' },
    title: name,
    sub: 'Loading server…',
    actions: [stamp, refreshButton()],
  });
  fill(main, head, h('div', { class: 'panel' }, skeleton(3)));
  document.title = `${name} · muster console`;

  const res = await api(`/api/servers/${enc(name)}`).catch((err) => err);
  if (token !== app.viewToken) return;
  if (res instanceof Error) {
    fill(main, head, errorNotice(res, () => refresh()));
    return;
  }
  const server = res.server;
  const auth = res.auth;
  const title = server.displayName || server.name;

  const deleteBtn = h('button', { class: 'btn btn--sm btn--danger', type: 'button' }, 'Delete');
  deleteBtn.addEventListener('click', () => {
    confirmDialog({
      title: `Delete ${server.name}?`,
      text: h(
        'span',
        {},
        'This removes the MCP server definition from muster. A running server must be stopped first. ',
        h('code', {}, server.name),
      ),
      confirmLabel: 'Delete server',
      onConfirm: async () => {
        const out = await api(`/api/servers/${enc(server.name)}`, { method: 'DELETE' });
        toast(out?.message || `Deleted ${server.name}.`, 'ok');
        location.hash = '#/servers';
      },
    });
  });

  const head2 = pageHead({
    back: { href: '#/servers', label: 'MCP servers' },
    title,
    sub: `${server.name} · ${server.type || 'unknown type'}${server.namespace ? ` · namespace ${server.namespace}` : ''}`,
    actions: [stamp, refreshButton(), deleteBtn],
  });

  const state = server.state || 'Unknown';
  const running = isRunningState(state);

  const actionButton = (label, action, disabled) =>
    h(
      'button',
      {
        class: 'btn btn--sm',
        type: 'button',
        disabled,
        onclick: (e) =>
          withBusy(e.currentTarget, () =>
            runAction(() => api(`/api/servers/${enc(server.name)}/${action}`, { method: 'POST' })),
          ),
      },
      label,
    );

  const statusEntries = [
    ['State', stateChipForServer(server)],
    ['Session', server.sessionStatus ? stateChip(server.sessionStatus === 'connected' ? 'ok' : 'muted', server.sessionStatus) : '—'],
    ['Tools', server.toolsCount !== undefined ? fmtNum(server.toolsCount) : '—'],
    ['Protocol', server.protocolVersion || '—'],
    ['Last attempt', server.lastAttempt ? fmtDate(server.lastAttempt) : '—'],
    ['Next retry', server.nextRetryAfter ? fmtDate(server.nextRetryAfter) : undefined],
    ['Failures', server.consecutiveFailures ? fmtNum(server.consecutiveFailures) : undefined],
    ['Registered by', server.registeredBy ? `${server.registeredBy}${server.registeredByEmail ? ` (${server.registeredByEmail})` : ''}` : undefined],
    ['Approval', approvalSummary(server.approval)],
  ];
  if (server.statusMessage) statusEntries.push(['Message', server.statusMessage]);
  if (server.error) statusEntries.push(['Error', server.error]);

  const statusPanel = h(
    'section',
    { class: 'panel panel--notch' },
    h(
      'div',
      { class: 'panel__head' },
      h('h2', {}, 'Status'),
      h(
        'div',
        { class: 'panel-actions' },
        actionButton('Start', 'start', running),
        actionButton('Stop', 'stop', !running && state !== 'Starting' && state !== 'Connecting'),
        actionButton('Restart', 'restart', false),
      ),
    ),
    server.error
      ? h('div', { class: 'notice', role: 'alert' }, h('strong', {}, 'Server error'), h('div', {}, server.error))
      : null,
    kvList(statusEntries),
  );

  // Connection panel
  const connEntries = [['Type', server.type || '—']];
  if (server.type === 'stdio') {
    connEntries.push(['Command', server.command ? h('code', {}, server.command) : '—']);
    if (server.args && server.args.length) {
      connEntries.push(['Arguments', h('code', {}, server.args.join(' '))]);
    }
    if (server.env && Object.keys(server.env).length) {
      connEntries.push([
        'Environment',
        h(
          'div',
          {},
          codeBlock(serializeKeyValues(server.env, '=')),
          hasRedacted(server.env) ? h('span', { class: 'hint' }, 'Secret values are masked. Use Edit connection to replace them.') : null,
        ),
      ]);
    }
  } else {
    connEntries.push(['URL', server.url ? h('code', {}, server.url) : '—']);
    if (server.headers && Object.keys(server.headers).length) {
      connEntries.push([
        'Headers',
        h(
          'div',
          {},
          codeBlock(serializeKeyValues(server.headers, ': ')),
          hasRedacted(server.headers) ? h('span', { class: 'hint' }, 'Secret values are masked. Use Edit connection to replace them.') : null,
        ),
      ]);
    }
    if (server.headersFrom && server.headersFrom.length) {
      connEntries.push([
        'Headers from',
        codeBlock(
          server.headersFrom
            .map((hdr) => `${hdr.name} ← Secret ${hdr.valueFrom?.namespace ? hdr.valueFrom.namespace + '/' : ''}${hdr.valueFrom?.name || '?'}:${hdr.valueFrom?.key || '?'}`)
            .join('\n'),
        ),
      ]);
    }
  }
  connEntries.push(['Tool prefix', server.toolPrefix || '—']);
  connEntries.push(['Auto start', server.autoStart ? 'yes' : 'no']);
  if (server.timeout) connEntries.push(['Timeout', `${server.timeout}s`]);
  if (server.family) connEntries.push(['Family', `${server.family.name} · instance arg ${server.family.instanceArg}`]);

  const editConnBtn = h('button', { class: 'btn btn--sm', type: 'button' }, 'Edit connection');
  editConnBtn.addEventListener('click', () => openEditConnectionDialog(server));
  const connectionPanel = h(
    'section',
    { class: 'panel' },
    h('div', { class: 'panel__head' }, h('h2', {}, 'Connection'), h('div', { class: 'panel-actions' }, editConnBtn)),
    kvList(connEntries),
  );

  // Metadata panel
  const metaEntries = [
    ['Display name', server.displayName || '—'],
    ['Description', server.description || '—'],
    [
      'Tags',
      server.tags && server.tags.length
        ? h('div', { class: 'tags' }, server.tags.map((t) => h('span', { class: 'tag tag--thread' }, t)))
        : '—',
    ],
    ['Namespace', server.namespace || '—'],
    ['Auto start', server.autoStart ? 'yes' : 'no'],
  ];
  const editMetaBtn = h('button', { class: 'btn btn--sm', type: 'button' }, 'Edit metadata');
  editMetaBtn.addEventListener('click', () => openEditMetadataDialog(server));
  const metaPanel = h(
    'section',
    { class: 'panel' },
    h('div', { class: 'panel__head' }, h('h2', {}, 'Metadata'), h('div', { class: 'panel-actions' }, editMetaBtn)),
    kvList(metaEntries),
  );

  // Approval panel
  const approval = server.approval || { rule: 'Allow', tools: {} };
  const ruleSelect = select(
    [
      { value: 'Allow', label: 'Allow' },
      { value: 'Ask', label: 'Ask' },
      { value: 'Block', label: 'Block' },
    ],
    approval.rule || 'Allow',
  );
  ruleSelect.classList.add('select--auto');
  const toolEntries = Object.entries(approval.tools || {}).sort(([a], [b]) => a.localeCompare(b));
  const toolSelects = new Map();
  let toolsBlock;
  if (toolEntries.length) {
    const grid = h('div', { class: 'approval-grid' });
    for (const [tool, setting] of toolEntries) {
      const sel = select(
        [
          { value: 'Allow', label: 'Allow' },
          { value: 'Ask', label: 'Ask' },
          { value: 'Block', label: 'Block' },
        ],
        setting,
      );
      sel.classList.add('select--sm');
      toolSelects.set(tool, sel);
      grid.append(h('div', { class: 'approval-row' }, h('span', {}, tool), sel));
    }
    toolsBlock = grid;
  } else {
    toolsBlock = h('p', { class: 'hint' }, 'No per-tool settings recorded. Every tool follows the rule above.');
  }

  const saveApprovalBtn = h('button', { class: 'btn btn--sm btn--primary', type: 'button' }, 'Save approval');
  saveApprovalBtn.addEventListener('click', () =>
    withBusy(saveApprovalBtn, () => {
      const tools = {};
      for (const [tool, sel] of toolSelects) tools[tool] = sel.value;
      const body = tools && Object.keys(tools).length
        ? { approval: { rule: ruleSelect.value, tools } }
        : { approval: { rule: ruleSelect.value } };
      return runAction(() => api(`/api/servers/${enc(server.name)}/approval`, { method: 'POST', body }), 'Approval settings saved.');
    }),
  );

  const presetRow = h(
    'div',
    { class: 'btn-row' },
    ['recommended', 'allow-all', 'ask-all'].map((preset) =>
      h(
        'button',
        {
          class: 'btn btn--sm',
          type: 'button',
          onclick: () => {
            confirmDialog({
              title: `Apply the ${preset} preset?`,
              text: h(
                'span',
                {},
                'This replaces the server\'s approval settings with the ',
                h('code', {}, preset),
                ' preset expanded from the tools the server lists now.',
              ),
              confirmLabel: 'Apply preset',
              danger: false,
              onConfirm: async () => {
                const out = await api(`/api/servers/${enc(server.name)}/approval`, { method: 'POST', body: { preset } });
                toast(out?.message || `Applied ${preset}.`, 'ok');
                await refresh();
              },
            });
          },
        },
        preset,
      ),
    ),
  );

  const approvalPanel = h(
    'section',
    { class: 'panel' },
    h('div', { class: 'panel__head' }, h('h2', {}, 'Tool approval'), h('span', { class: 'meta' }, `${approval.rule || 'Allow'} · ${toolEntries.length} per-tool setting${toolEntries.length === 1 ? '' : 's'}`)),
    h(
      'div',
      { class: 'btn-row approval-controls' },
      field('Rule for tools without an entry', ruleSelect),
      saveApprovalBtn,
    ),
    toolsBlock,
    h('hr', { class: 'divider' }),
    h('p', { class: 'hint' }, 'Expand a preset from the tools the server lists now:'),
    presetRow,
  );

  const rightStack = h('div', { class: 'stack' }, metaPanel);
  if (auth) {
    const authPanel = h(
      'section',
      { class: 'panel' },
      h('div', { class: 'panel__head' }, h('h2', {}, 'Authentication'), h('span', { class: 'meta' }, auth.kind || 'none')),
      kvList([
        ['Status', stateChip(auth.status === 'connected' ? 'ok' : auth.status === 'auth_required' ? 'warn' : 'muted', auth.status || '—')],
        ['Kind', auth.kind || '—'],
      ]),
    );
    rightStack.append(authPanel);
  }

  fill(main, 
    head2,
    h(
      'div',
      { class: 'stack' },
      statusPanel,
      h('div', { class: 'cols cols--even' }, connectionPanel, rightStack),
      approvalPanel,
    ),
  );
  markFresh(stamp);
}

function openEditMetadataDialog(server) {
  const displayName = input({ value: server.displayName || '', placeholder: server.name });
  const description = textarea({ value: server.description || '', rows: 3 });
  const tags = input({ value: (server.tags || []).join(', '), placeholder: 'local, dev' });
  const timeout = input({ value: server.timeout || '', type: 'number', min: '1', placeholder: '30' });
  const autoStart = h('input', { type: 'checkbox', checked: Boolean(server.autoStart) });

  const content = h(
    'div',
    { class: 'form' },
    field('Display name', displayName, { hint: 'Shown by UIs instead of the name; blank removes it.' }),
    field('Description', description),
    field('Tags', tags, { hint: 'Comma-separated; blank removes all tags.' }),
    h(
      'div',
      { class: 'form__row' },
      field('Timeout (seconds)', timeout, { hint: 'Empty keeps the current timeout.' }),
      h('div', { class: 'field' }, h('span', { class: 'label' }, 'Lifecycle'), h('label', { class: 'check' }, autoStart, 'Start automatically')),
    ),
  );

  openDialog({
    title: `Edit ${server.name}`,
    content,
    submitLabel: 'Save metadata',
    onSubmit: async () => {
      const payload = {
        displayName: displayName.value.trim(),
        description: description.value.trim(),
        tags: tagsFromText(tags.value),
        autoStart: autoStart.checked,
      };
      if (timeout.value) payload.timeout = Number.parseInt(timeout.value, 10);
      const out = await api(`/api/servers/${enc(server.name)}`, { method: 'PATCH', body: payload });
      toast(out?.message || `Updated ${server.name}.`, 'ok');
      await refresh();
    },
  });
}

function openEditConnectionDialog(server) {
  const mode = app.instance?.config?.mode || 'filesystem';
  const connection = connectionBuilder(
    {
      type: server.type,
      command: server.command,
      args: server.args,
      env: server.env,
      url: server.url,
      headers: server.headers,
      toolPrefix: server.toolPrefix,
    },
    { mode },
  );
  openDialog({
    title: `Connection · ${server.name}`,
    content: connection.el,
    submitLabel: 'Save connection',
    wide: true,
    onSubmit: async () => {
      const body = connection.read();
      const out = await api(`/api/servers/${enc(server.name)}/connect`, { method: 'POST', body });
      toast(out?.message || `Updated ${server.name}.`, 'ok');
      await refresh();
    },
  });
}

// ── workflows ───────────────────────────────────────────────────────────────

function workflowsHead(stamp, sub) {
  return pageHead({
    title: 'Workflows',
    sub: sub || 'Multi-step procedures muster exposes as deterministic tools.',
    actions: [stamp, refreshButton()],
  });
}

function workflowTabs(active) {
  return h(
    'nav',
    { class: 'tabs', 'aria-label': 'Workflow views' },
    h('a', { href: '#/workflows', 'aria-current': active === 'definitions' ? 'page' : null }, 'Definitions'),
    h('a', { href: '#/executions', 'aria-current': active === 'executions' ? 'page' : null }, 'Executions'),
  );
}

async function renderWorkflows(main, route, token) {
  const stamp = freshStamp();
  const head = workflowsHead(stamp);
  fill(main, head, workflowTabs('definitions'), h('div', { class: 'panel panel--notch' }, skeleton(3)));
  document.title = 'Workflows · muster console';

  const res = await api('/api/workflows').catch((err) => err);
  if (token !== app.viewToken) return;
  if (res instanceof Error) {
    fill(main, workflowsHead(stamp), workflowTabs('definitions'), errorNotice(res, () => refresh()));
    return;
  }
  const workflows = res.workflows;
  const available = workflows.filter((w) => w.available).length;
  const head2 = workflowsHead(stamp, `${workflows.length} workflow${workflows.length === 1 ? '' : 's'} · ${available} available`);

  let body;
  if (!workflows.length) {
    body = emptyState(
      'No workflows defined yet',
      'A workflow becomes workflow_<name> once every tool it references is available. Create one with core_workflow_create or kubectl apply.',
    );
  } else {
    const tbody = h('tbody', {});
    for (const wf of workflows) {
      const href = `#/workflows/${enc(wf.name)}`;
      const tr = h(
        'tr',
        {},
        h('td', {}, h('span', { class: 'name' }, h('a', { href }, wf.name))),
        h('td', { class: 'wrap-cell' }, wf.description || h('span', { class: 'dash' }, '—')),
        h('td', {}, wf.available ? stateChip('ok', 'available') : stateChip('muted', 'unavailable')),
      );
      linkRow(tr, href);
      tbody.append(tr);
    }
    body = h(
      'div',
      { class: 'table-wrap' },
      h(
        'table',
        { class: 'table' },
        h(
          'thead',
          {},
          h('tr', {}, h('th', { scope: 'col' }, 'Workflow'), h('th', { scope: 'col' }, 'Description'), h('th', { scope: 'col' }, 'Availability')),
        ),
        tbody,
      ),
    );
  }
  fill(main, head2, workflowTabs('definitions'), h('section', { class: 'panel panel--notch' }, body));
  markFresh(stamp);
}

async function renderExecutions(main, route, token) {
  const stamp = freshStamp();
  const head = workflowsHead(stamp);
  fill(main, head, workflowTabs('executions'), h('div', { class: 'panel panel--notch' }, skeleton(3)));
  document.title = 'Executions · muster console';

  const params = new URLSearchParams({ limit: '50' });
  const wfFilter = route.query.get('workflow');
  if (wfFilter) params.set('workflow_name', wfFilter);
  const res = await api(`/api/executions?${params}`).catch((err) => err);
  if (token !== app.viewToken) return;
  if (res instanceof Error) {
    fill(main, workflowsHead(stamp), workflowTabs('executions'), errorNotice(res, () => refresh()));
    return;
  }
  const executions = res.executions;
  const totalText = res.total !== null && res.total !== undefined ? `${executions.length} of ${fmtNum(res.total)}` : `${executions.length}`;
  const sub = wfFilter
    ? `Runs of workflow ${wfFilter} · ${totalText} shown`
    : `Runs recorded by the workflow engine · ${totalText} shown`;
  const head2 = workflowsHead(stamp, sub);

  const filterBar = wfFilter
    ? h(
        'div',
        { class: 'result-meta' },
        h('span', {}, 'Filtered to workflow ', h('code', {}, wfFilter)),
        h('a', { href: '#/executions' }, 'Clear filter'),
      )
    : null;

  let body;
  if (!executions.length) {
    body = emptyState(
      wfFilter ? `No runs for ${wfFilter}` : 'No workflow runs yet',
      'A run appears here each time a workflow tool (workflow_<name>) is called.',
    );
  } else {
    const tbody = h('tbody', {});
    for (const ex of executions) {
      const href = `#/executions/${enc(ex.id)}`;
      const tr = h(
        'tr',
        {},
        h(
          'td',
          {},
          h('span', { class: 'name' }, h('a', { href, title: ex.id }, ex.id ? ex.id.slice(0, 12) + (ex.id.length > 12 ? '…' : '') : '—')),
          ex.error ? h('span', { class: 'sub' }, truncate(ex.error, 80)) : null,
        ),
        h('td', {}, h('a', { href: `#/workflows/${enc(ex.workflow)}` }, ex.workflow || '—')),
        h('td', {}, executionStatusChip(ex.status)),
        h('td', { class: 'mono nowrap' }, fmtDate(ex.startedAt)),
        h('td', { class: 'num' }, fmtDuration(ex.durationMs)),
        h('td', { class: 'num' }, ex.stepCount !== null && ex.stepCount !== undefined ? fmtNum(ex.stepCount) : '—'),
      );
      linkRow(tr, href);
      tbody.append(tr);
    }
    body = h(
      'div',
      { class: 'table-wrap' },
      h(
        'table',
        { class: 'table' },
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            h('th', { scope: 'col' }, 'Execution'),
            h('th', { scope: 'col' }, 'Workflow'),
            h('th', { scope: 'col' }, 'Status'),
            h('th', { scope: 'col' }, 'Started'),
            h('th', { scope: 'col', class: 'num' }, 'Duration'),
            h('th', { scope: 'col', class: 'num' }, 'Steps'),
          ),
        ),
        tbody,
      ),
    );
  }
  fill(main, head2, workflowTabs('executions'), filterBar, h('section', { class: 'panel panel--notch' }, body));
  markFresh(stamp);
}

// YAML highlighting for the definition block (text nodes only, never innerHTML).
function highlightYaml(source) {
  const frag = document.createDocumentFragment();
  const lines = String(source || '').split('\n');
  lines.forEach((line, index) => {
    appendYamlLine(frag, line);
    if (index < lines.length - 1) frag.append(document.createTextNode('\n'));
  });
  return frag;
}

function appendYamlLine(frag, line) {
  const commentIdx = findUnquotedHash(line);
  let body = commentIdx >= 0 ? line.slice(0, commentIdx) : line;
  let comment = commentIdx >= 0 ? line.slice(commentIdx) : '';
  const leading = body.match(/^\s*/)[0];
  let rest = body.slice(leading.length);
  frag.append(document.createTextNode(leading));

  if (!rest) {
    if (comment) frag.append(h('span', { class: 'y-comment' }, comment));
    return;
  }
  let dash = '';
  if (rest.startsWith('- ')) {
    dash = '- ';
    rest = rest.slice(2);
  } else if (rest === '-') {
    frag.append(document.createTextNode('-'));
    if (comment) frag.append(h('span', { class: 'y-comment' }, comment));
    return;
  }
  if (dash) frag.append(document.createTextNode(dash));

  const colon = findKeyColon(rest);
  if (colon > 0) {
    frag.append(h('span', { class: 'y-key' }, rest.slice(0, colon)));
    frag.append(document.createTextNode(':'));
    const after = rest.slice(colon + 1);
    if (after) appendYamlValue(frag, after);
  } else {
    frag.append(h('span', { class: 'y-str' }, rest));
  }
  if (comment) frag.append(h('span', { class: 'y-comment' }, comment));
}

function appendYamlValue(frag, value) {
  const lead = value.match(/^\s*/)[0];
  frag.append(document.createTextNode(lead));
  const v = value.slice(lead.length);
  if (!v) return;
  if (v.includes('{{')) frag.append(h('span', { class: 'y-tpl' }, v));
  else if (/^(true|false|null|~)$/.test(v)) frag.append(h('span', { class: 'y-bool' }, v));
  else if (/^-?\d+(\.\d+)?$/.test(v)) frag.append(h('span', { class: 'y-num' }, v));
  else if (v.startsWith('{') || v.startsWith('[')) {
    // inline map/list: highlight simple key: tokens
    let idx = 0;
    const re = /([A-Za-z0-9_.-]+):/g;
    let match;
    while ((match = re.exec(v))) {
      if (match.index > idx) frag.append(document.createTextNode(v.slice(idx, match.index)));
      frag.append(h('span', { class: 'y-key' }, match[1]));
      frag.append(document.createTextNode(':'));
      idx = match.index + match[0].length;
    }
    if (idx < v.length) frag.append(document.createTextNode(v.slice(idx)));
  } else frag.append(h('span', { class: 'y-str' }, v));
}

function findUnquotedHash(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return i;
    }
  }
  return -1;
}

function findKeyColon(text) {
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ':') {
      if (i === text.length - 1 || /\s/.test(text[i + 1])) return i;
    }
  }
  return -1;
}

function renderSteps(steps) {
  const list = h('ol', { class: 'steps' });
  for (const step of steps || []) {
    list.append(renderStep(step));
  }
  return list;
}

function renderStep(step, nested = false) {
  if (!step || typeof step !== 'object') return h('li', { class: 'step' }, String(step));
  const flags = [];
  if (step.condition) flags.push('condition');
  if (step.forEach) flags.push('forEach');
  if (step.parallel) flags.push('parallel');
  if (step.wait) flags.push('wait');
  if (step.repeat) flags.push('repeat');
  if (step.workflow) flags.push('workflow');
  if (step.end) flags.push('end');
  if (step.allowFailure) flags.push('allowFailure');
  if (step.output === true || step.store === true) flags.push('output');
  if (step.paginate) flags.push('paginate');
  if (step.jq) flags.push('jq');

  const head = h('div', { class: 'step__head' }, h('span', { class: 'step__id' }, step.id || 'step'));
  if (step.tool) head.append(h('span', { class: 'step__tool' }, step.tool));
  for (const flag of flags) head.append(h('span', { class: 'tag' }, flag));

  const notes = [];
  if (step.condition?.template) notes.push(`when ${step.condition.template}`);
  if (step.forEach) notes.push(`forEach ${step.forEach.items || ''} as ${step.forEach.as || 'item'}`);
  if (step.parallel) notes.push(`parallel · ${step.parallel.length} steps`);
  if (step.wait) notes.push('wait');
  if (step.repeat) notes.push('repeat until condition');
  if (step.workflow) notes.push(`workflow ${step.workflow.name || ''}`);
  if (step.args && Object.keys(step.args).length) notes.push(`args ${truncate(JSON.stringify(step.args), 180)}`);

  const li = h('li', { class: 'step' }, head);
  for (const note of notes) li.append(h('div', { class: 'step__note' }, note));

  const children = step.forEach?.steps || step.parallel || step.steps || [];
  if (Array.isArray(children) && children.length) {
    const nestedList = h('ol', { class: 'steps step__nested' });
    for (const child of children) nestedList.append(renderStep(child, true));
    li.append(nestedList);
  }
  return li;
}

async function renderWorkflow(main, route, token) {
  const name = route.name;
  const stamp = freshStamp();
  const head = pageHead({
    back: { href: '#/workflows', label: 'Workflows' },
    title: name,
    sub: 'Loading workflow…',
    actions: [stamp, refreshButton()],
  });
  fill(main, head, h('div', { class: 'panel' }, skeleton(3)));
  document.title = `${name} · muster console`;

  const res = await api(`/api/workflows/${enc(name)}`).catch((err) => err);
  if (token !== app.viewToken) return;
  if (res instanceof Error) {
    fill(main, head, errorNotice(res, () => refresh()));
    return;
  }
  const wf = res.workflow || {};
  const yaml = res.yaml || JSON.stringify(wf, null, 2);
  const runsBtn = h('a', { class: 'btn btn--sm', href: `#/executions?workflow=${enc(name)}` }, 'Executions →');
  const head2 = pageHead({
    back: { href: '#/workflows', label: 'Workflows' },
    title: wf.name || name,
    sub: wf.description || 'Workflow definition',
    actions: [stamp, refreshButton(), runsBtn],
  });

  const unavailable = wf.available === false
    ? h(
        'div',
        { class: 'notice', role: 'status' },
        h('strong', {}, 'Not available'),
        h('div', {}, 'One or more tools this workflow references are missing from the catalogue, so its tool is not offered yet.'),
      )
    : null;

  const definitionPanel = h(
    'section',
    { class: 'panel' },
    h('div', { class: 'code-head' }, h('span', {}, 'workflow.yaml'), h('span', { class: 'code-head__hint' }, 'core_workflow_get')),
    h('pre', { class: 'code' }, h('code', {}, highlightYaml(yaml))),
  );

  const stepsPanel = h(
    'section',
    { class: 'panel panel--notch' },
    h('div', { class: 'panel__head' }, h('h2', {}, 'Steps'), h('span', { class: 'meta' }, `${(wf.steps || []).length} top-level`)),
    (wf.steps || []).length
      ? renderSteps(wf.steps)
      : emptyState('No steps', 'This workflow has no steps defined.'),
  );

  const argsEntries = Object.entries(wf.args || {});
  const argsPanel = h(
    'section',
    { class: 'panel' },
    h('div', { class: 'panel__head' }, h('h2', {}, 'Arguments'), h('span', { class: 'meta' }, `${argsEntries.length}`)),
    argsEntries.length
      ? h(
          'div',
          { class: 'table-wrap' },
          h(
            'table',
            { class: 'table' },
            h(
              'thead',
              {},
              h('tr', {}, h('th', { scope: 'col' }, 'Name'), h('th', { scope: 'col' }, 'Type'), h('th', { scope: 'col' }, 'Required'), h('th', { scope: 'col' }, 'Description')),
            ),
            h(
              'tbody',
              {},
              argsEntries.map(([argName, def]) => {
                const arg = def || {};
                return h(
                  'tr',
                  {},
                  h('td', {}, h('span', { class: 'name' }, argName)),
                  h('td', { class: 'mono' }, arg.type || 'string'),
                  h('td', {}, arg.required ? stateChip('thread', 'required') : stateChip('muted', 'optional')),
                  h('td', { class: 'wrap-cell' }, arg.description || '—'),
                );
              }),
            ),
          ),
        )
      : emptyState('No arguments', 'This workflow takes no input.'),
  );

  const right = h('div', { class: 'stack' }, stepsPanel, argsPanel);
  if (wf.output) {
    right.append(
      h(
        'section',
        { class: 'panel' },
        h('div', { class: 'panel__head' }, h('h2', {}, 'Output')),
        jsonCode(wf.output),
      ),
    );
  }

  fill(main, 
    head2,
    unavailable,
    h('div', { class: 'cols cols--wide-left' }, h('div', { class: 'stack' }, definitionPanel), right),
  );
  markFresh(stamp);
}

async function renderExecution(main, route, token) {
  const id = route.id;
  const stamp = freshStamp();
  const head = pageHead({
    back: { href: '#/executions', label: 'Executions' },
    title: 'Execution',
    sub: id,
    actions: [stamp, refreshButton()],
  });
  fill(main, head, h('div', { class: 'panel' }, skeleton(3)));
  document.title = 'Execution · muster console';

  const res = await api(`/api/executions/${enc(id)}`).catch((err) => err);
  if (token !== app.viewToken) return;
  if (res instanceof Error) {
    fill(main, head, errorNotice(res, () => refresh()));
    return;
  }
  const ex = res.execution;
  const head2 = pageHead({
    back: { href: '#/executions', label: 'Executions' },
    title: 'Execution',
    sub: `${ex.workflow || 'workflow'} · ${ex.id}`,
    actions: [stamp, refreshButton()],
  });

  const summaryPanel = h(
    'section',
    { class: 'panel panel--notch' },
    h(
      'div',
      { class: 'panel__head' },
      h('h2', {}, ex.workflow || 'Workflow run'),
      h('div', { class: 'panel-actions' }, executionStatusChip(ex.status)),
    ),
    ex.error
      ? h('div', { class: 'notice', role: 'alert' }, h('strong', {}, 'Run failed'), h('div', {}, ex.error))
      : null,
    kvList([
      ['Execution ID', h('code', {}, ex.id || '—')],
      ['Workflow', h('a', { href: `#/workflows/${enc(ex.workflow)}` }, ex.workflow || '—')],
      ['Status', executionStatusChip(ex.status)],
      ['Started', fmtDate(ex.startedAt)],
      ['Completed', fmtDate(ex.completedAt)],
      ['Duration', fmtDuration(ex.durationMs)],
      ['Steps', ex.steps ? `${ex.steps.length} recorded` : '—'],
      ['Truncated', ex.truncated ? 'yes — oversized payloads were replaced by markers' : undefined],
    ]),
  );

  const steps = ex.steps || [];
  const stepsPanel = h(
    'section',
    { class: 'panel' },
    h('div', { class: 'panel__head' }, h('h2', {}, 'Steps'), h('span', { class: 'meta' }, `${steps.length}`)),
  );
  if (!steps.length) {
    stepsPanel.append(emptyState('No steps recorded', 'The run has no step records, or they were not included.'));
  } else {
    const tbody = h('tbody', {});
    for (const step of steps) {
      const detailId = nextId();
      const detailRow = h(
        'tr',
        { id: detailId, hidden: true },
        h(
          'td',
          { colspan: '5' },
          h(
            'div',
            { class: 'form' },
            step.error ? h('div', { class: 'form__error' }, step.error) : null,
            step.input !== null && step.input !== undefined
              ? h('div', {}, h('div', { class: 'code-head' }, h('span', {}, 'input')), jsonCode(step.input))
              : null,
            step.result !== null && step.result !== undefined
              ? h('div', {}, h('div', { class: 'code-head' }, h('span', {}, 'result')), jsonCode(step.result))
              : null,
            step.input === null && step.result === null && !step.error
              ? h('span', { class: 'hint' }, 'No input or result recorded for this step.')
              : null,
          ),
        ),
      );
      const toggle = h(
        'button',
        {
          class: 'btn btn--sm btn--ghost',
          type: 'button',
          'aria-expanded': 'false',
          'aria-controls': detailId,
          onclick: () => {
            detailRow.hidden = !detailRow.hidden;
            toggle.setAttribute('aria-expanded', String(!detailRow.hidden));
            toggle.textContent = detailRow.hidden ? 'details' : 'hide';
          },
        },
        'details',
      );
      tbody.append(
        h(
          'tr',
          {},
          h(
            'td',
            {},
            h('span', { class: 'name' }, step.stepId || 'step'),
            step.tool ? h('span', { class: 'sub' }, step.tool) : null,
          ),
          h('td', {}, executionStatusChip(step.status)),
          h('td', { class: 'mono nowrap' }, fmtDate(step.startedAt)),
          h('td', { class: 'num' }, fmtDuration(step.durationMs)),
          h('td', {}, toggle),
        ),
        detailRow,
      );
    }
    stepsPanel.append(
      h(
        'div',
        { class: 'table-wrap' },
        h(
          'table',
          { class: 'table' },
          h(
            'thead',
            {},
            h(
              'tr',
              {},
              h('th', { scope: 'col' }, 'Step'),
              h('th', { scope: 'col' }, 'Status'),
              h('th', { scope: 'col' }, 'Started'),
              h('th', { scope: 'col', class: 'num' }, 'Duration'),
              h('th', { scope: 'col' }, ''),
            ),
          ),
          tbody,
        ),
      ),
    );
  }

  const payloadPanels = h('div', { class: 'cols cols--even' });
  if (ex.input !== null && ex.input !== undefined) {
    payloadPanels.append(
      h('section', { class: 'panel' }, h('div', { class: 'panel__head' }, h('h2', {}, 'Input')), jsonCode(ex.input)),
    );
  }
  if (ex.result !== null && ex.result !== undefined) {
    payloadPanels.append(
      h('section', { class: 'panel' }, h('div', { class: 'panel__head' }, h('h2', {}, 'Result')), jsonCode(ex.result)),
    );
  }

  fill(main, 
    head2,
    h('div', { class: 'stack' }, summaryPanel, stepsPanel, ex.input !== null || ex.result !== null ? payloadPanels : null),
  );
  markFresh(stamp);
}

// ── catalogue ───────────────────────────────────────────────────────────────

const catalogue = { q: '', tools: [], offset: 0, limit: 50, totalTools: null, filteredCount: null, truncated: false, toolset: null };

async function renderCatalogue(main, route, token) {
  const stamp = freshStamp();
  fill(main, 
    pageHead({
      title: 'Catalogue',
      sub: 'What an MCP client sees through /mcp: the meta-tools plus the tools of every connected server, ranked by filter_tools.',
      actions: [stamp, refreshButton()],
    }),
    h('div', { class: 'panel panel--notch' }, skeleton(4)),
  );
  document.title = 'Catalogue · muster console';

  const search = input({
    type: 'search',
    value: catalogue.q,
    placeholder: 'Search tools — e.g. read a file, or x_slack_*',
  });
  search.setAttribute('aria-label', 'Filter tools');
  const form = h('form', { class: 'toolbar', role: 'search' }, h('div', { class: 'search' }, search), h('button', { class: 'btn btn--sm btn--primary', type: 'submit' }, 'Filter'));
  const meta = h('div', { class: 'result-meta', 'aria-live': 'polite' });
  const tableHost = h('div', {});
  const moreHost = h('div', { class: 'panel__foot', hidden: true });

  let loadSeq = 0;
  async function load(q, { append = false } = {}) {
    const seq = ++loadSeq;
    catalogue.q = q;
    const offset = append ? catalogue.tools.length : 0;
    const params = new URLSearchParams({ limit: String(catalogue.limit), offset: String(offset) });
    if (q) params.set('q', q);
    meta.textContent = append ? 'Loading more…' : 'Filtering…';
    try {
      const res = await api(`/api/tools?${params}`);
      if (seq !== loadSeq || token !== app.viewToken) return;
      catalogue.tools = append ? catalogue.tools.concat(res.tools) : res.tools;
      catalogue.totalTools = res.totalTools;
      catalogue.filteredCount = res.filteredCount;
      catalogue.truncated = res.truncated;
      catalogue.toolset = res.toolset;
      draw();
      markFresh(stamp);
    } catch (err) {
      if (seq !== loadSeq || token !== app.viewToken) return;
      tableHost.replaceChildren(errorNotice(err, () => refresh()));
      meta.textContent = '';
    }
  }

  function draw() {
    const shown = catalogue.tools.length;
    const total = catalogue.q
      ? catalogue.filteredCount !== null && catalogue.filteredCount !== undefined
        ? catalogue.filteredCount
        : shown
      : catalogue.totalTools;
    const parts = [];
    if (catalogue.q) {
      parts.push(`Showing ${shown} of ${total ?? shown} matching tools`);
      if (catalogue.totalTools !== null && catalogue.totalTools !== undefined) {
        parts.push(`${fmtNum(catalogue.totalTools)} in catalogue`);
      }
    } else {
      parts.push(`Showing ${shown} of ${total ?? shown} tools`);
    }
    if (catalogue.toolset) parts.push(`toolset ${catalogue.toolset}`);
    meta.replaceChildren(...parts.map((p, i) => h('span', {}, i ? `· ${p}` : p)));

    if (!catalogue.tools.length) {
      tableHost.replaceChildren(
        catalogue.q
          ? emptyState(
              'No tools match',
              `Nothing matches “${catalogue.q}”. Try a different query or a pattern such as x_files_*.`,
              h('button', { class: 'btn btn--sm', type: 'button', onclick: () => { search.value = ''; load(''); } }, 'Clear search'),
            )
          : emptyState('No tools yet', 'Connect an MCP server or define a workflow; its tools appear here.'),
      );
    } else {
      const tbody = h('tbody', {});
      for (const tool of catalogue.tools) {
        const href = `#/tools/${enc(tool.name)}`;
        const approval = tool.approval ? `${tool.approval.setting || '—'}${tool.approval.source ? ` · ${tool.approval.source}` : ''}` : '—';
        const tr = h(
          'tr',
          {},
          h('td', {}, h('span', { class: 'name' }, h('a', { href }, tool.name))),
          h('td', { class: 'mono' }, tool.server || (tool.kind === 'core' ? 'muster' : '—')),
          h('td', { class: 'mono' }, tool.kind || 'tool'),
          h('td', { class: 'mono' }, approval),
          h('td', { class: 'wrap-cell' }, tool.summary || tool.description || h('span', { class: 'dash' }, '—')),
        );
        linkRow(tr, href);
        tbody.append(tr);
      }
      tableHost.replaceChildren(
        h(
          'div',
          { class: 'table-wrap' },
          h(
            'table',
            { class: 'table' },
            h(
              'thead',
              {},
              h(
                'tr',
                {},
                h('th', { scope: 'col' }, 'Tool'),
                h('th', { scope: 'col' }, 'Server'),
                h('th', { scope: 'col' }, 'Kind'),
                h('th', { scope: 'col' }, 'Approval'),
                h('th', { scope: 'col' }, 'Summary'),
              ),
            ),
            tbody,
          ),
        ),
      );
    }

    if (catalogue.truncated) {
      moreHost.hidden = false;
      moreHost.replaceChildren(
        h('span', {}, `${shown} shown · more available`),
        h('button', { class: 'btn btn--sm', type: 'button', onclick: (e) => withBusy(e.currentTarget, () => load(catalogue.q, { append: true }), 'Loading…') }, 'Load more'),
      );
    } else {
      moreHost.hidden = true;
      moreHost.replaceChildren();
    }
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    load(search.value.trim());
  });
  let debounce;
  search.addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => load(search.value.trim()), 280);
  });

  await load(catalogue.q);
  if (token !== app.viewToken) return;

  fill(main, 
    pageHead({
      title: 'Catalogue',
      sub: 'What an MCP client sees through /mcp: the meta-tools plus the tools of every connected server, ranked by filter_tools.',
      actions: [stamp, refreshButton()],
    }),
    form,
    meta,
    h('section', { class: 'panel panel--notch' }, tableHost, moreHost),
  );
}

async function renderTool(main, route, token) {
  const name = route.name;
  const stamp = freshStamp();
  const head = pageHead({
    back: { href: '#/catalogue', label: 'Catalogue' },
    title: name,
    sub: 'Loading tool…',
    actions: [stamp, refreshButton()],
  });
  fill(main, head, h('div', { class: 'panel' }, skeleton(3)));
  document.title = `${name} · muster console`;

  const res = await api(`/api/tools/${enc(name)}`).catch((err) => err);
  if (token !== app.viewToken) return;
  if (res instanceof Error) {
    fill(main, head, errorNotice(res, () => refresh()));
    return;
  }
  const tool = res;
  const head2 = pageHead({
    back: { href: '#/catalogue', label: 'Catalogue' },
    title: tool.title || tool.name || name,
    sub: `${tool.name || name}${tool.kind ? ` · ${tool.kind}` : ''}${tool.server ? ` · server ${tool.server}` : ''}`,
    actions: [stamp, refreshButton()],
  });

  const approval = tool.approval
    ? `${tool.approval.setting || '—'}${tool.approval.source ? ` · ${tool.approval.source}` : ''}${tool.approval.new ? ' · new' : ''}`
    : '—';
  const annotations = tool.annotations || {};
  const factsPanel = h(
    'section',
    { class: 'panel' },
    h('div', { class: 'panel__head' }, h('h2', {}, 'Facts'), h('span', { class: 'meta' }, tool.kind || 'tool')),
    kvList([
      ['Approval', approval],
      ['Read only', annotations.readOnlyHint === undefined ? '—' : annotations.readOnlyHint ? 'yes' : 'no'],
      ['Destructive', annotations.destructiveHint === undefined ? '—' : annotations.destructiveHint ? 'yes' : 'no'],
      ['Idempotent', annotations.idempotentHint === undefined ? '—' : annotations.idempotentHint ? 'yes' : 'no'],
      ['Open world', annotations.openWorldHint === undefined ? '—' : annotations.openWorldHint ? 'yes' : 'no'],
      ['Server', tool.server || '—'],
    ]),
  );

  const descriptionPanel = h(
    'section',
    { class: 'panel panel--notch' },
    h('div', { class: 'panel__head' }, h('h2', {}, 'Description')),
    h('p', { class: 'desc' }, tool.description || tool.summary || 'No description.'),
    tool.invocation ? h('p', { class: 'hint' }, tool.invocation) : null,
  );

  const schema = tool.inputSchema || {};
  const props = schema.properties || {};
  const required = new Set(schema.required || []);
  const propEntries = Object.entries(props);
  let schemaBlock;
  if (propEntries.length) {
    const tbody = h('tbody', {});
    for (const [propName, def] of propEntries) {
      let type = def.type || (def.anyOf ? 'any of' : def.oneOf ? 'one of' : 'any');
      if (Array.isArray(type)) type = type.join(' | ');
      if (type === 'array' && def.items?.type) type = `${def.items.type}[]`;
      const extras = [];
      if (required.has(propName)) extras.push('required');
      if (def.default !== undefined) extras.push(`default ${JSON.stringify(def.default)}`);
      if (def.enum) extras.push(`enum ${def.enum.join(', ')}`);
      tbody.append(
        h(
          'tr',
          {},
          h('td', {}, h('span', { class: 'name' }, propName)),
          h('td', { class: 'mono' }, type),
          h('td', { class: 'wrap-cell' }, def.description || '—', extras.length ? h('span', { class: 'sub' }, extras.join(' · ')) : null),
        ),
      );
    }
    schemaBlock = h(
      'div',
      { class: 'table-wrap' },
      h(
        'table',
        { class: 'table' },
        h(
          'thead',
          {},
          h('tr', {}, h('th', { scope: 'col' }, 'Argument'), h('th', { scope: 'col' }, 'Type'), h('th', { scope: 'col' }, 'Description')),
        ),
        tbody,
      ),
    );
  } else {
    schemaBlock = emptyState('No arguments', 'This tool takes no input.');
  }
  const schemaPanel = h(
    'section',
    { class: 'panel' },
    h('div', { class: 'panel__head' }, h('h2', {}, 'Input schema'), h('span', { class: 'meta' }, `${propEntries.length} argument${propEntries.length === 1 ? '' : 's'}`)),
    schemaBlock,
    h(
      'details',
      { class: 'raw' },
      h('summary', {}, 'Raw schema'),
      jsonCode({ inputSchema: tool.inputSchema, outputSchema: tool.outputSchema }),
    ),
  );

  fill(main, 
    head2,
    h(
      'div',
      { class: 'cols cols--wide-left' },
      h('div', { class: 'stack' }, descriptionPanel, schemaPanel),
      h('div', { class: 'stack' }, factsPanel),
    ),
  );
  markFresh(stamp);
}

// ── events ──────────────────────────────────────────────────────────────────

async function renderEvents(main, route, token) {
  const stamp = freshStamp();
  const head = pageHead({
    title: 'Events',
    sub: 'Recent changes and lifecycle events recorded by muster.',
    actions: [stamp, refreshButton()],
  });
  fill(main, head, h('div', { class: 'panel panel--notch' }, skeleton(5)));
  document.title = 'Events · muster console';

  const res = await api('/api/events?limit=100').catch((err) => err);
  if (token !== app.viewToken) return;
  if (res instanceof Error) {
    fill(main, head, errorNotice(res, () => refresh()));
    return;
  }
  const events = res.events;
  const warnings = events.filter((e) => String(e.type || '').toLowerCase() === 'warning').length;
  const head2 = pageHead({
    title: 'Events',
    sub: `${events.length} recent event${events.length === 1 ? '' : 's'}${warnings ? ` · ${warnings} warning${warnings === 1 ? '' : 's'}` : ''}`,
    actions: [stamp, refreshButton()],
  });
  fill(main, 
    head2,
    h(
      'section',
      { class: 'panel panel--notch' },
      events.length
        ? h('ul', { class: 'events' }, events.map(eventItem))
        : emptyState('No events recorded', 'Changes to MCP servers and workflows are recorded here.'),
    ),
  );
  markFresh(stamp);
}

// ── app shell ───────────────────────────────────────────────────────────────

const app = {
  instance: null,
  viewToken: 0,
};

function updateSidebar(inst) {
  const dot = document.getElementById('inst-dot');
  const stateEl = document.getElementById('inst-state');
  const endpointEl = document.getElementById('inst-endpoint');
  const metaEl = document.getElementById('inst-meta');
  if (!inst) {
    dot.className = 'inst__dot';
    stateEl.textContent = 'not connected';
    endpointEl.textContent = '—';
    metaEl.textContent = '';
    return;
  }
  const connected = Boolean(inst.connected);
  dot.className = `inst__dot ${connected ? 'inst__dot--ok' : 'inst__dot--err'}`;
  stateEl.textContent = connected ? 'connected' : 'unreachable';
  endpointEl.textContent = inst.endpoint || '—';
  endpointEl.title = inst.error || inst.endpoint || '';
  const cfg = inst.config || {};
  const bits = [];
  if (inst.version) bits.push(inst.version);
  if (cfg.mode) bits.push(`${cfg.mode} mode`);
  metaEl.textContent = bits.join(' · ');
}

async function loadInstance() {
  try {
    const inst = await api('/api/instance');
    app.instance = inst;
    updateSidebar(inst);
    return inst;
  } catch (err) {
    updateSidebar(null);
    return null;
  }
}

let lastRouteKey = null;

async function render({ keepScroll = false } = {}) {
  const route = parseRoute();
  const key = location.hash || '#/';
  const routeChanged = key !== lastRouteKey;
  lastRouteKey = key;
  setActiveNav(route.view);
  const main = document.getElementById('main');
  const token = ++app.viewToken;
  fill(main);
  if (routeChanged && !keepScroll) window.scrollTo(0, 0);

  loadInstance();

  const views = {
    overview: renderOverview,
    servers: renderServers,
    server: renderServer,
    workflows: renderWorkflows,
    executions: renderExecutions,
    workflow: renderWorkflow,
    execution: renderExecution,
    catalogue: renderCatalogue,
    tool: renderTool,
    events: renderEvents,
  };
  const view = views[route.view] || renderOverview;
  try {
    await view(main, route, token);
  } catch (err) {
    if (token !== app.viewToken) return;
    fill(main,
      pageHead({ title: 'Something went wrong', actions: [refreshButton()] }),
      errorNotice(err, () => refresh()),
    );
  } finally {
    if (
      token === app.viewToken &&
      app.currentStamp &&
      document.body.contains(app.currentStamp) &&
      app.currentStamp.textContent === 'loading…'
    ) {
      app.currentStamp.textContent = 'not updated';
    }
    if (token === app.viewToken) app.currentStamp = null;
  }
}

async function refresh() {
  const y = window.scrollY;
  await render({ keepScroll: true });
  window.scrollTo(0, y);
}

window.addEventListener('hashchange', () => render());
render();
