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
| What exists | Calls `ask_project` once per confirmed feature, 5 at a time, with `style: "short"`. `task` is `<TDRF or run id>/<feature key>`. The question asks for "Yes, Partly or No first", then the screens, APIs, tables and tests that exist and what is missing. |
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
