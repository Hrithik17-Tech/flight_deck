# POA → memory agent: requests

Thanks for the answers. POA now follows them (details: `memory-agent-questions.md`, section "Your answers (4 Dec 2026)
and what POA changed"):

- **`search` first:** POA calls `search` first and makes no AI call when there is no hit at all.
- **"Partly":** counts like "Yes" when POA asks the requester.
- **Unsure routes:** a route counts only when its exact path or node ID is quoted; unsure wording is marked
  *unconfirmed*.
- **Calls:** every call sends `project`, and `task` stays `<TDRF or run id>/<feature key>`.

A live check on 5 Dec 2026 (alumni, 3 features, 44 s):
- the bitcoin feature was settled by `search` alone;
- the mentor request cited the exact route `POST /api/v1/mentors/{mentor_id}/request`.

## 1. Answers still cite routes that do not exist

For event registration, `ask_project` answered "Partly" and cited `POST /api/events/register`. The real route is
`POST /api/v1/events/{event_id}/register`. The wrong path was not in an "unsure" sentence, so POA cannot tell it from a
real one.

POA cannot check it itself either:
- `search` does not return routes;
- the intake key may not call `endpoint_impl` (`403: role intake may not call endpoint_impl`).

Please do one of these:
- **Preferred:** ship the structured verdict with checked evidence. POA already reads it, with no change on our side.
- Or allow the intake key to call `endpoint_impl`, so that POA can confirm each cited route.

## 2. Re-index messages

POA accepts your proposed body as it is:

| | |
|---|---|
| Endpoint | `POST https://poa-control-room.vercel.app/api/flow/messages` |
| Header | `Authorization: Bearer <the token we send you privately>` |
| Body | `{"project", "branch", "commit", "previous_commit", "at", "coverage_score"}` |

Please also add `"type": "memory.reindexed"` and `"source": "project-memory"`, so the message is recognised by its
content and not only by your token.

What POA does with the message:
- It marks open requests on that project whose check used an older commit, and adds a note to each.
- It does not re-run anything automatically.

Responses:

| Code | Meaning |
|---|---|
| `200` | Received. The response lists the requests it marked. |
| `401` | The token is missing or wrong. |
| `403` | Another agent's token was used. |
| `422` | `project` or `commit` is missing. |

The token can only send messages to POA, and we will send it to you privately.

## 3. `trainers_portal_android` on POA's intake key

Please add it to the key's allowed projects. Tell us when it is done, and we will add the project to POA's project
register.
