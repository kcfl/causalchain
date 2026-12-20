"""Live integration tests for the CausalChain shipment-scanner service.

Requires an isolated Docker Compose stack with PostgreSQL, scanner-migrate,
and scanner running. Tests all Phase 3B.1 ingestion, concurrency, outbox,
permission, migration, and failure-recovery guarantees against real Postgres.
"""

from __future__ import annotations

import asyncio
import os
import subprocess
import time
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import httpx
import pytest

SCANNER_URL = os.getenv("SCANNER_TEST_BASE_URL", "http://127.0.0.1:8001")
API_URL = os.getenv("API_TEST_BASE_URL", "http://127.0.0.1:8000")
PG_HOST = os.getenv("SCANNER_TEST_PG_HOST", "127.0.0.1")
PG_PORT = int(os.getenv("SCANNER_TEST_PG_PORT", "5432"))
COMPOSE_PROJECT = os.getenv("SCANNER_TEST_COMPOSE_PROJECT", "")
PG_USER = os.getenv("POSTGRES_USER", "causalchain")
PG_PASSWORD = os.getenv("POSTGRES_PASSWORD", "causalchain_local_dev")
PG_DB = os.getenv("POSTGRES_DB", "causalchain")
SCANNER_DB_USER = os.getenv("SCANNER_DB_USER", "scanner_app")
SCANNER_DB_PASSWORD = os.getenv("SCANNER_DB_PASSWORD", "scanner_local_dev")
API_DB_USER = os.getenv("API_DB_USER", "api_readonly")

pytestmark = pytest.mark.integration


def _tracking_id(prefix: str = "CC-INT") -> str:
    return f"{prefix}-{uuid4().hex[:10].upper()}"


def _compose(*args: str) -> subprocess.CompletedProcess[str]:
    cmd = ["docker", "compose"]
    if COMPOSE_PROJECT:
        cmd.extend(["-p", COMPOSE_PROJECT])
    cmd.extend(args)
    return subprocess.run(cmd, capture_output=True, text=True, check=True, timeout=60)


def _psql_exec(sql: str, *, user: str = PG_USER) -> subprocess.CompletedProcess[str]:
    cmd = ["docker", "compose"]
    if COMPOSE_PROJECT:
        cmd.extend(["-p", COMPOSE_PROJECT])
    cmd.extend(["exec", "-T", "postgres", "psql", "-w", "-U", user, "-d", PG_DB, "-tAc", sql])
    return subprocess.run(cmd, capture_output=True, text=True, check=False, timeout=30)


def _psql_tcp_auth(
    sql: str,
    *,
    user: str,
    password: str,
    dbname: str = PG_DB,
) -> subprocess.CompletedProcess[str]:
    """Connect from scanner over TCP (postgres:5432) so Postgres enforces SCRAM auth."""
    script = (
        "import asyncio, os, asyncpg\n"
        "async def main():\n"
        "    conn = await asyncpg.connect(\n"
        "        host='postgres', port=5432,\n"
        "        database=os.environ['AUTH_DB'],\n"
        "        user=os.environ['AUTH_USER'],\n"
        "        password=os.environ['AUTH_PW'],\n"
        "        timeout=5.0,\n"
        "    )\n"
        "    try:\n"
        "        print(await conn.fetchval(os.environ['AUTH_SQL']))\n"
        "    finally:\n"
        "        await conn.close()\n"
        "asyncio.run(main())\n"
    )
    cmd = ["docker", "compose"]
    if COMPOSE_PROJECT:
        cmd.extend(["-p", COMPOSE_PROJECT])
    cmd.extend(
        [
            "exec",
            "-T",
            "-e",
            f"AUTH_DB={dbname}",
            "-e",
            f"AUTH_USER={user}",
            "-e",
            f"AUTH_PW={password}",
            "-e",
            f"AUTH_SQL={sql}",
            "scanner",
            "/app/.venv/bin/python",
            "-c",
            script,
        ]
    )
    return subprocess.run(cmd, capture_output=True, text=True, check=False, timeout=30)


def _role_grants_snapshot(role_name: str, *, dbname: str = PG_DB) -> str:
    sql = (
        "SELECT coalesce(string_agg(table_name || ':' || privilege_type, ',' "
        "ORDER BY table_name, privilege_type), '') "
        "FROM information_schema.role_table_grants "
        f"WHERE grantee = '{role_name}' AND table_schema = 'public';"
    )
    cmd = ["docker", "compose"]
    if COMPOSE_PROJECT:
        cmd.extend(["-p", COMPOSE_PROJECT])
    cmd.extend(["exec", "-T", "postgres", "psql", "-w", "-U", PG_USER, "-d", dbname, "-tAc", sql])
    res = subprocess.run(cmd, capture_output=True, text=True, check=True, timeout=30)
    return res.stdout.strip()


def _create_shipment(client: httpx.Client, tracking_id: str, key: str, **extra: object):
    payload = {
        "tracking_id": tracking_id,
        "origin_facility": "DEL",
        "destination_facility": "MAA",
        **extra,
    }
    return client.post(
        f"{SCANNER_URL}/api/v1/shipments",
        json=payload,
        headers={"Idempotency-Key": key},
        timeout=5.0,
    )


def test_scanner_health_and_existing_api_coexist() -> None:
    assert httpx.get(f"{SCANNER_URL}/health/live", timeout=5.0).status_code == 200
    assert httpx.get(f"{SCANNER_URL}/health/ready", timeout=5.0).status_code == 200
    if os.getenv("API_TEST_BASE_URL") or not COMPOSE_PROJECT:
        assert httpx.get(f"{API_URL}/health/ready", timeout=5.0).status_code == 200


