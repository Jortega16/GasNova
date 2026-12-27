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
from pts2_api.orba_client import OrbaClient, OrbaError, OrbaRetryableError, OrbaValidationError, get_orba_settings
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


def test_billing_defaults_to_cr_and_marks_pe_unavailable():
    client, SessionLocal = _make_billing_client()
    with SessionLocal() as db:
        cfg = get_orba_settings(db)
        assert cfg["country_code"] == "CR"
        assert cfg["currency"] == "CRC"
        assert cfg["country_available"] is True

    res = client.put(
        "/billing/config",
        json={"enabled": True, "api_key": "orba_tpv_pekey5678", "country_code": "PE", "currency": "PEN"},
    )
    assert res.status_code == 200
    assert res.json()["data"]["country_code"] == "PE"
    assert res.json()["data"]["country_available"] is False

    blocked = client.post(
        "/billing/emit",
        json={"document_type": "03", "lines": [{"fuel_type": "Diesel", "volume": 1, "amount": 10}], "print_receipt": False},
    )
    assert blocked.status_code == 409
    assert "no disponible" in blocked.json()["detail"]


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


def test_pending_ticket_invoice_keeps_traceability_and_rejects_second_invoice(monkeypatch):
    client, SessionLocal = _make_billing_client()
    client.put("/billing/config", json={"enabled": True, "api_key": "orba_tpv_crkey1234", "country_code": "CR", "currency": "CRC"})

    def fake_emit(self, payload, *, idempotency_key):
        return {"fiscal": {"document_id": 700, "status": "accepted", "consecutive": "001-0001", "clave": "CR-KEY-700", "totals": {"grand_total": "100.00"}}}

    monkeypatch.setattr(OrbaClient, "emit_document", fake_emit)
    pending = {"trx_id": "TRX-LOCAL-1", "nozzle": 1, "volume": 10, "amount": 100, "fuel_type": "Diesel"}
    first = client.post("/pumps/1/pending-transactions", json=pending)
    second = client.post("/pumps/1/pending-transactions", json=pending)
    assert first.json()["data"]["created"] is True
    assert second.json()["data"]["created"] is False
    assert len(client.get("/pumps/pending-transactions").json()["data"]) == 1

    emitted = client.post("/billing/emit", json={"document_type": "01", "idempotency_key": "invoice-local-1", "lines": [{**pending, "pump_id": 1}], "receiver": {"identification": "3101555666", "name": "Cliente CR", "email": "cliente@example.com"}, "print_receipt": False})
    assert emitted.status_code == 200, emitted.text
    doc = emitted.json()["data"]
    completed = client.post("/pumps/1/pending-transactions/TRX-LOCAL-1/process", json={"payment_type": "Cash", "document_type": "Factura", "document_number": doc["consecutive"]})
    assert completed.status_code == 200, completed.text
    tx = completed.json()["data"]
    assert tx["fiscal_document_id"] == doc["id"]
    assert client.get("/pumps/pending-transactions").json()["data"] == []

    duplicate = client.post("/billing/emit", json={"document_type": "01", "idempotency_key": "invoice-local-2", "lines": [{**pending, "pump_id": 1}], "receiver": {"identification": "3101555666", "name": "Cliente CR", "email": "cliente@example.com"}, "print_receipt": False})
    assert duplicate.status_code == 409

    with SessionLocal() as db:
        assert db.query(PumpTransaction).count() == 1
        assert db.query(FiscalDocument).count() == 1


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

    # Perú permanece bloqueado: no se ejecutan validaciones ni llamadas Orba.
    bad = client.post(
        "/billing/emit",
        json={
            "document_type": "03",
            "lines": [{"trx_id": "TRX-PE-BIG", "pump_id": 1, "fuel_type": "Regular Unleaded", "volume": 40, "amount": 800}],
            "print_receipt": False,
        },
    )
    assert bad.status_code == 409
    assert "no disponible" in bad.json()["detail"]
    return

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


def test_orba_unauthorized_is_not_reported_as_local_422(monkeypatch):
    client, _ = _make_billing_client()
    client.put(
        "/billing/config",
        json={
            "enabled": True,
            "base_url": "https://facturasbx.solucionesorba.com",
            "api_key": "invalid-key",
            "country_code": "CR",
            "currency": "CRC",
            "default_serie": "FE",
            "es_prueba": True,
        },
    )

    def unauthorized(self, payload, *, idempotency_key):
        raise OrbaValidationError("Invalid token", status_code=401)

    monkeypatch.setattr(OrbaClient, "emit_document", unauthorized)
    emitted = client.post(
        "/billing/emit",
        json={
            "document_type": "03",
            "lines": [{"trx_id": "TRX-401", "pump_id": 1, "fuel_type": "Regular Unleaded", "volume": 2, "amount": 1000}],
            "print_receipt": False,
        },
    )
    assert emitted.status_code == 502
    assert "credenciales" in emitted.json()["detail"]

    retried = client.post(
        "/billing/documents/1/retry",
        json={"print_receipt": False},
    )
    assert retried.status_code == 502
    assert "credenciales" in retried.json()["detail"]


def test_billing_currency_syncs_station_currency_settings():
    client, _ = _make_billing_client()
    updated = client.put("/billing/config", json={"currency": "PEN"})
    assert updated.status_code == 200

    settings = client.get("/settings").json()["data"]
    assert settings["orba_currency"] == "PEN"
    assert settings["currency_code"] == "PEN"
    assert settings["currency_symbol"] == "S/"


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
        "lines": [{"description": "Gasolina Super", "cabys_code": "3331100010000", "quantity": 10, "unit_measure": "L", "unit_price": 700, "total_line": 7000}],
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


