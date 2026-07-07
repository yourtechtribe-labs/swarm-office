/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  F11.probe — deterministic validation of the orchestrated parallel sprint
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Zero LLM / zero harness. Five parts:
 *   A) POOL — the capped-concurrency primitive: at most `max` in flight, RESULT ORDER
 *      preserved, a throwing task degrades to null without sinking the batch.
 *   B) FAN-OUT — a real ConversationManager: the LEAD's delegate_parallel runs N do_work
 *      tasks CONCURRENTLY (a stub workClient records the peak in-flight count), the results
 *      reach the transcript IN assignment order, and the worker bodies walk to the project.
 *   C) DEGRADE — one task's harness throws → the batch still returns the others (R6).
 *   D) MEMORY — LEARNINGS.md from the snapshot is injected into a live turn's context
 *      (the cross-iteration memory path; the LLM context resets, the artifact persists).
 *   E) OPT-OUT — with parallelEnabled=false a delegate call does NOT fan out (F10-serial).
 *
 * Run: `cd server && npx tsx src/agents/F11.probe.ts`
 */

import { ConversationManager, pool, type TurnEngine, type WorkspaceSnapshot } from '../rooms/ConversationManager';
import type { AgentBody } from '../rooms/tools';
import type { WorkClient } from '../rooms/workClient';
import { ROSTER, PARALLEL_WORKERS } from './roster';

let checks = 0;
function assert(cond: boolean, msg: string): void {
  checks++;
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
}
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The parallel-enabled roster (base 3 + 2 extra workers), like the office builds when
 *  OFFICE_PARALLEL is on. lead=Seneca, workers=Marcus/Zenón/Crisipo, critic=Epicteto. */
const PAR_ROSTER = [...ROSTER, ...PARALLEL_WORKERS];
const lead = PAR_ROSTER.find((a) => a.role === 'lead')!;

/** Body stubs that RECORD zone movements (choreography evidence). */
function trackingBodies(): { bodies: Map<string, AgentBody>; moves: Map<string, string[]> } {
  const bodies = new Map<string, AgentBody>();
  const moves = new Map<string, string[]>();
  for (const a of PAR_ROSTER) {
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

async function scenarioPool(): Promise<void> {
  // Order preserved + a throwing task degrades to null (batch survives).
  const out = await pool([1, 2, 3, 4, 5], 2, async (n) => {
    if (n === 3) throw new Error('boom');
    await delay(3 * n);
    return n * 10;
  });
  assert(out.length === 5 && out[0] === 10 && out[1] === 20 && out[3] === 40 && out[4] === 50, 'pool preserves result order');
  assert(out[2] === null, 'a throwing task → null slot; the batch still returns the rest (R6)');

  // Never more than `max` in flight (the sliding window), and genuinely concurrent.
  let inFlight = 0;
  let peak = 0;
  await pool([1, 2, 3, 4, 5, 6], 3, async () => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await delay(10);
    inFlight--;
    return 1;
  });
  assert(peak === 3, `at most max=3 tasks in flight (peaked ${peak})`);
  console.log('  ✓ pool: order preserved, degrade-to-null, window capped at max (peaked exactly max)');
}

/** Build a fan-out manager: a scripted engine where the LEAD delegates `goals` in parallel
 *  on turn 1, then everyone passes. Returns the manager + the recorded evidence. */
function fanOutManager(goals: string[], parallelMax: number, opts?: { throwOn?: string }) {
  const { bodies, moves } = trackingBodies();
  const said: { from: string; text: string }[] = [];
  let inFlight = 0;
  let peak = 0;
  const ran: string[] = [];
  const workClient: WorkClient = async (req) => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await delay(10); // hold the slot so concurrency actually overlaps
    inFlight--;
    ran.push(req.goal);
    if (opts?.throwOn && req.goal === opts.throwOn) throw new Error('harness caído en esta tarea');
    return { summary: `hecho: ${req.goal}`, files: [req.goal.split(' ').pop() ?? 'x'], stopReason: 'end_turn' };
  };
  let delegated = false;
  const engine: TurnEngine = async (agent, _t, mode) => {
    if (mode === 'conclude') return { text: 'fin', toolCalls: [] };
    if (agent.key === lead.key && !delegated) {
      delegated = true;
      return { text: null, toolCalls: [{ name: 'delegate_parallel', args: { tasks: goals } }] };
    }
    return { text: '[PASS]', toolCalls: [] };
  };
  const cm = new ConversationManager({
    roster: PAR_ROSTER,
    bodies,
    broadcastChat: (_z, from, text) => said.push({ from, text }),
    log: () => {},
    turnEngine: engine,
    workClient,
    workModel: 'vllm/test',
    zoneWorkspace: (z) => `/ws/${z}`,
    workZone: 'desks',
    parallelEnabled: true,
    parallelMax,
    turnDelayMs: 0,
  });
  return { cm, said, moves, peakOf: () => peak, ran };
}

