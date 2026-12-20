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

import asyncpg

_MIGRATIONS_DIR = Path(__file__).resolve().parent.parent / "migrations"
_ROLE_NAME_RE = re.compile(r"^[a-z_][a-z0-9_]{0,62}$")
_ADVISORY_LOCK_KEY = "causalchain_scanner_migrations"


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
        raise RuntimeError(f"Missing required environment variable: {name}")
    return value


def _load_migration_files(migrations_dir: Path) -> list[tuple[str, str, str]]:
    items: list[tuple[str, str, str]] = []
    for path in sorted(migrations_dir.glob("*.sql")):
        sql_text = path.read_text(encoding="utf-8")
        checksum = hashlib.sha256(sql_text.encode("utf-8")).hexdigest()
        items.append((path.name, sql_text, checksum))
    return items


async def apply_migrations(
    conn: asyncpg.Connection,
    migrations_dir: Path = _MIGRATIONS_DIR,
) -> list[str]:
    """Apply unapplied SQL migrations in order under an advisory lock."""
    migration_files = await asyncio.to_thread(_load_migration_files, migrations_dir)
    await conn.execute("SELECT pg_advisory_lock(hashtext($1))", _ADVISORY_LOCK_KEY)
    applied: list[str] = []
    try:
        await conn.execute(
            """
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version TEXT PRIMARY KEY,
                checksum TEXT NOT NULL,
                applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
            )
            """
        )

        existing_rows = await conn.fetch("SELECT version, checksum FROM schema_migrations")
        existing = {row["version"]: row["checksum"] for row in existing_rows}

        for version, sql_text, checksum in migration_files:
            if version in existing:
                if existing[version] != checksum:
                    raise RuntimeError(
                        f"Checksum mismatch for already-applied migration: {version}"
                    )
                continue

            async with conn.transaction():
                await conn.execute(sql_text)
                await conn.execute(
                    "INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)",
                    version,
                    checksum,
                )
            applied.append(version)
            _log("migration_applied", version=version)
    finally:
        await conn.execute("SELECT pg_advisory_unlock(hashtext($1))", _ADVISORY_LOCK_KEY)
    return applied


async def _ensure_safe_target_role(
    conn: asyncpg.Connection,
    *,
    role_name: str,
    env_label: str,
    forbidden_names: set[str],
) -> bool:
    """Validate target role name and refuse colliding with privileged/owning roles.

    Returns True if the role already exists and is safe to manage, False if absent.
    """
    if not _ROLE_NAME_RE.match(role_name):
        raise RuntimeError(f"Invalid {env_label} role name")
    if role_name.startswith("pg_"):
        raise RuntimeError(f"{env_label} cannot use reserved pg_* role prefix")

    current_user = await conn.fetchval("SELECT current_user")
    session_user = await conn.fetchval("SELECT session_user")
    blocked = {name for name in (*forbidden_names, current_user, session_user) if name}
    if role_name in blocked:
        raise RuntimeError(f"Role collision detected for {env_label}")

    role_row = await conn.fetchrow(
        """
        SELECT oid, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolreplication
        FROM pg_roles
        WHERE rolname = $1
        """,
        role_name,
    )
    if role_row is None:
        return False

    if any(
        bool(role_row[flag])
        for flag in ("rolsuper", "rolcreatedb", "rolcreaterole", "rolbypassrls", "rolreplication")
    ):
        raise RuntimeError(f"Refusing to alter existing privileged role for {env_label}")

    owns_db = await conn.fetchval(
        "SELECT 1 FROM pg_database WHERE datname = current_database() AND datdba = $1",
        role_row["oid"],
    )
    if owns_db:
        raise RuntimeError(f"Refusing to alter database-owning role for {env_label}")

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
        raise RuntimeError(f"Refusing to alter object-owning role for {env_label}")

    has_memberships = await conn.fetchval(
        "SELECT 1 FROM pg_auth_members WHERE member = $1 LIMIT 1",
        role_row["oid"],
    )
    if has_memberships:
        raise RuntimeError(f"Refusing to alter role with inherited memberships for {env_label}")

    return True


