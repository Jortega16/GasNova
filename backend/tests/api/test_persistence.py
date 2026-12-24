import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from pts2_api.database import Base, get_db
# Import models to register SQLAlchemy tables
from pts2_api import models
from pts2_api.main import create_app
from pts2_api.dependencies import get_pts2_client
from tests.api.test_api import FakeClient
from pts2_api.models import PendingTransaction, PumpTransaction, ShiftClosure, PumpEventLog

# SQLite test database with StaticPool to keep connection alive
SQLALCHEMY_DATABASE_URL = "sqlite:///:memory:"

engine = create_engine(
    SQLALCHEMY_DATABASE_URL,
    connect_args={"check_same_thread": False},
    poolclass=StaticPool,
)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def override_get_db():
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()


@pytest.fixture(name="client")
def client_fixture():
    # Create the tables in the test database
    Base.metadata.create_all(bind=engine)

    # Seed baseline data directly into the TEST engine. El lifespan de la app
    # no toca la BD en modo test (GASNOVA_TESTING=1), así que los seeds deben
    # aplicarse aquí, sobre el mismo engine que sirve dependency_overrides.
    from pts2_api.routers.users import seed_initial_users_if_empty
    from pts2_api.routers.shifts import seed_initial_shift_if_empty
    session = TestingSessionLocal()
    from pts2_api.models import DeviceUnit
    session.add_all([DeviceUnit(pump_id=n, native_unit="L") for n in range(1, 5)])
    try:
        seed_initial_users_if_empty(session)
        seed_initial_shift_if_empty(session)
    finally:
        session.close()

    app = create_app()
    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_pts2_client] = lambda: FakeClient()

    with TestClient(app) as test_client:
        yield test_client

    # Drop the tables after testing
    Base.metadata.drop_all(bind=engine)


def test_postpay_authorize_calls_sdk(client):
    response = client.post("/pumps/1/postpay-authorize", json={"nozzle": 1})
    assert response.status_code == 200
    assert response.json()["ok"] is True
    assert response.json()["data"]["status"] == "Authorized"
    assert response.json()["data"]["mode"] == "Postpay"


def test_start_dispensing_returns_ok(client):
    response = client.post("/pumps/1/start-dispensing")
    assert response.status_code == 200
    assert response.json()["ok"] is True
    assert response.json()["data"]["pump_id"] == 1


def test_local_pump_configuration_supports_up_to_50_pumps(client):
    pumps = [
        {
            "pumpId": pump_id,
            "name": f"Cara {pump_id}",
            "nozzlesCount": 1,
            "nozzles": [
                {
                    "nozzle": 1,
                    "fuelGradeId": 1,
                    "fuelType": "Regular Unleaded",
                    "name": "Regular",
                }
            ],
        }
        for pump_id in range(1, 51)
    ]

    stored = client.put("/pumps/local-configuration", json={"pumps": pumps})
    assert stored.status_code == 200
    assert len(stored.json()["data"]) == 50

    overflow = client.put(
        "/pumps/local-configuration",
        json={"pumps": pumps + [{**pumps[-1], "pumpId": 51}]},
    )
    assert overflow.status_code == 422


def test_create_transaction_stores_in_db(client):
    payload = {
        "transaction_id": 999,
        "nozzle": 2,
        "volume": 25.5,
        "amount": 105.5,
        "unit_price": 4.13,
        "payment_type": "Cash",
        "status": "Completed"
    }
    response = client.post("/pumps/1/transactions", json=payload)
    assert response.status_code == 200
    assert response.json()["ok"] is True
    assert response.json()["data"]["transaction_id"] == 999
    assert "Completed" in response.json()["data"]["status"]


