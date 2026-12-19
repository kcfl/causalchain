"""Unit tests for CausalChain health and system status endpoints.

These tests use mocked/override dependencies and do NOT prove live PostgreSQL
or Redis connectivity. See test_health_integration.py for live Docker checks.
"""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime

import pytest
from fastapi.testclient import TestClient
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError

from app.config import Settings
from app.health import (
    DependenciesStatus,
    DependencyCheck,
    DependencyManager,
    LiveResponse,
    ReadyResponse,
    SystemStatusResponse,
)
from app.main import create_app, get_health_checker

SECRET_DSN = "postgresql://secret_user:super_secret_pw@internal-db:5432/prod"
SECRET_REDIS = "redis://:redis_secret_token@internal-redis:6379/0"


class FakeHealthChecker:
    def __init__(self, deps: DependenciesStatus) -> None:
        self.deps = deps

    async def check_all(self) -> DependenciesStatus:
        return self.deps


def _healthy_deps() -> DependenciesStatus:
    return DependenciesStatus(
        postgres=DependencyCheck(status="healthy", latency_ms=1.8),
        redis=DependencyCheck(status="healthy", latency_ms=0.9),
    )


def _make_app(deps: DependenciesStatus | None = None):
    app = create_app(
        settings=Settings(
            app_name="causalchain-api",
            postgres_dsn=SECRET_DSN,
            redis_url=SECRET_REDIS,
            dependency_timeout_seconds=0.1,
        )
    )
    checker = FakeHealthChecker(deps or _healthy_deps())
    app.dependency_overrides[get_health_checker] = lambda: checker
    return app, checker


async def test_liveness_returns_200_and_valid_schema() -> None:
    app, _ = _make_app()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.get("/health/live")
    assert resp.status_code == 200
    parsed = LiveResponse.model_validate(resp.json())
    assert parsed.status == "alive"
    assert parsed.service == "causalchain-api"


async def test_readiness_both_healthy_returns_200() -> None:
    app, _ = _make_app(_healthy_deps())
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.get("/health/ready")
    assert resp.status_code == 200
    parsed = ReadyResponse.model_validate(resp.json())
    assert parsed.status == "ready"
    assert parsed.dependencies.postgres.status == "healthy"
    assert parsed.dependencies.redis.status == "healthy"


async def test_readiness_postgres_unavailable_returns_503_and_keeps_live_200() -> None:
    deps = DependenciesStatus(
        postgres=DependencyCheck(status="unhealthy", error="unavailable"),
        redis=DependencyCheck(status="healthy", latency_ms=1.0),
    )
    app, _ = _make_app(deps)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        ready_resp = await client.get("/health/ready")
        live_resp = await client.get("/health/live")
    assert ready_resp.status_code == 503
    parsed = ReadyResponse.model_validate(ready_resp.json())
    assert parsed.status == "not_ready"
    assert parsed.dependencies.postgres.status == "unhealthy"
    assert parsed.dependencies.redis.status == "healthy"
    assert live_resp.status_code == 200


async def test_readiness_redis_unavailable_returns_503() -> None:
    deps = DependenciesStatus(
        postgres=DependencyCheck(status="healthy", latency_ms=2.1),
        redis=DependencyCheck(status="unhealthy", error="unavailable"),
    )
    app, _ = _make_app(deps)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.get("/health/ready")
    assert resp.status_code == 503
    parsed = ReadyResponse.model_validate(resp.json())
    assert parsed.status == "not_ready"
    assert parsed.dependencies.postgres.status == "healthy"
    assert parsed.dependencies.redis.status == "unhealthy"


async def test_readiness_both_unavailable_returns_503() -> None:
    deps = DependenciesStatus(
        postgres=DependencyCheck(status="unhealthy", error="unavailable"),
        redis=DependencyCheck(status="unhealthy", error="unavailable"),
    )
    app, _ = _make_app(deps)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.get("/health/ready")
    assert resp.status_code == 503
    parsed = ReadyResponse.model_validate(resp.json())
    assert parsed.status == "not_ready"


