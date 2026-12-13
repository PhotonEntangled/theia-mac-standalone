# Aletheia Harness Pull Contract

The desktop makes outbound HTTPS requests to the base URL returned by
`agentProxy('coder')`. It never opens a listener and never exposes a new
authentication surface. Requests carry `Authorization: Bearer <that proxy key>`.

## Claim a queued card

`POST {baseURL}/harness/cards/claim`

Request body:

`{ client: jarvis-desktop, protocol: 1 }`

Return `204` when the queue is empty. Otherwise return `200` with either
`{ card: { ... } }` or the card object itself. A card has:

`id`, `task`, `checkout`, `changedPaths`, and optionally `commitMessage`.

`checkout` is an absolute local directory. `changedPaths` is the complete,
ordinary list of paths the card is allowed to change. It must not include
`app/lib/server/coder/harnessPull.ts`,
`app/lib/server/coder/harnessPreflight.ts`, `app/lib/aiProxy.ts`,
`app/lib/server/coder/sessions.ts`, `app/lib/server/coder/engine.ts`, or
`instrumentation.ts`.

## Report lifecycle and result

`POST {baseURL}/harness/cards/{id}/status`

The desktop sends these bodies in order:

`{ status: claimed, client: jarvis-desktop, at: ... }`

`{ status: running, client: jarvis-desktop, at: ... }`

Then one result body:

`{ status: result, pass: true, diff: ..., commitHash: ..., testCommand: ..., testOutput: ... }`

For a rejection or failure, `pass` is `false`, `diff` and `commitHash` are
empty or null, and `error` contains the concrete reason. The desktop runs the
project test command, stages only `changedPaths`, commits locally with
`git commit --no-verify`, and never runs push, branch switch, stash, or rebase.
