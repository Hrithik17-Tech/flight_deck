"""Settings, read from the environment. Secrets stay on the worker host: never logged, never put in a sandbox."""
from __future__ import annotations

import json
import os
from dataclasses import dataclass, field

# USD per million tokens (cached_input: prompt tokens OpenAI served from its prompt cache). Override or extend with CODING_PRICING='{"model": {"input": x, "output": y}}'.
PRICING: dict[str, dict[str, float]] = {
    "gpt-4.1": {"input": 2.00, "output": 8.00, "cached_input": 0.5},
    "gpt-4.1-mini": {"input": 0.40, "output": 1.60, "cached_input": 0.1},
    "gpt-4o": {"input": 2.50, "output": 10.00, "cached_input": 1.25},
    "gpt-4o-mini": {"input": 0.15, "output": 0.60, "cached_input": 0.075},
    "gpt-5": {"input": 1.25, "output": 10.00, "cached_input": 0.125},
    "gpt-5-mini": {"input": 0.25, "output": 2.00, "cached_input": 0.025},
    "o3": {"input": 2.00, "output": 8.00, "cached_input": 0.5},
    "o4-mini": {"input": 1.10, "output": 4.40, "cached_input": 0.275},
}
# A model we have no price for is charged at this rate, so the budget can only be overestimated.
UNKNOWN_PRICE = {"input": 10.00, "output": 40.00}


def _env(name: str, default: str = "") -> str:
    return os.environ.get(name, default).strip()


def _json(name: str, default):
    raw = _env(name)
    if not raw:
        return default
    try:
        return json.loads(raw)
    except json.JSONDecodeError as e:
        raise ValueError(f"{name} is not valid JSON: {e}") from None


@dataclass
class Settings:
    agent_id: str = "coding"
    # POA
    poa_url: str = "https://poa-control-room.vercel.app"
    poa_token: str = ""                 # the coding agent's POA token (scopes: flow, handoff:read)
    inbound_token: str = ""             # what POA sends us as Bearer; we gave it to POA
    next_agent_url: str = ""            # testing agent's message endpoint (optional; POA always gets a copy)
    next_agent_token: str = ""
    # storage
    database_url: str = "sqlite:///coding_agent.db"
    work_dir: str = ".coding-work"
    # code hosting
    git_token: str = ""
    git_url_template: str = "https://github.com/{repo}.git"   # {repo} from the BRANCHED payload
    repo_map: dict = field(default_factory=dict)              # repo name -> clone URL (wins over the template)
    git_author: str = "Delulu Coding Agent <coding-agent@users.noreply.github.com>"
    # sandbox
    sandbox: str = "docker"             # docker | local (local: development and tests only)
    sandbox_network: str = "bridge"     # bridge (dependency installs) | none
    sandbox_cpus: str = "2"
    sandbox_memory: str = "4g"
    command_timeout: int = 900          # seconds for one command in the sandbox
    # model
    openai_api_key: str = ""
    model: str = "gpt-4.1"
    escalation_model: str = "gpt-5"     # used after repeated failed verification
    review_model: str = "gpt-4.1"
    reasoning_effort: str = "high"
    # tried in order when a model is not enabled for the API key (403 / model not found)
    fallback_models: list = field(default_factory=lambda: ["gpt-5", "gpt-4.1", "gpt-5-mini", "gpt-4.1-mini"])
    pricing: dict = field(default_factory=lambda: dict(PRICING))
    # limits
    budget_usd: float = 10.0
    max_steps: int = 120                # tool calls per attempt
    max_repair_rounds: int = 4          # verify -> fix cycles before asking a person
    max_attempts: int = 3               # lease expiries before the job fails
    lease_seconds: int = 600
    status_every_seconds: int = 3 * 3600   # POA's limit for coding is 24 h; we report far more often

    @classmethod
    def from_env(cls) -> "Settings":
        s = cls(
            poa_url=_env("POA_URL", cls.poa_url).rstrip("/"),
            poa_token=_env("CODING_POA_TOKEN"),
            inbound_token=_env("CODING_INBOUND_TOKEN"),
            next_agent_url=_env("CODING_NEXT_AGENT_URL"),
            next_agent_token=_env("CODING_NEXT_AGENT_TOKEN"),
            database_url=_env("CODING_DATABASE_URL") or _env("DATABASE_URL") or cls.database_url,
            work_dir=_env("CODING_WORK_DIR", cls.work_dir),
            git_token=_env("CODING_GIT_TOKEN") or _env("GITHUB_TOKEN"),
            git_url_template=_env("CODING_GIT_URL_TEMPLATE", cls.git_url_template),
            repo_map=_json("CODING_REPO_MAP", {}),
            git_author=_env("CODING_GIT_AUTHOR", cls.git_author),
            sandbox=_env("CODING_SANDBOX", cls.sandbox),
            sandbox_network=_env("CODING_SANDBOX_NETWORK", cls.sandbox_network),
            sandbox_cpus=_env("CODING_SANDBOX_CPUS", cls.sandbox_cpus),
            sandbox_memory=_env("CODING_SANDBOX_MEMORY", cls.sandbox_memory),
            command_timeout=int(_env("CODING_COMMAND_TIMEOUT", str(cls.command_timeout))),
            openai_api_key=_env("OPENAI_API_KEY"),
            model=_env("CODING_MODEL", cls.model),
            escalation_model=_env("CODING_ESCALATION_MODEL", cls.escalation_model),
            review_model=_env("CODING_REVIEW_MODEL", cls.review_model),
            reasoning_effort=_env("CODING_REASONING_EFFORT", cls.reasoning_effort),
            **({"fallback_models": [m.strip() for m in _env("CODING_FALLBACK_MODELS").split(",") if m.strip()]}
               if _env("CODING_FALLBACK_MODELS") else {}),
            budget_usd=float(_env("CODING_BUDGET_USD", str(cls.budget_usd))),
            max_steps=int(_env("CODING_MAX_STEPS", str(cls.max_steps))),
            max_repair_rounds=int(_env("CODING_MAX_REPAIR_ROUNDS", str(cls.max_repair_rounds))),
        )
        s.pricing.update(_json("CODING_PRICING", {}))
        if s.database_url.startswith("postgres://"):
            s.database_url = "postgresql+psycopg://" + s.database_url[len("postgres://"):]
        elif s.database_url.startswith("postgresql://"):
            s.database_url = "postgresql+psycopg://" + s.database_url[len("postgresql://"):]
        return s

    def price(self, model: str) -> dict[str, float]:
        if model in self.pricing:
            return self.pricing[model]
        # dated snapshots ("gpt-4.1-2025-04-14") use the base model's price
        for name in sorted(self.pricing, key=len, reverse=True):
            if model.startswith(name + "-"):
                return self.pricing[name]
        return UNKNOWN_PRICE

    def clone_url(self, repo: str) -> str:
        if repo in self.repo_map:
            return self.repo_map[repo]
        if "://" in repo or repo.startswith("git@"):
            return repo
        return self.git_url_template.format(repo=repo)
