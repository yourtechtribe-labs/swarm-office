/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  F10.probe — deterministic validation of the generative office (project rooms)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Zero LLM / zero fs / zero network. Four halves:
 *   A) REGISTRY (pure) — safeSlug, lead-only guard, the project cap, id collisions, and
 *      archive-frees-the-slot (a reopened slot is reused, not appended past the cap).
 *   B) OPEN + WORK + CHOREOGRAPHY — a real ConversationManager on a scripted engine: the
 *      LEAD calls open_project, the manager flips the active project zone, and the WORKER's
 *      following do_work writes into the NEW room's workspace with the body walking THERE.
 *   C) LEAD-ONLY + ARCHIVE — a non-lead open_project is rejected (no flip); archiving the
 *      active project falls the focus back to the home repo.
 *   D) OPT-OUT — with no injected openProject the tool is inert: an open_project call
 *      changes nothing and the round behaves exactly as F9 (feature is opt-in).
 *
 * Run: `cd server && npx tsx src/agents/F10.probe.ts`
 */

import { ConversationManager, type TurnEngine } from '../rooms/ConversationManager';
import { ProjectRegistry, safeSlug } from '../rooms/projects';
import { MAX_PROJECTS } from '../rooms/zones';
import type { AgentBody } from '../rooms/tools';
import type { WorkClient, WorkRequest } from '../rooms/workClient';
import { ROSTER } from './roster';

let checks = 0;
function assert(cond: boolean, msg: string): void {
  checks++;
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
}

const lead = ROSTER.find((a) => a.role === 'lead')!;
const worker = ROSTER.find((a) => a.role === 'worker')!;

/** Body stub that RECORDS zone movements (the choreography evidence), same shape as F9's. */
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

/** The office's impure open-project wrapper, minus fs/broadcast: validate+allocate via a
 *  registry, return the new zone id or the rejection note (exactly what OfficeRoom injects). */
function openProjectVia(reg: ProjectRegistry) {
  return (name: string, brief: string, byRole: string): { zone: string } | { error: string } => {
    const res = reg.openProject(name, brief, byRole);
    return 'error' in res ? res : { zone: res.zone.id };
  };
}

function scenarioRegistryPure(): void {
  // Slug: accents fold, spaces/punctuation → hyphens, prefix + clamp, junk → ''.
  assert(safeSlug('Landing UAB') === 'proj-landing-uab', 'slug lowercases + hyphenates');
  assert(safeSlug('Investigación & Más!!') === 'proj-investigacion-mas', 'slug folds accents + collapses punctuation');
  assert(safeSlug('../../etc/passwd') === 'proj-etc-passwd', 'slug neutralizes traversal to a plain id');
  assert(safeSlug('   ') === '', 'all-whitespace name → no id (caller rejects)');

  const reg = new ProjectRegistry();
  // Base zones are live; project ids don't collide with them.
  assert(reg.has('desks') && reg.has('lobby'), 'base zones are in the live set');
  assert(!reg.has('proj-x'), 'no project rooms yet');

  // Lead-only.
  assert('error' in reg.openProject('P', 'b', 'worker'), 'a worker cannot open a project');
  const r1 = reg.openProject('Landing UAB', 'web', 'lead');
  assert('zone' in r1 && r1.zone.id === 'proj-landing-uab', 'lead opens a project with the slugged id');
  assert(reg.has('proj-landing-uab'), 'the new room is live (servable/renderable)');
  assert('error' in reg.openProject('Landing UAB', 'again', 'lead'), 'duplicate id is rejected');

  // Cap: fill to MAX_PROJECTS, the next open is refused (no zone created).
  let opened = 1; // already opened one above
  while (opened < MAX_PROJECTS) {
    const r = reg.openProject(`Proyecto ${opened}`, 'b', 'lead');
    assert('zone' in r, `open within cap #${opened + 1}`);
    opened++;
  }
  const over = reg.openProject('Uno de más', 'b', 'lead');
  assert('error' in over && /llena/.test(over.error), 'opening past the cap is refused (office full)');

  // Archive frees the slot: after removing one, a new open succeeds again.
  assert(reg.archiveProject('proj-landing-uab')?.id === 'proj-landing-uab', 'archive returns the removed zone');
  assert(!reg.has('proj-landing-uab'), 'the archived room is gone from the live set');
  assert('zone' in reg.openProject('Otro más', 'b', 'lead'), 'a freed slot can be reused (not appended past cap)');
  assert(reg.archiveProject('desks') === null, 'a BASE zone can never be archived');
  console.log('  ✓ registry: slug safety, lead-only, cap, id collisions, archive frees the slot');
}

