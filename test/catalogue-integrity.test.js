'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { LocalDatapack } = require('../src/datapack');
const { GAMES, hostAgentLearn, plannerAgentPlan, resolveConstraint } = require('../src/agents');

// The game catalogue is part of the safety boundary: a live exported
// reference let any caller flip Drinking Dice to drinking:false and the
// planner then picked it for a no-drinking party.
test('catalogue is frozen; mutation cannot lift the drinking constraint', () => {
  assert.ok(Object.isFrozen(GAMES));
  assert.ok(GAMES.every((g) => Object.isFrozen(g)));
  assert.throws(() => { GAMES[0].drinking = false; }, TypeError);
  assert.throws(() => { GAMES.push({ name: 'X', drinking: false, spotlight: 'low' }); }, TypeError);
  const dp = new LocalDatapack();
  hostAgentLearn(dp, 'alice', { noDrinking: true, shyFriendly: false });
  assert.notStrictEqual(plannerAgentPlan(dp, 'alice').pick.name, 'Drinking Dice');
});

test('returned pick is a copy; mutating it does not poison later plans', () => {
  const dp = new LocalDatapack();
  hostAgentLearn(dp, 'alice', { noDrinking: true, shyFriendly: false });
  const first = plannerAgentPlan(dp, 'alice');
  first.pick.name = 'Hacked';
  first.pick.drinking = true;
  const second = plannerAgentPlan(dp, 'alice');
  assert.strictEqual(second.pick.name, 'Cozy Card Draft');
  assert.strictEqual(second.trace.decision, 'picked Cozy Card Draft');
});

// forget() with an empty-after-canonicalization subject used to return
// removed:0 silently, indistinguishable from a completed deletion.
test('forget refuses empty/non-string subjects with zero side effects', () => {
  const dp = new LocalDatapack();
  hostAgentLearn(dp, 'alice', { noDrinking: true, privateNote: 'secret note here' });
  plannerAgentPlan(dp, 'alice');
  const tracesBefore = dp.traces.length;
  for (const bad of [null, undefined, '', '   ', '\u200b\u200c', 123, {}, []]) {
    assert.throws(() => dp.forget(bad), /forget requires a subject/);
  }
  assert.strictEqual(dp.recall({ subject: 'alice', requestingAgent: 'host' }).length, 2);
  assert.strictEqual(dp.traces.length, tracesBefore);
  assert.strictEqual(dp.tombstones.length, 0);
});

test('forget of a valid unknown subject still returns removed:0 and scrubs mentions', () => {
  const dp = new LocalDatapack();
  dp.addTrace({ agent: 'planner', decision: 'picked Cozy for ghost@example.com', reasons: [] });
  const res = dp.forget('ghost@example.com');
  assert.strictEqual(res.removed, 0);
  assert.strictEqual(res.tracesRedacted, 1);
});

// Constraint keys match canonically, like the datapack writes them; an
// explicit lift under a spelling variant must not read as unknown.
test('resolveConstraint matches variant keys and survives malformed entries', () => {
  const lifted = resolveConstraint(
    [{ key: ' Constraint:No-Drinking ', value: false, sourceAgent: 'host' }],
    'constraint:no-drinking',
  );
  assert.strictEqual(lifted.on, false);
  assert.strictEqual(lifted.unknown, false);
  // Canonical-key collision: any-on still wins, both sides cited.
  const clash = resolveConstraint([
    { key: 'constraint:no-drinking', value: false, sourceAgent: 'host' },
    { key: 'CONSTRAINT:NO-DRINKING', value: true, sourceAgent: 'planner' },
  ], 'constraint:no-drinking');
  assert.strictEqual(clash.on, true);
  assert.strictEqual(clash.cited.length, 2);
  // Malformed entries are ignored (unknown fails safe), non-array is a
  // clean error, not a raw TypeError.
  assert.strictEqual(resolveConstraint([null, 42, 'x'], 'constraint:no-drinking').unknown, true);
  assert.throws(() => resolveConstraint(null, 'constraint:no-drinking'), /memories must be an array/);
});

// Planning for a blank subject wrote a trace and picked a game for nobody.
test('planner refuses blank subjects before recall or trace', () => {
  const dp = new LocalDatapack();
  for (const bad of [null, undefined, '', '  ', '\u200b', 42]) {
    assert.throws(() => plannerAgentPlan(dp, bad), /subject \(non-empty string\) required/);
  }
  assert.strictEqual(dp.traces.length, 0);
  // Valid unknown subject still plans fail-safe and asks again.
  const plan = plannerAgentPlan(dp, 'newcomer');
  assert.strictEqual(plan.askedAgain, true);
  assert.strictEqual(plan.pick.drinking, false);
});
