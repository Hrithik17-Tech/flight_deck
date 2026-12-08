"""The shared sub-agents registered in the hub (poa.hub). Inputs are typed, so REST and MCP callers get a schema."""
from __future__ import annotations

import base64
import tempfile
from pathlib import Path
from typing import Literal

from pydantic import Field

from ..hub import HubError, In, SubAgent, b64


# ---------------------------------------------------------------------------- inputs
class FileIn(In):
    filename: str = Field(description="file name; its extension is a hint, the content decides")
    content_base64: str = Field("", description="the file, base64-encoded")
    text: str = Field("", description="or plain text instead of a file")


class TextIn(In):
    text: str
    redact_pii: bool | None = Field(None, description="also redact personal data (default: POA_REDACT_PII)")


class EmailIn(In):
    raw_base64: str = Field(description="the e-mail as raw MIME (.eml), base64-encoded")


class Item(In):
    id: str
    text: str
    source: str = ""


class DedupeIn(In):
    items: list[Item] = []
    against: list[Item] | None = None
    run_id: str = Field("", description="instead of items: this run's requirements vs earlier runs of its project")


class PrioritizeIn(In):
    run_id: str = ""
    tasks: list[dict] = Field([], description="instead of run_id: tasks with key, priority, risk, type, depends_on, "
                                              "requirement_keys, attempts, ready_since")


class QuoteIn(In):
    run_id: str
    quotes: list[dict] = Field(description="[{segment_id, quote}]: claims to check against the run's sources")


class RunIn(In):
    run_id: str


class SearchIn(In):
    run_id: str
    query: str
    limit: int = Field(10, ge=1, le=50)


class ExtractIn(In):
    text: str = Field(description="requirement text to analyse (max 60 000 characters)", max_length=60000)
    title: str = "requirements"


class ImageIn(In):
    content_base64: str
    media_type: Literal["image/png", "image/jpeg", "image/webp", "image/gif"] = "image/png"
    title: str = "image"


# ---------------------------------------------------------------------------- implementations
def _parse(hub, inp: FileIn, caller: str) -> dict:
    from ..intake.normalize import IntakeError, parse_bytes
    from ..intake.verify_parse import verify_document
    data = b64(inp.content_base64) if inp.content_base64 else inp.text.encode("utf-8")
    if not data:
        raise HubError("give content_base64 or text")
    with tempfile.TemporaryDirectory() as tmp:
        try:
            doc = parse_bytes(data, inp.filename or "input.txt", 1, Path(tmp))
        except IntakeError as e:
            raise HubError(str(e))
        v = hub.run("parse-verifier", lambda: verify_document(doc, data), caller)     # nested: inline
    d = doc.model_dump(mode="json")
    d.pop("raw_path", None)
    return {"document": d, "verification": v.model_dump(mode="json")}


def _route(hub, inp: FileIn, caller: str) -> dict:
    from ..intake.parsers import ParseError, route
    data = b64(inp.content_base64) if inp.content_base64 else inp.text.encode("utf-8")
    try:
        agent, why = route(data, inp.filename)
    except ParseError as e:
        raise HubError(str(e))
    return {"parser": agent.id, "name": agent.name, "kind": agent.kind.value, "reason": why}


def _verify(hub, inp: FileIn, caller: str) -> dict:
    return _parse(hub, inp, caller)["verification"]


def _redact(hub, inp: TextIn, caller: str) -> dict:
    from .redact import redact
    text, findings = redact(inp.text, inp.redact_pii)
    return {"text": text, "findings": [{k: f[k] for k in ("type", "category", "start", "end", "redacted")} for f in findings]}


def _email(hub, inp: EmailIn, caller: str) -> dict:
    from .email_triage import read_email, triage
    mail = read_email(b64(inp.raw_base64))
    status = None
    import re
    tag = re.search(r"\[(RUN-[0-9A-F]{6})\]", mail["subject"])
    if tag:
        try:
            status = hub.p.store.run(tag.group(1))["status"]
        except Exception:
            status = None
    t = triage(mail, status)
    mail["attachments"] = [{"filename": a["filename"], "bytes": len(a["data"])} for a in mail["attachments"]]
    return {"email": mail, "triage": t}


def _dedupe(hub, inp: DedupeIn, caller: str) -> dict:
    from .dedupe import against_earlier_runs, compare
    if inp.run_id:
        return {"pairs": against_earlier_runs(hub.p.store, inp.run_id)}
    items = [i.model_dump() for i in inp.items]
    against = [i.model_dump() for i in inp.against] if inp.against is not None else None
    return {"pairs": compare(items, against)}


