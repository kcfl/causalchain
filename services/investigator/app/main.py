"""FastAPI entrypoint for the CausalChain read-only investigator service."""

from __future__ import annotations

import json
import logging
import re
import sys
from datetime import UTC, datetime

from fastapi import Depends, FastAPI, Request, status
from fastapi.responses import JSONResponse
from pydantic import ValidationError

from app.config import Settings
from app.evidence_tool import TrackingEvidenceTool
from app.investigator import TrackingInvestigator
from app.investigator_v2 import TrackingInvestigatorV2
from app.llm_client import (
    ChatCompletionsClient,
    InvalidModelOutputError,
    InvestigationTimeoutError,
    LLMClient,
    ModelUnavailableError,
)
from app.schemas import (
    ErrorResponse,
    InvestigationReport,
    InvestigationRequest,
    LiveResponse,
    ReadyResponse,
)
from app.schemas_v2 import InvestigationReportV2

_RESERVED_LOG_ATTRS = frozenset(logging.makeLogRecord({}).__dict__.keys())
_SAFE_REASON_RE = re.compile(r"^[a-z0-9_.:[\]-]{1,80}$")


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


class ConfigurationError(RuntimeError):
    """Raised when environment-backed settings fail validation."""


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
        logging.getLogger("causalchain.investigator").error(
            "config_validation_failed",
            extra={"issues": issues},
        )
        summary = ", ".join(f"{item['loc']} ({item['type']})" for item in issues)
        raise ConfigurationError(f"Invalid configuration: {summary}") from None


def _build_llm_clients(cfg: Settings) -> list[LLMClient]:
    primary = ChatCompletionsClient(
        provider=cfg.llm_provider,
        base_url=cfg.llm_base_url,
        model=cfg.llm_model,
        api_key=cfg.llm_api_key.get_secret_value(),
        timeout_seconds=cfg.llm_timeout_seconds,
        max_tokens=cfg.llm_max_tokens,
        disable_thinking=cfg.llm_disable_thinking,
        json_mode=cfg.llm_json_mode,
    )
    fallback = ChatCompletionsClient(
        provider=cfg.fallback_llm_provider,
        base_url=cfg.fallback_llm_base_url,
        model=cfg.fallback_llm_model,
        api_key=cfg.fallback_llm_api_key.get_secret_value(),
        timeout_seconds=cfg.llm_timeout_seconds,
        max_tokens=cfg.llm_max_tokens,
        disable_thinking=cfg.llm_disable_thinking,
        json_mode=cfg.llm_json_mode,
    )
    clients: list[LLMClient] = []
    if primary.is_configured:
        clients.append(primary)
    if fallback.is_configured:
        clients.append(fallback)
    return clients


def _sanitize_reason(exc: Exception) -> str:
    raw = str(exc).strip()
    return raw if _SAFE_REASON_RE.match(raw) else "validation_failed"


def get_settings(request: Request) -> Settings:
    return request.app.state.settings


def get_evidence_tool(request: Request) -> TrackingEvidenceTool:
    return request.app.state.evidence_tool


def get_investigator(request: Request) -> TrackingInvestigator:
    return request.app.state.investigator


def get_investigator_v2(request: Request) -> TrackingInvestigatorV2:
    return request.app.state.investigator_v2


