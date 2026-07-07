import type { ToolDef, ToolCall } from './miaGateway';
import { ZONES } from './zones';

/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  tools — the agent tool registry (F4b): turning speech into ACTION
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * WHAT THIS IS
 * ------------
 * F4a let agents TALK to each other. F4b lets a turn also DO something: the gateway
 * call now carries `tools` (JSON-schema function defs), the model may answer with a
 * `tool_calls` array (verified live shape — see F4b-toolcheck), and we look each call
 * up in this registry and run it SERVER-SIDE. v1 is deliberately SINGLE-STEP: execute
 * the call and finish the turn — no ReAct loop feeding the result back for another call.
 *
 * THE TWO v1 TOOLS
 * ----------------
 *   • move(target)  — the agent walks to a zone (or toward a teammate). It just sets
 *     the body's target; the existing wander tick walks there. Out of its zone, the
 *     agent naturally leaves the (zone-scoped) conversation.
 *   • yield_turn()  — the F4a `[PASS]` sentinel, formalized as a tool: "I have nothing
 *     to add". The ConversationManager treats a yield_turn call as a PASS; it is NOT
 *     "executed" here (it's a signal, not an action), so it has no handler.
 *
 * SECURITY (spec §5)
 * ------------------
 * Tool args are UNTRUSTED model output: every handler VALIDATES before acting (a bad
 * target is rejected + logged, never executed) and nothing is ever eval'd.
 */

/** The minimal view of an agent's "body" that tools operate on. NpcController satisfies
 *  it structurally; the ConversationManager re-exports this as its `bodies` contract.
 *  `moveToZone` returns false for an unknown zone (so the handler can reject cleanly). */
export type AgentBody = {
  readonly key: string;
  readonly currentZone: string;
  moveToZone(zoneId: string): boolean;
  /** Round-lifecycle reset: snap the agent back to its home zone (the conversation hub),
   *  so a move-heavy round doesn't leave it stranded and the next round has quorum. */
  returnHome(): void;
};

/** What a handler needs to act: who is calling, and the full body map (so `move` can
 *  resolve "toward:<agentKey>" to that teammate's current zone). */
export type ToolContext = {
  agentKey: string;
  bodies: Map<string, AgentBody>;
};

/** The tool name the manager interprets as a PASS (handled there, not executed here). */
export const YIELD_TURN = 'yield_turn';

/** The tool an agent calls to DO real work (F5): the manager handles it specially —
 *  it delegates to the predicta-harness work service (a sandboxed ReAct loop), not to
 *  `executeToolCall`. The agent states its own free-form `goal` (emergent agency). */
export const DO_WORK = 'do_work';

/** F10 — the tool a LEAD calls to OPEN A NEW PROJECT ROOM: a fresh zone appears in the
 *  world with its own workspace + PC, and the team's do_work moves there. Like do_work, the
 *  manager handles it specially (it mutates world/room state via an injected action), not
 *  through `executeToolCall`. Offered to the model ONLY when the feature is wired (opt-in). */
export const OPEN_PROJECT = 'open_project';

/** F11 — the tool a LEAD calls to HAND OUT independent tasks that run IN PARALLEL: the team's
 *  workers each take one and do_work them CONCURRENTLY (a fan-out), instead of one-per-turn.
 *  Handled specially by the manager (it runs the concurrent batch), not `executeToolCall`.
 *  Offered ONLY when the parallel feature is wired AND the speaker is the lead (opt-in). */
export const DELEGATE_PARALLEL = 'delegate_parallel';

/** The OpenAI-shaped definitions sent to the gateway as `tools`. Kept minimal for v1
 *  (spec §4.7/§8). Descriptions are in Spanish to match the agents' register. */
export const TOOL_DEFS: ToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'move',
      // Constrain target to the REAL zone ids (enum + listing them in the description),
      // so the model picks a valid zone instead of inventing a name. Discovered in the
      // F4b E2E: without this the model guessed "conferencias"/"meeting_room" and every
      // move was rejected. (The handler ALSO accepts "toward:<agentKey>" — kept for
      // programmatic/future use + covered by the probe — but we don't advertise it to
      // the model here, to keep the enum a hard constraint.)
      description: `Muévete a otra zona de la oficina SOLO si necesitas cambiar de zona para tu tarea (no te muevas repetidamente ni a la zona en la que ya estás). El destino DEBE ser uno de estos ids: ${ZONES.map((z) => z.id).join(', ')}.`,
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', enum: [...ZONES.map((z) => z.id)], description: 'id de zona destino' },
        },
        required: ['target'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: YIELD_TURN,
      description: 'Cede el turno: no tienes nada más que añadir o estás de acuerdo en que el tema está resuelto.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: DO_WORK,
      // F8 — the tool card also TEACHES the capability (the F4b move-enum lesson): the
      // agents must KNOW the PC exists to aim work at it ("cread una web" → index.html).
      description:
        'Realiza una tarea de trabajo REAL en el espacio compartido: escribir y ejecutar ' +
        'código, generar ficheros, calcular resultados. Úsalo cuando el equipo haya decidido ' +
        'algo que hay que HACER de verdad, no solo hablarlo. Indica el OBJETIVO en una frase. ' +
        'Los humanos ven el workspace en el PC de la oficina: los documentos en su app ' +
        'Archivos, y si creáis un index.html (con css/js en rutas RELATIVAS) se muestra ' +
        'renderizado como página web en su Navegador.',
      parameters: {
        type: 'object',
        properties: { goal: { type: 'string', description: 'qué hay que conseguir, en una frase' } },
        required: ['goal'],
      },
    },
  },
];

