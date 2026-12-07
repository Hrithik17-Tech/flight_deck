# How to connect your agent to POA

**For:**
- the TDRF agent (Yash Kadam);
- the Git agent (Swen);
- the coding agent;
- the testing agent;
- the handoff agent.

POA (the Parsing & Orchestration Agent) runs the team pipeline. It takes a request in, confirms the scope and the
project with the requester, checks what already exists with the memory agent, and hands the work on. It also watches
every hop: who has the work, who is late, and what failed. It then tells the right person.

The memory, Architecture and Jira agents are already connected. This document is for the remaining five.

## 1. Where your agent sits

| Stage you report | Your agent | You receive | From | You send next | To |
|---|---|---|---|---|---|
| `TDRF_CREATED` | TDRF | `handoff` `PLANNED`: the plan, requirements, tasks, requester | POA | `result` `TDRF_CREATED` with the TDRF number | POA |
| `ARCH_DRAFTED`, `ARCH_APPROVED` | Architecture (connected) | started by POA | | | |
| `JIRA_CREATED` | Jira (connected) | started by POA | | | |
| `BRANCHED` | Git | `handoff` `JIRA_CREATED`: the tickets | POA | `handoff` `BRANCHED` | coding agent, with a copy to POA |
| `CODED` | Coding | `handoff` `BRANCHED` | Git agent | `handoff` `CODED` | testing agent, with a copy to POA |
| `TESTED` | Testing | `handoff` `CODED` | coding agent | `handoff` `TESTED`, or `handoff` `REWORK` back to coding | handoff agent or coding agent, with a copy to POA |
| `DELIVERED` | Handoff | `handoff` `TESTED` | testing agent | `result` `DELIVERED` | POA |

From Git onwards, the agents hand work **to each other** directly. **Each agent sends POA a copy of every message it
sends to another agent.** That copy is how POA knows where the work is.

## 2. Choose how to connect

**Option A: use POA's message format (recommended).** Your agent receives and sends `poa.msg/v1` messages
(sections 3 to 7). POA needs no extra code: you give us your URL and a token, and you are connected.

**Option B: keep your own API.** This is what the Architecture and Jira agents did. Send us your API document: the
endpoints, authentication, request and response bodies, and status values. We write the connector on POA's side.

You still have to send POA your stage results with Option B, either as `poa.msg/v1` messages or in a format we agree
on. Option A is less work for both sides.

## 3. The message (`poa.msg/v1`)

Every message is one JSON object:

```json
{
  "schema": "poa.msg/v1",
  "message_id": "MSG-8f21a0c3",
  "request_id": "RUN-AB12CD",
  "tdrf_id": "TDRF-00312",
  "task_key": "LP-43",
  "from": "git",
  "to": "coding",
  "type": "handoff",
  "stage": "BRANCHED",
  "seq": 14,
  "idempotency_key": "b6e1c0…",
  "reply_to": "MSG-8e90…",
  "sent_at": "2026-12-05T10:14:05+05:30",
  "payload": { }
}
```

| Field | Rule |
|---|---|
| `request_id` | POA's request ID (`RUN-…`). Copy it from the message you received; never invent one. |
| `tdrf_id` | The TDRF number, once it exists. The TDRF agent sets it first; everyone after copies it. |
| `task_key` | The task or ticket this message is about (for example a Jira key). Empty when the message is about the whole request. |
| `from`, `to` | Agent IDs: `poa`, `memory`, `tdrf`, `architecture`, `jira`, `git`, `coding`, `testing`, `handoff`. `from` must be your own ID. |
| `type` | One of `handoff`, `ack`, `status`, `result`, `question`, `answer`, `command`, `error`. |
| `stage` | For `handoff` and `result`: the stage you have finished (section 1). |
| `seq` | Counts up by 1 for each message you send about one request. POA notices messages that arrive out of order. |
| `idempotency_key` | The same value on every retry of the same message. The receiver drops repeats. |
| `reply_to` | The `message_id` you are answering, if any. |

