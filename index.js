/**
 * Host half of `dsh-workspace-balance`.
 *
 * Serves one read-only route, `GET /workspace-balance/summary?session=<id>`,
 * that answers two figures for the Session's workspace (its header `cwd`):
 *
 * - `balance`: the signed-in DeepSeek account's recharge and bonus wallets,
 *   read through the Host `deepseekAccount.getBalance()` service.
 * - `consumption`: the workspace's accumulated usage cost in RMB, estimated
 *   locally from Session-log token usage and a public model price feed.
 *
 * Token usage is observed from `session/event` (`assistant/message` and
 * `compaction/summary`) and backfilled once per Session from
 * `sessionQuery.readSession()` so history before installation is included.
 * Records persist under `$DSH_HOME/workspace-balance/usage.jsonl`; the price
 * feed cache lives in the same directory. No usage data leaves this machine.
 */
import { promises as fsp } from 'node:fs';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createPricingTable, costOf, resolveRate } from './lib/pricing.js';
import {
  addRecordToTotals,
  coerceRecord,
  contextTokensOf,
  cwdKey,
  effectiveModelOf,
  emptyTotals,
  mergeTotals,
  recordFromEvent,
} from './lib/usage.js';

/** Plugin name; keep it equal to the patch row id. */
export const name = 'workspace-balance';

/** The exact route this plugin serves. */
const ROUTE_PATH = '/workspace-balance/summary';

/** Public model price feeds (domestic mirror first, GitHub mirror second). */
const PRICE_FEED_URLS = [
  'https://gitee.com/oyw125/model-price-table/raw/master/model_pricing.json',
  'https://raw.githubusercontent.com/LaoYueHanNi/model-price-table/master/model_pricing.json',
];

const PRICE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const PRICE_FETCH_TIMEOUT_MS = 15_000;
const BALANCE_TTL_MS = 15_000;
const CATALOG_TTL_MS = 30_000;

/** Normalize a raw admission verdict into undefined (admitted) or an HTTP status. */
function statusFromVerdict(verdict) {
  if (typeof verdict !== 'object' || verdict === null) return 503;
  if ('rejection' in verdict) {
    const status = verdict.rejection;
    return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 503;
  }
  const peer = verdict.peer;
  if (typeof peer !== 'object' || peer === null) return 503;
  if (peer.signal?.aborted === true) return 401;
  const kind = peer.principal?.kind;
  if (typeof kind !== 'string' || kind === '') return 503;
  return kind === 'owner' ? undefined : 403;
}

/** Whether a request is a same-origin browser fetch (or a non-browser client). */
function isSameOriginFetch(req) {
  const site = req.headers['sec-fetch-site'];
  return site === undefined || site === 'same-origin' || site === 'none';
}

/** The plain-text status line for a refusal. */
function refusalText(status) {
  if (status === 401) return 'unauthorized';
  if (status === 503) return 'service unavailable';
  return 'forbidden';
}

/** Write one JSON response that must never be cached. */
function sendJson(res, status, payload) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

