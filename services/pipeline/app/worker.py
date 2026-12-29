"""Tracking projection worker: Redis Streams consumer group -> PostgreSQL projections."""

from __future__ import annotations

import asyncio
import logging
import signal
from datetime import UTC, datetime

import asyncpg
from redis.asyncio import Redis
from redis.exceptions import ResponseError

from app.config import ConfigurationError, PipelineSettings, load_settings
from app.http_status import StatusServer
from app.logging_utils import configure_logging
from app.streams import StreamEvent, classify_redis_error, ensure_consumer_group

logger = logging.getLogger("causalchain.worker")

_LOCK_SQL = "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))"

_INSERT_TRACKING_EVENT_SQL = """
INSERT INTO tracking_events (
    event_id, shipment_id, sequence, event_type, facility_id,
    correlation_id, schema_version, occurred_at, ingested_at, projected_at
)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
RETURNING projected_at
"""

_INSERT_PENDING_EVENT_SQL = """
INSERT INTO tracking_pending_events (
    event_id, shipment_id, tracking_id, sequence, event_type, facility_id,
    correlation_id, schema_version, occurred_at, ingested_at
)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
ON CONFLICT (event_id) DO NOTHING
"""

_UPSERT_PROJECTION_SQL = """
INSERT INTO tracking_projections (
    shipment_id, tracking_id, origin_facility, destination_facility,
    current_status, current_facility, last_sequence,
    last_event_at, last_ingested_at, last_projected_at
)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
ON CONFLICT (shipment_id) DO UPDATE
SET current_status = EXCLUDED.current_status,
    current_facility = EXCLUDED.current_facility,
    last_sequence = EXCLUDED.last_sequence,
    last_event_at = EXCLUDED.last_event_at,
    last_ingested_at = EXCLUDED.last_ingested_at,
    last_projected_at = EXCLUDED.last_projected_at
WHERE tracking_projections.last_sequence < EXCLUDED.last_sequence
"""


