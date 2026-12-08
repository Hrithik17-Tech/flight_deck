"""Normalized source documents. Raw input is never discarded: the original bytes are kept by sha256
and every segment carries a human-readable anchor back to its place in the original."""
from __future__ import annotations

from enum import Enum

from .common import Strict


class SourceKind(str, Enum):
    TEXT = "TEXT"
    MARKDOWN = "MARKDOWN"
    DOCX = "DOCX"
    PDF = "PDF"
    TRANSCRIPT = "TRANSCRIPT"
    EMAIL = "EMAIL"
    TICKET = "TICKET"
    IMAGE = "IMAGE"
    CLARIFICATION = "CLARIFICATION"   # answers given by a human at Gate A
    JSON = "JSON"                     # any JSON / JSON Lines document (requirement lists, exports, API payloads)
    YAML = "YAML"
    TABLE = "TABLE"                   # CSV / TSV
    SPREADSHEET = "SPREADSHEET"       # Excel workbook
    XML = "XML"                       # XML incl. ReqIF exports
    HTML = "HTML"                     # web pages, wiki exports
    PRESENTATION = "PRESENTATION"     # PowerPoint decks
    OPENDOCUMENT = "OPENDOCUMENT"     # OpenDocument / LibreOffice text


class Segment(Strict):
    id: str                      # S-001, unique within the run (prefixed with the document number)
    document_id: str
    anchor: str                  # "Sample BRD > 3.2 Approval rules > para 2" / "p.4 para 1" / "00:12:31 Priya"
    text: str
    section_path: list[str] = []
    page: int | None = None
    speaker: str = ""
    timestamp: str = ""


class SourceDocument(Strict):
    id: str                      # DOC-01
    kind: SourceKind
    title: str
    uri: str                     # where it came from (path, url, ticket id)
    sha256: str                  # of the raw bytes
    raw_path: str                # where the untouched original is stored
    metadata: dict[str, str] = {}
    segments: list[Segment]
    warnings: list[str] = []     # malformed / empty / duplicate content detected at normalization


class ParseCheck(Strict):
    name: str                    # extracted | coverage | fidelity | ids | anchors | encoding | parser_warnings | injection
    status: str                  # PASS | WARN | FAIL | SKIPPED
    detail: str = ""


class ParseVerification(Strict):
    """Independent check of one parser sub-agent's output against the raw bytes (MP §3.2, §9)."""
    document_id: str
    filename: str
    parser: str
    verdict: str                 # PASS | WARN | FAIL
    coverage: float | None = None    # share of the source's words that reached a segment
    fidelity: float | None = None    # share of segment words that exist in the source (nothing invented)
    segments: int = 0
    checks: list[ParseCheck] = []
    missed_samples: list[str] = []   # source passages that did not reach any segment


class IntakeVerification(Strict):
    verdict: str
    documents: list[ParseVerification]
