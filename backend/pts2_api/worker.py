"""Background worker for applying scheduled price changes."""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime

from sqlalchemy.orm import Session

from .database import SessionLocal
from .models import DbScheduledPrice, SystemSetting
from .dependencies import build_pts2_client

logger = logging.getLogger("pts2_api.worker")

PRICE_SETTING_KEYS = {
    "regular unleaded": "price_regular_unleaded",
    "premium unleaded": "price_premium_unleaded",
    "diesel": "price_diesel",
    "kerosene": "price_kerosene",
    "lpg": "price_lpg",
    "glp": "price_lpg",
}


def get_pump_count(db: Session) -> int:
    """Return the number of pumps configured for this station."""
    try:
        setting = db.query(SystemSetting).filter(SystemSetting.key == "pump_count").first()
        if setting and setting.value:
            return max(1, int(setting.value))
    except Exception:
        pass
    return 4


def get_fuel_grades() -> list[str]:
    """Return the list of fuel grades configured for this station."""
    db = SessionLocal()
    try:
        setting = db.query(SystemSetting).filter(SystemSetting.key == "fuel_grades").first()
        if setting and setting.value:
            grades = [g.strip() for g in setting.value.split(",")]
            if grades:
                return grades
    except Exception:
        pass
    finally:
        db.close()
    return ["Regular Unleaded", "Premium Unleaded", "Diesel", "Kerosene", "LPG"]


def _match_fuel_grade_id(grades: list[dict], fuel_type: str) -> int | None:
    """Resolve FuelGradeId from PTS FuelGrades using Name / Id heuristics."""
    needle = (fuel_type or "").lower().strip()
    synonyms = {
        "regular unleaded": ("regular", "gasolina"),
        "premium unleaded": ("premium", "super"),
        "diesel": ("diesel",),
        "kerosene": ("kerosene", "queroseno"),
        "lpg": ("lpg", "glp"),
    }
    keys = synonyms.get(needle, (needle,))

    for g in grades:
        gid = int(g.get("Id") or g.get("id") or 0)
        name = str(g.get("Name") or g.get("name") or "").lower()
        if gid <= 0 or not name:
            continue
        if any(k in name for k in keys if k):
            return gid

    # Fallback: orden típico Id 1..N
    order = ["regular unleaded", "premium unleaded", "diesel", "kerosene", "lpg"]
    try:
        idx = order.index(needle)
        for g in grades:
            if int(g.get("Id") or g.get("id") or 0) == idx + 1:
                return idx + 1
    except ValueError:
        pass
    return None


def _upsert_setting(db: Session, key: str, value: str) -> None:
    row = db.query(SystemSetting).filter(SystemSetting.key == key).first()
    if row is None:
        db.add(SystemSetting(key=key, value=value))
    else:
        row.value = value


def apply_price_to_pts2(client, db: Session, fuel_type: str, new_price: float) -> dict:
    """Push a fuel price to PTS-2 via SetFuelGradesPrices + PumpSetPrices.

    Devuelve la lista de pump_id a los que NO se pudo aplicar el precio
    (p.ej. JSONPTS_ERROR_PUMP_OFFLINE). Una bomba caída ya no aborta todo el
    ciclo: antes, si una sola PumpSetPrices fallaba, la excepción se propagaba
    hasta apply_scheduled_prices_cycle y el registro se quedaba "Pending" para
    siempre reintentando lo mismo — incluso habiendo aplicado ya con éxito el
    precio global (SetFuelGradesPrices) y el resto de las bombas.
    """
    cfg = client.request_data("GetFuelGradesConfiguration", None) or {}
    grades = cfg.get("FuelGrades") or cfg.get("fuel_grades") or []
    grade_id = _match_fuel_grade_id(grades, fuel_type)
    if grade_id is None:
        raise RuntimeError(f"No FuelGradeId en PTS-2 para '{fuel_type}'")

    from .price_service import apply_grade_price
    results = apply_grade_price(client, db, grade_id, new_price)
    return results


