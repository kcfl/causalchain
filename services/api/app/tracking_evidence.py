"""Read-only tracking pipeline evidence models and repository for operators."""

from __future__ import annotations

import asyncio
import logging
from datetime import UTC, datetime
from typing import Literal, Protocol
from uuid import UUID

import asyncpg
from pydantic import BaseModel, ConfigDict, Field
from redis.exceptions import ResponseError

from app.health import DependencyManager
from app.tracking import EventType, TrackingUnavailableError

logger = logging.getLogger("causalchain.evidence")

OutboxStatus = Literal["PENDING", "PUBLISHED", "FAILED"]
RedisGroupError = Literal["not_configured", "timeout", "group_not_found", "unavailable"]


class OutboxEvidence(BaseModel):
    model_config = ConfigDict(extra="forbid")

    outbox_id: UUID
    status: OutboxStatus
    created_at: datetime
    published_at: datetime | None = None
    attempt_count: int = Field(ge=0)
    stream_message_id: str | None = None
    last_error: str | None = None


class AcceptedEventEvidence(BaseModel):
    model_config = ConfigDict(extra="forbid")

    event_id: UUID
    sequence: int = Field(ge=1)
    event_type: EventType
    facility_id: str
    correlation_id: UUID
    occurred_at: datetime
    ingested_at: datetime
    outbox: OutboxEvidence | None = None


class ProjectionEvidence(BaseModel):
    model_config = ConfigDict(extra="forbid")

    event_id: UUID
    sequence: int = Field(ge=1)
    event_type: EventType
    facility_id: str
    correlation_id: UUID
    occurred_at: datetime
    ingested_at: datetime
    projected_at: datetime


class EvidenceComparison(BaseModel):
    model_config = ConfigDict(extra="forbid")

    accepted_sequence: int | None = Field(default=None, ge=1)
    projected_sequence: int | None = Field(default=None, ge=1)
    projection_lag_events: int | None = Field(default=None, ge=0)
    projection_caught_up: bool | None = None


class RedisConsumerGroupEvidence(BaseModel):
    """Group-wide Redis Streams measurement (NOT specific to this shipment)."""

    model_config = ConfigDict(extra="forbid")

    scope: Literal["consumer_group_wide"] = "consumer_group_wide"
    status: Literal["available", "unavailable"]
    stream: str
    consumer_group: str
    pending_entries: int | None = Field(default=None, ge=0)
    lag: int | None = Field(default=None, ge=0)
    consumers: int | None = Field(default=None, ge=0)
    error: RedisGroupError | None = None


class TrackingEvidenceResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tracking_id: str
    shipment_id: UUID
    observed_at: datetime
    accepted: AcceptedEventEvidence | None = None
    projection: ProjectionEvidence | None = None
    comparison: EvidenceComparison
    redis_consumer_group: RedisConsumerGroupEvidence


class TrackingEvidenceReader(Protocol):
    async def get_evidence(self, tracking_id: str) -> TrackingEvidenceResponse | None: ...


def _to_utc(value: datetime) -> datetime:
    return value.astimezone(UTC)


def _decode_key(value: object) -> str:
    return value.decode("utf-8") if isinstance(value, bytes) else str(value)


def _optional_nonneg_int(value: object) -> int | None:
    if value is None:
        return None
    parsed = int(value)
    return parsed if parsed >= 0 else None