class TrackingWorker:
    """Consumes Redis Stream entries and maintains contiguous, idempotent projections."""

    def __init__(
        self,
        settings: PipelineSettings,
        pg_pool: asyncpg.Pool,
        redis_client: Redis,
    ) -> None:
        self._cfg = settings
        self._pg = pg_pool
        self._redis = redis_client
        self._consumer_name = settings.resolved_consumer_name()
        self.projected_total = 0
        self.projection_failures_total = 0
        self.duplicate_deliveries_total = 0
        self.sequence_gaps_detected_total = 0
        self.reclaimed_messages_total = 0
        self.latency_count = 0
        self.latency_sum_ms = 0.0
        self.latency_last_ms: float | None = None
        self.latency_max_ms: float | None = None
        self.last_projected_at: datetime | None = None
        self.last_error_category: str | None = None
        self._own_pending_cursor: str | bytes | None = "0"
        self._claim_cursor: str | bytes = "0-0"

    async def _ack(self, message_id: str) -> None:
        await asyncio.wait_for(
            self._redis.xack(self._cfg.stream_name, self._cfg.consumer_group, message_id),
            timeout=self._cfg.redis_timeout_seconds,
        )

    async def project_event(self, event: StreamEvent) -> tuple[str, int, list[float]]:
        """Atomically project an event, buffer future gaps, or skip exact duplicates.

        Returns (outcome, projected_count, latencies_ms) where outcome is one of:
        'projected', 'buffered', 'duplicate', 'conflict', 'missing_shipment'.
        """
        async with self._pg.acquire(timeout=self._cfg.db_timeout_seconds) as conn:
            async with conn.transaction():
                await conn.execute(
                    _LOCK_SQL,
                    f"tracking:{event.shipment_id}",
                    timeout=self._cfg.db_timeout_seconds,
                )

                # Idempotency: exact event_id already projected or buffered.
                if await conn.fetchval(
                    "SELECT 1 FROM tracking_events WHERE event_id = $1",
                    event.event_id,
                    timeout=self._cfg.db_timeout_seconds,
                ):
                    return "duplicate", 0, []

                if await conn.fetchval(
                    "SELECT 1 FROM tracking_pending_events WHERE event_id = $1",
                    event.event_id,
                    timeout=self._cfg.db_timeout_seconds,
                ):
                    return "duplicate", 0, []

                shipment = await conn.fetchrow(
                    "SELECT tracking_id, origin_facility, destination_facility "
                    "FROM shipments WHERE id = $1",
                    event.shipment_id,
                    timeout=self._cfg.db_timeout_seconds,
                )
                if shipment is None:
                    return "missing_shipment", 0, []

                current_row = await conn.fetchrow(
                    "SELECT last_sequence FROM tracking_projections WHERE shipment_id = $1",
                    event.shipment_id,
                    timeout=self._cfg.db_timeout_seconds,
                )
                expected_seq = 1 if current_row is None else int(current_row["last_sequence"]) + 1

                if event.sequence < expected_seq:
                    # Different event_id claiming an already-projected sequence: refuse regression.
                    return "conflict", 0, []

                if event.sequence > expected_seq:
                    # Sequence gap: buffer durably without advancing projection state.
                    seq_owner = await conn.fetchval(
                        "SELECT event_id FROM tracking_pending_events "
                        "WHERE shipment_id = $1 AND sequence = $2",
                        event.shipment_id,
                        event.sequence,
                        timeout=self._cfg.db_timeout_seconds,
                    )
                    if seq_owner is not None and seq_owner != event.event_id:
                        return "conflict", 0, []
                    await conn.execute(
                        _INSERT_PENDING_EVENT_SQL,
                        event.event_id,
                        event.shipment_id,
                        event.tracking_id,
                        event.sequence,
                        event.event_type,
                        event.facility_id,
                        event.correlation_id,
                        event.schema_version,
                        event.occurred_at,
                        event.ingested_at,
                        timeout=self._cfg.db_timeout_seconds,
                    )
                    logger.warning(
                        "sequence_gap_detected",
                        extra={
                            "event_id": str(event.event_id),
                            "shipment_id": str(event.shipment_id),
                            "tracking_id": event.tracking_id,
                            "expected_sequence": expected_seq,
                            "received_sequence": event.sequence,
                            "correlation_id": str(event.correlation_id),
                        },
                    )
                    return "buffered", 0, []

                # Exact next contiguous sequence: insert and drain contiguous buffered events.
                projected_at: datetime = await conn.fetchval(
                    _INSERT_TRACKING_EVENT_SQL,
                    event.event_id,
                    event.shipment_id,
                    event.sequence,
                    event.event_type,
                    event.facility_id,
                    event.correlation_id,
                    event.schema_version,
                    event.occurred_at,
                    event.ingested_at,
                    timeout=self._cfg.db_timeout_seconds,
                )
                latencies = [
                    round(max(0.0, (projected_at - event.ingested_at).total_seconds() * 1000.0), 2)
                ]
                tip_status = event.event_type
                tip_facility = event.facility_id
                tip_sequence = event.sequence
                tip_occurred_at = event.occurred_at
                tip_ingested_at = event.ingested_at
                tip_projected_at = projected_at
                projected_count = 1
                next_seq = event.sequence + 1

                buffered_rows = await conn.fetch(
                    """
                    SELECT event_id, sequence, event_type, facility_id,
                           correlation_id, schema_version, occurred_at, ingested_at
                    FROM tracking_pending_events
                    WHERE shipment_id = $1
                    ORDER BY sequence ASC
                    """,
                    event.shipment_id,
                    timeout=self._cfg.db_timeout_seconds,
                )
                drained_ids = []
                for brow in buffered_rows:
                    bseq = int(brow["sequence"])
                    if bseq != next_seq:
                        break
                    b_projected_at: datetime = await conn.fetchval(
                        _INSERT_TRACKING_EVENT_SQL,
                        brow["event_id"],
                        event.shipment_id,
                        bseq,
                        brow["event_type"],
                        brow["facility_id"],
                        brow["correlation_id"],
                        int(brow["schema_version"]),
                        brow["occurred_at"],
                        brow["ingested_at"],
                        timeout=self._cfg.db_timeout_seconds,
                    )
                    drained_ids.append(brow["event_id"])
                    latencies.append(
                        round(
                            max(
                                0.0,
                                (b_projected_at - brow["ingested_at"]).total_seconds() * 1000.0,
                            ),
                            2,
                        )
                    )
                    tip_status = brow["event_type"]
                    tip_facility = brow["facility_id"]
                    tip_sequence = bseq
                    tip_occurred_at = brow["occurred_at"]
                    tip_ingested_at = brow["ingested_at"]
                    tip_projected_at = b_projected_at
                    projected_count += 1
                    next_seq += 1

                if drained_ids:
                    await conn.execute(
                        "DELETE FROM tracking_pending_events WHERE event_id = ANY($1::uuid[])",
                        drained_ids,
                        timeout=self._cfg.db_timeout_seconds,
                    )

                await conn.execute(
                    _UPSERT_PROJECTION_SQL,
                    event.shipment_id,
                    shipment["tracking_id"],
                    shipment["origin_facility"],
                    shipment["destination_facility"],
                    tip_status,
                    tip_facility,
                    tip_sequence,
                    tip_occurred_at,
                    tip_ingested_at,
                    tip_projected_at,
                    timeout=self._cfg.db_timeout_seconds,
                )
                return "projected", projected_count, latencies

    def _record_latencies(self, latencies_ms: list[float]) -> None:
        for val in latencies_ms:
            self.latency_count += 1
            self.latency_sum_ms += val
            self.latency_last_ms = val
            if self.latency_max_ms is None or val > self.latency_max_ms:
                self.latency_max_ms = val

    async def _handle_entry(
        self,
        message_id: str | bytes,
        fields: dict[str | bytes, str | bytes],
        *,
        reclaimed: bool = False,
    ) -> bool:
        msg_id = message_id.decode("utf-8") if isinstance(message_id, bytes) else str(message_id)
        if reclaimed:
            self.reclaimed_messages_total += 1
        try:
            event = StreamEvent.from_stream_fields(fields)
        except Exception:
            self.projection_failures_total += 1
            self.last_error_category = "malformed_stream_event"
            logger.error(
                "malformed_stream_event",
                extra={"stream_message_id": msg_id, "error_category": "malformed_stream_event"},
            )
            return False

        try:
            outcome, count, latencies = await self.project_event(event)
        except Exception as exc:
            self.projection_failures_total += 1
            self.last_error_category = type(exc).__name__
            logger.warning(
                "projection_failed",
                extra={
                    "stream_message_id": msg_id,
                    "event_id": str(event.event_id),
                    "shipment_id": str(event.shipment_id),
                    "tracking_id": event.tracking_id,
                    "sequence": event.sequence,
                    "correlation_id": str(event.correlation_id),
                    "error_category": type(exc).__name__,
                },
            )
            return False

        if outcome in ("conflict", "missing_shipment"):
            self.projection_failures_total += 1
            self.last_error_category = outcome
            logger.error(
                "projection_integrity_refused",
                extra={
                    "stream_message_id": msg_id,
                    "event_id": str(event.event_id),
                    "shipment_id": str(event.shipment_id),
                    "tracking_id": event.tracking_id,
                    "sequence": event.sequence,
                    "correlation_id": str(event.correlation_id),
                    "error_category": outcome,
                },
            )
            return False

        # Acknowledge ONLY after PostgreSQL commit succeeded.
        await self._ack(msg_id)
        self.last_error_category = None
        if outcome == "duplicate":
            self.duplicate_deliveries_total += 1
            logger.info(
                "duplicate_event_skipped",
                extra={
                    "stream_message_id": msg_id,
                    "event_id": str(event.event_id),
                    "shipment_id": str(event.shipment_id),
                    "tracking_id": event.tracking_id,
                    "sequence": event.sequence,
                    "correlation_id": str(event.correlation_id),
                },
            )
        elif outcome == "buffered":
            self.sequence_gaps_detected_total += 1
        else:
            self.projected_total += count
            self.last_projected_at = datetime.now(UTC)
            self._record_latencies(latencies)
            logger.info(
                "event_projected",
                extra={
                    "stream_message_id": msg_id,
                    "event_id": str(event.event_id),
                    "shipment_id": str(event.shipment_id),
                    "tracking_id": event.tracking_id,
                    "sequence": event.sequence,
                    "event_type": event.event_type,
                    "correlation_id": str(event.correlation_id),
                    "projected_count": count,
                    "reclaimed": reclaimed,
                    "ingestion_to_projection_ms": latencies[0] if latencies else None,
                },
            )
        return True

    async def process_once(self, *, block_ms: int | None = None) -> int:
        """Ensure group, drain own pending entries once, reclaim idle entries, and read new."""
        await asyncio.wait_for(
            ensure_consumer_group(
                self._redis,
                self._cfg.stream_name,
                self._cfg.consumer_group,
            ),
            timeout=self._cfg.redis_timeout_seconds,
        )

        handled = 0

        # 1. On startup, drain this consumer's own pending messages ('0').
        if self._own_pending_cursor is not None:
            own = await asyncio.wait_for(
                self._redis.xreadgroup(
                    groupname=self._cfg.consumer_group,
                    consumername=self._consumer_name,
                    streams={self._cfg.stream_name: self._own_pending_cursor},
                    count=self._cfg.batch_size,
                ),
                timeout=self._cfg.redis_timeout_seconds,
            )
            entries = own[0][1] if own and own[0][1] else []
            for msg_id, fields in entries:
                if await self._handle_entry(msg_id, fields, reclaimed=True):
                    handled += 1
            # Failed entries stay pending. Revisit them via idle reclaim, not a hot loop.
            self._own_pending_cursor = entries[-1][0] if entries else None

        # 2. Reclaim abandoned pending entries from crashed/stopped consumers.
        claim_resp = await asyncio.wait_for(
            self._redis.xautoclaim(
                name=self._cfg.stream_name,
                groupname=self._cfg.consumer_group,
                consumername=self._consumer_name,
                min_idle_time=self._cfg.claim_idle_ms,
                start_id=self._claim_cursor,
                count=self._cfg.batch_size,
            ),
            timeout=self._cfg.redis_timeout_seconds,
        )
        # Redis can return an empty page with more pending entries left to scan.
        self._claim_cursor = claim_resp[0]
        claimed_entries = claim_resp[1]
        for msg_id, fields in claimed_entries:
            if await self._handle_entry(msg_id, fields, reclaimed=True):
                handled += 1

        # 3. Read new entries ('>').
        wait_ms = self._cfg.block_ms if block_ms is None else block_ms
        read_timeout = self._cfg.redis_timeout_seconds + (wait_ms / 1000.0)
        new_resp = await asyncio.wait_for(
            self._redis.xreadgroup(
                groupname=self._cfg.consumer_group,
                consumername=self._consumer_name,
                streams={self._cfg.stream_name: ">"},
                count=self._cfg.batch_size,
                block=wait_ms,
            ),
            timeout=read_timeout,
        )
        new_entries = new_resp[0][1] if new_resp and new_resp[0][1] else []
        for msg_id, fields in new_entries:
            if await self._handle_entry(msg_id, fields, reclaimed=False):
                handled += 1

        return handled

    async def check_ready(self) -> tuple[bool, dict[str, object]]:
        pg_ok = False
        redis_ok = False
        try:
            async with self._pg.acquire(timeout=self._cfg.db_timeout_seconds) as conn:
                await conn.fetchval("SELECT 1", timeout=self._cfg.db_timeout_seconds)
            pg_ok = True
        except Exception as exc:
            logger.debug("worker_pg_ready_failed", extra={"error_category": type(exc).__name__})
        try:
            redis_ok = bool(
                await asyncio.wait_for(
                    self._redis.ping(),
                    timeout=self._cfg.redis_timeout_seconds,
                )
            )
        except Exception as exc:
            logger.debug(
                "worker_redis_ready_failed",
                extra={"error_category": classify_redis_error(exc)},
            )
        ready = pg_ok and redis_ok
        return ready, {
            "status": "ready" if ready else "not_ready",
            "service": self._cfg.service_name,
            "postgres": "healthy" if pg_ok else "unhealthy",
            "redis": "healthy" if redis_ok else "unhealthy",
        }

    async def collect_metrics(self) -> dict[str, object]:
        pending_entries: int | None = None
        stream_length: int | None = None
        buffered_gaps: int | None = None
        try:
            summary = await asyncio.wait_for(
                self._redis.xpending(self._cfg.stream_name, self._cfg.consumer_group),
                timeout=self._cfg.redis_timeout_seconds,
            )
            if isinstance(summary, dict) and "pending" in summary:
                pending_entries = int(summary["pending"])
            stream_length = int(
                await asyncio.wait_for(
                    self._redis.xlen(self._cfg.stream_name),
                    timeout=self._cfg.redis_timeout_seconds,
                )
            )
        except Exception as exc:
            logger.debug(
                "worker_redis_metrics_failed",
                extra={"error_category": classify_redis_error(exc)},
            )
        try:
            async with self._pg.acquire(timeout=self._cfg.db_timeout_seconds) as conn:
                buffered_gaps = int(
                    await conn.fetchval(
                        "SELECT count(*) FROM tracking_pending_events",
                        timeout=self._cfg.db_timeout_seconds,
                    )
                )
        except Exception as exc:
            logger.debug(
                "worker_pg_metrics_failed",
                extra={"error_category": type(exc).__name__},
            )
        avg_ms = (
            round(self.latency_sum_ms / self.latency_count, 2) if self.latency_count > 0 else None
        )
        return {
            "service": self._cfg.service_name,
            "consumer_name": self._consumer_name,
            "stream": self._cfg.stream_name,
            "consumer_group": self._cfg.consumer_group,
            "redis_consumer_pending_entries": pending_entries,
            "redis_stream_length": stream_length,
            "projected_total": self.projected_total,
            "projection_failures_total": self.projection_failures_total,
            "duplicate_deliveries_total": self.duplicate_deliveries_total,
            "sequence_gaps_detected_total": self.sequence_gaps_detected_total,
            "buffered_sequence_gaps_count": buffered_gaps,
            "reclaimed_messages_total": self.reclaimed_messages_total,
            "ingestion_to_projection_latency_ms": {
                "count": self.latency_count,
                "last_ms": self.latency_last_ms,
                "avg_ms": avg_ms,
                "max_ms": self.latency_max_ms,
            },
            "last_projected_at": (
                self.last_projected_at.isoformat() if self.last_projected_at else None
            ),
            "last_error_category": self.last_error_category,
        }


