"""Cliente HTTP y traductor de payload para FacturacionOrba (CR v4.4 + PE SUNAT)."""

from __future__ import annotations

import json
import logging
import os
from datetime import datetime
from decimal import Decimal, ROUND_HALF_UP
from typing import Any

import httpx
from sqlalchemy.orm import Session

from .models import BillingIntegration, FuelFiscalMapping, SystemSetting

logger = logging.getLogger("pts2_api.orba_client")

DEFAULT_ORBA_SANDBOX_URL = "https://apifacturasbx.solucionesorba.com"
DEFAULT_ORBA_PROD_URL = "https://api.facturacionorba.com"
# Perú queda explícitamente fuera de producción hasta disponer de credenciales,
# contrato de endpoints/XML y pruebas de aceptación de Orba.
ORBA_AVAILABLE_COUNTRIES = ("CR",)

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
        "cabys_code": "3331100029900",
        "unit_measure": "L",
        "tax_rate": 0.0,
        "tip_afe_igv": "30",
        "tax_treatment": "no_sujeto_sin_credito",
    },
    {
        "fuel_type": "Premium Unleaded",
        "display_name": "Gasolina Super",
        "product_code": "SUP",
        "cabys_code": "3331100010000",
        "unit_measure": "L",
        "tax_rate": 0.0,
        "tip_afe_igv": "30",
        "tax_treatment": "no_sujeto_sin_credito",
    },
    {
        "fuel_type": "Diesel",
        "display_name": "Diesel",
        "product_code": "DSL",
        "cabys_code": "3336001000200",
        "unit_measure": "L",
        "tax_rate": 0.0,
        "tip_afe_igv": "30",
        "tax_treatment": "no_sujeto_sin_credito",
    },
    {
        "fuel_type": "LPG",
        "display_name": "GLP Automotriz",
        "product_code": "GLP",
        "cabys_code": "3342900000000",
        "unit_measure": "L",
        "tax_rate": 0.0,
        "tip_afe_igv": "30",
        "tax_treatment": "no_sujeto_sin_credito",
    },
    {
        "fuel_type": "Kerosene",
        "display_name": "Queroseno",
        "product_code": "KER",
        "cabys_code": "3334900000000",
        "unit_measure": "L",
        "tax_rate": 0.0,
        "tip_afe_igv": "30",
        "tax_treatment": "no_sujeto_sin_credito",
    },
]

# Códigos padre que no existen como hoja válida en el catálogo CAByS del BCCR/Hacienda CR
LEGACY_INVALID_CR_CABYS = {
    "3331000000000",
    "3336000000000",
    "3342000000000",
    "3334000000000",
}

_CR_CABYS_BY_FUEL = {tpl["fuel_type"]: tpl["cabys_code"] for tpl in DEFAULT_FUEL_MAPPINGS_CR}


def resolve_valid_cr_cabys(fuel_type: str, current_cabys: str) -> str:
    """Reemplaza únicamente los códigos heredados inválidos por el código CAByS oficial de CR."""
    cleaned = (current_cabys or "").strip()
    if cleaned and cleaned not in LEGACY_INVALID_CR_CABYS:
        return cleaned
    return _CR_CABYS_BY_FUEL.get(fuel_type, "3331100029900")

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

HACIENDA_CR_PAYMENT_METHODS: list[dict[str, str]] = [
    {"code": "01", "label": "Efectivo"},
    {"code": "02", "label": "Tarjeta (débito / crédito)"},
    {"code": "03", "label": "Cheque"},
    {"code": "04", "label": "Transferencia – Depósito bancario"},
    {"code": "05", "label": "Recaudado por terceros"},
    {"code": "06", "label": "SINPE Móvil"},
    {"code": "07", "label": "Plataforma Digital"},
    {"code": "99", "label": "Otros"},
]

SUNAT_PE_PAYMENT_METHODS: list[dict[str, str]] = [
    {"code": "008", "label": "Efectivo (sin obligación de medio de pago)", "orba_code": "01"},
    {"code": "009", "label": "Efectivo (en los demás casos)", "orba_code": "01"},
    {"code": "005", "label": "Tarjeta de débito", "orba_code": "02"},
    {"code": "006", "label": "Tarjeta de crédito", "orba_code": "02"},
    {"code": "003", "label": "Transferencia de fondos", "orba_code": "04"},
    {"code": "001", "label": "Depósito en cuenta", "orba_code": "04"},
    {"code": "007", "label": "Cheques", "orba_code": "03"},
    {"code": "002", "label": "Giro", "orba_code": "04"},
    {"code": "999", "label": "Otros / Billetera digital (Yape / Plin)", "orba_code": "04"},
]

