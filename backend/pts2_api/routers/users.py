"""User and operator management router."""

from __future__ import annotations

import os
import uuid
import logging
from typing import List

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.orm import Session

from ..database import get_db
from ..models import User
from ..schemas import (
    AdminChangePinRequest,
    CommandResponse,
    LoginRequest,
    SelfChangePinRequest,
    UserCreate,
    UserResponse,
    UserUpdate,
)
from ..security import hash_pin, verify_pin, create_session_token

logger = logging.getLogger("pts2_api.routers.users")

router = APIRouter(prefix="/users", tags=["users"])


def _serialize_user(user: User) -> dict:
    """Serialize a User ORM instance into a safe public response dict."""
    return UserResponse(
        id=user.id,
        username=user.username,
        name=user.name,
        role=user.role,
        avatar=user.avatar,
        status=user.status,
        must_change_pin=bool(user.must_change_pin),
    ).model_dump()


def _require_admin_or_manager(req: Request) -> None:
    """Ensure caller has Admin or Manager role when auth middleware is enabled."""
    if not getattr(req.app.state, "auth_enabled", False):
        return
    claims = getattr(req.state, "user", None)
    if not claims or claims.get("role") not in ("Admin", "Manager"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Solo Administrador o Gerente puede gestionar usuarios y contraseñas",
        )


def seed_initial_users_if_empty(db: Session) -> None:
    """Prepopulate with default users if the table is empty.

    PINs are read from environment variables so they can be changed before
    deploying to production without touching source code.
    """
    if db.query(User).count() > 0:
        return

    admin_pin = os.getenv("SEED_ADMIN_PIN", "1234")
    manager_pin = os.getenv("SEED_MANAGER_PIN", "0000")
    supervisor_pin = os.getenv("SEED_SUPERVISOR_PIN", "5555")
    operator_pin = os.getenv("SEED_OPERATOR_PIN", "1111")

    initial_users = [
        User(
            id="U-01", name="Administrador GasNova", username="admin",
            role="Admin", avatar="🛡️",
            pin=hash_pin(admin_pin), status="Active", must_change_pin=False,
        ),
        User(
            id="U-02", name="John Doe", username="jdoe",
            role="Manager", avatar="👨‍💼",
            pin=hash_pin(manager_pin), status="Active", must_change_pin=False,
        ),
        User(
            id="U-03", name="Isabel Gómez", username="isabel",
            role="Supervisor", avatar="👩‍🔬",
            pin=hash_pin(supervisor_pin), status="Active", must_change_pin=False,
        ),
        User(
            id="U-04", name="Carlos Ruiz", username="carlos",
            role="Operator", avatar="👨‍🔧",
            pin=hash_pin(operator_pin), status="Active", must_change_pin=False,
        ),
    ]
    db.add_all(initial_users)
    db.commit()
    logger.info("Seeded %d initial users", len(initial_users))


@router.get("", response_model=CommandResponse, summary="List all operators")
def list_users(db: Session = Depends(get_db)) -> CommandResponse:
    """List all registered station operators."""
    seed_initial_users_if_empty(db)
    users = db.query(User).all()
    serialized = [_serialize_user(u) for u in users]
    return CommandResponse(data=serialized)


@router.post("", response_model=CommandResponse, summary="Create a new operator")
def create_user(
    request: UserCreate, req: Request, db: Session = Depends(get_db)
) -> CommandResponse:
    """Create a new operator profile."""
    _require_admin_or_manager(req)
    existing = db.query(User).filter(User.username == request.username).first()
    if existing:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="El nombre de usuario ya existe",
        )

    new_id = f"U-{str(uuid.uuid4())[:8].upper()}"
    user = User(
        id=new_id,
        username=request.username,
        name=request.name,
        role=request.role,
        avatar=request.avatar,
        pin=hash_pin(request.pin),
        status=request.status,
        must_change_pin=bool(request.must_change_pin),
    )
    db.add(user)
    db.commit()
    db.refresh(user)

    return CommandResponse(data=_serialize_user(user))