async def test_dependency_timeout_returns_sanitized_timeout_error() -> None:
    class SlowRedis:
        async def ping(self) -> bool:
            await asyncio.sleep(0.5)
            return True

    settings = Settings(
        postgres_dsn=SECRET_DSN,
        redis_url=SECRET_REDIS,
        dependency_timeout_seconds=0.05,
    )
    manager = DependencyManager(settings)
    manager._redis = SlowRedis()  # type: ignore[assignment]

    async def slow_pg_pool(*, log_failure: bool = False):
        await asyncio.sleep(0.5)
        return None

    manager._ensure_pg_pool = slow_pg_pool  # type: ignore[method-assign]

    deps = await manager.check_all()
    assert deps.postgres.status == "unhealthy"
    assert deps.postgres.error == "timeout"
    assert deps.redis.status == "unhealthy"
    assert deps.redis.error == "timeout"


async def test_recovery_after_dependency_restoration() -> None:
    down = DependenciesStatus(
        postgres=DependencyCheck(status="healthy", latency_ms=2.0),
        redis=DependencyCheck(status="unhealthy", error="unavailable"),
    )
    app, checker = _make_app(down)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        first = await client.get("/health/ready")
        assert first.status_code == 503

        checker.deps = _healthy_deps()
        second = await client.get("/health/ready")
        assert second.status_code == 200
        assert ReadyResponse.model_validate(second.json()).status == "ready"


async def test_system_status_schema_and_values() -> None:
    app, _ = _make_app(_healthy_deps())
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.get("/api/v1/system/status")
    assert resp.status_code == 200
    parsed = SystemStatusResponse.model_validate(resp.json())
    assert parsed.application == "causalchain-api"
    assert parsed.ready is True
    assert parsed.status == "ready"
    assert parsed.uptime_seconds >= 0.0
    assert isinstance(parsed.timestamp, datetime)
    assert parsed.timestamp.tzinfo is not None


@pytest.mark.parametrize(
    "exc",
    [
        ConnectionRefusedError(f"failed connecting to {SECRET_DSN}"),
        RuntimeError(f"auth failed for {SECRET_REDIS}"),
    ],
)
async def test_sensitive_error_details_excluded_from_responses(exc: Exception) -> None:
    class BrokenRedis:
        async def ping(self) -> bool:
            raise exc

    class BrokenPool:
        def acquire(self, timeout: float):
            raise exc

    settings = Settings(
        postgres_dsn=SECRET_DSN,
        redis_url=SECRET_REDIS,
        dependency_timeout_seconds=0.1,
    )
    manager = DependencyManager(settings)
    manager._pg_pool = BrokenPool()  # type: ignore[assignment]
    manager._redis = BrokenRedis()  # type: ignore[assignment]

    app = create_app(settings=settings, dependencies=manager)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.get("/health/ready")
        status_resp = await client.get("/api/v1/system/status")

    assert resp.status_code == 503
    assert status_resp.status_code == 200
    for body in (resp.text, status_resp.text):
        for leaked in (
            "secret_user",
            "super_secret_pw",
            "redis_secret_token",
            "internal-db",
            "internal-redis",
            "Traceback",
            SECRET_DSN,
            SECRET_REDIS,
        ):
            assert leaked not in body
    parsed = ReadyResponse.model_validate(resp.json())
    assert parsed.dependencies.postgres.error == "unavailable"
    assert parsed.dependencies.redis.error == "unavailable"


async def test_unconfigured_dependencies_do_not_crash_startup() -> None:
    app = create_app(settings=Settings(postgres_dsn="", redis_url=""))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        live = await client.get("/health/live")
        ready = await client.get("/health/ready")
    assert live.status_code == 200
    assert ready.status_code == 503
    parsed = ReadyResponse.model_validate(ready.json())
    assert parsed.dependencies.postgres.error == "not_configured"
    assert parsed.dependencies.redis.error == "not_configured"


