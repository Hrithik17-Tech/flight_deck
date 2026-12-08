"""Parser sub-agents (MP §3.1, §3.2): one deterministic specialist per input format, plus a router.

The router picks the sub-agent from the file's *content* first and its extension second, so a `.txt` that holds
JSON, or a `.json` that is really a Jira ticket, goes to the right specialist. Every sub-agent turns the raw bytes
into anchored segments through the shared builder; none of them uses a model. The parse verifier
(`poa.intake.verify_parse`) then checks each result independently against the raw bytes.

Structured formats (JSON, JSON Lines, YAML, CSV/TSV, Excel, XML) share one record walker: long text values become
their own segments (so a requirement statement can be quoted verbatim), short scalar fields of the same record are
kept together as one "attributes" segment, and every anchor is a path a human can follow back
(`requirements.json > requirements[2] (REQ-7) > acceptance_criteria[0]`).
"""
from __future__ import annotations

import csv
import io
import json
import re
import zipfile
from dataclasses import dataclass, field
from html.parser import HTMLParser
from typing import Any, Callable

from ..contracts import SourceKind

MAX_RECORDS = 5000            # rows/records per document; the rest is reported, not silently dropped
LONG_TEXT_WORDS = 6           # a string with more words than this is a statement, not an attribute
LABEL_KEYS = ("key", "id", "req_id", "requirement_id", "ref", "code", "number")
TITLE_KEYS = ("title", "name", "summary", "heading", "feature")


class ParseError(Exception):
    pass


# ====================================================================== shared record walker
def _label(d: dict) -> str:
    low = {str(k).strip().lower().replace(" ", "_"): v for k, v in d.items()}
    ident = next((str(low[k]) for k in LABEL_KEYS if isinstance(low.get(k), (str, int)) and str(low[k]).strip()), "")
    title = next((str(low[k]) for k in TITLE_KEYS if isinstance(low.get(k), str) and low[k].strip()), "")
    lab = " ".join(x for x in (ident, title) if x)
    return lab[:80]


def _is_statement(v: str) -> bool:
    return len(v.split()) > LONG_TEXT_WORDS or "\n" in v.strip()


def walk(b, value: Any, path: str, section: list[str], stats: dict) -> None:
    """Emit segments for any JSON-like value. `path` is the human-readable location inside the document; `section`
    holds the field names and record labels on the way there."""
    if isinstance(value, dict):
        stats["records"] = stats.get("records", 0) + 1
        lab = _label(value)
        here = f"{path} ({lab})" if lab and path else (lab or path)
        sec = [*section, lab] if lab else section
        attrs = []
        for k, v in value.items():
            if v is None or (isinstance(v, str) and not v.strip()) or v == [] or v == {}:
                continue
            if isinstance(v, str) and _is_statement(v):
                _text(b, v, f"{here} > {k}" if here else str(k), [*sec, str(k)])
            elif isinstance(v, (str, int, float, bool)):
                attrs.append(f"{k}: {v}")
            elif isinstance(v, list) and all(isinstance(x, (int, float, bool)) or
                                             (isinstance(x, str) and not _is_statement(x)) for x in v)                     and sum(len(str(x)) for x in v) < 200:
                attrs.append(f"{k}: {', '.join(map(str, v))}")
            else:
                walk(b, v, f"{here} > {k}" if here else str(k), [*sec, str(k)], stats)
        if attrs:
            b.add("; ".join(attrs), f"{b.title} > {here or 'root'} > attributes", [*sec, "attributes"])
    elif isinstance(value, list):
        for i, v in enumerate(value[:MAX_RECORDS]):
            walk(b, v, f"{path}[{i}]", section, stats)
        if len(value) > MAX_RECORDS:
            b.warnings.append(f"{path}: only the first {MAX_RECORDS} of {len(value)} items were read")
    elif isinstance(value, str):
        _text(b, value, path or "value", section)
    elif value is not None:
        b.add(str(value), f"{b.title} > {path or 'value'}", section)


