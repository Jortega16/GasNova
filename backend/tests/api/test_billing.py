"""Tests para integración GasNova x FacturacionOrba (CR/PE), outbox offline e impresión térmica ESC/POS."""

from __future__ import annotations

import json
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from pts2_api import models  # noqa: F401
from pts2_api.database import Base, get_db
from pts2_api.main import create_app
from pts2_api.models import FiscalDocument, PumpTransaction
from pts2_api.orba_client import OrbaClient, OrbaRetryableError
from pts2_api.routers.print_receipt import _build_fiscal_receipt_bytes, _escpos_qr
from pts2_api.worker import process_fiscal_outbox_cycle


def _make_billing_client():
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
    app.dependency_overrides[get_db] = _override_get_db
    return TestClient(app), TestingSession


def test_billing_config_masks_api_key_and_syncs_profile(monkeypatch):
    client, _ = _make_billing_client()

    put_res = client.put(
        "/billing/config",
        json={
            "enabled": True,
            "base_url": "https://facturasbx.solucionesorba.com",
            "api_key": "orba_tpv_supersecretkey9876",
            "country_code": "CR",
            "default_serie": "W01",
        },
    )
    assert put_res.status_code == 200
    data = put_res.json()["data"]
    assert data["has_api_key"] is True
    assert "supersecretkey" not in data["api_key_masked"]
    assert data["api_key_masked"].endswith("9876")
    assert len(data["fuel_mappings"]) >= 3

    def fake_get_profile(self):
        return {
            "tenant": {
                "name": "ESTACION DEMO CR SA",
                "identification": "3101998877",
                "identification_label": "Cédula",
                "country_code": "CR",
                "address": "San Jose",
                "activity_code": "473001",
            },
            "branch": {"code": "001", "name": "Central"},
            "terminal": {"code": "00001", "name": "Caja 1"},
            "integration": {
                "default_serie": "W09",
                "es_prueba": True,
                "currency_default": "CRC",
            },
        }

    monkeypatch.setattr(OrbaClient, "get_profile", fake_get_profile)
    sync_res = client.post("/billing/sync-profile")
    assert sync_res.status_code == 200
    synced = sync_res.json()["data"]
    assert synced["country_code"] == "CR"
    assert synced["default_serie"] == "W09"
    assert synced["currency"] == "CRC"
    assert synced["emitter_profile"]["tenant"]["name"] == "ESTACION DEMO CR SA"


