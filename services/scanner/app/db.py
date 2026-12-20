"""Lazy, bounded asyncpg pool management for the CausalChain scanner service."""

from __future__ import annotations

import asyncio
import logging
import time

import asyncpg

from app.config import Settings
from app.models import DependencyCheck

logger = logging.getLogger("causalchain.scanner.db")


class DatabaseUnavailableError(RuntimeError):
    """Raised when PostgreSQL cannot be reached or times out."""


class DatabaseManager:
    """Manages an asyncpg pool without blocking startup on DB availability."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._pool: asyncpg.Pool | None = None
        self._lock = asyncio.Lock()

    async def startup(self) -> None:
        try:
            await self.get_pool(log_failure=True)
        except TimeoutError:
            logger.warning("postgres_pool_init_failed", extra={"error_type": "TimeoutError"})

    async def shutdown(self) -> None:
        timeout = self._settings.db_timeout_seconds
        if self._pool is not None:
            pool = self._pool
            self._pool = None
            try:
                await asyncio.wait_for(pool.close(), timeout=timeout)
            except Exception as exc:
                logger.warning(
                    "postgres_pool_close_failed",
                    extra={"error_type": type(exc).__name__},
                )

    async def get_pool(self, *, log_failure: bool = False) -> asyncpg.Pool | None:
        if not self._settings.has_postgres_config:
            return None
        if self._pool is not None:
            return self._pool
        async with self._lock:
            if self._pool is not None:
                return self._pool
            timeout = self._settings.db_timeout_seconds
            raw_dsn = self._settings.postgres_dsn.get_secret_value()
            kwargs: dict[str, object] = {
                "min_size": self._settings.db_pool_min_size,
                "max_size": self._settings.db_pool_max_size,
                "timeout": timeout,
                "command_timeout": timeout,
            }
            if raw_dsn:
                kwargs["dsn"] = raw_dsn
            else:
                kwargs.update(
                    host=self._settings.postgres_host,
                    port=self._settings.postgres_port,
                    database=self._settings.postgres_db,
                    user=self._settings.postgres_user,
                    password=self._settings.postgres_password.get_secret_value(),
                )
            try:
                self._pool = await asyncio.wait_for(
                    asyncpg.create_pool(**kwargs),
                    timeout=timeout,
                )
            except TimeoutError:
                raise
            except Exception as exc:
                if log_failure:
                    logger.warning(
                        "postgres_pool_init_failed",
                        extra={"error_type": type(exc).__name__},
                    )
                return None
            return self._pool

    async def require_pool(self) -> asyncpg.Pool:
        timeout = self._settings.db_timeout_seconds
        try:
            pool = await asyncio.wait_for(self.get_pool(), timeout=timeout)
        except TimeoutError as exc:
            raise DatabaseUnavailableError("timeout") from exc
        if pool is None:
            raise DatabaseUnavailableError("unavailable")
        return pool

    async def check_ready(self) -> DependencyCheck:
        if not self._settings.has_postgres_config:
            return DependencyCheck(status="unhealthy", error="not_configured")

        timeout = self._settings.db_timeout_seconds
        started = time.perf_counter()
        try:
            pool = await asyncio.wait_for(self.get_pool(), timeout=timeout)
            if pool is None:
                logger.warning(
                    "dependency_check_failed",
                    extra={"dependency": "postgres", "error_type": "PoolUnavailable"},
                )
                return DependencyCheck(status="unhealthy", error="unavailable")

            async def _ping() -> object:
                async with pool.acquire(timeout=timeout) as conn:
                    return await conn.fetchval("SELECT 1", timeout=timeout)

            await asyncio.wait_for(_ping(), timeout=timeout)
            latency_ms = round((time.perf_counter() - started) * 1000.0, 2)
            return DependencyCheck(status="healthy", latency_ms=latency_ms)
        except TimeoutError:
            logger.warning(
                "dependency_check_timeout",
                extra={"dependency": "postgres", "timeout_seconds": timeout},
            )
            return DependencyCheck(status="unhealthy", error="timeout")
        except Exception as exc:
            logger.warning(
                "dependency_check_failed",
                extra={"dependency": "postgres", "error_type": type(exc).__name__},
            )
            return DependencyCheck(status="unhealthy", error="unavailable")
