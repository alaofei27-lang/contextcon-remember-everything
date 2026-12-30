'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { LocalDatapack } = require('../src/datapack.js');
const { hostAgentLearn, plannerAgentPlan } = require('../src/agents.js');

test('forget-me redacts citing trace reasons wholesale, not just value lines', () => {
  const dp = new LocalDatapack();
  hostAgentLearn(dp, 'party-42', { noDrinking: true, shyFriendly: true, privateNote: 'in recovery, keep it quiet' });
  plannerAgentPlan(dp, 'party-42');
  const before = dp.traces[0];
  dp.forget('party-42');
  const blob = JSON.stringify(dp.traces) + JSON.stringify(dp.tombstones);
  // The constraint facts themselves must not survive anywhere readable.
  for (const leak of ['no-drinking', 'shy-friendly', 'drinking games', 'high-spotlight', 'in recovery']) {
    assert.ok(!blob.includes(leak), `forget-me leaked: ${leak}`);
  }
  const after = dp.traces[0];
  assert.strictEqual(after.decision, '[redacted by forget-me]');
  assert.deepStrictEqual(after.reasons, ['[redacted by forget-me]']);
  assert.deepStrictEqual(after.memoryIds, []);
  // Audit metadata survives: a decision happened, by whom, when.
  assert.strictEqual(after.id, before.id);
  assert.strictEqual(after.agent, before.agent);
  assert.strictEqual(after.createdAt, before.createdAt);
});

test('forget-me also redacts non-citing traces that quote a removed string value', () => {
  const dp = new LocalDatapack();
  hostAgentLearn(dp, 's', { privateNote: 'allergic to peanuts, severe' });
  // An agent pasted the private note into a trace without citing the memory.
  dp.addTrace({ agent: 'planner', decision: 'menu set', reasons: ['noted: allergic to peanuts, severe'], memoryIds: [] });
  dp.addTrace({ agent: 'planner', decision: 'picked trivia', reasons: ['fits the room'], memoryIds: [] });
  dp.forget('s');
  assert.ok(!JSON.stringify(dp.traces).includes('peanuts'));
  assert.strictEqual(dp.traces[0].decision, '[redacted by forget-me]');
  // Unrelated trace is untouched.
  assert.strictEqual(dp.traces[1].decision, 'picked trivia');
  assert.deepStrictEqual(dp.traces[1].reasons, ['fits the room']);
});

test('forget-me needles ignore booleans and short strings (no collateral redaction)', () => {
  const dp = new LocalDatapack();
  dp.addMemory({ subject: 's', key: 'constraint:no-drinking', value: true, scope: 'shared', sourceAgent: 'host' });
  dp.addMemory({ subject: 's', key: 'note:short', value: 'fun', scope: 'shared', sourceAgent: 'host' });
  // Unrelated trace that merely contains the words "true" and "fun".
  dp.addTrace({ agent: 'planner', decision: 'true to form, fun night', reasons: ['all true'], memoryIds: [] });
  dp.forget('s');
  assert.strictEqual(dp.traces[0].decision, 'true to form, fun night');
  assert.deepStrictEqual(dp.traces[0].reasons, ['all true']);
});

test('forget-me is idempotent and reaches nested string values', () => {
  const dp = new LocalDatapack();
  dp.addMemory({
    subject: 's', key: 'profile', scope: 'shared', sourceAgent: 'host',
    value: { contact: { note: 'lives at 12 Secret Lane' }, tags: ['quiet-person'] },
  });
  dp.addTrace({ agent: 'planner', decision: 'route planned', reasons: ['via 12 Secret Lane'], memoryIds: [] });
  const first = dp.forget('s');
  assert.strictEqual(first.removed, 1);
  assert.ok(!JSON.stringify(dp.traces).includes('Secret Lane'));
  const snapshot = JSON.stringify(dp.traces);
  const second = dp.forget('s');
  assert.strictEqual(second.removed, 0);
  assert.strictEqual(JSON.stringify(dp.traces), snapshot);
});