def test_cr_fuel_emission_and_credit_note(monkeypatch):
    client, SessionLocal = _make_billing_client()
    client.put(
        "/billing/config",
        json={
            "enabled": True,
            "base_url": "https://facturasbx.solucionesorba.com",
            "api_key": "orba_tpv_crkey1234",
            "country_code": "CR",
            "currency": "CRC",
            "default_serie": "W01",
            "es_prueba": True,
        },
    )

    captured_payloads = []

    def fake_emit(self, payload, *, idempotency_key):
        captured_payloads.append((idempotency_key, payload))
        is_nc = payload.get("tipoDoc") == "07"
        return {
            "hash": "abc123",
            "serie": "W01",
            "correlativo": "00000002" if is_nc else "00000001",
            "qrstring": "50620122600310199887700100001010000000001123456789",
            "cpeuser": "",
            "cpepass": "",
            "cpequeryurl": "",
            "html": "",
            "fiscal": {
                "document_id": 102 if is_nc else 101,
                "country_code": "CR",
                "environment": "STAG",
                "official_type": "07" if is_nc else "01",
                "document_title": "NOTA DE CRÉDITO ELECTRÓNICA" if is_nc else "FACTURA ELECTRÓNICA",
                "schema_version": "4.4",
                "status": "accepted",
                "consecutive": "00100001030000000002" if is_nc else "00100001010000000001",
                "clave": "50620122600310199887700100001010000000001123456789",
                "emitter": {"name": "ESTACION CR SA", "identification": "3101998877", "activity_code": "473001"},
                "totals": {
                    "subtotal_gravado": "0.00",
                    "subtotal_exento": "0.00",
                    "subtotal_no_sujeto": "14000.00",
                    "discount_total": "0.00",
                    "tax_total": "0.00",
                    "grand_total": "14000.00",
                    "amount_in_words": "CATORCE MIL CON 00/100 COLONES",
                },
                "tax_breakdown": [{"label": "No sujeto (0%)", "code": "11", "base": "14000.00", "tax": "0.00"}],
                "legal_legend": "Autorizada mediante resolución N° MH-DGT-RES-0027-2024",
            },
        }

    monkeypatch.setattr(OrbaClient, "emit_document", fake_emit)

    # Crear una transacción local para comprobar vinculación
    with SessionLocal() as db:
        tx = PumpTransaction(pump_id=1, transaction_id=99, source_pending_trx_id="TRX-CR-1", volume=20, amount=14000)
        db.add(tx)
        db.commit()

    res = client.post(
        "/billing/emit",
        json={
            "document_type": "01",
            "lines": [
                {"trx_id": "TRX-CR-1", "pump_id": 1, "pump_name": "Cara 1", "fuel_type": "Regular Unleaded", "volume": 20, "amount": 14000}
            ],
            "receiver": {
                "identification": "3101555666",
                "name": "Transportes CR SA",
                "email": "facturas@cr.com",
            },
            "payment_method": "02",
            "payment_label": "Tarjeta",
            "condition_of_sale": "01",
            "print_receipt": False,
        },
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["contingency"] is False
    doc = body["data"]
    assert doc["consecutive"] == "00100001010000000001"
    assert doc["status"] == "accepted"

    # Verificar que el payload enviado usa combustible 0% no sujeto + CABYS
    sent_item = captured_payloads[0][1]["detalle"][0]
    assert sent_item["porcentajeIgv"] == 0.0
    assert sent_item["taxTreatment"] == "no_sujeto_sin_credito"
    assert len(sent_item["codigoCabys"]) == 13

    # Verificar vinculación en PumpTransaction
    with SessionLocal() as db:
        tx = db.query(PumpTransaction).filter_by(source_pending_trx_id="TRX-CR-1").one()
        assert tx.fiscal_document_id == doc["id"]
        assert tx.document_number == "00100001010000000001"

    # Replay no duplica llamada a Orba
    res_replay = client.post(
        "/billing/emit",
        json={
            "document_type": "01",
            "lines": [
                {"trx_id": "TRX-CR-1", "pump_id": 1, "pump_name": "Cara 1", "fuel_type": "Regular Unleaded", "volume": 20, "amount": 14000}
            ],
            "receiver": {"identification": "3101555666", "name": "Transportes CR SA", "email": "facturas@cr.com"},
            "print_receipt": False,
        },
    )
    assert res_replay.status_code == 200
    assert res_replay.json()["replay"] is True
    assert len(captured_payloads) == 1

    # Nota de crédito referencia la clave original de 50 dígitos
    nc_res = client.post(
        f"/billing/documents/{doc['id']}/credit-note",
        json={"cod_motivo": "01", "des_motivo": "Anulación de prueba", "print_receipt": False},
    )
    assert nc_res.status_code == 200, nc_res.text
    assert captured_payloads[1][1]["numDocAfectado"] == doc["fiscal_key"]
    with SessionLocal() as db:
        orig = db.get(FiscalDocument, doc["id"])
        assert orig.status == "voided"


def test_pe_boleta_rule_and_offline_outbox_retry(monkeypatch):
    client, SessionLocal = _make_billing_client()
    client.put(
        "/billing/config",
        json={
            "enabled": True,
            "base_url": "https://facturasbx.solucionesorba.com",
            "api_key": "orba_tpv_pekey5678",
            "country_code": "PE",
            "currency": "PEN",
            "default_serie": "BM01",
            "es_prueba": True,
        },
    )

    # Boleta >= 700 sin DNI -> 422
    bad = client.post(
        "/billing/emit",
        json={
            "document_type": "03",
            "lines": [{"trx_id": "TRX-PE-BIG", "pump_id": 1, "fuel_type": "Regular Unleaded", "volume": 40, "amount": 800}],
            "print_receipt": False,
        },
    )
    assert bad.status_code == 422

    # Fallo de red -> contingency_retry sin bloquear venta
    def fail_emit(self, payload, *, idempotency_key):
        raise OrbaRetryableError("Timeout de red")

    monkeypatch.setattr(OrbaClient, "emit_document", fail_emit)
    off = client.post(
        "/billing/emit",
        json={
            "document_type": "01",
            "lines": [{"trx_id": "TRX-PE-OFF", "pump_id": 2, "fuel_type": "Diesel", "volume": 10, "amount": 180}],
            "receiver": {"identification": "20610553517", "name": "TRANSPORTES PERU SAC"},
            "vehicle_plate": "abc-123",
            "print_receipt": False,
        },
    )
    assert off.status_code == 200
    assert off.json()["contingency"] is True
    assert off.json()["data"]["status"] == "contingency_retry"
    doc_id = off.json()["data"]["id"]

    # Recupera internet -> worker emite idempotentemente
    seen_keys = []

    def ok_emit(self, payload, *, idempotency_key):
        seen_keys.append((idempotency_key, payload))
        return {
            "hash": "pehash==",
            "serie": "FM01",
            "correlativo": "00000045",
            "qrstring": "20610553517|01|FM01|00000045|27.46|180.00|2026-12-20|6|20610553517|",
            "fiscal": {
                "document_id": 500,
                "status": "sent",
                "consecutive": "FM01-00000045",
                "totals": {"subtotal_gravado": "152.54", "tax_total": "27.46", "grand_total": "180.00", "amount_in_words": "CIENTO OCHENTA CON 00/100 SOLES"},
            },
        }

    monkeypatch.setattr(OrbaClient, "emit_document", ok_emit)
    monkeypatch.setattr(OrbaClient, "get_document_status", lambda self, doc_id: {"status": "accepted"})

    with SessionLocal() as db:
        doc = db.get(FiscalDocument, doc_id)
        doc.next_retry_at = None
        db.commit()
        stats = process_fiscal_outbox_cycle(db)
        assert stats["emitted"] == 1
        assert seen_keys[0][1]["detalle"][0]["atributos"] == [{"code": "7000", "value": "ABC-123"}]
        doc = db.get(FiscalDocument, doc_id)
        assert doc.status == "sent"
        # Segundo ciclo sincroniza status -> accepted
        stats2 = process_fiscal_outbox_cycle(db)
        assert stats2["status_updated"] == 1
        db.refresh(doc)
        assert doc.status == "accepted"


def test_escpos_fiscal_receipt_qr_and_layouts():
    qr = _escpos_qr("50620122600310199887700100001010000000001123456789", module_size=5)
    assert qr.startswith(b"\x1d(k\x04\x001A2\x00")
    assert b"\x1d(k\x03\x001Q0" in qr

    cr_doc = {
        "country_code": "CR",
        "environment": "STAG",
        "document_type": "01",
        "status": "accepted",
        "currency": "CRC",
        "consecutive": "00100001010000000001",
        "fiscal_key": "50620122600310199887700100001010000000001123456789",
        "qr_string": "50620122600310199887700100001010000000001123456789",
        "emitter": {"name": "ESTACION CR SA", "identification": "3101998877", "activity_code": "473001"},
        "receiver": {"name": "CLIENTE CR", "identification": "3101555666", "email": "a@b.cr"},
        "lines": [{"description": "Gasolina Super", "cabys_code": "3331000000000", "quantity": 10, "unit_measure": "L", "unit_price": 700, "total_line": 7000}],
        "totals": {"subtotal_no_sujeto": "7000.00", "tax_total": "0.00", "grand_total": "7000.00", "tax_breakdown": [{"label": "No sujeto (0%)", "tax": "0.00"}]},
        "condition_of_sale": "01",
        "payment_method": "01",
    }
    raw_80 = _build_fiscal_receipt_bytes(cr_doc, {"paper_width_chars": 42, "qr_enabled": True})
    assert b"5062012260031019988770010" in raw_80
    assert b"\x1d(k\x03\x001Q0" in raw_80
    assert b"MH-DGT-RES-0027-2024" in raw_80

    # 58mm sin errores y con module_size=4
    raw_58 = _build_fiscal_receipt_bytes(cr_doc, {"paper_width_chars": 32, "qr_enabled": True})
    assert b"\x1d(k\x03\x001C\x04" in raw_58

    # Perú con placa y SON
    pe_doc = {
        "country_code": "PE",
        "environment": "PROD",
        "document_type": "01",
        "status": "accepted",
        "currency": "PEN",
        "consecutive": "FM01-00000371",
        "qr_string": "20610553517|01|FM01|00000371|3.01|19.70|2026-12-20|6|10025267473|",
        "digest_hash": "HASH123",
        "vehicle_plate": "ABC-123",
        "emitter": {"name": "ESTACION PE SAC", "identification": "20610553517"},
        "receiver": {"name": "EMPRESA SAC", "identification": "10025267473"},
        "lines": [{"description": "GASOHOL REGULAR", "product_code": "92", "quantity": 1, "unit_measure": "GLL", "unit_price": 19.70, "total_line": 19.70}],
        "totals": {"subtotal_gravado": "16.69", "tax_total": "3.01", "grand_total": "19.70", "amount_in_words": "DIECINUEVE CON 70/100 SOLES"},
    }
    raw_pe = _build_fiscal_receipt_bytes(pe_doc, {"paper_width_chars": 42, "qr_enabled": True})
    assert b"ABC-123" in raw_pe
    assert b"DIECINUEVE CON 70/100 SOLES" in raw_pe
    assert b"HASH123" in raw_pe
    assert b"PRUEBA" not in raw_pe

    # Contingencia offline: NO debe imprimir QR falso
    off_doc = dict(cr_doc, status="contingency_retry", qr_string="", consecutive="")
    raw_off = _build_fiscal_receipt_bytes(off_doc, {"paper_width_chars": 42, "qr_enabled": True})
    assert b"PENDIENTE EMISION FISCAL" in raw_off
    assert b"\x1d(k" not in raw_off
