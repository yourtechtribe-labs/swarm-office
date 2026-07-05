# F6 — Workspace Explorer (file tree + viewer)

> Spec depth: **State-First (full) + Architecture** — cross-layer (harness ↔ office ↔ client),
> ~7 files, new UI panel with its own states. Builds directly on F5 (the agents already write
> files into a per-zone workspace via `do_work` → the harness work service).

## Step 0 — KB / prior art

- **F5** (`docs/specs/F5/`) already owns the data: agents write files into the zone workspace
  (`WORK_WS_ROOT/<zone>`), and the harness `Workspace` (`predicta-harness`) exposes
  `list_files()` + `read_file()` (UTF-8, traversal-safe via `Path.resolve()` containment).
- **ServerLog.tsx / Chat.tsx** are the panel pattern to mirror: a collapsible React panel that
  subscribes to the typed `EventBus`; server data arrives via Colyseus → OfficeScene → EventBus.
- **No new dependency** is introduced (stdlib `http` on both ends; React already present).

## User story

> As someone watching the office, I want a **file explorer + viewer on the right** showing the
> files the agents are building in their shared workspace, updating live as they work — so the
> office's "codebase" is visible, not just narrated in chat.

## Scope

**In (v1):** read-only tree of the current zone's workspace + a viewer for one selected file +
live refresh when a `do_work` turn produces/changes files. **Out (v1):** editing/creating/
deleting from the UI, multi-zone switching, syntax highlighting, diffs, download. (All are
natural follow-ups; none block v1.)

## States (the panel is a small state machine)

| State | Description | Enter when |
|-------|-------------|-----------|
| `idle` | Panel mounted, no list yet | on mount, before first response |
| `loading-list` | Requested the file list, awaiting | after `ws-request{list}` sent |
| `listed` | Tree shown, no file open | `ws-files` received |
| `loading-file` | Requested a file's content, awaiting | a file clicked → `ws-request{read}` |
| `viewing` | A file's content is shown in the viewer | `ws-file` received |
| `empty` | Workspace has no files yet | `ws-files` arrived with `[]` |
| `error` | Last request failed (harness down, bad path) | `ws-files`/`ws-file` with `error` |

### Decision table (state × action)

| State | Action | Precondition | Result |
|-------|--------|--------------|--------|
| `idle` | mount / open panel | — | send `ws-request{list}` → `loading-list` |
| any | `ws-changed` received | panel open | send `ws-request{list}` → `loading-list` (silent refresh) |
| `listed`/`viewing` | click a file | path in tree | send `ws-request{read,path}` → `loading-file` |
| `loading-file` | `ws-file` ok | — | → `viewing` (show content) |
| `loading-list` | `ws-files` ok, n>0 | — | → `listed` (keep open file if still present) |
| `loading-list` | `ws-files` ok, n=0 | — | → `empty` |
| `loading-*` | response `error` | — | → `error` (show message, keep last good view) |
| any | collapse panel | — | stop requesting on `ws-changed` (no work while hidden) |

### Exit / failure points (API + UI)

- [ ] Harness down / unreachable → office sends `ws-files{error}` → panel shows "workspace no disponible".
- [ ] File deleted between list and read → `ws-file{error:"not found"}` → panel shows it, tree refreshes.
- [ ] Path traversal attempt (`../`, absolute) → harness `Workspace` rejects → `error` (never escapes).
- [ ] Large file → content is **clipped** server-side to a max (e.g. 100 KB) with a "truncated" marker.
- [ ] Panel collapsed → no `ws-request` on `ws-changed` (don't fetch what nobody sees).
- [ ] Zone with no workspace dir yet → treated as `empty`, not `error`.

## Interface contracts

### A) Harness HTTP (read-only, new) — `predicta-harness/service`

```
GET /files?workspace=<abs-path>
  200 → { "files": ["a.md", "sub/b.py", ...] }      # Workspace.list_files()
  400 → { "error": "..." }                          # bad/again-missing workspace

GET /file?workspace=<abs-path>&path=<rel>
  200 → { "path": "<rel>", "content": "<text>", "truncated": false }
  404 → { "error": "not found: <rel>" }
  400 → { "error": "..." }                          # traversal / non-utf8 / etc.
```
- Read-only; never writes. `path` resolved through the SAME `Workspace` containment guard.
- `content` clipped to `WS_VIEW_MAX` bytes (default 100_000) → `truncated:true`.

### B) Colyseus messages (office ↔ client)

```
client → server  ws-list                       → server replies ws-files
client → server  ws-read   { path }            → server replies ws-file
server → client  ws-files  { files, error? }
server → client  ws-file   { path, content, truncated, error? }
server → client  ws-changed{ zone }            # broadcast after a do_work turn
```
The office resolves the client's CURRENT zone → workspace path (reusing F5's `zoneWorkspace`),
proxies to the harness HTTP, and relays the result. The client never sees the harness directly.

### C) EventBus events (client, typed `SwarmEvents`)

```
'ws-request' (req: { action: 'list' } | { action: 'read'; path: string })   # React → scene → room
'ws-files'   (msg: { files: string[]; error?: string })                      # scene → React
'ws-file'    (msg: { path: string; content: string; truncated: boolean; error?: string })
'ws-changed' (msg: { zone: string })
```

## Acceptance criteria

1. With the harness up and a zone that has files, opening the panel shows the **file tree**.
2. Clicking a file shows its **content** in the viewer; `.md`/code render as monospace text.
3. After an agent `do_work` writes/edits a file, the tree **refreshes live** (≤ ~1 s) via `ws-changed`.
4. An empty workspace shows an **empty state**, not an error.
5. Harness down → panel shows a clear **error**, never crashes the app; the office never leaks the harness URL.
6. A traversal/`../` path is **rejected** by the harness; the viewer shows the error.
7. The panel is **collapsible** and does **not** fetch while collapsed.
8. Deterministic **probe** (F6.probe) covers the office proxy + the `ws-changed` broadcast; harness endpoints covered by a pytest.

## Security (§ from CLAUDE.md / OWASP)

- **Read-only**: no write/delete endpoints in v1 (no A01 surface from the UI).
- **Containment**: the harness `Workspace.read_file` already blocks traversal; the new `/file`
  endpoint MUST go through it (no raw `open()`).
- **No secret leakage**: the office proxies; the harness URL/creds stay server-side (A05).
- **Bounded payloads**: list + file content are size-capped (A06/DoS hygiene).

## Out of scope (explicit, v1)

Editing/creating from UI · multi-zone picker · syntax highlighting · diffs/history · download/zip ·
per-file polling (we use the `ws-changed` push instead).