def test_pending_transaction_is_processed_into_completed_transaction(client):
    pending_payload = {
        "trx_id": "TRX-777",
        "nozzle": 1,
        "volume": 12.5,
        "amount": 50.0,
        "fuel_type": "Regular Unleaded",
        "pts_transaction_id": "PTS-777",
        "raw_payload": {"Transaction": 777, "FuelGradeName": "Regular Unleaded"},
        "station_code": "001",
        "pos_terminal_code": "POS-01",
    }
    response = client.post("/pumps/1/pending-transactions", json=pending_payload)
    assert response.status_code == 200
    assert response.json()["ok"] is True
    assert response.json()["data"]["created"] is True

    response = client.get("/pumps/pending-transactions")
    assert response.status_code == 200
    assert len(response.json()["data"]) == 1
    assert response.json()["data"][0]["trx_id"] == "TRX-777"

    response = client.post(
        "/pumps/1/pending-transactions/TRX-777/process",
        json={
            "payment_type": "Cash",
            "status": "Completed",
            "document_type": "Ticket",
            "document_number": "T-777",
            "payment_reference": "CASHBOX-1",
            "cashier_name": "Jane Cashier",
        },
    )
    assert response.status_code == 200
    data = response.json()["data"]
    assert data["created"] is True
    assert data["transaction_id"] == 777
    assert data["status"] == "Completed (Cash)"

    response = client.get("/pumps/pending-transactions")
    assert response.status_code == 200
    assert response.json()["data"] == []

    db = TestingSessionLocal()
    try:
        assert db.query(PendingTransaction).count() == 0
        completed = db.query(PumpTransaction).filter(PumpTransaction.transaction_id == 777).one()
        assert completed.pump_id == 1
        assert completed.amount == 50.0
        assert completed.unit_price == 4.0
        assert completed.source_pending_trx_id == "TRX-777"
        assert completed.document_type == "Ticket"
        assert completed.document_number == "T-777"
        assert completed.payment_reference == "CASHBOX-1"
        assert completed.cashier_name == "Jane Cashier"
        assert completed.station_code == "001"
        assert completed.pos_terminal_code == "POS-01"
        assert completed.raw_payload["Transaction"] == 777
    finally:
        db.close()


def test_processing_missing_pending_transaction_returns_404(client):
    response = client.post("/pumps/1/pending-transactions/TRX-404/process", json={})

    assert response.status_code == 404


def test_processing_review_pending_transaction_moves_to_active_shift_history(client):
    from pts2_api.ingestion import ingest
    from pts2_api.models import Shift

    db = TestingSessionLocal()
    try:
        active_shift = db.query(Shift).filter(Shift.status == "Active").first()
        assert active_shift is not None
        active_shift_id = active_shift.shift_id

        event = ingest(
            db,
            "PTS-TEST",
            {
                "Type": "UploadPumpTransaction",
                "Data": {
                    "Pump": 1,
                    "Nozzle": 1,
                    "Transaction": 555,
                    "DateTime": "2026-12-24T08:00:00",
                    "Volume": 12.5,
                    "Amount": 6250.0,
                    "Price": 500.0,
                },
            },
            source="reconciliation",
        )
        assert event.status == "Persisted"
        pending = db.query(PendingTransaction).filter_by(sale_key=event.sale_key).one()
        assert pending.status == "Review"
        assert pending.shift_id is None
        trx_id = pending.trx_id
    finally:
        db.close()

    res = client.post(
        f"/pumps/1/pending-transactions/{trx_id}/process",
        json={"payment_type": "Efectivo", "status": "Completed", "document_type": "Ticket"},
    )
    assert res.status_code == 200, res.text
    tx = res.json()["data"]
    assert tx["created"] is True
    assert tx["shift_id"] == active_shift_id
    assert tx["source_pending_trx_id"] == trx_id
    assert tx["payment_type"] == "Efectivo"

    assert client.get("/pumps/pending-transactions").json()["data"] == []

    # Idempotente si el POS vuelve a llamar /process sobre la misma transacción ya movida
    retry = client.post(
        f"/pumps/1/pending-transactions/{trx_id}/process",
        json={"payment_type": "Efectivo", "status": "Completed", "document_type": "Ticket"},
    )
    assert retry.status_code == 200, retry.text
    assert retry.json()["data"]["created"] is False

    history_res = client.get(f"/shifts/{active_shift_id}/transactions")
    assert history_res.status_code == 200, history_res.text
    rows = history_res.json()["data"]
    matched = [row for row in rows if row["id"] == trx_id]
    assert len(matched) == 1
    assert matched[0]["shift_id"] == active_shift_id
    assert matched[0]["shiftId"] == active_shift_id


