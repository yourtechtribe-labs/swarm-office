import os from 'node:os';
import path from 'node:path';

/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  workspacePaths — the ONE zone → workspace-directory map (F5/F6/F8)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Three consumers must agree BYTE-FOR-BYTE on where a zone's files live:
 *   • F5 — OfficeRoom passes the path to the harness so `do_work` WRITES there;
 *   • F6 — the explorer proxy passes the same path so the harness READS there;
 *   • F8 — index.ts serves the same directory statically (`/ws/<zone>/…`) so the
 *     office PC's Browser shows the page the agents built.
 * Until F8 this lived inside OfficeRoom.onCreate; a second consumer (index.ts has no
 * room instance) forced the extraction. One module = the paths cannot drift.
 *
 * WHY AN ABSOLUTE ROOT (not the literal '/tmp/…') — F5 lesson, kept verbatim
 * --------------------------------------------------------------------------
 * On Windows `/tmp` is drive-relative, so Python's Path('/tmp/…').resolve() lands on
 * C:\tmp or G:\tmp depending on the daemon's launch cwd — while the agents' files
 * ended up under %TEMP%. Office and harness then browsed DIFFERENT physical dirs →
 * "workspace vacío". os.tmpdir() is the same stable absolute path for both
 * (%TEMP% on Windows, /tmp on Linux), so they always agree.
 */

/** The root under which every zone workspace lives. Env-overridable for deploys. */
export const workWsRoot: string =
  process.env.WORK_WS_ROOT?.trim() || path.join(os.tmpdir(), 'office-ws');

/** Map a zone id to its workspace dir. '' (no zone) falls back to the lobby — the same
 *  default zone the conversation/seed flow uses. */
export function zoneWorkspace(zone: string): string {
  return path.join(workWsRoot, zone || 'lobby');
}

/** F9 — THE OFFICE'S work zone: the one zone whose workspace is the office's shared repo.
 *  Agents physically walk here for do_work turns, all work is written here, and every PC /
 *  explorer view opens this repo (a shared drive, not per-machine disks). Per-zone
 *  workspaces remain available through zoneWorkspace() for a future multi-team feature. */
export const OFFICE_WORK_ZONE: string = process.env.OFFICE_WORK_ZONE?.trim() || 'desks';
