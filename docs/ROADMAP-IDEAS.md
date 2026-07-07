# swarm-office — líneas de avance (propuesta, julio 2026)

> Documento de ideas, no de compromiso. Dos ejes: **A) el producto oficial** (la oficina como
> Gather de YTT) y **B) el laboratorio de dinámicas de agentes IA** (probar patrones state-of-the-art
> con la oficina como banco de pruebas visible). Los dos ejes se refuerzan: cada dinámica nueva
> de agentes hace la oficina más interesante de ver, y la oficina da a las dinámicas algo que
> ningún benchmark da — **observabilidad espacial en vivo** (ves a los agentes moverse, hablar,
> escribir ficheros).

## Punto de partida (julio 2026)

F0–F2, F4, F5, F6 hechos: humanos + NPCs LLM conviven en la oficina, los NPCs conversan por
turnos, usan tools, **hacen trabajo real** (`do_work` → harness → ficheros en un workspace por
zona) y ese trabajo **se ve** (explorer read-only con refresh en vivo). Es exactamente la base
que piden los patrones multi-agente de 2026: agentes + espacio compartido + artefactos.

---

## Eje A — Producto oficial (la oficina de YTT)

| Línea | Qué es | Coste | Cuándo |
|-------|--------|-------|--------|
| **F3 — escala** | AOI/interest management, SFU + TURN + vídeo | Alto | Cuando haya usuarios reales; hoy no bloquea nada |
| **F6.x — explorer** | syntax highlighting, selector multi-zona, diffs, edición desde la UI | Bajo/medio | Follow-ups naturales; edición abre superficie de escritura (revisar seguridad) |
| **F2.x — voz NPC** | TTS/realtime para que M.IA hable en el mesh de voz | Medio | Mejor tras F7+ (que haya algo que valga la pena oír) |
| **F-deploy** | GCE VM + Compose (Traefik/TLS) | Medio | Cuando se quiera enseñar a gente fuera del equipo |

## Eje B — Laboratorio de dinámicas de agentes (lo SOTA)

Ordenadas por **ROI sobre lo ya construido** (cada una reutiliza la anterior):

### B1. F7 — Equipo con roles + coordinación por artefactos (stigmergia/blackboard) ⭐ recomendada

El patrón enterprise dominante en 2026 es **orquestador → especialistas**: un agente descompone
y delega, cada especialista ejecuta con sus tools. Y el patrón de coordinación más robusto no es
el chat, sino el **blackboard/stigmergia**: los agentes se coordinan dejando artefactos en un
espacio compartido (un `PLAN.md`, un `TODO.md`, notas de handoff) que los demás leen.

**Por qué encaja perfecto aquí**: F5 ya da el espacio compartido (workspace por zona) y F6 ya lo
hace visible. Falta solo la dinámica:
- Roles en el roster: `lead` (descompone en `PLAN.md`), `worker` (coge una tarea del plan, la
  ejecuta con `do_work`, la marca hecha), `critic` (revisa el artefacto y deja comentarios).
- El `ConversationManager` ya rota turnos; el rol solo cambia el prompt + qué mira antes de actuar.
- **Se ve en directo**: el explorer muestra el `PLAN.md` tachándose tarea a tarea. Demo brutal.

### B2. F8 — Memoria persistente + reflexión (Generative Agents)

