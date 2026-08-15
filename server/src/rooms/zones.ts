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

export const ZONES: Zone[] = [
  // Lobby = the social hub where humans spawn and rounds get seeded — no computers.
  { id: 'lobby', name: 'Lobby', x: 650, y: 450, w: 300, h: 300, color: 0x4fd1c5, pcs: [] },
  // Meeting Room = where ideas are discussed; ONE shared screen for showing things.
  {
    id: 'meeting', name: 'Meeting Room', x: 150, y: 150, w: 450, h: 300, color: 0xf6ad55,
    pcs: [{ x: 560, y: 200 }],
  },
  // Kitchen = coffee. Deliberately computer-free (the point of a kitchen).
  { id: 'kitchen', name: 'Kitchen', x: 1050, y: 150, w: 400, h: 300, color: 0xfc8181, pcs: [] },
  // Desks = THE workplace: a row of four workstations. This is also the office's WORK
  // ZONE (see workspacePaths/OFFICE_WORK_ZONE): agents walk here for do_work turns and
  // the shared repo everyone browses is this zone's workspace.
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

/**
 * Returns the id of the first zone whose rectangle contains (x, y), or '' if the
 * point is in no zone. Plain point-in-rectangle test: a point is inside iff it is
 * within the half-open span [x, x+w) on each axis. Half-open so adjacent zones
 * never both claim a shared edge.
 */
export function zoneAt(x: number, y: number): string {
  for (const z of ZONES) {
    if (x >= z.x && x < z.x + z.w && y >= z.y && y < z.y + z.h) {
      return z.id;
    }
  }
  return '';
}
