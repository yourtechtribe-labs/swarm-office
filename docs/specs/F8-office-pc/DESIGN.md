# F8 — The office PC · Design

> Design level: **MEDIUM** — one new HTTP handler (plain-node, probe-friendly), one new scene
> object type, one new React popup. Everything else is reuse: F5 paths, F6 events, F7 prompts.

## KB check

- **PAT panel/popup + typed EventBus** (ServerLog/Chat/Files): the desktop popup follows it.
- **PAT single-source paths**: `workWsRoot`/`zoneWorkspace` currently live inside OfficeRoom's
  onCreate — F8 needs them in `index.ts` too → EXTRACT to `rooms/workspacePaths.ts` (both
  import it; the F5 comment about os.tmpdir() Windows ambiguity moves with it).
- **PAT tool-card teaching** (F4b): capabilities are taught in the tool description (the move
  enum lesson) → the PC awareness goes in `do_work`'s description, not in a new protocol layer.
- **F1b proximity**: distance check in `update()` — the PC hint reuses the idiom (no physics
  overlap needed; a plain distance test at 10 Hz-equivalent cost is nothing).

## Architecture (delta only)

```text
        client (React + Phaser)                          office server
 ┌────────────────────────────────────────┐      ┌───────────────────────────────┐
 │ OfficeScene                            │      │ index.ts (Express)            │
 │   PCs: one per zone (data from ZONES)  │      │   app.use('/ws',              │
 │   update(): dist(player, pc) < R ?     │      │     makeSiteHandler(root))  ──┼──► WORK_WS_ROOT/<zone>/…
 │     show hint : hide                   │      │   · zone ∈ ZONES ids          │    (disk, direct — no harness)
 │   key E → EventBus 'pc-open'{zone}     │      │   · containment (resolve ⊂)   │
 │                                        │      │   · mime map + CSP sandbox    │
 │ Pc.tsx (desktop popup)                 │      └───────────────────────────────┘
 │   apps as data: [Navegador, Archivos]  │
 │   Navegador: <iframe sandbox           │      Files data path (UNCHANGED, F6):
 │     src=SERVER_URL+/ws/<zone>/>        │      ws-request → room → harness → ws-files/ws-file
 │   Archivos: list+viewer over ws-* bus  │
 └────────────────────────────────────────┘
```

Two data paths, deliberately different:
- **Browser app** reads DISK via the office (static): correct mime + streaming, works even if
  the harness is down, and the iframe needs a real URL anyway.
- **Files app** keeps the F6 harness proxy: same containment + same live `ws-changed` flow the
  top-bar explorer already uses (one pipeline to maintain, not two).

## File map

```
CREATE  server/src/rooms/workspacePaths.ts   (workWsRoot + zoneWorkspace — single source, moved from OfficeRoom)
CREATE  server/src/web/siteHandler.ts        (plain (req,res) handler: zone check, containment, mime, CSP, 2MB cap)
MODIFY  server/src/index.ts                  (app.use('/ws', makeSiteHandler(...)))
MODIFY  server/src/rooms/OfficeRoom.ts       (import paths from workspacePaths)
MODIFY  server/src/rooms/tools.ts            (do_work description += PC visibility / index.html convention)
CREATE  server/src/agents/F8.probe.ts        (http.createServer(handler): serve, index, traversal 403, 404, CSP header)

MODIFY  client/src/game/EventBus.ts          ('pc-open' event)
MODIFY  client/src/game/scenes/OfficeScene.ts (PC per zone: 🖥️ sprite-text, hint text, E key, distance check)
MODIFY  client/src/net/room.ts               (export SERVER_URL for the iframe base)
CREATE  client/src/Pc.tsx / Pc.css           (desktop popup; app registry; Navegador iframe; Archivos list+viewer)
MODIFY  client/src/App.tsx                   (mount <Pc/>)
```

## Key decisions

1. **Plain-node handler, not express middleware chains** — `makeSiteHandler(root)` takes
   `(req, res)` from `node:http`. Express mounts it fine (`app.use('/ws', h)` strips the
   prefix), and the probe runs it on a bare `http.createServer` — no supertest, no new dep.
2. **CSP `sandbox allow-scripts` at the RESPONSE** (defense that travels with the content) +
   iframe `sandbox` attr (defense at the embed). No `allow-same-origin` anywhere: the agent
   page runs in an opaque origin, can't touch the app's cookies/storage or navigate top.
3. **One PC per zone, data-driven** — positions derived from each zone rect (top-right corner,
   small inset), so a new zone gets a PC for free. The PC opens ITS zone's workspace; since
   you must stand next to it, that matches the server-side "requesting player's zone" that the
   existing ws-list proxy already enforces (no new message needed).
4. **Apps as a registry** (`{id, icon, label}[]`) — adding "Terminal" later is one data entry
   + one render branch. The user asked for a desktop that can GROW; this is the seam.
5. **Default app = Browser iff `index.html` exists** — the demo moment ("mira la web") wins,
   but an empty browser as the landing screen would read broken; fall back to Archivos.
6. **Iframe not auto-reloaded on `ws-changed`** — an agent mid-build would flash-reload the
   page repeatedly; a manual ⟳ button keeps the human in control (and v1 simple).
7. **Agent awareness via `do_work` description** — the tool card is what the model reads when
   CHOOSING work; personas/protocols stay role-about-identity (F7 layering intact). The line
   also nudges convention: relative paths, `index.html` as entry.

## Risks

| Risk | Mitigation |
|------|-----------|
| Agent HTML escapes the sandbox | double sandbox (CSP header + iframe attr), no allow-same-origin; probe asserts the header |
| Path traversal via URL tricks | decode → resolve → prefix check under the ZONE dir; zone id allow-listed against ZONES |
| PC hint/E fights chat typing | E key lives on the same suspended keyboard plugin (chat focus already disables it) |
| Big/binary agent files | 2 MB cap → 413; nosniff; mime map defaults to application/octet-stream (download, not render) |
| workspacePaths extraction drifts F5/F6 | one module, OfficeRoom + index.ts both import; F5/F6 probes in regression gate |
