"""Read-only tracking projection models and repository for the investigation API."""

from __future__ import annotations

import logging
import re
from datetime import UTC, datetime
from typing import Literal, Protocol
from uuid import UUID

import asyncpg
from pydantic import BaseModel, ConfigDict, Field

from app.health import DependencyManager

logger = logging.getLogger("causalchain.tracking")

_TRACKING_ID_RE = re.compile(r"^[A-Z0-9][A-Z0-9_-]{2,63}$")

EventType = Literal[
    "SHIPMENT_CREATED",
    "PICKED_UP",
    "ARRIVED_AT_FACILITY",
    "DEPARTED_FACILITY",
    "IN_TRANSIT",
    "OUT_FOR_DELIVERY",
    "DELIVERED",
    "DELIVERY_EXCEPTION",
]


def validate_tracking_id(value: str) -> str:
    cleaned = value.strip()
    if not _TRACKING_ID_RE.match(cleaned):
        raise ValueError("tracking_id must match ^[A-Z0-9][A-Z0-9_-]{2,63}$")
    return cleaned


class ErrorResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    detail: str
    error_code: str


class TrackingEventResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    event_id: UUID
    sequence: int = Field(ge=1)
    event_type: EventType
    facility_id: str
    occurred_at: datetime
    projected_at: datetime


class TrackingResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tracking_id: str
    origin_facility: str
    destination_facility: str
    current_status: EventType
    current_facility: str
    last_sequence: int = Field(ge=1)
    last_event_at: datetime
    last_projected_at: datetime
    events: list[TrackingEventResponse] = Field(min_length=1)


class TrackingProcessingResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tracking_id: str
    status: Literal["PROCESSING"] = "PROCESSING"


class TrackingUnavailableError(RuntimeError):
    """Raised when tracking projection data cannot be read cleanly."""


class TrackingReader(Protocol):
    async def get_tracking(
        self, tracking_id: str
    ) -> TrackingResponse | TrackingProcessingResponse | None: ...


def _to_utc(value: datetime) -> datetime:
    return value.astimezone(UTC)


class TrackingRepository:
    """Strictly read-only reader over tracking_projections, tracking_events, and shipments."""

    def __init__(self, dependencies: DependencyManager, timeout_seconds: float) -> None:
        self._deps = dependencies
        self._timeout = timeout_seconds

    async def get_tracking(
        self, tracking_id: str
    ) -> TrackingResponse | TrackingProcessingResponse | None:
        try:
            pool = await self._deps.get_pg_pool()
            if pool is None:
                raise TrackingUnavailableError("unavailable")
            async with pool.acquire(timeout=self._timeout) as conn:
                async with conn.transaction(isolation="repeatable_read", readonly=True):
                    proj = await conn.fetchrow(
                        """
                        SELECT shipment_id, tracking_id, origin_facility, destination_facility,
                               current_status, current_facility, last_sequence,
                               last_event_at, last_projected_at
                        FROM tracking_projections
                        WHERE tracking_id = $1
                        """,
                        tracking_id,
                        timeout=self._timeout,
                    )
                    if proj is None:
                        exists = await conn.fetchval(
                            "SELECT 1 FROM shipments WHERE tracking_id = $1",
                            tracking_id,
                            timeout=self._timeout,
                        )
                        if exists:
                            return TrackingProcessingResponse(
                                tracking_id=tracking_id,
                                status="PROCESSING",
                            )
                        return None

                    event_rows = await conn.fetch(
                        """
                        SELECT event_id, sequence, event_type, facility_id,
                               occurred_at, projected_at
                        FROM tracking_events
                        WHERE shipment_id = $1
                        ORDER BY sequence ASC
                        """,
                        proj["shipment_id"],
                        timeout=self._timeout,
                    )
                if not event_rows:
                    raise TrackingUnavailableError("unavailable")

                events = [
                    TrackingEventResponse(
                        event_id=row["event_id"],
                        sequence=int(row["sequence"]),
                        event_type=row["event_type"],
                        facility_id=row["facility_id"],
                        occurred_at=_to_utc(row["occurred_at"]),
                        projected_at=_to_utc(row["projected_at"]),
                    )
                    for row in event_rows
                ]
                latest = events[-1]
                last_event_at = _to_utc(proj["last_event_at"])
                if (
                    latest.sequence != int(proj["last_sequence"])
                    or latest.event_type != proj["current_status"]
                    or latest.facility_id != proj["current_facility"]
                    or latest.occurred_at != last_event_at
                ):
                    logger.error(
                        "tracking_projection_inconsistent",
                        extra={"tracking_id": tracking_id},
                    )
                    raise TrackingUnavailableError("unavailable")
                return TrackingResponse(
                    tracking_id=proj["tracking_id"],
                    origin_facility=proj["origin_facility"],
                    destination_facility=proj["destination_facility"],
                    current_status=proj["current_status"],
                    current_facility=proj["current_facility"],
                    last_sequence=int(proj["last_sequence"]),
                    last_event_at=last_event_at,
                    last_projected_at=_to_utc(proj["last_projected_at"]),
                    events=events,
                )
        except TrackingUnavailableError:
            raise
        except TimeoutError:
            logger.warning(
                "tracking_read_timeout",
                extra={"tracking_id": tracking_id, "error_type": "TimeoutError"},
            )
            raise TrackingUnavailableError("timeout") from None
        except (asyncpg.PostgresError, OSError) as exc:
            logger.warning(
                "tracking_read_failed",
                extra={"tracking_id": tracking_id, "error_type": type(exc).__name__},
            )
            raise TrackingUnavailableError("unavailable") from None
