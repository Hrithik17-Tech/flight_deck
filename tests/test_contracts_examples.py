"""The example messages in docs/contracts are accepted by POA (consumer-side contract tests)."""
import json
from pathlib import Path

from poa.contracts import AgentResult
from poa.integrations.correlation import CONTRACT, Correlation
from poa.integrations.scm import parse

DOCS = Path(__file__).resolve().parent.parent / "docs" / "contracts"


def load(name):
    return json.loads((DOCS / name).read_text(encoding="utf-8"))


def test_c1_example_round_trips():
    ex = load("c1-correlation.example.json")
    c = Correlation.from_headers(ex["headers"])
    assert c.headers() == ex["headers"] and c.as_dict() == ex["body_field"]["correlation"]
    assert ex["headers"]["X-POA-Contract"] == CONTRACT


def test_c6_example_is_a_valid_agent_result():
    r = AgentResult.model_validate(load("c6-agent-result.example.json"))
    assert r.pull_request.state == "open" and r.ci_checks[0].conclusion == "success"
    assert r.task_id.split(":") == [r.request_id, r.task_key]


def test_scm_and_c7_examples():
    ev = parse(load("scm-event.example.json"), {})[0]
    assert ev.target() == ("RUN-AB12CD", "T-01")
    c7 = load("c7-gate-event.example.json")
    assert c7["outbound_poa_to_flight_control"]["schema"] == "poa.gate_event/v1"
    assert {"gate_id", "request_id", "decision", "decided_by"} <= set(c7["inbound_decision"])
