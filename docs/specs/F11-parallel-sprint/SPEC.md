# F11 — The orchestrated sprint: the team works in parallel

> Spec depth: **High (a new round SHAPE + concurrency).** Until F10 a round is a strictly
> SERIAL turn loop (one gateway call in flight, one speaker at a time). F11 keeps that for
> talking, but adds a **fan-out WORK phase**: the orchestrator splits the goal into
> independent tasks, N agents do them **concurrently**, then everyone **reconvenes** to
> share progress + learnings, the orchestrator reviews, and it **iterates**. It reuses F5
> (do_work→harness), F7 (roles + stigmergy board), F9 (director) and F10 (project rooms);
> the new surface is a phase orchestrator + a concurrency cap + a couple of extra workers.

## Step 0 — KB / prior art

- **F7** gave the team roles + coordination-through-artifacts (the PLAN.md/REVIEW.md board,
  re-read each turn via the snapshot). F11 keeps the board as the SOURCE OF TRUTH and adds
  parallelism ON TOP — the board is exactly what makes concurrent work safe to reconcile.
- **F5/F9** already run ONE do_work at a time (awaited) and walk the body to the desks. F11
  runs N do_works at once (Promise.all, capped) — the harness is already a ThreadingHTTPServer
  (concurrent `/work` POSTs) and the gateway serves concurrent completions, so the bottleneck
  is purely the manager's serial loop; F11 lifts it for the work phase only.
- **The office is spatial**: "go to work / come back to talk" is already modeled (F9
  choreography + zones). F11 makes it literal for a whole team — several bodies at their
  workstations at once, then all back at the hub for the standup.

## The memory & context model (why the design is what it is — READ FIRST)

The LLM is **stateless**. Each turn we build a fresh `messages` array: `system` (persona +
role + turn protocol + **workspace snapshot**) + the **current round's transcript**. So:

- **Within a round/phase** the transcript is replayed every turn → agents "remember" what was
  said this round.
- **Across iterations** the transcript RESETS. Continuity does NOT live in the model's context
  — it lives in **ARTIFACTS** on the shared drive (`PLAN.md`, `REVIEW.md`, and F11's new
  `LEARNINGS.md`), which the F7 snapshot re-injects each turn. **Stigmergy is the memory.**
- There is **no per-agent long-term episodic memory** (an agent recalling prior sessions).
  That is roadmap **B2 (memory stream + reflection, Generative-Agents style)** — explicitly
  OUT of F11, named as the follow-up.

**Design consequence:** the "reconvene to share learnings" phase persists across iterations
ONLY if those learnings are WRITTEN to an artifact. So F11's sync phase does two things: it
puts progress into the (ephemeral) transcript for immediate brainstorming AND appends durable
notes to `LEARNINGS.md` so the NEXT iteration's snapshot carries them. Memory = files, by
design; no new infra.

## User story

> As the human, I want to watch a real team sprint: the orchestrator splits the work and
> hands out tasks, everyone goes to their desk and builds AT THE SAME TIME, then they gather
> at the hub to report what they did and what they learned, brainstorm the next step, and go
> again — with the orchestrator reviewing the artifacts and steering each round.

## The loop (the whole feature in one picture)

```text
  ┌─ PLAN (serial, lead) ──────── split the goal into INDEPENDENT tasks in PLAN.md,
  │                               assign each to an agent (disjoint files per task)
  │
  ├─ FAN-OUT WORK (PARALLEL) ──── the N assigned agents do_work CONCURRENTLY (capped);
  │                               bodies walk to their workstations; each writes its OWN
  │                               files; results collected at a BARRIER (all done)
  │
  ├─ SYNC / STANDUP (serial) ──── everyone walks back to the hub; each reports its result +
  │                               learnings into the transcript (brainstorm), and the notes
  │                               are appended to LEARNINGS.md (durable across iterations)
  │
  ├─ REVIEW & DIRECT (serial) ─── critic reviews the artifacts (REVIEW.md); the director/
  │                               lead decides: iterate (more/needs-fix) or DONE
  │
  └─ iterate ↑  (until done or the round cap)
```

## Scope

**In (v1):**
1. **Parallel work phase**: given a set of `{agent, task}` assignments, run the `do_work`
   turns CONCURRENTLY via `Promise.all`, bounded by a **concurrency cap** (`PARALLEL_MAX`,
   default `min(4, #workers)`). Each agent's body walks to a workstation for the duration.
2. **Barrier + coherent transcript**: concurrent work produces results out of order; they are
   appended to the shared transcript **after the barrier** (all N complete), in assignment
   order — the serial "one speaker at a time" invariant is preserved for what humans read.
