# Party Memory Datapack — ContextCon entry

Two independent agents, one shared context. The host agent learns a party's
constraints (no drinking, shy-friendly); the planner agent, in a fresh
session, plans the evening from shared memory alone — no re-asking — and
writes a decision trace citing the exact memory ids it used. "Forget me"
deletes the memories and scrubs trace content, leaving only hash tombstones
so an audit can prove a deletion happened without retaining what was deleted.

Built for ContextCon (deadline: Jan 18, 2027 01:30 Beijing time; demo video
<5 min + public GitHub repo required; every project must use Meko as its
context layer).

## Honest integration status

| Piece | Status |
|---|---|
| Shared-memory agent flow (learn → recall → plan → trace) | ✅ working, tested |
| Scope governance (shared vs private memory) | ✅ working, tested |
| Forget-me with trace scrubbing + tombstones | ✅ working, tested |
| Correction/supersession (changed mind takes effect; history chain kept for audit, erased by forget-me) | ✅ working, tested |
| Conflict arbitration (cross-agent disagreement stays fail-safe, named in trace, both sides cited) | ✅ working, tested |
| Unknown constraint fails safe (no memory ≠ consent: safe pick + confirmation ask, never a drinking default) | ✅ working, tested |
| Canonical identity matching (subject/key spelling variants — case, spaces, NFD, full-width, zero-width — resolve to one identity for recall/forget; original subject kept for display; ß/ss, İ/i and homoglyphs deliberately stay distinct) | ✅ working, tested |
| Catalogue integrity (game catalogue deep-frozen, picks are copies — external mutation cannot flip a drinking game to allowed; forget/planner refuse empty subjects instead of silently succeeding) | ✅ working, tested |
| Snapshot isolation (returned records/traces are deep copies; external mutation cannot rewrite constraints or forge traces) | ✅ working, tested |
| Agent-principal integrity (agent ids are exact-match, case-sensitive and never merged; non-canonical ids — padded, zero-width, non-string — are rejected at write time before any mutation, so a private owner can never be an unreadable variant or a poisoned record) | ✅ working, tested |
| Atomic host learning (one learn is all-or-nothing via batch write with rollback; malformed facts — string "false", falsy private note — are refused whole, so a failed learn can never leave a constraint lift behind) | ✅ working, tested |
| Local datapack (`MEKO_MODE=mock`, default) | ✅ offline demo/tests — **this is not Meko** |
| Real Meko backend (`MEKO_MODE=real`) | ⏳ PENDING verification — adapter refuses to run until endpoint/key are configured and a real write→read→delete round trip is verified. No mock result will be presented as Meko. |
| Meko REST/MCP client + verify script (`src/meko-client.js`, `scripts/meko-verify.js`) | 🛠 ready, mock-server tested — default read-only (health/list/tools-list schema discovery), never promotes, delete is a separate fail-closed guard; live run still PENDING a real key. |

## Run

```sh
node scripts/demo.js   # full story in one command (local datapack — not Meko)
node --test            # 83 tests, no dependencies
```

## Stop-loss lines

- By Jan 13 12:00 Beijing: real Meko write→read→delete verified, or freeze
  scope to the minimal real path.
- By Jan 15 12:00: still unverified → submit honestly as adapter + contract
  tests, never fabricate a Meko demo.
- By Jan 16 12:00: forget-me propagation verified on the real backend, or
  cut to single-datapack + redacted traces only.
