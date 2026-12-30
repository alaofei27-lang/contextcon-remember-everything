'use strict';
const crypto = require('node:crypto');

// Context adapter contract. Two modes, never conflated:
// - "mock": local in-memory datapack for offline demo/tests. This is NOT Meko.
// - "real": Meko-backed. Requires MEKO_ENDPOINT + MEKO_API_KEY from the
//   environment and a verified request shape. Until a real write->read->delete
//   round trip is verified against Meko, real mode refuses to run instead of
//   silently falling back to mock (no fake integration).
// Deep copy for every value crossing the datapack boundary, in or out.
// Without it, callers hold live references into the store: mutating a
// returned record's value/scope would silently rewrite a constraint and
// bypass scope governance, and a returned trace could be forged in place.
// The store is only writable through addMemory/addTrace/forget.
const clone = (v) => structuredClone(v);

// Values are facts, not arbitrary object graphs. structuredClone itself
// recurses: a value nested ~2000 deep throws RangeError at write time,
// and a value that barely clones on a shallow stack can throw later when
// recall() clones it back out on a deeper one — a stored record that
// crashes every future read. Reject over-deep/over-complex values up
// front with a clean error, while the caller can still fix the write.
// Traversal is iterative and path-aware (cycles are legal and clone
// fine; a cycle is not infinite depth). The visit budget bounds shared-
// reference DAGs whose unfolded form would explode.
const MAX_VALUE_DEPTH = 100;
const MAX_VALUE_VISITS = 100000;
// structuredClone silently DROPS parts of some values instead of failing:
// symbol-keyed and non-enumerable fields vanish, extra properties hung on
// builtins (map.note, err.code, /re/.note) vanish, and a class instance
// comes back as a plain object with its prototype gone. A caller storing
// a private note under a symbol key believed it was saved; recall simply
// never had it. Other values (nested function/symbol, WeakMap, Promise,
// URL) threw the raw DataCloneError, leaking internals where every other
// refusal in this file is a clean contract error. So the shape check also
// refuses anything clone would lose or choke on (Doubao/Gemini critique
// 2026-12-30): functions/symbols anywhere (Map keys and Set members
// included), symbol own keys, non-enumerable own keys beyond each
// builtin's intrinsic ones, accessor properties (a getter is code, not a
// fact — and reading it here would run it), extra own properties on
// builtins, and non-plain prototypes (class instances, host objects).
// Plain objects, arrays, Map/Set, Date, RegExp, Error (stack/message/
// cause are intrinsic and clone-preserved), boxed primitives, typed
// arrays, ArrayBuffer/DataView stay storable, as existing tests require.
const INTRINSIC_KEYS = (v) => {
  if (Array.isArray(v)) return null; // length + enumerable extras clone fine
  if (v instanceof Error) return new Set(['stack', 'message', 'cause']);
  if (v instanceof RegExp) return new Set(['lastIndex']);
  if (v instanceof String) return new Set(['length', ...Array.from({ length: v.length }, (_, i) => String(i))]);
  if (ArrayBuffer.isView(v) && !(v instanceof DataView)) {
    return new Set(Array.from({ length: v.length }, (_, i) => String(i)));
  }
  return new Set(); // Map/Set/Date/boxed/DataView/ArrayBuffer: no own keys survive clone
};
const isStorableBuiltin = (v) => v instanceof Map || v instanceof Set
  || v instanceof Date || v instanceof RegExp || v instanceof Error
  || v instanceof String || v instanceof Number || v instanceof Boolean
  || (typeof BigInt !== 'undefined' && Object.prototype.toString.call(v) === '[object BigInt]')
  || v instanceof ArrayBuffer || ArrayBuffer.isView(v);
