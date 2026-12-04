# POA ↔ Architecture Agent: integration notes for Raj

POA now calls the Architecture Agent API as described in *Architecture-agent-API.md*, and is tested against a mock
that follows the document. A probe of the live service (4 Dec 2026) matched the document:
- `GET /api/health` returns `{"ok": true}`;
- calls without a key get `401`.

## How POA uses the API

| Step | POA does |
|---|---|
| Start | `POST /api/tdrf/request`. `request_id` is the TDRF number, or POA's request ID before a TDRF record exists. `task_key` is POA's request ID and stays the same for the whole request. |
| Request contents | `project`, `build` (in-scope requirements with acceptance criteria, plus the planned work) and `existing[]` (the project's repositories, `relation: "extend"` when existing code changes, the tech stack). Also `constraints`, `assumptions`, `open_questions`, and `context` (POA's architecture brief and the memory agent's findings). |
| Client timeout | 280 s for the start call (POA runs on Vercel with a 300 s function limit). |
| Retries | The same `request_id` on every attempt, as the document allows. |
| Following the run | `GET links.result` every 45 s, while someone is on the POA dashboard or an agent is active, plus once a day. |
| Document | `GET links.document_json` once `status` is `completed`. POA stores it and passes it to the Jira agent after approval. |
| Readback | POA never answers it: the developer confirms in your UI. |

## Questions POA needs answered

1. **May POA call the API?** The document is written for the TDRF agent. Until the TDRF agent is connected, POA starts
   runs itself. Is that fine, and may POA have its own key?
2. **Gate states.** `gate.state: "pending_approval"` is documented. What are the other values, and who sets them?
   - POA treats any state other than `pending_approval`, `pending` or `rejected` as approved and skips its own approval
     question.
   - Is approval done in your UI? If so, by whom (architect, tech lead or manager)?
   - Our flow wants a manager to approve, and POA currently asks the project's manager itself.
3. **Changes after the document.** When the manager asks for changes, is there an endpoint to send that feedback into
   the same session? Today POA can only tell the developer to continue in your UI.
4. **Notifications.** Could the agent call POA when a run completes or fails, instead of POA polling every 45 s?
   - POA can receive messages at `POST https://poa-control-room.vercel.app/api/flow/messages`.
   - Your agent would get its own POA token for this.
5. **`request_id` before a TDRF number exists.** POA uses its own ID, such as `RUN-AB12CD`. Is that acceptable, or should
   POA always wait for the TDRF record?
6. **Result format.** The document says the result format may still change. Please tell us before changing
   `status`, `links`, `gate`, `standards_compliance` or `key_decisions`: POA reads those fields.
