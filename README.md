# POA — Parsing & Orchestration Agent

POA turns requirement sources into verified work: BRDs, meeting transcripts, e-mails, tickets, chat, and requests from
Mochi or Granola. It works out what the business needs, checks the existing code, plans the work as a task graph,
hands each task to an agent, verifies the result independently, and recovers from failures. A human makes the
decisions that matter at two gates:

```
sources ─► intake & normalization ─► requirement analysis ─► Gate A: clarify? ─► project scan, gap & impact
        ─► solution + task DAG ─► routing & risk ─► Gate B: approve? ─► contracts ─► isolated workspaces
        ─► agents ─► independent verification (L1–L4) ─► recovery / retry ─► merge ─► report & learning
```

**Principles**

* **The LLM proposes; code decides.** Every model answer must match a schema, and deterministic checks then verify it:
  - quotes must be verbatim from the source;
  - EXISTING / EXTEND needs real `file:line@revision` evidence;
  - an EXISTING claim must be proven by a test task;
  - the DAG must be acyclic and cover every requirement;
  - policy can raise a task's risk but never lower it;
  - text addressed to an AI agent inside a source is flagged as possible prompt injection and never becomes a requirement.
* **Success is evidence, not a claim.** POA runs the project's tests itself in an isolated git worktree and compares
  the actual diff with what the agent says it changed. Then an independent verifier reviews the work. A failed
  deterministic check can never be overridden by a model.
* **Bounded recovery.** Failures are classified as transient, execution, verification, specification, planning or
  blocked:
  - the retryable ones are retried with the verifier's feedback, up to the retry limit;
  - the rest are escalated to a human.
* **Traceable and auditable.** Every requirement cites its sources. Every task cites requirements and code evidence.
  Every state change is an event. Every model call is logged with its tokens, cost and latency.
* **Controlled learning.** Only user-confirmed or code-, test- or execution-verified knowledge is reused as fact.
  Inferences are stored as hypotheses only.

Design and status: [docs/architecture/01-architecture-proposal.md](docs/architecture/01-architecture-proposal.md) · Live run reports: [run 1](docs/demo/live-run-1-report.md), [run 2](docs/demo/live-run-2-report.md)

## Setup

```bash
python -m venv .venv
.venv/Scripts/pip install -e ".[dev]"        # Windows; use .venv/bin/pip elsewhere
.venv/Scripts/python -m pytest              # test suite
```

Put model credentials in `.env`, which git ignores:

```
OPENAI_API_KEY=...          # or ANTHROPIC_API_KEY=...
```

| `POA_LLM_BACKEND` | Default when | Models (`config/models.toml`) |
|---|---|---|
| `anthropic` | `ANTHROPIC_API_KEY` set | `claude-opus-5-5` for every role |
| `openai` | `OPENAI_API_KEY` set | `gpt-4.1-mini` (the models available to the configured key) |
| `handoff` | no key | Each request is written to `.poa/handoff/<run>/llm/*.request.md`. Any Claude session or a person writes the JSON answer, then `poa resume <run>`. |

## Dashboard

```bash
poa serve            # http://127.0.0.1:8765
```

* **Overview** shows the business KPIs:
  - tasks verified and first-pass rate;
  - false successes caught (the agent said "done" but verification disagreed);
  - open failures;
  - model spend and cost per verified task;
  - median time to plan.

  It also has a **"needs your decision"** queue and charts for task outcomes, verification verdicts, spend by day
  and role, and failures by category.
* **Run detail** has:
  - stage progress and the decision panels (answer clarifications, approve or reject the plan, retry or cancel
    blocked tasks);
  - requirements with their source quotes;
  - gap and impact with code evidence;
  - the task graph;
  - each task's contract, the agent's claim, and verification check by check;
  - failures, the activity log, cost per call, and the report.
* **Agents** shows results, pass rate, failed verifications, blocked tasks, duration and cost per agent.
  **Failures**, **Knowledge** and **Model usage** each have their own page.
* **New run** lets you paste text or upload BRD, PDF, DOCX, VTT, EML, JSON or image files (screenshots,
  whiteboard photos and diagrams are transcribed by the `vision` role; their text is marked model-derived).

