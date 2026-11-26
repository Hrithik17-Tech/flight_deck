"""Parser sub-agents, the router, the parse verifier, the requirement-coverage check, multi-format intake over the
API, and serverless stepping."""
from __future__ import annotations

import base64
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from conftest import SAMPLES, INPUTS
from poa.contracts import RequirementAnalysis, SourceKind
from poa.intake import parsers
from poa.intake.normalize import IntakeError, load_source, parse_bytes
from poa.intake.verify_parse import verify_document, verify_documents

FORMATS = SAMPLES / "formats"
EXPECTED = {"requirements.json": "json-parser", "requirements.jsonl": "jsonl-parser", "requirements.yaml": "yaml-parser",
            "backlog.csv": "csv-parser", "backlog.xlsx": "xlsx-parser", "requirements.xml": "xml-parser",
            "wiki-page.html": "html-parser", "meeting.srt": "transcript-parser"}


@pytest.mark.parametrize("name,parser", sorted(EXPECTED.items()))
def test_every_format_is_routed_parsed_and_verified(tmp_path, name, parser):
    doc = load_source(FORMATS / name, 1, tmp_path)
    assert doc.metadata["parser"] == parser and doc.segments
    v = verify_document(doc, (FORMATS / name).read_bytes())
    assert v.verdict == "PASS", v.checks
    assert v.coverage == 1.0 and v.fidelity == 1.0


def test_structured_records_keep_verbatim_statements_and_path_anchors(tmp_path):
    doc = load_source(FORMATS / "requirements.json", 1, tmp_path)
    crit = next(s for s in doc.segments if s.text == "A half-day request must state morning or afternoon.")
    assert "requirements[0] (REQ-1 Half-day leave) > acceptance_criteria[0]" in crit.anchor
    assert crit.section_path == ["requirements", "REQ-1 Half-day leave", "acceptance_criteria"]
    attrs = next(s for s in doc.segments if s.anchor.endswith("(REQ-2 Manager reminder) > attributes"))
    assert "priority: Medium" in attrs.text and "tags: email, workflow" in attrs.text
    rows = load_source(FORMATS / "backlog.xlsx", 2, tmp_path)
    assert rows.kind == SourceKind.SPREADSHEET and rows.metadata["rows"] == "2"
    assert any(s.anchor == "backlog > sheet Backlog > row 2 (REQ-7 Holiday calendar) > Requirement" for s in rows.segments)


def test_router_trusts_content_over_extension(tmp_path):
    data = (FORMATS / "requirements.json").read_bytes()
    assert parsers.route(data, "pasted.txt")[0].id == "json-parser"
    ticket = json.dumps({"key": "HR-12", "summary": "Export", "description": "HR needs a CSV export of approved leaves."})
    assert parsers.route(ticket.encode(), "HR-12.json")[0].id == "ticket-parser"
    assert parsers.route(b"Plain notes.\nThe portal must show the balance.\n", "notes")[0].id == "text-parser"
    doc = parse_bytes(b'{"title": broken', "bad.json", 1, tmp_path)           # promised JSON, got text: reported
    assert doc.kind == SourceKind.TEXT and any("not valid JSON" in w for w in doc.warnings)
    with pytest.raises(IntakeError, match="unsupported format"):
        parse_bytes(b"\x00\x01\x02\x03binary", "blob.bin", 1, tmp_path)
    with pytest.raises(IntakeError, match="entity"):
        parse_bytes(b'<?xml version="1.0"?><!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>', "evil.xml", 1, tmp_path)


