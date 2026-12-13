# Aletheia Nerve — System Manifest & Dependency Registry

**Repository:** `/srv/aletheia/stack/theia-nerve` (`phase2-obsidian-memory`)
**Runtime Service:** `aletheia-nerve.service` (`http://127.0.0.1:30190/health`)
**Codebase Graph Baseline (`/srv/aletheia/data/code-graph.sqlite`):** `645` files · `3,163` symbols · `2,808` dependency edges · `3,462` co-change pairs
**Vault Graph Baseline (`/srv/aletheia/data/vault-graph.sqlite`):** `491` notes · `1,773` links · `1,014` tags

---

## Mandatory Pre-Flight Impact Gate

Before starting any new project, refactor, or feature in `theia-nerve`:

1. **Consult this manifest** to locate the owning subsystem, its SQLite/JSON stores, prompt files, and upstream/downstream blast radius.
2. **Run `impact_check`** (via `aletheia-context-map.ts` / `aletheia-tools.ts`) against every file you plan to touch so hidden callers and co-change pairs surface before editing.
3. **Evaluate simpler alternatives:** prefer reusing an existing seam or extending an existing store/route over introducing a parallel subsystem.
4. **Update on structural changes:** whenever a commit adds/removes a subsystem, route, SQLite store, or prompt contract, update `SYSTEM_MANIFEST.md` and `CHANGELOG.md` in the same commit.
5. **Run the canonical verification gate:** `npx tsc --noEmit && npm run build && npm run test:core`.

---

## High-Fan-In Architectural Hubs (from `code-graph.sqlite`)

Changes to these files have the widest blast radius across the codebase—always run `impact_check` before modifying them:

| Hub File | Direct Importers | Role |
|---|---|---|
| `server/lib/config.ts` | 87 | Environment, paths, ports, and feature flags |
| `server/middleware/rate-limit.ts` | 30 | HTTP rate-limit tiers (`rateLimitGeneral`, `rateLimitAuth`) |
| `server/lib/aletheia-gateway.ts` | 18 | Central chat/voice turn orchestration, tool loop, thread naming, Kanban auto-tracking |
| `server/lib/aletheia-tools.ts` | 16 | Registered OpenRouter tool definitions & execution router (`executeTheiaTool`, including bounded `read_vault_note` & `open_source` outline preview) |
| `server/lib/openrouter-pricing.ts` | 15 | Live OpenRouter pricing cache & permanent banned-provider enforcement (`isModelBanned`) |
| `server/lib/aletheia-harness.ts` | 14 | Durable Pi execution trace, SSE emission, harness metrics & Dream run counters |
| `server/lib/kanban-store.ts` | 14 | Persistent Kanban board store, task lifecycle & project-mode scoping |
| `server/lib/vault-memory.ts` | 9 | Dual-speed Obsidian memory (fast QMD `:8181` + deep Vault Index + distillation) |
| `server/lib/aletheia-project-modes.ts` | 6 | Scoped Project Mode registry (`legacy`, `nz-tradies`), specialist prompts & quote policy |
| `server/lib/aletheia-prompt-assembly.ts` | 5 | Unified prompt assembly, runtime policy block, `CODING_STANDARDS_CONTRACT`, Meta-Prompt Compiler |

---

## Subsystem Registry

### 1. Voice, Talk & Reader HUD
Low-latency mobile/desktop Talk HUD, voice bridge + TTS/STT (activity-resetting 120s stall watchdog, 180s/300s standard/deep voice ceilings, isolated Pass-2 fallback, late-timeout partial reply preservation, synthesis-preserving tool-round cap & conversational voice fallback), asynchronous thread naming, execution trace panel, and interactive PDF/Article/Vault Reader (`read_vault_note` bounded prose/section reader + `open_source` headings/excerpt preview).

- **Primary Files:**
  - Server: `server/lib/aletheia-gateway.ts`, `server/lib/aletheia-threads.ts`, `server/lib/aletheia-thread-title.ts`, `server/lib/aletheia-reader.ts`, `server/lib/aletheia-voiceovers.ts`, `server/routes/aletheia-api.ts`, `server/routes/tts.ts`, `server/routes/transcribe.ts`
  - Client: `src/App.tsx`, `src/features/talk/TalkView.tsx`, `src/features/talk/MobileTalkHud.tsx`, `src/features/talk/ExecutionTracePanel.tsx`, `src/features/reader/ReaderView.tsx`, `src/features/reader/PdfReaderPane.tsx`, `src/features/reader/ArticleReaderPane.tsx`, `src/features/reader/ReaderZoom.tsx`, `src/features/voiceover/SceneCuesStudio.tsx`