def _text(b, text: str, where: str, section: list[str]) -> None:
    """A long text value: split into paragraphs / list items so quotes stay small and anchors precise."""
    parts = [p for p in re.split(r"\n\s*\n|\n(?=\s*(?:[-*•]|\d+[.)])\s)", text) if p.strip()]
    if len(parts) == 1:
        b.add(parts[0], f"{b.title} > {where}", section)
    else:
        for i, p in enumerate(parts, 1):
            b.add(p, f"{b.title} > {where} part {i}", section)


# ====================================================================== format parsers
def parse_json(b, data: bytes, meta: dict) -> None:
    try:
        obj = json.loads(_decode(data))
    except json.JSONDecodeError as e:
        raise ParseError(f"invalid JSON at line {e.lineno} column {e.colno}: {e.msg}")
    stats: dict = {}
    walk(b, obj, "", [], stats)
    meta["records"] = str(stats.get("records", 0))


CARD_QUESTION_KEYS = ("open_questions", "openQuestions", "questions")


def _card(obj) -> dict | None:
    """A Mochi @pipeline request card: {title, goal, summary, requirements | key_points, open_questions}."""
    if isinstance(obj, dict) and isinstance(obj.get("card"), dict):
        obj = obj["card"]
    if not isinstance(obj, dict):
        return None
    keys = {k.lower() for k in obj}
    if "title" in keys and "goal" in keys and keys & {"summary", "requirements", "key_points", "keypoints", "open_questions"}:
        return obj
    return None


def parse_mochi_card(b, data: bytes, meta: dict) -> None:
    obj = json.loads(_decode(data))
    card = _card(obj) or obj
    stats: dict = {}
    walk(b, card, "", [], stats)
    qs = next((card[k] for k in CARD_QUESTION_KEYS if isinstance(card.get(k), list)), [])
    qs = [str(q).strip() for q in qs if str(q).strip()]
    meta["request_card"] = "mochi"
    if qs:
        meta["open_questions"] = json.dumps(qs[:20], ensure_ascii=False)     # the requester's own questions: Gate A
    for k in ("screenshot", "screenshot_path", "source_url", "url", "page_url"):
        if isinstance(card.get(k), str) and card[k]:
            meta[k] = card[k][:300]


def parse_jsonl(b, data: bytes, meta: dict) -> None:
    n = 0
    stats: dict = {}
    for no, line in enumerate(_decode(data).splitlines(), 1):
        if not line.strip():
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError as e:
            b.warnings.append(f"line {no} is not valid JSON ({e.msg}); skipped")
            continue
        n += 1
        if n > MAX_RECORDS:
            b.warnings.append(f"only the first {MAX_RECORDS} lines were read")
            break
        walk(b, obj, f"line {no}", [], stats)
    meta["records"] = str(n)


def parse_yaml(b, data: bytes, meta: dict) -> None:
    import yaml
    try:
        docs = [d for d in yaml.safe_load_all(_decode(data)) if d is not None]
    except yaml.YAMLError as e:
        raise ParseError(f"invalid YAML: {str(e).splitlines()[0]}")
    stats: dict = {}
    for i, d in enumerate(docs):
        walk(b, d, f"document {i + 1}" if len(docs) > 1 else "", [], stats)
    meta["records"] = str(stats.get("records", 0))


def _rows_to_records(b, rows: list[list[str]], where: str, meta_key: str, meta: dict) -> None:
    rows = [[(c or "").strip() for c in r] for r in rows]
    rows = [r for r in rows if any(r)]
    if not rows:
        return
    header = rows[0]
    has_header = all(h and not re.fullmatch(r"[\d.,\-/ ]+", h) for h in header) and len(set(header)) == len(header)
    body = rows[1:] if has_header else rows
    if len(body) > MAX_RECORDS:
        b.warnings.append(f"{where}: only the first {MAX_RECORDS} of {len(body)} rows were read")
        body = body[:MAX_RECORDS]
    stats: dict = {}
    first = 2 if has_header else 1
    for i, r in enumerate(body):
        if has_header:
            rec = {h or f"column {j + 1}": (r[j] if j < len(r) else "") for j, h in enumerate(header)}
            rec.update({f"column {j + 1}": v for j, v in enumerate(r) if j >= len(header) and v})
        else:
            rec = {f"column {j + 1}": v for j, v in enumerate(r)}
        walk(b, rec, f"{where}row {i + first}", [], stats)
    meta[meta_key] = str(len(body))
    meta["columns"] = ", ".join(header)[:300] if has_header else str(max(len(r) for r in rows))


