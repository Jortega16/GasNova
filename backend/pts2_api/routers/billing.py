"""Router de facturación electrónica (integración FacturacionOrba CR/PE)."""

from __future__ import annotations

import hashlib
import json
import logging
from datetime import datetime, timedelta
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Path, Query
from pydantic import BaseModel, Field
from sqlalchemy import Text, cast, or_
from sqlalchemy.orm import Session

from ..cr_locations import (
    get_cr_locations_tree,
    list_cr_cantons,
    list_cr_districts,
    list_cr_provinces,
    parse_cr_address,
)
from ..database import get_db
from ..models import FiscalDocument, FuelFiscalMapping, PendingTransaction, PumpTransaction
from ..transaction_store import complete_pending_transaction, serialize_completed_transaction
from ..orba_client import (
    DEFAULT_ORBA_PROD_URL,
    DEFAULT_ORBA_SANDBOX_URL,
    HACIENDA_CR_PAYMENT_METHODS,
    LEGACY_INVALID_CR_CABYS,
    OrbaClient,
    OrbaError,
    OrbaRetryableError,
    OrbaValidationError,
    SUNAT_PE_PAYMENT_METHODS,
    VALID_CR_PAYMENT_CODES,
    VALID_PE_PAYMENT_CODES,
    build_orba_payload,
    build_orba_v2_payload,
    format_observations,
    get_fuel_mapping_dict,
    get_orba_settings,
    get_pos_payment_methods,
    ORBA_AVAILABLE_COUNTRIES,
    is_v2_api_key,
    mask_api_key,
    sanitize_extra_fields,
    save_pos_payment_methods,
    seed_fuel_fiscal_mappings,
    serialize_fuel_mapping,
    upsert_system_setting,
)

logger = logging.getLogger("pts2_api.billing")

router = APIRouter(prefix="/billing", tags=["billing"])


def _ensure_country_available(cfg: dict[str, Any]) -> None:
    country = str(cfg.get("country_code") or "CR").upper()
    if country not in ORBA_AVAILABLE_COUNTRIES:
        raise HTTPException(
            status_code=409,
            detail=f"Facturación Orba no disponible para {country}: faltan credenciales y pruebas de integración.",
        )


# ─── Schemas ──────────────────────────────────────────────────────────────────

class FuelMappingUpdateItem(BaseModel):
    fuel_type: str
    display_name: Optional[str] = None
    product_code: Optional[str] = None
    cabys_code: Optional[str] = None
    unit_measure: Optional[str] = None
    tax_rate: Optional[float] = None
    tip_afe_igv: Optional[str] = None
    tax_treatment: Optional[str] = None


class BillingConfigUpdate(BaseModel):
    tenant_id: str = "default"
    environment: str = "sandbox"
    api_key: Optional[str] = None  # legado global; las nuevas integraciones usan secret_ref
    enabled: Optional[bool] = None
    base_url: Optional[str] = None
    secret_ref: Optional[str] = None
    country_code: Optional[str] = None
    es_prueba: Optional[bool] = None
    default_serie: Optional[str] = None
    currency: Optional[str] = None
    auto_emit: Optional[bool] = None
    auto_print: Optional[bool] = None
    sync_profile: bool = False
    fuel_mappings: Optional[list[FuelMappingUpdateItem]] = None


class BillingIntegrationInput(BaseModel):
    tenant_id: str = Field(min_length=1, max_length=100)
    name: str = Field(min_length=1, max_length=150)
    environment: str = "sandbox"
    endpoint: str = Field(min_length=1, max_length=500)
    api_key: Optional[str] = None
    api_mode: str = "legacy"
    series: str = "W01"
    test_mode: bool = True
    country_code: str = "CR"
    currency: str = "CRC"
    enabled: bool = True


class BillingLineInput(BaseModel):
    trx_id: Optional[str] = None
    pump_transaction_id: Optional[int] = None
    pump_id: Optional[int] = None
    pump_name: Optional[str] = None
    fuel_type: str
    description: Optional[str] = None
    volume: float = Field(gt=0)
    unit_price: Optional[float] = None
    amount: float = Field(gt=0)
    dispensed_at: Optional[str] = None


class BillingReceiverInput(BaseModel):
    identification_type: Optional[str] = ""
    identification: Optional[str] = ""
    name: Optional[str] = ""
    email: Optional[str] = ""
    phone: Optional[str] = ""
    address: Optional[str] = ""
    province: Optional[str] = ""
    canton: Optional[str] = ""
    district: Optional[str] = ""
    otras_senas: Optional[str] = ""
    activity_code: Optional[str] = ""


class BillingExtraFieldInput(BaseModel):
    label: str = Field(min_length=1, max_length=60)
    value: str = Field(min_length=1, max_length=200)


class BillingEmitRequest(BaseModel):
    tenant_id: str = "default"
    environment: str = "sandbox"
    document_type: str = Field(default="03", description="01=Factura, 03=Tiquete/Boleta")
    lines: list[BillingLineInput] = Field(min_length=1)
    receiver: Optional[BillingReceiverInput] = None
    payment_method: str = "01"
    payment_label: Optional[str] = "Efectivo"
    condition_of_sale: str = "01"
    credit_days: int = 0
    vehicle_plate: Optional[str] = ""
    notes: Optional[str] = Field(default="", max_length=500)
    extra_fields: Optional[list[BillingExtraFieldInput]] = None
    shift_id: Optional[str] = None
    cashier_name: Optional[str] = None
    print_receipt: bool = True
    print_station_id: Optional[str] = None
    idempotency_key: Optional[str] = None


class BillingRetryRequest(BaseModel):
    receiver: Optional[BillingReceiverInput] = None
    vehicle_plate: Optional[str] = None
    print_receipt: bool = True
    print_station_id: Optional[str] = None


class BillingCreditNoteRequest(BaseModel):
    cod_motivo: str = "01"
    des_motivo: str = "Anulación de la operación"
    print_receipt: bool = True
    print_station_id: Optional[str] = None


class BillingConvertToInvoiceRequest(BaseModel):
    receiver: BillingReceiverInput
    vehicle_plate: Optional[str] = None
    des_motivo: str = "Conversión de Tiquete Electrónico a Factura Electrónica"
    print_receipt: bool = True
    print_station_id: Optional[str] = None


class BillingReprintRequest(BaseModel):
    print_station_id: Optional[str] = None


class PosPaymentMethodItem(BaseModel):
    id: Optional[str] = None
    name: str = Field(min_length=1, max_length=60)
    short_label: Optional[str] = Field(default=None, max_length=20)
    hacienda_code: str = Field(min_length=2, max_length=2)
    sunat_code: str = Field(min_length=3, max_length=3)
    category: str = Field(default="other")
    enabled: bool = True
    is_default: bool = False
    sort_order: int = 0


class PosPaymentMethodsUpdate(BaseModel):
    methods: list[PosPaymentMethodItem] = Field(min_length=1)


# ─── Helpers ──────────────────────────────────────────────────────────────────

def _sanitize_replay_payload(payload: dict[str, Any], country_code: str, db: Session) -> dict[str, Any]:
    """Limpia fechaEmision vieja y reemplaza CAByS heredados inválidos en reintentos/NC/conversiones."""
    cleaned = dict(payload or {})
    cleaned.pop("fechaEmision", None)
    if str(country_code or "").upper() != "CR":
        return cleaned

    mappings = get_fuel_mapping_dict(db, "CR")
    by_code = {(m.product_code or "").strip().upper(): m.cabys_code for m in mappings.values() if m.product_code and m.cabys_code}
    by_desc = {(m.display_name or "").strip().lower(): m.cabys_code for m in mappings.values() if m.display_name and m.cabys_code}

    def _fix_cabys(item: dict[str, Any], cabys_key: str, code_key: str, desc_key: str) -> dict[str, Any]:
        cur = str(item.get(cabys_key) or "").strip()
        if cur not in LEGACY_INVALID_CR_CABYS:
            return item
        new_item = dict(item)
        prod_code = str(item.get(code_key) or "").strip().upper()
        desc = str(item.get(desc_key) or "").strip().lower()
        new_cabys = by_code.get(prod_code) or by_desc.get(desc)
        if not new_cabys:
            if "super" in desc or "súper" in desc or "premium" in desc:
                new_cabys = "3331100010000"
            elif "diesel" in desc or "diésel" in desc:
                new_cabys = "3336001000200"
            elif "glp" in desc or "lpg" in desc:
                new_cabys = "3342900000000"
            elif "queroseno" in desc or "kerosene" in desc:
                new_cabys = "3334900000000"
            else:
                new_cabys = "3331100029900"
        new_item[cabys_key] = new_cabys
        return new_item

    if isinstance(cleaned.get("detalle"), list):
        cleaned["detalle"] = [
            _fix_cabys(it, "codigoCabys", "codProducto", "descripcion") if isinstance(it, dict) else it
            for it in cleaned["detalle"]
        ]
    if isinstance(cleaned.get("items"), list):
        cleaned["items"] = [
            _fix_cabys(it, "cabys_code", "sku", "description") if isinstance(it, dict) else it
            for it in cleaned["items"]
        ]
    return cleaned


