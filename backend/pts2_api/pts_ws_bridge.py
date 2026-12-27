"""Puente bidireccional WebSocket para enviar comandos jsonPTS sobre /ptsWebSocket.

Cuando el controlador físico PTS-2 abre la conexión persistente hacia
`/ptsWebSocket`, reutilizamos ese mismo socket para enviar comandos jsonPTS
(`PumpGetStatus`, `PumpAuthorize`, `PumpStop`, `PumpCloseTransaction`, precios,
etc.) remapeando temporalmente cada `Packet.Id` a un rango reservado
(`>= 100_000_000`) para evitar colisiones con los IDs que origina el PTS-2.

Si el WebSocket no está conectado, excede el timeout, o el firmware no responde
a comandos iniciados por el servidor (cooldown automático de 30 s tras 2
timeouts consecutivos), `HybridPTS2Transport` cae transparentemente al cliente
HTTP LAN existente sin interrumpir la operación.
"""

from __future__ import annotations

import asyncio
import itertools
import json
import logging
import threading
import time
from typing import Any

from fastapi import WebSocket

logger = logging.getLogger("pts2-ws-bridge")

_RESERVED_ID_START = 100_000_000
_RESERVED_ID_MAX = 2_000_000_000
_COOLDOWN_SECONDS = 30.0
_MAX_CONSECUTIVE_TIMEOUTS = 2

# Comandos que deben viajar por HTTP para no romper el propio socket que los transporta
_HTTP_ONLY_TYPES = frozenset({"SetRemoteServerConfiguration", "Restart"})


class PTS2WsUnavailable(RuntimeError):
    """El WebSocket bidireccional no está disponible o no respondió a tiempo."""


