"""Cliente HTTP y traductor de payload para FacturacionOrba (CR v4.4 + PE SUNAT)."""

from __future__ import annotations

import json
import logging
from datetime import datetime
from decimal import Decimal, ROUND_HALF_UP
from typing import Any

import httpx
from sqlalchemy.orm import Session

from .models import FuelFiscalMapping, SystemSetting

logger = logging.getLogger("pts2_api.orba_client")

DEFAULT_ORBA_SANDBOX_URL = "https://facturasbx.solucionesorba.com"
DEFAULT_ORBA_PROD_URL = "https://platform.facturacionorba.com"

ORBA_SETTING_KEYS = {
    "orba_enabled": "false",
    "orba_base_url": DEFAULT_ORBA_SANDBOX_URL,
    "orba_api_key": "",
    "orba_country_code": "CR",
    "orba_es_prueba": "true",
    "orba_default_serie": "W01",
    "orba_currency": "CRC",
    "orba_auto_emit": "true",
    "orba_auto_print": "true",
    "orba_emitter_json": "",
}

DEFAULT_FUEL_MAPPINGS_CR = [
    {
        "fuel_type": "Regular Unleaded",
        "display_name": "Gasolina Regular",
        "product_code": "REG",
        "cabys_code": "3331000000000",
        "unit_measure": "L",
        "tax_rate": 0.0,
        "tip_afe_igv": "30",
        "tax_treatment": "no_sujeto_sin_credito",
    },
    {
        "fuel_type": "Premium Unleaded",
        "display_name": "Gasolina Super",
        "product_code": "SUP",
        "cabys_code": "3331000000000",
        "unit_measure": "L",
        "tax_rate": 0.0,
        "tip_afe_igv": "30",
        "tax_treatment": "no_sujeto_sin_credito",
    },
    {
        "fuel_type": "Diesel",
        "display_name": "Diesel",
        "product_code": "DSL",
        "cabys_code": "3336000000000",
        "unit_measure": "L",
        "tax_rate": 0.0,
        "tip_afe_igv": "30",
        "tax_treatment": "no_sujeto_sin_credito",
    },
    {
        "fuel_type": "LPG",
        "display_name": "GLP Automotriz",
        "product_code": "GLP",
        "cabys_code": "3342000000000",
        "unit_measure": "L",
        "tax_rate": 0.0,
        "tip_afe_igv": "30",
        "tax_treatment": "no_sujeto_sin_credito",
    },
    {
        "fuel_type": "Kerosene",
        "display_name": "Queroseno",
        "product_code": "KER",
        "cabys_code": "3334000000000",
        "unit_measure": "L",
        "tax_rate": 0.0,
        "tip_afe_igv": "30",
        "tax_treatment": "no_sujeto_sin_credito",
    },
]

DEFAULT_FUEL_MAPPINGS_PE = [
    {
        "fuel_type": "Regular Unleaded",
        "display_name": "GASOHOL REGULAR",
        "product_code": "92",
        "cabys_code": "",
        "unit_measure": "GLL",
        "tax_rate": 18.0,
        "tip_afe_igv": "10",
        "tax_treatment": "",
    },
    {
        "fuel_type": "Premium Unleaded",
        "display_name": "GASOHOL PREMIUM",
        "product_code": "95",
        "cabys_code": "",
        "unit_measure": "GLL",
        "tax_rate": 18.0,
        "tip_afe_igv": "10",
        "tax_treatment": "",
    },
    {
        "fuel_type": "Diesel",
        "display_name": "DIESEL B5 S-50",
        "product_code": "DB5",
        "cabys_code": "",
        "unit_measure": "GLL",
        "tax_rate": 18.0,
        "tip_afe_igv": "10",
        "tax_treatment": "",
    },
    {
        "fuel_type": "LPG",
        "display_name": "GLP GRANEL",
        "product_code": "GLP",
        "cabys_code": "",
        "unit_measure": "GLL",
        "tax_rate": 18.0,
        "tip_afe_igv": "10",
        "tax_treatment": "",
    },
    {
        "fuel_type": "Kerosene",
        "display_name": "QUEROSENO",
        "product_code": "KER",
        "cabys_code": "",
        "unit_measure": "GLL",
        "tax_rate": 18.0,
        "tip_afe_igv": "10",
        "tax_treatment": "",
    },
]

PAYMENT_LABEL_TO_CODE = {
    "cash": "01",
    "efectivo": "01",
    "card": "02",
    "credit card": "02",
    "tarjeta": "02",
    "check": "03",
    "cheque": "03",
    "transfer": "04",
    "transferencia": "04",
    "sinpe": "04",
    "deposit": "04",
    "credit": "01",
    "credito": "01",
}

