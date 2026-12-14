import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const code = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

/** Minimal React stand-in: seeded useState values, inert effects. */
const React = {
  seed: [],
  index: 0,
  Fragment: Symbol.for('react.fragment'),
  createElement(type, props, ...children) {
    return { type, props: props ?? {}, children };
  },
  useState(initial) {
    const value = this.index < this.seed.length ? this.seed[this.index] : initial;
    this.index += 1;
    return [value, () => {}];
  },
  useRef(initial) {
    this.index += 1;
    return { current: initial };
  },
  useEffect() {
    this.index += 1;
  },
};

function loadPlugin() {
  let definition;
  const fakeWindow = {
    __ModuleLoader__: { load(def) { definition = def; } },
    addEventListener() {},
    removeEventListener() {},
  };
  const fakeDocument = { addEventListener() {}, removeEventListener() {}, visibilityState: 'visible' };
  // eslint-disable-next-line no-new-func
  new Function('window', 'document', code)(fakeWindow, fakeDocument);
  assert.ok(definition, 'module definition should be captured');
  assert.equal(definition.id, 'dsh-workspace-balance');
  const plugin = definition.factory((id) => {
    if (id === 'react') return React;
    throw new Error(`unexpected require: ${id}`);
  });
  const dicts = {};
  let registration;
  const ctx = {
    effect(fn) { return fn(); },
    locale: {
      register(ns, value) { Object.assign(dicts, value); return () => {}; },
      bind() { return (key) => dicts.zh?.[key]; },
    },
    slots: {
      inject(_name, callback) { return callback(); },
      register(options, component) { registration = { options, component }; return () => {}; },
    },
  };
  plugin.apply(ctx);
  return { registration, plugin };
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(' ');
  if (typeof node === 'object') {
    if (node.type === 'style') return '';
    return textOf(node.children ?? []);
  }
  return '';
}

function findButton(node) {
  if (node === null || typeof node !== 'object') return undefined;
  if (node.type === 'button') return node;
  for (const child of node.children ?? []) {
    const found = findButton(child);
    if (found !== undefined) return found;
  }
  return undefined;
}

function render(component, seed, props) {
  React.seed = seed;
  React.index = 0;
  const tree = component(props);
  return { tree, button: findButton(tree), text: textOf(tree) };
}

function renderReady(component, data, props) {
  return render(component, [0, { phase: 'ready', data, error: undefined, busy: false }], { sessionId: data.sessionId, ...props });
}

const READY = {
  ok: true,
  sessionId: 'session-1',
  workspace: { cwd: 'D:/work' },
  balance: { status: 'ready', currency: 'CNY', recharge: 10, bonus: 2.34, total: 12.34, checkedAt: 1_800_000_005_000 },
  consumption: {
    currency: 'CNY',
    cost: 0.56,
    costState: 'ready',
    requests: 3,
    tokens: { total: 1234 },
    unpricedRecords: 0,
    sessionCount: 2,
  },
  pricing: { source: 'gitee', updatedAt: 1_797_035_781 },
  backfill: { missing: 0, pending: 0, running: false, supported: true },
  asOf: 1_800_000_000_000,
};

test('registers the HUD in conversation.session.header.utilities', () => {
  const { registration } = loadPlugin();
  assert.ok(registration);
  assert.equal(registration.options.name, 'conversation.session.header.utilities');
  assert.equal(registration.options.id, 'workspace-balance');
  assert.equal(registration.options.order, 0);
  assert.equal(registration.options.locale, 'workspaceBalance');
  assert.deepEqual(registration.options.inject('session-1'), { sessionId: 'session-1' });
  assert.equal(typeof registration.component, 'function');
});

test('renders balance and workspace cost once data is ready', () => {
  const { registration } = loadPlugin();
  const { tree, button, text } = renderReady(registration.component, READY);
  assert.ok(button);
  assert.equal(tree.type, React.Fragment);
  assert.match(text, /¥12\.34/);
  assert.match(text, /本区消费/);
  assert.match(text, /¥0\.56/);
  assert.match(button.props.title, /DeepSeek 账户余额/);
  assert.match(button.props.title, /当前工作区累计消费/);
  assert.match(button.props.title, /价目表更新于/);
  assert.equal(button.props['data-workspace-balance'], 'hud');
});

