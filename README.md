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
| transcript-parser | WebVTT, SRT, "Name: text" |
| email-parser / ticket-parser | `.eml`, Jira/GitHub issue JSON |
| image-vision | screenshots and whiteboards, through the vision model; the output is marked model-derived |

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
