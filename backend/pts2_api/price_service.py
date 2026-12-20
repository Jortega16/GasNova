"""Read/modify/write/verify pricing. Prices at the API boundary are per liter."""
import threading
from contextlib import contextmanager
from sqlalchemy import text
from .ingestion import factor, unit_for

_lock = threading.RLock()


@contextmanager
def price_lock(db):
    with _lock:
        if db.bind.dialect.name == 'postgresql':
            db.execute(text('SELECT pg_advisory_xact_lock(712204)'))
        yield


def set_nozzle_prices(client, db, pump_id, changes):
    conversion = factor(unit_for(db, pump_id))
    with price_lock(db):
        before = client.pumps.get_prices(pump_id)['NozzlePrices']
        desired = list(before)
        for nozzle, per_liter in changes.items():
            if not 1 <= nozzle <= len(desired):
                raise ValueError('Manguera no configurada')
            desired[nozzle - 1] = round(per_liter * conversion, 3)
        if desired != before:
            client.pumps.set_prices(pump_id, desired)
        actual = client.pumps.get_prices(pump_id)['NozzlePrices']
        if actual != desired:
            raise ValueError('Precio enviado no coincide con lectura de verificación')
        return {'Pump': pump_id, 'NozzlePrices': [p / conversion for p in actual], 'unit': 'L'}


def apply_grade_price(client, db, grade_id, per_liter):
    with price_lock(db):
        mappings = (client.request_data('GetPumpNozzlesConfiguration') or {}).get('PumpNozzles', [])
        targets = [(int(p['PumpId']), i + 1) for p in mappings for i, grade in enumerate(p.get('FuelGradeIds', [])) if grade == grade_id]
        if not targets:
            raise ValueError('No hay mangueras configuradas para este combustible')
        conversions = {factor(unit_for(db, pump)) for pump, _ in targets}
        # A single controller fuel-grade price has no per-pump unit. Mixed-unit
        # mappings cannot safely share one global grade price.
        if len(conversions) != 1:
            raise ValueError('Un mismo grado no puede compartir precio global entre bombas L y galUS; separar grados')
        native_price = round(per_liter * conversions.pop(), 3)
        prices = (client.request_data('GetFuelGradesPrices') or {}).get('FuelGradesPrices', [])
        if not prices or not any(p['FuelGradeId'] == grade_id for p in prices):
            raise ValueError('No se pudo leer el conjunto completo de precios')
        desired = [dict(p, Price=native_price) if p['FuelGradeId'] == grade_id else dict(p) for p in prices]
        if desired != prices:
            client.request_data('SetFuelGradesPrices', {'FuelGradesPrices': desired})
        actual = (client.request_data('GetFuelGradesPrices') or {}).get('FuelGradesPrices', [])
        if {p['FuelGradeId']: p['Price'] for p in actual} != {p['FuelGradeId']: p['Price'] for p in desired}:
            raise ValueError('La verificación de precios globales falló')
        results = {}
        for pump in sorted({p for p, _ in targets}):
            try:
                set_nozzle_prices(client, db, pump, {n: per_liter for p, n in targets if p == pump})
                results[str(pump)] = {'status': 'Applied'}
            except Exception as exc:
                results[str(pump)] = {'status': 'Partial', 'error': str(exc)}
        return results