La arquitectura Smallville (memory stream → importance scoring → reflexión recursiva) sigue
siendo la referencia para NPCs con continuidad. Hoy los NPCs de swarm-office son amnésicos entre
sesiones — **por diseño**: la memoria del EQUIPO vive en artefactos del workspace (`PLAN.md`,
`REVIEW.md`, y con F11 `LEARNINGS.md`), re-inyectados por el snapshot de F7 (stigmergia). Eso da
memoria de PROYECTO (qué se hizo, qué falta) pero NO memoria EPISÓDICA por agente (qué recuerda
Seneca de ayer, con quién trabajó, cómo evoluciona su criterio). B2 es ese salto: de "el disco
recuerda el proyecto" a "el agente recuerda su historia". F11 (`LEARNINGS.md`) es la primera
rung — memoria por artefacto compartida; B2 la individualiza y le añade reflexión.
- Memory stream por NPC (append-only, JSONL en el workspace o SQLite).
- Reflexión periódica (cada N turnos, el NPC resume qué aprendió → memoria de largo plazo).
- Efecto: M.IA recuerda en qué proyecto trabajaba ayer y con quién; el comportamiento evoluciona.
- Es también el momento natural de añadir **Postgres** (el roadmap lo tenía diferido "cuando
  haya estado que persistir" — esto es ese estado).

#### B2.0 — F12: memoria por reflexión / gestión de contexto (enfoque C) ⭐ precursor de B2

**El problema (visto al construir F11):** el snapshot inyectado (`PLAN.md`/`LEARNINGS.md`) se
trunca por CARACTERES (caps fijos, ~4000), y el TRANSCRIPT crece sin límite dentro de una ronda.
Ni respeta la ventana del modelo (una sesión autónoma larga puede DESBORDARLA) ni evita perder
el final de un fichero grande. Es aceptable para las demos (ficheros diminutos) pero es un techo.

**El reencuadre clave:** el DISCO es la fuente de verdad (los ficheros persisten completos,
siempre); el CONTEXTO del LLM es solo memoria de TRABAJO, acotada por la ventana. Truncar =
pérdida en acantilado. **Reflexión = compresión** (resumir lo viejo con una llamada al modelo) =
pérdida graciosa: mantiene el sentido, suelta el detalle, y como el original está en disco, un
agente **siempre puede re-leer el fichero**. Así que "no perdemos datos" es cierto a nivel de
disco; solo se comprime la representación en contexto, de forma reversible.

**El mecanismo (F12):**
- **Budget de tokens** derivado de la ventana del modelo (env `MODEL_CONTEXT_TOKENS`, reservar
  salida). El prompt (persona + protocolo + snapshot + transcript) se ciñe a él.
- Al pasarse, **recortar/plegar el TRANSCRIPT viejo primero** (una llamada de reflexión que lo
  resume a "lo que llevamos"), NO el `PLAN`/`LEARNINGS` — la pizarra es la fuente de verdad
  (perderla = re-trabajo), el chat viejo es lo más barato de comprimir.
- `LEARNINGS.md` como **resumen rodante** (reflexión periódica: cada N rondas, condensar).
- El snapshot pasa de truncado-por-chars a **extracción estructurada** cuando haga falta (solo
  tareas `- [ ]` pendientes + contadores; últimos N learnings) para respetar el budget sin perder
  la señal accionable.

**Relación con B2:** es el mecanismo de reflexión/compresión de B2, pero aplicado al problema de
CONTEXTO (no a la memoria episódica por agente). F12 es el precursor natural de B2 (mismo
motor de reflexión; B2 lo individualiza por agente y le añade el memory stream). **Decisión
(2026-07-08): diferido — queda en el roadmap, no se implementa con F11.** F11 cierra con el
snapshot acotado por chars (suficiente para las demos actuales).

#### B2.1 — El RETROSPECTIVO: el entorno aprende su propia METODOLOGÍA ⭐ (self-improving org)

**La idea (2026-07-08):** tras una ronda o al cerrar un proyecto, un agente RETROSPECTIVO
(rol nuevo, o una fase) que NO revisa el artefacto (eso es el critic) sino el **PROCESO**:
analiza los logs de la ronda (transcript, eventos de trabajo, tiempos, quién hizo qué),
revisa el resultado final, y responde: ¿se siguieron las best practices? ¿se abrió sala por
proyecto, se repartió bien en paralelo, se escribieron los learnings? ¿dónde se perdió tiempo
o hubo re-trabajo? ¿cómo se podría MEJORAR LA METODOLOGÍA la próxima vez? Reporta sus
conclusiones **al LEAD** (p. ej. en un `METHODOLOGY.md` / `RETRO.md`), y el lead las lee al
arrancar la siguiente iteración o proyecto.

**Por qué es distinto de lo que ya hay:**
- **critic (F7)** revisa el ARTEFACTO ("¿la web está bien?"). El retrospectivo revisa el
  TRABAJO ("¿trabajamos bien?").
- **LEARNINGS.md (F11)** son hechos del proyecto ("el verde es #007A3D"). El retrospectivo
  produce mejoras de PROCESO ("la próxima vez abrid la sala ANTES de planificar", "el fan-out
  salió a 1 tarea — dad ejemplos de formato al delegar").
- **B2/F12** es memoria/compresión de contexto. Esto es meta-aprendizaje: el entorno **mejora
  cómo funciona**, no solo qué recuerda.

**El efecto (el fondo):** la oficina deja de ser estática y se vuelve un **organismo que
aprende y crece con el tiempo** — cada proyecto la hace un poco mejor en su forma de trabajar,
porque el procedimiento del lead (hoy hints fijos en el prompt) pasa a **evolucionar desde la
experiencia acumulada**. Es el puente natural entre B2 (memoria), B4 (normas emergentes) y una
oficina que se auto-mejora. Requiere B2 (dónde persistir la metodología) + observabilidad (B5,
los logs que analiza). **Diferido — roadmap.** Encaja como fase final del sprint de F11 cuando
exista la infra de memoria.

### B3. F9 — Interoperabilidad: la oficina como servidor MCP / agente A2A

MCP (agente→tool, "vertical") y A2A v1.0 (agente→agente, "horizontal") son los dos estándares
asentados en 2026.
- **Oficina como servidor MCP**: tools `office_join`, `office_say`, `office_move`, `office_work` —
  cualquier agente externo (un Claude Code, un agente A2A) puede *entrar en la oficina* como NPC.
  De golpe, la oficina es un frontend universal de agentes, no solo de los nuestros.
- Variante A2A: publicar una agent card y aceptar delegaciones de tareas que se ejecutan
  visiblemente en una zona.

### B4. F10 — Sociedad: normas y especialización emergentes (Project Sid / MoltBook)

La frontera de investigación: poblaciones de agentes con horizonte largo que desarrollan
especialización, normas y convenciones espontáneas (Project Sid en Minecraft, MoltBook,
Emergence World). Versión swarm-office:
- N agentes, backlog de tareas > capacidad, recursos limitados (p. ej. presupuesto de tokens
  por zona) → ¿emerge división del trabajo? ¿se especializan por zona?
- Requiere B1 (roles) + B2 (memoria) + métricas (B5). Es el destino, no el primer paso.

### B5. F-obs — Observabilidad de la sociedad (transversal)

Panel/dashboard: grafo de quién-habla-con-quién, ficheros por agente, progreso del plan,
tokens/coste por turno. Barato, y multiplica el valor de B1–B4 (sin métricas no hay ciencia).

---

## Recomendación

**F7 (B1)** como siguiente feature: es el paso más pequeño que produce una dinámica
cualitativamente nueva (colaboración real entre agentes vía artefactos), reutiliza el 100 % de
F5+F6, y convierte la oficina en una demo diferencial: *ves* a un equipo de agentes planificar,
repartirse el trabajo y criticarse, con el plan tachándose en el explorer en tiempo real.
Después, B2 (memoria) le da continuidad entre sesiones, y B3 (MCP) abre la puerta a agentes
externos. B4 es el experimento de fondo que esos tres habilitan.

## Fuentes (investigación jul-2026)

- [Agent-to-Agent Communication Protocols: A2A, MCP — Zylos Research](https://zylos.ai/research/2026-05-16-agent-to-agent-communication-protocols-a2a-mcp/)
- [Agent Interoperability Protocols 2026: MCP, A2A, ACP — Zylos Research](https://zylos.ai/research/2026-03-26-agent-interoperability-protocols-mcp-a2a-acp-convergence/)
- [MCP vs A2A: Protocols for Multi-Agent Collaboration 2026 — OneReach](https://onereach.ai/blog/guide-choosing-mcp-vs-a2a-protocols/)
- [7 Agentic AI Trends to Watch in 2026 — MachineLearningMastery](https://machinelearningmastery.com/7-agentic-ai-trends-to-watch-in-2026/)
- [Emergent Behavior in Large-Scale Multi-Agent Systems — Zylos Research](https://zylos.ai/research/2026-03-18-emergent-behavior-large-scale-multi-agent-systems/)
- [Emergence World: Evaluating Long-Horizon Multi-Agent Autonomy (arXiv)](https://arxiv.org/pdf/2606.08367)
- [MoltNet: Social Behavior of AI Agents in MoltBook (arXiv)](https://arxiv.org/pdf/2602.13458)
- [Generative Agents: Interactive Simulacra of Human Behavior (ACM UIST '23)](https://dl.acm.org/doi/10.1145/3586183.3606763)
- [Blackboard Architecture for Multi-Agent Systems — CallSphere](https://callsphere.ai/blog/blackboard-architecture-multi-agent-systems-shared-knowledge-spaces)
- [State of AI Agent Memory 2026 — mem0](https://mem0.ai/blog/state-of-ai-agent-memory-2026)