SUNAT_TO_ORBA_PAYMENT_CODE: dict[str, str] = {
    item["code"]: item["orba_code"] for item in SUNAT_PE_PAYMENT_METHODS
}

VALID_CR_PAYMENT_CODES = {item["code"] for item in HACIENDA_CR_PAYMENT_METHODS}
VALID_PE_PAYMENT_CODES = {item["code"] for item in SUNAT_PE_PAYMENT_METHODS}

DEFAULT_POS_PAYMENT_METHODS: list[dict[str, Any]] = [
    {
        "id": "pm-card",
        "name": "Tarjeta",
        "short_label": "TARJETA",
        "hacienda_code": "02",
        "sunat_code": "006",
        "category": "card",
        "enabled": True,
        "is_default": True,
        "sort_order": 0,
    },
    {
        "id": "pm-cash",
        "name": "Efectivo",
        "short_label": "EFECTIVO",
        "hacienda_code": "01",
        "sunat_code": "008",
        "category": "cash",
        "enabled": True,
        "is_default": False,
        "sort_order": 1,
    },
    {
        "id": "pm-sinpe",
        "name": "SINPE Móvil",
        "short_label": "SINPE",
        "hacienda_code": "06",
        "sunat_code": "999",
        "category": "transfer",
        "enabled": True,
        "is_default": False,
        "sort_order": 2,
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
    "sinpe": "06",
    "sinpe movil": "06",
    "sinpe móvil": "06",
    "yape": "04",
    "plin": "04",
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


def is_v2_api_key(api_key: str) -> bool:
    """True when the key targets Orba Public API v2 (orba_test_ / orba_live_)."""
    return (api_key or "").strip().startswith(("orba_live_", "orba_test_"))


def mask_api_key(key: str) -> str:
    k = (key or "").strip()
    if not k:
        return ""
    if len(k) <= 10:
        return "••••"
    if k.startswith(("orba_test_", "orba_live_")):
        prefix = k[:10]
    elif k.startswith("orba_tpv_"):
        prefix = k[:9]
    else:
        prefix = k[:4]
    return f"{prefix}••••{k[-4:]}"


def get_orba_settings(db: Session, tenant_id: str = "default", environment: str | None = None) -> dict[str, Any]:
    """Resolve tenant/environment integration, retaining legacy CR fallback."""
    env = (environment or "sandbox").strip().lower()
    integration = (db.query(BillingIntegration).filter(
        BillingIntegration.tenant_id == (tenant_id or "default"),
        BillingIntegration.environment == env, BillingIntegration.enabled.is_(True)).first())
    if integration:
        return {"enabled": True, "base_url": integration.endpoint.rstrip("/"),
                "api_key": os.getenv(integration.secret_ref or "", ""), "country_code": integration.country_code,
                "es_prueba": bool(integration.test_mode), "default_serie": integration.series,
                "currency": integration.currency, "auto_emit": True, "auto_print": True,
                "country_available": integration.country_code in ORBA_AVAILABLE_COUNTRIES,
                "emitter_profile": None, "tenant_id": integration.tenant_id,
                "environment": integration.environment, "api_mode": integration.api_mode}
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
        "country_available": country in ORBA_AVAILABLE_COUNTRIES,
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
    elif country_code.upper() == "CR":
        migrated = False
        for row in rows:
            if (row.cabys_code or "").strip() in LEGACY_INVALID_CR_CABYS:
                row.cabys_code = resolve_valid_cr_cabys(row.fuel_type, row.cabys_code or "")
                migrated = True
        if migrated:
            db.commit()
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
    """Cliente HTTP síncrono con keep-alive hacia FacturacionOrba (Public API v2 o /cnx/*)."""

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
        self.api_mode = "v2" if is_v2_api_key(self.api_key) else "cnx"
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
        if self.api_mode == "v2":
            health = self._request("GET", "/api/v2/integration/health/", timeout=self.query_timeout)
            if isinstance(health, dict) and isinstance(health.get("data"), dict):
                health = health["data"]
            pos: dict[str, Any] | None = None
            try:
                pos_body = self._request("GET", "/api/v2/points-of-sale/", timeout=self.query_timeout)
                pos = pos_body.get("data") if isinstance(pos_body, dict) and isinstance(pos_body.get("data"), dict) else pos_body
            except OrbaError:
                pos = None

            country = str((health or {}).get("country_code") or "CR").upper()
            if country not in ("CR", "PE"):
                country = "CR"
            env = str(
                (health or {}).get("environment")
                or ("LIVE" if self.api_key.startswith("orba_live_") else "TEST")
            ).upper()
            es_prueba = env != "LIVE"
            emitter = (health or {}).get("emitter") or {}

            branch_id = (pos or {}).get("branch_id") if isinstance(pos, dict) else None
            if branch_id is None:
                branch_id = (health or {}).get("branch_id")
            terminal_id = (pos or {}).get("terminal_id") if isinstance(pos, dict) else None
            branch_info: dict[str, Any] = {"id": branch_id, "code": "", "name": ""}
            terminal_info: dict[str, Any] = {"id": terminal_id, "code": "", "name": ""}
            if isinstance(pos, dict):
                for b in pos.get("branches") or []:
                    if b.get("id") == branch_id:
                        branch_info = {
                            "id": b.get("id"),
                            "code": b.get("code") or "",
                            "name": b.get("name") or "",
                        }
                        for t in b.get("terminals") or []:
                            if t.get("id") == terminal_id:
                                terminal_info = {
                                    "id": t.get("id"),
                                    "code": t.get("code") or "",
                                    "name": t.get("name") or "",
                                }
                                break
                        break

            return {
                "api_mode": "v2",
                "tenant": {
                    "id": (health or {}).get("tenant_id"),
                    "name": emitter.get("name") or emitter.get("short_name") or "",
                    "trade_name": emitter.get("short_name") or "",
                    "identification": emitter.get("identification") or "",
                    "identification_label": "R.U.C." if country == "PE" else "Cédula",
                    "country_code": country,
                },
                "branch": branch_info,
                "terminal": terminal_info,
                "integration": {
                    "environment": env,
                    "es_prueba": es_prueba,
                    "currency_default": "PEN" if country == "PE" else "CRC",
                    "default_serie": "BM01" if country == "PE" else "W01",
                },
                "points_of_sale": pos,
            }

        body = self._request("GET", "/cnx/profile", timeout=self.query_timeout)
        data = body.get("data") or body
        if isinstance(data, dict) and "api_mode" not in data:
            data = {**data, "api_mode": "cnx"}
        return data

    def lookup_customer(self, identification: str) -> dict[str, Any]:
        path = "/api/v2/customers/lookup/" if self.api_mode == "v2" else "/cnx/customers/lookup"
        body = self._request(
            "GET",
            path,
            params={"identification": identification},
            timeout=self.query_timeout,
        )
        return body.get("data") or body

    def emit_document(self, payload: dict[str, Any], *, idempotency_key: str) -> dict[str, Any]:
        path = "/api/v2/documents/emit/" if self.api_mode == "v2" else "/cnx/invoice/emitir"
        body = self._request(
            "POST",
            path,
            json_body=payload,
            headers={"Idempotency-Key": idempotency_key},
            timeout=self.emit_timeout,
        )
        return body.get("data") or body

    def get_document_status(self, orba_document_id: int) -> dict[str, Any]:
        if self.api_mode == "v2":
            body = self._request(
                "GET",
                f"/api/v2/documents/{orba_document_id}/",
                timeout=self.query_timeout,
            )
            data = body.get("data") if isinstance(body, dict) and isinstance(body.get("data"), dict) else body
            fiscal_resp = data.get("fiscal_response") if isinstance(data, dict) else {}
            return {
                "document_id": data.get("id") or orba_document_id,
                "status": data.get("status") or "",
                "consecutive": data.get("consecutive") or "",
                "clave": data.get("fiscal_key") or "",
                "last_error": (fiscal_resp or {}).get("last_error") or "",
            }

        body = self._request(
            "GET",
            f"/cnx/invoice/{orba_document_id}/status",
            timeout=self.query_timeout,
        )
        return body.get("data") or body


def get_pos_payment_methods(db: Session) -> list[dict[str, Any]]:
    row = db.query(SystemSetting).filter(SystemSetting.key == "pos_payment_methods").first()
    if row and row.value:
        try:
            parsed = json.loads(row.value)
            if isinstance(parsed, list) and len(parsed) > 0:
                cleaned: list[dict[str, Any]] = []
                for idx, item in enumerate(parsed):
                    if not isinstance(item, dict):
                        continue
                    h_code = str(item.get("hacienda_code") or "01").strip()
                    s_code = str(item.get("sunat_code") or "008").strip()
                    cat = str(item.get("category") or "other").strip().lower()
                    if cat not in ("cash", "card", "transfer", "other"):
                        cat = "other"
                    name = str(item.get("name") or "").strip()
                    if not name:
                        continue
                    cleaned.append({
                        "id": str(item.get("id") or f"pm-{idx + 1}").strip(),
                        "name": name,
                        "short_label": str(item.get("short_label") or name[:14]).strip().upper(),
                        "hacienda_code": h_code if h_code in VALID_CR_PAYMENT_CODES else "99",
                        "sunat_code": s_code if s_code in VALID_PE_PAYMENT_CODES else "999",
                        "category": cat,
                        "enabled": bool(item.get("enabled", True)),
                        "is_default": bool(item.get("is_default", False)),
                        "sort_order": int(item.get("sort_order", idx)),
                    })
                if cleaned:
                    cleaned.sort(key=lambda x: x["sort_order"])
                    return cleaned
        except Exception as exc:
            logger.warning("No se pudo parsear pos_payment_methods: %s", exc)
    return [dict(item) for item in DEFAULT_POS_PAYMENT_METHODS]


def save_pos_payment_methods(db: Session, methods: list[dict[str, Any]]) -> list[dict[str, Any]]:
    normalized: list[dict[str, Any]] = []
    default_assigned = False
    for idx, item in enumerate(methods):
        name = str(item.get("name") or "").strip()
        short_label = str(item.get("short_label") or name[:14]).strip().upper()
        h_code = str(item.get("hacienda_code") or "01").strip()
        s_code = str(item.get("sunat_code") or "008").strip()
        cat = str(item.get("category") or "other").strip().lower()
        enabled = bool(item.get("enabled", True))
        is_default = bool(item.get("is_default", False)) and enabled and not default_assigned
        if is_default:
            default_assigned = True
        normalized.append({
            "id": str(item.get("id") or f"pm-{idx + 1}").strip(),
            "name": name,
            "short_label": short_label,
            "hacienda_code": h_code,
            "sunat_code": s_code,
            "category": cat,
            "enabled": enabled,
            "is_default": is_default,
            "sort_order": idx,
        })
    if not default_assigned:
        for row in normalized:
            if row["enabled"]:
                row["is_default"] = True
                break
    upsert_system_setting(db, "pos_payment_methods", json.dumps(normalized, ensure_ascii=False))
    db.commit()
    return normalized


def _infer_payment_code(payment_method: str | None, payment_label: str | None) -> str:
    pm = (payment_method or "").strip()
    if pm in SUNAT_TO_ORBA_PAYMENT_CODE:
        return SUNAT_TO_ORBA_PAYMENT_CODE[pm]
    if len(pm) == 2 and pm.isdigit():
        return pm
    lbl = (payment_label or payment_method or "").strip().lower()
    return PAYMENT_LABEL_TO_CODE.get(lbl, "01")


def sanitize_extra_fields(extra_fields: list[dict[str, Any]] | None) -> list[dict[str, str]]:
    """Normaliza pares etiqueta/valor adicionales (máx. 12 entradas)."""
    if not extra_fields:
        return []
    cleaned: list[dict[str, str]] = []
    for item in extra_fields:
        if not isinstance(item, dict):
            continue
        label = str(item.get("label") or "").strip()[:60]
        value = str(item.get("value") or "").strip()[:200]
        if label and value:
            cleaned.append({"label": label, "value": value})
        if len(cleaned) >= 12:
            break
    return cleaned


def _extract_plate_from_extra_fields(extra_fields: list[dict[str, str]]) -> str:
    for item in extra_fields:
        lbl = item["label"].strip().lower().replace("í", "i")
        if lbl in ("placa", "matricula", "placa / matricula", "placa/matricula"):
            return item["value"].strip().upper()[:32]
    return ""


def _has_dispensed_field(extra_fields: list[dict[str, str]]) -> bool:
    for item in extra_fields:
        lbl = item["label"].strip().lower()
        if lbl in ("hora despacho", "fecha despacho", "hora de despacho", "fecha de despacho", "despacho"):
            return True
    return False


def format_observations(
    notes: str = "",
    extra_fields: list[dict[str, str]] | None = None,
    vehicle_plate: str = "",
    dispensed_at: str = "",
) -> str:
    """Consolida campos adicionales, hora de despacho y notas libres en observaciones (máx. 500 chars)."""
    cleaned = sanitize_extra_fields(extra_fields)
    parts: list[str] = []
    dispensed_clean = str(dispensed_at or "").strip()
    if dispensed_clean and not _has_dispensed_field(cleaned):
        parts.append(f"Hora despacho: {dispensed_clean}")
    plate = (vehicle_plate or "").strip().upper()
    if plate and not _extract_plate_from_extra_fields(cleaned):
        parts.append(f"Placa: {plate}")
    for item in cleaned:
        parts.append(f"{item['label']}: {item['value']}")
    clean_notes = str(notes or "").strip()
    if clean_notes:
        parts.append(clean_notes)
    return " | ".join(parts)[:500]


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
    dispensed_at: str = "",
    notes: str = "",
    extra_fields: list[dict[str, Any]] | None = None,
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
    rec_province = str(rec.get("province") or "").strip()
    rec_canton = str(rec.get("canton") or "").strip()
    rec_district = str(rec.get("district") or "").strip()
    rec_otras_senas = str(rec.get("otras_senas") or "").strip()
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

    cleaned_extras = sanitize_extra_fields(extra_fields)
    plate = (vehicle_plate or "").strip().upper() or _extract_plate_from_extra_fields(cleaned_extras)
    dispensed_clean = str(dispensed_at or "").strip()[:80]
    obs_text = format_observations(notes, cleaned_extras, dispensed_at=dispensed_clean)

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
        # No enviar fechaEmision local: FacturacionOrba fija automáticamente
        # timezone.now() en la zona horaria fiscal (CR/PE) al recibir la
        # solicitud, evitando el rechazo -53 de Hacienda por desfase de reloj.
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
    if not is_pe:
        if rec_province:
            payload["cliente"]["provincia"] = rec_province
        if rec_canton:
            payload["cliente"]["canton"] = rec_canton
        if rec_district:
            payload["cliente"]["distrito"] = rec_district
        if rec_otras_senas:
            payload["cliente"]["otrasSenas"] = rec_otras_senas
    otros_items = [{"etiqueta": f["label"], "valor": f["value"]} for f in cleaned_extras]
    if dispensed_clean and not _has_dispensed_field(cleaned_extras):
        otros_items.insert(0, {"etiqueta": "Hora despacho", "valor": dispensed_clean})
    if obs_text:
        payload["observaciones"] = obs_text
        payload["notas"] = obs_text
    if otros_items:
        payload["otros"] = otros_items
    if idempotency_key:
        payload["externalReference"] = idempotency_key
    if reference:
        payload.update(reference)
    return payload


_V2_DOC_TYPE_MAP = {
    "01": "FE",
    "FE": "FE",
    "03": "TE",
    "TE": "TE",
    "07": "NC",
    "NC": "NC",
    "08": "ND",
    "ND": "ND",
}


def build_orba_v2_payload(
    *,
    country_code: str,
    currency: str,
    document_type: str,
    lines: list[dict[str, Any]],
    mappings: dict[str, FuelFiscalMapping],
    receiver: dict[str, Any] | None = None,
    condition_of_sale: str = "01",
    credit_days: int = 0,
    payment_method: str = "01",
    payment_label: str = "",
    vehicle_plate: str = "",
    dispensed_at: str = "",
    notes: str = "",
    extra_fields: list[dict[str, Any]] | None = None,
    idempotency_key: str = "",
    emitter_profile: dict[str, Any] | None = None,
    reference: list[dict[str, Any]] | dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Arma el payload exacto para POST /api/v2/documents/emit/ (DocumentEmissionV2Serializer)."""
    is_pe = country_code.upper() == "PE"
    v2_doc_type = _V2_DOC_TYPE_MAP.get(str(document_type or "03").strip().upper(), "TE")

    rec = receiver or {}
    rec_id = str(rec.get("identification") or "").strip()
    rec_type = str(rec.get("identification_type") or "").strip()
    rec_name = str(rec.get("name") or "").strip()
    rec_email = str(rec.get("email") or "").strip()
    rec_phone = str(rec.get("phone") or "").strip()
    rec_address = str(rec.get("address") or "").strip()
    rec_province = str(rec.get("province") or "").strip()
    rec_canton = str(rec.get("canton") or "").strip()
    rec_district = str(rec.get("district") or "").strip()
    rec_otras_senas = str(rec.get("otras_senas") or "").strip()
    rec_activity = str(rec.get("activity_code") or "").strip()

    if not is_pe and v2_doc_type == "TE" and (not rec_id or rec_id == "00000000"):
        rec_payload = {
            "identification_type": "",
            "identification": "",
            "name": rec_name or "Clientes Varios",
            "email": rec_email,
            "phone": rec_phone,
            "economic_activity_code": "",
            "address": rec_address,
        }
    else:
        if rec_id and not rec_type:
            if is_pe:
                rec_type = "6" if len(rec_id) == 11 else "1"
            else:
                rec_type = "02" if len(rec_id) == 10 else ("01" if len(rec_id) == 9 else "03")
        rec_payload = {
            "identification_type": rec_type,
            "identification": rec_id,
            "name": rec_name or ("CLIENTES VARIOS" if is_pe else "Clientes Varios"),
            "email": rec_email,
            "phone": rec_phone,
            "economic_activity_code": rec_activity,
            "address": rec_address,
        }
    if not is_pe:
        if rec_province:
            rec_payload["province"] = rec_province
        if rec_canton:
            rec_payload["canton"] = rec_canton
        if rec_district:
            rec_payload["district"] = rec_district
        if rec_otras_senas:
            rec_payload["otras_senas"] = rec_otras_senas

    items: list[dict[str, Any]] = []
    for idx, line in enumerate(lines, start=1):
        fuel_type = str(line.get("fuel_type") or "Regular Unleaded")
        mapping = mappings.get(fuel_type)
        qty = Decimal(str(line.get("volume") or 0)).quantize(Decimal("0.001"), rounding=ROUND_HALF_UP)
        line_total = Decimal(str(line.get("amount") or 0)).quantize(_CENT, rounding=ROUND_HALF_UP)
        if qty <= 0:
            qty = Decimal("1.000")

        desc = (mapping.display_name if mapping and mapping.display_name else None) or str(line.get("description") or fuel_type)
        tax_rate = Decimal(str(mapping.tax_rate if mapping else (18.0 if is_pe else 0.0))).quantize(_CENT, rounding=ROUND_HALF_UP)
        unit = (mapping.unit_measure if mapping and mapping.unit_measure else ("GLL" if is_pe else "L"))
        prod_code = (mapping.product_code if mapping and mapping.product_code else fuel_type[:10])
        cabys = (mapping.cabys_code if mapping and mapping.cabys_code else "")
        tax_treatment = (mapping.tax_treatment if mapping and mapping.tax_treatment else "")

        divisor = Decimal("1") + (tax_rate / Decimal("100"))
        net_total = line_total / divisor
        net_unit = (net_total / qty).quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP)

        item_payload: dict[str, Any] = {
            "line_number": idx,
            "description": desc,
            "quantity": float(qty),
            "unit_measure": unit,
            "unit_price": float(net_unit),
            "tax_rate": float(tax_rate),
            "discount_amount": 0.0,
            "sku": prod_code,
        }
        if not is_pe:
            if cabys:
                item_payload["cabys_code"] = cabys
            if tax_treatment:
                item_payload["tax_treatment"] = tax_treatment
        items.append(item_payload)

    fiscal_data: dict[str, Any] = {}
    if isinstance(emitter_profile, dict):
        branch_id = (emitter_profile.get("branch") or {}).get("id")
        terminal_id = (emitter_profile.get("terminal") or {}).get("id")
        if branch_id is not None:
            fiscal_data["branch_id"] = branch_id
        if terminal_id is not None:
            fiscal_data["terminal_id"] = terminal_id
    cleaned_extras = sanitize_extra_fields(extra_fields)
    plate = (vehicle_plate or "").strip().upper() or _extract_plate_from_extra_fields(cleaned_extras)
    obs_text = format_observations(notes, cleaned_extras, vehicle_plate=plate, dispensed_at=dispensed_at)
    if obs_text:
        fiscal_data["notes"] = obs_text

    refs: list[dict[str, Any]] = []
    if isinstance(reference, list):
        refs = reference
    elif isinstance(reference, dict):
        refs = [reference]

    payload: dict[str, Any] = {
        "external_reference": idempotency_key,
        "document_type": v2_doc_type,
        "currency": currency or ("PEN" if is_pe else "CRC"),
        "condition_of_sale": condition_of_sale or "01",
        "payment_methods": [_infer_payment_code(payment_method, payment_label)],
        "credit_term_days": int(credit_days or 0),
        "receiver": rec_payload,
        "items": items,
        "references": refs,
        "fiscal_data": fiscal_data,
    }
    return payload
