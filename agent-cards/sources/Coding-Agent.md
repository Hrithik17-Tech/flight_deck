# Coding agent

Takes a branch from the Git agent, writes the code the ticket asks for, following the Architecture agent's design,
proves it with the repository's own build and tests, pushes it, and hands it to the testing agent.

## The flow

| Step | What happens |
|---|---|
| 1. Receive | The Git agent sends `handoff` `BRANCHED` with `{repo, branch, base, ticket}`. The server records a job and answers `2xx` at once. |
| 2. Clone | A worker clones the branch on its own host. The GitHub token stays on the worker: it is not in the sandbox, the command line or `.git/config`. |
| 3. Understand | The worker fetches the architecture (`/api/runs/{id}/handoff/architecture.md`) and the task context from POA, maps the repository and detects its toolchains. |
| 4. Baseline | Build, tests and lint run before any change, so failures that already existed are not blamed on the agent. |
| 5. Plan | The model writes a plan as JSON: its understanding, files, steps, tests and risks. |
| 6. Implement | A tool loop: list, read, search, write, edit, run commands in the sandbox, show the diff, ask a person. |
| 7. Verify gate | `finish` is refused until the build, tests and lint are no worse than the baseline and tests were added or changed. Repeated failures move the work to a stronger model (`CODING_ESCALATION_MODEL`). |
| 8. Review | A separate model call reviews the diff against the ticket, the acceptance criteria and the architecture. Blocker and major findings go back to the coder, at most twice. |
| 9. Deliver | Commit and push to the branch, then `handoff` `CODED` to testing, with a copy to POA. The payload has the commit, changed files, tests, check results, review, cost and model. |

**Rework:** a `handoff` `REWORK` from testing starts a new job on the same branch, with testing's findings in the brief.

**Bugs:** the instructions require reproducing the bug first: a failing test, then a root-cause fix, kept as a regression test.

## Stopping for people

| Situation | What the agent does |
|---|---|
| The $10 budget for the task is spent | Pushes the work in progress and sends a `question`: "Add $10 and continue" or "Stop". |
| The ticket is truly ambiguous | The model calls `ask_person` and the agent sends a `question`. |
| Verification still fails after 4 repair rounds, or 120 steps are used | Sends a `question`: "Continue" or "A developer takes over". |
| A person answers | The answer goes into the brief and the job is requeued. It continues from the branch plus its saved progress, on any worker. |
| POA commands `pause`, `resume`, `retry`, `cancel`, `status` or `change` | The agent acts on each one. The worker checks for commands between steps. |

## Any language

Toolchains are detected from manifest files at the root and in sub-folders up to three levels deep, so a monorepo
gets one toolchain per project:

- Python, Node/TypeScript (npm, pnpm, yarn, bun), Go, Rust
- Java (Maven, Gradle), Kotlin, Scala (sbt)
- .NET, Ruby, PHP, Elixir, Swift, Dart/Flutter, Haskell
- C/C++ (CMake, Make)

Anything else runs in the polyglot image. There the model reads the README and the CI files to find the
commands.

A repository can declare its own commands in `.coding-agent.json`. See [toolchains.py](toolchains.py).

## Scale and safety

- **Stateless workers.** Workers on any number of hosts share one Postgres database. Jobs are claimed with
  `FOR UPDATE SKIP LOCKED` and leases. If a worker dies, its job returns to the queue. Only one job runs per branch.
- **Isolated sandboxes.** Each job gets its own Docker container with limits on CPU, memory and processes,
  no added privileges, and no secrets in its environment.
- **No git metadata in the sandbox.** The git metadata is never mounted, so code in the sandbox cannot plant git
  hooks that would run on the worker.
- **Tools stay in the repository.** The file tools refuse paths outside the repository and inside `.git`.
- **Reliable messages.** Messages to POA go through a durable outbox and are retried with the same idempotency key.
  The inbound endpoint drops repeated messages.
- **Budget control.** Cost is metered from the token counts OpenAI returns, with the cached-token discount.
  A model the API key cannot use is replaced automatically, in the order of `CODING_FALLBACK_MODELS`.

## Run it

```bash
python -m coding_agent serve --port 8090      # inbound endpoint for POA
python -m coding_agent worker --concurrency 2 # as many as you need, on as many hosts as you need
python -m coding_agent detect path/to/repo    # show the build and test commands it would use
```

Or `docker compose -f coding_agent/deploy/docker-compose.yml up -d --scale worker=4`.

Build the fallback image once:

```bash
docker build -t delulu/coding-sandbox:latest -f coding_agent/deploy/sandbox-polyglot.Dockerfile .
```

| Setting | Meaning |
|---|---|
| `OPENAI_API_KEY` | Key for the OpenAI API. |
| `CODING_MODEL`, `CODING_ESCALATION_MODEL`, `CODING_REVIEW_MODEL`, `CODING_FALLBACK_MODELS` | Default to `gpt-4.1`, `gpt-5` and `gpt-4.1`; the fallbacks default to `gpt-5,gpt-4.1,gpt-5-mini,gpt-4.1-mini`. |
| `CODING_BUDGET_USD` | Per task; default 10. |
| `CODING_POA_TOKEN` | The coding agent's POA token, with scopes `flow` and `handoff:read`. |
| `CODING_INBOUND_TOKEN` | What POA sends as `Bearer` to `POST /messages`. Give it to POA as the coding agent's inbound token. |
| `CODING_GIT_TOKEN` | A GitHub token with contents read/write on the target repositories. |
| `CODING_GIT_URL_TEMPLATE` or `CODING_REPO_MAP` | How a repo name becomes a clone URL, for example `https://github.com/acme/{repo}.git`. |
| `CODING_DATABASE_URL` | Postgres for production; SQLite works on one machine. |
| `CODING_SANDBOX` | `docker`, or `local` (development only: no isolation). |
| `CODING_SANDBOX_NETWORK`, `_CPUS`, `_MEMORY` | Sandbox limits. |
| `CODING_NEXT_AGENT_URL`, `CODING_NEXT_AGENT_TOKEN` | The testing agent's endpoint, once it exists. Until then only POA gets the `CODED` message. |

Endpoints: `POST /messages` (POA), `GET /health`, `GET /jobs` and `GET /jobs/{id}` (the inbound token is
required).
