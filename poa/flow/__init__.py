"""The team pipeline: POA and the team's agents, talking both ways (agreed flow of 3 Dec 2026).

  1 Intake        Mochi / e-mail / POA screens -> POA
  2 Understand    POA reads and analyses; asks the requester what to build (scope) and which project
  3 Memory        memory agent (Nikhil Jaiswal): what exists already -> POA analyses impact, gaps, priorities
  4 TDRF          POA -> TDRF agent (Yash Kadam): record + assignment (requester, else product owner)
  5 Architecture  TDRF -> architecture agent (Raj Shrivastav) -> manager approval -> Jira agent (Dhruv Patel)
  6 Git           Jira -> Git agent (Swen): branches -> coding agent
  7 Code          coding agent
  8 Test/deliver  testing agent -> handoff agent -> requester

Modules
  envelope   poa.msg/v1: one message format for every agent, both directions
  config     the team agents (URLs, tokens, timeouts) and the project register (repos, product owner, manager)
  transport  sends a message over HTTP; an agent may answer in the HTTP response
  engine     the POA side of the flow: requester questions, memory check, hand-off, inbound messages, outbox
  monitor    flow monitor sub-agent: watches every hop, timers, order, loops, deadlocks; raises incidents
  resolver   resolver sub-agent: acts on each incident; answers "where is my request?"
"""