def _prioritize(hub, inp: PrioritizeIn, caller: str) -> dict:
    from .prioritize import prioritize_run, score_tasks
    if inp.run_id:
        _run(hub, inp.run_id)
        return {"tasks": prioritize_run(hub.p.store, inp.run_id)}
    if not inp.tasks:
        raise HubError("give run_id or tasks")
    return {"tasks": score_tasks(inp.tasks)}


def _run(hub, rid: str) -> dict:
    try:
        return hub.p.store.run(rid)
    except Exception:
        raise HubError(f"run {rid} not found")


def _docs(hub, rid: str):
    from ..pipeline import SourceSet
    src = hub.p.store.get(rid, "sources", SourceSet)
    if src is None:
        raise HubError(f"run {rid} has no sources yet")
    return src.documents


def _quotes(hub, inp: QuoteIn, caller: str) -> dict:
    from ..analysis.validate import _anchor, _norm
    _run(hub, inp.run_id)
    seg = {s.id: s for d in _docs(hub, inp.run_id) for s in d.segments}
    seg_text = {k: _norm(s.text) for k, s in seg.items()}
    out = []
    for q in inp.quotes:
        sid, quote = str(q.get("segment_id", "")), str(q.get("quote", ""))
        nq = _norm(quote)
        if sid in seg_text and nq and nq in seg_text[sid]:
            out.append({"segment_id": sid, "status": "VERBATIM", "anchor": seg[sid].anchor})
            continue
        whole = next((k for k, t in seg_text.items() if nq and nq in t), None)
        if whole:
            out.append({"segment_id": sid, "status": "FOUND_ELSEWHERE", "found_in": whole, "verbatim_part": quote,
                        "anchor": seg[whole].anchor})
            continue
        found = _anchor(nq, seg_text, sid) if nq else None
        if found:
            out.append({"segment_id": sid, "status": "FOUND_ELSEWHERE" if found[0] != sid else "TRIMMED",
                        "found_in": found[0], "verbatim_part": found[1], "anchor": seg[found[0]].anchor})
        else:
            out.append({"segment_id": sid, "status": "NOT_IN_SOURCE"})
    return {"results": out}


def _coverage(hub, inp: RunIn, caller: str) -> dict:
    from ..analysis.validate import requirement_coverage
    from ..contracts import RequirementSet
    _run(hub, inp.run_id)
    reqs = hub.p.store.get(inp.run_id, "requirements", RequirementSet)
    if reqs is None:
        raise HubError(f"run {inp.run_id} has no requirements yet")
    docs = _docs(hub, inp.run_id)
    skip = {sid for d in docs for sid in d.metadata.get("suspected_injection", "").split(",") if sid}
    issues = requirement_coverage(reqs.analysis, docs, skip)
    return {"possibly_missed": [{"segment_id": i.subject, "message": i.message} for i in issues]}


def _index(hub, rid: str):
    from ..intel.scanner import scan_project
    run = _run(hub, rid)
    hub.p.materialize_project(rid)
    if not run["project_root"]:
        raise HubError(f"run {rid} has no existing project")
    key = f"index:{rid}:{(hub.p.settings(rid).get('project_archive') or {}).get('sha256', run['project_root'])}"
    return hub.cached(key, lambda: scan_project(Path(run["project_root"])))


def _search(hub, inp: SearchIn, caller: str) -> dict:
    from ..intel.scanner import search, to_evidence
    profile, index = _index(hub, inp.run_id)
    if index is None:
        return {"hits": []}
    hits = search(index, [inp.query], limit=inp.limit)
    return {"revision": profile.revision, "hits": [
        {**to_evidence(index, item, f"E-{i:03d}", matched).model_dump(mode="json"), "score": round(score, 2)}
        for i, (score, item, matched) in enumerate(hits, 1)]}


def _profile(hub, inp: RunIn, caller: str) -> dict:
    profile, _ = _index(hub, inp.run_id)
    return profile.model_dump(mode="json")


def _extract(hub, inp: ExtractIn, caller: str) -> dict:
    from ..analysis import prompts
    from ..analysis.validate import validate_requirements
    from ..contracts import RequirementAnalysis
    from ..intake.normalize import text_source
    from .redact import redact_documents
    with tempfile.TemporaryDirectory() as tmp:
        doc = text_source(inp.text, 1, Path(tmp), title=inp.title)
    [doc], _ = redact_documents([doc])
    analysis = hub.p.llm.call(run_id=f"hub:{caller}"[:40], role="analyst", purpose="requirement analysis (hub)",
                              system=prompts.ANALYST_SYSTEM, user=prompts.analyst_user([doc], None, []),
                              output=RequirementAnalysis)
    analysis, issues = validate_requirements(analysis, [doc])
    return {"segments": [s.model_dump(mode="json") for s in doc.segments], "analysis": analysis.model_dump(mode="json"),
            "issues": [i.model_dump(mode="json") for i in issues]}


