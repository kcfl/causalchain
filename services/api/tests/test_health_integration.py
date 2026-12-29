"""Live integration tests against the running Docker Compose stack.

Run with: pytest -m integration
These tests verify real HTTP -> FastAPI -> PostgreSQL/Redis connectivity.
"""

from __future__ import annotations

import os

import httpx
import pytest

from app.dashboard import PipelineStats, RecentShipments
from app.health import LiveResponse, ReadyResponse, SystemStatusResponse

BASE_URL = os.getenv("CAUSALCHAIN_TEST_BASE_URL", "http://127.0.0.1:8000")

pytestmark = pytest.mark.integration


def test_live_endpoint_against_container() -> None:
    resp = httpx.get(f"{BASE_URL}/health/live", timeout=5.0)
    assert resp.status_code == 200
    parsed = LiveResponse.model_validate(resp.json())
    assert parsed.status == "alive"


def test_ready_endpoint_against_real_postgres_and_redis() -> None:
    resp = httpx.get(f"{BASE_URL}/health/ready", timeout=5.0)
    assert resp.status_code == 200
    parsed = ReadyResponse.model_validate(resp.json())
    assert parsed.status == "ready"
    assert parsed.dependencies.postgres.status == "healthy"
    assert parsed.dependencies.postgres.latency_ms is not None
    assert parsed.dependencies.redis.status == "healthy"
    assert parsed.dependencies.redis.latency_ms is not None


def test_system_status_endpoint_against_container() -> None:
    resp = httpx.get(f"{BASE_URL}/api/v1/system/status", timeout=5.0)
    assert resp.status_code == 200
    parsed = SystemStatusResponse.model_validate(resp.json())
    assert parsed.ready is True
    assert parsed.uptime_seconds >= 0.0


def test_openapi_docs_served() -> None:
    resp = httpx.get(f"{BASE_URL}/docs", timeout=5.0)
    assert resp.status_code == 200
    assert "Swagger UI" in resp.text


def test_dashboard_counts_and_recent_shipments_against_real_services() -> None:
    stats = httpx.get(f"{BASE_URL}/api/v1/pipeline/stats", timeout=5.0)
    assert stats.status_code == 200
    counts = PipelineStats.model_validate(stats.json())
    assert counts.stream_length is not None
    assert counts.tracking_events <= counts.shipment_events
    assert counts.tracking_projections <= counts.shipments

    response = httpx.get(f"{BASE_URL}/api/v1/shipments?limit=2", timeout=5.0)
    assert response.status_code == 200
    shipments = RecentShipments.model_validate(response.json()).shipments
    assert len(shipments) <= 2
    for row in shipments:
        assert row.last_sequence <= row.accepted_sequence
        assert row.projected == (row.last_sequence > 0)
        if row.last_sequence == row.accepted_sequence:
            assert row.current_status == row.accepted_status
