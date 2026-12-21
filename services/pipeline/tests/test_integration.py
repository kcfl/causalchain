"""Live integration tests for Phase 3B.2 asynchronous shipment-tracking pipeline.

Exercises Scenarios A–H plus least-privilege role enforcement against an isolated
Docker Compose stack (real PostgreSQL 17, Redis 7.4 AOF, scanner, outbox-publisher,
tracking-worker, and read-only investigation API).
"""

from __future__ import annotations

import json
import os
import subprocess
import time
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import httpx
import pytest

SCANNER_URL = os.getenv("SCANNER_TEST_BASE_URL", "http://127.0.0.1:8001")
API_URL = os.getenv("API_TEST_BASE_URL", "http://127.0.0.1:8000")
COMPOSE_PROJECT = os.getenv("PIPELINE_TEST_COMPOSE_PROJECT", "")
PG_USER = os.getenv("POSTGRES_USER", "causalchain")
PG_DB = os.getenv("POSTGRES_DB", "causalchain")
PUBLISHER_DB_USER = os.getenv("PUBLISHER_DB_USER", "publisher_app")
WORKER_DB_USER = os.getenv("WORKER_DB_USER", "worker_app")
API_DB_USER = os.getenv("API_DB_USER", "api_readonly")
STREAM_NAME = os.getenv("PIPELINE_STREAM_NAME", "causalchain:shipments:v1")
CONSUMER_GROUP = os.getenv("PIPELINE_CONSUMER_GROUP", "tracking-projector-v1")

pytestmark = pytest.mark.integration


def _require_compose() -> None:
    if not COMPOSE_PROJECT:
        pytest.skip("Requires PIPELINE_TEST_COMPOSE_PROJECT")


def _tid(prefix: str = "CC-PIPE") -> str:
    return f"{prefix}-{uuid4().hex[:8].upper()}"


def _compose(*args: str, check: bool = True) -> subprocess.CompletedProcess[str]:
    cmd = ["docker", "compose"]
    if COMPOSE_PROJECT:
        cmd.extend(["-p", COMPOSE_PROJECT])
    cmd.extend(args)
    return subprocess.run(cmd, capture_output=True, text=True, check=check, timeout=60)


def _psql(sql: str, *, user: str = PG_USER) -> subprocess.CompletedProcess[str]:
    cmd = ["docker", "compose"]
    if COMPOSE_PROJECT:
        cmd.extend(["-p", COMPOSE_PROJECT])
    cmd.extend(["exec", "-T", "postgres", "psql", "-w", "-U", user, "-d", PG_DB, "-tAc", sql])
    return subprocess.run(cmd, capture_output=True, text=True, check=False, timeout=30)


def _redis_cli(*args: str) -> subprocess.CompletedProcess[str]:
    cmd = ["docker", "compose"]
    if COMPOSE_PROJECT:
        cmd.extend(["-p", COMPOSE_PROJECT])
    cmd.extend(["exec", "-T", "redis", "redis-cli", *args])
    return subprocess.run(cmd, capture_output=True, text=True, check=False, timeout=30)


def _exec_py(
    service: str,
    script: str,
    *,
    env: dict[str, str] | None = None,
) -> subprocess.CompletedProcess[str]:
    cmd = ["docker", "compose"]
    if COMPOSE_PROJECT:
        cmd.extend(["-p", COMPOSE_PROJECT])
    cmd.append("exec")
    cmd.append("-T")
    if env:
        for key, value in env.items():
            cmd.extend(["-e", f"{key}={value}"])
    cmd.extend([service, "/app/.venv/bin/python", "-c", script])
    return subprocess.run(cmd, capture_output=True, text=True, check=False, timeout=45)


def _create_shipment(client: httpx.Client, tracking_id: str, corr_id: str | None = None):
    headers = {"Idempotency-Key": f"create-{tracking_id}"}
    if corr_id:
        headers["X-Correlation-ID"] = corr_id
    return client.post(
        f"{SCANNER_URL}/api/v1/shipments",
        headers=headers,
        json={
            "tracking_id": tracking_id,
            "origin_facility": "DEL",
            "destination_facility": "MAA",
        },
        timeout=5.0,
    )


def _append_event(
    client: httpx.Client,
    tracking_id: str,
    key: str,
    event_type: str,
    facility_id: str,
    occurred_at: datetime,
    corr_id: str | None = None,
):
    headers = {"Idempotency-Key": key}
    if corr_id:
        headers["X-Correlation-ID"] = corr_id
    return client.post(
        f"{SCANNER_URL}/api/v1/shipments/{tracking_id}/events",
        headers=headers,
        json={
            "event_type": event_type,
            "facility_id": facility_id,
            "occurred_at": occurred_at.isoformat(),
        },
        timeout=5.0,
    )


def _wait_tracking(
    tracking_id: str,
    *,
    expected_status_code: int = 200,
    min_sequence: int = 1,
    timeout_s: float = 25.0,
) -> httpx.Response:
    deadline = time.monotonic() + timeout_s
    last: httpx.Response | None = None
    with httpx.Client() as client:
        while time.monotonic() < deadline:
            try:
                resp = client.get(f"{API_URL}/api/v1/tracking/{tracking_id}", timeout=5.0)
                last = resp
                if resp.status_code == expected_status_code:
                    if expected_status_code != 200 or resp.json()["last_sequence"] >= min_sequence:
                        return resp
            except httpx.RequestError:
                pass
            time.sleep(0.3)
    body = last.text if last is not None else "no response"
    code = last.status_code if last is not None else 0
    raise AssertionError(
        f"Timed out waiting for tracking {tracking_id} HTTP {expected_status_code} "
        f"(min_seq={min_sequence}), last={code} body={body}"
    )


