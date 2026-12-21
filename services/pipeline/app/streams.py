"""Redis Streams v1 message schema, consumer group setup, and sanitized errors."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

from redis.asyncio import Redis
from redis.exceptions import ResponseError
from redis.exceptions import TimeoutError as RedisTimeoutError

VALID_EVENT_TYPES = frozenset(
    {
        "SHIPMENT_CREATED",
        "PICKED_UP",
        "ARRIVED_AT_FACILITY",
        "DEPARTED_FACILITY",
        "IN_TRANSIT",
        "OUT_FOR_DELIVERY",
        "DELIVERED",
        "DELIVERY_EXCEPTION",
    }
)


@dataclass(frozen=True, slots=True)
class StreamEvent:
    event_id: UUID
    shipment_id: UUID
    tracking_id: str
    sequence: int
    event_type: str
    facility_id: str
    occurred_at: datetime
    ingested_at: datetime
    correlation_id: UUID
    schema_version: int
    outbox_id: UUID
    replayed: bool = False

    def to_stream_fields(self) -> dict[str, str]:
        return {
            "event_id": str(self.event_id),
            "shipment_id": str(self.shipment_id),
            "tracking_id": self.tracking_id,
            "sequence": str(self.sequence),
            "event_type": self.event_type,
            "facility_id": self.facility_id,
            "occurred_at": self.occurred_at.astimezone(UTC).isoformat(),
            "ingested_at": self.ingested_at.astimezone(UTC).isoformat(),
            "correlation_id": str(self.correlation_id),
            "schema_version": str(self.schema_version),
            "outbox_id": str(self.outbox_id),
            "replayed": "true" if self.replayed else "false",
        }

    @classmethod
    def from_stream_fields(cls, fields: dict[str | bytes, str | bytes]) -> StreamEvent:
        norm = {
            (k.decode("utf-8") if isinstance(k, bytes) else k): (
                v.decode("utf-8") if isinstance(v, bytes) else v
            )
            for k, v in fields.items()
        }
        event_type = norm["event_type"]
        if event_type not in VALID_EVENT_TYPES:
            raise ValueError("Unsupported event_type")
        sequence = int(norm["sequence"])
        if sequence < 1:
            raise ValueError("sequence must be >= 1")
        schema_version = int(norm["schema_version"])
        if schema_version < 1:
            raise ValueError("schema_version must be >= 1")
        occurred_at = datetime.fromisoformat(norm["occurred_at"])
        ingested_at = datetime.fromisoformat(norm["ingested_at"])
        if occurred_at.tzinfo is None or ingested_at.tzinfo is None:
            raise ValueError("timestamps must be timezone-aware")
        return cls(
            event_id=UUID(norm["event_id"]),
            shipment_id=UUID(norm["shipment_id"]),
            tracking_id=norm["tracking_id"],
            sequence=sequence,
            event_type=event_type,
            facility_id=norm["facility_id"],
            occurred_at=occurred_at.astimezone(UTC),
            ingested_at=ingested_at.astimezone(UTC),
            correlation_id=UUID(norm["correlation_id"]),
            schema_version=schema_version,
            outbox_id=UUID(norm["outbox_id"]),
            replayed=norm.get("replayed", "false").lower() == "true",
        )


def classify_redis_error(exc: Exception) -> str:
    """Map Redis exceptions to sanitized static error categories."""
    if isinstance(exc, (TimeoutError, RedisTimeoutError)):
        return "redis_timeout"
    if isinstance(exc, ResponseError):
        msg = str(exc).upper()
        if "OOM" in msg:
            return "redis_oom"
        if "NOGROUP" in msg:
            return "redis_nogroup"
        return "redis_response_error"
    return "redis_unavailable"


async def ensure_consumer_group(client: Redis, stream_name: str, group_name: str) -> None:
    """Create the stream and consumer group at id='0' so no earlier entries are skipped."""
    try:
        await client.xgroup_create(name=stream_name, groupname=group_name, id="0", mkstream=True)
    except ResponseError as exc:
        if "BUSYGROUP" not in str(exc):
            raise
