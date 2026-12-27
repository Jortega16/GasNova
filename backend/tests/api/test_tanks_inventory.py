"""Tests para diagnóstico de sondas ATG e historial de movimientos de tanques."""

from __future__ import annotations

from datetime import datetime
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from pts2_api.database import Base, get_db
from pts2_api.dependencies import get_pts2_client
from pts2_api.live_state import live_state
from pts2_api.models import InTankDelivery, TankConfiguration, TankMeasurement
from pts2_api.routers import tanks as tanks_router


class _FakeProbes:
    def get_all_measurements(self):
        return [
            SimpleNamespace(
                model_dump=lambda by_alias=True, exclude_none=True, _i=i: {
                    "Probe": _i,
                    "Status": "Offline",
                    "DateTime": "2000-00-00T00:00:00",
                    "ProductVolume": 0,
                }
            )
            for i in (1, 2, 3)
        ]


class _FakePts2:
    probes = _FakeProbes()

    def request_data(self, cmd, data=None):
        if cmd == "GetProbesConfiguration":
            return {
                "Ports": [{"Id": "DISP", "Protocol": 9, "BaudRate": 4}],
                "Probes": [
                    {"Id": 1, "Port": "DISP", "Address": 1},
                    {"Id": 2, "Port": "DISP", "Address": 1},
                    {"Id": 3, "Port": "DISP", "Address": 1},
                ],
            }
        return {}


def _make_client():
    live_state.clear()
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    SessionLocal = sessionmaker(bind=engine, autocommit=False, autoflush=False)

    app = FastAPI()
    app.include_router(tanks_router.router)

    def override_get_db():
        with SessionLocal() as db:
            yield db

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_pts2_client] = lambda: _FakePts2()
    return TestClient(app), SessionLocal


def test_tank_diagnostics_offline_fallback_and_movements():
    client, SessionLocal = _make_client()

    with SessionLocal() as db:
        db.add(TankConfiguration(tank_id=1, tank_name="Tanque 1", product_code="Regular Unleaded", capacity=100000.0, status="active"))
        db.add(TankConfiguration(tank_id=2, tank_name="Tanque 2", product_code="Diesel", capacity=100000.0, status="active"))
        db.add(TankConfiguration(tank_id=3, tank_name="Tanque 3", product_code="LPG", capacity=100000.0, status="active"))
        db.add(TankMeasurement(tank_id=1, probe_id=1, volume=28090.0, height=2809.0, temperature=22.5, measurement_time=datetime(2026, 6, 11, 21, 28, 50)))
        db.add(InTankDelivery(tank_id=1, delivery_date=datetime(2026, 6, 10, 10, 0, 0), volume=5000.0, driver_name="Luis"))
        db.commit()

    # Summary detects offline probes AND duplicate address collision, preserves DB volume (never 0)
    sum_res = client.get("/tanks/inventory-summary", params={"refresh": "true"})
    assert sum_res.status_code == 200
    payload = sum_res.json()["data"]
    assert payload["diagnostics"]["probes_offline"] == [1, 2, 3]
    assert payload["diagnostics"]["probes_online"] == []
    assert len(payload["diagnostics"]["duplicate_addresses"]) == 1
    assert payload["diagnostics"]["duplicate_addresses"][0]["address"] == 1
    t1 = next(t for t in payload["tanks"] if t["db_id"] == 1)
    assert t1["current_volume"] == 28090.0
    assert t1["volume_source"] == "last_valid_db"
    assert t1["probe_status"] == "Offline"

    # Manual measurement (vara) sets absolute volume & computes delta vs 28090
    m1 = client.post(
        "/tanks/1/movements",
        json={"movement_type": "manual_measurement", "new_volume": 28000.0, "product_height_mm": 2800, "notes": "Vara matutina"},
    )
    assert m1.status_code == 200
    assert m1.json()["data"]["movement"]["previous_volume"] == 28090.0
    assert m1.json()["data"]["movement"]["delta_volume"] == -90.0
    assert m1.json()["data"]["new_volume"] == 28000.0

    # Shrinkage (merma) subtracts from current volume
    m2 = client.post("/tanks/1/movements", json={"movement_type": "shrinkage", "volume": 50.0, "notes": "Evaporación"})
    assert m2.status_code == 200
    assert m2.json()["data"]["movement"]["delta_volume"] == -50.0
    assert m2.json()["data"]["new_volume"] == 27950.0

    # Positive adjustment
    m3 = client.post("/tanks/1/movements", json={"movement_type": "adjustment", "volume": 120.0, "notes": "Reajuste"})
    assert m3.status_code == 200
    assert m3.json()["data"]["new_volume"] == 28070.0

    # Negative adjustment exceeding tank volume is rejected
    bad = client.post("/tanks/1/movements", json={"movement_type": "shrinkage", "volume": 99999.0})
    assert bad.status_code == 422

    # Delivery updates TankInventoryMovement
    dlv = client.post("/tanks/1/deliveries", json={"volume": 2000.0, "driver_name": "Pedro"})
    assert dlv.status_code == 200
    assert dlv.json()["data"]["new_volume"] == 30070.0

    # Unified history includes manual, shrinkage, adjustment, delivery (legacy + new), and ATG reading
    hist = client.get("/tanks/movements", params={"tank_id": 1})
    assert hist.status_code == 200
    types = {row["movement_type"] for row in hist.json()["data"]}
    assert {"manual_measurement", "shrinkage", "adjustment", "delivery", "atg_reading"}.issubset(types)


def test_live_state_merge_preserves_last_volume_on_offline():
    live_state.clear()
    live_state.update_tank(1, {"Probe": 1, "Status": "OK", "ProductVolume": 15000.0}, from_push=True)
    live_state.update_tank(1, {"Probe": 1, "Status": "Offline"}, from_push=True, merge=True)
    snap = live_state.get_all_tanks(max_age_seconds=60.0)[1]
    assert snap["Status"] == "Offline"
    assert snap["ProductVolume"] == 15000.0
