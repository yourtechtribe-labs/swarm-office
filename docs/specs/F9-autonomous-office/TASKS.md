# F9 — Autonomous office · Tasks

> Order matters: each task leaves the repo green (typecheck + all probes).

- [ ] **T1 — zone data**: `Zone.pcs: {x,y}[]` (desks×4 row, meeting×1, lobby/kitchen []);
      client `ZoneView.pcs`; `renderZones` draws PCs from data (replaces the derived corner).
- [ ] **T2 — one office repo**: `workZone` opt in ConversationManager (default 'desks'):
      `runWorkTurn` workspace, F7 snapshot, `ws-changed` all use it; OfficeRoom resolves
      `ws-list`/`ws-read` against `OFFICE_WORK_ZONE`; new `office-config`{workZone} push on
      join; client stores it and `pc-open` carries it (PC = window onto the office repo).
- [ ] **T3 — work choreography**: work turn start → `body.moveToZone(workZone)`; end (always,
      also on degrade/abort) → `body.moveToZone(round zone)`.
- [ ] **T4 — Autopilot actor**: `autopilot.ts` per DESIGN (states, cooldown timer, cap,
      injected `decideNext`, loud logs); OfficeRoom wiring (env `OFFICE_AUTONOMY`,
      `AUTOPILOT_COOLDOWN_MS`, `AUTOPILOT_MAX_ROUNDS`; director gateway call with snapshot;
      `conversation.settled()` chaining → `roundSettled()`).
- [ ] **T5 — /auto command**: Chat parses `/auto on|off`; EventBus union; OfficeRoom
      `agent-cmd` handles `{kind:'auto'}`; `/stop` also `setEnabled(false)` (full brake).
- [ ] **T6 — stale-E fix**: `keyE.reset()` when chat blurs (OfficeScene onChatFocus(false)).
- [ ] **T7 — F9.probe**: scripted director + scripted rounds: auto-seed after cooldown; cap
      hit → off + loud log; /stop brakes both; human seed coexists (no double-seed);
      choreography (stub body zones during/after a work turn); ws proxy zone = workZone.
- [ ] **T8 — regression + docs**: tsc server+client; probes F4a–F8; SPEC.md roadmap +
      CLAUDE.md.
- [ ] **T9 — live E2E (VPN)**: `/auto on` → seed inicial humana → entrega → esperar cooldown →
      la oficina se auto-siembra (revisión/iteración) visible como "La Oficina"; PCs solo en
      desks/meeting; el worker camina a desks durante el do_work. PR apilado.
