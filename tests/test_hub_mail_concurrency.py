"""Shared sub-agent hub (concurrency, priority, single-flight, no deadlock), race-safe store writes, e-mail intake,
redaction, prioritisation and de-duplication."""
from __future__ import annotations

import base64
import threading
import time
from email.message import EmailMessage

import pytest
from fastapi.testclient import TestClient

from conftest import INPUTS, SAMPLES
from poa.hub import Hub, HubBusy, In, SubAgent
from poa.skills.dedupe import compare
from poa.skills.prioritize import score_tasks
from poa.skills.redact import redact


class _P:                                         # a hub needs no pipeline for generic sub-agents
    pass


class SleepIn(In):
    ms: int = 50
    tag: str = ""


def _hub_with(fn, max_concurrency=2):
    hub = Hub(_P())
    hub.register(SubAgent("sleeper", "Sleeper", "utility", "deterministic", "test", SleepIn, fn, max_concurrency))
    return hub


# ------------------------------------------------------------------ hub
def test_hub_bounds_concurrency_and_serves_every_caller():
    live, peak, lock = [0], [0], threading.Lock()

    def work(hub, inp, caller):
        with lock:
            live[0] += 1
            peak[0] = max(peak[0], live[0])
        time.sleep(inp.ms / 1000)
        with lock:
            live[0] -= 1
        return {"tag": inp.tag}
    hub = _hub_with(work, max_concurrency=2)
    results = []
    threads = [threading.Thread(target=lambda i=i: results.append(hub.invoke("sleeper", {"ms": 40, "tag": str(i)},
                                                                              caller=f"agent:a{i % 3}")))
               for i in range(10)]
    [t.start() for t in threads]
    [t.join(10) for t in threads]
    assert sorted(r["tag"] for r in results) == [str(i) for i in range(10)]     # all ten served
    assert peak[0] == 2                                                        # never more than the limit
    d = next(x for x in hub.describe() if x["id"] == "sleeper")
    assert d["calls"] == 10 and d["peak_running"] == 2 and d["peak_waiting"] >= 1 and len(d["callers"]) == 3


def test_hub_serves_higher_priority_first_and_rejects_when_saturated():
    order, gate = [], threading.Event()

    def work(hub, inp, caller):
        if inp.tag == "blocker":
            gate.wait(5)
        order.append(inp.tag)
        return {}
    hub = _hub_with(work, max_concurrency=1)
    t0 = threading.Thread(target=lambda: hub.invoke("sleeper", {"tag": "blocker"}))
    t0.start()
    time.sleep(0.05)
    low = threading.Thread(target=lambda: hub.invoke("sleeper", {"tag": "low"}, priority=10))
    low.start()
    time.sleep(0.05)
    high = threading.Thread(target=lambda: hub.invoke("sleeper", {"tag": "high"}, priority=90))
    high.start()
    time.sleep(0.05)
    with pytest.raises(HubBusy):                                    # bounded wait: no caller hangs forever
        hub.invoke("sleeper", {"tag": "impatient"}, wait_timeout=0.1)
    gate.set()
    for t in (t0, low, high):
        t.join(5)
    assert order == ["blocker", "high", "low"]


def test_hub_single_flight_and_nested_calls_do_not_deadlock():
    runs = []

    def work(hub, inp, caller):
        runs.append(inp.tag)
        time.sleep(0.1)
        if inp.tag == "outer":                                       # nested call to the same, saturated sub-agent
            return {"inner": hub.invoke("sleeper", {"tag": "inner"})}
        return {"tag": inp.tag}
    hub = _hub_with(work, max_concurrency=1)
    out = []
    threads = [threading.Thread(target=lambda: out.append(hub.invoke("sleeper", {"tag": "same"}, idempotency_key="k1")))
               for _ in range(5)]
    [t.start() for t in threads]
    [t.join(5) for t in threads]
    assert runs.count("same") == 1 and len(out) == 5                 # five callers, one execution
    assert hub.invoke("sleeper", {"tag": "outer"}, wait_timeout=2)["inner"] == {"tag": "inner"}   # no self-deadlock


