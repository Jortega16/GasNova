"""Contract and failure regression tests; no physical controller connections."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from types import SimpleNamespace
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from pts2_api.database import Base
from pts2_api.models import DeviceUnit, PendingTransaction, ControllerEvent, TankMeasurement
from pts2_api.ingestion import ingest, retry_closures, GALLON_US
from pts2_api.routers.websocket import handle_packet
from pts2_api.price_service import apply_grade_price
from pts2_sdk import PTS2Client
from pts2_sdk.exceptions import PTS2ProtocolError, PTS2ValidationError


@pytest.fixture
def engine(tmp_path):
    engine = create_engine('sqlite:///' + str(tmp_path / 'test.db'))
    Base.metadata.create_all(engine)
    with Session(engine) as db:
        db.add_all([DeviceUnit(pump_id=1, native_unit='L'), DeviceUnit(pump_id=2, native_unit='galUS')])
        db.commit()
    yield engine
    engine.dispose()


def packet(**changes):
    data = dict(Pump=1, Nozzle=1, Transaction=42, DateTime='2026-10-16T10:00:00', Volume=10.0, Amount=40.0, Price=4.0)
    data.update(changes)
    return {'Id': 1, 'Type': 'UploadPumpTransaction', 'Data': data}


def test_final_values_without_live_status_and_replay(engine):
    with Session(engine) as db:
        first = ingest(db, 'PTS-A', packet())
        ingest(db, 'PTS-A', dict(packet(), Id=987))
        row = db.query(PendingTransaction).one()
        assert (row.volume, row.amount, row.native_volume) == (10, 40, 10)
        assert first.status == 'Persisted'
        assert row.shift_id is None and row.status == 'Review'
        assert db.query(ControllerEvent).count() == 1


def test_identity_distinguishes_pumps_and_number_reuse(engine):
    with Session(engine) as db:
        for values in ({}, {'Pump': 2}, {'DateTime': '2026-10-17T10:00:00'}):
            ingest(db, 'PTS-A', packet(**values))
        assert db.query(PendingTransaction).count() == 3


def test_concurrent_replay(engine):
    def deliver(_):
        with Session(engine) as db:
            return ingest(db, 'PTS-A', packet()).status
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(deliver, range(6)))
    with Session(engine) as db:
        assert db.query(PendingTransaction).count() == db.query(ControllerEvent).count() == 1


def test_units_and_unknown_preserve_raw(engine):
    with Session(engine) as db:
        ingest(db, 'PTS-A', packet(Pump=2))
        row = db.query(PendingTransaction).one()
        assert row.volume_liters == pytest.approx(10 * GALLON_US)
        assert row.price_per_liter == pytest.approx(4 / GALLON_US)
        assert row.amount == 40
        event = ingest(db, 'PTS-A', packet(Pump=3))
        assert event.status == 'Review' and event.payload['Volume'] == 10
        assert db.query(PendingTransaction).count() == 1


def test_missing_identity_is_durable_review(engine):
    with Session(engine) as db:
        event = ingest(db, 'PTS-A', packet(DateTime=None))
        assert event.status == 'Review'
        assert db.query(PendingTransaction).count() == 0


def test_commit_failure_never_acknowledges(engine, monkeypatch):
    with Session(engine) as db:
        monkeypatch.setattr(db, 'commit', lambda: (_ for _ in ()).throw(RuntimeError('disk full')))
        result = asyncio.run(handle_packet(packet(), SimpleNamespace(state=SimpleNamespace(pump_auth_shifts={})), db))
        assert result['Packets'][0]['Error'] is True
    with Session(engine) as db:
        assert db.query(PendingTransaction).count() == db.query(ControllerEvent).count() == 0


def test_tank_documented_fields(engine):
    with Session(engine) as db:
        p = {'Type': 'UploadTankMeasurement', 'Data': {'Tank': 7, 'DateTime': '2026-10-16T10:00:00', 'ProductHeight': 123.1, 'ProductVolume': 2500}}
        ingest(db, 'PTS-A', p)
        ingest(db, 'PTS-A', p)
        row = db.query(TankMeasurement).one()
        assert (row.height, row.volume, row.probe_id) == (123.1, 2500, 7)


def test_old_event_never_closes_new_sale(engine):
    calls = []
    pumps = SimpleNamespace(get_status=lambda _: SimpleNamespace(status='PumpEndOfTransactionStatus', transaction=43), close_transaction=lambda *a: calls.append(a))
    with Session(engine) as db:
        ingest(db, 'PTS-A', packet())
        retry_closures(db, SimpleNamespace(pumps=pumps))
        assert not calls and db.query(ControllerEvent).one().close_state == 'Obsolete'


def test_close_failure_is_durable_and_retried(engine):
    calls = []
    def close(*args):
        calls.append(args)
        if len(calls) == 1:
            raise TimeoutError()
    pumps = SimpleNamespace(get_status=lambda _: SimpleNamespace(status='PumpEndOfTransactionStatus', transaction=42),
                            get_transaction_information=lambda _: SimpleNamespace(to_dict=lambda: packet()['Data']), close_transaction=close)
    with Session(engine) as db:
        ingest(db, 'PTS-A', packet())
        retry_closures(db, SimpleNamespace(pumps=pumps))
        assert db.query(ControllerEvent).one().close_state == 'Pending'
    with Session(engine) as db:
        retry_closures(db, SimpleNamespace(pumps=pumps))
        assert db.query(ControllerEvent).one().close_state == 'Closed'


class Transport:
    def __init__(self): self.sent = []
    def post(self, payload):
        self.sent.append(payload)
        return {'Protocol': 'jsonPTS', 'Packets': [dict(Id=p['Id'], Type=p['Type'], Message='OK', Error=False) for p in payload['Packets']]}


def test_sdk_wire_contracts():
    t = Transport(); client = PTS2Client(host='unused', transport=t)
    client.tanks.get_tank_volume_for_height(3, 100)
    assert t.sent[-1]['Packets'][0]['Data'] == {'Probe': 3, 'Height': 100}
    with pytest.raises(PTS2ValidationError): client.tanks.get_tank_volume_for_height(3, 100.5)
    client.configuration.set_parameter(device='Pump', number=1, address=2, value='A0', mask='FF')
    assert t.sent[-1]['Packets'][0]['Data'] == {'Device': 'Pump', 'Number': 1, 'Address': 2, 'Value': 'A0', 'Mask': 'FF'}
    client.configuration.restore_configuration()
    assert 'Data' not in t.sent[-1]['Packets'][0]
    with pytest.raises(PTS2ValidationError): client.pumps.set_prices(1, [{'Nozzle': 1, 'Price': 2}])
    with pytest.raises(PTS2ValidationError): client.pumps.close_transaction(1, 0)


def test_sdk_rejects_wrong_correlation():
    t = Transport()
    t.post = lambda _: {'Protocol': 'jsonPTS', 'Packets': [{'Id': 999, 'Type': 'DateTime'}]}
    with pytest.raises(PTS2ProtocolError): PTS2Client(host='unused', transport=t).get_datetime()


def test_network_roundtrip():
    from pts2_sdk.models.configuration import NetworkSettings
    raw = {'IpAddress': [192, 168, 1, 2], 'NetMask': [255, 255, 255, 0], 'Gateway': [192, 168, 1, 1]}
    assert NetworkSettings.model_validate(raw).to_dict() == raw


def test_prices_preserve_other_grades_and_nozzles(engine):
    from tests.api.test_api import FakeClient
    client = FakeClient()
    # Same-unit grade mappings are required by the controller global price.
    with Session(engine) as db:
        db.get(DeviceUnit, 2).native_unit = 'L'; db.commit()
        result = apply_grade_price(client, db, 1, 5)
        assert all(x['status'] == 'Applied' for x in result.values())
        assert client.grade_prices == [{'FuelGradeId': 1, 'Price': 5}, {'FuelGradeId': 2, 'Price': 4.5}]
        assert client.pumps.prices[1] == [5, 4.5, 4.2]


def test_preview_apply_idempotent_and_stale(engine):
    from pts2_api.routers.reconciliation import preview, apply, PreviewInput, ApplyInput
    from pts2_api.models import ReconciliationAudit
    from fastapi import HTTPException
    request = SimpleNamespace(state=SimpleNamespace(user={'username': 'manager', 'role': 'Manager'}))
    remote = SimpleNamespace(request_data=lambda kind, _: [packet()['Data']] if kind == 'ReportGetPumpTransactions' else [])
    body = PreviewInput(controller_id='PTS-A', date_time_start='2026-10-15T00:00:00', date_time_end='2026-10-17T00:00:00')
    with Session(engine) as db:
        result = preview(body, request, db, remote)['data']
        assert db.query(PendingTransaction).count() == 0
        selection = ApplyInput(proposal_ids=[result['proposals'][0]['id']])
        apply(result['id'], selection, request, db)
        apply(result['id'], selection, request, db)
        assert db.query(PendingTransaction).count() == 1
        assert db.query(ReconciliationAudit).count() == 1
        assert db.query(PendingTransaction).one().status == 'Review'
        changed_remote = SimpleNamespace(request_data=lambda kind, _: [packet(Volume=12)['Data']] if kind == 'ReportGetPumpTransactions' else [])
        result = preview(body, request, db, changed_remote)['data']
        row = db.query(PendingTransaction).one(); row.amount = 99; db.commit()
        with pytest.raises(HTTPException) as error:
            apply(result['id'], ApplyInput(proposal_ids=[result['proposals'][0]['id']]), request, db)
        assert error.value.status_code == 409


def test_reconciliation_never_rewrites_completed_ledger(engine):
    from pts2_api.routers.reconciliation import preview, apply, PreviewInput, ApplyInput
    from pts2_api.models import PumpTransaction, ReconciliationAudit
    from pts2_api.ingestion import sale_identity
    request = SimpleNamespace(state=SimpleNamespace(user={'username': 'manager', 'role': 'Manager'}))
    remote = SimpleNamespace(request_data=lambda kind, _: [packet()['Data']] if kind == 'ReportGetPumpTransactions' else [])
    with Session(engine) as db:
        row = PumpTransaction(pump_id=1, transaction_id=42, sale_key=sale_identity('PTS-A', packet()['Data']), volume=8, amount=32, shift_id='closed-shift')
        db.add(row); db.commit()
        result = preview(PreviewInput(controller_id='PTS-A', date_time_start='2026-10-15T00:00:00', date_time_end='2026-10-17T00:00:00'), request, db, remote)['data']
        apply(result['id'], ApplyInput(proposal_ids=[result['proposals'][0]['id']]), request, db)
        db.refresh(row)
        assert row.volume == 8 and row.amount == 32
        assert db.query(ReconciliationAudit).one().after['adjustment_for_transaction'] == row.id


def test_calibration_pagination_and_probe_discovery():
    calls = []
    def request(kind, data=None):
        calls.append((kind, data))
        if kind == 'ProbeGetTankCalibrationChartTotalRecordsNumber': return {'TotalNumber': 101}
        if kind == 'ProbeGetTankCalibrationChartRecordsList': return [{'Probe': 7, 'Records': [{'Height': i, 'Volume': i * 10} for i in range(data['StartNumber'], data['StartNumber'] + data['TotalNumber'])]}]
        if kind == 'GetProbesConfiguration': return {'Probes': [{'Id': 7}]}
        if kind == 'ProbeGetMeasurements': return {'Probe': 7, 'ProductHeight': 120, 'ProductVolume': 1500}
    from pts2_sdk.tanks import TanksAPI
    from pts2_sdk.probes import ProbesAPI
    client = SimpleNamespace(request_data=request)
    assert len(TanksAPI(client).get_calibration_chart(7)) == 101
    assert calls[2][1]['StartNumber'] == 101
    assert ProbesAPI(client).get_all_measurements()[0].product_level == 120


def test_additive_migration_preserves_legacy_data(tmp_path):
    import importlib.util
    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    from pathlib import Path
    from sqlalchemy import text, inspect
    migration = Path(__file__).parents[1] / 'alembic/versions/007_reliable_events.py'
    spec = importlib.util.spec_from_file_location('revision007', migration)
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    engine = create_engine('sqlite:///' + str(tmp_path / 'legacy.db'))
    with engine.begin() as conn:
        for table in ('pump_transactions', 'pending_transactions'):
            conn.execute(text(f'CREATE TABLE {table} (id INTEGER PRIMARY KEY, volume FLOAT)'))
            conn.execute(text(f'INSERT INTO {table} (id,volume) VALUES (1,123.5)'))
        conn.execute(text('CREATE TABLE scheduled_prices (id VARCHAR PRIMARY KEY)'))
        with Operations.context(MigrationContext.configure(conn)):
            module.upgrade(); module.upgrade()
        assert conn.execute(text('SELECT volume, native_unit FROM pump_transactions')).one() == (123.5, None)
        assert 'controller_events' in inspect(conn).get_table_names()


def test_http_and_websocket_share_idempotency(engine, monkeypatch):
    from sqlalchemy.orm import sessionmaker
    from fastapi.testclient import TestClient
    from pts2_api.main import create_app
    from pts2_api.routers import pts_push, websocket
    sessions = sessionmaker(bind=engine)
    monkeypatch.setattr(pts_push, 'SessionLocal', sessions)
    monkeypatch.setattr(websocket, 'SessionLocal', sessions)
    app = create_app()
    app.state.pump_auth_shifts = {}
    client = TestClient(app)
    payload = {'Protocol': 'jsonPTS', 'PtsId': 'PTS-A', 'Packets': [packet()]}
    assert client.post('/pts-push', json=payload).json()['Packets'][0]['Message'] == 'OK'
    with client.websocket_connect('/ptsWebSocket') as socket:
        socket.send_json(payload)
        assert socket.receive_json()['Packets'][0]['Message'] == 'OK'
    with sessions() as db:
        assert db.query(PendingTransaction).count() == db.query(ControllerEvent).count() == 1


def test_price_partial_then_recovers_without_rewriting_verified_prices(engine):
    from tests.api.test_api import FakeClient
    fake = FakeClient()
    read = fake.pumps.get_prices
    offline = [True]
    def get_prices(pump):
        if pump == 2 and offline[0]: raise TimeoutError('offline')
        return read(pump)
    fake.pumps.get_prices = get_prices
    with Session(engine) as db:
        db.get(DeviceUnit, 2).native_unit = 'L'; db.commit()
        first = apply_grade_price(fake, db, 1, 5)
        assert first['1']['status'] == 'Applied' and first['2']['status'] == 'Partial'
        offline[0] = False
        second = apply_grade_price(fake, db, 1, 5)
        assert second['2']['status'] == 'Applied'
        assert len([call for call in fake.pumps.calls if call[0] == 'set_prices' and call[1] == 1]) == 1


def test_authorization_survives_restart(engine):
    from pts2_api.ingestion import remember_authorization
    with Session(engine) as db:
        remember_authorization(db, SimpleNamespace(get_datetime=lambda: {'DateTime': '2026-10-16T09:59:00'}), 1, 'SHIFT-A')
    with Session(engine) as db:
        ingest(db, 'PTS-A', packet(DateTimeStart='2026-10-16T09:59:30'))
        row = db.query(PendingTransaction).one()
        assert row.shift_id == 'SHIFT-A' and row.status == 'Pending'


def test_offline_close_remains_pending_then_recovers(engine):
    calls = []
    state = ['PumpOfflineStatus']
    pumps = SimpleNamespace(
        get_status=lambda _: SimpleNamespace(status=state[0], transaction=42),
        get_transaction_information=lambda _: SimpleNamespace(to_dict=lambda: packet()['Data']),
        close_transaction=lambda *args: calls.append(args))
    with Session(engine) as db:
        event = ingest(db, 'PTS-A', packet())
        retry_closures(db, SimpleNamespace(pumps=pumps))
        assert event.close_state == 'Pending' and not calls
        state[0] = 'PumpEndOfTransactionStatus'
        retry_closures(db, SimpleNamespace(pumps=pumps))
        assert event.close_state == 'Closed' and len(calls) == 1


def test_totals_ignore_wrong_nozzle():
    from pts2_sdk.models.packets import Packet
    from pts2_sdk.pumps import PumpsAPI
    replies = iter([Packet(Id=1, Type='PumpGetTotals', Message='OK'),
                    Packet(Id=2, Type='PumpTotals', Data={'Pump': 1, 'Nozzle': 2, 'Volume': 999}),
                    Packet(Id=3, Type='PumpTotals', Data={'Pump': 1, 'Nozzle': 1, 'Volume': 100})])
    fake = SimpleNamespace(request=lambda *args: next(replies))
    assert PumpsAPI(fake).get_totals(1, nozzle=1, poll_interval=0).volume == 100


def test_dashboard_cannot_consume_pending_totals():
    import threading
    from concurrent.futures import ThreadPoolExecutor
    started, release, dashboard_started = threading.Event(), threading.Event(), threading.Event()
    calls = []
    class FakeTransport:
        def post(self, payload):
            p = payload['Packets'][0]
            calls.append(p['Type'])
            if p['Type'] == 'PumpGetTotals':
                started.set()
                assert release.wait(3)
                reply = dict(Id=p['Id'], Type=p['Type'], Message='OK')
            else:
                reply = dict(Id=p['Id'], Type='PumpTotals', Data={'Pump': 1, 'Nozzle': 1, 'Volume': 100})
            return {'Protocol': 'jsonPTS', 'Packets': [reply]}
    first = PTS2Client(host='test-controller', transport=FakeTransport())
    second = PTS2Client(host='test-controller', transport=FakeTransport())
    def dashboard():
        dashboard_started.set()
        return second.pumps.get_status(1)
    with ThreadPoolExecutor(max_workers=2) as pool:
        totals = pool.submit(first.pumps.get_totals, 1, nozzle=1)
        assert started.wait(3)
        status = pool.submit(dashboard)
        assert dashboard_started.wait(3)
        try:
            assert calls == ['PumpGetTotals']
        finally:
            release.set()
        assert totals.result(timeout=3).volume == 100
        status.result(timeout=3)
    assert calls == ['PumpGetTotals', 'PumpGetStatus', 'PumpGetStatus']
