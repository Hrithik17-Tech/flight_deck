"""Parse verifier: checks every parser sub-agent's output independently of the parser (MP §3.2, §9).

The verifier re-reads the raw bytes with its own, deliberately simple extraction (for Word it reads the `<w:t>` runs
of the document XML; for Excel the cell values in the sheet XML; for JSON/YAML every key and value; for HTML the text
outside scripts) and compares word counts:

* coverage - how much of the source's text reached a segment. Lost text means lost requirements.
* fidelity - how much of the segments' text exists in the source. Anything else was invented by the parser.

Plus structural checks: unique segment ids, resolvable anchors, encoding damage, parser warnings and prompt-injection
flags. A FAIL stops the run before analysis (status INTAKE_REVIEW) until a human looks at it.
"""
from __future__ import annotations

import email
import email.policy
import html
import io
import json
import re
import zipfile
from collections import Counter
from pathlib import Path

from ..contracts import IntakeVerification, ParseCheck, ParseVerification, SourceDocument, SourceKind

COVERAGE_PASS, COVERAGE_FAIL = 0.98, 0.90
FIDELITY_PASS = 0.995          # above 0.5% invented words a parse fails
SYNTHETIC = {"column"}             # words a parser may add on purpose ("column 3" for header-less tables)
_WORD = re.compile(r"\w+", re.UNICODE)
RANK = {"PASS": 0, "SKIPPED": 0, "WARN": 1, "FAIL": 2}


_REDACTED = re.compile(r"\[REDACTED:[A-Z_]+\]")


def words(text: str) -> list[str]:
    text = _REDACTED.sub(" ", text)                 # redactor placeholders are POA's, not the source's
    return [w for w in _WORD.findall(text.lower()) if w != "_"]


# ------------------------------------------------------------------ independent source text per parser
def _scalars(obj, out: list[str]) -> None:
    if isinstance(obj, dict):
        for k, v in obj.items():
            if v is not None and v != "" and v != [] and v != {}:
                out.append(str(k))
            _scalars(v, out)
    elif isinstance(obj, list):
        for v in obj:
            _scalars(v, out)
    elif obj is not None:
        out.append(str(obj))


def _decode(data: bytes) -> str:
    from .parsers import _decode as d
    return d(data)


