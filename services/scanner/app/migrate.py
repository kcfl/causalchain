"""Versioned, idempotent migration runner and least-privilege role provisioner."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import re
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

import asyncpg

_MIGRATIONS_DIR = Path(__file__).resolve().parent.parent / "migrations"
_ROLE_NAME_RE = re.compile(r"^[a-z_][a-z0-9_]{0,62}$")
_ADVISORY_LOCK_KEY = "causalchain_scanner_migrations"
_METADATA_SCHEMA = "public"
_METADATA_TABLES = ("schema_migrations", "managed_db_roles")

RolePurpose = Literal["scanner", "investigation_api", "outbox_publisher", "tracking_worker"]


class MigrationError(RuntimeError):
    """Sanitized migration error carrying a stable, credential-free reason code."""

    def __init__(self, reason_code: str, message: str) -> None:
        super().__init__(message)
        self.reason_code = reason_code


def _log(event: str, **extra: object) -> None:
    payload = {
        "timestamp": datetime.now(UTC).isoformat(),
        "level": "INFO",
        "service": "causalchain-scanner-migrate",
        "event": event,
        **extra,
    }
    print(json.dumps(payload, default=str), flush=True)


def _require_env(name: str) -> str:
    value = os.getenv(name, "").strip()
    if not value:
        raise MigrationError(
            "MISSING_REQUIRED_ENV", f"Missing required environment variable: {name}"
        )
    return value


def _load_migration_files(migrations_dir: Path) -> list[tuple[str, str, str]]:
    items: list[tuple[str, str, str]] = []
    for path in sorted(migrations_dir.glob("*.sql")):
        sql_text = path.read_text(encoding="utf-8")
        checksum = hashlib.sha256(sql_text.encode("utf-8")).hexdigest()
        items.append((path.name, sql_text, checksum))
    return items


async def _verify_metadata_table(
    conn: asyncpg.Connection,
    *,
    table_name: str,
    expected_owner_oid: int,
) -> bool:
    """Verify a metadata table resolves to public, is an ordinary table, and is migrator-owned.

    Returns True if the verified table already exists, False if absent.
    Raises RuntimeError before any DDL, REVOKE, or read if the object is unexpected.
    """
    qualified = f"{_METADATA_SCHEMA}.{table_name}"
    unqualified_oid = await conn.fetchval("SELECT to_regclass($1)::oid", table_name)
    qualified_oid = await conn.fetchval("SELECT to_regclass($1)::oid", qualified)
    if unqualified_oid is not None and unqualified_oid != qualified_oid:
        raise MigrationError(
            "METADATA_SCHEMA_MISMATCH",
            f"Metadata object {table_name} resolves outside schema {_METADATA_SCHEMA}",
        )

    row = await conn.fetchrow(
        """
        SELECT c.relkind::text AS relkind, c.relowner
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = $2
        """,
        _METADATA_SCHEMA,
        table_name,
    )
    if row is None:
        return False

    if row["relkind"] != "r":
        raise MigrationError(
            "METADATA_NOT_TABLE",
            f"Metadata object {qualified} must be an ordinary table",
        )
    if int(row["relowner"]) != expected_owner_oid:
        raise MigrationError(
            "METADATA_OWNER_MISMATCH",
            f"Metadata table {qualified} is not owned by the expected migrator",
        )
    return True


async def ensure_migrator_metadata(conn: asyncpg.Connection) -> None:
    """Verify ownership, create missing migrator metadata tables, and revoke PUBLIC access."""
    expected_owner_oid = int(
        await conn.fetchval("SELECT oid FROM pg_roles WHERE rolname = current_user")
    )
    # Verify ALL metadata objects before creating or modifying any of them.
    existing: dict[str, bool] = {}
    for table_name in _METADATA_TABLES:
        existing[table_name] = await _verify_metadata_table(
            conn,
            table_name=table_name,
            expected_owner_oid=expected_owner_oid,
        )

    async with conn.transaction():
        if not existing["schema_migrations"]:
            await conn.execute(
                """
                CREATE TABLE public.schema_migrations (
                    version TEXT PRIMARY KEY,
                    checksum TEXT NOT NULL,
                    applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
                )
                """
            )
        if not existing["managed_db_roles"]:
            await conn.execute(
                """
                CREATE TABLE public.managed_db_roles (
                    purpose TEXT PRIMARY KEY,
                    role_name TEXT NOT NULL UNIQUE,
                    role_oid OID NOT NULL UNIQUE,
                    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                    CONSTRAINT managed_db_roles_purpose_valid
                        CHECK (
                            purpose IN (
                                'scanner',
                                'investigation_api',
                                'outbox_publisher',
                                'tracking_worker'
                            )
                        ),
                    CONSTRAINT managed_db_roles_name_nonempty CHECK (btrim(role_name) <> '')
                )
                """
            )
        else:
            # Safely widen Phase 3B.1's 2-purpose CHECK constraint on verified migrator table.
            await conn.execute(
                """
                ALTER TABLE public.managed_db_roles
                    DROP CONSTRAINT IF EXISTS managed_db_roles_purpose_valid
                """
            )
            await conn.execute(
                """
                ALTER TABLE public.managed_db_roles
                    ADD CONSTRAINT managed_db_roles_purpose_valid
                    CHECK (
                        purpose IN (
                            'scanner',
                            'investigation_api',
                            'outbox_publisher',
                            'tracking_worker'
                        )
                    )
                """
            )
        await conn.execute(
            "REVOKE ALL ON TABLE public.schema_migrations, public.managed_db_roles FROM PUBLIC"
        )


async def apply_migrations(
    conn: asyncpg.Connection,
    migrations_dir: Path = _MIGRATIONS_DIR,
) -> list[str]:
    """Apply unapplied SQL migrations in order (caller must hold advisory lock)."""
    migration_files = await asyncio.to_thread(_load_migration_files, migrations_dir)
    await ensure_migrator_metadata(conn)
    applied: list[str] = []

    existing_rows = await conn.fetch("SELECT version, checksum FROM public.schema_migrations")
    existing = {row["version"]: row["checksum"] for row in existing_rows}

    for version, sql_text, checksum in migration_files:
        if version in existing:
            if existing[version] != checksum:
                raise MigrationError(
                    "MIGRATION_CHECKSUM_MISMATCH",
                    f"Checksum mismatch for already-applied migration: {version}",
                )
            continue

        async with conn.transaction():
            await conn.execute(sql_text)
            await conn.execute(
                "INSERT INTO public.schema_migrations (version, checksum) VALUES ($1, $2)",
                version,
                checksum,
            )
        applied.append(version)
        _log("migration_applied", version=version)
    return applied


async def _ensure_safe_managed_role(
    conn: asyncpg.Connection,
    *,
    purpose: RolePurpose,
    role_name: str,
    env_label: str,
    forbidden_names: set[str],
) -> bool:
    """Validate target role identity and privilege safety before any ALTER/GRANT.

    Returns True only if the role already exists AND matches the migrator-owned
    (purpose, role_name, role_oid) record in managed_db_roles.
    Returns False only on a fresh install where neither the role nor record exists.
    """
    if not _ROLE_NAME_RE.match(role_name):
        raise MigrationError("INVALID_ROLE_NAME", f"Invalid {env_label} role name")
    if role_name.startswith("pg_"):
        raise MigrationError(
            "RESERVED_ROLE_PREFIX",
            f"{env_label} cannot use reserved pg_* role prefix",
        )

    current_user = await conn.fetchval("SELECT current_user")
    session_user = await conn.fetchval("SELECT session_user")
    blocked = {name for name in (*forbidden_names, current_user, session_user) if name}
    if role_name in blocked:
        raise MigrationError("ROLE_COLLISION", f"Role collision detected for {env_label}")

    role_row = await conn.fetchrow(
        """
        SELECT oid, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolreplication
        FROM pg_roles
        WHERE rolname = $1
        """,
        role_name,
    )
    by_purpose = await conn.fetchrow(
        "SELECT purpose, role_name, role_oid FROM public.managed_db_roles WHERE purpose = $1",
        purpose,
    )
    by_name = await conn.fetchrow(
        "SELECT purpose, role_name, role_oid FROM public.managed_db_roles WHERE role_name = $1",
        role_name,
    )

    if role_row is None:
        if by_purpose is not None or by_name is not None:
            raise MigrationError(
                "MANAGED_ROLE_MISSING",
                f"Managed role record exists for {env_label} but role is absent; "
                "explicit administrator verification is required",
            )
        return False

    # Existing role: check recorded ownership mismatches before general safety checks
    # so dropped/recreated or reassigned roles never appear as unrecorded legacy logins.
    if by_purpose is not None:
        if by_purpose["role_name"] != role_name:
            raise MigrationError(
                "MANAGED_ROLE_NAME_MISMATCH",
                f"Recorded role name for {env_label} does not match configured role name",
            )
        if int(by_purpose["role_oid"]) != int(role_row["oid"]):
            raise MigrationError(
                "MANAGED_ROLE_OID_MISMATCH",
                f"Existing role OID for {env_label} does not match migrator ownership record",
            )
    if by_name is not None and (
        by_name["purpose"] != purpose or int(by_name["role_oid"]) != int(role_row["oid"])
    ):
        raise MigrationError(
            "MANAGED_ROLE_OWNERSHIP_CONFLICT",
            f"Role ownership conflict detected for {env_label}",
        )

    if any(
        bool(role_row[flag])
        for flag in ("rolsuper", "rolcreatedb", "rolcreaterole", "rolbypassrls", "rolreplication")
    ):
        raise MigrationError(
            "PRIVILEGED_ROLE_REFUSED",
            f"Refusing to alter existing privileged role for {env_label}",
        )

    owns_db = await conn.fetchval(
        "SELECT 1 FROM pg_database WHERE datname = current_database() AND datdba = $1",
        role_row["oid"],
    )
    if owns_db:
        raise MigrationError(
            "DATABASE_OWNER_ROLE_REFUSED",
            f"Refusing to alter database-owning role for {env_label}",
        )

    owns_objects = await conn.fetchval(
        """
        SELECT 1
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relowner = $1
        LIMIT 1
        """,
        role_row["oid"],
    )
    if owns_objects:
        raise MigrationError(
            "OBJECT_OWNER_ROLE_REFUSED",
            f"Refusing to alter object-owning role for {env_label}",
        )

    has_memberships = await conn.fetchval(
        "SELECT 1 FROM pg_auth_members WHERE member = $1 LIMIT 1",
        role_row["oid"],
    )
    if has_memberships:
        raise MigrationError(
            "ROLE_MEMBERSHIP_REFUSED",
            f"Refusing to alter role with inherited memberships for {env_label}",
        )

    if by_purpose is None:
        raise MigrationError(
            "ROLE_VERIFICATION_REQUIRED",
            f"Existing role for {env_label} has no migrator ownership record; "
            "explicit administrator verification is required before adoption",
        )

    return True


async def _create_or_update_role(
    conn: asyncpg.Connection,
    *,
    purpose: RolePurpose,
    role_name: str,
    role_password: str,
    exists: bool,
) -> None:
    verb = "ALTER ROLE" if exists else "CREATE ROLE"
    role_sql = await conn.fetchval(
        f"SELECT format('{verb} %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE "  # noqa: S608
        "NOINHERIT NOREPLICATION PASSWORD %L', $1::text, $2::text)",
        role_name,
        role_password,
    )
    await conn.execute(role_sql)

    if not exists:
        role_oid = await conn.fetchval("SELECT oid FROM pg_roles WHERE rolname = $1", role_name)
        await conn.execute(
            """
            INSERT INTO public.managed_db_roles (purpose, role_name, role_oid)
            VALUES ($1, $2, $3)
            """,
            purpose,
            role_name,
            role_oid,
        )


async def _apply_role_grants(
    conn: asyncpg.Connection,
    *,
    purpose: RolePurpose,
    role_name: str,
) -> None:
    current_db = await conn.fetchval("SELECT current_database()")
    if purpose == "scanner":
        table_grants = (
            "GRANT SELECT, INSERT ON TABLE shipments, shipment_events, shipment_outbox TO %I",
            "REVOKE UPDATE, DELETE, TRUNCATE ON TABLE shipments, shipment_events, "
            "shipment_outbox FROM %I",
            "REVOKE ALL ON TABLE tracking_projections, tracking_events, "
            "tracking_pending_events FROM %I",
        )
    elif purpose == "investigation_api":
        table_grants = (
            "GRANT SELECT ON TABLE shipments, shipment_events, shipment_outbox, "
            "tracking_projections, tracking_events TO %I",
            "REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE shipments, shipment_events, "
            "shipment_outbox, tracking_projections, tracking_events FROM %I",
            "REVOKE ALL ON TABLE tracking_pending_events FROM %I",
        )
    elif purpose == "outbox_publisher":
        table_grants = (
            "REVOKE ALL ON TABLE shipments, shipment_events, shipment_outbox, "
            "tracking_projections, tracking_events, tracking_pending_events FROM %I",
            "GRANT SELECT ON TABLE shipments, shipment_events, shipment_outbox, "
            "tracking_events, tracking_pending_events TO %I",
            "GRANT UPDATE (status, published_at, attempt_count, last_error, "
            "claimed_at, claimed_by, next_attempt_at, stream_message_id) "
            "ON TABLE shipment_outbox TO %I",
        )
    elif purpose == "tracking_worker":
        table_grants = (
            "REVOKE ALL ON TABLE shipments, shipment_events, shipment_outbox, "
            "tracking_projections, tracking_events, tracking_pending_events FROM %I",
            "GRANT SELECT ON TABLE shipments TO %I",
            "GRANT SELECT, INSERT, UPDATE ON TABLE tracking_projections TO %I",
            "GRANT SELECT, INSERT ON TABLE tracking_events TO %I",
            "GRANT SELECT, INSERT, DELETE ON TABLE tracking_pending_events TO %I",
        )
    else:
        raise MigrationError("INVALID_ROLE_NAME", "Unsupported managed role purpose")

    statements = [
        await conn.fetchval(
            "SELECT format('GRANT CONNECT ON DATABASE %I TO %I', $1::text, $2::text)",
            current_db,
            role_name,
        ),
        await conn.fetchval(
            "SELECT format('GRANT USAGE ON SCHEMA public TO %I', $1::text)",
            role_name,
        ),
        await conn.fetchval(
            "SELECT format('REVOKE CREATE ON SCHEMA public FROM %I', $1::text)",
            role_name,
        ),
        *[
            await conn.fetchval(f"SELECT format('{tmpl}', $1::text)", role_name)  # noqa: S608
            for tmpl in table_grants
        ],
        await conn.fetchval(
            "SELECT format('REVOKE ALL ON TABLE public.schema_migrations, "
            "public.managed_db_roles FROM %I', $1::text)",
            role_name,
        ),
    ]
    for stmt in statements:
        await conn.execute(stmt)


async def provision_managed_roles(
    conn: asyncpg.Connection,
    *,
    migration_user: str,
    scanner_user: str,
    scanner_password: str,
    api_user: str,
    api_password: str,
    publisher_user: str,
    publisher_password: str,
    worker_user: str,
    worker_password: str,
) -> None:
    """Atomically verify and provision all least-privilege runtime DB roles.

    In PostgreSQL, role DDL and GRANT/REVOKE are transactional, so a collision or
    failure on any role rolls back changes made to earlier roles.
    """
    all_users = (migration_user, scanner_user, api_user, publisher_user, worker_user)
    if len(set(all_users)) != len(all_users):
        raise MigrationError(
            "ROLE_COLLISION",
            "MIGRATION_POSTGRES_USER, SCANNER_DB_USER, API_DB_USER, "
            "PUBLISHER_DB_USER, and WORKER_DB_USER must all be distinct",
        )
    for env_pw_label, pw in (
        ("SCANNER_DB_PASSWORD", scanner_password),
        ("API_DB_PASSWORD", api_password),
        ("PUBLISHER_DB_PASSWORD", publisher_password),
        ("WORKER_DB_PASSWORD", worker_password),
    ):
        if not pw:
            raise MigrationError("EMPTY_ROLE_PASSWORD", f"{env_pw_label} must not be empty")

    specs: list[tuple[RolePurpose, str, str, str, str]] = [
        ("scanner", scanner_user, scanner_password, "SCANNER_DB_USER", "runtime_role_provisioned"),
        (
            "investigation_api",
            api_user,
            api_password,
            "API_DB_USER",
            "investigation_role_provisioned",
        ),
        (
            "outbox_publisher",
            publisher_user,
            publisher_password,
            "PUBLISHER_DB_USER",
            "publisher_role_provisioned",
        ),
        (
            "tracking_worker",
            worker_user,
            worker_password,
            "WORKER_DB_USER",
            "worker_role_provisioned",
        ),
    ]

    all_names = set(all_users)
    log_events: list[tuple[str, str, bool]] = []
    async with conn.transaction():
        for purpose, role_name, role_password, env_label, event_name in specs:
            forbidden = all_names - {role_name}
            exists = await _ensure_safe_managed_role(
                conn,
                purpose=purpose,
                role_name=role_name,
                env_label=env_label,
                forbidden_names=forbidden,
            )
            await _create_or_update_role(
                conn,
                purpose=purpose,
                role_name=role_name,
                role_password=role_password,
                exists=exists,
            )
            await _apply_role_grants(
                conn,
                purpose=purpose,
                role_name=role_name,
            )
            log_events.append((event_name, role_name, not exists))

    for event_name, role_name, created in log_events:
        _log(event_name, role=role_name, created=created)


async def _run() -> None:
    host = _require_env("MIGRATION_POSTGRES_HOST")
    port = int(os.getenv("MIGRATION_POSTGRES_PORT", "5432"))
    database = _require_env("MIGRATION_POSTGRES_DB")
    user = _require_env("MIGRATION_POSTGRES_USER")
    password = _require_env("MIGRATION_POSTGRES_PASSWORD")
    scanner_user = _require_env("SCANNER_DB_USER")
    scanner_password = _require_env("SCANNER_DB_PASSWORD")
    api_user = _require_env("API_DB_USER")
    api_password = _require_env("API_DB_PASSWORD")
    publisher_user = _require_env("PUBLISHER_DB_USER")
    publisher_password = _require_env("PUBLISHER_DB_PASSWORD")
    worker_user = _require_env("WORKER_DB_USER")
    worker_password = _require_env("WORKER_DB_PASSWORD")
    timeout = float(os.getenv("MIGRATION_TIMEOUT_SECONDS", "10.0"))

    conn = await asyncio.wait_for(
        asyncpg.connect(
            host=host,
            port=port,
            database=database,
            user=user,
            password=password,
            timeout=timeout,
            command_timeout=timeout,
        ),
        timeout=timeout,
    )
    try:
        await conn.execute("SELECT pg_advisory_lock(hashtext($1))", _ADVISORY_LOCK_KEY)
        try:
            applied = await apply_migrations(conn)
            await provision_managed_roles(
                conn,
                migration_user=user,
                scanner_user=scanner_user,
                scanner_password=scanner_password,
                api_user=api_user,
                api_password=api_password,
                publisher_user=publisher_user,
                publisher_password=publisher_password,
                worker_user=worker_user,
                worker_password=worker_password,
            )
            _log("migrations_complete", applied_count=len(applied), applied=applied)
        finally:
            await conn.execute("SELECT pg_advisory_unlock(hashtext($1))", _ADVISORY_LOCK_KEY)
    finally:
        await asyncio.wait_for(conn.close(), timeout=timeout)


def main() -> None:
    logging.disable(logging.CRITICAL)
    try:
        asyncio.run(_run())
    except Exception as exc:
        payload: dict[str, object] = {
            "timestamp": datetime.now(UTC).isoformat(),
            "level": "ERROR",
            "service": "causalchain-scanner-migrate",
            "event": "migration_failed",
            "error_type": type(exc).__name__,
        }
        if isinstance(exc, MigrationError):
            payload["reason_code"] = exc.reason_code
        print(json.dumps(payload), file=sys.stderr, flush=True)
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