def test_late_pending_write_does_not_recreate_completed_transaction(client):
    pending_payload = {
        "trx_id": "TRX-LATE",
        "nozzle": 1,
        "volume": 5.0,
        "amount": 20.0,
        "fuel_type": "Regular Unleaded",
    }
    response = client.post("/pumps/1/pending-transactions", json=pending_payload)
    assert response.status_code == 200
    assert response.json()["data"]["created"] is True

    response = client.post(
        "/pumps/1/pending-transactions/TRX-LATE/process",
        json={"payment_type": "Cash", "status": "Completed", "document_type": "Bajada"},
    )
    assert response.status_code == 200
    assert response.json()["data"]["created"] is True

    response = client.post("/pumps/1/pending-transactions", json=pending_payload)
    assert response.status_code == 200
    assert response.json()["data"]["created"] is False
    assert response.json()["data"]["status"] == "Completed"

    response = client.get("/pumps/pending-transactions")
    assert response.status_code == 200
    assert response.json()["data"] == []

    db = TestingSessionLocal()
    try:
        assert db.query(PendingTransaction).filter(PendingTransaction.trx_id == "TRX-LATE").count() == 0
        completed = db.query(PumpTransaction).filter(PumpTransaction.source_pending_trx_id == "TRX-LATE").one()
        assert completed.document_type == "Bajada"
    finally:
        db.close()


def test_delete_pending_transaction_moves_to_completed_as_bajada(client):
    pending_payload = {
        "trx_id": "TRX-BAJADA",
        "nozzle": 3,
        "volume": 9.5,
        "amount": 47.5,
        "fuel_type": "Diesel",
    }
    response = client.post("/pumps/2/pending-transactions", json=pending_payload)
    assert response.status_code == 200

    response = client.delete("/pumps/2/pending-transactions/TRX-BAJADA")
    assert response.status_code == 200
    data = response.json()["data"]
    assert data["created"] is True
    assert data["document_type"] == "Bajada"
    assert data["source_pending_trx_id"] == "TRX-BAJADA"

    db = TestingSessionLocal()
    try:
        assert db.query(PendingTransaction).filter(PendingTransaction.trx_id == "TRX-BAJADA").count() == 0
        completed = db.query(PumpTransaction).filter(PumpTransaction.source_pending_trx_id == "TRX-BAJADA").one()
        assert completed.document_type == "Bajada"
        assert completed.amount == 47.5
    finally:
        db.close()


def test_upload_pump_transaction_is_saved_as_pending_not_completed(client):
    from pts2_api.routers.websocket import handle_packet
    from pts2_api.live_state import live_state
    import asyncio

    class FakeWebSocket:
        def __init__(self):
            self.messages = []

        async def send_text(self, message):
            self.messages.append(message)

    db = TestingSessionLocal()
    ws = FakeWebSocket()
    try:
        # En la vida real, todo despacho real pasa por PumpFillingStatus antes de
        # llegar el UploadPumpTransaction final — así se distingue una venta real
        # de una manguera levantada/colgada que reenvía Volume/Amount de la trx
        # anterior (ver live_state.py: fill_seen / no_live_fill).
        live_state.reset_fill_cycle(1)
        live_state.update_pump(
            1,
            status_type="PumpFillingStatus",
            nozzle=1,
            nozzle_prices=None,
            volume=8.0,
            amount=32.0,
            transaction=888,
        )

        packet = {
            "Id": 1,
            "Type": "UploadPumpTransaction",
            "Data": {
                "Pump": 1,
                "Transaction": 888,
                "DateTime": "2026-10-16T10:00:00",
                "Nozzle": 1,
                "Volume": 8.0,
                "Amount": 32.0,
                "FuelGradeName": "Regular Unleaded",
            },
        }
        response = asyncio.run(handle_packet(packet, ws, db))

        pending = db.query(PendingTransaction).filter(PendingTransaction.pts_transaction_id == "888").one()
        assert pending.pump_id == 1
        assert pending.amount == 32.0
        assert pending.pts_transaction_id == "888"
        assert pending.raw_payload["FuelGradeName"] == "Regular Unleaded"
        assert pending.status == "Review"
        assert db.query(PumpTransaction).count() == 0
        from pts2_api.models import ControllerEvent
        event = db.query(ControllerEvent).one()
        assert event.payload["Amount"] == 32.0
        assert response["Packets"][0]["Message"] == "OK"
        assert response["Packets"][0]["Type"] == "UploadPumpTransaction"

    finally:
        db.close()