def source_text(parser: str, data: bytes) -> str | None:
    """Text the source contains, extracted without the parser's logic. None = not checkable (model-derived)."""
    if parser == "image-vision":
        return None
    if parser in ("json-parser", "ticket-parser", "mochi-card-parser"):
        out: list[str] = []
        _scalars(json.loads(_decode(data)), out)
        return "\n".join(out)
    if parser == "jsonl-parser":
        out = []
        for line in _decode(data).splitlines():
            try:
                _scalars(json.loads(line), out)
            except json.JSONDecodeError:
                continue
        return "\n".join(out)
    if parser == "yaml-parser":
        import yaml
        out = []
        for d in yaml.safe_load_all(_decode(data)):
            _scalars(d, out)
        return "\n".join(out)
    if parser == "xml-parser":
        import xml.etree.ElementTree as ET
        root = ET.fromstring(data)
        parts = []
        for el in root.iter():
            parts += [f"{k.split('}')[-1]} {v}" for k, v in el.attrib.items() if v.strip()]
            parts += [t for t in (el.text, el.tail) if t and t.strip()]
        return "\n".join(parts)
    if parser == "html-parser":
        t = _decode(data)
        t = re.sub(r"(?is)<(script|style|noscript|template|svg)\b.*?</\1\s*>", " ", t)
        t = re.sub(r"(?is)<title\b.*?</title\s*>", " ", t)
        t = re.sub(r"(?s)<!--.*?-->", " ", t)
        return html.unescape(re.sub(r"<[^>]+>", " ", t))
    if parser == "docx-parser":
        z = zipfile.ZipFile(io.BytesIO(data))
        xml = z.read("word/document.xml").decode("utf-8", errors="replace")
        paras = re.findall(r"(?s)<w:p[ >].*?</w:p>", xml)
        return "\n".join("".join(html.unescape(t) for t in re.findall(r"<w:t(?: [^>]*)?>([^<]*)</w:t>", p)) for p in paras)
    if parser == "xlsx-parser":
        z = zipfile.ZipFile(io.BytesIO(data))
        names = z.namelist()
        shared = []
        if "xl/sharedStrings.xml" in names:
            sx = z.read("xl/sharedStrings.xml").decode("utf-8", errors="replace")
            shared = ["".join(re.findall(r"<t(?: [^>]*)?>([^<]*)</t>", si)) for si in re.findall(r"(?s)<si>.*?</si>", sx)]
        parts = []
        for n in names:
            if n.startswith("xl/worksheets/sheet") and n.endswith(".xml"):
                sx = z.read(n).decode("utf-8", errors="replace")
                for cell in re.findall(r"(?s)<c [^>]*?(?:/>|>.*?</c>)", sx):
                    v = re.search(r"<v>([^<]*)</v>", cell)
                    if 't="s"' in cell and v:
                        idx = int(v.group(1))
                        parts.append(shared[idx] if idx < len(shared) else "")
                    elif "inlineStr" in cell:
                        parts += re.findall(r"<t(?: [^>]*)?>([^<]*)</t>", cell)
                    elif v and 't="e"' not in cell:
                        val = v.group(1)
                        parts.append(val[:-2] if val.endswith(".0") else val)
        return html.unescape("\n".join(parts))
    if parser == "pptx-parser":                          # every <a:t> run of every slide and notes part
        z = zipfile.ZipFile(io.BytesIO(data))
        parts = [n for n in z.namelist() if re.fullmatch(r"ppt/(slides/slide|notesSlides/notesSlide)\d+\.xml", n)]
        out = []
        for n in parts:
            x = z.read(n).decode("utf-8", errors="replace")
            runs = [html.unescape(t) for t in re.findall(r"<a:t(?: [^>]*)?>([^<]*)</a:t>", x)]
            if "notesSlide" in n:                         # the slide-number placeholder is not content
                runs = [t for t in runs if not t.strip().isdigit()]
            out.append(" ".join(runs))
        return "\n".join(out)
    if parser == "odt-parser":                           # strip the content.xml markup, keep word boundaries
        z = zipfile.ZipFile(io.BytesIO(data))
        x = z.read("content.xml").decode("utf-8", errors="replace")
        x = re.sub(r"(?s)<office:annotation\b.*?</office:annotation>", " ", x)
        x = re.sub(r"<text:(s|tab|line-break)\b[^>]*/>", " ", x)
        x = re.sub(r"</(text:p|text:h|table:table-cell)>", "\n", x)
        return html.unescape(re.sub(r"<[^>]+>", "", x))
    if parser == "pdf-parser":
        from pypdf import PdfReader
        return "\n".join((p.extract_text() or "") for p in PdfReader(io.BytesIO(data)).pages)
    if parser == "email-parser":
        msg = email.message_from_bytes(data, policy=email.policy.default)
        body = msg.get_body(preferencelist=("plain", "html"))
        text = body.get_content() if body else ""
        return re.sub(r"<[^>]+>", " ", text) if body is not None and body.get_content_type() == "text/html" else text
    if parser == "transcript-parser":
        lines = [l for l in _decode(data).splitlines()
                 if l.strip() and l.strip() != "WEBVTT" and not l.strip().isdigit() and "-->" not in l]
        return "\n".join(lines)
    text = _decode(data)                                   # text / markdown: markup characters carry no words
    return re.sub(r"(?m)^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$", " ", text)


# ------------------------------------------------------------------ verification
def _status(value: float, pass_at: float, fail_below: float) -> str:
    return "PASS" if value >= pass_at else "WARN" if value >= fail_below else "FAIL"


