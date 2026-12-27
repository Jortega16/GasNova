"""Report endpoints."""

from __future__ import annotations

import calendar
from collections import defaultdict
from datetime import datetime
from typing import Any, Optional

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from pts2_sdk import PTS2Client

from ..database import get_db
from ..dependencies import get_pts2_client
from ..models import (
    FiscalDocument,
    InTankDelivery,
    PendingTransaction,
    PumpConfiguration,
    PumpTransaction,
    Shift,
    ShiftClosure,
)
from ..schemas import CommandResponse

router = APIRouter(prefix="/reports", tags=["reports"])

DATE_TIME_DESCRIPTION = (
    "Fecha y hora en formato ISO 8601 completo: YYYY-MM-DDTHH:MM:SS. "
    "Ejemplo: 2026-05-05T00:00:00"
)
DATE_TIME_EXAMPLES = {
    "format": {
        "value": "2026-05-05T00:00:00",
        "summary": "Ejemplo de formato de fecha y hora",
    }
}


@router.get(
    "/pump-transactions",
    response_model=CommandResponse,
    summary="Transacciones de bomba",
)
def pump_transactions(
    pump_id: int | None = Query(
        default=None,
        ge=1,
        description="ID del surtidor para filtrar las transacciones.",
    ),
    date_time_start: datetime | None = Query(
        default=None,
        description=DATE_TIME_DESCRIPTION,
        examples=DATE_TIME_EXAMPLES,
    ),
    date_time_end: datetime | None = Query(
        default=None,
        description=DATE_TIME_DESCRIPTION,
        examples=DATE_TIME_EXAMPLES,
    ),
    client: PTS2Client = Depends(get_pts2_client),
) -> CommandResponse:
    """Obtiene transacciones del surtidor dentro del intervalo de fechas indicado."""
    records = client.reports.get_pump_transactions(
        pump_id=pump_id,
        date_time_start=date_time_start,
        date_time_end=date_time_end,
    )
    return CommandResponse(data=[record.model_dump(by_alias=True, exclude_none=True) for record in records])




@router.get(
    "/tank-measurements",
    response_model=CommandResponse,
    summary="Mediciones de tanque",
)
def tank_measurements(
    tank_id: int | None = Query(
        default=None,
        ge=1,
        description="ID del tanque para filtrar las mediciones.",
    ),
    date_time_start: datetime | None = Query(
        default=None,
        description=DATE_TIME_DESCRIPTION,
        examples=DATE_TIME_EXAMPLES,
    ),
    date_time_end: datetime | None = Query(
        default=None,
        description=DATE_TIME_DESCRIPTION,
        examples=DATE_TIME_EXAMPLES,
    ),
    client: PTS2Client = Depends(get_pts2_client),
) -> CommandResponse:
    """Recupera mediciones del tanque filtradas por tanque y rango de fechas."""
    records = client.reports.get_tank_measurements(
        tank_id=tank_id,
        date_time_start=date_time_start,
        date_time_end=date_time_end,
    )
    return CommandResponse(data=[record.model_dump(by_alias=True, exclude_none=True) for record in records])




@router.get(
    "/in-tank-deliveries",
    response_model=CommandResponse,
    summary="Entregas internas",
)
def in_tank_deliveries(
    tank_id: int | None = Query(
        default=None,
        ge=1,
        description="ID del tanque para filtrar las entregas internas.",
    ),
    date_time_start: datetime | None = Query(
        default=None,
        description=DATE_TIME_DESCRIPTION,
        examples=DATE_TIME_EXAMPLES,
    ),
    date_time_end: datetime | None = Query(
        default=None,
        description=DATE_TIME_DESCRIPTION,
        examples=DATE_TIME_EXAMPLES,
    ),
    client: PTS2Client = Depends(get_pts2_client),
) -> CommandResponse:
    """Devuelve entregas internas en tanque dentro de un rango de fechas."""
    return CommandResponse(
        data=client.reports.get_in_tank_deliveries(
            tank_id=tank_id,
            date_time_start=date_time_start,
            date_time_end=date_time_end,
        )
    )