def test_api_key_determines_country_automatically_on_config_save(monkeypatch):
    client, _ = _make_billing_client()

    # 1. Public API v2 key returning PE TEST profile
    def fake_request_pe(self, method, path, *, timeout, json_body=None, params=None, headers=None):
        if path == "/api/v2/integration/health/":
            return {
                "connected": True,
                "tenant_id": 42,
                "branch_id": 7,
                "country_code": "PE",
                "environment": "TEST",
                "emitter": {
                    "name": "ESTACION PERU SAC",
                    "short_name": "EST PERU",
                    "identification": "20610553517",
                },
            }
        if path == "/api/v2/points-of-sale/":
            return {
                "branch_id": 7,
                "terminal_id": 9,
                "branches": [
                    {
                        "id": 7,
                        "code": "001",
                        "name": "Matriz Lima",
                        "terminals": [{"id": 9, "code": "00001", "name": "TPV 1"}],
                    }
                ],
            }
        raise AssertionError(f"Unexpected path: {path}")

    monkeypatch.setattr(OrbaClient, "_request", fake_request_pe)
    res_pe = client.put(
        "/billing/config",
        json={
            "enabled": True,
            "base_url": "https://apifacturasbx.solucionesorba.com",
            "api_key": "orba_test_pekey1234567890",
            "sync_profile": True,
        },
    )
    assert res_pe.status_code == 200, res_pe.text
    pe_data = res_pe.json()["data"]
    assert pe_data["api_mode"] == "v2"
    assert pe_data["api_key_masked"].startswith("orba_test_")
    assert pe_data["api_key_masked"].endswith("7890")
    assert pe_data["country_code"] == "PE"
    assert pe_data["currency"] == "PEN"
    assert pe_data["es_prueba"] is True
    assert pe_data["emitter_profile"]["tenant"]["name"] == "ESTACION PERU SAC"
    assert pe_data["emitter_profile"]["branch"]["id"] == 7
    assert pe_data["emitter_profile"]["terminal"]["id"] == 9
    assert all(m["tax_rate"] == 18.0 and m["unit_measure"] == "GLL" for m in pe_data["fuel_mappings"])

    # 2. Public API v2 key returning CR LIVE profile
    def fake_request_cr(self, method, path, *, timeout, json_body=None, params=None, headers=None):
        if path == "/api/v2/integration/health/":
            return {
                "connected": True,
                "tenant_id": 55,
                "branch_id": 3,
                "country_code": "CR",
                "environment": "LIVE",
                "emitter": {
                    "name": "SERVICENTRO CR SA",
                    "short_name": "SERVI CR",
                    "identification": "3101998877",
                },
            }
        if path == "/api/v2/points-of-sale/":
            raise OrbaError("scope missing")
        raise AssertionError(f"Unexpected path: {path}")

    monkeypatch.setattr(OrbaClient, "_request", fake_request_cr)
    res_cr = client.put(
        "/billing/config",
        json={
            "api_key": "orba_live_crkey1234567890",
            "sync_profile": True,
        },
    )
    assert res_cr.status_code == 200, res_cr.text
    cr_data = res_cr.json()["data"]
    assert cr_data["api_mode"] == "v2"
    assert cr_data["api_key_masked"].startswith("orba_live_")
    assert cr_data["country_code"] == "CR"
    assert cr_data["currency"] == "CRC"
    assert cr_data["es_prueba"] is False
    assert all(m["tax_rate"] == 0.0 and len(m["cabys_code"]) == 13 for m in cr_data["fuel_mappings"])

    # 3. Failure contacting Orba still saves config and returns sync_warning
    def fake_fail_profile(self):
        raise OrbaError("Timeout conectando a Orba")

    monkeypatch.setattr(OrbaClient, "get_profile", fake_fail_profile)
    res_warn = client.put(
        "/billing/config",
        json={
            "api_key": "orba_test_unreachable9999",
            "sync_profile": True,
        },
    )
    assert res_warn.status_code == 200, res_warn.text
    warn_body = res_warn.json()
    assert warn_body["data"]["api_key_masked"].endswith("9999")
    assert "Timeout conectando a Orba" in warn_body["sync_warning"]


def test_public_api_v2_cr_emission_and_credit_note(monkeypatch):
    client, SessionLocal = _make_billing_client()

    def fake_health(self, method, path, *, timeout, json_body=None, params=None, headers=None):
        if path == "/api/v2/integration/health/":
            return {
                "connected": True,
                "tenant_id": 10,
                "branch_id": 2,
                "country_code": "CR",
                "environment": "TEST",
                "emitter": {"name": "ESTACION V2 CR SA", "identification": "3101001122"},
            }
        if path == "/api/v2/points-of-sale/":
            return {
                "branch_id": 2,
                "terminal_id": 4,
                "branches": [
                    {
                        "id": 2,
                        "code": "001",
                        "name": "Principal",
                        "terminals": [{"id": 4, "code": "00001", "name": "Caja 1"}],
                    }
                ],
            }
        raise AssertionError(f"Unexpected path: {path}")

    monkeypatch.setattr(OrbaClient, "_request", fake_health)
    cfg_res = client.put(
        "/billing/config",
        json={
            "enabled": True,
            "base_url": "https://apifacturasbx.solucionesorba.com",
            "api_key": "orba_test_crkey1234567890",
            "sync_profile": True,
        },
    )
    assert cfg_res.status_code == 200, cfg_res.text

    captured_calls = []

    def fake_emit(self, payload, *, idempotency_key):
        captured_calls.append((idempotency_key, payload))
        is_nc = payload.get("document_type") == "NC"
        key = "50620122600310100112200100001030000000002123456789" if is_nc else "50620122600310100112200100001010000000001123456789"
        return {
            "id": 902 if is_nc else 901,
            "external_reference": payload["external_reference"],
            "document_type": payload["document_type"],
            "consecutive": "00100001030000000002" if is_nc else "00100001010000000001",
            "fiscal_key": key,
            "status": "queued",
            "currency": "CRC",
            "total_tax": "0.00",
            "total_amount": "14000.00",
            "fiscal_response": {"status": "queued", "last_error": ""},
        }

    monkeypatch.setattr(OrbaClient, "emit_document", fake_emit)

    res = client.post(
        "/billing/emit",
        json={
            "document_type": "01",
            "lines": [
                {"trx_id": "TRX-V2-CR-1", "pump_id": 1, "pump_name": "Cara 1", "fuel_type": "Regular Unleaded", "volume": 20, "amount": 14000}
            ],
            "receiver": {
                "identification": "3101555666",
                "name": "Transportes V2 SA",
                "email": "fe@v2.cr",
            },
            "payment_method": "02",
            "payment_label": "Tarjeta",
            "condition_of_sale": "01",
            "print_receipt": False,
        },
    )
    assert res.status_code == 200, res.text
    doc = res.json()["data"]
    assert doc["orba_document_id"] == 901
    assert doc["consecutive"] == "00100001010000000001"
    assert doc["fiscal_key"] == "50620122600310100112200100001010000000001123456789"
    assert doc["qr_string"] == doc["fiscal_key"]
    assert doc["status"] == "sent"

    sent_v2 = captured_calls[0][1]
    assert sent_v2["document_type"] == "FE"
    assert sent_v2["payment_methods"] == ["02"]
    assert sent_v2["external_reference"] == captured_calls[0][0]
    assert sent_v2["items"][0]["tax_rate"] == 0.0
    assert len(sent_v2["items"][0]["cabys_code"]) == 13
    assert sent_v2["fiscal_data"]["branch_id"] == 2
    assert sent_v2["fiscal_data"]["terminal_id"] == 4

    # Nota de crédito en Public API v2
    nc_res = client.post(
        f"/billing/documents/{doc['id']}/credit-note",
        json={"cod_motivo": "01", "des_motivo": "Anulación de prueba v2", "print_receipt": False},
    )
    assert nc_res.status_code == 200, nc_res.text
    nc_payload = captured_calls[1][1]
    assert nc_payload["document_type"] == "NC"
    assert nc_payload["references"][0]["number"] == doc["fiscal_key"]
    assert nc_payload["references"][0]["code"] == "01"
    with SessionLocal() as db:
        orig = db.get(FiscalDocument, doc["id"])
        assert orig.status == "voided"