test('shows loading placeholders before the first answer', () => {
  const { registration } = loadPlugin();
  const { text } = render(registration.component, [0, { phase: 'loading', busy: true }], { sessionId: 'session-1' });
  assert.match(text, /…/);
  assert.doesNotMatch(text, /¥/);
});

test('does not show a previous session summary after the session changes', () => {
  const { registration } = loadPlugin();
  const { text } = render(registration.component, [0, { phase: 'ready', data: READY, busy: false }], { sessionId: 'session-2' });
  assert.match(text, /…/);
  assert.doesNotMatch(text, /¥12\.34/);
});

test('shows signed-out balance and token fallback when pricing is unavailable', () => {
  const { registration } = loadPlugin();
  const data = {
    ...READY,
    balance: { status: 'signed-out' },
    consumption: {
      currency: 'CNY',
      cost: 0,
      costState: 'unavailable',
      requests: 1,
      tokens: { total: 1_234_567 },
      unpricedRecords: 1,
      sessionCount: 1,
    },
  };
  const { text, button } = renderReady(registration.component, data);
  assert.match(text, /未登录/);
  assert.match(text, /1\.2M tok/);
  assert.match(button.props.title, /价目表未就绪/);
});

test('shows a dash and the error in the tooltip when nothing was ever loaded', () => {
  const { registration } = loadPlugin();
  const { button, text } = render(
    registration.component,
    [0, { phase: 'error', data: undefined, error: 'HTTP 500', busy: false }],
    { sessionId: 'session-1' },
  );
  assert.match(text, /—/);
  assert.match(button.props.title, /刷新失败: HTTP 500/);
});

test('keeps the last good numbers after a failed refresh and marks them stale', () => {
  const { registration } = loadPlugin();
  const { button, text } = render(
    registration.component,
    [0, { phase: 'error', data: READY, error: 'HTTP 500', busy: false }],
    { sessionId: 'session-1' },
  );
  assert.match(text, /¥12\.34/);
  assert.match(text, /¥0\.56/);
  assert.match(button.props.title, /HTTP 500.*上次成功，可能已过期/);
});

test('marks a workspace as backfilling while history is still loading', () => {
  const { registration } = loadPlugin();
  const data = { ...READY, backfill: { missing: 2, pending: 1, running: true, supported: true } };
  const { button, text } = renderReady(registration.component, data);
  assert.match(text, /¥0\.56…/);
  assert.match(button.props.title, /正在回填历史会话/);
});

test('does not present an unpriced workspace as ¥0.00', () => {
  const { registration } = loadPlugin();
  const data = {
    ...READY,
    consumption: {
      currency: 'CNY',
      cost: 0,
      costState: 'unpriced',
      requests: 2,
      tokens: { total: 2000 },
      unpricedRecords: 2,
      sessionCount: 1,
    },
  };
  const { button, text } = renderReady(registration.component, data);
  assert.match(text, /未计价/);
  assert.doesNotMatch(text, /¥0\.00/);
  assert.match(button.props.title, /2 条记录暂无法计价/);
});

test('explains an unavailable balance service in the tooltip', () => {
  const { registration } = loadPlugin();
  const data = { ...READY, balance: { status: 'unavailable' } };
  const { button, text } = renderReady(registration.component, data);
  assert.match(text, /—/);
  assert.match(button.props.title, /余额服务不可用/);
});

test('switches to short labels in narrow layouts', () => {
  const { registration } = loadPlugin();
  const { text } = renderReady(registration.component, READY, { useMediaQuery: () => true });
  assert.match(text, /余 ¥12\.34/);
  assert.match(text, /消 ¥0\.56/);
});

test('marks the button busy while a refresh is in flight', () => {
  const { registration } = loadPlugin();
  const { button } = renderReady(registration.component, READY);
  assert.equal(button.props['aria-busy'], undefined);
  const busy = render(
    registration.component,
    [0, { phase: 'ready', data: READY, error: undefined, busy: true }],
    { sessionId: 'session-1' },
  );
  assert.equal(busy.button.props['aria-busy'], 'true');
  assert.match(busy.button.props.title, /刷新中…/);
});

test('returns null when the slot passes no session id', () => {
  const { registration } = loadPlugin();
  React.seed = [0, { phase: 'loading', busy: false }];
  React.index = 0;
  assert.equal(registration.component({ sessionId: '' }), null);
});
