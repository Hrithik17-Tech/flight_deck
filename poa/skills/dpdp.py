"""DPDP guard sub-agent (Digital Personal Data Protection Act 2023), following the TDRF dpdp-guardrails review.

Deterministic triage of every run's sources and requirements:
* whose personal data is involved: employees (lawful basis s.7(i) employment, no consent record needed), students /
  parents / learners (consent; parental consent for minors, unless a s.7 use applies), other individuals;
* children (under 18) and sensitive identifiers (Aadhaar - checksum-verified, PAN, bank, health, biometrics);
* Data Principal rights requests (access, correction, erasure, grievance): never automated, always escalated to a
  person (ESCALATE);
* residency: personal data must stay in India; a model outside India is flagged.
"Block only when no lawful basis applies": POA raises Gate A questions, it does not silently drop requirements.
This is a reading of the law, not legal advice; confirm with Legal.
"""
from __future__ import annotations

import os
import re

SUBJECTS = {
    "employee": re.compile(r"\b(employees?|staff|workers?|managers?|payroll|salar(?:y|ies)|appraisal|attendance|hr\b)",
                           re.I),
    "student_or_parent": re.compile(r"\b(students?|learners?|pupils?|parents?|guardians?|trainees?|candidates?|"
                                    r"apprentices?|alumni|enrol(?:l)?(?:ment|ed)?)\b", re.I),
    "other_individual": re.compile(r"\b(customers?|citizens?|applicants?|beneficiar(?:y|ies)|patients?|members?|"
                                   r"donors?|volunteers?|users? (?:profile|data|details))\b", re.I),
}
PERSONAL = re.compile(r"\b(name|e-?mail|phone|mobile|address|date of birth|dob|age|gender|photo|aadhaa?r|pan\b|"
                      r"bank|account number|ifsc|salary|health|medical|disab|caste|religion|biometric|fingerprint|"
                      r"location|attendance|marks|grades|results?|personal data|pii)\b", re.I)
MINORS = re.compile(r"\b(minors?|children|child|under[- ]?18|below 18|kids?|school students?|class (?:[1-9]|1[0-2])\b|"
                    r"grade (?:[1-9]|1[0-2])\b|parental consent|juvenile)", re.I)
SENSITIVE = re.compile(r"\b(aadhaa?r|pan\b|bank account|ifsc|health|medical|disabilit|caste|religio|biometric|"
                       r"fingerprint|iris|sexual|political)", re.I)
CONSENT = re.compile(r"\b(consent|opt[- ]?in|permission of (?:the )?(?:parent|guardian)|parental approval)\b", re.I)
RIGHTS = [("erasure", re.compile(r"\b(delete|erase|remove|forget)\b.{0,40}\b(my|their|his|her|our)\b.{0,20}\b(data|"
                                 r"details|information|account|record)", re.I)),
          ("access", re.compile(r"\b(copy of|access to|see|download)\b.{0,30}\b(my|their)\b.{0,20}\b(data|information|"
                                r"records?)\b", re.I)),
          ("correction", re.compile(r"\b(correct|update|fix)\b.{0,20}\b(my|their)\b.{0,30}\b(data|details|name|"
                                    r"record)", re.I)),
          ("grievance", re.compile(r"\b(grievance|complain(?:t)?\b.{0,40}\b(data|privacy))", re.I))]
INDIA_REGIONS = ("ap-south-1", "ap-south-2", "india", "centralindia", "southindia", "asia-south1", "asia-south2")


