# F9 — Autonomous office · Design

> Design level: **MEDIUM** — one new actor (Autopilot), zone data, choreography hooks. The
> autonomy is a LOOP AROUND rounds, not a change to rounds: the round machinery (F4–F7) is
> untouched except for where work physically/filesystem-ically happens.

## KB check

- **PAT data-not-code** (roster F4a, apps F8): PC placement becomes zone DATA (`pcs[]`).
- **PAT injected-engine** (TurnEngine, workClient, readWorkspace): `decideNext` is injected
  the same way → the F9 probe scripts the director with zero LLM.
- **PAT loud-log safety** (runaway cap F4a, no-progress F5): the autopilot cap + every
  auto-seed log with a distinctive prefix (`🤖⚙️`).
- **F4 §4.5**: the "idle = zero spend" philosophy is explicitly parameterized, not deleted.

## Architecture (delta only)

```text
                              ┌──────────────────────────────────────────────┐
   /auto on|off  ─────────────►  Autopilot (server actor, off by default)    │
   /stop (full brake) ────────►    state: off | armed(cooldown) | watching   │
                              │    cap: maxRounds per enablement             │
                              │    armed + cooldown over + idle:             │
                              │      topic = await decideNext()  ── gateway ─┼─► "director" prompt:
                              │      conversation.seed('lobby', topic,       │   snapshot(desks repo)
                              │            'office:auto', 'La Oficina')      │   + last outcome
                              │    round settles ──► roundSettled() → armed  │   → next objective (1 line)
                              └──────────────────────────────────────────────┘
   Round (F4–F7, unchanged loop)                     Where things happen (F9):
     runWorkTurn:                                      • work workspace = zoneWorkspace(WORK_ZONE='desks')
       body.moveToZone(workZone)   ← "goes to work"    • F7 snapshot reads the SAME repo
       …harness ReAct loop…                            • ws-changed{zone: workZone}
       body.moveToZone(round.zone) ← "comes back"      • office proxy ws-list/ws-read → the SAME repo
                                                       • PC Navegador iframe → /ws/<workZone>/
```

The key simplification: **one office = one repo** (the desks workspace). Seeding zone keeps
deciding WHO talks WHERE (zone-scoped chat, quorum), but the artifacts all live in the office
repo — so "walk to a desks PC and see the build" is always true, and the F7 snapshot, the F6
explorer, the F8 PCs and the autopilot's director all read the same board. Per-zone
workspaces remain in the path plumbing (`zoneWorkspace`) for a future multi-team F.

## File map

```
MODIFY  server/src/rooms/zones.ts             (Zone.pcs data: desks×4, meeting×1, others [])
MODIFY  server/src/rooms/OfficeRoom.ts        (send 'office-config'{workZone}; ws-list/ws-read →
                                               workZone; wire Autopilot + '/auto' in agent-cmd;
                                               workZone into ConversationManager)
MODIFY  server/src/rooms/ConversationManager.ts (workZone opt: runWorkTurn workspace + snapshot +
                                               ws-changed; work choreography via AgentBody.moveToZone)
CREATE  server/src/rooms/autopilot.ts         (the actor: states, cooldown timer, cap, decideNext)
CREATE  server/src/agents/F9.probe.ts         (autopilot rails + choreography, scripted director)
MODIFY  server/src/agents/roster.ts           (— only if a persona line is needed; avoid if not)

MODIFY  client/src/net/room.ts                (ZoneView.pcs)
MODIFY  client/src/game/scenes/OfficeScene.ts (PCs from z.pcs; 'office-config' → workZone for
                                               pc-open; keyE.reset() on chat blur)
MODIFY  client/src/game/EventBus.ts           ('agent-command' union += {kind:'auto', on:boolean})
MODIFY  client/src/Chat.tsx                   (parse '/auto on|off')
MODIFY  client/src/Pc.tsx                     (title shows 'oficina' repo; zone from pc-open as today)
```

## Key decisions

1. **Autopilot is an ACTOR, not manager logic** — the ConversationManager stays a round
   machine (single responsibility); the autopilot OBSERVES settled rounds and seeds new ones
   through the same public `seed()` a human uses. Probe-friendly and impossible to re-enter
   (seed() already guards `running`).
2. **Director = one decision, not a conversation** — a single gateway call between rounds
   keeps autonomy cost linear in rounds (the round itself is where the thinking happens).
   Returns ONE line; null/error ⇒ skip this cycle, stay armed (a blip must not kill autonomy).
3. **`/stop` fully brakes** — halting a round but leaving autonomy armed would surprise the
   human 60 s later; the intent of /stop is "everything quiet NOW".
4. **Cap resets on `/auto on`** — the cap bounds UNATTENDED spending; an explicit human
   re-enable IS attention, so the budget renews.
5. **Choreography via the existing body contract** — `moveToZone(workZone)` on work start,
   `moveToZone(roundZone)` on end. No schema change, no new client rendering: the wander tick
   walks the avatar there and everyone SEES who is at work.
6. **One repo (workZone) everywhere** — see architecture note. The alternative (PC shows its
   own zone's workspace) breaks the demo whenever the round is seeded in a PC-less zone.
7. **Seeds appear as "La Oficina"** — the human must always be able to tell WHO started a
   round (auto vs human) in the chat log; the server-log line adds the loud `🤖⚙️` marker.

## Risks

| Risk | Mitigation |
|------|-----------|
| Autonomy burns cost unattended | opt-in + cooldown + cap + /stop brake + loud logs (spec rails, all v1) |
| Director drifts into huge topics | prompt constrains: "UNA línea, objetivo PEQUEÑO y concreto, iterar > empezar" |
| Auto-round with 0 agents in seed zone | seed() already no-ops with a warn; autopilot stays armed (next cycle retries) |
| Choreography strands bodies | work end ALWAYS walks back (finally); round end still does returnParticipantsHome |
| Two seeds racing (human + auto) | seed() re-entrancy guard (running flag) makes the second a re-seed of the first |
| ws-changed zone mismatch in old clients | F6/F8 client handlers re-list on ANY ws-changed (zone param informative) |