_CENT = Decimal("0.01")
_D6 = Decimal("0.000001")


class OrbaError(Exception):
    """Error base del cliente Orba."""


class OrbaRetryableError(OrbaError):
    """Error temporal de red/timeout/5xx: apto para cola outbox offline."""


class OrbaValidationError(OrbaError):
    """Error 4xx de validación fiscal o credenciales: requiere revisión del cajero."""

    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.status_code = status_code


def _to_bool(value: Any, default: bool = False) -> bool:
    if isinstance(value, bool):
        return value
    if value is None:
        return default
    return str(value).strip().lower() in {"1", "true", "yes", "si", "s"}


def mask_api_key(key: str) -> str:
    k = (key or "").strip()
    if not k:
        return ""
    if len(k) <= 10:
        return "••••"
    prefix = k[:9] if k.startswith("orba_tpv_") else k[:4]
    return f"{prefix}••••{k[-4:]}"


def get_orba_settings(db: Session) -> dict[str, Any]:
    rows = db.query(SystemSetting).filter(SystemSetting.key.in_(list(ORBA_SETTING_KEYS.keys()))).all()
    raw = {**ORBA_SETTING_KEYS, **{r.key: r.value for r in rows if r.value is not None}}
    emitter = None
    if raw.get("orba_emitter_json"):
        try:
            emitter = json.loads(raw["orba_emitter_json"])
        except Exception:
            emitter = None
    country = (raw.get("orba_country_code") or "CR").strip().upper()
    if country not in ("CR", "PE"):
        country = "CR"
    return {
        "enabled": _to_bool(raw.get("orba_enabled"), False),
        "base_url": (raw.get("orba_base_url") or DEFAULT_ORBA_SANDBOX_URL).rstrip("/"),
        "api_key": (raw.get("orba_api_key") or "").strip(),
        "country_code": country,
        "es_prueba": _to_bool(raw.get("orba_es_prueba"), True),
        "default_serie": (raw.get("orba_default_serie") or "W01").strip(),
        "currency": (raw.get("orba_currency") or ("PEN" if country == "PE" else "CRC")).strip().upper(),
        "auto_emit": _to_bool(raw.get("orba_auto_emit"), True),
        "auto_print": _to_bool(raw.get("orba_auto_print"), True),
        "emitter_profile": emitter,
    }


def upsert_system_setting(db: Session, key: str, value: str) -> None:
    row = db.query(SystemSetting).filter(SystemSetting.key == key).first()
    if row is None:
        db.add(SystemSetting(key=key, value=value))
    else:
        row.value = value


def seed_fuel_fiscal_mappings(db: Session, country_code: str, *, overwrite: bool = False) -> list[FuelFiscalMapping]:
    templates = DEFAULT_FUEL_MAPPINGS_PE if country_code.upper() == "PE" else DEFAULT_FUEL_MAPPINGS_CR
    existing = {m.fuel_type: m for m in db.query(FuelFiscalMapping).all()}
    for tpl in templates:
        row = existing.get(tpl["fuel_type"])
        if row is None:
            db.add(FuelFiscalMapping(**tpl))
        elif overwrite:
            for k, v in tpl.items():
                setattr(row, k, v)
    db.commit()
    return db.query(FuelFiscalMapping).order_by(FuelFiscalMapping.id).all()


def get_fuel_mapping_dict(db: Session, country_code: str) -> dict[str, FuelFiscalMapping]:
    rows = db.query(FuelFiscalMapping).all()
    if not rows:
        rows = seed_fuel_fiscal_mappings(db, country_code)
    return {r.fuel_type: r for r in rows}


def serialize_fuel_mapping(row: FuelFiscalMapping) -> dict[str, Any]:
    return {
        "id": row.id,
        "fuel_type": row.fuel_type,
        "display_name": row.display_name or row.fuel_type,
        "product_code": row.product_code or "",
        "cabys_code": row.cabys_code or "",
        "unit_measure": row.unit_measure or "L",
        "tax_rate": float(row.tax_rate or 0.0),
        "tip_afe_igv": row.tip_afe_igv or "",
        "tax_treatment": row.tax_treatment or "",
    }


def _extract_error_message(response: httpx.Response) -> str:
    try:
        body = response.json()
        if isinstance(body, dict):
            for key in ("message", "detail", "error"):
                if body.get(key):
                    return str(body[key])
            return json.dumps(body, ensure_ascii=False)
    except Exception:
        pass
    return response.text.strip()[:400] or f"HTTP {response.status_code}"