def _build_orba_client(cfg: dict[str, Any]) -> OrbaClient:
    if not cfg.get("api_key"):
        raise HTTPException(status_code=400, detail="Falta configurar la API Key de FacturacionOrba.")
    if not cfg.get("base_url"):
        raise HTTPException(status_code=400, detail="Falta configurar la URL de FacturacionOrba.")
    return OrbaClient(base_url=cfg["base_url"], api_key=cfg["api_key"])


def _derive_idempotency_key(req: BillingEmitRequest) -> str:
    if req.idempotency_key and req.idempotency_key.strip():
        return req.idempotency_key.strip()[:128]
    trx_ids = sorted(str(l.trx_id or l.pump_transaction_id or "") for l in req.lines if (l.trx_id or l.pump_transaction_id))
    if trx_ids:
        raw = f"{req.document_type}|{'|'.join(trx_ids)}"
    else:
        raw = f"{req.document_type}|{json.dumps([l.model_dump() for l in req.lines], sort_keys=True)}|{datetime.utcnow().isoformat()}"
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:40]
    return f"gasnova-{digest}"


def _validate_local_fiscal_rules(country_code: str, document_type: str, total: float, receiver: dict[str, Any]) -> None:
    rec_id = str(receiver.get("identification") or "").strip()
    rec_name = str(receiver.get("name") or "").strip()
    rec_email = str(receiver.get("email") or "").strip()

    if country_code == "PE":
        if document_type == "01":
            if len(rec_id) != 11 or not rec_id.isdigit():
                raise HTTPException(
                    status_code=422,
                    detail="Para Factura Electrónica en Perú se requiere un RUC válido de 11 dígitos.",
                )
            if not rec_name:
                raise HTTPException(
                    status_code=422,
                    detail="Para Factura Electrónica en Perú se requiere la razón social del cliente.",
                )
        elif document_type == "03" and total >= 700.0:
            if not rec_id or rec_id in ("00000000", "-"):
                raise HTTPException(
                    status_code=422,
                    detail="En Perú, una boleta de S/ 700.00 o más exige identificar al cliente (DNI/RUC).",
                )
    else:
        if document_type == "01":
            if not rec_id or rec_id == "00000000":
                raise HTTPException(
                    status_code=422,
                    detail="Para Factura Electrónica en Costa Rica se requiere la cédula del receptor.",
                )
            if not rec_name:
                raise HTTPException(
                    status_code=422,
                    detail="Para Factura Electrónica en Costa Rica se requiere el nombre del receptor.",
                )
            if not rec_email or "@" not in rec_email:
                raise HTTPException(
                    status_code=422,
                    detail="Para Factura Electrónica en Costa Rica se requiere un correo electrónico válido.",
                )


def _extract_document_reference(doc: FiscalDocument) -> dict[str, str] | None:
    """Extrae referencia del comprobante afectado (NC/ND) desde request_payload."""
    if doc.document_type not in ("07", "08"):
        return None
    payload = doc.request_payload if isinstance(doc.request_payload, dict) else {}
    refs = payload.get("references")
    if isinstance(refs, list) and refs and isinstance(refs[0], dict):
        r0 = refs[0]
        info = {
            "document_type": str(r0.get("document_type") or "").strip(),
            "number": str(r0.get("number") or "").strip(),
            "code": str(r0.get("code") or "").strip(),
            "reason": str(r0.get("reason") or "").strip(),
        }
        return info if (info["number"] or info["reason"]) else None

    ref_obj = payload.get("referencia") if isinstance(payload.get("referencia"), dict) else {}
    info = {
        "document_type": str(payload.get("tipDocAfectado") or ref_obj.get("tipoDoc") or ref_obj.get("tipDocAfectado") or "").strip(),
        "number": str(payload.get("numDocAfectado") or ref_obj.get("numero") or ref_obj.get("numDocAfectado") or "").strip(),
        "code": str(payload.get("codMotivo") or ref_obj.get("codMotivo") or "").strip(),
        "reason": str(payload.get("desMotivo") or ref_obj.get("desMotivo") or "").strip(),
    }
    return info if (info["number"] or info["reason"]) else None


def serialize_fiscal_document(doc: FiscalDocument) -> dict[str, Any]:
    return {
        "id": doc.id,
        "idempotency_key": doc.idempotency_key,
        "shift_id": doc.shift_id,
        "pump_transaction_ids": doc.pump_transaction_ids or [],
        "source_trx_ids": doc.source_trx_ids or [],
        "country_code": doc.country_code,
        "environment": doc.environment,
        "document_type": doc.document_type,
        "reference_document_id": doc.reference_document_id,
        "orba_document_id": doc.orba_document_id,
        "serie": doc.serie,
        "correlativo": doc.correlativo,
        "consecutive": doc.consecutive,
        "fiscal_key": doc.fiscal_key,
        "digest_hash": doc.digest_hash,
        "qr_string": doc.qr_string,
        "cpe_query_url": doc.cpe_query_url,
        "cpe_user": doc.cpe_user,
        "cpe_pass": doc.cpe_pass,
        "currency": doc.currency,
        "condition_of_sale": doc.condition_of_sale,
        "credit_days": doc.credit_days,
        "payment_method": doc.payment_method,
        "payment_label": doc.payment_label,
        "vehicle_plate": doc.vehicle_plate,
        "dispensed_at": doc.dispensed_at or "",
        "notes": doc.notes or "",
        "extra_fields": doc.extra_fields_json or [],
        "observations": format_observations(
            doc.notes or "",
            doc.extra_fields_json or [],
            dispensed_at=doc.dispensed_at or "",
        ),
        "cashier_name": doc.cashier_name,
        "pump_label": doc.pump_label,
        "receiver": doc.receiver_json or {},
        "emitter": doc.emitter_json or {},
        "reference": _extract_document_reference(doc),
        "lines": doc.lines_json or [],
        "totals": doc.totals_json or {},
        "ticket_html_b64": doc.ticket_html_b64,
        "status": doc.status,
        "attempts": doc.attempts,
        "next_retry_at": doc.next_retry_at.isoformat() if doc.next_retry_at else None,
        "last_error": doc.last_error,
        "emitted_at": doc.emitted_at.isoformat() if doc.emitted_at else None,
        "created_at": doc.created_at.isoformat() if doc.created_at else None,
    }