def _get_service_metrics(service: str, port: int) -> dict[str, object]:
    script = (
        "import urllib.request; "
        f"url = 'http://127.0.0.1:{port}/metrics'; "
        "print(urllib.request.urlopen(url, timeout=5).read().decode())"
    )
    res = _exec_py(service, script)
    assert res.returncode == 0, res.stderr
    return json.loads(res.stdout.strip())


def _wait_outbox_status(event_id: str, expected_status: str, timeout_s: float = 20.0) -> None:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        res = _psql(f"SELECT status FROM shipment_outbox WHERE event_id = '{event_id}';")
        if res.returncode == 0 and res.stdout.strip() == expected_status:
            return
        time.sleep(0.3)
    raise AssertionError(f"Outbox row for {event_id} did not reach {expected_status}")


def _wait_service_ready(service: str, port: int, timeout_s: float = 25.0) -> None:
    script = (
        "import urllib.request; "
        f"print(urllib.request.urlopen('http://127.0.0.1:{port}/health/ready', timeout=3).status)"
    )
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        res = _exec_py(service, script)
        if res.returncode == 0 and res.stdout.strip() == "200":
            return
        time.sleep(0.4)
    raise AssertionError(f"Service {service} did not become ready on port {port}")


def test_a_happy_path_and_metrics_and_tracking_contract() -> None:
    _require_compose()
    tid = _tid("CC-A")
    corr = str(uuid4())
    base = datetime(2026, 12, 20, 10, 0, tzinfo=UTC)

    with httpx.Client() as client:
        assert client.get(f"{API_URL}/api/v1/tracking/{_tid('CC-MISS')}").status_code == 404
        assert client.get(f"{API_URL}/api/v1/tracking/bad-id!").status_code == 422

        c = _create_shipment(client, tid, corr_id=corr)
        assert c.status_code == 201, c.text
        init_eid = c.json()["initial_event"]["id"]
        e2 = _append_event(client, tid, f"{tid}-2", "PICKED_UP", "DEL", base, corr_id=corr)
        assert e2.status_code == 201, e2.text
        e3 = _append_event(
            client,
            tid,
            f"{tid}-3",
            "IN_TRANSIT",
            "BLR",
            base + timedelta(minutes=5),
            corr_id=corr,
        )
        assert e3.status_code == 201, e3.text
        eid3 = e3.json()["event"]["id"]

    _wait_outbox_status(init_eid, "PUBLISHED")
    _wait_outbox_status(eid3, "PUBLISHED")

    resp = _wait_tracking(tid, expected_status_code=200, min_sequence=3)
    data = resp.json()
    assert data["tracking_id"] == tid
    assert data["origin_facility"] == "DEL"
    assert data["destination_facility"] == "MAA"
    assert data["current_status"] == "IN_TRANSIT"
    assert data["current_facility"] == "BLR"
    assert data["last_sequence"] == 3
    assert [e["sequence"] for e in data["events"]] == [1, 2, 3]
    assert [e["event_type"] for e in data["events"]] == [
        "SHIPMENT_CREATED",
        "PICKED_UP",
        "IN_TRANSIT",
    ]
    assert data["events"][2]["event_id"] == eid3
    assert data["last_event_at"].endswith("Z")
    assert data["last_projected_at"].endswith("Z")

    # Verify stored timestamps preserve distinct occurred_at, ingested_at, projected_at.
    ts_check = _psql(
        f"SELECT (ingested_at IS NOT NULL) || ':' || (projected_at >= ingested_at) || ':' || "
        f"correlation_id FROM tracking_events WHERE event_id = '{eid3}';"
    ).stdout.strip()
    assert ts_check == f"true:true:{corr}"

    # Verify real measured observability metrics on both pipeline services.
    pub_metrics = _get_service_metrics("outbox-publisher", 9101)
    assert int(pub_metrics["published_total"]) >= 3
    assert pub_metrics["last_publish_success_at"] is not None
    assert pub_metrics["pending_outbox_count"] is not None

    wrk_metrics = _get_service_metrics("tracking-worker", 9102)
    assert int(wrk_metrics["projected_total"]) >= 3
    assert wrk_metrics["last_projected_at"] is not None
    assert wrk_metrics["ingestion_to_projection_latency_ms"]["count"] >= 3
    assert wrk_metrics["redis_consumer_pending_entries"] is not None


def test_b_duplicate_delivery_is_idempotent() -> None:
    _require_compose()
    tid = _tid("CC-B")
    with httpx.Client() as client:
        c = _create_shipment(client, tid)
        assert c.status_code == 201
        evt = c.json()["initial_event"]
        sid = c.json()["shipment"]["id"]
        eid = evt["id"]
        oid = c.json()["outbox"]["id"]

    _wait_tracking(tid, expected_status_code=200, min_sequence=1)
    before = _get_service_metrics("tracking-worker", 9102)
    dup_before = int(before["duplicate_deliveries_total"])

    # Push the exact same event_id twice more into Redis Streams.
    for _ in range(2):
        res = _redis_cli(
            "XADD",
            STREAM_NAME,
            "*",
            "event_id",
            eid,
            "shipment_id",
            sid,
            "tracking_id",
            tid,
            "sequence",
            "1",
            "event_type",
            "SHIPMENT_CREATED",
            "facility_id",
            "DEL",
            "occurred_at",
            evt["occurred_at"],
            "ingested_at",
            evt["ingested_at"],
            "correlation_id",
            evt["correlation_id"],
            "schema_version",
            "1",
            "outbox_id",
            oid,
            "replayed",
            "true",
        )
        assert res.returncode == 0, res.stderr

    deadline = time.monotonic() + 15
    dup_after = dup_before
    while time.monotonic() < deadline:
        dup_after = int(_get_service_metrics("tracking-worker", 9102)["duplicate_deliveries_total"])
        if dup_after >= dup_before + 2:
            break
        time.sleep(0.3)

    assert dup_after >= dup_before + 2
    count = _psql(f"SELECT count(*) FROM tracking_events WHERE event_id = '{eid}';").stdout.strip()
    assert count == "1"
    resp = httpx.get(f"{API_URL}/api/v1/tracking/{tid}", timeout=5.0)
    assert resp.status_code == 200
    assert len(resp.json()["events"]) == 1