@router.post(
    "/me/change-pin",
    response_model=CommandResponse,
    summary="Change authenticated user's own PIN",
)
def self_change_pin(
    request: SelfChangePinRequest, req: Request, db: Session = Depends(get_db)
) -> CommandResponse:
    """Allow an authenticated operator to change their own PIN and clear must_change_pin."""
    if getattr(req.app.state, "auth_enabled", False):
        claims = getattr(req.state, "user", None)
        username = claims.get("username") if claims else None
        if not username:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Sesión no válida para cambiar el PIN",
            )
    else:
        username = (getattr(req.state, "user", None) or {}).get("username") or request.username

    if not username:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No se pudo identificar el usuario actual",
        )

    user = db.query(User).filter(User.username == username).first()
    if not user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Usuario no encontrado",
        )

    if not verify_pin(request.current_pin, user.pin):
        # 400 (no 401) para no invalidar la sesión activa si el usuario se equivoca al teclear
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="El PIN actual es incorrecto",
        )

    if request.new_pin == request.current_pin:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="El nuevo PIN debe ser diferente al PIN actual",
        )

    user.pin = hash_pin(request.new_pin)
    user.must_change_pin = False
    db.commit()
    db.refresh(user)

    data = _serialize_user(user)
    secret = getattr(req.app.state, "api_token_secret", None)
    if secret:
        data["token"] = create_session_token(user.username, user.role, secret)
    return CommandResponse(data=data)


@router.put("/{user_id}", response_model=CommandResponse, summary="Update operator profile")
def update_user(
    user_id: str, request: UserUpdate, req: Request, db: Session = Depends(get_db)
) -> CommandResponse:
    """Update operator fields, optionally updating PIN and must_change_pin flag."""
    _require_admin_or_manager(req)
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Usuario no encontrado",
        )

    if request.name is not None:
        user.name = request.name
    if request.role is not None:
        user.role = request.role
    if request.avatar is not None:
        user.avatar = request.avatar
    if request.status is not None:
        user.status = request.status
    if request.must_change_pin is not None:
        user.must_change_pin = bool(request.must_change_pin)
    if request.pin is not None:
        user.pin = hash_pin(request.pin)

    db.commit()
    db.refresh(user)
    return CommandResponse(data=_serialize_user(user))


@router.post(
    "/{user_id}/change-pin",
    response_model=CommandResponse,
    summary="Admin reset operator PIN",
)
def admin_change_user_pin(
    user_id: str,
    request: AdminChangePinRequest,
    req: Request,
    db: Session = Depends(get_db),
) -> CommandResponse:
    """Set a new PIN for an operator and optionally require change on next login."""
    _require_admin_or_manager(req)
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Usuario no encontrado",
        )

    user.pin = hash_pin(request.new_pin)
    user.must_change_pin = bool(request.must_change_pin)
    db.commit()
    db.refresh(user)
    return CommandResponse(data=_serialize_user(user))


@router.delete("/{user_id}", response_model=CommandResponse, summary="Delete operator")
def delete_user(
    user_id: str, req: Request, db: Session = Depends(get_db)
) -> CommandResponse:
    """Delete an operator profile by ID."""
    _require_admin_or_manager(req)
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Usuario no encontrado",
        )
    db.delete(user)
    db.commit()
    return CommandResponse(data={"deleted": True, "id": user_id})


@router.post(
    "/login", response_model=CommandResponse, summary="Verify PIN authentication"
)
def verify_pin_endpoint(
    request: LoginRequest, req: Request, db: Session = Depends(get_db)
) -> CommandResponse:
    """Verify operator PIN and issue a session token for the API."""
    user = db.query(User).filter(User.username == request.username).first()
    if not user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Usuario no encontrado",
        )

    if not verify_pin(request.pin, user.pin):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Código PIN de acceso incorrecto",
        )

    data = _serialize_user(user)

    # Token de sesión para el middleware de autenticación de la API
    secret = getattr(req.app.state, "api_token_secret", None)
    if secret:
        data["token"] = create_session_token(user.username, user.role, secret)

    return CommandResponse(data=data)