def _apply_orba_response_to_doc(db: Session, doc: FiscalDocument, data: dict[str, Any]) -> None:
    is_v2_resp = "fiscal_key" in data or ("id" in data and "fiscal" not in data)
    if is_v2_resp:
        doc.orba_document_id = data.get("id") or doc.orba_document_id
        doc.consecutive = str(data.get("consecutive") or doc.consecutive or "")
        doc.fiscal_key = str(data.get("fiscal_key") or doc.fiscal_key or "")
        if "-" in doc.consecutive:
            parts = doc.consecutive.split("-", 1)
            doc.serie = parts[0]
            doc.correlativo = parts[1]
        elif doc.consecutive and not doc.serie:
            doc.serie = doc.serie or ""

        grand_total = str(data.get("total_amount") or (doc.totals_json or {}).get("grand_total") or "0.00")
        tax_total = str(data.get("total_tax") or (doc.totals_json or {}).get("tax_total") or "0.00")
        try:
            sub_val = max(0.0, float(grand_total) - float(tax_total))
            sub_str = f"{sub_val:.2f}"
        except Exception:
            sub_str = grand_total

        doc_title = (
            "NOTA DE CRÉDITO ELECTRÓNICA"
            if doc.document_type == "07"
            else (
                "FACTURA ELECTRÓNICA"
                if doc.document_type == "01"
                else ("BOLETA DE VENTA ELECTRÓNICA" if doc.country_code == "PE" else "TIQUETE ELECTRÓNICO")
            )
        )
        existing_totals = dict(doc.totals_json or {})
        doc.totals_json = {
            **existing_totals,
            "subtotal_gravado": sub_str if doc.country_code == "PE" else "0.00",
            "subtotal_no_sujeto": "0.00" if doc.country_code == "PE" else sub_str,
            "tax_total": tax_total,
            "grand_total": grand_total,
            "currency": str(data.get("currency") or doc.currency),
            "document_title": existing_totals.get("document_title") or doc_title,
            "legal_legend": existing_totals.get("legal_legend")
            or ("Autorizada mediante resolución N° MH-DGT-RES-0027-2024" if doc.country_code == "CR" else ""),
        }

        if not doc.qr_string:
            if doc.country_code == "CR" and doc.fiscal_key:
                doc.qr_string = doc.fiscal_key
            elif doc.country_code == "PE" and doc.consecutive:
                emitter_id = str((doc.emitter_json or {}).get("identification") or "")
                rec = doc.receiver_json or {}
                rec_type = str(rec.get("identification_type") or rec.get("tipoDoc") or "1")
                rec_id = str(rec.get("identification") or rec.get("numDoc") or "00000000")
                issue_raw = str(data.get("issue_date") or datetime.utcnow().isoformat())[:10]
                doc.qr_string = f"{emitter_id}|{doc.document_type}|{doc.serie}|{doc.correlativo}|{tax_total}|{grand_total}|{issue_raw}|{rec_type}|{rec_id}|"

        doc.response_payload = data
        raw_status = str(data.get("status") or "sent").lower()
        if raw_status in ("accepted", "accepted_with_observations", "rejected"):
            doc.status = raw_status
        else:
            doc.status = "sent"
        fiscal_resp = data.get("fiscal_response") or {}
        doc.last_error = (fiscal_resp.get("last_error") or None) if doc.status == "rejected" else None
        doc.next_retry_at = None
        doc.emitted_at = datetime.utcnow()
    else:
        fiscal = data.get("fiscal") or {}
        doc.serie = str(data.get("serie") or doc.serie or "")
        doc.correlativo = str(data.get("correlativo") or doc.correlativo or "")
        doc.consecutive = str(fiscal.get("consecutive") or f"{doc.serie}-{doc.correlativo}".strip("-"))
        doc.fiscal_key = str(fiscal.get("clave") or "")
        doc.orba_document_id = fiscal.get("document_id") or doc.orba_document_id
        doc.digest_hash = str(data.get("hash") or "")
        doc.qr_string = str(data.get("qrstring") or "")
        doc.cpe_query_url = str(data.get("cpequeryurl") or "")
        doc.cpe_user = str(data.get("cpeuser") or "")
        doc.cpe_pass = str(data.get("cpepass") or "")
        doc.ticket_html_b64 = data.get("html") or doc.ticket_html_b64
        if fiscal.get("emitter"):
            prev_email = str((doc.emitter_json or {}).get("email") or "").strip()
            new_emitter = dict(fiscal["emitter"])
            if not new_emitter.get("email") and prev_email:
                new_emitter["email"] = prev_email
            doc.emitter_json = new_emitter
        if fiscal.get("totals"):
            doc.totals_json = {
                **fiscal["totals"],
                "tax_breakdown": fiscal.get("tax_breakdown") or [],
                "legal_legend": fiscal.get("legal_legend") or "",
                "document_title": fiscal.get("document_title") or "",
                "schema_version": fiscal.get("schema_version") or "",
            }
        if fiscal.get("lines"):
            doc.lines_json = fiscal["lines"]
        doc.response_payload = data
        raw_status = str(fiscal.get("status") or "sent").lower()
        if raw_status in ("accepted", "accepted_with_observations", "rejected"):
            doc.status = raw_status
        else:
            doc.status = "sent"
        doc.last_error = None
        doc.next_retry_at = None
        doc.emitted_at = datetime.utcnow()

    # Vincular transacciones de GasNova al comprobante oficial
    official_number = doc.consecutive or doc.correlativo or doc.fiscal_key
    doc_type_label = "Factura" if doc.document_type == "01" else ("Nota Crédito" if doc.document_type == "07" else "Ticket")
    filters = []
    if doc.pump_transaction_ids:
        filters.append(PumpTransaction.id.in_(doc.pump_transaction_ids))
    if doc.source_trx_ids:
        filters.append(PumpTransaction.source_pending_trx_id.in_(doc.source_trx_ids))
    if filters:
        txs = db.query(PumpTransaction).filter(or_(*filters)).all()
        for tx in txs:
            tx.fiscal_document_id = doc.id
            if official_number and doc.document_type in ("01", "03"):
                tx.document_number = official_number
                tx.document_type = doc_type_label
    db.commit()
    db.refresh(doc)


def _try_print_doc(doc: FiscalDocument, db: Session, print_station_id: str | None) -> dict[str, Any]:
    try:
        from .print_receipt import dispatch_fiscal_print
        ok, msg, target = dispatch_fiscal_print(serialize_fiscal_document(doc), db, print_station_id)
        return {"ok": ok, "message": msg, "printer": target}
    except Exception as exc:
        logger.warning("Error imprimiendo comprobante fiscal %s: %s", doc.id, exc)
        return {"ok": False, "message": str(exc), "printer": None}


def _default_local_totals(lines: list[dict[str, Any]], country_code: str, currency: str) -> dict[str, Any]:
    grand = sum(float(l.get("amount") or 0) for l in lines)
    return {
        "subtotal_gravado": f"{grand:.2f}" if country_code == "PE" else "0.00",
        "subtotal_exento": "0.00",
        "subtotal_no_sujeto": "0.00" if country_code == "PE" else f"{grand:.2f}",
        "discount_total": "0.00",
        "tax_total": "0.00",
        "grand_total": f"{grand:.2f}",
        "currency": currency,
        "document_title": "COMPROBANTE EN CONTINGENCIA",
    }


def _emit_against_orba(
    db: Session,
    doc: FiscalDocument,
    cfg: dict[str, Any],
    *,
    payload: dict[str, Any],
) -> tuple[bool, str | None, int | None]:
    doc.attempts = (doc.attempts or 0) + 1
    doc.request_payload = payload
    db.commit()

    try:
        with OrbaClient(base_url=cfg["base_url"], api_key=cfg["api_key"]) as client:
            response_data = client.emit_document(payload, idempotency_key=doc.idempotency_key)
    except OrbaRetryableError as exc:
        delay_seconds = min(30 * (2 ** max(0, doc.attempts - 1)), 900)
        doc.status = "contingency_retry"
        doc.last_error = str(exc)[:950]
        doc.next_retry_at = datetime.utcnow() + timedelta(seconds=delay_seconds)
        db.commit()
        db.refresh(doc)
        return False, None, 503
    except OrbaValidationError as exc:
        doc.status = "rejected"
        doc.last_error = str(exc)[:950]
        doc.next_retry_at = None
        db.commit()
        db.refresh(doc)
        return False, str(exc), exc.status_code

    _apply_orba_response_to_doc(db, doc, response_data)
    return True, None, None


# ─── Config & Profile Endpoints ───────────────────────────────────────────────

def _apply_profile_to_db(
    db: Session,
    cfg: dict[str, Any],
    profile: dict[str, Any],
    *,
    overwrite_mappings: bool = False,
) -> None:
    previous_country = cfg["country_code"]
    tenant = profile.get("tenant") or {}
    integration = profile.get("integration") or {}
    country = str(tenant.get("country_code") or cfg["country_code"]).upper()
    if country not in ("CR", "PE"):
        country = cfg["country_code"]
    currency = str(integration.get("currency_default") or ("PEN" if country == "PE" else "CRC")).upper()
    cur_symbol = "S/" if currency == "PEN" else ("₡" if currency == "CRC" else "$")
    es_prueba = bool(integration.get("es_prueba", True))

    upsert_system_setting(db, "orba_country_code", country)
    upsert_system_setting(db, "orba_es_prueba", "true" if es_prueba else "false")
    upsert_system_setting(db, "orba_default_serie", str(integration.get("default_serie") or cfg["default_serie"]))
    upsert_system_setting(db, "orba_currency", currency)
    upsert_system_setting(db, "orba_emitter_json", json.dumps(profile, ensure_ascii=False))
    upsert_system_setting(db, "currency_symbol", cur_symbol)
    upsert_system_setting(db, "station_country", "Perú" if country == "PE" else "Costa Rica")
    if tenant.get("name"):
        upsert_system_setting(db, "station_name", str(tenant["name"]))
    if tenant.get("identification"):
        upsert_system_setting(db, "station_ruc", str(tenant["identification"]))
    db.commit()

    should_overwrite = overwrite_mappings or (previous_country != country)
    seed_fuel_fiscal_mappings(db, country, overwrite=should_overwrite)


@router.get("/integrations", response_model=dict)
def list_billing_integrations(db: Session = Depends(get_db)) -> dict[str, Any]:
    rows = db.query(BillingIntegration).order_by(BillingIntegration.tenant_id, BillingIntegration.environment).all()
    return {"ok": True, "data": [{"id": r.id, "tenant_id": r.tenant_id, "name": r.name, "environment": r.environment,
        "endpoint": r.endpoint, "api_mode": r.api_mode, "series": r.series, "test_mode": r.test_mode,
        "country_code": r.country_code, "currency": r.currency, "enabled": r.enabled,
        "has_secret_ref": bool(r.secret_ref), "secret_ref": r.secret_ref} for r in rows]}


@router.put("/integrations", response_model=dict)
def upsert_billing_integration(body: BillingIntegrationInput, db: Session = Depends(get_db)) -> dict[str, Any]:
    env = body.environment.strip().lower()
    if env not in {"local", "sandbox", "production"} or body.api_mode not in {"legacy", "v2"}:
        raise HTTPException(status_code=422, detail="Ambiente o tipo de API inválido")
    row = db.query(BillingIntegration).filter_by(tenant_id=body.tenant_id, environment=env).first()
    if row is None:
        row = BillingIntegration(tenant_id=body.tenant_id, environment=env)
        db.add(row)
    for field in ("name", "endpoint", "api_mode", "series", "test_mode", "country_code", "currency", "enabled"):
        setattr(row, field, getattr(body, field))
    if body.secret_ref:
        row.secret_ref = body.secret_ref.strip()
    db.commit()
    return {"ok": True, "data": {"tenant_id": row.tenant_id, "environment": row.environment, "endpoint": row.endpoint,
        "api_mode": row.api_mode, "series": row.series, "test_mode": row.test_mode,
        "has_secret_ref": bool(row.secret_ref), "secret_ref": row.secret_ref}}