def test_c_worker_outage_lags_honestly_and_catches_up() -> None:
    _require_compose()
    tid_existing = _tid("CC-C1")
    tid_new = _tid("CC-C2")
    base = datetime(2026, 12, 20, 11, 0, tzinfo=UTC)

    with httpx.Client() as client:
        assert _create_shipment(client, tid_existing).status_code == 201
    _wait_tracking(tid_existing, expected_status_code=200, min_sequence=1)

    _compose("stop", "tracking-worker")
    try:
        with httpx.Client() as client:
            c2 = _create_shipment(client, tid_new)
            assert c2.status_code == 201
            assert (
                _append_event(client, tid_existing, f"{tid_existing}-2", "PICKED_UP", "DEL", base)
            ).status_code == 201
            _wait_outbox_status(c2.json()["initial_event"]["id"], "PUBLISHED")

            # Tracking API MUST NOT substitute scanner history while worker is stopped.
            stale = client.get(f"{API_URL}/api/v1/tracking/{tid_existing}", timeout=5.0)
            assert stale.status_code == 200
            assert stale.json()["last_sequence"] == 1
            assert stale.json()["current_status"] == "SHIPMENT_CREATED"

            pending = client.get(f"{API_URL}/api/v1/tracking/{tid_new}", timeout=5.0)
            assert pending.status_code == 202
            assert pending.json() == {"tracking_id": tid_new, "status": "PROCESSING"}

            # Authoritative scanner already reflects sequence 2.
            auth = client.get(f"{SCANNER_URL}/api/v1/shipments/{tid_existing}", timeout=5.0)
            assert auth.status_code == 200
            assert auth.json()["last_sequence"] == 2
    finally:
        _compose("start", "tracking-worker")

    _wait_service_ready("tracking-worker", 9102)
    caught_up = _wait_tracking(tid_existing, expected_status_code=200, min_sequence=2)
    assert [e["sequence"] for e in caught_up.json()["events"]] == [1, 2]
    new_caught_up = _wait_tracking(tid_new, expected_status_code=200, min_sequence=1)
    assert new_caught_up.json()["current_status"] == "SHIPMENT_CREATED"


def test_d_redis_outage_retains_outbox_and_recovers() -> None:
    _require_compose()
    tid = _tid("CC-D")
    base = datetime(2026, 12, 20, 12, 0, tzinfo=UTC)

    _compose("stop", "redis")
    try:
        with httpx.Client() as client:
            c = _create_shipment(client, tid)
            assert c.status_code == 201
            assert (
                _append_event(client, tid, f"{tid}-2", "PICKED_UP", "DEL", base)
            ).status_code == 201
            # Tracking API still serves 202 PROCESSING from PostgreSQL during Redis outage.
            pending = client.get(f"{API_URL}/api/v1/tracking/{tid}", timeout=5.0)
            assert pending.status_code == 202
        sid = c.json()["shipment"]["id"]
        pending_rows = _psql(
            "SELECT count(*) FROM shipment_outbox o JOIN shipment_events e "
            f"ON e.id = o.event_id WHERE e.shipment_id = '{sid}' AND o.status = 'PENDING';"
        ).stdout.strip()
        assert pending_rows == "2"
    finally:
        _compose("start", "redis")

    _wait_service_ready("outbox-publisher", 9101)
    _wait_service_ready("tracking-worker", 9102)
    resp = _wait_tracking(tid, expected_status_code=200, min_sequence=2, timeout_s=30.0)
    assert [e["sequence"] for e in resp.json()["events"]] == [1, 2]


def test_e_publisher_crash_window_recovers_without_duplicates() -> None:
    _require_compose()
    tid = _tid("CC-E")
    _compose("stop", "outbox-publisher")
    try:
        with httpx.Client() as client:
            c = _create_shipment(client, tid)
            assert c.status_code == 201
            sid = c.json()["shipment"]["id"]
            eid = c.json()["initial_event"]["id"]
            oid = c.json()["outbox"]["id"]

        # Simulate publisher crashing right after real Redis XADD succeeds and before
        # PostgreSQL marks shipment_outbox as PUBLISHED, using an isolated one-off container.
        crash_script = (
            "import asyncio, asyncpg, os\n"
            "from redis.asyncio import Redis\n"
            "from app.config import load_settings\n"
            "from app.publisher import OutboxPublisher\n"
            "async def main():\n"
            "    cfg = load_settings('crash-test')\n"
            "    pg = await asyncpg.create_pool(\n"
            "        host=cfg.postgres_host, port=cfg.postgres_port,\n"
            "        database=cfg.postgres_db, user=cfg.postgres_user,\n"
            "        password=cfg.postgres_password.get_secret_value(), min_size=1, max_size=2)\n"
            "    rd = Redis.from_url(cfg.redis_url.get_secret_value())\n"
            "    pub = OutboxPublisher(cfg, pg, rd)\n"
            "    async def crash_mark(*_a, **_kw):\n"
            "        raise RuntimeError('simulated_crash_after_xadd')\n"
            "    pub._mark_published = crash_mark\n"
            "    try:\n"
            "        await pub.publish_once()\n"
            "    except RuntimeError:\n"
            "        pass\n"
            "    await rd.aclose(); await pg.close()\n"
            "asyncio.run(main())\n"
        )
        run_crash = _compose(
            "run",
            "--rm",
            "--no-deps",
            "outbox-publisher",
            "/app/.venv/bin/python",
            "-c",
            crash_script,
        )
        assert run_crash.returncode == 0, run_crash.stderr

        # Outbox must still be PENDING with claimed_at populated despite XADD succeeding.
        state = _psql(
            f"SELECT status || ':' || (claimed_at IS NOT NULL) "
            f"FROM shipment_outbox WHERE id = '{oid}';"
        ).stdout.strip()
        assert state == "PENDING:true"

        # Fast-forward lease expiry so recovery publisher reclaims and re-publishes cleanly.
        assert (
            _psql(
                f"UPDATE shipment_outbox SET claimed_at = NOW() - INTERVAL '2 minutes' "
                f"WHERE id = '{oid}';"
            ).returncode
            == 0
        )
    finally:
        _compose("start", "outbox-publisher")

    _wait_outbox_status(eid, "PUBLISHED")
    resp = _wait_tracking(tid, expected_status_code=200, min_sequence=1)
    assert len(resp.json()["events"]) == 1
    assert (
        _psql(f"SELECT count(*) FROM tracking_events WHERE shipment_id = '{sid}';").stdout.strip()
        == "1"
    )


