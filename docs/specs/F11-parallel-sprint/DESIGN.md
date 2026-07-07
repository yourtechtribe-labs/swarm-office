# F11 — Orchestrated sprint · Design

> Design level: **HIGH** — the one genuinely new thing is a WORK phase that runs `do_work`
> CONCURRENTLY behind a barrier, inside a manager that has only ever run one turn at a time.
> Everything else is deltas: a standup protocol (reuses the serial loop), a `LEARNINGS.md`
> artifact (reuses the F7 snapshot), extra workers (roster data), and a concurrency cap.

## KB check

- **PAT stigmergy (F7)**: coordination + cross-iteration memory live in ARTIFACTS, not model
  context. F11 leans on this HARD — it's what makes concurrent work reconcilable and what
  makes "remember the learnings" possible without per-agent memory (B2).
- **PAT injected-engine**: `runFanOut` drives the SAME injected `workClient`; the probe stubs
  it to record concurrency + disjoint out-files with zero harness/LLM.
- **PAT loud-log safety (F4/F9)**: the fan-out logs its batch size + each completion (`⇉`);
  the cap is a hard bound, opt-in gates it.
- **F9 choreography**: one body walked to the desks and back. F11 is N bodies at once — each
  `NpcController` is independent, so N concurrent `moveToZone` + walk-back just work.

## Architecture (delta only)

```text
  runSprintIteration():                                  MEMORY (why it survives a reset):
    ── PLAN (serial) ─────────────────────────           • LLM is stateless; per-turn context =
       lead turn → PLAN.md tasks + assignments             persona + role + SNAPSHOT + transcript
                                                          • within a round: transcript replay
    ── FAN-OUT (parallel, the NEW core) ──────           • across rounds: RESET → continuity is
       assignments = parse(PLAN.md)                        the SNAPSHOT of PLAN/REVIEW/LEARNINGS
       results = await pool(assignments, PARALLEL_MAX,     (F7 stigmergy) — files, not context
                  a => runWorkTurn(a.agent, a.goal))     ┌──────────────────────────────────┐
         each: body.moveToZone(workstation)              │ pool(): a capped Promise.all —    │
               do_work → harness (its OWN outFile)       │ ≤ PARALLEL_MAX in flight, rest    │
               body.moveToZone(hub)   (finally)          │ queue; one task throw → null slot │
       BARRIER: all settled                              └──────────────────────────────────┘
       append results to transcript IN ORDER (no concurrent broadcastChat)
       serial: tick PLAN.md for the done tasks (single writer)

    ── SYNC / STANDUP (serial) ───────────────
       a short turn loop, STANDUP protocol appended: each reports result + a learning;
       the manager appends the learnings to LEARNINGS.md (durable → next snapshot)

    ── REVIEW & DIRECT (serial) ──────────────
       critic reviews (REVIEW.md); F9 director decides iterate | done
```

The pivot: **the serial turn loop is untouched for talking; only the WORK step fans out.** A
"turn" that used to BE a single do_work becomes, in a fan-out iteration, a BATCH of do_works
run by `pool()` behind a barrier. Because the results only hit the transcript after the
barrier, everything a human reads is still ordered and one-at-a-time.

## The concurrency primitive

```text
pool(items, max, fn):                     // a capped Promise.all — the whole concurrency story
  a sliding window of ≤ max in-flight fn(item); as one settles, start the next; collect all.
  a rejecting fn → that slot resolves to null (degrade, R6); the batch never rejects.
```
Deliberately tiny + local (mirrors the harness's own `min(16, cores-2)` idea). No new dep.

## File map

```
MODIFY  server/src/rooms/ConversationManager.ts  (runFanOut/pool; a sprint-iteration path that
                                                  sequences PLAN→FANOUT→SYNC→REVIEW when
                                                  OFFICE_PARALLEL is on; STANDUP protocol string;
                                                  append-to-LEARNINGS on sync; barrier ordering)
MODIFY  server/src/rooms/OfficeRoom.ts            (env OFFICE_PARALLEL / PARALLEL_MAX; wire them;
                                                  a serial-append writer for LEARNINGS.md via the
                                                  harness/workspace client — or a do_work step)
MODIFY  server/src/agents/roster.ts               (+2 worker entries — distinct identity, same
                                                  base persona; the lead stays first)
MODIFY  server/src/rooms/tools.ts                 (assignment parsing helper if the plan encodes
                                                  "task → file"; or keep goals free-form + a
                                                  disjoint-file convention taught in the protocol)
CREATE  server/src/agents/F11.probe.ts            (concurrency ≥2 in flight; barrier ordering;
                                                  disjoint out-files; per-task degrade; LEARNINGS
                                                  append visible next snapshot; N-body walk;
                                                  opt-out = F10-serial)
```
(No client changes required for v1 — the parallelism is server-side; the world already renders
N bodies moving. A "sprint board" PC app is future.)

## Key decisions

1. **Fan-out only the WORK, keep talk serial.** The value (wall-clock) is in concurrent
   do_work; concurrent CHAT would break the shared-transcript invariant and be unreadable.
   So plan/sync/review stay serial; only the build fans out. Smallest change, biggest win.
2. **Barrier before the transcript.** Concurrent results are collected, THEN appended in
   assignment order. The human reads a coherent standup, not interleaved noise; determinism
   makes the probe possible.
3. **Disjoint files is a CONTRACT, enforced structurally.** Parallel writers are safe iff they
   touch different files; `PLAN.md`/`LEARNINGS.md` (the shared board) are written ONLY in the
   serial phases (single writer). The lead assigns one out-file per task; the protocol teaches
   it. This is the one real race and we design it out, not lock it.
4. **Memory = artifacts, stated openly.** The LLM resets every round; the sprint "remembers"
   via PLAN/REVIEW/LEARNINGS in the snapshot (F7). The sync phase's whole job is to turn
   ephemeral standup talk into a durable `LEARNINGS.md` line. True per-agent memory is B2, OUT.
5. **A tiny `pool()`, not a library.** min(4,#workers) concurrency, sliding window, degrade-to-
   null. Same stance as the harness cap; no dependency, fully probeable.
6. **Opt-in.** `OFFICE_PARALLEL` off ⇒ the manager runs the F10 serial loop unchanged — the
   default experience can't regress, and the probe asserts byte-identical behavior.

## Risks

| Risk | Mitigation |
|------|-----------|
| Concurrent writers clobber a shared file | disjoint-file contract; PLAN/LEARNINGS written only in serial phases (single writer) |
| N× load melts the small vLLM | `PARALLEL_MAX` cap (default min(4,#workers)); opt-in |
| A task hangs and stalls the barrier | each do_work already carries an AbortController + the harness no-progress backstop; a failed/aborted task → null slot, batch proceeds |
| Interleaved unreadable transcript | barrier: no concurrent broadcastChat; ordered append after Promise settle |
| Bodies stranded after a crashed task | per-work-turn `finally` walks the body back (unchanged from F9) — holds per concurrent task |
| Learnings lost between iterations | sync appends to LEARNINGS.md; snapshot re-injects it — the memory is the file, not the context |
| Lead assigns overlapping files | protocol instructs one out-file per task; if two collide, they run but last-writer-wins on that file — the critic catches it in REVIEW (degrade, not crash) |
