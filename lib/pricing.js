/**
 * Local cost estimation over a public model price feed.
 *
 * The feed shape (models with per-million RMB rates, context tiers, daily
 * peak slots, dated time rules, and shared calendars) follows the public
 * model-price-table feed consumed by the DSH token-usage ecosystem; the
 * resolver chain here is a compact re-implementation of the same rules:
 * time rule -> context tier -> daily slot -> base rates.
 *
 * All money values are RMB (the feed's `currency` must be `RMB`). Nothing in
 * this module does I/O.
 */

/** The feed's daily peak windows are defined in Beijing time (UTC+8). */
export const SLOT_TZ_OFFSET_HOURS = 8;

/** A finite, non-negative number. */
const isRate = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** The minute-of-day (0..1439) of a Unix-seconds timestamp under a fixed UTC offset. */
export function localMinuteOfDay(epochSeconds, tzOffsetHours = SLOT_TZ_OFFSET_HOURS) {
  const local = epochSeconds + tzOffsetHours * 3600;
  const secondOfDay = ((local % 86400) + 86400) % 86400;
  return Math.floor(secondOfDay / 60);
}

/** The ISO weekday (1=Monday .. 7=Sunday) under a fixed UTC offset. */
export function localWeekday(epochSeconds, tzOffsetHours = SLOT_TZ_OFFSET_HOURS) {
  const localDay = Math.floor((epochSeconds + tzOffsetHours * 3600) / 86400);
  return (((localDay + 3) % 7) + 7) % 7 + 1;
}

