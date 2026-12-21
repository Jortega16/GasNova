"""Explicit preview/apply workflow + configurable automatic/manual reconciliation mode."""
from __future__ import annotations

import json
import logging
from datetime import datetime, timedelta
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from ..database import get_db
from ..dependencies import get_pts2_client
from ..ingestion import digest, factor, ingest, sale_identity, unit_for
from ..models import (
    ControllerEvent,
    DeviceUnit,
    PendingTransaction,
    PumpTransaction,
    Reconciliation,
    ReconciliationAudit,
    SystemSetting,
    TankMeasurement,
)

logger = logging.getLogger("pts2_api.reconciliation")

router = APIRouter(tags=['reconciliation'])

RECONCILIATION_DEFAULTS = {
    "reconciliation_mode": "automatic",
    "reconciliation_interval_minutes": "15",
    "reconciliation_lookback_hours": "24",
    "reconciliation_last_run_at": "",
    "reconciliation_last_summary": "",
}


def actor(request):
    user = getattr(request.state, 'user', {})
    if user.get('role') not in ('Admin', 'Manager'):
        raise HTTPException(403, 'Se requiere Admin o Manager')
    return user['username']


def _upsert_setting(db: Session, key: str, value: str) -> None:
    row = db.query(SystemSetting).filter(SystemSetting.key == key).first()
    if row is None:
        db.add(SystemSetting(key=key, value=value))
    else:
        row.value = value


def get_reconciliation_config(db: Session) -> dict:
    """Lee la configuración de conciliación (automática por defecto)."""
    keys = list(RECONCILIATION_DEFAULTS.keys())
    rows = db.query(SystemSetting).filter(SystemSetting.key.in_(keys)).all()
    values = {**RECONCILIATION_DEFAULTS, **{r.key: r.value for r in rows if r.value is not None}}
    mode = (values.get("reconciliation_mode") or "automatic").strip().lower()
    if mode not in ("automatic", "manual"):
        mode = "automatic"
    try:
        interval_minutes = max(1, min(1440, int(values.get("reconciliation_interval_minutes") or 15)))
    except ValueError:
        interval_minutes = 15
    try:
        lookback_hours = max(1, min(168, int(values.get("reconciliation_lookback_hours") or 24)))
    except ValueError:
        lookback_hours = 24
    last_summary = None
    raw_summary = values.get("reconciliation_last_summary") or ""
    if raw_summary:
        try:
            last_summary = json.loads(raw_summary)
        except Exception:
            last_summary = None
    return {
        "mode": mode,
        "interval_minutes": interval_minutes,
        "lookback_hours": lookback_hours,
        "last_run_at": values.get("reconciliation_last_run_at") or None,
        "last_summary": last_summary,
    }


def save_reconciliation_config(
    db: Session,
    *,
    mode: str,
    interval_minutes: int,
    lookback_hours: int,
    actor_name: str,
) -> dict:
    before = get_reconciliation_config(db)
    _upsert_setting(db, "reconciliation_mode", mode)
    _upsert_setting(db, "reconciliation_interval_minutes", str(interval_minutes))
    _upsert_setting(db, "reconciliation_lookback_hours", str(lookback_hours))
    db.add(ReconciliationAudit(
        id=str(uuid4()),
        reconciliation_id="reconciliation-mode",
        actor=actor_name,
        before={"mode": before["mode"], "interval_minutes": before["interval_minutes"], "lookback_hours": before["lookback_hours"]},
        after={"mode": mode, "interval_minutes": interval_minutes, "lookback_hours": lookback_hours},
    ))
    db.commit()
    return get_reconciliation_config(db)


class ReconciliationConfigInput(BaseModel):
    mode: Literal["automatic", "manual"]
    interval_minutes: int = Field(default=15, ge=1, le=1440)
    lookback_hours: int = Field(default=24, ge=1, le=168)


@router.get('/sync/reconciliation/config')
def get_config(db: Session = Depends(get_db)):
    return {'data': get_reconciliation_config(db)}


