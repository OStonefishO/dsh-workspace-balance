/**
 * Pure usage helpers shared by the Host half and the tests.
 *
 * A usage record is the smallest durable fact this plugin keeps:
 * one provider request's token usage attributed to a Session (and, through
 * the Session header, to a workspace directory). Nothing here performs I/O.
 */

/** The dsh-worktree layout: `<repo>/.dsh/gitworktree/<branch>` belongs to `<repo>`. */
const WORKTREE_LAYOUT = /[/\\]\.dsh[/\\]gitworktree[/\\][^/\\]+/u;

/** Whether path comparison is case-insensitive on this platform. */
const CASE_INSENSITIVE_PATHS = process.platform === 'win32';

/**
 * Fold a worktree checkout onto its repository root; any other path is
 * returned unchanged.
 * @param {unknown} cwd - a working directory string.
 * @returns {string | undefined} the folded directory, or undefined for a non-string/empty value.
 */
export function belongedCwdOf(cwd) {
  if (typeof cwd !== 'string' || cwd === '') return undefined;
  const match = WORKTREE_LAYOUT.exec(cwd);
  return match === null ? cwd : cwd.slice(0, match.index);
}

/**
 * Normalize a working directory to the key used for workspace comparison:
 * worktrees folded, trailing separators removed, separators unified, and
 * case folded on Windows.
 * @param {unknown} cwd - a working directory string.
 * @returns {string} the comparison key, or '' when the input names no directory.
 */
export function cwdKey(cwd) {
  const folded = belongedCwdOf(cwd);
  if (folded === undefined) return '';
  const unified = folded.replace(/\\/gu, '/').replace(/\/+$/u, '');
  return CASE_INSENSITIVE_PATHS ? unified.toLowerCase() : unified;
}

