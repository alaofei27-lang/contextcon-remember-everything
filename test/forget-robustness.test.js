'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { LocalDatapack } = require('../src/datapack');

// A malformed trace must never poison forget-me. Before write-time
// validation, reasons-as-string made forget() throw mid-scrub after the
// memories were already deleted; a retry removed 0 and the trace quoting
// the deleted private note was never scrubbed.
test('bare-string reasons/memoryIds normalize, and forget still scrubs the quote', () => {
  const dp = new LocalDatapack();
  const m = dp.addMemory({ subject: 's', key: 'note:private', value: 'allergic to peanuts, severe', scope: 'private', sourceAgent: 'host' });
  const t = dp.addTrace({ agent: 'planner', decision: 'menu set', reasons: 'allergic to peanuts, severe', memoryIds: m.id });
  assert.deepStrictEqual(t.reasons, ['allergic to peanuts, severe']);
  assert.deepStrictEqual(t.memoryIds, [m.id]);
  const r = dp.forget('s');
  assert.strictEqual(r.removed, 1);
  assert.strictEqual(dp.traces[0].decision, '[redacted by forget-me]');
  assert.deepStrictEqual(dp.traces[0].reasons, ['[redacted by forget-me]']);
  // Idempotent: a second forget is a no-op, not an error.
  assert.strictEqual(dp.forget('s').removed, 0);
});

test('truly malformed traces are rejected at write time', () => {
  const dp = new LocalDatapack();
  assert.throws(() => dp.addTrace({ agent: 'planner', decision: 42, reasons: [], memoryIds: [] }), /decision/);
  assert.throws(() => dp.addTrace({ agent: 'planner', decision: 'd', reasons: [42], memoryIds: [] }), /reasons/);
  assert.throws(() => dp.addTrace({ agent: 'planner', decision: 'd', reasons: [], memoryIds: [null] }), /memoryIds/);
  assert.throws(() => dp.addTrace({ decision: 'd' }), /agent/);
  assert.strictEqual(dp.traces.length, 0);
});

test('forget quote-scan is case-insensitive but leaves unrelated traces alone', () => {
  const dp = new LocalDatapack();
  dp.addMemory({ subject: 's', key: 'note:private', value: 'allergic to peanuts, severe', scope: 'private', sourceAgent: 'host' });
  dp.addTrace({ agent: 'planner', decision: 'menu', reasons: ['ALLERGIC TO PEANUTS, SEVERE'], memoryIds: [] });
  dp.addTrace({ agent: 'planner', decision: 'picked trivia', reasons: ['fits the room'], memoryIds: [] });
  dp.forget('s');
  assert.strictEqual(dp.traces[0].decision, '[redacted by forget-me]');
  assert.strictEqual(dp.traces[1].decision, 'picked trivia');
});

test('private memory requires an owner; unknown identity never reads private', () => {
  const dp = new LocalDatapack();
  assert.throws(
    () => dp.addMemory({ subject: 's', key: 'note:private', value: 'secret', scope: 'private' }),
    /sourceAgent/,
  );
  assert.throws(
    () => dp.addMemory({ subject: 's', key: 'note:private', value: 'secret', scope: 'private', sourceAgent: 'unknown' }),
    /sourceAgent/,
  );
  dp.addMemory({ subject: 's', key: 'note:private', value: 'secret', scope: 'private', sourceAgent: 'host' });
  dp.addMemory({ subject: 's', key: 'constraint:no-drinking', value: true, scope: 'shared', sourceAgent: 'host' });
  for (const who of ['unknown', undefined, 'planner']) {
    const seen = dp.recall({ subject: 's', requestingAgent: who });
    assert.ok(!seen.some((m) => m.key === 'note:private'), `private leaked to ${who}`);
    assert.ok(seen.some((m) => m.key === 'constraint:no-drinking'), `shared hidden from ${who}`);
    assert.ok(!dp.history({ subject: 's', requestingAgent: who }).some((m) => m.key === 'note:private'));
  }
  assert.ok(dp.recall({ subject: 's', requestingAgent: 'host' }).some((m) => m.key === 'note:private'));
});
