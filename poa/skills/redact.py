"""Redactor sub-agent: finds credentials and personal data in requirement sources before any model sees them.

E-mails and pasted chats regularly carry API keys, passwords, connection strings or customer data. Credentials are
always replaced by `[REDACTED:<TYPE>]` in the segments sent to models (the untouched original stays in the raw store,
behind the dashboard login). Personal data (phone numbers, card numbers, government ids, e-mail addresses) is only
reported by default and redacted when POA_REDACT_PII=1, because names and e-mail addresses are often part of the
requirement itself ("send the report to hr@...").
"""
from __future__ import annotations

import os
import re

SECRET_PATTERNS: list[tuple[str, re.Pattern]] = [
    ("PRIVATE_KEY", re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----")),
    ("API_KEY", re.compile(r"\b(?:sk|rk|pk)-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_\-]{20,}")),
    ("AWS_KEY", re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b")),
    ("GITHUB_TOKEN", re.compile(r"\bgh[pousr]_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{40,}\b")),
    ("SLACK_TOKEN", re.compile(r"\bxox[abposr]-[A-Za-z0-9-]{10,}\b")),
    ("GOOGLE_KEY", re.compile(r"\bAIza[0-9A-Za-z_\-]{35}\b")),
    ("JWT", re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b")),
    ("CONNECTION_STRING", re.compile(r"\b[a-z][a-z0-9+.\-]{1,20}://[^\s:/@]+:[^\s@/]+@[^\s]+", re.IGNORECASE)),
    ("PASSWORD", re.compile(r"(?i)\b(?:password|passwd|pwd|secret|api[_ -]?key|token)\s*[:=]\s*[\"']?(?P<v>[^\s\"',;]{6,})")),
]
PII_PATTERNS: list[tuple[str, re.Pattern]] = [
    ("EMAIL", re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")),
    ("CARD_NUMBER", re.compile(r"\b(?:\d[ -]?){13,19}\b")),
    ("AADHAAR", re.compile(r"\b[2-9]\d{3}[ -]?\d{4}[ -]?\d{4}\b")),
    ("PAN", re.compile(r"\b[A-Z]{5}\d{4}[A-Z]\b")),
    ("IBAN", re.compile(r"\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b")),
    ("US_SSN", re.compile(r"\b\d{3}-\d{2}-\d{4}\b")),
    ("PHONE", re.compile(r"(?<![\w.-])\+?\(?\d{1,4}\)?(?:[ -]?\d){8,13}(?![\w.-])")),
]


def _luhn(digits: str) -> bool:
    d = [int(c) for c in digits if c.isdigit()]
    if not 13 <= len(d) <= 19:
        return False
    total = 0
    for i, n in enumerate(reversed(d)):
        if i % 2:
            n *= 2
            n -= 9 if n > 9 else 0
        total += n
    return total % 10 == 0


def find(text: str, pii: bool = True) -> list[dict]:
    """Non-overlapping findings, credentials first (they win overlaps)."""
    found: list[dict] = []
    taken: list[tuple[int, int]] = []

    def add(kind: str, start: int, end: int, category: str):
        if any(start < e and end > s for s, e in taken):
            return
        taken.append((start, end))
        found.append({"type": kind, "category": category, "start": start, "end": end})

    for kind, pat in SECRET_PATTERNS:
        for m in pat.finditer(text):
            s, e = (m.span("v") if "v" in pat.groupindex and m.group("v") else m.span())
            add(kind, s, e, "secret")
    if pii:
        for kind, pat in PII_PATTERNS:
            for m in pat.finditer(text):
                val = m.group(0)
                digits = re.sub(r"\D", "", val)
                if kind == "CARD_NUMBER" and not _luhn(digits):
                    continue
                if kind == "AADHAAR":
                    from .dpdp import verhoeff_ok
                    if not verhoeff_ok(digits):                 # real Aadhaar numbers carry a Verhoeff check digit
                        continue
                if kind == "PHONE" and not (9 <= len(digits) <= 15) or kind == "PHONE" and re.fullmatch(r"(19|20)\d{2}", val):
                    continue
                add(kind, *m.span(), "pii")
    return sorted(found, key=lambda f: f["start"])


def redact(text: str, redact_pii: bool | None = None) -> tuple[str, list[dict]]:
    """Returns the text with credentials (and PII when enabled) replaced, plus all findings (PII is always reported)."""
    if redact_pii is None:      # POA_DPDP_MODE=redact: personal data is redacted at intake (TDRF DPDP review)
        redact_pii = os.environ.get("POA_REDACT_PII") == "1" or os.environ.get("POA_DPDP_MODE") == "redact"
    findings = find(text, pii=True)
    out, pos = [], 0
    for f in findings:
        f["redacted"] = f["category"] == "secret" or redact_pii
        if f["redacted"]:
            out.append(text[pos:f["start"]])
            out.append(f"[REDACTED:{f['type']}]")
            pos = f["end"]
    out.append(text[pos:])
    return "".join(out), findings


def redact_documents(docs) -> tuple[list, dict[str, int]]:
    """Redact the segments of normalized documents. Returns new documents and counts per finding type."""
    counts: dict[str, int] = {}
    out = []
    for d in docs:
        segs, notes = [], {}
        for s in d.segments:
            text, found = redact(s.text)
            for f in found:
                key = f"{f['type']}{'' if f['redacted'] else ' (reported)'}"
                notes[key] = notes.get(key, 0) + 1
            segs.append(s.model_copy(update={"text": text}) if text != s.text else s)
        for k, v in notes.items():
            counts[k] = counts.get(k, 0) + v
        if notes:
            redacted = {k: v for k, v in notes.items() if "(reported)" not in k}
            meta = {**d.metadata, "redactions": ", ".join(f"{k}: {v}" for k, v in sorted(notes.items()))}
            warns = list(d.warnings)
            if redacted:
                warns.append("credentials/personal data were redacted before analysis: "
                             + ", ".join(f"{k} x{v}" for k, v in sorted(redacted.items())))
            d = d.model_copy(update={"segments": segs, "metadata": meta, "warnings": warns})
        out.append(d)
    return out, counts
