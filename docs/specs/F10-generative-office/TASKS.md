# F10 — Generative office · Tasks

> Order matters: each task leaves the repo green (server + client typecheck + all probes).
> T1–T3 are pure server plumbing (no behavior change until T4 wires the tool); the office stays
> byte-for-byte F9 until `OFFICE_PROJECTS` is set.

- [ ] **T1 — dynamic-zone registry**: `projects.ts` with `ProjectRegistry` = `BASE_ZONES` const
      (from `zones.ts`) + a live project list; `zoneAt(x,y)` and a `zoneIds()` read the combined
      set. `zones.ts`: extract `BASE_ZONES`, reserve the PROJECT SLOT REGION geometry (row of up
      to `MAX_PROJECTS` rects + PCs). No behavior change yet (registry starts empty).
- [ ] **T2 — live allow-list**: `makeSiteHandler` takes an injected `zoneIds(): Set<string>`
      instead of importing the static `ZONES`. OfficeRoom passes `registry.zoneIds`. F8 site
      probe stays green (base zones still served).
- [ ] **T3 — split the F9 pointer**: ConversationManager `workZone` → `activeProjectZone`
      (default `OFFICE_WORK_ZONE`); OfficeRoom resolves `ws-list`/`ws-read` against
      `viewZone(client)` (presence zone if it has a workspace, else active project); client
      `pc-open` carries the PC's OWN zone. With no project open this equals F9 — F9 probe green.
- [ ] **T4 — `open_project` tool**: `tools.ts` def + didactic card (teach the room-on-demand,
      lead-only, name+brief); `executeToolCall` branch → injected `registry.openProject`
      (lead-guard, `safeSlug`, `allocateSlot` or note, create zone, mkdir workspace, set active,
      `PLAN.md` stub, `🏗️ PROJ` log). Gate behind `OFFICE_PROJECTS` (or autonomy-on).
- [ ] **T5 — live zones on the client**: OfficeRoom broadcasts `zone-added`/`zone-removed`;
      `'zones'` join snapshot includes open projects; OfficeScene renders a zone + its PCs on
      add, destroys them on remove; EventBus events; `net/room.ts` mutable zone list.
- [ ] **T6 — `/archive` command**: Chat parses `/archive <name>`; EventBus union; OfficeRoom
      `agent-cmd {kind:'archive'}` → `registry.archiveProject` (remove zone, free slot, keep
      files, reset active→desks if it was active); Pc.tsx title from the pc-open zone name.
- [ ] **T7 — F10.probe**: scripted, zero LLM — allocate + `zone-added`; do_work after open
      targets the project workspace + choreography walks there; second project = second live
      site; cap hit → note, no zone; lead-only guard; slug rejects traversal/base-collision;
      `/archive` removes + frees + keeps files + resets active; `OFFICE_PROJECTS` off ⇒ F9-identical.
- [ ] **T8 — regression + docs**: tsc server+client; probes F4a–F9 green; update SPEC roadmap +
      CLAUDE.md (F10 line + "next: F11 execution sandbox"); add `OFFICE_PROJECTS`/`MAX_PROJECTS`
      to `.env.example`.
- [ ] **T9 — live E2E (VPN)**: `OFFICE_PROJECTS=1` → seed a project → a lead opens its room →
      the room appears in the world with its PC → walk in, its PC shows *that* build while the
      desks PC shows the home repo → open a 2nd project (2 live sites) → hit the cap → `/archive`
      one → slot frees, room disappears, files still at `/ws/<slug>/`. PR stacked on F9.