def parse_csv(b, data: bytes, meta: dict) -> None:
    text = _decode(data)
    sample = text[:20000]
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=",;\t|")
        delim = dialect.delimiter
    except csv.Error:
        delim = "\t" if sample.count("\t") > sample.count(",") else ","
    rows = list(csv.reader(io.StringIO(text), delimiter=delim))
    meta["delimiter"] = {"\t": "tab"}.get(delim, delim)
    _rows_to_records(b, rows, "", "rows", meta)


def parse_xlsx(b, data: bytes, meta: dict) -> None:
    try:
        import openpyxl
    except ImportError:
        raise ParseError("Excel support needs the 'openpyxl' package")
    try:
        wb = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    except Exception as e:
        raise ParseError(f"not a readable Excel workbook: {e}")
    total = 0
    for ws in wb.worksheets:
        rows = [["" if c is None else str(c) for c in r] for r in ws.iter_rows(values_only=True)]
        m: dict = {}
        _rows_to_records(b, rows, f"sheet {ws.title} > ", "rows", m)
        total += int(m.get("rows", 0))
    meta["sheets"] = ", ".join(ws.title for ws in wb.worksheets)
    meta["rows"] = str(total)


_ENTITY_DECL = re.compile(rb"<!ENTITY", re.IGNORECASE)


def parse_xml(b, data: bytes, meta: dict) -> None:
    import xml.etree.ElementTree as ET
    if _ENTITY_DECL.search(data[:200000]):
        raise ParseError("XML with entity declarations is refused (entity expansion attacks)")
    try:
        root = ET.fromstring(data)
    except ET.ParseError as e:
        raise ParseError(f"invalid XML: {e}")
    strip = lambda t: t.split("}", 1)[-1]
    stats = {"records": 0}

    lab_of = lambda el: el.get("id") or el.get("key") or el.get("name") or el.get("IDENTIFIER") or ""

    def visit(el, here: str, section: list[str]):
        tag = strip(el.tag)
        sec = [*section, f"{tag} {lab_of(el)}".strip()]
        attrs = [f"{strip(k)}: {v}" for k, v in el.attrib.items() if v.strip()]
        if attrs:
            b.add("; ".join(attrs), f"{b.title} > {here} > attributes", sec)
        if el.text and el.text.strip():
            stats["records"] += 1
            _text(b, el.text.strip(), here, sec)
        tags = [strip(c.tag) for c in el]
        seen: dict[str, int] = {}
        for child in el:
            ct = strip(child.tag)
            seen[ct] = seen.get(ct, 0) + 1
            lab = lab_of(child)
            idx = f"[{lab}]" if lab else f"[{seen[ct]}]" if tags.count(ct) > 1 else ""
            visit(child, f"{here}/{ct}{idx}", sec)
            if child.tail and child.tail.strip():
                _text(b, child.tail.strip(), f"{here} (text after {ct})", sec)

    visit(root, "/" + strip(root.tag), [])
    meta["root_element"] = strip(root.tag)
    meta["elements_with_text"] = str(stats["records"])


