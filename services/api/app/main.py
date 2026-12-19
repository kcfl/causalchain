"""FastAPI application entrypoint for the CausalChain backend foundation."""

from __future__ import annotations

import json
import logging
import sys
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Protocol

from fastapi import Depends, FastAPI, Request, status
from fastapi.responses import JSONResponse
from pydantic import ValidationError

from app.config import Settings
from app.health import (
    DependenciesStatus,
    DependencyManager,
    LiveResponse,
    ReadyResponse,
    SystemStatusResponse,
)

_RESERVED_LOG_ATTRS = frozenset(logging.makeLogRecord({}).__dict__.keys())


class _UTCJsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, object] = {
            "timestamp": datetime.fromtimestamp(record.created, tz=UTC).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "event": record.getMessage(),
        }
        for key, value in record.__dict__.items():
            if key not in _RESERVED_LOG_ATTRS and key != "message":
                payload[key] = value
        return json.dumps(payload, default=str)


def _configure_logging(level: str) -> None:
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(_UTCJsonFormatter())
    root = logging.getLogger()
    root.handlers.clear()
    root.addHandler(handler)
    root.setLevel(getattr(logging, level.upper(), logging.INFO))


class HealthChecker(Protocol):
    async def check_all(self) -> DependenciesStatus: ...


def get_settings(request: Request) -> Settings:
    return request.app.state.settings


def get_health_checker(request: Request) -> HealthChecker:
    return request.app.state.dependencies


def _is_ready(deps: DependenciesStatus) -> bool:
    return deps.postgres.status == "healthy" and deps.redis.status == "healthy"


class ConfigurationError(RuntimeError):
    """Raised when environment-backed settings fail validation."""


def _load_settings() -> Settings:
    """Load Settings without exposing raw input values on ValidationError."""
    try:
        return Settings()
    except ValidationError as exc:
        issues = [
            {
                "loc": ".".join(str(part) for part in err["loc"]) or "settings",
                "type": err["type"],
            }
            for err in exc.errors(include_input=False)
        ]
        # Configure a minimal UTC JSON logger before failing fast without secret values.
        _configure_logging("ERROR")
        logging.getLogger("causalchain.api").error(
            "config_validation_failed",
            extra={"issues": issues},
        )
        summary = ", ".join(f"{item['loc']} ({item['type']})" for item in issues)
        raise ConfigurationError(f"Invalid configuration: {summary}") from None


def create_app(
    settings: Settings | None = None,
    dependencies: DependencyManager | None = None,
) -> FastAPI:
    cfg = settings or _load_settings()
    _configure_logging(cfg.log_level)
    logger = logging.getLogger("causalchain.api")
    dep_manager = dependencies or DependencyManager(cfg)
    owns_dependencies = dependencies is None

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        application.state.started_at = time.monotonic()
        logger.info("service_starting", extra={"service": cfg.app_name, "version": cfg.app_version})
        if owns_dependencies:
            await dep_manager.startup()
        try:
            yield
        finally:
            logger.info("service_stopping", extra={"service": cfg.app_name})
            if owns_dependencies:
                await dep_manager.shutdown()

    application = FastAPI(
        title="CausalChain API",
        version=cfg.app_version,
        description="Read-only incident investigation platform API foundation.",
        lifespan=lifespan,
    )
    application.state.settings = cfg
    application.state.dependencies = dep_manager
    application.state.started_at = time.monotonic()

    @application.get("/health/live", response_model=LiveResponse, tags=["health"])
    async def health_live(cfg_dep: Settings = Depends(get_settings)) -> LiveResponse:
        return LiveResponse(status="alive", service=cfg_dep.app_name)

    @application.get(
        "/health/ready",
        response_model=ReadyResponse,
        responses={status.HTTP_503_SERVICE_UNAVAILABLE: {"model": ReadyResponse}},
        tags=["health"],
    )
    async def health_ready(
        checker: HealthChecker = Depends(get_health_checker),
    ) -> JSONResponse:
        deps = await checker.check_all()
        ready = _is_ready(deps)
        body = ReadyResponse(status="ready" if ready else "not_ready", dependencies=deps)
        code = status.HTTP_200_OK if ready else status.HTTP_503_SERVICE_UNAVAILABLE
        return JSONResponse(
            status_code=code, content=body.model_dump(mode="json", exclude_none=True)
        )

    @application.get("/api/v1/system/status", response_model=SystemStatusResponse, tags=["system"])
    async def system_status(
        request: Request,
        cfg_dep: Settings = Depends(get_settings),
        checker: HealthChecker = Depends(get_health_checker),
    ) -> SystemStatusResponse:
        deps = await checker.check_all()
        ready = _is_ready(deps)
        uptime = round(max(0.0, time.monotonic() - request.app.state.started_at), 2)
        return SystemStatusResponse(
            application=cfg_dep.app_name,
            version=cfg_dep.app_version,
            timestamp=datetime.now(UTC),
            ready=ready,
            status="ready" if ready else "not_ready",
            uptime_seconds=uptime,
            dependencies=deps,
        )

    return application


def _build_default_app() -> FastAPI:
    try:
        return create_app()
    except ConfigurationError:
        # Exit cleanly without a traceback for expected startup config errors.
        raise SystemExit(1) from None


app = _build_default_app()
