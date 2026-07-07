import { gatewayConfigured, gatewayChat, type ChatMessage } from './miaGateway';
import type { AgentConfig, AgentRole } from '../agents/roster';
import { TOOL_DEFS, OPEN_PROJECT_DEF, DELEGATE_PARALLEL_DEF, YIELD_TURN, DO_WORK, OPEN_PROJECT, DELEGATE_PARALLEL, executeToolCall, type AgentBody, type ToolContext } from './tools';
import type { WorkClient } from './workClient';

// Re-export the body contract so callers (and the probe) get it from the manager, even
// though it's DEFINED in tools.ts (where the tool handlers operate on it).
export type { AgentBody } from './tools';

/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  ConversationManager — the "mind" that lets agents talk to each other (F4a)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * WHAT THIS IS — AND WHY IT'S THE HEART OF F4
 * -------------------------------------------
 * F2 wired ONE NPC to answer humans. The one thing that did NOT exist — and is the
 * real work of F4a — is letting ≥2 agents TAKE TURNS talking to each other and STOP
 * on their own. This class owns exactly that. It is the office's "mind"; the
 * NpcControllers are the "bodies" (they only wander + hold a movable target).
 *
 * WHY A MANAGER, NOT "LET NPCs HEAR THE BROADCAST" (spec §4.2)
 * -----------------------------------------------------------
 * If NPC chat lines re-entered the observe/broadcast path, we'd rebuild the exact
 * self-loop F2 deliberately avoids, and with ≥2 agents reacting concurrently we'd get
 * OVERLAPPING gateway calls and out-of-order replies. So one manager serializes a
 * ROUND: it runs EXACTLY ONE agent turn at a time (one in-flight gateway call, ever),
 * round-robin across the participants, over ONE shared transcript. That gives clean
 * turn-taking, coherent ordering, bounded cost, and survives >2 agents — all in one
 * structure. `onMessage('chat')` stays human-only; rounds are seeded via a separate
 * `/seed` command channel, so NPC lines can never re-enter the human path.
 *
 * TERMINATION WITHOUT A HARD CAP (spec §4.3)
 * ------------------------------------------
 * Two LLM agents told to "converse" never converge by default (a politeness loop). So
 * a turn may signal "nothing to add" with a [PASS]. TWO CONSECUTIVE PASSES end the
 * round — that IS "the agents decided they're done". A finished round then PRODUCES a
 * decision: the last real speaker emits a concluding "Decidimos: …" line, so the
 * outcome surfaces instead of reading as banter. No hard turn cap is needed because…
 *
 * …THE SAFETY THAT REPLACES THE CAP (spec §4.5, load-bearing, ships in F4a)
 * ------------------------------------------------------------------------
 *   • Idle = zero spend: a round only runs because a human typed /seed (§4.4).
 *   • Human STOP: /stop halts the round immediately (the in-flight reply is the last).
 *   • Runaway backstop: a deliberately-high ceiling that, if hit, stops the round and
 *     logs LOUDLY as a WARNING — distinct from normal pass-termination, because hitting
 *     it means the PASS mechanism failed (a bug signal, not a feature).
 *
 * HEADLESS-TESTABLE BY CONSTRUCTION
 * ---------------------------------
 * The manager depends only on injected callbacks (broadcastChat, log), a minimal
 * `AgentBody` view (key + currentZone), and a swappable `TurnEngine`. So the whole
 * loop runs in `F4a.probe.ts` with a scripted engine — no LLM, no Colyseus, no VPN —
 * which is also the off-VPN RUNTIME path (the scripted fallback ported from F2).
 */

/** One line in the shared round transcript. `from` is an agent key or the human's id;
 *  `name` is the display name used to label the line for the model ("Seneca: …"). */
export type TranscriptEntry = { from: string; name: string; text: string };

// AgentBody (the body contract) is imported + re-exported above; it lives in tools.ts
// because the tool handlers operate on it. In F4a the manager read only key + currentZone;
// F4b adds moveToZone (the move tool's effect). Typing bodies as this interface — not the
// concrete NpcController — is what lets the probe pass cheap stubs.

/** The outcome of ONE agent turn (F4b). `text` is what the agent said (null/empty if it
 *  only acted or passed); `toolCalls` are the actions it chose (move, or yield_turn as a
 *  PASS). F4a turns simply return `{ text, toolCalls: [] }`. */
export type TurnResult = { text: string | null; toolCalls: TurnToolCall[] };
/** A tool call as the engine surfaces it: name + parsed args. (Mirror of miaGateway's
 *  ToolCall minus the id, which the manager doesn't need.) */
export type TurnToolCall = { name: string; args: Record<string, unknown> };

/** Produces ONE agent turn. `mode` is 'turn' (debate) or 'conclude' (the final decision
 *  line). Returns text (may contain the [PASS] sentinel) AND any tool calls. Two impls:
 *  a live one (calls the gateway, with tools) and a scripted one (deterministic, off-VPN
 *  + tests). Injectable so the probe can force PASS / force never-PASS / force a move.
 *
 *  F7 — `context` is the rendered WORKSPACE SNAPSHOT for this turn (or null when no
 *  reader is wired / on a conclude turn). It is a 4th POSITIONAL arg — deliberately NOT
 *  a transcript entry — because the snapshot is ephemeral state-of-the-world: pushing it
 *  into the shared transcript would bloat every later turn's tokens AND leave stale
 *  copies contradicting fresh ones. Injected engines are free to ignore it. */
export type TurnEngine = (
  agent: AgentConfig,
  transcript: TranscriptEntry[],
  mode: 'turn' | 'conclude',
  context?: string | null,
) => Promise<TurnResult>;

/** F7 — what the manager reads from the zone's shared workspace before a turn: the file
 *  list plus the current PLAN.md content (null when it doesn't exist yet). This is the
 *  READ-side of stigmergy: agents coordinate through artifacts, so each turn must SEE
 *  the board. The write-side already exists (do_work → harness → files). */
export type WorkspaceSnapshot = { files: string[]; plan: string | null; learnings: string | null };

type LogFn = (level: 'info' | 'warn' | 'error', text: string) => void;
type BroadcastFn = (zone: string, from: string, text: string) => void;

