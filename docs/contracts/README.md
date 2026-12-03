# Contracts POA owns or co-owns

One example message per contract. `tests/test_contracts_examples.py` checks that POA accepts each example, so an
example here can never drift from the code. Fields are only ever added, never renamed (delivery plan, Phase 1).

| Contract | Example | Where POA reads or writes it |
|---|---|---|
| C1 request ID and correlation | [c1-correlation.example.json](c1-correlation.example.json) | every response, webhook, agent dispatch and log line (`poa/integrations/correlation.py`) |
| C6 agent result (pull request and CI fields added) | [c6-agent-result.example.json](c6-agent-result.example.json) | `POST /api/runs/{id}/tasks/{key}/result` (`poa/contracts/agent.py`) |
| C7 gate event | [c7-gate-event.example.json](c7-gate-event.example.json) | out: `POA_FLIGHT_CONTROL_URL`; in: `POST /api/integrations/flight-control/gates` |
| Pull-request / CI event (feeds C6) | [scm-event.example.json](scm-event.example.json) | `POST /api/integrations/scm/events` (GitHub and AWS EventBridge formats also accepted) |

C2 (envelope), C3 (architecture brief), C4 (ticket spec) and C5 (context pack) are produced by POA's handoff
endpoints; see [../architecture/02-pipeline-integration.md](../architecture/02-pipeline-integration.md).
