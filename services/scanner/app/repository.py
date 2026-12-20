"""Transactional PostgreSQL repository for shipment ingestion and outbox writes."""

from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime
from uuid import UUID, uuid4

import asyncpg

from app.db import DatabaseManager, DatabaseUnavailableError
from app.events import (
    EVENT_SCHEMA_VERSION,
    EventType,
    canonical_request_hash,
    is_transition_allowed,
)
from app.models import (
    AppendEventRequest,
    CreateShipmentRequest,
    EventCreatedResponse,
    EventRecord,
    OutboxRecord,
    ShipmentCreatedResponse,
    ShipmentEventsResponse,
    ShipmentRecord,
)

_TRANSIENT_DB_ERRORS = (
    TimeoutError,
    OSError,
    asyncpg.PostgresConnectionError,
    asyncpg.InterfaceError,
    asyncpg.TooManyConnectionsError,
)


class ConflictError(Exception):
    """Raised on idempotency mismatch, duplicate tracking_id, or invalid transition."""

    def __init__(self, error_code: str, message: str) -> None:
        super().__init__(message)
        self.error_code = error_code
        self.message = message


class NotFoundError(Exception):
    """Raised when a shipment cannot be found."""


def _row_to_event(row: asyncpg.Record) -> EventRecord:
    return EventRecord(
        id=row["id"],
        shipment_id=row["shipment_id"],
        sequence=row["sequence"],
        event_type=EventType(row["event_type"]),
        facility_id=row["facility_id"],
        occurred_at=row["occurred_at"],
        ingested_at=row["ingested_at"],
        correlation_id=row["correlation_id"],
        idempotency_key=row["idempotency_key"],
        schema_version=row["schema_version"],
    )


def _row_to_outbox(row: asyncpg.Record) -> OutboxRecord:
    return OutboxRecord(
        id=row["id"],
        event_id=row["event_id"],
        status=row["status"],
        created_at=row["created_at"],
        published_at=row["published_at"],
        attempt_count=row["attempt_count"],
    )


def _parse_metadata(raw: object) -> dict[str, object]:
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str):
        parsed = json.loads(raw)
        if isinstance(parsed, dict):
            return parsed
    return {}