function assertValueShape(value) {
  const onPath = new Set();
  const stack = [[value, 0, false]];
  let visits = 0;
  while (stack.length) {
    const [v, depth, exiting] = stack.pop();
    if (exiting) { onPath.delete(v); continue; }
    if (typeof v === 'function' || typeof v === 'symbol') {
      throw new Error(`value contains a ${typeof v}, which cannot be stored as a memory fact`);
    }
    if (!v || typeof v !== 'object') continue;
    if (++visits > MAX_VALUE_VISITS) throw new Error('value too complex to store as a memory fact');
    if (depth > MAX_VALUE_DEPTH) throw new Error(`value nested deeper than ${MAX_VALUE_DEPTH} levels; refusing to store`);
    if (onPath.has(v)) continue; // cycle: already counted on this path
    const proto = Object.getPrototypeOf(v);
    const plain = proto === Object.prototype || proto === null;
    if (!plain && !Array.isArray(v) && !isStorableBuiltin(v)) {
      throw new Error('value contains a class instance or host object, whose prototype cannot be stored as a memory fact');
    }
    const intrinsic = plain ? null : INTRINSIC_KEYS(v);
    for (const k of Reflect.ownKeys(v)) {
      if (typeof k === 'symbol') {
        throw new Error('value contains a symbol-keyed field, which cannot be stored as a memory fact');
      }
      const desc = Object.getOwnPropertyDescriptor(v, k);
      if (intrinsic) {
        if (!intrinsic.has(k)) {
          throw new Error(`value has an extra field "${k}" on a builtin object, which would be silently dropped; refusing to store`);
        }
      } else if (k !== 'length' || !Array.isArray(v)) {
        if (!desc.enumerable) {
          throw new Error(`value field "${k}" is non-enumerable and would be silently dropped; refusing to store`);
        }
        if (desc.get || desc.set) {
          throw new Error(`value field "${k}" is an accessor, not a stored fact; refusing to store`);
        }
      }
    }
    onPath.add(v);
    stack.push([v, depth, true]);
    const kids = v instanceof Map ? [...v.keys(), ...v.values()]
      : v instanceof Set ? [...v]
        : Array.isArray(v) ? [...v, ...Object.keys(v).filter((k) => !/^\d+$/.test(k)).map((k) => v[k])]
          : v instanceof Error ? [v.cause]
            : (v instanceof String || v instanceof Date || v instanceof RegExp) ? []
              : plain ? Object.values(v)
                : [];
    for (const k of kids) stack.push([k, depth + 1, false]);
  }
}
// Belt and braces: anything the shape check cannot foresee (a Proxy, a
// host object from another realm) still surfaces as a clean contract
// error, never the raw DataCloneError with its internal wording.
function cloneValue(value) {
  try {
    return clone(value);
  } catch {
    throw new Error('value cannot be stored as a memory fact (not cloneable data)');
  }
}

// Identity is matched on a canonical lookup key, never on the raw string
// an agent happened to write. Exact-string matching fragmented one person
// into many subjects (' Alice@Example.com ', NFD-decomposed 'José',
// full-width 'Ａｌｉｃｅ＠…'): recall missed their constraints and, worse,
// forget('alice@example.com') removed 0 records and left a private note
// recallable under the variant. The canonical form is a lookup key only —
// the record keeps the original subject for display/audit (Doubao critique
// 2026-12-30: normalize matching, don't collapse identity into a lossy
// string). Policy, deliberately: NFKC (full-width/compatibility forms
// match), format characters stripped (zero-width evasion), whitespace
// collapsed (removed entirely around an email-shaped subject), case
// folded with toLowerCase — including the email local part, a pragmatic
// choice for agent-written identifiers, privacy over RFC pedantry.
// Deliberate non-merges, locked by tests: 'ß' != 'ss' and 'İ' != 'i'
// (JS case folding does neither), and homoglyphs (Cyrillic 'а' vs Latin
// 'a') stay distinct — merging those without verified identity would
// delete a stranger's data. Agent ids are NOT canonicalized: they are
// system-assigned principals, exact match only.
const canonSubject = (s) => {
  if (typeof s !== 'string') return '';
  const flat = s.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim();
  return (flat.includes('@') ? flat.replace(/ /g, '') : flat).toLowerCase();
};
// Keys are machine identifiers ('constraint:no-drinking'); whitespace and
// case in them are never meaningful, so ' Constraint:No-Drinking ' is the
// same key — before this, a variant-keyed explicit lift was silently
// unrecognized. Punctuation stays significant: 'no_drinking' is a
// different, unknown key and lifts nothing.
const canonKey = (k) => (typeof k === 'string'
  ? k.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/g, '').toLowerCase()
  : '');
// Canonical form of free text (trace decision/reasons) for subject-mention
// scanning, so a trace naming a full-width or zero-width variant of the
// subject is still scrubbed by forget-me.
const canonText = (t) => t.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').toLowerCase();

