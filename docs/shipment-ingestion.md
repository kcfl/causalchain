# Shipment Event Ingestion (`services/scanner`)

Phase 3B.1 introduces `services/scanner/`, an authoritative **simulated business ingestion service** that writes shipments, append-only shipment events, and transactional outbox rows into PostgreSQL 17.

> **Service boundary**: `services/scanner/` is strictly separate from the read-only investigation API (`services/api/`). The ingestion inspection endpoints (`GET /api/v1/shipments/{tracking_id}` and `/events`) reflect authoritative ingestion state — they are **not** the future customer tracking projection.

## Database Schema (`services/scanner/migrations/0001_shipment_ingestion.sql`)

| Table | Purpose | Key Constraints |
|---|---|---|
| `schema_migrations` | Tracks applied migration filenames and SHA-256 checksums | `PRIMARY KEY (version)` |
| `managed_db_roles` | Tracks migrator-owned runtime role identities (`scanner`, `investigation_api`) | `PRIMARY KEY (purpose)`, `UNIQUE (role_name)`, `UNIQUE (role_oid)` |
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
- **Managed role ownership & atomic provisioning**: `scanner-migrate` records each role it creates in `managed_db_roles (purpose, role_name, role_oid)` (revoked from `PUBLIC` and both runtime roles). On fresh installs, creating the role and recording its identity run in one transaction together for both roles; a collision on the second role rolls back changes to the first. On reruns, `purpose`, `role_name`, and current `pg_roles.oid` must all match alongside privilege/ownership checks before any password or grant change occurs. Existing installations with unrecorded roles are never adopted silently by name.

### Legacy Upgrade Procedure (Missing `public.managed_db_roles`)

Use this single path for an existing installation that already has legitimate `SCANNER_DB_USER` and `API_DB_USER` logins (and existing shipment data) but does not yet have `public.managed_db_roles`. Existing roles and shipment rows are preserved throughout.

#### 1. Run `scanner-migrate` once to create migrator metadata

```bash
docker compose run --rm scanner-migrate
```

