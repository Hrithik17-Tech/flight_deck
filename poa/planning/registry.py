"""Agent registry and deterministic capability routing (MP §7).

Manifests are TOML files in the agents directory; adding an agent never changes orchestration code.
Capability matching: an agent tag satisfies a required tag when equal, when the agent tag is a
prefix of it ("backend" covers "backend.dotnet"), or when the agent declares "*" (stand-in agents)."""
from __future__ import annotations

import tomllib
from pathlib import Path

from ..contracts import AgentManifest, Assignment, PlannedTask


class RegistryError(Exception):
    pass


def load_registry(directory: Path) -> list[AgentManifest]:
    agents: list[AgentManifest] = []
    seen: set[str] = set()
    for path in sorted(directory.glob("*.toml")):
        try:
            data = tomllib.loads(path.read_text(encoding="utf-8"))
            m = AgentManifest.model_validate(data)
        except Exception as e:  # a broken manifest must be visible, not silently skipped
            raise RegistryError(f"{path.name}: invalid agent manifest: {e}") from e
        if m.id in seen:
            raise RegistryError(f"{path.name}: duplicate agent id {m.id}")
        seen.add(m.id)
        agents.append(m)
    return agents


def _covers(agent_tag: str, required: str) -> bool:
    a, r = agent_tag.lower(), required.lower()
    return a == "*" or a == r or r.startswith(a + ".")


def missing_capabilities(agent: AgentManifest, required: list[str]) -> list[str]:
    return [r for r in required if not any(_covers(a, r) for a in agent.capabilities)]


def score(agent: AgentManifest, task: PlannedTask, measured_reliability: float | None = None) -> float:
    rel = measured_reliability if measured_reliability is not None else agent.reliability
    tech = {t.lower() for t in task.technologies}
    overlap = len(tech & {t.lower() for t in agent.technologies}) / len(tech) if tech else 0.0
    s = 0.55 * rel + 0.2 * (1 - (agent.cost_tier - 1) / 2) + 0.1 * (1 - (agent.latency_tier - 1) / 2) + 0.15 * overlap
    if agent.test_only:
        s -= 0.5                       # a real agent always wins over a stand-in
    return round(s, 4)


def route(task: PlannedTask, agents: list[AgentManifest],
          reliability: dict[str, float] | None = None) -> Assignment:
    reliability = reliability or {}
    eligible, partial = [], []
    for a in agents:
        if not a.available:
            continue
        if task.type not in a.supported_task_types and "*" not in a.capabilities:
            continue
        miss = missing_capabilities(a, task.required_capabilities)
        (partial if miss else eligible).append((a, miss))
    if eligible:
        ranked = sorted(eligible, key=lambda x: (-score(x[0], task, reliability.get(x[0].id)), x[0].id))
        best = ranked[0][0]
        return Assignment(task_key=task.key, agent_id=best.id, score=score(best, task, reliability.get(best.id)),
                          reason=("test stand-in: no real agent provides this capability yet" if best.test_only
                                  else "best capability match"),
                          candidates=[a.id for a, _ in ranked], missing_capabilities=[])
    # No agent can do it: report the gap precisely (MP §7 "identify the missing capability").
    closest = min(partial, key=lambda x: len(x[1]))[1] if partial else task.required_capabilities
    return Assignment(task_key=task.key, agent_id=None, score=0.0,
                      reason="no available agent supports this task type and capabilities",
                      candidates=[a.id for a, _ in partial], missing_capabilities=closest)
