'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { LocalDatapack } = require('../src/datapack');
const { hostAgentLearn } = require('../src/agents');

test('forget scrubs partial quotes of a Chinese private note', () => {
  const dp = new LocalDatapack();
  hostAgentLearn(dp, 'bob@example.com', {
    noDrinking: true,
    privateNote: '我对花生严重过敏，千万不要点花生制品',
  });
  // Partial quote, punctuation dropped, no citation: previously survived.
  dp.addTrace({ agent: 'planner', decision: 'picked Cozy', reasons: ['guest said 对花生严重过敏 so avoid snacks'], memoryIds: [] });
  dp.addTrace({ agent: 'planner', decision: 'picked Trivia', reasons: ['今天天气晴朗适合去公园散步'], memoryIds: [] });
  const r = dp.forget('bob@example.com');
  assert.strictEqual(r.tracesRedacted, 1);
  assert.strictEqual(dp.traces[0].decision, '[redacted by forget-me]');
  assert.strictEqual(dp.traces[1].decision, 'picked Trivia');
});

test('forget scrubs partial quotes of Japanese and Korean notes', () => {
  const dp = new LocalDatapack();
  hostAgentLearn(dp, 'yuki@example.com', { privateNote: '私はピーナッツアレルギーです' });
  dp.addTrace({ agent: 'planner', decision: 'menu', reasons: ['ピーナッツアレルギーに注意'], memoryIds: [] });
  assert.strictEqual(dp.forget('yuki@example.com').tracesRedacted, 1);

  const dp2 = new LocalDatapack();
  hostAgentLearn(dp2, 'minjun@example.com', { privateNote: '저는 땅콩 알레르기가 심합니다' });
  dp2.addTrace({ agent: 'planner', decision: 'menu', reasons: ['땅콩알레르기가심하'], memoryIds: [] });
  assert.strictEqual(dp2.forget('minjun@example.com').tracesRedacted, 1);
});

test('unknown facts fields throw instead of silently dropping the learn', () => {
  const dp = new LocalDatapack();
  assert.throws(
    () => hostAgentLearn(dp, 'alice@example.com', { noDrinkingg: true, privateNotes: 'secret' }),
    /unknown facts field\(s\): noDrinkingg, privateNotes/,
  );
  // Mixed valid + typo: refused whole, nothing written.
  assert.throws(
    () => hostAgentLearn(dp, 'alice@example.com', { noDrinking: true, bogus: 1 }),
    /unknown facts field/,
  );
  assert.deepStrictEqual(dp.recall({ subject: 'alice@example.com', requestingAgent: 'host' }), []);
});

test('empty learn still requires a real subject', () => {
  const dp = new LocalDatapack();
  assert.throws(() => hostAgentLearn(dp, '   ', {}), /subject/);
  assert.throws(() => hostAgentLearn(dp, undefined, {}), /subject/);
  assert.deepStrictEqual(hostAgentLearn(dp, 'alice@example.com', {}), []);
});

test('non-object arguments get clean errors, not raw TypeErrors', () => {
  const dp = new LocalDatapack();
  for (const fn of [
    () => dp.addMemory(null),
    () => dp.addMemory(),
    () => dp.recall(),
    () => dp.recall('alice@example.com'),
    () => dp.history(null),
    () => dp.addTrace(),
    () => dp.addTrace([]),
  ]) {
    assert.throws(fn, (err) => err instanceof Error && !(err instanceof TypeError)
      && /requires an options object/.test(err.message));
  }
});

test('traces cannot cite memories that do not exist; duplicates collapse', () => {
  const dp = new LocalDatapack();
  const [m] = hostAgentLearn(dp, 'alice@example.com', { noDrinking: true });
  assert.throws(
    () => dp.addTrace({ agent: 'planner', decision: 'd', memoryIds: ['mem_deadbeef'] }),
    /cite unknown memories: mem_deadbeef/,
  );
  const t = dp.addTrace({ agent: 'planner', decision: 'd', memoryIds: [m.id, m.id] });
  assert.deepStrictEqual(t.memoryIds, [m.id]);
});