/** F10 — the `open_project` definition, kept SEPARATE from `TOOL_DEFS` so it is only added
 *  to a live turn's tool list when the office wired the action (opt-in via `OFFICE_PROJECTS`).
 *  The card TEACHES the capability the F4b/F8 way: the model must KNOW a project room can be
 *  opened, that it is a LEAD move, and that work then happens THERE — otherwise it never uses
 *  it. Deliberately does NOT promise execution isolation (v1 sandboxes files, not the run —
 *  see SPEC Security): the wording is "una sala/espacio propio", not "un sandbox seguro". */
export const OPEN_PROJECT_DEF: ToolDef = {
  type: 'function',
  function: {
    name: OPEN_PROJECT,
    description:
      'Abre una SALA NUEVA en la oficina para un proyecto: aparece un espacio propio en el ' +
      'mundo, con su propio workspace (repo) y su PC, y a partir de ese momento el trabajo del ' +
      'equipo (do_work) se hace AHÍ, separado del repo de casa y de otros proyectos. Úsalo SOLO ' +
      'como LEAD y SOLO al arrancar un proyecto nuevo y distinto (no para cada tarea). Indica un ' +
      'nombre corto y un objetivo en una frase.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'nombre corto del proyecto (será el nombre de la sala)' },
        brief: { type: 'string', description: 'objetivo del proyecto en una frase' },
      },
      required: ['name', 'brief'],
    },
  },
};

/** F11 — the `delegate_parallel` definition, kept SEPARATE from `TOOL_DEFS` so it is only
 *  added to a live turn's tool list when the office wired the fan-out (opt-in via
 *  `OFFICE_PARALLEL`) AND the speaker is the lead. The card TEACHES the capability: hand out
 *  SEVERAL independent tasks at once, ONE FILE PER TASK (concurrent writers are safe only on
 *  different files — the disjoint-file contract), and they run at the same time. Deliberately
 *  a flat `string[]` of goals (robust for a small model); the manager assigns them to workers. */
export const DELEGATE_PARALLEL_DEF: ToolDef = {
  type: 'function',
  function: {
    name: DELEGATE_PARALLEL,
    description:
      'Reparte VARIAS tareas INDEPENDIENTES para que el equipo las haga A LA VEZ (en paralelo), ' +
      'en vez de una por turno. Úsalo SOLO como LEAD cuando el trabajo se pueda dividir en piezas ' +
      'que NO dependen entre sí. REGLA: cada tarea debe escribir un FICHERO DISTINTO (dos tareas ' +
      'no pueden tocar el mismo fichero a la vez). Indica cada tarea como una frase con su objetivo ' +
      'y su fichero (p. ej. "crear ciencies.html con la info de la facultad de Ciencias").',
    parameters: {
      type: 'object',
      properties: {
        tasks: {
          type: 'array',
          items: { type: 'string', description: 'una tarea independiente, con su fichero destino' },
          description: 'lista de tareas independientes a ejecutar en paralelo (una por fichero)',
        },
      },
      required: ['tasks'],
    },
  },
};

/** Run a (non-yield) tool call against the world. Returns a short human-readable note
 *  for the server log; throws nothing (a rejected call returns an explanatory note so
 *  the round continues). The manager handles `yield_turn` itself and never calls this
 *  for it. */
export function executeToolCall(call: ToolCall, ctx: ToolContext): { ok: boolean; note: string } {
  if (call.name === 'move') return runMove(call, ctx);
  return { ok: false, note: `herramienta desconocida "${call.name}" (ignorada)` };
}

/** move(target): validate the target → a known zone id, or "toward:<agentKey>" resolved
 *  to that teammate's current zone. Set the caller's body target; reject unknown targets. */
function runMove(call: ToolCall, ctx: ToolContext): { ok: boolean; note: string } {
  const raw = typeof call.args.target === 'string' ? call.args.target.trim() : '';
  if (!raw) return { ok: false, note: 'move sin "target" (rechazado)' };

  const body = ctx.bodies.get(ctx.agentKey);
  if (!body) return { ok: false, note: `cuerpo del agente "${ctx.agentKey}" no encontrado` };

  // Resolve "toward:<agentKey>" to that teammate's current zone.
  let zoneId = raw;
  if (raw.startsWith('toward:')) {
    const otherKey = raw.slice('toward:'.length);
    const other = ctx.bodies.get(otherKey);
    if (!other) return { ok: false, note: `move toward "${otherKey}": ese agente no existe (rechazado)` };
    zoneId = other.currentZone;
  }

  const moved = body.moveToZone(zoneId);
  return moved
    ? { ok: true, note: `→ se mueve a la zona "${zoneId}"` }
    : { ok: false, note: `zona "${zoneId}" desconocida (rechazado)` };
}