def test_ws_live_state_endpoint_accepts_connection(client):
    with client.websocket_connect("/ws/live-state"):
        pass


def test_live_broadcaster_notifies_connected_clients():
    import asyncio
    from pts2_api.live_broadcast import LiveBroadcaster

    class FakeWs:
        def __init__(self):
            self.accepted = False
            self.sent = []

        async def accept(self):
            self.accepted = True

        async def send_json(self, payload):
            self.sent.append(payload)

    async def run():
        broadcaster = LiveBroadcaster()
        ws = FakeWs()
        await broadcaster.connect(ws)
        await broadcaster.notify_changed("UploadStatus", pump_id=1)
        return ws

    ws = asyncio.run(run())
    assert ws.accepted is True
    assert ws.sent == [{"type": "live_state_changed", "reason": "UploadStatus", "pump": 1}]


def test_live_broadcaster_pushes_snapshot_and_throttles_status_bursts():
    import asyncio
    from pts2_api.live_broadcast import LiveBroadcaster

    class FakeWs:
        def __init__(self):
            self.accepted = False
            self.sent = []

        async def accept(self):
            self.accepted = True

        async def send_json(self, payload):
            self.sent.append(payload)

    async def run():
        broadcaster = LiveBroadcaster(min_status_interval_s=0.15)
        ws = FakeWs()
        await broadcaster.connect(ws)

        snap1 = {"pumps": [{"pump": 1, "volume": 1.0}], "tanks": []}
        snap2 = {"pumps": [{"pump": 1, "volume": 2.0}], "tanks": []}
        snap3 = {"pumps": [{"pump": 1, "volume": 3.0}], "tanks": []}

        # Primer UploadStatus sale inmediato con snapshot incluido.
        broadcaster.set_latest_snapshot(snap1)
        await broadcaster.notify_changed("UploadStatus", pump_id=1)
        assert len(ws.sent) == 1
        assert ws.sent[0]["data"] == snap1

        # Ráfaga dentro de la ventana de 150ms se agrupa en un solo flush final.
        broadcaster.set_latest_snapshot(snap2)
        await broadcaster.notify_changed("UploadStatus", pump_id=1)
        broadcaster.set_latest_snapshot(snap3)
        await broadcaster.notify_changed("UploadStatus", pump_id=1)
        assert len(ws.sent) == 1

        await asyncio.sleep(0.22)
        assert len(ws.sent) == 2
        assert ws.sent[1]["reason"] == "UploadStatus"
        assert ws.sent[1]["data"] == snap3

        # UploadPumpTransaction nunca se retrasa.
        snap4 = {"pumps": [{"pump": 1, "volume": 4.0}], "tanks": []}
        broadcaster.set_latest_snapshot(snap4)
        await broadcaster.notify_changed("UploadPumpTransaction", pump_id=1)
        assert len(ws.sent) == 3
        assert ws.sent[2]["reason"] == "UploadPumpTransaction"
        assert ws.sent[2]["data"] == snap4

        # Un nuevo cliente recibe el snapshot inicial de inmediato.
        ws2 = FakeWs()
        await broadcaster.connect(ws2)
        assert ws2.sent == [{"type": "live_state_snapshot", "data": snap4}]

    asyncio.run(run())


def test_upload_status_updates_live_state_and_notifies(monkeypatch):
    from pts2_api.routers import websocket as ws_module
    from pts2_api.live_state import live_state
    import asyncio

    live_state.clear()
    notified = []

    async def fake_notify(reason, pump_id=None):
        notified.append((reason, pump_id))

    monkeypatch.setattr(ws_module.live_broadcaster, "notify_changed", fake_notify)

    class FakeWebSocket:
        async def send_text(self, message):
            pass

    db = TestingSessionLocal()
    try:
        packet = {
            "Id": 1,
            "Type": "UploadStatus",
            "Data": {"Pump": 3, "Status": "PumpFillingStatus", "Nozzle": 2, "Volume": 5.0, "Amount": 20.0},
        }
        asyncio.run(ws_module.handle_packet(packet, FakeWebSocket(), db))
    finally:
        db.close()

    assert notified == [("UploadStatus", 3)]
    snap = live_state.get_all_pumps()[3]
    assert snap["status_type"] == "PumpFillingStatus"
    assert snap["nozzle"] == 2
    assert snap["volume"] == 5.0
    live_state.clear()


