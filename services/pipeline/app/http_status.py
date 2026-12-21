"""Minimal dependency-free internal HTTP server for health and JSON metrics."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from collections.abc import Awaitable, Callable

logger = logging.getLogger("causalchain.status")


class StatusServer:
    """Serves /health/live, /health/ready, and /metrics over HTTP/1.1."""

    def __init__(
        self,
        *,
        service_name: str,
        host: str,
        port: int,
        check_ready: Callable[[], Awaitable[tuple[bool, dict[str, object]]]],
        collect_metrics: Callable[[], Awaitable[dict[str, object]]],
    ) -> None:
        self._service_name = service_name
        self._host = host
        self._port = port
        self._check_ready = check_ready
        self._collect_metrics = collect_metrics
        self._server: asyncio.AbstractServer | None = None

    async def start(self) -> None:
        self._server = await asyncio.start_server(self._handle_client, self._host, self._port)

    async def close(self) -> None:
        if self._server is not None:
            self._server.close()
            await self._server.wait_closed()
            self._server = None

    async def _handle_client(
        self,
        reader: asyncio.StreamReader,
        writer: asyncio.StreamWriter,
    ) -> None:
        try:
            raw_line = await asyncio.wait_for(reader.readline(), timeout=3.0)
            if not raw_line:
                return
            parts = raw_line.decode("ascii", errors="ignore").strip().split()
            method = parts[0] if len(parts) >= 1 else ""
            path = parts[1].split("?", 1)[0] if len(parts) >= 2 else "/"

            # Drain remaining request headers within a bounded budget.
            while True:
                hdr = await asyncio.wait_for(reader.readline(), timeout=3.0)
                if not hdr or hdr in (b"\r\n", b"\n"):
                    break

            if method != "GET":
                await self._send_json(writer, 405, {"error": "method_not_allowed"})
            elif path == "/health/live":
                await self._send_json(
                    writer, 200, {"status": "alive", "service": self._service_name}
                )
            elif path == "/health/ready":
                ready, body = await self._check_ready()
                await self._send_json(writer, 200 if ready else 503, body)
            elif path == "/metrics":
                metrics = await self._collect_metrics()
                await self._send_json(writer, 200, metrics)
            else:
                await self._send_json(writer, 404, {"error": "not_found"})
        except Exception as exc:
            logger.debug("status_request_error", extra={"error_category": type(exc).__name__})
            try:
                await self._send_json(writer, 503, {"error": "status_unavailable"})
            except OSError:
                return
        finally:
            with contextlib.suppress(OSError):
                writer.close()
                await writer.wait_closed()

    @staticmethod
    async def _send_json(
        writer: asyncio.StreamWriter,
        status_code: int,
        payload: dict[str, object],
    ) -> None:
        reasons = {
            200: "OK",
            404: "Not Found",
            405: "Method Not Allowed",
            503: "Service Unavailable",
        }
        body = json.dumps(payload, default=str).encode("utf-8")
        headers = (
            f"HTTP/1.1 {status_code} {reasons.get(status_code, 'Error')}\r\n"
            "Content-Type: application/json\r\n"
            f"Content-Length: {len(body)}\r\n"
            "Connection: close\r\n"
            "\r\n"
        ).encode("ascii")
        writer.write(headers + body)
        await writer.drain()
