import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Drive the Host half with a stand-in Cordis context: one route handler,
 * captured Session-event listener, fake sessionQuery, and a fake account.
 */
async function createHarness() {
  const home = mkdtempSync(join(tmpdir(), 'dsh-workspace-balance-'));
  const workspace = join(home, 'workspace');
  const other = join(home, 'other');
  mkdirSync(join(home, 'token-usage'), { recursive: true });
  const feed = {
    currency: 'RMB',
    updatedAt: 1,
    calendars: {},
    models: [{
      modelId: 'deepseek-flash',
      inputCostPerMillion: 2,
      outputCostPerMillion: 8,
      cacheReadCostPerMillion: 0.5,
      aliasPatterns: ['^deepseek-flash$'],
      dailySlots: [],
      contextTiers: [],
      timeRules: [],
    }],
  };
  writeFileSync(join(home, 'token-usage', 'pricing.ccsa.json'), JSON.stringify(feed));

  const previousHome = process.env.DSH_HOME;
  const previousFetch = globalThis.fetch;
  process.env.DSH_HOME = home;
  globalThis.fetch = () => Promise.reject(new Error('offline in test'));

  const routes = [];
  const listeners = [];
  const accountCalls = [];
  const sessionQuery = {
    async listSessions() {
      return [
        { header: { id: 's1', cwd: workspace } },
        { header: { id: 's2', cwd: workspace } },
        { header: { id: 's3', cwd: other } },
      ];
    },
    async readSession(id) {
      if (id === 's1') {
        return {
          session: { id: 's1', cwd: workspace },
          inheritedEventCount: 1,
          events: [
            // Inherited fork history: must not be counted again.
            {
              seq: 0,
              time: 1000,
              type: 'assistant/message',
              data: {
                usage: { inputTokens: 999999, outputTokens: 999999 },
                message: { id: 'inherited', source: { provider: 'p', model: 'deepseek-flash' } },
              },
            },
            {
              seq: 1,
              time: 2000,
              type: 'assistant/message',
              data: {
                usage: { inputTokens: 1000, outputTokens: 2000, cacheReadTokens: 0, cacheWriteTokens: 0 },
                message: { id: 'hist-1', source: { provider: 'deepseek-account', model: 'deepseek-flash' } },
              },
            },
          ],
        };
      }
      if (id === 's2') {
        return {
          session: { id: 's2', cwd: workspace },
          inheritedEventCount: 0,
          events: [{
            seq: 2,
            time: 3000,
            type: 'compaction/summary',
            data: { model: 'deepseek-flash', provider: 'deepseek-account', usage: { inputTokens: 500, outputTokens: 1000 } },
          }],
        };
      }
      return { session: { id, cwd: other }, inheritedEventCount: 0, events: [] };
    },
  };
  const deepseekAccount = {
    async getBalance(meta) {
      accountCalls.push(meta);
      return {
        status: 'ready',
        value: [{ currency: 'CNY', balance: '10.00' }],
        bonusWallets: [{ currency: 'CNY', balance: '2.34' }],
      };
    },
  };
  const services = {
    sessionQuery,
    deepseekAccount,
    webServer: {
      register(route) {
        routes.push(route);
        return () => {};
      },
    },
    connection: {
      admit() {
        return { peer: { principal: { kind: 'owner' } } };
      },
    },
  };
  const makeCtx = (extra = {}) => ({
    logger: () => console,
    get(name) {
      if (name in extra) return extra[name];
      return services[name];
    },
    inject(deps, callback) {
      const sub = {};
      for (const dep of deps) sub[dep] = services[dep];
      return callback(makeCtx({ ...extra, ...sub }));
    },
    effect(fn) {
      return fn();
    },
    on(event, listener) {
      listeners.push({ event, listener });
      return () => {};
    },
    ...extra,
  });

  const host = await import('../index.js');
  assert.equal(host.name, 'workspace-balance');
  host.apply(makeCtx());
  assert.equal(routes.length, 1, 'one route should register');
  assert.equal(routes[0].path, '/workspace-balance/summary');

  const call = async (request) => {
    const req = {
      headers: {},
      method: 'GET',
      url: '/workspace-balance/summary?session=s2',
      socket: {},
      ...request,
    };
    const res = {
      status: 0,
      headers: {},
      body: '',
      writeHead(status, headers) {
        this.status = status;
        this.headers = headers ?? {};
      },
      end(body) {
        this.body = body ?? '';
      },
    };
    await routes[0].handler(req, res, { principal: { kind: 'owner' } });
    let json;
    try {
      json = JSON.parse(res.body);
    } catch {
      json = undefined;
    }
    return { res, json };
  };

  const cleanup = () => {
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    globalThis.fetch = previousFetch;
    rmSync(home, { recursive: true, force: true });
  };

  return { call, listeners, accountCalls, cleanup, workspace, other };
}

test('serves balance and workspace consumption from live and backfilled usage', async () => {
  const harness = await createHarness();
  try {
    // Live capture: one assistant/message for s2 -> (100000*2 + 100000*8)/1e6 = 1.0 RMB.
    const listener = harness.listeners.find((entry) => entry.event === 'session/event');
    assert.ok(listener, 'session/event listener should be registered');
    listener.listener(
      { id: 's2', header: { cwd: harness.workspace } },
      {
        type: 'assistant/message',
        time: 4000,
        seq: 3,
        data: {
          usage: { inputTokens: 100000, outputTokens: 100000, cacheReadTokens: 0, cacheWriteTokens: 0 },
          message: { id: 'live-1', source: { provider: 'deepseek-account', model: 'deepseek-flash' } },
        },
      },
    );

    const first = await harness.call({});
    assert.equal(first.res.status, 200);
    assert.equal(first.json.ok, true);
    assert.equal(first.json.workspace.cwd, harness.workspace);
    assert.equal(first.json.balance.status, 'ready');
    assert.equal(first.json.balance.total, 12.34);
    assert.equal(first.json.balance.recharge, 10);
    assert.equal(first.json.balance.bonus, 2.34);
    assert.equal(first.json.consumption.requests >= 1, true);
    assert.equal(harness.accountCalls[0].timezoneOffsetSeconds !== undefined, true);

    // Wait for the background backfill (s1 history 0.018 + s2 compaction 0.009).
    let last;
    const deadline = Date.now() + 2000;
    do {
      last = await harness.call({});
      if (last.json.consumption.requests === 3) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    } while (Date.now() < deadline);

    const consumption = last.json.consumption;
    assert.equal(consumption.requests, 3);
    assert.equal(consumption.costState, 'ready');
    assert.equal(consumption.sessionCount, 2);
    assert.ok(Math.abs(consumption.cost - 1.027) < 1e-9, `expected 1.027, got ${consumption.cost}`);
    // Inherited fork history (999999 tokens) must be skipped.
    assert.equal(consumption.tokens.total, 204500);
    assert.equal(consumption.unpricedRecords, 0);
  } finally {
    harness.cleanup();
  }
});

test('rejects malformed requests and cross-origin reads', async () => {
  const harness = await createHarness();
  try {
    const missing = await harness.call({ url: '/workspace-balance/summary' });
    assert.equal(missing.res.status, 400);
    assert.equal(missing.json.ok, false);

    const crossSite = await harness.call({ headers: { 'sec-fetch-site': 'cross-site' } });
    assert.equal(crossSite.res.status, 403);

    const post = await harness.call({ method: 'POST' });
    assert.equal(post.res.status, 405);
  } finally {
    harness.cleanup();
  }
});
