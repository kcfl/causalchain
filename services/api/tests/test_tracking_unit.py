"""Unit tests for GET /api/v1/tracking/{tracking_id} contract and error handling."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import uuid4

import pytest
from httpx import ASGITransport, AsyncClient

from app.config import Settings
from app.main import create_app
from app.tracking import (
    TrackingEventResponse,
    TrackingProcessingResponse,
    TrackingRepository,
    TrackingResponse,
    TrackingUnavailableError,
)


class _StubTrackingReader:
    def __init__(self, result: TrackingResponse | TrackingProcessingResponse | None | Exception):
        self._result = result

    async def get_tracking(
        self, _tracking_id: str
    ) -> TrackingResponse | TrackingProcessingResponse | None:
        if isinstance(self._result, Exception):
            raise self._result
        return self._result


def _sample_tracking(tracking_id: str = "CC-DEMO-001") -> TrackingResponse:
    t1 = datetime(2026, 12, 20, 10, 0, 0, tzinfo=UTC)
    t2 = datetime(2026, 12, 20, 10, 0, 1, tzinfo=UTC)
    t3 = datetime(2026, 12, 20, 10, 5, 0, tzinfo=UTC)
    t4 = datetime(2026, 12, 20, 10, 5, 1, tzinfo=UTC)
    return TrackingResponse(
        tracking_id=tracking_id,
        origin_facility="DEL",
        destination_facility="MAA",
        current_status="IN_TRANSIT",
        current_facility="BLR",
        last_sequence=2,
        last_event_at=t3,
        last_projected_at=t4,
        events=[
            TrackingEventResponse(
                event_id=uuid4(),
                sequence=1,
                event_type="SHIPMENT_CREATED",
                facility_id="DEL",
                occurred_at=t1,
                projected_at=t2,
            ),
            TrackingEventResponse(
                event_id=uuid4(),
                sequence=2,
                event_type="IN_TRANSIT",
                facility_id="BLR",
                occurred_at=t3,
                projected_at=t4,
            ),
        ],
    )


async def test_tracking_200_contract_and_utc_timestamps() -> None:
    sample = _sample_tracking()
    app = create_app(settings=Settings(), tracking_reader=_StubTrackingReader(sample))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.get("/api/v1/tracking/CC-DEMO-001")
    assert resp.status_code == 200
    data = resp.json()
    assert data["tracking_id"] == "CC-DEMO-001"
    assert data["origin_facility"] == "DEL"
    assert data["destination_facility"] == "MAA"
    assert data["current_status"] == "IN_TRANSIT"
    assert data["current_facility"] == "BLR"
    assert data["last_sequence"] == 2
    assert [e["sequence"] for e in data["events"]] == [1, 2]
    assert set(data["events"][0].keys()) == {
        "event_id",
        "sequence",
        "event_type",
        "facility_id",
        "occurred_at",
        "projected_at",
    }
    assert data["last_event_at"].endswith("Z")
    assert data["last_projected_at"].endswith("Z")


async def test_tracking_202_processing_when_projection_pending() -> None:
    pending = TrackingProcessingResponse(tracking_id="CC-PENDING-001", status="PROCESSING")
    app = create_app(settings=Settings(), tracking_reader=_StubTrackingReader(pending))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.get("/api/v1/tracking/CC-PENDING-001")
    assert resp.status_code == 202
    assert resp.json() == {"tracking_id": "CC-PENDING-001", "status": "PROCESSING"}


async def test_tracking_404_when_unknown() -> None:
    app = create_app(settings=Settings(), tracking_reader=_StubTrackingReader(None))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.get("/api/v1/tracking/CC-MISSING-001")
    assert resp.status_code == 404
    assert resp.json() == {"detail": "Shipment not found.", "error_code": "NOT_FOUND"}


@pytest.mark.parametrize("bad_id", ["bad", "lower-case-1", "INVALID!ID", "CC@001"])
async def test_tracking_422_for_invalid_tracking_id(bad_id: str) -> None:
    app = create_app(settings=Settings(), tracking_reader=_StubTrackingReader(None))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.get(f"/api/v1/tracking/{bad_id}")
    assert resp.status_code == 422
    assert resp.json()["error_code"] == "INVALID_INPUT"


@pytest.mark.parametrize(
    ("reason", "expected_code"),
    [
        ("timeout", "DATABASE_TIMEOUT"),
        ("unavailable", "DATABASE_UNAVAILABLE"),
    ],
)
async def test_tracking_503_sanitized_on_db_failure(reason: str, expected_code: str) -> None:
    app = create_app(
        settings=Settings(),
        tracking_reader=_StubTrackingReader(TrackingUnavailableError(reason)),
    )
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.get("/api/v1/tracking/CC-DEMO-001")
    assert resp.status_code == 503
    assert resp.json()["error_code"] == expected_code
    assert "Traceback" not in resp.text
    assert "postgres" not in resp.text.lower()


async def test_tracking_openapi_documents_all_status_codes() -> None:
    app = create_app(settings=Settings(), tracking_reader=_StubTrackingReader(None))
    schema = app.openapi()
    op = schema["paths"]["/api/v1/tracking/{tracking_id}"]["get"]
    assert {"200", "202", "404", "422", "503"}.issubset(set(op["responses"].keys()))


async def test_tracking_repository_uses_repeatable_read_readonly_snapshot() -> None:
    t1 = datetime(2026, 12, 20, 10, 0, 0, tzinfo=UTC)
    t2 = datetime(2026, 12, 20, 10, 0, 1, tzinfo=UTC)
    sid = uuid4()
    eid = uuid4()
    captured: dict[str, object] = {}

    class _Tx:
        def __init__(self, isolation: str | None = None, readonly: bool = False) -> None:
            captured["isolation"] = isolation
            captured["readonly"] = readonly

        async def __aenter__(self) -> _Tx:
            return self

        async def __aexit__(self, *_args: object) -> bool:
            return False

    class _Conn:
        def transaction(self, isolation: str | None = None, readonly: bool = False) -> _Tx:
            return _Tx(isolation=isolation, readonly=readonly)

        async def fetchrow(self, *_args: object, **_kwargs: object) -> dict[str, object]:
            return {
                "shipment_id": sid,
                "tracking_id": "CC-SNAP-001",
                "origin_facility": "DEL",
                "destination_facility": "MAA",
                "current_status": "SHIPMENT_CREATED",
                "current_facility": "DEL",
                "last_sequence": 1,
                "last_event_at": t1,
                "last_projected_at": t2,
            }

        async def fetch(self, *_args: object, **_kwargs: object) -> list[dict[str, object]]:
            return [
                {
                    "event_id": eid,
                    "sequence": 1,
                    "event_type": "SHIPMENT_CREATED",
                    "facility_id": "DEL",
                    "occurred_at": t1,
                    "projected_at": t2,
                }
            ]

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

    repo = TrackingRepository(_Deps(), timeout_seconds=2.0)  # type: ignore[arg-type]
    result = await repo.get_tracking("CC-SNAP-001")
    assert isinstance(result, TrackingResponse)
    assert captured == {"isolation": "repeatable_read", "readonly": True}
    assert result.last_sequence == result.events[-1].sequence
    assert result.current_status == result.events[-1].event_type
    assert result.current_facility == result.events[-1].facility_id
    assert result.last_event_at == result.events[-1].occurred_at


async def test_tracking_repository_rejects_inconsistent_summary_and_events() -> None:
    t1 = datetime(2026, 12, 20, 10, 0, 0, tzinfo=UTC)
    t2 = datetime(2026, 12, 20, 10, 0, 1, tzinfo=UTC)
    sid = uuid4()

    class _Tx:
        async def __aenter__(self) -> _Tx:
            return self

        async def __aexit__(self, *_args: object) -> bool:
            return False

    class _Conn:
        def transaction(self, **_kwargs: object) -> _Tx:
            return _Tx()

        async def fetchrow(self, *_args: object, **_kwargs: object) -> dict[str, object]:
            return {
                "shipment_id": sid,
                "tracking_id": "CC-SKEW-001",
                "origin_facility": "DEL",
                "destination_facility": "MAA",
                "current_status": "SHIPMENT_CREATED",
                "current_facility": "DEL",
                "last_sequence": 1,
                "last_event_at": t1,
                "last_projected_at": t2,
            }

        async def fetch(self, *_args: object, **_kwargs: object) -> list[dict[str, object]]:
            return [
                {
                    "event_id": uuid4(),
                    "sequence": 2,
                    "event_type": "PICKED_UP",
                    "facility_id": "BLR",
                    "occurred_at": t2,
                    "projected_at": t2,
                }
            ]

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

    repo = TrackingRepository(_Deps(), timeout_seconds=2.0)  # type: ignore[arg-type]
    with pytest.raises(TrackingUnavailableError, match="unavailable"):
        await repo.get_tracking("CC-SKEW-001")