def test_f_worker_crash_after_db_commit_reclaims_pending_and_acks() -> None:
    _require_compose()
    iso_stream = f"causalchain:test-crash:{uuid4().hex[:8]}"
    iso_group = "test-crash-group-v1"

    # Stop tracking-worker so we control the exact DB-commit-before-XACK crash window.
    _compose("stop", "tracking-worker")
    try:
        tid2 = _tid("CC-F2")
        with httpx.Client() as client:
            c2 = _create_shipment(client, tid2)
            assert c2.status_code == 201
            evt = c2.json()["initial_event"]
            sid = c2.json()["shipment"]["id"]
            eid = evt["id"]
            oid = c2.json()["outbox"]["id"]

        script = (
            "import asyncio, asyncpg, os\n"
            "from redis.asyncio import Redis\n"
            "from app.config import load_settings\n"
            "from app.streams import StreamEvent, ensure_consumer_group\n"
            "from app.worker import TrackingWorker\n"
            "async def main():\n"
            "    cfg = load_settings('worker-crash-test')\n"
            "    cfg = cfg.model_copy(update={\n"
            f"        'stream_name': {iso_stream!r},\n"
            f"        'consumer_group': {iso_group!r},\n"
            "        'claim_idle_ms': 100,\n"
            "    })\n"
            "    pg = await asyncpg.create_pool(\n"
            "        host=cfg.postgres_host, port=cfg.postgres_port,\n"
            "        database=cfg.postgres_db, user=cfg.postgres_user,\n"
            "        password=cfg.postgres_password.get_secret_value(), min_size=1, max_size=2)\n"
            "    rd = Redis.from_url(cfg.redis_url.get_secret_value())\n"
            f"    await ensure_consumer_group(rd, {iso_stream!r}, {iso_group!r})\n"
            "    fields = {\n"
            f"        'event_id': {eid!r}, 'shipment_id': {sid!r}, 'tracking_id': {tid2!r},\n"
            "        'sequence': '1', 'event_type': 'SHIPMENT_CREATED', 'facility_id': 'DEL',\n"
            f"        'occurred_at': {evt['occurred_at']!r},\n"
            f"        'ingested_at': {evt['ingested_at']!r},\n"
            f"        'correlation_id': {evt['correlation_id']!r}, 'schema_version': '1',\n"
            f"        'outbox_id': {oid!r}, 'replayed': 'false',\n"
            "    }\n"
            f"    await rd.xadd({iso_stream!r}, fields)\n"
            # Consumer 1 reads and commits DB, then crashes BEFORE XACK.
            "    w1 = TrackingWorker(cfg.model_copy(update={'consumer_name': 'dead-c1'}), pg, rd)\n"
            f"    resp = await rd.xreadgroup(\n"
            f"        {iso_group!r}, 'dead-c1', {{{iso_stream!r}: '>'}}, count=1)\n"
            "    msg_id, raw = resp[0][1][0]\n"
            "    ev = StreamEvent.from_stream_fields(raw)\n"
            "    outcome, cnt, _ = await w1.project_event(ev)\n"
            "    assert outcome == 'projected' and cnt == 1\n"
            f"    pend_before = (await rd.xpending({iso_stream!r}, {iso_group!r}))['pending']\n"
            "    assert pend_before == 1\n"
            "    await asyncio.sleep(0.2)\n"
            # Consumer 2 reclaims idle pending entry via XAUTOCLAIM, skips dup, and ACKs.
            "    w2 = TrackingWorker(cfg.model_copy(update={'consumer_name': 'live-c2'}), pg, rd)\n"
            "    await w2.process_once(block_ms=100)\n"
            f"    pend_after = (await rd.xpending({iso_stream!r}, {iso_group!r}))['pending']\n"
            "    assert pend_after == 0, pend_after\n"
            "    assert w2.reclaimed_messages_total == 1\n"
            "    assert w2.duplicate_deliveries_total == 1\n"
            f"    await rd.delete({iso_stream!r})\n"
            "    await rd.aclose(); await pg.close()\n"
            "    print('WORKER_CRASH_OK')\n"
            "asyncio.run(main())\n"
        )
        res = _compose(
            "run",
            "--rm",
            "--no-deps",
            "tracking-worker",
            "/app/.venv/bin/python",
            "-c",
            script,
        )
        assert res.returncode == 0, f"{res.stdout}\n{res.stderr}"
        assert "WORKER_CRASH_OK" in res.stdout
        assert (
            _psql(f"SELECT count(*) FROM tracking_events WHERE event_id = '{eid}';").stdout.strip()
            == "1"
        )
    finally:
        _compose("start", "tracking-worker")
    _wait_service_ready("tracking-worker", 9102)