def create_app(
    settings: Settings | None = None,
    evidence_tool: TrackingEvidenceTool | None = None,
    llm_client: LLMClient | None = None,
    llm_clients: list[LLMClient] | None = None,
    investigator_v2: TrackingInvestigatorV2 | None = None,
) -> FastAPI:
    cfg = settings or _load_settings()
    _configure_logging(cfg.log_level)

    tool = evidence_tool or TrackingEvidenceTool(
        cfg.evidence_api_url,
        timeout_seconds=cfg.evidence_timeout_seconds,
    )
    if llm_clients is not None:
        clients = list(llm_clients)
    elif llm_client is not None:
        clients = [llm_client]
    else:
        clients = _build_llm_clients(cfg)

    investigator = TrackingInvestigator(
        evidence_tool=tool,
        llm_clients=clients,
        max_tool_rounds=cfg.max_tool_rounds,
        total_timeout_seconds=cfg.total_timeout_seconds,
        primary_timeout_seconds=cfg.primary_timeout_seconds,
    )
    inv_v2 = investigator_v2 or TrackingInvestigatorV2(
        evidence_tool=tool,
        llm_clients=clients,
        max_tool_rounds=cfg.max_tool_rounds,
        total_timeout_seconds=cfg.total_timeout_seconds,
        primary_timeout_seconds=cfg.primary_timeout_seconds,
    )

    application = FastAPI(
        title="CausalChain Read-Only Investigator",
        version=cfg.app_version,
        description=(
            "Read-only incident investigation service backed by the tracking evidence and "
            "pipeline health APIs. Zero database or Redis credentials; execution_allowed=false."
        ),
    )
    application.state.settings = cfg
    application.state.evidence_tool = tool
    application.state.llm_clients = clients
    application.state.investigator = investigator
    application.state.investigator_v2 = inv_v2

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
        request: Request,
        tool_dep: TrackingEvidenceTool = Depends(get_evidence_tool),
    ) -> JSONResponse:
        ev_ok = await tool_dep.check_reachable()
        llm_ok = request.app.state.investigator.has_configured_model
        ready = ev_ok and llm_ok
        body = ReadyResponse(
            status="ready" if ready else "not_ready",
            evidence_api="healthy" if ev_ok else "unhealthy",
            llm_configured=llm_ok,
        )
        code = status.HTTP_200_OK if ready else status.HTTP_503_SERVICE_UNAVAILABLE
        return JSONResponse(status_code=code, content=body.model_dump(mode="json"))

    @application.post(
        "/api/v1/investigations",
        response_model=InvestigationReport,
        responses={
            status.HTTP_422_UNPROCESSABLE_CONTENT: {"model": ErrorResponse},
            status.HTTP_502_BAD_GATEWAY: {"model": ErrorResponse},
            status.HTTP_503_SERVICE_UNAVAILABLE: {"model": ErrorResponse},
            status.HTTP_504_GATEWAY_TIMEOUT: {"model": ErrorResponse},
        },
        tags=["investigations"],
    )
    async def create_investigation(
        payload: InvestigationRequest,
        inv_dep: TrackingInvestigator = Depends(get_investigator),
    ) -> JSONResponse:
        try:
            report = await inv_dep.investigate(payload)
        except InvestigationTimeoutError:
            return JSONResponse(
                status_code=status.HTTP_504_GATEWAY_TIMEOUT,
                content=ErrorResponse(
                    detail=(
                        f"Investigation exceeded the {inv_dep.total_timeout_seconds:g}s "
                        "total deadline before returning a validated report."
                    ),
                    error_code="INVESTIGATION_TIMEOUT",
                ).model_dump(),
            )
        except ModelUnavailableError:
            return JSONResponse(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                content=ErrorResponse(
                    detail="Investigation model is not configured or temporarily unavailable.",
                    error_code="MODEL_UNAVAILABLE",
                ).model_dump(),
            )
        except InvalidModelOutputError as exc:
            reason = _sanitize_reason(exc)
            return JSONResponse(
                status_code=status.HTTP_502_BAD_GATEWAY,
                content=ErrorResponse(
                    detail=(
                        "Investigation model returned an output that failed "
                        f"evidence checks ({reason})."
                    ),
                    error_code="INVALID_MODEL_OUTPUT",
                ).model_dump(),
            )
        return JSONResponse(status_code=status.HTTP_200_OK, content=report.model_dump(mode="json"))

    @application.post(
        "/api/v2/investigations",
        response_model=InvestigationReportV2,
        responses={
            status.HTTP_422_UNPROCESSABLE_CONTENT: {"model": ErrorResponse},
            status.HTTP_502_BAD_GATEWAY: {"model": ErrorResponse},
            status.HTTP_503_SERVICE_UNAVAILABLE: {"model": ErrorResponse},
            status.HTTP_504_GATEWAY_TIMEOUT: {"model": ErrorResponse},
        },
        tags=["investigations"],
    )
    async def create_investigation_v2(
        payload: InvestigationRequest,
        inv_dep: TrackingInvestigatorV2 = Depends(get_investigator_v2),
    ) -> JSONResponse:
        try:
            report = await inv_dep.investigate(payload)
        except InvestigationTimeoutError:
            return JSONResponse(
                status_code=status.HTTP_504_GATEWAY_TIMEOUT,
                content=ErrorResponse(
                    detail=(
                        f"Investigation exceeded the {inv_dep.total_timeout_seconds:g}s "
                        "total deadline before returning a validated report."
                    ),
                    error_code="INVESTIGATION_TIMEOUT",
                ).model_dump(),
            )
        except ModelUnavailableError:
            return JSONResponse(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                content=ErrorResponse(
                    detail="Investigation model is not configured or temporarily unavailable.",
                    error_code="MODEL_UNAVAILABLE",
                ).model_dump(),
            )
        except InvalidModelOutputError as exc:
            reason = _sanitize_reason(exc)
            return JSONResponse(
                status_code=status.HTTP_502_BAD_GATEWAY,
                content=ErrorResponse(
                    detail=(
                        "Investigation model returned an output that failed "
                        f"evidence checks ({reason})."
                    ),
                    error_code="INVALID_MODEL_OUTPUT",
                ).model_dump(),
            )
        return JSONResponse(status_code=status.HTTP_200_OK, content=report.model_dump(mode="json"))

    return application


def _build_default_app() -> FastAPI:
    try:
        return create_app()
    except ConfigurationError:
        raise SystemExit(1) from None


app = _build_default_app()