class _HtmlToText(HTMLParser):
    """HTML -> lightweight markdown so the text parser can reuse its heading / list / table handling."""
    BLOCK = {"p", "div", "section", "article", "br", "blockquote", "pre", "dd", "dt", "header", "footer", "main", "tr"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out: list[str] = []
        self.skip = 0
        self.cells: list[str] | None = None
        self.title = ""
        self._in_title = False

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "noscript", "template", "svg"):
            self.skip += 1
        elif tag == "title":
            self._in_title = True
        elif re.fullmatch(r"h[1-6]", tag):
            self.out.append("\n\n" + "#" * int(tag[1]) + " ")
        elif tag == "li":
            self.out.append("\n- ")
        elif tag == "tr":
            self.cells = []
        elif tag in ("td", "th") and self.cells is not None:
            self.cells.append("")
        elif tag in self.BLOCK:
            self.out.append("\n\n")

    def handle_endtag(self, tag):
        if tag in ("script", "style", "noscript", "template", "svg"):
            self.skip = max(0, self.skip - 1)
        elif tag == "title":
            self._in_title = False
        elif re.fullmatch(r"h[1-6]", tag):
            self.out.append("\n\n")
        elif tag == "tr" and self.cells is not None:
            cells = [c.strip() for c in self.cells]
            if any(cells):
                self.out.append("\n| " + " | ".join(cells) + " |\n")
            self.cells = None
        elif tag in self.BLOCK or tag in ("ul", "ol", "li"):
            self.out.append("\n")

    def handle_data(self, data):
        if self.skip:
            return
        if self._in_title:
            self.title += data
            return
        if self.cells is not None and self.cells:
            self.cells[-1] += " " + data.strip()
        elif self.cells is None:
            self.out.append(re.sub(r"\s+", " ", data))


# ---------------------------------------------------------------------- office XML without extra libraries
def _ooxml_paragraphs(xml: str) -> list[str]:
    """Text of each DrawingML paragraph (<a:p>) in reading order; line breaks become spaces."""
    import html as _html
    out = []
    for p in re.findall(r"(?s)<a:p[ >].*?</a:p>|<a:p/>", xml):
        p = re.sub(r"<a:br\b[^>]*/>", " ", p)
        text = "".join(_html.unescape(t) for t in re.findall(r"<a:t(?: [^>]*)?>([^<]*)</a:t>", p))
        if text.strip():
            out.append(text)
    return out


def _rels(z: zipfile.ZipFile, part: str) -> dict[str, str]:
    """Relationship id -> target part name for an OOXML part."""
    folder, name = part.rsplit("/", 1)
    rel = f"{folder}/_rels/{name}.rels"
    if rel not in z.namelist():
        return {}
    out = {}
    for rid, target in re.findall(r'<Relationship [^>]*?Id="([^"]+)"[^>]*?Target="([^"]+)"', z.read(rel).decode("utf-8", "replace")):
        parts = folder.split("/")
        for seg in target.split("/"):
            if seg == "..":
                parts = parts[:-1]
            elif seg and seg != ".":
                parts.append(seg)
        out[rid] = "/".join(parts)
    return out


def slide_parts(z: zipfile.ZipFile) -> list[str]:
    """Slides in presentation order (presentation.xml), falling back to slide number order."""
    names = set(z.namelist())
    order = []
    if "ppt/presentation.xml" in names:
        rels = _rels(z, "ppt/presentation.xml")
        pres = z.read("ppt/presentation.xml").decode("utf-8", "replace")
        order = [rels[r] for r in re.findall(r'<p:sldId [^>]*?r:id="([^"]+)"', pres) if r in rels and rels[r] in names]
    if not order:
        order = sorted((n for n in names if re.fullmatch(r"ppt/slides/slide\d+\.xml", n)),
                       key=lambda n: int(re.search(r"(\d+)\.xml$", n).group(1)))
    return order


def parse_pptx(b, data: bytes, meta: dict) -> None:
    z = zipfile.ZipFile(io.BytesIO(data))
    slides = slide_parts(z)
    notes_total = 0
    for no, part in enumerate(slides, 1):
        paras = _ooxml_paragraphs(z.read(part).decode("utf-8", "replace"))
        title = paras[0][:80] if paras else ""
        sec = [f"slide {no}" + (f": {title}" if title else "")]
        for k, text in enumerate(paras, 1):
            b.add(text, f"{b.title} > slide {no} > para {k}", sec)
        notes = [t for r, t in _rels(z, part).items() if "notesSlide" in t and t in z.namelist()]
        for npart in notes[:1]:
            nparas = [t for t in _ooxml_paragraphs(z.read(npart).decode("utf-8", "replace")) if not t.strip().isdigit()]
            for k, text in enumerate(nparas, 1):
                b.add(text, f"{b.title} > slide {no} > speaker notes para {k}", [*sec, "speaker notes"])
            notes_total += len(nparas)
    meta["slides"] = str(len(slides))
    meta["notes_paragraphs"] = str(notes_total)


