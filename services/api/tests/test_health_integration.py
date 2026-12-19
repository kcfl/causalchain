"""Live integration tests against the running Docker Compose stack.

Run with: pytest -m integration
These tests verify real HTTP -> FastAPI -> PostgreSQL/Redis connectivity.
"""

from __future__ import annotations

import os

import httpx
import pytest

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
