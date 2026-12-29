"""Transactional outbox publisher: PostgreSQL shipment_outbox -> Redis Streams."""

from __future__ import annotations

import asyncio
import logging
import signal
from datetime import UTC, datetime
from uuid import UUID

import asyncpg
from redis.asyncio import Redis

from app.config import ConfigurationError, PipelineSettings, load_settings
from app.http_status import StatusServer
from app.logging_utils import configure_logging
from app.streams import StreamEvent, classify_redis_error, ensure_consumer_group

logger = logging.getLogger("causalchain.publisher")

_CLAIM_SQL = """
WITH candidates AS (
    SELECT id
    FROM shipment_outbox
    WHERE status = 'PENDING'
      AND (next_attempt_at IS NULL OR next_attempt_at <= NOW())
      AND (claimed_at IS NULL OR claimed_at < NOW() - make_interval(secs => $2))
    ORDER BY created_at ASC, id ASC
    LIMIT $1
    FOR UPDATE SKIP LOCKED
)
UPDATE shipment_outbox o
SET claimed_at = NOW(),
    claimed_by = $3
FROM candidates c
WHERE o.id = c.id
RETURNING o.id
"""

_LOAD_CLAIMED_SQL = """
SELECT o.id AS outbox_id,
       o.event_id,
       o.attempt_count,
       e.shipment_id,
       s.tracking_id,
       e.sequence,
       e.event_type,
       e.facility_id,
       e.occurred_at,
       e.ingested_at,
       e.correlation_id,
       e.schema_version
FROM shipment_outbox o
JOIN shipment_events e ON e.id = o.event_id
JOIN shipments s ON s.id = e.shipment_id
WHERE o.id = ANY($1::uuid[])
ORDER BY e.occurred_at ASC, e.sequence ASC
"""

_MARK_PUBLISHED_SQL = """
UPDATE shipment_outbox
SET status = 'PUBLISHED',
    published_at = NOW(),
    attempt_count = attempt_count + 1,
    stream_message_id = $2,
    claimed_at = NULL,
    claimed_by = NULL,
    next_attempt_at = NULL,
    last_error = NULL
WHERE id = $1
  AND status = 'PENDING'
"""

_MARK_FAILED_SQL = """
UPDATE shipment_outbox
SET attempt_count = attempt_count + 1,
    claimed_at = NULL,
    claimed_by = NULL,
    next_attempt_at = NOW() + make_interval(secs => $2),
    last_error = $3
WHERE id = $1
  AND status = 'PENDING'
"""

_RECONCILE_CANDIDATES_SQL = """
SELECT o.id AS outbox_id,
       o.event_id,
       o.stream_message_id,
       e.shipment_id,
       s.tracking_id,
       e.sequence,
       e.event_type,
       e.facility_id,
       e.occurred_at,
       e.ingested_at,
       e.correlation_id,
       e.schema_version
FROM shipment_outbox o
JOIN shipment_events e ON e.id = o.event_id
JOIN shipments s ON s.id = e.shipment_id
LEFT JOIN tracking_events te ON te.event_id = o.event_id
LEFT JOIN tracking_pending_events tp ON tp.event_id = o.event_id
WHERE o.status = 'PUBLISHED'
  AND o.published_at < NOW() - make_interval(secs => $1)
  AND te.event_id IS NULL
  AND tp.event_id IS NULL
ORDER BY e.occurred_at ASC, e.sequence ASC
LIMIT $2
"""

_UPDATE_REPLAYED_SQL = """
UPDATE shipment_outbox
SET stream_message_id = $2,
    published_at = NOW(),
    attempt_count = attempt_count + 1,
    last_error = NULL
WHERE id = $1
  AND status = 'PUBLISHED'
"""


