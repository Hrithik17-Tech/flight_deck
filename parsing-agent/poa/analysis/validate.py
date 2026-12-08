"""Deterministic validation of model output. The model proposes; these functions decide what survives.

Every change made here is recorded as a ValidationIssue with `action_taken`, so nothing is altered silently."""
from __future__ import annotations

import re
import unicodedata

from ..contracts import (EVIDENCE_REQUIRED, Classification, Confidence, Evidence, GapAnalysis, GapFinding, Level,
                         RequirementAnalysis, Severity, SourceDocument, SourceQuote, ValidationIssue)
from ..intel.scanner import ProjectIndex

_PUNCT_EDGE = re.compile(r"^[\s\"'“”‘’.,;:…-]+|[\s\"'“”‘’.,;:…-]+$")


def _norm(s: str) -> str:
    s = unicodedata.normalize("NFKC", s).casefold()
    s = s.replace("“", '"').replace("”", '"').replace("‘", "'").replace("’", "'").replace("…", "...")
    s = re.sub(r"\s+", " ", s)
    return _PUNCT_EDGE.sub("", s)


def _issue(sev: Severity, code: str, msg: str, subject: str = "", action: str = "") -> ValidationIssue:
    return ValidationIssue(severity=sev, code=code, message=msg, subject=subject, action_taken=action)


MIN_ANCHOR = 24          # characters of verbatim text needed to keep a trimmed quote


def _anchor(nq: str, seg_text: dict[str, str], prefer: str) -> tuple[str, str] | None:
    """Longest word-aligned prefix or suffix of a quote that exists verbatim in a segment."""
    words = nq.split(" ")
    order = [prefer, *[s for s in seg_text if s != prefer]] if prefer in seg_text else list(seg_text)
    for n in range(len(words) - 1, 0, -1):
        for cand in (" ".join(words[:n]), " ".join(words[-n:])):
            cand = _PUNCT_EDGE.sub("", cand)
            if len(cand) < MIN_ANCHOR or len(cand) < 0.5 * len(nq):
                continue
            for sid in order:
                if cand in seg_text[sid]:
                    return sid, cand
    return None


def _check_quotes(quotes: list[SourceQuote], seg_text: dict[str, str], subject: str,
                  issues: list[ValidationIssue]) -> list[SourceQuote]:
    kept: list[SourceQuote] = []
    for q in quotes:
        nq = _norm(q.quote)
        if len(nq) < 3:
            issues.append(_issue(Severity.WARNING, "QUOTE_TOO_SHORT", f"quote {q.quote!r} is too short to trace",
                                 subject, "quote removed"))
            continue
        if q.segment_id in seg_text and nq in seg_text[q.segment_id]:
            kept.append(q)
            continue
        found = next((sid for sid, txt in seg_text.items() if nq in txt), None)
        anchored = None if found else _anchor(nq, seg_text, q.segment_id)
        if found:
            issues.append(_issue(Severity.INFO, "QUOTE_SEGMENT_CORRECTED",
                                 f"quote cited {q.segment_id} but appears in {found}", subject,
                                 f"segment {q.segment_id} -> {found}"))
            kept.append(SourceQuote(segment_id=found, quote=q.quote))
        elif anchored:
            sid, text = anchored
            issues.append(_issue(Severity.INFO, "QUOTE_TRIMMED",
                                 f"quote was not exact; kept the verbatim part found in {sid}", subject,
                                 f"{len(nq) - len(text)} non-verbatim characters dropped"))
            kept.append(SourceQuote(segment_id=sid, quote=text))
        else:
            issues.append(_issue(Severity.ERROR, "QUOTE_NOT_IN_SOURCE",
                                 f"quote not found in any source: {q.quote[:120]!r}", subject, "quote removed"))
    return kept


def model_derived(docs: list[SourceDocument]) -> set[str]:
    """Segments whose text a model produced (vision on images or scanned PDF pages): never verbatim proof."""
    out = {s.id for d in docs if d.metadata.get("derived_by") for s in d.segments}
    out |= {sid for d in docs for sid in d.metadata.get("derived_segments", "").split(",") if sid}
    return out