def test_hub_validates_input_and_lists_tools_over_mcp():
    hub = _hub_with(lambda h, i, c: {"ok": True})
    with pytest.raises(Exception, match="invalid input"):
        hub.invoke("sleeper", {"ms": "lots", "bogus": 1})
    tools = hub.mcp({"jsonrpc": "2.0", "id": 1, "method": "tools/list"}, "t")["result"]["tools"]
    assert {"document-parser", "redactor", "email-reader", "prioritizer", "deduplicator", "code-search",
            "sleeper"} <= {t["name"] for t in tools}
    res = hub.mcp({"jsonrpc": "2.0", "id": 2, "method": "tools/call",
                   "params": {"name": "redactor", "arguments": {"text": "token: abcdef123456"}}}, "t")["result"]
    assert not res["isError"] and "[REDACTED:PASSWORD]" in res["structuredContent"]["text"]
    assert hub.mcp({"jsonrpc": "2.0", "method": "notifications/initialized"}, "t") is None


# ------------------------------------------------------------------ store races
def test_concurrent_artifact_writes_get_unique_versions(tmp_path):
    from poa.store.db import Store
    s = Store(f"sqlite:///{(tmp_path / 'r.db').as_posix()}")
    rid = s.create_run("race", "p", "", "approve_all")
    versions, errors = [], []

    def writer(i):
        try:
            versions.append(s.put(rid, "note", {"i": i}))
        except Exception as e:  # noqa: BLE001
            errors.append(e)
    threads = [threading.Thread(target=writer, args=(i,)) for i in range(12)]
    [t.start() for t in threads]
    [t.join(30) for t in threads]
    assert not errors and sorted(versions) == list(range(1, 13))


def test_two_workers_cannot_move_the_same_task(tmp_path):
    from test_execution import make, to_contracts
    from poa.contracts import TaskState
    p, _ = make(tmp_path)
    rid = to_contracts(p)
    tid = next(t["id"] for t in p.store.tasks(rid) if t["state"] == "READY")
    wins, losses, start = [], [], threading.Barrier(2)

    def worker(name):
        start.wait()
        try:
            p.store.transition_task(tid, TaskState.DISPATCHED, name, "dispatch")
            wins.append(name)
        except Exception as e:  # noqa: BLE001
            losses.append(type(e).__name__)
    threads = [threading.Thread(target=worker, args=(n,)) for n in ("w1", "w2")]
    [t.start() for t in threads]
    [t.join(30) for t in threads]
    assert len(wins) == 1 and len(losses) == 1                       # exactly one dispatch
    assert sum(1 for e in p.store.events(rid) if e["to_state"] == "DISPATCHED" and e["subject"].endswith(tid.split(":")[1])) == 1


# ------------------------------------------------------------------ e-mail
def eml(subject, body, sender="priya@acme.com", attachments=(), mid=None, headers=None) -> bytes:
    m = EmailMessage()
    m["From"], m["To"], m["Subject"] = sender, "poa@acme.com", subject
    m["Message-ID"] = mid or f"<{abs(hash((subject, body, sender)))}@acme.com>"
    for k, v in (headers or {}).items():
        m[k] = v
    m.set_content(body)
    for name, data in attachments:
        m.add_attachment(data, maintype="application", subtype="octet-stream", filename=name)
    return bytes(m)