@router.get("/payment-methods", response_model=dict)
def list_pos_payment_methods(db: Session = Depends(get_db)) -> dict[str, Any]:
    return {
        "ok": True,
        "data": get_pos_payment_methods(db),
        "catalogs": {
            "CR": HACIENDA_CR_PAYMENT_METHODS,
            "PE": SUNAT_PE_PAYMENT_METHODS,
        },
    }


@router.put("/payment-methods", response_model=dict)
def update_pos_payment_methods(body: PosPaymentMethodsUpdate, db: Session = Depends(get_db)) -> dict[str, Any]:
    valid_categories = {"cash", "card", "transfer", "other"}
    raw_items: list[dict[str, Any]] = []
    for idx, item in enumerate(body.methods):
        h_code = item.hacienda_code.strip()
        s_code = item.sunat_code.strip()
        cat = item.category.strip().lower()
        name = item.name.strip()
        if not name:
            raise HTTPException(status_code=422, detail=f"El método #{idx + 1} requiere un nombre.")
        if h_code not in VALID_CR_PAYMENT_CODES:
            raise HTTPException(
                status_code=422,
                detail=f"Código de Hacienda CR inválido ('{h_code}') en '{name}'.",
            )
        if s_code not in VALID_PE_PAYMENT_CODES:
            raise HTTPException(
                status_code=422,
                detail=f"Código de SUNAT PE inválido ('{s_code}') en '{name}'.",
            )
        if cat not in valid_categories:
            raise HTTPException(
                status_code=422,
                detail=f"Categoría inválida ('{cat}') en '{name}'. Use cash, card, transfer u other.",
            )
        raw_items.append({
            "id": (item.id or f"pm-{idx + 1}").strip(),
            "name": name,
            "short_label": (item.short_label or name[:14]).strip().upper(),
            "hacienda_code": h_code,
            "sunat_code": s_code,
            "category": cat,
            "enabled": bool(item.enabled),
            "is_default": bool(item.is_default),
            "sort_order": item.sort_order,
        })

    if not any(m["enabled"] for m in raw_items):
        raise HTTPException(status_code=422, detail="Debe mantener al menos un método de pago activo.")

    saved = save_pos_payment_methods(db, raw_items)
    return {
        "ok": True,
        "data": saved,
        "catalogs": {
            "CR": HACIENDA_CR_PAYMENT_METHODS,
            "PE": SUNAT_PE_PAYMENT_METHODS,
        },
    }


@router.get("/config", response_model=dict)
def get_billing_config(tenant_id: str = Query(default="default"), environment: str = Query(default="sandbox"), db: Session = Depends(get_db)) -> dict[str, Any]:
    cfg = get_orba_settings(db, tenant_id, environment)
    mappings = get_fuel_mapping_dict(db, cfg["country_code"])
    return {
        "ok": True,
        "data": {
            "enabled": cfg["enabled"],
            "base_url": cfg["base_url"],
            "api_key_masked": mask_api_key(cfg["api_key"]),
            "has_api_key": bool(cfg["api_key"]),
            "api_mode": "v2" if is_v2_api_key(cfg["api_key"]) else "cnx",
            "country_code": cfg["country_code"],
            "country_available": cfg["country_available"],
            "es_prueba": cfg["es_prueba"],
            "default_serie": cfg["default_serie"],
            "currency": cfg["currency"],
            "auto_emit": cfg["auto_emit"],
            "auto_print": cfg["auto_print"],
            "emitter_profile": cfg["emitter_profile"],
            "sandbox_url": DEFAULT_ORBA_SANDBOX_URL,
            "prod_url": DEFAULT_ORBA_PROD_URL,
            "fuel_mappings": [serialize_fuel_mapping(r) for r in mappings.values()],
        },
    }


@router.put("/config", response_model=dict)
def update_billing_config(body: BillingConfigUpdate, db: Session = Depends(get_db)) -> dict[str, Any]:
    if body.enabled is not None:
        upsert_system_setting(db, "orba_enabled", "true" if body.enabled else "false")
    if body.base_url is not None and body.base_url.strip():
        upsert_system_setting(db, "orba_base_url", body.base_url.strip().rstrip("/"))
    if body.api_key is not None:
        key_clean = body.api_key.strip()
        if key_clean and "••••" not in key_clean:
            upsert_system_setting(db, "orba_api_key", key_clean)
    if body.country_code is not None and body.country_code.strip().upper() in ("CR", "PE"):
        upsert_system_setting(db, "orba_country_code", body.country_code.strip().upper())
    if body.es_prueba is not None:
        upsert_system_setting(db, "orba_es_prueba", "true" if body.es_prueba else "false")
    if body.default_serie is not None and body.default_serie.strip():
        upsert_system_setting(db, "orba_default_serie", body.default_serie.strip().upper())
    if body.currency is not None and body.currency.strip():
        code = body.currency.strip().upper()
        symbol = {"CRC": "₡", "PEN": "S/", "GTQ": "Q", "USD": "$"}.get(code)
        if not symbol:
            raise HTTPException(status_code=422, detail="Moneda no soportada. Use CRC, PEN, GTQ o USD.")
        upsert_system_setting(db, "orba_currency", code)
        upsert_system_setting(db, "currency_code", code)
        upsert_system_setting(db, "currency_symbol", symbol)
    if body.auto_emit is not None:
        upsert_system_setting(db, "orba_auto_emit", "true" if body.auto_emit else "false")
    if body.auto_print is not None:
        upsert_system_setting(db, "orba_auto_print", "true" if body.auto_print else "false")
    db.commit()

    if body.fuel_mappings is not None:
        for item in body.fuel_mappings:
            row = db.query(FuelFiscalMapping).filter(FuelFiscalMapping.fuel_type == item.fuel_type).first()
            if row is None:
                row = FuelFiscalMapping(fuel_type=item.fuel_type)
                db.add(row)
            if item.display_name is not None:
                row.display_name = item.display_name.strip()
            if item.product_code is not None:
                row.product_code = item.product_code.strip()
            if item.cabys_code is not None:
                row.cabys_code = item.cabys_code.strip()[:13]
            if item.unit_measure is not None:
                row.unit_measure = item.unit_measure.strip()
            if item.tax_rate is not None:
                row.tax_rate = float(item.tax_rate)
            if item.tip_afe_igv is not None:
                row.tip_afe_igv = item.tip_afe_igv.strip()[:4]
            if item.tax_treatment is not None:
                row.tax_treatment = item.tax_treatment.strip()
        db.commit()

    sync_warning: str | None = None
    if body.sync_profile:
        cfg = get_orba_settings(db)
        if cfg.get("api_key") and cfg.get("base_url"):
            try:
                with OrbaClient(base_url=cfg["base_url"], api_key=cfg["api_key"]) as client:
                    profile = client.get_profile()
                _apply_profile_to_db(db, cfg, profile, overwrite_mappings=False)
            except OrbaError as exc:
                sync_warning = str(exc)

    resp = get_billing_config(body.tenant_id, body.environment, db)
    if sync_warning:
        resp["sync_warning"] = sync_warning
    return resp


@router.post("/sync-profile", response_model=dict)
def sync_orba_profile(overwrite_mappings: bool = Query(default=False), db: Session = Depends(get_db)) -> dict[str, Any]:
    cfg = get_orba_settings(db)
    _ensure_country_available(cfg)
    try:
        with _build_orba_client(cfg) as client:
            profile = client.get_profile()
    except OrbaError as exc:
        raise HTTPException(status_code=502, detail=str(exc))

    _apply_profile_to_db(db, cfg, profile, overwrite_mappings=overwrite_mappings)

    config_resp = get_billing_config("default", "sandbox", db)
    config_resp["profile"] = profile
    return config_resp


@router.get("/cr-locations/tree", response_model=dict)
def get_cr_locations_tree_endpoint(db: Session = Depends(get_db)) -> dict[str, Any]:
    """Devuelve provincias, cantones y distritos de Costa Rica desde la BD local."""
    return {"ok": True, "data": get_cr_locations_tree(db)}


@router.get("/cr-locations/provinces", response_model=dict)
def list_cr_provinces_endpoint(db: Session = Depends(get_db)) -> dict[str, Any]:
    """Lista las 7 provincias de Costa Rica desde la BD local."""
    return {"ok": True, "data": list_cr_provinces(db)}