def apply_scheduled_prices_cycle(db: Session | None = None) -> None:
    """Execute a single cycle of checking and applying scheduled price changes."""
    own_db = False
    if db is None:
        db = SessionLocal()
        own_db = True

    try:
        now = datetime.now()
        pending_schedules = db.query(DbScheduledPrice).filter(
            DbScheduledPrice.status.in_(["Pending", "Partial"])
        ).all()

        for schedule in pending_schedules:
            sched_dt: datetime | None = None
            for fmt in ("%Y-%m-%d %H:%M", "%Y-%m-%d %I:%M %p", "%Y-%m-%d %H:%M:%S"):
                try:
                    sched_dt = datetime.strptime(schedule.date_time, fmt)
                    break
                except ValueError:
                    continue

            if sched_dt is None:
                logger.warning("Could not parse date_time string: %s", schedule.date_time)
                continue

            if sched_dt > now:
                continue

            try:
                client = build_pts2_client(db)
                try:
                    failed_pumps = apply_price_to_pts2(client, db, schedule.fuel_type, float(schedule.new_price))
                finally:
                    client.close()
                schedule.results = failed_pumps
                if any(r["status"] != "Applied" for r in failed_pumps.values()):
                    logger.warning(
                        "Applied scheduled price change %s: %s -> %s (precio global OK; "
                        "bomba(s) %s no respondieron, ej. offline — revisar manualmente)",
                        schedule.id, schedule.fuel_type, schedule.new_price, failed_pumps,
                    )
                else:
                    logger.info(
                        "Applied scheduled price change %s: %s -> %s",
                        schedule.id, schedule.fuel_type, schedule.new_price
                    )
            except Exception as client_err:
                # PTS-2 inalcanzable: dejar Pending para reintento.
                logger.warning(
                    "Could not apply price %s to PTS-2 (se reintentará): %s",
                    schedule.id, client_err
                )
                schedule.results = {"error": str(client_err)}
                schedule.status = "Failed" if isinstance(client_err, ValueError) else "Partial"
                db.commit()
                continue

            schedule.status = "Partial" if any(r["status"] != "Applied" for r in failed_pumps.values()) else "Applied"
            db.commit()
    finally:
        if own_db:
            db.close()


def process_fiscal_outbox_cycle(db: Session | None = None) -> dict[str, int]:
    """Reintenta comprobantes en contingencia offline y sincroniza estados en Orba."""
    from datetime import timedelta
    from .models import FiscalDocument
    from .orba_client import OrbaClient, OrbaRetryableError, OrbaValidationError, get_orba_settings
    from .routers.billing import _apply_orba_response_to_doc

    own_db = False
    if db is None:
        db = SessionLocal()
        own_db = True

    stats = {"retried": 0, "emitted": 0, "status_updated": 0}
    try:
        cfg = get_orba_settings(db)
        if not cfg["enabled"] or not cfg["api_key"]:
            return stats

        now = datetime.utcnow()
        pending = (
            db.query(FiscalDocument)
            .filter(
                FiscalDocument.status == "contingency_retry",
                (FiscalDocument.next_retry_at.is_(None)) | (FiscalDocument.next_retry_at <= now),
            )
            .order_by(FiscalDocument.created_at.asc())
            .limit(10)
            .all()
        )
        sent_docs = (
            db.query(FiscalDocument)
            .filter(
                FiscalDocument.status == "sent",
                FiscalDocument.orba_document_id.isnot(None),
            )
            .order_by(FiscalDocument.updated_at.asc())
            .limit(10)
            .all()
        )
        if not pending and not sent_docs:
            return stats

        with OrbaClient(base_url=cfg["base_url"], api_key=cfg["api_key"]) as client:
            for doc in pending:
                if not doc.request_payload:
                    continue
                stats["retried"] += 1
                doc.attempts = (doc.attempts or 0) + 1
                try:
                    data = client.emit_document(doc.request_payload, idempotency_key=doc.idempotency_key)
                    _apply_orba_response_to_doc(db, doc, data)
                    stats["emitted"] += 1
                except OrbaRetryableError as exc:
                    delay = min(30 * (2 ** max(0, doc.attempts - 1)), 900)
                    doc.last_error = str(exc)[:950]
                    doc.next_retry_at = datetime.utcnow() + timedelta(seconds=delay)
                    db.commit()
                except OrbaValidationError as exc:
                    doc.status = "rejected"
                    doc.last_error = str(exc)[:950]
                    doc.next_retry_at = None
                    db.commit()

            for doc in sent_docs:
                try:
                    st = client.get_document_status(int(doc.orba_document_id))
                    new_status = str(st.get("status") or "").lower()
                    if new_status in ("accepted", "accepted_with_observations", "rejected"):
                        doc.status = new_status
                        doc.last_error = st.get("last_error") or None
                        db.commit()
                        stats["status_updated"] += 1
                except Exception:
                    continue
        return stats
    finally:
        if own_db:
            db.close()


async def scheduled_price_worker() -> None:
    """Background worker that periodically checks for pending price changes and fiscal outbox."""
    while True:
        try:
            apply_scheduled_prices_cycle()
            process_fiscal_outbox_cycle()
            from .ingestion import retry_closures
            from .routers.reconciliation import run_automatic_reconciliation_cycle
            with SessionLocal() as db:
                client = build_pts2_client(db)
                try:
                    retry_closures(db, client)
                    try:
                        run_automatic_reconciliation_cycle(db, client)
                    except Exception as rec_exc:
                        logger.warning("Automatic reconciliation skipped due to error: %s", rec_exc)
                finally:
                    client.close()
        except Exception as exc:
            logger.exception("Error in scheduled price worker cycle: %s", exc)
        await asyncio.sleep(30)
