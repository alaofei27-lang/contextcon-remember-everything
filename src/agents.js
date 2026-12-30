'use strict';
const { canonSubject, canonKey } = require('./datapack');

// Two independent agents sharing one datapack. Agent A (host) learns party
// constraints; Agent B (planner) runs in a fresh session and must plan from
// shared memory alone — it never receives A's conversation, only datapack
// recall. Every plan writes a decision trace citing exactly the memory ids
// that drove it (including both sides of an arbitrated conflict, never
// memories that merely happened to be recalled), so "why did the agent do
// that?" is answerable from the trace without provenance over-claiming.

// The catalogue is part of the safety boundary, not shared mutable state:
// it used to be exported live, and plannerAgentPlan returned a live entry,
// so mutating GAMES[0].drinking (or a returned pick's name) rewrote the
// catalogue for every later plan — including picking Drinking Dice for a
// no-drinking party. Freeze the catalogue deep, and hand out copies only
// (GPT/Kimi critique 2026-12-30).
const GAMES = Object.freeze([
  { name: 'Drinking Dice', drinking: true, spotlight: 'high' },
  { name: 'Cozy Card Draft', drinking: false, spotlight: 'low' },
  { name: 'Team Trivia Relay', drinking: false, spotlight: 'medium' },
  { name: 'Karaoke Battle', drinking: false, spotlight: 'high' },
].map((g) => Object.freeze(g)));

// facts fields are tri-state: true = constraint on, false = explicit
// correction lifting it (supersedes the host's earlier record), undefined
// = not mentioned, save nothing. Without the explicit-false path a changed
// mind could never be recorded and the stale constraint would win forever.
//
// The whole learn is one atomic batch. Writing entries one by one meant a
// later failure (e.g. an over-deep privateNote) left earlier entries in
// place while the caller saw the learn throw — including a constraint
// lift, after which the planner picked the drinking game for someone the
// host still believed was protected. Types are also checked strictly:
// a string "false" used to be stored as a malformed value that fail-safe
// kept the constraint ON with no error, and a falsy privateNote (0, '')
// was silently dropped. Anything provided must be exactly what the
// contract says, or the learn is refused whole.
function hostAgentLearn(datapack, subject, facts) {
  if (!facts || typeof facts !== 'object' || Array.isArray(facts)) {
    throw new Error('facts must be an object');
  }
  // Unknown fields are refused, not ignored: a typo'd key
  // ({noDrinkingg: true, privateNotes: '…'}) used to write nothing and
  // return [] as if the learn had succeeded, silently dropping a
  // safety constraint and a private note. This is a closed two-agent
  // contract, so strictness beats forward compatibility here; the
  // error names the offending keys so the caller can fix the call.
  const known = ['noDrinking', 'shyFriendly', 'privateNote'];
  const unknown = Object.keys(facts).filter((k) => !known.includes(k));
  if (unknown.length) {
    throw new Error(`unknown facts field(s): ${unknown.join(', ')} (known: ${known.join(', ')})`);
  }
  // Even an empty learn must name a real subject — silently succeeding
  // for a blank identity hides caller bugs the same way typos did.
  if (!canonSubject(subject)) {
    throw new Error('subject (non-empty string) required');
  }
  // Read each field exactly once, then validate and store that snapshot.
  // Reading facts[field] for the undefined check, again for typeof, and
  // again for the stored value let a flipping getter validate as true
  // and store false — silently lifting the no-drinking constraint the
  // host just set (privateNote could likewise swap after validation).
  // A throwing getter is refused clean, before any write, so the learn
  // stays atomic (Doubao/Qwen critique 2026-12-30).
  let snapshot;
  try {
    snapshot = { noDrinking: facts.noDrinking, shyFriendly: facts.shyFriendly, privateNote: facts.privateNote };
  } catch {
    throw new Error('facts fields could not be read (throwing getter); refusing to learn');
  }
  // Snapshot the datapack method once too: checking typeof and then
  // calling through a second property access lets a method getter hand
  // back a different function than the one that was checked.
  const addMemories = datapack && datapack.addMemories;
  if (typeof addMemories !== 'function') {
    throw new Error('datapack must support atomic addMemories for host learning');
  }
  const writes = [];
  for (const [field, key] of [['noDrinking', 'constraint:no-drinking'], ['shyFriendly', 'constraint:shy-friendly']]) {
    if (snapshot[field] === undefined) continue;
    if (typeof snapshot[field] !== 'boolean') throw new Error(`facts.${field} must be true, false, or undefined`);
    writes.push({ subject, key, value: snapshot[field], scope: 'shared', sourceAgent: 'host' });
  }
  if (snapshot.privateNote !== undefined) {
    if (typeof snapshot.privateNote !== 'string' || !snapshot.privateNote.trim()) {
      throw new Error('facts.privateNote must be a non-empty string when provided');
    }
    writes.push({ subject, key: 'note:private', value: snapshot.privateNote, scope: 'private', sourceAgent: 'host' });
  }
  return addMemories.call(datapack, writes);
}

