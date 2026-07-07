/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  F8.probe — deterministic validation of the office-PC static site handler
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The handler is a PLAIN node (req,res) function precisely so this probe can mount it
 * on a bare http.createServer over a throwaway workspace — no express, no supertest,
 * no office boot. Asserts the whole serving POLICY (spec §Security):
 *   1. a zone file serves 200 with the right mime AND the CSP sandbox + nosniff headers
 *      (the headers ARE the security — they must be on every response);
 *   2. `/<zone>/` resolves to index.html (the entry-page convention);
 *   3. traversal (`..`) → 403, never escapes the zone dir;
 *   4. unknown zone → 404 (allow-list, no directory probing); missing file → 404;
 *   5. unknown extension → application/octet-stream (download, never rendered);
 *   6. the do_work tool card teaches the PC (agents must KNOW where their work shows).
 *
 * Run: `cd server && npx tsx src/agents/F8.probe.ts`
 */

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { TOOL_DEFS, DO_WORK } from '../rooms/tools';
import { BASE_ZONES } from '../rooms/zones';
import { makeSiteHandler } from '../web/siteHandler';

let checks = 0;
function assert(cond: boolean, msg: string): void {
  checks++;
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
}

type Reply = { status: number; headers: http.IncomingHttpHeaders; body: string };
function get(port: number, urlPath: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: urlPath }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      })
      .on('error', reject);
  });
}

async function main(): Promise<void> {
  console.log('F8 probe — office PC site handler (serve + policy)');

  // A throwaway workspace with a "lobby" zone (a REAL ZONES id — the allow-list is live).
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'f8-probe-'));
  const lobby = path.join(root, 'lobby');
  fs.mkdirSync(lobby, { recursive: true });
  fs.writeFileSync(path.join(lobby, 'index.html'), '<h1>hola oficina</h1>');
  fs.writeFileSync(path.join(lobby, 'style.css'), 'h1{color:teal}');
  fs.writeFileSync(path.join(lobby, 'data.bin'), 'x');
  fs.writeFileSync(path.join(root, 'secret.txt'), 'FUERA DEL ZONE DIR');

  // F10 — the allow-list is now injected; the probe serves the base office (lobby is a
  // real base zone, warehouse is not → still 404). No project rooms in this test.
  const server = http.createServer(makeSiteHandler(root, () => new Set(BASE_ZONES.map((z) => z.id))));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;

  try {
    // 1 — serve + the two security headers on a normal file.
    const html = await get(port, '/lobby/index.html');
    assert(html.status === 200, `index.html serves 200, got ${html.status}`);
    assert(html.body.includes('hola oficina'), 'body is the file content');
    assert(html.headers['content-type']?.startsWith('text/html') === true, 'html mime');
    assert(html.headers['content-security-policy'] === 'sandbox allow-scripts', 'CSP sandbox header present');
    assert(html.headers['x-content-type-options'] === 'nosniff', 'nosniff header present');
    const css = await get(port, '/lobby/style.css');
    assert(css.status === 200 && css.headers['content-type']?.startsWith('text/css') === true, 'css mime');
    console.log('  ✓ serves zone files with CSP sandbox + nosniff on every response');

    // 2 — the entry-page convention: /<zone>/ (and /<zone>) → index.html.
    for (const p of ['/lobby/', '/lobby']) {
      const r = await get(port, p);
      assert(r.status === 200 && r.body.includes('hola oficina'), `${p} resolves to index.html`);
    }
    console.log('  ✓ /<zone>/ resolves to index.html');

    // 3 — containment: traversal never escapes the zone dir (secret.txt is OUTSIDE it).
    const esc = await get(port, '/lobby/../secret.txt');
    assert(esc.status === 403, `traversal → 403, got ${esc.status}`);
    assert(!esc.body.includes('FUERA'), 'traversal body leaks nothing');
    const escEnc = await get(port, '/lobby/%2e%2e/secret.txt');
    assert(escEnc.status === 403, `encoded traversal → 403, got ${escEnc.status}`);
    console.log('  ✓ traversal (raw + urlencoded) → 403, nothing leaks');

    // 4 — allow-list + missing file.
    assert((await get(port, '/warehouse/index.html')).status === 404, 'unknown zone → 404');
    assert((await get(port, '/lobby/nope.html')).status === 404, 'missing file → 404');
    console.log('  ✓ unknown zone / missing file → 404');

    // 5 — unknown extension is a download, never rendered.
    const bin = await get(port, '/lobby/data.bin');
    assert(bin.headers['content-type'] === 'application/octet-stream', 'unknown ext → octet-stream');
    console.log('  ✓ unknown extension → application/octet-stream');

    // 6 — the tool card teaches the PC (capability lives where the model reads it, F4b lesson).
    const workDef = TOOL_DEFS.find((t) => t.function.name === DO_WORK);
    assert(/index\.html/.test(workDef?.function.description ?? ''), 'do_work card mentions index.html');
    assert(/PC de la oficina/.test(workDef?.function.description ?? ''), 'do_work card mentions the office PC');
    console.log('  ✓ do_work tool card teaches the PC + index.html convention');
  } finally {
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }

  console.log(`\n✅ F8 probe passed (${checks} assertions)`);
}

main().catch((err) => {
  console.error(`\n❌ ${err.message}`);
  process.exit(1);
});
