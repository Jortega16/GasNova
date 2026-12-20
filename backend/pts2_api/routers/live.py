"""Snapshot unificado del estado en vivo (bombas + tanques) para el dashboard.

Un solo endpoint que colapsa lo que hoy el frontend pide por separado
(`/pumps/status-all` y `/probes/measurements`) en una única llamada. Cuando el
PTS-2 está empujando eventos frescos por `/ptsWebSocket` o `/pts-push`, responde
directo desde la caché en memoria (`live_state`) sin golpear al equipo físico.
Si los datos no están frescos (o si se pasa `force=true`), consulta al PTS-2 y
actualiza la caché y el último snapshot de `live_broadcaster`.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from pts2_sdk import PTS2Client

from ..database import get_db
from ..dependencies import get_pts2_client
from ..ingestion import factor, unit_for
from ..live_broadcast import live_broadcaster
from ..live_state import live_state
from ..schemas import CommandResponse, PumpStatusItem
from .pumps import _DEFAULT_PUMP_COUNT, get_all_pumps_status
from .tanks import all_probe_measurements

router = APIRouter(prefix="/live", tags=["live"])


def build_cached_live_snapshot(
    db: Session,
    pump_count: int | None = None,
    max_pump_age: float = 15.0,
    max_tank_age: float = 60.0,
) -> dict[str, Any]:
    """Construye un snapshot serializado desde `live_state` con conversión de unidades."""
    cached_pumps = live_state.get_all_pumps(max_age_seconds=max_pump_age)
    cached_tanks = live_state.get_all_tanks(max_age_seconds=max_tank_age)

    if pump_count is not None:
        pump_ids = [pid for pid in range(1, pump_count + 1) if pid in cached_pumps]
    else:
        pump_ids = sorted(cached_pumps.keys())

    pumps_list: list[dict[str, Any]] = []
    for pump_id in pump_ids:
        snap = cached_pumps[pump_id]
        unit = unit_for(db, pump_id)
        conversion = factor(unit) if unit else None
        nozzle_prices = snap.get("nozzle_prices")
        active_price = snap.get("price")
        raw_vol = snap.get("volume")
        raw_last_vol = snap.get("last_volume")
        pumps_list.append(
            PumpStatusItem(
                native_unit=unit,
                pump=pump_id,
                status_type=snap.get("status_type") or "PumpOfflineStatus",
                nozzle=snap.get("nozzle"),
                fuel_grade_id=snap.get("fuel_grade_id"),
                fuel_grade_name=snap.get("fuel_grade_name"),
                volume=raw_vol * conversion if conversion and raw_vol is not None else None,
                amount=snap.get("amount"),
                price=active_price / conversion if conversion and active_price is not None else None,
                transaction=snap.get("transaction"),
                nozzle_prices=(
                    [v / conversion for v in nozzle_prices]
                    if conversion and nozzle_prices
                    else None
                ),
                last_volume=(
                    raw_last_vol * conversion if conversion and raw_last_vol is not None else None
                ),
                last_amount=snap.get("last_amount"),
                last_transaction=snap.get("last_transaction"),
            ).model_dump()
        )

    return {
        "pumps": pumps_list,
        "tanks": list(cached_tanks.values()),
    }


@router.get(
    "/state",
    response_model=CommandResponse,
    summary="Estado en vivo de bombas y tanques",
    description=(
        "Reúne en una sola llamada el estado de todas las bombas y las "
        "mediciones de tanques. Si el PTS-2 empuja actualizaciones frescas por "
        "WebSocket/HTTP push, sirve desde memoria sin repetir peticiones HTTP "
        "al controlador (salvo que se indique force=true)."
    ),
)
def live_state_snapshot(
    pump_count: int = _DEFAULT_PUMP_COUNT,
    force: bool = False,
    client: PTS2Client = Depends(get_pts2_client),
    db: Session = Depends(get_db),
) -> CommandResponse:
    """Devuelve bombas y tanques desde caché fresca o consultando al PTS-2."""
    pumps_data: list[dict[str, Any]] | None = None
    if not force and live_state.has_fresh_pump_push(max_age_seconds=5.0):
        cached = live_state.get_all_pumps(max_age_seconds=5.0)
        if all(pid in cached for pid in range(1, pump_count + 1)):
            pumps_data = build_cached_live_snapshot(
                db,
                pump_count=pump_count,
                max_pump_age=5.0,
            )["pumps"]

    if pumps_data is None:
        status = get_all_pumps_status(pump_count=pump_count, client=client, db=db)
        pumps_data = [p.model_dump() for p in status.pumps]

    if not force and live_state.has_fresh_tanks(max_age_seconds=15.0):
        tanks_data = list(live_state.get_all_tanks(max_age_seconds=60.0).values())
    else:
        try:
            tanks_response = all_probe_measurements(client=client)
            tanks_data = tanks_response.data
        except Exception:
            # Sin sondas configuradas o el PTS-2 no respondió a las sondas: no
            # debe tumbar el snapshot de bombas, que sí pudo haberse obtenido.
            tanks_data = []
        finally:
            live_state.mark_tanks_polled()

    snapshot = {
        "pumps": pumps_data,
        "tanks": tanks_data,
    }
    if pumps_data:
        live_broadcaster.set_latest_snapshot(snapshot)

    return CommandResponse(data=snapshot)