The dashboard has no login and binds to localhost. Put it behind your SSO proxy before sharing it. The acting user
is taken from the "Acting as" field and recorded on every decision.

## Changing requirements while work is in progress

```bash
poa change RUN --text "The monthly report must also include the department; carry-forward is dropped."
```

Execution pauses. The Analyst reports only what the change modifies, adds or removes, each item quoted from the
change request, and POA merges that delta into the approved requirements, so untouched requirements keep their
exact text. For every existing task POA then decides **keep**, **replace**, **cancel**, **rework** (verified work
for a modified requirement) or **review** (verified work for a removed requirement). The Planner plans only the
delta. The change plan always needs approval at Gate B; the impact is applied when you approve it. The dashboard has
a "Request a requirement change" form on running and finished runs.

## Policy levels

Approval mode is resolved as the most restrictive of the global policy (`config/policy.toml`), the project
(`config/projects/<project_id>.toml`), the run (`--approval-mode`), and per-requirement or per-task overrides
(`poa policy RUN --task T-03 --mode approve_all`, or the "stricter approval" control on the approval panel).
Overrides can only tighten approval.

## Dashboard login

Set `POA_DASHBOARD_USERS="alice:<token>,bob:<token>"` to require sign-in. The signed-in user is recorded on every
decision; the "Acting as" field is ignored. API clients can send `Authorization: Bearer <token>`.

## Notifications

Set `POA_NOTIFY_WEBHOOK` (a Slack or Microsoft Teams incoming webhook, or any HTTP endpoint) to get a message whenever
a run needs answers, needs plan approval, has blocked tasks, finishes or is cancelled. `POA_NOTIFY_FORMAT=json` sends a
structured event instead of text, and `POA_PUBLIC_URL` sets the dashboard link in messages. A failing webhook is
logged on the run and never blocks it.

## Running the server

* Runs progress in parallel (`POA_MAX_PARALLEL_RUNS`, default 3). Each run has its own lock, and agent work runs
  outside it, so dashboard actions answer immediately even while tasks are executing.
* If the server is restarted, tasks that were interrupted mid-execution are retried at once.
* `claude-standin` (manual handoff) is off by default, because unattended nobody answers it. Set `available = true` in
  `agents/claude-standin.toml` for a session in which a Claude session or a person answers the handoff files.
* The `llm-standin` test executor runs the contract's `verification_command` itself and fixes its own failures (up
  to 2 rounds, `self_test_rounds` in its manifest) before handing over. POA's independent verification still runs.

## CLI

```bash
poa run --title "Leave enhancements" --source brd.md --source meeting.vtt --project path/to/repo [--execute]
poa report RUN | poa status RUN | poa list
poa clarify RUN --answers answers.md | poa accept RUN --reason "proceed with assumptions"
poa approve RUN [--reason ...] | poa reject RUN --feedback "..."
poa execute RUN                        # orchestrate until idle (dispatch, collect, verify, recover)
poa retry|cancel|accept-task RUN T-03 --reason "..."
poa reassign RUN [T-03 | --all] --agent llm-standin --reason "..."
poa change RUN --text "..."              # requirement change after contracts were issued
poa cancel-run RUN --reason "..."        # stop a run; unfinished tasks are cancelled
poa policy RUN --requirement R-002 --mode approve_all
poa run ... --db-url-env HR_DB_URL         # also introspect a live database (read-only, metadata only)
poa knowledge [--project X] | poa eval [--only 06]
```

## Input formats, parser sub-agents and the parse verifier

Upload requirements in any of these formats, from the dashboard (**New run**: drag and drop, then **Check parsing**) or
the API. Each file goes to a parser sub-agent: a deterministic specialist for one format (`poa/intake/parsers.py`).
The router chooses it from the file's content first and its extension second. A `.txt` that holds JSON goes to the
JSON parser, and a `.json` that is really a Jira issue goes to the ticket parser.

