/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  F7.probe — deterministic validation of agent teams (roles + stigmergy read-side)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Same idiom as F4/F5/F6: a tsx script with an injected engine AND an injected
 * `readWorkspace` stub, so the whole team flow runs with NO harness and NO LLM. Asserts:
 *   1. staffing + order — the roster staffs all three roles and the LEAD goes first
 *      (roster order IS turn order; the lead's first turn is when PLAN.md gets made).
 *   2. snapshot reaches the engine — every turn's `context` carries the board (file
 *      list + PLAN.md content), fetched FRESH per turn (a mid-round change shows up).
 *   3. degradation — a THROWING reader injects the "no disponible" marker and the
 *      round completes anyway (a harness blip never aborts a turn — AC-6).
 *   4. absent reader — no `readWorkspace` ⇒ context is null on every turn: byte-identical
 *      F5 behavior (AC-5).
 *   5. bounds — an oversized plan is clipped with the truncation marker; an oversized
 *      file list is capped with a "+N más" tail (bounded prompt cost).
 *   6. scripted role flavor — the default off-VPN engine speaks as "Name (role): …" and
 *      still converges after SCRIPTED_LINES (the F2-ported contract is preserved).
 *
 * Run: `cd server && npx tsx src/agents/F7.probe.ts`
 */

import { ConversationManager, type TurnEngine, type WorkspaceSnapshot } from '../rooms/ConversationManager';
import type { AgentBody } from '../rooms/tools';
import { ROSTER } from './roster';

let checks = 0;
function assert(cond: boolean, msg: string): void {
  checks++;
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
}

function lobbyBodies(): Map<string, AgentBody> {
  const m = new Map<string, AgentBody>();
  for (const a of ROSTER) m.set(a.key, { key: a.key, currentZone: 'lobby', moveToZone: () => true, returnHome: () => {} });
  return m;
}

/** Engine that RECORDS what it was handed (who + context) and PASSes from turn N on,
 *  so each scenario converges deterministically. */
function recordingEngine(speakTurns: number, seen: { key: string; context: string | null }[]): TurnEngine {
  let turn = 0;
  return async (agent, _t, mode, context) => {
    if (mode === 'conclude') return { text: 'Decidimos: equipo probado.', toolCalls: [] };
    turn++;
    seen.push({ key: agent.key, context: context ?? null });
    return turn <= speakTurns ? { text: `línea ${turn}`, toolCalls: [] } : { text: '[PASS]', toolCalls: [] };
  };
}

async function scenarioStaffingAndSnapshot(): Promise<void> {
  // 1 — the roster itself: all three roles staffed, lead first (turn order = plan-first).
  assert(ROSTER.length >= 3, 'roster staffs a full team (≥3)');
  assert(ROSTER[0].role === 'lead', 'the FIRST roster entry is the lead (plans on turn 1)');
  assert(new Set(ROSTER.map((a) => a.role)).size === 3, 'all three roles are staffed');

  // 2 — the snapshot is fetched FRESH per turn and reaches the engine as `context`.
  const seen: { key: string; context: string | null }[] = [];
  let reads = 0;
  const readWorkspace = async (): Promise<WorkspaceSnapshot> => {
    reads++;
    // The board CHANGES mid-round (read #2 onward shows a ticked task) — the engine
    // must see the fresh state, or workers would re-pick done tasks.
    return { files: ['PLAN.md', 'fib.py'], plan: reads === 1 ? '- [ ] tarea A' : '- [x] tarea A', learnings: null };
  };
  const cm = new ConversationManager({
    roster: ROSTER, bodies: lobbyBodies(),
    broadcastChat: () => {}, log: () => {},
    turnEngine: recordingEngine(2, seen), readWorkspace, turnDelayMs: 0,
  });
  cm.seed('lobby', 'haced un plan', 'Albert');
  await cm.settled();

  assert(seen[0].key === ROSTER[0].key, 'the lead takes the first turn');
  assert(reads >= seen.length, 'the board is read (at least) once per turn');
  assert(!!seen[0].context && /PLAN\.md, fib\.py|PLAN\.md.*fib\.py/.test(seen[0].context), 'turn 1 context lists the files');
  assert(!!seen[0].context && seen[0].context.includes('- [ ] tarea A'), 'turn 1 context carries the plan content');
  assert(!!seen[1].context && seen[1].context.includes('- [x] tarea A'), 'turn 2 sees the FRESH board (task ticked)');
  assert(!!seen[0].context && /no confiable/.test(seen[0].context), 'the snapshot block restates the untrusted-content stance');
  console.log('  ✓ staffing: lead-first roster, 3 roles; snapshot fresh per turn reaches the engine');
}

