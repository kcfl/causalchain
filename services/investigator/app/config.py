"""Environment-backed configuration for the read-only investigator service.

Intentionally contains zero PostgreSQL or Redis credentials.
"""

from __future__ import annotations

from urllib.parse import urlparse

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from app import __version__


def _validate_http_url(value: str, *, allow_empty: bool) -> str:
    cleaned = value.strip().rstrip("/")
    if not cleaned:
        if allow_empty:
            return ""
        raise ValueError("URL must not be empty")
    parsed = urlparse(cleaned)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError("URL must use http or https with a valid host")
    if parsed.username or parsed.password:
        raise ValueError("URL must not embed credentials")
    return cleaned


class Settings(BaseSettings):
    """Typed service configuration loaded from INVESTIGATOR_* env vars."""

    model_config = SettingsConfigDict(
        env_prefix="INVESTIGATOR_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        hide_input_in_errors=True,
    )

    app_name: str = "causalchain-investigator"
    app_version: str = __version__
    environment: str = "development"
    log_level: str = "INFO"

    evidence_api_url: str = "http://127.0.0.1:8000"
    evidence_timeout_seconds: float = Field(default=5.0, gt=0.0, le=30.0)

    # Single total budget for an entire investigation (tool calls, turns, and failover).
    # Kept strictly below the coordinated 70s browser timeout so the caller always receives
    # either a validated report or a sanitized terminal error.
    total_timeout_seconds: float = Field(default=60.0, gt=0.0, le=65.0)

    # Primary provider (planned default: Gemini OpenAI-compatible endpoint).
    llm_provider: str = "gemini"
    llm_base_url: str = ""
    llm_api_key: SecretStr = SecretStr("")
    llm_model: str = ""
    llm_timeout_seconds: float = Field(default=60.0, gt=0.0, le=65.0)
    llm_max_tokens: int = Field(default=1600, ge=256, le=8192)
    llm_disable_thinking: bool = True
    llm_json_mode: bool = True
    # Bounds the primary attempt when a fallback provider is configured so fallback
    # keeps budget for its tool call and report turn inside total_timeout_seconds.
    primary_timeout_seconds: float = Field(default=20.0, gt=0.0, le=60.0)

    # Optional fallback provider (planned default: NVIDIA Nemotron OpenAI-compatible endpoint).
    fallback_llm_provider: str = "nvidia_nemotron"
    fallback_llm_base_url: str = ""
    fallback_llm_api_key: SecretStr = SecretStr("")
    fallback_llm_model: str = ""

    max_tool_rounds: int = Field(default=3, ge=1, le=5)

    @field_validator("evidence_api_url")
    @classmethod
    def _check_evidence_url(cls, value: str) -> str:
        return _validate_http_url(value, allow_empty=False)

    @field_validator("llm_base_url", "fallback_llm_base_url")
    @classmethod
    def _check_llm_url(cls, value: str) -> str:
        return _validate_http_url(value, allow_empty=True)

    @model_validator(mode="after")
    def _validate_timeout_budget(self) -> Settings:
        if self.total_timeout_seconds < self.evidence_timeout_seconds:
            raise ValueError("total_timeout_seconds must be >= evidence_timeout_seconds")
        return self

    @property
    def has_primary_llm_config(self) -> bool:
        return bool(self.llm_base_url and self.llm_model.strip())

    @property
    def has_fallback_llm_config(self) -> bool:
        return bool(self.fallback_llm_base_url and self.fallback_llm_model.strip())

    @property
    def has_llm_config(self) -> bool:
        return self.has_primary_llm_config or self.has_fallback_llm_config