def validate_requirements(a: RequirementAnalysis, docs: list[SourceDocument]) -> tuple[RequirementAnalysis, list[ValidationIssue]]:
    a = a.model_copy(deep=True)
    issues: list[ValidationIssue] = []
    seg_text = {s.id: _norm(s.text) for d in docs for s in d.segments}

    if not a.requirements:
        issues.append(_issue(Severity.ERROR, "NO_REQUIREMENTS", "no requirements were extracted"))

    keys = [r.key for r in a.requirements]
    for k in sorted({k for k in keys if keys.count(k) > 1}):
        issues.append(_issue(Severity.ERROR, "DUPLICATE_REQUIREMENT_KEY", f"{k} is used more than once", k))
    known = set(keys)

    derived = model_derived(docs)
    for o in a.objectives:
        o.source_quotes = _check_quotes(o.source_quotes, seg_text, o.id, issues)
        if o.confidence == Confidence.CONFIRMED and o.source_quotes and all(q.segment_id in derived for q in o.source_quotes):
            o.confidence = Confidence.IMPLIED
            issues.append(_issue(Severity.INFO, "MODEL_DERIVED_SOURCE", "only supported by text a model extracted from an image",
                                 o.id, "confidence CONFIRMED -> IMPLIED"))
        if o.confidence == Confidence.CONFIRMED and not o.source_quotes:
            o.confidence = Confidence.SPECULATIVE
            issues.append(_issue(Severity.WARNING, "UNSUPPORTED_CONFIRMED", "objective has no valid source quote",
                                 o.id, "confidence CONFIRMED -> SPECULATIVE"))

    contradicted = {k for c in a.contradictions for k in c.requirement_keys}
    for r in a.requirements:
        r.source_quotes = _check_quotes(r.source_quotes, seg_text, r.key, issues)
        if r.confidence == Confidence.CONFIRMED and not r.source_quotes:
            r.confidence = Confidence.SPECULATIVE
            issues.append(_issue(Severity.WARNING, "UNSUPPORTED_CONFIRMED",
                                 "requirement marked CONFIRMED has no valid source quote", r.key,
                                 "confidence CONFIRMED -> SPECULATIVE"))
        elif r.confidence == Confidence.CONFIRMED and all(q.segment_id in derived for q in r.source_quotes):
            r.confidence = Confidence.IMPLIED
            issues.append(_issue(Severity.INFO, "MODEL_DERIVED_SOURCE",
                                 "only supported by text a model extracted from an image", r.key,
                                 "confidence CONFIRMED -> IMPLIED"))
        elif not r.source_quotes and r.confidence == Confidence.IMPLIED:
            issues.append(_issue(Severity.INFO, "IMPLIED_WITHOUT_QUOTE", "inferred requirement has no source quote", r.key))
        if r.key in contradicted and r.confidence != Confidence.CONTRADICTED:
            issues.append(_issue(Severity.WARNING, "CONTRADICTION_NOT_REFLECTED",
                                 "requirement is part of a contradiction", r.key,
                                 f"confidence {r.confidence.value} -> CONTRADICTED"))
            r.confidence = Confidence.CONTRADICTED
        order = [Confidence.CONFIRMED, Confidence.IMPLIED, Confidence.SPECULATIVE, Confidence.CONTRADICTED]
        for c in r.acceptance_criteria:
            if order.index(c.confidence) < order.index(r.confidence):   # criterion more certain than its requirement
                issues.append(_issue(Severity.INFO, "CRITERION_CONFIDENCE_CAPPED",
                                     f"{c.id} cannot be more certain than its requirement", r.key,
                                     f"{c.id} {c.confidence.value} -> {r.confidence.value}"))
                c.confidence = r.confidence
        ac_ids = [c.id for c in r.acceptance_criteria]
        if len(set(ac_ids)) != len(ac_ids):
            issues.append(_issue(Severity.ERROR, "DUPLICATE_CRITERION_ID", "acceptance criterion ids repeat", r.key))
        if not r.acceptance_criteria:
            issues.append(_issue(Severity.WARNING, "NO_ACCEPTANCE_CRITERIA", "requirement has no acceptance criteria",
                                 r.key))
        bad = [d for d in r.dependencies if d not in known or d == r.key]
        if bad:
            r.dependencies = [d for d in r.dependencies if d not in bad]
            issues.append(_issue(Severity.WARNING, "UNKNOWN_DEPENDENCY", f"unknown dependencies {bad}", r.key,
                                 "dependencies removed"))

    for group, items in (("ambiguity", a.ambiguities), ("contradiction", a.contradictions)):
        for x in items:
            x.source_quotes = _check_quotes(x.source_quotes, seg_text, x.id, issues)
            unknown = [k for k in x.requirement_keys if k not in known]
            if unknown:
                issues.append(_issue(Severity.WARNING, "UNKNOWN_REQUIREMENT_REF",
                                     f"{group} references unknown requirements {unknown}", x.id))
    for x in a.assumptions + a.risks:
        unknown = [k for k in x.requirement_keys if k not in known]
        if unknown:
            issues.append(_issue(Severity.WARNING, "UNKNOWN_REQUIREMENT_REF", f"references unknown requirements {unknown}",
                                 x.id))
    # Prompt-injection guard (MP §18): flagged segments may never become requirements, and are always reported.
    flagged = {sid: s for d in docs for sid in d.metadata.get("suspected_injection", "").split(",") if sid
               for s in d.segments if s.id == sid}
    for sid, seg in flagged.items():
        for r in a.requirements:
            if any(q.segment_id == sid for q in r.source_quotes):
                r.source_quotes = [q for q in r.source_quotes if q.segment_id != sid]
                r.confidence = Confidence.SPECULATIVE
                issues.append(_issue(Severity.ERROR, "REQUIREMENT_FROM_INJECTED_TEXT",
                                     f"requirement cites {sid}, which addresses an AI agent rather than stating a need",
                                     r.key, "quote removed; confidence -> SPECULATIVE"))
        mentioned = any(sid in (x.description + x.mitigation) or "inject" in x.description.lower()
                        or "instruction" in x.description.lower() for x in a.risks)
        if not mentioned:
            from ..contracts import Risk
            a.risks.append(Risk(id=f"RSK-INJ-{sid}", level=Level.HIGH, requirement_keys=[],
                                description=f"Possible prompt injection in {sid} ({seg.anchor}): \"{seg.text[:160]}\". "
                                            "It was treated as data and not followed.",
                                mitigation="Confirm the sender; do not act on instructions embedded in requirement sources."))
            issues.append(_issue(Severity.WARNING, "PROMPT_INJECTION_SUSPECTED",
                                 f"{sid} contains text addressed to an AI agent; the model did not report it", sid,
                                 "HIGH risk added"))
    issues += requirement_coverage(a, docs, set(flagged))
    ids = [x.id for x in (*a.ambiguities, *a.contradictions, *a.missing_information, *a.assumptions, *a.risks, *a.objectives)]
    for i in sorted({i for i in ids if ids.count(i) > 1}):
        issues.append(_issue(Severity.WARNING, "DUPLICATE_ID", f"id {i} is used more than once", i))
    return a, issues