def test_g_out_of_order_and_sequence_gap_never_skips_or_regresses() -> None:
    _require_compose()
    tid = _tid("CC-G")
    base = datetime(2026, 12, 20, 13, 0, tzinfo=UTC)
    _compose("stop", "outbox-publisher", "tracking-worker")
    try:
        with httpx.Client() as client:
            c = _create_shipment(client, tid)
            assert c.status_code == 201
            e1 = c.json()["initial_event"]
            sid = c.json()["shipment"]["id"]
            e2 = _append_event(client, tid, f"{tid}-2", "PICKED_UP", "DEL", base).json()["event"]
            e3 = _append_event(
                client,
                tid,
                f"{tid}-3",
                "ARRIVED_AT_FACILITY",
                "BOM-HUB",
                base + timedelta(minutes=10),
            ).json()["event"]

        def _ev_dict(ev: dict[str, object]) -> dict[str, str]:
            return {
                "event_id": str(ev["id"]),
                "shipment_id": sid,
                "tracking_id": tid,
                "sequence": str(ev["sequence"]),
                "event_type": str(ev["event_type"]),
                "facility_id": str(ev["facility_id"]),
                "occurred_at": str(ev["occurred_at"]),
                "ingested_at": str(ev["ingested_at"]),
                "correlation_id": str(ev["correlation_id"]),
                "schema_version": "1",
                "outbox_id": str(uuid4()),
            }

        payloads = [_ev_dict(e3), _ev_dict(e1), _ev_dict(e2), _ev_dict(e1)]
        script = (
            "import asyncio, asyncpg, json, os\n"
            "from app.config import load_settings\n"
            "from app.streams import StreamEvent\n"
            "from app.worker import TrackingWorker\n"
            f"payloads = json.loads({json.dumps(json.dumps(payloads))})\n"
            "async def main():\n"
            "    cfg = load_settings('gap-test')\n"
            "    pg = await asyncpg.create_pool(\n"
            "        host=cfg.postgres_host, port=cfg.postgres_port,\n"
            "        database=cfg.postgres_db, user=cfg.postgres_user,\n"
            "        password=cfg.postgres_password.get_secret_value(), min_size=1, max_size=2)\n"
            "    w = TrackingWorker(cfg, pg, None)\n"
            "    r3 = await w.project_event(StreamEvent.from_stream_fields(payloads[0]))\n"
            "    assert r3[0] == 'buffered', r3\n"
            "    q_proj = 'SELECT count(*) FROM tracking_projections WHERE tracking_id = $1'\n"
            "    q_pend = 'SELECT count(*) FROM tracking_pending_events WHERE tracking_id = $1'\n"
            "    q_seq = 'SELECT last_sequence FROM tracking_projections WHERE tracking_id = $1'\n"
            f"    tid = {tid!r}\n"
            "    assert await pg.fetchval(q_proj, tid) == 0\n"
            "    assert await pg.fetchval(q_pend, tid) == 1\n"
            "    r1 = await w.project_event(StreamEvent.from_stream_fields(payloads[1]))\n"
            "    assert r1[0] == 'projected' and r1[1] == 1, r1\n"
            "    assert await pg.fetchval(q_seq, tid) == 1\n"
            "    assert await pg.fetchval(q_pend, tid) == 1\n"
            "    r2 = await w.project_event(StreamEvent.from_stream_fields(payloads[2]))\n"
            "    assert r2[0] == 'projected' and r2[1] == 2, r2\n"
            "    assert await pg.fetchval(q_seq, tid) == 3\n"
            "    assert await pg.fetchval(q_pend, tid) == 0\n"
            "    rdup = await w.project_event(StreamEvent.from_stream_fields(payloads[3]))\n"
            "    assert rdup[0] == 'duplicate', rdup\n"
            "    assert await pg.fetchval(q_seq, tid) == 3\n"
            "    await pg.close()\n"
            "    print('GAP_ORDERING_OK')\n"
            "asyncio.run(main())\n"
        )
        res = _compose(
            "run",
            "--rm",
            "--no-deps",
            "tracking-worker",
            "/app/.venv/bin/python",
            "-c",
            script,
        )
        assert res.returncode == 0, f"{res.stdout}\n{res.stderr}"
        assert "GAP_ORDERING_OK" in res.stdout

        resp = httpx.get(f"{API_URL}/api/v1/tracking/{tid}", timeout=5.0)
        assert resp.status_code == 200
        data = resp.json()
        assert data["last_sequence"] == 3
        assert data["current_status"] == "ARRIVED_AT_FACILITY"
        assert data["current_facility"] == "BOM-HUB"
        assert [e["sequence"] for e in data["events"]] == [1, 2, 3]
    finally:
        _compose("start", "outbox-publisher", "tracking-worker")
    _wait_service_ready("outbox-publisher", 9101)
    _wait_service_ready("tracking-worker", 9102)


