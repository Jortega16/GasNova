"""Router de Gestión de Tarjetas y Flota (Prepago, Pospago/Crédito y Fidelidad)."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Path, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from ..database import get_db
from ..models import FleetCard, FleetCardTransaction

router = APIRouter(prefix="/fleet", tags=["fleet"])

VALID_CARD_TYPES = ("prepaid", "postpaid", "loyalty")
VALID_CARD_STATUSES = ("active", "suspended", "blocked")

_TYPE_PREFIX = {
    "prepaid": "PRE",
    "postpaid": "POS",
    "loyalty": "FID",
}


class FleetCardCreateRequest(BaseModel):
    card_code: Optional[str] = Field(default=None, max_length=64)
    rfid_tag: Optional[str] = Field(default=None, max_length=64)
    card_type: str = Field(default="prepaid")
    holder_name: str = Field(min_length=1, max_length=160)
    company_name: Optional[str] = Field(default="", max_length=160)
    identification: Optional[str] = Field(default="", max_length=30)
    email: Optional[str] = Field(default="", max_length=160)
    phone: Optional[str] = Field(default="", max_length=40)
    vehicle_plate: Optional[str] = Field(default="", max_length=32)
    allowed_fuels: Optional[list[str]] = None
    require_odometer: bool = False
    initial_balance: float = Field(default=0.0, ge=0.0)
    credit_limit: float = Field(default=0.0, ge=0.0)
    daily_limit: float = Field(default=0.0, ge=0.0)
    points_balance: int = Field(default=0, ge=0)
    points_rate: float = Field(default=1.0, ge=0.0)
    discount_pct: float = Field(default=0.0, ge=0.0, le=100.0)
    status: str = Field(default="active")
    notes: Optional[str] = Field(default="", max_length=500)


class FleetCardUpdateRequest(BaseModel):
    card_code: Optional[str] = Field(default=None, max_length=64)
    rfid_tag: Optional[str] = Field(default=None, max_length=64)
    holder_name: Optional[str] = Field(default=None, min_length=1, max_length=160)
    company_name: Optional[str] = Field(default=None, max_length=160)
    identification: Optional[str] = Field(default=None, max_length=30)
    email: Optional[str] = Field(default=None, max_length=160)
    phone: Optional[str] = Field(default=None, max_length=40)
    vehicle_plate: Optional[str] = Field(default=None, max_length=32)
    allowed_fuels: Optional[list[str]] = None
    require_odometer: Optional[bool] = None
    credit_limit: Optional[float] = Field(default=None, ge=0.0)
    daily_limit: Optional[float] = Field(default=None, ge=0.0)
    points_rate: Optional[float] = Field(default=None, ge=0.0)
    discount_pct: Optional[float] = Field(default=None, ge=0.0, le=100.0)
    status: Optional[str] = None
    notes: Optional[str] = Field(default=None, max_length=500)


class FleetTopupRequest(BaseModel):
    amount: float = Field(gt=0.0)
    reference: Optional[str] = Field(default="", max_length=120)
    notes: Optional[str] = Field(default="", max_length=300)
    operator_name: Optional[str] = Field(default="", max_length=100)
    shift_id: Optional[str] = Field(default=None, max_length=50)


class FleetRedeemPointsRequest(BaseModel):
    points: int = Field(gt=0)
    reference: Optional[str] = Field(default="", max_length=120)
    notes: Optional[str] = Field(default="", max_length=300)
    operator_name: Optional[str] = Field(default="", max_length=100)
    shift_id: Optional[str] = Field(default=None, max_length=50)


class FleetChargeRequest(BaseModel):
    amount: float = Field(gt=0.0)
    volume: float = Field(default=0.0, ge=0.0)
    fuel_types: Optional[list[str]] = None
    fuel_type: Optional[str] = None
    vehicle_plate: Optional[str] = Field(default="", max_length=32)
    odometer_km: Optional[str] = Field(default="", max_length=32)
    fiscal_document_id: Optional[int] = None
    shift_id: Optional[str] = Field(default=None, max_length=50)
    operator_name: Optional[str] = Field(default="", max_length=100)
    reference: Optional[str] = Field(default="", max_length=120)
    notes: Optional[str] = Field(default="", max_length=300)


def _today_spent_for_card(db: Session, card_id: int) -> float:
    today_start = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0)
    total = (
        db.query(func.coalesce(func.sum(FleetCardTransaction.amount), 0.0))
        .filter(
            FleetCardTransaction.card_id == card_id,
            FleetCardTransaction.tx_type == "charge",
            FleetCardTransaction.created_at >= today_start,
        )
        .scalar()
    )
    return float(total or 0.0)


def _generate_card_code(db: Session, card_type: str) -> str:
    prefix = _TYPE_PREFIX.get(card_type, "FLC")
    count = db.query(FleetCard).filter(FleetCard.card_type == card_type).count()
    seq = count + 1
    while True:
        candidate = f"{prefix}-{seq:04d}"
        if not db.query(FleetCard).filter(FleetCard.card_code == candidate).first():
            return candidate
        seq += 1


def _available_amount(card: FleetCard) -> float:
    if card.card_type == "prepaid":
        return round(max(0.0, float(card.balance or 0.0)), 2)
    if card.card_type == "postpaid":
        return round(max(0.0, float(card.credit_limit or 0.0) - float(card.credit_used or 0.0)), 2)
    return 0.0


def _serialize_card(card: FleetCard, *, today_spent: float = 0.0) -> dict[str, Any]:
    return {
        "id": card.id,
        "card_code": card.card_code,
        "rfid_tag": card.rfid_tag or "",
        "card_type": card.card_type,
        "holder_name": card.holder_name,
        "company_name": card.company_name or "",
        "identification": card.identification or "",
        "email": card.email or "",
        "phone": card.phone or "",
        "vehicle_plate": card.vehicle_plate or "",
        "allowed_fuels": list(card.allowed_fuels) if isinstance(card.allowed_fuels, list) and card.allowed_fuels else [],
        "require_odometer": bool(card.require_odometer),
        "balance": round(float(card.balance or 0.0), 2),
        "credit_limit": round(float(card.credit_limit or 0.0), 2),
        "credit_used": round(float(card.credit_used or 0.0), 2),
        "available_amount": _available_amount(card),
        "daily_limit": round(float(card.daily_limit or 0.0), 2),
        "today_spent": round(float(today_spent), 2),
        "points_balance": int(card.points_balance or 0),
        "points_rate": float(card.points_rate if card.points_rate is not None else 1.0),
        "discount_pct": float(card.discount_pct or 0.0),
        "status": card.status,
        "notes": card.notes or "",
        "last_used_at": card.last_used_at.isoformat() if card.last_used_at else None,
        "created_at": card.created_at.isoformat() if card.created_at else None,
        "updated_at": card.updated_at.isoformat() if card.updated_at else None,
    }


def _serialize_movement(mov: FleetCardTransaction, card: Optional[FleetCard] = None) -> dict[str, Any]:
    return {
        "id": mov.id,
        "card_id": mov.card_id,
        "card_code": card.card_code if card else "",
        "holder_name": card.holder_name if card else "",
        "card_type": card.card_type if card else "",
        "tx_type": mov.tx_type,
        "amount": round(float(mov.amount or 0.0), 2),
        "volume": round(float(mov.volume or 0.0), 3),
        "points_delta": int(mov.points_delta or 0),
        "balance_after": round(float(mov.balance_after or 0.0), 2),
        "points_after": int(mov.points_after or 0),
        "fuel_type": mov.fuel_type or "",
        "vehicle_plate": mov.vehicle_plate or "",
        "odometer_km": mov.odometer_km or "",
        "fiscal_document_id": mov.fiscal_document_id,
        "shift_id": mov.shift_id or "",
        "operator_name": mov.operator_name or "",
        "reference": mov.reference or "",
        "notes": mov.notes or "",
        "created_at": mov.created_at.isoformat() if mov.created_at else None,
    }


def _compute_stats(cards: list[FleetCard]) -> dict[str, Any]:
    return {
        "total": len(cards),
        "active": sum(1 for c in cards if c.status == "active"),
        "prepaid_count": sum(1 for c in cards if c.card_type == "prepaid"),
        "postpaid_count": sum(1 for c in cards if c.card_type == "postpaid"),
        "loyalty_count": sum(1 for c in cards if c.card_type == "loyalty"),
        "total_prepaid_balance": round(sum(float(c.balance or 0.0) for c in cards if c.card_type == "prepaid"), 2),
        "total_postpaid_used": round(sum(float(c.credit_used or 0.0) for c in cards if c.card_type == "postpaid"), 2),
        "total_postpaid_limit": round(sum(float(c.credit_limit or 0.0) for c in cards if c.card_type == "postpaid"), 2),
        "total_points": int(sum(int(c.points_balance or 0) for c in cards if c.card_type == "loyalty")),
    }


@router.get("/cards", response_model=dict, summary="Listar tarjetas de flota y fidelidad")
def list_fleet_cards(
    card_type: Optional[str] = Query(default=None),
    status: Optional[str] = Query(default=None),
    search: Optional[str] = Query(default=None),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    all_cards = db.query(FleetCard).order_by(FleetCard.created_at.desc(), FleetCard.id.desc()).all()
    stats = _compute_stats(all_cards)

    q = db.query(FleetCard)
    if card_type and card_type in VALID_CARD_TYPES:
        q = q.filter(FleetCard.card_type == card_type)
    if status and status in VALID_CARD_STATUSES:
        q = q.filter(FleetCard.status == status)
    if search and search.strip():
        like = f"%{search.strip()}%"
        q = q.filter(
            or_(
                FleetCard.card_code.ilike(like),
                FleetCard.rfid_tag.ilike(like),
                FleetCard.holder_name.ilike(like),
                FleetCard.company_name.ilike(like),
                FleetCard.vehicle_plate.ilike(like),
                FleetCard.identification.ilike(like),
            )
        )
    filtered = q.order_by(FleetCard.created_at.desc(), FleetCard.id.desc()).all()
    data = [_serialize_card(c, today_spent=_today_spent_for_card(db, c.id)) for c in filtered]
    return {"ok": True, "data": data, "stats": stats}


@router.get("/cards/lookup", response_model=dict, summary="Búsqueda rápida de tarjeta para pista / POS")
def lookup_fleet_cards(
    q: str = Query(..., min_length=1),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    clean = q.strip()
    upper = clean.upper()
    like = f"%{clean}%"
    matches = (
        db.query(FleetCard)
        .filter(
            or_(
                FleetCard.card_code.ilike(like),
                FleetCard.rfid_tag.ilike(like),
                FleetCard.vehicle_plate.ilike(like),
                FleetCard.identification.ilike(like),
                FleetCard.holder_name.ilike(like),
                FleetCard.company_name.ilike(like),
            )
        )
        .order_by(FleetCard.status.asc(), FleetCard.holder_name.asc())
        .limit(12)
        .all()
    )
    serialized = [_serialize_card(c, today_spent=_today_spent_for_card(db, c.id)) for c in matches]
    exact = next(
        (
            item
            for item in serialized
            if item["card_code"].upper() == upper
            or (item["rfid_tag"] and item["rfid_tag"].upper() == upper)
            or (item["vehicle_plate"] and item["vehicle_plate"].upper() == upper)
        ),
        None,
    )
    return {"ok": True, "exact": exact, "matches": serialized}


@router.post("/cards", response_model=dict, summary="Registrar nueva tarjeta de flota o fidelidad")
def create_fleet_card(req: FleetCardCreateRequest, db: Session = Depends(get_db)) -> dict[str, Any]:
    ctype = req.card_type.strip().lower()
    if ctype not in VALID_CARD_TYPES:
        raise HTTPException(status_code=422, detail="card_type debe ser 'prepaid', 'postpaid' o 'loyalty'.")

    cstatus = req.status.strip().lower()
    if cstatus not in VALID_CARD_STATUSES:
        raise HTTPException(status_code=422, detail="status debe ser 'active', 'suspended' o 'blocked'.")

    code = (req.card_code or "").strip().upper() or _generate_card_code(db, ctype)
    if db.query(FleetCard).filter(FleetCard.card_code == code).first():
        raise HTTPException(status_code=409, detail=f"Ya existe una tarjeta con el código {code}.")

    clean_fuels = [f.strip() for f in (req.allowed_fuels or []) if f and f.strip()] or None
    initial_bal = float(req.initial_balance) if ctype == "prepaid" else 0.0
    credit_lim = float(req.credit_limit) if ctype == "postpaid" else 0.0
    pts_bal = int(req.points_balance) if ctype == "loyalty" else 0

    card = FleetCard(
        card_code=code,
        rfid_tag=(req.rfid_tag or "").strip().upper() or None,
        card_type=ctype,
        holder_name=req.holder_name.strip(),
        company_name=(req.company_name or "").strip() or None,
        identification=(req.identification or "").strip() or None,
        email=(req.email or "").strip() or None,
        phone=(req.phone or "").strip() or None,
        vehicle_plate=(req.vehicle_plate or "").strip().upper() or None,
        allowed_fuels=clean_fuels,
        require_odometer=bool(req.require_odometer),
        balance=round(initial_bal, 2),
        credit_limit=round(credit_lim, 2),
        credit_used=0.0,
        daily_limit=round(float(req.daily_limit or 0.0), 2),
        points_balance=pts_bal,
        points_rate=float(req.points_rate if req.points_rate is not None else 1.0),
        discount_pct=round(float(req.discount_pct or 0.0), 2),
        status=cstatus,
        notes=(req.notes or "").strip() or None,
    )
    db.add(card)
    db.flush()

    if ctype == "prepaid" and initial_bal > 0:
        db.add(
            FleetCardTransaction(
                card_id=card.id,
                tx_type="topup",
                amount=round(initial_bal, 2),
                balance_after=round(initial_bal, 2),
                points_after=pts_bal,
                reference="APERTURA",
                notes="Saldo inicial al registrar tarjeta prepago",
            )
        )
    elif ctype == "loyalty" and pts_bal > 0:
        db.add(
            FleetCardTransaction(
                card_id=card.id,
                tx_type="adjustment",
                points_delta=pts_bal,
                balance_after=0.0,
                points_after=pts_bal,
                reference="APERTURA",
                notes="Puntos iniciales al registrar tarjeta de fidelidad",
            )
        )

    db.commit()
    db.refresh(card)
    return {"ok": True, "data": _serialize_card(card, today_spent=0.0)}


@router.put("/cards/{card_id}", response_model=dict, summary="Actualizar tarjeta de flota o fidelidad")
def update_fleet_card(
    req: FleetCardUpdateRequest,
    card_id: int = Path(..., ge=1),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    card = db.query(FleetCard).filter(FleetCard.id == card_id).first()
    if not card:
        raise HTTPException(status_code=404, detail="Tarjeta no encontrada.")

    if req.card_code is not None:
        new_code = req.card_code.strip().upper()
        if not new_code:
            raise HTTPException(status_code=422, detail="El código de tarjeta no puede quedar vacío.")
        dup = db.query(FleetCard).filter(FleetCard.card_code == new_code, FleetCard.id != card.id).first()
        if dup:
            raise HTTPException(status_code=409, detail=f"El código {new_code} ya está en uso.")
        card.card_code = new_code
    if req.rfid_tag is not None:
        card.rfid_tag = req.rfid_tag.strip().upper() or None
    if req.holder_name is not None:
        card.holder_name = req.holder_name.strip()
    if req.company_name is not None:
        card.company_name = req.company_name.strip() or None
    if req.identification is not None:
        card.identification = req.identification.strip() or None
    if req.email is not None:
        card.email = req.email.strip() or None
    if req.phone is not None:
        card.phone = req.phone.strip() or None
    if req.vehicle_plate is not None:
        card.vehicle_plate = req.vehicle_plate.strip().upper() or None
    if req.allowed_fuels is not None:
        card.allowed_fuels = [f.strip() for f in req.allowed_fuels if f and f.strip()] or None
    if req.require_odometer is not None:
        card.require_odometer = bool(req.require_odometer)
    if req.credit_limit is not None:
        card.credit_limit = round(float(req.credit_limit), 2)
    if req.daily_limit is not None:
        card.daily_limit = round(float(req.daily_limit), 2)
    if req.points_rate is not None:
        card.points_rate = float(req.points_rate)
    if req.discount_pct is not None:
        card.discount_pct = round(float(req.discount_pct), 2)
    if req.status is not None:
        st = req.status.strip().lower()
        if st not in VALID_CARD_STATUSES:
            raise HTTPException(status_code=422, detail="status inválido.")
        card.status = st
    if req.notes is not None:
        card.notes = req.notes.strip() or None

    db.commit()
    db.refresh(card)
    return {"ok": True, "data": _serialize_card(card, today_spent=_today_spent_for_card(db, card.id))}


@router.delete("/cards/{card_id}", response_model=dict, summary="Eliminar o bloquear tarjeta")
def delete_fleet_card(
    card_id: int = Path(..., ge=1),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    card = db.query(FleetCard).filter(FleetCard.id == card_id).first()
    if not card:
        raise HTTPException(status_code=404, detail="Tarjeta no encontrada.")

    has_movs = db.query(FleetCardTransaction.id).filter(FleetCardTransaction.card_id == card.id).first()
    if has_movs:
        card.status = "blocked"
        db.commit()
        return {
            "ok": True,
            "action": "blocked",
            "message": "La tarjeta tiene historial de movimientos; se marcó como bloqueada para preservar la auditoría.",
            "data": _serialize_card(card, today_spent=_today_spent_for_card(db, card.id)),
        }

    db.delete(card)
    db.commit()
    return {"ok": True, "action": "deleted", "message": "Tarjeta eliminada."}


@router.post("/cards/{card_id}/topup", response_model=dict, summary="Recarga Prepago o Abono Pospago")
def topup_or_pay_fleet_card(
    req: FleetTopupRequest,
    card_id: int = Path(..., ge=1),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    card = db.query(FleetCard).filter(FleetCard.id == card_id).first()
    if not card:
        raise HTTPException(status_code=404, detail="Tarjeta no encontrada.")

    if card.card_type == "loyalty":
        raise HTTPException(status_code=422, detail="Las tarjetas de fidelidad no usan recarga de saldo.")

    amount = round(float(req.amount), 2)
    if card.card_type == "prepaid":
        card.balance = round(float(card.balance or 0.0) + amount, 2)
        tx_type = "topup"
        bal_after = card.balance
        default_note = "Recarga de saldo prepago"
    else:
        card.credit_used = round(max(0.0, float(card.credit_used or 0.0) - amount), 2)
        tx_type = "payment"
        bal_after = _available_amount(card)
        default_note = "Abono a cuenta pospago"

    mov = FleetCardTransaction(
        card_id=card.id,
        tx_type=tx_type,
        amount=amount,
        balance_after=bal_after,
        points_after=int(card.points_balance or 0),
        shift_id=req.shift_id,
        operator_name=(req.operator_name or "").strip() or None,
        reference=(req.reference or "").strip() or None,
        notes=(req.notes or "").strip() or default_note,
    )
    db.add(mov)
    db.commit()
    db.refresh(card)
    db.refresh(mov)
    return {
        "ok": True,
        "data": {
            "card": _serialize_card(card, today_spent=_today_spent_for_card(db, card.id)),
            "movement": _serialize_movement(mov, card),
        },
    }


@router.post("/cards/{card_id}/redeem-points", response_model=dict, summary="Canjear puntos de fidelidad")
def redeem_fleet_points(
    req: FleetRedeemPointsRequest,
    card_id: int = Path(..., ge=1),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    card = db.query(FleetCard).filter(FleetCard.id == card_id).first()
    if not card:
        raise HTTPException(status_code=404, detail="Tarjeta no encontrada.")
    if card.card_type != "loyalty":
        raise HTTPException(status_code=422, detail="Solo las tarjetas de fidelidad permiten canje de puntos.")
    if card.status != "active":
        raise HTTPException(status_code=422, detail=f"La tarjeta está {card.status} y no permite canjes.")
    if int(card.points_balance or 0) < req.points:
        raise HTTPException(
            status_code=422,
            detail=f"Puntos insuficientes: disponibles {int(card.points_balance or 0)} pts.",
        )

    card.points_balance = int(card.points_balance or 0) - int(req.points)
    card.last_used_at = datetime.now()
    mov = FleetCardTransaction(
        card_id=card.id,
        tx_type="points_redeem",
        points_delta=-int(req.points),
        balance_after=0.0,
        points_after=card.points_balance,
        shift_id=req.shift_id,
        operator_name=(req.operator_name or "").strip() or None,
        reference=(req.reference or "").strip() or None,
        notes=(req.notes or "").strip() or "Canje de puntos",
    )
    db.add(mov)
    db.commit()
    db.refresh(card)
    db.refresh(mov)
    return {
        "ok": True,
        "data": {
            "card": _serialize_card(card, today_spent=_today_spent_for_card(db, card.id)),
            "movement": _serialize_movement(mov, card),
        },
    }


@router.post("/cards/{card_id}/charge", response_model=dict, summary="Registrar consumo o acumulación desde POS")
def charge_fleet_card(
    req: FleetChargeRequest,
    card_id: int = Path(..., ge=1),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    card = db.query(FleetCard).filter(FleetCard.id == card_id).first()
    if not card:
        raise HTTPException(status_code=404, detail="Tarjeta no encontrada.")
    if card.status != "active":
        raise HTTPException(status_code=422, detail=f"Tarjeta {card.card_code} no está activa ({card.status}).")

    requested_fuels = [f.strip() for f in (req.fuel_types or []) if f and f.strip()]
    if req.fuel_type and req.fuel_type.strip() and req.fuel_type.strip() not in requested_fuels:
        requested_fuels.append(req.fuel_type.strip())

    allowed = list(card.allowed_fuels) if isinstance(card.allowed_fuels, list) and card.allowed_fuels else []
    if allowed and requested_fuels:
        allowed_low = {a.lower() for a in allowed}
        disallowed = [f for f in requested_fuels if f.lower() not in allowed_low]
        if disallowed:
            raise HTTPException(
                status_code=422,
                detail=f"Combustible no permitido para tarjeta {card.card_code}: {', '.join(disallowed)}.",
            )

    amount = round(float(req.amount), 2)
    volume = round(float(req.volume or 0.0), 3)
    today_spent = _today_spent_for_card(db, card.id)

    if card.card_type in ("prepaid", "postpaid") and float(card.daily_limit or 0.0) > 0:
        if today_spent + amount > float(card.daily_limit) + 0.009:
            raise HTTPException(
                status_code=422,
                detail=(
                    f"Excede el límite diario de {card.card_code} "
                    f"(consumido hoy: {today_spent:.2f} / tope: {float(card.daily_limit):.2f})."
                ),
            )

    points_earned = 0
    if card.card_type == "prepaid":
        bal = float(card.balance or 0.0)
        if bal + 0.009 < amount:
            raise HTTPException(
                status_code=422,
                detail=f"Saldo prepago insuficiente en {card.card_code}: disponible {bal:.2f}, requerido {amount:.2f}.",
            )
        card.balance = round(max(0.0, bal - amount), 2)
        tx_type = "charge"
        bal_after = card.balance
        default_note = "Consumo POS con tarjeta prepago"
    elif card.card_type == "postpaid":
        avail = _available_amount(card)
        if avail + 0.009 < amount:
            raise HTTPException(
                status_code=422,
                detail=f"Crédito pospago insuficiente en {card.card_code}: disponible {avail:.2f}, requerido {amount:.2f}.",
            )
        card.credit_used = round(float(card.credit_used or 0.0) + amount, 2)
        tx_type = "charge"
        bal_after = _available_amount(card)
        default_note = "Consumo POS a crédito flota"
    else:
        rate = float(card.points_rate if card.points_rate is not None else 1.0)
        if volume > 0 and rate > 0:
            points_earned = max(1, int(round(volume * rate)))
        elif amount > 0:
            points_earned = max(1, int(round(amount / 100.0)))
        card.points_balance = int(card.points_balance or 0) + points_earned
        tx_type = "points_earn"
        bal_after = 0.0
        default_note = f"Acumulación de {points_earned} pts en POS"

    card.last_used_at = datetime.now()
    mov = FleetCardTransaction(
        card_id=card.id,
        tx_type=tx_type,
        amount=amount,
        volume=volume,
        points_delta=points_earned,
        balance_after=bal_after,
        points_after=int(card.points_balance or 0),
        fuel_type=", ".join(requested_fuels) or None,
        vehicle_plate=(req.vehicle_plate or card.vehicle_plate or "").strip().upper() or None,
        odometer_km=(req.odometer_km or "").strip() or None,
        fiscal_document_id=req.fiscal_document_id,
        shift_id=req.shift_id,
        operator_name=(req.operator_name or "").strip() or None,
        reference=(req.reference or "").strip() or None,
        notes=(req.notes or "").strip() or default_note,
    )
    db.add(mov)
    db.commit()
    db.refresh(card)
    db.refresh(mov)
    return {
        "ok": True,
        "data": {
            "card": _serialize_card(card, today_spent=_today_spent_for_card(db, card.id)),
            "movement": _serialize_movement(mov, card),
            "points_earned": points_earned,
        },
    }


@router.get("/movements", response_model=dict, summary="Historial de movimientos de tarjetas")
def list_fleet_movements(
    card_id: Optional[int] = Query(default=None),
    tx_type: Optional[str] = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    db: Session = Depends(get_db),
) -> dict[str, Any]:
    q = db.query(FleetCardTransaction)
    if card_id is not None:
        q = q.filter(FleetCardTransaction.card_id == card_id)
    if tx_type:
        q = q.filter(FleetCardTransaction.tx_type == tx_type)
    movs = q.order_by(FleetCardTransaction.created_at.desc(), FleetCardTransaction.id.desc()).limit(limit).all()

    card_ids = {m.card_id for m in movs}
    card_map = (
        {c.id: c for c in db.query(FleetCard).filter(FleetCard.id.in_(card_ids)).all()}
        if card_ids
        else {}
    )
    return {
        "ok": True,
        "data": [_serialize_movement(m, card_map.get(m.card_id)) for m in movs],
    }
