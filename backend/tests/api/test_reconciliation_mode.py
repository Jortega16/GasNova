"""Tests para el modo de conciliación automática (por defecto) / manual."""

from __future__ import annotations

from fastapi import Request
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from pts2_api import models  # noqa: F401
from pts2_api.database import Base, get_db
from pts2_api.dependencies import get_pts2_client
from pts2_api.main import create_app
from pts2_api.models import DeviceUnit, PendingTransaction, ReconciliationAudit
from pts2_api.routers.reconciliation import run_automatic_reconciliation_cycle


class FakePtsClient:
    def __init__(self, tx_records=None, tank_records=None):
        self.tx_records = tx_records or []
        self.tank_records = tank_records or []

    def request_data(self, request_type, _data=None):
        if request_type == "ReportGetPumpTransactions":
            return {"Transactions": self.tx_records}
        if request_type == "ReportGetTankMeasurements":
            return {"Measurements": self.tank_records}
        return {}

    def close(self):
        pass


def _make_client(role: str = "Admin", fake_pts=None):
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    TestingSession = sessionmaker(autocommit=False, autoflush=False, bind=engine)

    def _override_get_db():
        db = TestingSession()
        try:
            yield db
        finally:
            db.close()

    app = create_app()
    app.state.auth_enabled = False

    @app.middleware("http")
    async def inject_user(request: Request, call_next):
        request.state.user = {"username": "tester", "role": role}
        return await call_next(request)

    app.dependency_overrides[get_db] = _override_get_db
    app.dependency_overrides[get_pts2_client] = lambda: fake_pts or FakePtsClient()
    return TestClient(app), TestingSession


def test_reconciliation_config_defaults_to_automatic_and_toggles_manual():
    client, _ = _make_client(role="Admin")

    res = client.get("/sync/reconciliation/config")
    assert res.status_code == 200
    data = res.json()["data"]
    assert data["mode"] == "automatic"
    assert data["interval_minutes"] == 15
    assert data["lookback_hours"] == 24

    upd = client.put(
        "/sync/reconciliation/config",
        json={"mode": "manual", "interval_minutes": 30, "lookback_hours": 12},
    )
    assert upd.status_code == 200
    assert upd.json()["data"]["mode"] == "manual"
    assert upd.json()["data"]["interval_minutes"] == 30
    assert upd.json()["data"]["lookback_hours"] == 12

    back = client.put(
        "/sync/reconciliation/config",
        json={"mode": "automatic", "interval_minutes": 10, "lookback_hours": 48},
    )
    assert back.status_code == 200
    assert back.json()["data"]["mode"] == "automatic"


def test_reconciliation_config_requires_admin_or_manager():
    client, _ = _make_client(role="Operator")
    res = client.put(
        "/sync/reconciliation/config",
        json={"mode": "manual", "interval_minutes": 15, "lookback_hours": 24},
    )
    assert res.status_code == 403


def test_automatic_reconciliation_skips_in_manual_and_applies_in_auto():
    fake = FakePtsClient(
        tx_records=[
            {
                "Pump": 1,
                "Transaction": 777,
                "Nozzle": 1,
                "Volume": 10.0,
                "Amount": 5000.0,
                "Price": 500.0,
                "DateTime": "2026-12-20T12:00:00",
                "FuelGradeName": "Regular",
            }
        ]
    )
    client, SessionLocal = _make_client(role="Admin", fake_pts=fake)

    with SessionLocal() as db:
        db.add(DeviceUnit(pump_id=1, native_unit="L"))
        db.commit()

    # En modo manual debe omitirse cuando force=False
    client.put("/sync/reconciliation/config", json={"mode": "manual", "interval_minutes": 15, "lookback_hours": 24})
    with SessionLocal() as db:
        skipped = run_automatic_reconciliation_cycle(db, fake)
        assert skipped["skipped"] is True
        assert skipped["reason"] == "manual_mode"

    # En modo automático ejecuta y aplica la propuesta accionable auditada
    client.put("/sync/reconciliation/config", json={"mode": "automatic", "interval_minutes": 15, "lookback_hours": 24})
    with SessionLocal() as db:
        summary = run_automatic_reconciliation_cycle(db, fake)
        assert summary["ran"] is True
        assert summary["ok"] is True
        assert summary["actionable"] == 1
        assert summary["applied"] == 1
        pending = db.query(PendingTransaction).one()
        assert pending.status == "Review"  # requiere revisión de pago/turno antes de cobrar
        audits = db.query(ReconciliationAudit).filter_by(actor="auto-reconciliation").all()
        assert len(audits) == 1

    # El endpoint /run-auto ejecuta bajo demanda incluso en modo manual
    client.put("/sync/reconciliation/config", json={"mode": "manual", "interval_minutes": 15, "lookback_hours": 24})
    run_res = client.post("/sync/reconciliation/run-auto")
    assert run_res.status_code == 200
    assert run_res.json()["data"]["ran"] is True


def test_sync_pump_transactions_respects_reconciliation_mode():
    fake = FakePtsClient(
        tx_records=[
            {
                "Pump": 1,
                "Transaction": 888,
                "Nozzle": 1,
                "Volume": 12.0,
                "Amount": 6000.0,
                "Price": 500.0,
                "DateTime": "2026-12-20T12:05:00",
                "FuelGradeName": "Regular",
            }
        ]
    )
    client, SessionLocal = _make_client(role="Admin", fake_pts=fake)

    with SessionLocal() as db:
        db.add(DeviceUnit(pump_id=1, native_unit="L"))
        db.commit()

    # Modo automático por defecto → 200 OK y aplica propuestas accionables de forma segura
    res_auto = client.post("/sync/pump-transactions")
    assert res_auto.status_code == 200, res_auto.text
    auto_data = res_auto.json()["data"]
    assert auto_data["sync_source"] == "auto_reconciliation"
    assert auto_data["pending_inserted"] == 1
    assert auto_data["reconciliation_summary"]["ok"] is True

    # Modo manual → 409 Conflict pidiendo usar vista previa o cambiar modo
    client.put("/sync/reconciliation/config", json={"mode": "manual", "interval_minutes": 15, "lookback_hours": 24})
    res_manual = client.post("/sync/pump-transactions")
    assert res_manual.status_code == 409
