# F6 — Workspace Explorer · Design

> Design level: **MEDIUM** (cross-layer, ~7 files, clear contract from SPEC). Reuses F5's
> per-zone workspace + the ServerLog panel pattern. No new dependency.

## KB check

- **PAT**: the ServerLog/Chat panel + typed-EventBus relay is the house pattern → adopt it, don't reinvent.
- **F5** `zoneWorkspace(zone)` (in `OfficeRoom`) already maps zone → workspace path → reuse for the proxy.
- **Harness** `Workspace.list_files()/read_file()` already exist + are traversal-safe → the endpoints are thin.
- No ADR forbids a read-only file endpoint; no TRB in this area.

## Architecture

```mermaid
flowchart LR
  subgraph Client[client : React + Phaser]
    F[Files.tsx] -- ws-request --> EB[(EventBus)]
    EB -- ws-files/ws-file/ws-changed --> F
    SC[OfficeScene] <-- relays --> EB
  end
  SC -- room.send ws-list/ws-read --> OR[OfficeRoom]
  OR -- client.send ws-files/ws-file --> SC
  OR -- broadcast ws-changed --> SC
  subgraph Server[office server]
    OR --> WF[workspaceClient.ts]
  end
  WF -- GET /files, /file --> H[harness /work service]
  H --> WS[(Workspace<br/>list_files/read_file)]
```

```text
 client (React+Phaser)              office server                  harness service
 ┌───────────────────┐  ws-request  ┌──────────────┐  GET /files   ┌───────────────┐
 │ Files.tsx ──► EventBus ──► Scene ─┼─ room.send ─►│ OfficeRoom    │──────────────►│ Workspace     │
 │   ▲ ws-files/ws-file/ws-changed   │   ws-list/    │  + workspace  │◄──{files}─────│  .list_files  │
 │   └───────────── EventBus ◄─ Scene┼─ ws-read      │  Client.ts ──►│  GET /file    │  .read_file   │
 └───────────────────┘  client.send │              │◄──{content}───│ (traversal-   │
                          broadcast  │  ws-changed ◄─┼─ after do_work │  safe, R/O)   │
                                     └──────────────┘               └───────────────┘
```

### Live-refresh sequence (agent writes a file → tree updates)

```mermaid
sequenceDiagram
  participant A as Agent (do_work)
  participant CM as ConversationManager
  participant OR as OfficeRoom
  participant SC as OfficeScene
  participant F as Files.tsx
  A->>CM: work turn produces files
  CM->>OR: onWorkspaceChanged(zone)
  OR-->>SC: broadcast ws-changed{zone}
  SC-->>F: EventBus ws-changed
  F->>OR: ws-list (via scene)
  OR->>OR: GET harness /files
  OR-->>F: ws-files{files}
```

```text
 Agent      CM            OforRoom        Scene        Files.tsx
  │ work     │              │              │              │
  │ ────────►│ onWorkspace  │              │              │
  │          │ Changed(zone)│              │              │
  │          │ ────────────►│ broadcast    │              │
  │          │              │ ws-changed   │              │
  │          │              │ ────────────►│ EventBus     │
  │          │              │              │ ────────────►│  (refresh)
  │          │              │◄── ws-list ──┼──────────────│
  │          │              │ GET /files   │              │
  │          │              │ ── ws-files ─┼─────────────►│  (tree updates)
```

## File map

```
CREATE  predicta-harness/src/predicta_harness/service/app.py   (MODIFY: add GET /files, /file)
CREATE  predicta-harness/tests/test_service_files.py           (endpoints over a LocalSandbox ws)

CREATE  server/src/rooms/workspaceClient.ts                    (tiny GET client to the harness)
MODIFY  server/src/rooms/OfficeRoom.ts                         (onMessage ws-list/ws-read; ws-changed)
MODIFY  server/src/rooms/ConversationManager.ts                (onWorkspaceChanged callback after work)
CREATE  server/src/agents/F6.probe.ts                          (proxy + ws-changed broadcast, headless)

MODIFY  client/src/game/EventBus.ts                            (4 SwarmEvents: ws-request/files/file/changed)
MODIFY  client/src/game/OfficeScene.ts                         (relay room⇄EventBus for the 3 ws msgs)
CREATE  client/src/Files.tsx                                   (the panel: tree + viewer + states)
CREATE  client/src/Files.css                                   (right-docked, mirrors ServerLog.css)
MODIFY  client/src/App.tsx                                     (mount <Files/>)
```

