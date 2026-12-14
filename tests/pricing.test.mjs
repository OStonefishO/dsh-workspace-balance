import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { createPricingTable, costOf, resolveRate } from '../lib/pricing.js';

/** A synthetic feed with a weekday peak window and a holiday calendar. */
const feed = {
  currency: 'RMB',
  updatedAt: 123,
  calendars: { 'cn-holidays': { offDays: ['2026-10-01'] } },
  models: [
    {
      modelId: 'deepseek-v4-pro',
      inputCostPerMillion: 4.5,
      outputCostPerMillion: 13.5,
      cacheReadCostPerMillion: 0.15,
      cacheCreationCostPerMillion: 0,
      dailySlots: [{
        windows: [{ startMinute: 540, endMinute: 720 }, { startMinute: 840, endMinute: 1080 }],
        daysOfWeek: [1, 2, 3, 4, 5],
        calendar: 'cn-holidays',
        inputCostPerMillion: 9,
        outputCostPerMillion: 27,
        cacheReadCostPerMillion: 0.3,
        cacheCreationCostPerMillion: 0,
      }],
      contextTiers: [],
      timeRules: [],
    },
    {
      modelId: 'deepseek-flash',
      inputCostPerMillion: 2,
      outputCostPerMillion: 8,
      cacheReadCostPerMillion: 0.5,
      aliasPatterns: ['^deepseek-flash$'],
      dailySlots: [],
      contextTiers: [],
      timeRules: [],
    },
  ],
};

test('createPricingTable resolves exact ids, aliases, provider prefixes, and rejects junk', () => {
  const table = createPricingTable(feed);
  assert.ok(table);
  assert.equal(table.modelCount, 2);
  assert.ok(table.ratesFor('deepseek-flash'));
  assert.ok(table.ratesFor('provider/deepseek-flash'));
  assert.ok(table.ratesFor('deepseek-v4-pro'));
  assert.equal(table.ratesFor('unknown-model'), undefined);
  assert.equal(createPricingTable({ currency: 'USD', models: [] }), null);
  assert.equal(createPricingTable(null), null);
  assert.equal(createPricingTable({ currency: 'RMB', models: [{ modelId: 'x' }] }), null);
});

test('resolveRate picks the weekday Beijing peak window and bills off-peak otherwise', () => {
  const table = createPricingTable(feed);
  const rates = table.ratesFor('deepseek-v4-pro');
  // 2026-12-14 is a Monday; 10:00 Beijing == 02:00 UTC.
  const mondayPeak = Date.UTC(2026, 11, 14, 2, 0, 0);
  const peak = resolveRate(rates, mondayPeak, 1000);
  assert.equal(peak.slot, 0);
  assert.equal(peak.prices.inputPerMillion, 9);
  assert.equal(peak.prices.outputPerMillion, 27);

  // 08:00 Beijing on the same Monday is before the first window.
  const beforePeak = Date.UTC(2026, 11, 14, 0, 0, 0);
  const off = resolveRate(rates, beforePeak, 1000);
  assert.equal(off.slot, -1);
  assert.equal(off.prices.inputPerMillion, 4.5);
});

test('resolveRate treats a calendar off-day as off-peak', () => {
  const table = createPricingTable(feed);
  const rates = table.ratesFor('deepseek-v4-pro');
  // 2026-10-01 (Thursday, a configured off-day) at 10:00 Beijing.
  const holidayPeak = Date.UTC(2026, 9, 1, 2, 0, 0);
  const resolved = resolveRate(rates, holidayPeak, 1000);
  assert.equal(resolved.slot, -1);
  assert.equal(resolved.prices.inputPerMillion, 4.5);
});

test('costOf bills input, output, and cache buckets per million', () => {
  const usage = { inputTokens: 1000, outputTokens: 2000, cacheReadTokens: 500, cacheWriteTokens: 100 };
  const prices = { inputPerMillion: 2, outputPerMillion: 8, cacheReadPerMillion: 0.5, cacheWritePerMillion: 1 };
  assert.equal(costOf(usage, prices), 0.01835);
  // Omitting cache rates falls back to the plain input rate.
  assert.equal(costOf(usage, { inputPerMillion: 2, outputPerMillion: 8 }), (1000 * 2 + 2000 * 8 + 500 * 2 + 100 * 2) / 1e6);
});

test('the local token-usage price cache, when present, parses into a usable table', (t) => {
  const file = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'token-usage', 'pricing.ccsa.json');
  if (!existsSync(file)) {
    t.skip('no local pricing cache');
    return;
  }
  const table = createPricingTable(JSON.parse(readFileSync(file, 'utf8')));
  assert.ok(table, 'feed should parse');
  assert.ok(table.modelCount > 0);
  assert.ok(table.ratesFor('deepseek-flash'), 'deepseek-flash should be priced');
});
