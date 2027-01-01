# Party Memory Datapack — ContextCon submission

**One line:** Two independent agents share one context layer: the host agent
learns a party's constraints once, the planner agent plans from shared memory
alone — citing the exact memory ids it used — and "forget me" provably
deletes the memories and scrubs every trace that referenced them.

## The problem

Multi-agent apps re-ask users the same questions in every session, and when
a user says "forget me", copies of their data survive inside decision traces,
logs, and the other agent's context. Shared memory without provenance and
without real deletion is a liability, not a feature.

## What we built

- **Learn once, plan anywhere.** The host agent writes scoped memories
  (e.g. `constraint:no-drinking`, `constraint:shy-friendly`) for a subject.
  A second agent, in a fresh session, recalls them and plans the evening
  without re-asking (`askedAgain: false`). Unknown is not consent: a
  subject with no (or partial) constraint memory gets a fail-safe pick
  plus a confirmation ask, never a silent drinking-game default.
- **Provenance, not vibes.** Every plan carries a decision trace citing the
  exact memory ids it relied on, so a judge (or an auditor) can check why
  the planner chose what it chose.
- **Scope governance.** Private memories (`note:private`) are visible only to
  the agent that wrote them; shared memories cross agents. The planner never
  sees the host's private note.
- **Forget-me that actually forgets.** Deletion removes the memories, scrubs
  trace decision text and memory-id references — including traces that never
  cited a memory but quote a deleted value, a distinctive deleted key name,
  or the subject's own identifier — and leaves only hash
  tombstones — an audit can prove a deletion happened without retaining what
  was deleted. After forgetting, the deleted constraint is no longer
  cited or applied as memory; the now-unknown constraint fails safe and
  the planner asks again instead of assuming drinking is fine.

## Honest integration status (read this before judging)

ContextCon requires Meko as the context layer. Our current state, stated
plainly so nothing in the video or repo overclaims:

| Piece | Status |
|---|---|
| Shared-memory agent flow (learn → recall → plan → trace) | ✅ working, tested |
| Scope governance (shared vs private) | ✅ working, tested |
| Forget-me + trace scrubbing + tombstones | ✅ working, tested |
| Unknown-constraint fail-safe + snapshot isolation (deep-copy records/traces) | ✅ working, tested |
| Local datapack (`MEKO_MODE=mock`, default) | ✅ offline demo/tests — **this is not Meko** |
| Real Meko backend (`MEKO_MODE=real`) | ⏳ adapter written against the official Meko Datapack API docs; refuses to run until endpoint/key are configured and a real write→read→delete round trip is verified. No mock result is presented as Meko. |

Known Meko API facts shaping the design (from docs.mekodata.ai, verified
2026-12-29): memory add/search go through MCP (`mcp.mekodata.ai/mcp`);
promote is irreversible with no auto-promote, so we never auto-promote and
only use synthetic demo data; REST has no single-memory delete — physical
deletion is deleting the whole datapack, so forget-me is layered:
application tombstones that both agents filter on, explicit disclosure that
a shared copy may still exist, and datapack deletion as the physical
erasure proof.

Stop-loss lines we committed to: real Meko write→read→delete verified by
Jan 13 12:00 Beijing or scope freezes to the minimal real path; still
unverified by Jan 15 → submit honestly as adapter + contract tests, never a
fabricated Meko demo; if blocked that long, also ask the organizers in
writing whether an adapter-only entry is eligible and include their reply
in the repo — a disclosed mock may still be judged non-compliant.

## Run it

```sh
node scripts/demo.js   # learn -> plan -> scope -> forget -> ask-again, self-asserting
node --test            # 83 tests, zero dependencies, Node >= 18
```

## Judge's 60-second check

1. `node --test` — all green, including the test that real Meko mode
   *refuses to fake* integration when unconfigured.
2. Read `src/agents.js` (211 lines) — host learns, planner plans from memory.
3. Read the forget-me test — memory gone, trace scrubbed, tombstone contains
   no deleted content, planner stops applying the constraint.

## Links
- Public repo: https://github.com/alaofei27-lang/contextcon-remember-everything
