"""Unit tests for GET /api/v1/pipeline/health."""

from __future__ import annotations

import urllib.error
from datetime import UTC, datetime
from typing import Any

import pytest
from httpx import ASGITransport, AsyncClient
from redis.exceptions import ResponseError

from app.config import Settings
from app.main import create_app
from app.pipeline_health import (
    ComponentProbeEvidence,
    OutboxBacklogEvidence,
    PipelineHealthRepository,
    PipelineHealthResponse,
    ProjectionFreshnessEvidence,
    RedisConsumerDetail,
    RedisPipelineGroupEvidence,
)
from app.tracking import TrackingUnavailableError


class _StubPipelineHealthReader:
    def __init__(self, result: PipelineHealthResponse | Exception) -> None:
        self._result = result

    async def get_health(self) -> PipelineHealthResponse:
        if isinstance(self._result, Exception):
            raise self._result
        return self._result


def _make_deps(
    *,
    outbox_row: dict[str, Any] | None = None,
    proj_row: dict[str, Any] | None = None,
    pg_exc: Exception | None = None,
    pg_none: bool = False,
    redis_obj: object | None = None,
    redis_none: bool = False,
) -> tuple[object, dict[str, object]]:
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
            if pg_exc is not None:
                raise pg_exc
            if "FROM shipment_outbox" in sql:
                return outbox_row
            if "FROM tracking_projections" in sql:
                return proj_row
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
        async def get_pg_pool(self) -> _Pool | None:
            return None if pg_none else _Pool()

        async def get_redis_client(self) -> object | None:
            return None if redis_none else redis_obj

    return _Deps(), captured_tx


def _sample_health() -> PipelineHealthResponse:
    now = datetime(2026, 12, 28, 10, 0, 0, tzinfo=UTC)
    return PipelineHealthResponse(
        observed_at=now,
        outbox=OutboxBacklogEvidence(
            pending_count=0,
            oldest_pending_age_seconds=None,
            failed_count=0,
        ),
        projections=ProjectionFreshnessEvidence(
            total_shipments=4,
            projected_shipments=4,
            latest_projected_at=now,
        ),
        redis_consumer_group=RedisPipelineGroupEvidence(
            status="available",
            stream="causalchain:shipments:v1",
            consumer_group="tracking-projector-v1",
            pending_entries=0,
            lag=0,
            consumers=1,
            consumer_details=[RedisConsumerDetail(name="worker-1", pending=0, idle_ms=250)],
        ),
        worker_probe=ComponentProbeEvidence(
            status="healthy",
            http_status=200,
            latency_ms=1.5,
            last_projected_at=now,
            failures_total=0,
        ),
        publisher_probe=ComponentProbeEvidence(
            status="healthy",
            http_status=200,
            latency_ms=1.2,
            last_published_at=now,
            failures_total=0,
        ),
    )