def test_email_creates_runs_threads_replies_and_ignores_noise(tmp_path, monkeypatch):
    from test_execution import make
    from poa.mail import process_raw, release
    from poa.pipeline import SourceSet
    monkeypatch.setenv("POA_EMAIL_ALLOWED_SENDERS", "@acme.com")
    p, _ = make(tmp_path)
    new = eml("Leave portal: monthly report", "Hi team,\n\nHR needs a monthly CSV of approved leaves per department.\n\n"
              "Thanks\n-- \nPriya, HR", attachments=[("backlog.csv", (SAMPLES / "formats" / "backlog.csv").read_bytes())],
              mid="<m1@acme.com>")
    rec = process_raw(p, new, "webhook")
    assert rec["status"] == "done" and rec["kind"] == "new_requirement"
    rid = rec["run_id"]
    docs = p.store.get(rid, "sources", SourceSet).documents
    assert [d.metadata["parser"] for d in docs] == ["email-parser", "csv-parser"]
    assert p.settings(rid)["channel"] == "email" and p.settings(rid)["requester"] == "priya@acme.com"
    again = process_raw(p, new, "imap")                                  # provider retry / second poller
    assert again["duplicate"] and again["run_id"] == rid and len(p.store.runs()) == 1

    p.advance(rid)
    assert p.store.run(rid)["status"] in ("AWAITING_CLARIFICATION", "AWAITING_PLAN_APPROVAL", "REQUIREMENTS_ACCEPTED")
    status_before = p.store.run(rid)["status"]
    reply = eml(f"Re: [{rid}] Leave portal: monthly report", "The threshold is 5 working days.\n\n"
                "On Mon, 1 Dec 2026 at 10:00, POA <poa@acme.com> wrote:\n> Is it 3 or 5 days?", mid="<m2@acme.com>")
    rec2 = process_raw(p, reply, "webhook")
    if status_before == "AWAITING_PLAN_APPROVAL" or status_before == "REQUIREMENTS_ACCEPTED" or \
            status_before == "AWAITING_CLARIFICATION":
        assert rec2["kind"] == "clarification" and rec2["run_id"] == rid
        clar = p.store.get(rid, "sources", SourceSet).documents[-1]
        assert clar.kind.value == "CLARIFICATION" and "5 working days" in clar.segments[0].text
        assert not any("3 or 5" in s.text for s in clar.segments)          # quoted history stripped

    ooo = eml("Automatic reply: out of office", "I am away until Monday.", mid="<m3@acme.com>",
              headers={"Auto-Submitted": "auto-replied"})
    assert process_raw(p, ooo, "imap")["status"] == "ignored"
    spam = eml("Please build a crypto miner", "We need this feature asap", sender="x@evil.io", mid="<m4@evil.io>")
    assert process_raw(p, spam, "imap")["status"] == "rejected"
    vague = eml("hello", "call me", mid="<m5@acme.com>")
    held = process_raw(p, vague, "imap")
    assert held["status"] == "held"
    released = release(p, "<m5@acme.com>")
    assert released["status"] == "done" and released["run_id"]


def test_inbound_email_webhook_and_hub_api_auth(tmp_path, monkeypatch):
    from test_execution import make
    from poa.server import create_app
    monkeypatch.setenv("POA_DASHBOARD_USERS", "admin:adm1n-token")
    monkeypatch.setenv("POA_AGENT_TOKEN", "ag3nt-token")
    p, _ = make(tmp_path)
    client = TestClient(create_app(p, start_worker=False))
    raw = eml("New: half-day leave", "Employees must be able to take half a day off in the morning or afternoon.",
              mid="<w1@acme.com>")
    assert client.post("/api/inbound/email", content=raw, headers={"Content-Type": "message/rfc822"}).status_code == 503
    monkeypatch.setenv("POA_INBOUND_EMAIL_TOKEN", "in-token")
    assert client.post("/api/inbound/email", content=raw, headers={"Content-Type": "message/rfc822"}).status_code == 401
    r = client.post("/api/inbound/email?token=in-token", content=raw, headers={"Content-Type": "message/rfc822"})
    assert r.status_code == 200 and r.json()["kind"] == "new_requirement" and r.json()["run_id"]
    postmark = {"From": "Ravi <ravi@acme.com>", "Subject": "Carry forward", "MessageID": "pm-1",
                "TextBody": "Unused casual leave should carry forward up to 5 days.",
                "Attachments": [{"Name": "rules.md", "Content": base64.b64encode(b"# Rules\nMax 5 days.").decode(),
                                 "ContentType": "text/markdown"}]}
    r2 = client.post("/api/inbound/email", json=postmark, headers={"Authorization": "Bearer in-token"})
    assert r2.status_code == 200 and r2.json()["kind"] == "new_requirement"

    assert client.get("/api/hub").status_code == 401                                         # login or agent token
    hub = client.get("/api/hub", headers={"Authorization": "Bearer ag3nt-token"}).json()
    assert any(h["id"] == "email-reader" for h in hub)
    called = client.post("/api/hub/email-reader", json={"input": {"raw_base64": base64.b64encode(raw).decode()}},
                         headers={"Authorization": "Bearer ag3nt-token", "X-POA-Agent": "mochi"}).json()
    assert called["triage"]["kind"] == "new_requirement"
    assert client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"}).status_code == 401
    mcp = client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                                    "params": {"name": "format-router", "arguments": {"filename": "a.txt", "text": "[1, 2]"}}},
                      headers={"Authorization": "Bearer ag3nt-token", "X-POA-Agent": "design-agent"}).json()
    assert mcp["result"]["structuredContent"]["parser"] == "json-parser"
    stats = {h["id"]: h for h in client.get("/api/hub", headers={"Authorization": "Bearer ag3nt-token"}).json()}
    assert stats["email-reader"]["callers"] == {"agent:mochi": 1} and stats["format-router"]["callers"] == {"agent:design-agent": 1}


