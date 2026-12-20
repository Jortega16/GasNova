"""Durable jsonPTS ingestion. Transport acknowledgement follows the database commit."""
from __future__ import annotations

import hashlib
import json
import math
from datetime import datetime
from sqlalchemy.exc import IntegrityError
from .models import ControllerEvent, DeviceUnit, PendingTransaction, PumpTransaction, TankMeasurement, PumpAuthorization, SystemSetting, InTankDelivery, SystemAlert

GALLON_US = 3.785411784


def controller_identity(db, advertised=None):
    row = db.get(SystemSetting, 'pts2_controller_id')
    if advertised and advertised != 'configured-controller':
        if row and row.value != advertised:
            raise ValueError('El evento pertenece a otro controlador')
        return advertised
    return row.value if row else 'configured-controller'


def remember_authorization(db, client, pump, shift_id):
    stamp = client.get_datetime()['DateTime']
    row = db.get(PumpAuthorization, pump)
    if not row:
        row = PumpAuthorization(pump_id=pump)
        db.add(row)
    row.shift_id, row.authorized_at = shift_id, datetime.fromisoformat(stamp)
    db.commit()


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':'), default=str).encode()).hexdigest()


def factor(unit):
    if unit not in ('L', 'galUS'):
        raise ValueError('Unidad nativa pendiente de confirmar')
    return GALLON_US if unit == 'galUS' else 1.0


def sale_identity(controller, data):
    try:
        pump = int(data['Pump'])
        number = int(data['Transaction'])
        ended = datetime.fromisoformat(data['DateTime'])
        if not controller or not 1 <= pump <= 100 or not 1 <= number <= 65535:
            return None
        return digest([controller, pump, number, ended.isoformat(timespec='seconds')])
    except (KeyError, TypeError, ValueError):
        return None


def unit_for(db, pump):
    row = db.get(DeviceUnit, int(pump))
    return row.native_unit if row else None