def verify_document(doc: SourceDocument, data: bytes | None) -> ParseVerification:
    parser = doc.metadata.get("parser") or "text-parser"
    checks: list[ParseCheck] = []
    pv = ParseVerification(document_id=doc.id, filename=doc.metadata.get("filename", doc.title), parser=parser,
                           verdict="PASS", segments=len(doc.segments))
    derived = bool(doc.metadata.get("derived_by"))

    # ids and anchors (always checkable)
    ids = [s.id for s in doc.segments]
    dup = sorted({i for i in ids if ids.count(i) > 1})
    wrong = [s.id for s in doc.segments if s.document_id != doc.id]
    checks.append(ParseCheck(name="ids", status="FAIL" if dup or wrong else "PASS",
                             detail=f"duplicate ids {dup[:5]}; wrong document {wrong[:5]}" if dup or wrong
                             else f"{len(ids)} unique segment ids"))
    empty_anchor = [s.id for s in doc.segments if not s.anchor.strip()]
    anchors = [s.anchor for s in doc.segments]
    dup_anchor = sorted({a for a in anchors if anchors.count(a) > 1})
    checks.append(ParseCheck(name="anchors", status="FAIL" if empty_anchor else "WARN" if dup_anchor else "PASS",
                             detail=f"no anchor: {empty_anchor[:5]}" if empty_anchor else
                             f"{len(dup_anchor)} anchor(s) shared by several segments, e.g. '{dup_anchor[0]}'" if dup_anchor
                             else "every segment has its own anchor"))
    bad_chars = sum(s.text.count("�") for s in doc.segments)
    checks.append(ParseCheck(name="encoding", status="WARN" if bad_chars else "PASS",
                             detail=f"{bad_chars} undecodable character(s): check the file's encoding" if bad_chars
                             else "text decoded cleanly"))

    # coverage and fidelity against an independent reading of the raw bytes
    src = None
    if data is not None and not derived:
        try:
            src = source_text(parser, data)
        except Exception as e:
            checks.append(ParseCheck(name="coverage", status="WARN",
                                     detail=f"independent re-read failed ({type(e).__name__}: {e}); coverage unknown"))
    if src is None:
        if derived or parser == "image-vision":
            detail = ("model-derived text (vision): no verbatim source to compare; values are capped at IMPLIED"
                      if doc.segments else "image is transcribed by the vision sub-agent during analysis")
        else:
            detail = "raw bytes not available"
        if not any(c.name == "coverage" for c in checks):
            checks.append(ParseCheck(name="coverage", status="SKIPPED", detail=detail))
    else:
        src_words = Counter(words(src))
        derived_ids = set(filter(None, doc.metadata.get("derived_segments", "").split(",")))
        corpus = Counter()
        for s in doc.segments:
            corpus.update(words(" ".join([s.text, s.speaker, s.timestamp])))
        for prefix in {tuple(s.section_path[:i + 1]) for s in doc.segments for i in range(len(s.section_path))}:
            corpus.update(words(prefix[-1]))       # each distinct heading / field once per place it occurs
        corpus.update(words(" ".join(v for k, v in doc.metadata.items() if k not in ("filename", "bytes", "routed", "parser"))))
        total = sum(src_words.values())
        if total == 0:
            checks.append(ParseCheck(name="extracted", status="WARN", detail="the source contains no text"))
        else:
            covered = sum(min(n, corpus[w]) for w, n in src_words.items())
            pv.coverage = round(covered / total, 4)
            st = _status(pv.coverage, COVERAGE_PASS, COVERAGE_FAIL)
            missing = Counter({w: n - corpus[w] for w, n in src_words.items() if n > corpus[w]})
            if missing:
                for line in re.split(r"\n+", src):
                    lw = words(line)
                    if len(lw) >= 3 and sum(1 for w in lw if missing[w] > 0) / len(lw) > 0.5:
                        pv.missed_samples.append(re.sub(r"\s+", " ", line).strip()[:160])
                        if len(pv.missed_samples) >= 5:
                            break
            checks.append(ParseCheck(name="coverage", status=st,
                                     detail=f"{covered} of {total} source words reached a segment ({pv.coverage:.1%})"))
        seg_words = [w for s in doc.segments if s.id not in derived_ids for w in words(s.text)]   # model text: no source
        if seg_words:
            known = set(src_words) | SYNTHETIC
            foreign = [w for w in seg_words if w not in known]
            pv.fidelity = round(1 - len(foreign) / len(seg_words), 4)
            # a parser copies text; it never writes any. A couple of odd tokens is a tokenisation quirk, more is invention
            st = "PASS" if not foreign else "WARN" if len(foreign) <= max(2, len(seg_words) * (1 - FIDELITY_PASS)) else "FAIL"
            checks.append(ParseCheck(name="fidelity", status=st,
                                     detail="every segment word exists in the source" if not foreign else
                                     f"{len(foreign)} segment word(s) not in the source, e.g. {sorted(set(foreign))[:6]}"))

    pending_scans = doc.metadata.get("scanned_pages") and not doc.metadata.get("scans_transcribed")
    if not doc.segments and pending_scans:
        checks.append(ParseCheck(name="extracted", status="WARN", detail=f"no text layer: pages "
                                 f"{doc.metadata['scanned_pages']} are transcribed by the vision sub-agent"))
    elif not doc.segments and parser != "image-vision":
        checks.append(ParseCheck(name="extracted", status="FAIL", detail="no segments were produced"))
    elif doc.segments:
        checks.append(ParseCheck(name="extracted", status="PASS", detail=f"{len(doc.segments)} segments"))
    own = [w for w in doc.warnings if not any(x in w for x in ("possible prompt injection", "repeats the content", "image not interpreted"))]
    if own:
        checks.append(ParseCheck(name="parser_warnings", status="WARN", detail="; ".join(own)[:500]))
    if doc.metadata.get("suspected_injection"):
        checks.append(ParseCheck(name="injection", status="WARN",
                                 detail=f"text addressed to an AI agent in {doc.metadata['suspected_injection']}; "
                                        "kept as data, never followed"))
    pv.checks = checks
    pv.verdict = max((c.status for c in checks), key=lambda s: RANK[s], default="PASS")
    if pv.verdict == "SKIPPED":
        pv.verdict = "PASS"
    return pv


def verify_documents(docs: list[SourceDocument], raw: dict[str, bytes] | None = None) -> IntakeVerification:
    """`raw` maps sha256 -> bytes; documents whose bytes are missing are read from their raw_path."""
    out = []
    for d in docs:
        data = (raw or {}).get(d.sha256)
        if data is None and d.raw_path and Path(d.raw_path).is_file():
            data = Path(d.raw_path).read_bytes()
        out.append(verify_document(d, data))
    verdict = max((v.verdict for v in out), key=lambda s: RANK[s], default="PASS")
    return IntakeVerification(verdict=verdict, documents=out)
