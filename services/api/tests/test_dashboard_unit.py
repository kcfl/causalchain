"""HTTP contracts for the live dashboard's read-only views."""

from unittest.mock import AsyncMock, MagicMock

import pytest
from httpx import ASGITransport, AsyncClient
from redis.exceptions import RedisError

from app.config import Settings
from app.health import DependencyManager
from app.main import create_app


@pytest.fixture
def deps() -> MagicMock:
    dependencies = MagicMock(spec=DependencyManager)
    dependencies.get_pg_pool.return_value = MagicMock()
    dependencies.get_redis_client.return_value = AsyncMock()
    return dependencies


def _client(deps: MagicMock) -> AsyncClient:
    app = create_app(settings=Settings(stream_name="test-stream"), dependencies=deps)
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


async def test_recent_shipments_bounded_and_read_only(deps: MagicMock) -> None:
    row = {
        "tracking_id": "CC-TEST-01",
        "origin_facility": "DEL",
        "destination_facility": "MAA",
        "current_status": "SHIPMENT_CREATED",
        "current_facility": "DEL",
        "last_sequence": 0,
        "projected": False,
        "accepted_sequence": 2,
        "accepted_status": "PICKED_UP",
    }
    conn = deps.get_pg_pool.return_value.acquire.return_value.__aenter__.return_value
    conn.transaction = MagicMock()
    conn.fetch = AsyncMock(return_value=[{**row, "metadata": "private"}])
    async with _client(deps) as client:
        for limit in ("0", "51", "bad"):
            assert (await client.get(f"/api/v1/shipments?limit={limit}")).status_code == 422
        assert (await client.post("/api/v1/shipments")).status_code == 405
        conn.fetch.assert_not_awaited()
        response = await client.get("/api/v1/shipments")
        assert response.status_code == 200
        assert response.json() == {"shipments": [row]}
        conn.transaction.assert_called_once_with(readonly=True)
        assert conn.fetch.await_args.args[1] == 8
        conn.fetch.return_value = []
        assert (await client.get("/api/v1/shipments?limit=50")).json() == {"shipments": []}
        assert conn.fetch.await_args.args[1] == 50


async def test_pipeline_stream_distinguishes_zero_from_unavailable(deps: MagicMock) -> None:
    counts = {
        "shipments": 4,
        "shipment_events": 6,
        "outbox_pending": 1,
        "outbox_failed": 1,
        "tracking_projections": 3,
        "tracking_events": 4,
    }
    conn = deps.get_pg_pool.return_value.acquire.return_value.__aenter__.return_value
    conn.transaction = MagicMock()
    conn.fetch = AsyncMock(return_value=[counts])
    redis = deps.get_redis_client.return_value
    redis.xlen.side_effect = [0, 12, RedisError("private"), TimeoutError()]
    async with _client(deps) as client:
        for expected in (0, 12, None, None):
            response = await client.get("/api/v1/pipeline/stats")
            assert response.status_code == 200
            assert response.json() == {**counts, "stream_length": expected}
            redis.xlen.assert_awaited_with("test-stream")
            conn.transaction.assert_called_with(readonly=True)


@pytest.mark.parametrize(
    "error,code", [(OSError, "DATABASE_UNAVAILABLE"), (TimeoutError, "DATABASE_TIMEOUT")]
)
async def test_dashboard_outage_returns_sanitized_error(
    deps: MagicMock, error: type[Exception], code: str
) -> None:
    deps.get_pg_pool.side_effect = error("private")
    async with _client(deps) as client:
        for path in ("/api/v1/shipments", "/api/v1/pipeline/stats"):
            response = await client.get(path)
            assert response.status_code == 503
            assert response.json()["error_code"] == code
            assert "private" not in response.text
