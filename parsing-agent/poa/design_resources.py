"""Design resource catalog (config/design_resources.toml) and the library-adoption rule.

Deterministic: the designer model sees only resources that fit the project's stack, each labelled IN PROJECT /
COMPATIBLE / REFERENCE ONLY, and every dependency it proposes is checked here before a human sees the design:
  - already in the project            -> fine (REUSE)
  - compatible + justified in the spec -> allowed, flagged as a NEW DEPENDENCY for the approver
  - incompatible stack, inspiration site used as a dependency, or no justification -> ERROR
  - decorative / marketing-only resource in an enterprise app -> WARNING
"""
from __future__ import annotations

import tomllib
from pathlib import Path

from .contracts import Severity, Strict, ValidationIssue

CATALOG = Path(__file__).resolve().parent.parent / "config" / "design_resources.toml"

# npm package prefixes that prove a resource is already used by a project
PACKAGES: dict[str, list[str]] = {
    "radix-ui": ["@radix-ui/"], "mantine": ["@mantine/"], "mui": ["@mui/material", "@mui/joy"], "ant-design": ["antd"],
    "tailwind": ["tailwindcss"], "motion": ["motion", "framer-motion"], "gsap": ["gsap"],
    "lottie": ["lottie-web", "lottie-react", "@lottiefiles/"], "threejs": ["three", "@react-three/"],
    "lucide": ["lucide-react", "lucide", "lucide-vue-next"], "tabler-icons": ["@tabler/icons"],
    "phosphor": ["@phosphor-icons/", "phosphor-react"], "iconify": ["@iconify/"], "chartjs": ["chart.js", "react-chartjs-2"],
    "recharts": ["recharts"], "echarts": ["echarts", "echarts-for-react"], "nivo": ["@nivo/"],
    "playwright": ["@playwright/test", "playwright"], "storybook": ["storybook", "@storybook/"],
}
STACK_OF_TECH = {"react": "react", "next.js": "react", "vue": "vue", "angular": "angular", "svelte": "svelte",
                 "tailwind css": "tailwind"}


class Resource(Strict):
    id: str
    name: str
    url: str
    category: str               # inspiration | components | styling | animation | icons | assets | charts | testing
    adopt: str                  # reference | dependency | copy-in | asset | tool
    stacks: list[str]
    fit: list[str]
    license: str
    use_for: str
    caution: str = ""


def load_catalog(path: Path = CATALOG) -> list[Resource]:
    data = tomllib.loads(path.read_text(encoding="utf-8"))
    out = [Resource.model_validate(r) for r in data.get("resource", [])]
    ids = [r.id for r in out]
    dupes = {i for i in ids if ids.count(i) > 1}
    if dupes:
        raise ValueError(f"duplicate design resource ids: {sorted(dupes)}")
    return out


def project_stacks(tech_names: list[str], dependencies: list[str]) -> set[str]:
    """Stacks the project uses, from the scanner's tech stack names and its package.json dependencies."""
    stacks = {"any"}
    for t in tech_names:
        s = STACK_OF_TECH.get(t.lower())
        if s:
            stacks.add(s)
    deps = {d.lower() for d in dependencies}
    for dep, s in (("react", "react"), ("vue", "vue"), ("@angular/core", "angular"), ("svelte", "svelte"),
                   ("tailwindcss", "tailwind")):
        if dep in deps:
            stacks.add(s)
    return stacks


def in_project(resource_id: str, dependencies: list[str]) -> bool:
    deps = [d.lower() for d in dependencies]
    return any(d == p or (p.endswith("/") and d.startswith(p)) for p in PACKAGES.get(resource_id, []) for d in deps)