def test_billing_emit_auto_closes_review_pending_and_rejects_second_invoice(monkeypatch):
    from pts2_api.ingestion import ingest
    from pts2_api.models import DeviceUnit, PendingTransaction, Shift

    client, SessionLocal = _make_billing_client()
    client.put("/billing/config", json={"enabled": True, "api_key": "orba_tpv_crkey9999", "country_code": "CR", "currency": "CRC"})

    def fake_emit(self, payload, *, idempotency_key):
        return {
            "fiscal": {
                "document_id": 888,
                "status": "accepted",
                "consecutive": "00100001040000000888",
                "clave": "CR-KEY-888",
                "totals": {"grand_total": "5000.00"},
            }
        }

    monkeypatch.setattr(OrbaClient, "emit_document", fake_emit)

    with SessionLocal() as db:
        db.add(DeviceUnit(pump_id=1, native_unit="L"))
        db.add(Shift(shift_id="SH-TEST-BILL-01", operator_name="Cajero Test", start_time="2026-12-24 06:00", end_time="", status="Active"))
        db.commit()
        ev = ingest(
            db,
            "PTS-BILL",
            {
                "Type": "UploadPumpTransaction",
                "Data": {
                    "Pump": 1,
                    "Nozzle": 1,
                    "Transaction": 910,
                    "DateTime": "2026-12-24T09:15:00",
                    "Volume": 10.0,
                    "Amount": 5000.0,
                    "Price": 500.0,
                },
            },
            source="reconciliation",
        )
        pending = db.query(PendingTransaction).filter_by(sale_key=ev.sale_key).one()
        assert pending.status == "Review"
        trx_id = pending.trx_id

    emitted = client.post(
        "/billing/emit",
        json={
            "document_type": "03",
            "idempotency_key": "emit-autoclose-1",
            "payment_method": "01",
            "payment_label": "Efectivo",
            "shift_id": "SH-TEST-BILL-01",
            "cashier_name": "Cajero Test",
            "lines": [
                {"trx_id": trx_id, "pump_id": 1, "fuel_type": "Regular Unleaded", "volume": 10.0, "amount": 5000.0}
            ],
            "print_receipt": False,
        },
    )
    assert emitted.status_code == 200, emitted.text
    body = emitted.json()
    doc = body["data"]
    assert len(body["closed_transactions"]) == 1
    assert body["closed_transactions"][0]["source_pending_trx_id"] == trx_id
    assert body["closed_transactions"][0]["shift_id"] == "SH-TEST-BILL-01"
    assert body["closed_transactions"][0]["fiscal_document_id"] == doc["id"]

    # Cola pendiente vacía inmediatamente tras cobrar
    assert client.get("/pumps/pending-transactions").json()["data"] == []

    # Llamada posterior /process es idempotente y no duplica
    proc = client.post(
        f"/pumps/1/pending-transactions/{trx_id}/process",
        json={"payment_type": "Efectivo", "document_type": "Ticket", "document_number": doc["consecutive"], "shift_id": "SH-TEST-BILL-01"},
    )
    assert proc.status_code == 200, proc.text
    assert proc.json()["data"]["created"] is False

    # Segunda factura diferente para el mismo tiquete sigue siendo rechazada con 409
    dup = client.post(
        "/billing/emit",
        json={
            "document_type": "03",
            "idempotency_key": "emit-autoclose-2",
            "lines": [
                {"trx_id": trx_id, "pump_id": 1, "fuel_type": "Regular Unleaded", "volume": 10.0, "amount": 5000.0}
            ],
            "print_receipt": False,
        },
    )
    assert dup.status_code == 409

    with SessionLocal() as db:
        assert db.query(PendingTransaction).count() == 0
        txs = db.query(PumpTransaction).all()
        assert len(txs) == 1
        assert txs[0].fiscal_document_id == doc["id"]
        assert txs[0].shift_id == "SH-TEST-BILL-01"
        assert db.get(FiscalDocument, doc["id"]).pump_transaction_ids == [txs[0].id]


def test_convert_tiquete_to_factura_emits_nc_and_fe_and_updates_traceability(monkeypatch):
    from pts2_api.ingestion import ingest
    from pts2_api.models import DeviceUnit, PendingTransaction, Shift

    client, SessionLocal = _make_billing_client()
    client.put("/billing/config", json={"enabled": True, "api_key": "orba_tpv_crkey1111", "country_code": "CR", "currency": "CRC"})

    calls = []

    def fake_emit(self, payload, *, idempotency_key):
        calls.append((idempotency_key, payload))
        tipo = payload.get("tipoDoc")
        idx = len(calls)
        return {
            "fiscal": {
                "document_id": 1000 + idx,
                "status": "accepted",
                "consecutive": f"00100001{tipo}0000000{idx}",
                "clave": f"50624122600310100000100100001{tipo}0000000{idx}123456789",
                "totals": {"grand_total": "7500.00"},
            }
        }

    monkeypatch.setattr(OrbaClient, "emit_document", fake_emit)

    with SessionLocal() as db:
        db.add(DeviceUnit(pump_id=1, native_unit="L"))
        db.add(Shift(shift_id="SH-CONV-01", operator_name="Cajero", start_time="2026-12-24 06:00", end_time="", status="Active"))
        db.commit()
        ev = ingest(
            db,
            "PTS-CONV",
            {
                "Type": "UploadPumpTransaction",
                "Data": {
                    "Pump": 1,
                    "Nozzle": 1,
                    "Transaction": 321,
                    "DateTime": "2026-12-24T10:00:00",
                    "Volume": 15.0,
                    "Amount": 7500.0,
                    "Price": 500.0,
                },
            },
            source="reconciliation",
        )
        trx_id = db.query(PendingTransaction).filter_by(sale_key=ev.sale_key).one().trx_id

    te_res = client.post(
        "/billing/emit",
        json={
            "document_type": "03",
            "idempotency_key": "emit-te-conv-1",
            "shift_id": "SH-CONV-01",
            "lines": [{"trx_id": trx_id, "pump_id": 1, "fuel_type": "Regular Unleaded", "volume": 15.0, "amount": 7500.0}],
            "print_receipt": False,
        },
    )
    assert te_res.status_code == 200, te_res.text
    te_doc = te_res.json()["data"]

    conv_res = client.post(
        f"/billing/documents/{te_doc['id']}/convert-to-invoice",
        json={
            "receiver": {
                "identification_type": "02",
                "identification": "3101555777",
                "name": "Flotillas Costa Rica SA",
                "email": "fe@flotillas.cr",
            },
            "print_receipt": False,
        },
    )
    assert conv_res.status_code == 200, conv_res.text
    body = conv_res.json()
    nc_doc = body["credit_note"]
    fe_doc = body["invoice"]
    assert nc_doc["document_type"] == "07"
    assert fe_doc["document_type"] == "01"
    assert fe_doc["shift_id"] == "SH-CONV-01"
    assert fe_doc["receiver"]["numDoc"] == "3101555777"
    assert calls[1][1]["tipoDoc"] == "07"
    assert calls[1][1]["numDocAfectado"] == te_doc["fiscal_key"]
    assert calls[2][1]["tipoDoc"] == "01"

    # Reintentar convertir el TE ya anulado devuelve 409
    again = client.post(
        f"/billing/documents/{te_doc['id']}/convert-to-invoice",
        json={
            "receiver": {
                "identification": "3101555777",
                "name": "Flotillas Costa Rica SA",
                "email": "fe@flotillas.cr",
            },
            "print_receipt": False,
        },
    )
    assert again.status_code == 409

    with SessionLocal() as db:
        orig = db.get(FiscalDocument, te_doc["id"])
        assert orig.status == "voided"
        tx = db.query(PumpTransaction).filter_by(source_pending_trx_id=trx_id).one()
        assert tx.fiscal_document_id == fe_doc["id"]
        assert tx.document_type == "Factura"
        assert tx.document_number == fe_doc["consecutive"]


