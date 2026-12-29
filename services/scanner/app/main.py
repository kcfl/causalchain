"""FastAPI application entrypoint for the CausalChain shipment-scanner service."""

from __future__ import annotations

import json
import logging
import sys
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from uuid import UUID, uuid4

from fastapi import Depends, FastAPI, Header, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import ValidationError

from app.config import Settings
from app.db import DatabaseManager, DatabaseUnavailableError
from app.models import (
    AppendEventRequest,
    CreateShipmentRequest,
    ErrorResponse,
    EventCreatedResponse,
    LiveResponse,
    ReadyResponse,
    ShipmentCreatedResponse,
    ShipmentEventsResponse,
    ShipmentRecord,
    validate_idempotency_key,
    validate_tracking_id,
)
from app.repository import ConflictError, NotFoundError, ShipmentRepository

_RESERVED_LOG_ATTRS = frozenset(logging.makeLogRecord({}).__dict__.keys())


class ConfigurationError(RuntimeError):
    """Raised when environment-backed settings fail validation."""


class _UTCJsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, object] = {
            "timestamp": datetime.fromtimestamp(record.created, tz=UTC).isoformat(),
            "level": record.levelname,
            "service": "causalchain-scanner",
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


def _load_settings() -> Settings:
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
        _configure_logging("ERROR")
        logging.getLogger("causalchain.scanner").error(
            "config_validation_failed",
            extra={"issues": issues},
        )
        summary = ", ".join(f"{item['loc']} ({item['type']})" for item in issues)
        raise ConfigurationError(f"Invalid configuration: {summary}") from None


def get_settings(request: Request) -> Settings:
    return request.app.state.settings


def get_db(request: Request) -> DatabaseManager:
    return request.app.state.db


def get_repository(request: Request) -> ShipmentRepository:
    return request.app.state.repository


def _resolve_correlation_id(raw: str | None) -> UUID:
    if not raw:
        return uuid4()
    try:
        return UUID(raw.strip())
    except ValueError as exc:
        raise ValueError("X-Correlation-ID must be a valid UUID") from exc


def create_app(
    settings: Settings | None = None,
    db: DatabaseManager | None = None,
    repository: ShipmentRepository | None = None,
) -> FastAPI:
    cfg = settings or _load_settings()
    _configure_logging(cfg.log_level)
    logger = logging.getLogger("causalchain.scanner")
    db_manager = db or DatabaseManager(cfg)
    repo = repository or ShipmentRepository(db_manager, cfg.db_timeout_seconds)
    owns_db = db is None

    @asynccontextmanager
    async def lifespan(_application: FastAPI) -> AsyncIterator[None]:
        logger.info("service_starting", extra={"version": cfg.app_version})
        if owns_db:
            await db_manager.startup()
        try:
            yield
        finally:
            logger.info("service_stopping")
            if owns_db:
                await db_manager.shutdown()

    application = FastAPI(
        title="CausalChain Shipment Scanner API",
        version=cfg.app_version,
        description=(
            "Authoritative simulated shipment event ingestion service. "
            "Distinct from the read-only investigation API and future tracking projection."
        ),
        lifespan=lifespan,
    )
    application.state.settings = cfg
    application.state.db = db_manager
    application.state.repository = repo

    @application.exception_handler(RequestValidationError)
    async def _handle_validation(_req: Request, exc: RequestValidationError) -> JSONResponse:
        # Keep validation locations and types without echoing non-JSON inputs or metadata.
        return JSONResponse(
            status_code=422,
            content={
                "detail": [
                    {"loc": error["loc"], "type": error["type"], "msg": error["msg"]}
                    for error in exc.errors()
                ]
            },
        )

    @application.exception_handler(NotFoundError)
    async def _handle_not_found(_req: Request, _exc: NotFoundError) -> JSONResponse:
        return JSONResponse(
            status_code=status.HTTP_404_NOT_FOUND,
            content=ErrorResponse(
                detail="Shipment not found.", error_code="NOT_FOUND"
            ).model_dump(),
        )

