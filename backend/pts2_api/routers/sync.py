"""SD card transaction sync endpoints.

The PTS-2 stores ALL transactions locally on its SD card (PumpTrn.txt).
These endpoints detect gaps between what's on the SD and what's in the
local database, then pull the missing records via ReportGetPumpTransactions
(jsonPTS cmd #188).

Ventas hechas con el software cerrado se recuperan aquí:
- IsPaid=true  → pump_transactions (ya cobradas)
- IsPaid=false/null con volumen/monto > 0 → pending_transactions (para cobro en POS)
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session
from sqlalchemy import func

from ..database import get_db
from ..dependencies import get_pts2_client
from ..models import PumpTransaction
from ..schemas import CommandResponse
from ..transaction_store import upsert_pending_transaction

router = APIRouter(prefix="/sync", tags=["sync"])

FUEL_GRADES = ["Regular Unleaded", "Premium Unleaded", "Diesel", "Kerosene"]


def _parse_dt(dt_str: str | None) -> datetime | None:
    if not dt_str:
        return None
    try:
        return datetime.fromisoformat(dt_str.replace("Z", "+00:00"))
    except ValueError:
        return None


def _map_transaction(trx: dict[str, Any]) -> dict[str, Any]:
    """Map jsonPTS ReportGetPumpTransactions record fields to model kwargs."""
    return {
        "pump_id": trx.get("Pump", 0),
        "transaction_id": trx.get("Transaction") or trx.get("Id") or 0,
        "nozzle": trx.get("Nozzle"),
        "fuel_type": trx.get("FuelGradeName") or trx.get("Product"),
        "volume": trx.get("Volume"),
        "tc_volume": trx.get("TCVolume"),
        "amount": trx.get("Amount"),
        "unit_price": trx.get("Price"),
        "total_volume": trx.get("TotalVolume"),
        "total_amount": trx.get("TotalAmount"),
        "flow_rate": trx.get("FlowRate"),
        "start_time": _parse_dt(trx.get("DateTimeStart") or trx.get("DateTime")),
        "end_time": _parse_dt(trx.get("DateTimeEnd")),
        "status": "completed",
        "is_paid": trx.get("IsPaid"),
        "is_offline": trx.get("IsOffline"),
        "shift_number": trx.get("ShiftNumber"),
        "rfid_tag": trx.get("Tag"),
        "pts_user_id": trx.get("UserId"),
        "sync_source": "sd_recovery",
        "raw_payload": trx,
    }


def _resolve_fuel_type(trx: dict[str, Any]) -> str:
    fuel = trx.get("FuelGradeName") or trx.get("Product") or trx.get("ProductName")
    if fuel:
        return str(fuel)
    nozzle = trx.get("Nozzle") or 1
    try:
        idx = int(nozzle) - 1
        if 0 <= idx < len(FUEL_GRADES):
            return FUEL_GRADES[idx]
    except (TypeError, ValueError):
        pass
    return "Regular Unleaded"


_PTS_DT_FMT = "%Y-%m-%dT%H:%M:%S"


def _fmt_pts_datetime(value: datetime) -> str:
    """Formatea exactamente como pide jsonPTS §188: 'YYYY-MM-DDThh:mm:ss', 19
    caracteres, sin sufijo de zona horaria. `datetime.isoformat()` sobre un
    datetime con tzinfo (p.ej. UTC) agrega '+00:00', que el PTS-2 no espera —
    eso rompe el parseo del rango en el controlador (JSONPTS_ERROR_TIME_OUT_OF_RANGE,
    código 48)."""
    return value.strftime(_PTS_DT_FMT)


def _controller_now(client) -> datetime | None:
    """Hora local vigente en el propio PTS-2 (GetDateTime), no la del backend.

    El controlador reporta su hora en su propia zona local (ver 'UTCOffset' en
    /health) — puede diferir varias horas de la UTC del servidor. Si se manda
    un rango calculado en UTC del backend, "ahora" puede quedar en el futuro
    respecto al reloj del controlador y disparar el mismo error de rango.
    Devuelve None si no se pudo consultar (se usa un fallback en ese caso).
    """
    try:
        data = client.get_datetime()
        raw = data.get("DateTime") if isinstance(data, dict) else None
        if not raw:
            return None
        return datetime.strptime(str(raw)[:19], _PTS_DT_FMT)
    except Exception:
        return None


def _default_date_range(client=None) -> tuple[str, str]:
    """Últimas 48 h, en la hora del propio PTS-2 si se puede consultar
    (evita desalineación de zona horaria), o UTC del backend como respaldo."""
    end = (client and _controller_now(client)) or datetime.now(timezone.utc).replace(microsecond=0, tzinfo=None)
    start = end - timedelta(hours=48)
    return _fmt_pts_datetime(start), _fmt_pts_datetime(end)


# ─── GET /sync/status ────────────────────────────────────────────────────────

@router.get(
    "/status",
    response_model=CommandResponse,
    summary="Estado de sincronización SD ↔ BD (GetUploadedRecordsInformation)",
    description=(
        "Llama al comando **GetUploadedRecordsInformation** del PTS-2 (cmd #102) para obtener "
        "el total de registros almacenados en la SD y los ya enviados al servidor. "
        "Compara con el COUNT de la BD local y calcula la brecha de transacciones faltantes."
    ),
)
def sync_status(
    db: Session = Depends(get_db),
    client=Depends(get_pts2_client),
) -> CommandResponse:
    try:
        pts_info = client.request_data("GetUploadedRecordsInformation", None)
    except Exception as exc:
        return CommandResponse(data={"error": str(exc), "pts_available": False})

    sd_total = pts_info.get("PumpTransactionsTotal", 0)
    sd_uploaded = pts_info.get("PumpTransactionsUploaded", 0)
    sd_gap = max(0, sd_total - sd_uploaded)

    local_count = db.query(func.count(PumpTransaction.id)).scalar() or 0

    return CommandResponse(data={
        "pts_info": pts_info,
        "sd_total": sd_total,
        "sd_uploaded": sd_uploaded,
        "sd_gap": sd_gap,
        "local_db_count": local_count,
        "sync_needed": sd_gap > 0,
    })


# ─── POST /sync/pump-transactions ───────────────────────────────────────────

@router.post(
    "/pump-transactions",
    response_model=CommandResponse,
    summary="Recuperar transacciones faltantes desde la SD del PTS-2",
    description=(
        "Llama a **ReportGetPumpTransactions** (jsonPTS cmd #188) con el rango de fechas "
        "indicado (por defecto últimas 48 h), deduplica contra la BD local por "
        "`(pump_id, transaction_id)` e inserta:\n"
        "- ventas ya cobradas (`IsPaid=true`) en `pump_transactions`\n"
        "- ventas sin cobro en `pending_transactions` para que el POS las cobre"
    ),
)
def sync_pump_transactions(
    date_time_start: str | None = Query(
        default=None,
        description="Inicio del rango (ISO 8601). Por defecto: ahora − 48 h.",
    ),
    date_time_end: str | None = Query(
        default=None,
        description="Fin del rango (ISO 8601). Por defecto: ahora (UTC).",
    ),
    pump_id: int | None = Query(default=None, ge=1, description="Filtrar por cara específica (opcional)."),
    db: Session = Depends(get_db),
    client=Depends(get_pts2_client),
) -> CommandResponse:
    from fastapi import HTTPException
    from .reconciliation import get_reconciliation_config, run_automatic_reconciliation_cycle

    cfg = get_reconciliation_config(db)
    if cfg["mode"] == "manual":
        raise HTTPException(
            409,
            "La conciliación está en modo manual. Use /sync/reconciliation/preview o cambie el modo en Ajustes → Datos.",
        )

    summary = run_automatic_reconciliation_cycle(db, client, force=True, actor_name="auto-sync")
    return CommandResponse(
        data={
            "retrieved_from_pts": summary.get("total_proposals", 0),
            "inserted": 0,
            "pending_inserted": summary.get("applied", 0),
            "sync_source": "auto_reconciliation",
            "reconciliation_summary": summary,
            "error": summary.get("error"),
        }
    )