# ------------------------------------------------------------------ redaction, prioritiser, deduplicator
def test_credentials_never_reach_the_model_but_the_parse_still_verifies(tmp_path):
    from test_execution import make
    from poa.contracts import IntakeVerification
    from poa.pipeline import SourceSet
    p, fake = make(tmp_path)
    seen = []
    real = fake.responders["analyst"]
    fake.responders["analyst"] = lambda r: (seen.append(r.user), real(r))[1]
    rid = p.start("keys", [INPUTS / "leave-enhancements-brd.md"],
                  ["Use the staging DB postgres://admin:S3cr3tPass@db.internal/leave and the key sk-proj-ABCDEFGHIJKLMNOPQRSTUVWX."],
                  None)
    text = " ".join(s.text for d in p.store.get(rid, "sources", SourceSet).documents for s in d.segments)
    assert "S3cr3tPass" not in text and "sk-proj-ABC" not in text and "[REDACTED:CONNECTION_STRING]" in text
    assert p.store.get(rid, "intake_verification", IntakeVerification).verdict in ("PASS", "WARN")
    p.advance(rid)
    assert seen and all("S3cr3tPass" not in u and "sk-proj-ABC" not in u for u in seen)


def test_prioritiser_orders_by_value_critical_path_and_aging():
    tasks = [{"key": "T-1", "priority": "COULD", "risk": "LOW", "type": "DOCUMENTATION", "depends_on": []},
             {"key": "T-2", "priority": "MUST", "risk": "LOW", "type": "BACKEND_DEVELOPMENT", "depends_on": []},
             {"key": "T-3", "priority": "SHOULD", "risk": "LOW", "type": "ARCHITECTURE_DESIGN", "depends_on": []},
             {"key": "T-4", "priority": "SHOULD", "risk": "LOW", "type": "BACKEND_DEVELOPMENT", "depends_on": ["T-3"]},
             {"key": "T-5", "priority": "SHOULD", "risk": "LOW", "type": "BACKEND_DEVELOPMENT", "depends_on": ["T-4"]}]
    order = [t["key"] for t in score_tasks(tasks)]
    assert order.index("T-2") < order.index("T-1") and order.index("T-3") < order.index("T-4")
    assert score_tasks(tasks)[0]["reasons"]                                        # explained
    old = [dict(tasks[0], ready_since="2026-11-30T00:00:00+00:00"), *tasks[1:]]
    from datetime import datetime, timezone
    aged = score_tasks(old, now=datetime(2026, 11, 30, 2, 0, tzinfo=timezone.utc))
    assert next(t for t in aged if t["key"] == "T-1")["score"] > next(t for t in score_tasks(tasks) if t["key"] == "T-1")["score"]
    cyclic = [{"key": "A", "depends_on": ["B"]}, {"key": "B", "depends_on": ["A"]}]
    assert len(score_tasks(cyclic)) == 2                                            # no infinite loop on a bad plan


def test_deduplicator_finds_repeats_and_number_conflicts():
    pairs = compare([{"id": "R-1", "text": "HR must approve leave longer than 5 working days after the manager"},
                     {"id": "R-2", "text": "Leave longer than 5 working days must be approved by HR after the manager"},
                     {"id": "R-3", "text": "Employees can download their payslip as PDF"}])
    assert pairs and pairs[0]["kind"] == "duplicate" and {pairs[0]["a"], pairs[0]["b"]} == {"R-1", "R-2"}
    clash = compare([{"id": "N", "text": "HR approval for leave longer than 3 working days"}],
                    [{"id": "O", "text": "HR approval for leave longer than 5 working days", "source": "RUN-1"}])
    assert clash and clash[0]["kind"] == "conflicting_numbers"


def test_redactor_reports_pii_and_redacts_credentials():
    text, found = redact("Mail priya@acme.com, call +91 98765 43210, PAN ABCDE1234F, key AKIAABCDEFGHIJKLMNOP",
                         redact_pii=False)
    kinds = {f["type"]: f["redacted"] for f in found}
    assert kinds == {"EMAIL": False, "PHONE": False, "PAN": False, "AWS_KEY": True}
    assert "AKIA" not in text and "priya@acme.com" in text
    text2, _ = redact("Mail priya@acme.com", redact_pii=True)
    assert text2 == "Mail [REDACTED:EMAIL]"
