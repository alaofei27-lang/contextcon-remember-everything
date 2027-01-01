# ContextCon demo video script (<5 min, target 4:30)

Rules locked in: every shot shows real, running behavior. The Meko segment
is filmed **only after** a real write→read→delete round trip is verified —
if verification hasn't happened by filming day, the honest-status shot
(Shot 6b) replaces it. No mock screen is ever captioned as Meko. Upload
check: public visibility + duration <5:00 confirmed before submitting.

## Shot 1 — Hook (0:00–0:25)
Screen: two terminal windows side by side, labelled "Host agent" and
"Planner agent (fresh session)".
Narration: "Two agents, one shared context. The host learns the party's
rules once — no drinking, shy-friendly. The planner, who never met the user,
plans the night without asking a single question."

## Shot 2 — Learn (0:25–1:00)
Run host learn; show the two scoped memories written with their ids, plus
one private note.
Narration: "Constraints are written as scoped memories. The host's private
note is scoped private — watch that it never crosses over."

## Shot 3 — Plan from memory (1:00–1:50)
Fresh planner session recalls and plans. Zoom on `askedAgain: false`, the
pick (non-drinking, low spotlight), and the trace citing exact memory ids.
Narration: "No re-asking. And the decision trace cites the exact memory ids
it used — provenance you can audit, not vibes."

## Shot 4 — Scope check (1:50–2:20)
Show planner recall output: shared constraints present, `note:private`
absent; host recall shows it.
Narration: "Shared memory crosses agents. Private memory doesn't."

## Shot 5 — Forget me (2:20–3:20)
Run forget. Show: recall returns empty, trace decision redacted, memory-id
list emptied, tombstone hash only (grep the tombstone for the deleted
content — no match). Re-run planner: constraint no longer applied.
Narration: "Forget-me deletes the memory and scrubs every trace that cited
it. All that remains is a hash tombstone — proof a deletion happened,
without keeping what was deleted."

## Shot 6a — Real Meko (3:20–4:10) — only if verified
Real backend round trip on camera: health check → create datapack → MCP
write/recall → forget → delete datapack → 404. Full screen recording with
logs visible; memory ids shown before deletion so the after-state is
checkable.
Narration: "Same flow on the real Meko backend — including the honest
limits: no single-memory delete in REST, so physical erasure is datapack
deletion, and we never auto-promote synthetic demo data."

## Shot 6b — Honest status (fallback, 3:20–4:10)
Show `MEKO_MODE=real` refusing to run unconfigured ("refusing to fake"),
the integration-status table, and the stop-loss lines.
Narration: "The adapter refuses to pretend. Until a real round trip is
verified, it errors instead of faking a Meko demo."

## Shot 7 — Close (4:10–4:30)
`node --test` all green; repo URL on screen.
Narration: "Eighty-three tests, zero dependencies. Learn once, plan anywhere,
forget for real."
