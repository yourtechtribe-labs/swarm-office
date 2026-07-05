# F8 — The office PC: a desktop in the world that shows the agents' work

> Spec depth: **Medium (state-first UI + one new HTTP surface)** — cross-layer but every piece
> rides an existing rail: F5 owns the files, F6 owns the read plumbing, F7 makes the agents
> produce web-shaped artifacts on request. No new dependency.

## Step 0 — KB / prior art

- **F6** already surfaces the workspace as a top-bar menu + popup. F8 gives that same data a
  PLACE in the world (spatial UI — the office metaphor, like Gather's embedded objects).
- **@colyseus/tools** exposes the Express app (`initializeExpress`) exactly for custom routes —
  serving the workspace statically is the documented extension point, not a hack. (Prod note:
  behind Traefik (SPEC §6) the `/ws/*` route can later move to the proxy; config, not code.)
- **Voice proximity (F1b)** is the interaction precedent: distance-gated behavior around a
  world position. The PC reuses the idea (distance → "press E" affordance).

## User story

> As the human in the office, I want to WALK to a computer in a zone and open it — a little
> desktop with a Browser showing the web page the agents built (`index.html`) and a Files app
> with their documents — so their work is something I *go and see*, like a teammate saying
> "mira, hemos trabajado en esto, aquí lo puedes ver".

## Scope

**In (v1):**
- Office serves each zone's workspace as a static site: `GET /ws/<zone>/<path>` (containment,
  mime map, `Content-Security-Policy: sandbox allow-scripts` — agent HTML is UNTRUSTED).
- One PC object **per zone** (data-driven from ZONES), drawn in the scene; proximity shows
  "E — usar el PC"; pressing E opens the desktop popup for THAT zone's workspace.
- Desktop popup with **apps as data**: `🌐 Navegador` (sandboxed iframe of `/ws/<zone>/`) and
  `📁 Archivos` (the F6 file list + viewer, same EventBus plumbing).
- **Agent awareness**: the `do_work` tool description tells the agents the PC exists and that
  `index.html` (+css/js) is what humans see in its Browser — so "cread una web" becomes a
  natural, achievable goal they know how to aim at.

**Out (v1):** more apps (terminal, mail…) — the registry makes them data · an agent-facing
`present(path)` tool (agent DRIVES the PC screen — great F8.x) · editing from the PC ·
per-file publish flow · auth on `/ws/*` (local dev; gate at Traefik in F-deploy).

## States (the desktop popup)

| State | Description | Enter when |
|-------|-------------|-----------|
| `closed` | No popup | initial; ✕ / click-outside / Esc |
| `open:browser` | Browser app active, iframe loading/showing `/ws/<zone>/` | E near a PC when `index.html` exists |
| `open:browser-empty` | Browser active, no `index.html` yet | E when listing lacks `index.html` |
| `open:files` | Files app active (list + viewer) | click 📁 tab; or E when no `index.html` |
| any open | `ws-changed` for this zone | re-list; if `index.html` appeared, browser tab lights up |

### Decision table

| State | Action | Result |
|-------|--------|--------|
| `closed` | player within `PC_RADIUS` of a PC | show hint "E — usar el PC" |
| hint shown | player leaves radius | hide hint |
| hint shown | press E (chat not focused) | emit `pc-open{zone}` → popup opens, app = browser if `index.html` in listing else files |
| open | click app icon | switch active app (state kept per popup lifetime) |
| open | Esc / ✕ / outside click | `closed` (iframe unmounted — stops any agent JS) |
| open | `ws-changed{zone==this}` | re-request list (badge/count refresh; browser iframe NOT auto-reloaded — user hits ⟳) |

### Exit / failure points

- [ ] No `index.html` → Browser app shows a friendly empty state, never a 404 iframe.
- [ ] Harness down → Files app shows the F6 error state (already built); Browser still works
      (static route reads disk directly, no harness involved).
- [ ] Traversal (`/ws/lobby/../../etc`) → 403 from the containment check, probe-covered.
- [ ] Unknown zone → 404 (only zone ids from ZONES are valid).
- [ ] Agent HTML tries to escape → CSP `sandbox` (opaque origin) + iframe `sandbox="allow-scripts"`:
      no cookies/storage of the app origin, no top navigation, no popups.
- [ ] E pressed while chat focused → ignored (game keyboard already suspended — F0 slice 4 rail).

## Interface contracts

### A) Office HTTP (new, read-only)

```
GET /ws/:zone/            → 200 text/html (the zone's index.html)  | 404 if none
GET /ws/:zone/<rel-path>  → 200 <mime by extension>                | 403 traversal | 404 missing
   headers on EVERY response: Content-Security-Policy: sandbox allow-scripts
                              X-Content-Type-Options: nosniff
```
Served from `WORK_WS_ROOT/<zone>` — the SAME single-source path map F5/F6 use (extracted to
`workspacePaths.ts` so index.ts and OfficeRoom can't drift).

### B) EventBus (client, typed `SwarmEvents`)

```
'pc-open' (msg: { zone: string })   # scene → React: player used a PC; zone = that PC's zone id
```
(Files data flows over the EXISTING ws-request/ws-files/ws-file/ws-changed events.)

### C) Agent awareness (prompt, not schema)

`do_work` tool description gains: the zone workspace is VISIBLE on the office PC — documents
in its Files app, and `index.html` (+ css/js relative paths) rendered as a web page in its
Browser. This is capability-teaching via the tool card, the same mechanism that already
constrains `move` targets (F4b lesson).

## Acceptance criteria

1. `GET /ws/lobby/index.html` serves the file with the CSP sandbox header; `../` traversal
   is rejected; missing file → 404. *(probe)*
2. Walking near a PC shows the hint; E opens the desktop; leaving the radius hides the hint. *(live)*
3. With an `index.html` in the zone workspace, the Browser app renders it in the sandboxed
   iframe; without it, the empty state (and Files opens as default app). *(live)*
4. The Files app lists and renders the zone's documents (Markdown formatted), reusing the F6
   pipeline. *(live)*
5. After seeding "cread una página web…", the agents produce `index.html` and the human can
   walk to the PC and SEE it — the full demo loop. *(live E2E)*
6. Chat focus suppresses E; Esc closes the desktop. *(live)*
7. F4–F7 probes + typecheck stay green. *(regression)*

## Security

- **Untrusted content, contained twice**: CSP `sandbox allow-scripts` on the response (opaque
  origin even if opened directly) AND `sandbox="allow-scripts"` on the iframe (no
  `allow-same-origin` → no cookies/localStorage of the app, no top-level navigation).
- **Path containment**: resolved path must stay under `WORK_WS_ROOT/<zone>` (`path.resolve`
  prefix check, same stance as the harness `Workspace`); zone must be a known ZONES id.
- **Read-only**: GET only; no listing endpoint (the explorer lists via the harness as today).
- **Bounded**: static files streamed by size cap (2 MB) → 413 beyond (agents' pages are tiny;
  the cap is a tripwire, mirrors F6's stance).

## Out of scope → future (F8.x)

`present(path)` agent tool (the agent PUTS something on the PC screen and says "mirad esto") ·
more desktop apps (terminal with run_code output, tablón with PLAN.md) · PC screen thumbnail
live in the world sprite · auth/gating for `/ws/*` in deploy.
