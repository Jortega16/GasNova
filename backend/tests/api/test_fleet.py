"""Tests para gestión de tarjetas y flota (/fleet)."""

from __future__ import annotations

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from pts2_api.database import Base, get_db
from pts2_api.routers import fleet as fleet_router


def _make_client():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    SessionLocal = sessionmaker(bind=engine, autocommit=False, autoflush=False)

    app = FastAPI()
    app.include_router(fleet_router.router)

    def override_get_db():
        with SessionLocal() as db:
            yield db

    app.dependency_overrides[get_db] = override_get_db
    return TestClient(app)


def test_prepaid_postpaid_and_loyalty_full_flow():
    client = _make_client()

    # 1. Prepago con saldo inicial y combustible restringido
    pre = client.post(
        "/fleet/cards",
        json={
            "card_type": "prepaid",
            "holder_name": "Carlos Méndez",
            "vehicle_plate": "ABC-123",
            "rfid_tag": "RFID001",
            "allowed_fuels": ["Regular Unleaded"],
            "initial_balance": 10000,
            "daily_limit": 8000,
        },
    )
    assert pre.status_code == 200
    pre_card = pre.json()["data"]
    assert pre_card["card_code"] == "PRE-0001"
    assert pre_card["balance"] == 10000.0

    # Lookup por RFID y por placa
    lk = client.get("/fleet/cards/lookup", params={"q": "abc-123"})
    assert lk.status_code == 200
    assert lk.json()["exact"]["id"] == pre_card["id"]

    # Rechazo por combustible no permitido
    bad_fuel = client.post(
        f"/fleet/cards/{pre_card['id']}/charge",
        json={"amount": 2000, "volume": 3, "fuel_types": ["Diesel"]},
    )
    assert bad_fuel.status_code == 422

    # Consumo válido
    ok_charge = client.post(
        f"/fleet/cards/{pre_card['id']}/charge",
        json={"amount": 6000, "volume": 8.1, "fuel_types": ["Regular Unleaded"], "odometer_km": "12500"},
    )
    assert ok_charge.status_code == 200
    assert ok_charge.json()["data"]["card"]["balance"] == 4000.0

    # Rechazo por tope diario (6000 + 3000 > 8000)
    over_daily = client.post(
        f"/fleet/cards/{pre_card['id']}/charge",
        json={"amount": 3000, "volume": 4, "fuel_types": ["Regular Unleaded"]},
    )
    assert over_daily.status_code == 422

    # Recarga prepago
    topup = client.post(f"/fleet/cards/{pre_card['id']}/topup", json={"amount": 5000, "reference": "SINPE-99"})
    assert topup.status_code == 200
    assert topup.json()["data"]["card"]["balance"] == 9000.0

    # 2. Pospago / Crédito
    pos = client.post(
        "/fleet/cards",
        json={
            "card_type": "postpaid",
            "holder_name": "Transportes Sol",
            "company_name": "Transportes Sol S.A.",
            "credit_limit": 20000,
        },
    )
    assert pos.status_code == 200
    pos_card = pos.json()["data"]
    assert pos_card["card_code"] == "POS-0001"

    pos_charge = client.post(
        f"/fleet/cards/{pos_card['id']}/charge",
        json={"amount": 15000, "volume": 20, "fuel_type": "Diesel"},
    )
    assert pos_charge.status_code == 200
    assert pos_charge.json()["data"]["card"]["credit_used"] == 15000.0
    assert pos_charge.json()["data"]["card"]["available_amount"] == 5000.0

    # Excede límite de crédito
    over_credit = client.post(
        f"/fleet/cards/{pos_card['id']}/charge",
        json={"amount": 6000, "volume": 8, "fuel_type": "Diesel"},
    )
    assert over_credit.status_code == 422

    # Abono a cuenta pospago
    pay = client.post(f"/fleet/cards/{pos_card['id']}/topup", json={"amount": 5000, "reference": "DEP-100"})
    assert pay.status_code == 200
    assert pay.json()["data"]["card"]["credit_used"] == 10000.0
    assert pay.json()["data"]["card"]["available_amount"] == 10000.0

    # 3. Fidelidad (puntos)
    loy = client.post(
        "/fleet/cards",
        json={"card_type": "loyalty", "holder_name": "Ana Rojas", "points_rate": 2.0, "points_balance": 10},
    )
    assert loy.status_code == 200
    loy_card = loy.json()["data"]
    assert loy_card["card_code"] == "FID-0001"

    earn = client.post(
        f"/fleet/cards/{loy_card['id']}/charge",
        json={"amount": 7400, "volume": 10, "fuel_type": "Regular Unleaded"},
    )
    assert earn.status_code == 200
    assert earn.json()["data"]["points_earned"] == 20
    assert earn.json()["data"]["card"]["points_balance"] == 30

    redeem = client.post(f"/fleet/cards/{loy_card['id']}/redeem-points", json={"points": 15, "reference": "CAFE"})
    assert redeem.status_code == 200
    assert redeem.json()["data"]["card"]["points_balance"] == 15

    too_many = client.post(f"/fleet/cards/{loy_card['id']}/redeem-points", json={"points": 50})
    assert too_many.status_code == 422

    # Listado + stats + movimientos
    list_res = client.get("/fleet/cards")
    assert list_res.status_code == 200
    stats = list_res.json()["stats"]
    assert stats["total"] == 3
    assert stats["prepaid_count"] == 1
    assert stats["postpaid_count"] == 1
    assert stats["loyalty_count"] == 1
    assert stats["total_prepaid_balance"] == 9000.0
    assert stats["total_postpaid_used"] == 10000.0
    assert stats["total_points"] == 15

    movs = client.get("/fleet/movements")
    assert movs.status_code == 200
    assert len(movs.json()["data"]) >= 7
