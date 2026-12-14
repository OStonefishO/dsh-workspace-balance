import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const code = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

/** Minimal React stand-in: seeded useState values, inert effects. */
const React = {
  seed: [],
  index: 0,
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
  if (typeof node === 'object') return textOf(node.children ?? []);
  return '';
}

function render(component, seed, props) {
  React.seed = seed;
  React.index = 0;
  const tree = component(props);
  return { tree, text: textOf(tree) };
}

const READY = {
  phase: 'ready',
  data: {
    ok: true,
    sessionId: 'session-1',
    workspace: { cwd: 'D:/work' },
    balance: { status: 'ready', currency: 'CNY', recharge: 10, bonus: 2.34, total: 12.34 },
    consumption: {
      currency: 'CNY',
      cost: 0.56,
      costState: 'ready',
      requests: 3,
      tokens: { total: 1234 },
      unpricedRecords: 0,
      sessionCount: 2,
    },
    asOf: 1_800_000_000_000,
  },
  error: undefined,
};

test('registers the HUD in conversation.session.header.utilities', () => {
  const { registration } = loadPlugin();
  assert.ok(registration);
  assert.equal(registration.options.name, 'conversation.session.header.utilities');
  assert.equal(registration.options.id, 'workspace-balance');
  assert.equal(registration.options.order, 0);
  assert.equal(registration.options.locale, 'workspaceBalance');
  assert.equal(typeof registration.component, 'function');
});

test('renders balance and workspace cost once data is ready', () => {
  const { registration } = loadPlugin();
  const { tree, text } = render(registration.component, [0, READY], { sessionId: 'session-1' });
  assert.equal(tree.type, 'button');
  assert.match(text, /¥12\.34/);
  assert.match(text, /¥0\.56/);
  assert.match(tree.props.title, /DeepSeek 账户余额/);
  assert.match(tree.props.title, /当前工作区累计消费/);
  assert.equal(tree.props['data-workspace-balance'], 'hud');
});

test('shows loading placeholders before the first answer', () => {
  const { registration } = loadPlugin();
  const { text } = render(registration.component, [0, { phase: 'loading' }], { sessionId: 'session-1' });
  assert.match(text, /…/);
  assert.doesNotMatch(text, /¥/);
});

test('shows signed-out balance and token fallback when pricing is unavailable', () => {
  const { registration } = loadPlugin();
  const state = {
    phase: 'ready',
    data: {
      ...READY.data,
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
    },
  };
  const { text } = render(registration.component, [0, state], { sessionId: 'session-1' });
  assert.match(text, /未登录/);
  assert.match(text, /1\.2M tok/);
});

test('shows a dash and the error in the tooltip on refresh failure', () => {
  const { registration } = loadPlugin();
  const { tree, text } = render(registration.component, [0, { phase: 'error', error: 'HTTP 500' }], { sessionId: 'session-1' });
  assert.match(text, /—/);
  assert.match(tree.props.title, /HTTP 500/);
});

test('returns null when the slot passes no session id', () => {
  const { registration } = loadPlugin();
  React.seed = [0, { phase: 'loading' }];
  React.index = 0;
  assert.equal(registration.component({ sessionId: '' }), null);
});
