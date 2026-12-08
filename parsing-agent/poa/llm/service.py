"""LLM access for the three POA reasoning roles (Analyst, Planner, Verifier).

Rules (MP §2.7, §18, §20):
* An LLM only ever returns JSON that must validate against a Pydantic contract; free text is never
  acted on. Invalid output gets one bounded repair attempt, then the call fails.
* Backends are pluggable: `anthropic` (Claude API, structured outputs), `handoff` (request written
  to a file, any Claude session/human writes the response file), `fake` (tests).
* Identical calls (same role, prompt and schema) are answered from the call cache.
"""
from __future__ import annotations

import copy
import hashlib
import json
import time
import tomllib
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Protocol, TypeVar

from pydantic import BaseModel, ValidationError

T = TypeVar("T", bound=BaseModel)


class LLMError(Exception):
    pass


class LLMPending(LLMError):
    """The handoff backend is waiting for a response file. The pipeline stops and can be resumed."""
    def __init__(self, call_id: str, request_path: Path):
        super().__init__(f"waiting for LLM response {call_id}: answer {request_path}")
        self.call_id, self.request_path = call_id, request_path


class LLMRefused(LLMError):
    pass


class LLMTransient(LLMError):
    pass


@dataclass
class RoleConfig:
    model: str = "claude-opus-5-5"
    effort: str = "high"
    max_tokens: int = 64000


@dataclass
class ModelConfig:
    roles: dict[str, RoleConfig] = field(default_factory=dict)
    pricing: dict[str, tuple[float, float]] = field(default_factory=dict)   # model -> ($/MTok in, out)

    def role(self, name: str) -> RoleConfig:
        return self.roles.get(name, RoleConfig())


def load_model_config(path: Path, backend: str = "anthropic") -> ModelConfig:
    """Roles come from `[roles.*]` for Claude and from `[<backend>.roles.*]` for other providers."""
    if not path.exists():
        return ModelConfig()
    data = tomllib.loads(path.read_text(encoding="utf-8"))
    cfg = ModelConfig()
    roles = data.get("roles", {}) if backend in ("anthropic", "handoff", "fake") else data.get(backend, {}).get("roles", {})
    for name, r in roles.items():
        cfg.roles[name] = RoleConfig(**r)
    for model, p in data.get("pricing", {}).items():
        cfg.pricing[model] = (float(p["input"]), float(p["output"]))
    return cfg


@dataclass
class LLMRequest:
    run_id: str
    role: str
    purpose: str            # human-readable: "requirement analysis", "gap analysis", ...
    system: str
    user: str
    schema_name: str
    schema: dict[str, Any]
    config: RoleConfig
    images: list[tuple[str, str]] = field(default_factory=list)     # (media_type, base64 data)

    @property
    def call_id(self) -> str:
        h = hashlib.sha256()
        for part in (self.role, self.config.model, self.system, self.user, json.dumps(self.schema, sort_keys=True),
                     *(d for _, d in self.images)):
            h.update(part.encode("utf-8"))
            h.update(b"\x00")
        return f"{self.role}-{h.hexdigest()[:16]}"


@dataclass
class LLMResponse:
    data: dict[str, Any]
    backend: str
    model: str
    input_tokens: int = 0
    output_tokens: int = 0
    cost_usd: float = 0.0
    latency_ms: int = 0


class Backend(Protocol):
    name: str

    def complete(self, req: LLMRequest, repair_note: str | None = None) -> LLMResponse: ...


def strict_schema(model: type[BaseModel]) -> dict[str, Any]:
    """Pydantic JSON schema -> the subset structured outputs accepts: every object closed and every
    property required; titles/defaults dropped."""
    schema = copy.deepcopy(model.model_json_schema())

    def walk(node: Any) -> None:
        """`node` is always a schema object; `properties` / `$defs` are maps of NAME -> schema, so their keys
        (which may well be called "title" or "description") are never treated as schema keywords."""
        if isinstance(node, list):
            for v in node:
                walk(v)
            return
        if not isinstance(node, dict):
            return
        for k in ("title", "default", "examples", "description"):
            node.pop(k, None)
        if node.get("type") == "object" and "properties" in node:
            node["additionalProperties"] = False
            node["required"] = list(node["properties"].keys())
        for k, v in node.items():
            if k in ("properties", "$defs", "definitions", "patternProperties"):
                for sub in v.values():
                    walk(sub)
            elif k in ("items", "anyOf", "allOf", "oneOf", "additionalProperties", "not", "prefixItems"):
                walk(v)

    walk(schema)
    return schema


# ---------------------------------------------------------------- backends