@pytest.mark.parametrize(
    "bad_redis_url",
    [
        "http://bad_user:bad_secret_pw@invalid-redis:notaport/0",
        "redis://bad_user:bad_secret_pw@invalid-redis:notaport/0",
        "not-a-url-bad_secret_pw",
    ],
)
def test_malformed_redis_url_survives_lifespan_startup_and_shutdown(
    bad_redis_url: str,
    caplog: pytest.LogCaptureFixture,
    capsys: pytest.CaptureFixture[str],
) -> None:
    settings = Settings(
        app_name="causalchain-api",
        postgres_dsn="",
        redis_url=bad_redis_url,
        dependency_timeout_seconds=0.1,
    )
    app = create_app(settings=settings)
    with caplog.at_level(logging.DEBUG):
        with TestClient(app) as client:
            live = client.get("/health/live")
            ready = client.get("/health/ready")
            sys_status = client.get("/api/v1/system/status")

    assert live.status_code == 200
    assert LiveResponse.model_validate(live.json()).status == "alive"

    assert ready.status_code == 503
    parsed_ready = ReadyResponse.model_validate(ready.json())
    assert parsed_ready.dependencies.redis.status == "unhealthy"
    assert parsed_ready.dependencies.redis.error == "unavailable"

    assert sys_status.status_code == 200
    parsed_status = SystemStatusResponse.model_validate(sys_status.json())
    assert parsed_status.ready is False
    assert parsed_status.dependencies.redis.status == "unhealthy"
    assert parsed_status.dependencies.redis.error == "unavailable"

    captured = capsys.readouterr()
    combined_output = "\n".join([live.text, ready.text, sys_status.text, caplog.text, captured.out])
    for leaked in ("bad_user", "bad_secret_pw", "invalid-redis", bad_redis_url, "Traceback"):
        assert leaked not in combined_output


def test_pool_size_validation_rejects_min_greater_than_max() -> None:
    with pytest.raises(ValidationError, match="db_pool_min_size"):
        Settings(db_pool_min_size=6, db_pool_max_size=5)

    valid = Settings(db_pool_min_size=3, db_pool_max_size=3)
    assert valid.db_pool_min_size == 3
    assert valid.db_pool_max_size == 3


def test_settings_repr_masks_sensitive_values() -> None:
    settings = Settings(
        postgres_dsn=SECRET_DSN,
        postgres_password="raw_secret_p@ss:w/rd#1?%2+",
        redis_url=SECRET_REDIS,
    )
    rendered = repr(settings)
    for leaked in ("super_secret_pw", "raw_secret_p@ss:w/rd#1?%2+", "redis_secret_token"):
        assert leaked not in rendered


async def test_discrete_postgres_credentials_preserve_reserved_url_characters(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured_kwargs: dict[str, object] = {}
    tricky_password = "p@ss:w/rd#1?%2+ space"

    async def fake_create_pool(**kwargs: object) -> object:
        captured_kwargs.update(kwargs)
        return object()

    monkeypatch.setattr("app.health.asyncpg.create_pool", fake_create_pool)

    settings = Settings(
        postgres_host="pg-internal",
        postgres_port=5433,
        postgres_db="causalchain_test",
        postgres_user="cc:user@dev",
        postgres_password=tricky_password,
    )
    manager = DependencyManager(settings)
    pool = await manager._ensure_pg_pool()

    assert pool is not None
    assert "dsn" not in captured_kwargs
    assert captured_kwargs["host"] == "pg-internal"
    assert captured_kwargs["port"] == 5433
    assert captured_kwargs["database"] == "causalchain_test"
    assert captured_kwargs["user"] == "cc:user@dev"
    assert captured_kwargs["password"] == tricky_password
