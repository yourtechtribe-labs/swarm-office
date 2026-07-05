# F7 — Agent teams · Tasks

> Order matters: each task leaves the repo green (typecheck + all probes).

- [ ] **T1 — roster roles**: `AgentRole` type + `role` on `AgentConfig`; Seneca→`lead`,
      Marcus→`worker`, add Epicteto→`critic` (new color); extend BASE_PERSONA's untrusted-content
      guard to cover workspace files. Didactic comments per house rule.
- [ ] **T2 — snapshot plumbing (manager)**: `readWorkspace?` in `ManagerOpts` +
      `WorkspaceSnapshot` type; fetch once per turn (graceful degradation marker on failure);
      `renderSnapshot()` (files capped 50, plan clipped `PLAN_SNAPSHOT_MAX=4000`); `TurnEngine`
      gains `context` 4th arg; liveEngine appends context to system.
- [ ] **T3 — role protocols**: `ROLE_PROTOCOL: Record<AgentRole, string>` (lead/worker/critic
      per DESIGN); appended between persona and TURN_PROTOCOL on live turns; scripted engine
      gets role-flavored lines (same SCRIPTED_LINES convergence).
- [ ] **T4 — office wiring**: `OfficeRoom` builds `readWorkspace` from the F6 `workspaceClient`
      (`list()` + `read('PLAN.md')`, absent client ⇒ undefined so manager skips snapshots).
- [ ] **T5 — F7.probe**: deterministic — asserts: lead first in roster order; context reaches
      the engine (stub reader); degradation marker on reader failure; no snapshot block when
      `readWorkspace` absent; role protocol reaches the live system prompt (via an engine spy).
- [ ] **T6 — regression**: `tsc --noEmit` (server+client) + F4a/F4b/F5/F6 probes green.
- [ ] **T7 — live E2E (VPN)**: seed a project topic; verify AC-1 (PLAN.md appears in explorer)
      and AC-2 (a task flips to `- [x]`). Capture server-log excerpt in the PR.
- [ ] **T8 — docs**: roadmap entry in `docs/SPEC.md` + CLAUDE.md status line; PR.