async def _run() -> None:
    cfg = load_settings("causalchain-tracking-worker")
    configure_logging(cfg.service_name, cfg.log_level)
    pg_pool = await asyncpg.create_pool(
        host=cfg.postgres_host,
        port=cfg.postgres_port,
        database=cfg.postgres_db,
        user=cfg.postgres_user,
        password=cfg.postgres_password.get_secret_value(),
        min_size=cfg.db_pool_min_size,
        max_size=cfg.db_pool_max_size,
        timeout=cfg.db_timeout_seconds,
        command_timeout=cfg.db_timeout_seconds,
    )
    redis_client = Redis.from_url(
        cfg.redis_url.get_secret_value(),
        socket_connect_timeout=cfg.redis_timeout_seconds,
        socket_timeout=cfg.redis_timeout_seconds + (cfg.block_ms / 1000.0) + 1.0,
        health_check_interval=0,
    )
    worker = TrackingWorker(cfg, pg_pool, redis_client)
    status_server = StatusServer(
        service_name=cfg.service_name,
        host=cfg.metrics_host,
        port=cfg.metrics_port,
        check_ready=worker.check_ready,
        collect_metrics=worker.collect_metrics,
    )
    stop_event = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, stop_event.set)
        except NotImplementedError:
            pass

    await status_server.start()
    logger.info(
        "worker_started",
        extra={
            "consumer_name": cfg.resolved_consumer_name(),
            "stream": cfg.stream_name,
            "consumer_group": cfg.consumer_group,
            "metrics_port": cfg.metrics_port,
        },
    )
    try:
        while not stop_event.is_set():
            try:
                await worker.process_once()
            except ResponseError as exc:
                category = classify_redis_error(exc)
                worker.last_error_category = category
                logger.warning("worker_redis_error", extra={"error_category": category})
                try:
                    await asyncio.wait_for(stop_event.wait(), timeout=cfg.backoff_base_seconds)
                except TimeoutError:
                    pass
            except Exception as exc:
                category = classify_redis_error(exc)
                worker.last_error_category = category
                logger.warning("worker_loop_error", extra={"error_category": type(exc).__name__})
                try:
                    await asyncio.wait_for(stop_event.wait(), timeout=cfg.backoff_base_seconds)
                except TimeoutError:
                    pass
    finally:
        logger.info("worker_stopping")
        await status_server.close()
        await asyncio.wait_for(redis_client.aclose(), timeout=cfg.redis_timeout_seconds)
        await asyncio.wait_for(pg_pool.close(), timeout=cfg.db_timeout_seconds)


def main() -> None:
    try:
        asyncio.run(_run())
    except ConfigurationError:
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