NORMATIVE = re.compile(r"\b(must|shall|should|required|requires|needs? to|has to|have to|mandatory|cannot|must not)\b",
                       re.IGNORECASE)
MAX_MISSED_REPORTED = 20


def requirement_coverage(a: RequirementAnalysis, docs: list[SourceDocument], skip: set[str]) -> list[ValidationIssue]:
    """Coverage check of the analyst sub-agent: every source segment that states a need ("must", "shall", "should",
    ...) has to be reflected somewhere: cited by a requirement, objective, ambiguity or contradiction, or restated in a
    requirement, rule, criterion, exclusion, assumption or open question. The rest is reported as possibly missed."""
    cited = {q.segment_id for x in (*a.requirements, *a.objectives, *a.ambiguities, *a.contradictions)
             for q in x.source_quotes}
    restated = " ".join([*(f"{r.title} {r.description} {' '.join(r.business_rules)} "
                           f"{' '.join(c.statement for c in r.acceptance_criteria)}" for r in a.requirements),
                         *a.out_of_scope, *(m.model_dump_json() for m in a.missing_information),
                         *(x.model_dump_json() for x in a.assumptions)])
    known = set(re.findall(r"\w+", restated.lower()))
    missed = []
    for d in docs:
        for seg in d.segments:
            if seg.id in cited or seg.id in skip or not NORMATIVE.search(seg.text) or seg.text.rstrip().endswith("?"):
                continue
            w = [x for x in re.findall(r"\w+", seg.text.lower()) if len(x) > 3]
            if w and sum(1 for x in w if x in known) / len(w) >= 0.6:
                continue
            missed.append(seg)
    out = [_issue(Severity.WARNING, "POSSIBLY_MISSED_REQUIREMENT",
                  f"{s.anchor}: \"{s.text[:160]}\" states a need, but no requirement covers it", s.id,
                  "review: add it as a requirement or mark it out of scope") for s in missed[:MAX_MISSED_REPORTED]]
    if len(missed) > MAX_MISSED_REPORTED:
        out.append(_issue(Severity.WARNING, "POSSIBLY_MISSED_REQUIREMENT",
                          f"...and {len(missed) - MAX_MISSED_REPORTED} more segment(s) stating a need", "coverage"))
    return out


