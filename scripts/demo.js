'use strict';
// Judge-runnable demo of the full ContextCon story in one command:
//   node scripts/demo.js
// Host learns once -> planner (fresh session) plans from shared memory
// alone -> private note stays private -> forget-me deletes + scrubs ->
// planner asks again instead of assuming. Every step asserts its claim
// and exits non-zero if reality disagrees, so this output cannot drift
// into a scripted fake. Runs on the local datapack (MEKO_MODE=mock):
// this is NOT Meko — see README honest-status table.
const assert = require('node:assert');
const { LocalDatapack } = require('../src/datapack');
const { hostAgentLearn, plannerAgentPlan } = require('../src/agents');

const dp = new LocalDatapack();
const subject = 'party-42';

console.log('== 1. Host agent learns (once) ==');
const learned = hostAgentLearn(dp, subject, {
  noDrinking: true,
  shyFriendly: true,
  privateNote: 'host-only: surprise cake at 21:00',
});
for (const m of learned) console.log(`  wrote ${m.key} scope=${m.scope} id=${m.id}`);

console.log('== 2. Planner agent (fresh session) plans from shared memory ==');
const plan = plannerAgentPlan(dp, subject);
console.log(`  pick=${plan.pick.name} drinking=${plan.pick.drinking} spotlight=${plan.pick.spotlight}`);
console.log(`  askedAgain=${plan.askedAgain}`);
console.log(`  trace cites memory ids: ${plan.trace.memoryIds.join(', ')}`);
assert.strictEqual(plan.askedAgain, false);
assert.ok(!plan.pick.drinking && plan.pick.spotlight !== 'high');
assert.deepStrictEqual(
  [...plan.trace.memoryIds].sort(),
  plan.memoriesUsed.map((m) => m.id).sort(),
);

console.log('== 3. Scope check: private note never crosses agents ==');
const plannerSees = dp.recall({ subject, requestingAgent: 'planner' });
const hostSees = dp.recall({ subject, requestingAgent: 'host' });
console.log(`  planner sees: ${plannerSees.map((m) => m.key).join(', ')}`);
console.log(`  host sees:    ${hostSees.map((m) => m.key).join(', ')}`);
assert.ok(!plannerSees.some((m) => m.key === 'note:private'));
assert.ok(hostSees.some((m) => m.key === 'note:private'));

console.log('== 4. Forget me ==');
const res = dp.forget(subject);
console.log(`  removed=${res.removed} tracesRedacted=${res.tracesRedacted} tombstones=${res.tombstones}`);
console.log(`  trace now: decision="${dp.traces[0].decision}" memoryIds=[${dp.traces[0].memoryIds}]`);
console.log(`  tombstone holds only a hash: ${JSON.stringify(dp.tombstones[0])}`);
console.log('  (hash input includes the random memory id, so the tombstone cannot be');
console.log('   dictionary-attacked back to the deleted key/value — audit proof, not a copy)');
assert.strictEqual(dp.recall({ subject, requestingAgent: 'planner' }).length, 0);
assert.deepStrictEqual(dp.traces[0].memoryIds, []);
assert.ok(!JSON.stringify(dp.tombstones).includes('no-drinking'));
assert.ok(!JSON.stringify(dp.tombstones).includes('surprise cake'));

console.log('== 5. Planner after forget: unknown is not consent ==');
const after = plannerAgentPlan(dp, subject);
console.log(`  pick=${after.pick.name} askedAgain=${after.askedAgain} memoriesUsed=${after.memoriesUsed.length}`);
assert.strictEqual(after.askedAgain, true);
assert.ok(!after.pick.drinking, 'fail-safe: never default a stranger to drinking');

console.log('\nDemo OK: learn once, plan anywhere, forget for real. (Local datapack — not Meko.)');
