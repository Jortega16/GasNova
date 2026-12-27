"""Caché en memoria del último estado conocido de bombas y tanques.

El dashboard sondea PumpGetStatus para todas las bombas y las mediciones de
sondas cada pocos segundos, y esas respuestas ya traen todo lo necesario
para pintar la pantalla (precios por boquilla, volumen/monto en curso,
nivel de tanque, alarmas). En vez de que cada endpoint puntual (por ejemplo
`/pumps/{id}/prices`) vuelva a golpear al controlador físico con su propio
round-trip bloqueante, guardamos aquí el último valor visto y lo servimos
de inmediato mientras siga "fresco".

Este módulo es intencionalmente minimalista: dos diccionarios protegidos
por un lock, sin persistencia. Se reinicia con cada arranque del proceso,
lo cual es aceptable porque los datos vuelven a llegar en el siguiente
ciclo de sondeo.
"""

from __future__ import annotations

import threading
import time
from dataclasses import dataclass
from typing import Any

from .volume_utils import coerce_float, derive_volume


@dataclass
class _PumpSnapshot:
    status_type: str | None
    nozzle: int | None
    nozzle_prices: list[float] | None
    volume: float | None
    amount: float | None
    transaction: Any | None
    updated_at: float
    fuel_grade_id: int | None = None
    fuel_grade_name: str | None = None
    price: float | None = None
    last_volume: float | None = None
    last_amount: float | None = None
    last_transaction: Any | None = None
    # Pico de despacho desde la última autorización (detecta lift/hang sin surtir)
    fill_peak_volume: float = 0.0
    fill_peak_amount: float = 0.0
    fill_seen: bool = False


@dataclass
class _TankSnapshot:
    data: dict[str, Any]
    updated_at: float