| Sub-agent | Formats |
|---|---|
| text-parser | `.md` `.txt` `.rst`, pasted text |
| docx-parser / pdf-parser | Word, PDF |
| json-parser / jsonl-parser | any JSON: requirement lists, exports, API payloads; JSON Lines |
| yaml-parser | `.yaml` `.yml` |
| csv-parser / xlsx-parser | CSV/TSV backlogs, Excel workbooks (every sheet) |
| xml-parser | XML, ReqIF; entity declarations are refused |
| html-parser | web pages and wiki exports (Confluence, Notion) |
| pptx-parser / odt-parser | PowerPoint decks (presentation order, speaker notes), OpenDocument text |
| transcript-parser | WebVTT, SRT, "Name: text" |
| email-parser / ticket-parser | `.eml`, Jira/GitHub issue JSON |
| image-vision | screenshots and whiteboards, through the vision model; the output is marked model-derived |

Scanned PDF pages (no text layer) are transcribed by the vision sub-agent during analysis. Their segments are listed as
model-derived, so they can never be the verbatim proof for a CONFIRMED requirement.

**Parsing benchmark:** `poa eval --parsing`, `GET /api/evals/parsing`, or the Sub-agents page. It runs 20 deterministic
cases: every format, plus damaged uploads (UTF-16, Windows-1252, Windows line endings, byte-order mark, a wrong or
missing extension). Each case checks routing, the verifier verdict, coverage, and that key requirement sentences stay
whole in one segment.

**Structured formats** (JSON, YAML, CSV, Excel, XML) share one record walker:
- Long text values (statements) become their own segments, so the analyst can quote them verbatim.
- A record's short fields stay together in one "attributes" segment.
- Anchors are paths a human can follow back, e.g. `backlog > sheet Backlog > row 2 (REQ-7 Holiday calendar) > Requirement`.

**The parse verifier** (`poa/intake/verify_parse.py`) re-reads every raw file without using the parser's logic. For
Word it reads the `<w:t>` runs of the XML, for Excel the sheet XML, and for JSON or YAML every key and value. It then
checks:
- **coverage**: how much of the source reached a segment;
- **fidelity**: whether the segments contain anything the source does not;
- ids, anchors, encoding damage and prompt-injection flags.

If a file fails, the run stops at **INTAKE_REVIEW** before any model is called. A human then continues with a reason
or re-uploads the file. Every original is kept by sha256 and can be downloaded from the run page.

**After analysis**, the requirement validator checks the analyst sub-agent's output:
- every quote must be verbatim;
- the coverage check reports every source sentence that states a need ("must", "shall", "should"…) when no
  extracted requirement covers it.

The **Sub-agents** page shows every specialist, its verifier and its track record.

## Existing projects without a local folder

A run can scan the existing code base from:
- **a .zip upload:** New run form, `project_zip`, or `project_archive` in `/api/intake`;
- **a public GitHub repository:** `project_repo` / `--project-repo`, or a line `Project: https://github.com/owner/repo`
  in a requirements e-mail.

How archives are handled:
- **Storage:** the archive is stored once in the database. It is extracted read-only into POA's scratch space, and
  re-extracted when that space has been wiped (as on Vercel).
- **Extraction is defensive:** no absolute paths, no `..`, no symlinks; limits on size, file count and expansion ratio.
- **GitHub only:** POA only contacts api.github.com and codeload.github.com.
- **Evidence names the snapshot:** `github:<commit>` or `zip:<sha>`.

## E-mail intake

Requirements often arrive by e-mail. The e-mail reader & triage sub-agent decides what each message is:

| Kind | What POA does |
|---|---|
| new_requirement | starts a run; the body and every attachment go through the parser sub-agents |
| clarification | a reply in a run's thread (`[RUN-xxxxxx]` in the subject) while it waits: answers Gate A |
| change_request | a reply after planning that changes something: delta analysis and Gate B |
| comment | kept on the run's activity log |
| auto_reply / bulk | out-of-office, bounces, newsletters: ignored |
| needs_review | held in the Inbox until a human starts a run from it |

The reply's quoted history and signature are stripped first. Every message is processed **exactly once**: it is claimed
by Message-ID, so provider retries and parallel pollers cannot double-process it.

E-mail can never approve anything. A From header can be forged, so plan and design approvals stay in the dashboard or
the authenticated requester API. The redactor runs on every e-mail before a model sees it.