def verhoeff_ok(num: str) -> bool:
    """Aadhaar numbers end with a Verhoeff check digit: a random 12-digit number fails 9 times out of 10."""
    d = [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 0, 6, 7, 8, 9, 5], [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
         [3, 4, 0, 1, 2, 8, 9, 5, 6, 7], [4, 0, 1, 2, 3, 9, 5, 6, 7, 8], [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
         [6, 5, 9, 8, 7, 1, 0, 4, 3, 2], [7, 6, 5, 9, 8, 2, 1, 0, 4, 3], [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
         [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]]
    p = [[0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 5, 7, 6, 2, 8, 3, 0, 9, 4], [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
         [8, 9, 1, 6, 0, 4, 3, 5, 2, 7], [9, 4, 5, 3, 1, 2, 6, 8, 7, 0], [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
         [2, 7, 9, 3, 8, 0, 6, 4, 1, 5], [7, 0, 4, 6, 9, 1, 3, 2, 5, 8]]
    digits = [int(c) for c in num if c.isdigit()]
    if len(digits) != 12 or digits[0] < 2:
        return False
    c = 0
    for i, n in enumerate(reversed(digits)):
        c = d[c][p[i % 8][n]]
    return c == 0


def model_region() -> str:
    return (os.environ.get("POA_MODEL_REGION") or os.environ.get("AWS_REGION") or "").lower()


def assess_texts(texts: list[tuple[str, str]]) -> dict:
    """`texts`: (reference, text) pairs. Returns the DPDP profile of the material."""
    subjects: dict[str, list[str]] = {}
    personal, minors, sensitive, consent, rights = [], [], [], [], []
    for ref, t in texts:
        has_personal = bool(PERSONAL.search(t))
        for name, pat in SUBJECTS.items():
            if pat.search(t) and (has_personal or name != "other_individual"):
                subjects.setdefault(name, []).append(ref)
        if has_personal:
            personal.append(ref)
        if MINORS.search(t):
            minors.append(ref)
        if SENSITIVE.search(t):
            sensitive.append(ref)
        if CONSENT.search(t):
            consent.append(ref)
        for kind, pat in RIGHTS:
            if pat.search(t):
                rights.append({"kind": kind, "ref": ref, "text": t[:200]})
                break
    region = model_region()
    return {"subjects": {k: sorted(set(v))[:20] for k, v in subjects.items()}, "personal_data": bool(personal),
            "personal_refs": sorted(set(personal))[:20], "minors": sorted(set(minors))[:20],
            "sensitive": sorted(set(sensitive))[:20], "consent_mentioned": sorted(set(consent))[:20],
            "rights_requests": rights[:10],
            "model_region": region or "unknown",
            "model_in_india": any(r in region for r in INDIA_REGIONS) if region else None}


def lawful_basis(profile: dict) -> list[dict]:
    out = []
    if "employee" in profile["subjects"]:
        out.append({"subject": "employee", "basis": "s.7(i) employment", "consent_needed": False,
                    "note": "No consent record is needed for employee data used for employment purposes."})
    if "student_or_parent" in profile["subjects"]:
        out.append({"subject": "student_or_parent", "basis": "consent", "consent_needed": True,
                    "note": "Consent is needed (verifiable parental consent for minors) unless a s.7 use applies."})
    if "other_individual" in profile["subjects"]:
        out.append({"subject": "other_individual", "basis": "to confirm", "consent_needed": None,
                    "note": "Lawful basis not determined: consent or a s.7 legitimate use must be named."})
    return out


def findings(profile: dict) -> list[dict]:
    """Issues for the requirement set. `gate`: True makes it a Gate A question (a human must answer)."""
    f = []
    for r in profile["rights_requests"]:
        f.append({"code": "DPDP_RIGHTS_REQUEST", "severity": "ERROR", "subject": r["ref"], "gate": True,
                  "message": f"{r['ref']} looks like a Data Principal {r['kind']} request (\"{r['text'][:120]}\"). "
                             "ESCALATE: rights requests are handled by a person, never by the pipeline."})
    if profile["minors"]:
        consent = bool(profile["consent_mentioned"])
        f.append({"code": "DPDP_CHILDREN", "severity": "WARNING" if consent else "ERROR", "subject": profile["minors"][0],
                  "gate": not consent,
                  "message": "Children's data (under 18) is involved"
                             + ("; parental consent is mentioned - confirm it is verifiable." if consent else
                                ". How is verifiable parental consent obtained? (DPDP s.9; no tracking or targeted "
                                "advertising of children)")})
    for lb in lawful_basis(profile):
        if lb["consent_needed"] and not profile["consent_mentioned"] and not profile["minors"]:
            f.append({"code": "DPDP_CONSENT", "severity": "WARNING", "subject": lb["subject"], "gate": True,
                      "message": "Student/parent personal data is processed: which consent covers this use? "
                                 "(consent, or name the s.7 legitimate use that applies)"})
        if lb["consent_needed"] is None and profile["personal_data"]:
            f.append({"code": "DPDP_LAWFUL_BASIS", "severity": "INFO", "subject": lb["subject"], "gate": False,
                      "message": lb["note"]})
    if profile["sensitive"]:
        f.append({"code": "DPDP_SENSITIVE_IDS", "severity": "WARNING", "subject": profile["sensitive"][0], "gate": False,
                  "message": "Sensitive identifiers or categories are involved (e.g. Aadhaar, PAN, bank, health): "
                             "mask them in logs and UI, store only what is needed, never full Aadhaar in clear text."})
    if profile["personal_data"] and profile["model_in_india"] is False:
        f.append({"code": "DPDP_RESIDENCY", "severity": "WARNING", "subject": "model", "gate": False,
                  "message": f"Personal data may reach a model in region '{profile['model_region']}', outside India. "
                             "Set POA_DPDP_MODE=redact (PII redacted at intake) or use an India-region model."})
    return f


def assess_run(docs, analysis=None) -> dict:
    texts = [(s.id, s.text) for d in docs for s in d.segments]
    if analysis is not None:
        texts += [(r.key, f"{r.title}. {r.description} {' '.join(r.business_rules)} {' '.join(r.user_roles)}")
                  for r in analysis.requirements]
    profile = assess_texts(texts)
    return {**profile, "lawful_basis": lawful_basis(profile), "findings": findings(profile),
            "disclaimer": "A reading of the DPDP Act 2023, not legal advice: confirm with Legal."}