@router.put('/sync/reconciliation/config')
def update_config(body: ReconciliationConfigInput, request: Request, db: Session = Depends(get_db)):
    who = actor(request)
    updated = save_reconciliation_config(
        db,
        mode=body.mode,
        interval_minutes=body.interval_minutes,
        lookback_hours=body.lookback_hours,
        actor_name=who,
    )
    return {'data': updated}


class UnitInput(BaseModel):
    native_unit: Literal['L', 'galUS']


@router.get('/configuration/device-units')
def list_units(db: Session = Depends(get_db)):
    return {'data': [{'pump_id': x.pump_id, 'native_unit': x.native_unit} for x in db.query(DeviceUnit).all()]}


@router.put('/configuration/device-units/{pump_id}')
def set_unit(pump_id: int, body: UnitInput, request: Request, db: Session = Depends(get_db)):
    who = actor(request)
    if not 1 <= pump_id <= 100:
        raise HTTPException(422, 'Bomba fuera de rango')
    row = db.get(DeviceUnit, pump_id)
    before = {'native_unit': row.native_unit if row else None}
    if row is None:
        row = DeviceUnit(pump_id=pump_id)
        db.add(row)
    row.native_unit = body.native_unit
    db.add(ReconciliationAudit(id=str(uuid4()), reconciliation_id='unit-configuration', actor=who,
                               before=before, after={'pump_id': pump_id, 'native_unit': body.native_unit}))
    db.commit()
    return {'data': {'pump_id': pump_id, 'native_unit': row.native_unit}}


class PreviewInput(BaseModel):
    date_time_start: datetime
    date_time_end: datetime
    controller_id: str = Field(min_length=1, max_length=100)
    pump_id: int = Field(default=0, ge=0, le=100)


class ApplyInput(BaseModel):
    proposal_ids: list[str] = Field(min_length=1)


def snapshot(row):
    if row is None:
        return None
    return {c.name: getattr(row, c.name).isoformat() if isinstance(getattr(row, c.name), datetime)
            else getattr(row, c.name) for c in row.__table__.columns}


def locate(db, key, data):
    for model in (PendingTransaction, PumpTransaction):
        row = db.query(model).filter_by(sale_key=key).first() if key else None
        if row:
            return row
    # Match legacy rows only by pump + number + final timestamp, never just number.
    try:
        ended = datetime.fromisoformat(data['DateTime'])
        return db.query(PumpTransaction).filter_by(pump_id=data['Pump'], transaction_id=data['Transaction'], end_time=ended).first()
    except (KeyError, ValueError, TypeError):
        return None


