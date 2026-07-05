# F8 — The office PC · Tasks

> Order matters: each task leaves the repo green (typecheck + all probes).

- [ ] **T1 — workspacePaths**: extract `workWsRoot` + `zoneWorkspace` from `OfficeRoom.onCreate`
      to `server/src/rooms/workspacePaths.ts` (didactic comment about os.tmpdir() moves with it);
      OfficeRoom imports it. Regression: F5/F6 probes.
- [ ] **T2 — siteHandler**: `server/src/web/siteHandler.ts` — `makeSiteHandler(root)`, plain
      `(req,res)`: zone allow-list (ZONES ids), URL-decode + resolve + containment, mime map,
      `index.html` for `/<zone>/`, 2 MB cap → 413, CSP `sandbox allow-scripts` + nosniff on all.
- [ ] **T3 — mount**: `index.ts` `app.use('/ws', makeSiteHandler(workWsRoot))`.
- [ ] **T4 — F8.probe**: bare `http.createServer(handler)` over a temp dir: 200 + CSP header,
      index resolution, 403 traversal, 404 missing/unknown zone, octet-stream fallback mime.
- [ ] **T5 — agent awareness**: `do_work` description += "el workspace se ve en el PC de la
      oficina; index.html (+css/js relativos) se muestra como página web en su Navegador".
- [ ] **T6 — client scene**: `pc-open` in EventBus; PCs per zone in OfficeScene (🖥️ + label,
      position from zone rect), distance hint "E — usar el PC", E key (suspended with chat).
- [ ] **T7 — desktop popup**: `Pc.tsx`/`Pc.css` — app registry, Navegador (sandboxed iframe of
      `SERVER_URL/ws/<zone>/`, ⟳ button, empty state), Archivos (ws-* bus list+viewer), Esc/✕;
      export `SERVER_URL` from net/room.ts; mount in App.tsx.
- [ ] **T8 — regression**: `tsc --noEmit` server+client · probes F4a/F4b/F5/F6/F7/F8.
- [ ] **T9 — live E2E**: seed "cread una página web sobre la oficina (index.html + style.css)";
      walk to the lobby PC, E, see the page in Navegador; docs (SPEC roadmap + CLAUDE.md) + PR.