def test_parse_verifier_catches_lost_and_invented_text(tmp_path):
    data = (INPUTS / "leave-enhancements-brd.md").read_bytes()
    doc = load_source(INPUTS / "leave-enhancements-brd.md", 1, tmp_path)
    assert verify_document(doc, data).verdict == "PASS"
    lossy = doc.model_copy(update={"segments": doc.segments[:len(doc.segments) // 2]})
    v = verify_document(lossy, data)
    assert v.verdict == "FAIL" and v.coverage < 0.9 and v.missed_samples
    invented = doc.model_copy(update={"segments": [doc.segments[0].model_copy(
        update={"text": doc.segments[0].text + " plus a blockchain ledger with quantum encryption"})] + doc.segments[1:]})
    v = verify_document(invented, data)
    assert v.verdict == "FAIL" and next(c for c in v.checks if c.name == "fidelity").status == "FAIL"
    dup = doc.model_copy(update={"segments": [doc.segments[0], doc.segments[0], *doc.segments[1:]]})
    assert next(c for c in verify_document(dup, data).checks if c.name == "ids").status == "FAIL"


def test_failed_parse_verification_stops_the_run_until_a_human_accepts(pipeline, monkeypatch):
    real = parsers.STRUCTURED["json-parser"]

    def lossy(b, data, meta):                       # a broken sub-agent that drops half of the records
        real(b, data, meta)
        del b.segments[len(b.segments) // 2:]
    monkeypatch.setitem(parsers.STRUCTURED, "json-parser", lossy)
    rid = pipeline.start("json", [FORMATS / "requirements.json"], [], None)
    assert pipeline.store.run(rid)["status"] == "INTAKE_REVIEW"
    assert pipeline.advance(rid) == "INTAKE_REVIEW"                        # nothing runs on unverified input
    from poa.pipeline import WorkflowError
    with pytest.raises(WorkflowError):
        pipeline.accept_intake(rid, "alice", "")
    pipeline.accept_intake(rid, "alice", "checked the file by hand; the dropped records are obsolete")
    assert pipeline.store.run(rid)["status"] == "INTAKE_DONE"
    from poa.pipeline import SourceSet
    blob = pipeline.store.get_blob(pipeline.store.get(rid, "sources", SourceSet).documents[0].sha256)
    assert blob and blob[1] == (FORMATS / "requirements.json").read_bytes()  # raw source kept in the store


def test_requirement_coverage_reports_needs_nobody_extracted(tmp_path):
    from conftest import analysis_response
    from poa.analysis.validate import validate_requirements
    docs = [load_source(INPUTS / "leave-enhancements-brd.md", 1, tmp_path),
            load_source(INPUTS / "hr-sync-meeting.vtt", 2, tmp_path), load_source(INPUTS / "email-from-vendor.eml", 3, tmp_path)]
    a = RequirementAnalysis.model_validate(analysis_response(clarified=True))
    _, issues = validate_requirements(a, docs)
    missed = [i for i in issues if i.code == "POSSIBLY_MISSED_REQUIREMENT"]
    flagged = {i.subject for i in missed}
    assert not flagged & {"S1-005", "S1-007", "S1-010"}                  # cited by a requirement: covered
    assert "S1-011" in flagged                                           # carry-forward: its only quote was made up
    assert not any(s.text.endswith("?") for d in docs for s in d.segments if s.id in flagged)   # questions are no needs
    injected = docs[2].metadata.get("suspected_injection", "").split(",")
    assert not any(i.subject in injected for i in missed)                                     # never asks to obey it


def test_api_formats_parse_preview_and_structured_intake(tmp_path):
    from test_execution import make
    from poa.server import create_app
    p, _ = make(tmp_path)
    client = TestClient(create_app(p, start_worker=False))
    ids = {f["id"] for f in client.get("/api/formats").json()}
    assert {"json-parser", "csv-parser", "xlsx-parser", "yaml-parser", "xml-parser", "html-parser", "pdf-parser"} <= ids
    files = [("files", (n, (FORMATS / n).read_bytes())) for n in ("backlog.csv", "requirements.yaml")]
    prev = client.post("/api/parse", files=files, data={"text": "The portal must show the balance."}).json()["documents"]
    assert [d["parser"] for d in prev] == ["csv-parser", "yaml-parser", "text-parser"]
    assert all(d["verification"]["verdict"] == "PASS" for d in prev) and p.store.runs() == []   # dry run: nothing stored
    bad = client.post("/api/parse", files=[("files", ("x.bin", b"\x00\x01binary"))]).json()["documents"][0]
    assert "unsupported format" in bad["error"]

    r = client.post("/api/intake", json={"source": "api", "title": "structured",
                                         "data": json.loads((FORMATS / "requirements.json").read_text(encoding="utf-8")),
                                         "files": [{"filename": "backlog.xlsx", "content_base64":
                                                    base64.b64encode((FORMATS / "backlog.xlsx").read_bytes()).decode()}]})
    assert r.status_code == 200 and r.json()["status"] != "INTAKE_REVIEW"        # parsed and verified
    d = client.get(f"/api/runs/{r.json()['run_id']}").json()
    assert {s["parser"] for s in d["sources"]} == {"json-parser", "xlsx-parser"}
    assert d["intake_verification"]["verdict"] == "PASS"
    raw = client.get(f"/api/runs/{r.json()['run_id']}/sources/DOC-01/raw")
    assert raw.status_code == 200 and raw.content == (FORMATS / "backlog.xlsx").read_bytes()
    assert client.post("/api/intake", json={"title": "empty"}).status_code == 422
    assert client.post("/api/intake", json={"title": "x", "files": [{"filename": "a.bin", "content_base64": "AAEC"}]}).status_code == 422
    sub = client.get("/api/subagents").json()
    xlsx = next(a for a in sub["parsers"] if a["id"] == "xlsx-parser")
    assert xlsx["documents"] == 1 and xlsx["pass"] == 1
    assert sub["verifiers"][0]["id"] == "parse-verifier" and sub["verifiers"][0]["documents"] == 2


def test_serverless_mode_steps_one_stage_per_call_under_a_lease(tmp_path, monkeypatch):
    from test_execution import make
    from poa.server import create_app
    monkeypatch.setenv("POA_SERVERLESS", "1")
    p, _ = make(tmp_path)
    client = TestClient(create_app(p))
    me = client.get("/api/me").json()
    assert me["mode"] == "serverless" and me["project_scan"] is False
    assert client.post("/api/intake", json={"title": "x", "text": "y", "project_path": str(tmp_path)}).status_code == 400
    rid = client.post("/api/intake", json={"source": "chat", "title": "CSV", "text": (INPUTS / "leave-enhancements-brd.md")
                                           .read_text(encoding="utf-8")}).json()["run_id"]
    assert p.store.run(rid)["status"] == "INTAKE_DONE"                  # nothing runs in the background
    assert p.store.try_lease(rid, "someone-else", 60)
    assert client.post(f"/api/runs/{rid}/step").json()["busy"] is True   # another caller holds the run
    p.store.release_lease(rid, "someone-else")
    seen = []
    for _ in range(6):
        r = client.post(f"/api/runs/{rid}/step").json()
        seen.append(r["status"])
        if not r["more"]:
            break
    assert seen[0] in ("AWAITING_CLARIFICATION", "REQUIREMENTS_ACCEPTED") and len(seen) >= 1


def test_public_serverless_host_closes_connector_endpoints_without_their_tokens(tmp_path, monkeypatch):
    from test_execution import make
    from poa.server import create_app
    monkeypatch.setenv("POA_SERVERLESS", "1")
    monkeypatch.setenv("POA_DASHBOARD_USERS", "admin:t0k3n-admin")
    p, _ = make(tmp_path)
    client = TestClient(create_app(p))
    assert client.post("/api/intake", json={"title": "x", "text": "y"}).status_code == 401
    assert client.post("/api/runs/RUN-X/tasks/T-01/result", json={}).status_code == 401
    ok = client.post("/api/intake", json={"title": "x", "text": "The portal must show the balance."},
                     headers={"Authorization": "Bearer t0k3n-admin"})
    assert ok.status_code == 200
    monkeypatch.setenv("POA_INTAKE_TOKEN", "intake-secret")
    client = TestClient(create_app(p))
    assert client.post("/api/intake", json={"title": "x", "text": "y"}).status_code == 401
    assert client.post("/api/intake", json={"title": "x", "text": "The portal must show the balance."},
                       headers={"Authorization": "Bearer intake-secret"}).status_code == 200