_ODF_TEXT = "urn:oasis:names:tc:opendocument:xmlns:text:1.0"
_ODF_TABLE = "urn:oasis:names:tc:opendocument:xmlns:table:1.0"
_ODF_OFFICE = "urn:oasis:names:tc:opendocument:xmlns:office:1.0"


def _odf_text(el) -> str:
    parts = [el.text or ""]
    for ch in el:
        tag = ch.tag.split("}")[-1]
        if tag in ("s", "tab", "line-break"):
            parts.append(" ")
        elif tag != "annotation":
            parts.append(_odf_text(ch))
        parts.append(ch.tail or "")
    return "".join(parts)


def parse_odt(b, data: bytes, meta: dict) -> None:
    import xml.etree.ElementTree as ET
    z = zipfile.ZipFile(io.BytesIO(data))
    raw = z.read("content.xml")
    if _ENTITY_DECL.search(raw[:200000]):
        raise ParseError("document with XML entity declarations is refused")
    root = ET.fromstring(raw)
    body = root.find(f"{{{_ODF_OFFICE}}}body/{{{_ODF_OFFICE}}}text")
    if body is None:
        raise ParseError("not an OpenDocument text document (no office:text body)")
    path: list[tuple[int, str]] = []
    counters = {"para": 0, "tables": 0}

    def names():
        return [n for _, n in path]

    def walk_block(el):
        tag = el.tag
        if tag == f"{{{_ODF_TEXT}}}h":
            lvl = int(el.get(f"{{{_ODF_TEXT}}}outline-level", "1") or 1)
            name = _odf_text(el).strip()
            if name:
                path[:] = [p for p in path if p[0] < lvl] + [(lvl, name)]
                counters["para"] = 0
        elif tag == f"{{{_ODF_TEXT}}}p":
            text = _odf_text(el).strip()
            if text:
                counters["para"] += 1
                b.add(text, " > ".join([b.title, *names(), f"para {counters['para']}"]), names())
        elif tag in (f"{{{_ODF_TEXT}}}list", f"{{{_ODF_TEXT}}}list-item", f"{{{_ODF_TEXT}}}section"):
            for ch in el:
                walk_block(ch)
        elif tag == f"{{{_ODF_TABLE}}}table":
            counters["tables"] += 1
            ti = counters["tables"]
            rows = [[_odf_text(c).strip() for c in r.iter(f"{{{_ODF_TABLE}}}table-cell")]
                    for r in el.iter(f"{{{_ODF_TABLE}}}table-row")]
            rows = [r for r in rows if any(r)]
            if rows:
                header, body_rows = rows[0], rows[1:]
                for ri, r in enumerate(body_rows, 2):
                    pairs = [f"{h}: {c}" if h else c for h, c in zip(header, r) if c]
                    if pairs:
                        b.add("; ".join(pairs), f"{b.title} > table {ti} row {ri}", [*names(), f"table {ti}"])
                if not body_rows:
                    b.add("; ".join(c for c in header if c), f"{b.title} > table {ti} row 1", [*names(), f"table {ti}"])

    for el in body:
        walk_block(el)
    meta["tables"] = str(counters["tables"])


def html_text(data: bytes) -> tuple[str, str]:
    h = _HtmlToText()
    h.feed(_decode(data))
    h.close()
    text = re.sub(r"[ \t]+\n", "\n", "".join(h.out))
    return re.sub(r"\n{3,}", "\n\n", text).strip(), h.title.strip()


def parse_html(b, data: bytes, meta: dict) -> None:
    from .normalize import _structured_text
    text, title = html_text(data)
    if title:
        meta["html_title"] = title[:200]
    _structured_text(b, text)


