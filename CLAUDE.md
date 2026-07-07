# swarm-office — project conventions

> Auto-loaded when working inside this repo. Read before editing code or running
> any code-modifying skill (`/implement`, `/improve`, `/simplify`, `/refactor`,
> `/code-review`).

## Didactic comments are a FIRST-CLASS DELIVERABLE — never strip them (HARD RULE)

This codebase is built **to learn**: the comments explain *what happens under the
hood* (the browser event loop, the GPU, Phaser's game loop, React's render cycle,
physics integration, the pub/sub bridge…), not just *what* the code does. They are
intentional teaching material, not noise.

**Therefore, on ANY pass over the code — `/simplify`, `/improve`, `/refactor`,
`/code-review`, or a manual edit:**

1. **NEVER remove, condense, or "clean up" the explanatory/teaching comments**
   (the block headers `═══`, the "WHY/UNDER THE HOOD" sections, the numbered
   step comments in `update()`, etc.). They are protected content.
2. A comment may only be **removed** if the code it documents is deleted, or
   **updated** if it became factually wrong after a change — in that case fix the
   comment, do not delete it.
3. **New code MUST be documented the same way**: explain the mechanism and the
   *why*, especially anything non-obvious about the runtime/engine/network.
   Adding a feature without its didactic comments is an incomplete deliverable.
4. Prefer **targeted `Edit`** over full-file rewrites; a rewrite risks dropping
   comments by accident. If you must rewrite a file, carry over **all** prior
   comments verbatim and add the new ones.

This reinforces the workspace-global HARD RULE "Preservar comentarios al editar"
and makes it explicit for code-quality passes that would otherwise trim comments.

## Dependency / supply-chain policy (HARD RULE)

- **Exact version pins** in `package.json` (no `^`/`~`) — production-app hardening
  per post-axios (March 2026) guidance. The `package-lock.json` is committed and
  pins the full transitive tree.
- **Always `npm ci`** for reproducible installs (not `npm install`, which can
  drift the lockfile). Bump versions deliberately (ideally a reviewed
  Dependabot/Renovate PR) and run `npm audit`.

## Stack notes

- **Phaser 4** (migrated from 3.90 on 2026-06-22; SPEC §4 updated). We use only
  standard APIs (no custom pipelines / tint / FX / masks / shaders / lighting),
  so the v3→v4 surface is minimal.
- Phaser game lives **outside** React's render cycle (`client/src/game/PhaserGame.tsx`);
  the two sides talk only through the typed `EventBus` (`client/src/game/EventBus.ts`).
- Code lives here (`~/dev/swarm-office/`, outside Google Drive). Docs/spec are in
  the repo (`docs/SPEC.md` is the source of truth).

## Roadmap (see docs/SPEC.md)

F0 (walk + presence + zones + text chat) is being built in **vertical slices**:
Slice 1 = client scaffold + local player movement (done). Slice 2 = Colyseus
server + presence, remotes interpolated (done). Slice 3 = zones — server owns
membership (player.zone), client renders areas + shows local zone (done). Slice 4
= text chat — transient broadcast, React↔scene↔room over the bus, server-side
input validation (done). **F0 complete.**

**F1 — proximity comms (done):** F1a zone-scoped text chat (filter broadcast by
player.zone) + F1b distance-gated voice (WebRTC **P2P mesh**, audio-only, ≤5, no
LiveKit; signaling over Colyseus, perfect negotiation; connections follow presence,
audio follows distance). Spec: `docs/specs/F1-proximity-comms.md`.

**F2 — AI NPCs (done):** an NPC ("M.IA") is a normal `players` entry (`isNpc=true`)
the server spawns + wanders via the first simulation tick; it hears in-zone chat and
replies, shown with a name label; NPCs get NO VoicePeer (voice mesh stays human-only).
F2b wired the reply to a real **OpenAI-compatible LLM gateway** (`server/src/rooms/
miaGateway.ts`, `node:https`, env-config in `server/.env`, scripted fallback when
unset/on error). The gateway key is **server-side only**. Spec: `docs/specs/F2-ai-npcs.md`.

**F4 — multi-agent NPCs (done):** roster-as-data, `ConversationManager` runs seeded
rounds (round-robin, PASS-consensus, runaway backstop) + tool-calling (move/yield_turn).
Spec: `docs/specs/F4-multi-agent-npcs.md`.

**F5 — work turns (done):** `do_work` delegates real work to the **predicta-harness**
work service (sandboxed ReAct loop) writing files into a per-zone workspace
(`WORK_WS_ROOT`, default `os.tmpdir()/office-ws`); configurable `RUNAWAY_CAP` (0 =
unlimited) made safe by the no-progress backstop. Spec: `docs/specs/F5/`.

**F6 — workspace explorer (done):** read-only tree + Markdown viewer of the zone
workspace, office proxies the harness (`ws-list`/`ws-read` + `ws-changed` push).
Spec: `docs/specs/F6-workspace-explorer/`.

**F7 — agent teams (done, live-E2E validated):** roles as data (`lead`/`worker`/`critic`
on the roster) + stigmergy: each live turn gets a fresh workspace snapshot (file list +
`PLAN.md`) injected as context; coordination happens through artifacts, watchable
live in the F6 explorer. Spec: `docs/specs/F7-agent-teams/`.

