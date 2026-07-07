import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';

/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  siteHandler — serve a zone's workspace as a static site (F8: the office PC)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * WHAT THIS IS
 * ------------
 * The agents build files in WORK_WS_ROOT/<zone> (F5). This handler serves that dir
 * over HTTP — `GET /ws/<zone>/…` once mounted — so the office PC's "Navegador" app
 * can render the `index.html` they built, inside a sandboxed iframe.
 *
 * WHY A PLAIN NODE HANDLER (not express.static / a middleware chain)
 * ------------------------------------------------------------------
 * Two reasons, both structural:
 *   • TESTABILITY — a `(req, res)` function mounts on a bare `http.createServer` in
 *     the F8 probe (no supertest, no express import in the test). Express happily
 *     mounts the same function with `app.use('/ws', handler)` — when mounted with
 *     use(), express STRIPS the mount prefix from req.url, so the handler always
 *     sees `/<zone>/<rest>` regardless of who mounted it.
 *   • SECURITY — express.static's options don't cover our policy (zone allow-list,
 *     CSP-on-every-response, size cap). Writing the ~60 lines makes the policy
 *     explicit and probeable instead of buried in middleware config.
 *
 * THE SECURITY POLICY (spec §Security — agent output is UNTRUSTED input)
 * ----------------------------------------------------------------------
 *   1. Zone allow-list: the first path segment must be a real ZONES id (no probing
 *      arbitrary directory names under the root).
 *   2. Containment: decode → resolve → the target must stay under the ZONE dir
 *      (prefix check, the same stance as the harness `Workspace`). `..` → 403.
 *   3. CSP `sandbox allow-scripts` ON EVERY RESPONSE: the browser treats the page
 *      as an OPAQUE ORIGIN — it can run its own scripts but cannot read the app's
 *      cookies/localStorage, navigate the top window, or open popups. The header
 *      travels WITH the content, so even a direct visit (outside the iframe) is
 *      sandboxed. The iframe adds its own `sandbox` attr — two independent fences.
 *   4. nosniff: the declared mime is final; the browser won't "sniff" a .txt into
 *      executable HTML.
 *   5. Size cap (2 MB → 413): agents' pages are tiny; the cap is a tripwire against
 *      serving something enormous by accident (same bounded-payload stance as F6).
 */

/** Bytes we are willing to serve per file. A tripwire, not a tuning knob. */
export const SITE_FILE_MAX = 2 * 1024 * 1024;

/** Extension → mime. Deliberately SMALL: what agents plausibly produce. Anything
 *  else falls to application/octet-stream (the browser downloads instead of
 *  rendering — the safe default for unknown content). */
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/plain; charset=utf-8', // plain, NOT text/markdown: render as text, never sniffed
  '.txt': 'text/plain; charset=utf-8',
  '.py': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
};

/** Build the handler for a given workspace root. Returns a plain node handler —
 *  see the header for why.
 *
 *  F10 — the zone allow-list is now INJECTED as a live provider, not a static Set: project
 *  rooms are created at runtime (see projects.ts), so a valid zone id is whatever is OPEN
 *  right now. `zoneIds()` is called per request (cheap: a Set over a handful of zones) so a
 *  just-opened project is instantly servable and an archived one 404s. Same policy as
 *  before (only real zones), just against the live set instead of a compile-time constant. */
export function makeSiteHandler(root: string, zoneIds: () => Set<string>) {
  return function siteHandler(req: IncomingMessage, res: ServerResponse): void {
    const fail = (code: number, msg: string): void => {
      res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8' }).end(msg);
    };
    if (req.method !== 'GET') return fail(405, 'solo GET');

    // req.url here is ALREADY prefix-stripped by express's use() mount (or the probe's
    // bare server). Expected shape: /<zone>/<rel-path>; a bare /<zone> or /<zone>/
    // resolves to that zone's index.html (the "entry page" convention the agents are
    // taught in the do_work tool card).
    let decoded: string;
    try {
      decoded = decodeURIComponent((req.url ?? '/').split('?')[0]);
    } catch {
      return fail(400, 'URL malformada');
    }
    const segments = decoded.split('/').filter(Boolean);
    const zone = segments.shift() ?? '';
    if (!zoneIds().has(zone)) return fail(404, `zona desconocida "${zone}"`);

    const zoneDir = path.resolve(root, zone);
    const rel = segments.join('/') || 'index.html';
    const target = path.resolve(zoneDir, rel);
    // CONTAINMENT: after resolve(), a traversal ('..', absolute path tricks) lands
    // OUTSIDE zoneDir — the prefix test catches every variant in one check. `+ sep`
    // so a sibling dir like "lobby-evil" can't pass as a prefix of itself.
    if (target !== zoneDir && !target.startsWith(zoneDir + path.sep)) {
      return fail(403, 'path fuera del workspace');
    }

    let stat: fs.Stats;
    try {
      stat = fs.statSync(target);
    } catch {
      return fail(404, `no existe: ${rel}`);
    }
    if (stat.isDirectory()) return fail(404, `no existe: ${rel} (es un directorio)`);
    if (stat.size > SITE_FILE_MAX) return fail(413, 'fichero demasiado grande');

    res.writeHead(200, {
      'Content-Type': MIME[path.extname(target).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': stat.size,
      // The two headers that make agent-written content safe to serve — see header §3/§4.
      'Content-Security-Policy': 'sandbox allow-scripts',
      'X-Content-Type-Options': 'nosniff',
    });
    // STREAM, don't readFileSync: the event loop stays free (this server also runs the
    // realtime room; blocking it on file IO would stutter every player's sync).
    fs.createReadStream(target).pipe(res);
  };
}