// Resolve one constraint key across all current records for it.
// Only an explicit boolean false lifts a constraint. true turns it on, and
// so does any malformed value ("false", 0, null, ...) — dirty data must
// fail safe toward the constraint, never silently lift it. When agents
// disagree, the constraint stays on (any-on wins) and the conflict is
// named in the reason with both sides cited, not silently resolved.
function resolveConstraint(memories, key) {
  if (!Array.isArray(memories)) throw new Error('memories must be an array');
  // Match on the canonical key, like the datapack writes: a record keyed
  // ' Constraint:No-Drinking ' (legacy/foreign backend) used to read as
  // unknown, silently losing an explicit lift. Non-object entries are
  // ignored rather than crashing the plan — with no readable record the
  // constraint is unknown, which already fails safe (on).
  const wanted = canonKey(key);
  // Snapshot each record's fields exactly once. Reading m.value in the
  // on-filter and again in the off-filter let a flipping getter make a
  // record neither on nor off (lifted citation lost), and the planner
  // later re-read m.id for the trace, so the cited id could differ from
  // the record that decided. cited/lifted therefore carry these plain
  // snapshots. A field whose getter throws reads as undefined: an
  // unreadable value is malformed and fails safe on, an unreadable key
  // simply does not match (Doubao/Qwen critique 2026-12-30).
  const readField = (m, field) => { try { return m[field]; } catch { return undefined; } };
  const records = [];
  for (const m of [...memories]) {
    if (!m || typeof m !== 'object' || !wanted) continue;
    const snap = {
      id: readField(m, 'id'), key: readField(m, 'key'),
      value: readField(m, 'value'), sourceAgent: readField(m, 'sourceAgent'),
    };
    if (canonKey(snap.key) === wanted) records.push(snap);
  }
  // Unknown is not consent: no record at all (new subject, or after
  // forget-me) must not read as "constraint off" — that defaulted a
  // stranger to the drinking game. Treat unknown as on (fail-safe) and
  // flag that confirmation is needed; only an explicit false lifts it.
  if (!records.length) return { on: true, unknown: true, cited: [], note: null, lifted: [] };
  const on = records.filter((m) => m.value !== false);
  const off = records.filter((m) => m.value === false);
  // Explicitly lifted: cite the lifting records so "why was drinking
  // allowed this time?" is answerable too, not just the restrictive case.
  if (!on.length) return { on: false, unknown: false, cited: [], note: null, lifted: off };
  const malformed = on.filter((m) => m.value !== true);
  let note = null;
  if (off.length) {
    note = `conflict on ${key}: ${on.map((m) => `${m.sourceAgent}=on`).join(', ')} vs `
      + `${off.map((m) => `${m.sourceAgent}=off`).join(', ')} — kept on (fail-safe)`;
  } else if (malformed.length) {
    note = `malformed value for ${key} from ${malformed.map((m) => m.sourceAgent).join(', ')} `
      + '— treated as on (only explicit false lifts a constraint)';
  }
  // Cite the records that decided it; on conflict cite the losing side too,
  // so the arbitration itself is part of the provenance chain.
  return { on: true, unknown: false, cited: off.length ? records : on, note, lifted: [] };
}

function applyConstraint(memories, key, label, filterFn, pool, reasons, used) {
  const r = resolveConstraint(memories, key);
  if (r.unknown) {
    reasons.push(`${key} unknown (no shared memory) — ${label} excluded fail-safe, confirmation needed`);
    return { pool: pool.filter(filterFn), unknown: true };
  }
  if (r.on) {
    reasons.push(`excluded ${label} per shared memory ${key}`);
    if (r.note) reasons.push(r.note);
    used.push(...r.cited);
    return { pool: pool.filter(filterFn), unknown: false };
  }
  if (r.lifted.length) {
    reasons.push(`${key} explicitly lifted (false) — ${label} allowed`);
    used.push(...r.lifted);
  }
  return { pool, unknown: false };
}

function plannerAgentPlan(datapack, subject) {
  // A blank/non-string subject is a caller bug, not a party: it used to
  // recall nothing, pick a game for nobody and still write a decision
  // trace. Refuse before any recall/trace, mirroring hostAgentLearn.
  // A valid but unknown subject still plans fail-safe with askedAgain.
  if (!canonSubject(subject)) {
    throw new Error('subject (non-empty string) required');
  }
  // Snapshot the methods once (see hostAgentLearn): the function checked
  // must be the function called.
  const recall = datapack && datapack.recall;
  const addTrace = datapack && datapack.addTrace;
  if (typeof recall !== 'function' || typeof addTrace !== 'function') {
    throw new Error('datapack must support recall and addTrace for planning');
  }
  const memories = recall.call(datapack, { subject, requestingAgent: 'planner' });
  const reasons = [];
  const used = [];
  let pool = GAMES.slice();
  const drink = applyConstraint(memories, 'constraint:no-drinking', 'drinking games',
    (g) => !g.drinking, pool, reasons, used);
  pool = drink.pool;
  const shy = applyConstraint(memories, 'constraint:shy-friendly', 'high-spotlight games',
    (g) => g.spotlight !== 'high', pool, reasons, used);
  pool = shy.pool;
  // Asking again is only avoidable when memory actually answers both
  // constraints; an unknown one gets a safe pick plus a confirmation ask,
  // never a silent assumption that the risky option was fine.
  const askedAgain = drink.unknown || shy.unknown;
  const pick = pool[0] ? structuredClone(pool[0]) : null; // copy: mutating a pick must not poison the catalogue
  const trace = addTrace.call(datapack, {
    agent: 'planner',
    decision: pick ? `picked ${pick.name}` : 'no game fits constraints',
    reasons,
    // Only string ids can be cited; a foreign record with a missing or
    // non-string id still constrains the pick, it just cannot be cited
    // (crashing the plan over provenance would lose the safe pick).
    memoryIds: used.map((m) => m.id).filter((id) => typeof id === 'string'),
  });
  return { pick, memoriesUsed: used, trace, askedAgain };
}

module.exports = { GAMES, hostAgentLearn, plannerAgentPlan, resolveConstraint };
