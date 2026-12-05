# POA ↔ memory agent: integration notes for Nikhil

POA now uses the project knowledge graph's MCP server with the **intake** key, for the `alumni` project. I tested it
against the live server on 4 Dec 2026:
- `initialize`, `tools/list` and `tools/call` all work without a session;
- without a key the server returns `401`;
- with the intake key, any other project gets `{"error": 403}`;
- the graph was current at commit `wt-ba4af904c69d`.

## How POA uses the server

| Step | POA does |
|---|---|
| Freshness | Calls `graph_freshness` once per request and records the indexed commit with the answers. If `current` is false, every feature is marked "graph is behind". |
| What exists | Calls `search` first (free); no hit at all means *missing*. Otherwise calls `ask_project`, 5 features at a time, with `style: "short"`. `task` is `<TDRF or run id>/<feature key>`. The question asks for "Yes, Partly or No first", then the screens, APIs, tables and tests that exist and what is missing. |
| Reading the answer | The first word becomes *exists*, *partial* or *missing*. Routes, `file:line` references and graph IDs in the text are kept as evidence. |
| Project list | POA does not ask the server which project a request is about, because each key reads one project. POA picks the project from its own register. |

In the live test, three features took 16.5 s in total, between 4 and 16 s each.

## Questions POA needs answered

1. **The same question gives different answers.** "Can a student request a mentor?" was answered "Yes" once and
   "Partly" a few minutes later. POA uses that first word to decide whether to ask the requester "this already exists,
   should we still change it?". Could `ask_project` return a machine-readable verdict alongside the text? For example:
   `{"verdict": "exists" | "partial" | "missing", "evidence": [node IDs], "missing": [...]}`.
2. **Several features in one call?** A request can have 10–40 features, and POA makes one call per feature. Is there a
   rate limit, or a better tool for checking many features at once? Would `context_pack` with a spec key fit better
   once the TDRF exists?
3. **Projects.** Which projects will the graph hold besides `alumni`? Will POA get one intake key per project, or one key
   that can read several?
4. **Answers that look unsure.** In one answer the route `POST /api/mentors/request` was described as
   "implementation missing in the indexed graph results". Should POA treat such routes as existing or not?
5. **Notifications.** When the graph is re-indexed, can the server tell POA, so that open requests can be re-checked?
   - POA can receive messages at `POST https://poa-control-room.vercel.app/api/flow/messages`.
   - Your agent would get its own POA token for this.
6. **Logging.** Every call carries `task` (the TDRF or run id). Can you see POA's calls in your logs by that id? POA can
   send another field if that helps.

## Your answers (4 Dec 2026) and what POA changed

| # | Your answer | POA now |
|---|---|---|
| 1 | Different answers are expected; a structured verdict is planned. Until then, treat "Partly" like "Yes". | "Partly" is asked about like "Yes" ("partly exists"). POA already reads `{"verdict", "evidence", "missing", "graph_commit"}`, as JSON or under `result`, as soon as `ask_project` returns it. |
| 2 | No rate limit; use `search` first; about 50 s per call; daily AI budget. | `search` runs first with the feature's title and search terms. No hit at all means *missing*, with no AI call. Otherwise `ask_project`, 5 at a time. When the budget runs out, the features are marked *unknown*; if none can be answered, POA uses its own scan and the plan needs a person's approval. |
| 3 | One key can read several projects; `project` per call. | Every call sends `project` from POA's project register (`memory_project`). |
| 4 | Count a route only with its exact path or node ID; unsure wording is *unconfirmed*. | Routes in sentences such as "missing in the indexed graph" are listed as *unconfirmed*, never *missing*. A Yes/Partly with no exact evidence becomes *unconfirmed*. Unconfirmed items reach the gap analysis marked "check before relying on it". |
| 5 | Re-index messages are planned; you need the format and a token. | POA accepts your proposed body as it is (details in `memory-agent-requests.md`). Open requests on that project that were checked on an older commit are marked, with a note on the request. |
| 6 | Every call is logged with `task`. | POA keeps `<TDRF or run id>/<feature key>`. |