    @application.exception_handler(ConflictError)
    async def _handle_conflict(_req: Request, exc: ConflictError) -> JSONResponse:
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT,
            content=ErrorResponse(detail=exc.message, error_code=exc.error_code).model_dump(),
        )

    @application.exception_handler(DatabaseUnavailableError)
    async def _handle_db_unavailable(_req: Request, exc: DatabaseUnavailableError) -> JSONResponse:
        code = "DATABASE_TIMEOUT" if str(exc) == "timeout" else "DATABASE_UNAVAILABLE"
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content=ErrorResponse(
                detail="Database dependency is temporarily unavailable.",
                error_code=code,
            ).model_dump(),
        )

    @application.exception_handler(Exception)
    async def _handle_unexpected(_req: Request, exc: Exception) -> JSONResponse:
        logger.error("unhandled_request_error", extra={"error_type": type(exc).__name__})
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content=ErrorResponse(
                detail="Internal server error.",
                error_code="INTERNAL_ERROR",
            ).model_dump(),
        )

    @application.get("/health/live", response_model=LiveResponse, tags=["health"])
    async def health_live(cfg_dep: Settings = Depends(get_settings)) -> LiveResponse:
        return LiveResponse(status="alive", service=cfg_dep.app_name)

    @application.get(
        "/health/ready",
        response_model=ReadyResponse,
        responses={status.HTTP_503_SERVICE_UNAVAILABLE: {"model": ReadyResponse}},
        tags=["health"],
    )
    async def health_ready(db_dep: DatabaseManager = Depends(get_db)) -> JSONResponse:
        pg = await db_dep.check_ready()
        ready = pg.status == "healthy"
        body = ReadyResponse(status="ready" if ready else "not_ready", postgres=pg)
        code = status.HTTP_200_OK if ready else status.HTTP_503_SERVICE_UNAVAILABLE
        return JSONResponse(
            status_code=code,
            content=body.model_dump(mode="json", exclude_none=True),
        )

    @application.post(
        "/api/v1/shipments",
        response_model=ShipmentCreatedResponse,
        status_code=status.HTTP_201_CREATED,
        responses={
            status.HTTP_200_OK: {"model": ShipmentCreatedResponse},
            status.HTTP_409_CONFLICT: {"model": ErrorResponse},
            status.HTTP_503_SERVICE_UNAVAILABLE: {"model": ErrorResponse},
        },
        tags=["shipments"],
    )
    async def create_shipment(
        payload: CreateShipmentRequest,
        idempotency_key: str = Header(..., alias="Idempotency-Key"),
        x_correlation_id: str | None = Header(default=None, alias="X-Correlation-ID"),
        repo_dep: ShipmentRepository = Depends(get_repository),
    ) -> JSONResponse:
        started = time.perf_counter()
        try:
            key = validate_idempotency_key(idempotency_key)
            correlation_id = _resolve_correlation_id(x_correlation_id)
        except ValueError as exc:
            return JSONResponse(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                content=ErrorResponse(detail=str(exc), error_code="INVALID_HEADER").model_dump(),
            )
        try:
            result = await repo_dep.create_shipment(
                payload,
                idempotency_key=key,
                correlation_id=correlation_id,
            )
        except (ConflictError, DatabaseUnavailableError) as exc:
            duration_ms = round((time.perf_counter() - started) * 1000.0, 2)
            logger.warning(
                "shipment_create",
                extra={
                    "operation": "create_shipment",
                    "correlation_id": str(correlation_id),
                    "tracking_id": payload.tracking_id,
                    "result": "error",
                    "duration_ms": duration_ms,
                    "error_category": type(exc).__name__,
                },
            )
            raise

        duration_ms = round((time.perf_counter() - started) * 1000.0, 2)
        http_status = status.HTTP_200_OK if result.replayed else status.HTTP_201_CREATED
        logger.info(
            "shipment_create",
            extra={
                "operation": "create_shipment",
                "correlation_id": str(result.initial_event.correlation_id),
                "shipment_id": str(result.shipment.id),
                "event_id": str(result.initial_event.id),
                "event_type": result.initial_event.event_type.value,
                "result": "replayed" if result.replayed else "created",
                "duration_ms": duration_ms,
            },
        )
        return JSONResponse(
            status_code=http_status,
            content=result.model_dump(mode="json"),
            headers={"X-Correlation-ID": str(result.initial_event.correlation_id)},
        )

    @application.post(
        "/api/v1/shipments/{tracking_id}/events",
        response_model=EventCreatedResponse,
        status_code=status.HTTP_201_CREATED,
        responses={
            status.HTTP_200_OK: {"model": EventCreatedResponse},
            status.HTTP_404_NOT_FOUND: {"model": ErrorResponse},
            status.HTTP_409_CONFLICT: {"model": ErrorResponse},
            status.HTTP_503_SERVICE_UNAVAILABLE: {"model": ErrorResponse},
        },
        tags=["shipments"],
    )
    async def append_event(
        tracking_id: str,
        payload: AppendEventRequest,
        idempotency_key: str = Header(..., alias="Idempotency-Key"),
        x_correlation_id: str | None = Header(default=None, alias="X-Correlation-ID"),
        repo_dep: ShipmentRepository = Depends(get_repository),
    ) -> JSONResponse:
        started = time.perf_counter()
        try:
            cleaned_tracking = validate_tracking_id(tracking_id)
            key = validate_idempotency_key(idempotency_key)
            correlation_id = _resolve_correlation_id(x_correlation_id)
        except ValueError as exc:
            return JSONResponse(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                content=ErrorResponse(detail=str(exc), error_code="INVALID_INPUT").model_dump(),
            )
        try:
            result = await repo_dep.append_event(
                cleaned_tracking,
                payload,
                idempotency_key=key,
                correlation_id=correlation_id,
            )
        except (NotFoundError, ConflictError, DatabaseUnavailableError) as exc:
            duration_ms = round((time.perf_counter() - started) * 1000.0, 2)
            logger.warning(
                "shipment_event_append",
                extra={
                    "operation": "append_event",
                    "correlation_id": str(correlation_id),
                    "tracking_id": cleaned_tracking,
                    "event_type": payload.event_type.value,
                    "result": "error",
                    "duration_ms": duration_ms,
                    "error_category": type(exc).__name__,
                },
            )
            raise

        duration_ms = round((time.perf_counter() - started) * 1000.0, 2)
        http_status = status.HTTP_200_OK if result.replayed else status.HTTP_201_CREATED
        logger.info(
            "shipment_event_append",
            extra={
                "operation": "append_event",
                "correlation_id": str(result.event.correlation_id),
                "shipment_id": str(result.event.shipment_id),
                "event_id": str(result.event.id),
                "event_type": result.event.event_type.value,
                "result": "replayed" if result.replayed else "created",
                "duration_ms": duration_ms,
            },
        )
        return JSONResponse(
            status_code=http_status,
            content=result.model_dump(mode="json"),
            headers={"X-Correlation-ID": str(result.event.correlation_id)},
        )

    @application.get(
        "/api/v1/shipments/{tracking_id}",
        response_model=ShipmentRecord,
        responses={
            status.HTTP_404_NOT_FOUND: {"model": ErrorResponse},
            status.HTTP_503_SERVICE_UNAVAILABLE: {"model": ErrorResponse},
        },
        tags=["shipments"],
    )
    async def get_shipment(
        tracking_id: str,
        repo_dep: ShipmentRepository = Depends(get_repository),
    ) -> ShipmentRecord | JSONResponse:
        try:
            cleaned_tracking = validate_tracking_id(tracking_id)
        except ValueError as exc:
            return JSONResponse(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                content=ErrorResponse(detail=str(exc), error_code="INVALID_INPUT").model_dump(),
            )
        return await repo_dep.get_shipment(cleaned_tracking)

    @application.get(
        "/api/v1/shipments/{tracking_id}/events",
        response_model=ShipmentEventsResponse,
        responses={
            status.HTTP_404_NOT_FOUND: {"model": ErrorResponse},
            status.HTTP_503_SERVICE_UNAVAILABLE: {"model": ErrorResponse},
        },
        tags=["shipments"],
    )
    async def get_shipment_events(
        tracking_id: str,
        repo_dep: ShipmentRepository = Depends(get_repository),
    ) -> ShipmentEventsResponse | JSONResponse:
        try:
            cleaned_tracking = validate_tracking_id(tracking_id)
        except ValueError as exc:
            return JSONResponse(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                content=ErrorResponse(detail=str(exc), error_code="INVALID_INPUT").model_dump(),
            )
        return await repo_dep.get_shipment_events(cleaned_tracking)

    return application


def _build_default_app() -> FastAPI:
    try:
        return create_app()
    except ConfigurationError:
        raise SystemExit(1) from None


app = _build_default_app()