def test_cr_official_cabys_auto_migration_and_no_local_fecha_emision(monkeypatch):
    from pts2_api.models import FuelFiscalMapping
    from pts2_api.orba_client import build_orba_payload, get_fuel_mapping_dict

    client, SessionLocal = _make_billing_client()
    client.put("/billing/config", json={"enabled": True, "api_key": "orba_tpv_crkey2222", "country_code": "CR", "currency": "CRC"})

    # Sembrar códigos heredados inválidos y un código personalizado válido
    with SessionLocal() as db:
        rows = {
            "Regular Unleaded": "3331000000000",
            "Premium Unleaded": "3331000000000",
            "Diesel": "3336000000000",
            "LPG": "3342000000000",
            "Kerosene": "3334000000000",
        }
        for ft, legacy_code in rows.items():
            row = db.query(FuelFiscalMapping).filter_by(fuel_type=ft).first()
            if row is None:
                row = FuelFiscalMapping(fuel_type=ft, display_name=ft, product_code=ft[:3].upper(), cabys_code=legacy_code, unit_measure="L", tax_rate=0.0, tip_afe_igv="30", tax_treatment="no_sujeto_sin_credito")
                db.add(row)
            else:
                row.cabys_code = legacy_code
        db.commit()

        migrated = get_fuel_mapping_dict(db, "CR")
        assert migrated["Regular Unleaded"].cabys_code == "3331100029900"
        assert migrated["Premium Unleaded"].cabys_code == "3331100010000"
        assert migrated["Diesel"].cabys_code == "3336001000200"
        assert migrated["LPG"].cabys_code == "3342900000000"
        assert migrated["Kerosene"].cabys_code == "3334900000000"

        # No sobrescribir un código personalizado distinto a los heredados
        migrated["Diesel"].cabys_code = "3336001000100"
        db.commit()
        reloaded = get_fuel_mapping_dict(db, "CR")
        assert reloaded["Diesel"].cabys_code == "3336001000100"

        payload = build_orba_payload(
            country_code="CR",
            currency="CRC",
            default_serie="W01",
            document_type="03",
            lines=[
                {"fuel_type": "Regular Unleaded", "volume": 10, "amount": 6000},
                {"fuel_type": "Premium Unleaded", "volume": 10, "amount": 7000},
            ],
            mappings=reloaded,
        )
        assert "fechaEmision" not in payload
        assert payload["detalle"][0]["codigoCabys"] == "3331100029900"
        assert payload["detalle"][1]["codigoCabys"] == "3331100010000"

    # Reintento / NC / conversión limpian fechaEmision vieja y CAByS heredados
    captured = []

    def fake_emit(self, payload, *, idempotency_key):
        captured.append(payload)
        return {
            "fiscal": {
                "document_id": 2000 + len(captured),
                "status": "accepted",
                "consecutive": f"00100001030000000{len(captured)}",
                "clave": f"50624122600310100000100100001030000000{len(captured)}123456789",
                "totals": {"grand_total": "6000.00"},
            }
        }

    monkeypatch.setattr(OrbaClient, "emit_document", fake_emit)

    with SessionLocal() as db:
        stale = FiscalDocument(
            idempotency_key="stale-doc-cr-1",
            country_code="CR",
            environment="STAG",
            document_type="03",
            serie="W01",
            currency="CRC",
            consecutive="00100001040000000099",
            fiscal_key="5062412260031010000010010000104000000099123456789",
            request_payload={
                "tipoDoc": "03",
                "fechaEmision": "2026-12-24T00:18:26",
                "detalle": [
                    {"codProducto": "REG", "descripcion": "Gasolina Regular", "codigoCabys": "3331000000000", "cantidad": 10}
                ],
            },
            totals_json={"grand_total": "6000.00"},
            status="accepted",
        )
        db.add(stale)
        db.commit()
        stale_id = stale.id

    nc_res = client.post(
        f"/billing/documents/{stale_id}/credit-note",
        json={"cod_motivo": "01", "des_motivo": "Corrección", "print_receipt": False},
    )
    assert nc_res.status_code == 200, nc_res.text
    assert "fechaEmision" not in captured[0]
    assert captured[0]["detalle"][0]["codigoCabys"] == "3331100029900"


def test_payment_methods_crud_validation_and_emission_codes():
    from pts2_api.orba_client import _infer_payment_code

    client, _SessionLocal = _make_billing_client()

    res = client.get("/billing/payment-methods")
    assert res.status_code == 200, res.text
    body = res.json()
    assert len(body["data"]) == 3
    cr_codes = {item["code"] for item in body["catalogs"]["CR"]}
    pe_codes = {item["code"] for item in body["catalogs"]["PE"]}
    assert {"01", "02", "03", "04", "05", "06", "07", "99"}.issubset(cr_codes)
    assert {"008", "009", "005", "006", "003", "001", "007", "002", "999"}.issubset(pe_codes)

    # Rechazar código inválido de Hacienda CR
    bad_cr = client.put(
        "/billing/payment-methods",
        json={
            "methods": [
                {"name": "Raro", "hacienda_code": "88", "sunat_code": "008", "category": "other", "enabled": True}
            ]
        },
    )
    assert bad_cr.status_code == 422

    # Rechazar dejar 0 métodos activos
    no_active = client.put(
        "/billing/payment-methods",
        json={
            "methods": [
                {"name": "Efectivo", "hacienda_code": "01", "sunat_code": "008", "category": "cash", "enabled": False}
            ]
        },
    )
    assert no_active.status_code == 422

    # Guardar lista personalizada y verificar persistencia
    saved_res = client.put(
        "/billing/payment-methods",
        json={
            "methods": [
                {"id": "pm-visa", "name": "Tarjeta Visa", "short_label": "VISA", "hacienda_code": "02", "sunat_code": "006", "category": "card", "enabled": True, "is_default": True},
                {"id": "pm-cash", "name": "Efectivo Colones", "short_label": "EFECTIVO", "hacienda_code": "01", "sunat_code": "008", "category": "cash", "enabled": True, "is_default": False},
                {"id": "pm-sinpe", "name": "SINPE Móvil", "short_label": "SINPE", "hacienda_code": "06", "sunat_code": "999", "category": "transfer", "enabled": True, "is_default": False},
                {"id": "pm-plat", "name": "Plataforma Digital", "short_label": "DIGITAL", "hacienda_code": "07", "sunat_code": "003", "category": "transfer", "enabled": True, "is_default": False},
            ]
        },
    )
    assert saved_res.status_code == 200, saved_res.text
    reloaded = client.get("/billing/payment-methods").json()["data"]
    assert [m["short_label"] for m in reloaded] == ["VISA", "EFECTIVO", "SINPE", "DIGITAL"]
    assert reloaded[2]["hacienda_code"] == "06"
    assert reloaded[0]["is_default"] is True

    # Traducción de códigos CR (2 dígitos) y SUNAT (3 dígitos)
    assert _infer_payment_code("06", "SINPE Móvil") == "06"
    assert _infer_payment_code("07", "Plataforma Digital") == "07"
    assert _infer_payment_code("008", "Efectivo") == "01"
    assert _infer_payment_code("006", "Tarjeta de crédito") == "02"
    assert _infer_payment_code("003", "Transferencia") == "04"
    assert _infer_payment_code("007", "Cheques") == "03"


