"""The parsing benchmark passes on the shipped parsers and notices a broken one."""
from __future__ import annotations

from fastapi.testclient import TestClient

from poa.evals_parsing import CASES, run_case, run_parsing_eval
from poa.intake import parsers


def test_benchmark_passes_and_covers_every_text_parser():
    r = run_parsing_eval()
    assert r["passed"] == r["cases"] == len(CASES), [x for x in r["results"] if not x["passed"]]
    shipped = {p.id for p in parsers.PARSERS} - {"image-vision", "ticket-parser", "pdf-parser", "docx-parser"}
    assert shipped <= set(r["parsers_covered"])          # model/binary-only parsers have their own tests


def test_benchmark_catches_a_parser_that_splits_statements(monkeypatch):
    real = parsers.STRUCTURED["csv-parser"]

    def splitting(b, data, meta):                        # a regression: statements cut in half
        real(b, data, meta)
        segs = []
        for s in b.segments:
            words = s.text.split()
            half = len(words) // 2 or 1
            segs += [s.model_copy(update={"text": " ".join(words[:half])}),
                     s.model_copy(update={"id": s.id + "b", "text": " ".join(words[half:])})]
        b.segments[:] = segs
    monkeypatch.setitem(parsers.STRUCTURED, "csv-parser", splitting)
    res = run_case(next(c for c in CASES if c["id"] == "csv-backlog"))
    assert not res["passed"] and any(c["check"] == "sentence" and not c["ok"] for c in res["checks"])


def test_benchmark_api(tmp_path):
    from test_execution import make
    from poa.server import create_app
    p, _ = make(tmp_path)
    r = TestClient(create_app(p, start_worker=False)).get("/api/evals/parsing")
    assert r.status_code == 200 and r.json()["passed"] == r.json()["cases"]
