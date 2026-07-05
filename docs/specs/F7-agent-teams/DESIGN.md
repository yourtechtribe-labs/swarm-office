# F7 — Agent teams · Design

> Design level: **LOW-MEDIUM** — 3 server files touched + 1 probe. No client change, no harness
> change, no new dependency. The whole feature is: roles as data + one read-side callback +
> role-aware prompts.

## KB check

- **PAT roster-as-data** (F4a): role goes on `AgentConfig`; control flow stays role-agnostic
  except for prompt composition. No subclasses, no manager branching per role.
- **PAT graceful degradation** (F2/F4b/F5): every new external read (the snapshot) degrades to
  a marker string, never throws into the round loop.
- **F6 `workspaceClient`** already speaks the harness read API — the office reuses it for the
  snapshot; the manager only sees an injected async callback (probe-stubbable, like `workClient`).

## Architecture (delta only)

```text
                       ┌────────────────────────────────────────────┐
                       │ ConversationManager.runRound()             │
   before EACH turn →  │   snapshot = await readWorkspace?(zone)    │──┐ office wires it to
                       │   context  = renderSnapshot(snapshot)      │  │ workspaceClient
                       │   engine(agent, transcript, mode, context) │◄─┘ (F6 list + read PLAN.md)
                       └────────────────────────────────────────────┘
   liveEngine: system = persona + ROLE_PROTOCOL[agent.role] + TURN_PROTOCOL + context
                                          │
        lead: "no PLAN.md → do_work(crear PLAN.md con - [ ] tareas); delega"
        worker: "elige UNA tarea - [ ] del plan, hazla con do_work y márcala - [x]"
        critic: "revisa artefactos; problemas → do_work(REVIEW.md); limpio → yield_turn"
```

The write-side of stigmergy is UNCHANGED: agents write through `do_work` (F5) and clients see
changes through `ws-changed` (F6). F7 only adds the READ-side (agents see the board) and the
ROLES (who does what with it).

## File map

```
MODIFY  server/src/agents/roster.ts            (AgentRole; role field; +Epicteto(critic); Marcus→worker, Seneca→lead)
MODIFY  server/src/rooms/ConversationManager.ts (readWorkspace opt; snapshot fetch+render per turn;
                                                 ROLE_PROTOCOL map; TurnEngine 4th arg `context`)
MODIFY  server/src/rooms/OfficeRoom.ts          (wire readWorkspace → workspaceClient list/read PLAN.md)
CREATE  server/src/agents/F7.probe.ts           (roles+snapshot, deterministic: injected engine + stub reader)
MODIFY  server/src/agents/F4a.probe.ts etc.     (ONLY if the TurnEngine arity change requires it — engines
                                                 there are injected closures; adding an ignored 4th param is inert)
```

## Key decisions

1. **Snapshot per turn, not per round** — the board changes DURING the round (that's the point);
   a stale board would make workers re-pick done tasks. Cost is bounded: one harness `GET /files`
   + one `GET /file` per turn, both local HTTP; `PLAN_SNAPSHOT_MAX = 4_000` chars, file list
   capped at 50 entries in the rendered block.
2. **Convention over schema** — the server does NOT parse `PLAN.md`. Enforcement is the role
   protocol (prompt) + the critic (an agent, not code). This is the experiment: does artifact
   convention self-organize? Server-side parsing/metrics is F-obs material.
3. **`TurnEngine` gains `context` as a 4th positional arg** (not a transcript entry) — the
   snapshot is EPHEMERAL state-of-the-world, not conversation history: it must not accumulate
   in the transcript (token bloat, and stale copies would contradict fresh ones).
4. **Roles staff a MINIMAL team (3)** — one per role. "N workers" is a data change later
   (roster append), which is exactly what roster-as-data buys; v1 proves the dynamic.
5. **Scripted fallback gets role flavor but same convergence** — off-VPN rounds still speak
   `SCRIPTED_LINES` then PASS (probe-deterministic, F2-ported behavior preserved).

## Risks

| Risk | Mitigation |
|------|-----------|
| Model ignores the plan convention | Acceptable v1 outcome (it's the experiment); no-progress backstop still bounds cost; iterate prompts |
| Snapshot doubles per-turn latency | Both reads are localhost HTTP against stdlib server; measured budget ≪ gateway call. Fetch ONCE per turn, reuse for the turn |
| Prompt bloat from big plans | `PLAN_SNAPSHOT_MAX` clip + explicit truncation marker |
| Injection via workspace files | Files are agent-written (model output) → same untrusted-content guard as transcript lines, stated in BASE_PERSONA |
| TurnEngine arity breaks existing probes | Param is optional/ignored by injected engines; typecheck + re-run F4/F5/F6 probes (AC-7) |
