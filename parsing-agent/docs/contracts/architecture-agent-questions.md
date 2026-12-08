# POA ↔ Architecture Agent: integration notes for Raj

POA now calls the Architecture Agent API as described in *Architecture-agent-API.md*, and is tested against a mock
that follows the document. A probe of the live service (4 Dec 2026) matched the document:
- `GET /api/health` returns `{"ok": true}`;
- calls without a key get `401`.

## How POA uses the API

| Step | POA does |
|---|---|
| Start | `POST /api/tdrf/request`. `request_id` and `task_key` are POA's request ID for the life of the request; the TDRF number goes into `context` (changed after your answer 5). |
| Request contents | `project`, `build` (in-scope requirements with acceptance criteria, plus the planned work) and `existing[]` (the project's repositories, `relation: "extend"` when existing code changes, the tech stack). Also `constraints`, `assumptions`, `open_questions`, and `context` (POA's architecture brief and the memory agent's findings). |
| Client timeout | 280 s for the start call (POA runs on Vercel with a 300 s function limit). |
| Retries | The same `request_id` on every attempt, as the document allows. |
| Following the run | `GET /api/session/{id}/result` every 45 s; once your notifications arrive, at once on each notification and every 10 minutes as a safety net. |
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

## Your answers (4 Dec 2026) and what POA changed

| # | Your answer | POA now |
|---|---|---|
| 1 | POA may start runs with its own key. | Uses `ARCH_AGENT_API_KEY`. **We still need the key on our side** before this runs live. |
| 2 | Only `approved` is approved; POA records the manager's decision. | Only `gate.state == "approved"` counts. The manager approves, asks for changes or rejects in POA, and POA sends `POST /api/session/{id}/approval` with `approver`, `role: "manager"` and `comment`. Changes and rejections need a comment. |
| 3 | Changes go to `POST /api/session/{id}/message`; watch `artifacts.version`. | POA sends "Manager feedback: …" there after `changes_requested`. A timeout counts as "still working". A higher `artifacts.version` replaces the open approval question with one for the new version. With no new version after 15 minutes, POA sends the same message once more, then raises an incident. |
| 4 | Notifications are built; please send a token. | POA accepts your envelope as it is at `POST https://poa-control-room.vercel.app/api/flow/messages`. POA looks the run up by `session_id`, or else `request_id`, then reads `/result` itself: the notification is only a wake-up. After the first notification, polling slows to every 10 minutes. The token must be named `architecture` with scope `flow`; we will send it. |
| 5 | Keep one `request_id` for life. | Fixed: POA's request ID always. The TDRF number goes into `context` as `tdrf.md`. |
| 6 | Announced, additive changes. | POA reads `gate.decided_by` and `artifacts.version`, and builds links from `session_id`. |

### Still open

- **The approval call itself:** POA retries `POST …/approval` on a timeout or 5xx, sending the same decision again.
  Please confirm that recording the same decision twice is harmless.
- **`jira-handoff`:** POA does not use it. The Jira agent fetches the hand-off itself with `architecture_session`.