class LiveStateStore:
    """Caché thread-safe del último estado reportado por bombas y tanques."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._pumps: dict[int, _PumpSnapshot] = {}
        self._tanks: dict[int, _TankSnapshot] = {}
        self._last_pump_push_at: float | None = None
        self._last_tank_push_at: float | None = None
        self._last_tank_poll_at: float | None = None

    def reset_fill_cycle(self, pump_id: int) -> None:
        """Reinicia el pico de despacho (llamar al autorizar / cerrar trx)."""
        with self._lock:
            existing = self._pumps.get(pump_id)
            if existing is None:
                self._pumps[pump_id] = _PumpSnapshot(
                    status_type=None,
                    nozzle=None,
                    nozzle_prices=None,
                    volume=None,
                    amount=None,
                    transaction=None,
                    updated_at=time.monotonic(),
                    fill_peak_volume=0.0,
                    fill_peak_amount=0.0,
                    fill_seen=False,
                )
                return
            existing.fill_peak_volume = 0.0
            existing.fill_peak_amount = 0.0
            existing.fill_seen = False

    def get_fill_cycle(self, pump_id: int) -> dict[str, Any]:
        """Estado de despacho real desde la última autorización."""
        with self._lock:
            snap = self._pumps.get(pump_id)
            if snap is None:
                return {"fill_seen": False, "peak_volume": 0.0, "peak_amount": 0.0}
            return {
                "fill_seen": bool(snap.fill_seen),
                "peak_volume": float(snap.fill_peak_volume or 0),
                "peak_amount": float(snap.fill_peak_amount or 0),
            }

    def update_pump(
        self,
        pump_id: int,
        *,
        status_type: str | None = None,
        nozzle: int | None = None,
        nozzle_prices: list[float] | None = None,
        volume: float | None = None,
        amount: float | None = None,
        transaction: Any | None = None,
        fuel_grade_id: int | None = None,
        fuel_grade_name: str | None = None,
        price: float | None = None,
        last_volume: float | None = None,
        last_amount: float | None = None,
        last_transaction: Any | None = None,
        from_push: bool = False,
    ) -> None:
        """Registra el último estado visto para una bomba en un sondeo reciente.

        Si este sondeo no trajo "NozzlePrices" (el PTS-2 solo lo incluye
        cuando las boquillas están vinculadas a un tipo de combustible),
        se conserva el último precio conocido en vez de borrarlo — la
        ausencia en un paquete puntual no es señal de "ya no hay precio".
        """
        now = time.monotonic()
        with self._lock:
            existing = self._pumps.get(pump_id)
            prices = nozzle_prices if nozzle_prices else (existing.nozzle_prices if existing else None)
            same_nozzle = existing is not None and existing.nozzle == nozzle
            resolved_grade_id = (
                fuel_grade_id
                if fuel_grade_id is not None
                else (existing.fuel_grade_id if same_nozzle else None)
            )
            resolved_grade_name = (
                fuel_grade_name
                if fuel_grade_name is not None
                else (existing.fuel_grade_name if same_nozzle else None)
            )
            resolved_price = price
            if resolved_price is None and prices and nozzle and isinstance(nozzle, int) and 1 <= nozzle <= len(prices):
                resolved_price = prices[nozzle - 1]
            if resolved_price is None and same_nozzle:
                resolved_price = existing.price
            resolved_last_volume = (
                last_volume if last_volume is not None else (existing.last_volume if existing else None)
            )
            resolved_last_amount = (
                last_amount if last_amount is not None else (existing.last_amount if existing else None)
            )
            resolved_last_transaction = (
                last_transaction
                if last_transaction is not None
                else (existing.last_transaction if existing else None)
            )
            peak_vol = existing.fill_peak_volume if existing else 0.0
            peak_amt = existing.fill_peak_amount if existing else 0.0
            fill_seen = existing.fill_seen if existing else False

            # Acumula pico solo durante Filling (despacho real).
            # Algunos firmware solo actualizan Amount en vivo; Volume queda en 0
            # → derivar litraje con precio de la manguera activa.
            st = (status_type or "").lower()
            is_filling = (
                status_type == "PumpFillingStatus"
                or "filling" in st
                or "fueling" in st
            )
            if is_filling:
                unit_price = None
                if prices and nozzle and isinstance(nozzle, int) and nozzle > 0:
                    idx = nozzle - 1
                    if 0 <= idx < len(prices):
                        unit_price = prices[idx]
                v = derive_volume(volume, amount, unit_price)
                a = coerce_float(amount)
                if v > 0 or a > 0:
                    fill_seen = True
                    peak_vol = max(peak_vol, v)
                    peak_amt = max(peak_amt, a)

            self._pumps[pump_id] = _PumpSnapshot(
                status_type=status_type,
                nozzle=nozzle,
                nozzle_prices=list(prices) if prices else None,
                volume=volume,
                amount=amount,
                transaction=transaction,
                updated_at=now,
                fuel_grade_id=resolved_grade_id,
                fuel_grade_name=resolved_grade_name,
                price=resolved_price,
                last_volume=resolved_last_volume,
                last_amount=resolved_last_amount,
                last_transaction=resolved_last_transaction,
                fill_peak_volume=peak_vol,
                fill_peak_amount=peak_amt,
                fill_seen=fill_seen,
            )
            if from_push:
                self._last_pump_push_at = now

    def update_tank(
        self,
        tank_id: int,
        data: dict[str, Any],
        *,
        from_push: bool = False,
        merge: bool = False,
    ) -> None:
        """Registra la última medición vista para un tanque/sonda."""
        now = time.monotonic()
        with self._lock:
            existing = self._tanks.get(tank_id)
            if merge and existing is not None:
                merged = dict(existing.data)
                merged.update(data)
                payload = merged
            else:
                payload = dict(data)
            self._tanks[tank_id] = _TankSnapshot(data=payload, updated_at=now)
            if from_push:
                self._last_tank_push_at = now
            else:
                self._last_tank_poll_at = now

    def mark_tanks_polled(self) -> None:
        """Registra que ya se intentó consultar sondas recientemente."""
        with self._lock:
            self._last_tank_poll_at = time.monotonic()

    def has_fresh_pump_push(self, max_age_seconds: float = 5.0) -> bool:
        """True si el PTS-2 empujó estado de bombas dentro de `max_age_seconds`."""
        with self._lock:
            last = self._last_pump_push_at
        return last is not None and (time.monotonic() - last) <= max_age_seconds

    def has_fresh_tanks(self, max_age_seconds: float = 15.0) -> bool:
        """True si hay datos (o sondeo reciente) de tanques dentro de `max_age_seconds`."""
        now = time.monotonic()
        with self._lock:
            last_push = self._last_tank_push_at
            last_poll = self._last_tank_poll_at
        if last_push is not None and (now - last_push) <= max_age_seconds:
            return True
        if last_poll is not None and (now - last_poll) <= max_age_seconds:
            return True
        return False

    def clear(self) -> None:
        """Vacía la caché. Pensado para aislar pruebas entre sí."""
        with self._lock:
            self._pumps.clear()
            self._tanks.clear()
            self._last_pump_push_at = None
            self._last_tank_push_at = None
            self._last_tank_poll_at = None

    def get_nozzle_prices(self, pump_id: int, max_age_seconds: float = 10.0) -> list[float] | None:
        """Devuelve los precios cacheados de una bomba si no superan `max_age_seconds`."""
        with self._lock:
            snapshot = self._pumps.get(pump_id)
        if snapshot is None or snapshot.nozzle_prices is None:
            return None
        if time.monotonic() - snapshot.updated_at > max_age_seconds:
            return None
        return list(snapshot.nozzle_prices)

    def get_all_pumps(self, max_age_seconds: float = 10.0) -> dict[int, dict[str, Any]]:
        """Devuelve el snapshot completo de bombas vigentes (no vencidas)."""
        now = time.monotonic()
        with self._lock:
            items = list(self._pumps.items())
        result: dict[int, dict[str, Any]] = {}
        for pump_id, snap in items:
            if now - snap.updated_at > max_age_seconds:
                continue
            result[pump_id] = {
                "status_type": snap.status_type,
                "nozzle": snap.nozzle,
                "nozzle_prices": snap.nozzle_prices,
                "volume": snap.volume,
                "amount": snap.amount,
                "transaction": snap.transaction,
                "fuel_grade_id": snap.fuel_grade_id,
                "fuel_grade_name": snap.fuel_grade_name,
                "price": snap.price,
                "last_volume": snap.last_volume,
                "last_amount": snap.last_amount,
                "last_transaction": snap.last_transaction,
            }
        return result

    def get_all_tanks(self, max_age_seconds: float = 10.0) -> dict[int, dict[str, Any]]:
        """Devuelve el snapshot completo de tanques vigentes (no vencidos)."""
        now = time.monotonic()
        with self._lock:
            items = list(self._tanks.items())
        return {
            tank_id: snap.data
            for tank_id, snap in items
            if now - snap.updated_at <= max_age_seconds
        }


live_state = LiveStateStore()
