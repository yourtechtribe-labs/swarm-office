/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  zones.ts — the office's named areas (server-owned source of truth)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Zones are static rectangles in world space. The server is the single owner of
 * this geometry: it computes each player's current zone (membership) AND pushes
 * the rectangles to clients on join so they can be drawn. Clients never define
 * zones themselves — that avoids drift and matches the F3 plan where zones will be
 * loaded from a Tiled map here on the server.
 *
 * WHY MEMBERSHIP LIVES ON THE SERVER
 * ----------------------------------
 * The server already receives every position via "move", so it can derive `zone`
 * for free and store it in the synced state. Then EVERY client knows who is in
 * which zone (delta-synced) — the foundation for F1 proximity audio ("group the
 * people in the Meeting Room"). Computing it only on each client would leave that
 * cross-player knowledge nowhere.
 *
 * Coordinates are world pixels; the world is 1600×1200 (see client OfficeScene).
 * The spawn point (800,600) sits inside "lobby" on purpose, so a player that joins
 * and never moves still reports a real zone.
 */
export type Zone = {
  id: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Render tint (hex) — used by the client only. */
  color: number;
  /** F9 — this zone's PC workstations (world coords), rendered by the client and usable
   *  with E. DATA, like everything about zones: a real office doesn't have a computer in
   *  the kitchen — placement is a per-zone decision, not a rule in code. Every PC opens
   *  the OFFICE repo (the work zone's workspace) — a shared drive, not per-machine disks. */
  pcs: { x: number; y: number }[];
};

/**
 * F10 — the PERMANENT office. These four are the "building": they exist for the whole
 * server lifetime, hard-coded here. F10 adds a SECOND kind of zone — PROJECT zones — that
 * the agents create at runtime (see projects.ts); those are NOT in this array, they live
 * in the ProjectRegistry. Splitting the name (`BASE_ZONES`, not `ZONES`) makes the
 * distinction explicit at every call site: "am I reading the fixed office, or the live
 * office (base + open projects)?".
 */
export const BASE_ZONES: Zone[] = [
  // Lobby = the social hub where humans spawn and rounds get seeded — no computers.
  { id: 'lobby', name: 'Lobby', x: 650, y: 450, w: 300, h: 300, color: 0x4fd1c5, pcs: [] },
  // Meeting Room = where ideas are discussed; ONE shared screen for showing things.
  {
    id: 'meeting', name: 'Meeting Room', x: 150, y: 150, w: 450, h: 300, color: 0xf6ad55,
    pcs: [{ x: 560, y: 200 }],
  },
  // Kitchen = coffee. Deliberately computer-free (the point of a kitchen).
  { id: 'kitchen', name: 'Kitchen', x: 1050, y: 150, w: 400, h: 300, color: 0xfc8181, pcs: [] },
  // Desks = THE workplace: a row of four workstations. This is also the office's DEFAULT
  // work zone (see workspacePaths/OFFICE_WORK_ZONE): the shared "home" repo the team owns
  // when no project room is open (F9). F10 lets a round redirect work to a project zone.
  {
    id: 'desks', name: 'Desks', x: 400, y: 850, w: 800, h: 300, color: 0x9f7aea,
    pcs: [
      { x: 520, y: 950 },
      { x: 720, y: 950 },
      { x: 920, y: 950 },
      { x: 1120, y: 950 },
    ],
  },
];

/** Back-compat alias: callers that only ever mean the permanent office (the `move` tool's
 *  zone enum, static tests) keep importing `ZONES`. Membership / site-serving / rendering
 *  now go through the ProjectRegistry, which reads BASE_ZONES + live project zones. */
export const ZONES = BASE_ZONES;

/**
 * F10 — how many PROJECT rooms can be open at once. The world is finite (1600×1200), so
 * the slot region below bounds this physically too; the number is the SOFT cap the
 * `open_project` tool checks, the geometry is the hard one. Env-overridable so a demo can
 * widen it. Kept small on purpose: a visible, walkable office, not a server farm.
 */
export const MAX_PROJECTS: number =
  process.env.MAX_PROJECTS !== undefined ? Math.max(1, Number(process.env.MAX_PROJECTS)) : 3;

/**
 * F10 — the "project wing": a column on the right side of the world (right of the desks,
 * below the kitchen — an area no base zone occupies) where project rooms are allocated in
 * order. Slot `i` is a fixed rectangle with one workstation; opening a project claims the
 * lowest free index, archiving frees it. Returning DATA (not drawing) keeps the client the
 * sole renderer — the server just says where the room IS, like every other zone.
 */
const SLOT = { x: 1290, w: 270, h: 190, y0: 480, gap: 35 } as const;
export function projectSlotRect(index: number): { x: number; y: number; w: number; h: number; pcs: { x: number; y: number }[] } {
  const y = SLOT.y0 + index * (SLOT.h + SLOT.gap);
  return { x: SLOT.x, y, w: SLOT.w, h: SLOT.h, pcs: [{ x: SLOT.x + SLOT.w / 2, y: y + SLOT.h / 2 }] };
}

/**
 * Returns the id of the first zone whose rectangle contains (x, y), or '' if the
 * point is in no zone. Plain point-in-rectangle test: a point is inside iff it is
 * within the half-open span [x, x+w) on each axis. Half-open so adjacent zones
 * never both claim a shared edge.
 *
 * F10 — takes the zone list as a PARAMETER (default BASE_ZONES) so the caller decides
 * whether membership includes live project rooms: OfficeRoom passes `registry.zones()`,
 * so standing inside a project room reports that room as your zone.
 */
export function zoneAt(x: number, y: number, zones: Zone[] = BASE_ZONES): string {
  for (const z of zones) {
    if (x >= z.x && x < z.x + z.w && y >= z.y && y < z.y + z.h) {
      return z.id;
    }
  }
  return '';
}