def test_create_shipment_creates_exactly_one_shipment_event_outbox() -> None:
    tid = _tracking_id()
    with httpx.Client() as client:
        resp = _create_shipment(client, tid, f"key-create-{tid}")
    assert resp.status_code == 201
    data = resp.json()
    assert data["replayed"] is False
    assert data["shipment"]["tracking_id"] == tid
    assert data["shipment"]["current_state"] == "SHIPMENT_CREATED"
    assert data["initial_event"]["sequence"] == 1
    assert data["outbox"]["status"] == "PENDING"
    assert data["outbox"]["event_id"] == data["initial_event"]["id"]

    if COMPOSE_PROJECT:
        sid = data["shipment"]["id"]
        assert (
            _psql_exec(f"SELECT count(*) FROM shipments WHERE id = '{sid}'").stdout.strip() == "1"
        )
        assert (
            _psql_exec(
                f"SELECT count(*) FROM shipment_events WHERE shipment_id = '{sid}'"
            ).stdout.strip()
            == "1"
        )
        init_eid = data["initial_event"]["id"]
        assert (
            _psql_exec(
                f"SELECT count(*) FROM shipment_outbox WHERE event_id = '{init_eid}'"
            ).stdout.strip()
            == "1"
        )


def test_valid_lifecycle_invalid_transitions_and_unknown_shipment() -> None:
    tid = _tracking_id()
    base_time = datetime(2026, 12, 20, 7, 0, tzinfo=UTC)
    with httpx.Client() as client:
        assert client.get(f"{SCANNER_URL}/api/v1/shipments/CC-DOES-NOT-EXIST").status_code == 404
        assert (
            client.post(
                f"{SCANNER_URL}/api/v1/shipments/CC-DOES-NOT-EXIST/events",
                headers={"Idempotency-Key": f"missing-{uuid4().hex[:8]}"},
                json={
                    "event_type": "PICKED_UP",
                    "facility_id": "DEL",
                    "occurred_at": base_time.isoformat(),
                },
            ).status_code
            == 404
        )
        assert _create_shipment(client, tid, f"lc-create-{tid}").status_code == 201

        # Invalid jump SHIPMENT_CREATED -> DELIVERED
        bad = client.post(
            f"{SCANNER_URL}/api/v1/shipments/{tid}/events",
            headers={"Idempotency-Key": f"lc-bad-{tid}"},
            json={
                "event_type": "DELIVERED",
                "facility_id": "MAA",
                "occurred_at": base_time.isoformat(),
            },
        )
        assert bad.status_code == 409

        # Full valid lifecycle including exception recovery and repeated facility visit
        steps = [
            ("PICKED_UP", "DEL"),
            ("ARRIVED_AT_FACILITY", "DEL-HUB"),
            ("DEPARTED_FACILITY", "DEL-HUB"),
            ("IN_TRANSIT", "BOM-HUB"),
            ("ARRIVED_AT_FACILITY", "BOM-HUB"),
            ("ARRIVED_AT_FACILITY", "BOM-HUB"),
            ("DELIVERY_EXCEPTION", "BOM-HUB"),
            ("IN_TRANSIT", "BOM-HUB"),
            ("ARRIVED_AT_FACILITY", "MAA-HUB"),
            ("OUT_FOR_DELIVERY", "MAA-HUB"),
            ("DELIVERED", "MAA"),
        ]
        for idx, (etype, fac) in enumerate(steps, start=1):
            r = client.post(
                f"{SCANNER_URL}/api/v1/shipments/{tid}/events",
                headers={"Idempotency-Key": f"lc-{tid}-{idx}"},
                json={
                    "event_type": etype,
                    "facility_id": fac,
                    "occurred_at": (base_time + timedelta(hours=idx)).isoformat(),
                },
            )
            assert r.status_code == 201, r.text
            assert r.json()["event"]["sequence"] == idx + 1

        # Terminal DELIVERED rejects further normal events
        after_terminal = client.post(
            f"{SCANNER_URL}/api/v1/shipments/{tid}/events",
            headers={"Idempotency-Key": f"lc-after-{tid}"},
            json={
                "event_type": "IN_TRANSIT",
                "facility_id": "MAA",
                "occurred_at": (base_time + timedelta(hours=20)).isoformat(),
            },
        )
        assert after_terminal.status_code == 409

        events = client.get(f"{SCANNER_URL}/api/v1/shipments/{tid}/events").json()
        assert events["total"] == len(steps) + 1
        seqs = [e["sequence"] for e in events["events"]]
        assert seqs == list(range(1, len(steps) + 2))


def test_idempotent_replay_and_conflicting_duplicate_keys() -> None:
    tid = _tracking_id()
    key = f"idem-create-{tid}"
    with httpx.Client() as client:
        first = _create_shipment(client, tid, key)
        replay = _create_shipment(client, tid, key)
        conflict = _create_shipment(client, tid, key, destination_facility="BLR")
        dup_tracking = _create_shipment(client, tid, f"idem-other-{tid}")

    assert first.status_code == 201
    assert replay.status_code == 200
    assert replay.json()["replayed"] is True
    assert replay.json()["shipment"]["id"] == first.json()["shipment"]["id"]
    assert conflict.status_code == 409
    assert dup_tracking.status_code == 409


