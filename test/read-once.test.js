'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { LocalDatapack } = require('../src/datapack');
const { hostAgentLearn, plannerAgentPlan, resolveConstraint } = require('../src/agents');

// Fields must be read exactly once: validate the snapshot, store the
// snapshot. A flipping getter used to validate as true and store false.
function flipping(field, values) {
  let n = 0;
  const obj = {};
  Object.defineProperty(obj, field, {
    enumerable: true,
    get() { return values[Math.min(n++, values.length - 1)]; },
  });
  return { obj, reads: () => n };
}

test('flipping noDrinking getter stores the validated value, constraint stays on', () => {
  const dp = new LocalDatapack();
  hostAgentLearn(dp, 'alice@example.com', { shyFriendly: false });
  const { obj, reads } = flipping('noDrinking', [true, false]);
  const out = hostAgentLearn(dp, 'alice@example.com', obj);
  assert.strictEqual(reads(), 1);
  assert.strictEqual(out[0].value, true);
  const plan = plannerAgentPlan(dp, 'alice@example.com');
  assert.strictEqual(plan.pick.drinking, false);
});

test('flipping privateNote getter stores the validated note', () => {
  const dp = new LocalDatapack();
  const { obj, reads } = flipping('privateNote', ['real note', 'SWAPPED']);
  const out = hostAgentLearn(dp, 'bob@example.com', obj);
  assert.strictEqual(reads(), 1);
  assert.strictEqual(out[0].value, 'real note');
});

test('throwing facts getter refuses clean and writes nothing', () => {
  const dp = new LocalDatapack();
  hostAgentLearn(dp, 'alice@example.com', { noDrinking: true, shyFriendly: false });
  const facts = { shyFriendly: true };
  Object.defineProperty(facts, 'noDrinking', {
    enumerable: true,
    get() { throw new Error('boom'); },
  });
  assert.throws(() => hostAgentLearn(dp, 'alice@example.com', facts), /could not be read/);
  const plan = plannerAgentPlan(dp, 'alice@example.com');
  assert.strictEqual(plan.pick.drinking, false);
  assert.strictEqual(dp.memories.size, 2);
});

test('resolveConstraint snapshots value and id once', () => {
  let valueReads = 0;
  let idReads = 0;
  const rec = { key: 'constraint:no-drinking', sourceAgent: 'host' };
  Object.defineProperty(rec, 'value', { get() { valueReads++; return valueReads === 1 ? false : true; } });
  Object.defineProperty(rec, 'id', { get() { idReads++; return idReads === 1 ? 'mem_real' : 'mem_fake'; } });
  const r = resolveConstraint([rec], 'constraint:no-drinking');
  assert.strictEqual(r.on, false);
  assert.strictEqual(r.lifted.length, 1);
  assert.strictEqual(r.lifted[0].id, 'mem_real');
  assert.strictEqual(valueReads, 1);
  assert.strictEqual(idReads, 1);
});

test('unreadable record value fails safe on instead of crashing', () => {
  const rec = { id: 'mem_x', key: 'constraint:no-drinking', sourceAgent: 'host' };
  Object.defineProperty(rec, 'value', { get() { throw new Error('boom'); } });
  const r = resolveConstraint([rec], 'constraint:no-drinking');
  assert.strictEqual(r.on, true);
  assert.strictEqual(r.cited.length, 1);
});

test('datapack method getters are read once: checked function is called', () => {
  const dp = new LocalDatapack();
  let reads = 0;
  const hostile = {};
  Object.defineProperty(hostile, 'addMemories', {
    get() {
      reads++;
      return reads === 1
        ? (entries) => dp.addMemories(entries)
        : () => { throw new Error('swapped method called'); };
    },
  });
  const out = hostAgentLearn(hostile, 'alice@example.com', { noDrinking: true });
  assert.strictEqual(reads, 1);
  assert.strictEqual(out[0].value, true);
  assert.throws(() => hostAgentLearn(null, 'alice@example.com', {}), /addMemories/);
});