def test_h_redis_restart_and_data_loss_reconciles_from_postgres() -> None:
    _require_compose()
    tid = _tid("CC-H")
    base = datetime(2026, 12, 20, 14, 0, tzinfo=UTC)

    _compose("stop", "tracking-worker")
    try:
        with httpx.Client() as client:
            c = _create_shipment(client, tid)
            assert c.status_code == 201
            e2 = _append_event(client, tid, f"{tid}-2", "PICKED_UP", "DEL", base)
            assert e2.status_code == 201
            eid1 = c.json()["initial_event"]["id"]
            eid2 = e2.json()["event"]["id"]

        _wait_outbox_status(eid1, "PUBLISHED")
        _wait_outbox_status(eid2, "PUBLISHED")

        # 1. Container restart/recreation preserves AOF redis_data volume.
        _compose("rm", "-sf", "redis")
        _compose("up", "-d", "--wait", "redis")
        xlen_after_recreate = int(_redis_cli("XLEN", STREAM_NAME).stdout.strip())
        assert xlen_after_recreate >= 2

        # 2. Simulate catastrophic Redis volume loss (empty Redis + missing consumer group).
        assert _redis_cli("FLUSHALL").returncode == 0
        assert int(_redis_cli("XLEN", STREAM_NAME).stdout.strip()) == 0

        # Age published_at so publisher reconciliation replays immediately from PostgreSQL.
        assert (
            _psql(
                "UPDATE shipment_outbox SET published_at = NOW() - INTERVAL '30 seconds' "
                f"WHERE event_id IN ('{eid1}', '{eid2}');"
            ).returncode
            == 0
        )
        # Wait for publisher's reconciliation loop to replay both entries.
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            if int(_redis_cli("XLEN", STREAM_NAME).stdout.strip()) >= 2:
                break
            time.sleep(0.5)
        assert int(_redis_cli("XLEN", STREAM_NAME).stdout.strip()) >= 2
    finally:
        _compose("start", "tracking-worker")

    _wait_service_ready("tracking-worker", 9102)
    resp = _wait_tracking(tid, expected_status_code=200, min_sequence=2, timeout_s=30.0)
    assert [e["sequence"] for e in resp.json()["events"]] == [1, 2]


def test_pipeline_least_privilege_database_roles() -> None:
    _require_compose()
    # Publisher cannot insert/delete or alter immutable outbox columns.
    for denied in (
        f"INSERT INTO shipments (id, tracking_id, origin_facility, destination_facility, "
        f"idempotency_key, request_hash, schema_version, created_at, metadata) "
        f"VALUES ('{uuid4()}', 'CC-DENY-PUB', 'DEL', 'MAA', 'k-{uuid4().hex[:6]}', 'h', 1, "
        f"NOW(), '{{}}'::jsonb);",
        "DELETE FROM shipment_outbox;",
        "UPDATE shipment_outbox SET created_at = NOW();",
        "UPDATE shipment_events SET facility_id = 'XXX';",
        "SELECT count(*) FROM tracking_projections;",
        "SELECT count(*) FROM schema_migrations;",
        "SELECT count(*) FROM managed_db_roles;",
    ):
        assert _psql(denied, user=PUBLISHER_DB_USER).returncode != 0, denied

    # Worker cannot mutate authoritative tables or delete/update tracking_events.
    for denied in (
        "SELECT count(*) FROM shipment_events;",
        "SELECT count(*) FROM shipment_outbox;",
        "UPDATE tracking_events SET facility_id = 'XXX';",
        "DELETE FROM tracking_events;",
        "SELECT count(*) FROM schema_migrations;",
        "SELECT count(*) FROM managed_db_roles;",
    ):
        assert _psql(denied, user=WORKER_DB_USER).returncode != 0, denied

    # Investigation API stays strictly read-only and cannot read buffered gap table.
    for denied in (
        "SELECT count(*) FROM tracking_pending_events;",
        "DELETE FROM tracking_projections;",
        "DELETE FROM tracking_events;",
        "INSERT INTO tracking_projections (shipment_id, tracking_id, origin_facility, "
        "destination_facility, current_status, current_facility, last_sequence, "
        "last_event_at, last_ingested_at, last_projected_at) VALUES "
        f"('{uuid4()}', 'CC-DENY-API', 'DEL', 'MAA', 'SHIPMENT_CREATED', 'DEL', 1, "
        "NOW(), NOW(), NOW());",
    ):
        assert _psql(denied, user=API_DB_USER).returncode != 0, denied