class OrbaClient:
    """Cliente HTTP síncrono con keep-alive hacia FacturacionOrba /cnx/*."""

    def __init__(
        self,
        *,
        base_url: str,
        api_key: str,
        emit_timeout: float = 8.0,
        query_timeout: float = 5.0,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key.strip()
        self.emit_timeout = emit_timeout
        self.query_timeout = query_timeout
        self._client = httpx.Client(
            base_url=self.base_url,
            headers={
                "Authorization": f"ApiKey {self.api_key}",
                "Content-Type": "application/json",
                "Accept": "application/json",
            },
            transport=transport,
        )

    def close(self) -> None:
        self._client.close()

    def __enter__(self) -> "OrbaClient":
        return self

    def __exit__(self, *args: Any) -> None:
        self.close()

    def _request(
        self,
        method: str,
        path: str,
        *,
        timeout: float,
        json_body: dict[str, Any] | None = None,
        params: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        try:
            resp = self._client.request(
                method,
                path,
                json=json_body,
                params=params,
                headers=headers,
                timeout=timeout,
            )
        except (httpx.TimeoutException, httpx.TransportError) as exc:
            raise OrbaRetryableError(f"Sin conexión con FacturacionOrba: {exc}") from exc

        if resp.status_code == 429 or resp.status_code >= 500:
            raise OrbaRetryableError(
                f"FacturacionOrba respondió HTTP {resp.status_code}: {_extract_error_message(resp)}"
            )
        if resp.status_code >= 400:
            raise OrbaValidationError(
                _extract_error_message(resp),
                status_code=resp.status_code,
            )

        try:
            data = resp.json()
        except ValueError as exc:
            raise OrbaRetryableError("Respuesta inválida (no JSON) de FacturacionOrba.") from exc

        if isinstance(data, dict) and data.get("status") == "error":
            raise OrbaValidationError(str(data.get("message") or "Error fiscal en FacturacionOrba"))
        return data

    def get_profile(self) -> dict[str, Any]:
        body = self._request("GET", "/cnx/profile", timeout=self.query_timeout)
        return body.get("data") or body

    def lookup_customer(self, identification: str) -> dict[str, Any]:
        body = self._request(
            "GET",
            "/cnx/customers/lookup",
            params={"identification": identification},
            timeout=self.query_timeout,
        )
        return body.get("data") or body

    def emit_document(self, payload: dict[str, Any], *, idempotency_key: str) -> dict[str, Any]:
        body = self._request(
            "POST",
            "/cnx/invoice/emitir",
            json_body=payload,
            headers={"Idempotency-Key": idempotency_key},
            timeout=self.emit_timeout,
        )
        return body.get("data") or body

    def get_document_status(self, orba_document_id: int) -> dict[str, Any]:
        body = self._request(
            "GET",
            f"/cnx/invoice/{orba_document_id}/status",
            timeout=self.query_timeout,
        )
        return body.get("data") or body


def _infer_payment_code(payment_method: str | None, payment_label: str | None) -> str:
    pm = (payment_method or "").strip()
    if len(pm) == 2 and pm.isdigit():
        return pm
    lbl = (payment_label or payment_method or "").strip().lower()
    return PAYMENT_LABEL_TO_CODE.get(lbl, "01")


def build_orba_payload(
    *,
    country_code: str,
    currency: str,
    default_serie: str,
    document_type: str,
    lines: list[dict[str, Any]],
    mappings: dict[str, FuelFiscalMapping],
    receiver: dict[str, Any] | None = None,
    condition_of_sale: str = "01",
    credit_days: int = 0,
    payment_method: str = "01",
    payment_label: str = "",
    vehicle_plate: str = "",
    idempotency_key: str = "",
    reference: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Arma el payload exacto para POST /cnx/invoice/emitir según el país (CR/PE)."""
    is_pe = country_code.upper() == "PE"
    rec = receiver or {}
    rec_id = str(rec.get("identification") or "").strip()
    rec_type = str(rec.get("identification_type") or "").strip()
    rec_name = str(rec.get("name") or "").strip()
    rec_email = str(rec.get("email") or "").strip()
    rec_phone = str(rec.get("phone") or "").strip()
    rec_address = str(rec.get("address") or "").strip()
    rec_activity = str(rec.get("activity_code") or "").strip()

    if is_pe:
        if not rec_id:
            rec_id = "00000000"
        if not rec_type:
            rec_type = "6" if len(rec_id) == 11 else "1"
        if not rec_name:
            rec_name = "CLIENTES VARIOS"
    else:
        if not rec_id:
            rec_id = "00000000"
        if not rec_type:
            if rec_id != "00000000":
                rec_type = "02" if len(rec_id) == 10 else ("01" if len(rec_id) == 9 else "03")
            else:
                rec_type = "01"
        if not rec_name:
            rec_name = "Clientes Varios"

    detalle: list[dict[str, Any]] = []
    total_gravado = Decimal("0")
    total_exonerado = Decimal("0")
    total_igv = Decimal("0")
    total_venta = Decimal("0")

    plate = (vehicle_plate or "").strip().upper()

    for line in lines:
        fuel_type = str(line.get("fuel_type") or "Regular Unleaded")
        mapping = mappings.get(fuel_type)
        qty = Decimal(str(line.get("volume") or 0)).quantize(Decimal("0.001"), rounding=ROUND_HALF_UP)
        line_total = Decimal(str(line.get("amount") or 0)).quantize(_CENT, rounding=ROUND_HALF_UP)
        if qty <= 0:
            qty = Decimal("1.000")

        desc = (mapping.display_name if mapping and mapping.display_name else None) or str(line.get("description") or fuel_type)
        tax_rate = Decimal(str(mapping.tax_rate if mapping else (18.0 if is_pe else 0.0)))
        tip_afe = (mapping.tip_afe_igv if mapping and mapping.tip_afe_igv else ("10" if is_pe else "30"))
        unit = (mapping.unit_measure if mapping and mapping.unit_measure else ("GLL" if is_pe else "L"))
        prod_code = (mapping.product_code if mapping and mapping.product_code else fuel_type[:10])
        cabys = (mapping.cabys_code if mapping and mapping.cabys_code else "")
        tax_treatment = (mapping.tax_treatment if mapping and mapping.tax_treatment else "")

        divisor = Decimal("1") + (tax_rate / Decimal("100"))
        net_total = (line_total / divisor).quantize(_D6, rounding=ROUND_HALF_UP)
        tax_amount = (line_total - net_total).quantize(_D6, rounding=ROUND_HALF_UP)
        net_unit = (net_total / qty).quantize(_D6, rounding=ROUND_HALF_UP)
        price_incl_unit = (line_total / qty).quantize(_D6, rounding=ROUND_HALF_UP)

        item_payload: dict[str, Any] = {
            "unidad": unit,
            "cantidad": float(qty),
            "codProducto": prod_code,
            "descuento": 0,
            "descripcion": desc,
            "mtoValorUnitario": float(net_unit),
            "mtoPrecioUnitario": float(price_incl_unit),
            "tipAfeIgv": tip_afe,
            "porcentajeIgv": float(tax_rate),
            "igv": float(tax_amount),
            "mtoValorVenta": float(net_total),
        }
        if not is_pe:
            if cabys:
                item_payload["codigoCabys"] = cabys
            if tax_treatment:
                item_payload["taxTreatment"] = tax_treatment
        elif plate:
            item_payload["atributos"] = [{"code": "7000", "value": plate}]

        detalle.append(item_payload)
        if tax_rate > 0:
            total_gravado += net_total
        else:
            total_exonerado += net_total
        total_igv += tax_amount
        total_venta += line_total

    payload: dict[str, Any] = {
        "tipoOperacion": "0101",
        "tipoDoc": document_type,
        "serie": default_serie,
        "fechaEmision": datetime.now().strftime("%Y-%m-%dT%H:%M:%S"),
        "tipoMoneda": currency or ("PEN" if is_pe else "CRC"),
        "condicionVenta": condition_of_sale or "01",
        "plazoCredito": int(credit_days or 0),
        "medioPago": _infer_payment_code(payment_method, payment_label),
        "mtoOperGravadas": float(total_gravado.quantize(_CENT, rounding=ROUND_HALF_UP)),
        "mtoOperExoneradas": float(total_exonerado.quantize(_CENT, rounding=ROUND_HALF_UP)),
        "mtoIGV": float(total_igv.quantize(_CENT, rounding=ROUND_HALF_UP)),
        "mtoImpVenta": float(total_venta.quantize(_CENT, rounding=ROUND_HALF_UP)),
        "cliente": {
            "tipoDoc": rec_type,
            "numDoc": rec_id,
            "rznSocial": rec_name,
            "email": rec_email,
            "telefono": rec_phone,
            "direccion": rec_address,
            "actividadEconomica": rec_activity,
        },
        "detalle": detalle,
    }
    if idempotency_key:
        payload["externalReference"] = idempotency_key
    if reference:
        payload.update(reference)
    return payload
