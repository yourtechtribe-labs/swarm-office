# F9 — The autonomous office: a real workplace that runs itself

> Spec depth: **Medium-High (behavior + one new server actor)** — F9 changes WHO drives the
> office (an autopilot director, not only the human) and WHERE things happen (work at the
> desks, like a real office). Everything reuses F4–F8 rails; the new code is one small actor
> + zone data + choreography.

## Step 0 — KB / prior art

- **F4 §4.5 safety philosophy** ("idle = zero spend: a round only runs because a human typed
  /seed") is DELIBERATELY relaxed here — but only behind an explicit switch with its own
  rails (cooldown, round cap, loud logs, /stop). The philosophy becomes "idle = zero spend
  UNLESS the human turned autonomy on".
- **F7** gives rounds their team dynamic (plan → work → review); F9 chains ROUNDS: deliver →
  self-review → iterate → move on. The chaining brain is a "director" decision, one gateway
  call between rounds.
- **F8** made work visible at a place (the PC); F9 makes the PLACES make sense (PCs at the
  desks, not the kitchen) and the WORKERS go there.

## User story

> As the human, I want the office to behave like a real team: they discuss, someone goes to
> the desks to build, they deliver, they review their own delivery, fix what's wrong, and
> decide what to tackle next — on their own. I watch, walk around, check the PCs; and when I
> want, I throw them a new challenge (/seed) or pause everything (/stop, /auto off).

## Scope

**In (v1):**
1. **World realism — PCs as zone data**: `pcs: {x,y}[]` on each zone. Desks = 4 workstations,
   Meeting = 1 (shared screen), Lobby/Kitchen = 0. Client renders from data.
2. **One office repo**: the work workspace is THE OFFICE's (the `desks` zone workspace,
   env `OFFICE_WORK_ZONE`), regardless of where the round was seeded. Every PC and the
   explorer open that same repo (like a shared drive), so "go to the desks PC to see the
   build" always works. (Per-zone workspaces stay in the plumbing for future multi-team.)
3. **Work choreography**: when an agent starts a `do_work` turn its body WALKS to the desks
   zone (it is "at work"); when the work finishes it walks back to the conversation. The
   round's chat delivery is unaffected (the manager owns zone-scoped broadcast).
4. **Autopilot (the autonomy)**: when idle and enabled, after a cooldown the office seeds
   ITSELF: a "director" decision (one gateway call: workspace snapshot + last outcome →
   next objective in one line) starts the next round — review the delivery, fix REVIEW.md
   pendings, or propose a new small project.
5. **Human-in-the-loop controls**: `/auto on|off` toggles autonomy live; `/seed` always
   works (human seeds take priority — autopilot only acts when idle); `/stop` halts the
   round AND pauses autonomy (one brake stops everything).
6. **Polish from F8 E2E**: a stale E keydown edge (from typing in chat) could open the PC
   once after blur → reset the key on chat blur.

**Out (v1):** multi-team / per-zone projects · meeting-room round choreography (agents
physically gather to talk — needs zone-follow UX) · agent-driven PC presentations
(`present()`, F8.x) · persistent backlog file (BACKLOG.md convention can emerge via prompts).

## Autonomy — states & rails

| State | Meaning | Transitions |
|-------|---------|-------------|
| `off` | Autopilot disabled (BOOT DEFAULT unless `OFFICE_AUTONOMY=1`) | `/auto on` → `armed` |
| `armed` | Idle, waiting cooldown | round starts (human or auto) → `watching`; `/auto off` → `off` |
| `watching` | A round is running | round settles → `armed` (cooldown restarts) |
| `spent` | Round cap reached | `/auto on` re-arms and RESETS the counter (explicit human renewal) |

### Rails (all of them, not optional)

- [ ] **Opt-in**: boot default OFF; `OFFICE_AUTONOMY=1` or a human `/auto on` enables.
- [ ] **Cooldown** between rounds (`AUTOPILOT_COOLDOWN_MS`, default 60_000) — observers can
      read the outcome; cost is paced.