async def test_pipeline_health_endpoint_200_503_and_openapi() -> None:
    app_ok = create_app(
        settings=Settings(),
        pipeline_health_reader=_StubPipelineHealthReader(_sample_health()),
    )
    async with AsyncClient(transport=ASGITransport(app=app_ok), base_url="http://test") as client:
        resp = await client.get("/api/v1/pipeline/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["observed_at"].endswith("Z")
    assert body["redis_consumer_group"]["scope"] == "consumer_group_wide"
    assert body["worker_probe"]["status"] == "healthy"
    assert body["publisher_probe"]["status"] == "healthy"

    op = app_ok.openapi()["paths"]["/api/v1/pipeline/health"]["get"]
    assert {"200", "503"}.issubset(set(op["responses"].keys()))

    app_timeout = create_app(
        settings=Settings(),
        pipeline_health_reader=_StubPipelineHealthReader(TrackingUnavailableError("timeout")),
    )
    async with AsyncClient(
        transport=ASGITransport(app=app_timeout), base_url="http://test"
    ) as client:
        r_to = await client.get("/api/v1/pipeline/health")
    assert r_to.status_code == 503
    assert r_to.json() == {
        "detail": "Pipeline health evidence is temporarily unavailable.",
        "error_code": "DATABASE_TIMEOUT",
    }

    app_down = create_app(
        settings=Settings(),
        pipeline_health_reader=_StubPipelineHealthReader(TrackingUnavailableError("unavailable")),
    )
    async with AsyncClient(transport=ASGITransport(app=app_down), base_url="http://test") as client:
        r_down = await client.get("/api/v1/pipeline/health")
    assert r_down.status_code == 503
    assert r_down.json()["error_code"] == "DATABASE_UNAVAILABLE"
    assert "Traceback" not in r_down.text


@pytest.mark.parametrize("body", [{}, {"status": "not_ready"}, {"status": "alive"}])
async def test_probe_requires_explicit_ready_body(body: dict[str, str]) -> None:
    deps, _ = _make_deps(
        outbox_row={"pending_count": 0, "failed_count": 0, "oldest_pending_age_seconds": None},
        proj_row={"total_shipments": 0, "projected_shipments": 0, "latest_projected_at": None},
        redis_none=True,
    )
    repo = PipelineHealthRepository(
        deps,  # type: ignore[arg-type]
        timeout_seconds=1.0,
        stream_name="causalchain:shipments:v1",
        consumer_group="tracking-projector-v1",
        worker_health_url="http://worker:9102",
        publisher_health_url="http://publisher:9101",
        http_getter=lambda *_: (200, body),
    )
    health = await repo.get_health()
    for probe in (health.worker_probe, health.publisher_probe):
        assert probe.http_status == 200
        assert probe.status == "unavailable"


async def test_pipeline_health_repository_healthy_full_evidence() -> None:
    t_proj = datetime(2026, 12, 28, 9, 59, 0, tzinfo=UTC)
    t_pub = datetime(2026, 12, 28, 9, 58, 50, tzinfo=UTC)

    class _RedisOk:
        async def xinfo_groups(self, _stream: str):
            return [
                {
                    b"name": b"tracking-projector-v1",
                    b"pending": 1,
                    b"lag": 2,
                    b"consumers": 1,
                }
            ]

        async def xinfo_consumers(self, _stream: str, _group: str):
            return [{b"name": b"worker-a", b"pending": 1, b"idle": 4200}]

    def _http_get(url: str, _timeout: float) -> tuple[int, dict[str, Any]]:
        if url == "http://worker:9102/health/ready":
            return 200, {"status": "ready"}
        if url == "http://worker:9102/metrics":
            return 200, {
                "last_projected_at": "2026-12-28T09:59:00Z",
                "projection_failures_total": 3,
                "last_error_category": "db_timeout",
            }
        if url == "http://publisher:9101/health/ready":
            return 200, {"status": "ready"}
        if url == "http://publisher:9101/metrics":
            return 200, {
                "last_publish_success_at": "2026-12-28T09:58:50Z",
                "publish_failures_total": 0,
                "last_error_category": None,
            }
        raise AssertionError(f"unexpected URL {url}")

    deps, captured_tx = _make_deps(
        outbox_row={"pending_count": 2, "failed_count": 1, "oldest_pending_age_seconds": 12.3456},
        proj_row={"total_shipments": 10, "projected_shipments": 8, "latest_projected_at": t_proj},
        redis_obj=_RedisOk(),
    )
    repo = PipelineHealthRepository(
        deps,  # type: ignore[arg-type]
        timeout_seconds=2.0,
        stream_name="causalchain:shipments:v1",
        consumer_group="tracking-projector-v1",
        worker_health_url="http://worker:9102/",
        publisher_health_url="http://publisher:9101/",
        http_getter=_http_get,
    )
    res = await repo.get_health()
    assert captured_tx == {"isolation": "repeatable_read", "readonly": True}
    assert res.outbox.pending_count == 2
    assert res.outbox.failed_count == 1
    assert res.outbox.oldest_pending_age_seconds == 12.346
    assert res.projections.total_shipments == 10
    assert res.projections.projected_shipments == 8
    assert res.projections.latest_projected_at == t_proj
    assert res.redis_consumer_group.status == "available"
    assert res.redis_consumer_group.pending_entries == 1
    assert res.redis_consumer_group.lag == 2
    assert res.redis_consumer_group.consumers == 1
    assert res.redis_consumer_group.consumer_details == [
        RedisConsumerDetail(name="worker-a", pending=1, idle_ms=4200)
    ]
    assert res.worker_probe.status == "healthy"
    assert res.worker_probe.http_status == 200
    assert res.worker_probe.last_projected_at == t_proj
    assert res.worker_probe.failures_total == 3
    assert res.worker_probe.last_error_category == "db_timeout"
    assert res.publisher_probe.status == "healthy"
    assert res.publisher_probe.last_published_at == t_pub
    assert res.publisher_probe.failures_total == 0
    assert res.publisher_probe.last_error_category is None


async def test_pipeline_health_probe_failures_and_unconfigured() -> None:
    def _http_get(url: str, _timeout: float) -> tuple[int, dict[str, Any]]:
        if "worker:9102" in url:
            raise ConnectionRefusedError("refused")
        if url.endswith("/health/ready"):
            return 503, {"status": "not_ready"}
        if url.endswith("/metrics"):
            return 200, {
                "publish_failures_total": True,  # bool must be ignored
                "last_error_category": "redis_unavailable",
            }
        raise AssertionError(f"unexpected URL {url}")

    deps, _ = _make_deps(
        outbox_row={"pending_count": 0, "failed_count": 0, "oldest_pending_age_seconds": None},
        proj_row={"total_shipments": 0, "projected_shipments": 0, "latest_projected_at": None},
        redis_none=True,
    )
    repo = PipelineHealthRepository(
        deps,  # type: ignore[arg-type]
        timeout_seconds=2.0,
        stream_name="causalchain:shipments:v1",
        consumer_group="tracking-projector-v1",
        worker_health_url="http://worker:9102",
        publisher_health_url="http://publisher:9101",
        http_getter=_http_get,
    )
    res = await repo.get_health()
    assert res.worker_probe.status == "unavailable"
    assert res.worker_probe.error == "unreachable"
    assert res.publisher_probe.status == "unhealthy"
    assert res.publisher_probe.http_status == 503
    assert res.publisher_probe.error == "http_503"
    assert res.publisher_probe.failures_total is None
    assert res.publisher_probe.last_error_category == "redis_unavailable"
    assert res.redis_consumer_group.status == "unavailable"
    assert res.redis_consumer_group.error == "not_configured"
    assert res.redis_consumer_group.pending_entries is None
    assert res.redis_consumer_group.lag is None

    # Unset URLs return not_configured cleanly without making HTTP calls.
    repo_unconf = PipelineHealthRepository(
        deps,  # type: ignore[arg-type]
        timeout_seconds=2.0,
        stream_name="causalchain:shipments:v1",
        consumer_group="tracking-projector-v1",
        http_getter=lambda *_a: (_ for _ in ()).throw(AssertionError("should not call")),
    )
    res_unconf = await repo_unconf.get_health()
    assert res_unconf.worker_probe.status == "unavailable"
    assert res_unconf.worker_probe.error == "not_configured"
    assert res_unconf.publisher_probe.status == "unavailable"
    assert res_unconf.publisher_probe.error == "not_configured"


async def test_pipeline_health_urlerror_timeout_and_redis_group_errors() -> None:
    def _http_timeout(url: str, _timeout: float) -> tuple[int, dict[str, Any]]:
        raise urllib.error.URLError(TimeoutError("timed out"))

    class _RedisMissingStream:
        async def xinfo_groups(self, _stream: str):
            raise ResponseError("ERR no such key")

    deps, _ = _make_deps(
        outbox_row={"pending_count": 0, "failed_count": 0, "oldest_pending_age_seconds": None},
        proj_row={"total_shipments": 0, "projected_shipments": 0, "latest_projected_at": None},
        redis_obj=_RedisMissingStream(),
    )
    repo = PipelineHealthRepository(
        deps,  # type: ignore[arg-type]
        timeout_seconds=1.0,
        stream_name="causalchain:shipments:v1",
        consumer_group="tracking-projector-v1",
        worker_health_url="http://worker:9102",
        publisher_health_url="http://publisher:9101",
        http_getter=_http_timeout,
    )
    res = await repo.get_health()
    assert res.worker_probe.error == "timeout"
    assert res.publisher_probe.error == "timeout"
    assert res.redis_consumer_group.status == "unavailable"
    assert res.redis_consumer_group.error == "group_not_found"
    assert res.redis_consumer_group.pending_entries is None
    assert res.redis_consumer_group.lag is None

    # Best-effort XINFO CONSUMERS failure preserves group-wide metrics.
    class _RedisConsumersErr:
        async def xinfo_groups(self, _stream: str):
            return [{b"name": b"tracking-projector-v1", b"pending": 0, b"lag": 0, b"consumers": 1}]

        async def xinfo_consumers(self, _stream: str, _group: str):
            raise OSError("boom")

    deps2, _ = _make_deps(
        outbox_row={"pending_count": 0, "failed_count": 0, "oldest_pending_age_seconds": None},
        proj_row={"total_shipments": 1, "projected_shipments": 1, "latest_projected_at": None},
        redis_obj=_RedisConsumersErr(),
    )
    repo2 = PipelineHealthRepository(
        deps2,  # type: ignore[arg-type]
        timeout_seconds=1.0,
        stream_name="causalchain:shipments:v1",
        consumer_group="tracking-projector-v1",
    )
    res2 = await repo2.get_health()
    assert res2.redis_consumer_group.status == "available"
    assert res2.redis_consumer_group.pending_entries == 0
    assert res2.redis_consumer_group.consumer_details == []


@pytest.mark.parametrize(
    ("pg_exc", "pg_none", "expected"),
    [
        (TimeoutError("secret_pw"), False, "timeout"),
        (ConnectionRefusedError("secret_pw"), False, "unavailable"),
        (None, True, "unavailable"),
    ],
)
async def test_pipeline_health_pg_errors_raise_sanitized(
    pg_exc: Exception | None,
    pg_none: bool,
    expected: str,
) -> None:
    deps, _ = _make_deps(pg_exc=pg_exc, pg_none=pg_none)
    repo = PipelineHealthRepository(
        deps,  # type: ignore[arg-type]
        timeout_seconds=1.0,
        stream_name="causalchain:shipments:v1",
        consumer_group="tracking-projector-v1",
    )
    with pytest.raises(TrackingUnavailableError) as exc_info:
        await repo.get_health()
    assert str(exc_info.value) == expected
    assert "secret_pw" not in str(exc_info.value)