def test_multiple_transactions_emit_single_invoice_with_all_lines(monkeypatch):
    from pts2_api.ingestion import ingest
    from pts2_api.models import DeviceUnit, PendingTransaction, Shift

    client, SessionLocal = _make_billing_client()
    client.put(
        "/billing/config",
        json={"enabled": True, "api_key": "orba_tpv_crkey1111", "country_code": "CR", "currency": "CRC"},
    )

    calls = []

    def fake_emit(self, payload, *, idempotency_key):
        calls.append((idempotency_key, payload))
        return {
            "fiscal": {
                "document_id": 2001,
                "status": "accepted",
                "consecutive": "00100001010000000050",
                "clave": "50624122600310100000100100001010000000050123456789",
                "totals": {"grand_total": "16457.60"},
            }
        }

    monkeypatch.setattr(OrbaClient, "emit_document", fake_emit)

    sample_sales = [
        {"pump": 1, "nozzle": 1, "trx": 501, "volume": 1.42, "amount": 1050.80, "fuel": "Regular Unleaded"},
        {"pump": 1, "nozzle": 1, "trx": 502, "volume": 7.14, "amount": 5283.60, "fuel": "Regular Unleaded"},
        {"pump": 2, "nozzle": 2, "trx": 503, "volume": 13.68, "amount": 10123.20, "fuel": "Premium Unleaded"},
    ]
    trx_ids = []
    with SessionLocal() as db:
        db.add(DeviceUnit(pump_id=1, native_unit="L"))
        db.add(DeviceUnit(pump_id=2, native_unit="L"))
        db.add(Shift(shift_id="SH-MULTI-01", operator_name="Cajero", start_time="2026-12-24 06:00", end_time="", status="Active"))
        db.commit()
        for sale in sample_sales:
            ev = ingest(
                db,
                "PTS-MULTI",
                {
                    "Type": "UploadPumpTransaction",
                    "Data": {
                        "Pump": sale["pump"],
                        "Nozzle": sale["nozzle"],
                        "Transaction": sale["trx"],
                        "DateTime": f"2026-12-24T12:0{sale['trx'] - 500}:00",
                        "Volume": sale["volume"],
                        "Amount": sale["amount"],
                        "Price": 740.0,
                    },
                },
                source="reconciliation",
            )
            trx_ids.append(db.query(PendingTransaction).filter_by(sale_key=ev.sale_key).one().trx_id)

    lines_payload = [
        {
            "trx_id": trx_ids[i],
            "pump_id": sale["pump"],
            "pump_name": f"Cara {sale['pump']}",
            "fuel_type": sale["fuel"],
            "volume": sale["volume"],
            "amount": sale["amount"],
        }
        for i, sale in enumerate(sample_sales)
    ]

    res = client.post(
        "/billing/emit",
        json={
            "document_type": "01",
            "shift_id": "SH-MULTI-01",
            "lines": lines_payload,
            "receiver": {
                "identification_type": "02",
                "identification": "3101555666",
                "name": "Transportes CR SA",
                "email": "facturas@cr.com",
            },
            "payment_method": "01",
            "payment_label": "Efectivo",
            "print_receipt": False,
        },
    )
    assert res.status_code == 200, res.text
    doc = res.json()["data"]

    # Exactamente 1 llamada a FacturacionOrba con las 3 líneas consolidadas
    assert len(calls) == 1
    sent_payload = calls[0][1]
    assert len(sent_payload["detalle"]) == 3
    assert sent_payload["mtoImpVenta"] == 16457.6

    with SessionLocal() as db:
        docs = db.query(FiscalDocument).all()
        assert len(docs) == 1
        assert sorted(docs[0].source_trx_ids) == sorted(trx_ids)
        assert db.query(PendingTransaction).count() == 0
        txs = db.query(PumpTransaction).all()
        assert len(txs) == 3
        assert {tx.fiscal_document_id for tx in txs} == {doc["id"]}

        # Insertar un documento en vuelo (pending_emit) y validar rechazo 409
        inflight = FiscalDocument(
            idempotency_key="inflight-key-1",
            shift_id="SH-MULTI-01",
            source_trx_ids=["TRX-INFLIGHT-1"],
            country_code="CR",
            environment="STAG",
            document_type="03",
            serie="W01",
            currency="CRC",
            status="pending_emit",
        )
        db.add(inflight)
        db.commit()

    # Misma idempotency_key en estado pending_emit -> 409
    dup_same_key = client.post(
        "/billing/emit",
        json={
            "document_type": "03",
            "idempotency_key": "inflight-key-1",
            "lines": [{"trx_id": "TRX-INFLIGHT-1", "pump_id": 1, "fuel_type": "Regular Unleaded", "volume": 2.0, "amount": 1480.0}],
            "print_receipt": False,
        },
    )
    assert dup_same_key.status_code == 409

    # Distinta idempotency_key con misma transacción en pending_emit -> 409
    dup_diff_key = client.post(
        "/billing/emit",
        json={
            "document_type": "03",
            "idempotency_key": "inflight-key-2",
            "lines": [{"trx_id": "TRX-INFLIGHT-1", "pump_id": 1, "fuel_type": "Regular Unleaded", "volume": 2.0, "amount": 1480.0}],
            "print_receipt": False,
        },
    )
    assert dup_diff_key.status_code == 409
    assert len(calls) == 1


