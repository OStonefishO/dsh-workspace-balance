import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addRecordToTotals,
  belongedCwdOf,
  coerceRecord,
  contextTokensOf,
  cwdKey,
  effectiveModelOf,
  emptyTotals,
  mergeTotals,
  normalizeUsage,
  recordFromEvent,
  totalTokensOf,
} from '../lib/usage.js';

test('normalizeUsage accepts DSH and Anthropic spellings', () => {
  assert.deepEqual(normalizeUsage({ inputTokens: 10, outputTokens: 20, cacheReadTokens: 3, cacheWriteTokens: 4 }), {
    inputTokens: 10,
    outputTokens: 20,
    cacheReadTokens: 3,
    cacheWriteTokens: 4,
  });
  assert.deepEqual(normalizeUsage({ input_tokens: 5, output_tokens: 6, cache_read_input_tokens: 7 }), {
    inputTokens: 5,
    outputTokens: 6,
    cacheReadTokens: 7,
    cacheWriteTokens: 0,
  });
  assert.equal(normalizeUsage({ inputTokens: 1 }), undefined);
  assert.equal(normalizeUsage(null), undefined);
  assert.equal(normalizeUsage({ inputTokens: -1, outputTokens: 2 }), undefined);
});

test('recordFromEvent builds a record from assistant/message', () => {
  const event = {
    type: 'assistant/message',
    time: 1_800_000_000_000,
    seq: 7,
    data: {
      usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 900, cacheWriteTokens: 0 },
      message: { id: 'msg-1', source: { provider: 'deepseek-account', model: 'deepseek-flash' } },
    },
  };
  const record = recordFromEvent(event, 'session-1', 'D:\\work\\repo');
  assert.deepEqual(record, {
    id: 'msg-1',
    sessionId: 'session-1',
    cwd: 'D:\\work\\repo',
    time: 1_800_000_000_000,
    model: 'deepseek-flash',
    provider: 'deepseek-account',
    usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 900, cacheWriteTokens: 0 },
  });
  assert.equal(effectiveModelOf(record), 'deepseek-flash');
  assert.equal(contextTokensOf(record.usage), 1000);
  assert.equal(totalTokensOf(record.usage), 1050);
});

test('recordFromEvent builds a record from compaction/summary', () => {
  const event = {
    type: 'compaction/summary',
    time: 42,
    seq: 9,
    data: { model: 'deepseek-v4-pro', provider: 'deepseek-account', usage: { inputTokens: 1, outputTokens: 2 } },
  };
  const record = recordFromEvent(event, 'session-2');
  assert.equal(record.id, 'compaction:session-2:9');
  assert.equal(record.kind, 'compaction');
  assert.equal(record.model, 'deepseek-v4-pro');
  assert.equal('cwd' in record, false);
});

test('recordFromEvent ignores events without usage or with other types', () => {
  assert.equal(recordFromEvent({ type: 'assistant/message', data: {} }, 's'), null);
  assert.equal(recordFromEvent({ type: 'turn/end', data: { usage: { inputTokens: 1, outputTokens: 1 } } }, 's'), null);
  assert.equal(recordFromEvent(null, 's'), null);
});

test('coerceRecord round-trips a stored record and rejects malformed rows', () => {
  const stored = {
    id: 'msg-1',
    sessionId: 's',
    time: 5,
    model: 'deepseek-flash',
    provider: 'deepseek-account',
    cwd: 'D:/repo/.dsh/gitworktree/feature',
    usage: { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 0 },
  };
  const record = coerceRecord(stored);
  assert.equal(record.cwd, 'D:/repo');
  assert.equal(record.usage.outputTokens, 2);
  assert.equal(coerceRecord({ id: 'x' }), null);
});

test('cwdKey folds worktree checkouts and trailing separators', () => {
  assert.equal(belongedCwdOf('D:/repo/.dsh/gitworktree/feature/src'), 'D:/repo');
  assert.equal(belongedCwdOf('D:/repo'), 'D:/repo');
  assert.equal(belongedCwdOf(''), undefined);
  const expected = process.platform === 'win32' ? 'd:/work/repo' : 'D:/work/repo';
  assert.equal(cwdKey('D:\\work\\repo\\'), expected);
  assert.equal(cwdKey('D:/work/repo/.dsh/gitworktree/branch'), expected);
});

test('totals fold records and merge', () => {
  const a = emptyTotals();
  addRecordToTotals(a, { time: 10, usage: { inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 0 } }, 0.5);
  addRecordToTotals(a, { time: 20, usage: { inputTokens: 4, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 } }, undefined);
  assert.equal(a.requests, 2);
  assert.equal(a.tokens, 15);
  assert.equal(a.cost, 0.5);
  assert.equal(a.unpriced, 1);
  assert.equal(a.lastTime, 20);

  const b = emptyTotals();
  mergeTotals(b, a);
  assert.deepEqual(b, a);
});
