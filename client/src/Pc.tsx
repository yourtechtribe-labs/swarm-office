import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { EventBus } from './game/EventBus';
import { SERVER_URL } from './net/room';
import './Pc.css';

/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  Pc — the office PC's DESKTOP (F8): walk up, press E, see the agents' work
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * The scene emits 'pc-open'{zone} when the player uses a zone's PC; this popup is
 * that PC's screen. It is a tiny desktop metaphor with APPS AS DATA (the registry
 * below) — adding "Terminal" later is one entry + one render branch, no rewiring.
 *
 * TWO APPS, TWO DATA PATHS (deliberately different — see DESIGN §decisions)
 * -------------------------------------------------------------------------
 *  🌐 Navegador — an <iframe> onto `${SERVER_URL}/ws/<zone>/` (the office serves the
 *     zone workspace statically). The content is AGENT-WRITTEN — untrusted — so it is
 *     fenced twice: the server sends CSP `sandbox allow-scripts`, and the iframe adds
 *     its own sandbox attr WITHOUT allow-same-origin: the page runs in an opaque
 *     origin — no cookies/localStorage of the app, no top navigation, no popups.
 *  📁 Archivos — the F6 pipeline verbatim (ws-request/ws-files/ws-file over the bus,
 *     office → harness proxy): same containment, same live ws-changed refresh as the
 *     top-bar explorer. One files pipeline to maintain, not two.
 *
 * WHICH ZONE? The scene guarantees you were standing NEXT TO the PC when E fired, so you
 * are inside its zone — and the office resolves ws-* requests by YOUR presence zone. F10:
 * a project room's PC shows THAT project, the desks (home) PC the home repo; the iframe URL
 * uses the explicit zone id from 'pc-open' (the static route needs it), the Files app keys
 * off server-side presence — both land on the same repo because you stand where the PC is.
 */

/** The desktop's installed apps — the seam future apps plug into. */
const APPS = [
  { id: 'browser', icon: '🌐', label: 'Navegador' },
  { id: 'files', icon: '📁', label: 'Archivos' },
] as const;
type AppId = (typeof APPS)[number]['id'];

type Viewed = { content: string; truncated: boolean };