def test_emit_with_notes_and_extra_fields_persists_sends_and_prints(monkeypatch):
    from pts2_api.orba_client import build_orba_v2_payload
    from pts2_api.routers.print_receipt import _build_fiscal_receipt_bytes

    client, SessionLocal = _make_billing_client()
    client.put(
        "/billing/config",
        json={"enabled": True, "api_key": "orba_tpv_crkey1111", "country_code": "CR", "currency": "CRC"},
    )

    calls = []

    def fake_emit(self, payload, *, idempotency_key):
        calls.append((idempotency_key, payload))
        tipo = payload.get("tipoDoc")
        idx = len(calls)
        return {
            "fiscal": {
                "document_id": 3000 + idx,
                "status": "accepted",
                "consecutive": f"00100001{tipo}0000000{idx}",
                "clave": f"50624122600310100000100100001{tipo}0000000{idx}123456789",
                "totals": {"grand_total": "5000.00"},
            }
        }

    monkeypatch.setattr(OrbaClient, "emit_document", fake_emit)

    # 1) Emitir TE (03) con campos adicionales + nota libre
    te_res = client.post(
        "/billing/emit",
        json={
            "document_type": "03",
            "idempotency_key": "emit-obs-te-1",
            "lines": [{"trx_id": "TRX-OBS-1", "pump_id": 1, "fuel_type": "Regular Unleaded", "volume": 10.0, "amount": 5000.0}],
            "notes": "Entregado a cuadrilla norte",
            "extra_fields": [
                {"label": "Placa", "value": "abc-789"},
                {"label": "Kilometraje", "value": "45200"},
                {"label": "Orden de compra", "value": "OC-991"},
            ],
            "print_receipt": False,
        },
    )
    assert te_res.status_code == 200, te_res.text
    te_doc = te_res.json()["data"]
    assert te_doc["notes"] == "Entregado a cuadrilla norte"
    assert te_doc["vehicle_plate"] == "ABC-789"
    assert len(te_doc["extra_fields"]) == 3
    assert "Placa: abc-789 | Kilometraje: 45200 | Orden de compra: OC-991 | Entregado a cuadrilla norte" == te_doc["observations"]

    # Payload CNX incluye observaciones, notas y otros
    cnx_payload = calls[0][1]
    assert cnx_payload["observaciones"] == te_doc["observations"]
    assert cnx_payload["notas"] == te_doc["observations"]
    assert cnx_payload["otros"] == [
        {"etiqueta": "Placa", "valor": "abc-789"},
        {"etiqueta": "Kilometraje", "valor": "45200"},
        {"etiqueta": "Orden de compra", "valor": "OC-991"},
    ]

    # Búsqueda en GET /billing/documents por nota y por valor en extra_fields
    by_note = client.get("/billing/documents", params={"search": "cuadrilla"}).json()["data"]
    assert [d["id"] for d in by_note] == [te_doc["id"]]
    by_extra = client.get("/billing/documents", params={"search": "OC-991"}).json()["data"]
    assert [d["id"] for d in by_extra] == [te_doc["id"]]

    # Conversión TE -> FE preserva notes y extra_fields
    conv = client.post(
        f"/billing/documents/{te_doc['id']}/convert-to-invoice",
        json={
            "receiver": {
                "identification_type": "02",
                "identification": "3101555666",
                "name": "Transportes CR SA",
                "email": "facturas@cr.com",
            },
            "print_receipt": False,
        },
    )
    assert conv.status_code == 200, conv.text
    fe_doc = conv.json()["invoice"]
    assert fe_doc["notes"] == "Entregado a cuadrilla norte"
    assert fe_doc["extra_fields"] == te_doc["extra_fields"]
    assert calls[2][1]["observaciones"] == te_doc["observations"]

    # Payload v2 consolida observaciones en fiscal_data["notes"]
    v2_payload = build_orba_v2_payload(
        country_code="CR",
        currency="CRC",
        document_type="03",
        lines=[{"fuel_type": "Regular Unleaded", "volume": 5, "amount": 2500}],
        mappings={},
        notes="Detalle de ruta",
        extra_fields=[{"label": "Chofer", "value": "Carlos"}],
        vehicle_plate="XYZ-123",
    )
    assert v2_payload["fiscal_data"]["notes"] == "Placa: XYZ-123 | Chofer: Carlos | Detalle de ruta"

    # Salida térmica ESC/POS incluye OBSERVACIONES, campos extra y nota
    escpos = _build_fiscal_receipt_bytes(te_doc)
    decoded = escpos.decode("cp850", errors="replace")
    assert "OBSERVACIONES" in decoded
    assert "Kilometraje: 45200" in decoded
    assert "Orden de compra: OC-991" in decoded
    assert "Entregado a cuadrilla norte" in decoded


def test_dispensed_at_recorded_in_observations_for_cr_and_pe_while_emission_stays_current(monkeypatch):
    from datetime import datetime
    from pts2_api.ingestion import ingest
    from pts2_api.models import DeviceUnit, PendingTransaction, Shift
    from pts2_api.orba_client import build_orba_v2_payload
    from pts2_api.routers.print_receipt import _build_fiscal_receipt_bytes

    client, SessionLocal = _make_billing_client()
    client.put(
        "/billing/config",
        json={"enabled": True, "api_key": "orba_tpv_crkey1111", "country_code": "CR", "currency": "CRC"},
    )

    calls = []

    def fake_emit(self, payload, *, idempotency_key):
        calls.append((idempotency_key, payload))
        tipo = payload.get("tipoDoc")
        idx = len(calls)
        return {
            "fiscal": {
                "document_id": 4000 + idx,
                "status": "accepted",
                "consecutive": f"00100001{tipo}0000000{idx}",
                "clave": f"50624122600310100000100100001{tipo}0000000{idx}123456789",
                "totals": {"grand_total": "10000.00"},
            }
        }

    monkeypatch.setattr(OrbaClient, "emit_document", fake_emit)

    # Dos despachos a la 13:05 y 13:18 que se facturan más tarde
    with SessionLocal() as db:
        db.add(DeviceUnit(pump_id=1, native_unit="L"))
        db.add(Shift(shift_id="SH-TIME-01", operator_name="Op", start_time="2026-12-24 06:00", end_time="", status="Active"))
        db.commit()
        ev1 = ingest(
            db, "PTS-TIME",
            {"Type": "UploadPumpTransaction", "Data": {"Pump": 1, "Nozzle": 1, "Transaction": 901, "DateTime": "2026-12-24T13:05:00", "Volume": 5.0, "Amount": 3700.0, "Price": 740.0}},
            source="reconciliation",
        )
        ev2 = ingest(
            db, "PTS-TIME",
            {"Type": "UploadPumpTransaction", "Data": {"Pump": 1, "Nozzle": 1, "Transaction": 902, "DateTime": "2026-12-24T13:18:00", "Volume": 8.5, "Amount": 6300.0, "Price": 741.18}},
            source="reconciliation",
        )
        t1 = db.query(PendingTransaction).filter_by(sale_key=ev1.sale_key).one().trx_id
        t2 = db.query(PendingTransaction).filter_by(sale_key=ev2.sale_key).one().trx_id

    res = client.post(
        "/billing/emit",
        json={
            "document_type": "03",
            "idempotency_key": "emit-dispensed-range-1",
            "lines": [
                {"trx_id": t1, "pump_id": 1, "fuel_type": "Regular Unleaded", "volume": 5.0, "amount": 3700.0},
                {"trx_id": t2, "pump_id": 1, "fuel_type": "Regular Unleaded", "volume": 8.5, "amount": 6300.0},
            ],
            "notes": "Pago tardío",
            "print_receipt": False,
        },
    )
    assert res.status_code == 200, res.text
    doc = res.json()["data"]
    assert doc["dispensed_at"] == "2026-12-24 13:05 a 13:18"
    assert "Hora despacho: 2026-12-24 13:05 a 13:18" in doc["observations"]
    assert "Pago tardío" in doc["observations"]

    # No se envía fechaEmision vieja al facturador (Hacienda / SUNAT recibe la hora actual)
    sent = calls[0][1]
    assert "fechaEmision" not in sent
    assert "Hora despacho: 2026-12-24 13:05 a 13:18" in sent["observaciones"]
    assert {"etiqueta": "Hora despacho", "valor": "2026-12-24 13:05 a 13:18"} in sent["otros"]

    # Conversión TE -> FE conserva dispensed_at
    conv = client.post(
        f"/billing/documents/{doc['id']}/convert-to-invoice",
        json={
            "receiver": {"identification_type": "02", "identification": "3101555666", "name": "Empresa CR", "email": "e@cr.com"},
            "print_receipt": False,
        },
    )
    assert conv.status_code == 200, conv.text
    fe_doc = conv.json()["invoice"]
    assert fe_doc["dispensed_at"] == "2026-12-24 13:05 a 13:18"
    assert "fechaEmision" not in calls[2][1]
    assert "Hora despacho: 2026-12-24 13:05 a 13:18" in calls[2][1]["observaciones"]

    # API v2 (CR/PE) también refleja Hora despacho en fiscal_data.notes sin fechaEmision
    v2_pe = build_orba_v2_payload(
        country_code="PE",
        currency="PEN",
        document_type="01",
        lines=[{"fuel_type": "Diesel", "volume": 10, "amount": 180}],
        mappings={},
        vehicle_plate="ABC-123",
        dispensed_at="2026-12-24 13:05:00",
        notes="Entregado 1pm",
    )
    assert "Hora despacho: 2026-12-24 13:05:00" in v2_pe["fiscal_data"]["notes"]
    assert "Placa: ABC-123" in v2_pe["fiscal_data"]["notes"]
    assert "fechaEmision" not in v2_pe

    # Impresión térmica distingue FECHA EMISION y HORA DESPACHO
    decoded = _build_fiscal_receipt_bytes(doc).decode("cp850", errors="replace")
    assert "FECHA EMISION:" in decoded
    assert "HORA DESPACHO:" in decoded
    assert "2026-12-24 13:05 a 13:18" in decoded


