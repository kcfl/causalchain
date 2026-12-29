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

from fastapi import Depends, FastAPI, Query, Request, status
from fastapi.responses import JSONResponse
from pydantic import ValidationError

from app.config import Settings
from app.dashboard import DashboardRepository, PipelineStats, RecentShipments
from app.health import (
    DependenciesStatus,
    DependencyManager,
    LiveResponse,
    ReadyResponse,
    SystemStatusResponse,
)
from app.pipeline_health import (
    PipelineHealthReader,
    PipelineHealthRepository,
    PipelineHealthResponse,
)
from app.tracking import (
    ErrorResponse,
    TrackingProcessingResponse,
    TrackingReader,
    TrackingRepository,
    TrackingResponse,
    TrackingUnavailableError,
    validate_tracking_id,
)
from app.tracking_evidence import (
    TrackingEvidenceReader,
    TrackingEvidenceRepository,
    TrackingEvidenceResponse,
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


def get_tracking_reader(request: Request) -> TrackingReader:
    return request.app.state.tracking_reader


def get_tracking_evidence_reader(request: Request) -> TrackingEvidenceReader:
    return request.app.state.tracking_evidence_reader


def get_pipeline_health_reader(request: Request) -> PipelineHealthReader:
    return request.app.state.pipeline_health_reader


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
    tracking_reader: TrackingReader | None = None,
    tracking_evidence_reader: TrackingEvidenceReader | None = None,
    pipeline_health_reader: PipelineHealthReader | None = None,
) -> FastAPI:
    cfg = settings or _load_settings()
    _configure_logging(cfg.log_level)
    logger = logging.getLogger("causalchain.api")
    dep_manager = dependencies or DependencyManager(cfg)
    dashboard = DashboardRepository(dep_manager, cfg.dependency_timeout_seconds, cfg.stream_name)
    reader = tracking_reader or TrackingRepository(dep_manager, cfg.dependency_timeout_seconds)
    evidence_reader = tracking_evidence_reader or TrackingEvidenceRepository(
        dep_manager,
        timeout_seconds=cfg.dependency_timeout_seconds,
        stream_name=cfg.stream_name,
        consumer_group=cfg.consumer_group,
    )
    pipeline_reader = pipeline_health_reader or PipelineHealthRepository(
        dep_manager,
        timeout_seconds=cfg.dependency_timeout_seconds,
        stream_name=cfg.stream_name,
        consumer_group=cfg.consumer_group,
        worker_health_url=cfg.worker_health_url,
        publisher_health_url=cfg.publisher_health_url,
    )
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
    application.state.tracking_reader = reader
    application.state.tracking_evidence_reader = evidence_reader
    application.state.pipeline_health_reader = pipeline_reader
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

    def dashboard_unavailable(exc: TrackingUnavailableError) -> JSONResponse:
        code = "DATABASE_TIMEOUT" if str(exc) == "timeout" else "DATABASE_UNAVAILABLE"
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content=ErrorResponse(
                detail="Dashboard data is temporarily unavailable.", error_code=code
            ).model_dump(),
        )

    @application.get(
        "/api/v1/shipments",
        response_model=RecentShipments,
        responses={status.HTTP_503_SERVICE_UNAVAILABLE: {"model": ErrorResponse}},
        tags=["tracking"],
    )
    async def recent_shipments(
        limit: int = Query(8, ge=1, le=50),
    ) -> RecentShipments | JSONResponse:
        """Newest shipments by creation time, with accepted and projected state kept separate."""
        try:
            return await dashboard.recent_shipments(limit)
        except TrackingUnavailableError as exc:
            return dashboard_unavailable(exc)

    @application.get(
        "/api/v1/pipeline/stats",
        response_model=PipelineStats,
        responses={status.HTTP_503_SERVICE_UNAVAILABLE: {"model": ErrorResponse}},
        tags=["tracking"],
    )
    async def pipeline_stats() -> PipelineStats | JSONResponse:
        """Pipeline totals. Redis stream length is retained history, not a queue backlog."""
        try:
            return await dashboard.pipeline_stats()
        except TrackingUnavailableError as exc:
            return dashboard_unavailable(exc)

    @application.get(
        "/api/v1/tracking/{tracking_id}",
        response_model=TrackingResponse,
        responses={
            status.HTTP_202_ACCEPTED: {"model": TrackingProcessingResponse},
            status.HTTP_404_NOT_FOUND: {"model": ErrorResponse},
            status.HTTP_422_UNPROCESSABLE_ENTITY: {"model": ErrorResponse},
            status.HTTP_503_SERVICE_UNAVAILABLE: {"model": ErrorResponse},
        },
        tags=["tracking"],
    )
    async def get_tracking(
        tracking_id: str,
        reader_dep: TrackingReader = Depends(get_tracking_reader),
    ) -> JSONResponse:
        try:
            cleaned = validate_tracking_id(tracking_id)
        except ValueError as exc:
            return JSONResponse(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                content=ErrorResponse(detail=str(exc), error_code="INVALID_INPUT").model_dump(),
            )
        try:
            result = await reader_dep.get_tracking(cleaned)
        except TrackingUnavailableError as exc:
            code = "DATABASE_TIMEOUT" if str(exc) == "timeout" else "DATABASE_UNAVAILABLE"
            return JSONResponse(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                content=ErrorResponse(
                    detail="Tracking data is temporarily unavailable.",
                    error_code=code,
                ).model_dump(),
            )
        if result is None:
            return JSONResponse(
                status_code=status.HTTP_404_NOT_FOUND,
                content=ErrorResponse(
                    detail="Shipment not found.",
                    error_code="NOT_FOUND",
                ).model_dump(),
            )
        if isinstance(result, TrackingProcessingResponse):
            return JSONResponse(
                status_code=status.HTTP_202_ACCEPTED,
                content=result.model_dump(mode="json"),
            )
        return JSONResponse(
            status_code=status.HTTP_200_OK,
            content=result.model_dump(mode="json"),
        )

    @application.get(
        "/api/v1/tracking/{tracking_id}/evidence",
        response_model=TrackingEvidenceResponse,
        responses={
            status.HTTP_404_NOT_FOUND: {"model": ErrorResponse},
            status.HTTP_422_UNPROCESSABLE_ENTITY: {"model": ErrorResponse},
            status.HTTP_503_SERVICE_UNAVAILABLE: {"model": ErrorResponse},
        },
        tags=["tracking"],
        description=(
            "Read-only operator evidence connecting accepted ingestion, outbox state, "
            "latest tracking projection, and group-wide Redis Streams metrics. "
            "Redis pending/lag counts are consumer-group-wide measurements; "
            "a zero pending count alone never proves a specific shipment was processed."
        ),
    )
    async def get_tracking_evidence(
        tracking_id: str,
        evidence_dep: TrackingEvidenceReader = Depends(get_tracking_evidence_reader),
    ) -> JSONResponse:
        try:
            cleaned = validate_tracking_id(tracking_id)
        except ValueError as exc:
            return JSONResponse(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                content=ErrorResponse(detail=str(exc), error_code="INVALID_INPUT").model_dump(),
            )
        try:
            result = await evidence_dep.get_evidence(cleaned)
        except TrackingUnavailableError as exc:
            code = "DATABASE_TIMEOUT" if str(exc) == "timeout" else "DATABASE_UNAVAILABLE"
            return JSONResponse(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                content=ErrorResponse(
                    detail="Tracking evidence is temporarily unavailable.",
                    error_code=code,
                ).model_dump(),
            )
        if result is None:
            return JSONResponse(
                status_code=status.HTTP_404_NOT_FOUND,
                content=ErrorResponse(
                    detail="Shipment not found.",
                    error_code="NOT_FOUND",
                ).model_dump(),
            )
        return JSONResponse(
            status_code=status.HTTP_200_OK,
            content=result.model_dump(mode="json"),
        )

    @application.get(
        "/api/v1/pipeline/health",
        response_model=PipelineHealthResponse,
        responses={status.HTTP_503_SERVICE_UNAVAILABLE: {"model": ErrorResponse}},
        tags=["tracking"],
        description=(
            "Read-only independent evidence for outbox backlog, projection freshness, "
            "Redis consumer-group/consumer state, and internal worker/publisher health probes."
        ),
    )
    async def get_pipeline_health(
        pipeline_dep: PipelineHealthReader = Depends(get_pipeline_health_reader),
    ) -> JSONResponse:
        try:
            result = await pipeline_dep.get_health()
        except TrackingUnavailableError as exc:
            code = "DATABASE_TIMEOUT" if str(exc) == "timeout" else "DATABASE_UNAVAILABLE"
            return JSONResponse(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                content=ErrorResponse(
                    detail="Pipeline health evidence is temporarily unavailable.",
                    error_code=code,
                ).model_dump(),
            )
        return JSONResponse(
            status_code=status.HTTP_200_OK,
            content=result.model_dump(mode="json"),
        )

    return application


def _build_default_app() -> FastAPI:
    try:
        return create_app()
    except ConfigurationError:
        # Exit cleanly without a traceback for expected startup config errors.
        raise SystemExit(1) from None


app = _build_default_app()
