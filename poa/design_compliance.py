"""Design compliance of an implementation task (UX §12, roadmap P8). Runs after POA's normal L1–L3 verification of a
task that carries an approved DesignHandoff and can only make the verdict stricter:

  L1 deterministic  no dependency added that the approved design did not approve (package.json diff)
                    colours in added CSS/markup come from the design's tokens (warning)
  L2 rendered       static HTML pages changed by the task render from the workspace without console errors, horizontal
                    overflow (1440/768/390) or accessibility basics failing (Playwright; NOT_TESTED without a browser
                    or when the UI needs a running server)
  L3 reasoning      the independent verifier judges TAC-DESIGN against the handoff (see verify.verifier_prompt)
"""
from __future__ import annotations

import json
import re
from pathlib import Path

from .contracts import CheckResult, TaskContract, Verification, VerificationStatus
from .design_resources import PACKAGES

_ADDED_DEP = re.compile(r'^\+\s*"(@?[\w./-]+)"\s*:\s*"[~^<>=*\d]', re.M)
_HEX = re.compile(r"#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b")


def _file_patches(patch: str) -> dict[str, str]:
    """Split a unified diff into {path: hunk text}."""
    out, cur = {}, None
    for line in patch.splitlines():
        if line.startswith("+++ "):
            cur = line[4:].removeprefix("b/").strip()
            out[cur] = ""
        elif cur is not None:
            out[cur] += line + "\n"
    return out


def added_dependencies(patch: str) -> list[str]:
    deps = []
    for path, hunk in _file_patches(patch).items():
        if path.endswith("package.json"):
            deps += [m for m in _ADDED_DEP.findall(hunk) if m not in ("version", "name")]
    return sorted(set(deps))


def _approved_packages(contract: TaskContract) -> set[str]:
    out = set()
    for d in contract.design_handoff.approved_dependencies:
        out.add(d.id)
        out.update(p.rstrip("/") for p in PACKAGES.get(d.id, []))
    return out


def _approved(dep: str, approved: set[str]) -> bool:
    return dep in approved or any(dep.startswith(a + "/") or dep.startswith(a) and a.startswith("@") for a in approved)


def check_dependencies(contract: TaskContract, patch: str) -> CheckResult:
    added = added_dependencies(patch)
    bad = [d for d in added if not _approved(d, _approved_packages(contract))]
    return CheckResult(level=1, name="design_dependencies", passed=not bad,
                       detail=f"dependencies added that the approved design did not approve: {bad}" if bad else
                       f"no unapproved dependency ({len(added)} added, all approved)" if added else "no dependency added")


def check_tokens(contract: TaskContract, patch: str) -> tuple[CheckResult, list[str]]:
    h = contract.design_handoff
    allowed = {c.lower() for c in _HEX.findall(" ".join([*h.tokens_used, *h.new_tokens, h.preview_excerpt]))}
    stray = set()
    for path, hunk in _file_patches(patch).items():
        if path.lower().endswith((".css", ".scss", ".less", ".html", ".tsx", ".jsx", ".vue", ".svelte")):
            added = "\n".join(l[1:] for l in hunk.splitlines() if l.startswith("+") and not l.startswith("+++"))
            stray |= {c.lower() for c in _HEX.findall(re.sub(r"--[\w-]+\s*:[^;]+;", "", added))} - allowed
    detail = f"colours not in the approved design's tokens: {sorted(stray)[:8]}" if stray else "colours come from the design's tokens"
    return CheckResult(level=1, name="design_tokens", passed=True, detail=detail), ([detail] if stray else [])


def check_rendered(ws: Path, changed: list[str]) -> tuple[list[CheckResult], list[str]]:
    from .render import render_file
    pages = [p for p in changed if p.lower().endswith((".html", ".htm")) and (ws / p).is_file()]
    if not pages:
        return [], ["rendered design compliance NOT_TESTED: no static page changed (an app that needs a running server "
                    "is checked by the verifier's inspection only)"]
    checks, warns = [], []
    for page in pages[:5]:
        r = render_file(ws, page)
        for c in r.checks:
            if c.status == "NOT_TESTED":
                warns.append(f"{page}: {c.name} NOT_TESTED ({c.detail})")
                continue
            checks.append(CheckResult(level=2, name=f"ui_{c.name}:{page}", passed=c.status != "FAIL" or not c.blocking,
                                      detail=f"{c.status}: {c.detail}"))
    return checks, warns


def apply_design_compliance(v: Verification, contract: TaskContract, ws: Path, diff, enforce: bool = True) -> Verification:
    patch = getattr(diff, "patch", "") or ""
    changed = sorted(getattr(diff, "paths", None) or
                     [f if isinstance(f, str) else f[1] for f in (getattr(diff, "files", None) or [])])
    checks = [check_dependencies(contract, patch)]
    tok, warns = check_tokens(contract, patch)
    checks.append(tok)
    rendered, rwarns = check_rendered(ws, changed)
    checks += rendered
    warns += rwarns
    failed = [c for c in checks if not c.passed]
    status = v.status
    if failed and enforce and status in (VerificationStatus.VERIFIED, VerificationStatus.VERIFIED_WITH_WARNINGS,
                                         VerificationStatus.PARTIALLY_VERIFIED):
        status = VerificationStatus.FAILED_VERIFICATION
    elif warns and status == VerificationStatus.VERIFIED:
        status = VerificationStatus.VERIFIED_WITH_WARNINGS
    return v.model_copy(update={"status": status, "checks": [*v.checks, *checks], "warnings": [*v.warnings, *warns]})
