'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { LocalDatapack } = require('../src/datapack.js');

// Regression: a circular memory value used to make forget() throw
// RangeError after the memories were deleted but before traces were
// scrubbed; a retry removed 0 and the quoting trace leaked forever.
test('forget-me survives a circular value and still scrubs quoting traces', () => {
  const dp = new LocalDatapack();
  const value = { note: 'my secret diagnosis is xyzzy' };
  value.self = value;
  dp.addMemory({ subject: 'alice@example.com', key: 'note:private', value, scope: 'private', sourceAgent: 'host' });
  dp.addTrace({ agent: 'planner', decision: 'picked Cozy', reasons: ['quoted: my secret diagnosis is xyzzy'], memoryIds: [] });
  dp.addTrace({ agent: 'planner', decision: 'picked Trivia', reasons: ['unrelated party reason'], memoryIds: [] });
  const r = dp.forget('alice@example.com');
  assert.strictEqual(r.removed, 1);
  assert.strictEqual(r.tracesRedacted, 1);
  assert.ok(!JSON.stringify(dp.traces).includes('xyzzy'));
  assert.deepStrictEqual(dp.traces[1].reasons, ['unrelated party reason']);
  // Idempotent: second forget neither throws nor changes anything.
  assert.strictEqual(dp.forget('alice@example.com').tracesRedacted, 0);
});

test('forget-me reaches strings at the bottom of deeply nested values', () => {
  const dp = new LocalDatapack();
  let value = 'secret deep xyzzy phrase';
  for (let i = 0; i < 90; i++) value = { a: value };
  const shared = { note: 'shared reference secret qqq' };
  dp.addMemory({ subject: 's', key: 'note:deep', value, scope: 'private', sourceAgent: 'host' });
  dp.addMemory({ subject: 's', key: 'note:shared', value: { x: shared, y: shared }, scope: 'private', sourceAgent: 'host' });
  dp.addTrace({ agent: 'planner', decision: 'x', reasons: ['secret deep xyzzy phrase'], memoryIds: [] });
  dp.addTrace({ agent: 'planner', decision: 'y', reasons: ['shared reference secret qqq'], memoryIds: [] });
  const r = dp.forget('s');
  assert.strictEqual(r.tracesRedacted, 2);
  assert.ok(!JSON.stringify(dp.traces).includes('xyzzy'));
  assert.ok(!JSON.stringify(dp.traces).includes('qqq'));
  // Over-deep values are refused cleanly at write time (structuredClone
  // would throw RangeError, and a barely-cloned record could crash
  // recall later); nothing is stored for the rejected write.
  let tooDeep = 'x';
  for (let i = 0; i < 2000; i++) tooDeep = { a: tooDeep };
  assert.throws(
    () => dp.addMemory({ subject: 's', key: 'note:deep', value: tooDeep, scope: 'private', sourceAgent: 'host' }),
    /nested deeper/,
  );
  assert.strictEqual(dp.recall({ subject: 's', requestingAgent: 'host' }).length, 0);
});

// Regression: quote matching was toLowerCase-only, so full-width,
// zero-width-padded, extra-whitespace or punctuation-variant quotes of a
// deleted note survived forget-me verbatim.
test('forget-me scrubs variant quotes: full-width, zero-width, whitespace, punctuation', () => {
  const dp = new LocalDatapack();
  dp.addMemory({ subject: 'bob@example.com', key: 'note:private', value: 'secret diagnosis xyzzy', scope: 'private', sourceAgent: 'host' });
  const variants = [
    'ｓｅｃｒｅｔ　ｄｉａｇｎｏｓｉｓ　ｘｙｚｚｙ',
    'sec​ret diagnosis xyzzy',
    'secret  diagnosis\nxyzzy',
    'secret, diagnosis, xyzzy',
    'SECRET DIAGNOSIS XYZZY',
  ];
  for (const v of variants) dp.addTrace({ agent: 'planner', decision: 'x', reasons: [v], memoryIds: [] });
  dp.addTrace({ agent: 'planner', decision: 'picked Trivia', reasons: ['a perfectly normal reason'], memoryIds: [] });
  const r = dp.forget('bob@example.com');
  assert.strictEqual(r.tracesRedacted, variants.length);
  for (let i = 0; i < variants.length; i++) {
    assert.deepStrictEqual(dp.traces[i].reasons, ['[redacted by forget-me]']);
  }
  assert.deepStrictEqual(dp.traces[variants.length].reasons, ['a perfectly normal reason']);
});

// Regression: strings inside Map/Set values (and Error messages / boxed
// strings) were never collected as needles.
test('forget-me collects needles from Map, Set, Error and boxed-string values', () => {
  const dp = new LocalDatapack();
  dp.addMemory({ subject: 's', key: 'note:map', value: new Map([['diagnosis', 'secret xyzzy condition']]), scope: 'private', sourceAgent: 'host' });
  dp.addMemory({ subject: 's', key: 'note:set', value: new Set(['hidden set phrase qqq']), scope: 'private', sourceAgent: 'host' });
  dp.addMemory({ subject: 's', key: 'note:err', value: new Error('failure mentions secret www'), scope: 'private', sourceAgent: 'host' });
  dp.addMemory({ subject: 's', key: 'note:boxed', value: new String('boxed secret vvv'), scope: 'private', sourceAgent: 'host' });
  for (const q of ['secret xyzzy condition', 'hidden set phrase qqq', 'failure mentions secret www', 'boxed secret vvv']) {
    dp.addTrace({ agent: 'planner', decision: 'x', reasons: [q], memoryIds: [] });
  }
  const r = dp.forget('s');
  assert.strictEqual(r.tracesRedacted, 4);
  assert.ok(!JSON.stringify(dp.traces).includes('secret'));
});

test('canonical length floors: zero-width padding and generic keys do not become needles', () => {
  const dp = new LocalDatapack();
  // Canonically "ab" (2 chars): padding must not promote it past the floor.
  dp.addMemory({ subject: 's', key: 'note:short', value: 'ab​​', scope: 'private', sourceAgent: 'host' });
  // Generic Map/object keys stay non-needles; only the value string counts.
  dp.addMemory({ subject: 's', key: 'note:map', value: new Map([['city', 'quiet harbor town']]), scope: 'private', sourceAgent: 'host' });
  dp.addTrace({ agent: 'planner', decision: 'about the city lights', reasons: ['city party, all about fun'], memoryIds: [] });
  const r = dp.forget('s');
  assert.strictEqual(r.tracesRedacted, 0);
  assert.strictEqual(dp.traces[0].decision, 'about the city lights');
});