3. **Disjoint-file contract**: parallel tasks must target DISJOINT files. `PLAN.md` (task
   ticking) is updated in a **single serial step** after the barrier (the lead, or the manager
   on the agents' behalf) — never by concurrent writers (avoids the one real race).
4. **Sync/standup phase**: a short serial round where each participant reports + the team
   brainstorms; durable learnings are appended to `LEARNINGS.md` (a new board artifact the
   snapshot reads, so the next iteration remembers).
5. **Iteration under the director**: after review, the F9-style director decides continue vs
   done; the sprint loops, bounded by the existing round cap.
6. **More workers (roster-as-data)**: add worker entries so there's something to parallelize
   (v1: 2–3 workers + the lead + critic). One data edit, no new class.
7. **Opt-in**: gated (`OFFICE_PARALLEL=1`); off ⇒ rounds are exactly F10 (serial), so the
   feature can't regress the default experience.

**Out (v1):** true per-agent long-term memory / reflection (B2) · real EXECUTION isolation
per concurrent worker (still files-only; the sandbox is a separate F) · cross-task dependency
graphs (v1 assumes the lead splits into INDEPENDENT tasks; dependent tasks stay serial) ·
dynamic re-planning mid-fan-out (the plan is fixed for a fan-out batch; changes happen at the
next PLAN phase) · human joining the parallel work.

## Concurrency — the rails (all v1)

- [ ] **Cap**: at most `PARALLEL_MAX` concurrent `do_work` calls (default `min(4, #workers)`).
      Excess assignments queue (same pattern as a worker pool). Bounds gateway + harness load.
- [ ] **Disjoint files**: the lead assigns one output file (or subfolder) per task; the
      manager passes each `do_work` a goal scoped to its file. `PLAN.md`/`LEARNINGS.md` are
      written ONLY in the serial phases (plan/sync), never concurrently.
- [ ] **Barrier before transcript**: no concurrent `broadcastChat`; results are ordered and
      emitted after `Promise.all` resolves (deterministic transcript, readable standup).
- [ ] **Body choreography holds**: each concurrent worker walks to a workstation and ALWAYS
      walks back (the `finally` per work turn, unchanged) — N bodies out, N bodies back.
- [ ] **Degrade per task**: one task's harness failure resolves that slot to a note (R6) and
      does NOT abort the batch — the other tasks still land.
- [ ] **Opt-in + loud logs**: `OFFICE_PARALLEL=1`; each fan-out logs `⇉ FAN-OUT: N tareas` and
      each completion is logged, so the operator sees the parallelism happen.

## Interface contracts

### A) ConversationManager — a sprint phase orchestrator (delta)

```ts
// A fan-out batch: independent assignments run concurrently, results collected at a barrier.
type Assignment = { agentKey: string; goal: string; outFile: string };
runFanOut(assignments: Assignment[]): Promise<WorkResult[]>   // capped Promise.all over do_work
// The sync phase reuses the serial turn loop with a STANDUP protocol appended to the prompt.
```

### B) Roster (roster-as-data)

```
+ two worker entries (distinct identities, same base persona) so N>1 tasks can run at once.
```

### C) New board artifact

```
LEARNINGS.md — appended in the sync phase; read by the F7 snapshot each turn (cross-iteration
               memory rides here, since the LLM context resets every round).
```

### D) Config

```
OFFICE_PARALLEL=1        # opt-in the fan-out phase (off ⇒ serial rounds, F10-identical)
PARALLEL_MAX=<n>         # concurrency cap (default min(4, #workers))
```

## Acceptance criteria

1. With `OFFICE_PARALLEL` on and a plan of K independent tasks, up to `PARALLEL_MAX` `do_work`
   calls run CONCURRENTLY (overlapping in wall-clock), each writing its own file. *(probe:
   a workClient stub records concurrent in-flight count ≥ 2)*
2. Results are appended to the transcript AFTER the barrier, in assignment order — no
   interleaved concurrent chat lines. *(probe)*
3. `PLAN.md`/`LEARNINGS.md` are written only in serial phases; no concurrent writer touches
   them. *(probe: the fan-out stub asserts its goals target disjoint out-files)*
4. A single task's harness failure degrades that slot to a note; the batch still returns the
   other results. *(probe)*
5. The sync phase appends to `LEARNINGS.md`; the NEXT iteration's snapshot includes it (the
   cross-iteration memory path). *(probe with a readWorkspace stub)*
6. N bodies walk to workstations during fan-out and all walk back for the standup. *(probe,
   body stubs)*
7. Opt-out: with `OFFICE_PARALLEL` unset, a round is byte-for-byte F10 (serial). *(probe)*
8. F4a–F10 probes + server & client typecheck stay green. *(regression)*
9. *(live, VPN)* A seed → the lead splits faculties into tasks → workers build several pages
   concurrently → standup writes LEARNINGS.md → the pages are linked from the main index and
   browsable in the project room.

## Security / cost

- **Concurrency = N× model + harness load**: the cap (`PARALLEL_MAX`) is the bound; without
  it a big plan would hammer a small vLLM. Opt-in bounds when any of it runs.
- **No new isolation claim**: concurrent work is still files-only (each writes its own file
  in the shared workspace, harness `Workspace` containment unchanged). Real per-worker
  execution isolation is a later F (sandbox). Concurrent writers are safe ONLY under the
  disjoint-file contract — stated as a rail, enforced by how the lead assigns + the serial
  PLAN/LEARNINGS writes.
- **Untrusted content unchanged**: task goals + the new `LEARNINGS.md` are model-written →
  same injection-guard stance as F7 (restated in the standup/plan protocols).

## Known limitation → F12

The injected snapshot is CHAR-truncated (PLAN.md/LEARNINGS.md ~4000 chars each) and the
transcript grows unbounded within a round — neither is derived from the model's context window.
Fine for the demos (tiny files) but a ceiling for big projects, and no guard against overflowing
the window on a long autonomous session. The fix is **F12 — reflection-based context memory**
(token budget + summarize the transcript/learnings instead of char-truncating; disk stays the
full source of truth). Deferred (roadmap B2.0). F11 ships with the char caps.

## Out of scope → future

B2 — per-agent memory stream + reflection (true "the agents remember across sessions") · a
task DEPENDENCY graph (parallelize only the independent frontier, serialize the rest) ·
per-worker execution sandbox · a live "sprint board" app on the office PC (burndown of the
parallel batch) · humans taking a task in the fan-out.