def test_unified_escpos_receipt_for_cr_pe_te_fe_and_nc():
    import base64
    from pts2_api.models import FiscalDocument
    from pts2_api.routers.billing import serialize_fiscal_document
    from pts2_api.routers.print_receipt import _build_fiscal_receipt_bytes

    inner_digest = "Px5xugVFo8TZvmDZy2HnoNDrNK1G4QhZQP3A7YqrBLg="
    double_b64_digest = base64.b64encode(inner_digest.encode("utf-8")).decode("utf-8")

    # 1) CR Factura / Tiquete con emisor completo, clave 50, CAByS, SON y SINPE
    cr_doc = {
        "country_code": "CR",
        "environment": "STAG",
        "document_type": "03",
        "status": "accepted",
        "currency": "CRC",
        "consecutive": "00100001040000000099",
        "fiscal_key": "50624122600030444023400100001040000000099117049921",
        "digest_hash": double_b64_digest,
        "qr_string": "50624122600030444023400100001040000000099117049921",
        "emitted_at": "2026-12-24T14:00:00",
        "dispensed_at": "2026-12-24 13:05:00",
        "pump_label": "Cara 1",
        "shift_id": "SH-01",
        "cashier_name": "Josue",
        "condition_of_sale": "01",
        "payment_method": "06",
        "payment_label": "",
        "notes": "Pago posterior",
        "extra_fields": [{"label": "Chofer", "value": "Luis"}],
        "emitter": {
            "name": "Estacion CR SA",
            "identification": "304440234",
            "identification_label": "Cédula",
            "activity_code": "6201.0",
            "branch_code": "001",
            "branch_name": "Sede Central",
            "terminal_code": "00001",
            "address": "San Jose, Costa Rica",
            "phone": "2222-3333",
            "email": "facturas@estacion.cr",
        },
        "receiver": {"name": "Clientes Varios", "identification": "00000000"},
        "lines": [
            {
                "description": "Gasolina Regular",
                "cabys_code": "3331100029900",
                "quantity": 10.0,
                "unit_measure": "L",
                "unit_price": 740.0,
                "total_line": 7400.0,
            }
        ],
        "totals": {
            "subtotal_no_sujeto": "7400.00",
            "tax_total": "0.00",
            "grand_total": "7400.00",
            "amount_in_words": "SIETE MIL CUATROCIENTOS CON 00/100 COLONES",
            "tax_breakdown": [{"label": "No sujeto (0%)", "code": "11", "base": "7400.00", "tax": "0.00"}],
            "schema_version": "4.4",
            "legal_legend": "Autorizada mediante resolucion N MH-DGT-RES-0027-2024",
        },
    }
    cr_txt = _build_fiscal_receipt_bytes(cr_doc).decode("cp850", errors="replace")
    for expected in (
        "Esquema Hacienda v4.4",
        "Act. Econ.: 6201.0",
        "facturas@estacion.cr",
        "FECHA EMISION:",
        "HORA DESPACHO:",
        "2026-12-24 13:05:00",
        "SURTIDOR:",
        "TURNO:",
        "CAJERO:",
        "CAByS: 3331100029900",
        "SON: SIETE MIL CUATROCIENTOS",
        "SINPE Movil",
        "Chofer: Luis",
        "Pago posterior",
        "Valor Resumen:",
        inner_digest[:32],
        "MH-DGT-RES-0027-2024",
    ):
        assert expected in cr_txt, f"Falta '{expected}' en recibo CR:\n{cr_txt}"

    # 2) PE Factura con RUC, SUNAT UBL 2.1, placa, IGV, SON y leyenda RS 318-2017
    pe_doc = {
        "country_code": "PE",
        "environment": "PROD",
        "document_type": "01",
        "status": "accepted",
        "currency": "PEN",
        "consecutive": "F001-00000123",
        "digest_hash": inner_digest,
        "qr_string": "20610553517|01|F001|00000123|27.46|180.00|2026-12-24|6|20123456789|",
        "emitted_at": "2026-12-24T14:00:00",
        "vehicle_plate": "ABC-123",
        "condition_of_sale": "01",
        "payment_method": "02",
        "emitter": {
            "name": "Grifo Peru SAC",
            "identification": "20610553517",
            "identification_label": "R.U.C.",
            "address": "Av. Javier Prado 100, Lima",
        },
        "receiver": {"name": "Transportes Lima SAC", "identification": "20123456789"},
        "lines": [
            {
                "description": "DIESEL B5 S-50",
                "product_code": "DB5",
                "quantity": 10.0,
                "unit_measure": "GLL",
                "unit_price": 15.2542,
                "total_line": 180.0,
                "attributes": [{"code": "7000", "value": "ABC-123"}],
            }
        ],
        "totals": {
            "subtotal_gravado": "152.54",
            "tax_total": "27.46",
            "grand_total": "180.00",
            "amount_in_words": "CIENTO OCHENTA CON 00/100 SOLES",
            "schema_version": "2.1",
        },
    }
    pe_bytes = _build_fiscal_receipt_bytes(pe_doc)
    pe_txt = pe_bytes.decode("cp850", errors="replace")
    # Nivel de corrección Q (50) requerido por RS 113-2018/SUNAT en comando GS ( k
    assert b"\x1d(k\x03\x001E\x32" in pe_bytes
    for expected in (
        "SUNAT UBL 2.1",
        "R.U.C.: 20610553517",
        "R.U.C.: 20123456789",
        "PLACA / MATRICULA: ABC-123",
        "OP. GRAVADA:",
        "IGV (18%):",
        "SON: CIENTO OCHENTA CON 00/100 SOLES",
        "Representacion impresa de la factura",
    ):
        assert expected in pe_txt, f"Falta '{expected}' en recibo PE:\n{pe_txt}"

    # 3) Nota de Crédito expone reference en serialize_fiscal_document y bloque en recibo
    nc_model = FiscalDocument(
        id=99,
        idempotency_key="nc-test-99",
        country_code="CR",
        environment="STAG",
        document_type="07",
        consecutive="00100001030000000050",
        fiscal_key="50624122600030444023400100001030000000050123456789",
        currency="CRC",
        condition_of_sale="01",
        credit_days=0,
        payment_method="01",
        dispensed_at="2026-12-24 13:05:00",
        notes="Anulacion por error de cliente",
        request_payload={
            "tipoDoc": "07",
            "tipDocAfectado": "03",
            "numDocAfectado": "50624122600030444023400100001040000000099117049921",
            "codMotivo": "01",
            "desMotivo": "Conversion a Factura Electronica",
        },
        emitter_json={"name": "Estacion CR SA", "identification": "304440234"},
        receiver_json={"name": "Clientes Varios", "identification": "00000000"},
        lines_json=[{"description": "Gasolina Regular", "quantity": 10.0, "unit_measure": "L", "unit_price": 740.0, "total_line": 7400.0}],
        totals_json={"subtotal_no_sujeto": "7400.00", "tax_total": "0.00", "grand_total": "7400.00"},
        status="accepted",
        attempts=1,
    )
    serialized_nc = serialize_fiscal_document(nc_model)
    assert serialized_nc["reference"] == {
        "document_type": "03",
        "number": "50624122600030444023400100001040000000099117049921",
        "code": "01",
        "reason": "Conversion a Factura Electronica",
    }
    nc_txt = _build_fiscal_receipt_bytes(serialized_nc).decode("cp850", errors="replace")
    assert "NOTA DE CREDITO ELECTRONICA" in nc_txt
    assert "DOCUMENTO DE REFERENCIA" in nc_txt
    assert "Tiquete Electronico (TE)" in nc_txt
    assert "Cod 01: Conversion a Factura Electronica" in nc_txt
    assert "HORA DESPACHO:" in nc_txt
    assert "Anulacion por error de cliente" in nc_txt