def _row_to_stream_event(row: asyncpg.Record, *, replayed: bool = False) -> StreamEvent:
    return StreamEvent(
        event_id=row["event_id"],
        shipment_id=row["shipment_id"],
        tracking_id=row["tracking_id"],
        sequence=int(row["sequence"]),
        event_type=row["event_type"],
        facility_id=row["facility_id"],
        occurred_at=row["occurred_at"],
        ingested_at=row["ingested_at"],
        correlation_id=row["correlation_id"],
        schema_version=int(row["schema_version"]),
        outbox_id=row["outbox_id"],
        replayed=replayed,
    )


def compute_backoff_seconds(attempt_index: int, base: float, maximum: float) -> float:
    # A prolonged outage can leave a row with thousands of attempts.
    delay = base
    for _ in range(attempt_index):
        if delay >= maximum:
            return maximum
        delay *= 2
    return min(delay, maximum)


class OutboxPublisher:
    """Claims pending outbox rows and publishes them at-least-once to Redis Streams."""

    def __init__(
        self,
        settings: PipelineSettings,
        pg_pool: asyncpg.Pool,
        redis_client: Redis,
    ) -> None:
        self._cfg = settings
        self._pg = pg_pool
        self._redis = redis_client
        self._instance_id = settings.resolved_instance_id("publisher")
        self.published_total = 0
        self.publish_failures_total = 0
        self.replayed_missing_total = 0
        self.last_publish_success_at: datetime | None = None
        self.last_error_category: str | None = None

    async def _mark_published(self, outbox_id: UUID, message_id: str) -> None:
        async with self._pg.acquire(timeout=self._cfg.db_timeout_seconds) as conn:
            await conn.execute(
                _MARK_PUBLISHED_SQL,
                outbox_id,
                message_id,
                timeout=self._cfg.db_timeout_seconds,
            )

    async def _mark_failed(self, outbox_id: UUID, attempt_count: int, category: str) -> None:
        backoff = compute_backoff_seconds(
            attempt_count,
            self._cfg.backoff_base_seconds,
            self._cfg.backoff_max_seconds,
        )
        async with self._pg.acquire(timeout=self._cfg.db_timeout_seconds) as conn:
            await conn.execute(
                _MARK_FAILED_SQL,
                outbox_id,
                backoff,
                category,
                timeout=self._cfg.db_timeout_seconds,
            )

    async def publish_once(self) -> int:
        """Claim and publish up to batch_size pending outbox records."""
        rows: list[asyncpg.Record] = []
        async with self._pg.acquire(timeout=self._cfg.db_timeout_seconds) as conn:
            async with conn.transaction():
                claimed = await conn.fetch(
                    _CLAIM_SQL,
                    self._cfg.batch_size,
                    float(self._cfg.claim_lease_seconds),
                    self._instance_id,
                    timeout=self._cfg.db_timeout_seconds,
                )
                if not claimed:
                    return 0
                outbox_ids = [r["id"] for r in claimed]
                rows = await conn.fetch(
                    _LOAD_CLAIMED_SQL,
                    outbox_ids,
                    timeout=self._cfg.db_timeout_seconds,
                )

        published_in_batch = 0
        try:
            await asyncio.wait_for(
                ensure_consumer_group(
                    self._redis,
                    self._cfg.stream_name,
                    self._cfg.consumer_group,
                ),
                timeout=self._cfg.redis_timeout_seconds,
            )
        except Exception as exc:
            category = classify_redis_error(exc)
            self.last_error_category = category
            for row in rows:
                self.publish_failures_total += 1
                await self._mark_failed(row["outbox_id"], int(row["attempt_count"]), category)
            logger.warning(
                "outbox_group_ensure_failed",
                extra={"batch_size": len(rows), "error_category": category},
            )
            return 0

        for row in rows:
            event = _row_to_stream_event(row, replayed=False)
            try:
                msg_id = await asyncio.wait_for(
                    self._redis.xadd(self._cfg.stream_name, event.to_stream_fields()),
                    timeout=self._cfg.redis_timeout_seconds,
                )
                msg_id_str = msg_id.decode("utf-8") if isinstance(msg_id, bytes) else str(msg_id)
            except Exception as exc:
                category = classify_redis_error(exc)
                self.publish_failures_total += 1
                self.last_error_category = category
                await self._mark_failed(event.outbox_id, int(row["attempt_count"]), category)
                logger.warning(
                    "outbox_publish_failed",
                    extra={
                        "outbox_id": str(event.outbox_id),
                        "event_id": str(event.event_id),
                        "shipment_id": str(event.shipment_id),
                        "tracking_id": event.tracking_id,
                        "sequence": event.sequence,
                        "correlation_id": str(event.correlation_id),
                        "error_category": category,
                    },
                )
                continue

            # Only mark PUBLISHED after Redis accepts the entry. If this update fails or
            # crashes, the claim lease expires and the row is safely re-published later.
            await self._mark_published(event.outbox_id, msg_id_str)
            self.published_total += 1
            self.last_publish_success_at = datetime.now(UTC)
            self.last_error_category = None
            published_in_batch += 1
            logger.info(
                "outbox_published",
                extra={
                    "outbox_id": str(event.outbox_id),
                    "event_id": str(event.event_id),
                    "shipment_id": str(event.shipment_id),
                    "tracking_id": event.tracking_id,
                    "sequence": event.sequence,
                    "event_type": event.event_type,
                    "correlation_id": str(event.correlation_id),
                    "stream": self._cfg.stream_name,
                    "stream_message_id": msg_id_str,
                },
            )
        return published_in_batch

    async def reconcile_missing_from_stream(self) -> int:
        """Replay authoritative PUBLISHED events missing from Redis (e.g. after data loss)."""
        async with self._pg.acquire(timeout=self._cfg.db_timeout_seconds) as conn:
            rows = await conn.fetch(
                _RECONCILE_CANDIDATES_SQL,
                float(self._cfg.reconcile_min_age_seconds),
                self._cfg.reconcile_batch_size,
                timeout=self._cfg.db_timeout_seconds,
            )
        if not rows:
            return 0

        await asyncio.wait_for(
            ensure_consumer_group(
                self._redis,
                self._cfg.stream_name,
                self._cfg.consumer_group,
            ),
            timeout=self._cfg.redis_timeout_seconds,
        )

        replayed = 0
        for row in rows:
            expected_id = str(row["event_id"])
            stored_msg_id = row["stream_message_id"]
            if stored_msg_id:
                existing = await asyncio.wait_for(
                    self._redis.xrange(
                        self._cfg.stream_name,
                        min=stored_msg_id,
                        max=stored_msg_id,
                        count=1,
                    ),
                    timeout=self._cfg.redis_timeout_seconds,
                )
                if existing:
                    _, raw_fields = existing[0]
                    raw_eid = raw_fields.get(b"event_id", raw_fields.get("event_id"))
                    eid_val = raw_eid.decode("utf-8") if isinstance(raw_eid, bytes) else raw_eid
                    if eid_val == expected_id:
                        continue

            event = _row_to_stream_event(row, replayed=True)
            msg_id = await asyncio.wait_for(
                self._redis.xadd(self._cfg.stream_name, event.to_stream_fields()),
                timeout=self._cfg.redis_timeout_seconds,
            )
            msg_id_str = msg_id.decode("utf-8") if isinstance(msg_id, bytes) else str(msg_id)
            async with self._pg.acquire(timeout=self._cfg.db_timeout_seconds) as conn:
                await conn.execute(
                    _UPDATE_REPLAYED_SQL,
                    event.outbox_id,
                    msg_id_str,
                    timeout=self._cfg.db_timeout_seconds,
                )
            self.replayed_missing_total += 1
            self.last_publish_success_at = datetime.now(UTC)
            replayed += 1
            logger.warning(
                "outbox_replayed_missing_from_stream",
                extra={
                    "outbox_id": str(event.outbox_id),
                    "event_id": str(event.event_id),
                    "shipment_id": str(event.shipment_id),
                    "tracking_id": event.tracking_id,
                    "sequence": event.sequence,
                    "correlation_id": str(event.correlation_id),
                    "stream_message_id": msg_id_str,
                },
            )
        return replayed

    async def check_ready(self) -> tuple[bool, dict[str, object]]:
        pg_ok = False
        redis_ok = False
        try:
            async with self._pg.acquire(timeout=self._cfg.db_timeout_seconds) as conn:
                await conn.fetchval("SELECT 1", timeout=self._cfg.db_timeout_seconds)
            pg_ok = True
        except Exception as exc:
            logger.debug("publisher_pg_ready_failed", extra={"error_category": type(exc).__name__})
        try:
            redis_ok = bool(
                await asyncio.wait_for(
                    self._redis.ping(),
                    timeout=self._cfg.redis_timeout_seconds,
                )
            )
        except Exception as exc:
            logger.debug(
                "publisher_redis_ready_failed",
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
        pending_count: int | None = None
        oldest_age: float | None = None
        try:
            async with self._pg.acquire(timeout=self._cfg.db_timeout_seconds) as conn:
                row = await conn.fetchrow(
                    """
                    SELECT count(*)::bigint AS pending_count,
                           EXTRACT(EPOCH FROM (NOW() - MIN(created_at))) AS oldest_age_seconds
                    FROM shipment_outbox
                    WHERE status = 'PENDING'
                    """,
                    timeout=self._cfg.db_timeout_seconds,
                )
                if row is not None:
                    pending_count = int(row["pending_count"])
                    oldest_age = (
                        round(float(row["oldest_age_seconds"]), 3)
                        if row["oldest_age_seconds"] is not None
                        else None
                    )
        except Exception as exc:
            logger.debug(
                "publisher_metrics_query_failed",
                extra={"error_category": type(exc).__name__},
            )
        return {
            "service": self._cfg.service_name,
            "instance_id": self._instance_id,
            "stream": self._cfg.stream_name,
            "consumer_group": self._cfg.consumer_group,
            "pending_outbox_count": pending_count,
            "oldest_pending_outbox_age_seconds": oldest_age,
            "published_total": self.published_total,
            "publish_failures_total": self.publish_failures_total,
            "replayed_missing_total": self.replayed_missing_total,
            "last_publish_success_at": (
                self.last_publish_success_at.isoformat() if self.last_publish_success_at else None
            ),
            "last_error_category": self.last_error_category,
        }


async def _run() -> None:
    cfg = load_settings("causalchain-outbox-publisher")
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
        socket_timeout=cfg.redis_timeout_seconds,
        health_check_interval=0,
    )
    publisher = OutboxPublisher(cfg, pg_pool, redis_client)
    status_server = StatusServer(
        service_name=cfg.service_name,
        host=cfg.metrics_host,
        port=cfg.metrics_port,
        check_ready=publisher.check_ready,
        collect_metrics=publisher.collect_metrics,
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
        "publisher_started",
        extra={
            "instance_id": cfg.resolved_instance_id("publisher"),
            "stream": cfg.stream_name,
            "metrics_port": cfg.metrics_port,
        },
    )
    next_reconcile = 0.0
    try:
        while not stop_event.is_set():
            now = loop.time()
            try:
                published = await publisher.publish_once()
                if now >= next_reconcile:
                    await publisher.reconcile_missing_from_stream()
                    next_reconcile = now + cfg.reconcile_interval_seconds
            except Exception as exc:
                category = classify_redis_error(exc)
                publisher.last_error_category = category
                logger.warning("publisher_loop_error", extra={"error_category": type(exc).__name__})
                published = 0

            if published == 0:
                try:
                    await asyncio.wait_for(stop_event.wait(), timeout=cfg.poll_interval_seconds)
                except TimeoutError:
                    pass
    finally:
        logger.info("publisher_stopping")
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
