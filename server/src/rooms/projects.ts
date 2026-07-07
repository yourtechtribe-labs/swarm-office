import { BASE_ZONES, MAX_PROJECTS, projectSlotRect, type Zone } from './zones';

/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  projects — the office as RUNTIME state: rooms the agents open on demand (F10)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * WHAT THIS IS
 * ------------
 * Until F9 the office was a FIXED set of areas (`BASE_ZONES`, a compile-time constant).
 * F10 lets the agents grow the office: `open_project` calls in here, a new PROJECT zone
 * appears (its own rectangle, its own PCs, its own workspace dir), and the build for that
 * project lives there — separate from the home repo and from other projects.
 *
 * WHY A PURE REGISTRY (no fs, no Colyseus, no gateway)
 * ----------------------------------------------------
 * This class owns only the DECISION and the BOOKKEEPING: is the caller allowed, is the
 * name safe, is there a free slot, which rectangle does the room get. The SIDE EFFECTS
 * (mkdir the workspace, broadcast `zone-added` to clients, point the round's work there)
 * are the OfficeRoom's job, driven by what `openProject` returns. That split is the
 * injected-engine PAT again: the F10 probe drives allocation/cap/slug/lead-guard with zero
 * fs and zero network, asserting the pure logic deterministically.
 *
 * SECURITY — the project name is UNTRUSTED model output
 * -----------------------------------------------------
 * The name comes from an LLM tool call. It becomes a filesystem directory (`zoneWorkspace`)
 * AND a URL segment (`/ws/<id>/`). So it is SLUGGED to `proj-[a-z0-9-]{1,24}` before it can
 * touch either: no traversal, no collision with a base zone id, no collision with an open
 * project. The slug is the boundary; the site-handler containment and the harness Workspace
 * containment are the second and third fences (unchanged, now covering these dynamic ids).
 */

/** The role gate: only a `lead` may open a project (a project is a delegation act; workers
 *  execute INSIDE one). Kept as a string set, not an import of AgentRole, so this stays a
 *  leaf module with no cycle back into the roster. */
const LEAD_ROLE = 'lead';

/** Result of an open attempt: the created zone, or a human-readable rejection reason (the
 *  agent gets it back as its tool note, exactly like a rejected `move`/`do_work`). */
export type OpenResult = { zone: Zone } | { error: string };

/** Turn an untrusted display name into a safe, unique zone id. Lowercase, ASCII-fold the
 *  common Spanish/Catalan accents so "Investigación" → "investigacion" (readable ids),
 *  collapse everything else to hyphens, trim, clamp to 24 chars, prefix `proj-`. Returns
 *  '' if nothing usable survives (caller rejects). */
/** The one definition of "is this id a project room?" — the `proj-` prefix is the convention
 *  safeSlug guarantees, so every "is it a project zone" test routes through here instead of
 *  re-inlining the literal across files (OfficeRoom's viewZone + /archive). Pure + exported so
 *  the server side has a single source; the client keeps its own copy (separate runtime). */
export function isProjectZone(id: string): boolean {
  return id.startsWith('proj-');
}

export function safeSlug(name: string): string {
  const folded = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '') // strip combining diacritics (á→a, ñ→n)
    .toLowerCase();
  const core = folded
    .replace(/[^a-z0-9]+/g, '-') // any run of non-alphanumerics → one hyphen
    .replace(/^-+|-+$/g, '') // no leading/trailing hyphens
    .slice(0, 24);
  return core ? `proj-${core}` : '';
}

export class ProjectRegistry {
  /** The live project zones, in creation order. Index into the slot region is stored on
   *  each so archiving can free exactly that slot (not "the last one"). */
  private readonly projects: { zone: Zone; slot: number }[] = [];

  /** PERF — the composed live list + its id set are CACHED, rebuilt ONLY when a project
   *  opens/archives (seconds-to-minutes apart), never on read. `zones()` sits on the hottest
   *  paths — membership per player move (OfficeRoom onMove) and per NPC tick (NpcController
   *  update, ~10 Hz × roster) plus the allow-list per `/ws/` request — so re-spreading
   *  BASE_ZONES + mapping the projects on every call was pure young-gen churn. The cached array
   *  is handed out BY REFERENCE: every caller (zoneAt, NpcController's find, the join broadcast)
   *  only READS it, so a shared reference is safe (and Colyseus serializes the broadcast copy). */
  private live: Zone[] = [...BASE_ZONES];
  private liveIds: Set<string> = new Set(BASE_ZONES.map((z) => z.id));