def test_tracking_snapshot_consistency_under_concurrent_projection_commit() -> None:
    """Force a real worker commit between summary and events reads and verify consistency."""
    _require_compose()
    tid = _tid("CC-SNAP")
    base = datetime(2026, 12, 20, 15, 0, tzinfo=UTC)

    with httpx.Client() as client:
        c = _create_shipment(client, tid)
        assert c.status_code == 201
        sid = c.json()["shipment"]["id"]
    _wait_tracking(tid, expected_status_code=200, min_sequence=1)

    _compose("stop", "outbox-publisher", "tracking-worker")
    try:
        with httpx.Client() as client:
            e2 = _append_event(client, tid, f"{tid}-2", "PICKED_UP", "BLR", base)
            assert e2.status_code == 201
            evt2 = e2.json()["event"]

        worker_pw = os.getenv("WORKER_DB_PASSWORD", "worker_local_dev")
        script = (
            "import asyncio, asyncpg, os\n"
            "from datetime import UTC, datetime\n"
            "from app.config import Settings\n"
            "from app.health import DependencyManager\n"
            "from app.tracking import TrackingRepository\n"
            "async def main():\n"
            "    cfg = Settings()\n"
            "    deps = DependencyManager(cfg)\n"
            "    pool = await deps.get_pg_pool()\n"
            "    assert pool is not None\n"
            "    summary_read = asyncio.Event()\n"
            "    worker_committed = asyncio.Event()\n"
            "    real_acquire = pool.acquire\n"
            "    class _ProxyConn:\n"
            "        def __init__(self, inner): self._inner = inner\n"
            "        def transaction(self, **kw): return self._inner.transaction(**kw)\n"
            "        async def fetchrow(self, *a, **kw):\n"
            "            row = await self._inner.fetchrow(*a, **kw)\n"
            "            summary_read.set()\n"
            "            await asyncio.wait_for(worker_committed.wait(), timeout=10.0)\n"
            "            return row\n"
            "        async def fetch(self, *a, **kw):\n"
            "            return await self._inner.fetch(*a, **kw)\n"
            "        async def fetchval(self, *a, **kw):\n"
            "            return await self._inner.fetchval(*a, **kw)\n"
            "    class _ProxyAcquire:\n"
            "        def __init__(self, ctx): self._ctx = ctx\n"
            "        async def __aenter__(self):\n"
            "            return _ProxyConn(await self._ctx.__aenter__())\n"
            "        async def __aexit__(self, *a):\n"
            "            return await self._ctx.__aexit__(*a)\n"
            "    class _ProxyPool:\n"
            "        def acquire(self, timeout):\n"
            "            return _ProxyAcquire(real_acquire(timeout=timeout))\n"
            "    class _ProxyDeps:\n"
            "        async def get_pg_pool(self): return _ProxyPool()\n"
            "    async def concurrent_worker_commit():\n"
            "        await asyncio.wait_for(summary_read.wait(), timeout=10.0)\n"
            "        wconn = await asyncpg.connect(\n"
            "            host=cfg.postgres_host, port=cfg.postgres_port,\n"
            "            database=cfg.postgres_db,\n"
            f"            user={WORKER_DB_USER!r}, password=os.environ['TEST_WORKER_PW'],\n"
            "            timeout=5.0,\n"
            "        )\n"
            "        try:\n"
            "            async with wconn.transaction():\n"
            "                occ = datetime.fromisoformat(os.environ['EVT_OCC']).astimezone(UTC)\n"
            "                ing = datetime.fromisoformat(os.environ['EVT_ING']).astimezone(UTC)\n"
            "                proj_at = await wconn.fetchval(\n"
            "                    'INSERT INTO tracking_events (event_id, shipment_id, sequence, '\n"
            "                    'event_type, facility_id, correlation_id, schema_version, '\n"
            "                    'occurred_at, ingested_at, projected_at) '\n"
            "                    'VALUES ($1, $2, 2, $3, $4, $5, 1, $6, $7, NOW()) '\n"
            "                    'RETURNING projected_at',\n"
            f"                    os.environ['EVT_ID'], {sid!r}, 'PICKED_UP', 'BLR',\n"
            "                    os.environ['EVT_CORR'], occ, ing,\n"
            "                )\n"
            "                await wconn.execute(\n"
            "                    'UPDATE tracking_projections SET current_status=$1, '\n"
            "                    'current_facility=$2, last_sequence=2, last_event_at=$3, '\n"
            "                    'last_ingested_at=$4, last_projected_at=$5 '\n"
            "                    'WHERE shipment_id=$6',\n"
            f"                    'PICKED_UP', 'BLR', occ, ing, proj_at, {sid!r},\n"
            "                )\n"
            "        finally:\n"
            "            await wconn.close()\n"
            "        worker_committed.set()\n"
            "    repo = TrackingRepository(_ProxyDeps(), timeout_seconds=5.0)\n"
            f"    res, _ = await asyncio.gather(\n"
            f"        repo.get_tracking({tid!r}), concurrent_worker_commit()\n"
            "    )\n"
            "    assert res is not None\n"
            "    assert res.last_sequence == 1, res\n"
            "    assert len(res.events) == 1, res\n"
            "    assert res.last_sequence == res.events[-1].sequence\n"
            "    assert res.current_status == res.events[-1].event_type\n"
            "    assert res.current_facility == res.events[-1].facility_id\n"
            "    assert res.last_event_at == res.events[-1].occurred_at\n"
            "    after = await TrackingRepository(deps, timeout_seconds=5.0).get_tracking(\n"
            f"        {tid!r}\n"
            "    )\n"
            "    assert after.last_sequence == 2 and len(after.events) == 2\n"
            "    assert after.last_sequence == after.events[-1].sequence\n"
            "    assert after.current_status == after.events[-1].event_type == 'PICKED_UP'\n"
            "    assert after.current_facility == after.events[-1].facility_id == 'BLR'\n"
            "    assert after.last_event_at == after.events[-1].occurred_at\n"
            "    await deps.shutdown()\n"
            "    print('SNAPSHOT_CONSISTENCY_OK')\n"
            "asyncio.run(main())\n"
        )
        res = _exec_py(
            "api",
            script,
            env={
                "TEST_WORKER_PW": worker_pw,
                "EVT_ID": str(evt2["id"]),
                "EVT_CORR": str(evt2["correlation_id"]),
                "EVT_OCC": str(evt2["occurred_at"]),
                "EVT_ING": str(evt2["ingested_at"]),
            },
        )
        assert res.returncode == 0, f"{res.stdout}\n{res.stderr}"
        assert "SNAPSHOT_CONSISTENCY_OK" in res.stdout

        http_after = httpx.get(f"{API_URL}/api/v1/tracking/{tid}", timeout=5.0)
        assert http_after.status_code == 200
        body = http_after.json()
        assert body["last_sequence"] == body["events"][-1]["sequence"] == 2
        assert body["current_status"] == body["events"][-1]["event_type"] == "PICKED_UP"
        assert body["current_facility"] == body["events"][-1]["facility_id"] == "BLR"
        assert body["last_event_at"] == body["events"][-1]["occurred_at"]
    finally:
        _compose("start", "outbox-publisher", "tracking-worker")
    _wait_service_ready("outbox-publisher", 9101)
    _wait_service_ready("tracking-worker", 9102)