@router.get(
    "/alerts",
    response_model=CommandResponse,
    summary="Registros de alertas",
)
def alerts(
    date_time_start: datetime | None = Query(
        default=None,
        description=DATE_TIME_DESCRIPTION,
        examples=DATE_TIME_EXAMPLES,
    ),
    date_time_end: datetime | None = Query(
        default=None,
        description=DATE_TIME_DESCRIPTION,
        examples=DATE_TIME_EXAMPLES,
    ),
    client: PTS2Client = Depends(get_pts2_client),
) -> CommandResponse:
    """Obtiene registros de alertas del controlador en el rango de fechas dado."""
    records = client.reports.get_alert_records(
        date_time_start=date_time_start,
        date_time_end=date_time_end,
    )
    return CommandResponse(data=[record.model_dump(by_alias=True, exclude_none=True) for record in records])




@router.get(
    "/gps",
    response_model=CommandResponse,
    summary="Registros GPS",
)
def gps(
    date_time_start: datetime | None = Query(
        default=None,
        description=DATE_TIME_DESCRIPTION,
        examples=DATE_TIME_EXAMPLES,
    ),
    date_time_end: datetime | None = Query(
        default=None,
        description=DATE_TIME_DESCRIPTION,
        examples=DATE_TIME_EXAMPLES,
    ),
    client: PTS2Client = Depends(get_pts2_client),
) -> CommandResponse:
    """Recupera registros GPS del PTS-2 en el intervalo especificado."""
    records = client.reports.get_gps_records(
        date_time_start=date_time_start,
        date_time_end=date_time_end,
    )
    return CommandResponse(data=[record.model_dump(by_alias=True, exclude_none=True) for record in records])


_MONTH_NAMES_ES = {
    1: "Enero",
    2: "Febrero",
    3: "Marzo",
    4: "Abril",
    5: "Mayo",
    6: "Junio",
    7: "Julio",
    8: "Agosto",
    9: "Septiembre",
    10: "Octubre",
    11: "Noviembre",
    12: "Diciembre",
}

_WEEKDAY_NAMES_ES = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"]
_FUEL_GRADES_BY_NOZZLE = ["Regular Unleaded", "Premium Unleaded", "Diesel", "Kerosene"]


def _month_label_es(ym: str) -> str:
    if ym == "all":
        return "Histórico completo"
    try:
        y_s, m_s = ym.split("-", 1)
        y, m = int(y_s), int(m_s)
        return f"{_MONTH_NAMES_ES.get(m, m_s)} {y}"
    except Exception:
        return ym


def _prev_month_key(ym: str) -> Optional[str]:
    if not ym or ym == "all":
        return None
    try:
        y_s, m_s = ym.split("-", 1)
        y, m = int(y_s), int(m_s)
        if m == 1:
            return f"{y - 1:04d}-12"
        return f"{y:04d}-{m - 1:02d}"
    except Exception:
        return None


def _delta_pct(current: float, previous: float) -> Optional[float]:
    if previous <= 0:
        return None
    return round(((current - previous) / previous) * 100.0, 1)


def _normalize_payment_label(raw: Optional[str]) -> str:
    clean = str(raw or "").strip()
    if not clean:
        return "Sin especificar"
    low = clean.lower()
    if "sinpe" in low:
        return "SINPE Móvil"
    if "cash" in low or "efectivo" in low:
        return "Efectivo"
    if "fleet" in low or "flot" in low:
        return "Tarjeta / Vale Flota"
    if "credit" in low or "crédit" in low:
        return "Tarjeta de Crédito"
    if "debit" in low or "débit" in low:
        return "Tarjeta de Débito"
    if "card" in low or "tarjet" in low:
        return "Tarjeta"
    if "transfer" in low or "depósito" in low or "deposito" in low:
        return "Transferencia"
    return clean


def _parse_any_datetime(value: Any) -> Optional[datetime]:
    if isinstance(value, datetime):
        return value
    raw = str(value or "").strip()
    if not raw:
        return None
    for fmt in (
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%d %H:%M",
        "%Y-%m-%d %I:%M %p",
        "%d/%m/%Y, %H:%M:%S",
        "%d/%m/%Y %H:%M:%S",
    ):
        try:
            return datetime.strptime(raw[:19] if "T" in fmt else raw, fmt)
        except ValueError:
            continue
    try:
        return datetime.fromisoformat(raw.replace("Z", "+00:00")).replace(tzinfo=None)
    except ValueError:
        return None


