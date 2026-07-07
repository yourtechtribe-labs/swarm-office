# F10 — The generative office: agents open project rooms on demand

> Spec depth: **Medium-High (world becomes runtime state + one new agent tool)** — F10 changes
> what the WORLD is. Until now the office is a fixed set of areas baked into `zones.ts`; F10
> makes the office able to **grow a project room on demand** — the agents call a tool, a new
> zone appears in the world with its own workspace and its own PCs, and the build for that
> project lives *there*. It reuses F5–F9 rails (roster-as-data, injected engines, do_work
> choreography, autonomy rails); the new surface is one tool + a dynamic-zone registry.

## Step 0 — KB / prior art

- **F9 collapsed the office to ONE repo** (`OFFICE_WORK_ZONE='desks'`): every PC and the
  explorer open that same workspace, and do_work always writes there. F9's own DESIGN said
  *"per-zone workspaces remain in the path plumbing for a future multi-team F"* — **this is
  that F.** F10 un-collapses the pointer (a PC shows the project of the room it's in) without
  throwing away the shared-drive default (the permanent `desks` repo stays the office's home).
- **F9 autonomy rails** (opt-in · cap · loud logs · human brake) are the template: creating a
  space is the second thing (after auto-seeding) that grows the office's footprint without a
  human doing it per-instance, so it ships behind the SAME kind of rails.
- **PAT data-not-code** (roster, PC placement): a zone was already DATA. F10 promotes it from
  *compile-time constant* to *runtime state* — the smallest change that makes "on demand" real.
- **PAT injected-engine**: the slot allocator and the "who works where" resolution are injected
  the same way `decideNext`/`workClient` are, so the F10 probe drives them with zero LLM.

## User story

> As the human, I want the office to behave like a company that spins up teams: when the agents
> take on a new project they **open a room for it** — a space that appears in the world with its
> own desks and its own drive — and I can walk into that room, sit at its PC, and watch *that*
> project being built, separate from everything else. When a project is done I can archive its
> room to make space for the next one.

## The concept, in three isolation layers (v1 does layer 1 only — on purpose)

| Layer | What "independent sandbox" means | v1 (F10) | Where it lands |
|-------|----------------------------------|----------|----------------|
| **1. Workspace** | Each project can only read/write its own files | **✅ in scope** — already free (`zoneWorkspace(zone)` + harness `Workspace` containment) | this spec |
| **2. Execution** | Untrusted agent-run code can't touch the host/network/other projects | ❌ out — needs bubblewrap/containers on a Linux worker | future **F11** |
| **3. Environment** | Per-project toolchain, deps, running services (devcontainer-like) | ❌ out — the harness is a bounded ReAct loop, not a live env | future |

F10 delivers **~90 % of the *experience*** (agents open real, separate, browsable project spaces
on demand) on the isolation you **already have** (filesystem). We do not pretend the execution is
sandboxed on Windows `local` backend — that honesty is a design decision, not a gap (see Security).

## Scope

**In (v1):**
1. **Dynamic zones**: a zone can be created at runtime, not only read from the static array.
   The office keeps a live registry = **base zones** (lobby/meeting/kitchen/desks, permanent) +
   **project zones** (created by `open_project`, ephemeral). Membership (`zoneAt`), the site
   allow-list, and the client render all read the LIVE set, not a compile-time constant.
2. **`open_project` tool** (emergent agency, like `do_work`): an agent states a project `name`
   + one-line `brief`; the office slugs the name to a safe zone id, allocates a free **project
   slot** (a reserved region of the world), creates the zone + its **own workspace dir**, and
   makes it the team's **active project** (subsequent do_work + artifacts land there). Teaches
   the agents the tool exists via its tool card.
3. **Per-project work + view (un-collapse F9)**: do_work / the F7 snapshot / `ws-changed`
   target the **active project zone** (default = `desks`, so F9 behavior is preserved when no
   project is open). A **PC opens the workspace of the zone it sits in** — walk into a project
   room, its PC shows *that* project; the desks PCs still show the home repo.
4. **Slot allocator + cap**: a fixed region hosts up to `MAX_PROJECTS` (default 3) rooms in a
   row, each with 1–2 PCs. No free slot ⇒ `open_project` returns a note ("archive one first"),
   exactly how `do_work` degrades — never a crash.
5. **Human `/archive <name>`**: frees the slot, removes the zone from the world (clients drop
   it live), **keeps the workspace on disk** (still reachable at `/ws/<zone>/`, just not
   in-world). Teardown is HUMAN-ONLY in v1 (agents CREATE, capped; only a human DESTROYS).
6. **Opt-in + loud logs**: the whole feature is gated (`OFFICE_PROJECTS=1`, or on when
   autonomy is). Every open/archive logs loudly (`🏗️ PROJ`) and is chat-visible.

**Out (v1):** real execution sandbox (layer 2, → F11) · per-project toolchains / running
services (layer 3) · **spawning a fresh agent team per project** (v1 reuses the one roster; the
active project just redirects where they work) · **agents physically relocating into the project
room to talk** (needs the zone-follow chat UX F9 also deferred) · **auto-archival by the
director** (director may *suggest* "done" in logs; a human runs `/archive`) · world growth /
camera follow (the slot region lives inside the existing 1600×1200 world).

## Lifecycle — states & rails

| Project state | Meaning | Transitions |
|---------------|---------|-------------|
| `(none)` | No slot used | `open_project` + free slot → `open` |
| `open` | Zone exists, workspace live, may be the active project | `/archive` → `archived`; another `open_project` → a *second* `open` (both live) |
| `active` | The `open` project do_work currently targets | opening a new project makes IT active; `/archive` of the active one → active falls back to `desks` |
| `archived` | Zone gone from the world, files kept on disk | slot is free again for the next `open_project` |

### Rails (all v1, not optional — same discipline as F9 autonomy)

- [ ] **Opt-in**: boot default OFF; `OFFICE_PROJECTS=1` (or autonomy-on) enables the tool.
- [ ] **Cap**: at most `MAX_PROJECTS` (default 3) live project zones — a bounded, visible world.
- [ ] **Lead-only creation**: only a `lead`-role agent may `open_project` (a project is a
      delegation act; workers execute inside one). A non-lead call returns a note, no effect.
- [ ] **Human-only teardown**: agents never archive; only `/archive <name>` (a human) removes a
      room. Asymmetry on purpose — creation is capped, destruction is deliberate.
- [ ] **Slug sanitation**: the agent-supplied name is UNTRUSTED → slugged to `[a-z0-9-]{1,24}`,
      rejected if it collides with a base zone id or an existing project. The slug is what
      touches the filesystem (`zoneWorkspace`) and the URL (`/ws/<slug>/`).
- [ ] **No free slot ⇒ graceful note** (degrade like do_work), never an exception.
- [ ] Every open/archive is logged loudly (`🏗️ PROJ`) and chat-visible ("La Oficina abrió la
      sala «…»").

## Interface contracts

### A) Dynamic zones (server → client)

```
'zones'        [Zone, …]            # join snapshot — now BASE + currently-open PROJECT zones
'zone-added'   Zone                 # a project room appeared (open_project)
'zone-removed' { id: string }       # a project room was archived (/archive)
```
`Zone` is unchanged (`{ id, name, x, y, w, h, color, pcs }`). The client renders/removes zones
live, not only at join.

### B) `open_project` tool (agent → office, new in `tools.ts`)

```ts
{ name: 'open_project',
  description: '<card: opens a NEW room in the office for a project — its own drive + PCs; the
                team works there next. Lead only. Say a short name + one-line brief.>',
  parameters: { name: string, brief: string } }         // both required
```
Execution (server): lead-guard → slug(name) → allocate slot → create zone (state + `zone-added`)
→ `mkdir` workspace → set active project → seed a `PLAN.md` stub with the brief → loud log.
Returns a note string (ok / rejected-reason) exactly like `do_work`/`move`.

### C) Per-project view (un-collapse F9)

```
'pc-open' { zone }            # zone = the PC's OWN zone (not a global workZone)
ws-list  {}                   # → resolves against the requester's CURRENT zone (server-decided)
ws-read  { path }             #   (validated: zone must be in the live allow-list)
```
Rule: a PC/explorer shows **the workspace of the zone the requester is standing in**; if that
zone has no workspace (lobby/kitchen), it shows the **active project** (default `desks`). Zone is
always server-decided from presence, never client-supplied (anti-spoof, unchanged stance).

### D) ConversationManager opts (delta)

```ts
activeProjectZone: string            // default OFFICE_WORK_ZONE ('desks'); open_project reassigns
openProject?(name, brief, byRole): { zone: string } | { error: string }   // injected allocator
```
do_work workspace, the F7 snapshot, `ws-changed`, and the work choreography (`moveToZone`) all
switch from the fixed `workZone` to `activeProjectZone`.

### E) Slash command (client ⇄ server, extends `agent-cmd`)

```
/archive <name>   →  agent-cmd { kind: 'archive', name: string }
```

## Acceptance criteria

1. With `OFFICE_PROJECTS` on, a `lead` `open_project('landing UAB', …)` creates a zone
   `proj-landing-uab` (slugged), pushes `zone-added`, and the room renders live with its PC(s).
   *(live + probe)*
2. do_work AFTER an open writes into the new project's workspace; the F7 snapshot and
   `ws-changed` reference it; the worker's body walks to the project zone. *(probe, body stub)*
3. Walking to the NEW room's PC opens `/ws/proj-landing-uab/`; the desks PC still opens
   `/ws/desks/`. Two projects → two independent, browsable sites. *(live + probe on proxy zone)*
4. Cap: with `MAX_PROJECTS` rooms open, `open_project` returns a "no free slot" note and creates
   nothing. *(probe)*
5. Lead-only: a `worker`/`critic` `open_project` returns a rejection note, no zone created.
   *(probe)*
6. Slug safety: a name like `../../etc` or `Desks` is rejected/slugged; no zone id ever collides
   with a base zone or escapes the workspace root. *(probe)*
7. `/archive proj-landing-uab` removes the zone (clients drop it), frees the slot, and the files
   remain at `/ws/proj-landing-uab/`; if it was active, the active project falls back to `desks`.
   *(live + probe)*
8. Opt-out default: with `OFFICE_PROJECTS` unset (and autonomy off), `open_project` is not
   offered / returns disabled, and F9 behavior is byte-for-byte unchanged. *(probe)*
9. F4–F9 probes + server & client typecheck stay green. *(regression)*

## Security / cost

- **New untrusted → path surface**: the project name is model-authored and becomes a filesystem
  dir + a URL segment. The slug (`[a-z0-9-]{1,24}`, base-zone collision check) is the security
  boundary; the existing site-handler containment (`resolve` + prefix test) and the harness
  `Workspace` containment are the second and third fences — unchanged, now covering dynamic ids.
- **Execution is NOT sandboxed in v1** (layer 2). On the `local` backend the harness runs work in
  the same host as before F10 — F10 does not *increase* that exposure (same ReAct loop, just a
  different target dir), and it does not *claim* isolation it lacks. Real per-project execution
  isolation is F11 (bubblewrap/containers, ideally a Linux worker). Stated here so no one reads
  "sandbox" and assumes more than the filesystem fence.
- **Bounded footprint**: the `MAX_PROJECTS` cap + finite slot region bound zones, workspaces, and
  render cost; opt-in bounds when any of it can happen at all.

## Out of scope → future

F11 — real execution sandbox per project (layer 2) · per-project agent teams (spawn a roster
into a room; the emergent-society B4 experiment lives here) · agents inhabiting the project room
to converse (zone-follow chat UX) · director auto-archival ("this project is done → close it,
open the next") · per-project persistent environments + memory (layer 3, ties to B2) · world
growth / camera follow for > `MAX_PROJECTS` simultaneous rooms.