// Agent ids are system-assigned principals, matched exactly (case
// included: 'Host' != 'host'), and deliberately NOT canonicalized like
// subjects — silently merging ' host ' or 'ho\u200bst' into 'host' would
// expand who can read private memory. But an unvalidated id used to be
// stored as-is: a private note owned by ' host ' was unreadable by 'host',
// a correction from 'host' became a permanent conflict instead of
// superseding, ' unknown ' slipped past the private-owner check, a
// numeric owner matched only a numeric requester, and a function-valued
// sourceAgent was stored and only blew up in structuredClone AFTER the
// record (and the supersession of its predecessor) had already mutated
// the store — poisoning every later read. So writes must present an id
// already in canonical form: a non-empty string with no surrounding
// whitespace and no format/control characters. Anything else is rejected
// before any mutation, while the caller can still fix it. Reads stay
// exact-match: a non-canonical requestingAgent simply matches no owner
// and sees shared memory only (fail-safe, no error needed).
// Entry points take one options object. Destructuring null/undefined used
// to surface a raw TypeError ("Cannot destructure property 'subject'…")
// that names internals instead of the contract; reject non-objects with
// a clean, stable error before anything else runs.
function assertArgObject(v, name) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) {
    throw new Error(`${name} requires an options object`);
  }
  return v;
}

function assertAgentId(id, field) {
  if (typeof id !== 'string' || !id || id !== id.trim() || /[\p{Cf}\p{Cc}]/u.test(id)) {
    throw new Error(`${field} must be a canonical agent id (non-empty string, no surrounding whitespace or format/control characters)`);
  }
  return id;
}

class LocalDatapack {
  #memories = new Map(); // id -> {id, subject, key, value, scope, sourceAgent, seq, supersedes, supersededBy, createdAt}
  #traces = []; // {id, agent, decision, reasons[], memoryIds[], createdAt}
  #tombstones = []; // {memoryHash, reason, deletedAt} — proof of deletion, no content
  #seq = 0; // monotonic write order; never trust wall-clock for "latest"

  constructor() {
    this.mode = 'mock';
  }