**F8 — the office PC (done, live-E2E validated):** the office serves the workspace as a
static site (`/ws/<zone>/`, CSP `sandbox` — agent HTML is untrusted) and there are PCs
in the world: walk close + press E → a desktop popup with apps (🌐 Navegador
= sandboxed iframe of the agents' `index.html`; 📁 Archivos = the F6 pipeline). The
agents are TAUGHT the PC exists via the `do_work` tool card. Spec: `docs/specs/F8-office-pc/`.

**F9 — the autonomous office (done, live-E2E validated):** realistic world (PCs are zone DATA — 4 at
Desks, 1 in Meeting, none in Lobby/Kitchen; the worker WALKS to the desks during
`do_work`; ONE office repo = the work zone's workspace, env `OFFICE_WORK_ZONE`) +
autonomy: an `Autopilot` actor with a "director" (one gateway call between rounds)
chains deliver → self-review → iterate → next. Rails (all v1): opt-in
(`OFFICE_AUTONOMY=1` / `/auto on`), cooldown (`AUTOPILOT_COOLDOWN_MS`), round cap
(`AUTOPILOT_MAX_ROUNDS`, default 25), `/stop` = full brake, no gateway ⇒ no autonomy.
Spec: `docs/specs/F9-autonomous-office/`.

**F10 — the generative office (done, live-E2E validated):** the world becomes RUNTIME state — a `lead`
agent opens a project ROOM on demand (`open_project` tool): a dynamic zone appears (its own
workspace + PCs), and the team's work moves there, browsable at its own PC / `/ws/<proj-id>/`.
Un-collapses F9's single pointer into `activeProjectZone` (where agents work, their choice)
+ `viewZone` (what a PC shows, the human's position — walk into a room, its PC shows that
project). Zones are a live registry (`server/src/rooms/projects.ts`, a server-global singleton)
pushed as `zone-added`/`zone-removed` deltas (NOT schema fields — the version-locked wire
protocol is untouched). Rails mirror F9: opt-in (`OFFICE_PROJECTS=1`, or autonomy-on), project
cap (`MAX_PROJECTS`, default 3), lead-only creation, human-only `/archive <name>` (agents
create, only a human destroys), slug sanitation of the untrusted project name. **v1 isolates
FILES per room (free), NOT execution** — real per-project execution sandbox (bubblewrap/
containers on a Linux worker) is the planned **F11**. Spec: `docs/specs/F10-generative-office/`.
**F11 — the orchestrated parallel sprint (done, live-E2E validated):** the lead splits the goal into INDEPENDENT
tasks and hands them out with the `delegate_parallel` tool; the workers run them CONCURRENTLY
(a fan-out via a capped `pool()` — `min(4, #workers)` by `PARALLEL_MAX`), results collected at
a BARRIER and appended to the transcript in order (talking stays serial — only WORK fans out).
Opt-in (`OFFICE_PARALLEL=1`, which also spawns 2 extra worker agents); off ⇒ F10-serial. A
task's harness failure degrades to a note (R6); disjoint-file contract per task (concurrent
writers safe only on different files; PLAN/LEARNINGS written in serial phases). Cross-iteration
MEMORY rides `LEARNINGS.md` (the snapshot re-injects it — the LLM context resets each round;
the artifact persists). Spec: `docs/specs/F11-parallel-sprint/`.
**Next:** F12 — reflection-based context memory (approach C: token-budget + summarize the
transcript/learnings instead of char-truncating — the deep fix for big projects, roadmap
`docs/ROADMAP-IDEAS.md` B2); execution sandbox per project; F3 scale (SFU + TURN + video);
deferred F2.x = NPC voice; office-as-MCP; emergent-society metrics.

**Gateway env (F2b):** `MIA_GATEWAY_URL/_AUTH/_MODEL/_INSECURE_TLS` in `server/.env`
(gitignored; see `.env.example`). Current target = UAB DCC `lis-2.uab.cat` vLLM
(`Modelo-bXs2`), **reachable only on UAB VPN** — off-VPN the NPC falls back to scripted.

## Running the dev stack

Two processes: `cd server && npm run dev` (Colyseus on :2567) and `cd client &&
npm run dev` (Vite on :5173). Open two browser tabs to see presence. Authority
model is **client-authoritative relay** (server owns room state, not movement);
see docs/SPEC.md § "modelo de autoridad".

**Gotcha — `tsx watch` silent failed-rebind:** if the server reload logs
`EADDRINUSE: :::2567`, the OLD listener never released the port, so `tsx` is still
serving the PREVIOUS code even though it printed "Restarting…". Don't trust that
log — kill whatever holds :2567 and restart fresh, or you'll test stale code. (Bit
us once validating an F2 change against the prior build.)

## Networking version lock (HARD RULE)

server `colyseus` and client `@colyseus/sdk` MUST stay on the same 0.17.x line —
the Schema binary wire protocol is version-locked, so a mismatch deserializes
silently wrong (fields arrive `undefined`), not with a clean error. The decorated
schema (`@type`) lives ONLY on the server; the client types remote players
structurally (`PlayerView`) to avoid the decorator tsconfig fighting the Vite build.