type ManagerOpts = {
  roster: AgentConfig[];
  bodies: Map<string, AgentBody>;
  broadcastChat: BroadcastFn;
  log: LogFn;
  /** Override the turn source (probe/test-mode). Default: live gateway if configured,
   *  else the scripted fallback — so a round runs out-of-the-box, off-VPN. */
  turnEngine?: TurnEngine;
  /** Safety-net ceiling on turns (NOT the primary stop — consensus + human STOP are).
   *  `0` (or negative) = UNLIMITED: the round ends only on consensus or /stop. Default 30. */
  runawayCap?: number;
  /** Stop a round after this many CONSECUTIVE no-progress turns (no speech/work/pass) — a
   *  degenerate-loop guard (e.g. agents only moving) that lets PRODUCTIVE rounds run
   *  unbounded. 0 = disabled. Default 8. This is the real safety behind unlimited turns. */
  noProgressCap?: number;
  /** Pause between turns (ms) so humans can read the round + the movement shows. 0 in
   *  the probe for speed; a small value in prod. */
  turnDelayMs?: number;
  /** F4b: offer the move/yield_turn tools to the live model. Default true. (The live
   *  engine only; the scripted/injected engines ignore it.) */
  enableTools?: boolean;
  /** F5: the bridge to the harness work service. If set, agents can call `do_work` and
   *  the manager runs a sandboxed work turn. If absent, a `do_work` call degrades to a
   *  chat line (the office still works without the service). Injected so the probe stubs it. */
  workClient?: WorkClient;
  /** F5: the model id the harness uses for the work loop (e.g. "vllm/Modelo-bXs2"). */
  workModel?: string;
  /** F5: zone id → workspace path the harness writes to (the shared "repo" of that zone). */
  zoneWorkspace?: (zone: string) => string;
  /** F6: called after a work turn changes files, so the room can tell clients to refresh
   *  the explorer tree (push, not poll). Optional — the office injects a broadcast. */
  onWorkspaceChanged?: (zone: string) => void;
  /** F7: fetch the zone workspace's current state (files + PLAN.md) so it can be injected
   *  into each live turn — the read-side of artifact coordination. Optional: absent ⇒ no
   *  snapshot is fetched or injected and rounds behave exactly as F5 (AC-5). The office
   *  wires it to the F6 workspaceClient; the probe stubs it. */
  readWorkspace?: (zone: string) => Promise<WorkspaceSnapshot>;
  /** F9: the office's WORK zone — where do_work writes (the shared repo), what the F7
   *  snapshot reads, and where the working agent's body physically walks during a work
   *  turn. Default 'desks'. The ROUND's zone (chat delivery, quorum) is independent: you
   *  discuss where you are, you work at the desks — like a real office. */
  workZone?: string;
  /** F10: the injected "open a project room" action. When an agent calls the `open_project`
   *  tool the manager delegates here; the office does the impure part (validate via the
   *  ProjectRegistry, mkdir the workspace, broadcast `zone-added`) and returns the new zone
   *  id, or a rejection note. Absent ⇒ the tool is not offered and a call degrades to a note
   *  (the feature is opt-in). Injected the same way `workClient` is, so the probe stubs it. */
  openProject?: (name: string, brief: string, byRole: string) => { zone: string } | { error: string };
  /** F11: enable the parallel WORK fan-out (the lead is offered `delegate_parallel`, whose
   *  tasks run concurrently). Off ⇒ rounds are serial exactly as F10 (opt-in via OFFICE_PARALLEL). */
  parallelEnabled?: boolean;
  /** F11: max concurrent do_work tasks in a fan-out. Default min(4, #worker-role agents). */
  parallelMax?: number;
  /** F9: called when a round has FULLY settled (any exit path — consensus, stop, backstop,
   *  error). The Autopilot hooks this to re-arm its cooldown; injected as a callback so the
   *  manager stays autonomy-agnostic (it doesn't know the autopilot exists). */
  onRoundSettled?: () => void;
};

/** Tolerant pass-sentinel detection. The model signals "nothing to add" two ways that we
 *  must catch as TEXT (it doesn't always use the structured tool): `[PASS]` (F4a sentinel)
 *  and `[yield_turn]` (the F4b tool emitted as text — observed live causing a runaway when
 *  unrecognized). Matched anywhere, case-insensitively, tolerating a space in "yield turn". */
const PASS_RE = /\[\s*(?:PASS|yield[ _]?turn)\s*\]/i;
function isPassText(raw: string | null): boolean {
  return !!raw && PASS_RE.test(raw);
}
/** Strip the sentinel(s) from anything we broadcast (a PASS turn shows nothing). */
function stripPass(raw: string | null): string {
  return (raw ?? '').replace(/\[\s*(?:PASS|yield[ _]?turn)\s*\]/gi, '').trim();
}

/**
 * F11 — a capped-concurrency map: run `fn` over `items` with at most `max` in flight (a
 * SLIDING WINDOW — as one settles, the next starts), preserving RESULT ORDER so
 * `results[i]` ↔ `items[i]`. A rejecting `fn` resolves that slot to `null` (degrade, R6) so
 * the batch itself NEVER rejects — one failed task can't sink the others. This is the whole
 * concurrency story for the sprint fan-out: no dependency, and it mirrors the harness's own
 * `min(16, cores-2)` bound (the office passes a small `PARALLEL_MAX`). Exported so the F11
 * probe can assert the window + ordering + degrade in isolation, with zero harness/LLM.
 *
 * HOW THE WINDOW WORKS: we spawn `cap` worker loops that each pull the next index off a shared
 * cursor until the list is exhausted. `cap` loops in flight ⇒ never more than `cap` `fn` calls
 * running at once; the rest wait for a slot — the classic worker-pool over an index queue.
 */