- **API Endpoints:** `POST /api/aletheia/talk`, `GET /api/aletheia/talk/gauge`, `POST /api/aletheia/talk/compact`, `GET|POST /api/aletheia/threads`, `POST /api/aletheia/reader/upload`, `GET /api/aletheia/reader/files`, `GET /api/aletheia/reader/files/:id`, `GET /api/aletheia/reader/article`, `GET /api/aletheia/reader/vault`, `GET|POST /api/aletheia/voiceovers*`, `/api/tts*`, `/api/transcribe`
- **Prompt Files:** `/srv/aletheia/prompts/SOUL.md`, `/srv/aletheia/prompts/talk-persona.md`, `/srv/aletheia/prompts/compaction-prompt.md`
- **SQLite / Data Files:** `/srv/aletheia/data/threads.json`, `/srv/aletheia/data/voiceover-queue.json`, `/srv/aletheia/data/voiceovers/`, `/srv/aletheia/data/uploads/`
- **Upstream Dependencies:** `aletheia-prompt-assembly.ts`, `aletheia-tools.ts`, `aletheia-compaction.ts`, `vault-memory.ts`, `aletheia-harness.ts`
- **Downstream Dependents:** `src/App.tsx`, `server/routes/aletheia-api.ts`, `server/lib/ws-proxy.ts`, `server/lib/gateway-client.ts`

### 2. Scoped Project Modes (Legacy Workspace & NZ Tradies Quotes)
Isolated project-mode workspaces with scoped auth, evidence/artifact storage, verified NZ Tradies quote drafts, and PDF rendering.

- **Primary Files:**
  - Server: `server/lib/aletheia-project-modes.ts`, `server/lib/tradies-quotes.ts`, `server/lib/tradies-quote-pdf.ts`, `server/routes/project-modes.ts`, `server/routes/auth.ts`, `server/routes/workspace.ts`
  - Client: `src/features/project-modes/TradiesProject.tsx`, `src/components/TheiaNavBar.tsx`
- **API Endpoints:** `GET /api/project-modes`, `POST /api/project-mode-login`, `GET /api/project-modes/:mode/board`, `POST /api/project-modes/:mode/intake`, `GET /api/project-modes/:mode/evidence/:id`, `GET /api/project-modes/:mode/artifacts/:id`, `POST /api/project-modes/:mode/accept/:id`
- **Prompt Files:** `/srv/aletheia/prompts/POLICY.md` (scoped strictly to NZ Tradies), `SPECIALIST_PROMPTS` & `QUOTE_POLICY` in `server/lib/aletheia-project-modes.ts`
- **SQLite / Data Files:** `/srv/aletheia/data/tradie-leads.db`, `/srv/aletheia/data/tradie-leads-top5.json`, scoped project-mode store directory
- **Upstream Dependencies:** `server/app.ts`, `server/middleware/rate-limit.ts`
- **Downstream Dependents:** `server/lib/aletheia-prompt-assembly.ts`, `server/lib/kanban-store.ts`, `server/routes/project-modes.ts`

### 3. Unified Prompt Assembly, Open-Weight Policy & Bounded Failure Triage
Single runtime-owned prompt compiler, locked 3-tier open-weight model policy (zero Grok/xAI, zero Claude/Anthropic), `CODING_STANDARDS_CONTRACT`, OpenAI-compatible proxy, and bounded once-per-stage failure triage with `StormBreaker` / `LoopDetector` / `bail_out`.

- **Primary Files:**
  - Server: `server/lib/aletheia-prompt-assembly.ts`, `server/lib/aletheia-failure-triage.ts`, `server/lib/aletheia-loop-detector.ts`, `server/lib/aletheia-fault-tolerance.ts`, `server/lib/aletheia-openai-proxy.ts`, `server/lib/aletheia-response-chain.ts`, `server/lib/openrouter-pricing.ts`, `server/lib/aletheia-security.ts`, `server/routes/aletheia-proxy.ts`
