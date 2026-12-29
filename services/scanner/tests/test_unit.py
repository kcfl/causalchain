"""Unit tests for the CausalChain shipment-scanner service (no live DB required)."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path
from uuid import uuid4

import asyncpg
import pytest
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError

from app.config import Settings
from app.db import DatabaseUnavailableError
from app.events import EventType, canonical_request_hash, is_transition_allowed, normalize_utc
from app.main import create_app, get_repository
from app.migrate import MigrationError
from app.migrate import main as migrate_main
from app.models import (
    AppendEventRequest,
    CreateShipmentRequest,
    validate_idempotency_key,
    validate_tracking_id,
)
from app.repository import ShipmentRepository


@pytest.mark.parametrize(
    "metadata",
    [r'{"nested":["private\u0000value"]}', '{"private":1e999}', r'{"nested":["private\ud800"]}'],
)
async def test_invalid_jsonb_metadata_is_rejected_before_storage(metadata: str) -> None:
    app = create_app(settings=Settings())
    body = (
        '{"tracking_id":"CC-BAD","origin_facility":"DEL","destination_facility":"MAA",'
        '"metadata":' + metadata + "}"
    )
    async with AsyncClient(
        transport=ASGITransport(app=app, raise_app_exceptions=False), base_url="http://test"
    ) as client:
        response = await client.post(
            "/api/v1/shipments",
            content=body,
            headers={"Content-Type": "application/json", "Idempotency-Key": "metadata-test"},
        )
    assert response.status_code == 422
    assert "private" not in response.text


def test_valid_lifecycle_and_repeated_facility_visits() -> None:
    path = [
        EventType.SHIPMENT_CREATED,
        EventType.PICKED_UP,
        EventType.ARRIVED_AT_FACILITY,
        EventType.ARRIVED_AT_FACILITY,
        EventType.DEPARTED_FACILITY,
        EventType.IN_TRANSIT,
        EventType.IN_TRANSIT,
        EventType.ARRIVED_AT_FACILITY,
        EventType.DEPARTED_FACILITY,
        EventType.OUT_FOR_DELIVERY,
        EventType.DELIVERED,
    ]
    for cur, nxt in zip(path, path[1:], strict=False):
        assert is_transition_allowed(cur, nxt), f"Expected {cur} -> {nxt} to be allowed"


def test_delivery_exception_recovery_paths() -> None:
    assert is_transition_allowed(EventType.SHIPMENT_CREATED, EventType.DELIVERY_EXCEPTION)
    assert is_transition_allowed(EventType.OUT_FOR_DELIVERY, EventType.DELIVERY_EXCEPTION)
    for recovery in (
        EventType.PICKED_UP,
        EventType.ARRIVED_AT_FACILITY,
        EventType.IN_TRANSIT,
        EventType.OUT_FOR_DELIVERY,
        EventType.DELIVERY_EXCEPTION,
    ):
        assert is_transition_allowed(EventType.DELIVERY_EXCEPTION, recovery)


def test_terminal_delivered_rejects_all_subsequent_events() -> None:
    for nxt in EventType:
        assert not is_transition_allowed(EventType.DELIVERED, nxt)


def test_invalid_transitions_rejected() -> None:
    assert not is_transition_allowed(EventType.SHIPMENT_CREATED, EventType.DELIVERED)
    assert not is_transition_allowed(EventType.SHIPMENT_CREATED, EventType.OUT_FOR_DELIVERY)
    assert not is_transition_allowed(EventType.PICKED_UP, EventType.DELIVERED)
    assert not is_transition_allowed(EventType.ARRIVED_AT_FACILITY, EventType.PICKED_UP)
    assert not is_transition_allowed(EventType.OUT_FOR_DELIVERY, EventType.PICKED_UP)


def test_canonical_hash_is_deterministic_across_key_order_and_tz() -> None:
    ist = timezone(timedelta(hours=5, minutes=30))
    t_ist = datetime(2026, 12, 20, 12, 30, tzinfo=ist)
    t_utc = datetime(2026, 12, 20, 7, 0, tzinfo=UTC)
    assert normalize_utc(t_ist) == t_utc
    h1 = canonical_request_hash({"b": 1, "a": 2, "t": normalize_utc(t_ist).isoformat()})
    h2 = canonical_request_hash({"t": t_utc.isoformat(), "a": 2, "b": 1})
    assert h1 == h2


def test_request_model_validation_enforces_tz_and_bounds() -> None:
    with pytest.raises(ValidationError):
        AppendEventRequest(
            event_type=EventType.PICKED_UP,
            facility_id="DEL",
            occurred_at=datetime(2026, 12, 20, 7, 0),  # naive
        )

    with pytest.raises(ValidationError):
        CreateShipmentRequest(
            tracking_id="CC-TEST-001",
            origin_facility="DEL",
            destination_facility="MAA",
            metadata={f"k{i}": i for i in range(17)},
        )

    with pytest.raises(ValueError):
        validate_tracking_id("bad tracking!")

    with pytest.raises(ValueError):
        validate_idempotency_key("bad key with spaces")


def test_settings_hides_credentials_and_validates_pool_bounds() -> None:
    pg_pw = "SCANNER_SECRET_PG_PW"
    dsn = f"postgresql://u:{pg_pw}@db:5432/app"
    with pytest.raises(ValidationError) as exc_info:
        Settings(
            postgres_password=pg_pw,
            postgres_dsn=dsn,
            db_pool_min_size=12,
            db_pool_max_size=4,
        )
    rendered = f"{exc_info.value}\n{exc_info.value!r}"
    assert pg_pw not in rendered
    assert "postgresql://" not in rendered


def test_uvicorn_startup_invalid_config_exits_cleanly_without_traceback() -> None:
    secret = "SCANNER_SUBPROC_SECRET"
    env = os.environ.copy()
    env.update(
        {
            "SCANNER_DB_POOL_MIN_SIZE": "12",
            "SCANNER_DB_POOL_MAX_SIZE": "2",
            "SCANNER_POSTGRES_PASSWORD": secret,
            "SCANNER_POSTGRES_DSN": f"postgresql://u:{secret}@db:5432/app",
        }
    )
    scanner_dir = Path(__file__).resolve().parents[1]
    result = subprocess.run(
        [sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", "0"],
        cwd=scanner_dir,
        env=env,
        capture_output=True,
        text=True,
        timeout=15,
        check=False,
    )
    assert result.returncode != 0
    combined = f"{result.stdout}\n{result.stderr}"
    assert secret not in combined
    assert "Traceback" not in combined
    json_lines = [line for line in result.stdout.splitlines() if line.strip().startswith("{")]
    assert json_lines
    payload = json.loads(json_lines[0])
    assert payload["event"] == "config_validation_failed"


class _DummyTx:
    async def __aenter__(self):
        return self

    async def __aexit__(self, *_args):
        return False


class _UniqueConflictConn:
    def transaction(self) -> _DummyTx:
        return _DummyTx()

    async def execute(self, *_args, **_kwargs) -> str:
        raise asyncpg.UniqueViolationError("duplicate key value")


class _AcquireCtx:
    def __init__(self, conn):
        self._conn = conn

    async def __aenter__(self):
        return self._conn

    async def __aexit__(self, *_args):
        return False


class _FakePool:
    def __init__(self, conn):
        self._conn = conn

    def acquire(self, timeout: float):
        return _AcquireCtx(self._conn)


class _FakeDB:
    def __init__(self, conn):
        self._pool = _FakePool(conn)

    async def require_pool(self):
        return self._pool


@pytest.mark.parametrize(
    ("replay_exc", "expected_detail", "expected_code"),
    [
        (ConnectionResetError("lost socket secret_pw"), "unavailable", "DATABASE_UNAVAILABLE"),
        (TimeoutError("timed out secret_pw"), "timeout", "DATABASE_TIMEOUT"),
        (
            asyncpg.TooManyConnectionsError("pool exhausted secret_pw"),
            "unavailable",
            "DATABASE_UNAVAILABLE",
        ),
    ],
)
async def test_replay_transient_db_failure_returns_sanitized_503(
    monkeypatch: pytest.MonkeyPatch,
    replay_exc: Exception,
    expected_detail: str,
    expected_code: str,
) -> None:
    repo = ShipmentRepository(_FakeDB(_UniqueConflictConn()), timeout_seconds=1.0)  # type: ignore[arg-type]

    async def broken_replay(*_args, **_kwargs):
        raise replay_exc

    monkeypatch.setattr(repo, "_fetch_created_replay", broken_replay)

    app = create_app(settings=Settings())
    app.dependency_overrides[get_repository] = lambda: repo
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        resp = await client.post(
            "/api/v1/shipments",
            headers={"Idempotency-Key": "replay-fail-key"},
            json={
                "tracking_id": "CC-REPLAY-001",
                "origin_facility": "DEL",
                "destination_facility": "MAA",
            },
        )
    assert resp.status_code == 503
    assert resp.json()["error_code"] == expected_code
    assert "secret_pw" not in resp.text
    assert "Traceback" not in resp.text
    with pytest.raises(DatabaseUnavailableError, match=expected_detail):
        await repo.create_shipment(
            CreateShipmentRequest(
                tracking_id="CC-REPLAY-001",
                origin_facility="DEL",
                destination_facility="MAA",
            ),
            idempotency_key="replay-fail-key",
            correlation_id=uuid4(),
        )


async def test_fetch_created_replay_missing_event_row_raises_unavailable() -> None:
    class _PartialReplayConn:
        async def fetchrow(self, sql: str, *_args, **_kwargs):
            if "FROM shipments" in sql:
                return {
                    "id": uuid4(),
                    "tracking_id": "CC-PART-001",
                    "origin_facility": "DEL",
                    "destination_facility": "MAA",
                    "schema_version": 1,
                    "created_at": datetime.now(UTC),
                    "metadata": {},
                    "request_hash": "abc",
                }
            return None

    repo = ShipmentRepository(_FakeDB(_PartialReplayConn()), timeout_seconds=1.0)  # type: ignore[arg-type]
    with pytest.raises(DatabaseUnavailableError, match="unavailable"):
        await repo._fetch_created_replay(
            _FakePool(_PartialReplayConn()),  # type: ignore[arg-type]
            idempotency_key="k1",
            request_hash="abc",
        )


@pytest.mark.parametrize(
    ("exc", "expected_reason"),
    [
        (
            MigrationError("ROLE_VERIFICATION_REQUIRED", "secret_pw_must_not_leak"),
            "ROLE_VERIFICATION_REQUIRED",
        ),
        (
            MigrationError("MANAGED_ROLE_OID_MISMATCH", "secret_pw_must_not_leak"),
            "MANAGED_ROLE_OID_MISMATCH",
        ),
        (
            MigrationError("METADATA_OWNER_MISMATCH", "secret_pw_must_not_leak"),
            "METADATA_OWNER_MISMATCH",
        ),
        (RuntimeError("unexpected_secret_pw"), None),
    ],
)
def test_migrate_main_emits_sanitized_reason_code(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    exc: Exception,
    expected_reason: str | None,
) -> None:
    async def boom() -> None:
        raise exc

    monkeypatch.setattr("app.migrate._run", boom)
    with pytest.raises(SystemExit) as exit_info:
        migrate_main()

    assert exit_info.value.code == 1
    captured = capsys.readouterr()
    assert "secret_pw" not in f"{captured.out}\n{captured.err}"
    assert "Traceback" not in f"{captured.out}\n{captured.err}"
    payload = json.loads(captured.err.strip())
    assert payload["event"] == "migration_failed"
    assert payload["error_type"] == type(exc).__name__
    assert payload.get("reason_code") == expected_reason