async def test_20_concurrent_identical_and_distinct_submissions() -> None:
    tid_same = _tracking_id("CC-SAME")
    tid_dist = _tracking_id("CC-DIST")
    base_time = datetime(2026, 12, 20, 8, 0, tzinfo=UTC)

    async with httpx.AsyncClient(base_url=SCANNER_URL, timeout=10.0) as client:
        # 20 concurrent identical shipment creations
        same_create_key = f"conc-create-{tid_same}"
        create_resps = await asyncio.gather(
            *[
                client.post(
                    "/api/v1/shipments",
                    headers={"Idempotency-Key": same_create_key},
                    json={
                        "tracking_id": tid_same,
                        "origin_facility": "DEL",
                        "destination_facility": "MAA",
                    },
                )
                for _ in range(20)
            ]
        )
        codes = [r.status_code for r in create_resps]
        assert codes.count(201) == 1, codes
        assert codes.count(200) == 19, codes
        shipment_ids = {r.json()["shipment"]["id"] for r in create_resps}
        assert len(shipment_ids) == 1

        # 20 concurrent identical event submissions
        same_evt_key = f"conc-evt-{tid_same}"
        evt_payload = {
            "event_type": "PICKED_UP",
            "facility_id": "DEL",
            "occurred_at": base_time.isoformat(),
        }
        evt_resps = await asyncio.gather(
            *[
                client.post(
                    f"/api/v1/shipments/{tid_same}/events",
                    headers={"Idempotency-Key": same_evt_key},
                    json=evt_payload,
                )
                for _ in range(20)
            ]
        )
        ecodes = [r.status_code for r in evt_resps]
        assert ecodes.count(201) == 1, ecodes
        assert ecodes.count(200) == 19, ecodes
        assert len({r.json()["event"]["id"] for r in evt_resps}) == 1

        # 20 concurrent distinct valid IN_TRANSIT events on another shipment
        assert (
            await client.post(
                "/api/v1/shipments",
                headers={"Idempotency-Key": f"dist-create-{tid_dist}"},
                json={
                    "tracking_id": tid_dist,
                    "origin_facility": "DEL",
                    "destination_facility": "MAA",
                },
            )
        ).status_code == 201
        assert (
            await client.post(
                f"/api/v1/shipments/{tid_dist}/events",
                headers={"Idempotency-Key": f"dist-pickup-{tid_dist}"},
                json={
                    "event_type": "PICKED_UP",
                    "facility_id": "DEL",
                    "occurred_at": base_time.isoformat(),
                },
            )
        ).status_code == 201

        distinct_resps = await asyncio.gather(
            *[
                client.post(
                    f"/api/v1/shipments/{tid_dist}/events",
                    headers={"Idempotency-Key": f"dist-tr-{tid_dist}-{i}"},
                    json={
                        "event_type": "IN_TRANSIT",
                        "facility_id": "BOM-HUB",
                        "occurred_at": (base_time + timedelta(minutes=i + 1)).isoformat(),
                    },
                )
                for i in range(20)
            ]
        )
        assert all(r.status_code == 201 for r in distinct_resps)
        stored = (await client.get(f"/api/v1/shipments/{tid_dist}/events")).json()
        assert stored["total"] == 22
        assert [e["sequence"] for e in stored["events"]] == list(range(1, 23))


def test_runtime_role_cannot_modify_schema_or_mutate_events() -> None:
    if not COMPOSE_PROJECT:
        pytest.skip("Requires SCANNER_TEST_COMPOSE_PROJECT to run psql checks")

    ddl = _psql_exec("CREATE TABLE unauthorized_test(id int);", user=SCANNER_DB_USER)
    assert ddl.returncode != 0
    upd = _psql_exec("UPDATE shipment_events SET facility_id = 'XXX';", user=SCANNER_DB_USER)
    assert upd.returncode != 0
    dele = _psql_exec("DELETE FROM shipment_events;", user=SCANNER_DB_USER)
    assert dele.returncode != 0
    mig = _psql_exec("SELECT count(*) FROM schema_migrations;", user=SCANNER_DB_USER)
    assert mig.returncode != 0


def test_transaction_rollback_leaves_no_orphan_event_or_outbox() -> None:
    if not COMPOSE_PROJECT:
        pytest.skip("Requires SCANNER_TEST_COMPOSE_PROJECT to verify DB rollback")

    tid = _tracking_id("CC-RB")
    with httpx.Client() as client:
        created = _create_shipment(client, tid, f"rb-create-{tid}")
    assert created.status_code == 201
    sid = created.json()["shipment"]["id"]
    eid = str(uuid4())
    # Insert event then violate shipment_outbox CHECK constraint inside one transaction.
    sql = (
        f"BEGIN; "
        f"INSERT INTO shipment_events (id, shipment_id, sequence, event_type, facility_id, "
        f"occurred_at, ingested_at, correlation_id, idempotency_key, request_hash, schema_version) "
        f"VALUES ('{eid}', '{sid}', 2, 'PICKED_UP', 'DEL', NOW(), NOW(), '{uuid4()}', "
        f"'rb-key', 'rb-hash', 1); "
        f"INSERT INTO shipment_outbox "
        f"(id, event_id, status, created_at, published_at, attempt_count) "
        f"VALUES ('{uuid4()}', '{eid}', 'PUBLISHED', NOW(), NULL, 0); "
        f"COMMIT;"
    )
    res = _psql_exec(sql)
    assert res.returncode != 0
    assert (
        _psql_exec(
            f"SELECT count(*) FROM shipment_events WHERE shipment_id = '{sid}'"
        ).stdout.strip()
        == "1"
    )
    assert (
        _psql_exec(f"SELECT count(*) FROM shipment_outbox WHERE event_id = '{eid}'").stdout.strip()
        == "0"
    )