async def _create_or_update_role(
    conn: asyncpg.Connection,
    *,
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


async def provision_runtime_role(
    conn: asyncpg.Connection,
    *,
    role_name: str,
    role_password: str,
    forbidden_names: set[str] | None = None,
) -> None:
    """Create or update the least-privilege scanner runtime DB role."""
    if not role_password:
        raise RuntimeError("SCANNER_DB_PASSWORD must not be empty")

    exists = await _ensure_safe_target_role(
        conn,
        role_name=role_name,
        env_label="SCANNER_DB_USER",
        forbidden_names=forbidden_names or set(),
    )
    await _create_or_update_role(
        conn,
        role_name=role_name,
        role_password=role_password,
        exists=exists,
    )

    current_db = await conn.fetchval("SELECT current_database()")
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
        await conn.fetchval(
            "SELECT format('GRANT SELECT, INSERT ON TABLE shipments, shipment_events, "
            "shipment_outbox TO %I', $1::text)",
            role_name,
        ),
        await conn.fetchval(
            "SELECT format('REVOKE UPDATE, DELETE, TRUNCATE ON TABLE shipments, shipment_events, "
            "shipment_outbox FROM %I', $1::text)",
            role_name,
        ),
        await conn.fetchval(
            "SELECT format('REVOKE ALL ON TABLE schema_migrations FROM %I', $1::text)",
            role_name,
        ),
    ]
    for stmt in statements:
        await conn.execute(stmt)
    _log("runtime_role_provisioned", role=role_name, created=not exists)


async def provision_investigation_role(
    conn: asyncpg.Connection,
    *,
    role_name: str,
    role_password: str,
    forbidden_names: set[str] | None = None,
) -> None:
    """Create or update the strictly read-only investigation API DB role."""
    if not role_password:
        raise RuntimeError("API_DB_PASSWORD must not be empty")

    exists = await _ensure_safe_target_role(
        conn,
        role_name=role_name,
        env_label="API_DB_USER",
        forbidden_names=forbidden_names or set(),
    )
    await _create_or_update_role(
        conn,
        role_name=role_name,
        role_password=role_password,
        exists=exists,
    )

    current_db = await conn.fetchval("SELECT current_database()")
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
        await conn.fetchval(
            "SELECT format('GRANT SELECT ON TABLE shipments, shipment_events, "
            "shipment_outbox TO %I', $1::text)",
            role_name,
        ),
        await conn.fetchval(
            "SELECT format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE shipments, "
            "shipment_events, shipment_outbox FROM %I', $1::text)",
            role_name,
        ),
        await conn.fetchval(
            "SELECT format('REVOKE ALL ON TABLE schema_migrations FROM %I', $1::text)",
            role_name,
        ),
    ]
    for stmt in statements:
        await conn.execute(stmt)
    _log("investigation_role_provisioned", role=role_name, created=not exists)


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
    timeout = float(os.getenv("MIGRATION_TIMEOUT_SECONDS", "10.0"))

    if len({user, scanner_user, api_user}) != 3:
        raise RuntimeError(
            "MIGRATION_POSTGRES_USER, SCANNER_DB_USER, and API_DB_USER must all be distinct"
        )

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
        applied = await apply_migrations(conn)
        await provision_runtime_role(
            conn,
            role_name=scanner_user,
            role_password=scanner_password,
            forbidden_names={user, api_user},
        )
        await provision_investigation_role(
            conn,
            role_name=api_user,
            role_password=api_password,
            forbidden_names={user, scanner_user},
        )
        _log("migrations_complete", applied_count=len(applied), applied=applied)
    finally:
        await asyncio.wait_for(conn.close(), timeout=timeout)


def main() -> None:
    logging.disable(logging.CRITICAL)
    try:
        asyncio.run(_run())
    except Exception as exc:
        print(
            json.dumps(
                {
                    "timestamp": datetime.now(UTC).isoformat(),
                    "level": "ERROR",
                    "service": "causalchain-scanner-migrate",
                    "event": "migration_failed",
                    "error_type": type(exc).__name__,
                }
            ),
            file=sys.stderr,
            flush=True,
        )
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