def test_tracking_evidence_before_during_after_and_unavailable_sources() -> None:
    """Verify /evidence across caught-up, trailing, recovery, awaiting-first, 404, Redis/PG down."""
    _require_compose()
    tid = _tid("CC-EV")
    tid_wait = _tid("CC-EVW")
    corr = str(uuid4())
    base = datetime(2026, 12, 21, 5, 40, tzinfo=UTC)

    with httpx.Client() as client:
        # Unknown and invalid IDs.
        assert (
            client.get(f"{API_URL}/api/v1/tracking/{_tid('CC-EV404')}/evidence").status_code == 404
        )
        assert client.get(f"{API_URL}/api/v1/tracking/bad-id!/evidence").status_code == 422

        # 1. BEFORE: caught up at sequence 1.
        c = _create_shipment(client, tid, corr_id=corr)
        assert c.status_code == 201
        init_eid = c.json()["initial_event"]["id"]
        _wait_tracking(tid, expected_status_code=200, min_sequence=1)
        _wait_outbox_status(init_eid, "PUBLISHED")

        before = client.get(f"{API_URL}/api/v1/tracking/{tid}/evidence", timeout=5.0)
        assert before.status_code == 200
        bj = before.json()
        assert bj["accepted"]["event_id"] == init_eid
        assert bj["accepted"]["correlation_id"] == corr
        assert bj["accepted"]["outbox"]["status"] == "PUBLISHED"
        assert bj["accepted"]["outbox"]["published_at"] is not None
        assert bj["projection"]["event_id"] == init_eid
        assert bj["comparison"] == {
            "accepted_sequence": 1,
            "projected_sequence": 1,
            "projection_lag_events": 0,
            "projection_caught_up": True,
        }
        assert bj["redis_consumer_group"]["scope"] == "consumer_group_wide"
        assert bj["redis_consumer_group"]["status"] == "available"

        # 2. DURING: stop worker, append seq 2 to tid and create tid_wait awaiting first projection.
        _compose("stop", "tracking-worker")
        try:
            e2 = _append_event(client, tid, f"{tid}-2", "PICKED_UP", "BLR", base, corr_id=corr)
            assert e2.status_code == 201
            eid2 = e2.json()["event"]["id"]
            _wait_outbox_status(eid2, "PUBLISHED")

            cw = _create_shipment(client, tid_wait, corr_id=corr)
            assert cw.status_code == 201
            ew_id = cw.json()["initial_event"]["id"]
            _wait_outbox_status(ew_id, "PUBLISHED")

            # Customer tracking endpoint stays strictly unchanged (seq 1 on tid, 202 on tid_wait).
            assert client.get(f"{API_URL}/api/v1/tracking/{tid}").json()["last_sequence"] == 1
            assert client.get(f"{API_URL}/api/v1/tracking/{tid_wait}").status_code == 202

            during = client.get(f"{API_URL}/api/v1/tracking/{tid}/evidence", timeout=5.0)
            assert during.status_code == 200
            dj = during.json()
            assert dj["accepted"]["event_id"] == eid2
            assert dj["accepted"]["sequence"] == 2
            assert dj["accepted"]["outbox"]["status"] == "PUBLISHED"
            assert dj["projection"]["event_id"] == init_eid
            assert dj["projection"]["sequence"] == 1
            assert dj["comparison"] == {
                "accepted_sequence": 2,
                "projected_sequence": 1,
                "projection_lag_events": 1,
                "projection_caught_up": False,
            }

            waiting = client.get(f"{API_URL}/api/v1/tracking/{tid_wait}/evidence", timeout=5.0)
            assert waiting.status_code == 200
            wj = waiting.json()
            assert wj["accepted"]["event_id"] == ew_id
            assert wj["projection"] is None
            assert wj["comparison"] == {
                "accepted_sequence": 1,
                "projected_sequence": None,
                "projection_lag_events": 1,
                "projection_caught_up": False,
            }
        finally:
            _compose("start", "tracking-worker")

        # 3. AFTER: worker recovers and catches up.
        _wait_service_ready("tracking-worker", 9102)
        _wait_tracking(tid, expected_status_code=200, min_sequence=2)
        _wait_tracking(tid_wait, expected_status_code=200, min_sequence=1)

        after = client.get(f"{API_URL}/api/v1/tracking/{tid}/evidence", timeout=5.0)
        assert after.status_code == 200
        aj = after.json()
        assert aj["accepted"]["event_id"] == eid2
        assert aj["projection"]["event_id"] == eid2
        assert aj["comparison"] == {
            "accepted_sequence": 2,
            "projected_sequence": 2,
            "projection_lag_events": 0,
            "projection_caught_up": True,
        }

        # 4. Unavailable Redis: PostgreSQL evidence stays 200; Redis is explicitly unavailable.
        _compose("stop", "redis")
        try:
            rd_down = client.get(f"{API_URL}/api/v1/tracking/{tid}/evidence", timeout=5.0)
            assert rd_down.status_code == 200
            rj = rd_down.json()
            assert rj["accepted"]["sequence"] == 2
            assert rj["projection"]["sequence"] == 2
            assert rj["redis_consumer_group"]["scope"] == "consumer_group_wide"
            assert rj["redis_consumer_group"]["status"] == "unavailable"
            assert rj["redis_consumer_group"]["pending_entries"] is None
            assert rj["redis_consumer_group"]["lag"] is None
            assert rj["redis_consumer_group"]["error"] in ("unavailable", "timeout")
        finally:
            _compose("start", "redis")
        _wait_service_ready("outbox-publisher", 9101)
        _wait_service_ready("tracking-worker", 9102)

        # 5. Unavailable PostgreSQL: sanitized 503.
        _compose("stop", "postgres")
        try:
            pg_down = client.get(f"{API_URL}/api/v1/tracking/{tid}/evidence", timeout=5.0)
            assert pg_down.status_code == 503
            assert pg_down.json()["error_code"] in ("DATABASE_UNAVAILABLE", "DATABASE_TIMEOUT")
            assert "Traceback" not in pg_down.text
        finally:
            _compose("start", "postgres")
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            if client.get(f"{API_URL}/health/ready", timeout=5.0).status_code == 200:
                break
            time.sleep(0.5)
        assert (
            client.get(f"{API_URL}/api/v1/tracking/{tid}/evidence", timeout=5.0).status_code == 200
        )