def _image(hub, inp: ImageIn, caller: str) -> dict:
    from ..intake.normalize import VISION_SYSTEM, ImageExtraction
    data = b64(inp.content_base64)
    if len(data) > 5_000_000:
        raise HubError("image larger than 5 MB")
    out = hub.p.llm.call(run_id=f"hub:{caller}"[:40], role="vision", purpose="image transcription (hub)",
                         system=VISION_SYSTEM, user=f"Image {inp.title}. Transcribe it.", output=ImageExtraction,
                         images=[(inp.media_type, base64.b64encode(data).decode())])
    return {**out.model_dump(mode="json"), "model_derived": True}


class DpdpIn(In):
    run_id: str = Field("", description="assess a run's sources and requirements")
    texts: list[Item] = Field([], description="or assess these texts")


class QualityIn(In):
    run_id: str


class FenceIn(In):
    run_id: str = Field(description="the run whose project provides the catalog")
    texts: list[Item] = Field([], description="specs, plans or diffs to check; default: the run's requirements")


class TaskIn(In):
    run_id: str
    task_key: str


class JiraIn(In):
    run_id: str
    project_key: str = ""
    base_branch: str = ""


class KgIn(In):
    tool: Literal["get_table", "who_writes", "endpoint_impl", "callers_of", "tests_for", "similar_feature"]
    name: str
    run_id: str = ""
    extra: dict = {}


def _reqs(hub, rid):
    from ..contracts import RequirementSet
    _run(hub, rid)
    reqs = hub.p.store.get(rid, "requirements", RequirementSet)
    if reqs is None:
        raise HubError(f"run {rid} has no requirements yet")
    return reqs


def _dpdp(hub, inp: DpdpIn, caller: str) -> dict:
    from .dpdp import assess_run, assess_texts, findings, lawful_basis
    if inp.run_id:
        from ..contracts import RequirementSet
        reqs = hub.p.store.get(inp.run_id, "requirements", RequirementSet)
        return assess_run(_docs(hub, inp.run_id), reqs.analysis if reqs else None)
    if not inp.texts:
        raise HubError("give run_id or texts")
    prof = assess_texts([(t.id, t.text) for t in inp.texts])
    return {**prof, "lawful_basis": lawful_basis(prof), "findings": findings(prof)}


def _quality(hub, inp: QualityIn, caller: str) -> dict:
    from .quality import check_all
    return check_all(_reqs(hub, inp.run_id).analysis)


def _fence(hub, inp: FenceIn, caller: str) -> dict:
    from .fence import catalog_from_index, check
    try:
        _, index = _index(hub, inp.run_id)
    except HubError:
        index = None
    texts = [(t.id, t.text) for t in inp.texts] or [
        (r.key, f"{r.title}. {r.description} {' '.join(r.business_rules)}") for r in _reqs(hub, inp.run_id).analysis.requirements]
    return check(texts, catalog_from_index(index))


def _handoff(fn_name):
    def run(hub, inp, caller):
        from . import handoffs
        try:
            if fn_name == "context_pack":
                return {"markdown": handoffs.context_pack(hub.p, inp.run_id, inp.task_key)}
            if fn_name == "jira_tickets":
                return {"tickets": handoffs.jira_tickets(hub.p, inp.run_id, inp.project_key or None, inp.base_branch or None)}
            if fn_name == "envelope":
                return handoffs.envelope(hub.p, inp.run_id)
            return {"markdown": getattr(handoffs, fn_name)(hub.p, inp.run_id)}
        except ValueError as e:
            raise HubError(str(e))
    return run


def _kg(hub, inp: KgIn, caller: str) -> dict:
    from .kg import lookup
    try:
        return lookup(hub, inp.tool, inp.name, inp.run_id, inp.extra, caller)
    except (ValueError, RuntimeError) as e:
        raise HubError(str(e))


class JiraSyncIn(In):
    run_id: str
    pull: bool = Field(False, description="also read the issues' statuses back from Jira")


class ScmEventIn(In):
    event: dict = Field(description="a poa.scm_event/v1 event, a GitHub webhook body (with github_event) or an AWS "
                                    "EventBridge event")
    github_event: str = Field("", description="the X-GitHub-Event header when `event` is a GitHub webhook body")


