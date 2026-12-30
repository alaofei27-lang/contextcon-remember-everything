'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { LocalDatapack } = require('../src/datapack.js');
const { hostAgentLearn, plannerAgentPlan } = require('../src/agents.js');

test('unknown subject fails safe: no drinking/high-spotlight default, asks again', () => {
  const dp = new LocalDatapack();
  const plan = plannerAgentPlan(dp, 'nobody');
  assert.ok(plan.pick && !plan.pick.drinking && plan.pick.spotlight !== 'high');
  assert.strictEqual(plan.askedAgain, true);
  assert.strictEqual(plan.memoriesUsed.length, 0);
  assert.ok(plan.trace.reasons.some((r) => /unknown/.test(r) && /fail-safe/.test(r)));
  // Unrelated memory does not count as knowing the constraints.
  dp.addMemory({ subject: 'nobody', key: 'favorite-color', value: 'purple', scope: 'shared', sourceAgent: 'host' });
  const plan2 = plannerAgentPlan(dp, 'nobody');
  assert.strictEqual(plan2.askedAgain, true);
  assert.ok(!plan2.pick.drinking);
});

test('only explicit false lifts: both lifted allows drinking, partial memory still asks', () => {
  const dp = new LocalDatapack();
  hostAgentLearn(dp, 'party', { noDrinking: false, shyFriendly: false });
  const plan = plannerAgentPlan(dp, 'party');
  assert.strictEqual(plan.askedAgain, false);
  assert.strictEqual(plan.pick.name, 'Drinking Dice');
  // One constraint known, the other unknown -> safe pick + confirmation ask.
  const dp2 = new LocalDatapack();
  hostAgentLearn(dp2, 'party', { noDrinking: true });
  const partial = plannerAgentPlan(dp2, 'party');
  assert.strictEqual(partial.askedAgain, true);
  assert.ok(!partial.pick.drinking && partial.pick.spotlight !== 'high');
  // After forget-me the constraint is gone from memory, so unknown
  // fail-safe applies instead of silently allowing drinking again.
  dp.forget('party');
  const forgotten = plannerAgentPlan(dp, 'party');
  assert.strictEqual(forgotten.askedAgain, true);
  assert.ok(!forgotten.pick.drinking);
  assert.strictEqual(forgotten.memoriesUsed.length, 0);
});

test('returned records are snapshots: mutating them cannot rewrite constraints or scope', () => {
  const dp = new LocalDatapack();
  const saved = hostAgentLearn(dp, 'party', { noDrinking: true, shyFriendly: true, privateNote: 'secret' });
  saved[0].value = false;
  saved[2].scope = 'shared';
  const seen = dp.recall({ subject: 'party', requestingAgent: 'planner' });
  seen[0].value = false;
  seen[0].scope = 'private';
  const chain = dp.history({ subject: 'party', requestingAgent: 'host' });
  chain.forEach((m) => { m.value = false; });
  // Store snapshots handed out for inspection are copies too.
  for (const m of dp.memories.values()) m.value = false;
  const plan = plannerAgentPlan(dp, 'party');
  assert.ok(!plan.pick.drinking && plan.pick.spotlight !== 'high');
  assert.strictEqual(plan.askedAgain, false);
  assert.ok(!dp.recall({ subject: 'party', requestingAgent: 'planner' })
    .some((m) => m.key === 'note:private'));
  // Nested values are deep-copied in both directions.
  const input = { nested: { level: 1 } };
  dp.addMemory({ subject: 'party', key: 'prefs', value: input, scope: 'shared', sourceAgent: 'host' });
  input.nested.level = 99;
  const first = dp.recall({ subject: 'party', requestingAgent: 'planner' }).find((m) => m.key === 'prefs');
  assert.strictEqual(first.value.nested.level, 1);
  first.value.nested.level = 42;
  const second = dp.recall({ subject: 'party', requestingAgent: 'planner' }).find((m) => m.key === 'prefs');
  assert.strictEqual(second.value.nested.level, 1);
});

test('traces cannot be forged through returned or input references', () => {
  const dp = new LocalDatapack();
  hostAgentLearn(dp, 'party', { noDrinking: true, shyFriendly: true });
  const plan = plannerAgentPlan(dp, 'party');
  const realIds = plan.trace.memoryIds.slice();
  plan.trace.decision = 'forged';
  plan.trace.memoryIds.length = 0;
  plan.trace.reasons.push('forged reason');
  assert.notStrictEqual(dp.traces[0].decision, 'forged');
  assert.deepStrictEqual(dp.traces[0].memoryIds, realIds);
  assert.ok(!dp.traces[0].reasons.includes('forged reason'));
  // Mutating the inspection snapshot does not reach the store either.
  dp.traces[0].decision = 'forged again';
  assert.notStrictEqual(dp.traces[0].decision, 'forged again');
  // Input arrays are copied on the way in.
  const reasons = ['r1'];
  const ids = [realIds[0]];
  dp.addTrace({ agent: 'planner', decision: 'd', reasons, memoryIds: ids });
  reasons.push('late');
  ids.push(realIds[1]);
  assert.deepStrictEqual(dp.traces[1].reasons, ['r1']);
  assert.deepStrictEqual(dp.traces[1].memoryIds, [realIds[0]]);
});
