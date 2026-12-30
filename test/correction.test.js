'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { LocalDatapack } = require('../src/datapack.js');
const { hostAgentLearn, plannerAgentPlan } = require('../src/agents.js');

test('explicit false lifts a constraint (value is read, not just key presence)', () => {
  const dp = new LocalDatapack();
  // shyFriendly also explicitly off: an unknown shy constraint fails
  // safe and would exclude the high-spotlight drinking game on its own.
  hostAgentLearn(dp, 'party-42', { noDrinking: false, shyFriendly: false });
  const plan = plannerAgentPlan(dp, 'party-42');
  assert.strictEqual(plan.pick.name, 'Drinking Dice');
  // The lifting record is cited: "why was drinking allowed?" has an answer.
  assert.strictEqual(plan.trace.memoryIds.length, 2);
  assert.ok(plan.trace.reasons.some((r) => r.includes('explicitly lifted')));
});

test('changed mind supersedes: correction takes effect, history keeps the chain', () => {
  const dp = new LocalDatapack();
  hostAgentLearn(dp, 'party-42', { noDrinking: true, shyFriendly: false });
  assert.notStrictEqual(plannerAgentPlan(dp, 'party-42').pick.name, 'Drinking Dice');
  const [correction] = hostAgentLearn(dp, 'party-42', { noDrinking: false });
  const current = dp.recall({ subject: 'party-42', requestingAgent: 'planner' });
  assert.strictEqual(current.length, 2); // corrected no-drinking + shy-friendly
  assert.strictEqual(current.find((m) => m.key === 'constraint:no-drinking').id, correction.id);
  assert.strictEqual(plannerAgentPlan(dp, 'party-42').pick.name, 'Drinking Dice');
  const chain = dp.history({ subject: 'party-42', requestingAgent: 'planner' });
  assert.strictEqual(chain.length, 3);
  assert.strictEqual(chain[0].supersededBy, correction.id);
  assert.strictEqual(correction.supersedes, chain[0].id);
  assert.ok(chain[0].seq < chain[1].seq);
});

test('malformed constraint values fail safe (only explicit false lifts)', () => {
  for (const bad of ['false', 0, null, 'no']) {
    const dp = new LocalDatapack();
    dp.addMemory({ subject: 's', key: 'constraint:no-drinking', value: bad, scope: 'shared', sourceAgent: 'host' });
    const plan = plannerAgentPlan(dp, 's');
    assert.notStrictEqual(plan.pick.name, 'Drinking Dice', `value ${JSON.stringify(bad)} must not lift`);
    assert.ok(plan.trace.reasons.some((r) => r.includes('malformed')), 'malformed value must be named');
  }
});

test('cross-agent conflict stays on, is named, and cites both sides', () => {
  const dp = new LocalDatapack();
  const a = dp.addMemory({ subject: 's', key: 'constraint:no-drinking', value: true, scope: 'shared', sourceAgent: 'host' });
  const b = dp.addMemory({ subject: 's', key: 'constraint:no-drinking', value: false, scope: 'shared', sourceAgent: 'guest' });
  const plan = plannerAgentPlan(dp, 's');
  assert.notStrictEqual(plan.pick.name, 'Drinking Dice');
  assert.ok(plan.trace.reasons.some((r) => r.includes('conflict') && r.includes('host=on') && r.includes('guest=off')));
  assert.deepStrictEqual(plan.trace.memoryIds.sort(), [a.id, b.id].sort());
});

test('trace cites only memories that drove the decision; forget erases history too', () => {
  const dp = new LocalDatapack();
  dp.addMemory({ subject: 's', key: 'favorite-color', value: 'purple', scope: 'shared', sourceAgent: 'host' });
  hostAgentLearn(dp, 's', { noDrinking: true });
  hostAgentLearn(dp, 's', { noDrinking: true }); // superseded version exists
  const plan = plannerAgentPlan(dp, 's');
  assert.strictEqual(plan.memoriesUsed.length, 1);
  assert.ok(!plan.trace.memoryIds.some((id) => id !== plan.memoriesUsed[0].id));
  const res = dp.forget('s');
  assert.strictEqual(res.removed, 3); // favorite-color + current + superseded
  assert.strictEqual(dp.history({ subject: 's', requestingAgent: 'host' }).length, 0);
  assert.ok(dp.tombstones.every((t) => t.reason === 'forget-me'));
});
