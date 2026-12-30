'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { LocalDatapack } = require('../src/datapack');
const { hostAgentLearn, plannerAgentPlan } = require('../src/agents');

// One learn is all-or-nothing. Sequential writes meant a late failure
// left earlier entries live while the caller saw a throw — including a
// constraint lift, which then let the planner pick the drinking game.

test('a failed learn does not persist a constraint lift', () => {
  const dp = new LocalDatapack();
  hostAgentLearn(dp, 'party', { noDrinking: true, shyFriendly: false });
  const before = dp.history({ subject: 'party', requestingAgent: 'host' }).length;
  // The malformed privateNote refuses the whole learn; under sequential
  // writes the lift ahead of it had already landed.
  const deep = {};
  let cur = deep;
  for (let i = 0; i < 150; i++) { cur.next = {}; cur = cur.next; }
  assert.throws(
    () => hostAgentLearn(dp, 'party', { noDrinking: false, privateNote: deep }),
    /privateNote/,
  );
  const current = dp.recall({ subject: 'party', requestingAgent: 'planner' });
  assert.strictEqual(current.find((m) => m.key === 'constraint:no-drinking').value, true);
  assert.strictEqual(dp.history({ subject: 'party', requestingAgent: 'host' }).length, before);
  assert.notStrictEqual(plannerAgentPlan(dp, 'party').pick.name, 'Drinking Dice');
});

test('malformed facts are refused whole, nothing saved', () => {
  const dp = new LocalDatapack();
  for (const facts of [
    null, undefined, 'facts', [],
    { noDrinking: 'false' }, // string lift must not silently keep constraint on
    { noDrinking: 0 },
    { shyFriendly: () => true },
    { noDrinking: true, privateNote: 0 }, // falsy note was silently dropped
    { noDrinking: true, privateNote: '' },
    { noDrinking: true, privateNote: '   ' },
    { noDrinking: true, privateNote: 12345 },
  ]) {
    assert.throws(() => hostAgentLearn(dp, 'party', facts), /facts/);
  }
  assert.strictEqual(dp.memories.size, 0);
});

test('successful multi-fact learn still saves everything', () => {
  const dp = new LocalDatapack();
  const saved = hostAgentLearn(dp, 'party', { noDrinking: true, shyFriendly: true, privateNote: 'keep it quiet' });
  assert.strictEqual(saved.length, 3);
  assert.strictEqual(plannerAgentPlan(dp, 'party').pick.name, 'Cozy Card Draft');
  assert.deepStrictEqual(hostAgentLearn(dp, 'party', {}), []);
});

test('addMemories rolls back supersession and seq on failure', () => {
  const dp = new LocalDatapack();
  const first = dp.addMemory({ subject: 'bob', key: 'constraint:no-drinking', value: true, scope: 'shared', sourceAgent: 'host' });
  assert.throws(() => dp.addMemories([
    { subject: 'bob', key: 'constraint:no-drinking', value: false, scope: 'shared', sourceAgent: 'host' },
    { subject: 'bob', key: 'note:private', value: 'x', scope: 'bogus', sourceAgent: 'host' },
  ]), /scope/);
  const current = dp.recall({ subject: 'bob', requestingAgent: 'planner' });
  assert.strictEqual(current.length, 1);
  assert.strictEqual(current[0].id, first.id);
  assert.strictEqual(current[0].value, true);
  assert.strictEqual(dp.memories.size, 1);
  assert.strictEqual(dp.memories.get(first.id).supersededBy, null);
  // Seq did not advance for the rolled-back write.
  const next = dp.addMemory({ subject: 'bob', key: 'favorite-color', value: 'teal', scope: 'shared', sourceAgent: 'host' });
  assert.strictEqual(next.seq, first.seq + 1);
  assert.throws(() => dp.addMemories('nope'), /array/);
});

test('host refuses a datapack without atomic batch support', () => {
  let calls = 0;
  const sequentialOnly = { addMemory() { calls++; } };
  assert.throws(
    () => hostAgentLearn(sequentialOnly, 'party', { noDrinking: false }),
    /atomic addMemories/,
  );
  assert.strictEqual(calls, 0);
});
