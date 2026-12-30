'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { LocalDatapack } = require('../src/datapack');

// structuredClone silently drops symbol-keyed / non-enumerable fields and
// extra properties on builtins, de-prototypes class instances, and throws
// the raw DataCloneError for nested functions/symbols. Storing a fact must
// either keep all of it or refuse cleanly with zero side effects.
const put = (dp, value, key = 'note:x') => () => dp.addMemory({
  subject: 'alice', key, value, scope: 'private', sourceAgent: 'host',
});

test('symbol-keyed and non-enumerable fields are refused, not silently dropped', () => {
  const dp = new LocalDatapack();
  assert.throws(put(dp, { [Symbol('secret')]: 'diagnosis', a: 1 }), /symbol-keyed/);
  assert.throws(
    put(dp, Object.defineProperty({ a: 1 }, 'hidden', { value: 'secret' })),
    /non-enumerable/,
  );
  const arr = [1, 2];
  Object.defineProperty(arr, 'hidden', { value: 'secret' });
  assert.throws(put(dp, arr), /non-enumerable/);
  assert.strictEqual(dp.memories.size, 0);
});

test('nested functions/symbols refuse cleanly wherever they hide', () => {
  const dp = new LocalDatapack();
  for (const v of [
    () => 1,
    Symbol('x'),
    { cb: () => 1 },
    [Symbol('x')],
    new Map([['k', () => 1]]),
    new Map([[Symbol('k'), 1]]),
    new Set([Symbol('x')]),
    { nested: { deep: [() => 1] } },
  ]) {
    assert.throws(put(dp, v), /cannot be stored as a memory fact/);
  }
  assert.strictEqual(dp.memories.size, 0);
});

test('class instances and host objects refuse instead of losing their prototype', () => {
  const dp = new LocalDatapack();
  class Foo { constructor() { this.x = 1; } greet() { return 'hi'; } }
  assert.throws(put(dp, new Foo()), /prototype/);
  assert.throws(put(dp, { inner: new Foo() }), /prototype/);
  assert.throws(put(dp, new WeakMap()), /prototype/);
  assert.throws(put(dp, Promise.resolve(1)), /prototype/);
  assert.throws(put(dp, new URL('https://example.com')), /prototype/);
  assert.strictEqual(dp.memories.size, 0);
});

test('extra fields on builtins refuse; intrinsic builtin content still stores', () => {
  const dp = new LocalDatapack();
  const m = new Map([['k', 'v']]); m.note = 'secret';
  assert.throws(put(dp, m), /silently dropped/);
  const err = new Error('boom'); err.code = 'E_X';
  assert.throws(put(dp, err), /silently dropped/);
  const re = /abc/g; re.note = 'secret';
  assert.throws(put(dp, re), /silently dropped/);
  // The storable shapes existing behaviour relies on keep working.
  dp.addMemory({ subject: 'alice', key: 'a', value: new Map([['k', 'v']]), sourceAgent: 'host' });
  dp.addMemory({ subject: 'alice', key: 'b', value: new Set(['x']), sourceAgent: 'host' });
  dp.addMemory({ subject: 'alice', key: 'c', value: new Error('boom', { cause: 'root cause phrase' }), sourceAgent: 'host' });
  dp.addMemory({ subject: 'alice', key: 'd', value: /abc/g, sourceAgent: 'host' });
  dp.addMemory({ subject: 'alice', key: 'e', value: new Date(0), sourceAgent: 'host' });
  dp.addMemory({ subject: 'alice', key: 'f', value: new Uint8Array([1, 2]), sourceAgent: 'host' });
  dp.addMemory({ subject: 'alice', key: 'g', value: Object.assign([1, 2], { note: 'kept' }), sourceAgent: 'host' });
  const got = dp.recall({ subject: 'alice', requestingAgent: 'host' });
  assert.strictEqual(got.length, 7);
  assert.strictEqual(got.find((r) => r.key === 'g').value.note, 'kept');
  assert.strictEqual(got.find((r) => r.key === 'c').value.cause, 'root cause phrase');
});

test('accessor fields refuse without running the getter', () => {
  const dp = new LocalDatapack();
  let ran = false;
  const v = {};
  Object.defineProperty(v, 'x', { enumerable: true, get() { ran = true; return 'secret'; } });
  assert.throws(put(dp, v), /accessor/);
  assert.strictEqual(ran, false);
  assert.strictEqual(dp.memories.size, 0);
});

test('a refused correction leaves the previous record current (zero side effects)', () => {
  const dp = new LocalDatapack();
  dp.addMemory({ subject: 'alice', key: 'constraint:no-drinking', value: true, sourceAgent: 'host' });
  assert.throws(
    () => dp.addMemory({ subject: 'alice', key: 'constraint:no-drinking', value: { [Symbol('s')]: false }, sourceAgent: 'host' }),
    /symbol-keyed/,
  );
  const got = dp.recall({ subject: 'alice', requestingAgent: 'planner' });
  assert.strictEqual(got.length, 1);
  assert.strictEqual(got[0].value, true);
});

test('forget scrubs traces quoting an Error cause, not just its message', () => {
  const dp = new LocalDatapack();
  dp.addMemory({
    subject: 'alice', key: 'note:err', scope: 'private', sourceAgent: 'host',
    value: new Error('generic failure', { cause: 'quixotic zebra diagnosis' }),
  });
  dp.addTrace({ agent: 'planner', decision: 'picked Cozy', reasons: ['saw quixotic zebra diagnosis earlier'] });
  const r = dp.forget('alice');
  assert.strictEqual(r.tracesRedacted, 1);
  assert.strictEqual(dp.traces[0].decision, '[redacted by forget-me]');
});