/** Format a UTC-offset integer day number as `YYYY-MM-DD`. */
function dayKeyFromLocalDayNumber(localDay) {
  const dt = new Date(localDay * 86_400_000);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${String(y).padStart(4, '0')}-${m}-${d}`;
}

/** The `YYYY-MM-DD` calendar date of a Unix-seconds timestamp under a fixed UTC offset. */
export function localDayKey(epochSeconds, tzOffsetHours = SLOT_TZ_OFFSET_HOURS) {
  const localDay = Math.floor((epochSeconds + tzOffsetHours * 3600) / 86400);
  return dayKeyFromLocalDayNumber(localDay);
}

/** Whether a daily slot applies on a calendar date (`offDays` > `workDays` > `daysOfWeek`). */
function slotAppliesOnDay(slot, dayKey, weekday) {
  if (Array.isArray(slot.offDays) && slot.offDays.includes(dayKey)) return false;
  if (Array.isArray(slot.workDays) && slot.workDays.includes(dayKey)) return true;
  const days = slot.daysOfWeek;
  return !Array.isArray(days) || days.length === 0 || days.includes(weekday);
}

/** The first daily slot whose window contains the timestamp; -1 when off-peak. */
export function matchingDailySlot(slots, epochSeconds, tzOffsetHours = SLOT_TZ_OFFSET_HOURS) {
  if (!Array.isArray(slots) || slots.length === 0) return -1;
  const minute = localMinuteOfDay(epochSeconds, tzOffsetHours);
  const weekday = localWeekday(epochSeconds, tzOffsetHours);
  const dayKey = localDayKey(epochSeconds, tzOffsetHours);
  for (let index = 0; index < slots.length; index += 1) {
    const slot = slots[index];
    if (!slotAppliesOnDay(slot, dayKey, weekday)) continue;
    for (const window of slot.windows) {
      if (window.startMinute <= minute && minute < window.endMinute) return index;
    }
  }
  return -1;
}

/** Map one raw rate node onto per-million prices. */
function pricingOf(node) {
  return {
    inputPerMillion: node.inputCostPerMillion,
    outputPerMillion: node.outputCostPerMillion,
    ...(isRate(node.cacheReadCostPerMillion) ? { cacheReadPerMillion: node.cacheReadCostPerMillion } : {}),
    ...(isRate(node.cacheCreationCostPerMillion) ? { cacheWritePerMillion: node.cacheCreationCostPerMillion } : {}),
  };
}

/** Coerce a calendar map: `{ [id]: { offDays?, workDays? } }`. */
function coerceCalendars(value) {
  const out = {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return out;
  for (const [id, raw] of Object.entries(value)) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue;
    const dates = (list) => (Array.isArray(list) ? list.filter((d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(d)) : []);
    const offDays = dates(raw.offDays);
    const workDays = dates(raw.workDays);
    const offSet = new Set(offDays);
    out[id] = {
      ...(offDays.length > 0 ? { offDays } : {}),
      ...(workDays.filter((d) => !offSet.has(d)).length > 0 ? { workDays: workDays.filter((d) => !offSet.has(d)) } : {}),
    };
  }
  return out;
}

/** Coerce raw daily slots; invalid entries are dropped. */
function coerceSlots(value, calendars) {
  if (!Array.isArray(value)) return [];
  const slots = [];
  for (const raw of value) {
    if (typeof raw !== 'object' || raw === null) continue;
    if (!Array.isArray(raw.windows)) continue;
    if (!isRate(raw.inputCostPerMillion) || !isRate(raw.outputCostPerMillion)) continue;
    const windows = raw.windows
      .filter((w) => typeof w === 'object' && w !== null && isRate(w.startMinute) && isRate(w.endMinute))
      .map((w) => ({ startMinute: w.startMinute, endMinute: w.endMinute }));
    if (windows.length === 0) continue;
    const days = Array.isArray(raw.daysOfWeek)
      ? [...new Set(raw.daysOfWeek.filter((d) => Number.isInteger(d) && d >= 1 && d <= 7))]
      : [];
    const calendar = typeof raw.calendar === 'string' ? calendars[raw.calendar] : undefined;
    slots.push({
      windows,
      ...(days.length > 0 ? { daysOfWeek: days } : {}),
      ...(calendar?.offDays !== undefined ? { offDays: calendar.offDays } : {}),
      ...(calendar?.workDays !== undefined ? { workDays: calendar.workDays } : {}),
      rates: pricingOf(raw),
    });
  }
  return slots;
}

/** Coerce raw context tiers; invalid entries are dropped. */
function coerceTiers(value, calendars) {
  if (!Array.isArray(value)) return [];
  const tiers = [];
  for (const raw of value) {
    if (typeof raw !== 'object' || raw === null) continue;
    if (!isRate(raw.threshold) || !isRate(raw.inputCostPerMillion) || !isRate(raw.outputCostPerMillion)) continue;
    tiers.push({
      threshold: raw.threshold,
      rates: pricingOf(raw),
      ...(Array.isArray(raw.dailySlots) ? { dailySlots: coerceSlots(raw.dailySlots, calendars) } : {}),
    });
  }
  return tiers;
}

/** Coerce raw dated time rules; invalid entries are dropped. */
function coerceTimeRules(value, calendars) {
  if (!Array.isArray(value)) return [];
  const rules = [];
  for (const raw of value) {
    if (typeof raw !== 'object' || raw === null) continue;
    if (!isRate(raw.startTime) || !isRate(raw.endTime)) continue;
    if (!isRate(raw.inputCostPerMillion) || !isRate(raw.outputCostPerMillion)) continue;
    rules.push({
      startTime: raw.startTime,
      endTime: raw.endTime,
      rates: pricingOf(raw),
      ...(Array.isArray(raw.contextTiers) ? { contextTiers: coerceTiers(raw.contextTiers, calendars) } : {}),
      ...(Array.isArray(raw.dailySlots) ? { dailySlots: coerceSlots(raw.dailySlots, calendars) } : {}),
    });
  }
  return rules;
}

/** Build one model's full rule set from a raw feed row. */
function modelRatesOf(raw, calendars) {
  return {
    base: pricingOf(raw),
    contextTiers: coerceTiers(raw.contextTiers, calendars),
    dailySlots: coerceSlots(raw.dailySlots, calendars),
    timeRules: coerceTimeRules(raw.timeRules, calendars),
  };
}

/** Compile a feed alias pattern (full-span, case-insensitive); invalid patterns are skipped. */
function compileAliasPattern(pattern) {
  if (typeof pattern !== 'string' || !pattern.startsWith('^') || !pattern.endsWith('$')) return null;
  try {
    return new RegExp(pattern, 'i');
  } catch {
    return null;
  }
}

/** The provider-prefix-stripped model name (`provider/model` -> `model`). */
function providerSuffix(name) {
  const parts = name.split('/');
  return parts.length > 1 && parts.every((part) => part !== '') ? parts[parts.length - 1] : undefined;
}

/** Whether a compiled pattern spans the whole name. */
function matchesFull(regex, name) {
  const match = regex.exec(name);
  return match !== null && match.index === 0 && match[0].length === name.length;
}

/**
 * Build a pricing table from a parsed feed. Returns null when the feed cannot
 * be used (wrong envelope, not RMB, or no usable model rows).
 * @param {unknown} feed - parsed `model_pricing.json`.
 * @returns {{ currency: string, updatedAt: number, modelCount: number, ratesFor: (name: string) => object | undefined } | null}
 */
export function createPricingTable(feed) {
  if (typeof feed !== 'object' || feed === null) return null;
  if (!Array.isArray(feed.models)) return null;
  if (feed.currency !== undefined && feed.currency !== 'RMB') return null;
  const calendars = coerceCalendars(feed.calendars);
  const models = new Map();
  const exact = new Map();
  const patterns = [];
  const addExact = (name, id) => {
    if (typeof name !== 'string' || name === '') return;
    const key = name.toLowerCase();
    const hits = exact.get(key) ?? new Set();
    hits.add(id);
    exact.set(key, hits);
  };
  for (const raw of feed.models) {
    if (typeof raw !== 'object' || raw === null) continue;
    const modelId = raw.modelId;
    if (typeof modelId !== 'string' || modelId === '') continue;
    if (!isRate(raw.inputCostPerMillion) || !isRate(raw.outputCostPerMillion)) continue;
    if (models.has(modelId)) continue;
    models.set(modelId, modelRatesOf(raw, calendars));
    addExact(modelId, modelId);
    if (Array.isArray(raw.aliases)) {
      for (const alias of raw.aliases) addExact(alias, modelId);
    }
    if (Array.isArray(raw.aliasPatterns)) {
      for (const pattern of raw.aliasPatterns) {
        const regex = compileAliasPattern(pattern);
        if (regex !== null) patterns.push({ modelId, regex });
      }
    }
  }
  if (models.size === 0) return null;
  const cache = new Map();
  const resolveId = (rawName) => {
    if (typeof rawName !== 'string' || rawName === '') return undefined;
    if (cache.has(rawName)) return cache.get(rawName);
    const suffix = providerSuffix(rawName);
    let result;
    let exactHit = false;
    for (const candidate of [rawName, ...(suffix === undefined ? [] : [suffix])]) {
      const hits = exact.get(candidate.toLowerCase());
      if (hits !== undefined) {
        exactHit = true;
        // A known-but-ambiguous exact name is never guessed.
        if (hits.size === 1) result = [...hits][0];
        break;
      }
    }
    if (!exactHit) {
      const hits = new Set();
      for (const { modelId, regex } of patterns) {
        for (const candidate of suffix === undefined ? [rawName] : [rawName, suffix]) {
          if (matchesFull(regex, candidate)) hits.add(modelId);
        }
      }
      result = hits.size === 1 ? [...hits][0] : undefined;
    }
    cache.set(rawName, result);
    return result;
  };
  return {
    currency: typeof feed.currency === 'string' ? feed.currency : 'RMB',
    updatedAt: typeof feed.updatedAt === 'number' ? feed.updatedAt : 0,
    modelCount: models.size,
    ratesFor(rawName) {
      const id = resolveId(rawName);
      return id === undefined ? undefined : models.get(id);
    },
  };
}

/** Pick the context tier whose threshold the request reaches (highest such threshold). */
function resolveTier(tiers, contextTokens) {
  let best;
  for (const tier of tiers) {
    if (tier.threshold <= contextTokens && (best === undefined || tier.threshold > best.threshold)) best = tier;
  }
  return best;
}

/**
 * Resolve the prices one request was billed at: dated time rule first, then
 * context tier, then daily peak slot, else base rates. A rule without its own
 * slots bills flat inside its window (slots never inherit down).
 * @param {object} rates - a model's full rule set from createPricingTable.
 * @param {number} timeMs - the request's epoch milliseconds.
 * @param {number} contextTokens - input-side tokens (tier approximation).
 * @param {number} [tzOffsetHours] - offset for daily windows (default UTC+8).
 * @returns {{ prices: object, slot: number }}
 */
export function resolveRate(rates, timeMs, contextTokens, tzOffsetHours = SLOT_TZ_OFFSET_HOURS) {
  const seconds = Math.floor(timeMs / 1000);
  const rule = rates.timeRules.find((r) => seconds >= r.startTime && seconds <= r.endTime) ?? null;
  const tiers = rule?.contextTiers !== undefined ? rule.contextTiers : rates.contextTiers;
  const tier = tiers.length > 0 ? resolveTier(tiers, contextTokens) : undefined;
  const node = tier !== undefined
    ? { rates: tier.rates, slots: tier.dailySlots ?? [] }
    : rule !== null
      ? { rates: rule.rates, slots: rule.dailySlots ?? [] }
      : { rates: rates.base, slots: rates.dailySlots };
  const slot = matchingDailySlot(node.slots, seconds, tzOffsetHours);
  return { prices: slot >= 0 ? node.slots[slot].rates : node.rates, slot };
}

/**
 * Billed cost (RMB) of one usage at resolved per-million prices. Cache buckets
 * fall back to the plain input rate when their own rate is omitted.
 */
export function costOf(usage, prices) {
  const M = 1_000_000;
  const cacheRead = prices.cacheReadPerMillion ?? prices.inputPerMillion;
  const cacheWrite = prices.cacheWritePerMillion ?? prices.inputPerMillion;
  return (
    (usage.inputTokens * prices.inputPerMillion)
    + (usage.outputTokens * prices.outputPerMillion)
    + ((usage.cacheReadTokens ?? 0) * cacheRead)
    + ((usage.cacheWriteTokens ?? 0) * cacheWrite)
  ) / M;
}
