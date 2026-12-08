"""Requirement quality sub-agent: is each requirement good enough for the next agent to act on?

The Architecture Agent needs numbers, the Build Agent needs testable acceptance criteria, the Testing agent needs an
observable result. This deterministic check flags what would make them guess:

  VAGUE_TERM          "fast", "user-friendly", "etc.", "as soon as possible" ... without a measurable value
  NOT_MEASURABLE      a non-functional requirement (performance, scale, availability ...) with no number
  COMPOUND            several independent "must" statements in one requirement: split it
  NO_ACTOR            a functional requirement that names no user role
  UNTESTABLE_CRITERION an acceptance criterion with no observable result ("works", "properly", "correctly")
  NO_CRITERIA         nothing to test against

Each requirement gets a score (100 = ready) and suggested questions that would fix it.
"""
from __future__ import annotations

import re

VAGUE = re.compile(r"\b(fast|quick(?:ly)?|slow|user[- ]friendly|easy|easily|simple|simply|intuitive|efficient(?:ly)?|"
                   r"robust|flexible|appropriate(?:ly)?|adequate(?:ly)?|as soon as possible|asap|etc\.?|and/or|"
                   r"some|several|many|few|approximately|about|minimal|maximal|optimal|seamless(?:ly)?|"
                   r"better|improved?|modern|state[- ]of[- ]the[- ]art|high[- ]performance|scalable|"
                   r"if possible|where possible|as needed|as required|normally|usually|generally|timely)\b", re.I)
UNTESTABLE = re.compile(r"\b(works?|working|properly|correctly|as expected|successfully|fine|good|nice|"
                        r"handles? (?:it|this|errors)|is supported)\b", re.I)
NFR_TYPES = {"PERFORMANCE", "SCALABILITY", "AVAILABILITY", "RELIABILITY", "NON_FUNCTIONAL", "USABILITY",
             "OPERATIONAL"}
NFR_WORDS = re.compile(r"\b(response time|latency|load|concurrent|throughput|uptime|availability|scal|performance|"
                       r"within \w+ seconds|per second|peak)\b", re.I)
NUMBER = re.compile(r"\d")
MODALS = re.compile(r"\b(must|shall|should|will|needs? to|has to)\b", re.I)


def check(r) -> dict:
    """`r`: an ExtractedRequirement (or any object with the same fields)."""
    findings = []
    text = f"{r.title}. {r.description} {' '.join(r.business_rules)}"
    crit = [c.statement for c in r.acceptance_criteria]

    def add(code, sev, msg, question=""):
        findings.append({"code": code, "severity": sev, "message": msg, "question": question})

    vague = sorted({m.group(0).lower() for m in VAGUE.finditer(text)})
    if vague:
        add("VAGUE_TERM", "INFO", f"vague wording: {', '.join(vague[:5])}",
            f"{r.key}: what exactly is meant by \"{vague[0]}\"? Give a measurable value.")
    rtype = getattr(r.type, "value", str(r.type))
    is_nfr = rtype in NFR_TYPES or bool(NFR_WORDS.search(text))
    if is_nfr and not NUMBER.search(text + " ".join(crit)):
        add("NOT_MEASURABLE", "WARNING", "a quality requirement without a number cannot be designed or tested",
            f"{r.key}: what is the target (e.g. response time in ms at how many concurrent users, uptime %)?")
    clauses = [c for c in re.split(r"(?<=[.;])\s+|\band also\b", r.description) if MODALS.search(c)]
    if len(clauses) >= 3:
        add("COMPOUND", "INFO", f"{len(clauses)} separate obligations in one requirement",
            f"{r.key}: can this be split into {len(clauses)} requirements that can be accepted separately?")
    if rtype == "FUNCTIONAL" and not r.user_roles:
        add("NO_ACTOR", "INFO", "no user role is named", f"{r.key}: who does this (which role)?")
    if not crit:
        add("NO_CRITERIA", "WARNING", "no acceptance criteria", f"{r.key}: how will we know it is done?")
    for c in r.acceptance_criteria:
        if UNTESTABLE.search(c.statement) and not NUMBER.search(c.statement):
            add("UNTESTABLE_CRITERION", "INFO", f"{c.id} has no observable result: \"{c.statement[:100]}\"",
                f"{r.key}/{c.id}: what should a tester see or measure?")
    score = 100 - sum({"WARNING": 25, "INFO": 8}.get(f["severity"], 0) for f in findings)
    return {"key": r.key, "title": r.title, "score": max(0, score), "findings": findings}


def check_all(analysis) -> dict:
    per = [check(r) for r in analysis.requirements]
    avg = round(sum(x["score"] for x in per) / len(per)) if per else None
    return {"average_score": avg, "requirements": per,
            "ready": [x["key"] for x in per if x["score"] >= 75],
            "needs_work": [x["key"] for x in per if x["score"] < 75]}
