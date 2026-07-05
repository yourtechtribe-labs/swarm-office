import type { ConversationManager } from './ConversationManager';

/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  Autopilot — the office drives itself (F9): deliver → review → iterate → next
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * WHAT THIS IS
 * ------------
 * Until F9, a round only ever ran because a human typed /seed (the F4 §4.5 "idle = zero
 * spend" rule). The autopilot is the ONE component allowed to relax that: when the office
 * is idle and autonomy is ON, it waits a cooldown, asks a "director" for the next objective
 * (one gateway call: the shared repo's state + the last outcome → ONE line), and seeds the
 * next round through the SAME public seed() a human uses. The round machinery is untouched —
 * autonomy is a loop AROUND rounds, not a change to them.
 *
 * WHY AN ACTOR, NOT MANAGER LOGIC
 * -------------------------------
 * The ConversationManager stays a round machine (one responsibility, probe-tested). The
 * autopilot only OBSERVES settled rounds (roundSettled()) and calls seed(); seed()'s
 * re-entrancy guard means a racing human seed simply wins and the autopilot's next attempt
 * finds the round running and re-arms. No shared mutable state between the two.
 *
 * THE RAILS (spec §Autonomy — all of them ship v1, because this is the only feature that
 * spends money without a human action per round):
 *   • OPT-IN: disabled unless OFFICE_AUTONOMY=1 or a human /auto on.
 *   • COOLDOWN between rounds — observers can read the outcome; cost is paced.
 *   • ROUND CAP per enablement — unattended autonomy is budget-bounded; /auto on renews
 *     the budget (an explicit re-enable IS human attention).
 *   • /stop IS A FULL BRAKE — the room calls setEnabled(false) alongside stop(): halting a
 *     round but letting the office restart itself 60 s later would betray the human intent.
 *   • decideNext null/throw ⇒ skip this cycle, stay armed — a gateway blip must not kill
 *     autonomy, but nothing is seeded on a failed decision (never seed a garbage topic).
 *   • LOUD LOGS: every auto-seed and every rail trip logs with the 🤖⚙️ prefix.
 */

type LogFn = (level: 'info' | 'warn' | 'error', text: string) => void;

export type AutopilotOpts = {
  conversation: ConversationManager;
  log: LogFn;
  /** The director: decide the office's next objective, ONE line. Null = nothing sensible
   *  to do (skip this cycle). Injected: live impl calls the gateway; the probe scripts it. */
  decideNext: () => Promise<string | null>;
  /** The zone rounds are seeded in (the agents' home / conversation hub). */
  seedZone: string;
  /** Start enabled? (env OFFICE_AUTONOMY=1). Default false — autonomy is opt-in. */
  enabled?: boolean;
  /** Idle time between a round settling and the next auto-seed. Default 60 s. */
  cooldownMs?: number;
  /** Auto-seeded rounds allowed per enablement. Default 25 — high enough for a long
   *  unattended work session, low enough that a forgotten office stops on its own; tune
   *  per deployment with AUTOPILOT_MAX_ROUNDS. */
  maxRounds?: number;
};

export class Autopilot {
  private readonly conversation: ConversationManager;
  private readonly log: LogFn;
  private readonly decideNext: () => Promise<string | null>;
  private readonly seedZone: string;
  private readonly cooldownMs: number;
  private readonly maxRounds: number;

  private enabled: boolean;
  /** Auto-seeds since the last enablement (the cap counter — human seeds don't count). */
  private seeded = 0;
  /** The pending cooldown timer, if armed. Held so /auto off and /stop can defuse it. */
  private timer?: NodeJS.Timeout;
  /** Guards the async decide window (decideNext is awaited; a /auto off meanwhile must
   *  cancel the seed that decision would otherwise fire). */
  private cycle = 0;

  constructor(opts: AutopilotOpts) {
    this.conversation = opts.conversation;
    this.log = opts.log;
    this.decideNext = opts.decideNext;
    this.seedZone = opts.seedZone;
    this.enabled = opts.enabled ?? false;
    this.cooldownMs = opts.cooldownMs ?? 60_000;
    this.maxRounds = opts.maxRounds ?? 25;
    if (this.enabled) {
      this.log('info', `🤖⚙️ AUTO: autonomía activada al arrancar (cooldown ${this.cooldownMs / 1000}s, cap ${this.maxRounds} rondas)`);
      this.arm();
    }
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  /** Human control (/auto on|off; /stop calls setEnabled(false) — the full brake).
   *  Re-enabling RESETS the round-cap budget: an explicit /auto on is human attention. */
  setEnabled(on: boolean): void {
    if (on === this.enabled) return;
    this.enabled = on;
    this.cycle++; // invalidate any in-flight decide
    if (on) {
      this.seeded = 0;
      this.log('info', `🤖⚙️ AUTO: autonomía ACTIVADA (cooldown ${this.cooldownMs / 1000}s, cap ${this.maxRounds} rondas)`);
      this.arm();
    } else {
      this.disarm();
      this.log('info', '🤖⚙️ AUTO: autonomía DESACTIVADA');
    }
  }

  /** The room calls this when a round fully settles (its `finally`): re-arm the cooldown.
   *  Human-seeded rounds land here too — after ANY round, the office rests, then thinks. */
  roundSettled(): void {
    if (this.enabled) this.arm();
  }

  /** Tear down the pending timer (room dispose / disable). */
  dispose(): void {
    this.disarm();
    this.cycle++;
  }

  private disarm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private arm(): void {
    this.disarm();
    this.timer = setTimeout(() => void this.tick(), this.cooldownMs);
  }

  /** One autonomy cycle: (still enabled? idle? under cap?) → decide → seed. */
  private async tick(): Promise<void> {
    this.timer = undefined;
    if (!this.enabled) return;
    // A round got seeded (by a human) while we were cooling down → just watch it; we
    // re-arm when it settles (roundSettled). Never double-seed: seed() would treat our
    // topic as a RE-SEED of the running round, polluting it.
    if (this.conversation.isRunning) return;
    if (this.seeded >= this.maxRounds) {
      this.log('warn', `🤖⚙️ AUTO: cap de ${this.maxRounds} rondas autónomas alcanzado — autonomía en pausa (reactivar con /auto on)`);
      this.enabled = false;
      return;
    }

    const cycle = ++this.cycle;
    let topic: string | null = null;
    try {
      topic = await this.decideNext();
    } catch (err) {
      this.log('warn', `🤖⚙️ AUTO: el director falló (${(err as Error).message}) — se reintenta tras el cooldown`);
    }
    // The world may have changed during the await: /auto off, /stop, or a human seed.
    if (cycle !== this.cycle || !this.enabled) return;
    if (this.conversation.isRunning) return;
    if (!topic?.trim()) {
      this.arm(); // nothing sensible to do now — rest another cooldown and rethink
      return;
    }

    this.seeded++;
    this.log('info', `🤖⚙️ AUTO: ronda autónoma ${this.seeded}/${this.maxRounds} — "${topic.trim().slice(0, 80)}"`);
    // Seeded as "La Oficina" so the chat log always shows WHO started a round (auto vs
    // human). The synthetic from-id can't collide with a sessionId or an npc:* key.
    this.conversation.seed(this.seedZone, topic.trim(), 'office:auto', 'La Oficina');
    // If seed() no-oped (e.g. <2 agents in the zone), no round runs — re-arm so the office
    // retries after another cooldown instead of silently going dormant.
    if (!this.conversation.isRunning) this.arm();
  }
}
