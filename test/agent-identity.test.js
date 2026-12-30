'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { LocalDatapack } = require('../src/datapack');

// Agent ids are exact-match principals. They are not canonicalized like
// subjects (merging variants would expand private access); instead a
// non-canonical id is rejected at write time, before any mutation.

test('non-canonical sourceAgent is rejected and leaves the store unchanged', () => {
  const dp = new LocalDatapack();
  const good = dp.addMemory({ subject: 'bob', key: 'constraint:no-drinking', value: true, scope: 'shared', sourceAgent: 'host' });
  for (const bad of [' host ', 'host ', 'ho\u200bst', '', '   ', null, 123, {}, [], () => {}, Symbol('x')]) {
    assert.throws(
      () => dp.addMemory({ subject: 'bob', key: 'constraint:no-drinking', value: false, scope: 'shared', sourceAgent: bad }),
      /sourceAgent/,
      `sourceAgent ${String(bad)} must be rejected`,
    );
  }
  // No partial write, and the rejected "corrections" did not supersede.
  const current = dp.recall({ subject: 'bob', requestingAgent: 'planner' });
  assert.strictEqual(current.length, 1);
  assert.strictEqual(current[0].id, good.id);
  assert.strictEqual(current[0].value, true);
  assert.strictEqual(dp.memories.size, 1);
});

test('private owner cannot be an unknown variant or a non-string', () => {
  const dp = new LocalDatapack();
  for (const bad of ['unknown', ' unknown ', 'unknown\u200b', undefined, null, 123]) {
    assert.throws(
      () => dp.addMemory({ subject: 'bob', key: 'note:private', value: 'secret', scope: 'private', sourceAgent: bad }),
      /sourceAgent|private scope/,
    );
  }
  assert.strictEqual(dp.memories.size, 0);
  // Omitted sourceAgent is still the one anonymous shared write.
  const anon = dp.addMemory({ subject: 'bob', key: 'favorite-color', value: 'teal', scope: 'shared' });
  assert.strictEqual(anon.sourceAgent, 'unknown');
});

test('case stays significant and internal spaces are part of the id', () => {
  const dp = new LocalDatapack();
  dp.addMemory({ subject: 'bob', key: 'note:private', value: 'for Host', scope: 'private', sourceAgent: 'Host' });
  dp.addMemory({ subject: 'bob', key: 'note:team', value: 'for host agent', scope: 'private', sourceAgent: 'host agent' });
  assert.strictEqual(dp.recall({ subject: 'bob', requestingAgent: 'host' }).length, 0);
  assert.strictEqual(dp.recall({ subject: 'bob', requestingAgent: 'Host' }).length, 1);
  assert.strictEqual(dp.recall({ subject: 'bob', requestingAgent: 'host agent' }).length, 1);
});

test('non-canonical requestingAgent gains no private access but still sees shared', () => {
  const dp = new LocalDatapack();
  dp.addMemory({ subject: 'bob', key: 'note:private', value: 'secret', scope: 'private', sourceAgent: 'host' });
  dp.addMemory({ subject: 'bob', key: 'favorite-color', value: 'teal', scope: 'shared', sourceAgent: 'host' });
  for (const who of [' host ', 'ho\u200bst', 'HOST', 123, null, undefined, 'unknown']) {
    const seen = dp.recall({ subject: 'bob', requestingAgent: who });
    assert.ok(!seen.some((m) => m.key === 'note:private'), `requester ${String(who)} must not see private`);
    assert.ok(seen.some((m) => m.key === 'favorite-color'), 'shared stays visible');
  }
  assert.strictEqual(dp.recall({ subject: 'bob', requestingAgent: 'host' }).length, 2);
});

test('trace agent must be canonical and decision non-blank, without mutation on reject', () => {
  const dp = new LocalDatapack();
  for (const bad of [' planner ', 'plan\u200bner', '', '   ', null, 123]) {
    assert.throws(() => dp.addTrace({ agent: bad, decision: 'picked Cozy' }), /trace agent/);
  }
  for (const bad of ['', '   ', null, 123]) {
    assert.throws(() => dp.addTrace({ agent: 'planner', decision: bad }), /trace decision/);
  }
  assert.strictEqual(dp.traces.length, 0);
  const t = dp.addTrace({ agent: 'planner', decision: 'picked Cozy Card Draft' });
  assert.strictEqual(t.agent, 'planner');
  assert.strictEqual(dp.traces.length, 1);
});