## 4. Receiving messages from POA

POA sends `POST <your URL>` with the message as the JSON body and these headers:

- `Authorization: Bearer <token>`: a token **you** give us. POA keeps it as a secret on its server.
- Correlation headers carrying the request ID, task key and idempotency key.

| You answer | POA does |
|---|---|
| `2xx` | Delivered. Answer quickly (POA waits up to 30 s); do the work afterwards. |
| `2xx` with messages in the body | Optional: one message, a list, or `{"messages": [...]}`. POA processes them at once, for example an `ack` or a first `status`. |
| `408`, `429`, `5xx`, or no answer | POA retries with the **same** `idempotency_key` after 30 s, 2 min, 10 min and 30 min. After 5 attempts, it tells your agent's owner. |
| other `4xx` | Refused. POA does not retry; it tells your owner and a person decides. |

**Drop repeats:** if you have already processed an `idempotency_key`, answer `2xx` and do nothing.

## 5. Sending messages to POA

`POST https://poa-control-room.vercel.app/api/flow/messages`

- **Header:** `Authorization: Bearer <your POA token>`. We issue one token per agent, named after the agent, and
  send it to you privately.
- **What the token allows:** it can only send pipeline messages, and only as your agent (`from` must match the token).
- **Body:** one `poa.msg/v1` message.

| Answer | Meaning |
|---|---|
| `200 {"accepted": true, "duplicate": false}` | Received. |
| `200 {"accepted": true, "duplicate": true}` | Already received; nothing done again. |
| `401` | The token is missing or wrong. |
| `404` | POA has no request with that `request_id`. |
| `409` | Not accepted, for example `from` is not your agent, or the message is not valid `poa.msg/v1`. The reason is in `detail`. |

Retry on network errors and `5xx` with the same `idempotency_key`.

## 6. What to send, and when

| Type | When | Payload |
|---|---|---|
| `ack` | Optional, when a `2xx` alone is not enough (for example you queue work) | none; set `reply_to` |
| `status` | When you start, and at least once within your time limit (section 8) while you work | `{"state": "working", "message": "…", "waiting_on": "<agent id or person>"}` |
| `handoff` | You finished and pass the work to the next agent (Git, coding, testing) | what the next agent needs; `stage` = the stage you finished |
| `result` | You finished and report to POA (TDRF, handoff) | your result; `stage` = the stage you finished |
| `question` | You need a person to decide something | `{"question": "…", "options": ["…", "…"]}`. POA shows it to the right person and sends the answer back as an `answer` with `reply_to` = your `message_id`. |
| `error` | Something failed that you cannot fix yourself | `{"code": "…", "message": "…"}` |

- **Copies:** POA accepts the copy of an agent-to-agent message as it is, with `to` left as the other agent.
- **`waiting_on` (optional):** fill it when you are blocked on someone. POA uses it to detect agents waiting on each
  other in a circle.
- **Errors:** POA reads the `code` and `message`.
  - Access problems (`401`, `403`, `permission`): POA pauses the task and asks DevOps.
  - Temporary problems (`timeout`, `5xx`, `rate limit`): POA tells your agent to retry.
  - Anything else: a person decides.

### Examples

The TDRF agent reports the TDRF record:

```json
{
  "schema": "poa.msg/v1", "message_id": "MSG-tdrf0001", "request_id": "RUN-AB12CD", "tdrf_id": "TDRF-00312",
  "from": "tdrf", "to": "poa", "type": "result", "stage": "TDRF_CREATED", "seq": 1,
  "idempotency_key": "tdrf-RUN-AB12CD-created", "reply_to": "<message_id of POA's handoff>",
  "payload": {"tdrf_id": "TDRF-00312", "assigned_to": "priya@acme.com", "url": "https://…/TDRF-00312"}
}
```

