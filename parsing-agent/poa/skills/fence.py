"""Fence check sub-agent: "no new tables or columns" as a check, not a promise (TDRF knowledge-graph design).

The catalog of real tables and columns comes from the project scan: `CREATE TABLE` statements in .sql files and,
when a database was introspected read-only, the live catalog. A spec, plan, task or diff is then checked:

  UNKNOWN_DB_OBJECT   a table or column named in a database context that the catalog does not contain
  SCHEMA_CHANGE       CREATE / ALTER / DROP TABLE, ADD / DROP COLUMN in a diff or spec: needs an architect
Result `status`: PASS | NEEDS_ARCHITECT | NO_CATALOG.
"""
from __future__ import annotations

import re

_CREATE = re.compile(r"\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w\[\]\".]+)\s*\((.*?)\)\s*;", re.I | re.S)
_COLDEF = re.compile(r"^\s*[\[\"`]?([A-Za-z_]\w*)[\]\"`]?\s+[A-Za-z]", re.M)
_NOT_COLS = {"constraint", "primary", "foreign", "unique", "check", "index", "key"}
_SCHEMA_CHANGE = re.compile(r"\b(CREATE\s+TABLE|ALTER\s+TABLE|DROP\s+TABLE|ADD\s+COLUMN|DROP\s+COLUMN|RENAME\s+COLUMN|"
                            r"CREATE\s+(?:UNIQUE\s+)?INDEX|new table|new column|add (?:a )?column|add (?:a )?table)\b", re.I)
_DB_CONTEXT = re.compile(r"\b(table|column|field|database|db|schema|sql|record|row)s?\b", re.I)
_PASCAL = re.compile(r"\b[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)+\b")
_IDENT = re.compile(r"\b([a-z][a-z0-9]*(?:_[a-z0-9]+)+)(?:\.([a-z][a-z0-9_]*))?\b")


def _clean(name: str) -> str:
    return name.strip('[]"`').split(".")[-1].strip('[]"`').lower()


def catalog_from_index(index) -> dict[str, set[str]]:
    """{table: {columns}} from a ProjectIndex (scanned .sql files and introspected objects)."""
    tables: dict[str, set[str]] = {}
    if index is None:
        return tables
    for rel in index.files:
        if not rel.lower().endswith(".sql"):
            continue
        text = "\n".join(index.lines(rel))
        for m in _CREATE.finditer(text):
            cols = {c.lower() for c in _COLDEF.findall(m.group(2)) if c.lower() not in _NOT_COLS}
            tables.setdefault(_clean(m.group(1)), set()).update(cols)
    for item in index.items:
        name = getattr(item, "name", "")
        if name.startswith("TABLE ") or name.startswith("VIEW "):
            tables.setdefault(_clean(name.split(" ", 1)[1]), set())
        elif name.startswith("COLUMN ") and "." in name:
            t, c = name.split(" ", 1)[1].rsplit(".", 1)
            tables.setdefault(_clean(t), set()).add(c.lower())
    return tables


def check(texts: list[tuple[str, str]], catalog: dict[str, set[str]]) -> dict:
    """`texts`: (reference, text). Mentions in database context are compared with the catalog."""
    if not catalog:
        return {"status": "NO_CATALOG", "findings": [], "known": [],
                "note": "no database catalog: the project has no .sql schema and no introspected database"}
    k = lambda n: n.replace("_", "").lower()                  # leave_requests == LeaveRequests == leaverequests
    cat = {k(t): {k(c) for c in cols} for t, cols in catalog.items()}
    columns = {c for cols in cat.values() for c in cols}
    findings, known = [], set()
    for ref, text in texts:
        for m in _SCHEMA_CHANGE.finditer(text):
            findings.append({"code": "SCHEMA_CHANGE", "ref": ref, "text": m.group(0),
                             "message": f"{ref}: schema change \"{m.group(0)}\": needs an architect decision"})
        for sentence in re.split(r"(?<=[.;\n])\s+", text):
            if not _DB_CONTEXT.search(sentence):
                continue
            for m in _PASCAL.finditer(sentence):                       # LeaveRequests / ApproverId: only confirm
                if k(m.group(0)) in cat or k(m.group(0)) in columns:
                    known.add(m.group(0))
            for m in _IDENT.finditer(sentence):
                a, b = m.group(1), m.group(2)
                if b:                                                   # table.column
                    if k(a) in cat and k(b) in cat[k(a)]:
                        known.add(f"{a}.{b}")
                    elif k(a) in cat:
                        findings.append({"code": "UNKNOWN_DB_OBJECT", "ref": ref, "text": f"{a}.{b}",
                                         "message": f"{ref}: column {a}.{b} is not in the catalog"})
                    continue
                if k(a) in cat or k(a) in columns:
                    known.add(a)
                elif a.endswith(("_id", "_at", "_date", "_by", "_status", "_type", "_count")) or "table" in sentence.lower():
                    findings.append({"code": "UNKNOWN_DB_OBJECT", "ref": ref, "text": a,
                                     "message": f"{ref}: \"{a}\" looks like a table or column but is not in the catalog"})
    seen, unique = set(), []
    for f in findings:
        k = (f["code"], f["text"].lower())
        if k not in seen:
            seen.add(k)
            unique.append(f)
    return {"status": "NEEDS_ARCHITECT" if unique else "PASS", "findings": unique[:50], "known": sorted(known)[:100],
            "tables": len(catalog), "columns": len(columns)}
