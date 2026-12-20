# Shipment Event Ingestion (`services/scanner`)

Phase 3B.1 introduces `services/scanner/`, an authoritative **simulated business ingestion service** that writes shipments, append-only shipment events, and transactional outbox rows into PostgreSQL 17.

> **Service boundary**: `services/scanner/` is strictly separate from the read-only investigation API (`services/api/`). The ingestion inspection endpoints (`GET /api/v1/shipments/{tracking_id}` and `/events`) reflect authoritative ingestion state — they are **not** the future customer tracking projection.

## Database Schema (`services/scanner/migrations/0001_shipment_ingestion.sql`)

| Table | Purpose | Key Constraints |
|---|---|---|
| `schema_migrations` | Tracks applied migration filenames and SHA-256 checksums | `PRIMARY KEY (version)` |
| `shipments` | Canonical shipment record | `UNIQUE (tracking_id)`, `UNIQUE (idempotency_key)`, non-empty `CHECK`s, JSON object metadata |
| `shipment_events` | Strictly append-only event history | `FK (shipment_id)`, `UNIQUE (shipment_id, sequence)`, `UNIQUE (shipment_id, idempotency_key)`, valid event-type `CHECK`, `BEFORE UPDATE OR DELETE` trigger blocking mutation |
| `shipment_outbox` | Transactional outbox for future Redis Streams relay | `UNIQUE FK (event_id)`, valid status `CHECK` (`PENDING`/`PUBLISHED`/`FAILED`), `published_at` consistency `CHECK`, partial index on `status = 'PENDING'` |

No personal customer data (names, addresses, phone numbers) is stored; use fictional tracking IDs and facility codes only.

## Transaction & Concurrency Strategy

- **`POST /api/v1/shipments`**: Inserts `shipments`, initial `SHIPMENT_CREATED` (`sequence = 1`) in `shipment_events`, and `PENDING` row in `shipment_outbox` inside **one transaction**. Concurrent identical requests race on the `UNIQUE (idempotency_key)` constraint; losing transactions roll back and re-read the winning row (`200 OK` if `request_hash` matches, `409 Conflict` otherwise).
- **`POST /api/v1/shipments/{tracking_id}/events`**: Acquires a transaction-scoped advisory lock (`SELECT pg_advisory_xact_lock(hashtextextended('shipment:' || tracking_id, 0))`) inside a single transaction. This serializes concurrent appends **per shipment** without granting `UPDATE` privilege on `shipments` (which `SELECT ... FOR UPDATE` would require):
  1. Checks `(shipment_id, idempotency_key)` for exact replay (`200 OK`) or mismatch (`409 Conflict`).
  2. Reads latest event `(sequence, event_type)` and enforces transition policy (`409 Conflict` if disallowed).
  3. Assigns `sequence = latest + 1` and inserts both `shipment_events` and `shipment_outbox` atomically (`201 Created`).
- **Atomicity**: If any write inside the transaction fails, PostgreSQL rolls back the shipment/event and outbox writes together.

## Shipment State Transition Policy

| Current State | Allowed Next States |
|---|---|
| `SHIPMENT_CREATED` | `PICKED_UP`, `DELIVERY_EXCEPTION` |
| `PICKED_UP` | `ARRIVED_AT_FACILITY`, `IN_TRANSIT`, `DELIVERY_EXCEPTION` |
| `ARRIVED_AT_FACILITY` | `ARRIVED_AT_FACILITY`, `DEPARTED_FACILITY`, `OUT_FOR_DELIVERY`, `DELIVERY_EXCEPTION` |
| `DEPARTED_FACILITY` | `IN_TRANSIT`, `ARRIVED_AT_FACILITY`, `OUT_FOR_DELIVERY`, `DELIVERY_EXCEPTION` |
| `IN_TRANSIT` | `IN_TRANSIT`, `ARRIVED_AT_FACILITY`, `DEPARTED_FACILITY`, `OUT_FOR_DELIVERY`, `DELIVERY_EXCEPTION` |
| `OUT_FOR_DELIVERY` | `DELIVERED`, `DELIVERY_EXCEPTION`, `ARRIVED_AT_FACILITY` |
| `DELIVERY_EXCEPTION` | `DELIVERY_EXCEPTION`, `PICKED_UP`, `ARRIVED_AT_FACILITY`, `IN_TRANSIT`, `OUT_FOR_DELIVERY` |
| `DELIVERED` *(terminal)* | *(none — all subsequent normal events rejected with `409`)* |

- `SHIPMENT_CREATED` is rejected on `POST /events` (`409`).
- Repeated facility scans (`ARRIVED_AT_FACILITY` → `ARRIVED_AT_FACILITY` or `DEL` → `BOM` → `DEL`) are allowed.

## Delayed & Out-of-Order Events (Future Handling)

