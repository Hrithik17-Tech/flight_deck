"""Parsing benchmark: deterministic grading of the parser sub-agents and the parse verifier (no model involved).

Every case takes a sample file, optionally damages it the way real uploads are damaged (UTF-16 or Windows-1252
encoding, Windows line endings, a byte-order mark, a misleading file name), parses it, verifies it, and checks:

* routing   - the expected parser sub-agent was chosen;
* verdict   - the parse verifier did not fail it (and passed it when the case expects PASS);
* coverage  - at least `min_coverage` of the source's words reached a segment;
* sentences - each listed requirement sentence is present, whole and verbatim, inside ONE segment
              (a statement split across segments cannot be quoted, so it is as bad as a lost one);
* anchors   - expected anchor fragments exist, so a human can find the text in the original.

Run with `poa eval --parsing`, GET /api/evals/parsing, or the Sub-agents page.
"""
from __future__ import annotations

import re
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BRD_1 = ("Leave requests longer than 3 working days must be approved by the reporting manager first and then by an HR "
         "approver.")
BRD_2 = "The system must not allow an employee to submit a request that exceeds the available balance for the selected leave type."

CASES: list[dict] = [
    {"id": "markdown-brd", "file": "samples/inputs/leave-enhancements-brd.md", "parser": "text-parser",
     "sentences": [BRD_1, BRD_2], "anchors": ["3. Requirements"]},
    {"id": "transcript-vtt", "file": "samples/inputs/hr-sync-meeting.vtt", "parser": "transcript-parser",
     "sentences": ["The monthly report must not show the leave reason, that is private."], "anchors": ["00:02:10 Priya"]},
    {"id": "email-eml", "file": "samples/inputs/email-from-vendor.eml", "parser": "email-parser", "expect": "WARN",
     "sentences": ["The CSV should use comma separators and UTF-8 encoding so payroll can open it directly."]},
    {"id": "json-requirements", "file": "samples/formats/requirements.json", "parser": "json-parser",
     "sentences": ["A half-day request must state morning or afternoon."], "anchors": ["(REQ-1 Half-day leave) > acceptance_criteria[0]"]},
    {"id": "jsonl-records", "file": "samples/formats/requirements.jsonl", "parser": "jsonl-parser",
     "sentences": ["Employees must be able to apply for half-day leave in the morning or the afternoon."]},
    {"id": "yaml-spec", "file": "samples/formats/requirements.yaml", "parser": "yaml-parser",
     "sentences": ["A half day counts as 0.5 days against the balance."]},
    {"id": "csv-backlog", "file": "samples/formats/backlog.csv", "parser": "csv-parser",
     "sentences": ["HR needs a monthly CSV of approved leaves per department, without the leave reason."],
     "anchors": ["row 2 (REQ-3 Monthly report)"]},
    {"id": "excel-backlog", "file": "samples/formats/backlog.xlsx", "parser": "xlsx-parser",
     "sentences": ["HR must be able to upload the yearly holiday calendar per location."], "anchors": ["sheet Backlog > row 2"]},
    {"id": "xml-spec", "file": "samples/formats/requirements.xml", "parser": "xml-parser",
     "sentences": ["Every approval and rejection must be written to an audit log with the approver and time."]},
    {"id": "html-wiki", "file": "samples/formats/wiki-page.html", "parser": "html-parser",
     "sentences": ["Comp-off must be used within 30 days."], "anchors": ["Leave policy changes > Rules"]},
    {"id": "srt-subtitles", "file": "samples/formats/meeting.srt", "parser": "transcript-parser",
     "sentences": ["And the employee should see the approval status in the portal."], "anchors": ["00:00:05.000 Rahul"]},
    {"id": "pptx-deck", "file": "samples/formats/requirements-deck.pptx", "parser": "pptx-parser",
     "sentences": ["Leave longer than 5 working days must be approved by HR after the manager."],
     "anchors": ["slide 2 > speaker notes"]},
    {"id": "odt-document", "file": "samples/formats/requirements.odt", "parser": "odt-parser",
     "sentences": ["Employees can apply for half a day in the morning or the afternoon."]},
    {"id": "mochi-request-card", "file": "samples/formats/mochi-card.json", "parser": "mochi-card-parser",
     "sentences": ["Trainers must be able to mark attendance offline and sync it later."], "anchors": ["key_points[0]"]},
    # damaged uploads
    {"id": "brd-windows-line-endings", "file": "samples/inputs/leave-enhancements-brd.md", "transform": "crlf",
     "parser": "text-parser", "sentences": [BRD_1]},
    {"id": "brd-utf16", "file": "samples/inputs/leave-enhancements-brd.md", "transform": "utf16", "parser": "text-parser",
     "sentences": [BRD_2]},
    {"id": "brd-byte-order-mark", "file": "samples/inputs/leave-enhancements-brd.md", "transform": "bom",
     "parser": "text-parser", "sentences": [BRD_1]},
    {"id": "csv-windows-1252", "file": "samples/formats/backlog.csv", "transform": "cp1252", "parser": "csv-parser",
     "sentences": ["Unused casual leave should carry forward up to 5 days into the next year."]},
    {"id": "json-named-txt", "file": "samples/formats/requirements.json", "rename": "pasted-notes.txt", "parser": "json-parser",
     "sentences": ["A half-day request must state morning or afternoon."]},
    {"id": "excel-named-csv", "file": "samples/formats/backlog.xlsx", "rename": "backlog.csv", "parser": "xlsx-parser",
     "sentences": ["The leave form should work on a phone screen."]},
    {"id": "deck-without-extension", "file": "samples/formats/requirements-deck.pptx", "rename": "deck", "parser": "pptx-parser",
     "sentences": ["HR needs a monthly CSV export of approved leave per department."]},
]