@router.get("/cr-locations/cantons", response_model=dict)
def list_cr_cantons_endpoint(
    province_id: Optional[int] = Query(default=None),
    province_code: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Lista cantones de Costa Rica filtrados por provincia."""
    return {
        "ok": True,
        "data": list_cr_cantons(db, province_id=province_id, province_code=province_code),
    }


@router.get("/cr-locations/districts", response_model=dict)
def list_cr_districts_endpoint(
    canton_id: Optional[int] = Query(default=None),
    province_code: Optional[str] = Query(default=None),
    canton_code: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Lista distritos de Costa Rica filtrados por cantón."""
    return {
        "ok": True,
        "data": list_cr_districts(
            db,
            canton_id=canton_id,
            province_code=province_code,
            canton_code=canton_code,
        ),
    }


@router.get("/customers/lookup", response_model=dict)
def lookup_billing_customer(
    identification: str = Query(..., min_length=3),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    cfg = get_orba_settings(db)
    _ensure_country_available(cfg)
    try:
        with _build_orba_client(cfg) as client:
            result = client.lookup_customer(identification.strip())
    except OrbaValidationError as exc:
        raise HTTPException(status_code=exc.status_code, detail=str(exc))
    except OrbaRetryableError as exc:
        raise HTTPException(status_code=503, detail=str(exc))

    if (
        str(cfg.get("country_code") or "").upper() == "CR"
        and isinstance(result, dict)
        and result.get("found")
    ):
        parsed = parse_cr_address(
            str(result.get("address") or ""),
            db,
            province=str(result.get("province") or ""),
            canton=str(result.get("canton") or ""),
            district=str(result.get("district") or ""),
            otras_senas=str(result.get("otras_senas") or ""),
        )
        if parsed["province_code"]:
            result = dict(result)
            result["province"] = parsed["province_code"]
            result["canton"] = parsed["canton_code"]
            result["district"] = parsed["district_code"]
            result["province_name"] = parsed["province_name"]
            result["canton_name"] = parsed["canton_name"]
            result["district_name"] = parsed["district_name"]
            result["otras_senas"] = parsed["otras_senas"]
            if parsed["formatted_address"]:
                result["address"] = parsed["formatted_address"]
    return {"ok": True, "data": result}


# ─── Emission & Document Management ──────────────────────────────────────────

def _complete_billed_pending_transactions(
    db: Session,
    req: BillingEmitRequest,
    doc: FiscalDocument,
) -> list[dict[str, Any]]:
    """Cierra los despachos pendientes incluidos en el comprobante y los vincula al documento fiscal."""
    payment_type = (req.payment_label or "").strip() or {
        "01": "Efectivo",
        "02": "Tarjeta",
        "04": "Transferencia",
    }.get(req.payment_method, "Efectivo")
    doc_type_label = "Factura" if doc.document_type == "01" else "Ticket"
    doc_number = doc.consecutive or doc.fiscal_key or None

    closed: list[dict[str, Any]] = []
    linked_ids = list(doc.pump_transaction_ids or [])
    linked_set = set(linked_ids)
    changed_doc_links = False
    seen_trx_ids: set[str] = set()

    for line in req.lines:
        trx_id = (line.trx_id or "").strip()
        if not trx_id or trx_id in seen_trx_ids:
            continue
        seen_trx_ids.add(trx_id)

        pending = None
        if line.pump_id:
            pending = (
                db.query(PendingTransaction)
                .filter(
                    PendingTransaction.pump_id == line.pump_id,
                    PendingTransaction.trx_id == trx_id,
                )
                .first()
            )
        if pending is None:
            pending = (
                db.query(PendingTransaction)
                .filter(PendingTransaction.trx_id == trx_id)
                .first()
            )

        if pending is not None:
            tx, _created = complete_pending_transaction(
                db,
                pump_id=pending.pump_id,
                trx_id=pending.trx_id,
                payment_type=payment_type,
                status="Completed",
                document_type=doc_type_label,
                document_number=doc_number,
                cashier_name=req.cashier_name,
                shift_id=req.shift_id,
                fiscal_document_id=doc.id,
                allow_review=True,
            )
        else:
            tx = (
                db.query(PumpTransaction)
                .filter(PumpTransaction.source_pending_trx_id == trx_id)
                .first()
            )
            if tx is None:
                continue
            tx_changed = False
            if tx.fiscal_document_id is None:
                tx.fiscal_document_id = doc.id
                tx_changed = True
            if doc_number and not tx.document_number:
                tx.document_number = doc_number
                tx.document_type = doc_type_label
                tx_changed = True
            if req.shift_id and not tx.shift_id:
                tx.shift_id = req.shift_id
                tx_changed = True
            if tx_changed:
                db.commit()
                db.refresh(tx)

        if tx.id not in linked_set:
            linked_ids.append(tx.id)
            linked_set.add(tx.id)
            changed_doc_links = True
        closed.append(serialize_completed_transaction(tx))

    if changed_doc_links:
        doc.pump_transaction_ids = linked_ids
        db.commit()
        db.refresh(doc)
    return closed


def _resolve_dispensed_summary(db: Session, lines: list[BillingLineInput]) -> str:
    """Obtiene la hora (o rango de horas) real del despacho para dejarla en observaciones."""
    dt_values: list[datetime] = []
    raw_fallback: list[str] = []
    seen_trx: set[str] = set()

    for line in lines:
        trx_id = (line.trx_id or "").strip()
        found_dt: datetime | None = None
        if trx_id and trx_id not in seen_trx:
            seen_trx.add(trx_id)
            pending = db.query(PendingTransaction).filter(PendingTransaction.trx_id == trx_id).first()
            if pending is not None and pending.completed_at is not None:
                found_dt = pending.completed_at
            else:
                tx = db.query(PumpTransaction).filter(PumpTransaction.source_pending_trx_id == trx_id).first()
                if tx is not None and tx.created_at is not None:
                    found_dt = tx.created_at
        if found_dt is not None:
            dt_values.append(found_dt)
        elif line.dispensed_at and line.dispensed_at.strip():
            raw_txt = line.dispensed_at.strip()
            try:
                dt_values.append(datetime.fromisoformat(raw_txt.replace("Z", "+00:00").replace(" ", "T")))
            except ValueError:
                if raw_txt not in raw_fallback:
                    raw_fallback.append(raw_txt)

    if dt_values:
        ordered = sorted(dt_values, key=lambda d: d.replace(tzinfo=None))
        first = ordered[0]
        last = ordered[-1]
        if first.strftime("%Y-%m-%d %H:%M:%S") == last.strftime("%Y-%m-%d %H:%M:%S"):
            return first.strftime("%Y-%m-%d %H:%M:%S")[:80]
        if first.strftime("%Y-%m-%d") == last.strftime("%Y-%m-%d"):
            return f"{first.strftime('%Y-%m-%d %H:%M')} a {last.strftime('%H:%M')}"[:80]
        return f"{first.strftime('%Y-%m-%d %H:%M')} a {last.strftime('%Y-%m-%d %H:%M')}"[:80]

    if raw_fallback:
        if len(raw_fallback) == 1:
            return raw_fallback[0][:80]
        return f"{raw_fallback[0]} a {raw_fallback[-1]}"[:80]
    return ""


@router.post("/emit", response_model=dict)
def emit_fiscal_document(req: BillingEmitRequest, db: Session = Depends(get_db)) -> dict[str, Any]:
    cfg = get_orba_settings(db, req.tenant_id, req.environment)
    _ensure_country_available(cfg)
    if not cfg["enabled"] or not cfg["api_key"]:
        raise HTTPException(
            status_code=400,
            detail="La facturación electrónica Orba no está habilitada o falta la API Key en Ajustes.",
        )

    doc_type = req.document_type.strip()
    if doc_type not in ("01", "03"):
        raise HTTPException(status_code=400, detail="document_type debe ser '01' (Factura) o '03' (Tiquete/Boleta).")

    effective_country = cfg["country_code"]
    effective_currency = cfg["currency"]
    receiver = req.receiver.model_dump() if req.receiver else {}
    total_amount = sum(float(l.amount) for l in req.lines)
    _validate_local_fiscal_rules(effective_country, doc_type, total_amount, receiver)

    idem_key = _derive_idempotency_key(req)
    existing = db.query(FiscalDocument).filter(FiscalDocument.idempotency_key == idem_key).first()
    if existing and existing.status in ("sent", "accepted", "accepted_with_observations", "voided"):
        closed_txs = _complete_billed_pending_transactions(db, req, existing)
        print_res = _try_print_doc(existing, db, req.print_station_id) if req.print_receipt else None
        return {
            "ok": True,
            "replay": True,
            "contingency": False,
            "data": serialize_fiscal_document(existing),
            "closed_transactions": closed_txs,
            "print_result": print_res,
        }
    if existing and existing.status == "pending_emit":
        raise HTTPException(
            status_code=409,
            detail="Ya hay una emisión en curso para estas transacciones.",
        )

    # No permitir una segunda factura para el mismo tiquete aunque el cliente
    # haya cambiado accidentalmente la idempotency key o reabierto el modal.
    requested_trx_ids = {str(l.trx_id) for l in req.lines if l.trx_id}
    if requested_trx_ids:
        for prior in db.query(FiscalDocument).filter(FiscalDocument.source_trx_ids.is_not(None)).all():
            if existing is not None and prior.id == existing.id:
                continue
            if prior.status in ("pending_emit", "sent", "accepted", "accepted_with_observations", "contingency_retry", "voided"):
                prior_ids = {str(value) for value in (prior.source_trx_ids or [])}
                duplicate_ids = sorted(requested_trx_ids & prior_ids)
                if duplicate_ids:
                    raise HTTPException(
                        status_code=409,
                        detail=f"El tiquete ya está asociado al comprobante fiscal {prior.consecutive or prior.id}.",
                    )

    mappings = get_fuel_mapping_dict(db, effective_country)
    lines_dicts = [l.model_dump() for l in req.lines]
    clean_notes = (req.notes or "").strip()[:500]
    cleaned_extras = sanitize_extra_fields([ef.model_dump() for ef in (req.extra_fields or [])])
    dispensed_summary = _resolve_dispensed_summary(db, req.lines)
    effective_plate = (req.vehicle_plate or "").strip().upper()
    if not effective_plate:
        for ef in cleaned_extras:
            lbl = ef["label"].strip().lower().replace("í", "i")
            if lbl in ("placa", "matricula", "placa / matricula", "placa/matricula"):
                effective_plate = ef["value"].strip().upper()[:32]
                break

    use_v2 = is_v2_api_key(cfg["api_key"])
    if use_v2:
        payload = build_orba_v2_payload(
            country_code=effective_country,
            currency=effective_currency,
            document_type=doc_type,
            lines=lines_dicts,
            mappings=mappings,
            receiver=receiver,
            condition_of_sale=req.condition_of_sale,
            credit_days=req.credit_days,
            payment_method=req.payment_method,
            payment_label=req.payment_label or "",
            vehicle_plate=effective_plate,
            dispensed_at=dispensed_summary,
            notes=clean_notes,
            extra_fields=cleaned_extras,
            idempotency_key=idem_key,
            emitter_profile=cfg.get("emitter_profile"),
        )
        doc_receiver_json = payload["receiver"]
        doc_lines_json = payload["items"]
    else:
        payload = build_orba_payload(
            country_code=effective_country,
            currency=effective_currency,
            default_serie=cfg["default_serie"],
            document_type=doc_type,
            lines=lines_dicts,
            mappings=mappings,
            receiver=receiver,
            condition_of_sale=req.condition_of_sale,
            credit_days=req.credit_days,
            payment_method=req.payment_method,
            payment_label=req.payment_label or "",
            vehicle_plate=effective_plate,
            dispensed_at=dispensed_summary,
            notes=clean_notes,
            extra_fields=cleaned_extras,
            idempotency_key=idem_key,
        )
        doc_receiver_json = payload["cliente"]
        doc_lines_json = payload["detalle"]

    pump_labels = sorted({l.pump_name or (f"Cara {l.pump_id}" if l.pump_id else "") for l in req.lines if (l.pump_name or l.pump_id)})
    emitter_snapshot = (cfg.get("emitter_profile") or {}).get("tenant") or {}
    if existing is None:
        doc = FiscalDocument(
            idempotency_key=idem_key,
            shift_id=req.shift_id,
            pump_transaction_ids=[l.pump_transaction_id for l in req.lines if l.pump_transaction_id],
            source_trx_ids=[l.trx_id for l in req.lines if l.trx_id],
            country_code=effective_country,
            environment="STAG" if cfg["es_prueba"] else "PROD",
            document_type=doc_type,
            serie=cfg["default_serie"],
            currency=effective_currency,
            condition_of_sale=req.condition_of_sale,
            credit_days=req.credit_days,
            payment_method=req.payment_method,
            payment_label=req.payment_label or "",
            vehicle_plate=effective_plate,
            dispensed_at=dispensed_summary or None,
            notes=clean_notes or None,
            extra_fields_json=cleaned_extras or None,
            cashier_name=req.cashier_name or "",
            pump_label=", ".join(pump_labels),
            receiver_json=doc_receiver_json,
            emitter_json=emitter_snapshot,
            lines_json=doc_lines_json,
            totals_json=_default_local_totals(lines_dicts, effective_country, effective_currency),
            status="pending_emit",
        )
        db.add(doc)
        db.commit()
        db.refresh(doc)
    else:
        doc = existing
        doc.receiver_json = doc_receiver_json
        doc.vehicle_plate = effective_plate
        doc.dispensed_at = dispensed_summary or None
        doc.notes = clean_notes or None
        doc.extra_fields_json = cleaned_extras or None
        doc.condition_of_sale = req.condition_of_sale
        doc.credit_days = req.credit_days
        doc.payment_method = req.payment_method
        doc.payment_label = req.payment_label or ""
        db.commit()

    ok, validation_err, upstream_status = _emit_against_orba(db, doc, cfg, payload=payload)
    if validation_err is not None:
        status_code = 502 if upstream_status in (401, 403) else 422
        detail = (
            f"FacturacionOrba rechazó las credenciales configuradas (HTTP {upstream_status}). "
            "Revise la API key en Ajustes."
            if status_code == 502
            else validation_err
        )
        raise HTTPException(status_code=status_code, detail=detail)

    closed_txs = _complete_billed_pending_transactions(db, req, doc)
    print_res = _try_print_doc(doc, db, req.print_station_id) if req.print_receipt else None
    return {
        "ok": True,
        "replay": False,
        "contingency": not ok,
        "data": serialize_fiscal_document(doc),
        "closed_transactions": closed_txs,
        "print_result": print_res,
    }


@router.get("/documents", response_model=dict)
def list_fiscal_documents(
    shift_id: Optional[str] = None,
    status: Optional[str] = None,
    search: Optional[str] = None,
    limit: int = Query(default=100, ge=1, le=500),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    q = db.query(FiscalDocument)
    if shift_id:
        q = q.filter(FiscalDocument.shift_id == shift_id)
    if status:
        q = q.filter(FiscalDocument.status == status)
    if search:
        like = f"%{search.strip()}%"
        q = q.filter(
            or_(
                FiscalDocument.consecutive.ilike(like),
                FiscalDocument.fiscal_key.ilike(like),
                FiscalDocument.vehicle_plate.ilike(like),
                FiscalDocument.pump_label.ilike(like),
                FiscalDocument.shift_id.ilike(like),
                FiscalDocument.dispensed_at.ilike(like),
                FiscalDocument.notes.ilike(like),
                cast(FiscalDocument.extra_fields_json, Text).ilike(like),
            )
        )
    rows = q.order_by(FiscalDocument.created_at.desc(), FiscalDocument.id.desc()).limit(limit).all()
    return {"ok": True, "data": [serialize_fiscal_document(r) for r in rows]}


@router.get("/documents/{doc_id}", response_model=dict)
def get_fiscal_document(doc_id: int = Path(..., ge=1), db: Session = Depends(get_db)) -> dict[str, Any]:
    doc = db.query(FiscalDocument).filter(FiscalDocument.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Comprobante fiscal no encontrado.")
    return {"ok": True, "data": serialize_fiscal_document(doc)}


@router.post("/documents/{doc_id}/retry", response_model=dict)
def retry_fiscal_document(
    req: BillingRetryRequest,
    doc_id: int = Path(..., ge=1),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    doc = db.query(FiscalDocument).filter(FiscalDocument.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Comprobante fiscal no encontrado.")
    if doc.status in ("sent", "accepted", "accepted_with_observations", "voided"):
        return {"ok": True, "contingency": False, "data": serialize_fiscal_document(doc), "print_result": None}

    cfg = get_orba_settings(db)
    payload = _sanitize_replay_payload(doc.request_payload or {}, doc.country_code, db)
    if req.receiver is not None:
        r = req.receiver.model_dump()
        if "receiver" in payload:
            prev_rec = payload.get("receiver") or {}
            next_rec = {
                "identification_type": r.get("identification_type") or prev_rec.get("identification_type", ""),
                "identification": r.get("identification") or prev_rec.get("identification", ""),
                "name": r.get("name") or prev_rec.get("name", ""),
                "email": r.get("email") if r.get("email") is not None else prev_rec.get("email", ""),
                "phone": r.get("phone") or prev_rec.get("phone", ""),
                "address": r.get("address") or prev_rec.get("address", ""),
                "economic_activity_code": r.get("activity_code") or prev_rec.get("economic_activity_code", ""),
            }
            for src_key in ("province", "canton", "district", "otras_senas"):
                val = str(r.get(src_key) or prev_rec.get(src_key) or "").strip()
                if val:
                    next_rec[src_key] = val
            payload["receiver"] = next_rec
            doc.receiver_json = payload["receiver"]
            if doc.status == "rejected":
                doc.idempotency_key = f"{doc.idempotency_key[:110]}-r{doc.attempts + 1}"
                payload["external_reference"] = doc.idempotency_key
        else:
            prev_cli = payload.get("cliente") or {}
            next_cli = {
                "tipoDoc": r.get("identification_type") or prev_cli.get("tipoDoc", ""),
                "numDoc": r.get("identification") or prev_cli.get("numDoc", ""),
                "rznSocial": r.get("name") or prev_cli.get("rznSocial", ""),
                "email": r.get("email") if r.get("email") is not None else prev_cli.get("email", ""),
                "telefono": r.get("phone") or "",
                "direccion": r.get("address") or "",
                "actividadEconomica": r.get("activity_code") or "",
            }
            for src_key, dst_key in (
                ("province", "provincia"),
                ("canton", "canton"),
                ("district", "distrito"),
                ("otras_senas", "otrasSenas"),
            ):
                val = str(r.get(src_key) or prev_cli.get(dst_key) or "").strip()
                if val:
                    next_cli[dst_key] = val
            payload["cliente"] = next_cli
            doc.receiver_json = payload["cliente"]
            # Al cambiar receptor tras un rechazo, generar nueva clave de idempotencia
            if doc.status == "rejected":
                doc.idempotency_key = f"{doc.idempotency_key[:110]}-r{doc.attempts + 1}"
                payload["externalReference"] = doc.idempotency_key
    if req.vehicle_plate is not None:
        plate = req.vehicle_plate.strip().upper()
        doc.vehicle_plate = plate
        if "receiver" in payload:
            fd = dict(payload.get("fiscal_data") or {})
            if plate:
                fd["notes"] = f"Placa: {plate}"
            else:
                fd.pop("notes", None)
            payload["fiscal_data"] = fd
        elif doc.country_code == "PE":
            for item in payload.get("detalle") or []:
                if plate:
                    item["atributos"] = [{"code": "7000", "value": plate}]
                else:
                    item.pop("atributos", None)
    db.commit()

    ok, validation_err, upstream_status = _emit_against_orba(db, doc, cfg, payload=payload)
    if validation_err is not None:
        status_code = 502 if upstream_status in (401, 403) else 422
        detail = (
            f"FacturacionOrba rechazó las credenciales configuradas (HTTP {upstream_status}). "
            "Revise la API key en Ajustes."
            if status_code == 502
            else validation_err
        )
        raise HTTPException(status_code=status_code, detail=detail)

    print_res = _try_print_doc(doc, db, req.print_station_id) if req.print_receipt else None
    return {
        "ok": True,
        "contingency": not ok,
        "data": serialize_fiscal_document(doc),
        "print_result": print_res,
    }


@router.post("/documents/{doc_id}/credit-note", response_model=dict)
def emit_credit_note(
    req: BillingCreditNoteRequest,
    doc_id: int = Path(..., ge=1),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    original = db.query(FiscalDocument).filter(FiscalDocument.id == doc_id).first()
    if not original:
        raise HTTPException(status_code=404, detail="Comprobante original no encontrado.")
    if original.document_type not in ("01", "03"):
        raise HTTPException(status_code=400, detail="Solo se puede emitir Nota de Crédito sobre Factura o Tiquete/Boleta.")
    if original.status == "contingency_retry":
        raise HTTPException(status_code=400, detail="El comprobante aún no ha sido emitido en Orba.")

    cfg = get_orba_settings(db)
    ref_num = original.fiscal_key if original.country_code == "CR" else (original.consecutive or f"{original.serie}-{original.correlativo}")
    if not ref_num:
        raise HTTPException(status_code=400, detail="El comprobante original no tiene clave/consecutivo para referenciar.")

    nc_idem_key = f"gasnova-nc-{original.id}-{req.cod_motivo}"
    existing_nc = db.query(FiscalDocument).filter(FiscalDocument.idempotency_key == nc_idem_key).first()
    if existing_nc and existing_nc.status in ("sent", "accepted", "accepted_with_observations"):
        print_res = _try_print_doc(existing_nc, db, req.print_station_id) if req.print_receipt else None
        return {"ok": True, "replay": True, "data": serialize_fiscal_document(existing_nc), "print_result": print_res}

    orig_payload = _sanitize_replay_payload(original.request_payload or {}, original.country_code, db)
    nc_payload = dict(orig_payload)
    if is_v2_api_key(cfg["api_key"]):
        nc_payload.update({
            "document_type": "NC",
            "external_reference": nc_idem_key,
            "references": [
                {
                    "document_type": original.document_type,
                    "number": ref_num,
                    "code": req.cod_motivo,
                    "reason": req.des_motivo,
                }
            ],
        })
    else:
        nc_payload.update({
            "tipoDoc": "07",
            "tipDocAfectado": original.document_type,
            "numDocAfectado": ref_num,
            "codMotivo": req.cod_motivo,
            "desMotivo": req.des_motivo,
            "externalReference": nc_idem_key,
        })
        nc_payload.pop("correlativo", None)

    nc_doc = existing_nc or FiscalDocument(
        idempotency_key=nc_idem_key,
        shift_id=original.shift_id,
        country_code=original.country_code,
        environment=original.environment,
        document_type="07",
        reference_document_id=original.id,
        serie=cfg["default_serie"],
        currency=original.currency,
        condition_of_sale=original.condition_of_sale,
        credit_days=original.credit_days,
        payment_method=original.payment_method,
        payment_label=original.payment_label,
        vehicle_plate=original.vehicle_plate,
        dispensed_at=original.dispensed_at,
        notes=original.notes,
        extra_fields_json=list(original.extra_fields_json or []) or None,
        cashier_name=original.cashier_name,
        pump_label=original.pump_label,
        receiver_json=original.receiver_json,
        emitter_json=original.emitter_json,
        lines_json=original.lines_json,
        totals_json=original.totals_json,
        status="pending_emit",
    )
    if existing_nc is None:
        db.add(nc_doc)
        db.commit()
        db.refresh(nc_doc)

    ok, validation_err, upstream_status = _emit_against_orba(db, nc_doc, cfg, payload=nc_payload)
    if validation_err is not None:
        status_code = 502 if upstream_status in (401, 403) else 422
        detail = (
            f"FacturacionOrba rechazó las credenciales configuradas (HTTP {upstream_status}). "
            "Revise la API key en Ajustes."
            if status_code == 502
            else validation_err
        )
        raise HTTPException(status_code=status_code, detail=detail)

    if ok and req.cod_motivo == "01":
        original.status = "voided"
        db.commit()

    print_res = _try_print_doc(nc_doc, db, req.print_station_id) if req.print_receipt else None
    return {
        "ok": True,
        "contingency": not ok,
        "data": serialize_fiscal_document(nc_doc),
        "print_result": print_res,
    }


@router.post("/documents/{doc_id}/convert-to-invoice", response_model=dict)
def convert_tiquete_to_invoice(
    req: BillingConvertToInvoiceRequest,
    doc_id: int = Path(..., ge=1),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    """Anula un Tiquete/Boleta (03) con Nota de Crédito (07) y emite la nueva Factura Electrónica (01)."""
    original = db.query(FiscalDocument).filter(FiscalDocument.id == doc_id).first()
    if not original:
        raise HTTPException(status_code=404, detail="Comprobante original no encontrado.")
    if original.document_type != "03":
        raise HTTPException(status_code=400, detail="Solo se puede convertir un Tiquete o Boleta (03) a Factura (01).")
    if original.status == "voided":
        raise HTTPException(status_code=409, detail="Este comprobante ya fue anulado previamente.")
    if original.status not in ("sent", "accepted", "accepted_with_observations"):
        raise HTTPException(
            status_code=400,
            detail="El tiquete aún no está emitido ante el ente fiscal; reintente su emisión antes de convertirlo.",
        )

    cfg = get_orba_settings(db)
    _ensure_country_available(cfg)
    if not cfg["enabled"] or not cfg["api_key"]:
        raise HTTPException(
            status_code=400,
            detail="La facturación electrónica Orba no está habilitada o falta la API Key en Ajustes.",
        )

    receiver_dict = req.receiver.model_dump()
    try:
        total_amount = float((original.totals_json or {}).get("grand_total") or 0.0)
    except (TypeError, ValueError):
        total_amount = 0.0
    if total_amount <= 0:
        total_amount = sum(float(l.get("total_line") or l.get("total") or 0.0) for l in (original.lines_json or []))
    _validate_local_fiscal_rules(original.country_code, "01", total_amount, receiver_dict)

    ref_num = (
        original.fiscal_key
        if original.country_code == "CR"
        else (original.consecutive or f"{original.serie}-{original.correlativo}")
    )
    if not ref_num:
        raise HTTPException(status_code=400, detail="El comprobante original no tiene clave/consecutivo para referenciar.")

    use_v2 = is_v2_api_key(cfg["api_key"])
    orig_payload = _sanitize_replay_payload(original.request_payload or {}, original.country_code, db)

    # Paso A: Anular el Tiquete/Boleta original con Nota de Crédito (07)
    nc_idem_key = f"gasnova-conv-nc-{original.id}"
    nc_doc = db.query(FiscalDocument).filter(FiscalDocument.idempotency_key == nc_idem_key).first()
    if nc_doc is None or nc_doc.status not in ("sent", "accepted", "accepted_with_observations"):
        nc_payload = dict(orig_payload)
        if use_v2 or "receiver" in nc_payload:
            nc_payload.update({
                "document_type": "NC",
                "external_reference": nc_idem_key,
                "references": [
                    {
                        "document_type": original.document_type,
                        "number": ref_num,
                        "code": "01",
                        "reason": req.des_motivo,
                    }
                ],
            })
        else:
            nc_payload.update({
                "tipoDoc": "07",
                "tipDocAfectado": original.document_type,
                "numDocAfectado": ref_num,
                "codMotivo": "01",
                "desMotivo": req.des_motivo,
                "externalReference": nc_idem_key,
            })
            nc_payload.pop("correlativo", None)

        if nc_doc is None:
            nc_doc = FiscalDocument(
                idempotency_key=nc_idem_key,
                shift_id=original.shift_id,
                country_code=original.country_code,
                environment=original.environment,
                document_type="07",
                reference_document_id=original.id,
                serie=cfg["default_serie"],
                currency=original.currency,
                condition_of_sale=original.condition_of_sale,
                credit_days=original.credit_days,
                payment_method=original.payment_method,
                payment_label=original.payment_label,
                vehicle_plate=original.vehicle_plate,
                dispensed_at=original.dispensed_at,
                notes=original.notes,
                extra_fields_json=list(original.extra_fields_json or []) or None,
                cashier_name=original.cashier_name,
                pump_label=original.pump_label,
                receiver_json=original.receiver_json,
                emitter_json=original.emitter_json,
                lines_json=original.lines_json,
                totals_json=original.totals_json,
                status="pending_emit",
            )
            db.add(nc_doc)
            db.commit()
            db.refresh(nc_doc)

        nc_ok, nc_err, nc_status = _emit_against_orba(db, nc_doc, cfg, payload=nc_payload)
        if nc_err is not None:
            status_code = 502 if nc_status in (401, 403) else 422
            detail = (
                f"FacturacionOrba rechazó las credenciales configuradas (HTTP {nc_status}). Revise la API key en Ajustes."
                if status_code == 502
                else f"No se pudo emitir la Nota de Crédito para anular el tiquete: {nc_err}"
            )
            raise HTTPException(status_code=status_code, detail=detail)
        if not nc_ok:
            raise HTTPException(
                status_code=503,
                detail="No hay conexión con FacturacionOrba para anular el tiquete con Nota de Crédito. Intente de nuevo.",
            )
        original.status = "voided"
        db.commit()

    # Paso B: Emitir la nueva Factura Electrónica (01) con los datos del cliente
    rec_id_raw = str(receiver_dict.get("identification") or "").strip()
    rec_digits = "".join(ch for ch in rec_id_raw if ch.isdigit())
    rec_type = str(receiver_dict.get("identification_type") or "").strip()
    if not rec_type:
        if original.country_code == "CR":
            rec_type = "02" if len(rec_digits) == 10 else ("03" if len(rec_digits) in (11, 12) else "01")
        else:
            rec_type = "6" if len(rec_digits) == 11 else "1"
    plate_clean = (
        req.vehicle_plate.strip().upper()
        if req.vehicle_plate is not None
        else (original.vehicle_plate or "").strip().upper()
    )

    fe_idem_key = f"gasnova-conv-fe-{original.id}"
    fe_doc = db.query(FiscalDocument).filter(FiscalDocument.idempotency_key == fe_idem_key).first()
    if fe_doc and fe_doc.status in ("sent", "accepted", "accepted_with_observations"):
        print_res = _try_print_doc(fe_doc, db, req.print_station_id) if req.print_receipt else None
        return {
            "ok": True,
            "replay": True,
            "contingency": False,
            "credit_note": serialize_fiscal_document(nc_doc),
            "invoice": serialize_fiscal_document(fe_doc),
            "data": serialize_fiscal_document(fe_doc),
            "print_result": print_res,
        }

    fe_payload = dict(orig_payload)
    if use_v2 or "receiver" in fe_payload:
        fe_payload.pop("references", None)
        fe_receiver = {
            "identification_type": rec_type,
            "identification": rec_id_raw,
            "name": str(receiver_dict.get("name") or "").strip(),
            "email": str(receiver_dict.get("email") or "").strip(),
            "phone": str(receiver_dict.get("phone") or "").strip(),
            "address": str(receiver_dict.get("address") or "").strip(),
            "economic_activity_code": str(receiver_dict.get("activity_code") or "").strip(),
        }
        for src_key in ("province", "canton", "district", "otras_senas"):
            val = str(receiver_dict.get(src_key) or "").strip()
            if val:
                fe_receiver[src_key] = val
        fe_payload.update({
            "document_type": "FE",
            "external_reference": fe_idem_key,
            "receiver": fe_receiver,
        })
        fd = dict(fe_payload.get("fiscal_data") or {})
        conv_obs = format_observations(
            original.notes or "",
            list(original.extra_fields_json or []),
            vehicle_plate=plate_clean,
            dispensed_at=original.dispensed_at or "",
        )
        if conv_obs:
            fd["notes"] = conv_obs
        else:
            fd.pop("notes", None)
        fe_payload["fiscal_data"] = fd
        doc_receiver_json = fe_receiver
    else:
        for stale_key in ("correlativo", "tipDocAfectado", "numDocAfectado", "codMotivo", "desMotivo"):
            fe_payload.pop(stale_key, None)
        fe_receiver = {
            "tipoDoc": rec_type,
            "numDoc": rec_id_raw,
            "rznSocial": str(receiver_dict.get("name") or "").strip(),
            "email": str(receiver_dict.get("email") or "").strip(),
            "telefono": str(receiver_dict.get("phone") or "").strip(),
            "direccion": str(receiver_dict.get("address") or "").strip(),
            "actividadEconomica": str(receiver_dict.get("activity_code") or "").strip(),
        }
        for src_key, dst_key in (
            ("province", "provincia"),
            ("canton", "canton"),
            ("district", "distrito"),
            ("otras_senas", "otrasSenas"),
        ):
            val = str(receiver_dict.get(src_key) or "").strip()
            if val:
                fe_receiver[dst_key] = val
        fe_payload.update({
            "tipoDoc": "01",
            "externalReference": fe_idem_key,
            "cliente": fe_receiver,
        })
        if original.country_code == "PE":
            for item in fe_payload.get("detalle") or []:
                if plate_clean:
                    item["atributos"] = [{"code": "7000", "value": plate_clean}]
                else:
                    item.pop("atributos", None)
        doc_receiver_json = fe_receiver

    if fe_doc is None:
        fe_doc = FiscalDocument(
            idempotency_key=fe_idem_key,
            shift_id=original.shift_id,
            pump_transaction_ids=list(original.pump_transaction_ids or []),
            source_trx_ids=list(original.source_trx_ids or []),
            country_code=original.country_code,
            environment=original.environment,
            document_type="01",
            reference_document_id=original.id,
            serie=cfg["default_serie"],
            currency=original.currency,
            condition_of_sale=original.condition_of_sale,
            credit_days=original.credit_days,
            payment_method=original.payment_method,
            payment_label=original.payment_label,
            vehicle_plate=plate_clean,
            dispensed_at=original.dispensed_at,
            notes=original.notes,
            extra_fields_json=list(original.extra_fields_json or []) or None,
            cashier_name=original.cashier_name,
            pump_label=original.pump_label,
            receiver_json=doc_receiver_json,
            emitter_json=original.emitter_json,
            lines_json=original.lines_json,
            totals_json=original.totals_json,
            status="pending_emit",
        )
        db.add(fe_doc)
        db.commit()
        db.refresh(fe_doc)
    else:
        fe_doc.receiver_json = doc_receiver_json
        fe_doc.vehicle_plate = plate_clean
        db.commit()

    fe_ok, fe_err, fe_status = _emit_against_orba(db, fe_doc, cfg, payload=fe_payload)
    if fe_err is not None:
        status_code = 502 if fe_status in (401, 403) else 422
        detail = (
            f"FacturacionOrba rechazó las credenciales configuradas (HTTP {fe_status}). Revise la API key en Ajustes."
            if status_code == 502
            else fe_err
        )
        raise HTTPException(status_code=status_code, detail=detail)

    # Reasignar trazabilidad en PumpTransaction hacia la nueva Factura Electrónica
    source_ids = [str(x) for x in (original.source_trx_ids or []) if x]
    fe_number = fe_doc.consecutive or fe_doc.fiscal_key or None
    tx_rows = db.query(PumpTransaction).filter(PumpTransaction.fiscal_document_id == original.id).all()
    seen_tx_ids = {t.id for t in tx_rows}
    if source_ids:
        for extra in db.query(PumpTransaction).filter(PumpTransaction.source_pending_trx_id.in_(source_ids)).all():
            if extra.id not in seen_tx_ids:
                tx_rows.append(extra)
                seen_tx_ids.add(extra.id)
    for tx in tx_rows:
        tx.fiscal_document_id = fe_doc.id
        tx.document_type = "Factura"
        if fe_number:
            tx.document_number = fe_number
    if tx_rows:
        db.commit()

    print_res = _try_print_doc(fe_doc, db, req.print_station_id) if req.print_receipt else None
    return {
        "ok": True,
        "contingency": not fe_ok,
        "credit_note": serialize_fiscal_document(nc_doc),
        "invoice": serialize_fiscal_document(fe_doc),
        "data": serialize_fiscal_document(fe_doc),
        "print_result": print_res,
    }


@router.post("/documents/{doc_id}/reprint", response_model=dict)
def reprint_fiscal_document(
    req: BillingReprintRequest,
    doc_id: int = Path(..., ge=1),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    doc = db.query(FiscalDocument).filter(FiscalDocument.id == doc_id).first()
    if not doc:
        raise HTTPException(status_code=404, detail="Comprobante fiscal no encontrado.")
    print_res = _try_print_doc(doc, db, req.print_station_id)
    if not print_res.get("ok"):
        raise HTTPException(status_code=500, detail=print_res.get("message") or "Error de impresión.")
    return {"ok": True, "print_result": print_res}