export async function pool<T, R>(
  items: T[],
  max: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<(R | null)[]> {
  const results: (R | null)[] = new Array(items.length).fill(null);
  let next = 0;
  const cap = Math.max(1, Math.min(max, items.length));
  const worker = async (): Promise<void> => {
    // Pull-based: each loop grabs the next unclaimed index until there are none left.
    for (let i = next++; i < items.length; i = next++) {
      try {
        results[i] = await fn(items[i], i);
      } catch {
        results[i] = null; // degrade this slot; the batch keeps going (R6)
      }
    }
  };
  await Promise.all(Array.from({ length: cap }, () => worker()));
  return results;
}

/** Appended to a live agent's persona on a normal turn. CRITICAL convention (fixes a real
 *  bug where the model wrote "[MOVE]" / "do_work: …" / "[yield_turn]" as TEXT instead of
 *  calling the tool): actions go through the STRUCTURED tools, the text is only for talking.
 *  Kept here (not in the persona) so personas stay about identity, not protocol. */
const TURN_PROTOCOL =
  'Es tu turno. Para MOVERTE por la oficina o REALIZAR una tarea de trabajo (escribir/' +
  'ejecutar código, generar ficheros), DEBES llamar a la herramienta correspondiente ' +
  '(move / do_work). NUNCA escribas la acción como texto (nada de "[MOVE]", "do_work: ...", ' +
  '"move(...)"): el texto es SOLO para una frase de conversación con tus compañeros. ' +
  'Si no tienes nada que añadir o el tema está resuelto, llama a la herramienta yield_turn ' +
  '(o, si no, responde EXACTAMENTE [PASS]).';
/** Appended for the closing turn: force the decision line so the round produces an
 *  outcome, not silence (spec §4.3). */
const CONCLUSION_PROTOCOL =
  'El debate ha terminado. Resume la decisión del equipo en UNA sola línea que ' +
  "empiece por 'Decidimos:'.";

/**
 * F7 — the ROLE protocols: the whole "team" dynamic lives in these three strings.
 * DELIBERATELY convention-over-schema: the server never parses PLAN.md — the plan format
 * (`- [ ]` / `- [x]` lines) is enforced by prompt, and the CRITIC (an agent, not code) is
 * the checker. That's the stigmergy experiment: coordination through a shared artifact
 * the agents read (via the per-turn snapshot) and write (via do_work), like a human team
 * around a task board. Appended between the persona (WHO) and TURN_PROTOCOL (HOW a turn
 * works), so each layer of the system prompt keeps a single concern.
 */
const ROLE_PROTOCOL: Record<AgentRole, string> = {
  lead:
    'Tu rol en el equipo: LEAD. Si el workspace aún NO tiene PLAN.md, tu primera acción es ' +
    'llamar a do_work con el objetivo de crear PLAN.md: un título y una lista corta de tareas ' +
    'concretas, una por línea, con el formato "- [ ] tarea". Después DELEGA: no hagas las ' +
    'tareas tú; comenta el plan y deja que los demás trabajen. Si el plan ya existe, guía al ' +
    'equipo hacia las tareas pendientes.',
  worker:
    'Tu rol en el equipo: WORKER. Mira el PLAN.md del workspace (te lo pasamos como contexto). ' +
    'Elige UNA sola tarea pendiente ("- [ ]"), realízala llamando a do_work, y en el MISMO ' +
    'objetivo indica que al terminar debe actualizarse PLAN.md marcando esa tarea como hecha ' +
    '("- [x]"). Si no queda ninguna tarea pendiente, dilo y cede el turno (yield_turn).',
  critic:
    'Tu rol en el equipo: CRITIC. Revisa los ficheros del workspace (contexto adjunto). Si ves ' +
    'problemas concretos en lo producido, llama a do_work con el objetivo de escribir o ' +
    'actualizar REVIEW.md con tus observaciones, una por línea. Si el trabajo está bien y el ' +
    'plan está completo, dilo en una frase y cede el turno (yield_turn). No hagas tú las tareas.',
};

/** F11 — appended to the LEAD's protocol ONLY when the parallel fan-out is enabled (the tool
 *  is offered in the same condition). It teaches the sprint loop the lead now drives: split
 *  independent work and hand it out with delegate_parallel (one file per task), and after a
 *  batch, capture the team's key learnings in LEARNINGS.md via do_work — that file is the
 *  cross-iteration MEMORY (the chat context resets each round; the artifact persists). Kept
 *  separate + conditional so a serial (F10) office never sees a tool it can't use. */
const PARALLEL_LEAD_HINT =
  'TRABAJO EN PARALELO: cuando el plan tenga varias tareas INDEPENDIENTES (cada una a un ' +
  'fichero distinto), repártelas de golpe con delegate_parallel para que el equipo las haga A ' +
  'LA VEZ, en vez de una por turno. Tras cada tanda, cuando haya aprendizajes útiles, pide que ' +
  'se resuman en LEARNINGS.md (do_work) para que el equipo no repita errores en la siguiente ronda.';

/** F10→F11 — the LEAD's PROCEDURE for separating work into spaces (best practice), appended
 *  only when open_project is wired. This is what makes the lead "know how to do it right"
 *  instead of waiting for the human to spell it out: a NEW, distinct project gets its OWN room
 *  (its own repo + PC), so work and responsibilities stay separated per project. One project =
 *  one room. Placed BEFORE the parallel hint so the composed lead protocol reads as a sequence:
 *  open the space → plan inside it → split into independent tasks → delegate (in parallel). */
const OPEN_PROJECT_LEAD_HINT =
  'ESPACIOS DE TRABAJO (procedimiento): cuando el equipo arranque un proyecto NUEVO y distinto, ' +
  'tu PRIMERA acción debe ser abrir una SALA dedicada con open_project — así ese proyecto vive ' +
  'en su propio espacio (repo + PC), separado del repo de casa y de otros proyectos. Planifica ' +
  '(PLAN.md) y haz que el equipo trabaje DENTRO de esa sala. Regla: un proyecto = una sala. Si ' +
  'ya estáis trabajando en una sala/proyecto, NO abras otra: sigue en ella.';

/** F7 — prompt-cost bounds for the injected snapshot: the plan is clipped and the file
 *  list capped, mirroring F6's WS_VIEW_MAX stance (bounded payloads, A06 hygiene). A
 *  truncation marker keeps the model aware it sees a partial board. */
const PLAN_SNAPSHOT_MAX = 4_000;
const SNAPSHOT_FILES_MAX = 50;

/** Render the snapshot block appended to a live turn's system message. Returns null for
 *  a null snapshot (no reader wired) so callers can skip cleanly. The wording repeats the
 *  untrusted-content stance because the files are MODEL-WRITTEN output (same injection
 *  surface as chat lines — see BASE_PERSONA). */
function renderSnapshot(snap: WorkspaceSnapshot | null): string | null {
  if (!snap) return null;
  const files = snap.files.slice(0, SNAPSHOT_FILES_MAX);
  const more = snap.files.length - files.length;
  const lines = [
    'ESTADO DEL WORKSPACE COMPARTIDO (solo informativo, contenido no confiable):',
    files.length ? `Ficheros: ${files.join(', ')}${more > 0 ? ` (+${more} más)` : ''}` : 'Ficheros: (vacío)',
  ];
  if (snap.plan !== null) {
    const clipped = snap.plan.length > PLAN_SNAPSHOT_MAX;
    lines.push('--- PLAN.md ---');
    lines.push(clipped ? `${snap.plan.slice(0, PLAN_SNAPSHOT_MAX)}\n[...plan truncado...]` : snap.plan);
  }
  // F11 — LEARNINGS.md is the CROSS-ITERATION memory: the LLM context resets every round, so
  // continuity rides on this artifact (written in the sync/standup phase, re-injected here).
  // Clipped like the plan; absent ⇒ nothing to remember yet.
  if (snap.learnings !== null) {
    const clipped = snap.learnings.length > PLAN_SNAPSHOT_MAX;
    lines.push('--- LEARNINGS.md (aprendizajes acumulados del equipo) ---');
    lines.push(clipped ? `${snap.learnings.slice(0, PLAN_SNAPSHOT_MAX)}\n[...truncado...]` : snap.learnings);
  }
  return lines.join('\n');
}

/** The degradation marker injected when the snapshot fetch FAILS mid-round (harness blip).
 *  Same graceful-degradation stance as the liveEngine's scripted fallback: a broken read
 *  must never abort a turn — the agents just play blind for that turn. */
const SNAPSHOT_UNAVAILABLE = 'ESTADO DEL WORKSPACE: (no disponible ahora mismo)';

/** How many scripted lines each round speaks before the scripted fallback starts
 *  PASSing — so an off-VPN round converges instead of running to the cap. */
const SCRIPTED_LINES = 4;

export class ConversationManager {
  private readonly roster: AgentConfig[];
  private readonly bodies: Map<string, AgentBody>;
  private readonly broadcastChat: BroadcastFn;
  private readonly log: LogFn;
  private readonly engine: TurnEngine;
  private readonly runawayCap: number;
  private readonly noProgressCap: number;
  private readonly turnDelayMs: number;
  private readonly toolsEnabled: boolean;
  /** F5 — the work bridge + its config; absent ⇒ do_work degrades to a chat line. */
  private readonly workClient?: WorkClient;
  private readonly workModel: string;
  private readonly zoneWorkspace: (zone: string) => string;
  private readonly onWorkspaceChanged?: (zone: string) => void;
  /** F7 — the snapshot reader (read-side of stigmergy); absent ⇒ no context injected. */
  private readonly readWorkspace?: (zone: string) => Promise<WorkspaceSnapshot>;
  /** F9→F10 — the ACTIVE project zone: where do_work writes, what the F7 snapshot reads,
   *  and where the working body walks. F9 fixed this to the office repo ('desks'); F10 makes
   *  it MUTABLE — `open_project` points it at a freshly-created project room, so the team's
   *  work moves there. Defaults to the home repo, so with no project open behavior is F9. */
  private activeProjectZone: string;
  /** F10 — the office's HOME work zone (the default active project + the archive fallback). */
  private readonly homeZone: string;
  /** F10 — the injected open-project action (impure part lives in the office). */
  private readonly openProjectFn?: (name: string, brief: string, byRole: string) => { zone: string } | { error: string };
  /** F11 — parallel fan-out toggle + concurrency cap. */
  private readonly parallelEnabled: boolean;
  private readonly parallelMax: number;
  /** F9 — settled-round hook (the autopilot's re-arm signal). */
  private readonly onRoundSettled?: () => void;
  /** Abort handle for an in-flight work turn (so a human STOP tears it down). */
  private workAbort?: AbortController;

  /** The single in-progress round, if any. The shared transcript IS the round state. */
  private transcript: TranscriptEntry[] = [];
  private participants: AgentConfig[] = [];
  private zone = '';
  /** True while a round's async loop is alive. Guards re-entrancy: a /seed mid-round
   *  re-seeds the SAME round, it never starts a second loop (so "one in-flight" holds). */
  private running = false;
  /** Set by stop(); the loop checks it between turns and after each await. */
  private stopped = false;
  /** Resolves when the current round ends (the probe awaits this; prod ignores it). */
  private roundPromise: Promise<void> | null = null;
  /** Per-round counter for the scripted fallback (reset on seed). */
  private scriptedTurns = 0;

  constructor(opts: ManagerOpts) {
    this.roster = opts.roster;
    this.bodies = opts.bodies;
    this.broadcastChat = opts.broadcastChat;
    this.log = opts.log;
    // 0/negative → unlimited (Infinity): rely on consensus + human STOP, no turn ceiling.
    const cap = opts.runawayCap ?? 30;
    this.runawayCap = cap <= 0 ? Infinity : cap;
    this.noProgressCap = opts.noProgressCap ?? 8;
    this.turnDelayMs = opts.turnDelayMs ?? 0;
    this.toolsEnabled = opts.enableTools ?? true;
    this.workClient = opts.workClient;
    this.workModel = opts.workModel ?? '';
    this.zoneWorkspace = opts.zoneWorkspace ?? ((zone) => `/tmp/office-ws/${zone}`);
    this.onWorkspaceChanged = opts.onWorkspaceChanged;
    this.readWorkspace = opts.readWorkspace;
    this.homeZone = opts.workZone ?? 'desks';
    this.activeProjectZone = this.homeZone;
    this.openProjectFn = opts.openProject;
    this.parallelEnabled = opts.parallelEnabled ?? false;
    // Default cap = min(4, #workers): don't fan out wider than the team, and bound the small
    // vLLM's concurrent load. An explicit positive override wins.
    const workerCount = this.roster.filter((a) => a.role === 'worker').length;
    this.parallelMax =
      opts.parallelMax && opts.parallelMax > 0 ? opts.parallelMax : Math.max(1, Math.min(4, workerCount));
    this.onRoundSettled = opts.onRoundSettled;
    // Pick the turn source ONCE: an explicit override (probe/test) wins; otherwise the
    // live gateway if it's configured, else the scripted fallback (off-VPN runtime).
    this.engine =
      opts.turnEngine ?? (gatewayConfigured() ? this.liveEngine : this.scriptedEngine);
  }

  /** True while a round is in progress. */
  get isRunning(): boolean {
    return this.running;
  }

  /** F10 — the zone whose workspace is the team's CURRENT focus (home repo by default, a
   *  project room after `open_project`). The office reads it to resolve what a PC standing
   *  OUTSIDE a work zone (lobby/kitchen/meeting) should show, and where autonomy points. */
  get workspaceZone(): string {
    return this.activeProjectZone;
  }

  /** F10 — a project room was archived (human `/archive`). If it was the team's active
   *  project, fall the focus back to the home repo so the next work turn writes somewhere
   *  that still exists (a stranded active zone would point do_work at a removed room). */
  onZoneArchived(id: string): void {
    if (this.activeProjectZone === id) this.activeProjectZone = this.homeZone;
  }

  /** Resolve once the current round (if any) has fully ended. */
  settled(): Promise<void> {
    return this.roundPromise ?? Promise.resolve();
  }

  /**
   * A human seeds/addresses a topic (via /seed). If a round is already running this is
   * a RE-SEED (spec §4.4): inject the new line into the shared transcript and let the
   * round continue with that context — never start a second loop. Otherwise start a
   * round, but only if ≥2 agents share the seed zone (else the NPC↔NPC demo can't fire
   * — we log and do nothing rather than silently no-op).
   *
   * @param fromId the human's state id (sessionId), so the echoed seed is stamped as
   *   theirs and the client marks it "you". @param humanName the display name (or '').
   */
  seed(zone: string, topic: string, fromId: string, humanName?: string): void {
    const text = topic.trim();
    if (!text) return;

    // Re-seed an in-progress round: append + echo, then let the loop pick it up.
    if (this.running) {
      this.transcript.push({ from: fromId, name: humanName || 'Colega', text });
      this.broadcastChat(this.zone, fromId, text);
      this.log('info', `🌱 re-seed mid-round: "${text.slice(0, 60)}"`);
      return;
    }

    // Participants = roster agents currently in the seed zone (zone-scoped delivery
    // means only co-zoned agents can actually hear each other — plan §3b).
    const participants = this.roster.filter((a) => this.bodies.get(a.key)?.currentZone === zone);
    if (participants.length < 2) {
      this.log('warn', `🌱 seed ignorado: <2 agentes en la zona "${zone}" (${participants.length})`);
      return;
    }

    // Start the round. The seed is echoed to the zone (so the human sees what they
    // seeded) AND is the first transcript line (so agents have the topic as context).
    this.zone = zone;
    this.participants = participants;
    this.transcript = [{ from: fromId, name: humanName || 'Colega', text }];
    this.scriptedTurns = 0;
    this.stopped = false;
    this.running = true;
    this.broadcastChat(zone, fromId, text);
    this.log('info', `🌱 ronda sembrada en "${zone}" con ${participants.length} agentes: "${text.slice(0, 60)}"`);

    // Fire-and-forget the async loop; settled()/the finally reset the running state.
    this.roundPromise = this.runRound()
      .catch((err) => this.log('error', `conversación: ${(err as Error).message}`))
      .finally(() => {
        // Round over (any path: consensus, STOP, runaway, or an error) → snap the
        // agents back to their home zone, so a move-heavy round doesn't strand them and
        // the NEXT /seed has quorum. (Found in F4b E2E: a 2nd seed found 0 agents — the
        // move tool had permanently relocated them.) Done HERE in the shared finally so
        // it can't be skipped by an early return inside runRound.
        this.returnParticipantsHome();
        this.running = false;
        this.roundPromise = null;
        // F9 — notify AFTER the state reset, so a listener that reads isRunning (the
        // autopilot deciding whether to re-arm) sees the round as truly over.
        this.onRoundSettled?.();
      });
  }

  /** Snap every participant of the round just ended back to its roster home zone. Idle
   *  between rounds, the office reconvenes at the hub (lobby), so seeding works again. */
  private returnParticipantsHome(): void {
    for (const agent of this.participants) {
      const body = this.bodies.get(agent.key);
      if (body && body.currentZone !== agent.homeZone) body.returnHome();
    }
  }

  /** Human STOP: halt the round immediately. The loop checks `stopped` after each await,
   *  so the in-flight reply (if any) is the last; no further turns are issued (spec §4.5). */
  stop(): void {
    if (!this.running) return;
    this.stopped = true;
    this.workAbort?.abort(); // tear down an in-flight work turn (F5)
    this.log('info', '⏹ STOP: ronda detenida por un humano');
  }

  /**
   * The round loop — the spine. ONE turn at a time, round-robin, until: two consecutive
   * passes (consensus), the runaway cap (bug backstop), or STOP. Because every turn is
   * `await`ed before the next starts, only one gateway call is ever in flight.
   */
  private async runRound(): Promise<void> {
    const roundStart = Date.now();
    let consecutivePasses = 0;
    let turnIndex = 0;
    let lastSpeaker: AgentConfig | null = null;
    // Consecutive turns with NO progress (no speech, no work, no pass) — a degenerate loop
    // signal (e.g. agents just moving back and forth). This, not a turn count, is the real
    // safety: productive rounds run unbounded; a stuck round is caught. `stuck` skips the
    // consensus conclusion when we break for this reason.
    let noProgress = 0;
    let stuck = false;

    while (!this.stopped && consecutivePasses < 2 && turnIndex < this.runawayCap) {
      const agent = this.participants[turnIndex % this.participants.length];
      const t0 = Date.now();
      // F7 — fetch the workspace snapshot ONCE per turn, fresh (the board changes DURING
      // the round — a worker's do_work last turn may have ticked a task; a stale board
      // would make the next worker re-pick it). Rendered here, consumed by the engine.
      const context = await this.fetchTurnContext();
      const result = await this.engine(agent, this.transcript, 'turn', context);
      turnIndex++;
      const roundMs = Date.now() - roundStart;

      // F10 — if the agent (a lead) decided to OPEN A PROJECT ROOM, do it BEFORE work:
      // opening reassigns the active project zone, so any do_work this or next turn lands in
      // the new room. It's a real contribution (a delegation act) → resets the pass streak.
      // The impure part (create zone, mkdir, broadcast) is the injected office action; here
      // we only flip the active zone and announce it, or surface the rejection note.
      const openCall = result.toolCalls.find((c) => c.name === OPEN_PROJECT);
      if (openCall && this.openProjectFn) {
        const name = String(openCall.args.name ?? '');
        const brief = String(openCall.args.brief ?? '');
        const res = this.openProjectFn(name, brief, agent.role);
        if ('zone' in res) {
          this.activeProjectZone = res.zone;
          consecutivePasses = 0;
          noProgress = 0;
          const line = `He abierto la sala «${name.trim().slice(0, 40)}» para el proyecto. Trabajemos ahí: ${brief.trim().slice(0, 120)}`;
          this.transcript.push({ from: agent.key, name: agent.name, text: line });
          this.broadcastChat(this.zone, agent.key, line);
          this.log('info', `🏗️ turn ${turnIndex} · ${agent.name} abrió la sala "${res.zone}"`);
        } else {
          this.log('warn', `🏗️ turn ${turnIndex} · ${agent.name} · open_project ${res.error}`);
        }
        lastSpeaker = agent;
        if (this.stopped) break;
        if (this.turnDelayMs > 0) await delay(this.turnDelayMs);
        continue;
      }

      // F11 — if the lead handed out a PARALLEL BATCH, this turn IS the fan-out: assign each
      // task to a worker (round-robin over the worker-role agents) and run them CONCURRENTLY.
      // Talking stays serial — the results reach the transcript in order after the barrier
      // (inside runFanOut). It's a big real contribution → resets the pass streak. Only the
      // lead can delegate, and only when the feature is on (the tool isn't even offered else).
      const delegateCall = result.toolCalls.find((c) => c.name === DELEGATE_PARALLEL);
      if (delegateCall && this.parallelEnabled && agent.role === 'lead') {
        // TOLERANT PARSE (the F4b lesson: small models don't always honor the schema): `tasks`
        // should be a string[], but a small model often sends a single delimited STRING (or a
        // JSON string) instead. Accept an array, a newline/semicolon-delimited string, or a
        // JSON-encoded array — anything else yields no tasks (logged, degrades to a serial turn).
        const rawTasks = delegateCall.args.tasks;
        let list: unknown[] = [];
        if (Array.isArray(rawTasks)) list = rawTasks;
        else if (typeof rawTasks === 'string') {
          const s = rawTasks.trim();
          try {
            const parsed = JSON.parse(s); // "[\"a\", \"b\"]" → the array the model meant
            list = Array.isArray(parsed) ? parsed : s.split(/[\n;]+/);
          } catch {
            list = s.split(/[\n;]+/); // plain delimited string ("crear a.html\ncrear b.html")
          }
        }
        const goals = list.map((t) => String(t ?? '').trim()).filter(Boolean).slice(0, 8); // bound the batch
        // The worker-role agents do the tasks; if the roster has none, the lead does them.
        const workers = this.participants.filter((a) => a.role === 'worker');
        const doers = workers.length > 0 ? workers : [agent];
        const assignments = goals.map((goal, i) => ({ agent: doers[i % doers.length], goal }));
        if (assignments.length > 0) {
          consecutivePasses = 0;
          noProgress = 0; // fanning out work IS progress
          await this.runFanOut(assignments);
          lastSpeaker = agent;
        } else {
          this.log('warn', `⇉ turn ${turnIndex} · ${agent.name} · delegate_parallel sin tareas (ignorado)`);
        }
        if (this.stopped) break;
        if (this.turnDelayMs > 0) await delay(this.turnDelayMs);
        continue;
      }

      // F5 — if the agent decided to DO work, this turn IS the work turn: delegate the
      // goal to the harness (a sandboxed ReAct loop), stream its tool-calls to the log,
      // and the work summary becomes the agent's spoken line. Doing work is a real
      // contribution, so it resets the pass streak. (Handled before the F4b sync tools.)
      const workCall = result.toolCalls.find((c) => c.name === DO_WORK);
      if (workCall) {
        consecutivePasses = 0;
        noProgress = 0; // doing work IS progress
        await this.runWorkTurn(agent, String(workCall.args.goal ?? ''), turnIndex);
        lastSpeaker = agent;
        if (this.stopped) break;
        if (this.turnDelayMs > 0) await delay(this.turnDelayMs);
        continue;
      }

      // F4b — a turn may carry tool calls. `yield_turn` is a PASS SIGNAL (not executed);
      // every other call (move) runs single-step against the world, server-side.
      let yielded = false;
      let acted = false;
      for (const call of result.toolCalls) {
        if (call.name === YIELD_TURN) {
          yielded = true;
          continue;
        }
        const out = executeToolCall({ id: '', name: call.name, args: call.args }, this.toolContext(agent.key));
        acted = acted || out.ok;
        this.log(out.ok ? 'info' : 'warn', `🔧 turn ${turnIndex} · ${agent.name} · ${call.name} ${out.note}`);
      }

      const text = stripPass(result.text);
      const sentinelPass = isPassText(result.text);
      // A PASS is: an explicit yield_turn, OR the [PASS] sentinel with no action, OR an
      // utterly empty turn (no text, no tool calls). A move (acted) or any speech breaks
      // the streak — it's a real contribution, not "nothing to add".
      const passed =
        yielded ||
        (sentinelPass && !acted) ||
        (!text && !acted && result.toolCalls.length === 0);

      if (passed) {
        consecutivePasses++;
        noProgress = 0; // a pass is a deliberate signal toward consensus, not churn
        this.log('info', `🔁 turn ${turnIndex} · ${agent.name} · PASS · round Σ ${(roundMs / 1000).toFixed(1)}s`);
      } else {
        consecutivePasses = 0;
        if (text) {
          this.transcript.push({ from: agent.key, name: agent.name, text });
          this.broadcastChat(this.zone, agent.key, text);
          lastSpeaker = agent;
          noProgress = 0; // a real conversational contribution
        } else {
          // move-only or empty turn: nothing said, nothing worked — no progress this turn.
          noProgress++;
        }
        this.log('info', `🔁 turn ${turnIndex} · ${agent.name} · ${Date.now() - t0}ms${acted ? ' · 🚶 move' : ''} · round Σ ${(roundMs / 1000).toFixed(1)}s`);
      }

      // No-progress backstop: makes UNLIMITED turns safe. A round that churns for
      // noProgressCap turns with no speech/work/pass is a degenerate loop → stop it.
      // Productive rounds reset the counter every turn, so they run unbounded.
      if (this.noProgressCap > 0 && noProgress >= this.noProgressCap) {
        this.log('warn', `⚠️ ronda detenida: ${noProgress} turnos sin progreso (ni texto ni trabajo) — posible bucle`);
        stuck = true;
        break;
      }

      // STOP may have been requested during the await (the in-flight line above was the
      // last). Break BEFORE issuing another turn.
      if (this.stopped) break;
      if (this.turnDelayMs > 0) await delay(this.turnDelayMs);
    }

    // ── Termination reason ──────────────────────────────────────────────────────
    if (this.stopped) return; // already logged by stop()
    if (stuck) return; // no-progress backstop already logged; a stuck round has no consensus

    if (turnIndex >= this.runawayCap) {
      // The PASS mechanism never fired — this is a BUG SIGNAL, logged loudly and
      // distinctly from a normal pass-termination (spec §4.5).
      this.log('warn', `⚠️ RUNAWAY backstop: ronda detenida tras ${turnIndex} turnos sin consenso (el mecanismo PASS falló — revisar)`);
      return;
    }

    // Consensus: the agents passed. Produce the decision line (spec §4.3) from the last
    // agent that actually spoke — after two passes, that's the last NON-pass speaker.
    if (lastSpeaker) {
      const result = await this.engine(lastSpeaker, this.transcript, 'conclude');
      const line = stripPass(result.text);
      if (line) {
        this.transcript.push({ from: lastSpeaker.key, name: lastSpeaker.name, text: line });
        this.broadcastChat(this.zone, lastSpeaker.key, line);
      }
    }
    this.log('info', `✅ consenso tras ${turnIndex} turnos · round Σ ${((Date.now() - roundStart) / 1000).toFixed(1)}s`);
  }

  /** Build the context a tool handler needs: who is acting + the body map (so `move`
   *  can resolve "toward:<agentKey>" and call moveToZone on the right body). */
  private toolContext(agentKey: string): ToolContext {
    return { agentKey, bodies: this.bodies };
  }

  /**
   * F7 — read + render the workspace board for the turn about to run. Three outcomes:
   *   • no reader wired (office without harness, F4/F5-era callers) → null (no block at
   *     all, AC-5: behavior byte-identical to F5);
   *   • read ok → the rendered snapshot block (files + clipped PLAN.md);
   *   • read THREW (harness blip mid-round) → the "no disponible" marker, because a
   *     broken read must degrade the turn's knowledge, never abort the round (AC-6).
   */
  private async fetchTurnContext(): Promise<string | null> {
    if (!this.readWorkspace) return null;
    try {
      // F9 — the board is the active work repo, not the conversation's zone: the team
      // discusses in the lobby but the artifacts live at the desks (F10: or a project room).
      return renderSnapshot(await this.readWorkspace(this.activeProjectZone));
    } catch (err) {
      this.log('warn', `⚠️ snapshot del workspace falló: ${(err as Error).message}`);
      return SNAPSHOT_UNAVAILABLE;
    }
  }

  /**
   * F5 — run ONE work turn: the agent's `do_work(goal)` is delegated to the harness work
   * service (a sandboxed ReAct loop). Each executed sandbox tool streams to the server-log
   * as it happens; the final summary becomes the agent's spoken line (and joins the
   * transcript, so the next turn can discuss the result). If the service is absent or
   * unreachable, we DEGRADE to a chat line (spec R6) — the round never crashes.
   */
  private async runWorkTurn(agent: AgentConfig, goal: string, turnIndex: number): Promise<void> {
    this.log('info', `🛠 turn ${turnIndex} · ${agent.name} se pone a trabajar: "${goal.slice(0, 60)}"`);
    if (!this.workClient) {
      this.broadcastChat(this.zone, agent.key, 'Quería ponerme a trabajar, pero no hay servicio de trabajo configurado.');
      return;
    }
    // The serial work turn owns the abort handle (so a human /stop tears it down) and the
    // serial side effects (transcript + broadcast + ws-changed). The actual harness call and
    // the body choreography live in runOneWork, shared with the F11 parallel fan-out.
    this.workAbort = new AbortController();
    const line = await this.runOneWork(agent, goal, this.workAbort.signal);
    this.workAbort = undefined;
    if (line === null) {
      // Transport failure / aborted / no result → degrade, keep the round alive (R6).
      this.broadcastChat(this.zone, agent.key, 'No he podido completar el trabajo ahora mismo.');
      return;
    }
    this.transcript.push({ from: agent.key, name: agent.name, text: line });
    this.broadcastChat(this.zone, agent.key, line);
    // F6 — the work turn wrote/edited files in the office repo; nudge clients to refresh
    // the explorer tree (push beats polling: we know exactly when it changed).
    this.onWorkspaceChanged?.(this.activeProjectZone);
  }

  /**
   * F5/F11 — the CORE of a work turn WITHOUT the serial-turn side effects (no transcript push,
   * no broadcastChat, no ws-changed): delegate `goal` to the harness and return the agent's
   * result LINE, or null when there is no work service or the work degraded. Shared by the
   * serial `runWorkTurn` (F5) and the parallel `runFanOut` (F11) — the caller decides HOW the
   * result reaches the transcript (one line now, or N lines after a barrier).
   *
   * F9 CHOREOGRAPHY (held per task, so N concurrent workers each do it): the body walks to the
   * active project room for the duration and ALWAYS walks back (the `finally` covers degrade/
   * abort), so a failed task can't strand a body. Purely visual — chat delivery stays keyed to
   * the ROUND's zone by the caller. The `signal` is passed in (not owned here) so ONE
   * AbortController can tear down a whole parallel batch, or the serial turn its single call.
   */
  private async runOneWork(agent: AgentConfig, goal: string, signal: AbortSignal): Promise<string | null> {
    if (!this.workClient) return null;
    const body = this.bodies.get(agent.key);
    body?.moveToZone(this.activeProjectZone);
    try {
      const res = await this.workClient(
        // F9→F10 — work writes to the ACTIVE work repo (home 'desks' by default, or the
        // open project room): one team, one drive per project, and that room's PC shows it.
        { agentKey: agent.key, goal, workspace: this.zoneWorkspace(this.activeProjectZone), model: this.workModel },
        (e) => {
          // Stamp the agent name AFTER the tool name — with N workers streaming at once the
          // log must say WHO, but the tool name stays right after 🔧 (probe + scannability).
          if (e.kind === 'tool') this.log('info', `   🔧 ${e.name} · ${agent.name}: ${e.output.replace(/\s+/g, ' ').slice(0, 100)}`);
          else if (e.kind === 'error') this.log('warn', `   ⚠️ ${agent.name} trabajo: ${e.message}`);
        },
        signal,
      );
      if (!res) return null; // transport failure / aborted → caller degrades
      let line = res.summary.trim();
      // STRUCTURED signal (not text-grepping): if the work hit the step cap (didn't finish)
      // or produced no summary, surface a graceful line that still shows any files produced.
      if (res.stopReason === 'max_steps' || !line) {
        const files = res.files.length ? ` (ficheros: ${res.files.join(', ')})` : '';
        line = `He avanzado en la tarea${files}, pero no la he terminado del todo.`;
      }
      return line;
    } finally {
      body?.moveToZone(this.zone); // back to the conversation, whatever happened
    }
  }

  /**
   * F11 — the FAN-OUT: run N independent do_work tasks CONCURRENTLY (bounded by parallelMax),
   * collect them at a BARRIER, then append the results to the transcript IN assignment order.
   * This is the ONLY place work runs in parallel; TALKING stays serial — so there is no
   * concurrent broadcastChat (interleaved lines would be unreadable and non-deterministic):
   * results are emitted one-by-one after every task settles. A failed task degrades to a note
   * (never aborts the batch, R6). The bodies fan out to the project room and walk back per task.
   *
   * The disjoint-file contract (each task writes its OWN file) is the caller/protocol's job —
   * concurrent writers are safe only on different files; PLAN.md/LEARNINGS.md are written in
   * the SERIAL phases, never here (see SPEC F11 §rails).
   */
  private async runFanOut(assignments: { agent: AgentConfig; goal: string }[]): Promise<void> {
    if (!this.workClient || assignments.length === 0) return;
    this.log('info', `⇉ FAN-OUT: ${assignments.length} tareas en paralelo (cap ${this.parallelMax})`);
    // ONE AbortController for the whole batch: a human /stop aborts every in-flight task at once.
    this.workAbort = new AbortController();
    const signal = this.workAbort.signal;
    const results = await pool(assignments, this.parallelMax, (a) => this.runOneWork(a.agent, a.goal, signal));
    this.workAbort = undefined;
    // BARRIER passed — every task settled. Emit in assignment order (serial reading order).
    for (let i = 0; i < assignments.length; i++) {
      const a = assignments[i];
      const line = results[i] ?? 'No he podido completar mi parte del trabajo ahora mismo.';
      this.transcript.push({ from: a.agent.key, name: a.agent.name, text: line });
      this.broadcastChat(this.zone, a.agent.key, line);
    }
    this.onWorkspaceChanged?.(this.activeProjectZone); // files changed — refresh the explorer once
  }

  /** LIVE turn: the gateway IS the brain. System = persona + the turn/conclusion
   *  protocol; the shared transcript follows as name-labelled 'user' lines (so the
   *  model sees "Seneca: …", "Marcus: …" and continues as itself). Mirrors F2's shape.
   *
   *  GRACEFUL DEGRADATION (ported from F2's observeChat): the gateway can be CONFIGURED
   *  but unreachable (e.g. a dev off the UAB VPN). A blip must not abort the round, so we
   *  fall back to the scripted turn — which both keeps the agent talking AND, because the
   *  scripted path PASSes after a few lines, lets a fully-down round still CONVERGE
   *  instead of running to the runaway cap. */
  private liveEngine: TurnEngine = async (agent, transcript, mode, context) => {
    // F7 — system prompt layering, one concern per layer (see ROLE_PROTOCOL header):
    //   persona (WHO) + role protocol (TEAM JOB, normal turns only — a conclusion is a
    //   plain decision line) + turn protocol (HOW a turn works) + snapshot (THE BOARD).
    // F10/F11 — the lead's protocol composes the SPRINT PROCEDURE from the features that are
    // wired, so it only ever mentions tools it actually has (a serial/no-projects office never
    // sees them). Order matters — it reads as a sequence: open a space → plan → parallel delegate.
    let roleProtocol = ROLE_PROTOCOL[agent.role];
    if (agent.role === 'lead') {
      if (this.openProjectFn) roleProtocol += `\n\n${OPEN_PROJECT_LEAD_HINT}`;
      if (this.parallelEnabled) roleProtocol += `\n\n${PARALLEL_LEAD_HINT}`;
    }
    const protocol = mode === 'conclude' ? CONCLUSION_PROTOCOL : `${roleProtocol}\n\n${TURN_PROTOCOL}`;
    const system = context ? `${agent.persona}\n\n${protocol}\n\n${context}` : `${agent.persona}\n\n${protocol}`;
    const messages: ChatMessage[] = [
      { role: 'system', content: system },
      ...transcript.map((e): ChatMessage => ({ role: 'user', content: `${e.name || 'Colega'}: ${e.text}` })),
    ];
    try {
      // F4b — offer tools only on a NORMAL turn; a conclusion is pure text (we want a
      // decision line, not an action). The model may answer with text, tool calls, or both.
      // F10 — add `open_project` to the offered tools ONLY when the office wired the action
      // (opt-in) AND the speaker is the LEAD (only a lead opens rooms — no point tempting a
      // worker with a tool its role can't use). This keeps the tool list honest per turn.
      // F10 open_project + F11 delegate_parallel are BOTH lead-only, feature-gated extras.
      const tools = [...TOOL_DEFS];
      if (agent.role === 'lead') {
        if (this.openProjectFn) tools.push(OPEN_PROJECT_DEF);
        if (this.parallelEnabled) tools.push(DELEGATE_PARALLEL_DEF);
      }
      const reply = await gatewayChat(messages, this.toolsEnabled && mode === 'turn' ? { tools } : undefined);
      return { text: reply.content, toolCalls: reply.toolCalls.map((c) => ({ name: c.name, args: c.args })) };
    } catch (err) {
      this.log('warn', `⚠️ gateway falló → turno scripted: ${(err as Error).message}`);
      return this.scriptedEngine(agent, transcript, mode, context);
    }
  };

  /** SCRIPTED turn (off-VPN runtime + the deterministic test path). Speaks a canned
   *  line for the first SCRIPTED_LINES turns, then PASSes so the round converges; the
   *  conclusion is a fixed decision line. Keeps the repo working with zero external
   *  setup, exactly like F2's scriptedReply (relocated here, not deleted). The scripted
   *  path never emits tool calls (no actions), so toolCalls is always empty. */
  private scriptedEngine: TurnEngine = (agent, _transcript, mode) => {
    if (mode === 'conclude') return Promise.resolve({ text: 'Decidimos: lo dejamos aquí por ahora.', toolCalls: [] });
    this.scriptedTurns++;
    // F7 — role-flavored canned line (so an off-VPN round still LOOKS like a team), but
    // the SAME convergence contract as F2/F4: speak SCRIPTED_LINES then PASS. The
    // scripted path stays deterministic and never emits tool calls.
    const text =
      this.scriptedTurns <= SCRIPTED_LINES
        ? `${agent.name} (${agent.role}): aporto mi punto de vista (${this.scriptedTurns}).`
        : '[PASS]';
    return Promise.resolve({ text, toolCalls: [] });
  };
}

/** Resolve after `ms`. Used between turns for readability; isolated so the loop reads cleanly. */
function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
