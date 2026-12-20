"""Explicit preview/apply workflow. Never rewrites closed ledgers silently."""
from datetime import datetime
from typing import Literal
from uuid import uuid4
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session
from ..database import get_db
from ..dependencies import get_pts2_client
from ..models import (DeviceUnit, ControllerEvent, PendingTransaction, PumpTransaction,
                      Reconciliation, ReconciliationAudit, TankMeasurement)
from ..ingestion import digest, ingest, sale_identity, unit_for, factor

router = APIRouter(tags=['reconciliation'])


def actor(request):
    user = getattr(request.state, 'user', {})
    if user.get('role') not in ('Admin', 'Manager'):
        raise HTTPException(403, 'Se requiere Admin o Manager')
    return user['username']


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


@router.post('/sync/reconciliation/preview')
def preview(body: PreviewInput, request: Request, db: Session = Depends(get_db), client=Depends(get_pts2_client)):
    actor(request)
    if body.date_time_start >= body.date_time_end:
        raise HTTPException(422, 'El inicio debe ser anterior al fin')
    filters = {'DateTimeStart': body.date_time_start.strftime('%Y-%m-%dT%H:%M:%S'),
               'DateTimeEnd': body.date_time_end.strftime('%Y-%m-%dT%H:%M:%S')}
    records = client.request_data('ReportGetPumpTransactions', dict(filters, Pump=body.pump_id))
    if isinstance(records, dict):
        records = records.get('Transactions', records.get('Records', []))
    evidence = [('UploadPumpTransaction', data, 'SD') for data in records]
    measurements = client.request_data('ReportGetTankMeasurements', dict(filters, Tank=0))
    if isinstance(measurements, dict):
        measurements = measurements.get('Measurements', measurements.get('Records', []))
    evidence.extend(('UploadTankMeasurement', data, 'SD') for data in measurements)
    for event in db.query(ControllerEvent).filter_by(controller_id=body.controller_id, status='Review').all():
        try:
            stamp = datetime.fromisoformat(event.payload['DateTime'])
            if not body.date_time_start <= stamp <= body.date_time_end:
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
        key = sale_identity(body.controller_id, data) if kind == 'UploadPumpTransaction' else None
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
    record = Reconciliation(id=str(uuid4()), proposals={'controller_id': body.controller_id, 'items': proposals})
    db.add(record)
    db.commit()
    return {'data': {'id': record.id, 'proposals': proposals}}


@router.post('/sync/reconciliation/{reconciliation_id}/apply')
def apply(reconciliation_id: str, body: ApplyInput, request: Request, db: Session = Depends(get_db)):
    who = actor(request)
    record = db.query(Reconciliation).filter_by(id=reconciliation_id).with_for_update().first()
    if not record:
        raise HTTPException(404, 'Conciliación inexistente')
    items = {p['id']: p for p in record.proposals['items']}
    if not set(body.proposal_ids) <= items.keys():
        raise HTTPException(422, 'Selección ajena a la vista previa')
    applied = []
    try:
        for pid in dict.fromkeys(body.proposal_ids):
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
                event_id = digest([record.proposals['controller_id'], p['kind'], data])
                prior = db.get(ControllerEvent, event_id)
                event = ingest(db, record.proposals['controller_id'], {'Type': p['kind'], 'Data': data}, source='reconciliation', commit=False)
                result = {'event_id': event.id, 'status': event.status, 'requires_payment_shift_review': True}
            db.add(ReconciliationAudit(id=audit_id, reconciliation_id=reconciliation_id, actor=who, before=p['before'], after=result))
            applied.append(pid)
        db.commit()
    except Exception:
        db.rollback()
        raise
    return {'data': {'applied': applied}}


@router.get('/sync/reconciliation/events')
def events(request: Request, db: Session = Depends(get_db)):
    actor(request)
    rows = db.query(ControllerEvent).filter((ControllerEvent.status == 'Review') | (ControllerEvent.close_state == 'Pending')).order_by(ControllerEvent.created_at.desc()).limit(200).all()
    return {'data': [snapshot(row) for row in rows]}
