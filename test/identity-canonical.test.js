'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { LocalDatapack } = require('../src/datapack');
const { plannerAgentPlan } = require('../src/agents');

// Regression: exact-string subject matching fragmented one person into
// many subjects; forget() with the clean form removed 0 records and a
// private note stayed recallable under the variant spelling.

test('forget erases memories written under case/space subject variants', () => {
  const dp = new LocalDatapack();
  const rec = dp.addMemory({ subject: ' Alice@Example.com ', key: 'note:private', value: 'secret note', scope: 'private', sourceAgent: 'host' });
  assert.strictEqual(rec.subject, 'Alice@Example.com'); // display form preserved
  assert.strictEqual(dp.recall({ subject: 'alice@example.com', requestingAgent: 'host' }).length, 1);
  assert.strictEqual(dp.forget('alice@example.com').removed, 1);
  assert.strictEqual(dp.recall({ subject: ' Alice@Example.com ', requestingAgent: 'host' }).length, 0);
});

test('NFD, full-width and zero-width subject variants are the same identity', () => {
  const dp = new LocalDatapack();
  dp.addMemory({ subject: 'José', key: 'constraint:no-drinking', value: true, scope: 'shared', sourceAgent: 'host' });
  assert.strictEqual(dp.recall({ subject: 'José', requestingAgent: 'planner' }).length, 1);
  assert.strictEqual(dp.forget('José').removed, 1);

  dp.addMemory({ subject: 'Ａｌｉｃｅ＠Ｅｘａｍｐｌｅ．ｃｏｍ', key: 'note:private', value: 'x', scope: 'private', sourceAgent: 'host' });
  dp.addMemory({ subject: 'alice​@example.com', key: 'favorite-color', value: 'teal', scope: 'shared', sourceAgent: 'host' });
  assert.strictEqual(dp.forget('alice@example.com').removed, 2);
});

test('variant-spelled key still lifts the constraint (explicit false recognized)', () => {
  const dp = new LocalDatapack();
  dp.addMemory({ subject: 'bob', key: ' Constraint:No-Drinking ', value: false, scope: 'shared', sourceAgent: 'host' });
  dp.addMemory({ subject: 'BOB', key: 'constraint:shy-friendly', value: false, scope: 'shared', sourceAgent: 'host' });
  const plan = plannerAgentPlan(dp, 'bob');
  assert.strictEqual(plan.askedAgain, false);
  assert.strictEqual(plan.pick.name, 'Drinking Dice');
});

test('correction under a variant spelling supersedes, not duplicates', () => {
  const dp = new LocalDatapack();
  dp.addMemory({ subject: 'Alice@Example.com', key: 'favorite-color', value: 'red', scope: 'shared', sourceAgent: 'host' });
  dp.addMemory({ subject: ' alice@example.com', key: 'Favorite-Color', value: 'teal', scope: 'shared', sourceAgent: 'host' });
  const seen = dp.recall({ subject: 'alice@example.com', requestingAgent: 'planner' });
  assert.strictEqual(seen.length, 1);
  assert.strictEqual(seen[0].value, 'teal');
  assert.strictEqual(dp.history({ subject: 'ALICE@EXAMPLE.COM', requestingAgent: 'planner' }).length, 2);
});

test('deliberate non-merges: sharp-s, dotted I and homoglyphs stay distinct', () => {
  const dp = new LocalDatapack();
  dp.addMemory({ subject: 'straße', key: 'prefs', value: 1, scope: 'shared', sourceAgent: 'host' });
  dp.addMemory({ subject: 'strasse', key: 'prefs', value: 2, scope: 'shared', sourceAgent: 'host' });
  dp.addMemory({ subject: 'İstanbul', key: 'prefs', value: 3, scope: 'shared', sourceAgent: 'host' });
  dp.addMemory({ subject: 'istanbul', key: 'prefs', value: 4, scope: 'shared', sourceAgent: 'host' });
  dp.addMemory({ subject: 'аlice', key: 'prefs', value: 5, scope: 'shared', sourceAgent: 'host' }); // Cyrillic а
  dp.addMemory({ subject: 'alice', key: 'prefs', value: 6, scope: 'shared', sourceAgent: 'host' });
  assert.strictEqual(dp.forget('strasse').removed, 1);
  assert.strictEqual(dp.recall({ subject: 'straße', requestingAgent: 'planner' }).length, 1);
  assert.strictEqual(dp.forget('istanbul').removed, 1);
  assert.strictEqual(dp.recall({ subject: 'İstanbul', requestingAgent: 'planner' }).length, 1);
  assert.strictEqual(dp.forget('alice').removed, 1);
  assert.strictEqual(dp.recall({ subject: 'аlice', requestingAgent: 'planner' }).length, 1);
});

test('empty-after-canonicalization subject/key rejected; agent identity stays exact', () => {
  const dp = new LocalDatapack();
  assert.throws(() => dp.addMemory({ subject: '   ', key: 'prefs', value: 1, scope: 'shared', sourceAgent: 'host' }));
  assert.throws(() => dp.addMemory({ subject: '​', key: 'prefs', value: 1, scope: 'shared', sourceAgent: 'host' }));
  assert.throws(() => dp.addMemory({ subject: 'bob', key: '  ', value: 1, scope: 'shared', sourceAgent: 'host' }));
  dp.addMemory({ subject: 'bob', key: 'note:private', value: 'secret', scope: 'private', sourceAgent: 'Host' });
  assert.strictEqual(dp.recall({ subject: 'bob', requestingAgent: 'host' }).length, 0);
  assert.strictEqual(dp.recall({ subject: 'bob', requestingAgent: 'Host' }).length, 1);
});

test('forget scrubs traces naming full-width or spaced-email subject variants', () => {
  const dp = new LocalDatapack();
  dp.addTrace({ agent: 'planner', decision: 'picked Cozy for ＡＬＩＣＥ＠example.com', reasons: ['per alice @ example.com note'], memoryIds: [] });
  dp.addTrace({ agent: 'planner', decision: 'picked Cozy for someone else', reasons: ['unrelated'], memoryIds: [] });
  const out = dp.forget('alice@example.com');
  assert.strictEqual(out.tracesRedacted, 1);
  assert.strictEqual(dp.traces[0].decision, '[redacted by forget-me]');
  assert.strictEqual(dp.traces[1].decision, 'picked Cozy for someone else');
});