class PTS2WebSocketBridge:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._websocket: WebSocket | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._send_lock: asyncio.Lock | None = None
        self._pts_id: str | None = None
        self._firmware: str | None = None
        self._connected_at: float | None = None

        self._id_counter = itertools.count(_RESERVED_ID_START)
        self._pending: dict[int, tuple[asyncio.AbstractEventLoop, asyncio.Future[dict[str, Any]], int]] = {}

        self._consecutive_timeouts = 0
        self._cooldown_until: float = 0.0

        self._commands_sent = 0
        self._commands_ok = 0
        self._commands_fallback = 0
        self._last_rtt_ms: float | None = None
        self._last_error: str | None = None

    def _next_wire_id(self) -> int:
        val = next(self._id_counter)
        if val >= _RESERVED_ID_MAX:
            self._id_counter = itertools.count(_RESERVED_ID_START)
            val = next(self._id_counter)
        return val

    def register(
        self,
        websocket: WebSocket,
        loop: asyncio.AbstractEventLoop,
        *,
        pts_id: str | None = None,
        firmware: str | None = None,
    ) -> None:
        stale_futures: list[tuple[asyncio.AbstractEventLoop, asyncio.Future[dict[str, Any]]]] = []
        with self._lock:
            if self._websocket is not None and self._websocket is not websocket:
                stale_futures = [(fl, fut) for fl, fut, _ in self._pending.values()]
                self._pending.clear()
            self._websocket = websocket
            self._loop = loop
            self._send_lock = asyncio.Lock()
            self._pts_id = pts_id
            self._firmware = firmware
            self._connected_at = time.monotonic()
            self._consecutive_timeouts = 0
            self._cooldown_until = 0.0
            self._last_error = None
        self._fail_futures(stale_futures, PTS2WsUnavailable("PTS-2 reconnect"))
        logger.info("PTS-2 WS bridge registrado pts_id=%s firmware=%s", pts_id, firmware)

    def unregister(self, websocket: WebSocket) -> None:
        stale_futures: list[tuple[asyncio.AbstractEventLoop, asyncio.Future[dict[str, Any]]]] = []
        with self._lock:
            if self._websocket is not websocket:
                return
            self._websocket = None
            self._loop = None
            self._send_lock = None
            self._pts_id = None
            self._firmware = None
            self._connected_at = None
            stale_futures = [(fl, fut) for fl, fut, _ in self._pending.values()]
            self._pending.clear()
        self._fail_futures(stale_futures, PTS2WsUnavailable("PTS-2 WebSocket disconnected"))
        logger.warning("PTS-2 WS bridge desregistrado")

    @staticmethod
    def _fail_futures(
        items: list[tuple[asyncio.AbstractEventLoop, asyncio.Future[dict[str, Any]]]],
        exc: Exception,
    ) -> None:
        for loop, fut in items:
            def _set_exc(f: asyncio.Future[dict[str, Any]] = fut, e: Exception = exc) -> None:
                if not f.done():
                    f.set_exception(e)

            try:
                if loop.is_running():
                    loop.call_soon_threadsafe(_set_exc)
            except Exception:
                pass

    @property
    def is_connected(self) -> bool:
        with self._lock:
            return self._websocket is not None and self._loop is not None

    @property
    def can_send_commands(self) -> bool:
        with self._lock:
            if self._websocket is None or self._loop is None:
                return False
            return time.monotonic() >= self._cooldown_until

    def try_resolve_packet(self, packet: dict[str, Any]) -> bool:
        """Si el paquete responde a un comando enviado por el servidor, resuelve su Future."""
        if not isinstance(packet, dict):
            return False
        raw_id = packet.get("Id")
        if not isinstance(raw_id, int) or isinstance(raw_id, bool):
            return False
        with self._lock:
            entry = self._pending.pop(raw_id, None)
        if entry is None:
            return False
        loop, fut, orig_id = entry
        restored = dict(packet)
        restored["Id"] = orig_id

        def _set_result() -> None:
            if not fut.done():
                fut.set_result(restored)

        try:
            loop.call_soon_threadsafe(_set_result)
        except Exception:
            if not fut.done():
                fut.set_result(restored)
        return True

    def record_fallback(self, reason: str | None = None) -> None:
        with self._lock:
            self._commands_fallback += 1
            if reason:
                self._last_error = reason[:240]

    async def send_payload_async(
        self,
        payload: dict[str, Any],
        timeout: float = 2.5,
    ) -> dict[str, Any]:
        """Envía un payload jsonPTS por el WebSocket activo y espera sus respuestas."""
        with self._lock:
            ws = self._websocket
            loop = self._loop
            send_lock = self._send_lock
            if ws is None or loop is None or send_lock is None:
                raise PTS2WsUnavailable("PTS-2 WebSocket no conectado")
            if time.monotonic() < self._cooldown_until:
                raise PTS2WsUnavailable("PTS-2 WS bidireccional en cooldown")
            self._commands_sent += 1

        packets = payload.get("Packets") or []
        if not packets:
            return {"Protocol": "jsonPTS", "Packets": []}

        wire_packets: list[dict[str, Any]] = []
        wire_ids: list[int] = []
        futures: list[asyncio.Future[dict[str, Any]]] = []
        cur_loop = asyncio.get_running_loop()

        for pkt in packets:
            orig_id = pkt["Id"]
            wire_id = self._next_wire_id()
            wire_pkt = dict(pkt)
            wire_pkt["Id"] = wire_id
            fut: asyncio.Future[dict[str, Any]] = cur_loop.create_future()
            with self._lock:
                self._pending[wire_id] = (cur_loop, fut, orig_id)
            wire_packets.append(wire_pkt)
            wire_ids.append(wire_id)
            futures.append(fut)

        t0 = time.perf_counter()
        try:
            message = json.dumps({"Protocol": "jsonPTS", "Packets": wire_packets})
            async with send_lock:
                await ws.send_text(message)
            responses = await asyncio.wait_for(asyncio.gather(*futures), timeout=timeout)
        except asyncio.TimeoutError as exc:
            with self._lock:
                for wid in wire_ids:
                    self._pending.pop(wid, None)
                self._consecutive_timeouts += 1
                if self._consecutive_timeouts >= _MAX_CONSECUTIVE_TIMEOUTS:
                    self._cooldown_until = time.monotonic() + _COOLDOWN_SECONDS
                    logger.warning(
                        "PTS-2 WS no respondió %d comandos consecutivos; cooldown %.0fs hacia HTTP",
                        self._consecutive_timeouts,
                        _COOLDOWN_SECONDS,
                    )
                self._last_error = f"Timeout WS tras {timeout:.1f}s"
            raise PTS2WsUnavailable(f"Timeout WS tras {timeout:.1f}s") from exc
        except Exception as exc:
            with self._lock:
                for wid in wire_ids:
                    self._pending.pop(wid, None)
                self._last_error = str(exc)[:240]
            raise PTS2WsUnavailable(f"Error enviando por WS: {exc}") from exc

        rtt_ms = (time.perf_counter() - t0) * 1000.0
        with self._lock:
            self._consecutive_timeouts = 0
            self._cooldown_until = 0.0
            self._commands_ok += 1
            self._last_rtt_ms = round(rtt_ms, 2)
            self._last_error = None
        return {"Protocol": "jsonPTS", "Packets": list(responses)}

    def send_payload_sync(
        self,
        payload: dict[str, Any],
        timeout: float = 2.5,
    ) -> dict[str, Any]:
        """Wrapper síncrono seguro para llamar desde endpoints/threads de FastAPI."""
        with self._lock:
            loop = self._loop
            ws = self._websocket
            if ws is None or loop is None or not loop.is_running():
                raise PTS2WsUnavailable("PTS-2 WebSocket no conectado")
            if time.monotonic() < self._cooldown_until:
                raise PTS2WsUnavailable("PTS-2 WS bidireccional en cooldown")

        cf = asyncio.run_coroutine_threadsafe(
            self.send_payload_async(payload, timeout=timeout),
            loop,
        )
        try:
            return cf.result(timeout=timeout + 0.5)
        except PTS2WsUnavailable:
            raise
        except Exception as exc:
            cf.cancel()
            raise PTS2WsUnavailable(str(exc)) from exc

    def status(self) -> dict[str, Any]:
        with self._lock:
            now = time.monotonic()
            connected = self._websocket is not None and self._loop is not None
            in_cooldown = now < self._cooldown_until
            return {
                "connected": connected,
                "pts_id": self._pts_id,
                "firmware": self._firmware,
                "bidirectional_active": connected and not in_cooldown,
                "cooldown_remaining_s": round(max(0.0, self._cooldown_until - now), 1) if in_cooldown else 0.0,
                "commands_sent": self._commands_sent,
                "commands_ok": self._commands_ok,
                "commands_fallback": self._commands_fallback,
                "last_rtt_ms": self._last_rtt_ms,
                "last_error": self._last_error,
            }


class HybridPTS2Transport:
    """Transporte híbrido: prefiere WebSocket bidireccional con fallback inmediato a HTTP."""

    def __init__(self, http_transport: Any, bridge: PTS2WebSocketBridge, *, ws_timeout: float = 2.5) -> None:
        self._http = http_transport
        self._bridge = bridge
        self._ws_timeout = ws_timeout

    def post(self, payload: dict[str, Any]) -> dict[str, Any]:
        packets = payload.get("Packets") or []
        allow_ws = (
            bool(packets)
            and self._bridge.can_send_commands
            and all(str(p.get("Type") or "") not in _HTTP_ONLY_TYPES for p in packets)
        )
        if allow_ws:
            try:
                return self._bridge.send_payload_sync(payload, timeout=self._ws_timeout)
            except PTS2WsUnavailable as exc:
                self._bridge.record_fallback(str(exc))
                logger.debug("Fallback WS -> HTTP: %s", exc)
        return self._http.post(payload)

    def close(self) -> None:
        close = getattr(self._http, "close", None)
        if callable(close):
            close()

    def __getattr__(self, name: str) -> Any:
        return getattr(self._http, name)


pts_ws_bridge = PTS2WebSocketBridge()