/** A finite, non-negative count, or undefined. */
function countOf(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * Normalize a provider usage payload (DSH `TokenUsage` or Anthropic spelling)
 * into the four bucket counts. Returns undefined when no count is usable.
 * @param {unknown} usage - an opaque usage payload.
 * @returns {{ inputTokens: number, outputTokens: number, cacheReadTokens: number, cacheWriteTokens: number } | undefined}
 */
export function normalizeUsage(usage) {
  if (typeof usage !== 'object' || usage === null) return undefined;
  const raw = /** @type {Record<string, unknown>} */ (usage);
  const input = countOf(raw.inputTokens) ?? countOf(raw.input_tokens) ?? countOf(raw.prompt_tokens);
  const output = countOf(raw.outputTokens) ?? countOf(raw.output_tokens);
  if (input === undefined || output === undefined) return undefined;
  return {
    inputTokens: input,
    outputTokens: output,
    cacheReadTokens: countOf(raw.cacheReadTokens) ?? countOf(raw.cache_read_input_tokens) ?? 0,
    cacheWriteTokens: countOf(raw.cacheWriteTokens) ?? countOf(raw.cache_creation_input_tokens) ?? 0,
  };
}

/**
 * Build one usage record from a durable Session event. Recognized events:
 * - `assistant/message` — a provider completion with `data.usage` and a
 *   `data.message` carrying id, model, and provider.
 * - `compaction/summary` — the summarize call that compacts history.
 * Other event types return null.
 * @param {any} event - a Session event.
 * @param {string} sessionId - the owning Session id.
 * @param {string | undefined} cwd - the Session's working directory.
 * @returns {object | null} a usage record, or null when the event carries none.
 */
export function recordFromEvent(event, sessionId, cwd) {
  if (typeof sessionId !== 'string' || sessionId === '') return null;
  if (typeof event !== 'object' || event === null) return null;
  const type = event.type;
  const time = countOf(event.time) ?? 0;
  if (type === 'assistant/message') {
    const data = event.data;
    const usage = normalizeUsage(data?.usage);
    if (usage === undefined) return null;
    const message = data?.message;
    const id = typeof message?.id === 'string' && message.id !== '' ? message.id : undefined;
    if (id === undefined) return null;
    const source = message?.source;
    return {
      id,
      sessionId,
      ...(cwd !== undefined && cwd !== '' ? { cwd } : {}),
      time,
      model: typeof source?.model === 'string' ? source.model : '',
      provider: typeof source?.provider === 'string' ? source.provider : '',
      usage,
    };
  }
  if (type === 'compaction/summary') {
    const data = event.data;
    const usage = normalizeUsage(data?.usage);
    if (usage === undefined) return null;
    const seq = countOf(event.seq);
    return {
      id: `compaction:${sessionId}:${seq ?? time}`,
      sessionId,
      ...(cwd !== undefined && cwd !== '' ? { cwd } : {}),
      time,
      model: typeof data?.model === 'string' ? data.model : '',
      provider: typeof data?.provider === 'string' ? data.provider : '',
      usage,
      kind: 'compaction',
    };
  }
  return null;
}

/** Coerce an arbitrary value into a stored usage record, or null when malformed. */
export function coerceRecord(value) {
  if (typeof value !== 'object' || value === null) return null;
  const raw = /** @type {Record<string, any>} */ (value);
  if (typeof raw.id !== 'string' || raw.id === '') return null;
  if (typeof raw.sessionId !== 'string' || raw.sessionId === '') return null;
  const usage = normalizeUsage(raw.usage);
  if (usage === undefined) return null;
  const time = countOf(raw.time) ?? 0;
  const record = {
    id: raw.id,
    sessionId: raw.sessionId,
    time,
    model: typeof raw.model === 'string' ? raw.model : '',
    provider: typeof raw.provider === 'string' ? raw.provider : '',
    ...(typeof raw.responseModel === 'string' && raw.responseModel !== '' ? { responseModel: raw.responseModel } : {}),
    usage,
    ...(raw.kind === 'compaction' ? { kind: 'compaction' } : {}),
  };
  const cwd = belongedCwdOf(raw.cwd);
  if (cwd !== undefined) record.cwd = cwd;
  return record;
}

/** The model a record is billed under: the response model when the provider reported one. */
export function effectiveModelOf(record) {
  return record.responseModel ?? record.model ?? '';
}

/** The input-side context size used to pick a context tier. */
export function contextTokensOf(usage) {
  return (usage?.inputTokens ?? 0) + (usage?.cacheReadTokens ?? 0) + (usage?.cacheWriteTokens ?? 0);
}

/** The four input/output buckets summed. */
export function totalTokensOf(usage) {
  return (usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0)
    + (usage?.cacheReadTokens ?? 0) + (usage?.cacheWriteTokens ?? 0);
}

/** An empty per-session or per-workspace aggregate. */
export function emptyTotals() {
  return {
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    tokens: 0,
    cost: 0,
    unpriced: 0,
    lastTime: 0,
  };
}

/**
 * Add one record's counts and (already computed) cost into an aggregate.
 * @param {ReturnType<typeof emptyTotals>} totals - mutated in place.
 * @param {object} record - a usage record.
 * @param {number | undefined} cost - the record's cost, or undefined when unpriced.
 */
export function addRecordToTotals(totals, record, cost) {
  const usage = record.usage;
  totals.requests += 1;
  totals.inputTokens += usage.inputTokens;
  totals.outputTokens += usage.outputTokens;
  totals.cacheReadTokens += usage.cacheReadTokens ?? 0;
  totals.cacheWriteTokens += usage.cacheWriteTokens ?? 0;
  totals.tokens += totalTokensOf(usage);
  if (typeof cost === 'number' && Number.isFinite(cost)) {
    totals.cost += cost;
  } else {
    totals.unpriced += 1;
  }
  if (record.time > totals.lastTime) totals.lastTime = record.time;
}

/** Fold one aggregate into another (mutating the destination). */
export function mergeTotals(into, from) {
  into.requests += from.requests;
  into.inputTokens += from.inputTokens;
  into.outputTokens += from.outputTokens;
  into.cacheReadTokens += from.cacheReadTokens;
  into.cacheWriteTokens += from.cacheWriteTokens;
  into.tokens += from.tokens;
  into.cost += from.cost;
  into.unpriced += from.unpriced;
  if (from.lastTime > into.lastTime) into.lastTime = from.lastTime;
}