- **API Endpoints:** `GET /api/aletheia/v1/models`, `POST /api/aletheia/v1/chat/completions`, `POST /api/aletheia/v1/responses`, `GET /api/aletheia/video/status`, `POST /api/aletheia/security/mode`, `POST /api/aletheia/budget`, `GET /api/aletheia/dlq`, `POST /api/aletheia/dlq/:id/dismiss`, `POST /api/aletheia/dlq/:id/retry`
- **Responses chain:** `server/lib/aletheia-response-chain.ts` keeps an in-memory map of response id to the input that was sent and the output that came back. TTL is 30 minutes. It is not a SQLite store. `previous_response_id` merges that stored input and output into the current `input`, then the field is removed before OpenRouter, which rejects it. An unknown or expired id returns HTTP 400 naming that id. Requests without the field are forwarded unchanged. A successful response is stored under its id.
- **Prompt Files:** `/srv/aletheia/prompts/SOUL.md` (v2; parity is `ensureSoulMdInvariant()` once, not copied onto cards), `/srv/aletheia/prompts/coordinator-persona.md`, `/srv/aletheia/prompts/meta-prompt-compiler.md`, `/srv/aletheia/prompts/inbox-synthesizer.md`, compiled working memory `/srv/aletheia/data/working-memory.md`, `/srv/aletheia/prompts/skills/registry.json` + `SKILL.md`
- **SQLite / Data Files:** `/srv/aletheia/data/spend-budget.json`, `/srv/aletheia/data/security-mode.json`, `/srv/aletheia/data/dlq.json`
- **Upstream Dependencies:** `aletheia-project-modes.ts`, `aletheia-tools.ts`, `openrouter-pricing.ts`
- **Downstream Dependents:** `aletheia-gateway.ts`, `aletheia-tools.ts`, `server/routes/kanban.ts`, `dream-factory-constitution.ts`

### 4. Dual-Speed Obsidian Memory & `:8181` QMD
Two-tier memory retrieval combining fast-path QMD (`http://127.0.0.1:8181`) hybrid search with deep-path SQLite vault graph traversal, Jev screening, and automated session distillation.

- **Primary Files:**
  - Server: `server/lib/vault-memory.ts`, `server/lib/aletheia-jev.ts`, `server/lib/aletheia-journal.ts`, `server/lib/aletheia-morning-brief.ts`, `server/routes/memories.ts`, `server/routes/aletheia-api.ts`
  - Client: `src/features/memory/MemoryEditor.tsx`, `src/features/dashboard/MemoryList.tsx`, `src/features/briefings/`
- **API Endpoints:** `GET /api/aletheia/memory/search`, `POST /api/aletheia/memory/distill`, `GET /api/aletheia/vault/list`, `GET /api/aletheia/vault/note`, `GET|POST /api/aletheia/journal`, `GET|POST /api/aletheia/briefings*`
- **Prompt Files:** compiled working memory `/srv/aletheia/data/working-memory.md` (prompt assembly reads this; Dream Mode writes it), `/srv/aletheia/prompts/inbox-synthesizer.md`
- **SQLite / Data Files:** `/srv/aletheia/data/vault-graph.sqlite`, `/srv/aletheia/data/qmd/`, `/srv/aletheia/data/qmd-config/`, `/srv/aletheia/data/journal-index.json`, `/srv/aletheia/data/morning-brief-latest.json`, `/srv/aletheia/data/stop-briefings.json`
- **Upstream Dependencies:** `aletheia-vault-index.ts`, `aletheia-jev.ts`, `dream-consolidations.ts`, `openrouter-pricing.ts`, local QMD daemon (`:8181`)
- **Downstream Dependents:** `aletheia-gateway.ts`, `aletheia-tools.ts`, `aletheia-reader.ts`, `aletheia-journal.ts`, `server/routes/aletheia-api.ts`

### 5. Dual-Map Indexing (Vault TOC & Codebase Graph / `impact_check`)
SQLite-backed structural indexes for both the Obsidian vault (`vault-graph.sqlite`) and the codebase (`code-graph.sqlite`), exposing symbol lookup, TOC navigation, co-change coupling, and pre-edit `impact_check`.

- **Primary Files:**
  - Server: `server/lib/aletheia-vault-index.ts`, `server/lib/aletheia-code-graph.ts`, `server/lib/aletheia-context-map.ts`, `server/lib/aletheia-tools.ts`
- **API Endpoints / Tools:** Exposed via registered agent tools in `aletheia-tools.ts` (`impact_check`, vault TOC / graph search, code graph symbol & dependency queries) and injected into `aletheia-gateway.ts` context maps
- **Prompt Files:** Referenced by Pre-Flight Impact Gate in `/srv/aletheia/prompts/coordinator-persona.md` and `CODING_STANDARDS_CONTRACT` (`server/lib/aletheia-prompt-assembly.ts`)
- **SQLite / Data Files:** `/srv/aletheia/data/code-graph.sqlite` (`645` files, `3,163` symbols, `2,808` edges, `3,462` co-change pairs), `/srv/aletheia/data/vault-graph.sqlite` (`491` notes, `1,773` links, `1,014` tags)
- **Upstream Dependencies:** `openrouter-pricing.ts`, Node built-in `node:sqlite`
- **Downstream Dependents:** `aletheia-context-map.ts`, `vault-memory.ts`, `aletheia-gateway.ts`, `aletheia-tools.ts`