def test_upload_tank_measurement_updates_live_state_and_notifies(client, monkeypatch):
    from pts2_api.routers import websocket as ws_module
    from pts2_api.live_state import live_state
    import asyncio

    live_state.clear()
    notified = []

    async def fake_notify(reason, pump_id=None):
        notified.append((reason, pump_id))

    monkeypatch.setattr(ws_module.live_broadcaster, "notify_changed", fake_notify)

    class FakeWebSocket:
        async def send_text(self, message):
            pass

    db = TestingSessionLocal()
    try:
        packet = {
            "Id": 1,
            "Type": "UploadTankMeasurement",
            "Data": {"Tank": 2, "Probe": 2, "ProductVolume": 1234.5, "ProductHeight": 500, "DateTime": "2026-10-16T10:00:00", "Temperature": 20.0},
        }
        asyncio.run(ws_module.handle_packet(packet, FakeWebSocket(), db))
    finally:
        db.close()

    assert notified == [("UploadTankMeasurement", None)]
    assert live_state.get_all_tanks()[2]["ProductVolume"] == 1234.5
    live_state.clear()


def test_upload_pump_transaction_notifies_live_broadcaster(client, monkeypatch):
    from pts2_api.routers import websocket as ws_module
    import asyncio

    notified = []

    async def fake_notify(reason, pump_id=None):
        notified.append((reason, pump_id))

    monkeypatch.setattr(ws_module.live_broadcaster, "notify_changed", fake_notify)

    class FakeWebSocket:
        async def send_text(self, message):
            pass

    db = TestingSessionLocal()
    try:
        packet = {
            "Id": 1,
            "Type": "UploadPumpTransaction",
            "Data": {"Pump": 4, "Transaction": 321, "DateTime": "2026-10-16T10:00:00", "Nozzle": 1, "Volume": 3.0, "Amount": 12.0},
        }
        asyncio.run(ws_module.handle_packet(packet, FakeWebSocket(), db))
    finally:
        db.close()

    assert notified == [("UploadPumpTransaction", 4)]


def test_create_delivery_stores_in_db(client):
    payload = {
        "volume": 5000.0,
        "product_code": "REG",
        "driver_name": "Chofer Test",
        "truck_number": "TRUCK-99",
        "notes": "Test delivery"
    }
    response = client.post("/tanks/1/deliveries", json=payload)
    assert response.status_code == 200
    assert response.json()["ok"] is True
    assert response.json()["data"]["volume"] == 5000.0


def test_users_crud_and_login(client):
    # 1. List users (seeds default users)
    response = client.get("/users")
    assert response.status_code == 200
    assert len(response.json()["data"]) == 4
    
    # 2. Verify login with correct PIN
    login_payload = {"username": "admin", "pin": "1234"}
    response = client.post("/users/login", json=login_payload)
    assert response.status_code == 200
    assert response.json()["data"]["username"] == "admin"
    
    # 3. Verify login with incorrect PIN
    login_payload = {"username": "admin", "pin": "9999"}
    response = client.post("/users/login", json=login_payload)
    assert response.status_code == 401
    
    # 4. Create new user
    new_user = {
        "username": "testuser",
        "name": "Test User",
        "role": "Operator",
        "avatar": "👤",
        "pin": "9999"
    }
    response = client.post("/users", json=new_user)
    assert response.status_code == 200
    assert response.json()["data"]["username"] == "testuser"
    user_id = response.json()["data"]["id"]
    
    # 5. Delete user
    response = client.delete(f"/users/{user_id}")
    assert response.status_code == 200
    assert response.json()["data"]["deleted"] is True