- **What the first run commits:** `ensure_migrator_metadata` runs in its own transaction and verifies/creates `public.schema_migrations` (if absent) and an empty `public.managed_db_roles` owned by `MIGRATION_POSTGRES_USER`, then revokes `PUBLIC` access on both tables. Any unapplied SQL migrations in `services/scanner/migrations/` are then applied and recorded in `schema_migrations` (on an existing Phase 3B.1 database where `0001_shipment_ingestion.sql` is already recorded, no migration SQL is re-executed).
- **Why role provisioning stops:** After `apply_migrations` commits, `provision_managed_roles` starts a separate transaction. It finds the existing configured login in `pg_roles` without a matching row in `public.managed_db_roles`, refuses to adopt it by name, rolls back the role-provisioning transaction (leaving both logins' passwords, grants, and existing shipment data untouched), and exits with code `1`.
- **How to recognize this specific recoverable refusal:** Inspect `stderr` for a sanitized JSON log line with `"event": "migration_failed"` and `"reason_code": "ROLE_VERIFICATION_REQUIRED"`:

```json
{"timestamp":"...","level":"ERROR","service":"causalchain-scanner-migrate","event":"migration_failed","error_type":"MigrationError","reason_code":"ROLE_VERIFICATION_REQUIRED"}
```

Stop and investigate instead of adopting roles if `stderr` reports any other `reason_code`, including:

| `reason_code` | Meaning |
|---|---|
| `METADATA_OWNER_MISMATCH` | `public.schema_migrations` or `public.managed_db_roles` is not owned by `MIGRATION_POSTGRES_USER` |
| `METADATA_SCHEMA_MISMATCH` / `METADATA_NOT_TABLE` | Metadata name resolves outside `public` or is not an ordinary table |
| `MANAGED_ROLE_OID_MISMATCH` | Role was dropped and recreated with the same name (different `pg_roles.oid`) |
| `MANAGED_ROLE_NAME_MISMATCH` / `MANAGED_ROLE_OWNERSHIP_CONFLICT` | Recorded purpose/name conflicts with configured `SCANNER_DB_USER` or `API_DB_USER` |
| `MANAGED_ROLE_MISSING` | Ownership record exists in `managed_db_roles`, but the PostgreSQL role is absent |
| `PRIVILEGED_ROLE_REFUSED` / `DATABASE_OWNER_ROLE_REFUSED` / `OBJECT_OWNER_ROLE_REFUSED` / `ROLE_MEMBERSHIP_REFUSED` | Existing login holds elevated privileges, ownership, or inherited memberships |
| `ROLE_COLLISION` | Configured migration, scanner, and API role names are not all distinct |

#### 2. Verify metadata tables, logins, grants, and shipment data

Connect as `MIGRATION_POSTGRES_USER` (passing your configured `MIGRATION_POSTGRES_DB`, `SCANNER_DB_USER`, and `API_DB_USER`; Compose defaults are `causalchain`, `causalchain`, `scanner_app`, and `api_readonly`):

```bash
docker compose exec -T postgres psql -w -v ON_ERROR_STOP=1 \
  -U "${MIGRATION_POSTGRES_USER:-causalchain}" \
  -d "${MIGRATION_POSTGRES_DB:-causalchain}" \
  -v scanner_user="${SCANNER_DB_USER:-scanner_app}" \
  -v api_user="${API_DB_USER:-api_readonly}" <<'SQL'
```

Run these verification queries (paste the SQL below into the `psql` heredoc, followed by `SQL` on its own line):

```sql
SELECT n.nspname AS schema_name,
       c.relname AS table_name,
       c.relkind::text AS relkind,
       pg_get_userbyid(c.relowner) AS owner_name
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public'
  AND c.relname IN ('schema_migrations', 'managed_db_roles')
ORDER BY c.relname;

SELECT purpose, role_name, role_oid, recorded_at
FROM public.managed_db_roles
ORDER BY purpose;

SELECT r.oid AS role_oid,
       r.rolname,
       r.rolcanlogin,
       r.rolsuper,
       r.rolcreatedb,
       r.rolcreaterole,
       r.rolbypassrls,
       r.rolreplication,
       r.rolinherit,
       EXISTS (
           SELECT 1 FROM pg_database d
           WHERE d.datname = current_database() AND d.datdba = r.oid
       ) AS owns_current_db,
       EXISTS (
           SELECT 1 FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relowner = r.oid
       ) AS owns_public_objects,
       EXISTS (
           SELECT 1 FROM pg_auth_members m WHERE m.member = r.oid
       ) AS has_role_memberships
FROM pg_roles r
WHERE r.rolname IN (:'scanner_user', :'api_user')
ORDER BY r.rolname;

SELECT grantee, table_name, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND grantee IN (:'scanner_user', :'api_user')
ORDER BY grantee, table_name, privilege_type;

SELECT 'shipments' AS table_name, count(*) AS row_count FROM public.shipments
UNION ALL
SELECT 'shipment_events', count(*) FROM public.shipment_events
UNION ALL
SELECT 'shipment_outbox', count(*) FROM public.shipment_outbox;
```

Before proceeding, explicitly confirm **all** of the following:

- Both metadata tables are ordinary tables (`relkind = r`) in `public` owned by `MIGRATION_POSTGRES_USER`, and `public.managed_db_roles` is empty.
- Both configured logins are distinct from each other and from `MIGRATION_POSTGRES_USER`, have `rolcanlogin = true`, and have `false` for `rolsuper`, `rolcreatedb`, `rolcreaterole`, `rolbypassrls`, `rolreplication`, `owns_current_db`, `owns_public_objects`, and `has_role_memberships`.
- Table grants belong only to this CausalChain installation (no unrelated application tables).
- Record each login's exact current `role_oid` (`SCANNER_OID` and `API_OID`) and confirm directly that **each login belongs to this installation**.

#### 3. Register both verified roles in one transaction

Set `SCANNER_OID` and `API_OID` from Step 2 and pass `CONFIRMED` for both logins only after verifying they belong to this installation:

```bash
docker compose exec -T postgres psql -w -v ON_ERROR_STOP=1 \
  -U "${MIGRATION_POSTGRES_USER:-causalchain}" \
  -d "${MIGRATION_POSTGRES_DB:-causalchain}" \
  -v scanner_user="${SCANNER_DB_USER:-scanner_app}" \
  -v scanner_oid="${SCANNER_OID}" \
  -v api_user="${API_DB_USER:-api_readonly}" \
  -v api_oid="${API_OID}" \
  -v confirm_scanner=CONFIRMED \
  -v confirm_api=CONFIRMED <<'SQL'
```

Run this registration SQL as `MIGRATION_POSTGRES_USER` (paste the SQL below into the `psql` heredoc, followed by `SQL` on its own line):

```sql
BEGIN;

SELECT set_config('causalchain.confirm_scanner', :'confirm_scanner', true),
       set_config('causalchain.confirm_api', :'confirm_api', true),
       set_config('causalchain.scanner_user', :'scanner_user', true),
       set_config('causalchain.scanner_oid', :'scanner_oid', true),
       set_config('causalchain.api_user', :'api_user', true),
       set_config('causalchain.api_oid', :'api_oid', true);

DO $$
DECLARE
    v_scanner_user TEXT := current_setting('causalchain.scanner_user');
    v_scanner_oid  OID  := current_setting('causalchain.scanner_oid')::oid;
    v_api_user     TEXT := current_setting('causalchain.api_user');
    v_api_oid      OID  := current_setting('causalchain.api_oid')::oid;
BEGIN
    IF current_setting('causalchain.confirm_scanner') <> 'CONFIRMED'
       OR current_setting('causalchain.confirm_api') <> 'CONFIRMED' THEN
        RAISE EXCEPTION 'Explicit confirmation required for both logins before adoption';
    END IF;

    IF v_scanner_user = v_api_user
       OR v_scanner_user = current_user
       OR v_api_user = current_user THEN
        RAISE EXCEPTION 'MIGRATION_POSTGRES_USER, scanner user, and api user must be distinct';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_roles
        WHERE rolname = v_scanner_user AND oid = v_scanner_oid AND rolcanlogin
    ) THEN
        RAISE EXCEPTION 'Configured scanner role name and OID do not match an existing login';
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_roles
        WHERE rolname = v_api_user AND oid = v_api_oid AND rolcanlogin
    ) THEN
        RAISE EXCEPTION 'Configured investigation_api role name and OID do not match an existing login';
    END IF;

    INSERT INTO public.managed_db_roles (purpose, role_name, role_oid)
    VALUES
        ('scanner', v_scanner_user, v_scanner_oid),
        ('investigation_api', v_api_user, v_api_oid);
END;
$$;

COMMIT;
```

If either confirmation is missing or either `(role_name, role_oid)` no longer matches a live login, the entire transaction rolls back and no record is written.

#### 4. Rerun `scanner-migrate` and confirm readiness

```bash
docker compose run --rm scanner-migrate
docker compose up -d --wait scanner api
curl -fsS http://127.0.0.1:8001/health/ready
curl -fsS http://127.0.0.1:8000/health/ready
```

The rerun verifies both recorded `(purpose, role_name, role_oid)` rows and safety checks, synchronizes passwords and least-privilege grants, logs `"event": "migrations_complete"`, and leaves existing shipment data intact. If connecting over TCP outside the container instead of `docker compose exec -T postgres`, supply `PGPASSWORD` via environment (never on the command line) and omit `docker compose exec -T postgres`.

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
