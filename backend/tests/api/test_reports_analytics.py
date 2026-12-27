"""Tests para GET /reports/monthly-analytics."""

from __future__ import annotations

from datetime import datetime

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from pts2_api.database import Base, get_db
from pts2_api.models import FiscalDocument, InTankDelivery, PumpTransaction, ShiftClosure
from pts2_api.routers import reports as reports_router


def _make_client():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    SessionLocal = sessionmaker(bind=engine, autocommit=False, autoflush=False)

    app = FastAPI()
    app.include_router(reports_router.router)

    def override_get_db():
        with SessionLocal() as db:
            yield db

    app.dependency_overrides[get_db] = override_get_db
    return TestClient(app), SessionLocal


def test_monthly_analytics_mom_breakdowns_and_all():
    client, SessionLocal = _make_client()

    with SessionLocal() as db:
        doc = FiscalDocument(
            idempotency_key="fd-dec-1",
            country_code="CR",
            environment="STAG",
            document_type="03",
            totals_json={"grand_total": "14800.00"},
            status="sent",
            created_at=datetime(2026, 12, 10, 14, 0, 0),
        )
        db.add(doc)
        db.flush()

        db.add_all([
            # November baseline (for MoM comparison)
            PumpTransaction(
                pump_id=1,
                transaction_id=1,
                fuel_type="Regular Unleaded",
                volume=10.0,
                amount=7400.0,
                unit_price=740.0,
                payment_type="Cash",
                shift_id="SH-20261115-01",
                created_at=datetime(2026, 11, 15, 9, 0, 0),
            ),
            # December sales
            PumpTransaction(
                pump_id=1,
                transaction_id=2,
                fuel_type="Regular Unleaded",
                volume=20.0,
                amount=14800.0,
                unit_price=740.0,
                payment_type="Tarjeta",
                shift_id="SH-20261210-01",
                fiscal_document_id=doc.id,
                created_at=datetime(2026, 12, 10, 14, 0, 0),
            ),
            PumpTransaction(
                pump_id=2,
                transaction_id=3,
                fuel_type="Diesel",
                volume=10.0,
                amount=6500.0,
                unit_price=650.0,
                payment_type="SINPE Móvil",
                shift_id="SH-20261212-01",
                created_at=datetime(2026, 12, 12, 14, 30, 0),
            ),
            ShiftClosure(
                shift_id="SH-20261210-01",
                operator_name="Admin",
                opened_at="2026-12-10 06:00:00",
                closed_at="2026-12-10 18:00:00",
                total_sales=14800.0,
                total_volume=20.0,
                transaction_count=1,
                counter_breakdown=[{"pump_id": 1, "diff": 0.25}],
            ),
            InTankDelivery(
                tank_id=1,
                delivery_date=datetime(2026, 12, 5, 8, 0, 0),
                volume=5000.0,
                product_code="REG",
            ),
        ])
        db.commit()

    res = client.get("/reports/monthly-analytics", params={"month": "2026-12"})
    assert res.status_code == 200
    data = res.json()["data"]
    assert data["selected_month"] == "2026-12"
    assert data["summary"]["total_sales"] == 21300.0
    assert data["summary"]["prev_month_sales"] == 7400.0
    assert data["summary"]["sales_delta_pct"] == 187.8
    assert data["summary"]["transaction_count"] == 2
    assert data["summary"]["peak_hour"]["hour"] == 14
    assert data["fiscal_summary"]["total_docs"] == 1
    assert data["fiscal_summary"]["billed_transactions"] == 1
    assert data["fiscal_summary"]["billed_tx_pct"] == 50.0
    assert data["operational_health"]["closures_count"] == 1
    assert data["operational_health"]["total_counter_diff_vol"] == 0.25
    assert data["operational_health"]["deliveries_volume"] == 5000.0
    assert len(data["fuel_breakdown"]) == 2
    assert len(data["pump_performance"]) == 2
    assert len(data["payment_breakdown"]) == 2

    all_res = client.get("/reports/monthly-analytics", params={"month": "all"})
    assert all_res.status_code == 200
    all_data = all_res.json()["data"]
    assert all_data["selected_month"] == "all"
    assert all_data["summary"]["total_sales"] == 28700.0
    assert len(all_data["monthly_trend"]) == 2