class AnthropicBackend:
    """Claude API with structured outputs (`output_config.format`), adaptive thinking and server-side
    refusal fallback. Streaming is used because analysis outputs can be long."""
    name = "anthropic"

    def __init__(self, pricing: dict[str, tuple[float, float]]):
        import anthropic                                   # imported lazily: tests need no SDK/key
        self._anthropic = anthropic
        self.client = anthropic.Anthropic()
        self.pricing = pricing

    def complete(self, req: LLMRequest, repair_note: str | None = None) -> LLMResponse:
        a = self._anthropic
        user = req.user if not repair_note else (
            req.user + "\n\n<previous_attempt_error>\nYour previous answer failed validation:\n"
            + repair_note + "\nReturn a corrected, complete answer.\n</previous_attempt_error>")
        t0 = time.monotonic()
        try:
            with self.client.beta.messages.stream(
                model=req.config.model,
                max_tokens=req.config.max_tokens,
                betas=["server-side-fallback-2026-07-01"],
                fallbacks="default",
                thinking={"type": "adaptive"},
                output_config={"effort": req.config.effort,
                               "format": {"type": "json_schema", "schema": req.schema}},
                system=[{"type": "text", "text": req.system, "cache_control": {"type": "ephemeral"}}],
                messages=[{"role": "user", "content": [
                    *({"type": "image", "source": {"type": "base64", "media_type": mt, "data": d}} for mt, d in req.images),
                    {"type": "text", "text": user}]}],
            ) as stream:
                msg = stream.get_final_message()
        except (a.RateLimitError, a.InternalServerError, a.APIConnectionError) as e:
            raise LLMTransient(f"{type(e).__name__}: {e}") from e
        except a.APIStatusError as e:
            raise LLMError(f"API error {e.status_code}: {e.message}") from e
        if msg.stop_reason == "refusal":
            raise LLMRefused(f"model declined the request ({getattr(msg, 'stop_details', None)})")
        if msg.stop_reason == "max_tokens":
            raise LLMError(f"output truncated at max_tokens={req.config.max_tokens}")
        text = next((b.text for b in msg.content if b.type == "text"), "")
        try:
            data = json.loads(text)
        except json.JSONDecodeError as e:
            raise LLMError(f"model returned invalid JSON: {e}") from e
        pin, pout = self.pricing.get(msg.model, self.pricing.get(req.config.model, (0.0, 0.0)))
        u = msg.usage
        cost = (u.input_tokens * pin + u.output_tokens * pout) / 1_000_000
        return LLMResponse(data=data, backend=self.name, model=msg.model, input_tokens=u.input_tokens,
                           output_tokens=u.output_tokens, cost_usd=round(cost, 6),
                           latency_ms=int((time.monotonic() - t0) * 1000))


class OpenAIBackend:
    """OpenAI Chat Completions with strict JSON-schema structured outputs. Same contract as AnthropicBackend:
    returns parsed JSON or raises a typed LLM error."""
    name = "openai"

    def __init__(self, pricing: dict[str, tuple[float, float]]):
        import openai                                      # imported lazily: tests need no SDK/key
        self._openai = openai
        self.client = openai.OpenAI(timeout=600, max_retries=2)
        self.pricing = pricing

    def complete(self, req: LLMRequest, repair_note: str | None = None) -> LLMResponse:
        o = self._openai
        user = req.user if not repair_note else (
            req.user + "\n\n<previous_attempt_error>\nYour previous answer failed validation:\n"
            + repair_note + "\nReturn a corrected, complete answer.\n</previous_attempt_error>")
        kwargs: dict[str, Any] = {}
        if req.config.model.startswith(("gpt-5", "o3", "o4")):          # reasoning models take an effort level
            kwargs["reasoning_effort"] = {"max": "high", "xhigh": "high"}.get(req.config.effort, req.config.effort)
        t0 = time.monotonic()
        try:
            r = self.client.chat.completions.create(
                model=req.config.model,
                max_completion_tokens=req.config.max_tokens,
                messages=[{"role": "system", "content": req.system}, {"role": "user", "content": [
                    {"type": "text", "text": user},
                    *({"type": "image_url", "image_url": {"url": f"data:{mt};base64,{d}"}} for mt, d in req.images)]}],
                response_format={"type": "json_schema",
                                 "json_schema": {"name": req.schema_name, "schema": req.schema, "strict": True}},
                **kwargs)
        except (o.RateLimitError, o.InternalServerError, o.APIConnectionError, o.APITimeoutError) as e:
            raise LLMTransient(f"{type(e).__name__}: {e}") from e
        except o.APIStatusError as e:
            raise LLMError(f"API error {e.status_code}: {e.message}") from e
        choice = r.choices[0]
        if getattr(choice.message, "refusal", None):
            raise LLMRefused(f"model declined the request: {choice.message.refusal}")
        if choice.finish_reason == "length":
            raise LLMError(f"output truncated at max_tokens={req.config.max_tokens}")
        try:
            data = json.loads(choice.message.content or "")
        except json.JSONDecodeError as e:
            raise LLMError(f"model returned invalid JSON: {e}") from e
        pin, pout = self.pricing.get(req.config.model, (0.0, 0.0))
        u = r.usage
        tin, tout = (u.prompt_tokens, u.completion_tokens) if u else (0, 0)
        return LLMResponse(data=data, backend=self.name, model=r.model, input_tokens=tin, output_tokens=tout,
                           cost_usd=round((tin * pin + tout * pout) / 1_000_000, 6),
                           latency_ms=int((time.monotonic() - t0) * 1000))