def classify(catalog: list[Resource], stacks: set[str], dependencies: list[str],
             context: str = "enterprise") -> list[dict]:
    """Every catalog entry with its status for this project: IN_PROJECT | COMPATIBLE | REFERENCE | INCOMPATIBLE."""
    rows = []
    for r in catalog:
        if r.adopt == "reference":
            status = "REFERENCE"
        elif in_project(r.id, dependencies):
            status = "IN_PROJECT"
        elif "any" in r.stacks or set(r.stacks) <= stacks:          # works in plain JS, or every stack it needs is used
            status = "COMPATIBLE"
        else:
            status = "INCOMPATIBLE"
        rows.append({"id": r.id, "name": r.name, "url": r.url, "category": r.category, "adopt": r.adopt,
                     "status": status, "fits_context": context in r.fit, "license": r.license,
                     "use_for": r.use_for, "caution": r.caution})
    return rows


def catalog_prompt(rows: list[dict], context: str = "enterprise") -> str:
    """Compact catalog for the designer prompt: only usable entries, existing ones first."""
    order = {"IN_PROJECT": 0, "COMPATIBLE": 1, "REFERENCE": 2}
    usable = sorted((r for r in rows if r["status"] != "INCOMPATIBLE"), key=lambda r: (order[r["status"]], r["category"]))
    lines = [f"Project context: {context}. Prefer IN_PROJECT. A COMPATIBLE dependency needs a justification in the "
             "spec. REFERENCE entries are inspiration only: never copy their designs or assets."]
    for r in usable:
        note = "" if r["fits_context"] else f" [usually not for {context} apps]"
        lines.append(f"- {r['status']} {r['category']}: {r['name']} ({r['id']}, {r['adopt']}, {r['license']}): "
                     f"{r['use_for']}{note}{' Caution: ' + r['caution'] if r['caution'] else ''}")
    return "\n".join(lines)


def check_dependencies(proposed: list[dict], rows: list[dict], context: str = "enterprise") -> list[ValidationIssue]:
    """proposed: [{"id": catalog id or package name, "justification": str}] from the design spec."""
    by_id = {r["id"]: r for r in rows}
    issues: list[ValidationIssue] = []
    for p in proposed:
        rid, why = p.get("id", ""), (p.get("justification") or "").strip()
        r = by_id.get(rid)
        if r is None:
            issues.append(ValidationIssue(severity=Severity.WARNING, code="DEPENDENCY_NOT_IN_CATALOG", subject=rid,
                                          message=f"{rid} is not in the design resource catalog; a human must review "
                                                  "its license, size and maintenance before approving"))
            if not why:
                issues.append(ValidationIssue(severity=Severity.ERROR, code="DEPENDENCY_UNJUSTIFIED", subject=rid,
                                              message=f"new dependency {rid} has no justification"))
            continue
        if r["status"] == "REFERENCE":
            issues.append(ValidationIssue(severity=Severity.ERROR, code="REFERENCE_USED_AS_DEPENDENCY", subject=rid,
                                          message=f"{r['name']} is an inspiration source; it cannot be adopted as code or assets"))
        elif r["status"] == "INCOMPATIBLE":
            issues.append(ValidationIssue(severity=Severity.ERROR, code="DEPENDENCY_INCOMPATIBLE_STACK", subject=rid,
                                          message=f"{r['name']} does not fit the project's stack"))
        elif r["status"] == "COMPATIBLE" and r["adopt"] in ("dependency", "copy-in"):
            if not why:
                issues.append(ValidationIssue(severity=Severity.ERROR, code="DEPENDENCY_UNJUSTIFIED", subject=rid,
                                              message=f"new dependency {r['name']} needs a justification in the spec"))
            else:
                issues.append(ValidationIssue(severity=Severity.INFO, code="NEW_DEPENDENCY", subject=rid,
                                              message=f"adds {r['name']} ({r['license']}): {why}",
                                              action_taken="shown to the approver"))
        if r["status"] != "REFERENCE" and not r["fits_context"]:
            issues.append(ValidationIssue(severity=Severity.WARNING, code="RESOURCE_CONTEXT_MISMATCH", subject=rid,
                                          message=f"{r['name']} is usually for marketing/showcase work, not {context} apps; "
                                                  "use it only if a requirement asks for that effect"))
    return issues