There are three ways to connect a mailbox:
- **IMAP polling:** set `POA_IMAP_HOST`, `POA_IMAP_USER` and `POA_IMAP_PASSWORD`, plus optionally `POA_IMAP_FOLDER` and
  `POA_IMAP_POLL_SECONDS`.
  - Local server: it polls by itself.
  - Hosted: a scheduler calls `POST /api/inbound/email/poll` with `Authorization: Bearer $CRON_SECRET`.
  - CLI: `poa mail poll`.
- **Inbound webhook:** point SendGrid Inbound Parse (raw), Mailgun (store and forward, MIME), Postmark or any raw-MIME
  sender at `POST /api/inbound/email?token=$POA_INBOUND_EMAIL_TOKEN`. The endpoint is closed until the token is set.
- **Files:** upload `.eml` files, or run `poa mail import message.eml`.

Other settings:
- `POA_EMAIL_ALLOWED_SENDERS="@company.com,partner@x.com"` limits who may create or change runs.
- With `POA_SMTP_HOST`, `POA_SMTP_USER`, `POA_SMTP_PASSWORD` and `POA_SMTP_FROM`, POA answers e-mail requesters in their
  thread. It sends the Gate A questions, "plan ready" and "completed". A reply to those e-mails is routed back to the run.

## Shared sub-agents (for every agent)

Every sub-agent is a shared service in the hub (`poa/hub.py`):
- **Who calls it:** POA's own pipeline, the design agent, the requester liaison and other teams' agents all use the
  same sub-agents.
- **What it tracks:** the same limits and the same live statistics, visible on the Sub-agents page.

| Sub-agent | Does |
|---|---|
| format-router, document-parser, parse-verifier | read any supported file and verify the parse |
| redactor | credentials always redacted; personal data reported (redacted with `POA_REDACT_PII=1`) |
| email-reader | raw e-mail → thread, new text, attachments, triage |
| deduplicator | repeated or conflicting requirements, within a run and against earlier runs of the project |
| quote-checker, requirement-coverage | verbatim-quote checks; "states a need but is not covered" |
| project-profile, code-search | the run's existing project (folder or archive), with evidence |
| prioritizer | explained task order |
| requirement-extractor, image-transcriber | model sub-agents, with their outputs validated |

**Calling a sub-agent**
- REST: `POST /api/hub/{id}` with `{"input": {...}, "priority": 0-100, "idempotency_key": "..."}`.
- MCP: `POST /mcp` (`initialize`, `tools/list`, `tools/call`).
- In Python: `pipeline.hub.invoke(id, payload, caller="agent:name")`.
- Agents authenticate with `Authorization: Bearer $POA_AGENT_TOKEN` and name themselves with `X-POA-Agent`.

**Many requests at once**
- Each sub-agent has a fixed number of slots. Extra requests queue by priority, with aging, so low priority never starves.
- Waiting is bounded: a saturated sub-agent answers 429 "busy" instead of hanging.
- Identical calls with the same idempotency key run once.
- The work runs in the caller's thread, so no shared pool can starve itself.

**Race conditions and deadlocks**
- Artifact versions are written with retry on conflict.
- Task state changes are compare-and-swap: two workers can never both dispatch the same task.
- Knowledge supersession is compare-and-swap.
- SQLite runs in WAL mode with a busy timeout.
- Every run step holds the run's lock plus a database lease, so it is safe across threads, processes and serverless
  instances.
- Locks are always taken one per thread and with timeouts. Human actions on a busy run get 409 after 20 s instead of
  waiting forever.
- A call made inside a sub-agent never queues, so wait cycles cannot form.
- E-mail and mailbox polling are exactly-once: Message-ID claims, plus a polling lease.

**Prioritisation:** when there are more READY tasks than parallel slots, the prioritiser orders them by:
- business priority (MUST > SHOULD > COULD);
- critical path (how many tasks wait on this one, and the longest chain);
- fail-fast on risk;
- an early start for tasks that end at a human review;
- proof tasks first;
- aging, so nothing starves;
- retry damping.

Every score comes with its reasons, shown in the run's "Next up" card.