def _decode(data: bytes) -> str:
    for enc in ("utf-8-sig", "utf-16") if data[:2] in (b"\xff\xfe", b"\xfe\xff") else ("utf-8-sig",):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    return data.decode("cp1252", errors="replace")


# ====================================================================== the sub-agent registry
@dataclass(frozen=True)
class ParserAgent:
    id: str
    name: str
    kind: SourceKind
    extensions: tuple[str, ...]
    description: str
    sniff: Callable[[bytes, str], bool] = field(default=lambda d, s: False, compare=False)


def _looks_json(d: bytes, head: str) -> bool:
    s = head.lstrip()
    if not s[:1] in ("{", "["):
        return False
    try:
        json.loads(_decode(d))
        return True
    except Exception:
        return False


def _looks_jsonl(d: bytes, head: str) -> bool:
    lines = [l for l in _decode(d[:200000]).splitlines() if l.strip()][:20]
    if len(lines) < 2 or not lines[0].lstrip().startswith("{"):
        return False
    try:
        [json.loads(l) for l in lines[:-1]]
        return True
    except Exception:
        return False


def _looks_card(d: bytes, head: str) -> bool:
    if not _looks_json(d, head):
        return False
    return _card(json.loads(_decode(d))) is not None


def _looks_ticket(d: bytes, head: str) -> bool:
    if not _looks_json(d, head):
        return False
    obj = json.loads(_decode(d))
    return isinstance(obj, dict) and bool({"summary", "title"} & set(obj)) and bool({"description", "comments"} & set(obj)) \
        and not any(isinstance(v, list) and v and isinstance(v[0], dict) and k != "comments" for k, v in obj.items())


def _looks_csv(d: bytes, head: str) -> bool:
    lines = [l for l in head.splitlines() if l.strip()][:10]
    if len(lines) < 2:
        return False
    for delim in (",", "\t", ";", "|"):
        counts = {len(next(csv.reader([l], delimiter=delim))) for l in lines}
        if len(counts) == 1 and counts.pop() > 1:
            return True
    return False


def _looks_yaml(d: bytes, head: str) -> bool:
    if head.lstrip().startswith("---") or re.search(r"(?m)^[A-Za-z_][\w -]{0,40}:\s*(\S.*)?$", head) and \
            re.search(r"(?m)^\s+- |\n\s{2,}\w+:", head):
        try:
            import yaml
            return isinstance(yaml.safe_load(_decode(d)), (dict, list))
        except Exception:
            return False
    return False


def _zip_has(d: bytes, prefix: str) -> bool:
    if d[:2] != b"PK":
        return False
    try:
        return any(n.startswith(prefix) for n in zipfile.ZipFile(io.BytesIO(d)).namelist())
    except zipfile.BadZipFile:
        return False


def _looks_email(d: bytes, head: str) -> bool:
    top = head[:3000]
    return bool(re.search(r"(?mi)^from:\s", top) and re.search(r"(?mi)^(subject|to|date):\s", top))


