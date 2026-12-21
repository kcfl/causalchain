"""Unit tests for GET /api/v1/tracking/{tracking_id}/evidence."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient
from redis.exceptions import ResponseError

from app.config import Settings
from app.main import create_app
from app.tracking import TrackingUnavailableError
from app.tracking_evidence import (
    AcceptedEventEvidence,
    EvidenceComparison,
    OutboxEvidence,
    ProjectionEvidence,
    RedisConsumerGroupEvidence,
    TrackingEvidenceRepository,
    TrackingEvidenceResponse,
)


class _StubEvidenceReader:
    def __init__(self, result: TrackingEvidenceResponse | None | Exception):
        self._result = result

    async def get_evidence(self, _tracking_id: str) -> TrackingEvidenceResponse | None:
        if isinstance(self._result, Exception):
            raise self._result
        return self._result


def _sample_evidence(
    tracking_id: str = "CC-EVID-001",
    *,
    projected: bool = True,
    redis_available: bool = True,
) -> TrackingEvidenceResponse:
    t0 = datetime(2026, 12, 21, 5, 40, 0, tzinfo=UTC)
    t1 = datetime(2026, 12, 21, 5, 40, 1, tzinfo=UTC)
    t2 = datetime(2026, 12, 21, 5, 40, 2, tzinfo=UTC)
    sid = uuid4()
    eid = uuid4()
    corr = uuid4()
    proj = (
        ProjectionEvidence(
            event_id=eid,
            sequence=2,
            event_type="PICKED_UP",
            facility_id="DEL",
            correlation_id=corr,
            occurred_at=t0,
            ingested_at=t1,
            projected_at=t2,
        )
        if projected
        else None
    )
    return TrackingEvidenceResponse(
        tracking_id=tracking_id,
        shipment_id=sid,
        observed_at=t2,
        accepted=AcceptedEventEvidence(
            event_id=eid,
            sequence=2,
            event_type="PICKED_UP",
            facility_id="DEL",
            correlation_id=corr,
            occurred_at=t0,
            ingested_at=t1,
            outbox=OutboxEvidence(
                outbox_id=uuid4(),
                status="PUBLISHED",
                created_at=t1,
                published_at=t2,
                attempt_count=1,
                stream_message_id="1734759602000-0",
                last_error=None,
            ),
        ),
        projection=proj,
        comparison=EvidenceComparison(
            accepted_sequence=2,
            projected_sequence=2 if projected else None,
            projection_lag_events=0 if projected else 2,
            projection_caught_up=projected,
        ),
        redis_consumer_group=RedisConsumerGroupEvidence(
            status="available" if redis_available else "unavailable",
            stream="causalchain:shipments:v1",
            consumer_group="tracking-projector-v1",
            pending_entries=0 if redis_available else None,
            lag=0 if redis_available else None,
            consumers=1 if redis_available else None,
            error=None if redis_available else "unavailable",
        ),
    )


async def test_evidence_200_contract_and_group_wide_scope() -> None:
    app = create_app(
        settings=Settings(),
        tracking_evidence_reader=_StubEvidenceReader(_sample_evidence()),
    )
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.get("/api/v1/tracking/CC-EVID-001/evidence")
    assert resp.status_code == 200
    body = resp.json()
    assert body["tracking_id"] == "CC-EVID-001"
    assert body["accepted"]["event_id"] == body["projection"]["event_id"]
    assert body["accepted"]["correlation_id"] == body["projection"]["correlation_id"]
    assert body["observed_at"].endswith("Z")
    assert body["comparison"]["projection_caught_up"] is True
    assert body["redis_consumer_group"]["scope"] == "consumer_group_wide"


async def test_evidence_404_422_503_and_openapi() -> None:
    app_404 = create_app(settings=Settings(), tracking_evidence_reader=_StubEvidenceReader(None))
    async with AsyncClient(transport=ASGITransport(app=app_404), base_url="http://test") as client:
        assert (await client.get("/api/v1/tracking/CC-MISS-001/evidence")).status_code == 404
        r422 = await client.get("/api/v1/tracking/bad-id!/evidence")
        assert r422.status_code == 422
        assert r422.json()["error_code"] == "INVALID_INPUT"

    app_503 = create_app(
        settings=Settings(),
        tracking_evidence_reader=_StubEvidenceReader(TrackingUnavailableError("timeout")),
    )
    async with AsyncClient(transport=ASGITransport(app=app_503), base_url="http://test") as client:
        r503 = await client.get("/api/v1/tracking/CC-EVID-001/evidence")
        assert r503.status_code == 503
        assert r503.json()["error_code"] == "DATABASE_TIMEOUT"
        assert "Traceback" not in r503.text

    op = app_404.openapi()["paths"]["/api/v1/tracking/{tracking_id}/evidence"]["get"]
    assert {"200", "404", "422", "503"}.issubset(set(op["responses"].keys()))


async def test_evidence_repository_uses_repeatable_read_and_explicit_missing_values() -> None:
    t0 = datetime(2026, 12, 21, 5, 40, 0, tzinfo=UTC)
    t1 = datetime(2026, 12, 21, 5, 40, 1, tzinfo=UTC)
    sid = uuid4()
    eid = uuid4()
    corr = uuid4()
    captured_tx: dict[str, object] = {}

    class _Tx:
        def __init__(self, isolation: str | None = None, readonly: bool = False) -> None:
            captured_tx["isolation"] = isolation
            captured_tx["readonly"] = readonly

        async def __aenter__(self) -> _Tx:
            return self

        async def __aexit__(self, *_args: object) -> bool:
            return False

    class _Conn:
        def transaction(self, isolation: str | None = None, readonly: bool = False) -> _Tx:
            return _Tx(isolation=isolation, readonly=readonly)

        async def fetchrow(self, sql: str, *_args: object, **_kwargs: object):
            if "FROM shipments" in sql:
                return {"id": sid, "tracking_id": "CC-WAIT-001"}
            if "FROM shipment_events" in sql:
                return {
                    "event_id": eid,
                    "sequence": 1,
                    "event_type": "SHIPMENT_CREATED",
                    "facility_id": "DEL",
                    "correlation_id": corr,
                    "occurred_at": t0,
                    "ingested_at": t1,
                    "outbox_id": uuid4(),
                    "outbox_status": "PENDING",
                    "outbox_created_at": t1,
                    "outbox_published_at": None,
                    "outbox_attempt_count": 0,
                    "outbox_stream_message_id": None,
                    "outbox_last_error": None,
                }
            # No projection yet.
            return None

    class _Acquire:
        async def __aenter__(self) -> _Conn:
            return _Conn()

        async def __aexit__(self, *_args: object) -> bool:
            return False

    class _Pool:
        def acquire(self, timeout: float) -> _Acquire:
            _ = timeout
            return _Acquire()

    class _RedisNoneLag:
        async def xinfo_groups(self, _stream: str):
            return [
                {
                    b"name": b"tracking-projector-v1",
                    b"pending": 0,
                    b"lag": None,
                    b"consumers": 1,
                }
            ]

    class _Deps:
        def __init__(self, redis_obj: object) -> None:
            self._redis = redis_obj

        async def get_pg_pool(self) -> _Pool:
            return _Pool()

        async def get_redis_client(self) -> object:
            return self._redis

    repo = TrackingEvidenceRepository(
        _Deps(_RedisNoneLag()),  # type: ignore[arg-type]
        timeout_seconds=2.0,
        stream_name="causalchain:shipments:v1",
        consumer_group="tracking-projector-v1",
    )
    ev = await repo.get_evidence("CC-WAIT-001")
    assert ev is not None
    assert captured_tx == {"isolation": "repeatable_read", "readonly": True}
    assert ev.projection is None
    assert ev.accepted is not None and ev.accepted.outbox is not None
    assert ev.accepted.outbox.published_at is None
    assert ev.comparison.projection_lag_events == 1
    assert ev.comparison.projection_caught_up is False
    # Zero pending entries with lag=None must NOT mark shipment caught up or coerce lag to 0.
    assert ev.redis_consumer_group.scope == "consumer_group_wide"
    assert ev.redis_consumer_group.status == "available"
    assert ev.redis_consumer_group.pending_entries == 0
    assert ev.redis_consumer_group.lag is None

    class _RedisMissingGroup:
        async def xinfo_groups(self, _stream: str):
            raise ResponseError("ERR no such key")

    repo_missing = TrackingEvidenceRepository(
        _Deps(_RedisMissingGroup()),  # type: ignore[arg-type]
        timeout_seconds=2.0,
        stream_name="causalchain:shipments:v1",
        consumer_group="tracking-projector-v1",
    )
    ev_missing = await repo_missing.get_evidence("CC-WAIT-001")
    assert ev_missing is not None
    assert ev_missing.redis_consumer_group.status == "unavailable"
    assert ev_missing.redis_consumer_group.pending_entries is None
    assert ev_missing.redis_consumer_group.lag is None
    assert ev_missing.redis_consumer_group.error == "group_not_found"


@pytest.mark.parametrize(
    ("redis_exc", "expected_err"),
    [
        (TimeoutError("secret"), "timeout"),
        (ConnectionResetError("secret_pw"), "unavailable"),
    ],
)
async def test_evidence_redis_failure_keeps_pg_evidence_and_redacts(
    redis_exc: Exception,
    expected_err: str,
) -> None:
    t0 = datetime(2026, 12, 21, 5, 40, 0, tzinfo=UTC)
    sid = uuid4()

    class _Tx:
        async def __aenter__(self) -> _Tx:
            return self

        async def __aexit__(self, *_args: object) -> bool:
            return False

    class _Conn:
        def transaction(self, **_kwargs: object) -> _Tx:
            return _Tx()

        async def fetchrow(self, sql: str, *_args: object, **_kwargs: object):
            if "FROM shipments" in sql:
                return {"id": sid, "tracking_id": "CC-RFAIL-001"}
            return None

    class _Acquire:
        async def __aenter__(self) -> _Conn:
            return _Conn()

        async def __aexit__(self, *_args: object) -> bool:
            return False

    class _Pool:
        def acquire(self, timeout: float) -> _Acquire:
            _ = timeout
            return _Acquire()

    class _BadRedis:
        async def xinfo_groups(self, _stream: str):
            raise redis_exc

    class _Deps:
        async def get_pg_pool(self) -> _Pool:
            return _Pool()

        async def get_redis_client(self) -> _BadRedis:
            return _BadRedis()

    repo = TrackingEvidenceRepository(
        _Deps(),  # type: ignore[arg-type]
        timeout_seconds=2.0,
        stream_name="causalchain:shipments:v1",
        consumer_group="tracking-projector-v1",
    )
    ev = await repo.get_evidence("CC-RFAIL-001")
    assert ev is not None
    assert ev.accepted is None
    assert ev.projection is None
    assert ev.observed_at.tzinfo is not None and ev.observed_at >= t0 - (ev.observed_at - t0)
    assert ev.redis_consumer_group.status == "unavailable"
    assert ev.redis_consumer_group.error == expected_err
    assert ev.redis_consumer_group.pending_entries is None
    assert ev.redis_consumer_group.lag is None


def _make_evidence_repo(
    *,
    tracking_id: str,
    accepted_seq: int,
    accepted_event_id: object,
    projected_seq: int,
    projected_event_id: object,
    redis_client: object,
) -> TrackingEvidenceRepository:
    t0 = datetime(2026, 12, 21, 5, 40, 0, tzinfo=UTC)
    t1 = datetime(2026, 12, 21, 5, 40, 1, tzinfo=UTC)
    t2 = datetime(2026, 12, 21, 5, 40, 2, tzinfo=UTC)
    sid = uuid4()
    corr = uuid4()

    class _Tx:
        async def __aenter__(self) -> _Tx:
            return self

        async def __aexit__(self, *_args: object) -> bool:
            return False

    class _Conn:
        def transaction(self, **_kwargs: object) -> _Tx:
            return _Tx()

        async def fetchrow(self, sql: str, *_args: object, **_kwargs: object):
            if "FROM shipments" in sql:
                return {"id": sid, "tracking_id": tracking_id}
            if "FROM shipment_events" in sql:
                return {
                    "event_id": accepted_event_id,
                    "sequence": accepted_seq,
                    "event_type": "PICKED_UP",
                    "facility_id": "DEL",
                    "correlation_id": corr,
                    "occurred_at": t0,
                    "ingested_at": t1,
                    "outbox_id": uuid4(),
                    "outbox_status": "PUBLISHED",
                    "outbox_created_at": t1,
                    "outbox_published_at": t2,
                    "outbox_attempt_count": 1,
                    "outbox_stream_message_id": "1734759602000-0",
                    "outbox_last_error": None,
                }
            if "FROM tracking_projections" in sql:
                return {"last_sequence": projected_seq}
            if "FROM tracking_events" in sql:
                return {
                    "event_id": projected_event_id,
                    "sequence": projected_seq,
                    "event_type": "PICKED_UP",
                    "facility_id": "DEL",
                    "correlation_id": corr,
                    "occurred_at": t0,
                    "ingested_at": t1,
                    "projected_at": t2,
                }
            return None

    class _Acquire:
        async def __aenter__(self) -> _Conn:
            return _Conn()

        async def __aexit__(self, *_args: object) -> bool:
            return False

    class _Pool:
        def acquire(self, timeout: float) -> _Acquire:
            _ = timeout
            return _Acquire()

    class _Deps:
        async def get_pg_pool(self) -> _Pool:
            return _Pool()

        async def get_redis_client(self) -> object:
            return redis_client

    return TrackingEvidenceRepository(
        _Deps(),  # type: ignore[arg-type]
        timeout_seconds=2.0,
        stream_name="causalchain:shipments:v1",
        consumer_group="tracking-projector-v1",
    )


async def test_evidence_repository_equal_sequence_same_event_reports_caught_up() -> None:
    eid = uuid4()

    class _RedisOk:
        async def xinfo_groups(self, _stream: str):
            return [
                {
                    b"name": b"tracking-projector-v1",
                    b"pending": 0,
                    b"lag": 0,
                    b"consumers": 1,
                }
            ]

    repo = _make_evidence_repo(
        tracking_id="CC-MATCH-001",
        accepted_seq=2,
        accepted_event_id=eid,
        projected_seq=2,
        projected_event_id=eid,
        redis_client=_RedisOk(),
    )
    app = create_app(settings=Settings(), tracking_evidence_reader=repo)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.get("/api/v1/tracking/CC-MATCH-001/evidence")

    assert resp.status_code == 200
    body = resp.json()
    assert body["accepted"]["event_id"] == str(eid)
    assert body["projection"]["event_id"] == str(eid)
    assert body["comparison"] == {
        "accepted_sequence": 2,
        "projected_sequence": 2,
        "projection_lag_events": 0,
        "projection_caught_up": True,
    }


@pytest.mark.parametrize(
    ("accepted_seq", "projected_seq", "same_event", "expected_reason"),
    [
        (2, 3, False, "projected_ahead_of_accepted"),
        (2, 2, False, "event_id_mismatch"),
    ],
)
async def test_evidence_repository_rejects_contradictory_projection_with_sanitized_503(
    accepted_seq: int,
    projected_seq: int,
    same_event: bool,
    expected_reason: str,
    capsys: pytest.CaptureFixture[str],
) -> None:
    accepted_eid = uuid4()
    projected_eid = accepted_eid if same_event else uuid4()
    redis_called = False

    class _RedisSpy:
        async def xinfo_groups(self, _stream: str):
            nonlocal redis_called
            redis_called = True
            return []

    repo = _make_evidence_repo(
        tracking_id="CC-BAD-001",
        accepted_seq=accepted_seq,
        accepted_event_id=accepted_eid,
        projected_seq=projected_seq,
        projected_event_id=projected_eid,
        redis_client=_RedisSpy(),
    )
    app = create_app(settings=Settings(), tracking_evidence_reader=repo)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.get("/api/v1/tracking/CC-BAD-001/evidence")

    assert resp.status_code == 503
    assert resp.json() == {
        "detail": "Tracking evidence is temporarily unavailable.",
        "error_code": "DATABASE_UNAVAILABLE",
    }
    assert str(accepted_eid) not in resp.text
    assert str(projected_eid) not in resp.text
    assert "Traceback" not in resp.text
    assert redis_called is False
    out_lines = [line for line in capsys.readouterr().out.splitlines() if line.strip()]
    events = [json.loads(line) for line in out_lines if line.startswith("{")]
    assert any(
        entry.get("event") == "evidence_projection_inconsistent"
        and entry.get("reason") == expected_reason
        and entry.get("tracking_id") == "CC-BAD-001"
        for entry in events
    )
