"""Difusión del estado en vivo a los clientes del dashboard conectados por WebSocket.

Cuando el PTS-2 físico empuja un paquete real por /ptsWebSocket (o HTTP push),
avisamos a los navegadores conectados a /ws/live-state incluyendo el snapshot
actual en RAM (cuando existe) para evitar que cada cliente dispare un
GET /live/state redundante contra el controlador. Si no hay snapshot cacheado
(p. ej. en frío o en tests aislados), el mensaje conserva el formato clásico
`{"type": "live_state_changed", "reason": ..., "pump": ...}` y el cliente hace
fallback a GET /live/state.

Todo corre en el mismo event loop de asyncio (un solo worker de uvicorn),
así que no hace falta ningún lock: FastAPI/Starlette no cede el control
entre los `await` que tocan `self._connections`.
"""

from __future__ import annotations

import asyncio
import copy
import time
from typing import Any

from fastapi import WebSocket


class LiveBroadcaster:
    def __init__(self, min_status_interval_s: float = 0.08) -> None:
        self._connections: set[WebSocket] = set()
        self._latest_snapshot: dict[str, Any] | None = None
        self._min_status_interval_s = min_status_interval_s
        self._last_status_sent_at: float = 0.0
        self._pending_status_task: asyncio.Task[None] | None = None
        self._pending_status_pump: int | None = None

    @property
    def has_clients(self) -> bool:
        return bool(self._connections)

    def set_latest_snapshot(self, snapshot: dict[str, Any] | None) -> None:
        """Guarda una copia del último snapshot listo para empujar por WS."""
        self._latest_snapshot = copy.deepcopy(snapshot) if snapshot is not None else None

    async def connect(self, websocket: WebSocket) -> None:
        await websocket.accept()
        self._connections.add(websocket)
        if self._latest_snapshot is not None:
            try:
                await websocket.send_json({
                    "type": "live_state_snapshot",
                    "data": self._latest_snapshot,
                })
            except Exception:
                self._connections.discard(websocket)

    def disconnect(self, websocket: WebSocket) -> None:
        self._connections.discard(websocket)

    def _build_payload(self, reason: str, pump_id: int | None = None) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "type": "live_state_changed",
            "reason": reason,
            "pump": pump_id,
        }
        if self._latest_snapshot is not None:
            payload["data"] = self._latest_snapshot
        return payload

    async def _broadcast(self, payload: dict[str, Any]) -> None:
        if not self._connections:
            return
        dead: list[WebSocket] = []
        for ws in list(self._connections):
            try:
                await ws.send_json(payload)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self._connections.discard(ws)

    def _cancel_pending_status(self) -> None:
        task = self._pending_status_task
        if task is not None and not task.done():
            task.cancel()
        self._pending_status_task = None
        self._pending_status_pump = None

    async def _flush_status_after(self, delay: float) -> None:
        try:
            await asyncio.sleep(delay)
            pump_id = self._pending_status_pump
            self._pending_status_task = None
            self._pending_status_pump = None
            self._last_status_sent_at = time.monotonic()
            await self._broadcast(self._build_payload("UploadStatus", pump_id))
        except asyncio.CancelledError:
            pass

    async def notify_changed(self, reason: str, pump_id: int | None = None) -> None:
        """Avisa a todos los clientes conectados que el estado en vivo cambió."""
        if not self._connections:
            return

        if reason != "UploadStatus":
            self._cancel_pending_status()
            await self._broadcast(self._build_payload(reason, pump_id))
            return

        now = time.monotonic()
        elapsed = now - self._last_status_sent_at
        if self._last_status_sent_at == 0.0 or elapsed >= self._min_status_interval_s:
            self._cancel_pending_status()
            self._last_status_sent_at = now
            await self._broadcast(self._build_payload(reason, pump_id))
            return

        self._pending_status_pump = pump_id
        if self._pending_status_task is None or self._pending_status_task.done():
            remaining = max(0.0, self._min_status_interval_s - elapsed)
            self._pending_status_task = asyncio.create_task(self._flush_status_after(remaining))


live_broadcaster = LiveBroadcaster()