## Handoffs to the rest of the TDRF pipeline

POA hands each next agent its input in the shape that agent expects:
- **Architecture Agent:** `GET /api/runs/{id}/handoff/architecture.md`.
- **Jira / Build Agent:** `GET /api/runs/{id}/handoff/jira.json`.
- **Coding agent:** `GET /api/runs/{id}/handoff/context/{task}.md`.
- **Flight Control:** `GET /api/runs/{id}/handoff`.
- **People:** `GET /api/runs/{id}/handoff/readback.md`.

Before Gate A, three more sub-agents check the analysis:
- the DPDP guard;
- the requirement-quality checker;
- the requester's own open questions (Mochi request cards).

Agents can also call the fence check and the knowledge-graph lookup directly.

Contracts, mappings and open items: [docs/architecture/02-pipeline-integration.md](docs/architecture/02-pipeline-integration.md).

## The team pipeline (POA_FLOW=team)

The agreed flow with the team's agents. Turn it on for every run with `POA_FLOW=team`, or per request with
`"flow": "team"` on `POST /api/intake`.

1. **Intake:** Mochi, e-mail or the POA screens. Duplicates are merged.
2. **Understand:** POA reads and analyses the request, then asks the requester:
   - which of the found items to build (the rest are parked);
   - which project it is about, when the request does not say and the match is not clear.
3. **Memory:** POA asks the memory agent what already exists.
   - A feature that exists already goes back to the requester: change it, or keep it as it is.
   - POA then analyses impact and gaps, sets priorities, and locks the code areas so two requests never change the
     same code at once.
4. **TDRF:** POA hands the plan to the TDRF agent, with the requester and the product owner as fallback assignee.
5. **The other agents** (architecture, Jira, Git, coding, testing, handoff) report each stage to POA. When the handoff
   agent reports `DELIVERED`, the request is complete.

Configuration:
- `config/team_agents.toml`: URLs, token variable names and stage time limits. See the `.example` file. An agent with
  no URL is "not connected" and its messages wait in the outbox.
- `config/project_register.toml`: projects, repositories, product owner, manager and Jira key. See the `.example` file.

| Endpoint | Who | What |
|---|---|---|
| `POST /api/flow/messages` | agents (token scope `flow`) | any `poa.msg/v1` message: hand-off copies, results, status, questions, errors, acks |
| `GET /api/runs/{id}/asks`, `POST …/asks/{ask}/answer` | requester, dashboard | POA's questions; e-mail replies such as "1, 3", "all" or "none" also work |
| `GET /api/runs/{id}/flow`, `…/flow/status` | anyone logged in, agents | timeline (messages, incidents, locks); "where is my request?" in one sentence |
| `POST /api/runs/{id}/flow/command` | people | `status`, `pause`, `resume`, `retry`, `cancel` or `change` to any agent |
| `GET /api/flow/incidents`, `POST …/{id}/resolve` | people | what the flow monitor raised and what the resolver did; resolving resumes a paused task |
| `POST /api/inbound/flow/tick` | cron (`CRON_SECRET`) | send due messages and run the monitor (serverless hosts) |

The **flow monitor** watches several things:
- stage order and the agent reporting each stage;
- silent agents, against each agent's stage time;
- unanswered requester questions: a reminder after `POA_REMIND_HOURS`, then escalation after `POA_ESCALATE_HOURS`;
- rework loops above `POA_MAX_REWORK`;
- agents waiting on each other;
- undelivered messages.

The **resolver** acts on each incident:
- retries, and asks the memory agent again;
- continues on POA's own code scan when the memory agent is down, with plan approval by a person;
- pauses a task on an access error until a person resolves it;
- tells owners and escalates.

### The Architecture Agent (Raj Shrivastav)

The Architecture Agent has its own REST API (`https://architecture-agent.vercel.app`), so POA uses an adapter
(`poa/flow/architecture.py`; config: `protocol = "architecture-api"`, key in `ARCH_AGENT_API_KEY`):

