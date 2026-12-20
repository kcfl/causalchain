"""Environment-backed runtime settings for outbox publisher and tracking worker."""

from __future__ import annotations

import logging
import os
import socket

from pydantic import Field, SecretStr, ValidationError, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.logging_utils import configure_logging


class ConfigurationError(RuntimeError):
    """Raised when environment-backed pipeline settings fail validation."""


class PipelineSettings(BaseSettings):
    """Shared settings loaded from PIPELINE_* env vars (credentials redacted)."""

    model_config = SettingsConfigDict(
        env_prefix="PIPELINE_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        hide_input_in_errors=True,
    )

    service_name: str = "causalchain-pipeline"
    environment: str = "development"
    log_level: str = "INFO"

    postgres_host: str = ""
    postgres_port: int = Field(default=5432, ge=1, le=65535)
    postgres_db: str = ""
    postgres_user: str = ""
    postgres_password: SecretStr = SecretStr("")
    db_pool_min_size: int = Field(default=0, ge=0, le=20)
    db_pool_max_size: int = Field(default=5, ge=1, le=50)
    db_timeout_seconds: float = Field(default=3.0, gt=0.0, le=30.0)

    redis_url: SecretStr = SecretStr("")
    redis_timeout_seconds: float = Field(default=3.0, gt=0.0, le=30.0)

    stream_name: str = "causalchain:shipments:v1"
    consumer_group: str = "tracking-projector-v1"
    consumer_name: str = ""
    instance_id: str = ""

    batch_size: int = Field(default=25, ge=1, le=500)
    poll_interval_seconds: float = Field(default=0.25, gt=0.05, le=30.0)
    claim_lease_seconds: float = Field(default=30.0, ge=1.0, le=600.0)
    backoff_base_seconds: float = Field(default=1.0, gt=0.1, le=60.0)
    backoff_max_seconds: float = Field(default=30.0, gt=0.5, le=300.0)

    # Periodic PostgreSQL-backed check that re-publishes PUBLISHED events missing from Redis.
    reconcile_interval_seconds: float = Field(default=5.0, gt=0.5, le=300.0)
    reconcile_min_age_seconds: float = Field(default=5.0, ge=1.0, le=300.0)
    reconcile_batch_size: int = Field(default=100, ge=1, le=1000)

    # Consumer group pending reclaim settings (worker).
    claim_idle_ms: int = Field(default=15000, ge=100, le=600000)
    block_ms: int = Field(default=1000, ge=50, le=30000)

    metrics_host: str = "127.0.0.1"
    metrics_port: int = Field(default=9101, ge=1024, le=65535)

    @model_validator(mode="after")
    def _validate_bounds(self) -> PipelineSettings:
        if self.db_pool_min_size > self.db_pool_max_size:
            raise ValueError("db_pool_min_size must not exceed db_pool_max_size")
        if self.backoff_base_seconds > self.backoff_max_seconds:
            raise ValueError("backoff_base_seconds must not exceed backoff_max_seconds")
        return self

    def resolved_instance_id(self, prefix: str) -> str:
        if self.instance_id.strip():
            return self.instance_id.strip()
        return f"{prefix}-{socket.gethostname()}-{os.getpid()}"

    def resolved_consumer_name(self) -> str:
        if self.consumer_name.strip():
            return self.consumer_name.strip()
        return self.resolved_instance_id("worker")


def load_settings(default_service_name: str) -> PipelineSettings:
    """Load settings without exposing raw values or tracebacks on validation failure."""
    try:
        cfg = PipelineSettings()
        if cfg.service_name == "causalchain-pipeline":
            cfg = cfg.model_copy(update={"service_name": default_service_name})
        return cfg
    except ValidationError as exc:
        issues = [
            {
                "loc": ".".join(str(part) for part in err["loc"]) or "settings",
                "type": err["type"],
            }
            for err in exc.errors(include_input=False)
        ]
        configure_logging(default_service_name, "ERROR")
        logging.getLogger("causalchain.pipeline").error(
            "config_validation_failed",
            extra={"issues": issues},
        )
        raise ConfigurationError("Invalid pipeline configuration") from None
