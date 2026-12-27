"""Poller de alta frecuencia para bombas activas (despacho fluido en tiempo real).

Cuando hay clientes conectados a `/ws/live-state`:
- Si alguna bomba está despachando, autorizada, en fin de transacción o con
  manguera levantada, consulta `PumpGetStatus` para las bombas activas cada
  `0.25 s` (~4 FPS) vía `app.state.pts2_client` (que usa WebSocket bidireccional
  si el firmware lo soporta, o HTTP LAN de respaldo) y difunde inmediatamente.
- Si todas las bombas están en reposo y el PTS-2 empuja eventos frescos por
  WebSocket, evita sondear y espera a que el push despierte el ciclo.
- Si no hay push reciente del PTS-2, verifica en reposo cada `1.0 s` para
  detectar levantada de manguera en ≤ 1 s.
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from .database import SessionLocal
from .live_broadcast import live_broadcaster
from .live_state import live_state
from .pts_ws_bridge import pts_ws_bridge
from .routers.live import build_cached_live_snapshot
from .worker import get_pump_count

logger = logging.getLogger("pts2-live-poller")

_ACTIVE_STATUSES = frozenset({
    "PumpFillingStatus",
    "PumpAuthorizedStatus",
    "PumpEndOfTransactionStatus",
})


def _find_active_pump_ids(max_age: float = 30.0) -> list[int]:
    cached = live_state.get_all_pumps(max_age_seconds=max_age)
    active: list[int] = []
    for pid, snap in cached.items():
        st = snap.get("status_type") or ""
        nozzle = int(snap.get("nozzle") or 0)
        if st in _ACTIVE_STATUSES or (st == "PumpIdleStatus" and nozzle > 0):
            active.append(pid)
    return sorted(active)


def _poll_pumps_sync(app: Any, pump_ids: list[int]) -> int | None:
    """Consulta un lote multi-paquete PumpGetStatus y actualiza live_state."""
    from pts2_sdk.models.packets import Packet

    client = getattr(app.state, "pts2_client", None)
    if client is None or not pump_ids:
        return None

    packets = [
        Packet.command("PumpGetStatus", data={"Pump": pid}, packet_id=pid)
        for pid in pump_ids
    ]
    response = client.send(packets)
    packet_map = {p.id: p for p in response.packets}
    last_pid: int | None = None

    for pid in pump_ids:
        pkt = packet_map.get(pid)
        if pkt is None:
            continue
        data = pkt.data or {}
        raw_nozzle = data.get("Nozzle")
        if raw_nozzle is None:
            raw_nozzle = data.get("NozzleUp")
        try:
            active_nozzle = int(raw_nozzle) if raw_nozzle is not None else None
        except (TypeError, ValueError):
            active_nozzle = None
        nozzle_prices = data.get("NozzlePrices")
        if not isinstance(nozzle_prices, list):
            nozzle_prices = None
        live_state.update_pump(
            pid,
            status_type=pkt.type or "PumpOfflineStatus",
            nozzle=active_nozzle,
            nozzle_prices=nozzle_prices,
            volume=data.get("Volume"),
            amount=data.get("Amount"),
            transaction=data.get("Transaction"),
            fuel_grade_id=data.get("FuelGradeId"),
            fuel_grade_name=data.get("FuelGradeName"),
            price=data.get("Price"),
            last_volume=data.get("LastVolume"),
            last_amount=data.get("LastAmount"),
            last_transaction=data.get("LastTransaction"),
            from_push=False,
        )
        last_pid = pid

    if last_pid is not None:
        with SessionLocal() as db:
            snapshot = build_cached_live_snapshot(db, max_pump_age=30.0)
            if snapshot["pumps"] or snapshot["tanks"]:
                live_broadcaster.set_latest_snapshot(snapshot)
    return last_pid


async def active_pump_live_poller(app: Any) -> None:
    """Bucle en segundo plano para streaming fluido durante despachos."""
    while True:
        try:
            if not live_broadcaster.has_clients:
                await asyncio.sleep(0.5)
                continue

            active_ids = _find_active_pump_ids()
            if active_ids:
                last_pid = await asyncio.to_thread(_poll_pumps_sync, app, active_ids)
                if last_pid is not None:
                    await live_broadcaster.notify_changed("UploadStatus", last_pid)
                await asyncio.sleep(0.25)
                continue

            # Todas las bombas conocidas están en reposo
            if pts_ws_bridge.is_connected and live_state.has_fresh_pump_push(max_age_seconds=4.0):
                await asyncio.sleep(0.35)
                continue

            # Sin push reciente: sondeo ligero cada 1s para detectar levantada de manguera rápido
            with SessionLocal() as db:
                pump_count = get_pump_count(db)
            all_ids = list(range(1, max(1, pump_count) + 1))
            last_pid = await asyncio.to_thread(_poll_pumps_sync, app, all_ids)
            if last_pid is not None:
                await live_broadcaster.notify_changed("UploadStatus", last_pid)
            await asyncio.sleep(1.0)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.debug("active_pump_live_poller tick error: %s", exc)
            await asyncio.sleep(1.0)