/** Read and parse a JSON file; null when absent or invalid. */
async function readJsonFile(file) {
  let text;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Write text atomically through a sibling temp file. */
async function writeFileAtomic(file, text) {
  const tmp = `${file}.tmp`;
  await fsp.writeFile(tmp, text, 'utf8');
  await fsp.rename(tmp, file);
}

/** Pick the CNY wallet (else USD, else the first) and its numeric amount. */
function pickWallet(wallets) {
  if (!Array.isArray(wallets)) return undefined;
  const usable = wallets.filter((wallet) => typeof wallet?.currency === 'string');
  const pick = usable.find((wallet) => wallet.currency === 'CNY')
    ?? usable.find((wallet) => wallet.currency === 'USD')
    ?? usable[0];
  if (pick === undefined) return undefined;
  const amount = Number(pick.balance);
  return {
    currency: pick.currency,
    balance: Number.isFinite(amount) ? amount : undefined,
  };
}

/**
 * Project the Host account balance verdict into the route's `balance` shape.
 * The total only sums wallets of the recharge wallet's currency; a bonus
 * wallet in another currency is reported separately and never added in.
 * @param {unknown} raw - the Host `getBalance()` result.
 */
export function normalizeBalance(raw) {
  if (raw === null) return { status: 'signed-out' };
  if (typeof raw !== 'object' || raw.status !== 'ready') return { status: 'failed' };
  const recharge = pickWallet(raw.value);
  const bonus = pickWallet(raw.bonusWallets);
  if (recharge === undefined && bonus === undefined) return { status: 'failed' };
  const currency = recharge?.currency ?? bonus?.currency ?? 'CNY';
  const sameCurrencyBonus = bonus !== undefined && bonus.currency === currency;
  const rechargeAmount = recharge?.balance ?? 0;
  const bonusAmount = sameCurrencyBonus && bonus.balance !== undefined && bonus.balance > 0 ? bonus.balance : 0;
  return {
    status: 'ready',
    currency,
    recharge: recharge?.balance,
    bonus: sameCurrencyBonus ? bonus.balance : undefined,
    ...(bonus !== undefined && !sameCurrencyBonus
      ? { bonusCurrency: bonus.currency, bonusBalance: bonus.balance }
      : {}),
    total: rechargeAmount + bonusAmount,
  };
}

/** Yield to the event loop so long background backfills never starve requests. */
const yieldToLoop = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Host plugin.
 * @param {any} ctx - Cordis plugin context.
 */
export function apply(ctx) {
  const logger = typeof ctx.logger === 'function' ? ctx.logger('workspace-balance') : console;
  const home = process.env.DSH_HOME !== undefined && process.env.DSH_HOME.trim() !== ''
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh');
  const dataDir = join(home, 'workspace-balance');
  const usageFile = join(dataDir, 'usage.jsonl');
  const stateFile = join(dataDir, 'state.json');
  const pricingFile = join(dataDir, 'pricing.json');
  const vendorPricingFile = join(home, 'token-usage', 'pricing.ccsa.json');

  /** @type {Map<string, any>} request id -> usage record */
  const records = new Map();
  /** @type {Map<string, ReturnType<typeof emptyTotals>>} session id -> aggregate */
  const sessionTotals = new Map();
  /** @type {Map<string, string>} session id -> working directory */
  const cwdBySession = new Map();
  /** Sessions whose durable log has been folded once. */
  const backfilled = new Set();

  let pricing = null; // { table, source, updatedAt }
  let disposed = false;
  let writeChain = Promise.resolve();
  let saveTimer = null;

  const safeGet = (service) => {
    try {
      return typeof ctx.get === 'function' ? ctx.get(service) : undefined;
    } catch {
      return undefined;
    }
  };

  // ---- balance reader (optional service) -----------------------------------
  let readBalance;
  ctx.inject(['deepseekAccount'], (accountCtx) => {
    accountCtx.effect(() => {
      const account = accountCtx.deepseekAccount;
      if (typeof account?.getBalance !== 'function') return () => {};
      readBalance = () => account.getBalance({
        version: process.env.DSH_CLIENT_VERSION !== undefined && process.env.DSH_CLIENT_VERSION !== ''
          ? process.env.DSH_CLIENT_VERSION
          : '0.0.0',
        locale: Intl.DateTimeFormat().resolvedOptions().locale || 'zh-CN',
        timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
      });
      return () => { readBalance = undefined; };
    }, 'workspace-balance: account balance');
  });

  let balanceCache = { at: 0, result: undefined };
  let balancePending;

  /** Read the current balance, coalescing concurrent polls and caching briefly. */
  async function currentBalance() {
    const now = Date.now();
    if (balanceCache.result !== undefined && now - balanceCache.at < BALANCE_TTL_MS) return balanceCache.result;
    if (balancePending !== undefined) return balancePending;
    if (typeof readBalance !== 'function') return { status: 'unavailable', checkedAt: Date.now() };
    balancePending = (async () => {
      let result;
      try {
        result = { ...normalizeBalance(await readBalance()), checkedAt: Date.now() };
      } catch (error) {
        result = {
          status: 'failed',
          message: error instanceof Error ? error.message : String(error),
          checkedAt: Date.now(),
        };
      }
      balanceCache = { at: Date.now(), result };
      return result;
    })();
    try {
      return await balancePending;
    } finally {
      balancePending = undefined;
    }
  }

  // ---- pricing -------------------------------------------------------------
  function adoptPricing(raw, source) {
    const table = createPricingTable(raw);
    if (table === null) return false;
    pricing = { table, source: source ?? 'cache', updatedAt: table.updatedAt };
    rebuildSessionTotals();
    return true;
  }

  async function refreshPricing() {
    for (const url of PRICE_FEED_URLS) {
      if (disposed) return false;
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(PRICE_FETCH_TIMEOUT_MS) });
        if (!response.ok) continue;
        const raw = await response.json();
        if (adoptPricing(raw, url.includes('gitee') ? 'gitee' : 'github')) {
          await fsp.mkdir(dataDir, { recursive: true }).catch(() => {});
          await writeFileAtomic(pricingFile, JSON.stringify(raw)).catch((error) => {
            logger.warn?.('[workspace-balance] cannot cache pricing feed:', error);
          });
          return true;
        }
      } catch (error) {
        logger.warn?.('[workspace-balance] pricing feed failed:', url, error instanceof Error ? error.message : error);
      }
    }
    return false;
  }

  let pricingRefresh = null;
  let lastPricingAttempt = 0;

  /** Refresh pricing at most once at a time, recording the attempt time for throttling. */
  function requestPricingRefresh() {
    if (pricingRefresh !== null) return pricingRefresh;
    lastPricingAttempt = Date.now();
    pricingRefresh = refreshPricing().finally(() => { pricingRefresh = null; });
    return pricingRefresh;
  }

  // ---- usage records -------------------------------------------------------
  function costOfRecord(record) {
    if (pricing === null) return undefined;
    const rates = pricing.table.ratesFor(effectiveModelOf(record));
    if (rates === undefined) return undefined;
    const { prices } = resolveRate(rates, record.time, contextTokensOf(record.usage));
    return costOf(record.usage, prices);
  }

  function rebuildSessionTotals() {
    sessionTotals.clear();
    for (const record of records.values()) {
      const totals = sessionTotals.get(record.sessionId) ?? emptyTotals();
      addRecordToTotals(totals, record, costOfRecord(record));
      sessionTotals.set(record.sessionId, totals);
    }
  }

  function enqueueWrite(task) {
    writeChain = writeChain
      .then(task)
      .catch((error) => logger.warn?.('[workspace-balance] persist failed:', error));
    return writeChain;
  }

  function appendStored(record) {
    enqueueWrite(async () => {
      await fsp.mkdir(dataDir, { recursive: true });
      await fsp.appendFile(usageFile, `${JSON.stringify(record)}\n`, 'utf8');
    });
  }

  function addRecord(record) {
    if (record === null || typeof record?.id !== 'string' || records.has(record.id)) return false;
    records.set(record.id, record);
    if (typeof record.cwd === 'string' && record.cwd !== '') cwdBySession.set(record.sessionId, record.cwd);
    const totals = sessionTotals.get(record.sessionId) ?? emptyTotals();
    addRecordToTotals(totals, record, costOfRecord(record));
    sessionTotals.set(record.sessionId, totals);
    appendStored(record);
    return true;
  }

  function scheduleSaveState() {
    if (disposed) return;
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      const snapshot = {
        version: 1,
        backfilled: [...backfilled],
        cwds: Object.fromEntries(cwdBySession),
      };
      enqueueWrite(async () => {
        await fsp.mkdir(dataDir, { recursive: true });
        await writeFileAtomic(stateFile, JSON.stringify(snapshot));
      });
    }, 1500);
    if (typeof saveTimer.unref === 'function') saveTimer.unref();
  }

  // ---- session catalog & backfill -----------------------------------------
  let catalog = null; // { at, sessions: [{ id, cwd }] }

  async function sessionsCatalog(force) {
    const now = Date.now();
    if (!force && catalog !== null && now - catalog.at < CATALOG_TTL_MS) return catalog.sessions;
    const sq = safeGet('sessionQuery');
    if (typeof sq?.listSessions !== 'function') return catalog?.sessions ?? [];
    try {
      const list = await sq.listSessions();
      const sessions = [];
      for (const record of Array.isArray(list) ? list : []) {
        const header = record?.header ?? record?.session ?? record;
        const id = header?.id ?? record?.id;
        if (typeof id !== 'string' || id === '') continue;
        sessions.push({ id, cwd: typeof header?.cwd === 'string' && header.cwd !== '' ? header.cwd : undefined });
      }
      catalog = { at: Date.now(), sessions };
      for (const session of sessions) {
        if (session.cwd !== undefined && !cwdBySession.has(session.id)) cwdBySession.set(session.id, session.cwd);
      }
      return sessions;
    } catch (error) {
      logger.warn?.('[workspace-balance] cannot list sessions:', error);
      return catalog?.sessions ?? [];
    }
  }

  const backfillQueue = new Map(); // workspace key -> cwd
  let backfillRunning = false;

  function scheduleBackfill(cwd) {
    const key = cwdKey(cwd);
    if (key === '') return;
    backfillQueue.set(key, cwd);
    if (!backfillRunning) {
      backfillRunning = true;
      void runBackfill().finally(() => {
        backfillRunning = false;
        if (disposed || backfillQueue.size === 0) return;
        const next = [...backfillQueue.values()];
        backfillQueue.clear();
        for (const nextCwd of next) scheduleBackfill(nextCwd);
      });
    }
  }

  function foldSnapshot(snapshot, fallbackCwd) {
    const header = snapshot?.session;
    const sessionId = header?.id;
    if (typeof sessionId !== 'string' || sessionId === '') return;
    const cwd = typeof header?.cwd === 'string' && header.cwd !== '' ? header.cwd : fallbackCwd;
    if (typeof cwd === 'string' && cwd !== '') cwdBySession.set(sessionId, cwd);
    const inherited = typeof snapshot?.inheritedEventCount === 'number' && snapshot.inheritedEventCount >= 0
      ? snapshot.inheritedEventCount
      : 0;
    const events = Array.isArray(snapshot?.events) ? snapshot.events : [];
    for (const event of events) {
      if (typeof event?.seq === 'number' && event.seq < inherited) continue;
      const record = recordFromEvent(event, sessionId, cwd);
      if (record !== null) addRecord(record);
    }
  }

  async function runBackfill() {
    const sq = safeGet('sessionQuery');
    if (typeof sq?.readSession !== 'function') return;
    while (!disposed && backfillQueue.size > 0) {
      const first = backfillQueue.entries().next().value;
      if (first === undefined) break;
      const [key] = first;
      backfillQueue.delete(key);
      const sessions = await sessionsCatalog(true);
      for (const session of sessions) {
        if (disposed) return;
        if (cwdKey(session.cwd) !== key) continue;
        if (backfilled.has(session.id)) continue;
        let snapshot;
        try {
          snapshot = await sq.readSession(session.id);
        } catch (error) {
          logger.warn?.('[workspace-balance] cannot read session log:', session.id, error instanceof Error ? error.message : error);
          backfilled.add(session.id);
          scheduleSaveState();
          continue;
        }
        try {
          foldSnapshot(snapshot, session.cwd);
        } catch (error) {
          logger.warn?.('[workspace-balance] cannot fold session log:', session.id, error);
        }
        backfilled.add(session.id);
        scheduleSaveState();
        await yieldToLoop();
      }
    }
  }

  // ---- workspace resolution & summary -------------------------------------
  function rememberCwd(sessionId, cwd) {
    if (typeof cwd !== 'string' || cwd === '') return;
    if (cwdBySession.get(sessionId) !== cwd) {
      cwdBySession.set(sessionId, cwd);
      scheduleSaveState();
    }
  }

  async function resolveSessionCwd(sessionId) {
    const sessions = safeGet('sessions');
    const live = typeof sessions?.get === 'function' ? sessions.get(sessionId) : undefined;
    const liveCwd = live?.header?.cwd;
    if (typeof liveCwd === 'string' && liveCwd !== '') {
      rememberCwd(sessionId, liveCwd);
      return liveCwd;
    }
    const known = cwdBySession.get(sessionId);
    if (known !== undefined) return known;
    const list = await sessionsCatalog(false);
    const hit = list.find((session) => session.id === sessionId);
    if (hit?.cwd !== undefined) {
      rememberCwd(sessionId, hit.cwd);
      return hit.cwd;
    }
    return undefined;
  }

  function summarizeWorkspace(cwd, sessionId) {
    const key = cwdKey(cwd);
    const totals = emptyTotals();
    let sessionCount = 0;
    if (key === '') {
      const own = sessionTotals.get(sessionId);
      if (own !== undefined) {
        mergeTotals(totals, own);
        sessionCount = 1;
      }
    } else {
      for (const [sid, sessionTotal] of sessionTotals) {
        const sessionCwd = cwdBySession.get(sid);
        const match = sessionCwd !== undefined ? cwdKey(sessionCwd) === key : sid === sessionId;
        if (!match) continue;
        mergeTotals(totals, sessionTotal);
        sessionCount += 1;
      }
    }
    const pricedRequests = totals.requests - totals.unpriced;
    const costState = pricing === null
      ? 'unavailable'
      : totals.unpriced === 0
        ? 'ready'
        : pricedRequests === 0
          ? 'unpriced'
          : 'partial';
    return { totals, sessionCount, costState };
  }

  // ---- route ---------------------------------------------------------------
  ctx.inject(['webServer', 'connection'], (webCtx) => {
    const webServer = webCtx.webServer;
    const connection = webCtx.connection;
    webCtx.effect(() => webServer.register({
      kind: 'exact',
      path: ROUTE_PATH,
      handler: async (req, res, peer) => {
        let rejection;
        try {
          if (peer !== undefined) {
            rejection = statusFromVerdict({ peer });
          } else if (typeof connection?.admit === 'function') {
            rejection = statusFromVerdict(connection.admit({
              headers: req.headers,
              method: req.method,
              url: req.url,
              socket: req.socket,
            }));
          }
        } catch {
          rejection = 503;
        }
        if (rejection !== undefined) {
          res.writeHead(rejection, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
          res.end(refusalText(rejection));
          return;
        }
        if (!isSameOriginFetch(req)) {
          res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
          res.end('forbidden');
          return;
        }
        if (req.method !== 'GET') {
          res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8', 'allow': 'GET' });
          res.end('method not allowed');
          return;
        }
        const url = new URL(req.url ?? '/', 'http://localhost');
        const sessionId = url.searchParams.get('session') ?? '';
        if (sessionId === '') {
          sendJson(res, 400, { ok: false, error: 'missing session' });
          return;
        }
        try {
          await ready;
          const cwd = await resolveSessionCwd(sessionId);
          if (cwd !== undefined) scheduleBackfill(cwd);

          // A manual refresh (click on the HUD) may also re-fetch the feed; a
          // missing feed is retried on its own with a longer backoff.
          const wantsPricingRefresh = url.searchParams.get('refresh') === '1';
          if (wantsPricingRefresh && Date.now() - lastPricingAttempt >= 30_000) {
            await Promise.race([
              requestPricingRefresh(),
              new Promise((resolve) => setTimeout(resolve, 2500)),
            ]);
          } else if (pricing === null && Date.now() - lastPricingAttempt >= 60_000) {
            void requestPricingRefresh().catch(() => {});
          }

          const key = cwdKey(cwd);
          let missingSessions = 0;
          if (key !== '') {
            const list = await sessionsCatalog(false);
            missingSessions = list.filter((session) => cwdKey(session.cwd) === key && !backfilled.has(session.id)).length;
          }

          const { totals, sessionCount, costState } = summarizeWorkspace(cwd, sessionId);
          const balance = await currentBalance();
          sendJson(res, 200, {
            ok: true,
            sessionId,
            workspace: { cwd: cwd ?? null, key },
            balance,
            consumption: {
              currency: 'CNY',
              cost: costState === 'unavailable' || costState === 'unpriced' ? 0 : totals.cost,
              costState,
              requests: totals.requests,
              tokens: {
                input: totals.inputTokens,
                output: totals.outputTokens,
                cacheRead: totals.cacheReadTokens,
                cacheWrite: totals.cacheWriteTokens,
                total: totals.tokens,
              },
              unpricedRecords: totals.unpriced,
              sessionCount,
              lastTime: totals.lastTime,
            },
            pricing: pricing === null
              ? { source: 'unavailable', updatedAt: 0 }
              : { source: pricing.source, updatedAt: pricing.updatedAt },
            backfill: {
              missing: missingSessions,
              pending: backfillQueue.size,
              running: backfillRunning,
              supported: typeof safeGet('sessionQuery')?.readSession === 'function',
            },
            asOf: Date.now(),
          });
        } catch (error) {
          logger.warn?.('[workspace-balance] summary failed:', error);
          sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
        }
      },
    }), 'workspace-balance: summary route');
  });

  // ---- live usage observation ---------------------------------------------
  ctx.on('session/event', (session, event) => {
    try {
      const type = event?.type;
      if (type !== 'assistant/message' && type !== 'compaction/summary') return;
      const sessionId = session?.id;
      if (typeof sessionId !== 'string' || sessionId === '') return;
      const sessionCwd = typeof session?.header?.cwd === 'string' && session.header.cwd !== ''
        ? session.header.cwd
        : cwdBySession.get(sessionId);
      if (sessionCwd !== undefined) rememberCwd(sessionId, sessionCwd);
      const record = recordFromEvent(event, sessionId, sessionCwd);
      if (record !== null) addRecord(record);
    } catch (error) {
      logger.warn?.('[workspace-balance] cannot record session usage:', error);
    }
  });

  // ---- initial load --------------------------------------------------------
  const ready = (async () => {
    try {
      await fsp.mkdir(dataDir, { recursive: true });

      const state = await readJsonFile(stateFile);
      if (state !== null && typeof state === 'object') {
        if (Array.isArray(state.backfilled)) {
          for (const id of state.backfilled) if (typeof id === 'string') backfilled.add(id);
        }
        if (typeof state.cwds === 'object' && state.cwds !== null) {
          for (const [id, cwd] of Object.entries(state.cwds)) {
            if (typeof cwd === 'string' && cwd !== '' && !cwdBySession.has(id)) cwdBySession.set(id, cwd);
          }
        }
      }

      let usageText = null;
      try {
        usageText = await fsp.readFile(usageFile, 'utf8');
      } catch (error) {
        if (error?.code !== 'ENOENT') logger.warn?.('[workspace-balance] cannot read usage log:', error);
      }
      if (usageText !== null && usageText !== '') {
        for (const line of usageText.split('\n')) {
          if (line.trim() === '') continue;
          let parsed;
          try {
            parsed = JSON.parse(line);
          } catch {
            continue;
          }
          const record = coerceRecord(parsed);
          if (record === null || records.has(record.id)) continue;
          records.set(record.id, record);
          if (record.cwd !== undefined) cwdBySession.set(record.sessionId, record.cwd);
        }
      }

      // Pricing cache first (no network wait): our own cache, else the
      // token-usage plugin's cached feed when that plugin has been used.
      let raw = await readJsonFile(pricingFile);
      let source = 'cache';
      let stale = true;
      try {
        const stat = await fsp.stat(pricingFile);
        stale = Date.now() - stat.mtimeMs > PRICE_MAX_AGE_MS;
      } catch {
        stale = true;
      }
      if (raw === null && existsSync(vendorPricingFile)) {
        raw = await readJsonFile(vendorPricingFile);
        source = 'token-usage-cache';
      }
      if (raw !== null) adoptPricing(raw, source);
      rebuildSessionTotals();
      if (stale || pricing === null) {
        void requestPricingRefresh().catch(() => {});
      }
    } catch (error) {
      logger.warn?.('[workspace-balance] initialization failed:', error);
    }
  })();

  ctx.effect(() => () => {
    disposed = true;
    if (saveTimer !== null) clearTimeout(saveTimer);
  }, 'workspace-balance: timers');
}