def _build_preview_record(
    db: Session,
    client,
    *,
    controller_id: str,
    date_time_start: datetime,
    date_time_end: datetime,
    pump_id: int = 0,
) -> tuple[Reconciliation, list[dict]]:
    filters = {
        'DateTimeStart': date_time_start.strftime('%Y-%m-%dT%H:%M:%S'),
        'DateTimeEnd': date_time_end.strftime('%Y-%m-%dT%H:%M:%S'),
    }
    records = client.request_data('ReportGetPumpTransactions', dict(filters, Pump=pump_id))
    if isinstance(records, dict):
        records = records.get('Transactions', records.get('Records', []))
    evidence = [('UploadPumpTransaction', data, 'SD') for data in (records or [])]
    measurements = client.request_data('ReportGetTankMeasurements', dict(filters, Tank=0))
    if isinstance(measurements, dict):
        measurements = measurements.get('Measurements', measurements.get('Records', []))
    evidence.extend(('UploadTankMeasurement', data, 'SD') for data in (measurements or []))
    for event in db.query(ControllerEvent).filter_by(controller_id=controller_id, status='Review').all():
        try:
            stamp = datetime.fromisoformat(event.payload['DateTime'])
            if not date_time_start <= stamp <= date_time_end:
                continue
        except (ValueError, KeyError, TypeError):
            continue
        if event.event_type in ('UploadPumpTransaction', 'UploadTankMeasurement'):
            evidence.append((event.event_type, event.payload, 'Evento guardado'))
    proposals, seen = [], set()
    for kind, data, source in evidence:
        marker = digest([kind, data])
        if marker in seen:
            continue
        seen.add(marker)
        key = sale_identity(controller_id, data) if kind == 'UploadPumpTransaction' else None
        row = locate(db, key, data) if key else None
        unit = unit_for(db, data.get('Pump', 0)) if key else None
        reason, actionable = 'Faltante', True
        if kind == 'UploadTankMeasurement':
            try:
                row = db.query(TankMeasurement).filter_by(tank_id=data['Tank'], measurement_time=datetime.fromisoformat(data['DateTime'])).first()
                reason = 'Medición incompleta' if row and (row.volume is None or row.height is None) else ('Duplicado' if row else 'Faltante')
                actionable = reason != 'Duplicado' and data.get('ProductVolume') is not None and data.get('ProductHeight') is not None
            except (ValueError, KeyError):
                reason, actionable = 'Identidad incompleta', False
        elif not key:
            reason, actionable = 'Identidad incompleta', False
        elif not unit:
            reason, actionable = 'Unidad desconocida', False
        elif row:
            reason = 'Duplicado' if row.volume == float(data.get('Volume', 0)) * factor(unit) and row.amount == data.get('Amount') else 'Diferencia de volumen/importe'
            actionable = reason != 'Duplicado'
        proposals.append({'id': marker, 'kind': kind, 'source': source, 'reason': reason,
                          'actionable': actionable, 'sale_key': key, 'unit': unit,
                          'before': snapshot(row), 'proposed': data})
    record = Reconciliation(id=str(uuid4()), proposals={'controller_id': controller_id, 'items': proposals})
    db.add(record)
    db.commit()
    return record, proposals


def _apply_proposals(
    db: Session,
    reconciliation_id: str,
    proposal_ids: list[str],
    *,
    actor_name: str,
) -> list[str]:
    record = db.query(Reconciliation).filter_by(id=reconciliation_id).with_for_update().first()
    if not record:
        raise HTTPException(404, 'Conciliación inexistente')
    items = {p['id']: p for p in record.proposals['items']}
    if not set(proposal_ids) <= items.keys():
        raise HTTPException(422, 'Selección ajena a la vista previa')
    applied = []
    try:
        for pid in dict.fromkeys(proposal_ids):
            audit_id = digest([reconciliation_id, pid])
            if db.get(ReconciliationAudit, audit_id):
                applied.append(pid)
                continue
            p = items[pid]
            if not p['actionable']:
                raise HTTPException(409, 'La propuesta requiere resolver identidad o unidades')
            data = p['proposed']
            row = locate(db, p['sale_key'], data) if p['sale_key'] else None
            if p['kind'] == 'UploadTankMeasurement':
                row = db.query(TankMeasurement).filter_by(tank_id=data['Tank'], measurement_time=datetime.fromisoformat(data['DateTime'])).first()
            if row:
                db.refresh(row, with_for_update=True)
            if snapshot(row) != p['before'] or (p['sale_key'] and unit_for(db, data['Pump']) != p['unit']):
                raise HTTPException(409, 'Los datos cambiaron; genere otra vista previa')
            if row is not None and isinstance(row, PumpTransaction):
                # Adjustment evidence is linked to the immutable historical record.
                result = {'adjustment_for_transaction': row.id, 'proposed': data, 'requires_payment_shift_review': True}
            elif isinstance(row, TankMeasurement):
                row.height, row.volume = data['ProductHeight'], data['ProductVolume']
                result = snapshot(row)
            elif isinstance(row, PendingTransaction):
                row.native_volume = data['Volume']
                row.volume = row.volume_liters = float(data['Volume']) * factor(p['unit'])
                row.amount = data['Amount']
                row.native_price = data.get('Price')
                row.price_per_liter = float(data['Price']) / factor(p['unit']) if data.get('Price') else None
                row.status = 'Review'
                result = snapshot(row)
            else:
                event = ingest(db, record.proposals['controller_id'], {'Type': p['kind'], 'Data': data}, source='reconciliation', commit=False)
                result = {'event_id': event.id, 'status': event.status, 'requires_payment_shift_review': True}
            db.add(ReconciliationAudit(id=audit_id, reconciliation_id=reconciliation_id, actor=actor_name, before=p['before'], after=result))
            applied.append(pid)
        db.commit()
    except Exception:
        db.rollback()
        raise
    return applied


