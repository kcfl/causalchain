"""Unit tests for pipeline stream schema, backoff, error sanitization, and config."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta, timezone
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from pydantic import ValidationError
from redis.exceptions import ResponseError
from redis.exceptions import TimeoutError as RedisTimeoutError

from app.config import PipelineSettings
from app.publisher import compute_backoff_seconds
from app.streams import StreamEvent, classify_redis_error
from app.worker import TrackingWorker


def test_stream_event_round_trip_preserves_utc_and_ids() -> None:
    ist = timezone(timedelta(hours=5, minutes=30))
    occurred = datetime(2026, 12, 20, 15, 30, 0, tzinfo=ist)
    ingested = datetime(2026, 12, 20, 10, 0, 1, tzinfo=UTC)
    evt = StreamEvent(
        event_id=uuid4(),
        shipment_id=uuid4(),
        tracking_id="CC-PIPE-001",
        sequence=2,
        event_type="PICKED_UP",
        facility_id="DEL",
        occurred_at=occurred,
        ingested_at=ingested,
        correlation_id=uuid4(),
        schema_version=1,
        outbox_id=uuid4(),
        replayed=True,
    )
    raw = {k.encode(): v.encode() for k, v in evt.to_stream_fields().items()}
    parsed = StreamEvent.from_stream_fields(raw)
    assert parsed.event_id == evt.event_id
    assert parsed.shipment_id == evt.shipment_id
    assert parsed.correlation_id == evt.correlation_id
    assert parsed.occurred_at == occurred.astimezone(UTC)
    assert parsed.ingested_at == ingested
    assert parsed.replayed is True


def test_stream_event_rejects_invalid_type_sequence_and_naive_timestamps() -> None:
    base = {
        "event_id": str(uuid4()),
        "shipment_id": str(uuid4()),
        "tracking_id": "CC-BAD-001",
        "sequence": "1",
        "event_type": "SHIPMENT_CREATED",
        "facility_id": "DEL",
        "occurred_at": "2026-12-20T10:00:00+00:00",
        "ingested_at": "2026-12-20T10:00:01+00:00",
        "correlation_id": str(uuid4()),
        "schema_version": "1",
        "outbox_id": str(uuid4()),
    }
    with pytest.raises(ValueError, match="event_type"):
        StreamEvent.from_stream_fields({**base, "event_type": "BOGUS"})
    with pytest.raises(ValueError, match="sequence"):
        StreamEvent.from_stream_fields({**base, "sequence": "0"})
    with pytest.raises(ValueError, match="timezone-aware"):
        StreamEvent.from_stream_fields({**base, "occurred_at": "2026-12-20T10:00:00"})


@pytest.mark.parametrize(
    ("exc", "expected"),
    [
        (ResponseError("OOM command not allowed when used memory > 'maxmemory'."), "redis_oom"),
        (ResponseError("NOGROUP No such key"), "redis_nogroup"),
        (RedisTimeoutError("timed out"), "redis_timeout"),
        (ConnectionResetError("boom secret_pw"), "redis_unavailable"),
    ],
)
def test_classify_redis_error_sanitizes_messages(exc: Exception, expected: str) -> None:
    result = classify_redis_error(exc)
    assert result == expected
    assert "secret_pw" not in result


def test_compute_backoff_is_bounded() -> None:
    assert compute_backoff_seconds(0, 1.0, 10.0) == 1.0
    assert compute_backoff_seconds(1, 1.0, 10.0) == 2.0
    assert compute_backoff_seconds(2, 1.0, 10.0) == 4.0
    assert compute_backoff_seconds(10, 1.0, 10.0) == 10.0
    assert compute_backoff_seconds(1024, 1.0, 30.0) == 30.0


@pytest.mark.asyncio
async def test_recovery_advances_past_failed_and_recently_delivered_entries() -> None:
    redis = AsyncMock()
    settings = PipelineSettings(batch_size=1)
    worker = TrackingWorker(settings, AsyncMock(), redis)
    redis.xreadgroup.side_effect = [
        [[b"stream", [(b"1-0", {})]]],  # Malformed. Leave pending for a later retry.
        [],  # No new entries.
        [],
        [],
        [],
    ]
    redis.xautoclaim.side_effect = [
        [b"8-0", [], []],  # Non-idle entries can produce an empty page with a cursor.
        [b"0-0", [], []],
        [b"0-0", [], []],
    ]
    for _ in range(3):
        await worker.process_once(block_ms=1)
    cursors = [call.kwargs["start_id"] for call in redis.xautoclaim.await_args_list]
    assert cursors == ["0-0", b"8-0", b"0-0"]
    reads = [
        call.kwargs["streams"][settings.stream_name] for call in redis.xreadgroup.await_args_list
    ]
    assert reads == ["0", ">", b"1-0", ">", ">"]
    redis.xack.assert_not_awaited()


def test_pipeline_settings_redacts_credentials_and_validates_bounds() -> None:
    secret = "PIPELINE_SECRET_XYZ"
    with pytest.raises(ValidationError) as exc_info:
        PipelineSettings(
            postgres_password=secret,
            redis_url=f"redis://:{secret}@redis:6379/0",
            db_pool_min_size=10,
            db_pool_max_size=2,
        )
    rendered = f"{exc_info.value}\n{exc_info.value!r}"
    assert secret not in rendered
    assert "redis://" not in rendered
