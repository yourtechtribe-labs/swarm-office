# F10 — Generative office · Design

> Design level: **MEDIUM-HIGH** — the one genuinely new thing is that **zones become runtime
> state**. Everything else is deltas: un-collapse F9's single-repo pointer (a PC shows its own
> zone), add one tool (`open_project`) that reuses the do_work degrade/note pattern, and add a
> tiny slot allocator. No change to the round loop, the schema wire protocol, or the harness.

## KB check

- **PAT data-not-code** (roster F4a, PC placement F9): a zone was data at compile time; F10
  makes it data at runtime. The registry is the smallest promotion that supports "on demand".
- **PAT injected-engine** (TurnEngine, workClient, decideNext): `openProject` and the slot
  allocator are injected into the ConversationManager → the F10 probe drives them with zero LLM
  and asserts allocation/cap/lead-guard deterministically.
- **PAT loud-log safety** (F4a runaway, F9 autopilot): open/archive log with a distinctive
  `🏗️ PROJ` prefix; the cap is a hard bound, not a warning.
- **F9 DESIGN promise**: *"per-zone workspaces remain in the path plumbing for a future
  multi-team F."* F10 is that F — it spends the plumbing F9 deliberately kept.

## Architecture (delta only)

```text
   open_project(name,brief)  ┌───────────────────────────────────────────────┐
   (lead, behind OFFICE_PROJECTS) │  ProjectRegistry (server, in OfficeRoom)  │
        │                    │   base zones (const) + project zones (live)    │
        ▼                    │   allocateSlot(): next free rect+PCs | null    │
   ConversationManager ──────►   openProject(name,brief,byRole):              │
     executeToolCall             │     guard role==='lead'                    │
       'open_project'            │     slug = safeSlug(name)  ← UNTRUSTED      │
                                 │     slot = allocateSlot() or → note        │
                                 │     zone = {id:`proj-${slug}`, …slot}      │
                                 │     state.add(zone) → broadcast zone-added │
                                 │     mkdir zoneWorkspace(zone.id)           │
                                 │     activeProjectZone = zone.id            │
                                 │     seed PLAN.md stub (brief)              │
                                 └────────────────────────────────────────────┘
   Where work happens (was fixed 'desks' in F9, now the ACTIVE project):
     runWorkTurn: body.moveToZone(activeProjectZone)   ← walks into the project room
                  workspace = zoneWorkspace(activeProjectZone)
                  F7 snapshot / ws-changed → activeProjectZone

   Where views resolve (was fixed workZone in F9, now the requester's own zone):
     pc-open{zone: PC.zone}          # the PC of a room shows that room
     ws-list/ws-read → viewZone(client) = presence zone, else activeProjectZone
     siteHandler allow-list = registry.zoneIds()   # live, not a static Set

   /archive <name> (human) → state.remove(zone) → broadcast zone-removed
                             free slot; keep files; if active → active = 'desks'
```

The pivot: **F9 had ONE pointer (`workZone`) that everything read; F10 splits it into two live
values** — `activeProjectZone` (where *work* goes, chosen by the agents via `open_project`) and
`viewZone(client)` (what a *PC/explorer* shows, chosen by where the human stands). Both default
to `desks`, so with no project open the office is byte-for-byte F9.

## File map

```
CREATE  server/src/rooms/projects.ts          (ProjectRegistry: base+live zones, slot allocator,
                                               safeSlug, openProject/archiveProject; pure, injected)
MODIFY  server/src/rooms/zones.ts             (BASE_ZONES const; zoneAt(x,y, zones) takes the live
                                               list; reserve the PROJECT SLOT REGION geometry here)
MODIFY  server/src/web/siteHandler.ts         (allow-list from injected zoneIds():Set, not the
                                               static import — dynamic ids must be servable/guarded)
MODIFY  server/src/rooms/OfficeRoom.ts        (own a ProjectRegistry; 'zones' push includes live
                                               projects; broadcast zone-added/zone-removed; ws-list/
                                               ws-read resolve viewZone(client); '/archive' in
                                               agent-cmd; gate OFFICE_PROJECTS; pass openProject +
                                               activeProjectZone getter to the manager)
MODIFY  server/src/rooms/ConversationManager.ts (activeProjectZone (was workZone const); do_work
                                               workspace + snapshot + ws-changed + choreography use
                                               it; executeToolCall 'open_project' → injected
                                               openProject; degrade-to-note on error/cap/role)
MODIFY  server/src/rooms/tools.ts             (open_project tool def + didactic card teaching the
                                               agents the room-on-demand exists; lead-only note path)
CREATE  server/src/agents/F10.probe.ts        (allocate/cap/lead-guard/slug/archive + per-project
                                               do_work target + view resolution, scripted, zero LLM)

MODIFY  client/src/net/room.ts                (zone list is mutable; helpers for add/remove)
MODIFY  client/src/game/scenes/OfficeScene.ts (render a zone on 'zone-added', destroy on
                                               'zone-removed'; PCs from the new zone's data;
                                               pc-open carries the PC's OWN zone, not workZone)
MODIFY  client/src/game/EventBus.ts           (events: zone-added/zone-removed; agent-command union
                                               += {kind:'archive', name})
MODIFY  client/src/Chat.tsx                   (parse '/archive <name>')
MODIFY  client/src/Pc.tsx                     (title shows the room/project name from pc-open zone)
```

