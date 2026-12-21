"""Bounded dependency checks and response models for health endpoints."""

from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime
from typing import Literal

import asyncpg
from pydantic import BaseModel, ConfigDict
from redis.asyncio import Redis

from app.config import Settings

logger = logging.getLogger("causalchain.health")

DependencyState = Literal["healthy", "unhealthy"]
ErrorCode = Literal["not_configured", "timeout", "unavailable"]


class LiveResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["alive"] = "alive"
    service: str


class DependencyCheck(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: DependencyState
    latency_ms: float | None = None
    error: ErrorCode | None = None


class DependenciesStatus(BaseModel):
    model_config = ConfigDict(extra="forbid")

    postgres: DependencyCheck
    redis: DependencyCheck


class ReadyResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["ready", "not_ready"]
    dependencies: DependenciesStatus


class SystemStatusResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    application: str
    version: str
    timestamp: datetime
    ready: bool
    status: Literal["ready", "not_ready"]
    uptime_seconds: float
    dependencies: DependenciesStatus


class DependencyManager:
    """Manages lazy, bounded PostgreSQL and Redis clients for health checks."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._pg_pool: asyncpg.Pool | None = None
        self._pg_lock = asyncio.Lock()
        self._redis: Redis | None = None
        self._redis_lock = asyncio.Lock()

    async def startup(self) -> None:
        """Warm clients opportunistically without blocking process startup."""
        await asyncio.gather(
            self._warm_pg_pool(),
            self._ensure_redis_client(log_failure=True),
        )

    async def _warm_pg_pool(self) -> None:
        try:
            await self._ensure_pg_pool(log_failure=True)
        except TimeoutError:
            logger.warning(
                "postgres_pool_init_failed",
                extra={"error_type": "TimeoutError"},
            )

    async def shutdown(self) -> None:
        """Close dependency pools cleanly within bounded timeouts."""
        timeout = self._settings.dependency_timeout_seconds
        if self._pg_pool is not None:
            pool = self._pg_pool
            self._pg_pool = None
            try:
                await asyncio.wait_for(pool.close(), timeout=timeout)
            except Exception as exc:
                logger.warning(
                    "postgres_pool_close_failed",
                    extra={"error_type": type(exc).__name__},
                )
        if self._redis is not None:
            client = self._redis
            self._redis = None
            try:
                await asyncio.wait_for(client.aclose(), timeout=timeout)
            except Exception as exc:
                logger.warning(
                    "redis_client_close_failed",
                    extra={"error_type": type(exc).__name__},
                )

    async def _ensure_pg_pool(self, *, log_failure: bool = False) -> asyncpg.Pool | None:
        if not self._settings.has_postgres_config:
            return None
        if self._pg_pool is not None:
            return self._pg_pool
        async with self._pg_lock:
            if self._pg_pool is not None:
                return self._pg_pool
            timeout = self._settings.dependency_timeout_seconds
            raw_dsn = self._settings.postgres_dsn.get_secret_value()
            pool_kwargs: dict[str, object] = {
                "min_size": self._settings.db_pool_min_size,
                "max_size": self._settings.db_pool_max_size,
                "timeout": timeout,
                "command_timeout": timeout,
            }
            if raw_dsn:
                pool_kwargs["dsn"] = raw_dsn
            else:
                # Discrete args preserve reserved URL chars (@, :, /, #, %) without encoding bugs.
                pool_kwargs.update(
                    host=self._settings.postgres_host,
                    port=self._settings.postgres_port,
                    database=self._settings.postgres_db,
                    user=self._settings.postgres_user,
                    password=self._settings.postgres_password.get_secret_value(),
                )
            try:
                self._pg_pool = await asyncio.wait_for(
                    asyncpg.create_pool(**pool_kwargs),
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
            return self._pg_pool

    async def get_pg_pool(self) -> asyncpg.Pool | None:
        """Return the shared PostgreSQL pool (creating it lazily within bounded timeout)."""
        return await asyncio.wait_for(
            self._ensure_pg_pool(),
            timeout=self._settings.dependency_timeout_seconds,
        )

    async def _ensure_redis_client(self, *, log_failure: bool = False) -> Redis | None:
        raw_url = self._settings.redis_url.get_secret_value()
        if not raw_url:
            return None
        if self._redis is not None:
            return self._redis
        async with self._redis_lock:
            if self._redis is not None:
                return self._redis
            timeout = self._settings.dependency_timeout_seconds
            try:
                self._redis = Redis.from_url(
                    raw_url,
                    socket_connect_timeout=timeout,
                    socket_timeout=timeout,
                    health_check_interval=0,
                )
            except Exception as exc:
                if log_failure:
                    logger.warning(
                        "redis_client_init_failed",
                        extra={"error_type": type(exc).__name__},
                    )
                return None
            return self._redis

    async def get_redis_client(self) -> Redis | None:
        """Return the shared Redis client (creating it lazily within bounded timeout)."""
        return await asyncio.wait_for(
            self._ensure_redis_client(),
            timeout=self._settings.dependency_timeout_seconds,
        )

    async def check_postgres(self) -> DependencyCheck:
        if not self._settings.has_postgres_config:
            return DependencyCheck(status="unhealthy", error="not_configured")

        timeout = self._settings.dependency_timeout_seconds
        started = time.perf_counter()
        try:
            pool = await asyncio.wait_for(self._ensure_pg_pool(), timeout=timeout)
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

    async def check_redis(self) -> DependencyCheck:
        if not self._settings.has_redis_config:
            return DependencyCheck(status="unhealthy", error="not_configured")

        timeout = self._settings.dependency_timeout_seconds
        started = time.perf_counter()
        try:
            client = await self._ensure_redis_client()
            if client is None:
                logger.warning(
                    "dependency_check_failed",
                    extra={"dependency": "redis", "error_type": "ClientUnavailable"},
                )
                return DependencyCheck(status="unhealthy", error="unavailable")

            pong = await asyncio.wait_for(client.ping(), timeout=timeout)
            if not pong:
                return DependencyCheck(status="unhealthy", error="unavailable")
            latency_ms = round((time.perf_counter() - started) * 1000.0, 2)
            return DependencyCheck(status="healthy", latency_ms=latency_ms)
        except TimeoutError:
            logger.warning(
                "dependency_check_timeout",
                extra={"dependency": "redis", "timeout_seconds": timeout},
            )
            return DependencyCheck(status="unhealthy", error="timeout")
        except Exception as exc:
            logger.warning(
                "dependency_check_failed",
                extra={"dependency": "redis", "error_type": type(exc).__name__},
            )
            return DependencyCheck(status="unhealthy", error="unavailable")

    async def check_all(self) -> DependenciesStatus:
        pg, rd = await asyncio.gather(
            self.check_postgres(),
            self.check_redis(),
        )
        return DependenciesStatus(postgres=pg, redis=rd)
