"""The team agents and the project register.

Team agents (config/team_agents.toml, or POA_TEAM_AGENTS as JSON with the same shape):

  [agents.memory]
  name = "Memory agent"
  owner = "Nikhil Jaiswal"
  url = "https://memory.example/messages"      # empty: not connected yet
  token_env = "MEMORY_AGENT_TOKEN"             # the NAME of the variable holding its token, never the token
  timeout_s = 30                               # per HTTP call
  stage_minutes = 30                           # how long its stage may take before the monitor raises it

Project register (config/project_register.toml, or POA_PROJECTS as JSON):

  [projects.leave-portal]
  repos = ["leave-portal-api", "leave-portal-web"]
  keywords = ["leave", "half day", "holiday"]
  product_owner = "anita"                      # assignee when the requester is unknown
  manager = "rahul"                            # approves architecture
  jira_key = "LP"
"""
from __future__ import annotations

import json
import os
import re
import tomllib
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
AGENT_IDS = ["memory", "tdrf", "architecture", "jira", "git", "coding", "testing", "handoff"]
DEFAULTS = {
    "memory": ("Memory agent", "Nikhil Jaiswal", 30), "tdrf": ("TDRF agent", "Yash Kadam", 60),
    "architecture": ("Architecture agent", "Raj Shrivastav", 2880), "jira": ("Jira agent", "Dhruv Patel", 60),
    "git": ("Git agent", "Swen", 30), "coding": ("Coding agent", "", 1440), "testing": ("Testing agent", "", 720),
    "handoff": ("Handoff agent", "", 120),
}


@dataclass
class TeamAgent:
    id: str
    name: str
    owner: str = ""
    url: str = ""
    token_env: str = ""
    timeout_s: float = 30.0
    stage_minutes: float = 60.0
    protocol: str = "poa-msg"                 # "poa-msg" (poa.msg/v1), "memory-mcp", "architecture-api" or "jira-api"
    driver: str = "poa"                       # architecture-api: who starts runs: "poa", or "tdrf" (POA only follows)
    site: str = ""                            # jira-api: the Jira site, for ticket links (https://<x>.atlassian.net)

    @property
    def connected(self) -> bool:
        return bool(self.url)

    @property
    def token(self) -> str:
        return os.environ.get(self.token_env, "") if self.token_env else ""


@dataclass
class Project:
    id: str
    repos: list[str] = field(default_factory=list)
    keywords: list[str] = field(default_factory=list)
    product_owner: str = ""
    manager: str = ""
    jira_key: str = ""
    memory_project: str = ""                 # the project name in the memory agent's graph, when it differs
    jira_confirmer: str = ""                 # who answers the Jira agent's "create it?" (else product_owner)


def _load(env: str, file: str, section: str) -> dict:
    raw = os.environ.get(env, "").strip()
    if raw:
        try:
            data = json.loads(raw)
            return data.get(section, data) if isinstance(data, dict) else {}
        except ValueError:
            return {}
    p = ROOT / "config" / file
    if p.is_file():
        try:
            return tomllib.loads(p.read_text(encoding="utf-8")).get(section, {})
        except (OSError, tomllib.TOMLDecodeError):
            return {}
    return {}


def team_agents() -> dict[str, TeamAgent]:
    cfg = _load("POA_TEAM_AGENTS", "team_agents.toml", "agents")
    out = {}
    for aid in AGENT_IDS:
        name, owner, minutes = DEFAULTS[aid]
        c = cfg.get(aid, {}) if isinstance(cfg.get(aid, {}), dict) else {}
        out[aid] = TeamAgent(aid, c.get("name", name), c.get("owner", owner), c.get("url", ""), c.get("token_env", ""),
                             float(c.get("timeout_s", 30)), float(c.get("stage_minutes", minutes)),
                             str(c.get("protocol", "poa-msg")), str(c.get("driver", "poa")), str(c.get("site", "")))
    return out


def projects() -> dict[str, Project]:
    cfg = _load("POA_PROJECTS", "project_register.toml", "projects")
    return {pid: Project(pid, list(c.get("repos", [])), [k.lower() for k in c.get("keywords", [])],
                         c.get("product_owner", ""), c.get("manager", ""), c.get("jira_key", ""), c.get("memory_project", ""),
                         c.get("jira_confirmer", ""))
            for pid, c in cfg.items() if isinstance(c, dict)}


def match_projects(text: str, reg: dict[str, Project] | None = None) -> list[dict]:
    """Local fallback for the project finder: score each registered project by its name and keywords."""
    reg = projects() if reg is None else reg
    t = " " + re.sub(r"[^a-z0-9]+", " ", text.lower()) + " "
    out = []
    for p in reg.values():
        name = re.sub(r"[^a-z0-9]+", " ", p.id.lower()).strip()
        if f" {name} " in t:
            out.append({"project": p.id, "match": 1.0, "why": "named in the request"})
            continue
        hits = [k for k in p.keywords if f" {re.sub(r'[^a-z0-9]+', ' ', k).strip()} " in t]
        if hits:
            out.append({"project": p.id, "match": round(min(.95, .45 + .15 * len(hits)), 2), "why": "keywords: " + ", ".join(hits)})
    return sorted(out, key=lambda r: -r["match"])