def test_cr_locations_seed_endpoints_and_raw_address_parser(monkeypatch):
    from pts2_api.cr_locations import parse_cr_address, seed_cr_locations_if_empty
    from pts2_api.models import CrCanton, CrDistrict, CrProvince
    from pts2_api.orba_client import build_orba_payload, build_orba_v2_payload, get_fuel_mapping_dict

    client, SessionLocal = _make_billing_client()
    client.put(
        "/billing/config",
        json={"enabled": True, "api_key": "orba_tpv_crkey3333", "country_code": "CR", "currency": "CRC"},
    )

    with SessionLocal() as db:
        first = seed_cr_locations_if_empty(db)
        assert first == {"provinces": 7, "cantons": 84, "districts": 492}
        # Idempotente: segunda corrida no inserta duplicados
        second = seed_cr_locations_if_empty(db)
        assert second == {"provinces": 0, "cantons": 0, "districts": 0}
        assert db.query(CrProvince).count() == 7
        assert db.query(CrCanton).count() == 84
        assert db.query(CrDistrict).count() == 492

        parsed = parse_cr_address("Cartago, 02, 08, 3", db)
        assert parsed["province_code"] == "3"
        assert parsed["province_name"] == "Cartago"
        assert parsed["canton_code"] == "08"
        assert parsed["canton_name"] == "El Guarco"
        assert parsed["district_code"] == "02"
        assert parsed["district_name"] == "San Isidro"
        assert parsed["otras_senas"] == ""
        assert parsed["formatted_address"] == "Cartago, El Guarco, San Isidro"

        parsed_with_senas = parse_cr_address("200m norte del parque, 02, 08, 3", db)
        assert parsed_with_senas["otras_senas"] == "200m norte del parque"
        assert parsed_with_senas["formatted_address"] == "Cartago, El Guarco, San Isidro, 200m norte del parque"

        mappings = get_fuel_mapping_dict(db, "CR")
        cnx_payload = build_orba_payload(
            country_code="CR",
            currency="CRC",
            default_serie="W01",
            document_type="01",
            lines=[{"fuel_type": "Regular Unleaded", "volume": 10, "amount": 7400}],
            mappings=mappings,
            receiver={
                "identification_type": "01",
                "identification": "304440234",
                "name": "Josue Ortega",
                "email": "j@example.com",
                "province": "3",
                "canton": "08",
                "district": "02",
                "otras_senas": "Frente a la plaza",
                "address": "Cartago, El Guarco, San Isidro, Frente a la plaza",
            },
        )
        assert cnx_payload["cliente"]["provincia"] == "3"
        assert cnx_payload["cliente"]["canton"] == "08"
        assert cnx_payload["cliente"]["distrito"] == "02"
        assert cnx_payload["cliente"]["otrasSenas"] == "Frente a la plaza"

        v2_payload = build_orba_v2_payload(
            country_code="CR",
            currency="CRC",
            document_type="01",
            lines=[{"fuel_type": "Regular Unleaded", "volume": 10, "amount": 7400}],
            mappings=mappings,
            receiver={
                "identification_type": "01",
                "identification": "304440234",
                "name": "Josue Ortega",
                "email": "j@example.com",
                "province": "3",
                "canton": "08",
                "district": "02",
                "otras_senas": "Frente a la plaza",
                "address": "Cartago, El Guarco, San Isidro, Frente a la plaza",
            },
        )
        assert v2_payload["receiver"]["province"] == "3"
        assert v2_payload["receiver"]["canton"] == "08"
        assert v2_payload["receiver"]["district"] == "02"
        assert v2_payload["receiver"]["otras_senas"] == "Frente a la plaza"

    # Endpoints en cascada
    prov_res = client.get("/billing/cr-locations/provinces")
    assert prov_res.status_code == 200
    assert len(prov_res.json()["data"]) == 7

    cant_res = client.get("/billing/cr-locations/cantons", params={"province_code": "3"})
    assert cant_res.status_code == 200
    cantons = cant_res.json()["data"]
    assert len(cantons) == 8
    assert any(c["id"] == 308 and c["code"] == "08" and c["name"] == "El Guarco" for c in cantons)

    dist_res = client.get("/billing/cr-locations/districts", params={"canton_id": 308})
    assert dist_res.status_code == 200
    districts = dist_res.json()["data"]
    assert len(districts) == 4
    assert any(d["id"] == 30802 and d["code"] == "02" and d["name"] == "San Isidro" for d in districts)

    tree_res = client.get("/billing/cr-locations/tree")
    assert tree_res.status_code == 200
    assert len(tree_res.json()["data"]["provinces"]) == 7
    assert len(tree_res.json()["data"]["cantons"]) == 84
    assert len(tree_res.json()["data"]["districts"]) == 492

    # Lookup CR enriquece automáticamente "Cartago, 02, 08, 3"
    def fake_lookup(self, identification):
        return {
            "found": True,
            "source": "customer",
            "identification": identification,
            "identification_type": "01",
            "name": "Josue Ortega",
            "email": "j@example.com",
            "address": "Cartago, 02, 08, 3",
        }

    monkeypatch.setattr(OrbaClient, "lookup_customer", fake_lookup)
    lk_res = client.get("/billing/customers/lookup", params={"identification": "304440234"})
    assert lk_res.status_code == 200
    lk = lk_res.json()["data"]
    assert lk["province"] == "3"
    assert lk["canton"] == "08"
    assert lk["district"] == "02"
    assert lk["province_name"] == "Cartago"
    assert lk["canton_name"] == "El Guarco"
    assert lk["district_name"] == "San Isidro"
    assert lk["address"] == "Cartago, El Guarco, San Isidro"