PARSERS: list[ParserAgent] = [
    ParserAgent("pdf-parser", "PDF parser", SourceKind.PDF, (".pdf",), "Text per page and paragraph; flags pages without text",
                lambda d, s: d[:5] == b"%PDF-"),
    ParserAgent("docx-parser", "Word parser", SourceKind.DOCX, (".docx",), "Headings, paragraphs and table rows",
                lambda d, s: _zip_has(d, "word/")),
    ParserAgent("pptx-parser", "PowerPoint parser", SourceKind.PRESENTATION, (".pptx",),
                "Slides in presentation order, every text box and table, plus speaker notes",
                lambda d, s: _zip_has(d, "ppt/")),
    ParserAgent("odt-parser", "OpenDocument parser", SourceKind.OPENDOCUMENT, (".odt",),
                "LibreOffice / OpenDocument text: headings, paragraphs, lists and tables",
                lambda d, s: _zip_has(d, "content.xml") and b"opendocument.text" in d[:200]),
    ParserAgent("xlsx-parser", "Excel parser", SourceKind.SPREADSHEET, (".xlsx", ".xlsm"),
                "Every sheet, one record per row, header-aware", lambda d, s: _zip_has(d, "xl/")),
    ParserAgent("image-vision", "Image transcriber (vision model)", SourceKind.IMAGE, (".png", ".jpg", ".jpeg", ".webp", ".gif"),
                "Screenshots, whiteboards, diagrams: transcribed by the vision role, marked model-derived",
                lambda d, s: d[:8] == b"\x89PNG\r\n\x1a\n" or d[:3] == b"\xff\xd8\xff" or d[:4] == b"RIFF" and d[8:12] == b"WEBP"
                or d[:6] in (b"GIF87a", b"GIF89a")),
    ParserAgent("transcript-parser", "Meeting transcript parser", SourceKind.TRANSCRIPT, (".vtt", ".srt"),
                "Speaker and timestamp per utterance (WebVTT, SRT, 'Name: text')",
                lambda d, s: s.lstrip().startswith("WEBVTT") or bool(re.match(r"\s*\d+\s*\n\d\d:\d\d:\d\d[,.]\d+ -->", s))),
    ParserAgent("email-parser", "E-mail parser", SourceKind.EMAIL, (".eml",), "Headers as metadata, body as structured text",
                _looks_email),
    ParserAgent("mochi-card-parser", "Mochi request-card parser", SourceKind.JSON, (),
                "Mochi @pipeline request cards (title, goal, summary, key points); its open questions go to Gate A",
                _looks_card),
    ParserAgent("ticket-parser", "Ticket parser", SourceKind.TICKET, (), "Jira/GitHub-style issue JSON: summary, "
                "description, acceptance criteria, comments with authors", _looks_ticket),
    ParserAgent("jsonl-parser", "JSON Lines parser", SourceKind.JSON, (".jsonl", ".ndjson"), "One record per line",
                _looks_jsonl),
    ParserAgent("json-parser", "JSON parser", SourceKind.JSON, (".json",),
                "Any JSON: requirement lists, exports, API payloads; path anchors per value", _looks_json),
    ParserAgent("xml-parser", "XML parser", SourceKind.XML, (".xml", ".reqif"), "Element paths as anchors (ReqIF, exports)",
                lambda d, s: s.lstrip().startswith("<?xml") or bool(re.match(r"\s*<[A-Za-z][\w:.-]*[\s>]", s))
                and not re.match(r"\s*<(!doctype\s+html|html)", s, re.I)),
    ParserAgent("html-parser", "HTML parser", SourceKind.HTML, (".html", ".htm"),
                "Web pages and wiki exports (Confluence, Notion): headings, lists, tables; scripts ignored",
                lambda d, s: bool(re.match(r"\s*(<!doctype\s+html|<html)", s, re.I))),
    ParserAgent("yaml-parser", "YAML parser", SourceKind.YAML, (".yaml", ".yml"), "Requirement specs and configs as records",
                _looks_yaml),
    ParserAgent("csv-parser", "CSV / TSV parser", SourceKind.TABLE, (".csv", ".tsv"),
                "Requirement backlogs and exports, one record per row, header-aware", _looks_csv),
    ParserAgent("text-parser", "Text / Markdown parser", SourceKind.MARKDOWN, (".md", ".markdown", ".txt", ".text", ".rst"),
                "BRDs, notes and chat: headings define sections, paragraphs and list items become segments",
                lambda d, s: True),
]
BY_ID = {p.id: p for p in PARSERS}
KIND_PARSER = {SourceKind.PDF: "pdf-parser", SourceKind.DOCX: "docx-parser", SourceKind.SPREADSHEET: "xlsx-parser",
               SourceKind.PRESENTATION: "pptx-parser", SourceKind.OPENDOCUMENT: "odt-parser",
               SourceKind.IMAGE: "image-vision", SourceKind.TRANSCRIPT: "transcript-parser", SourceKind.EMAIL: "email-parser",
               SourceKind.TICKET: "ticket-parser", SourceKind.JSON: "json-parser", SourceKind.XML: "xml-parser",
               SourceKind.HTML: "html-parser", SourceKind.YAML: "yaml-parser", SourceKind.TABLE: "csv-parser",
               SourceKind.MARKDOWN: "text-parser", SourceKind.TEXT: "text-parser", SourceKind.CLARIFICATION: "text-parser"}