The Git agent hands a branch to the coding agent, and POA gets the same message as a copy:

```json
{
  "schema": "poa.msg/v1", "message_id": "MSG-git00014", "request_id": "RUN-AB12CD", "tdrf_id": "TDRF-00312",
  "task_key": "LP-43", "from": "git", "to": "coding", "type": "handoff", "stage": "BRANCHED", "seq": 3,
  "idempotency_key": "git-LP-43-branched",
  "payload": {"repo": "leave-api", "branch": "feature/LP-43-half-day-leave", "base": "main",
              "ticket": {"key": "LP-43", "url": "https://…/browse/LP-43"}}
}
```

## 7. Commands POA may send you

`type: "command"`, `payload: {"action": "…", "reason": "…", "by": "…"}`, with `task_key` when the command is about
one task.

| `action` | What your agent should do |
|---|---|
| `status` | Send a `status` message now. |
| `pause` | Stop work on that task, keep its state, and send `status` with `"state": "paused"`. |
| `resume` | Continue a paused task. |
| `retry` | Try the last failed step again. |
| `cancel` | Stop and clean up: the request was cancelled. No more messages about it are needed. |
| `change` | The scope changed: read `reason`, then send a `status` with what you will do. |
| `unblocked` | TDRF agent only. Code this request was waiting for is free now: the older request was delivered or cancelled. `freed_by` lists those requests, `still_blocked_by` any that still hold code, `code_areas` what is now locked for this request. Tasks whose `blocked_by_requests` are all in `freed_by` may start. |

Answer every command with `2xx`.

## 8. Time limits and what the monitor does

Each agent has a time limit per stage. These are POA's defaults; tell us if yours should be different.

| Agent | Time limit |
|---|---|
| TDRF | 60 min |
| Git | 30 min |
| Coding | 24 h |
| Testing | 12 h |
| Handoff | 2 h |

If POA hears nothing from the agent that owns the next stage within its limit, it asks that agent for its `status`
and tells the agent's owner. A `status` message within the limit avoids this.

**Rework:** testing may send a task back to coding (`stage: "REWORK"`) up to 2 times. After that, POA pauses the task
and a person decides.

**Code locks:** in the hand-off to the TDRF agent, each task lists `code_areas`. A task also lists
`blocked_by_requests` when an older request is already changing the same code. Please do not start a blocked task
before that request is finished. POA shows the block on the request ("Waiting on"). When the older request is
delivered or cancelled, POA locks the code for the waiting request and sends the TDRF agent an `unblocked` command
(section 7).

## 9. What POA sends the TDRF and Git agents

**TDRF agent: `handoff` `PLANNED`.** The payload has:
- `title`;
- `project`: `project`, `repos`, `product_owner`, `manager` and `jira_key`;
- `requester`, plus `fallback_owner` (assign the TDRF to the requester, or to the fallback owner when there is no
  requester);
- `scope`: selected, parked and dropped items;
- `requirements`, each with acceptance criteria;
- `impact`;
- `tasks`: key, title, type, description, `depends_on`, `priority`, `code_areas`, `blocked_by_requests`;
- `links` to POA's architecture brief and report.

POA starts the Architecture Agent itself once you report `TDRF_CREATED`.

**Git agent: `handoff` `JIRA_CREATED`.** The payload has:
- `tdrf_id`;
- `tickets`: `key`, `summary`, `project` and `url` of each Jira ticket;
- `project`: including `repos`;
- `architecture_session`.

## 10. Checklist to go live

Send us:

1. Option A or B (for B, your API document);
2. your URL for POA's messages (A), or your API's base URL (B);
3. the token POA should send you, privately (not in a document or a shared channel);
4. who owns the agent (POA tells them about problems);
5. your time limit, if POA's default does not fit.

We send you your POA token, privately. Then we run one test request together, end to end.

Questions: ask the POA owner. The full rules are in `poa/flow/envelope.py` in the POA repository.
