# Coordinator Supervisor & Notification Loop — Spec v0.1

Status: DRAFT. Not implemented. Author: Friday, 6 Dec 2026.

## 1. Problem

Friday only executes while Esra is speaking. Every long-running job (factory
dispatch, coding agent, render) completes into silence. On 6 Dec the
`fix-theia-voice-harness-tts-si` card died into the dead-letter queue and the
only detector was Esra asking "is it done?". That is the defect this spec
closes: not a prettier dashboard, but a supervisor that notices, acts by
policy, and escalates only when it genuinely needs a human.

## 2. Non-goals

- Not a second agent loop competing with the desktop loop.
- Not unbounded retry. Every retry costs money and can loop.
- Not a replacement for Stop-Briefings. Briefings remain the human gate.

## 3. Architecture

    aletheia-server                          local-workstation (desktop)
    ---------------                          ------------------
    supervisor (cron, 60s tick)
      -> reads kanban + DLQ
      -> classifies failure
      -> acts by policy
      -> writes notification row  --->  poller (5s) -> TTS -> speak
                                        HUD badge on failure

The desktop already knows the server origin. The server does not know the
desktop. So the desktop polls. Push (SSE/WS) is a later optimisation, not v1.

## 4. Components

### 4.1 Supervisor (server, `server/supervisor/`)
Runs on a 60s tick under a lease so two instances cannot both act.

Each tick:
1. Read kanban tasks in `review` / `in-progress` and DLQ entries.
2. Classify each terminal failure into a cause class:
   - `no_deliverable` — worker finished without output
   - `test_failure` — a suite assertion blocked the merge
   - `infra` — proxy, auth, timeout, 5xx
   - `scope` — task spec too broad, worker ran out of rounds
3. Decide an action from the policy table (4.3).
4. Emit an event row.

### 4.2 Policy table (v1)

| cause            | action                                   | attempts |
|------------------|------------------------------------------|----------|
| `no_deliverable` | re-dispatch, halve the scope, same model | 1        |
| `test_failure`   | re-dispatch with the failing assertion inline | 1 |
| `infra`          | no retry; escalate immediately           | 0        |
| `scope`          | re-dispatch split into two cards         | 1        |

After the attempt budget is spent the card goes to `blocked` and a Stop-Briefing
is raised. The supervisor never silently drops a card.

### 4.3 Caps (hard, checked before any dispatch)

- Per-run cap: USD 0.75 (existing).
- Daily cap: USD 5.00 (existing).
- Supervisor sub-budget: USD 1.00/day, its own counter. Exhausted means
  escalate-only, no re-dispatch.
- Max 3 supervisor-initiated dispatches per hour.
- Max 1 retry per card. Ever. A card that failed twice is a human problem.

### 4.4 Notification contract (server)
`GET /api/aletheia/notifications?since=<cursor>` returns
`{ cursor, items: [{ id, kind, severity, title, body, taskId, createdAt }] }`
where `kind` is `task_done | task_failed | briefing | supervisor_action` and
`severity` is `info | warn | critical`. Rows are append-only and expire after
7 days.

### 4.5 Poller (desktop)
`app/lib/notify/poller.ts`, 5s interval, cursor persisted to disk so a restart
does not replay or lose events.

- `info` -> speak one sentence, no interruption if already speaking.
- `warn` -> speak and show a HUD badge.
- `critical` -> speak immediately, pre-empting, and pin a HUD panel.

Speech reuses the existing TTS path. No new audio stack.

## 5. Failure modes

- Server unreachable: poller backs off 5s -> 60s, stays silent, never spams.
- Duplicate event: dedupe on id.
- Supervisor crash: next tick re-reads state; actions are idempotent by taskId.
- Runaway: caps are checked before dispatch, not after.

## 6. Staging

1. Notification endpoint + desktop poller, read-only. Supervisor not built yet.
   This alone fixes "I had to ask".
2. Supervisor with escalate-only policy. It watches, it reports, it does not act.
3. Enable re-dispatch for `no_deliverable` and `test_failure` only.
4. Only then consider the tool-bridge inversion (separate card).

Step 1 is the one that matters and it is small.

## 7. Open questions

- Does the supervisor run as a cron in theia-nerve or as a durable-pi session?
  Cron is simpler; durable-pi gives it memory across ticks.
- Should `critical` pre-empt Friday mid-sentence? Default: yes, once.
- Where do notification rows live — SQLite table or JSONL? SQLite, matching
  existing state.
