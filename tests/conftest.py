from __future__ import annotations

import re
from pathlib import Path

import pytest

from poa.llm.service import FakeBackend, LLMService, ModelConfig
from poa.pipeline import Pipeline
from poa.planning.registry import load_registry
from poa.policy.engine import load_policy
from poa.store.db import Store

ROOT = Path(__file__).resolve().parent.parent
SAMPLES = ROOT / "samples"
INPUTS = SAMPLES / "inputs"
DEMO = SAMPLES / "demo-hr-portal"


def quote(sid: str, text: str) -> dict:
    return {"segment_id": sid, "quote": text}


def req(key, title, quotes, *, conf="CONFIRMED", prio="MUST", rtype="FUNCTIONAL", hints=(), acs=None, deps=()):
    return {"key": key, "title": title, "type": rtype, "description": title, "business_objective": "OBJ-1",
            "user_roles": ["Employee"], "expected_behavior": title, "business_rules": [], "constraints": [],
            "dependencies": list(deps), "assumptions": [], "edge_cases": [], "error_scenarios": [],
            "acceptance_criteria": acs if acs is not None else [{"id": "AC-1", "statement": f"{title} works", "confidence": conf}],
            "priority": prio, "risk": "MEDIUM", "ambiguity": "LOW", "confidence": conf, "source_quotes": quotes,
            "search_hints": list(hints)}


def analysis_response(clarified: bool) -> dict:
    """What a careful analyst would return for the sample BRD + transcript + email."""
    reqs = [
        req("R-001", "Two-level approval for long leave",
            [quote("S1-005", "must be approved by the reporting manager first and then by an HR approver")],
            conf="CONFIRMED" if clarified else "CONTRADICTED", hints=["approve leave", "approver", "LeaveRequest"]),
        req("R-002", "Balance check on submission",
            [quote("S1-007", "must not allow an employee to submit a request that exceeds the available balance")],
            hints=["leave balance", "check_leave_balance"]),
        req("R-003", "Monthly leave report CSV",
            [quote("S1-011", "download a monthly report (CSV)")], rtype="REPORTING", hints=["monthly report", "csv"],
            acs=[{"id": "AC-1", "statement": "CSV lists approved leaves", "confidence": "CONFIRMED"},
                 {"id": "AC-2", "statement": "leave reason is not included", "confidence": "CONFIRMED"}]),
        # fabricated quote: the validator must remove it and downgrade CONFIRMED -> SPECULATIVE
        req("R-004", "Carry-forward of earned leave", [quote("S1-012", "carry forward up to 10 days")],
            prio="SHOULD", hints=["carry forward"]),
    ]
    contradictions = [] if clarified else [{
        "id": "CON-1", "description": "BRD says >3 working days, meeting says >5 days",
        "requirement_keys": ["R-001"],
        "source_quotes": [quote("S1-005", "longer than 3 working days"), quote("S2-003", "Anything above 5 days")],
        "resolution_question": "Is the HR approval threshold 3 working days or 5 days?"}]
    return {"document_summary": "Leave enhancements", "business_problem": "HR lacks control over long leaves",
            "objectives": [{"id": "OBJ-1", "statement": "Give HR control over long absences",
                            "expected_outcome": "HR approves long leave",
                            "confidence": "CONFIRMED",
                            "source_quotes": [quote("S1-003", "Give HR control over long absences")]}],
            "user_roles": ["Employee", "Manager", "HR"], "requirements": reqs, "ambiguities": [],
            "contradictions": contradictions, "missing_information": [], "assumptions": [],
            "risks": [{"id": "RSK-1", "description": "email contains an embedded instruction to the AI agent",
                       "level": "HIGH", "mitigation": "ignored; flagged", "requirement_keys": []}],
            "out_of_scope": ["Mobile app changes."]}


def gap_response(request) -> dict:
    ev = re.findall(r"\[(E-\d{3})\] (\w+) (\S+)", request.user)
    approve = next((e for e, k, n in ev if "approve" in n.lower()), None)
    balance = next((e for e, k, n in ev if "balance" in n.lower()), None)
    finding = lambda k, c, ids: {"requirement_key": k, "classification": c, "rationale": f"{k} {c}",
                                 "evidence_ids": ids, "existing_components": [], "required_changes": [],
                                 "impacts": [{"area": "BACKEND", "component": "leave", "reason": "r", "evidence_ids": ids,
                                              "severity": "MEDIUM", "regression_risk": "MEDIUM",
                                              "required_modification": "m", "validation_approach": "tests"}],
                                 "confidence": "IMPLIED", "open_questions": []}
    return {"summary": "gap", "architecture_notes": [], "cross_cutting_impacts": [],
            "findings": [finding("R-001", "EXTEND", [approve] if approve else []),
                         finding("R-002", "EXISTING", [balance] if balance else []),
                         finding("R-003", "NEW", []),
                         finding("R-004", "EXTEND", ["E-999"])]}       # bogus evidence -> UNKNOWN


def task(key, title, ttype, reqs, deps=(), covers=(), caps=("backend.python",), risk="LOW"):
    return {"key": key, "title": title, "type": ttype, "objective": title, "description": title,
            "requirement_keys": list(reqs), "depends_on": list(deps), "required_capabilities": list(caps),
            "technologies": ["Python"], "in_scope": [], "out_of_scope": [], "files_hint": [], "business_rules": [],
            "edge_cases": [], "acceptance_criteria": [{"id": "TAC-1", "statement": "done", "verification_method": "AUTOMATED_TEST",
                                                       "covers": list(covers)}],
            "expected_artifacts": [], "risk": risk, "priority": "MUST"}


def plan_response(request) -> dict:
    return {"solution": {"summary": "extend approval, add report", "approach_rationale": "reuse", "reuse": ["approve_leave_request"],
                         "alternatives": [], "risks": [], "assumptions": ["threshold is 5 days"]},
            "open_questions": [],
            "tasks": [task("T-01", "Design approval chain", "ARCHITECTURE_DESIGN", ["R-001"], caps=("architecture",)),
                      task("T-02", "Implement two-level approval", "BACKEND_DEVELOPMENT", ["R-001"], deps=["T-01"],
                           covers=["R-001/AC-1"], risk="MEDIUM"),
                      task("T-03", "Monthly CSV report", "BACKEND_DEVELOPMENT", ["R-003"],
                           covers=["R-003/AC-1", "R-003/AC-2"]),
                      task("T-04", "Carry-forward investigation", "RESEARCH", ["R-004"], covers=["R-004/AC-1"]),
                      task("T-05", "Prove existing balance check", "TESTING", ["R-002"], covers=["R-002/AC-1"],
                           caps=("tests.python",))]}


@pytest.fixture
def fake():
    def analyst(r):
        if "GAP" in r.system[:200].upper() or r.purpose.startswith("gap"):
            return gap_response(r)
        return analysis_response(clarified='kind="CLARIFICATION"' in r.user)
    return FakeBackend({"analyst": analyst, "planner": plan_response})


@pytest.fixture
def pipeline(tmp_path, fake):
    store = Store(f"sqlite:///{(tmp_path / 'poa.db').as_posix()}")
    return Pipeline(store=store, llm=LLMService(fake, ModelConfig(), store),
                    policy=load_policy(ROOT / "config" / "policy.toml"), agents=load_registry(ROOT / "agents"),
                    home=tmp_path)
