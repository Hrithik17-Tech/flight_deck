"""PowerPoint and OpenDocument parser sub-agents, and scanned PDF pages transcribed by the vision sub-agent."""
from __future__ import annotations

import io
from pathlib import Path

import pytest

from conftest import INPUTS, SAMPLES
from poa.contracts import SourceKind
from poa.intake import parsers
from poa.intake.normalize import load_source, parse_bytes
from poa.intake.verify_parse import verify_document

FORMATS = SAMPLES / "formats"
JPEG = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00" + b"\x00" * 200 + b"\xff\xd9"


def scanned_pdf(pages: int = 1) -> bytes:
    from pypdf import PdfWriter
    from pypdf.generic import DictionaryObject, NameObject, NumberObject, StreamObject
    w = PdfWriter()
    for _ in range(pages):
        page = w.add_blank_page(width=595, height=842)
        img = StreamObject()
        img._data = JPEG
        img.update({NameObject("/Type"): NameObject("/XObject"), NameObject("/Subtype"): NameObject("/Image"),
                    NameObject("/Width"): NumberObject(1), NameObject("/Height"): NumberObject(1),
                    NameObject("/ColorSpace"): NameObject("/DeviceGray"), NameObject("/BitsPerComponent"): NumberObject(8),
                    NameObject("/Filter"): NameObject("/DCTDecode")})
        page[NameObject("/Resources")] = DictionaryObject(
            {NameObject("/XObject"): DictionaryObject({NameObject("/Im0"): w._add_object(img)})})
    buf = io.BytesIO()
    w.write(buf)
    return buf.getvalue()


@pytest.mark.parametrize("name,parser,kind", [("requirements-deck.pptx", "pptx-parser", SourceKind.PRESENTATION),
                                              ("requirements.odt", "odt-parser", SourceKind.OPENDOCUMENT)])
def test_office_formats_are_parsed_and_verified(tmp_path, name, parser, kind):
    doc = load_source(FORMATS / name, 1, tmp_path)
    assert doc.metadata["parser"] == parser and doc.kind == kind
    v = verify_document(doc, (FORMATS / name).read_bytes())
    assert v.verdict == "PASS" and v.coverage == 1.0 and v.fidelity == 1.0, v.checks


def test_deck_keeps_presentation_order_and_speaker_notes(tmp_path):
    doc = load_source(FORMATS / "requirements-deck.pptx", 1, tmp_path)
    titles = [s.text for s in doc.segments if s.anchor.endswith("para 1") and "notes" not in s.anchor]
    assert titles == ["Leave portal: phase 2", "Approvals", "Reporting"]                 # not file order
    note = next(s for s in doc.segments if "speaker notes" in s.anchor)
    assert note.anchor == "requirements-deck > slide 2 > speaker notes para 1" and note.text.startswith("Priya:")
    assert doc.metadata["slides"] == "3"


def test_odt_keeps_headings_lists_tables_and_word_boundaries(tmp_path):
    doc = load_source(FORMATS / "requirements.odt", 1, tmp_path)
    texts = {s.text: s for s in doc.segments}
    assert "Employees can apply for half a day in the morning or the afternoon." in texts          # <text:s/> = space
    assert texts["A half day counts as 0.5 days."].section_path == ["Leave portal requirements", "Half-day leave"]
    assert "Leave type: Casual; Max days: 12" in texts


def test_router_tells_office_zips_apart():
    for name, parser in (("requirements-deck.pptx", "pptx-parser"), ("requirements.odt", "odt-parser"),
                         ("backlog.xlsx", "xlsx-parser")):
        assert parsers.route((FORMATS / name).read_bytes(), "upload.bin")[0].id == parser   # by content, not name


def test_scanned_pdf_waits_for_vision_instead_of_failing_and_is_marked_model_derived(tmp_path):
    from test_execution import make
    from poa.contracts import IntakeVerification
    from poa.pipeline import SourceSet
    data = scanned_pdf(2)
    doc = parse_bytes(data, "signed-scope.pdf", 2, tmp_path)
    assert doc.metadata["scanned_pages"] == "1,2" and not doc.segments
    v = verify_document(doc, data)
    assert v.verdict == "WARN" and next(c for c in v.checks if c.name == "extracted").status == "WARN"   # not FAIL

    p, fake = make(tmp_path)
    seen = []

    def vision(req):
        seen.append(req)
        return {"image_kind": "document_scan", "summary": "signed scope page",
                "regions": [{"region": "paragraph 1", "text": "The vendor must deliver the HR report by 30 June."}],
                "uncertainties": ["signature illegible"]}
    fake.responders["vision"] = vision
    pdf = tmp_path / "signed-scope.pdf"
    pdf.write_bytes(data)
    rid = p.start("scan", [INPUTS / "leave-enhancements-brd.md", pdf], [], None)
    assert p.store.run(rid)["status"] == "INTAKE_DONE"
    p.advance(rid)
    assert len(seen) == 2 and seen[0].images and seen[0].images[0][0] == "image/jpeg"
    scan = p.store.get(rid, "sources", SourceSet).documents[1]
    derived = scan.metadata["derived_segments"].split(",")
    assert len(derived) == 2 and all(s.id in derived and "(model-derived)" in s.anchor for s in scan.segments)
    assert scan.metadata["scans_transcribed"] == "1" and any("signature illegible" in w for w in scan.warnings)
    iv = p.store.get(rid, "intake_verification", IntakeVerification)
    assert next(d for d in iv.documents if d.document_id == scan.id).verdict != "FAIL"
    from poa.analysis.validate import model_derived
    assert set(derived) <= model_derived([scan])                         # never verbatim proof for CONFIRMED
    p.advance(rid)
    assert len(seen) == 2                                                 # transcribed once, not on every pass