  /** Recompute the cached live list + id set from BASE_ZONES + the open projects. Called once
   *  per open/archive — the ONLY moments the set of live zones changes. */
  private rebuild(): void {
    this.live = [...BASE_ZONES, ...this.projects.map((p) => p.zone)];
    this.liveIds = new Set(this.live.map((z) => z.id));
  }

  /** The full live office = permanent building + open project rooms. This is what
   *  membership, the site allow-list, and the client render must read (not BASE_ZONES).
   *  Returns the cached reference — READ-ONLY for callers (see the cache note above). */
  zones(): Zone[] {
    return this.live;
  }

  /** Live allow-list of zone ids — the site handler consults this so a dynamic project id
   *  is servable while it exists and 404s once archived. */
  zoneIds(): Set<string> {
    return this.liveIds;
  }

  /** True if `id` is any live zone (base or project). */
  has(id: string): boolean {
    return this.liveIds.has(id);
  }

  /** The live zone with this id, or undefined. The single id→Zone resolver: NpcController's
   *  spawn/move/returnHome used to each re-inline `zones().find(z => z.id === …)`; they call
   *  this instead, so live-zone lookup lives in the registry that owns the live set. Cheap now
   *  that `live` is cached (a small linear scan over BASE_ZONES + open projects). */
  zone(id: string): Zone | undefined {
    return this.live.find((z) => z.id === id);
  }

  /** The lowest free slot index in the project wing, or null if the office is full. Frees
   *  reopen: archiving slot 1 lets the next open reuse index 1 (not append past the cap). */
  private freeSlot(): number | null {
    const taken = new Set(this.projects.map((p) => p.slot));
    for (let i = 0; i < MAX_PROJECTS; i++) if (!taken.has(i)) return i;
    return null;
  }

  /**
   * Try to open a project. PURE: validates + allocates + records, returns the new zone or a
   * reason. All side effects (mkdir, broadcast, activate) are the caller's, keyed off the
   * returned zone. Every rejection is a NOTE the agent can read and react to — never a throw.
   */
  openProject(name: string, brief: string, byRole: string): OpenResult {
    if (byRole !== LEAD_ROLE) return { error: 'solo el LEAD puede abrir una sala de proyecto (rechazado)' };
    const trimmed = (name ?? '').trim();
    if (!trimmed) return { error: 'open_project sin nombre (rechazado)' };

    const id = safeSlug(trimmed);
    if (!id) return { error: `nombre "${trimmed}" no produce un id válido (rechazado)` };
    // (No base-zone collision check needed: the `proj-` prefix makes a project id disjoint
    //  from every base zone id by construction — `proj-desks` is not `desks`. The duplicate-id
    //  check below + the slug guard above cover the only real cases.)
    if (this.projects.some((p) => p.zone.id === id)) {
      return { error: `ya existe una sala "${id}" (rechazado)` };
    }

    const slot = this.freeSlot();
    if (slot === null) return { error: `oficina llena (${MAX_PROJECTS} salas abiertas): archiva una antes (rechazado)` };

    const rect = projectSlotRect(slot);
    const zone: Zone = {
      id,
      // Show the human-friendly name in the world label; the id stays the safe slug.
      name: trimmed.slice(0, 40),
      x: rect.x, y: rect.y, w: rect.w, h: rect.h,
      color: 0x63b3ed, // a distinct project-blue so project rooms read as "new" in the world
      pcs: rect.pcs,
    };
    this.projects.push({ zone, slot });
    this.rebuild(); // the live set changed → refresh the cached zones()/zoneIds()
    return { zone };
  }

  /**
   * Archive a project by id: drop the zone (freeing its slot) and return it so the caller
   * can broadcast `zone-removed` and decide the active-zone fallback. Files are NOT touched
   * — archival removes the ROOM from the world, the workspace stays on disk (still at
   * `/ws/<id>/`). Returns null if the id isn't a live project (a base zone can't be archived).
   */
  archiveProject(id: string): Zone | null {
    const idx = this.projects.findIndex((p) => p.zone.id === id);
    if (idx < 0) return null;
    const [removed] = this.projects.splice(idx, 1);
    this.rebuild(); // the live set changed → refresh the cached zones()/zoneIds()
    return removed.zone;
  }
}

/**
 * The SERVER-GLOBAL registry. Two consumers need the same live list from DIFFERENT layers:
 * the OfficeRoom (membership, work redirection, broadcasts) and the Express static route
 * (`/ws/<id>/` allow-list, mounted once outside any room). A single shared instance is the
 * honest model for this app — it is one office with one shared drive (F9's `OFFICE_WORK_ZONE`
 * / `workWsRoot` are already server-global for the same reason). Not per-room state: a
 * project room is a fact about THE office, not about one WebSocket session.
 */
export const projectRegistry = new ProjectRegistry();