## Key decisions

1. **Project = dynamic ZONE, not a Colyseus Room.** One office, one presence graph, one roster.
   A project is a new AREA you can walk into — this keeps the "walk around one company" magic and
   reuses zone-scoped chat, the site handler, and the F6/F8 explorer verbatim. A separate
   Colyseus room would give hard state isolation but lose the single-world feel and multiply
   agent lifecycle/presence problems — reserve that for multi-TENANT (separate companies), not
   multi-project within one office.
2. **Zones become runtime state, but the wire `Zone` shape is unchanged.** We add lifecycle
   MESSAGES (`zone-added`/`zone-removed`), NOT new schema fields — so the version-locked Schema
   binary protocol (see CLAUDE.md HARD RULE) is untouched; zones already travel as a plain push,
   not `@type` state. Lowest-risk way to get "live zones".
3. **Split F9's one pointer into `activeProjectZone` + `viewZone`.** Work-target is an agent
   decision (open_project); view is a human-position decision (which PC you walk to). Conflating
   them (F9) is exactly why the UAB demo showed the wrong page. Two pointers, both defaulting to
   `desks`, is the un-collapse.
4. **Slug is the security boundary; allocator gives the cap for free.** The model names the
   project; we own the id. `proj-${safeSlug}` can't collide with a base zone, can't traverse, is
   length-bounded. The finite slot region + `MAX_PROJECTS` make the resource cap a property of
   geometry, not a counter we might forget to check.
5. **Agents CREATE (capped, lead-only); humans DESTROY (`/archive`).** Creation behind rails is
   safe autonomy; teardown is irreversible-ish (removes a room others may be viewing) so it stays
   an explicit human act in v1. The director may *log* "project looks done" but does not close it.
6. **`open_project` reuses the do_work contract** — returns a note, degrades gracefully (no slot,
   wrong role, bad name) instead of throwing. Same shape the agents already understand, same
   probe-ability, no new failure mode in the round loop.
7. **Honesty about isolation** — v1 sandboxes FILES (free), not EXECUTION. The spec/card never
   say "sandboxed" about the run; F11 is named as the layer-2 owner. We refuse to imply
   containment the `local` backend doesn't provide.

## Risks

| Risk | Mitigation |
|------|-----------|
| Model-named project → path traversal / collision | `safeSlug` → `[a-z0-9-]{1,24}`, base-zone + existing-project collision check; site-handler + Workspace containment as 2nd/3rd fences |
| Unbounded room growth | `MAX_PROJECTS` cap + finite slot region + opt-in gate; open past cap → note, not zone |
| Archiving a room someone is viewing | zone-removed drops it client-side; the PC popup falls back to the active project; files stay on disk (view still resolvable by URL) |
| `activeProjectZone` stranded after archive | archive of the active project resets active → `desks` (the always-present home repo) |
| Reader "sandbox" over-claim | execution isolation explicitly OUT (layer 2 → F11); documented in SPEC Security + tool card |
| Live-zone render desync on late joiners | 'zones' join snapshot already includes currently-open projects; add/remove are deltas on top (same model as presence) |
| Worker walks to a just-archived zone mid-turn | choreography reads activeProjectZone at turn start; archive of active resets it before the next turn; body walk-back uses the round zone (finally), never a removed id |