def _jira_sync(hub, inp: JiraSyncIn, caller: str) -> dict:
    j = hub.p.integrations.jira
    if j is None:
        raise HubError("Jira is not configured (POA_JIRA_URL + POA_JIRA_API_TOKEN, or POA_JIRA_AGENT_URL)")
    return {**j.push(inp.run_id), **({"pulled": j.pull(inp.run_id)} if inp.pull else {})}


def _scm_event(hub, inp: ScmEventIn, caller: str) -> dict:
    from ..integrations.scm import parse
    try:
        events = parse(inp.event, {"x-github-event": inp.github_event} if inp.github_event else {})
    except ValueError as e:
        raise HubError(str(e))
    return {"results": [hub.p.integrations.bridge.handle(ev) for ev in events]}


class ProjectFindIn(In):
    text: str = Field(description="the request, or words from it")


def _flow_monitor(hub, inp: RunIn, caller: str) -> dict:
    t = hub.p.flow.timeline(inp.run_id)
    return {k: t[k] for k in ("request_id", "tdrf_id", "status", "pipeline_stage", "agent_status", "incidents", "locks")} | \
        {"messages": len(t["messages"]), "undelivered": [m for m in t["messages"] if m["direction"] == "out" and m["status"] != "acked"]}


def _resolver(hub, inp: RunIn, caller: str) -> dict:
    return hub.p.flow.resolver.status_answer(inp.run_id)


def _scope(hub, inp: RunIn, caller: str) -> dict:
    s = hub.p.settings(inp.run_id)
    return {"scope": s.get("scope"), "questions": [a for a in hub.p.flow.asks(inp.run_id) if a["kind"] in ("scope", "existing")]}


def _project_find(hub, inp: ProjectFindIn, caller: str) -> dict:
    from ..flow.config import match_projects
    return {"candidates": match_projects(inp.text)}