### 6. Dream Mode & Dream Factory ZTE (`L0` Dry-Run + SIM Ledger)
Overnight Dream consolidations and Zero-Touch Engineering (ZTE) pipeline defaulting to `L0` dry-run: anomaly harvester, constitution boundary guard (`SOUL.md` SHA-256 parity + banned paths), 1-mechanism WorkOrder coordinator, git-worktree execution interlock, blind evaluator panel, SIM ledger, and atomic `<15s` canary rollback harness (`127.0.0.1:3848`).

- **Primary Files:**
  - Server: `server/lib/dream-consolidations.ts`, `server/lib/dream-factory-constitution.ts`, `server/lib/dream-factory-sim.ts`, `server/lib/dream-factory-harvester.ts`, `server/lib/dream-factory-coordinator.ts`, `server/lib/dream-factory-worktree.ts`, `server/lib/dream-factory-evaluators.ts`, `server/lib/dream-factory-canary.ts`, `server/lib/dream-factory-orchestrator.ts`, `server/routes/aletheia-api.ts`
  - Client: `src/features/harness/HarnessView.tsx`, `src/features/harness/HarnessInspectorTabs.tsx`
- **API Endpoints:** `GET /api/aletheia/harness/overview`, `POST /api/aletheia/harness/dream-factory/dry-run`, `POST /api/aletheia/harness/consolidations/:id/action`
- **Prompt Files:** Protects `/srv/aletheia/prompts/SOUL.md`, `POLICY.md`, and `MEMORY.md` as Class B Constitution Boundary (permanent refusal on autonomous edits). `ensureSoulMdInvariant()` enforces `EXPECTED_SOUL_MD_SHA256` once against the live file and restores a backup only when that backup hash matches. Dream compiles working memory to `/srv/aletheia/data/working-memory.md`.
- **SQLite / Data Files:** `/srv/aletheia/data/dream-sim.sqlite` (`dream_sim_entries`), `/srv/aletheia/data/dream-consolidations.json`
- **Upstream Dependencies:** `openrouter-pricing.ts`, `node:sqlite`, `/srv/aletheia/prompts/SOUL.md`
- **Downstream Dependents:** `server/routes/aletheia-api.ts`, `src/features/harness/HarnessInspectorTabs.tsx`, `src/features/harness/HarnessView.tsx`

### 7. Durable Pi, Kanban Orchestrator & Harness UI
Durable chat-to-Kanban work tracking, dependency-aware task orchestration, writer leases, masked tool observations, WebPush/notifications, and live Harness inspector UI.

- **Primary Files:**
  - Server: `server/lib/aletheia-harness.ts`, `server/lib/kanban-store.ts`, `server/lib/aletheia-kanban-deps.ts`, `server/lib/kanban-assignee.ts`, `server/lib/kanban-subagent-fallback.ts`, `server/lib/aletheia-envelopes.ts`, `server/lib/aletheia-masking.ts`, `server/lib/aletheia-tool-middleware.ts`, `server/lib/aletheia-worker-fs.ts`, `server/lib/aletheia-writer-lease.ts`, `server/lib/aletheia-todos.ts`, `server/lib/aletheia-notify.ts`, `server/lib/aletheia-webpush.ts`, `server/routes/kanban.ts`, `server/routes/events.ts`
  - Client: `src/features/kanban/`, `src/features/harness/HarnessView.tsx`, `src/features/harness/HarnessInspectorTabs.tsx`, `src/features/workspace/`