def run_automatic_reconciliation_cycle(
    db: Session,
    client,
    *,
    force: bool = False,
    actor_name: str = "auto-reconciliation",
) -> dict:
    """Ejecuta conciliación automática usando el mismo motor seguro preview/apply."""
    cfg = get_reconciliation_config(db)
    if not force and cfg["mode"] != "automatic":
        return {"ran": False, "skipped": True, "reason": "manual_mode"}

    now = datetime.now()
    if not force and cfg["last_run_at"]:
        try:
            last_dt = datetime.fromisoformat(cfg["last_run_at"])
            if (now - last_dt).total_seconds() < cfg["interval_minutes"] * 60:
                return {"ran": False, "skipped": True, "reason": "interval_not_elapsed"}
        except ValueError:
            pass

    cid_row = db.get(SystemSetting, "pts2_controller_id")
    controller_id = (cid_row.value if cid_row and cid_row.value else "configured-controller")
    start_dt = now - timedelta(hours=cfg["lookback_hours"])
    stamp = now.isoformat(timespec="seconds")

    try:
        record, proposals = _build_preview_record(
            db,
            client,
            controller_id=controller_id,
            date_time_start=start_dt,
            date_time_end=now,
            pump_id=0,
        )
        actionable_ids = [p["id"] for p in proposals if p["actionable"]]
        applied = (
            _apply_proposals(db, record.id, actionable_ids, actor_name=actor_name)
            if actionable_ids
            else []
        )
        summary = {
            "ran": True,
            "ok": True,
            "at": stamp,
            "reconciliation_id": record.id,
            "controller_id": controller_id,
            "total_proposals": len(proposals),
            "actionable": len(actionable_ids),
            "applied": len(applied),
            "error": None,
        }
    except Exception as exc:
        logger.warning("Conciliación automática falló: %s", exc)
        summary = {
            "ran": True,
            "ok": False,
            "at": stamp,
            "total_proposals": 0,
            "actionable": 0,
            "applied": 0,
            "error": str(exc)[:400],
        }

    _upsert_setting(db, "reconciliation_last_run_at", stamp)
    _upsert_setting(db, "reconciliation_last_summary", json.dumps(summary, ensure_ascii=False))
    db.commit()
    return summary


@router.post('/sync/reconciliation/preview')
def preview(body: PreviewInput, request: Request, db: Session = Depends(get_db), client=Depends(get_pts2_client)):
    actor(request)
    if body.date_time_start >= body.date_time_end:
        raise HTTPException(422, 'El inicio debe ser anterior al fin')
    record, proposals = _build_preview_record(
        db,
        client,
        controller_id=body.controller_id,
        date_time_start=body.date_time_start,
        date_time_end=body.date_time_end,
        pump_id=body.pump_id,
    )
    return {'data': {'id': record.id, 'proposals': proposals}}


@router.post('/sync/reconciliation/{reconciliation_id}/apply')
def apply(reconciliation_id: str, body: ApplyInput, request: Request, db: Session = Depends(get_db)):
    who = actor(request)
    applied = _apply_proposals(db, reconciliation_id, body.proposal_ids, actor_name=who)
    return {'data': {'applied': applied}}


@router.post('/sync/reconciliation/run-auto')
def run_auto_now(request: Request, db: Session = Depends(get_db), client=Depends(get_pts2_client)):
    who = actor(request)
    summary = run_automatic_reconciliation_cycle(db, client, force=True, actor_name=who)
    return {'data': summary}


@router.get('/sync/reconciliation/events')
def events(request: Request, db: Session = Depends(get_db)):
    actor(request)
    rows = db.query(ControllerEvent).filter((ControllerEvent.status == 'Review') | (ControllerEvent.close_state == 'Pending')).order_by(ControllerEvent.created_at.desc()).limit(200).all()
    return {'data': [snapshot(row) for row in rows]}
