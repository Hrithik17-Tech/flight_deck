"""POA's connections to the other pipeline agents (delivery plan, Track A).

  correlation      C1: request id + task / ticket keys + idempotency key on every message, log line and webhook
  agent_auth       a token per agent with scopes (replaces the shared POA_AGENT_TOKEN)
  jira             Jira sync: ticket specs -> issues, status both ways, update / close after a requirement change
  scm              pull-request result bridge: pull-request, review and CI events -> C6 agent results
  flight_control   C7 gate events to and from Flight Control (Step Functions task tokens)
  sync             runs every connected integration for a run; idempotent, so it is safe to call after every step

Every outbound integration is a reconciliation (desired state vs. what was last sent), never a fire-and-forget
event: a failed call is simply redone by the next sync, and a repeated sync sends nothing new.
"""