BINARY_ONLY = {"pdf-parser", "docx-parser", "xlsx-parser", "pptx-parser", "odt-parser", "image-vision"}
TEXT_EXT = {".md", ".markdown", ".txt", ".text", ".rst"}


def route(data: bytes, filename: str) -> tuple[ParserAgent, str]:
    """Choose the parser sub-agent. Content wins over the extension when they disagree (a `.txt` holding JSON goes
    to the JSON parser), except that a plain-text extension never turns prose into a table or YAML by accident."""
    ext = ("." + filename.rsplit(".", 1)[-1].lower()) if "." in filename else ""
    head = "" if data[:4] in (b"%PDF", b"PK\x03\x04") else _decode(data[:20000])
    by_ext = next((p for p in PARSERS if ext in p.extensions), None)
    if data[:4] == b"PK\x03\x04" or data[:5] == b"%PDF-" or by_ext and by_ext.id in BINARY_ONLY:
        for p in PARSERS:
            if p.id in BINARY_ONLY and p.sniff(data, head):
                return p, f"file content is {p.name.split(' ')[0]}" + ("" if p is by_ext else f" (extension {ext or 'none'})")
        if by_ext and by_ext.id in BINARY_ONLY:
            raise ParseError(f"{filename}: extension says {by_ext.name.split(' ')[0]} but the content is not; file may be corrupt")
    if b"\x00" in data[:4000] and not data[:2] in (b"\xff\xfe", b"\xfe\xff"):
        raise ParseError(f"{filename}: binary file of an unsupported format; supported: "
                         + ", ".join(sorted({e for p in PARSERS for e in p.extensions})))
    order = [p for p in PARSERS if p.id not in BINARY_ONLY and p.id != "text-parser"]
    if ext in TEXT_EXT:                 # prose: only switch for unambiguous structured content
        order = [p for p in order if p.id in ("mochi-card-parser", "ticket-parser", "jsonl-parser", "json-parser",
                                              "transcript-parser",
                                              "email-parser", "html-parser")]
    elif by_ext and by_ext.id not in BINARY_ONLY:
        if by_ext.id == "json-parser":  # check the card and ticket specialisations first
            order = [BY_ID["mochi-card-parser"], BY_ID["ticket-parser"], by_ext] + \
                [p for p in order if p.id not in ("mochi-card-parser", "ticket-parser", "json-parser")]
        else:
            order = [by_ext] + [p for p in order if p is not by_ext]
    for p in order:
        try:
            if p.sniff(data, head):
                why = "extension and content agree" if p is by_ext else (f"content looks like {p.name.split(' ')[0]}"
                                                                         + (f" (extension {ext})" if ext else ""))
                return p, why
        except Exception:
            continue
    if by_ext and by_ext.id not in ("json-parser", "jsonl-parser", "xml-parser", "yaml-parser"):
        return by_ext, "by extension"
    if by_ext:                          # extension promises structure the content does not have: report it plainly
        return BY_ID["text-parser"], f"content is not valid {by_ext.name.split(' ')[0]}; read as plain text"
    return BY_ID["text-parser"], "plain text (no structured format detected)"


STRUCTURED = {"mochi-card-parser": parse_mochi_card, "pptx-parser": parse_pptx, "odt-parser": parse_odt, "json-parser": parse_json, "jsonl-parser": parse_jsonl, "yaml-parser": parse_yaml, "csv-parser": parse_csv,
              "xlsx-parser": parse_xlsx, "xml-parser": parse_xml, "html-parser": parse_html}


def formats() -> list[dict]:
    return [{"id": p.id, "name": p.name, "kind": p.kind.value, "extensions": list(p.extensions), "description": p.description}
            for p in PARSERS]