class HandoffBackend:
    """Writes the request to <dir>/<call_id>.request.md and waits for <call_id>.response.json.
    Lets any Claude session (or a person) act as the model while no API key is configured."""
    name = "handoff"

    def __init__(self, directory: Path):
        self.dir = directory

    def paths(self, req: LLMRequest) -> tuple[Path, Path]:
        d = self.dir / req.run_id / "llm"
        return d / f"{req.call_id}.request.md", d / f"{req.call_id}.response.json"

    def complete(self, req: LLMRequest, repair_note: str | None = None) -> LLMResponse:
        rq, rs = self.paths(req)
        rq.parent.mkdir(parents=True, exist_ok=True)
        if rs.exists() and not repair_note:
            try:
                return LLMResponse(data=json.loads(rs.read_text(encoding="utf-8")), backend=self.name,
                                   model="handoff")
            except json.JSONDecodeError as e:
                repair_note = f"response file is not valid JSON: {e}"
        if repair_note and rs.exists():
            rs.replace(rs.with_suffix(f".rejected-{int(time.time())}.json"))
        rq.write_text(
            f"# POA model request — {req.purpose}\n\n"
            f"- call id: `{req.call_id}`\n- role: {req.role}\n- run: {req.run_id}\n"
            f"- write your answer as JSON matching the schema below to:\n  `{rs}`\n\n"
            + (f"## Previous answer was rejected\n\n{repair_note}\n\n" if repair_note else "")
            + (f"## Images\n\n{len(req.images)} image(s) are attached to this request; view them in the run's raw "
               "store (sources with kind IMAGE).\n\n" if req.images else "")
            + f"## System\n\n{req.system}\n\n## User\n\n{req.user}\n\n"
            f"## Response schema ({req.schema_name})\n\n```json\n{json.dumps(req.schema, indent=1)}\n```\n",
            encoding="utf-8")
        raise LLMPending(req.call_id, rq)


class FakeBackend:
    """Test backend: role -> callable(request) -> dict."""
    name = "fake"

    def __init__(self, responders: dict[str, Callable[[LLMRequest], dict]]):
        self.responders = responders
        self.calls: list[LLMRequest] = []

    def complete(self, req: LLMRequest, repair_note: str | None = None) -> LLMResponse:
        self.calls.append(req)
        return LLMResponse(data=self.responders[req.role](req), backend=self.name, model="fake")


# ---------------------------------------------------------------- service


class CallLog(Protocol):
    def cached_response(self, call_id: str) -> dict | None: ...
    def record_call(self, req: LLMRequest, resp: LLMResponse | None, status: str, error: str = "") -> None: ...


class LLMService:
    def __init__(self, backend: Backend, config: ModelConfig, log: CallLog | None = None):
        self.backend, self.config, self.log = backend, config, log

    def call(self, *, run_id: str, role: str, purpose: str, system: str, user: str, output: type[T],
             images: list[tuple[str, str]] | None = None) -> T:
        req = LLMRequest(run_id=run_id, role=role, purpose=purpose, system=system, user=user,
                         schema_name=output.__name__, schema=strict_schema(output), config=self.config.role(role),
                         images=list(images or []))
        if self.log:
            cached = self.log.cached_response(req.call_id)
            if cached is not None:
                return output.model_validate(cached)
        repair: str | None = None
        for attempt in (1, 2):                         # bounded: one repair attempt
            try:
                resp = self.backend.complete(req, repair_note=repair)
            except LLMPending:
                if self.log:
                    self.log.record_call(req, None, "pending")
                raise
            except LLMError as e:
                if self.log:
                    self.log.record_call(req, None, "error", str(e))
                raise
            try:
                parsed = output.model_validate(resp.data)
            except ValidationError as e:
                repair = _short_errors(e)
                if self.log:
                    self.log.record_call(req, resp, "invalid", repair)
                if attempt == 2:
                    raise LLMError(f"{purpose}: output failed schema validation twice:\n{repair}") from e
                continue
            if self.log:
                self.log.record_call(req, resp, "ok")
            return parsed
        raise AssertionError("unreachable")


def _short_errors(e: ValidationError, limit: int = 15) -> str:
    lines = [f"- {'.'.join(map(str, err['loc']))}: {err['msg']}" for err in e.errors()[:limit]]
    more = len(e.errors()) - limit
    return "\n".join(lines + ([f"- ... {more} more"] if more > 0 else []))
