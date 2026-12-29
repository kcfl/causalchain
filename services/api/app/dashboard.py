"""Read-only shipment picker and pipeline counters for the live dashboard."""

from __future__ import annotations

import asyncio

import asyncpg
from pydantic import BaseModel, Field
from redis.exceptions import RedisError

from app.health import DependencyManager
from app.tracking import EventType, TrackingUnavailableError


class RecentShipment(BaseModel):
    tracking_id: str
    origin_facility: str
    destination_facility: str
    current_status: EventType
    current_facility: str
    last_sequence: int = Field(ge=0)
    projected: bool
    accepted_sequence: int = Field(ge=1)
    accepted_status: EventType


class RecentShipments(BaseModel):
    shipments: list[RecentShipment]


class PipelineStats(BaseModel):
    shipments: int = Field(ge=0)
    shipment_events: int = Field(ge=0)
    outbox_pending: int = Field(ge=0)
    outbox_failed: int = Field(ge=0)
    tracking_projections: int = Field(ge=0)
    tracking_events: int = Field(ge=0)
    stream_length: int | None = Field(ge=0)


class DashboardRepository:
    def __init__(
        self, dependencies: DependencyManager, timeout_seconds: float, stream_name: str
    ) -> None:
        self._deps = dependencies
        self._timeout = timeout_seconds
        self._stream_name = stream_name

    async def _read(self, sql: str, *args: int) -> list[asyncpg.Record]:
        try:
            pool = await self._deps.get_pg_pool()
            if pool is None:
                raise TrackingUnavailableError("unavailable")
            async with pool.acquire(timeout=self._timeout) as conn:
                async with conn.transaction(readonly=True):
                    return await conn.fetch(sql, *args, timeout=self._timeout)
        except TimeoutError:
            raise TrackingUnavailableError("timeout") from None
        except (asyncpg.PostgresError, OSError):
            raise TrackingUnavailableError("unavailable") from None

    async def recent_shipments(self, limit: int) -> RecentShipments:
        # Never present the newest accepted scan as a projected one. Until the first
        # projection exists, show only the initial scan with projected=false.
        rows = await self._read(
            """
            WITH recent AS (
                SELECT id, tracking_id, origin_facility, destination_facility, created_at
                FROM shipments ORDER BY created_at DESC, id DESC LIMIT $1
            )
            SELECT s.tracking_id, s.origin_facility, s.destination_facility,
                   COALESCE(p.current_status, initial.event_type) AS current_status,
                   COALESCE(p.current_facility, initial.facility_id) AS current_facility,
                   COALESCE(p.last_sequence, 0) AS last_sequence,
                   p.shipment_id IS NOT NULL AS projected,
                   accepted.sequence AS accepted_sequence, accepted.event_type AS accepted_status
            FROM recent s
            JOIN shipment_events initial ON initial.shipment_id = s.id AND initial.sequence = 1
            JOIN LATERAL (
                SELECT sequence, event_type FROM shipment_events
                WHERE shipment_id = s.id ORDER BY sequence DESC LIMIT 1
            ) accepted ON true
            LEFT JOIN tracking_projections p ON p.shipment_id = s.id
            ORDER BY s.created_at DESC, s.id DESC
            """,
            limit,
        )
        return RecentShipments(shipments=[RecentShipment(**row) for row in rows])

    async def pipeline_stats(self) -> PipelineStats:
        # One statement gives all PostgreSQL counts the same snapshot.
        rows = await self._read(
            """
            SELECT (SELECT COUNT(*) FROM shipments) AS shipments,
                   (SELECT COUNT(*) FROM shipment_events) AS shipment_events,
                   COUNT(*) FILTER (WHERE status = 'PENDING') AS outbox_pending,
                   COUNT(*) FILTER (WHERE status = 'FAILED') AS outbox_failed,
                   (SELECT COUNT(*) FROM tracking_projections) AS tracking_projections,
                   (SELECT COUNT(*) FROM tracking_events) AS tracking_events
            FROM shipment_outbox
            """
        )
        length = None
        try:
            client = await self._deps.get_redis_client()
            if client is not None:
                length = await asyncio.wait_for(client.xlen(self._stream_name), self._timeout)
        except (RedisError, OSError, TimeoutError):
            # Missing telemetry must stay distinct from a measured empty stream.
            length = None
        return PipelineStats(**rows[0], stream_length=length)
