"""Deduplicator sub-agent: finds requirements that say the same thing, inside one run or across earlier runs of the
same project (so a need that arrives again, e.g. by e-mail after a meeting, is recognised instead of planned twice).

Deterministic: content words (stop words removed, light stemming) compared with Jaccard similarity on words and on
word pairs. `duplicate` >= 0.75, `overlap` >= 0.45; numbers must agree for a duplicate ("3 days" vs "5 days" is a
conflict to look at, not the same requirement).
"""
from __future__ import annotations

import re

STOP = set("""a an the and or of to in on for with by at from as is are be been being will shall should must can could
may might would this that these those it its their there which who whom whose when where what how all any each every
no not only than then so such into onto over under about after before per via within without our we you they he she
i me my your his her them us need needs needed able allow allows system user users""".split())
DUPLICATE, OVERLAP = 0.75, 0.45


def _stem(w: str) -> str:
    for suf in ("ings", "ing", "ed", "es", "s"):
        if len(w) > len(suf) + 3 and w.endswith(suf):
            w = w[: -len(suf)]
            break
    return w[:-1] if len(w) > 4 and w.endswith("e") else w         # approve / approved / approves -> approv


def tokens(text: str) -> list[str]:
    return [_stem(w) for w in re.findall(r"[a-z0-9]+", text.lower()) if w not in STOP and len(w) > 1]


def similarity(a: str, b: str) -> float:
    ta, tb = tokens(a), tokens(b)
    if not ta or not tb:
        return 0.0
    sa, sb = set(ta), set(tb)
    words = len(sa & sb) / len(sa | sb)
    pa, pb = set(zip(ta, ta[1:])), set(zip(tb, tb[1:]))
    pairs = len(pa & pb) / len(pa | pb) if pa and pb else words
    return round(0.7 * words + 0.3 * pairs, 3)


def _numbers(text: str) -> set[str]:
    return set(re.findall(r"\d+(?:\.\d+)?", text))


def compare(items: list[dict], against: list[dict] | None = None) -> list[dict]:
    """`items` / `against`: dicts with `id` and `text` (and optional `source`). Without `against`, compares items with
    each other. Returns pairs above the overlap threshold, strongest first."""
    pairs = []
    pool = against if against is not None else items
    for i, a in enumerate(items):
        for j, b in enumerate(pool):
            if against is None and j <= i:
                continue
            if a.get("id") == b.get("id") and a.get("source") == b.get("source"):
                continue
            s = similarity(a["text"], b["text"])
            if s < OVERLAP:
                continue
            na, nb = _numbers(a["text"]), _numbers(b["text"])
            conflict = bool(na and nb and na != nb)
            kind = "conflicting_numbers" if conflict and s >= OVERLAP else "duplicate" if s >= DUPLICATE else "overlap"
            pairs.append({"a": a["id"], "b": b["id"], "b_source": b.get("source", ""), "similarity": s, "kind": kind,
                          "numbers": [sorted(na), sorted(nb)] if conflict else []})
    return sorted(pairs, key=lambda p: -p["similarity"])


def requirement_texts(reqs) -> list[dict]:
    return [{"id": r.key, "text": f"{r.title}. {r.description} {' '.join(r.business_rules)}"}
            for r in reqs.analysis.requirements]


def against_earlier_runs(store, rid: str) -> list[dict]:
    """Requirements of this run that repeat or contradict requirements of earlier runs of the same project."""
    from ..contracts import RequirementSet
    run = store.run(rid)
    mine = store.get(rid, "requirements", RequirementSet)
    if mine is None:
        return []
    others = []
    for r in store.runs():
        if r["id"] == rid or r["project_id"] != run["project_id"] or r["status"] == "CANCELLED":
            continue
        rs = store.get(r["id"], "requirements", RequirementSet)
        if rs is not None:
            others += [{**x, "source": r["id"]} for x in requirement_texts(rs)]
    return compare(requirement_texts(mine), others) if others else []
