'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { LocalDatapack, MekoDatapack, createDatapack } = require('../src/datapack.js');
const { hostAgentLearn, plannerAgentPlan } = require('../src/agents.js');
const fs = require('node:fs');
const path = require('node:path');

test('second agent plans from shared memory without re-asking', () => {
  const dp = new LocalDatapack();
  hostAgentLearn(dp, 'party-42', { noDrinking: true, shyFriendly: true });
  const plan = plannerAgentPlan(dp, 'party-42');
  assert.strictEqual(plan.askedAgain, false);
  assert.ok(plan.pick && !plan.pick.drinking && plan.pick.spotlight !== 'high');
  assert.strictEqual(plan.memoriesUsed.length, 2);
  // Trace cites the exact memory ids it relied on (provenance, not vibes).
  assert.deepStrictEqual(plan.trace.memoryIds.sort(), plan.memoriesUsed.map((m) => m.id).sort());
});

test('private memory does not leak to another agent', () => {
  const dp = new LocalDatapack();
  hostAgentLearn(dp, 'party-42', { noDrinking: true, privateNote: 'host-only secret' });
  const seen = dp.recall({ subject: 'party-42', requestingAgent: 'planner' });
  assert.ok(!seen.some((m) => m.key === 'note:private'));
  assert.ok(dp.recall({ subject: 'party-42', requestingAgent: 'host' }).some((m) => m.key === 'note:private'));
});

test('forget-me removes memory and scrubs traces, leaving only tombstones', () => {
  const dp = new LocalDatapack();
  hostAgentLearn(dp, 'party-42', { noDrinking: true });
  plannerAgentPlan(dp, 'party-42');
  const res = dp.forget('party-42');
  assert.strictEqual(res.removed, 1);
  assert.strictEqual(dp.recall({ subject: 'party-42', requestingAgent: 'planner' }).length, 0);
  assert.strictEqual(dp.traces[0].decision, '[redacted by forget-me]');
  assert.deepStrictEqual(dp.traces[0].memoryIds, []);
  assert.strictEqual(dp.tombstones.length, 1);
  assert.ok(!JSON.stringify(dp.tombstones).includes('no-drinking'));
  // After forgetting, planner no longer applies the constraint.
  const plan = plannerAgentPlan(dp, 'party-42');
  assert.strictEqual(plan.memoriesUsed.length, 0);
});

test('real Meko mode refuses to fake integration when unconfigured/unverified', () => {
  assert.throws(() => new MekoDatapack({}).addMemory({}), /refusing to fake/);
  assert.throws(
    () => new MekoDatapack({ MEKO_ENDPOINT: 'https://example.invalid', MEKO_API_KEY: 'x' }).recall({}),
    /not yet verified/,
  );
  assert.strictEqual(createDatapack({}).mode, 'mock');
  assert.strictEqual(createDatapack({ MEKO_MODE: 'real' }).mode, 'real');
});

test('submission docs match reality (no stale claims, honest Meko status)', () => {
  const root = path.join(__dirname, '..');
  const sub = fs.readFileSync(path.join(root, 'SUBMISSION.md'), 'utf8');
  const vid = fs.readFileSync(path.join(root, 'VIDEO_SCRIPT.md'), 'utf8');
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  // Test count claimed in docs must equal the real number across test/.
  const realCount = fs.readdirSync(path.join(root, 'test'))
    .filter((f) => f.endsWith('.test.js'))
    .reduce((n, f) => n + (fs.readFileSync(path.join(root, 'test', f), 'utf8').match(/^test\(/gm) || []).length, 0);
  assert.ok(sub.includes(`${realCount} tests`), 'SUBMISSION test count stale');
  assert.ok(readme.includes(`${realCount} tests`), 'README test count stale');
  assert.ok(vid.includes('Ten tests') === (realCount === 10), 'VIDEO_SCRIPT test count stale');
  // Honest-status language must survive edits: mock is not Meko, no faking.
  for (const doc of [sub, readme]) {
    assert.ok(doc.includes('this is not Meko'), 'missing mock-is-not-Meko disclosure');
    assert.ok(/refus/i.test(doc), 'missing refuse-to-fake disclosure');
  }
  assert.ok(vid.includes('only after'), 'video script must gate Meko shot on verification');
  assert.ok(vid.includes('<5 min'), 'video script must state the duration limit');
  // agents.js line count cited in SUBMISSION must be real.
  const agentsLines = fs.readFileSync(path.join(root, 'src/agents.js'), 'utf8').split('\n').length - 1;
  assert.ok(sub.includes(`(${agentsLines} lines)`), 'SUBMISSION agents.js line count stale');
});