def test_migration_reexecution_is_idempotent() -> None:
    if not COMPOSE_PROJECT:
        pytest.skip("Requires SCANNER_TEST_COMPOSE_PROJECT")
    res = _compose("run", "--rm", "scanner-migrate")
    assert "migrations_complete" in res.stdout
    assert httpx.get(f"{SCANNER_URL}/health/ready", timeout=5.0).status_code == 200
    assert httpx.get(f"{API_URL}/health/ready", timeout=5.0).status_code == 200
    recorded = _psql_exec(
        "SELECT count(*) FROM managed_db_roles m JOIN pg_roles r "
        "ON r.rolname = m.role_name AND r.oid = m.role_oid "
        "WHERE m.purpose IN ('scanner', 'investigation_api');"
    ).stdout.strip()
    assert recorded == "2"


def test_redis_outage_does_not_block_scanner_and_pg_outage_recovers() -> None:
    if not COMPOSE_PROJECT:
        pytest.skip("Requires SCANNER_TEST_COMPOSE_PROJECT")

    tid = _tracking_id("CC-FAIL")
    scanner_cid = _compose("ps", "-q", "scanner").stdout.strip()
    started_before = subprocess.run(
        ["docker", "inspect", "-f", "{{.State.StartedAt}}", scanner_cid],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()

    # Stop Redis: scanner must keep ingesting shipments
    _compose("stop", "redis")
    try:
        with httpx.Client() as client:
            assert client.get(f"{SCANNER_URL}/health/ready", timeout=5.0).status_code == 200
            r = _create_shipment(client, tid, f"redis-down-{tid}")
            assert r.status_code == 201
    finally:
        _compose("start", "redis")

    # Stop PostgreSQL: scanner live=200, ready=503, writes=503; recover without restart
    _compose("stop", "postgres")
    try:
        with httpx.Client() as client:
            assert client.get(f"{SCANNER_URL}/health/live", timeout=5.0).status_code == 200
            ready_down = client.get(f"{SCANNER_URL}/health/ready", timeout=5.0)
            assert ready_down.status_code == 503
            write_down = _create_shipment(
                client, _tracking_id("CC-PGD"), f"pg-down-{uuid4().hex[:8]}"
            )
            assert write_down.status_code == 503
            assert PG_PASSWORD not in write_down.text
            assert SCANNER_DB_PASSWORD not in write_down.text
    finally:
        _compose("start", "postgres")

    deadline = time.monotonic() + 30
    recovered = False
    with httpx.Client() as client:
        while time.monotonic() < deadline:
            if client.get(f"{SCANNER_URL}/health/ready", timeout=5.0).status_code == 200:
                recovered = True
                break
            time.sleep(0.5)
        assert recovered, "Scanner did not recover after PostgreSQL restart"
        persisted = client.get(f"{SCANNER_URL}/api/v1/shipments/{tid}", timeout=5.0)
        assert persisted.status_code == 200

    started_after = subprocess.run(
        ["docker", "inspect", "-f", "{{.State.StartedAt}}", scanner_cid],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    assert started_before == started_after


def test_investigation_role_is_strictly_read_only() -> None:
    if not COMPOSE_PROJECT:
        pytest.skip("Requires SCANNER_TEST_COMPOSE_PROJECT to run psql checks")

    tid = _tracking_id("CC-RO")
    with httpx.Client() as client:
        assert _create_shipment(client, tid, f"ro-create-{tid}").status_code == 201

    assert _psql_exec("SELECT count(*) FROM shipments;", user=API_DB_USER).returncode == 0
    assert _psql_exec("SELECT count(*) FROM shipment_events;", user=API_DB_USER).returncode == 0
    assert _psql_exec("SELECT count(*) FROM shipment_outbox;", user=API_DB_USER).returncode == 0

    for denied_sql in (
        f"INSERT INTO shipments (id, tracking_id, origin_facility, destination_facility, "
        f"idempotency_key, request_hash, schema_version, created_at, metadata) "
        f"VALUES ('{uuid4()}', 'CC-DENY-1', 'DEL', 'MAA', 'k-{uuid4().hex[:6]}', 'h', 1, "
        f"NOW(), '{{}}'::jsonb);",
        "UPDATE shipments SET origin_facility = 'XXX';",
        "DELETE FROM shipments;",
        "TRUNCATE shipments CASCADE;",
        "CREATE TABLE api_unauthorized_test(id int);",
        "SELECT count(*) FROM schema_migrations;",
        "SELECT count(*) FROM managed_db_roles;",
        "INSERT INTO managed_db_roles (purpose, role_name, role_oid) "
        "VALUES ('scanner', 'evil', 1);",
        "UPDATE managed_db_roles SET role_name = 'evil';",
        "DELETE FROM managed_db_roles;",
        "TRUNCATE managed_db_roles;",
    ):
        res = _psql_exec(denied_sql, user=API_DB_USER)
        assert res.returncode != 0, f"Expected denial for {API_DB_USER}: {denied_sql}"

    for scanner_denied in (
        "SELECT count(*) FROM managed_db_roles;",
        "INSERT INTO managed_db_roles (purpose, role_name, role_oid) VALUES ('scanner', 'x', 1);",
        "UPDATE managed_db_roles SET role_name = 'x';",
        "DELETE FROM managed_db_roles;",
        "TRUNCATE managed_db_roles;",
    ):
        res = _psql_exec(scanner_denied, user=SCANNER_DB_USER)
        assert res.returncode != 0, f"Expected denial for {SCANNER_DB_USER}: {scanner_denied}"


def test_ordinary_login_collision_and_atomic_rollback_and_oid_mismatch() -> None:
    if not COMPOSE_PROJECT:
        pytest.skip("Requires SCANNER_TEST_COMPOSE_PROJECT")

    # 1. Unrelated ordinary login with configured SCANNER_DB_USER name
    unrel_scanner = f"unrel_scan_{uuid4().hex[:6]}"
    orig_scan_pw = f"orig_scan_{uuid4().hex[:8]}"
    new_scan_pw = f"new_scan_{uuid4().hex[:8]}"
    try:
        assert (
            _psql_exec(
                f"CREATE ROLE {unrel_scanner} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE "
                f"PASSWORD '{orig_scan_pw}'; "
                f"GRANT SELECT ON TABLE shipments TO {unrel_scanner};"
            ).returncode
            == 0
        )
        grants_before = _role_grants_snapshot(unrel_scanner)
        collide_scan = subprocess.run(
            [
                "docker",
                "compose",
                "-p",
                COMPOSE_PROJECT,
                "run",
                "--rm",
                "-e",
                f"SCANNER_DB_USER={unrel_scanner}",
                "-e",
                f"SCANNER_DB_PASSWORD={new_scan_pw}",
                "scanner-migrate",
            ],
            capture_output=True,
            text=True,
            check=False,
            timeout=60,
        )
        assert collide_scan.returncode != 0
        assert "migration_failed" in collide_scan.stderr
        assert "Traceback" not in collide_scan.stderr
        assert (
            _psql_tcp_auth("SELECT 1;", user=unrel_scanner, password=orig_scan_pw).returncode == 0
        )
        assert _psql_tcp_auth("SELECT 1;", user=unrel_scanner, password=new_scan_pw).returncode != 0
        assert _role_grants_snapshot(unrel_scanner) == grants_before
    finally:
        _psql_exec(
            f"REVOKE ALL ON TABLE shipments FROM {unrel_scanner}; "
            f"DROP ROLE IF EXISTS {unrel_scanner};"
        )

    # 2. Unrelated ordinary login with configured API_DB_USER name:
    #    scanner_app password & grants must stay UNTOUCHED (atomic transaction rollback).
    unrel_api = f"unrel_api_{uuid4().hex[:6]}"
    orig_api_pw = f"orig_api_{uuid4().hex[:8]}"
    new_api_pw = f"new_api_{uuid4().hex[:8]}"
    attempted_scanner_pw = f"rolled_back_{uuid4().hex[:8]}"
    try:
        assert (
            _psql_exec(
                f"CREATE ROLE {unrel_api} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE "
                f"PASSWORD '{orig_api_pw}'; "
                f"GRANT SELECT ON TABLE shipment_events TO {unrel_api};"
            ).returncode
            == 0
        )
        api_grants_before = _role_grants_snapshot(unrel_api)
        scanner_grants_before = _role_grants_snapshot(SCANNER_DB_USER)

        collide_api = subprocess.run(
            [
                "docker",
                "compose",
                "-p",
                COMPOSE_PROJECT,
                "run",
                "--rm",
                "-e",
                f"SCANNER_DB_PASSWORD={attempted_scanner_pw}",
                "-e",
                f"API_DB_USER={unrel_api}",
                "-e",
                f"API_DB_PASSWORD={new_api_pw}",
                "scanner-migrate",
            ],
            capture_output=True,
            text=True,
            check=False,
            timeout=60,
        )
        assert collide_api.returncode != 0
        assert "migration_failed" in collide_api.stderr
        assert "Traceback" not in collide_api.stderr

        # Unrelated API-name login untouched
        assert _psql_tcp_auth("SELECT 1;", user=unrel_api, password=orig_api_pw).returncode == 0
        assert _psql_tcp_auth("SELECT 1;", user=unrel_api, password=new_api_pw).returncode != 0
        assert _role_grants_snapshot(unrel_api) == api_grants_before

        # Managed scanner_app untouched (atomic rollback)
        assert (
            _psql_tcp_auth(
                "SELECT 1;", user=SCANNER_DB_USER, password=SCANNER_DB_PASSWORD
            ).returncode
            == 0
        )
        assert (
            _psql_tcp_auth(
                "SELECT 1;", user=SCANNER_DB_USER, password=attempted_scanner_pw
            ).returncode
            != 0
        )
        assert _role_grants_snapshot(SCANNER_DB_USER) == scanner_grants_before
    finally:
        _psql_exec(
            f"REVOKE ALL ON TABLE shipment_events FROM {unrel_api}; "
            f"DROP ROLE IF EXISTS {unrel_api};"
        )

    # 3. Managed role dropped and unrelated login recreated with same name (OID mismatch)
    suffix = uuid4().hex[:6]
    tmp_db = f"oid_test_{suffix}"
    tmp_scan = f"oid_scan_{suffix}"
    tmp_api = f"oid_api_{suffix}"
    tmp_scan_pw = f"init_scan_{uuid4().hex[:8]}"
    tmp_api_pw = f"init_api_{uuid4().hex[:8]}"
    recreated_pw = f"recreated_{uuid4().hex[:8]}"
    try:
        assert _psql_exec(f"CREATE DATABASE {tmp_db};").returncode == 0
        first = subprocess.run(
            [
                "docker",
                "compose",
                "-p",
                COMPOSE_PROJECT,
                "run",
                "--rm",
                "-e",
                f"MIGRATION_POSTGRES_DB={tmp_db}",
                "-e",
                f"SCANNER_DB_USER={tmp_scan}",
                "-e",
                f"SCANNER_DB_PASSWORD={tmp_scan_pw}",
                "-e",
                f"API_DB_USER={tmp_api}",
                "-e",
                f"API_DB_PASSWORD={tmp_api_pw}",
                "scanner-migrate",
            ],
            capture_output=True,
            text=True,
            check=False,
            timeout=60,
        )
        assert first.returncode == 0, first.stderr

        # Drop managed scanner role and recreate unrelated login with exact same name
        drop_sql = (
            f"REVOKE ALL PRIVILEGES ON DATABASE {tmp_db} FROM {tmp_scan}; "
            f"REVOKE ALL ON SCHEMA public FROM {tmp_scan}; "
            f"REVOKE ALL ON TABLE shipments, shipment_events, shipment_outbox FROM {tmp_scan}; "
            f"DROP ROLE {tmp_scan}; "
            f"CREATE ROLE {tmp_scan} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE "
            f"PASSWORD '{recreated_pw}';"
        )
        assert (
            subprocess.run(
                [
                    "docker",
                    "compose",
                    "-p",
                    COMPOSE_PROJECT,
                    "exec",
                    "-T",
                    "postgres",
                    "psql",
                    "-w",
                    "-U",
                    PG_USER,
                    "-d",
                    tmp_db,
                    "-tAc",
                    drop_sql,
                ],
                capture_output=True,
                text=True,
                check=False,
                timeout=30,
            ).returncode
            == 0
        )
        recreated_grants = _role_grants_snapshot(tmp_scan, dbname=tmp_db)
        mismatch = subprocess.run(
            [
                "docker",
                "compose",
                "-p",
                COMPOSE_PROJECT,
                "run",
                "--rm",
                "-e",
                f"MIGRATION_POSTGRES_DB={tmp_db}",
                "-e",
                f"SCANNER_DB_USER={tmp_scan}",
                "-e",
                f"SCANNER_DB_PASSWORD={tmp_scan_pw}",
                "-e",
                f"API_DB_USER={tmp_api}",
                "-e",
                f"API_DB_PASSWORD={tmp_api_pw}",
                "scanner-migrate",
            ],
            capture_output=True,
            text=True,
            check=False,
            timeout=60,
        )
        assert mismatch.returncode != 0
        assert "migration_failed" in mismatch.stderr
        assert "Traceback" not in mismatch.stderr
        assert (
            _psql_tcp_auth(
                "SELECT 1;", user=tmp_scan, password=recreated_pw, dbname=tmp_db
            ).returncode
            == 0
        )
        assert (
            _psql_tcp_auth(
                "SELECT 1;", user=tmp_scan, password=tmp_scan_pw, dbname=tmp_db
            ).returncode
            != 0
        )
        assert _role_grants_snapshot(tmp_scan, dbname=tmp_db) == recreated_grants
    finally:
        _psql_exec(f"DROP DATABASE IF EXISTS {tmp_db} WITH (FORCE);")
        _psql_exec(f"DROP ROLE IF EXISTS {tmp_scan};")
        _psql_exec(f"DROP ROLE IF EXISTS {tmp_api};")


def _psql_db(sql: str, *, dbname: str, user: str = PG_USER) -> subprocess.CompletedProcess[str]:
    cmd = ["docker", "compose"]
    if COMPOSE_PROJECT:
        cmd.extend(["-p", COMPOSE_PROJECT])
    cmd.extend(["exec", "-T", "postgres", "psql", "-w", "-U", user, "-d", dbname, "-tAc", sql])
    return subprocess.run(cmd, capture_output=True, text=True, check=False, timeout=30)


@pytest.mark.parametrize("metadata_table", ["managed_db_roles", "schema_migrations"])
def test_metadata_table_owned_by_unrelated_role_stops_without_mutation(
    metadata_table: str,
) -> None:
    if not COMPOSE_PROJECT:
        pytest.skip("Requires SCANNER_TEST_COMPOSE_PROJECT")

    suffix = uuid4().hex[:6]
    tmp_db = f"meta_own_{suffix}"
    unrel_owner = f"meta_owner_{suffix}"
    scan_role = f"meta_scan_{suffix}"
    api_role = f"meta_api_{suffix}"
    old_scan_pw = f"old_scan_{uuid4().hex[:8]}"
    new_scan_pw = f"new_scan_{uuid4().hex[:8]}"
    old_api_pw = f"old_api_{uuid4().hex[:8]}"
    new_api_pw = f"new_api_{uuid4().hex[:8]}"

    try:
        assert _psql_exec(f"CREATE DATABASE {tmp_db};").returncode == 0
        assert (
            _psql_exec(
                f"CREATE ROLE {unrel_owner} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE "
                f"PASSWORD 'owner_{suffix}'; "
                f"CREATE ROLE {scan_role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE "
                f"PASSWORD '{old_scan_pw}'; "
                f"CREATE ROLE {api_role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE "
                f"PASSWORD '{old_api_pw}';"
            ).returncode
            == 0
        )

        # Create same-named metadata table owned by unrelated ordinary role with PUBLIC grant.
        if metadata_table == "managed_db_roles":
            create_sql = (
                "CREATE TABLE public.managed_db_roles ("
                "purpose TEXT PRIMARY KEY, role_name TEXT UNIQUE, role_oid OID UNIQUE); "
                f"ALTER TABLE public.managed_db_roles OWNER TO {unrel_owner}; "
                "GRANT SELECT ON TABLE public.managed_db_roles TO PUBLIC;"
            )
        else:
            create_sql = (
                "CREATE TABLE public.schema_migrations ("
                "version TEXT PRIMARY KEY, checksum TEXT NOT NULL); "
                f"ALTER TABLE public.schema_migrations OWNER TO {unrel_owner}; "
                "GRANT SELECT ON TABLE public.schema_migrations TO PUBLIC;"
            )
        assert _psql_db(create_sql, dbname=tmp_db).returncode == 0

        owner_before_res = _psql_db(
            "SELECT pg_get_userbyid(c.relowner) || ':' || c.relkind::text || ':' || "
            "coalesce(c.relacl::text, '') "
            "FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace "
            f"WHERE n.nspname = 'public' AND c.relname = '{metadata_table}';",
            dbname=tmp_db,
        )
        assert owner_before_res.returncode == 0, owner_before_res.stderr
        owner_before = owner_before_res.stdout.strip()

        res = subprocess.run(
            [
                "docker",
                "compose",
                "-p",
                COMPOSE_PROJECT,
                "run",
                "--rm",
                "-e",
                f"MIGRATION_POSTGRES_DB={tmp_db}",
                "-e",
                f"SCANNER_DB_USER={scan_role}",
                "-e",
                f"SCANNER_DB_PASSWORD={new_scan_pw}",
                "-e",
                f"API_DB_USER={api_role}",
                "-e",
                f"API_DB_PASSWORD={new_api_pw}",
                "scanner-migrate",
            ],
            capture_output=True,
            text=True,
            check=False,
            timeout=60,
        )
        assert res.returncode != 0
        assert "migration_failed" in res.stderr
        assert "Traceback" not in res.stderr
        assert new_scan_pw not in res.stderr
        assert new_api_pw not in res.stderr

        # Metadata table ownership and grants remain intact.
        owner_after_res = _psql_db(
            "SELECT pg_get_userbyid(c.relowner) || ':' || c.relkind::text || ':' || "
            "coalesce(c.relacl::text, '') "
            "FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace "
            f"WHERE n.nspname = 'public' AND c.relname = '{metadata_table}';",
            dbname=tmp_db,
        )
        assert owner_after_res.returncode == 0, owner_after_res.stderr
        owner_after = owner_after_res.stdout.strip()
        assert owner_after == owner_before
        assert owner_after.startswith(f"{unrel_owner}:r:")

        # Neither companion metadata table was created prematurely.
        other_table = (
            "schema_migrations" if metadata_table == "managed_db_roles" else "managed_db_roles"
        )
        other_exists = _psql_db(
            f"SELECT to_regclass('public.{other_table}') IS NOT NULL;",
            dbname=tmp_db,
        ).stdout.strip()
        assert other_exists == "f"

        # Both runtime credentials remain unchanged over SCRAM TCP auth.
        assert (
            _psql_tcp_auth(
                "SELECT 1;", user=scan_role, password=old_scan_pw, dbname=tmp_db
            ).returncode
            == 0
        )
        assert (
            _psql_tcp_auth(
                "SELECT 1;", user=scan_role, password=new_scan_pw, dbname=tmp_db
            ).returncode
            != 0
        )
        assert (
            _psql_tcp_auth(
                "SELECT 1;", user=api_role, password=old_api_pw, dbname=tmp_db
            ).returncode
            == 0
        )
        assert (
            _psql_tcp_auth(
                "SELECT 1;", user=api_role, password=new_api_pw, dbname=tmp_db
            ).returncode
            != 0
        )
    finally:
        _psql_exec(f"DROP DATABASE IF EXISTS {tmp_db} WITH (FORCE);")
        _psql_exec(f"DROP ROLE IF EXISTS {unrel_owner};")
        _psql_exec(f"DROP ROLE IF EXISTS {scan_role};")
        _psql_exec(f"DROP ROLE IF EXISTS {api_role};")


def test_role_collision_guards_reject_admin_cross_role_and_privileged_roles() -> None:
    if not COMPOSE_PROJECT:
        pytest.skip("Requires SCANNER_TEST_COMPOSE_PROJECT")

    # 1. SCANNER_DB_USER == MIGRATION_POSTGRES_USER (admin)
    same_admin = subprocess.run(
        [
            "docker",
            "compose",
            "-p",
            COMPOSE_PROJECT,
            "run",
            "--rm",
            "-e",
            f"SCANNER_DB_USER={PG_USER}",
            "scanner-migrate",
        ],
        capture_output=True,
        text=True,
        check=False,
        timeout=60,
    )
    assert same_admin.returncode != 0
    assert "migration_failed" in same_admin.stderr
    assert "Traceback" not in same_admin.stderr

    # 2. API_DB_USER == SCANNER_DB_USER (cross-role collision)
    cross_role = subprocess.run(
        [
            "docker",
            "compose",
            "-p",
            COMPOSE_PROJECT,
            "run",
            "--rm",
            "-e",
            f"API_DB_USER={SCANNER_DB_USER}",
            "scanner-migrate",
        ],
        capture_output=True,
        text=True,
        check=False,
        timeout=60,
    )
    assert cross_role.returncode != 0
    assert "migration_failed" in cross_role.stderr
    assert "Traceback" not in cross_role.stderr

    # 3. Pre-existing unrelated privileged role must never be downgraded
    priv_role = f"priv_collision_{uuid4().hex[:6]}"
    try:
        assert (
            _psql_exec(
                f"CREATE ROLE {priv_role} LOGIN SUPERUSER PASSWORD 'tmp_test_pw';"
            ).returncode
            == 0
        )
        collide_priv = subprocess.run(
            [
                "docker",
                "compose",
                "-p",
                COMPOSE_PROJECT,
                "run",
                "--rm",
                "-e",
                f"SCANNER_DB_USER={priv_role}",
                "scanner-migrate",
            ],
            capture_output=True,
            text=True,
            check=False,
            timeout=60,
        )
        assert collide_priv.returncode != 0
        assert "migration_failed" in collide_priv.stderr
        assert "Traceback" not in collide_priv.stderr
        still_super = _psql_exec(
            f"SELECT rolsuper FROM pg_roles WHERE rolname = '{priv_role}';"
        ).stdout.strip()
        assert still_super == "t"
    finally:
        _psql_exec(f"DROP ROLE IF EXISTS {priv_role};")


def test_http_rollback_leaves_no_orphan_shipment_event_or_outbox() -> None:
    if not COMPOSE_PROJECT:
        pytest.skip("Requires SCANNER_TEST_COMPOSE_PROJECT")

    tid_create = _tracking_id("CC-HTTPRB-C")
    tid_event = _tracking_id("CC-HTTPRB-E")
    with httpx.Client() as client:
        valid = _create_shipment(client, tid_event, f"httprb-init-{tid_event}")
        assert valid.status_code == 201
        valid_sid = valid.json()["shipment"]["id"]

        # Trigger fails outbox insert for tid_create and tid_event only
        setup_sql = (
            "CREATE OR REPLACE FUNCTION fail_test_outbox() RETURNS TRIGGER AS $$ "
            "DECLARE v_tid TEXT; "
            "BEGIN "
            "  SELECT s.tracking_id INTO v_tid FROM shipment_events e "
            "  JOIN shipments s ON s.id = e.shipment_id WHERE e.id = NEW.event_id; "
            f"  IF v_tid IN ('{tid_create}', '{tid_event}') THEN "
            "    RAISE EXCEPTION 'simulated outbox failure secret_sql_marker'; "
            "  END IF; "
            "  RETURN NEW; "
            "END; $$ LANGUAGE plpgsql; "
            "DROP TRIGGER IF EXISTS trg_fail_test_outbox ON shipment_outbox; "
            "CREATE TRIGGER trg_fail_test_outbox BEFORE INSERT ON shipment_outbox "
            "FOR EACH ROW EXECUTE FUNCTION fail_test_outbox();"
        )
        assert _psql_exec(setup_sql).returncode == 0
        try:
            # 1. HTTP create rollback
            r_create = _create_shipment(client, tid_create, f"httprb-c-{tid_create}")
            assert r_create.status_code == 500
            assert "secret_sql_marker" not in r_create.text
            assert "Traceback" not in r_create.text
            assert (
                _psql_exec(
                    f"SELECT count(*) FROM shipments WHERE tracking_id = '{tid_create}';"
                ).stdout.strip()
                == "0"
            )

            # 2. HTTP event append rollback (must not leave orphan event or poison key)
            evt_key = f"httprb-e-{tid_event}"
            evt_payload = {
                "event_type": "PICKED_UP",
                "facility_id": "DEL",
                "occurred_at": "2026-12-20T07:00:00Z",
            }
            r_evt = client.post(
                f"{SCANNER_URL}/api/v1/shipments/{tid_event}/events",
                headers={"Idempotency-Key": evt_key},
                json=evt_payload,
                timeout=5.0,
            )
            assert r_evt.status_code == 500
            assert "secret_sql_marker" not in r_evt.text
            assert "Traceback" not in r_evt.text
            assert (
                _psql_exec(
                    f"SELECT count(*) FROM shipment_events WHERE shipment_id = '{valid_sid}';"
                ).stdout.strip()
                == "1"
            )
            assert (
                _psql_exec(
                    "SELECT count(*) FROM shipment_outbox o JOIN shipment_events e "
                    f"ON e.id = o.event_id WHERE e.shipment_id = '{valid_sid}';"
                ).stdout.strip()
                == "1"
            )
        finally:
            _psql_exec("DROP TRIGGER IF EXISTS trg_fail_test_outbox ON shipment_outbox;")
            _psql_exec("DROP FUNCTION IF EXISTS fail_test_outbox();")

        # 3. Retrying the exact same Idempotency-Key after rollback must succeed cleanly
        r_retry = client.post(
            f"{SCANNER_URL}/api/v1/shipments/{tid_event}/events",
            headers={"Idempotency-Key": evt_key},
            json=evt_payload,
            timeout=5.0,
        )
        assert r_retry.status_code == 201
        assert r_retry.json()["event"]["sequence"] == 2
        assert (
            _psql_exec(
                f"SELECT count(*) FROM shipment_events WHERE shipment_id = '{valid_sid}';"
            ).stdout.strip()
            == "2"
        )
        assert (
            _psql_exec(
                "SELECT count(*) FROM shipment_outbox o JOIN shipment_events e "
                f"ON e.id = o.event_id WHERE e.shipment_id = '{valid_sid}';"
            ).stdout.strip()
            == "2"
        )


def test_events_survive_scanner_and_postgres_container_restart() -> None:
    if not COMPOSE_PROJECT:
        pytest.skip("Requires SCANNER_TEST_COMPOSE_PROJECT")

    tid = _tracking_id("CC-PERS")
    with httpx.Client() as client:
        assert _create_shipment(client, tid, f"pers-{tid}").status_code == 201
    _compose("restart", "postgres", "scanner")
    deadline = time.monotonic() + 30
    recovered = False
    with httpx.Client() as client:
        while time.monotonic() < deadline:
            try:
                if client.get(f"{SCANNER_URL}/health/ready", timeout=5.0).status_code == 200:
                    recovered = True
                    break
            except httpx.RequestError:
                pass
            time.sleep(0.5)
        assert recovered, "Scanner did not recover after restart"
        resp = client.get(f"{SCANNER_URL}/api/v1/shipments/{tid}/events", timeout=5.0)
        assert resp.status_code == 200
        assert resp.json()["total"] == 1
