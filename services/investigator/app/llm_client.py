"""Provider-independent OpenAI-compatible Chat Completions HTTP client."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Any, Protocol

import httpx

from app.schemas import ALLOWED_TOOL_NAME
from app.schemas_v2 import PIPELINE_HEALTH_TOOL_NAME

logger = logging.getLogger("causalchain.investigator.llm")

GET_TRACKING_EVIDENCE_TOOL_SPEC: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": ALLOWED_TOOL_NAME,
        "description": (
            "Read-only lookup of accepted ingestion, outbox publication status, latest "
            "tracking projection, and group-wide Redis consumer-group metrics for one "
            "tracking_id. Never modifies any system and returns no credentials."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "tracking_id": {
                    "type": "string",
                    "description": "Tracking ID matching ^[A-Z0-9][A-Z0-9_-]{2,63}$.",
                }
            },
            "required": ["tracking_id"],
            "additionalProperties": False,
        },
    },
}


GET_PIPELINE_HEALTH_TOOL_SPEC: dict[str, Any] = {
    "type": "function",
    "function": {
        "name": PIPELINE_HEALTH_TOOL_NAME,
        "description": (
            "Read-only snapshot of pipeline-wide outbox backlog, projection freshness, "
            "Redis consumer-group and consumer idle metrics, and direct HTTP health/metrics "
            "probes for the outbox-publisher and tracking-worker services. Takes no arguments, "
            "never modifies any system, and returns no credentials."
        ),
        "parameters": {
            "type": "object",
            "properties": {},
            "additionalProperties": False,
        },
    },
}


class ModelUnavailableError(RuntimeError):
    """Raised when the configured LLM endpoint is missing, unreachable, or returns an error."""


class InvalidModelOutputError(RuntimeError):
    """Raised when model output violates tool, schema, citation, or consistency rules."""


class InvestigationTimeoutError(RuntimeError):
    """Raised when the total investigation deadline expires before completion."""


@dataclass(frozen=True)
class ToolCallRequest:
    call_id: str
    name: str
    raw_arguments: str


@dataclass(frozen=True)
class TokenUsage:
    prompt_tokens: int | None = None
    completion_tokens: int | None = None
    total_tokens: int | None = None


@dataclass(frozen=True)
class LLMResponse:
    content: str | None
    tool_calls: list[ToolCallRequest]
    raw_message: dict[str, Any]
    usage: TokenUsage | None = None


def _parse_optional_token_count(raw: object) -> int | None:
    if isinstance(raw, bool) or not isinstance(raw, int):
        return None
    return raw if raw >= 0 else None


def _parse_token_usage(payload: dict[str, Any]) -> TokenUsage | None:
    raw_usage = payload.get("usage")
    if not isinstance(raw_usage, dict):
        return None
    prompt_tokens = _parse_optional_token_count(raw_usage.get("prompt_tokens"))
    completion_tokens = _parse_optional_token_count(raw_usage.get("completion_tokens"))
    total_tokens = _parse_optional_token_count(raw_usage.get("total_tokens"))
    if prompt_tokens is None and completion_tokens is None and total_tokens is None:
        return None
    return TokenUsage(
        prompt_tokens=prompt_tokens,
        completion_tokens=completion_tokens,
        total_tokens=total_tokens,
    )


class LLMClient(Protocol):
    @property
    def provider_name(self) -> str: ...

    @property
    def model_name(self) -> str: ...

    @property
    def is_configured(self) -> bool: ...

    async def complete(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        *,
        timeout_override: float | None = None,
    ) -> LLMResponse: ...


class ChatCompletionsClient:
    """Minimal HTTP client for OpenAI-compatible /chat/completions endpoints."""

    def __init__(
        self,
        *,
        provider: str,
        base_url: str,
        model: str,
        api_key: str = "",
        timeout_seconds: float = 30.0,
        max_tokens: int | None = None,
        disable_thinking: bool = False,
        json_mode: bool = False,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._provider = provider
        self._base_url = base_url.rstrip("/")
        self._model = model.strip()
        self._api_key = api_key
        self._timeout = timeout_seconds
        self._max_tokens = max_tokens
        self._disable_thinking = disable_thinking
        self._json_mode = json_mode
        self._transport = transport

    def _supports_nvidia_thinking_toggle(self) -> bool:
        return self._provider.lower().startswith("nvidia") or "nvidia.com" in self._base_url.lower()

    @property
    def provider_name(self) -> str:
        return self._provider

    @property
    def model_name(self) -> str:
        return self._model

    @property
    def is_configured(self) -> bool:
        return bool(self._base_url and self._model)

    async def complete(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        *,
        timeout_override: float | None = None,
    ) -> LLMResponse:
        if not self.is_configured:
            raise ModelUnavailableError("not_configured")

        headers = {"Content-Type": "application/json", "Accept": "application/json"}
        if self._api_key:
            headers["Authorization"] = f"Bearer {self._api_key}"

        body: dict[str, Any] = {
            "model": self._model,
            "messages": messages,
            "temperature": 0,
        }
        if tools:
            body["tools"] = tools
            body["tool_choice"] = "auto"
        else:
            if self._json_mode:
                body["response_format"] = {"type": "json_object"}
            if self._max_tokens is not None:
                body["max_tokens"] = self._max_tokens
        if self._disable_thinking and self._supports_nvidia_thinking_toggle():
            body["chat_template_kwargs"] = {"enable_thinking": False}
        url = f"{self._base_url}/chat/completions"
        effective_timeout = (
            min(self._timeout, timeout_override) if timeout_override is not None else self._timeout
        )

        try:
            async with httpx.AsyncClient(
                timeout=effective_timeout,
                follow_redirects=False,
                transport=self._transport,
            ) as client:
                response = await client.post(url, headers=headers, json=body)
        except httpx.TimeoutException:
            logger.warning("llm_timeout", extra={"provider": self._provider, "model": self._model})
            raise ModelUnavailableError("timeout") from None
        except httpx.HTTPError:
            logger.warning(
                "llm_unreachable",
                extra={"provider": self._provider, "model": self._model},
            )
            raise ModelUnavailableError("unreachable") from None

        if response.status_code != 200:
            logger.warning(
                "llm_http_error",
                extra={
                    "provider": self._provider,
                    "model": self._model,
                    "http_status": response.status_code,
                },
            )
            raise ModelUnavailableError(f"http_{response.status_code}")

        try:
            payload = response.json()
            choices = payload["choices"]
            choice = choices[0]
            message = choice["message"]
        except (ValueError, KeyError, IndexError, TypeError):
            raise InvalidModelOutputError("malformed_provider_response") from None

        if isinstance(choice, dict) and choice.get("finish_reason") == "length":
            logger.warning(
                "llm_output_truncated",
                extra={"provider": self._provider, "model": self._model, "finish_reason": "length"},
            )

        if not isinstance(message, dict):
            raise InvalidModelOutputError("malformed_provider_message")

        raw_calls = message.get("tool_calls") or []
        if not isinstance(raw_calls, list):
            raise InvalidModelOutputError("malformed_tool_calls")

        parsed_calls: list[ToolCallRequest] = []
        for idx, item in enumerate(raw_calls):
            if not isinstance(item, dict):
                raise InvalidModelOutputError("malformed_tool_call_item")
            fn = item.get("function")
            if not isinstance(fn, dict) or not isinstance(fn.get("name"), str):
                raise InvalidModelOutputError("malformed_tool_call_function")
            raw_args = fn.get("arguments", "{}")
            if not isinstance(raw_args, str):
                raise InvalidModelOutputError("malformed_tool_call_arguments")
            call_id = item.get("id")
            parsed_calls.append(
                ToolCallRequest(
                    call_id=call_id if isinstance(call_id, str) and call_id else f"call-{idx + 1}",
                    name=fn["name"],
                    raw_arguments=raw_args,
                )
            )

        content = message.get("content")
        if content is not None and not isinstance(content, str):
            raise InvalidModelOutputError("malformed_message_content")

        assistant_msg: dict[str, Any] = {"role": "assistant", "content": content}
        if raw_calls:
            assistant_msg["tool_calls"] = raw_calls

        return LLMResponse(
            content=content,
            tool_calls=parsed_calls,
            raw_message=assistant_msg,
            usage=_parse_token_usage(payload),
        )
