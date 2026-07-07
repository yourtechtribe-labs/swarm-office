# F11 — Orchestrated sprint · Tasks

> Order matters: each task leaves the repo green (server + client typecheck + all probes).
> The office stays byte-for-byte F10 until T5 flips `OFFICE_PARALLEL` on.

- [ ] **T1 — `pool()` primitive**: a capped-concurrency helper (sliding window ≤ max in
      flight, a rejecting task → null slot, never rejects). Pure + unit-covered in the probe.
- [ ] **T2 — `runFanOut(assignments)`**: run `do_work` turns via `pool()` over the injected
      `workClient`; each body walks to a workstation + back (`finally`); collect results at a
      BARRIER and append to the transcript IN assignment order (no concurrent broadcastChat).
- [ ] **T3 — sprint iteration path**: when `OFFICE_PARALLEL` is on, sequence PLAN (serial lead)
      → parse assignments from PLAN.md → `runFanOut` → serial PLAN.md tick → SYNC (standup
      protocol, append LEARNINGS.md) → REVIEW/direct. Off ⇒ the F10 serial loop, untouched.
- [ ] **T4 — roster + protocols**: +2 worker entries (roster-as-data); a STANDUP protocol
      string (report result + one learning) and a one-out-file-per-task instruction in the
      lead/worker protocols (the disjoint-file contract, taught where the model reads it).
- [ ] **T5 — office wiring**: env `OFFICE_PARALLEL` / `PARALLEL_MAX`; a serial LEARNINGS.md
      append (via the workspace/harness client); pass the cap into the manager.
- [ ] **T6 — F11.probe**: scripted, zero LLM/harness — concurrency ≥2 in flight (stub records
      overlap); barrier ordering; disjoint out-files asserted; one task throws → degrades, batch
      still returns others; SYNC appends LEARNINGS.md → visible in the next snapshot stub;
      N bodies walk out + back; `OFFICE_PARALLEL` off ⇒ F10-serial identical.
- [ ] **T7 — regression + docs**: tsc server+client; probes F4a–F10 green; SPEC roadmap +
      CLAUDE.md (F11 line + reorder the "next" note); `OFFICE_PARALLEL`/`PARALLEL_MAX` in
      `.env.example`.
- [ ] **T8 — live E2E (VPN)**: seed → lead splits faculties into independent tasks (one file
      each) → 2–3 workers build pages CONCURRENTLY (visible: several bodies at their desks at
      once) → standup writes LEARNINGS.md → pages linked from the main index, browsable in the
      project room. PR stacked on F10.