async function scenarioReaderFails(): Promise<void> {
  const seen: { key: string; context: string | null }[] = [];
  const logs: string[] = [];
  const cm = new ConversationManager({
    roster: ROSTER, bodies: lobbyBodies(),
    broadcastChat: () => {}, log: (_l, t) => logs.push(t),
    turnEngine: recordingEngine(1, seen),
    readWorkspace: async () => { throw new Error('harness caído'); },
    turnDelayMs: 0,
  });
  cm.seed('lobby', 'tema', 'Albert');
  await cm.settled();
  assert(seen.every((s) => !!s.context && /no disponible/.test(s.context)), 'a failed read injects the degradation marker');
  assert(logs.some((t) => /snapshot del workspace falló/.test(t)), 'the failure is logged as a warning');
  assert(!cm.isRunning, 'the round completes despite the broken reader (never aborts)');
  console.log('  ✓ degradation: reader throws → marker injected, round completes');
}

async function scenarioNoReader(): Promise<void> {
  const seen: { key: string; context: string | null }[] = [];
  const cm = new ConversationManager({
    roster: ROSTER, bodies: lobbyBodies(),
    broadcastChat: () => {}, log: () => {},
    turnEngine: recordingEngine(1, seen), turnDelayMs: 0, // NO readWorkspace
  });
  cm.seed('lobby', 'tema', 'Albert');
  await cm.settled();
  assert(seen.every((s) => s.context === null), 'no reader ⇒ no snapshot block (F5-identical turns)');
  console.log('  ✓ no-reader: context is null on every turn (AC-5)');
}

async function scenarioBounds(): Promise<void> {
  const seen: { key: string; context: string | null }[] = [];
  const bigPlan = '- [ ] x\n'.repeat(1000);            // ≫ PLAN_SNAPSHOT_MAX (4000 chars)
  const manyFiles = Array.from({ length: 80 }, (_, i) => `f${i}.txt`); // > 50-file cap
  const cm = new ConversationManager({
    roster: ROSTER, bodies: lobbyBodies(),
    broadcastChat: () => {}, log: () => {},
    turnEngine: recordingEngine(1, seen),
    readWorkspace: async () => ({ files: manyFiles, plan: bigPlan, learnings: null }),
    turnDelayMs: 0,
  });
  cm.seed('lobby', 'tema', 'Albert');
  await cm.settled();
  const ctx = seen[0].context ?? '';
  assert(/\[\.\.\.plan truncado\.\.\.\]/.test(ctx), 'an oversized plan carries the truncation marker');
  assert(ctx.length < bigPlan.length, 'the rendered block is smaller than the raw plan (clipped)');
  assert(/\+30 más/.test(ctx), 'an oversized file list is capped with the "+N más" tail');
  console.log('  ✓ bounds: plan clipped with marker, file list capped (+N más)');
}

async function scenarioScriptedRoleFlavor(): Promise<void> {
  // No turnEngine injected + gateway unconfigured in the probe env ⇒ the manager picks
  // the SCRIPTED engine — the off-VPN runtime path. It must speak with the role suffix
  // and still converge after SCRIPTED_LINES (the deterministic F2-ported contract).
  const lines: { from: string; text: string }[] = [];
  const cm = new ConversationManager({
    roster: ROSTER, bodies: lobbyBodies(),
    broadcastChat: (_z, from, text) => lines.push({ from, text }),
    log: () => {}, turnDelayMs: 0,
  });
  cm.seed('lobby', 'tema scripted', 'Albert');
  await cm.settled();
  assert(lines.some((l) => /Seneca \(lead\):/.test(l.text)), 'scripted lines carry the role flavor');
  assert(!cm.isRunning, 'the scripted round converges');
  console.log('  ✓ scripted: role-flavored canned lines, same convergence');
}

async function main(): Promise<void> {
  console.log('F7 probe — agent teams (roles + workspace snapshot)');
  await scenarioStaffingAndSnapshot();
  await scenarioReaderFails();
  await scenarioNoReader();
  await scenarioBounds();
  await scenarioScriptedRoleFlavor();
  console.log(`\n✅ F7 probe passed (${checks} assertions)`);
}

main().catch((err) => {
  console.error(`\n❌ ${err.message}`);
  process.exit(1);
});