def register_all(hub) -> None:
    R = hub.register
    R(SubAgent("flow-monitor", "Flow monitor", "delivery", "deterministic",
               "Watches every hop of the team pipeline: stage order, timers, rework loops, deadlocks, undelivered "
               "messages; raises incidents and logs everything", RunIn, _flow_monitor, 16))
    R(SubAgent("resolver", "Resolver", "delivery", "deterministic",
               "Acts on each incident (retry, pause, ask the owner, escalate) and answers \"where is my request?\"",
               RunIn, _resolver, 16))
    R(SubAgent("scope-confirmer", "Scope confirmer", "analysis", "deterministic",
               "Turns a long list of items into a short choice for the requester; only chosen items become tasks",
               RunIn, _scope, 16))
    R(SubAgent("project-finder", "Project finder", "analysis", "deterministic",
               "Which project and repositories a request is about, from the project register (the memory agent when "
               "connected); asks the requester when unsure", ProjectFindIn, _project_find, 16))
    R(SubAgent("jira-sync", "Jira sync", "delivery", "deterministic",
               "Creates one Jira issue per task from its ticket spec, keeps status in step both ways, updates the issue "
               "after a requirement change and closes it when the task is superseded or cancelled", JiraSyncIn,
               _jira_sync, 2, "idempotent: label poa-<run>-<task> prevents duplicates; Done in Jira never verifies"))
    R(SubAgent("pr-result-bridge", "Pull-request result bridge", "delivery", "deterministic",
               "Turns pull-request, review and CI events into C6 agent results; a review asking for changes sends the "
               "task back with the reviewer's feedback", ScmEventIn, _scm_event, 4,
               "results go through POA's independent verification like any other"))
    R(SubAgent("format-router", "Format router", "intake", "deterministic",
               "Tells which parser sub-agent reads a file (content first, extension second)", FileIn, _route, 32))
    R(SubAgent("document-parser", "Document parser", "intake", "deterministic",
               "Parses a file in any supported format into anchored segments, verified by the parse verifier",
               FileIn, _parse, 8, "parse verifier (coverage, fidelity, anchors)"))
    R(SubAgent("parse-verifier", "Parse verifier", "intake", "deterministic",
               "Independently re-reads a file and checks a parse: nothing lost, nothing invented", FileIn, _verify, 8))
    R(SubAgent("redactor", "Redactor", "intake", "deterministic",
               "Finds credentials (always redacted) and personal data (reported, optionally redacted) in text",
               TextIn, _redact, 32))
    R(SubAgent("email-reader", "E-mail reader & triage", "intake", "deterministic",
               "Reads a raw e-mail (thread headers, new text without quoted history, attachments) and classifies it: "
               "new requirement, clarification, change request, comment, auto-reply, bulk, needs review",
               EmailIn, _email, 16))
    R(SubAgent("deduplicator", "Deduplicator", "analysis", "deterministic",
               "Finds requirements that repeat or contradict each other, within a run or against earlier runs",
               DedupeIn, _dedupe, 16))
    R(SubAgent("quote-checker", "Quote checker", "analysis", "deterministic",
               "Checks claimed quotes against a run's sources: verbatim, found elsewhere, trimmed or not in source",
               QuoteIn, _quotes, 16))
    R(SubAgent("requirement-coverage", "Requirement coverage", "analysis", "deterministic",
               "Lists source segments that state a need but are not covered by the run's requirements", RunIn, _coverage, 8))
    R(SubAgent("project-profile", "Project profiler", "analysis", "deterministic",
               "Tech stack, modules, entry points and size of a run's existing project (read-only)", RunIn, _profile, 4))
    R(SubAgent("code-search", "Code search", "analysis", "deterministic",
               "Searches a run's existing project and returns evidence (file:line@revision with an excerpt)",
               SearchIn, _search, 8, "evidence must exist in the scanned snapshot"))
    R(SubAgent("prioritizer", "Prioritiser", "delivery", "deterministic",
               "Orders tasks by business priority, critical path, risk, human latency, aging and retries, with reasons",
               PrioritizeIn, _prioritize, 16))
    R(SubAgent("requirement-extractor", "Requirement extractor", "analysis", "model",
               "Extracts requirements, criteria, ambiguities and risks from text, with verified verbatim quotes",
               ExtractIn, _extract, 2, "requirement validator (quotes, coverage, injection)"))
    R(SubAgent("dpdp-guard", "DPDP guard", "analysis", "deterministic",
               "Whose personal data (employee / student-parent / other), children, sensitive ids, lawful basis, rights "
               "requests (escalated to a person) and data residency, per the TDRF DPDP review", DpdpIn, _dpdp, 16,
               "Gate A: consent, children and rights requests become questions for a human"))
    R(SubAgent("requirement-quality", "Requirement quality", "analysis", "deterministic",
               "Scores each requirement for the next agent: vague words, missing numbers, compound statements, "
               "untestable criteria, with the questions that would fix them", QualityIn, _quality, 16))
    R(SubAgent("fence-check", "Fence check", "analysis", "deterministic",
               "Every table and column a spec, plan or diff names must exist in the project catalog; schema changes "
               "need an architect", FenceIn, _fence, 8))
    R(SubAgent("architecture-brief", "Architecture brief writer", "handoff", "deterministic",
               "Requirements for the Architecture Agent: [stated]/[inferred] facts, numbers, decision-catalogue hints, "
               "DPDP profile, existing system, decisions already made, open questions", RunIn, _handoff("architecture_brief"), 8))
    R(SubAgent("jira-ticket-writer", "Jira ticket writer", "handoff", "deterministic",
               "One ticket spec per task for the Jira / Build Agent: requirement, target repo and branch, acceptance "
               "criteria, traceability, result callback", JiraIn, _handoff("jira_tickets"), 8))
    R(SubAgent("context-pack-builder", "Context pack builder", "handoff", "deterministic",
               "context.md for the Coding / Build Agent: spec, files to edit, endpoints, tables, other code touching the "
               "same tables, tests to keep green, style to copy, fence", TaskIn, _handoff("context_pack"), 8,
               "fence check + evidence from the scanned snapshot"))
    R(SubAgent("readback-writer", "Readback writer", "handoff", "deterministic",
               "Every decision with who made it (stated / answered / assumed), open questions, checks needing attention",
               RunIn, _handoff("readback"), 8))
    R(SubAgent("handoff-packager", "Flight Control packager", "handoff", "deterministic",
               "One envelope for Flight Control: stage, gates, tasks in priority order, DPDP profile, artifacts",
               RunIn, _handoff("envelope"), 8))
    R(SubAgent("kg-lookup", "Knowledge-graph lookup", "analysis", "deterministic",
               "Asks the project knowledge graph's memory gateway (get_table, who_writes, callers_of, tests_for, "
               "similar_feature); falls back to POA's project scan and says so", KgIn, _kg, 8))
    R(SubAgent("image-transcriber", "Image transcriber", "intake", "model",
               "Transcribes a screenshot, whiteboard or diagram region by region (output is model-derived)",
               ImageIn, _image, 2, "injection guard; never verbatim proof"))