- [ ] **Round cap** per enablement (`AUTOPILOT_MAX_ROUNDS`, default 25) — a runaway autonomy
      session cannot burn unbounded gateway/harness cost. Hitting it logs LOUDLY.
- [ ] **/stop is a full brake**: halts the round AND sets autopilot `off` (never "stops one
      round and the office restarts itself 60 s later" — that would betray the human's intent).
- [ ] **Human /seed coexists**: autopilot seeds only when NO round is running; a human seed
      simply becomes the next round it watches.
- [ ] **No gateway ⇒ no autonomy**: scripted rounds self-driving would be noise; the
      autopilot logs why and stays off.
- [ ] Every auto-seed is logged loudly (`🤖⚙️ AUTO`) and chat-visible (seeded as "La Oficina").

## Interface contracts

### A) Zone data (server → client, extends the existing `zones` push)

```ts
type Zone = { id; name; x; y; w; h; color; pcs: { x: number; y: number }[] };  // world coords
// desks: 4 · meeting: 1 · lobby: 0 · kitchen: 0
```
Client renders PCs from `z.pcs` (F8's derived corner placement is replaced by data).

### B) Office config push (server → client, new message)

```
'office-config' { workZone: string }    # sent on join, like 'zones'
```
The client PC popup uses `workZone` for the Navegador URL (`/ws/<workZone>/`) and `pc-open`.

### C) ConversationManager opts (delta)

```ts
workZone?: string;          // default 'desks' — do_work workspace + snapshot + ws-changed zone
onWorkStart?/onWorkEnd?      // internal: body choreography (walk to desks / walk back)
```

### D) Autopilot (new, `server/src/rooms/autopilot.ts`)

```ts
new Autopilot({
  conversation, log,
  decideNext: () => Promise<string | null>,  // director gateway call; null = skip (no topic)
  enabled, cooldownMs, maxRounds, seedZone: 'lobby',
});
autopilot.setEnabled(on: boolean)  // '/auto on|off' + the /stop full-brake
autopilot.roundSettled()           // called when a round ends → arm the cooldown timer
```

### E) Slash command (client ⇄ server, extends `agent-cmd`)

```
/auto on | /auto off   →  agent-cmd { kind: 'auto', on: boolean }
```

## Acceptance criteria

1. PCs render from zone data: 4 at desks, 1 at meeting, none at lobby/kitchen. *(live)*
2. Every PC and the explorer open the OFFICE repo (desks workspace); the Navegador iframe
   uses `/ws/desks/`. *(live + probe on the proxy zone)*
3. During a `do_work` turn the working agent's body is in the desks zone; after the turn it
   returns to the round's zone. *(probe, via body stub)*
4. With autonomy on and a delivered round, the office seeds ITSELF after the cooldown with a
   director-decided topic (review/iterate/new) — visible in chat as "La Oficina". *(live E2E)*
5. `/stop` halts round + autonomy; `/auto on` re-arms (and resets the cap). *(probe + live)*
6. Round cap: after `maxRounds` auto-seeds the autopilot stops and logs loudly. *(probe)*
7. Human `/seed` during `armed` simply runs; the autopilot never double-seeds. *(probe)*
8. Stale-E: typing an "e" in chat then blurring does NOT open the PC. *(live)*
9. F4–F8 probes + typecheck stay green. *(regression)*

## Security / cost

- Autonomy is the only F-feature that spends WITHOUT a human action per round → all six
  rails above ship in v1 (no "add safety later").
- The director prompt receives the same UNTRUSTED snapshot as F7 turns (injection guard
  stance restated in its system prompt).
- No new HTTP surface; no client-controlled paths added.

## Out of scope → future

Meeting-room gathering choreography · per-agent desks (assigned seats) · BACKLOG.md board
app on the PC · `present()` tool · multi-project zones · autonomy schedules ("work 9-5").