Phase 3B.1 rejects invalid transitions against the latest persisted `sequence` and never silently reorders or discards events. A future phase handling delayed/offline scans should:
1. Keep `ingested_at` vs `occurred_at` distinct (already modeled).
2. Add an explicit quarantine/late-event table or accepted-as-exception classification with `occurred_at` skew flags instead of rewriting append-only `sequence` numbers.
3. Build derived tracking projections sorted by business ordering rules rather than mutating raw ingestion history.

## Idempotency Rules

- Required header: `Idempotency-Key` (`^[A-Za-z0-9._:-]{1,128}$`).
- Optional header: `X-Correlation-ID` (UUID; generated if omitted and echoed in responses + structured logs).
- Canonical payload SHA-256 hash covers normalized UTC timestamps (`occurred_at`), facility codes, event type, schema version, and metadata.
- Same key + identical payload → `200 OK` (`replayed: true`), zero duplicates.
- Same key + different payload → `409 Conflict` (`IDEMPOTENCY_CONFLICT`).

## API Endpoints & Status Codes

| Method | Path | Codes |
|---|---|---|
| `GET` | `/health/live` | `200` |
| `GET` | `/health/ready` | `200` (PG healthy), `503` (PG unhealthy/timeout) |
| `POST` | `/api/v1/shipments` | `201` created, `200` replay, `409` conflict/duplicate, `422` validation, `503` DB down |
| `POST` | `/api/v1/shipments/{tracking_id}/events` | `201` created, `200` replay, `404` unknown shipment, `409` conflict/transition, `422` validation, `503` DB down |
| `GET` | `/api/v1/shipments/{tracking_id}` | `200`, `404`, `422`, `503` |
| `GET` | `/api/v1/shipments/{tracking_id}/events` | `200`, `404`, `422`, `503` |

## Database Security & Migrations

- **Migration runner (`scanner-migrate`)**: One-shot container running `python -m app.migrate` under an advisory lock with admin credentials (`MIGRATION_POSTGRES_*`). Re-running against an existing database is safe (`docker compose run --rm scanner-migrate`) without recreating containers or volumes.
- **Runtime role (`scanner_app`)**: Provisioned with `NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION`, `USAGE` only on schema `public`, and `SELECT, INSERT` only on `shipments`, `shipment_events`, `shipment_outbox` (`UPDATE`, `DELETE`, `TRUNCATE`, DDL, `schema_migrations`, and `managed_db_roles` access revoked).
- **Investigation role (`api_readonly`)**: Provisioned for `services/api` with `SELECT` only on `shipments`, `shipment_events`, `shipment_outbox` (`INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, DDL, `schema_migrations`, and `managed_db_roles` access revoked).
- **Managed role ownership & atomic provisioning**: `scanner-migrate` records each role it creates in `managed_db_roles (purpose, role_name, role_oid)` (revoked from `PUBLIC` and both runtime roles). On fresh installs, creating the role and recording its identity run in one transaction together for both roles; a collision on the second role rolls back changes to the first. On reruns, `purpose`, `role_name`, and current `pg_roles.oid` must all match alongside privilege/ownership checks before any password or grant change occurs. Existing installations with unrecorded roles are never adopted silently by name: an administrator must inspect the role, verify it is dedicated and non-privileged, and explicitly record its `(purpose, role_name, role_oid)` row in `managed_db_roles` (or drop/recreate safely) before running `scanner-migrate`.

## Local Startup & Example Requests

```bash
docker compose up -d --build --wait
```

```bash
# Create a shipment
curl -X POST http://127.0.0.1:8001/api/v1/shipments \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: demo-create-001" \
  -d '{"tracking_id":"CC-DEL-MAA-001","origin_facility":"DEL","destination_facility":"MAA"}'

# Append PICKED_UP event
curl -X POST http://127.0.0.1:8001/api/v1/shipments/CC-DEL-MAA-001/events \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: demo-evt-001" \
  -d '{"event_type":"PICKED_UP","facility_id":"DEL","occurred_at":"2026-12-20T07:00:00Z"}'
```

## Failure Behaviour & Future Relay

- **Redis outage**: Scanner has **no dependency on Redis**; ingestion and outbox writes succeed normally.
- **PostgreSQL outage**: `/health/live` stays `200`, `/health/ready` and write/read endpoints return sanitized `503`, and recovery requires no scanner restart.
- **Future outbox relay**: A separate relay worker will poll `shipment_outbox WHERE status = 'PENDING' ORDER BY created_at, id` (covered by partial index `idx_shipment_outbox_pending`), publish to Redis Streams, and update `status = 'PUBLISHED'`, `published_at = NOW()`, `attempt_count` under its own dedicated DB role.

## Known Limitations

- No Redis Streams publisher/relay, worker, continuous generator, or fault injection yet.
- `metadata` is bounded (16 keys, 2048 bytes) and not schema-validated per key.
- `shipment_events` uses per-shipment `pg_advisory_xact_lock(hashtextextended(...))` (64-bit hash; theoretical hash collision only adds temporary serialization without affecting correctness, since DB `UNIQUE` constraints still enforce invariants).