1. **Start:** once the TDRF agent reports the TDRF record, POA calls `POST /api/tdrf/request`. While the TDRF agent is
   not connected, POA does this right after the hand-off. The request carries:
   - `request_id` and `task_key`: POA's request ID, kept for the life of the request. A different `request_id` would
     start a second run, so the TDRF number goes into `context` instead;
   - what to build;
   - the existing repositories and tech stack;
   - constraints and assumptions;
   - POA's architecture brief and the memory agent's findings as context.

   The same `request_id` is used on every attempt, so a retry never makes a second run.
2. **Interview:** the developer answers the agent's questions in its own UI. The link is shown on the request in POA.
   - POA polls the run every 45 seconds.
   - Once the agent notifies POA (`POST /api/flow/messages` with the architecture agent's own POA token), each
     notification makes POA check that run at once, and the poll slows to every 10 minutes.
3. **Document ready:** POA stores `document.json` and asks the project's manager to approve it, on the Questions page
   or the request page. Only `gate.state == "approved"` counts as approved.
4. **The manager's decision** is recorded in the agent's gate (`POST /api/session/{id}/approval`):
   - **Approve:** the architecture goes to the Jira agent.
   - **Ask for changes:** a reason is required. POA also sends it to the agent (`POST /api/session/{id}/message`), which
     revises the document in the same session.
     - A revision can take minutes, so a timeout is not a failure.
     - A new `artifacts.version` replaces the open question with a new one for the revised document.
     - With no new version after 15 minutes, POA sends the feedback once more, then raises an incident.
   - **Reject:** a reason is required. Nothing goes to Jira, and the owners are told.
5. **A failed run** is sent once more with the same `request_id`; a second failure goes to a person.

Questions and answers: `docs/contracts/architecture-agent-questions.md` (answered 4 Dec 2026).

### The memory agent (Nikhil Jaiswal)

The memory agent is a project knowledge graph served as an MCP server
(`https://project-memory-ten.vercel.app/mcp?project=alumni`). POA uses an adapter (`poa/flow/memory_mcp.py`; config:
`protocol = "memory-mcp"`, the *intake* key in `MEMORY_AGENT_KEY`).

1. **What exists:** once the project is confirmed, POA checks each confirmed feature, five at a time:
   - `search` first (exact, free): no hit at all means *missing*, with no AI call;
   - otherwise `ask_project`, with "Yes, Partly or No first" and exact routes or node IDs.
   - The answers become *exists / partial / missing / unconfirmed*. A route counts only when its exact path or node
     ID is quoted. Unsure wording ("missing in the indexed graph") is *unconfirmed*, never *missing*.
   - A structured verdict (`verdict`, `evidence`, `missing`) is used as soon as the server sends one.
   - The graph commit (`graph_freshness`) is recorded as the report's revision. When the graph is behind the code,
     every feature says so.
2. **Already exists:** the requester chooses which of the existing and partly existing features should still change.
3. **Gap analysis:** POA's gap analysis uses the answers as evidence; unconfirmed items are marked "check before
   relying on it".
4. **Errors:**
   - A refused or wrong key (401/403) is not retried.
   - An unreachable server is retried by the outbox.
   - When the daily AI budget is used up, features are marked *unknown*.
   - When nothing can be answered, POA continues with its own code scan, and the plan then needs a person's approval.
5. **Re-index messages:** the memory agent's message (`project`, `commit`, …) at `/api/flow/messages`, sent with its
   own POA token, marks open requests that were checked on an older commit. Nothing is re-run automatically.
6. **Limits:**
   - POA picks the project from its register (`memory_project` there) and sends it with every call.
   - POA checks at most 15 features (`POA_MEMORY_MAX_FEATURES`) within 200 s (`POA_MEMORY_BUDGET_S`).

Requests to the memory agent's owner: `docs/contracts/memory-agent-requests.md`.
Questions for the memory agent's owner: `docs/contracts/memory-agent-questions.md`.

### The Jira agent (Dhruv Patel)

The Jira agent has its own REST API (`https://jira-agent-three.vercel.app`), so POA uses an adapter
(`poa/flow/jira_agent.py`; config: `protocol = "jira-api"`, key in `JIRA_AGENT_API_KEY`, `site` for ticket links).

1. **Start:** once the architecture is approved, POA calls `POST /api/sessions` with the architecture session and the
   project's Jira key. The Jira agent fetches the hand-off from the Architecture Agent itself.
   - The same session and project return the same chat, so a retry never duplicates tickets.
2. **A person confirms every ticket.** Each "Ticket n of N … create it? (yes/no)" appears on POA's Questions page for the
   project's product owner. Only that person's answer is sent: "yes", "no", or a change such as "yes, but priority High".
   - POA never answers by itself.
   - POA never resends an answer after an error; the person is asked to check the ticket links and answer again.
   - Answers given in the Jira agent's own screen are picked up by polling.
3. **Finished:** the created tickets (with Jira links) are recorded and handed to the Git agent.

Questions for the API owner: `docs/contracts/jira-agent-questions.md`.

## Connections to the other agents (Track A)

| What | How to switch it on |
|---|---|
| **Request ID (C1)** on every response, webhook, agent dispatch and log line: `X-POA-Request-Id`, `X-POA-Task-Key`, `X-POA-Ticket-Key`, `Idempotency-Key` | always on |
| **A token per agent** with scopes (`hub`, `handoff:read`, `result:write`, `scm:events`, `jira:events`, `gates`) | `poa agent-token issue build-agent --scopes result:write,handoff:read`, or `POST /api/agent-tokens`. Retire the shared token with `POA_AGENT_TOKEN_RETIRED=1` once every agent has its own. |
| **Jira sync**: one issue per task, status both ways, update or close after a requirement change | `POA_JIRA_URL` + `POA_JIRA_EMAIL` + `POA_JIRA_API_TOKEN` (Jira REST), or `POA_JIRA_AGENT_URL` (+ `POA_JIRA_AGENT_TOKEN`) for the Jira Agent. Jira webhook → `POST /api/integrations/jira/webhook`. |
| **Pull-request result bridge**: PR + CI → C6 result; "changes requested" → retry with the review as feedback | point GitHub webhooks or AWS EventBridge (CodeCommit PR, CodeBuild) at `POST /api/integrations/scm/events`. Optional `POA_SCM_REQUIRED_CHECKS`, `POA_GITHUB_TOKEN` (diffs of private repos). |
| **CodeCommit reader**: read-only snapshot for gap analysis; the Context Agent's `repo-context.md` is read as context | `project_repo: "codecommit://<repo>[@<branch>]"` (or `--project-repo`), `pip install boto3`, AWS read-only role, `POA_CODECOMMIT_REGION`. |
| **Flight Control gates (C7)**: gate events out, human decisions in, Step Functions task tokens | `POA_FLIGHT_CONTROL_URL` (+ `POA_FLIGHT_CONTROL_TOKEN`); decisions → `POST /api/integrations/flight-control/gates`. |

All outbound syncs are reconciliations: they run after every orchestration step, send only what changed and retry
on the next step after a failure. `GET /api/runs/{id}/integrations` shows each task's Jira issue, pull request and
CI checks, and which gate events were delivered. Done in Jira or a merged pull request never verifies a task; POA's
own verification decides.

## Hosted version (Vercel)

The dashboard and API run on Vercel as one Python function (`index.py`, `vercel.json`) with Neon Postgres for state:
- `POA_SERVERLESS=1`: there is no background worker. The run page drives the run with
  `POST /api/runs/{id}/step`, one stage per call (each stage takes well under 60 s with gpt-4.1-mini).
- A database lease makes sure two callers never run the same stage twice.
- Raw sources are stored in the database (`blobs`). Results that agents send back by callback are kept in the
  database (`inbox:` artifacts) until the next step collects them.
- Uploads are limited to 4 MB per request.
- There is no access to local project folders, so hosted runs are analysed as new projects. Use a local POA for gap
  analysis against an existing code base.
- Only remote executors (`http`, `mcp`) are available.
- Settings live in Vercel's environment variables:
  - `OPENAI_API_KEY`, `POA_LLM_BACKEND=openai`;
  - `POA_DASHBOARD_USERS` (login, required on a public URL);
  - `DATABASE_URL` (from the Neon integration);
  - optional `POA_INTAKE_TOKEN` / `POA_AGENT_TOKEN`. Without these tokens, the connector endpoints require a
    dashboard login.
- Deploy with `npx vercel deploy --prod`.

## Connecting sources and agents

**Requirement sources** (Mochi, Granola, ticket systems):

```
POST /api/intake {"source": "mochi", "title": "...", "text": "...", "project_path": "...", "requester": "..."}
POST /api/intake {"source": "api", "title": "...", "data": {"requirements": [...]},          # any JSON shape
                  "files": [{"filename": "backlog.xlsx", "content_base64": "..."}]}          # any supported format
POST /api/parse  (multipart: files, text)   # dry run: parser per file, segments, verifier verdict; nothing stored
```

To require a token, set `POA_INTAKE_TOKEN`. Callers then send `Authorization: Bearer <token>`.

**Executor agents** (built by other teams): add `agents/<id>.toml`. The schema is `AgentManifest` in
`poa/contracts/agent.py`; see `agents/_example-real-agent.toml.example` and, for Mochi,
`agents/_mochi.toml.example`.

* Adapters: `handoff` (files), `http` (POST + callback) and `mcp` (a tool on the agent's MCP server, Streamable
  HTTP; see `agents/_mcp-agent.toml.example`).
* An agent receives a `TaskContract`. It contains the objective, scope, business rules, edge cases, acceptance
  criteria, source quotes, code evidence, the workspace path, and the feedback from earlier attempts.
* It answers with an `AgentResult`, in one of two ways:
  - write the result file next to its contract (`handoff` adapter);
  - `POST /api/runs/{run}/tasks/{key}/result` (`http` adapter). An agent that cannot work in the shared workspace
    can send a unified diff as `evidence` with kind `"diff"`.
* The router always prefers a real agent over the test stand-ins, `llm-standin` and `claude-standin`.

## Evaluation

`poa eval` runs 12 representative cases (`evals/cases/`) against the configured backend. The cases cover simple,
contradictory, vague, prompt-injection, existing, extended, new, multi-module, edge-case-heavy, transcript,
non-functional and out-of-scope requirements. They are graded deterministically, and results are saved to
`.poa/evals/`.

## Layout

| Path | What |
|---|---|
| `poa/contracts/` | All schemas: sources, requirements, project/gap, plan, task contract, agent manifest/result, verification, failures, decisions |
| `poa/intake/` | Parser sub-agents and router (`parsers.py`), normalization with anchors, parse verifier (`verify_parse.py`), prompt-injection detection |
| `poa/subagents.py` | Registry of all sub-agents, their verifiers and live statistics |
| `poa/hub.py`, `poa/hub_api.py`, `poa/skills/` | Shared sub-agent hub (slots, priority queue, single-flight, REST + MCP), the deterministic sub-agents (redactor, e-mail triage, deduplicator, prioritiser) and their registry |
| `poa/mail.py` | E-mail intake (IMAP, inbound webhook, .eml), exactly-once processing, replies in the thread |
| `poa/intel/archive.py` | Existing projects as a .zip or public GitHub repository (safe extraction) |
| `poa/evals_parsing.py` | Parsing benchmark |
| `index.py`, `vercel.json`, `requirements.txt` | Hosted (Vercel) entry point and configuration |
| `poa/intel/` | Read-only project scanner: tech stack, symbols, routes, SQL objects, evidence search |
| `poa/analysis/` | Prompts (Analyst, Planner) and deterministic validators |
| `poa/planning/` | DAG validation, agent registry, capability routing |
| `poa/policy/` | Risk floors, approval modes, Gate A rules, limits (parallelism, cost cap) |
| `poa/engine/` | Task state machine, git workspaces |
| `poa/adapters.py` | handoff / http / llm (test) dispatch adapters |
| `poa/verify.py` | Independent verification L1–L4 |
| `poa/execution.py` | Orchestration tick, recovery, human task actions, learning |
| `poa/store/` | Persistence (SQLite/PostgreSQL) + provenance-gated knowledge store |
| `poa/server.py`, `poa/metrics.py`, `poa/static/` | API, business metrics, dashboard |
| `poa/evals.py`, `evals/cases/` | Evaluation harness and cases |