class TrackingEvidenceRepository:
    """Strictly read-only operator evidence across ingestion, outbox, projection, and Redis."""

    def __init__(
        self,
        dependencies: DependencyManager,
        *,
        timeout_seconds: float,
        stream_name: str,
        consumer_group: str,
    ) -> None:
        self._deps = dependencies
        self._timeout = timeout_seconds
        self._stream_name = stream_name
        self._consumer_group = consumer_group

    async def _read_redis_group(self) -> RedisConsumerGroupEvidence:
        try:
            client = await self._deps.get_redis_client()
            if client is None:
                return RedisConsumerGroupEvidence(
                    status="unavailable",
                    stream=self._stream_name,
                    consumer_group=self._consumer_group,
                    error="not_configured",
                )
            groups = await asyncio.wait_for(
                client.xinfo_groups(self._stream_name),
                timeout=self._timeout,
            )
            for raw_group in groups:
                norm = {_decode_key(k): v for k, v in raw_group.items()}
                if _decode_key(norm.get("name", "")) == self._consumer_group:
                    return RedisConsumerGroupEvidence(
                        status="available",
                        stream=self._stream_name,
                        consumer_group=self._consumer_group,
                        pending_entries=_optional_nonneg_int(norm.get("pending")),
                        lag=_optional_nonneg_int(norm.get("lag")),
                        consumers=_optional_nonneg_int(norm.get("consumers")),
                        error=None,
                    )
            return RedisConsumerGroupEvidence(
                status="unavailable",
                stream=self._stream_name,
                consumer_group=self._consumer_group,
                error="group_not_found",
            )
        except TimeoutError:
            logger.warning(
                "evidence_redis_timeout",
                extra={"stream": self._stream_name, "error_type": "TimeoutError"},
            )
            return RedisConsumerGroupEvidence(
                status="unavailable",
                stream=self._stream_name,
                consumer_group=self._consumer_group,
                error="timeout",
            )
        except ResponseError as exc:
            err_code: RedisGroupError = (
                "group_not_found" if "no such key" in str(exc).lower() else "unavailable"
            )
            logger.warning(
                "evidence_redis_response_error",
                extra={"stream": self._stream_name, "error_type": err_code},
            )
            return RedisConsumerGroupEvidence(
                status="unavailable",
                stream=self._stream_name,
                consumer_group=self._consumer_group,
                error=err_code,
            )
        except Exception as exc:
            logger.warning(
                "evidence_redis_failed",
                extra={"stream": self._stream_name, "error_type": type(exc).__name__},
            )
            return RedisConsumerGroupEvidence(
                status="unavailable",
                stream=self._stream_name,
                consumer_group=self._consumer_group,
                error="unavailable",
            )

    async def get_evidence(self, tracking_id: str) -> TrackingEvidenceResponse | None:
        try:
            pool = await self._deps.get_pg_pool()
            if pool is None:
                raise TrackingUnavailableError("unavailable")

            async with pool.acquire(timeout=self._timeout) as conn:
                async with conn.transaction(isolation="repeatable_read", readonly=True):
                    shipment = await conn.fetchrow(
                        "SELECT id, tracking_id FROM shipments WHERE tracking_id = $1",
                        tracking_id,
                        timeout=self._timeout,
                    )
                    if shipment is None:
                        return None

                    shipment_id: UUID = shipment["id"]
                    accepted_row = await conn.fetchrow(
                        """
                        SELECT e.id AS event_id, e.sequence, e.event_type, e.facility_id,
                               e.correlation_id, e.occurred_at, e.ingested_at,
                               o.id AS outbox_id, o.status AS outbox_status,
                               o.created_at AS outbox_created_at,
                               o.published_at AS outbox_published_at,
                               o.attempt_count AS outbox_attempt_count,
                               o.stream_message_id AS outbox_stream_message_id,
                               o.last_error AS outbox_last_error
                        FROM shipment_events e
                        LEFT JOIN shipment_outbox o ON o.event_id = e.id
                        WHERE e.shipment_id = $1
                        ORDER BY e.sequence DESC
                        LIMIT 1
                        """,
                        shipment_id,
                        timeout=self._timeout,
                    )
                    proj_summary = await conn.fetchrow(
                        "SELECT last_sequence FROM tracking_projections WHERE shipment_id = $1",
                        shipment_id,
                        timeout=self._timeout,
                    )
                    proj_row = None
                    if proj_summary is not None:
                        proj_row = await conn.fetchrow(
                            """
                            SELECT te.event_id, te.sequence, te.event_type, te.facility_id,
                                   te.correlation_id, te.occurred_at, te.ingested_at,
                                   te.projected_at
                            FROM tracking_events te
                            WHERE te.shipment_id = $1 AND te.sequence = $2
                            """,
                            shipment_id,
                            int(proj_summary["last_sequence"]),
                            timeout=self._timeout,
                        )
                        if proj_row is None:
                            logger.error(
                                "evidence_projection_inconsistent",
                                extra={"tracking_id": tracking_id},
                            )
                            raise TrackingUnavailableError("unavailable")
        except TrackingUnavailableError:
            raise
        except TimeoutError:
            logger.warning(
                "evidence_pg_timeout",
                extra={"tracking_id": tracking_id, "error_type": "TimeoutError"},
            )
            raise TrackingUnavailableError("timeout") from None
        except (asyncpg.PostgresError, OSError) as exc:
            logger.warning(
                "evidence_pg_failed",
                extra={"tracking_id": tracking_id, "error_type": type(exc).__name__},
            )
            raise TrackingUnavailableError("unavailable") from None

        accepted: AcceptedEventEvidence | None = None
        if accepted_row is not None:
            outbox: OutboxEvidence | None = None
            if accepted_row["outbox_id"] is not None:
                outbox = OutboxEvidence(
                    outbox_id=accepted_row["outbox_id"],
                    status=accepted_row["outbox_status"],
                    created_at=_to_utc(accepted_row["outbox_created_at"]),
                    published_at=(
                        _to_utc(accepted_row["outbox_published_at"])
                        if accepted_row["outbox_published_at"] is not None
                        else None
                    ),
                    attempt_count=int(accepted_row["outbox_attempt_count"]),
                    stream_message_id=accepted_row["outbox_stream_message_id"],
                    last_error=accepted_row["outbox_last_error"],
                )
            accepted = AcceptedEventEvidence(
                event_id=accepted_row["event_id"],
                sequence=int(accepted_row["sequence"]),
                event_type=accepted_row["event_type"],
                facility_id=accepted_row["facility_id"],
                correlation_id=accepted_row["correlation_id"],
                occurred_at=_to_utc(accepted_row["occurred_at"]),
                ingested_at=_to_utc(accepted_row["ingested_at"]),
                outbox=outbox,
            )

        projection: ProjectionEvidence | None = None
        if proj_row is not None:
            projection = ProjectionEvidence(
                event_id=proj_row["event_id"],
                sequence=int(proj_row["sequence"]),
                event_type=proj_row["event_type"],
                facility_id=proj_row["facility_id"],
                correlation_id=proj_row["correlation_id"],
                occurred_at=_to_utc(proj_row["occurred_at"]),
                ingested_at=_to_utc(proj_row["ingested_at"]),
                projected_at=_to_utc(proj_row["projected_at"]),
            )

        accepted_seq = accepted.sequence if accepted is not None else None
        projected_seq = projection.sequence if projection is not None else None
        lag_events: int | None = None
        caught_up: bool | None = None
        if accepted is not None:
            if projection is None:
                lag_events = accepted.sequence
                caught_up = False
            elif projection.sequence > accepted.sequence:
                logger.error(
                    "evidence_projection_inconsistent",
                    extra={"tracking_id": tracking_id, "reason": "projected_ahead_of_accepted"},
                )
                raise TrackingUnavailableError("unavailable")
            elif projection.sequence == accepted.sequence:
                if projection.event_id != accepted.event_id:
                    logger.error(
                        "evidence_projection_inconsistent",
                        extra={"tracking_id": tracking_id, "reason": "event_id_mismatch"},
                    )
                    raise TrackingUnavailableError("unavailable")
                lag_events = 0
                caught_up = True
            else:
                lag_events = accepted.sequence - projection.sequence
                caught_up = False

        redis_group = await self._read_redis_group()

        return TrackingEvidenceResponse(
            tracking_id=shipment["tracking_id"],
            shipment_id=shipment_id,
            observed_at=datetime.now(UTC),
            accepted=accepted,
            projection=projection,
            comparison=EvidenceComparison(
                accepted_sequence=accepted_seq,
                projected_sequence=projected_seq,
                projection_lag_events=lag_events,
                projection_caught_up=caught_up,
            ),
            redis_consumer_group=redis_group,
        )