  // Read-only snapshots for inspection/tests; mutating them changes nothing.
  get memories() { return new Map([...this.#memories].map(([id, m]) => [id, clone(m)])); }
  get traces() { return clone(this.#traces); }
  get tombstones() { return clone(this.#tombstones); }

  // Correction is a first-class write: re-writing the same
  // subject+key+scope from the same agent supersedes that agent's previous
  // record. The old record stays for audit (see history()) but recall()
  // never returns it, so a changed mind actually takes effect instead of
  // the stale value winning forever. A different agent writing the same
  // key does NOT supersede — disagreement stays visible for arbitration.
  addMemory(args) {
    const { subject, key, value, scope = 'shared', sourceAgent } = assertArgObject(args, 'addMemory');
    const subjectKey = canonSubject(subject);
    const canonK = canonKey(key);
    // Non-empty after canonicalization: a whitespace-only or zero-width-only
    // subject/key used to be accepted and became an unfindable fragment.
    if (!subjectKey || !canonK || value === undefined) {
      throw new Error('subject/key (non-empty strings) and value required');
    }
    if (!['shared', 'private'].includes(scope)) throw new Error('scope must be shared|private');
    // Omitted sourceAgent (undefined) is the only anonymous write, stored
    // as 'unknown'. A provided id must be canonical (see assertAgentId) —
    // null/123/function/' host ' are rejected, never stored or merged.
    const agent = sourceAgent === undefined ? 'unknown' : assertAgentId(sourceAgent, 'sourceAgent');
    // A private record without a real owner is readable by anyone who asks
    // as that default identity — 'unknown' used to be exactly such a shared
    // bucket. Private writes must name their owning agent.
    if (scope === 'private' && agent === 'unknown') {
      throw new Error('private scope requires an explicit sourceAgent (owner)');
    }
    assertValueShape(value);
    const prev = [...this.#memories.values()].find(
      (m) => this.#subjectKeyOf(m) === subjectKey && canonKey(m.key) === canonK && m.scope === scope
        && m.sourceAgent === agent && !m.supersededBy,
    );
    const id = 'mem_' + crypto.randomUUID().slice(0, 8);
    const rec = {
      // Original subject kept for display/audit; subjectKey is the identity
      // every lookup matches on. Key stored canonical (machine id, no
      // display form worth keeping).
      id, subject: subject.trim(), subjectKey, key: canonK, value: cloneValue(value), scope, sourceAgent: agent,
      seq: ++this.#seq, supersedes: prev ? prev.id : null, supersededBy: null,
      createdAt: new Date().toISOString(),
    };
    if (prev) prev.supersededBy = id;
    this.#memories.set(id, rec);
    return clone(rec);
  }

  // Atomic batch write: either every entry lands or none does. Sequential
  // addMemory calls left partial state when a later entry threw — worst
  // case a constraint lift (noDrinking=false) persisted while the caller
  // saw the whole learn fail, and the planner then picked the drinking
  // game. Preflight validation alone cannot close this (Doubao critique
  // 2026-12-30: write-time failures are not all predictable), so snapshot
  // the store (records are mutated in place for supersession, hence deep
  // clones, plus the seq counter) and roll back on any error.
  addMemories(entries) {
    if (!Array.isArray(entries)) throw new Error('addMemories requires an array of memory entries');
    const snapshot = new Map([...this.#memories].map(([id, m]) => [id, clone(m)]));
    const seq = this.#seq;
    try {
      return entries.map((e) => this.addMemory(e));
    } catch (err) {
      this.#memories = snapshot;
      this.#seq = seq;
      throw err;
    }
  }

  // An agent only sees shared memories plus its own private ones, and only
  // the current (non-superseded) version of each. A missing or 'unknown'
  // identity never grants private reads, including legacy ownerless
  // records written before private writes required an owner.
  // Legacy records (written before subjectKey existed, or loaded from a
  // real backend) get their lookup key derived from the stored subject,
  // so variant-written history is still found — and still forgotten.
  #subjectKeyOf(m) {
    return typeof m.subjectKey === 'string' && m.subjectKey ? m.subjectKey : canonSubject(m.subject);
  }

  #visible(m, requestingAgent) {
    return m.scope === 'shared'
      || (!!requestingAgent && requestingAgent !== 'unknown' && m.sourceAgent === requestingAgent);
  }

  recall(args) {
    const { subject, requestingAgent } = assertArgObject(args, 'recall');
    const subjectKey = canonSubject(subject);
    if (!subjectKey) return [];
    return [...this.#memories.values()]
      .filter((m) => this.#subjectKeyOf(m) === subjectKey && !m.supersededBy && this.#visible(m, requestingAgent))
      .map(clone);
  }

  // Audit view: full version chain for a subject, oldest first, under the
  // same visibility rules as recall(). Superseded records are visible here
  // and only here, so "what did it used to believe?" is answerable without
  // stale values leaking back into planning.
  history(args) {
    const { subject, requestingAgent } = assertArgObject(args, 'history');
    const subjectKey = canonSubject(subject);
    if (!subjectKey) return [];
    return [...this.#memories.values()]
      .filter((m) => this.#subjectKeyOf(m) === subjectKey && this.#visible(m, requestingAgent))
      .sort((a, b) => a.seq - b.seq)
      .map(clone);
  }

  // Traces are stored canonical or not at all. An unvalidated trace
  // (reasons as a bare string, decision as a number) used to poison
  // forget(): the scrub threw mid-way AFTER the memories were deleted,
  // and a retry removed 0 and never scrubbed the quoting trace — a
  // permanent leak of exactly what forget-me exists to erase. A bare
  // string for reasons/memoryIds is normalized to a one-element array
  // (agents do this constantly); anything else malformed is rejected at
  // write time, while the caller can still fix it.
  addTrace(args) {
    const { agent, decision, reasons = [], memoryIds = [] } = assertArgObject(args, 'addTrace');
    // Same canonical-principal rule as memory writes: a trace attributed
    // to ' planner ' or a zero-width variant is provenance nobody can
    // match, and a whitespace-only decision is an audit record of nothing.
    assertAgentId(agent, 'trace agent');
    if (typeof decision !== 'string' || !decision.trim()) throw new Error('trace decision (non-empty string) required');
    const norm = (v, name) => {
      const arr = typeof v === 'string' ? [v] : v;
      if (!Array.isArray(arr) || arr.some((x) => typeof x !== 'string')) {
        throw new Error(`trace ${name} must be a string or array of strings`);
      }
      return arr.slice();
    };
    // Citations must point at memories that exist. A trace citing a
    // made-up id is forged provenance — it looks auditable but resolves
    // to nothing, and forget-me's citation scrub can never match it.
    // Superseded records still exist and may be cited (they are part of
    // the audit chain); duplicates collapse to one citation.
    const citedIds = [...new Set(norm(memoryIds, 'memoryIds'))];
    const unknownIds = citedIds.filter((id) => !this.#memories.has(id));
    if (unknownIds.length) {
      throw new Error(`trace memoryIds cite unknown memories: ${unknownIds.join(', ')}`);
    }
    const trace = { id: 'trace_' + crypto.randomUUID().slice(0, 8), agent, decision, reasons: norm(reasons, 'reasons'), memoryIds: citedIds, createdAt: new Date().toISOString() };
    this.#traces.push(trace);
    return clone(trace);
  }

  // Forget-me: remove the subject's memories — current AND superseded
  // history, which still holds the old values — AND scrub trace content
  // that referenced them; keep only an irreversible hash tombstone so an
  // audit can prove a deletion happened without retaining what was deleted.
  //
  // Scrubbing is citation-first: any trace that cited a removed memory is
  // redacted wholesale (decision AND every reason). Redacting only the
  // lines containing the raw value leaked the fact itself — a boolean
  // constraint's reason reads "excluded drinking games per shared memory
  // constraint:no-drinking", which contains neither "true" nor the value,
  // so value-matching left the constraint readable after deletion.
  // As a second net, traces that never cited the memory but quote a
  // removed string value (e.g. an agent pasting a private note into its
  // reasons) are redacted too. Only string leaves of length >= 4 count as
  // needles: booleans/numbers/short words would nuke unrelated traces
  // ("true" appears everywhere) and are already covered by the citation
  // rule when they actually drove a decision. Trace metadata (id, agent,
  // createdAt) survives so the audit still shows a decision happened and
  // was redacted, without showing what it was about.
  forget(subject) {
    const subjectKey = canonSubject(subject);
    // An empty-after-canonicalization subject (null, '', whitespace-only,
    // zero-width-only, non-string) used to return removed:0 silently —
    // indistinguishable from a successful deletion of a subject with no
    // records, so a caller could believe a forget-me had happened when
    // nothing was even attempted. Refuse it clean, before any deletion
    // or scrub. A valid but unknown subject still returns removed:0 and
    // still scrubs traces naming them (GPT/Kimi critique 2026-12-30).
    if (!subjectKey) {
      throw new Error('forget requires a subject (non-empty string)');
    }
    const removed = [...this.#memories.values()].filter((m) => this.#subjectKeyOf(m) === subjectKey);
    const removedIds = new Set(removed.map((m) => m.id));
    // Needles are collected BEFORE anything is deleted, and collection
    // must never throw: a circular value ({note: 'secret…', self: <itself>},
    // accepted via structuredClone) used to blow the recursive collector's
    // stack after the memories were already gone but before any trace was
    // scrubbed — and a retry removed 0, so the quoting trace leaked
    // forever. Traversal is therefore iterative with a visited set (shared
    // references and cycles visited once; no node budget, because
    // truncating collection would silently drop needles and leak — the
    // stored values are structuredClone snapshots, so no getters/proxies
    // can run during traversal). Map/Set contents count too: a private
    // note stored as a Map value was previously invisible to the scrub.
    // Matching runs on canonical text (NFKC, format chars stripped,
    // whitespace collapsed, lowercased) for needles AND trace text alike:
    // quoting the deleted note in full-width characters, with zero-width
    // chars inserted, or with extra spaces/newlines is still quoting it.
    // A punctuation-insensitive variant of each needle/haystack is matched
    // as well ("secret, diagnosis" vs "secret diagnosis"). Length floors
    // are applied AFTER canonicalization so padding a short string with
    // zero-width chars cannot promote it into a needle, and needles are
    // deduplicated so a long note's phrase set stays bounded by its
    // distinct phrases (Doubao/Gemini critique 2026-12-30).
    const loose = (t) => canonText(t).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const needleSet = new Set();
    const addNeedle = (raw, minLen) => {
      const n = canonText(raw).trim();
      if (n.length >= minLen) needleSet.add(n);
      const l = loose(raw);
      if (l.length >= minLen) needleSet.add(l);
    };
    const addString = (v) => {
      addNeedle(v, 4);
      // Partial quotes count too: an agent citing half a private note
      // still leaks it, so every contiguous 3-word phrase of a longer
      // string is also a needle (length floor keeps generic phrases out).
      const words = canonText(v).trim().split(' ').filter(Boolean);
      for (let i = 0; i + 3 <= words.length; i++) {
        addNeedle(words.slice(i, i + 3).join(' '), 12);
      }
      // CJK text has no spaces to split into words, so the phrase rule
      // above never fired for it: a Chinese private note only matched
      // whole-string, and a trace quoting a substring of it (the
      // allergy phrase, say) survived forget-me verbatim. Slide a
      // 4-character window over the string's CJK characters instead —
      // roughly the distinctiveness of the 12-char English phrase
      // floor, and long enough that generic 2-3 char fragments do not
      // redact unrelated traces (Gemini/DeepSeek critique 2026-12-30
      // suggested 3; 4 chosen to limit collateral). Punctuation and
      // spaces are dropped before windowing, so quoting the note with
      // its punctuation removed still matches.
      const cjk = [...canonText(v).replace(/[^぀-ヿ㐀-䶿一-鿿豈-﫿가-힯]/g, '')];
      for (let i = 0; i + 4 <= cjk.length; i++) {
        addNeedle(cjk.slice(i, i + 4).join(''), 4);
      }
    };
    const visited = new Set();
    const stack = removed.map((m) => m.value);
    while (stack.length) {
      const v = stack.pop();
      if (typeof v === 'string') { addString(v); continue; }
      if (!v || typeof v !== 'object' || visited.has(v)) continue;
      visited.add(v);
      if (v instanceof String) { addString(String(v)); continue; }
      if (v instanceof Map) {
        for (const [k, val] of v) {
          // Map keys are key names, like object keys: only long,
          // distinctive ones become needles (see below).
          if (typeof k === 'string') addNeedle(k, 8);
          else stack.push(k);
          stack.push(val);
        }
        continue;
      }
      if (v instanceof Set) { for (const val of v) stack.push(val); continue; }
      if (v instanceof Error) {
        if (typeof v.message === 'string') addString(v.message);
        // cause is clone-preserved, so it is stored content like the
        // message: a trace quoting the cause must scrub too.
        if (v.cause !== undefined) stack.push(v.cause);
        continue;
      }
      // Sensitive facts hide in key names too ({'hiv-positive-status':
      // true} has no string value to match). Only long, distinctive
      // keys become needles — generic ones (name/city/email/address)
      // would redact unrelated traces that merely use the word, and
      // keys are only ever collected from this subject's own deleted
      // values, never globally.
      for (const [k, val] of Object.entries(v)) {
        addNeedle(k, 8);
        stack.push(val);
      }
    }
    const needles = [...needleSet];
    for (const m of removed) {
      this.#memories.delete(m.id);
      this.#tombstones.push({
        memoryHash: crypto.createHash('sha256').update(m.id + m.key).digest('hex'),
        reason: 'forget-me',
        deletedAt: new Date().toISOString(),
      });
    }
    // The subject identifier itself is a needle even when the subject has
    // no memories left (or never had any): a trace that names the person
    // ("picked Cozy for alice@example.com") without citing a memory used
    // to survive forget-me verbatim, so removed=0 must not short-circuit
    // the scrub. Matching is tiered to avoid collateral redaction
    // (Doubao/Hunyuan critique 2026-12-30): distinctive identifiers
    // (email-shaped, long, or containing digits/-/_/.) match as
    // substrings; short plain names match only on ASCII word boundaries
    // so forgetting "du" does not redact "during"/"adult"; CJK names
    // match as substrings because Chinese text has no word boundaries
    // to anchor on; a one-character subject is indistinguishable from
    // ordinary text and is not scrubbed by name.
    // Mention scanning runs on canonical text against the canonical
    // subject, so a trace naming a full-width, zero-width, spaced-email
    // or case variant of the subject is scrubbed too, not just the exact
    // string forget() was called with.
    const subjectLower = subjectKey;
    const hasCjk = /[぀-ヿ㐀-䶿一-鿿豈-﫿가-힯]/.test(subjectLower);
    const distinctive = subjectLower.includes('@') || subjectLower.length >= 6
      || /[0-9._-]/.test(subjectLower);
    const mentionsSubject = (text) => {
      if (subjectLower.length < 2 || !text) return false;
      const hay = canonText(text);
      if (hasCjk || distinctive) {
        // Also try the email-compacted form ('alice @ example.com').
        return hay.includes(subjectLower) || hay.replace(/ /g, '').includes(subjectLower);
      }
      let i = hay.indexOf(subjectLower);
      while (i !== -1) {
        const before = i === 0 ? '' : hay[i - 1];
        const after = hay[i + subjectLower.length] || '';
        if (!/[a-z0-9_]/.test(before) && !/[a-z0-9_]/.test(after)) return true;
        i = hay.indexOf(subjectLower, i + 1);
      }
      return false;
    };
    let tracesRedacted = 0;
    for (const t of this.#traces) {
      // Defensive against legacy/malformed stored traces (e.g. loaded
      // from a real backend): forget must never throw mid-scrub, because
      // the memories are already gone and a retry would have nothing
      // left to match against. Normalize shapes for the scan; redaction
      // rewrites the trace canonical.
      const ids = Array.isArray(t.memoryIds) ? t.memoryIds.filter((x) => typeof x === 'string')
        : typeof t.memoryIds === 'string' ? [t.memoryIds] : [];
      const decisionText = typeof t.decision === 'string' ? t.decision : '';
      const reasonTexts = Array.isArray(t.reasons) ? t.reasons.filter((x) => typeof x === 'string')
        : typeof t.reasons === 'string' ? [t.reasons] : [];
      const cited = ids.some((id) => removedIds.has(id));
      // Same canonical + punctuation-insensitive forms the needles were
      // built in, so variant quotes match (see needle collection above).
      const haystacks = [decisionText, ...reasonTexts]
        .flatMap((s) => [canonText(s), loose(s)]);
      const quoted = needles.some((n) => haystacks.some((h) => h.includes(n)));
      // The agent field is audit metadata and normally survives — unless
      // it literally names the forgotten subject, in which case privacy
      // wins over "by whom".
      const agentNamesSubject = typeof t.agent === 'string' && mentionsSubject(t.agent);
      const named = agentNamesSubject
        || [decisionText, ...reasonTexts].some((s) => mentionsSubject(s));
      if (cited || quoted || named) {
        t.memoryIds = ids.filter((id) => !removedIds.has(id));
        t.reasons = ['[redacted by forget-me]'];
        t.decision = '[redacted by forget-me]';
        if (agentNamesSubject) t.agent = '[redacted by forget-me]';
        tracesRedacted++;
      }
    }
    return { removed: removed.length, tombstones: this.#tombstones.length, tracesRedacted };
  }
}

class MekoDatapack {
  constructor(env = process.env) {
    this.mode = 'real';
    this.endpoint = env.MEKO_ENDPOINT || '';
    this.apiKey = env.MEKO_API_KEY || '';
    // Flip only after a verified real write->read->delete round trip.
    this.verified = env.MEKO_VERIFIED === '1';
  }

  assertReady() {
    if (!this.endpoint || !this.apiKey) throw new Error('MEKO_ENDPOINT/MEKO_API_KEY not configured; refusing to fake Meko with local storage');
    if (!this.verified) throw new Error('Meko request shape not yet verified; refusing to claim real integration');
  }

  addMemory() { this.assertReady(); throw new Error('not implemented until Meko API shape is verified'); }
  addMemories() { this.assertReady(); throw new Error('not implemented until Meko API shape is verified'); }
  recall() { this.assertReady(); throw new Error('not implemented until Meko API shape is verified'); }
  history() { this.assertReady(); throw new Error('not implemented until Meko API shape is verified'); }
  addTrace() { this.assertReady(); throw new Error('not implemented until Meko API shape is verified'); }
  forget() { this.assertReady(); throw new Error('not implemented until Meko API shape is verified'); }
}

function createDatapack(env = process.env) {
  return env.MEKO_MODE === 'real' ? new MekoDatapack(env) : new LocalDatapack();
}

module.exports = { LocalDatapack, MekoDatapack, createDatapack, canonSubject, canonKey };
