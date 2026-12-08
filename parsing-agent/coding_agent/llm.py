"""OpenAI chat with tool calling, cost accounting and a hard per-task budget.

Every call is priced from the token counts the API returns. Before each call the budget is checked; once it is
spent, BudgetReached stops the work so a person can decide (the agent pauses and asks).
"""
from __future__ import annotations

import json
import logging
import time
from dataclasses import dataclass, field
from typing import Any, Callable

from .config import Settings

log = logging.getLogger("coding_agent.llm")


class BudgetReached(Exception):
    pass


class LLMUnavailable(Exception):
    def __init__(self, message: str, status: int = 0):
        super().__init__(message)
        self.status = status

    @property
    def permission(self) -> bool:
        return self.status in (401, 403)


NO_ACCESS = ("does not have access", "model_not_found", "does not exist", "not supported", "deprecated")


@dataclass
class ToolCall:
    id: str
    name: str
    arguments: dict
    raw_arguments: str = ""
    parse_error: str = ""


@dataclass
class Reply:
    content: str
    tool_calls: list[ToolCall] = field(default_factory=list)
    model: str = ""
    input_tokens: int = 0
    output_tokens: int = 0
    cost_usd: float = 0.0
    finish_reason: str = ""

    def as_message(self) -> dict:
        m: dict[str, Any] = {"role": "assistant", "content": self.content or ""}
        if self.tool_calls:
            m["tool_calls"] = [{"id": t.id, "type": "function",
                                "function": {"name": t.name, "arguments": t.raw_arguments or json.dumps(t.arguments)}}
                               for t in self.tool_calls]
        return m


class Budget:
    """Money spent on one job. `on_change` persists it, so a resumed job keeps its total."""

    def __init__(self, limit_usd: float, spent_usd: float = 0.0, on_change: Callable[[float], None] | None = None):
        self.limit = limit_usd
        self.spent = spent_usd
        self.on_change = on_change

    @property
    def left(self) -> float:
        return max(0.0, self.limit - self.spent)

    def check(self) -> None:
        if self.spent >= self.limit:
            raise BudgetReached(f"spent ${self.spent:.2f} of ${self.limit:.2f}")

    def charge(self, usd: float) -> None:
        self.spent += usd
        if self.on_change:
            self.on_change(self.spent)


def _reasoning(model: str) -> bool:
    return model.startswith(("gpt-5", "o1", "o3", "o4"))


class OpenAIChat:
    def __init__(self, settings: Settings, budget: Budget, client=None):
        self.s = settings
        self.budget = budget
        if client is None:
            import openai
            if not settings.openai_api_key:
                raise LLMUnavailable("OPENAI_API_KEY is not set on the worker")
            client = openai.OpenAI(api_key=settings.openai_api_key, timeout=600, max_retries=2)
        self.client = client

    unavailable: dict[str, str] = {}     # model -> the model used instead (shared: learnt once per worker)

    def resolve(self, model: str) -> str:
        seen = set()
        while model in self.unavailable and model not in seen:
            seen.add(model)
            model = self.unavailable[model]
        return model

    def chat(self, messages: list[dict], *, tools: list[dict] | None = None, model: str = "",
             json_mode: bool = False, max_tokens: int = 16000) -> Reply:
        model = self.resolve(model or self.s.model)
        try:
            return self._chat(messages, tools, model, json_mode, max_tokens)
        except LLMUnavailable as e:
            nxt = next((m for m in self.s.fallback_models if m != model and m not in self.unavailable), None)
            if e.status in (403, 404) and any(s in str(e) for s in NO_ACCESS) and nxt:
                log.warning("model %s is not available to this key; using %s", model, nxt)
                self.unavailable[model] = nxt
                return self.chat(messages, tools=tools, model=nxt, json_mode=json_mode, max_tokens=max_tokens)
            raise

    def _chat(self, messages, tools, model, json_mode, max_tokens) -> Reply:
        import openai as o
        self.budget.check()
        kw: dict[str, Any] = {"model": model, "messages": messages, "max_completion_tokens": max_tokens}
        if tools:
            kw["tools"] = tools
            kw["tool_choice"] = "auto"
        if json_mode:
            kw["response_format"] = {"type": "json_object"}
        if _reasoning(model) and self.s.reasoning_effort:
            kw["reasoning_effort"] = self.s.reasoning_effort
        last: Exception | None = None
        for attempt in range(4):
            try:
                r = self.client.chat.completions.create(**kw)
                break
            except (o.RateLimitError, o.InternalServerError, o.APIConnectionError, o.APITimeoutError) as e:
                last = e
                time.sleep(min(60, 5 * 2 ** attempt))
            except o.APIStatusError as e:
                raise LLMUnavailable(f"{model}: {e.status_code} {str(e)[:300]}", e.status_code) from None
        else:
            raise LLMUnavailable(f"{model}: {type(last).__name__}")
        choice = r.choices[0]
        msg = choice.message
        calls = []
        for tc in msg.tool_calls or []:
            raw = tc.function.arguments or "{}"
            try:
                args, err = json.loads(raw), ""
                if not isinstance(args, dict):
                    args, err = {}, "arguments must be a JSON object"
            except json.JSONDecodeError as e:
                args, err = {}, f"arguments were not valid JSON ({e}); the output may have been cut off"
            calls.append(ToolCall(tc.id, tc.function.name, args, raw, err))
        u = r.usage
        tin, tout = (u.prompt_tokens, u.completion_tokens) if u else (0, 0)
        details = getattr(u, "prompt_tokens_details", None) if u else None
        cached = min(tin, int(getattr(details, "cached_tokens", 0) or 0))
        price = self.s.price(model)
        cost = ((tin - cached) * price["input"] + cached * price.get("cached_input", price["input"])
                + tout * price["output"]) / 1e6
        self.budget.charge(cost)
        return Reply(msg.content or "", calls, model, tin, tout, cost, choice.finish_reason or "")