async function scenarioFanOut(): Promise<void> {
  const goals = ['crear a.html', 'crear b.html', 'crear c.html', 'crear d.html'];
  const { cm, said, moves, peakOf, ran } = fanOutManager(goals, 2);
  cm.seed('lobby', 'reparte el trabajo', 'Albert');
  await cm.settled();

  assert(peakOf() === 2, `fan-out ran CONCURRENTLY, capped at parallelMax=2 (peaked ${peakOf()})`);
  assert(ran.length === 4, `all 4 tasks ran (got ${ran.length})`);
  // Results reach the transcript in ASSIGNMENT ORDER (no interleaved concurrent chat).
  const workLines = said.filter((s) => s.text.startsWith('hecho:')).map((s) => s.text);
  assert(
    workLines.length === 4 &&
      workLines[0].includes('a.html') &&
      workLines[1].includes('b.html') &&
      workLines[2].includes('c.html') &&
      workLines[3].includes('d.html'),
    'the 4 results are appended in assignment order (barrier, serial reading order)',
  );
  // The worker bodies walked INTO the project room (desks) during the fan-out.
  const workers = PARALLEL_WORKERS.concat(ROSTER.filter((a) => a.role === 'worker'));
  assert(workers.some((w) => moves.get(w.key)!.includes('desks')), 'worker bodies walked to the project during the fan-out');
  console.log('  ✓ fan-out: N tasks concurrent (capped), results ordered at the barrier, bodies go to work');
}

async function scenarioDegrade(): Promise<void> {
  const goals = ['crear a.html', 'crear b.html', 'crear c.html'];
  const { cm, said } = fanOutManager(goals, 3, { throwOn: 'crear b.html' });
  cm.seed('lobby', 'reparte', 'Albert');
  await cm.settled();
  const lines = said.filter((s) => s.text.startsWith('hecho:') || s.text.includes('No he podido completar mi parte'));
  assert(lines.length === 3, `all 3 slots produced a line (2 ok + 1 degraded), got ${lines.length}`);
  assert(lines.some((l) => l.text.includes('No he podido completar mi parte')), 'the failed task degraded to a note, batch survived');
  assert(lines.filter((l) => l.text.startsWith('hecho:')).length === 2, 'the other two tasks still delivered');
  console.log('  ✓ degrade: one task throws → its slot degrades to a note, the batch still returns the rest');
}

async function scenarioLearningsMemory(): Promise<void> {
  // A recording engine captures the injected context; the snapshot carries LEARNINGS.md.
  const seen: (string | null | undefined)[] = [];
  const engine: TurnEngine = async (_a, _t, mode, context) => {
    if (mode === 'conclude') return { text: 'fin', toolCalls: [] };
    seen.push(context);
    return { text: '[PASS]', toolCalls: [] };
  };
  const readWorkspace = async (): Promise<WorkspaceSnapshot> => ({
    files: ['index.html', 'LEARNINGS.md'],
    plan: '- [x] todo hecho',
    learnings: '- el verde corporativo es #007A3D\n- enlazar cada facultad con href relativo',
  });
  const { bodies } = trackingBodies();
  const cm = new ConversationManager({
    roster: PAR_ROSTER,
    bodies,
    broadcastChat: () => {},
    log: () => {},
    turnEngine: engine,
    readWorkspace,
    parallelEnabled: true,
    turnDelayMs: 0,
  });
  cm.seed('lobby', 'contexto con memoria', 'Albert');
  await cm.settled();
  const ctx = seen.find((c) => typeof c === 'string' && c.includes('LEARNINGS.md'));
  assert(!!ctx, 'the snapshot injects LEARNINGS.md into a live turn (cross-iteration memory)');
  assert(ctx!.includes('#007A3D'), 'the learnings CONTENT is present in the injected context');
  console.log('  ✓ memory: LEARNINGS.md rides the snapshot into context (artifacts, not model memory)');
}

async function scenarioOptOut(): Promise<void> {
  // parallelEnabled=false ⇒ a delegate_parallel call is NOT a fan-out (no batch runs). The
  // round still converges. (The tool wouldn't even be offered live; here we force the call.)
  const { bodies } = trackingBodies();
  let workCalls = 0;
  const workClient: WorkClient = async (req) => {
    workCalls++;
    return { summary: 'x', files: [], stopReason: 'end_turn' };
  };
  let tried = false;
  const engine: TurnEngine = async (agent, _t, mode) => {
    if (mode === 'conclude') return { text: 'fin', toolCalls: [] };
    if (agent.key === lead.key && !tried) {
      tried = true;
      return { text: null, toolCalls: [{ name: 'delegate_parallel', args: { tasks: ['crear a.html', 'crear b.html'] } }] };
    }
    return { text: '[PASS]', toolCalls: [] };
  };
  const cm = new ConversationManager({
    roster: PAR_ROSTER,
    bodies,
    broadcastChat: () => {},
    log: () => {},
    turnEngine: engine,
    workClient,
    zoneWorkspace: (z) => `/ws/${z}`,
    parallelEnabled: false, // OFF
    turnDelayMs: 0,
  });
  cm.seed('lobby', 'sin paralelo', 'Albert');
  await cm.settled();
  assert(workCalls === 0, 'with the feature off, a delegate call runs NO fan-out (F10-serial)');
  console.log('  ✓ opt-out: parallelEnabled=false ⇒ delegate_parallel is inert, round is F10-serial');
}

async function main(): Promise<void> {
  console.log('F11 probe — orchestrated parallel sprint (fan-out + barrier + memory)');
  await scenarioPool();
  await scenarioFanOut();
  await scenarioDegrade();
  await scenarioLearningsMemory();
  await scenarioOptOut();
  console.log(`\n✅ F11 probe passed (${checks} assertions)`);
}

main().catch((err) => {
  console.error(`\n❌ ${err.message}`);
  process.exit(1);
});
