# Testing agent

Owner: Dhruv Patel. Stage 8 of the team pipeline: the coding agent delivers a commit (`CODED`), the testing agent
proves it, and either hands it on (`TESTED`, to the handoff agent) or sends back what the change broke (`REWORK`,
to the coding agent). POA gets a copy of every message, as with every agent.

It runs no AI model, so testing costs nothing per request and the same commit always gets the same verdict.

## What it does with each delivery

1. Clones the branch with a read-only token and checks out the exact commit the coding agent delivered.
2. Runs the repository's own checks in a sandbox: build, tests and lint for each toolchain (about 15 languages are
   detected; `.coding-agent.json` can set them), plus any commands the repository lists in `.testing-agent.json`.
3. If something fails, runs the same checks on the base branch. Only what the change broke goes back to coding.
   Failures that were already on main are reported as notes.
4. If the branch has a running preview, it also runs the repository's smoke checks against that URL (status code and
   expected text).
5. Decides:

| Result | Message |
|---|---|
| Everything the change touched passes | `TESTED` to the handoff agent, with the check summary and notes |
| The change broke something | `REWORK` to the coding agent, with each finding and its output |
| Still failing after `TESTING_MAX_REWORK` rounds (default 2) | A question to a person through POA: send back again, accept, or stop |
| The repository has no tests | A question to a person: accept as tested by the build and lint, or send back to add tests |
| Git or the sandbox fails | An `error` to POA (for example `permission` when the token cannot read the repository) |

## What stays with a person

The test agent in Dhruv's MCP server (API, browser and load tools, Jira findings) is for people testing through
Claude, and its confirmation rules still apply. This agent never files Jira tickets and never runs load tests. A
finding goes back to the coding agent as rework. Raising a ticket or running a load test remains a person's decision.

Dhruv's API and browser suites plug in through the repository rather than through this agent:

```json
{
  "checks": [{"name": "api", "cmd": "pytest -q tests/api"}, {"name": "ui", "cmd": "npx playwright test", "root": "web"}],
  "smoke": [{"path": "/health", "expect": 200}, {"path": "/leave", "contains": "Apply for leave"}]
}
```

Commands in `checks` run in the same sandbox as the tests. They have no secrets and cannot reach git metadata.

## Run it

```
python -m testing_agent serve --port 8091 --with-worker 2      # or: docker compose -f testing_agent/deploy/docker-compose.yml up -d
```

| Setting | |
|---|---|
| `TESTING_INBOUND_TOKEN` | What the coding agent and POA send as Bearer to `POST /messages` |
| `TESTING_POA_TOKEN` | The testing agent's POA token (issued by POA, scope `flow`) |
| `TESTING_CODING_URL`, `TESTING_CODING_TOKEN` | Where `REWORK` goes: the coding agent's `/messages` and its inbound token |
| `TESTING_HANDOFF_URL`, `TESTING_HANDOFF_TOKEN` | Where `TESTED` goes (the handoff agent). Until one exists, leave empty: POA still records `TESTED` |
| `TESTING_GIT_TOKEN` | GitHub token with read access to the repositories |
| `TESTING_DATABASE_URL` | Postgres for production (it may be the coding agent's database: the tables are `testing_*`); SQLite by default |
| `TESTING_PREVIEW_URL_TEMPLATE` | Optional: the branch preview, e.g. `https://app-git-{branch_slug}-team.vercel.app` |
| `TESTING_MAX_REWORK` | Rounds of rework before a person decides (default `POA_MAX_REWORK`, else 2) |
| `TESTING_SANDBOX` | `docker` (default) or `local` (development only: no isolation) |

The coding agent needs `CODING_NEXT_AGENT_URL=<this>/messages` and `CODING_NEXT_AGENT_TOKEN=<TESTING_INBOUND_TOKEN>`.
POA needs the testing agent in `POA_TEAM_AGENTS` so it can send commands and answers.