## Interfaces

### Harness (`service/app.py`)
```python
# do_GET: route '/files' and '/file' (alongside '/healthz')
def _files(self, qs):           # ?workspace=<abs>
    ws = Workspace(qs["workspace"][0])
    self._json(200, {"files": ws.list_files()})
def _file(self, qs):            # ?workspace=<abs>&path=<rel>
    ws = Workspace(qs["workspace"][0])
    text = ws.read_file(qs["path"][0])                 # raises → 404/400
    clipped = text[:WS_VIEW_MAX]
    self._json(200, {"path": qs["path"][0], "content": clipped,
                     "truncated": len(text) > WS_VIEW_MAX})
# errors: FileNotFoundError→404, ValueError(traversal)/other→400, all as {"error": ...}
```
`WS_VIEW_MAX = 100_000`. Add a small `_json(code, obj)` helper next to `_text`.

### Office — `workspaceClient.ts` (new, mirrors workClient's http use)
```ts
export type WorkspaceClient = {
  list(workspace: string): Promise<{ files: string[] } | { error: string }>;
  read(workspace: string, path: string):
    Promise<{ path: string; content: string; truncated: boolean } | { error: string }>;
};
export function makeWorkspaceClient(baseUrl: string): WorkspaceClient // node:http GET, JSON
```

### Office — `OfficeRoom.ts`
```ts
// in onCreate, after harnessUrl is known:
const wsClient = harnessUrl ? makeWorkspaceClient(harnessUrl) : undefined;
this.onMessage('ws-list', async (client) => {
  const zone = this.players.get(client.sessionId)?.zone ?? 'lobby';
  const r = wsClient ? await wsClient.list(workWsRoot + '/' + zone) : { error: 'sin harness' };
  client.send('ws-files', r);
});
this.onMessage('ws-read', async (client, { path }) => { /* wsClient.read → client.send('ws-file', …) */ });
// live refresh: pass a callback into the ConversationManager
conversation = new ConversationManager({ …, onWorkspaceChanged: (zone) => this.broadcast('ws-changed', { zone }) });
```

### Office — `ConversationManager.ts`
```ts
// ManagerOpts: onWorkspaceChanged?: (zone: string) => void;
// in runWorkTurn, AFTER a successful work turn that produced files:
this.onWorkspaceChanged?.(this.zone);
```
(One call site; degraded turns that produced no file still fire it harmlessly — the tree just re-lists.)

### Client — `OfficeScene.ts` (relay, mirrors the chat/server-log wiring)
```ts
room.onMessage('ws-files', (m) => EventBus.emit('ws-files', m));
room.onMessage('ws-file',  (m) => EventBus.emit('ws-file', m));
room.onMessage('ws-changed', (m) => EventBus.emit('ws-changed', m));
EventBus.on('ws-request', (req) =>
  room.send(req.action === 'list' ? 'ws-list' : 'ws-read', req.action === 'read' ? { path: req.path } : {}));
```

### Client — `Files.tsx`
State machine from SPEC. On mount + on `ws-changed` (while open) → `EventBus.emit('ws-request',{action:'list'})`.
On file click → `emit('ws-request',{action:'read',path})`. Renders tree (flat paths grouped by `/`) + a
`<pre>` viewer. Collapsible like ServerLog; **no fetch while collapsed**.

## Risks

| Risk | Mitigation |
|------|-----------|
| Harness down → panel stuck `loading` | office replies `{error}` synchronously; panel → `error` state |
| `ws-changed` storm (many work turns) | client coalesces: one in-flight `ws-list` at a time; latest wins |
| Big file freezes viewer | server clips to `WS_VIEW_MAX`; `truncated` marker in UI |
| Zone with no dir yet | `Workspace` returns `[]` → `empty`, not error |
| Wrong zone shown | proxy uses the requesting client's CURRENT `zone` (server-side, trusted) |

## Decisions

- **Proxy, not direct client→harness fetch**: deployment-correct (harness on the VM, not browser-reachable),
  no CORS, and the office owns zone→workspace. (SPEC §B.)
- **Push refresh (`ws-changed`), not polling**: the work turn already knows when files change; cheaper + instant.
- **Read-only v1**: smallest safe surface; editing is a clean follow-up behind the same messages.