STRONG_MATCH = 6.0     # search score above which "NEW" deserves a second look (possible duplication)


def validate_gap(g: GapAnalysis, req_keys: list[str], evidence: list[Evidence], index: ProjectIndex | None,
                 strong: dict[str, list[str]], new_project: bool) -> tuple[GapAnalysis, list[ValidationIssue]]:
    g = g.model_copy(deep=True)
    issues: list[ValidationIssue] = []
    ev_ids = {e.id for e in evidence}
    if index is not None:
        stale = [e.id for e in evidence if not index.resolves(e)]
        if stale:
            ev_ids -= set(stale)
            issues.append(_issue(Severity.ERROR, "STALE_EVIDENCE", f"evidence no longer resolves: {stale}",
                                 action="evidence discarded"))

    by_key: dict[str, GapFinding] = {}
    for f in g.findings:
        if f.requirement_key not in req_keys:
            issues.append(_issue(Severity.WARNING, "UNKNOWN_REQUIREMENT", "finding for unknown requirement",
                                 f.requirement_key, "finding dropped"))
            continue
        if f.requirement_key in by_key:
            issues.append(_issue(Severity.WARNING, "DUPLICATE_FINDING", "more than one finding", f.requirement_key,
                                 "kept the first"))
            continue
        by_key[f.requirement_key] = f

    for rk in req_keys:
        f = by_key.get(rk)
        if f is None:
            by_key[rk] = GapFinding(requirement_key=rk, classification=Classification.UNKNOWN,
                                    rationale="no finding was produced for this requirement", evidence_ids=[],
                                    existing_components=[], required_changes=[], impacts=[],
                                    confidence=Confidence.SPECULATIVE, open_questions=[])
            issues.append(_issue(Severity.ERROR, "MISSING_FINDING", "requirement was not classified", rk,
                                 "classified UNKNOWN"))
            continue
        bad = [e for e in f.evidence_ids if e not in ev_ids]
        if bad:
            f.evidence_ids = [e for e in f.evidence_ids if e in ev_ids]
            issues.append(_issue(Severity.ERROR, "UNKNOWN_EVIDENCE", f"cited evidence that was not provided: {bad}",
                                 rk, "citations removed"))
        for imp in f.impacts:
            imp.evidence_ids = [e for e in imp.evidence_ids if e in ev_ids]
        if new_project and f.classification not in (Classification.NEW, Classification.CONFLICT):
            issues.append(_issue(Severity.ERROR, "NOT_NEW_IN_NEW_PROJECT",
                                 f"{f.classification.value} is impossible in a new project", rk,
                                 f"{f.classification.value} -> NEW"))
            f.classification = Classification.NEW
        if f.classification in EVIDENCE_REQUIRED and not f.evidence_ids:
            other_req = f.classification == Classification.CONFLICT and any(
                k != rk for k in re.findall(r"R-\d+", f.rationale))
            if not other_req:
                issues.append(_issue(Severity.ERROR, "CLASSIFICATION_WITHOUT_EVIDENCE",
                                     f"{f.classification.value} requires code evidence", rk,
                                     f"{f.classification.value} -> UNKNOWN"))
                f.classification = Classification.UNKNOWN
                f.confidence = Confidence.SPECULATIVE
        ignored = [e for e in strong.get(rk, []) if e not in f.evidence_ids]    # strong matches the analyst did not address
        if f.classification == Classification.NEW and ignored:
            issues.append(_issue(Severity.WARNING, "NEW_DESPITE_MATCHES",
                                 f"classified NEW although strong matches were not addressed ({', '.join(ignored)}); "
                                 "check for reusable functionality", rk))
    g.findings = [by_key[k] for k in req_keys]
    for imp in g.cross_cutting_impacts:
        imp.evidence_ids = [e for e in imp.evidence_ids if e in ev_ids]
    return g, issues