async function scenarioOpenAndWork(): Promise<void> {
  const reg = new ProjectRegistry();
  const { bodies, moves } = trackingBodies();
  let duringWorkZone = '';
  let lastReq: WorkRequest | null = null;
  const workClient: WorkClient = async (req) => {
    lastReq = req;
    duringWorkZone = bodies.get(worker.key)!.currentZone;
    return { summary: 'Hecho.', files: ['index.html'], stopReason: 'end_turn' };
  };
  // Engine: the LEAD opens a room once, then the WORKER does one do_work; everyone else PASSes.
  let opened = false;
  let worked = false;
  const engine: TurnEngine = async (agent, _t, mode) => {
    if (mode === 'conclude') return { text: 'fin', toolCalls: [] };
    if (agent.key === lead.key && !opened) {
      opened = true;
      return { text: null, toolCalls: [{ name: 'open_project', args: { name: 'Landing UAB', brief: 'web verde' } }] };
    }
    if (agent.key === worker.key && !worked) {
      worked = true;
      return { text: null, toolCalls: [{ name: 'do_work', args: { goal: 'crear index.html' } }] };
    }
    return { text: '[PASS]', toolCalls: [] };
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
    openProject: openProjectVia(reg),
    turnDelayMs: 0,
  });
  cm.seed('lobby', 'arrancamos un proyecto', 'Albert');
  await cm.settled();

  assert(reg.has('proj-landing-uab'), 'open_project created the project room');
  assert(cm.workspaceZone === 'proj-landing-uab', 'the active project flipped to the new room');
  assert(lastReq!.workspace === '/ws/proj-landing-uab', 'do_work AFTER the open writes into the PROJECT workspace');
  assert(duringWorkZone === 'proj-landing-uab', 'the worker body is INSIDE the project room during do_work');
  assert(moves.get(worker.key)!.includes('proj-landing-uab'), 'the body walked into the project room');
  console.log('  ✓ open+work: lead opens a room, the active project flips, work + body go THERE');
}

async function scenarioLeadOnlyAndArchive(): Promise<void> {
  const reg = new ProjectRegistry();
  // A WORKER tries to open a project → rejected, active zone stays home.
  let tried = false;
  const engine: TurnEngine = async (agent, _t, mode) => {
    if (mode === 'conclude') return { text: 'fin', toolCalls: [] };
    if (agent.key === worker.key && !tried) {
      tried = true;
      return { text: null, toolCalls: [{ name: 'open_project', args: { name: 'No permitido', brief: 'x' } }] };
    }
    return { text: '[PASS]', toolCalls: [] };
  };
  const cm = new ConversationManager({
    roster: ROSTER,
    bodies: trackingBodies().bodies,
    broadcastChat: () => {},
    log: () => {},
    turnEngine: engine,
    zoneWorkspace: (z) => `/ws/${z}`,
    workZone: 'desks',
    openProject: openProjectVia(reg),
    turnDelayMs: 0,
  });
  cm.seed('lobby', 'intento indebido', 'Albert');
  await cm.settled();
  assert(!reg.has('proj-no-permitido'), 'a worker open_project creates NO room');
  assert(cm.workspaceZone === 'desks', 'the active project stays home after a rejected open');

  // Archive of the ACTIVE project falls focus back to home (manager side of /archive): drive
  // a lead open through a one-shot round to activate a room, then call the archive hook.
  const reg3 = new ProjectRegistry();
  let once = false;
  const cm3 = new ConversationManager({
    roster: ROSTER,
    bodies: trackingBodies().bodies,
    broadcastChat: () => {},
    log: () => {},
    turnEngine: async (agent, _t, mode) => {
      if (mode === 'conclude') return { text: 'fin', toolCalls: [] };
      if (agent.key === lead.key && !once) {
        once = true;
        return { text: null, toolCalls: [{ name: 'open_project', args: { name: 'Demo', brief: 'b' } }] };
      }
      return { text: '[PASS]', toolCalls: [] };
    },
    workZone: 'desks',
    openProject: openProjectVia(reg3),
    turnDelayMs: 0,
  });
  cm3.seed('lobby', 'abrir demo', 'Albert');
  await cm3.settled();
  assert(cm3.workspaceZone === 'proj-demo', 'setup: active project is the opened room');
  cm3.onZoneArchived('proj-demo'); // the room's /archive handler calls this
  assert(cm3.workspaceZone === 'desks', 'archiving the ACTIVE project resets focus to the home repo');
  console.log('  ✓ lead-only + archive: worker open rejected; archiving the active room falls back home');
}

async function scenarioOptOut(): Promise<void> {
  // No injected openProject ⇒ the tool is inert. An open_project call must change nothing
  // (no flip, no crash) and the round converges exactly as F9 would.
  let tried = false;
  const engine: TurnEngine = async (agent, _t, mode) => {
    if (mode === 'conclude') return { text: 'fin', toolCalls: [] };
    if (agent.key === lead.key && !tried) {
      tried = true;
      return { text: null, toolCalls: [{ name: 'open_project', args: { name: 'Ignórame', brief: 'x' } }] };
    }
    return { text: '[PASS]', toolCalls: [] };
  };
  const cm = new ConversationManager({
    roster: ROSTER,
    bodies: trackingBodies().bodies,
    broadcastChat: () => {},
    log: () => {},
    turnEngine: engine,
    zoneWorkspace: (z) => `/ws/${z}`,
    workZone: 'desks',
    // openProject intentionally absent (feature off)
    turnDelayMs: 0,
  });
  cm.seed('lobby', 'sin proyectos', 'Albert');
  await cm.settled();
  assert(cm.workspaceZone === 'desks', 'with the feature off, open_project is inert (active stays home)');
  console.log('  ✓ opt-out: no injected action ⇒ open_project changes nothing, round is F9-identical');
}

async function main(): Promise<void> {
  console.log('F10 probe — generative office (project rooms on demand)');
  scenarioRegistryPure();
  await scenarioOpenAndWork();
  await scenarioLeadOnlyAndArchive();
  await scenarioOptOut();
  console.log(`\n✅ F10 probe passed (${checks} assertions)`);
}

main().catch((err) => {
  console.error(`\n❌ ${err.message}`);
  process.exit(1);
});