def test_shifts_close_and_open(client):
    # 1. Close active shift
    close_payload = {
        "shift_id": "SH-20240527-01",
        "operator_name": "John Doe",
        "end_time": "2026-06-04 12:00 PM",
        "status": "Closed"
    }
    response = client.post("/shifts/close", json=close_payload)
    assert response.status_code == 200
    assert response.json()["ok"] is True
    assert response.json()["data"]["closed_shift"]["shift_id"] == "SH-20240527-01"
    assert response.json()["data"]["closed_shift"]["status"] == "Closed"
    # El nuevo turno usa la fecha de HOY y reinicia el consecutivo al cambiar de día
    from datetime import datetime as _dt
    today = _dt.now().strftime("%Y%m%d")
    assert response.json()["data"]["new_shift"]["shift_id"] == f"SH-{today}-01"
    assert response.json()["data"]["new_shift"]["status"] == "Active"
    
    # 2. Get shifts history
    response = client.get("/shifts")
    assert response.status_code == 200
    assert len(response.json()["data"]) == 2


def test_shift_close_blocks_when_pending_transactions_exist(client):
    response = client.get("/shifts")
    assert response.status_code == 200

    pending_payload = {
        "trx_id": "TRX-BLOCK",
        "nozzle": 1,
        "volume": 10.0,
        "amount": 40.0,
        "fuel_type": "Regular Unleaded",
    }
    response = client.post("/pumps/1/pending-transactions", json=pending_payload)
    assert response.status_code == 200

    close_payload = {
        "shift_id": "SH-20240527-01",
        "operator_name": "John Doe",
        "end_time": "2026-06-04 12:00 PM",
        "status": "Closed",
    }
    response = client.post("/shifts/close", json=close_payload)
    assert response.status_code == 409
    detail = response.json()["detail"]
    assert "despachos pendientes" in detail["message"]
    assert detail["pending_transactions"][0]["trx_id"] == "TRX-BLOCK"


def test_shift_close_creates_frozen_shift_closure(client):
    response = client.get("/shifts")
    assert response.status_code == 200

    payload = {
        "transaction_id": 555,
        "nozzle": 2,
        "volume": 20.0,
        "amount": 100.0,
        "unit_price": 5.0,
        "payment_type": "Tarjeta",
        "status": "Completed",
    }
    response = client.post("/pumps/1/transactions", json=payload)
    assert response.status_code == 200

    close_payload = {
        "shift_id": "SH-20240527-01",
        "operator_name": "John Doe",
        "end_time": "2026-06-04 12:00 PM",
        "status": "Closed",
    }
    response = client.post("/shifts/close", json=close_payload)
    assert response.status_code == 200
    data = response.json()["data"]
    assert data["closure"]["shift_id"] == "SH-20240527-01"
    assert data["closure"]["total_sales"] == 100.0
    assert data["closure"]["total_volume"] == 20.0
    assert data["closure"]["transaction_count"] == 1
    assert data["closure"]["payment_breakdown"][0]["payment_type"] == "Tarjeta"
    assert data["new_shift"]["status"] == "Active"
    assert data["new_shift"]["opening_counters"] is not None
    assert len(data["closure"]["counter_breakdown"]) >= 1
    row = data["closure"]["counter_breakdown"][0]
    assert "mech_volume" in row
    assert "system_volume" in row

    db = TestingSessionLocal()
    try:
        closure = db.query(ShiftClosure).filter(ShiftClosure.shift_id == "SH-20240527-01").one()
        assert closure.total_sales == 100.0
        assert closure.pending_count == 0
    finally:
        db.close()


def test_scheduled_prices_crud_and_cancel(client):
    # 1. List scheduled prices (seeds 3 defaults)
    response = client.get("/scheduled-prices")
    assert response.status_code == 200
    assert len(response.json()["data"]) == 0

    # 2. Create a new price schedule
    new_schedule = {
        "id": "SP-100",
        "date_time": "2026-06-10 14:00",
        "fuel_type": "Regular Unleaded",
        "new_price": 4.30
    }
    response = client.post("/scheduled-prices", json=new_schedule)
    assert response.status_code == 200
    assert response.json()["ok"] is True
    assert response.json()["data"]["id"] == "SP-100"
    assert response.json()["data"]["status"] == "Pending"

    # 3. Verify it is included in list
    response = client.get("/scheduled-prices")
    assert response.status_code == 200
    assert len(response.json()["data"]) == 1

    # 4. Cancel the price schedule
    response = client.put("/scheduled-prices/SP-100/cancel")
    assert response.status_code == 200
    assert response.json()["data"]["status"] == "Cancelled"

    # 5. Cancel again should return 400
    response = client.put("/scheduled-prices/SP-100/cancel")
    assert response.status_code == 400


