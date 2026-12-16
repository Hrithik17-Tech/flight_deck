# Handoff agent

The last stage of the team pipeline. When the testing agent passes a change (`TESTED`), the handoff agent opens the
pull request. It reports `DELIVERED` to POA only after a person has merged it. **It never merges anything**: there is
no merge call in the code, and its GitHub token doesn't need merge rights.

No owner yet.

## What happens

| Event | The handoff agent |
|---|---|
| `TESTED` arrives | Opens a pull request from the task's branch to its base. The title is the ticket; the body has the request link, the summary, the tests added, the check results and testing's notes. If one is already open, it comments the new results on it. Tells POA it is waiting for a person to merge (shown on POA's request page and FlightDeck Live). |
| A person merges it | Reports `DELIVERED` to POA with who merged it and the merge commit. When every Jira ticket of the request is delivered, POA completes the request, frees its code for waiting requests and emails the requester if the request came by email. |
| A person closes it without merging | Asks a person through POA: reopen the pull request, or stop (the request is then not delivered). |
| POA cancels the request | Stops watching. The pull request stays on GitHub for a person to close. |
| GitHub refuses | An `error` to POA (`permission` when the token cannot open pull requests on that repository). |

It checks open pull requests every `HANDOFF_POLL_SECONDS` (default 120).

## Run it

```
python -m handoff_agent serve --port 8094 --with-worker
```

| Setting | |
|---|---|
| `HANDOFF_INBOUND_TOKEN` | What the testing agent and POA send as Bearer to `POST /messages` |
| `HANDOFF_POA_TOKEN` | The handoff agent's POA token (issued by POA, scope `flow`) |
| `HANDOFF_GITHUB_TOKEN` | Fine-grained token: Pull requests read and write, Contents read. No admin, no bypass of branch protection |
| `HANDOFF_REPO_MAP` | Optional JSON: repo name in the hand-off → `owner/repo` (GitHub URLs and `owner/repo` work as they are) |
| `HANDOFF_DATABASE_URL` | Postgres in production (it can share the coding and testing agents' database: its tables are `handoff_*`) |
| `POA_PUBLIC_URL` | POA's address for the link in the pull request |
| `HANDOFF_DRAFT_PR` | `1` to open pull requests as drafts |

The testing agent needs `TESTING_HANDOFF_URL=<this>/messages` and `TESTING_HANDOFF_TOKEN=<HANDOFF_INBOUND_TOKEN>`.