class ShipmentRepository:
    """Atomic, idempotent PostgreSQL operations using parameterized SQL."""

    def __init__(self, db: DatabaseManager, timeout_seconds: float) -> None:
        self._db = db
        self._timeout = timeout_seconds

    async def _run_db_error_guard(self, exc: Exception) -> None:
        if isinstance(exc, (TimeoutError,)):
            raise DatabaseUnavailableError("timeout") from None
        if isinstance(
            exc,
            (
                OSError,
                asyncpg.PostgresConnectionError,
                asyncpg.InterfaceError,
                asyncpg.TooManyConnectionsError,
            ),
        ):
            raise DatabaseUnavailableError("unavailable") from None
        raise exc

    async def _fetch_created_replay(
        self,
        pool: asyncpg.Pool,
        *,
        idempotency_key: str,
        request_hash: str,
    ) -> ShipmentCreatedResponse:
        async with pool.acquire(timeout=self._timeout) as conn:
            shipment_row = await conn.fetchrow(
                """
                SELECT id, tracking_id, origin_facility, destination_facility,
                       schema_version, created_at, metadata, request_hash
                FROM shipments
                WHERE idempotency_key = $1
                """,
                idempotency_key,
                timeout=self._timeout,
            )
            if shipment_row is None:
                raise ConflictError(
                    "TRACKING_ID_EXISTS",
                    "A shipment with this tracking_id already exists.",
                )
            if shipment_row["request_hash"] != request_hash:
                raise ConflictError(
                    "IDEMPOTENCY_CONFLICT",
                    "Idempotency-Key was already used with a different request payload.",
                )
            event_row = await conn.fetchrow(
                """
                SELECT id, shipment_id, sequence, event_type, facility_id, occurred_at,
                       ingested_at, correlation_id, idempotency_key, schema_version
                FROM shipment_events
                WHERE shipment_id = $1 AND sequence = 1
                """,
                shipment_row["id"],
                timeout=self._timeout,
            )
            if event_row is None:
                raise DatabaseUnavailableError("unavailable")
            outbox_row = await conn.fetchrow(
                """
                SELECT id, event_id, status, created_at, published_at, attempt_count
                FROM shipment_outbox
                WHERE event_id = $1
                """,
                event_row["id"],
                timeout=self._timeout,
            )
            latest_row = await conn.fetchrow(
                """
                SELECT event_type, sequence
                FROM shipment_events
                WHERE shipment_id = $1
                ORDER BY sequence DESC
                LIMIT 1
                """,
                shipment_row["id"],
                timeout=self._timeout,
            )
            if outbox_row is None or latest_row is None:
                raise DatabaseUnavailableError("unavailable")
            return ShipmentCreatedResponse(
                replayed=True,
                shipment=ShipmentRecord(
                    id=shipment_row["id"],
                    tracking_id=shipment_row["tracking_id"],
                    origin_facility=shipment_row["origin_facility"],
                    destination_facility=shipment_row["destination_facility"],
                    schema_version=shipment_row["schema_version"],
                    created_at=shipment_row["created_at"],
                    metadata=_parse_metadata(shipment_row["metadata"]),
                    current_state=EventType(latest_row["event_type"]),
                    last_sequence=latest_row["sequence"],
                ),
                initial_event=_row_to_event(event_row),
                outbox=_row_to_outbox(outbox_row),
            )

    async def create_shipment(
        self,
        req: CreateShipmentRequest,
        *,
        idempotency_key: str,
        correlation_id: UUID,
    ) -> ShipmentCreatedResponse:
        # Exclude defaulted occurred_at from hash when caller omitted it so retries stay identical.
        occurred_key = req.occurred_at.isoformat() if req.occurred_at is not None else None
        request_hash = canonical_request_hash(
            {
                "tracking_id": req.tracking_id,
                "origin_facility": req.origin_facility,
                "destination_facility": req.destination_facility,
                "occurred_at": occurred_key,
                "metadata": req.metadata,
            }
        )
        now = datetime.now(UTC)
        occurred_at = req.occurred_at or now
        shipment_id = uuid4()
        event_id = uuid4()
        outbox_id = uuid4()
        metadata_json = json.dumps(req.metadata, sort_keys=True, separators=(",", ":"))

        pool = await self._db.require_pool()
        try:
            async with pool.acquire(timeout=self._timeout) as conn:
                async with conn.transaction():
                    await conn.execute(
                        """
                        INSERT INTO shipments (
                            id, tracking_id, origin_facility, destination_facility,
                            idempotency_key, request_hash, schema_version, created_at, metadata
                        )
                        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
                        """,
                        shipment_id,
                        req.tracking_id,
                        req.origin_facility,
                        req.destination_facility,
                        idempotency_key,
                        request_hash,
                        EVENT_SCHEMA_VERSION,
                        now,
                        metadata_json,
                        timeout=self._timeout,
                    )
                    await conn.execute(
                        """
                        INSERT INTO shipment_events (
                            id, shipment_id, sequence, event_type, facility_id,
                            occurred_at, ingested_at, correlation_id,
                            idempotency_key, request_hash, schema_version
                        )
                        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
                        """,
                        event_id,
                        shipment_id,
                        1,
                        EventType.SHIPMENT_CREATED.value,
                        req.origin_facility,
                        occurred_at,
                        now,
                        correlation_id,
                        idempotency_key,
                        request_hash,
                        EVENT_SCHEMA_VERSION,
                        timeout=self._timeout,
                    )
                    await conn.execute(
                        """
                        INSERT INTO shipment_outbox (
                            id, event_id, status, created_at, published_at, attempt_count
                        )
                        VALUES ($1, $2, 'PENDING', $3, NULL, 0)
                        """,
                        outbox_id,
                        event_id,
                        now,
                        timeout=self._timeout,
                    )
        except asyncpg.UniqueViolationError:
            try:
                return await self._fetch_created_replay(
                    pool,
                    idempotency_key=idempotency_key,
                    request_hash=request_hash,
                )
            except _TRANSIENT_DB_ERRORS as replay_exc:
                await self._run_db_error_guard(replay_exc)
        except _TRANSIENT_DB_ERRORS as e:
            await self._run_db_error_guard(e)

        return ShipmentCreatedResponse(
            replayed=False,
            shipment=ShipmentRecord(
                id=shipment_id,
                tracking_id=req.tracking_id,
                origin_facility=req.origin_facility,
                destination_facility=req.destination_facility,
                schema_version=EVENT_SCHEMA_VERSION,
                created_at=now,
                metadata=req.metadata,
                current_state=EventType.SHIPMENT_CREATED,
                last_sequence=1,
            ),
            initial_event=EventRecord(
                id=event_id,
                shipment_id=shipment_id,
                sequence=1,
                event_type=EventType.SHIPMENT_CREATED,
                facility_id=req.origin_facility,
                occurred_at=occurred_at,
                ingested_at=now,
                correlation_id=correlation_id,
                idempotency_key=idempotency_key,
                schema_version=EVENT_SCHEMA_VERSION,
            ),
            outbox=OutboxRecord(
                id=outbox_id,
                event_id=event_id,
                status="PENDING",
                created_at=now,
                published_at=None,
                attempt_count=0,
            ),
        )

    async def append_event(
        self,
        tracking_id: str,
        req: AppendEventRequest,
        *,
        idempotency_key: str,
        correlation_id: UUID,
    ) -> EventCreatedResponse:
        request_hash = canonical_request_hash(
            {
                "tracking_id": tracking_id,
                "event_type": req.event_type.value,
                "facility_id": req.facility_id,
                "occurred_at": req.occurred_at.isoformat(),
                "schema_version": req.schema_version,
            }
        )
        now = datetime.now(UTC)
        event_id = uuid4()
        outbox_id = uuid4()

        pool = await self._db.require_pool()
        try:
            async with pool.acquire(timeout=self._timeout) as conn:
                async with conn.transaction():
                    # Per-shipment advisory lock avoids granting UPDATE on shipments.
                    await conn.execute(
                        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
                        f"shipment:{tracking_id}",
                        timeout=self._timeout,
                    )
                    shipment_row = await conn.fetchrow(
                        "SELECT id FROM shipments WHERE tracking_id = $1",
                        tracking_id,
                        timeout=self._timeout,
                    )
                    if shipment_row is None:
                        raise NotFoundError(tracking_id)
                    shipment_id: UUID = shipment_row["id"]

                    existing_event = await conn.fetchrow(
                        """
                        SELECT id, shipment_id, sequence, event_type, facility_id, occurred_at,
                               ingested_at, correlation_id, idempotency_key,
                               request_hash, schema_version
                        FROM shipment_events
                        WHERE shipment_id = $1 AND idempotency_key = $2
                        """,
                        shipment_id,
                        idempotency_key,
                        timeout=self._timeout,
                    )
                    if existing_event is not None:
                        if existing_event["request_hash"] != request_hash:
                            raise ConflictError(
                                "IDEMPOTENCY_CONFLICT",
                                "Idempotency-Key was already used with a different payload.",
                            )
                        outbox_row = await conn.fetchrow(
                            """
                            SELECT id, event_id, status, created_at, published_at, attempt_count
                            FROM shipment_outbox
                            WHERE event_id = $1
                            """,
                            existing_event["id"],
                            timeout=self._timeout,
                        )
                        if outbox_row is None:
                            raise DatabaseUnavailableError("unavailable")
                        return EventCreatedResponse(
                            replayed=True,
                            tracking_id=tracking_id,
                            event=_row_to_event(existing_event),
                            outbox=_row_to_outbox(outbox_row),
                        )

                    if req.event_type == EventType.SHIPMENT_CREATED:
                        raise ConflictError(
                            "INVALID_TRANSITION",
                            "SHIPMENT_CREATED may only be recorded during shipment creation.",
                        )

                    latest = await conn.fetchrow(
                        """
                        SELECT sequence, event_type
                        FROM shipment_events
                        WHERE shipment_id = $1
                        ORDER BY sequence DESC
                        LIMIT 1
                        """,
                        shipment_id,
                        timeout=self._timeout,
                    )
                    current_state = EventType(latest["event_type"])
                    if not is_transition_allowed(current_state, req.event_type):
                        raise ConflictError(
                            "INVALID_TRANSITION",
                            f"Transition from {current_state.value} to "
                            f"{req.event_type.value} is not permitted.",
                        )
                    next_seq = int(latest["sequence"]) + 1

                    await conn.execute(
                        """
                        INSERT INTO shipment_events (
                            id, shipment_id, sequence, event_type, facility_id,
                            occurred_at, ingested_at, correlation_id,
                            idempotency_key, request_hash, schema_version
                        )
                        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
                        """,
                        event_id,
                        shipment_id,
                        next_seq,
                        req.event_type.value,
                        req.facility_id,
                        req.occurred_at,
                        now,
                        correlation_id,
                        idempotency_key,
                        request_hash,
                        req.schema_version,
                        timeout=self._timeout,
                    )
                    await conn.execute(
                        """
                        INSERT INTO shipment_outbox (
                            id, event_id, status, created_at, published_at, attempt_count
                        )
                        VALUES ($1, $2, 'PENDING', $3, NULL, 0)
                        """,
                        outbox_id,
                        event_id,
                        now,
                        timeout=self._timeout,
                    )
        except _TRANSIENT_DB_ERRORS as e:
            await self._run_db_error_guard(e)

        return EventCreatedResponse(
            replayed=False,
            tracking_id=tracking_id,
            event=EventRecord(
                id=event_id,
                shipment_id=shipment_id,
                sequence=next_seq,
                event_type=req.event_type,
                facility_id=req.facility_id,
                occurred_at=req.occurred_at,
                ingested_at=now,
                correlation_id=correlation_id,
                idempotency_key=idempotency_key,
                schema_version=req.schema_version,
            ),
            outbox=OutboxRecord(
                id=outbox_id,
                event_id=event_id,
                status="PENDING",
                created_at=now,
                published_at=None,
                attempt_count=0,
            ),
        )

    async def get_shipment(self, tracking_id: str) -> ShipmentRecord:
        pool = await self._db.require_pool()
        try:
            async with pool.acquire(timeout=self._timeout) as conn:
                row = await conn.fetchrow(
                    """
                    SELECT s.id, s.tracking_id, s.origin_facility, s.destination_facility,
                           s.schema_version, s.created_at, s.metadata,
                           e.event_type AS current_state, e.sequence AS last_sequence
                    FROM shipments s
                    JOIN LATERAL (
                        SELECT event_type, sequence
                        FROM shipment_events
                        WHERE shipment_id = s.id
                        ORDER BY sequence DESC
                        LIMIT 1
                    ) e ON true
                    WHERE s.tracking_id = $1
                    """,
                    tracking_id,
                    timeout=self._timeout,
                )
        except _TRANSIENT_DB_ERRORS as e:
            await self._run_db_error_guard(e)
        if row is None:
            raise NotFoundError(tracking_id)
        return ShipmentRecord(
            id=row["id"],
            tracking_id=row["tracking_id"],
            origin_facility=row["origin_facility"],
            destination_facility=row["destination_facility"],
            schema_version=row["schema_version"],
            created_at=row["created_at"],
            metadata=_parse_metadata(row["metadata"]),
            current_state=EventType(row["current_state"]),
            last_sequence=row["last_sequence"],
        )

    async def get_shipment_events(self, tracking_id: str) -> ShipmentEventsResponse:
        pool = await self._db.require_pool()
        try:
            async with pool.acquire(timeout=self._timeout) as conn:
                shipment_row = await conn.fetchrow(
                    "SELECT id FROM shipments WHERE tracking_id = $1",
                    tracking_id,
                    timeout=self._timeout,
                )
                if shipment_row is None:
                    raise NotFoundError(tracking_id)
                rows = await asyncio.wait_for(
                    conn.fetch(
                        """
                        SELECT id, shipment_id, sequence, event_type, facility_id, occurred_at,
                               ingested_at, correlation_id, idempotency_key, schema_version
                        FROM shipment_events
                        WHERE shipment_id = $1
                        ORDER BY sequence ASC
                        """,
                        shipment_row["id"],
                        timeout=self._timeout,
                    ),
                    timeout=self._timeout,
                )
        except _TRANSIENT_DB_ERRORS as e:
            await self._run_db_error_guard(e)
        events = [_row_to_event(r) for r in rows]
        return ShipmentEventsResponse(
            tracking_id=tracking_id,
            shipment_id=shipment_row["id"],
            total=len(events),
            events=events,
        )
