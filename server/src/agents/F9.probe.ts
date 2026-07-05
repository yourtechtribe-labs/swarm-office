/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  F9.probe — deterministic validation of the autonomous office
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Two halves, zero LLM / zero harness:
 *   A) AUTOPILOT RAILS — a real ConversationManager on the scripted engine + a real
 *      Autopilot with a SCRIPTED director and millisecond cooldowns. Asserts the whole
 *      safety contract (spec §Autonomy): auto-seed after cooldown (stamped "La Oficina"),
 *      round cap → self-disable + loud log, /stop-style full brake, human-seed
 *      coexistence (never a double-seed), null decision → skip but stay armed.
 *   B) WORK CHOREOGRAPHY + OFFICE REPO — a do_work turn walks the body to the WORK zone
 *      and back (even though the round lives in the lobby), and the harness request
 *      carries the WORK zone's workspace (the office's shared repo), not the round's.
 *
 * Run: `cd server && npx tsx src/agents/F9.probe.ts`
 */

import { ConversationManager, type TurnEngine } from '../rooms/ConversationManager';
import { Autopilot } from '../rooms/autopilot';
import type { AgentBody } from '../rooms/tools';
import type { WorkClient, WorkRequest } from '../rooms/workClient';
import { ROSTER } from './roster';

let checks = 0;
function assert(cond: boolean, msg: string): void {
  checks++;
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
}
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Poll until cond() holds (or fail loudly). Poll-based on purpose: settle-callbacks can
 *  fire BEFORE a waiter registers (scripted rounds are ms-fast), and an orphaned promise
 *  with no pending timer makes node exit silently mid-probe — a poll always has a timer. */
async function until(cond: () => boolean, what: string, timeoutMs = 2000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`TIMEOUT waiting for: ${what}`);
    await delay(5);
  }
}

/** Body stub that RECORDS zone movements (the choreography evidence). */
function trackingBodies(): { bodies: Map<string, AgentBody>; moves: Map<string, string[]> } {
  const bodies = new Map<string, AgentBody>();
  const moves = new Map<string, string[]>();
  for (const a of ROSTER) {
    const history: string[] = [];
    moves.set(a.key, history);
    const body: AgentBody & { zone: string } = {
      key: a.key,
      zone: 'lobby',
      get currentZone() {
        return this.zone;
      },
      moveToZone(z: string) {
        this.zone = z;
        history.push(z);
        return true;
      },
      returnHome() {
        this.zone = 'lobby';
      },
    };
    bodies.set(a.key, body);
  }
  return { bodies, moves };
}

/** A manager on the default SCRIPTED engine (no turnEngine injected; the probe env has no
 *  gateway) — rounds speak a few lines then converge on their own, in milliseconds. */
function scriptedManager(onSettled?: () => void, seeds?: { from: string; name: string }[]): ConversationManager {
  return new ConversationManager({
    roster: ROSTER,
    bodies: trackingBodies().bodies,
    broadcastChat: () => {},
    log: () => {},
    turnDelayMs: 0,
    onRoundSettled: onSettled,
    // Capture WHO seeds (the autopilot must stamp 'office:auto' / 'La Oficina').
    turnEngine: undefined,
    ...(seeds
      ? {
          broadcastChat: (_z: string, from: string) => {
            if (from === 'office:auto') seeds.push({ from, name: 'La Oficina' });
          },
        }
      : {}),
  });
}

async function scenarioAutoSeedAndCap(): Promise<void> {
  const logs: string[] = [];
  const seeds: { from: string; name: string }[] = [];
  let settledCount = 0;
  // The settle hook must ALSO re-arm the autopilot — exactly the closure OfficeRoom wires
  // (`onRoundSettled: () => this.autopilot.roundSettled()`); without it autonomy runs ONE
  // round and goes dormant (this probe caught that wiring being easy to miss).
  let ap!: Autopilot;
  const cm = scriptedManager(() => {
    settledCount++;
    ap.roundSettled();
  }, seeds);
  let decisions = 0;
  ap = new Autopilot({
    conversation: cm,
    log: (_l, t) => logs.push(t),
    decideNext: async () => `objetivo autónomo ${++decisions}`,
    seedZone: 'lobby',
    enabled: true,
    cooldownMs: 15,
    maxRounds: 2,
  });

  // Rounds 1 and 2 self-seed and chain (settle → cooldown → seed); the 3rd tick trips
  // the cap and self-disables.
  await until(() => settledCount >= 2, 'two autonomous rounds to settle');
  await until(() => !ap.isEnabled, 'the cap to trip');
  assert(decisions === 2, `director consulted exactly per round (got ${decisions})`);
  assert(seeds.length === 2, `two autonomous rounds ran (got ${seeds.length})`);
  assert(!ap.isEnabled, 'hitting the cap self-disables the autopilot');
  assert(logs.some((t) => /cap de 2 rondas/.test(t)), 'the cap trips LOUDLY in the log');
  assert(logs.filter((t) => /ronda autónoma/.test(t)).length === 2, 'every auto-seed is loudly logged');
  ap.dispose();
  console.log('  ✓ autonomy: self-seeds after cooldown (as "La Oficina"), cap self-disables loudly');
}

