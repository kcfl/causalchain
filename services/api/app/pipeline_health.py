"""Read-only pipeline and worker-health evidence models and repository."""

from __future__ import annotations

import asyncio
import json
import logging
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any, Literal, Protocol

import asyncpg
from pydantic import BaseModel, ConfigDict, Field
from redis.exceptions import ResponseError

from app.health import DependencyManager
from app.tracking import TrackingUnavailableError
from app.tracking_evidence import RedisGroupError, _decode_key, _optional_nonneg_int

logger = logging.getLogger("causalchain.pipeline_health")

ProbeStatus = Literal["healthy", "unhealthy", "unavailable"]
ProbeError = Literal["not_configured", "timeout", "unreachable", "http_503", "unavailable"]


class OutboxBacklogEvidence(BaseModel):
    model_config = ConfigDict(extra="forbid")

    pending_count: int = Field(ge=0)
    oldest_pending_age_seconds: float | None = Field(default=None, ge=0.0)
    failed_count: int = Field(ge=0)


class ProjectionFreshnessEvidence(BaseModel):
    model_config = ConfigDict(extra="forbid")

    total_shipments: int = Field(ge=0)
    projected_shipments: int = Field(ge=0)
    latest_projected_at: datetime | None = None


class RedisConsumerDetail(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str
    pending: int | None = Field(default=None, ge=0)
    idle_ms: int | None = Field(default=None, ge=0)


class RedisPipelineGroupEvidence(BaseModel):
    model_config = ConfigDict(extra="forbid")

    scope: Literal["consumer_group_wide"] = "consumer_group_wide"
    status: Literal["available", "unavailable"]
    stream: str
    consumer_group: str
    pending_entries: int | None = Field(default=None, ge=0)
    lag: int | None = Field(default=None, ge=0)
    consumers: int | None = Field(default=None, ge=0)
    consumer_details: list[RedisConsumerDetail] = Field(default_factory=list)
    error: RedisGroupError | None = None


class ComponentProbeEvidence(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: ProbeStatus
    http_status: int | None = None
    latency_ms: float | None = Field(default=None, ge=0.0)
    error: ProbeError | None = None
    last_projected_at: datetime | None = None
    last_published_at: datetime | None = None
    failures_total: int | None = Field(default=None, ge=0)
    last_error_category: str | None = None


class PipelineHealthResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    observed_at: datetime
    outbox: OutboxBacklogEvidence
    projections: ProjectionFreshnessEvidence
    redis_consumer_group: RedisPipelineGroupEvidence
    worker_probe: ComponentProbeEvidence
    publisher_probe: ComponentProbeEvidence


class PipelineHealthReader(Protocol):
    async def get_health(self) -> PipelineHealthResponse: ...


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(
        self,
        req: urllib.request.Request,
        fp: Any,
        code: int,
        msg: str,
        headers: Any,
        newurl: str,
    ) -> None:
        return None


def _parse_iso_utc(raw: object) -> datetime | None:
    if not isinstance(raw, str) or not raw.strip():
        return None
    norm = raw.replace("Z", "+00:00") if raw.endswith("Z") else raw
    try:
        parsed = datetime.fromisoformat(norm)
    except ValueError:
        return None
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        return None
    return parsed.astimezone(UTC)


def _fetch_json_sync(url: str, timeout_seconds: float) -> tuple[int, dict[str, Any]]:
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError("invalid_probe_url")
    opener = urllib.request.build_opener(_NoRedirectHandler())
    req = urllib.request.Request(url, headers={"Accept": "application/json"}, method="GET")  # noqa: S310
    try:
        with opener.open(req, timeout=timeout_seconds) as resp:  # noqa: S310
            code = int(resp.status)
            raw_body = resp.read(65536)
    except urllib.error.HTTPError as exc:
        code = int(exc.code)
        raw_body = exc.read(65536)
    try:
        data = json.loads(raw_body.decode("utf-8"))
    except ValueError:
        data = {}
    return code, data if isinstance(data, dict) else {}


def _sanitize_category(raw: object) -> str | None:
    if not isinstance(raw, str):
        return None
    cleaned = raw.strip()
    if not cleaned:
        return None
    return cleaned[:64]


def _safe_nonneg_int(raw: object) -> int | None:
    if isinstance(raw, bool) or not isinstance(raw, int):
        return None
    return raw if raw >= 0 else None


class PipelineHealthRepository:
    """Collects independent read-only pipeline, Redis, and worker/publisher health evidence."""

    def __init__(
        self,
        dependencies: DependencyManager,
        *,
        timeout_seconds: float,
        stream_name: str,
        consumer_group: str,
        worker_health_url: str = "",
        publisher_health_url: str = "",
        http_getter: Callable[[str, float], tuple[int, dict[str, Any]]] | None = None,
    ) -> None:
        self._deps = dependencies
        self._timeout = timeout_seconds
        self._stream_name = stream_name
        self._consumer_group = consumer_group
        self._worker_url = worker_health_url.strip().rstrip("/")
        self._publisher_url = publisher_health_url.strip().rstrip("/")
        self._http_getter = http_getter or _fetch_json_sync

    async def _read_pg_summary(self) -> tuple[OutboxBacklogEvidence, ProjectionFreshnessEvidence]:
        try:
            pool = await self._deps.get_pg_pool()
            if pool is None:
                raise TrackingUnavailableError("unavailable")
            async with pool.acquire(timeout=self._timeout) as conn:
                async with conn.transaction(isolation="repeatable_read", readonly=True):
                    outbox_row = await conn.fetchrow(
                        """
                        SELECT
                            COUNT(*) FILTER (WHERE status = 'PENDING')::bigint AS pending_count,
                            COUNT(*) FILTER (WHERE status = 'FAILED')::bigint AS failed_count,
                            EXTRACT(
                                EPOCH FROM (
                                    NOW() - MIN(created_at) FILTER (WHERE status = 'PENDING')
                                )
                            ) AS oldest_pending_age_seconds
                        FROM shipment_outbox
                        """,
                        timeout=self._timeout,
                    )
                    proj_row = await conn.fetchrow(
                        """
                        SELECT
                            (SELECT COUNT(*)::bigint FROM shipments) AS total_shipments,
                            COUNT(*)::bigint AS projected_shipments,
                            MAX(last_projected_at) AS latest_projected_at
                        FROM tracking_projections
                        """,
                        timeout=self._timeout,
                    )
        except TrackingUnavailableError:
            raise
        except TimeoutError:
            logger.warning("pipeline_health_pg_timeout")
            raise TrackingUnavailableError("timeout") from None
        except (asyncpg.PostgresError, OSError) as exc:
            logger.warning("pipeline_health_pg_failed", extra={"error_type": type(exc).__name__})
            raise TrackingUnavailableError("unavailable") from None

        oldest_raw = outbox_row["oldest_pending_age_seconds"] if outbox_row is not None else None
        outbox = OutboxBacklogEvidence(
            pending_count=int(outbox_row["pending_count"]) if outbox_row is not None else 0,
            oldest_pending_age_seconds=(
                round(max(0.0, float(oldest_raw)), 3) if oldest_raw is not None else None
            ),
            failed_count=int(outbox_row["failed_count"]) if outbox_row is not None else 0,
        )
        latest_proj = proj_row["latest_projected_at"] if proj_row is not None else None
        projections = ProjectionFreshnessEvidence(
            total_shipments=int(proj_row["total_shipments"]) if proj_row is not None else 0,
            projected_shipments=int(proj_row["projected_shipments"]) if proj_row is not None else 0,
            latest_projected_at=(latest_proj.astimezone(UTC) if latest_proj is not None else None),
        )
        return outbox, projections

    async def _read_redis_details(self) -> RedisPipelineGroupEvidence:
        try:
            client = await self._deps.get_redis_client()
            if client is None:
                return RedisPipelineGroupEvidence(
                    status="unavailable",
                    stream=self._stream_name,
                    consumer_group=self._consumer_group,
                    error="not_configured",
                )
            groups = await asyncio.wait_for(
                client.xinfo_groups(self._stream_name),
                timeout=self._timeout,
            )
            matched: dict[str, Any] | None = None
            for raw_group in groups:
                norm = {_decode_key(k): v for k, v in raw_group.items()}
                if _decode_key(norm.get("name", "")) == self._consumer_group:
                    matched = norm
                    break
            if matched is None:
                return RedisPipelineGroupEvidence(
                    status="unavailable",
                    stream=self._stream_name,
                    consumer_group=self._consumer_group,
                    error="group_not_found",
                )
            details: list[RedisConsumerDetail] = []
            try:
                raw_consumers = await asyncio.wait_for(
                    client.xinfo_consumers(self._stream_name, self._consumer_group),
                    timeout=self._timeout,
                )
                for item in raw_consumers:
                    cnorm = {_decode_key(k): v for k, v in item.items()}
                    cname = _decode_key(cnorm.get("name", "")).strip()
                    if cname:
                        details.append(
                            RedisConsumerDetail(
                                name=cname[:128],
                                pending=_optional_nonneg_int(cnorm.get("pending")),
                                idle_ms=_optional_nonneg_int(cnorm.get("idle")),
                            )
                        )
            except (TimeoutError, ResponseError, OSError):
                # Consumer-level detail is best-effort; keep group-wide counts.
                details = []
            return RedisPipelineGroupEvidence(
                status="available",
                stream=self._stream_name,
                consumer_group=self._consumer_group,
                pending_entries=_optional_nonneg_int(matched.get("pending")),
                lag=_optional_nonneg_int(matched.get("lag")),
                consumers=_optional_nonneg_int(matched.get("consumers")),
                consumer_details=details,
                error=None,
            )
        except TimeoutError:
            return RedisPipelineGroupEvidence(
                status="unavailable",
                stream=self._stream_name,
                consumer_group=self._consumer_group,
                error="timeout",
            )
        except ResponseError as exc:
            err: RedisGroupError = (
                "group_not_found" if "no such key" in str(exc).lower() else "unavailable"
            )
            return RedisPipelineGroupEvidence(
                status="unavailable",
                stream=self._stream_name,
                consumer_group=self._consumer_group,
                error=err,
            )
        except Exception as exc:
            logger.warning(
                "pipeline_health_redis_failed",
                extra={"error_type": type(exc).__name__},
            )
            return RedisPipelineGroupEvidence(
                status="unavailable",
                stream=self._stream_name,
                consumer_group=self._consumer_group,
                error="unavailable",
            )

    async def _probe_component(
        self,
        base_url: str,
        *,
        kind: Literal["worker", "publisher"],
    ) -> ComponentProbeEvidence:
        if not base_url:
            return ComponentProbeEvidence(status="unavailable", error="not_configured")
        started = time.monotonic()
        try:
            code, ready_body = await asyncio.wait_for(
                asyncio.to_thread(self._http_getter, f"{base_url}/health/ready", self._timeout),
                timeout=self._timeout + 0.5,
            )
        except TimeoutError:
            return ComponentProbeEvidence(status="unavailable", error="timeout")
        except urllib.error.URLError as exc:
            err: ProbeError = "timeout" if isinstance(exc.reason, TimeoutError) else "unreachable"
            return ComponentProbeEvidence(status="unavailable", error=err)
        except ValueError:
            return ComponentProbeEvidence(status="unavailable", error="unavailable")
        except OSError:
            return ComponentProbeEvidence(status="unavailable", error="unreachable")
        except Exception:
            return ComponentProbeEvidence(status="unavailable", error="unavailable")

        latency_ms = round((time.monotonic() - started) * 1000.0, 2)
        if code == 503:
            probe_status: ProbeStatus = "unhealthy"
            probe_err: ProbeError | None = "http_503"
        elif code == 200 and ready_body.get("status") == "ready":
            probe_status = "healthy"
            probe_err = None
        else:
            probe_status = "unavailable"
            probe_err = "unavailable"

        metrics: dict[str, Any] = {}
        try:
            mcode, mbody = await asyncio.wait_for(
                asyncio.to_thread(self._http_getter, f"{base_url}/metrics", self._timeout),
                timeout=self._timeout + 0.5,
            )
            if mcode == 200:
                metrics = mbody
        except Exception:
            metrics = {}

        if kind == "worker":
            return ComponentProbeEvidence(
                status=probe_status,
                http_status=code,
                latency_ms=latency_ms,
                error=probe_err,
                last_projected_at=_parse_iso_utc(metrics.get("last_projected_at")),
                failures_total=_safe_nonneg_int(metrics.get("projection_failures_total")),
                last_error_category=_sanitize_category(metrics.get("last_error_category")),
            )
        return ComponentProbeEvidence(
            status=probe_status,
            http_status=code,
            latency_ms=latency_ms,
            error=probe_err,
            last_published_at=_parse_iso_utc(metrics.get("last_publish_success_at")),
            failures_total=_safe_nonneg_int(metrics.get("publish_failures_total")),
            last_error_category=_sanitize_category(metrics.get("last_error_category")),
        )

    async def get_health(self) -> PipelineHealthResponse:
        outbox, projections = await self._read_pg_summary()
        redis_group, worker_probe, publisher_probe = await asyncio.gather(
            self._read_redis_details(),
            self._probe_component(self._worker_url, kind="worker"),
            self._probe_component(self._publisher_url, kind="publisher"),
        )
        return PipelineHealthResponse(
            observed_at=datetime.now(UTC),
            outbox=outbox,
            projections=projections,
            redis_consumer_group=redis_group,
            worker_probe=worker_probe,
            publisher_probe=publisher_probe,
        )