def ingest(db, controller, packet, *, shift_id=None, source='push', commit=True, _retry=False):
    """One transaction contains the immutable payload, business record and close job.

    Review events are durably accepted, but are never treated as chargeable sales.
    commit=False is reserved for reconciliation's larger atomic transaction.
    """
    controller = controller_identity(db, controller)
    data = packet.get('Data') or {}
    kind = packet.get('Type', 'Unknown')
    event_id = digest([controller, kind, data])
    event = db.get(ControllerEvent, event_id)
    if event and not (source == "reconciliation" and event.status == "Review"):
        return event
    key = sale_identity(controller, data) if kind == 'UploadPumpTransaction' else None
    event = event or ControllerEvent(id=event_id, controller_id=controller, event_type=kind,
                            payload=data, status='Review', sale_key=key)
    db.add(event)
    with db.no_autoflush:
        if kind == 'UploadPumpTransaction':
            reason = None
            try:
                volume, amount = float(data['Volume']), float(data['Amount'])
                price = float(data.get('Price') or 0)
                nozzle = int(data['Nozzle'])
                if not all(math.isfinite(v) for v in (volume, amount, price)) or volume <= 0 or amount <= 0 or not 1 <= nozzle <= 6:
                    reason = 'Venta sin valores positivos válidos o manguera inválida'
            except (KeyError, ValueError, TypeError):
                reason = 'Venta incompleta'
            unit = unit_for(db, data['Pump']) if key else None
            reason = reason or ('Identidad incompleta' if not key else None)
            reason = reason or ('Unidad nativa sin confirmar' if not unit else None)
            event.reason = reason
            if not reason:
                existing = db.query(PendingTransaction).filter_by(sale_key=key).first() or db.query(PumpTransaction).filter_by(sale_key=key).first()
                if existing:
                    if existing.native_volume != volume or existing.amount != amount:
                        event.reason = 'Valores finales diferentes para la misma venta; conciliar'
                    else:
                        event.status = 'Duplicate'
                else:
                    conversion = factor(unit)
                    authorization = db.get(PumpAuthorization, int(data['Pump']))
                    if authorization and data.get('DateTimeStart'):
                        start = datetime.fromisoformat(data['DateTimeStart'])
                        if start >= authorization.authorized_at:
                            shift_id = authorization.shift_id
                    pending = PendingTransaction(
                        trx_id='PTS-' + key[:40], sale_key=key, controller_id=controller,
                        pump_id=int(data['Pump']), nozzle=nozzle, pts_transaction_id=str(data['Transaction']),
                        native_unit=unit, native_volume=volume, native_price=price or None,
                        volume_liters=volume * conversion, price_per_liter=price / conversion if price else None,
                        volume=volume * conversion, amount=amount,
                        fuel_type=data.get('FuelGradeName') or 'Unknown', raw_payload=data,
                        shift_id=shift_id, completed_at=datetime.fromisoformat(data['DateTime']),
                        started_at=datetime.fromisoformat(data['DateTimeStart']) if data.get('DateTimeStart') else None,
                        status='Pending' if shift_id else 'Review',
                    )
                    db.add(pending)
                    if authorization and shift_id == authorization.shift_id:
                        db.delete(authorization)
                    event.status = 'Persisted'
                    event.close_state = 'Pending' if source in ('push', 'capture') else None
        elif kind == 'UploadTankMeasurement':
            try:
                tank = int(data['Tank'])
                measured = datetime.fromisoformat(data['DateTime'])
                height, volume = data.get('ProductHeight'), data.get('ProductVolume')
                if not 1 <= tank <= 20 or height is None or volume is None:
                    raise ValueError('Medición incompleta')
                db.add(TankMeasurement(tank_id=tank, probe_id=tank, height=float(height), volume=float(volume),
                                       temperature=data.get('Temperature'), product_code=str(data.get('FuelGradeId', '')),
                                       measurement_time=measured))
                event.status = 'Persisted'
            except (KeyError, TypeError, ValueError):
                event.reason = 'Medición incompleta; conciliar con SD'
        elif kind == 'UploadAlertRecord':
            try:
                db.add(SystemAlert(alert_code=int(data['Code']), alert_type=data['DeviceType'],
                    device_id=data['DeviceNumber'], description=f"{data['DeviceType']} #{data['DeviceNumber']} — {data['State']}",
                    alert_time=datetime.fromisoformat(data['DateTime']), resolved=data['State'] == 'Finished'))
                event.status = 'Persisted'
            except (KeyError, TypeError, ValueError):
                event.reason = 'Alerta incompleta'
        elif kind == 'UploadInTankDelivery':
            try:
                db.add(InTankDelivery(tank_id=data['Tank'], delivery_date=datetime.fromisoformat(data['EndValues']['DateTime']),
                    volume=data['AbsoluteValues']['ProductVolume'], product_code=str(data.get('FuelGradeId', '')),
                    notes='Evento jsonPTS ' + event_id))
                event.status = 'Persisted'
            except (KeyError, TypeError, ValueError):
                event.reason = 'Recepción de combustible incompleta'
        else:
            event.reason = 'Evento conservado para revisión' 
    if commit:
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            existing = db.get(ControllerEvent, event_id)
            if existing:
                return existing
            # Another transport committed the same sale with a different payload.
            if _retry:
                raise
            return ingest(db, controller, packet, shift_id=shift_id, source=source, _retry=True)
    else:
        db.flush()
    return event


def retry_closures(db, client):
    """Verify the current sale identity before closing; retain failures for retry."""
    for event in db.query(ControllerEvent).filter_by(close_state='Pending').all():
        data = event.payload
        try:
            status = client.pumps.get_status(data['Pump'])
            if status.status != 'PumpEndOfTransactionStatus':
                continue
            if status.transaction != data['Transaction']:
                event.close_state = 'Obsolete'
            else:
                current = client.pumps.get_transaction_information(data['Pump']).to_dict()
                identity = sale_identity(event.controller_id, current)
                if identity is None:
                    continue
                if identity != event.sale_key:
                    event.close_state = 'Obsolete'
                else:
                    client.pumps.close_transaction(data['Pump'], data['Transaction'])
                    event.close_state = 'Closed'
            event.close_error = None
        except Exception as exc:
            event.close_error = str(exc)[:500]
        db.commit()
