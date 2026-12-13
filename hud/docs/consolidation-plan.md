# Consolidation Plan

This is an analysis of the current checkout. It does not refactor or delete runtime code.

## Repository Map

- `app/` is the Next.js application. `app/api/` contains the local HTTP surface, `app/components/` contains the desktop and HUD UI, and `app/lib/` contains client helpers plus `app/lib/server/` for Node-only work.
- `scripts/` contains the Python computer-use and local-voice programs. `voice/` contains the voice models and manifests used by the local voice sidecar.
- `firmware/`, `public/firmware/`, `cad/`, and `elements/` contain device, asset, and modeling support rather than the main application shell.
- Electron is referenced by `package.json`, but this checkout has no `electron/` source, no `tsconfig.electron.json`, and no `dist-electron/main.js`.

## Duplication And Double Stacks

### Coding Agents

There are two complete coding-agent stacks:

- `app/lib/server/coder/` launches an external Codex app-server, persists Codex threads, translates app-server notifications, and handles coding-session approvals and limits.
- `app/lib/server/agent/` is an in-process task agent. `backend.ts` talks to the Responses API, `engine.ts` runs the tool loop, and the surrounding modules own policy, tools, retries, and task persistence.

Both implement model-to-tools-to-model loops, limits, cancellation, approval gates, tool result shaping, and durable status. They should share the model transport, usage accounting, limit values, approval policy, and public status shapes first. After that, keep one execution engine and make the other a thin adapter. Do not merge the file-editing sandbox behavior into the task engine until the external Codex contract is settled.

### Model Calls

The model transport is split across:

- `app/lib/aiProxy.ts` for provider URLs and headers.
- `app/lib/server/models.ts` for small role-based Responses and Chat Completions calls.
- `app/lib/server/agent/backend.ts` for Responses sessions and `previous_response_id`.
- `app/api/voice/chat/route.ts` for the voice-to-Responses translator and the owner-mode Chat Completions path.
- `app/lib/message/store.ts` and `app/lib/localVoice.ts` for the typed and voice tool loops.

These should share endpoint naming, request/error formatting, retry rules, usage extraction, and the round budget. The wire split itself is real: Codex 0.174 rejects `wire_api = "chat"` and uses Responses-only fields, while the voice owner path uses Chat Completions. Inspection checked hosted tools (`web_search`), `previous_response_id`, and input items; all are present in the Codex transport or coder session path. Keep the split explicit until the Aletheia server provides a Responses-compatible endpoint or the coder engine is replaced.

### Voice

`app/lib/localVoice.ts` owns the voice model/tool loop. `app/api/voice/chat/route.ts` is its HTTP/model adapter. `scripts/local_voice.py` and `app/lib/server/localVoiceSidecar.ts` are the ASR/TTS sidecar and should remain a separate process boundary. Consolidate the request contract and shared limits, not the audio process.

### Computer Use And Shell Work

Computer use is exposed through `app/api/computer-use/` and `app/api/skills-engine/computer-use/`, while both eventually use `scripts/computer_use.py` and `app/lib/server/computerGate.ts`. Shell execution also appears in `app/api/shell/`, `app/lib/server/shellRun.ts`, skills shell handlers, and agent tools. Put the policy and process wrapper in one server module and leave the route/tool names as compatibility surfaces while callers migrate.

### Tool Registration

`app/lib/functions.ts` is a large release-snapshot dispatcher, while `agent-tools.ts`, `claude-tools.ts`, `coder-tools.ts`, `cad-tools.ts`, and the other `*-tools.ts` files register overlapping abilities. Inventory call sites before moving anything. The first safe merge is a single registry with one source of truth for names, descriptions, and availability; execution implementations can remain in their domain modules.

## Release-Snapshot And Dead-Code Findings

- `app/api/claude/` returns a permanent policy refusal, but `app/lib/claude-tools.ts` still advertises and calls `claude_agent`. That path is dead or guaranteed to fail and should be removed only after the tool registry no longer exposes it.
- Root `server.js` is a generated Next standalone server with stale CI-specific configuration (`configOrigin: next.config.ts` and `outputFileTracingRoot: D:\\a\\JarvisV5\\JarvisV5`). `start-aletheia-jarvis.ps1` uses `.next/standalone/server.js`, not this file. Treat root `server.js` as snapshot output until proven otherwise.
- `electron-scripts/` was missing in full. The build path now has `build-python.js`, `optimize-assets.js`, `postbuild.js`, `build-next.js`, and `build-electron.js`. The dev and release scripts `free-port.js`, `wait-for-port.js`, `https-proxy.js`, `firmware-local.js`, `package-firmware.js`, `fetch-coder.js`, `clean-release.js`, and `builder-config.js` are still absent.
- The Electron runtime entry is missing: `package.json` expects `dist-electron/main.js`; `electron/`, `tsconfig.electron.json`, and `dist-electron/` are absent. The app needs the main process to load the Next UI, start or attach the loopback AI bridge, pass `JARVIS_SCRIPTS_DIR`, and coordinate local voice/computer-use sidecars and desktop events. Those pieces cannot be reconstructed safely from the renderer and server code alone.
- `docs/computer-use.md` correctly records that `scripts/dist/computer_use.exe` is absent and that source execution needs Python 3 plus `openai`, `pillow`, `mss`, and `pyautogui`.
- `.next/`, `tsconfig.tsbuildinfo`, and `*.log` are generated or ignored snapshot artifacts. They should not drive source cleanup decisions.

## Recommended Order

1. Resolve the coder wire contract. Either add a Responses-compatible `/api/aletheia/v1/responses` route or replace the Codex engine with a chat-compatible engine. Do not hide a 404 with a fallback.
2. Centralize model wire metadata, endpoint errors, retries, usage, and the shared round budget.
3. Extract common agent-session interfaces and limits, then make the Codex engine and in-process agent adapters implement them.
4. Consolidate tool registration and shell/computer-use policy after call-site inventory.
5. Remove the disabled Claude path, stale generated server file, and unused snapshot exports only after tests cover the replacement.

## Leave Alone For Now

Keep the Python source-run fallback, the local voice sidecar boundary, firmware assets, widget runtime, and the existing uncommitted `localIdentity.ts` fix and `docs/computer-use.md`. Do not invent an Electron main process or a new model protocol from the renderer code.