def _resolve_tx_fuel(t: PumpTransaction) -> str:
    if t.fuel_type and str(t.fuel_type).strip():
        return str(t.fuel_type).strip()
    if isinstance(t.raw_payload, dict):
        for k in ("FuelGradeName", "Product", "ProductName", "fuelType", "fuel_type"):
            val = t.raw_payload.get(k)
            if val and str(val).strip():
                return str(val).strip()
    nozzle = int(t.nozzle or 1)
    if 1 <= nozzle <= len(_FUEL_GRADES_BY_NOZZLE):
        return _FUEL_GRADES_BY_NOZZLE[nozzle - 1]
    return "Regular Unleaded"


def _resolve_tx_volume_amount(t: PumpTransaction) -> tuple[float, float]:
    vol = float(t.volume or 0.0)
    amt = float(t.amount or 0.0)
    if vol <= 0 and amt > 0 and t.unit_price and float(t.unit_price) > 0:
        vol = amt / float(t.unit_price)
    return vol, amt


@router.get(
    "/monthly-analytics",
    response_model=CommandResponse,
    summary="Analítica de desempeño mensual de la estación",
)
def monthly_analytics(
    month: Optional[str] = Query(
        default=None,
        description="Mes en formato YYYY-MM o 'all' para histórico completo.",
    ),
    db: Session = Depends(get_db),
) -> CommandResponse:
    """Agrega métricas reales de ventas, demanda horaria, combustibles, caras, pagos, facturación y cierres."""
    all_raw_txs = db.query(PumpTransaction).all()
    pump_configs = {pc.pump_id: pc.pump_name for pc in db.query(PumpConfiguration).all() if pc.pump_name}

    valid_txs: list[dict[str, Any]] = []
    by_month_summary: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"sales": 0.0, "volume": 0.0, "transactions": 0}
    )

    for t in all_raw_txs:
        vol, amt = _resolve_tx_volume_amount(t)
        if vol <= 0 or amt <= 0:
            continue
        dt = t.end_time or t.start_time or t.created_at
        if not dt:
            continue
        if dt.tzinfo is not None:
            dt = dt.replace(tzinfo=None)
        ym = f"{dt.year:04d}-{dt.month:02d}"
        row = {
            "id": t.id,
            "ym": ym,
            "dt": dt,
            "day": dt.day,
            "date_str": dt.strftime("%Y-%m-%d"),
            "hour": dt.hour,
            "weekday": dt.weekday(),
            "pump_id": int(t.pump_id or 0),
            "fuel_type": _resolve_tx_fuel(t),
            "payment": _normalize_payment_label(t.payment_type),
            "volume": vol,
            "amount": amt,
            "shift_id": t.shift_id or "",
            "fiscal_document_id": t.fiscal_document_id,
        }
        valid_txs.append(row)
        m_bucket = by_month_summary[ym]
        m_bucket["sales"] += amt
        m_bucket["volume"] += vol
        m_bucket["transactions"] += 1

    sorted_months_desc = sorted(by_month_summary.keys(), reverse=True)
    sorted_months_asc = list(reversed(sorted_months_desc))

    if month and month.strip().lower() == "all":
        selected_month = "all"
    elif month and len(month.strip()) == 7 and month.strip()[4] == "-":
        selected_month = month.strip()
    elif sorted_months_desc:
        selected_month = sorted_months_desc[0]
    else:
        now = datetime.now()
        selected_month = f"{now.year:04d}-{now.month:02d}"

    prev_month = _prev_month_key(selected_month)

    selected_txs = (
        valid_txs if selected_month == "all" else [r for r in valid_txs if r["ym"] == selected_month]
    )
    prev_txs = (
        [r for r in valid_txs if r["ym"] == prev_month] if prev_month else []
    )

    total_sales = sum(r["amount"] for r in selected_txs)
    total_volume = sum(r["volume"] for r in selected_txs)
    tx_count = len(selected_txs)

    prev_sales = sum(r["amount"] for r in prev_txs)
    prev_volume = sum(r["volume"] for r in prev_txs)
    prev_tx_count = len(prev_txs)

    avg_ticket = (total_sales / tx_count) if tx_count > 0 else 0.0
    avg_volume_per_tx = (total_volume / tx_count) if tx_count > 0 else 0.0

    distinct_dates = sorted({r["date_str"] for r in selected_txs})
    active_days = len(distinct_dates)
    if selected_month != "all":
        try:
            y_s, m_s = selected_month.split("-", 1)
            days_in_month = calendar.monthrange(int(y_s), int(m_s))[1]
        except Exception:
            days_in_month = 30
    else:
        days_in_month = max(active_days, 1)

    daily_avg_sales = (total_sales / active_days) if active_days > 0 else 0.0
    daily_avg_volume = (total_volume / active_days) if active_days > 0 else 0.0
    if selected_month != "all":
        projected_sales = daily_avg_sales * days_in_month
        projected_volume = daily_avg_volume * days_in_month
    else:
        projected_sales = total_sales
        projected_volume = total_volume

    # Pending transactions (current snapshot)
    pending_rows = db.query(PendingTransaction).all()
    pending_count = len(pending_rows)
    pending_amount = sum(float(p.amount or 0.0) for p in pending_rows)
    pending_volume = sum(float(p.volume or 0.0) for p in pending_rows)

    # Shifts count for period
    shifts_count = len({r["shift_id"] for r in selected_txs if r["shift_id"]})
    if shifts_count == 0 and selected_month == "all":
        shifts_count = db.query(Shift).count()

    # Weekly breakdown
    if selected_month == "all":
        weekly_breakdown = [
            {
                "label": _month_label_es(ym)[:3] + " " + ym[:4],
                "sales": round(by_month_summary[ym]["sales"], 2),
                "volume": round(by_month_summary[ym]["volume"], 3),
                "transactions": by_month_summary[ym]["transactions"],
            }
            for ym in sorted_months_asc
        ]
    else:
        max_week = max(4, (days_in_month + 6) // 7)
        week_buckets: dict[int, dict[str, Any]] = {
            w: {"sales": 0.0, "volume": 0.0, "transactions": 0} for w in range(1, max_week + 1)
        }
        for r in selected_txs:
            w_idx = min(max_week, ((r["day"] - 1) // 7) + 1)
            week_buckets[w_idx]["sales"] += r["amount"]
            week_buckets[w_idx]["volume"] += r["volume"]
            week_buckets[w_idx]["transactions"] += 1
        weekly_breakdown = []
        for w in range(1, max_week + 1):
            start_d = (w - 1) * 7 + 1
            end_d = min(days_in_month, w * 7)
            weekly_breakdown.append({
                "label": f"Sem {w} ({start_d}-{end_d})",
                "sales": round(week_buckets[w]["sales"], 2),
                "volume": round(week_buckets[w]["volume"], 3),
                "transactions": week_buckets[w]["transactions"],
            })

    # Daily series
    daily_buckets: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"sales": 0.0, "volume": 0.0, "transactions": 0}
    )
    for r in selected_txs:
        b = daily_buckets[r["date_str"]]
        b["sales"] += r["amount"]
        b["volume"] += r["volume"]
        b["transactions"] += 1

    if selected_month != "all":
        daily_series = []
        for day_num in range(1, days_in_month + 1):
            ds = f"{selected_month}-{day_num:02d}"
            b = daily_buckets.get(ds) or {"sales": 0.0, "volume": 0.0, "transactions": 0}
            daily_series.append({
                "date": ds,
                "label": f"{day_num:02d}",
                "sales": round(b["sales"], 2),
                "volume": round(b["volume"], 3),
                "transactions": b["transactions"],
            })
    else:
        daily_series = [
            {
                "date": ds,
                "label": ds[5:],
                "sales": round(daily_buckets[ds]["sales"], 2),
                "volume": round(daily_buckets[ds]["volume"], 3),
                "transactions": daily_buckets[ds]["transactions"],
            }
            for ds in sorted(daily_buckets.keys())[-31:]
        ]

    best_day = None
    if daily_buckets:
        best_ds, best_b = max(daily_buckets.items(), key=lambda kv: kv[1]["sales"])
        best_day = {
            "date": best_ds,
            "sales": round(best_b["sales"], 2),
            "volume": round(best_b["volume"], 3),
            "transactions": best_b["transactions"],
        }

    # Hourly profile (0..23)
    hour_buckets = {h: {"sales": 0.0, "volume": 0.0, "transactions": 0} for h in range(24)}
    for r in selected_txs:
        hb = hour_buckets[r["hour"]]
        hb["sales"] += r["amount"]
        hb["volume"] += r["volume"]
        hb["transactions"] += 1
    hourly_profile = [
        {
            "hour": h,
            "label": f"{h:02d}h",
            "sales": round(hour_buckets[h]["sales"], 2),
            "volume": round(hour_buckets[h]["volume"], 3),
            "transactions": hour_buckets[h]["transactions"],
        }
        for h in range(24)
    ]
    peak_hour = None
    if tx_count > 0:
        ph = max(hourly_profile, key=lambda x: (x["sales"], x["transactions"]))
        peak_hour = ph

    # Weekday profile (0=Lun .. 6=Dom)
    wd_buckets = {d: {"sales": 0.0, "volume": 0.0, "transactions": 0} for d in range(7)}
    for r in selected_txs:
        wb = wd_buckets[r["weekday"]]
        wb["sales"] += r["amount"]
        wb["volume"] += r["volume"]
        wb["transactions"] += 1
    weekday_profile = [
        {
            "weekday": d,
            "label": _WEEKDAY_NAMES_ES[d],
            "sales": round(wd_buckets[d]["sales"], 2),
            "volume": round(wd_buckets[d]["volume"], 3),
            "transactions": wd_buckets[d]["transactions"],
        }
        for d in range(7)
    ]
    peak_weekday = None
    if tx_count > 0:
        peak_weekday = max(weekday_profile, key=lambda x: (x["sales"], x["transactions"]))

    # Fuel breakdown + MoM comparison
    fuel_cur: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"volume": 0.0, "amount": 0.0, "transactions": 0}
    )
    fuel_prev: dict[str, float] = defaultdict(float)
    for r in selected_txs:
        fb = fuel_cur[r["fuel_type"]]
        fb["volume"] += r["volume"]
        fb["amount"] += r["amount"]
        fb["transactions"] += 1
    for r in prev_txs:
        fuel_prev[r["fuel_type"]] += r["volume"]

    fuel_breakdown = []
    for ft, fb in sorted(fuel_cur.items(), key=lambda kv: kv[1]["amount"], reverse=True):
        pv = fuel_prev.get(ft, 0.0)
        fuel_breakdown.append({
            "fuel_type": ft,
            "volume": round(fb["volume"], 3),
            "amount": round(fb["amount"], 2),
            "transactions": fb["transactions"],
            "avg_price": round(fb["amount"] / fb["volume"], 2) if fb["volume"] > 0 else 0.0,
            "share_pct": round((fb["amount"] / total_sales) * 100.0, 1) if total_sales > 0 else 0.0,
            "prev_volume": round(pv, 3),
            "volume_delta_pct": _delta_pct(fb["volume"], pv),
            "daily_avg_volume": round(fb["volume"] / active_days, 3) if active_days > 0 else 0.0,
        })

    # Pump performance
    pump_buckets: dict[int, dict[str, Any]] = defaultdict(
        lambda: {"volume": 0.0, "amount": 0.0, "transactions": 0}
    )
    for r in selected_txs:
        pb = pump_buckets[r["pump_id"]]
        pb["volume"] += r["volume"]
        pb["amount"] += r["amount"]
        pb["transactions"] += 1
    pump_performance = [
        {
            "pump_id": pid,
            "pump_name": pump_configs.get(pid) or f"Cara {pid}",
            "transactions": pb["transactions"],
            "volume": round(pb["volume"], 3),
            "amount": round(pb["amount"], 2),
            "avg_ticket": round(pb["amount"] / pb["transactions"], 2) if pb["transactions"] > 0 else 0.0,
            "share_pct": round((pb["amount"] / total_sales) * 100.0, 1) if total_sales > 0 else 0.0,
        }
        for pid, pb in sorted(pump_buckets.items(), key=lambda kv: kv[1]["amount"], reverse=True)
    ]

    # Payment breakdown
    pay_buckets: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"amount": 0.0, "transactions": 0}
    )
    for r in selected_txs:
        pb = pay_buckets[r["payment"]]
        pb["amount"] += r["amount"]
        pb["transactions"] += 1
    payment_breakdown = [
        {
            "method": method,
            "transactions": pb["transactions"],
            "amount": round(pb["amount"], 2),
            "share_pct": round((pb["amount"] / total_sales) * 100.0, 1) if total_sales > 0 else 0.0,
        }
        for method, pb in sorted(pay_buckets.items(), key=lambda kv: kv[1]["amount"], reverse=True)
    ]

    # Fiscal summary
    all_docs = db.query(FiscalDocument).all()
    selected_docs = []
    for d in all_docs:
        dt = d.created_at
        if dt and dt.tzinfo is not None:
            dt = dt.replace(tzinfo=None)
        d_ym = f"{dt.year:04d}-{dt.month:02d}" if dt else ""
        if selected_month == "all" or d_ym == selected_month:
            selected_docs.append(d)

    by_type: dict[str, int] = defaultdict(int)
    by_status: dict[str, int] = defaultdict(int)
    fiscal_total_amount = 0.0
    for d in selected_docs:
        by_type[d.document_type] += 1
        by_status[d.status] += 1
        if d.status != "voided" and d.document_type in ("01", "03"):
            try:
                totals_obj = d.totals_json or {}
                fiscal_total_amount += float(totals_obj.get("grand_total") or 0.0)
            except (TypeError, ValueError):
                pass

    billed_tx_count = sum(1 for r in selected_txs if r["fiscal_document_id"])
    billed_tx_pct = round((billed_tx_count / tx_count) * 100.0, 1) if tx_count > 0 else 0.0

    # Operational health: closures + deliveries
    closures_all = db.query(ShiftClosure).all()
    selected_closures = []
    for c in closures_all:
        dt = _parse_any_datetime(c.closed_at or c.opened_at or c.created_at)
        c_ym = f"{dt.year:04d}-{dt.month:02d}" if dt else ""
        if selected_month == "all" or c_ym == selected_month:
            selected_closures.append(c)

    total_counter_diff_vol = 0.0
    for c in selected_closures:
        for row in (c.counter_breakdown or []):
            if isinstance(row, dict) and row.get("diff") is not None:
                try:
                    total_counter_diff_vol += float(row.get("diff") or 0.0)
                except (TypeError, ValueError):
                    pass

    deliveries_all = db.query(InTankDelivery).all()
    selected_deliveries = []
    for dlv in deliveries_all:
        dt = dlv.delivery_date or dlv.created_at
        if dt and dt.tzinfo is not None:
            dt = dt.replace(tzinfo=None)
        d_ym = f"{dt.year:04d}-{dt.month:02d}" if dt else ""
        if selected_month == "all" or d_ym == selected_month:
            selected_deliveries.append(dlv)

    deliveries_volume = sum(float(dlv.volume or 0.0) for dlv in selected_deliveries)

    # Automated executive insights
    insights: list[dict[str, str]] = []
    if fuel_breakdown:
        top_fuel = fuel_breakdown[0]
        insights.append({
            "tone": "info",
            "title": f"Combustible líder: {top_fuel['fuel_type']}",
            "detail": f"Concentra {top_fuel['share_pct']:.1f}% de las ventas del período ({top_fuel['transactions']} despachos).",
        })
    if peak_hour:
        insights.append({
            "tone": "positive",
            "title": f"Hora pico de demanda: {peak_hour['label']}",
            "detail": f"Acumula {peak_hour['transactions']} despacho(s) en el período. Ideal para reforzar personal en pista.",
        })
    if selected_month != "all" and prev_sales > 0:
        d_pct = _delta_pct(total_sales, prev_sales)
        if d_pct is not None:
            insights.append({
                "tone": "positive" if d_pct >= 0 else "warning",
                "title": f"Variación vs {_month_label_es(prev_month or '')}: {d_pct:+.1f}%",
                "detail": f"El período suma {total_sales:,.2f} frente a {prev_sales:,.2f} del mes anterior.",
            })
    if pending_count > 0:
        insights.append({
            "tone": "warning",
            "title": f"{pending_count} despacho(s) pendiente(s) por cobrar",
            "detail": f"Representan {pending_amount:,.2f} aún no liquidados en caja.",
        })
    elif tx_count > 0:
        insights.append({
            "tone": "positive",
            "title": "Tasa de facturación registrada",
            "detail": f"{billed_tx_count} de {tx_count} ventas ({billed_tx_pct:.1f}%) están vinculadas a un comprobante electrónico.",
        })

    if abs(total_counter_diff_vol) > 1.0 and selected_closures:
        insights.append({
            "tone": "warning",
            "title": "Diferencia acumulada en contadores PTS-2",
            "detail": f"Suma {total_counter_diff_vol:+.3f} L entre {len(selected_closures)} cierre(s) registrados.",
        })

    available_months = [
        {
            "month": ym,
            "label": _month_label_es(ym),
            "sales": round(by_month_summary[ym]["sales"], 2),
            "volume": round(by_month_summary[ym]["volume"], 3),
            "transactions": by_month_summary[ym]["transactions"],
        }
        for ym in sorted_months_desc
    ]
    monthly_trend = [
        {
            "month": ym,
            "label": _month_label_es(ym),
            "short_label": f"{_MONTH_NAMES_ES.get(int(ym[5:]), ym[5:])[:3]} {ym[2:4]}",
            "sales": round(by_month_summary[ym]["sales"], 2),
            "volume": round(by_month_summary[ym]["volume"], 3),
            "transactions": by_month_summary[ym]["transactions"],
        }
        for ym in sorted_months_asc
    ]

    return CommandResponse(
        data={
            "selected_month": selected_month,
            "selected_label": _month_label_es(selected_month),
            "prev_month": prev_month,
            "prev_label": _month_label_es(prev_month) if prev_month else None,
            "available_months": available_months,
            "summary": {
                "total_sales": round(total_sales, 2),
                "prev_month_sales": round(prev_sales, 2),
                "sales_delta_pct": _delta_pct(total_sales, prev_sales),
                "total_volume": round(total_volume, 3),
                "prev_month_volume": round(prev_volume, 3),
                "volume_delta_pct": _delta_pct(total_volume, prev_volume),
                "transaction_count": tx_count,
                "prev_month_transactions": prev_tx_count,
                "transactions_delta_pct": _delta_pct(float(tx_count), float(prev_tx_count)),
                "avg_ticket": round(avg_ticket, 2),
                "avg_volume_per_tx": round(avg_volume_per_tx, 3),
                "active_days": active_days,
                "days_in_month": days_in_month,
                "daily_avg_sales": round(daily_avg_sales, 2),
                "daily_avg_volume": round(daily_avg_volume, 3),
                "projected_month_sales": round(projected_sales, 2),
                "projected_month_volume": round(projected_volume, 3),
                "shifts_count": shifts_count,
                "pending_count": pending_count,
                "pending_amount": round(pending_amount, 2),
                "pending_volume": round(pending_volume, 3),
                "peak_hour": peak_hour,
                "peak_weekday": peak_weekday,
                "best_day": best_day,
            },
            "monthly_trend": monthly_trend,
            "weekly_breakdown": weekly_breakdown,
            "daily_series": daily_series,
            "hourly_profile": hourly_profile,
            "weekday_profile": weekday_profile,
            "fuel_breakdown": fuel_breakdown,
            "pump_performance": pump_performance,
            "payment_breakdown": payment_breakdown,
            "fiscal_summary": {
                "total_docs": len(selected_docs),
                "by_type": dict(by_type),
                "by_status": dict(by_status),
                "billed_transactions": billed_tx_count,
                "billed_tx_pct": billed_tx_pct,
                "fiscal_total_amount": round(fiscal_total_amount, 2),
            },
            "operational_health": {
                "closures_count": len(selected_closures),
                "total_counter_diff_vol": round(total_counter_diff_vol, 3),
                "deliveries_count": len(selected_deliveries),
                "deliveries_volume": round(deliveries_volume, 3),
                "insights": insights,
            },
        }
    )
