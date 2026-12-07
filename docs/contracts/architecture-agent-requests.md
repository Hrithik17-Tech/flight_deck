# POA → Architecture Agent: three requests

Thanks for the answers. POA now follows them, and the changes are live on `https://poa-control-room.vercel.app`:

- Only `gate.state == "approved"` counts as approved.
- `request_id` stays POA's request ID for the life of the request. The TDRF number goes into `context`.
- The manager's decision is recorded with `POST /api/session/{id}/approval`.
- Changes are sent with `POST /api/session/{id}/message`. A timeout counts as "still working", and POA watches
  `artifacts.version`.
- Your notifications are accepted.

Details: `docs/contracts/architecture-agent-questions.md`, section "Your answers (4 Dec 2026) and what POA changed".

## 1. POA's API key

Your answers say POA has its own key. Please send it to us privately (not in a shared channel or a document). We store
it as a secret on our server, never in code. Until we have it, POA cannot start runs.

## 2. Turn on notifications to POA

Your notification token is the one we sent you separately. Please store it as a secret.

| | |
|---|---|
| Endpoint | `POST https://poa-control-room.vercel.app/api/flow/messages` |
| Header | `Authorization: Bearer <the token we sent>` |
| Body | Your format as it is (`type`, `source: "architecture-agent"`, `session_id`, `request_id`, `status`, `document_version`, …). No POA-specific envelope is needed. |

- **What POA does with a notification:** it finds the request by `session_id` (or `request_id`) and reads
  `/api/session/{id}/result` straight away. The notification only tells POA when to look; POA never acts on its
  content.
- **Polling:** after the first notification for a run, POA polls that run every 10 minutes as a safety net. Missed
  notifications are fine.
- **Responses you may get:**

| Code | Meaning |
|---|---|
| `200` | Received. |
| `401` | The token is missing or wrong. |
| `403` | A different agent's token was used. |
| `404` | POA has no request for that session, for example a run POA did not start. You can ignore this. |

- **The token:** it can only send messages to POA. If it leaks, tell us and we will replace it.

## 3. One check on approvals

If the approval call times out or returns a 5xx, POA sends **the same decision** to `POST /api/session/{id}/approval`
again. Please confirm that recording the same decision twice is harmless: no duplicate log entry, and the gate stays
the same.

## Answers (Raj Shrivastav, 7 Dec 2026)

| Request | Answer | POA now |
|---|---|---|
| 1. API key | Sent privately. It can start and read runs, record approvals and send messages, but cannot change model settings (403). | Stored as the Vercel secret `ARCH_AGENT_API_KEY`. Checked: the API accepts it (404 for an unknown session) and rejects calls without it (401). |
| 2. Notifications | On. Events `architecture.status_changed` (a revised document carries `document_version`) and `architecture.approval_recorded`, in the agent's own format. POA's token is stored as a secret on their side. | Handled as wake-ups: POA reads the run itself. POA accepts only `Authorization: Bearer <token>` (no `X-API-Key`, no cookie). A missing or wrong token gets `401 {"detail":"login required"}`. |
| 3. Approval retries | Harmless. Sending the same decision, approver, role and comment again for the same document version changes nothing, and the response has `"unchanged": true`. A different comment, or the same decision on a newer version, is a new decision. | POA resends a decision only after a timeout, with the same text, so a retry can never record a second decision. |