- **API Endpoints:** `/api/kanban*`, `POST /api/kanban/tasks` (optional `idempotencyKey` or `Idempotency-Key` header; a repeat returns the existing task), `POST /api/kanban/tasks/:id/execute` (202 immediately, execution continues in the background; the same idempotency key returns the existing task), `POST /api/kanban/tasks/:id/cancel` (deletes a todo, backlog, or review card with no active run; idempotent; refuses an active run; distinct from abort), `DELETE /api/kanban/tasks/:id` (hard delete; idempotent; refuses an active run), `POST /api/kanban/tasks/:id/abort` (unchanged: in-progress with an active run only), `GET /api/aletheia/status`, `GET /api/aletheia/leases`, `GET|POST /api/aletheia/todos`, `POST /api/aletheia/notify*`, `GET /api/aletheia/push/vapid-key`, `POST /api/aletheia/push/subscribe`, `/api/events`, `/api/workspace*`
- **Worker jail:** `server/lib/aletheia-worker-jail.ts` seeds a fresh writable clone into `/srv/aletheia/worktrees/<taskId>` at spawn, owned by `theserver`, with `.git`. When the task names no repository, the source is the aletheia-server checkout `/srv/aletheia/stack/theia-nerve` on `phase2-obsidian-memory`. A named GitHub or `/srv/aletheia/stack/` repository is still the clone source. The bubblewrap command drops to that same uid (`setpriv`), so git and chmod see the owner. The jail keeps the host network. bwrap creates a private `/run` as mode `0700`, which hid the stub resolver from the worker uid, so `github.com` and `registry.npmjs.org` failed inside the jail while the host resolved them. The entry script sets that `/run` to `0755`, and `/etc/resolv.conf` is a mode `0644` copy of the host stub resolver. Fetch-needing tasks are not rejected at dispatch. Writable roots: the task worktree and `/srv/aletheia/data/kanban-artifacts`. `/srv/aletheia/stack/theia-nerve` is read-only. `.env` and secret filenames are masked. Write leases are one per worktree, and read-only task types do not take one. A worker spec over 12,000 characters is rejected before the run with a split instruction. An empty worker result is requeued once with the failure tail, then dead-lettered as `NO_DELIVERABLE` with the last events and a `bail_out` that names `worker_deliverable`. `POST /api/kanban/tasks/:id/cancel` removes todo, backlog, and review cards with no active run. `DELETE` is the hard delete: it refuses an active run and is idempotent.
- **Prompt Files:** `/srv/aletheia/prompts/coordinator-persona.md`, `/srv/aletheia/prompts/meta-prompt-compiler.md`
- **SQLite / Data Files:** `/srv/aletheia/data/kanban-artifacts/`, `/srv/aletheia/data/masked-observations/`, `/srv/aletheia/data/writer-leases/`, `/srv/aletheia/data/todos.json`, `/srv/aletheia/data/push-subscriptions.json`, `/srv/aletheia/data/vapid-keys.json`
- **Upstream Dependencies:** `aletheia-project-modes.ts`, `aletheia-jev.ts`, `mutex.ts`, `aletheia-prompt-assembly.ts`
- **Downstream Dependents:** `aletheia-gateway.ts`, `server/routes/kanban.ts`, `server/routes/aletheia-api.ts`, `src/features/kanban/`, `src/features/harness/`

### 8. Specialist Sub-Agent Templates & Default-Deny Tool Scoping
Strict v1 YAML specialist contract registry (`/srv/aletheia/prompts/specialists/`) with static default-deny tool enforcement, scoped read/write vault roots, strict `nz-tradies` cross-mode isolation, locked 3-tier open-weight routing, and Gate A (`AI_PROPOSED`) bail-out handoff boundaries.

- **Primary Files:**
  - Server: `server/lib/aletheia-specialists.ts`, `server/lib/aletheia-tools.ts`, `server/lib/aletheia-prompt-assembly.ts`, `server/lib/aletheia-gateway.ts`, `server/routes/kanban.ts`, `server/routes/aletheia-api.ts`
  - Client: `src/features/harness/HarnessInspectorTabs.tsx` (`SpecialistsTab`), `src/features/harness/HarnessView.tsx`
- **API Endpoints:** `GET /api/aletheia/harness/overview` (`specialists` templates, per-mode `rosterCounts`, validation errors)
- **Prompt / Template Files:** `/srv/aletheia/prompts/specialists/{dark-factory,debby,kurzgesagt,nz-tradies}/*.yaml` (15 seeded v1 templates; 2 active NZ Tradies quote specialists, 13 candidates)
- **Upstream Dependencies:** `openrouter-pricing.ts`, `zod`
- **Downstream Dependents:** `aletheia-tools.ts`, `aletheia-prompt-assembly.ts`, `aletheia-gateway.ts`, `server/routes/kanban.ts`, `server/routes/aletheia-api.ts`, `src/features/harness/`

---

## Verification & Deploy Commands

```bash
# Typecheck
npx tsc --noEmit

# Full client + server build
npm run build

# Canonical fast pre-deploy Aletheia test gate (38 suites)
npm run test:core

# Live service health check (after restarting aletheia-nerve.service)
curl -sf http://127.0.0.1:30190/health
```