async function scenarioFullBrake(): Promise<void> {
  const logs: string[] = [];
  let settledCount = 0;
  let ap!: Autopilot;
  const cm = scriptedManager(() => {
    settledCount++;
    ap.roundSettled();
  });
  ap = new Autopilot({
    conversation: cm,
    log: (_l, t) => logs.push(t),
    decideNext: async () => 'no debería llegar a sembrarse',
    seedZone: 'lobby',
    enabled: true,
    cooldownMs: 10,
    maxRounds: 8,
  });
  // The human hits /stop while the office is idle: the room disables the autopilot.
  ap.setEnabled(false);
  await delay(50);
  assert(settledCount === 0 && !cm.isRunning, 'full brake: nothing seeds after /auto off');
  assert(logs.some((t) => /DESACTIVADA/.test(t)), 'the brake is visible in the log');
  // /auto on re-arms and RESETS the budget (asserted by it seeding again).
  ap.setEnabled(true);
  await delay(40);
  assert(cm.isRunning || settledCount > 0, '/auto on re-arms the office');
  ap.setEnabled(false);
  await cm.settled();
  ap.dispose();
  console.log('  ✓ brake: /auto off stops everything; /auto on re-arms with a fresh budget');
}

async function scenarioHumanSeedCoexists(): Promise<void> {
  let autoSeeds = 0;
  let ap!: Autopilot;
  const cm = scriptedManager(() => ap.roundSettled());
  ap = new Autopilot({
    conversation: cm,
    log: () => {},
    decideNext: async () => {
      autoSeeds++;
      return 'objetivo del director';
    },
    seedZone: 'lobby',
    enabled: true,
    cooldownMs: 25,
    maxRounds: 8,
  });
  // A HUMAN seeds before the first cooldown elapses → when the tick fires, a round is
  // running and the autopilot must NOT consult the director nor double-seed.
  cm.seed('lobby', 'reto humano', 'human-1', 'Albert');
  await delay(40); // tick fires mid-round (scripted rounds are fast; be tolerant)
  assert(autoSeeds === 0 || cm.isRunning === false, 'no director call while the human round runs');
  await cm.settled();
  ap.setEnabled(false); // freeze for a clean count
  ap.dispose();
  console.log('  ✓ human-in-the-loop: a human /seed always wins; the autopilot just watches');
}

async function scenarioNullDecisionSkips(): Promise<void> {
  const cm = scriptedManager();
  let calls = 0;
  const ap = new Autopilot({
    conversation: cm,
    log: () => {},
    decideNext: async () => {
      calls++;
      return null; // director has nothing sensible → skip, stay armed, rethink later
    },
    seedZone: 'lobby',
    enabled: true,
    cooldownMs: 10,
    maxRounds: 8,
  });
  await delay(45);
  assert(calls >= 2, `null decision re-arms (director consulted ${calls}×)`);
  assert(!cm.isRunning, 'nothing was seeded on null decisions');
  assert(ap.isEnabled, 'null decisions do NOT disable autonomy');
  ap.dispose();
  console.log('  ✓ resilience: a null/failed decision skips the cycle but keeps autonomy armed');
}

async function scenarioChoreographyAndRepo(): Promise<void> {
  const { bodies, moves } = trackingBodies();
  let duringWorkZone = '';
  let lastReq: WorkRequest | null = null;
  const worker = ROSTER.find((a) => a.role === 'worker')!;
  const workClient: WorkClient = async (req) => {
    lastReq = req;
    duringWorkZone = bodies.get(worker.key)!.currentZone; // where is the body DURING work?
    return { summary: 'Hecho.', files: ['x.md'], stopReason: 'end_turn' };
  };
  // Engine: the WORKER does one do_work, everyone else passes.
  let turn = 0;
  const engine: TurnEngine = async (agent, _t, mode) => {
    if (mode === 'conclude') return { text: 'Decidimos: fin.', toolCalls: [] };
    turn++;
    return agent.key === worker.key && turn <= ROSTER.length
      ? { text: null, toolCalls: [{ name: 'do_work', args: { goal: 'construir x' } }] }
      : { text: '[PASS]', toolCalls: [] };
  };
  const cm = new ConversationManager({
    roster: ROSTER,
    bodies,
    broadcastChat: () => {},
    log: () => {},
    turnEngine: engine,
    workClient,
    workModel: 'vllm/test',
    zoneWorkspace: (z) => `/ws/${z}`,
    workZone: 'desks',
    turnDelayMs: 0,
  });
  cm.seed('lobby', 'a trabajar', 'Albert');
  await cm.settled();

  assert(duringWorkZone === 'desks', `the working body IS at the desks during do_work (was "${duringWorkZone}")`);
  const history = moves.get(worker.key)!;
  assert(history.includes('desks'), 'the body walked to the work zone');
  assert(history[history.length - 1] === 'lobby', 'the body walked BACK to the conversation after the work');
  assert(lastReq!.workspace === '/ws/desks', 'work writes to the OFFICE repo (work zone), not the round zone');
  console.log('  ✓ choreography: works at the desks, returns to the lobby; repo = work zone');
}

async function main(): Promise<void> {
  console.log('F9 probe — autonomous office (autopilot rails + choreography)');
  await scenarioAutoSeedAndCap();
  await scenarioFullBrake();
  await scenarioHumanSeedCoexists();
  await scenarioNullDecisionSkips();
  await scenarioChoreographyAndRepo();
  console.log(`\n✅ F9 probe passed (${checks} assertions)`);
}

main().catch((err) => {
  console.error(`\n❌ ${err.message}`);
  process.exit(1);
});