export function Pc() {
  // zone === null ⇒ desktop closed. Opening resets the whole session (app choice,
  // open file) — each visit to a PC is a fresh screen.
  const [zone, setZone] = useState<string | null>(null);
  // null until the first listing arrives → we can pick the RIGHT default app
  // (Browser only if index.html exists; an empty browser as landing reads broken).
  const [app, setApp] = useState<AppId | null>(null);
  const [files, setFiles] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  // Archivos: the open document (null = the list) + its loaded content.
  const [docPath, setDocPath] = useState<string | null>(null);
  const [doc, setDoc] = useState<Viewed | null>(null);
  // Bumping this key remounts the iframe = the Browser's ⟳ (we never auto-reload on
  // ws-changed: an agent mid-build would flash the page repeatedly; human stays in control).
  const [reloadKey, setReloadKey] = useState(0);

  // Refs mirror the state the STABLE bus listeners need (subscribe once, read fresh).
  const zoneRef = useRef(zone);
  zoneRef.current = zone;
  const appRef = useRef(app);
  appRef.current = app;
  const docPathRef = useRef(docPath);
  docPathRef.current = docPath;

  useEffect(() => {
    const onOpen = (msg: { zone: string }) => {
      setZone(msg.zone);
      setApp(null);
      setDocPath(null);
      setDoc(null);
      setError(null);
      EventBus.emit('ws-request', { action: 'list' });
    };
    const onFiles = (msg: { files: string[] } | { error: string }) => {
      if (zoneRef.current === null) return; // desktop closed — the top-bar explorer's traffic
      if ('error' in msg) {
        setError(msg.error);
        if (appRef.current === null) setApp('files'); // land somewhere that can SHOW the error
        return;
      }
      setError(null);
      setFiles(msg.files);
      // First listing after opening decides the landing app: the demo moment (the web
      // page) wins when it exists; otherwise the documents.
      if (appRef.current === null) setApp(msg.files.includes('index.html') ? 'browser' : 'files');
    };
    const onFile = (msg: { path: string; content: string; truncated: boolean } | { error: string }) => {
      if (zoneRef.current === null) return;
      if ('error' in msg) setError(msg.error);
      else if (msg.path === docPathRef.current) setDoc({ content: msg.content, truncated: msg.truncated });
    };
    // Agents changed files → refresh the listing (badge + default-app logic stay live).
    const onChanged = (msg: { zone: string }) => {
      if (zoneRef.current !== null && msg.zone === zoneRef.current) {
        EventBus.emit('ws-request', { action: 'list' });
      }
    };
    EventBus.on('pc-open', onOpen);
    EventBus.on('ws-files', onFiles);
    EventBus.on('ws-file', onFile);
    EventBus.on('ws-changed', onChanged);
    return () => {
      EventBus.off('pc-open', onOpen);
      EventBus.off('ws-files', onFiles);
      EventBus.off('ws-file', onFile);
      EventBus.off('ws-changed', onChanged);
    };
  }, []);

  // Esc closes the desktop — registered only while open, so it can't swallow the key
  // from other UIs (chat's own Esc handling) the rest of the time.
  useEffect(() => {
    if (zone === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setZone(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [zone]);

  if (zone === null) return null;

  const openDoc = (path: string) => {
    setDocPath(path);
    setDoc(null);
    EventBus.emit('ws-request', { action: 'read', path });
  };
  const hasIndex = files.includes('index.html');
  const isMd = docPath?.toLowerCase().endsWith('.md') ?? false;

  return (
    // Overlay closes on outside click; the desktop "screen" stops propagation.
    <div className="pc" onClick={() => setZone(null)}>
      <div className="pc__screen" onClick={(e) => e.stopPropagation()}>
        <div className="pc__bar">
          <span className="pc__title">🖥️ PC de la oficina — {zone}</span>
          {app === 'browser' && hasIndex && (
            <button className="pc__reload" onClick={() => setReloadKey((k) => k + 1)} title="Recargar página">
              ⟳
            </button>
          )}
          <button className="pc__close" onClick={() => setZone(null)} aria-label="Cerrar">
            ✕
          </button>
        </div>

        <div className="pc__body">
          <nav className="pc__dock">
            {APPS.map((a) => (
              <button
                key={a.id}
                className={`pc__app${app === a.id ? ' pc__app--active' : ''}`}
                onClick={() => setApp(a.id)}
                title={a.label}
              >
                <span className="pc__appicon">{a.icon}</span>
                <span className="pc__applabel">{a.label}</span>
              </button>
            ))}
          </nav>

          <main className="pc__window">
            {app === null && <div className="pc__loading">encendiendo…</div>}

            {app === 'browser' &&
              (hasIndex ? (
                // key={} remount = reload. Sandbox WITHOUT allow-same-origin — see header.
                <iframe
                  key={reloadKey}
                  className="pc__iframe"
                  src={`${SERVER_URL}/ws/${zone}/`}
                  sandbox="allow-scripts"
                  title={`web de la zona ${zone}`}
                />
              ) : (
                <div className="pc__empty">
                  Los agentes aún no han publicado ninguna web aquí.
                  <br />
                  <small>(en cuanto creen un index.html en el workspace, se verá en este navegador)</small>
                </div>
              ))}

            {app === 'files' && (
              <div className="pc__files">
                {error && <div className="pc__error">⚠️ {error}</div>}
                {!error && docPath === null && (
                  <ul className="pc__list">
                    {files.length === 0 && <li className="pc__empty">workspace vacío</li>}
                    {files.map((f) => (
                      <li key={f}>
                        <button className="pc__file" onClick={() => openDoc(f)}>
                          {f}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {!error && docPath !== null && (
                  <div className="pc__doc">
                    <div className="pc__dochead">
                      <button className="pc__back" onClick={() => setDocPath(null)}>
                        ← archivos
                      </button>
                      <span className="pc__docname">{docPath}</span>
                      {doc?.truncated && <span className="pc__trunc">truncado</span>}
                    </div>
                    {doc === null ? (
                      <div className="pc__loading">cargando…</div>
                    ) : isMd ? (
                      // Formatted markdown — react-markdown sanitizes (no raw HTML injection).
                      <div className="pc__md">
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>{doc.content}</ReactMarkdown>
                      </div>
                    ) : (
                      <pre className="pc__pre">{doc.content}</pre>
                    )}
                  </div>
                )}
              </div>
            )}
          </main>
        </div>
      </div>
    </div>
  );
}
