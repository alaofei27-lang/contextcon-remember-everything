'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { LocalDatapack } = require('../src/datapack.js');

test('forget-me scrubs traces naming the subject even with no memories to remove', () => {
  const dp = new LocalDatapack();
  dp.addTrace({ agent: 'planner', decision: 'picked Cozy Card Draft for alice@example.com', reasons: ['Alice@Example.com asked for quiet games'], memoryIds: [] });
  dp.addTrace({ agent: 'planner', decision: 'picked trivia for the room', reasons: ['fits'], memoryIds: [] });
  const res = dp.forget('alice@example.com');
  assert.strictEqual(res.removed, 0);
  assert.strictEqual(res.tracesRedacted, 1);
  assert.ok(!JSON.stringify(dp.traces).toLowerCase().includes('alice@example.com'));
  assert.strictEqual(dp.traces[1].decision, 'picked trivia for the room');
  // Idempotent: a second forget finds nothing left to redact.
  assert.strictEqual(dp.forget('alice@example.com').tracesRedacted, 0);
});

test('forget-me short plain subject matches on word boundaries only', () => {
  const dp = new LocalDatapack();
  dp.addTrace({ agent: 'planner', decision: 'during dinner, adult games', reasons: ['schedule set'], memoryIds: [] });
  dp.addTrace({ agent: 'planner', decision: "picked Cozy for du, per du's note", reasons: [], memoryIds: [] });
  const res = dp.forget('du');
  assert.strictEqual(res.tracesRedacted, 1);
  assert.strictEqual(dp.traces[0].decision, 'during dinner, adult games');
  assert.strictEqual(dp.traces[1].decision, '[redacted by forget-me]');
});

test('forget-me CJK subject matches inside unspaced text', () => {
  const dp = new LocalDatapack();
  dp.addTrace({ agent: 'planner', decision: '给张三丰选了安静的游戏', reasons: [], memoryIds: [] });
  dp.addTrace({ agent: 'planner', decision: '给李四选了热闹的游戏', reasons: [], memoryIds: [] });
  assert.strictEqual(dp.forget('张三丰').tracesRedacted, 1);
  assert.ok(!JSON.stringify(dp.traces).includes('张三丰'));
  assert.strictEqual(dp.traces[1].decision, '给李四选了热闹的游戏');
});

test('forget-me scrubs distinctive object key names, not generic ones', () => {
  const dp = new LocalDatapack();
  dp.addMemory({ subject: 'bob', key: 'note:private', value: { 'hiv-positive-status': true, city: 'X' }, scope: 'private', sourceAgent: 'host' });
  dp.addTrace({ agent: 'planner', decision: 'noted hiv-positive-status in passing', reasons: [], memoryIds: [] });
  dp.addTrace({ agent: 'planner', decision: 'city games shortlist', reasons: ['name the city'], memoryIds: [] });
  dp.forget('bob');
  assert.ok(!JSON.stringify(dp.traces).includes('hiv-positive-status'));
  assert.strictEqual(dp.traces[1].decision, 'city games shortlist');
});

test('forget-me redacts the agent field only when it names the subject', () => {
  const dp = new LocalDatapack();
  dp.addTrace({ agent: 'alice@example.com', decision: 'picked trivia', reasons: [], memoryIds: [] });
  dp.addTrace({ agent: 'planner', decision: 'picked trivia', reasons: [], memoryIds: [] });
  dp.forget('alice@example.com');
  assert.strictEqual(dp.traces[0].agent, '[redacted by forget-me]');
  assert.strictEqual(dp.traces[1].agent, 'planner');
  assert.strictEqual(dp.traces[1].decision, 'picked trivia');
});