def test_scheduled_price_worker_applies_prices(client, monkeypatch):
    from pts2_api import worker
    from pts2_api.models import DbScheduledPrice

    fake = FakeClient()
    monkeypatch.setattr(worker, "build_pts2_client", lambda db=None: fake)

    db = TestingSessionLocal()
    try:
        schedule = DbScheduledPrice(
            id="SP-999",
            date_time="2020-01-01 12:00",
            fuel_type="Regular Unleaded",
            new_price=4.30,
            status="Pending"
        )
        db.add(schedule)
        db.commit()
    finally:
        db.close()

    # Run cycle manually (synchronous function)
    db_test = TestingSessionLocal()
    try:
        worker.apply_scheduled_prices_cycle(db_test)
    finally:
        db_test.close()

    # Verify the price reached the (fake) PTS-2 and status changed to Applied
    assert any(call[0] == "set_prices" for call in fake.pumps.calls)
    db_verify = TestingSessionLocal()
    try:
        sched = db_verify.query(DbScheduledPrice).filter(DbScheduledPrice.id == "SP-999").first()
        assert sched is not None
        assert sched.status == "Applied"
    finally:
        db_verify.close()


def test_scheduled_price_worker_retries_when_pts2_unreachable(client, monkeypatch):
    """Si el PTS-2 está inalcanzable, el programa queda Pending para reintento."""
    from pts2_api import worker
    from pts2_api.models import DbScheduledPrice

    def _broken_client(db=None):
        raise ConnectionError("PTS-2 offline")

    monkeypatch.setattr(worker, "build_pts2_client", _broken_client)

    db = TestingSessionLocal()
    try:
        db.add(DbScheduledPrice(
            id="SP-998", date_time="2020-01-01 12:00",
            fuel_type="Diesel", new_price=5.10, status="Pending",
        ))
        db.commit()
    finally:
        db.close()

    db_test = TestingSessionLocal()
    try:
        worker.apply_scheduled_prices_cycle(db_test)
    finally:
        db_test.close()

    db_verify = TestingSessionLocal()
    try:
        sched = db_verify.query(DbScheduledPrice).filter(DbScheduledPrice.id == "SP-998").first()
        assert sched is not None
        assert sched.status == "Partial"
    finally:
        db_verify.close()


def test_shift_transactions_association(client):
    from pts2_api.models import SystemSetting

    # 1. Trigger seeding of active shift by calling shifts list
    response = client.get("/shifts")
    assert response.status_code == 200
    shifts = response.json()["data"]
    assert len(shifts) > 0
    active_shift_id = shifts[0]["shift_id"]
    assert active_shift_id == "SH-20240527-01"

    db = TestingSessionLocal()
    try:
        db.add(SystemSetting(key="unit_measure", value="Galones"))
        db.commit()
    finally:
        db.close()

    # 2. Create a pump transaction (stored in Liters)
    # 37.8541 liters = 10 gallons
    payload = {
        "transaction_id": 12345,
        "nozzle": 1,
        "volume": 37.8541,
        "amount": 40.0,
        "unit_price": 4.0,
        "payment_type": "Tarjeta",
        "status": "Completed"
    }
    response = client.post("/pumps/2/transactions", json=payload)
    assert response.status_code == 200
    assert response.json()["ok"] is True

    # 3. Retrieve transactions for that shift
    response = client.get(f"/shifts/{active_shift_id}/transactions")
    assert response.status_code == 200
    txs = response.json()["data"]
    assert len(txs) == 1
    tx = txs[0]
    
    assert tx["id"] == "TRX-12345"
    assert tx["pumpId"] == 2
    assert tx["pumpName"] == "Cara 2"
    assert tx["volume"] == 37.854  # API canonical liters; presentation converts
    assert tx["amount"] == 40.0
    assert tx["fuelType"] == "Regular Unleaded"
    assert tx["paymentType"] == "Tarjeta"
    assert "dateTime" in tx