TRANSFORMS = {
    "none": lambda d: d,
    "crlf": lambda d: d.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n"),
    "utf16": lambda d: d.decode("utf-8").encode("utf-16"),
    "bom": lambda d: b"\xef\xbb\xbf" + d,
    "cp1252": lambda d: d.decode("utf-8").replace("—", "-").encode("cp1252"),
}


def _norm(s: str) -> str:
    return re.sub(r"\s+", " ", s).strip().lower()


def run_case(case: dict) -> dict:
    from .intake.normalize import IntakeError, parse_bytes
    from .intake.verify_parse import verify_document
    src = ROOT / case["file"]
    data = TRANSFORMS[case.get("transform", "none")](src.read_bytes())
    name = case.get("rename", src.name)
    checks: list[dict] = []

    def check(name_, ok, detail=""):
        checks.append({"check": name_, "ok": bool(ok), "detail": detail})

    t0 = time.perf_counter()
    with tempfile.TemporaryDirectory() as tmp:
        try:
            doc = parse_bytes(data, name, 1, Path(tmp))
        except IntakeError as e:
            check("parsed", False, str(e))
            return {"id": case["id"], "file": name, "passed": False, "checks": checks, "ms": 0}
        v = verify_document(doc, data)
    ms = round((time.perf_counter() - t0) * 1000, 1)
    parser = doc.metadata.get("parser")
    check("routing", parser == case["parser"], f"chose {parser}, expected {case['parser']}")
    want = case.get("expect", "PASS")
    check("verdict", v.verdict == want or (want == "WARN" and v.verdict == "PASS"), f"{v.verdict}, expected {want}")
    cov_ok = v.coverage is not None and v.coverage >= case.get("min_coverage", 0.98)
    check("coverage", cov_ok, f"{v.coverage}")
    segs = [_norm(s.text) for s in doc.segments]
    for sent in case.get("sentences", []):
        n = _norm(sent)
        check("sentence", any(n in s for s in segs), sent[:80])
    anchors = [s.anchor for s in doc.segments]
    for frag in case.get("anchors", []):
        check("anchor", any(frag in a for a in anchors), frag)
    return {"id": case["id"], "file": name, "transform": case.get("transform", "none"), "parser": parser,
            "verdict": v.verdict, "coverage": v.coverage, "fidelity": v.fidelity, "segments": len(doc.segments),
            "passed": all(c["ok"] for c in checks), "checks": checks, "ms": ms}


def run_parsing_eval() -> dict:
    results = [run_case(c) for c in CASES]
    passed = sum(r["passed"] for r in results)
    checks = [c for r in results for c in r["checks"]]
    return {"cases": len(results), "passed": passed, "checks": len(checks), "checks_passed": sum(c["ok"] for c in checks),
            "parsers_covered": sorted({r.get("parser") for r in results if r.get("parser")}), "results": results}
