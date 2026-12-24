"""Pump endpoints for POS integrations."""

from __future__ import annotations

import threading
from typing import Any

from fastapi import APIRouter, Depends, Path, Query, HTTPException, Request, status
from pydantic import BaseModel, Field

from pts2_sdk import PTS2Client

from ..dependencies import get_pts2_client
from sqlalchemy.orm import Session
from ..database import get_db
from ..live_state import live_state
from ..models import PumpTransaction, Shift, PumpConfiguration, PendingTransaction
from ..schemas import (
    AuthorizeRequest,
    CommandResponse,
    SetPricesRequest,
    PostpayAuthorizeRequest,
    TransactionCreate,
    PumpAuthorizeBody,
    PumpActionBody,
    PumpStatusItem,
    PumpsStatusAllResponse,
    PendingTransactionCreate,
    PendingTransactionProcess,
)
from ..transaction_store import (
    complete_pending_transaction,
    serialize_completed_transaction,
    serialize_pending_transaction,
    upsert_pending_transaction,
)
from ..volume_utils import derive_volume, is_zero_sale, resolve_unit_price

router = APIRouter(prefix="/pumps", tags=["pumps"])

# Número de bombas a consultar (se puede configurar en settings más adelante)
_DEFAULT_PUMP_COUNT = 25
_MAX_DISPENSER_COUNT = 50

# Serializa capture_pending_transaction_from_pts() por bomba: el controlador
# PTS-2 (servidor HTTP embebido) se satura cuando le llegan varias
# GetTransactionInformation simultáneas para la misma bomba — múltiples
# pestañas/clientes del dashboard disparan su propia captura al detectar el
# mismo fin de despacho, y cada una golpea al PTS-2 por su cuenta. El
# controlador responde con timeouts/reintentos de varios segundos cada uno,
# retrasando el guardado real de la venta hasta 30-40s. Con este lock, si ya
# hay una captura en curso para esa bomba, las peticiones concurrentes no
# repiten la llamada al PTS-2 — esperan a que termine y comparten el mismo
# resultado, así solo una request golpea el equipo físico a la vez.
_capture_locks: dict[int, threading.Lock] = {}
_capture_locks_guard = threading.Lock()


def _require_role(request: Request, roles: tuple[str, ...]) -> None:
    if not getattr(request.app.state, "auth_enabled", False):
        return
    role = getattr(request.state, "user", {}).get("role")
    if role not in roles:
        raise HTTPException(status_code=403, detail="No autorizado para esta operación")


def _get_capture_lock(pump_id: int) -> threading.Lock:
    with _capture_locks_guard:
        lock = _capture_locks.get(pump_id)
        if lock is None:
            lock = threading.Lock()
            _capture_locks[pump_id] = lock
        return lock


def _close(client: PTS2Client) -> None:
    # `client` es el singleton compartido (`app.state.pts2_client`): cerrarlo
    # aquí destruye el pool keep-alive TCP de `requests.Session` en cada
    # request. Solo se cierra en shutdown (main.py) y refresh_pts2_client().
    pass


@router.get(
    "/status-all",
    response_model=PumpsStatusAllResponse,
    summary="Estado de todas las bombas",
    description="Consulta el estado real de todas las bombas configuradas al PTS-2 en una sola operación para polling del dashboard.",
)
def get_all_pumps_status(
    pump_count: int = _DEFAULT_PUMP_COUNT,
    client: PTS2Client = Depends(get_pts2_client),
    db: Session = Depends(get_db),
) -> PumpsStatusAllResponse:
    """Consulta PumpGetStatus para todas las bombas y devuelve la lista de estados mapeados."""
    from pts2_sdk.models.packets import Packet

    # Build multi-packet request for all pumps at once
    packets = [
        Packet.command("PumpGetStatus", data={"Pump": pump_id}, packet_id=pump_id)
        for pump_id in range(1, pump_count + 1)
    ]

    results: list[PumpStatusItem] = []

    try:
        response = client.send(packets)
        packet_map = {p.id: p for p in response.packets}
    except Exception as exc:
        # If the whole request fails, return all pumps as offline
        return PumpsStatusAllResponse(
            pumps=[
                PumpStatusItem(
                    pump=pump_id,
                    status_type="PumpOfflineStatus",
                    error=str(exc),
                )
                for pump_id in range(1, pump_count + 1)
            ]
        )

    for pump_id in range(1, pump_count + 1):
        packet = packet_map.get(pump_id)
        if packet is None:
            results.append(PumpStatusItem(pump=pump_id, status_type="PumpOfflineStatus", error="No response"))
            continue

        data = packet.data or {}
        status_type = packet.type or "PumpOfflineStatus"

        # Extract prices: NozzlePrices is a list, active nozzle price is NozzlePrices[nozzle-1]
        # Importante: Nozzle=0 significa manguera colgada — no usar `or` (0 es falsy).
        nozzle_prices: list[float] | None = data.get("NozzlePrices")
        raw_nozzle = data.get("Nozzle")
        if raw_nozzle is None:
            raw_nozzle = data.get("NozzleUp")
        try:
            active_nozzle = int(raw_nozzle) if raw_nozzle is not None else None
        except (TypeError, ValueError):
            active_nozzle = None
        if active_nozzle is not None and active_nozzle < 0:
            active_nozzle = 0
        active_price: float | None = None
        if nozzle_prices and active_nozzle and isinstance(active_nozzle, int):
            idx = active_nozzle - 1
            if 0 <= idx < len(nozzle_prices):
                active_price = nozzle_prices[idx] or None

        # Este sondeo ya trae todo lo que necesita el dashboard — se cachea
        # aquí para que endpoints puntuales (p. ej. /pumps/{id}/prices) o el
        # snapshot unificado /live/state no repitan un round-trip al PTS-2.
        live_state.update_pump(
            pump_id,
            status_type=status_type,
            nozzle=active_nozzle,
            nozzle_prices=nozzle_prices,
            volume=data.get("Volume"),
            amount=data.get("Amount"),
            transaction=data.get("Transaction"),
            fuel_grade_id=data.get("FuelGradeId"),
            fuel_grade_name=data.get("FuelGradeName"),
            price=active_price,
            last_volume=data.get("LastVolume"),
            last_amount=data.get("LastAmount"),
            last_transaction=data.get("LastTransaction"),
            from_push=False,
        )

        from ..ingestion import factor, unit_for
        unit = unit_for(db, pump_id)
        conversion = factor(unit) if unit else None
        results.append(PumpStatusItem(
            native_unit=unit,
            pump=pump_id,
            status_type=status_type,
            nozzle=active_nozzle,
            fuel_grade_id=data.get("FuelGradeId"),
            fuel_grade_name=data.get("FuelGradeName"),
            volume=data.get("Volume", 0) * conversion if conversion and data.get("Volume") is not None else None,
            amount=data.get("Amount"),
            price=active_price / conversion if conversion and active_price is not None else None,
            transaction=data.get("Transaction"),
            nozzle_prices=[v / conversion for v in nozzle_prices] if conversion and nozzle_prices else None,
            last_volume=data.get("LastVolume", 0) * conversion if conversion and data.get("LastVolume") is not None else None,
            last_amount=data.get("LastAmount"),
            last_transaction=data.get("LastTransaction"),
        ))

    return PumpsStatusAllResponse(pumps=results)


@router.get(
    "/{pump_id}/status",
    response_model=CommandResponse,
    summary="Estado de bomba",
    description="Devuelve el estado actual del surtidor especificado por pump_id.",
)
def get_status(
    pump_id: int = Path(ge=1, description="ID del surtidor para consultar el estado."),
    client: PTS2Client = Depends(get_pts2_client),
) -> CommandResponse:
    """Obtiene el estado actual de la bomba del PTS-2."""
    try:
        return CommandResponse(data=client.pumps.get_status(pump_id).model_dump(by_alias=True, exclude_none=True))
    finally:
        _close(client)


@router.post(
    "/{pump_id}/authorize",
    response_model=CommandResponse,
    summary="Autorizar bomba",
    description="Autoriza una venta en el surtidor indicado usando monto, volumen o autorización libre.",
)
def authorize(
    request: AuthorizeRequest,
    req: Request,
    pump_id: int = Path(ge=1, description="ID del surtidor que se va a autorizar."),
    client: PTS2Client = Depends(get_pts2_client),
    db: Session = Depends(get_db),
) -> CommandResponse:
    """Envía una solicitud PumpAuthorize al PTS-2 con todos los campos del protocolo jsonPTS."""
    # Captura el turno activo en el momento de la autorización.
    # Se almacena en app.state para que el WebSocket y el endpoint de captura
    # lo usen al crear el pending_transaction, evitando que un cambio de turno
    # durante el despacho asigne la venta al turno incorrecto.
    from ..transaction_store import get_active_shift_id
    shift_at_auth = request.shift_id or get_active_shift_id(db)
    if shift_at_auth:
        auth_shifts: dict[int, str] = getattr(req.app.state, "pump_auth_shifts", {})
        auth_shifts[pump_id] = shift_at_auth
        req.app.state.pump_auth_shifts = auth_shifts

    try:
        pts_data: dict[str, Any] = {"Pump": pump_id}
        if request.nozzle is not None:
            pts_data["Nozzle"] = request.nozzle
        if request.type is not None:
            pts_data["Type"] = request.type
        if request.dose is not None:
            pts_data["Dose"] = request.dose
            if request.type == "Volume":
                from ..ingestion import factor, unit_for
                pts_data["Dose"] /= factor(unit_for(db, pump_id))
        if request.price is not None:
            from ..ingestion import factor, unit_for
            pts_data["Price"] = request.price * factor(unit_for(db, pump_id))
        if request.tag is not None:
            pts_data["Tag"] = request.tag
        if request.auto_close_transaction:
            pts_data["AutoCloseTransaction"] = True

        if not request.type and not request.dose:
            data = client.pumps.authorize_free(pump_id, nozzle=request.nozzle)
        else:
            data = client.request_data("PumpAuthorize", pts_data)
        try:
            from ..ingestion import remember_authorization
            remember_authorization(db, client, pump_id, shift_at_auth)
        except Exception:
            db.rollback()
        # Recién aquí, con el PTS-2 confirmando que aceptó — reiniciar el
        # fill_cycle antes (como estaba) borraba el fill_seen/peak_volume ya
        # acumulados de un despacho REAL en curso cada vez que un intento
        # duplicado (p.ej. el doble-invoke de React StrictMode) llegaba a
        # mitad del despacho y el PTS-2 lo rechazaba (Code 40, PUMP_BUSY):
        # el rechazo igual pasaba por este reset antes de saber que había
        # fallado, dejando cada venta real marcada luego como "sin despacho
        # real" en UploadPumpTransaction.
        live_state.reset_fill_cycle(pump_id)
        return CommandResponse(data=data)
    finally:
        _close(client)


@router.post(
    "/{pump_id}/stop",
    response_model=CommandResponse,
    summary="Detener bomba",
    description="Detiene inmediatamente la bomba indicada por pump_id.",
)
def stop(
    pump_id: int = Path(ge=1, description="ID del surtidor que se detendrá."),
    client: PTS2Client = Depends(get_pts2_client),
) -> CommandResponse:
    """Detiene la operación de la bomba especificada."""
    try:
        return CommandResponse(data=client.pumps.stop(pump_id))
    finally:
        _close(client)


@router.post(
    "/{pump_id}/emergency-stop",
    response_model=CommandResponse,
    summary="Paro de emergencia",
    description="Ejecuta el paro de emergencia del surtidor indicado.",
)
def emergency_stop(
    pump_id: int = Path(ge=1, description="ID del surtidor para paro de emergencia."),
    client: PTS2Client = Depends(get_pts2_client),
) -> CommandResponse:
    """Realiza un paro de emergencia en la bomba seleccionada."""
    try:
        return CommandResponse(data=client.pumps.emergency_stop(pump_id))
    finally:
        _close(client)


@router.post(
    "/emergency-stop-all",
    response_model=CommandResponse,
    summary="Paro de emergencia general",
    description="Detiene todas las bombas en el sistema de forma inmediata.",
)
def emergency_stop_all(
    request: Request,
    client: PTS2Client = Depends(get_pts2_client),
) -> CommandResponse:
    """Ejecuta el paro de emergencia en todas las bombas."""
    _require_role(request, ("Admin", "Manager", "Supervisor"))
    try:
        return CommandResponse(data=client.pumps.emergency_stop_all())
    finally:
        _close(client)


@router.post(
    "/{pump_id}/suspend",
    response_model=CommandResponse,
    summary="Suspender bomba",
    description="Suspende temporalmente la bomba especificada.",
)
def suspend(
    pump_id: int = Path(ge=1, description="ID del surtidor a suspender."),
    client: PTS2Client = Depends(get_pts2_client),
) -> CommandResponse:
    """Suspende la bomba sin cerrar la transacción actual."""
    try:
        return CommandResponse(data=client.pumps.suspend(pump_id))
    finally:
        _close(client)


@router.post(
    "/{pump_id}/resume",
    response_model=CommandResponse,
    summary="Reanudar bomba",
    description="Reanuda la bomba suspendida previamente.",
)
def resume(
    pump_id: int = Path(ge=1, description="ID del surtidor a reanudar."),
    client: PTS2Client = Depends(get_pts2_client),
) -> CommandResponse:
    """Reanuda la operación de la bomba anteriormente suspendida."""
    try:
        return CommandResponse(data=client.pumps.resume(pump_id))
    finally:
        _close(client)


@router.get(
    "/{pump_id}/transaction",
    response_model=CommandResponse,
    summary="Información de transacción",
    description="Devuelve datos de la transacción activa del surtidor especificado.",
)
def transaction(
    pump_id: int = Path(ge=1, description="ID del surtidor cuya transacción se consulta."),
    client: PTS2Client = Depends(get_pts2_client),
) -> CommandResponse:
    """Obtiene la información de la transacción actual del surtidor."""
    try:
        data = client.pumps.get_transaction_information(pump_id)
        return CommandResponse(data=data.model_dump(by_alias=True, exclude_none=True))
    finally:
        _close(client)


@router.post(
    "/{pump_id}/close-transaction",
    response_model=CommandResponse,
    summary="Cerrar transacción",
    description="Cierra la transacción actual en el surtidor indicado.",
)
def close_transaction(
    pump_id: int = Path(ge=1, description="ID del surtidor cuya transacción se cerrará."),
    client: PTS2Client = Depends(get_pts2_client),
) -> CommandResponse:
    """Cierra la transacción activa en la bomba indicada."""
    try:
        return CommandResponse(data=client.pumps.close_transaction(pump_id))
    finally:
        _close(client)


@router.get(
    "/{pump_id}/totals",
    response_model=CommandResponse,
    summary="Totales de venta",
    description="Recupera los totales de ventas del surtidor especificado.",
)
def totals(
    pump_id: int = Path(ge=1, description="ID del surtidor para el que se consultan los totales."),
    nozzle: int = Query(1, ge=1, le=6, description="Manguera del surtidor a consultar."),
    client: PTS2Client = Depends(get_pts2_client),
) -> CommandResponse:
    """Obtiene los totales acumulados del surtidor."""
    try:
        data = client.pumps.get_totals(pump_id, nozzle=nozzle)
        return CommandResponse(data=data.model_dump(by_alias=True, exclude_none=True))
    finally:
        _close(client)


@router.get(
    "/{pump_id}/prices",
    response_model=CommandResponse,
    summary="Precios de surtidor",
    description="Obtiene los precios configurados para el surtidor especificado.",
)
def prices(
    pump_id: int = Path(ge=1),
    client: PTS2Client = Depends(get_pts2_client),
    db: Session = Depends(get_db),
) -> CommandResponse:
    from ..ingestion import factor, unit_for
    unit = unit_for(db, pump_id)
    if not unit:
        raise HTTPException(409, "Confirme la unidad nativa del equipo")
    cached = live_state.get_nozzle_prices(pump_id)
    values = cached if cached is not None else client.pumps.get_prices(pump_id)["NozzlePrices"]
    return CommandResponse(data={"Pump": pump_id, "NozzlePrices": [v / factor(unit) for v in values],
                                 "_source": "live_cache" if cached is not None else "controller", "unit": "L"})


@router.put(
    "/{pump_id}/prices",
    response_model=CommandResponse,
    summary="Actualizar precios",
    description="Actualiza los precios por boquilla del surtidor indicado.",
)
def set_prices(
    request: SetPricesRequest,
    pump_id: int = Path(ge=1, description="ID del surtidor para el que se actualizan los precios."),
    client: PTS2Client = Depends(get_pts2_client),
    db: Session = Depends(get_db),
) -> CommandResponse:
    """Actualiza los precios del surtidor en el controlador PTS-2."""
    try:
        try:
            from ..price_service import set_nozzle_prices
            return CommandResponse(data=set_nozzle_prices(client, db, pump_id, {item.nozzle: item.price for item in request.prices}))
        except Exception as e:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=f"No se pudieron enviar los precios al controlador PTS-2: {str(e)}",
            )
    finally:
        _close(client)


@router.get(
    "/{pump_id}/display",
    response_model=CommandResponse,
    summary="Datos de pantalla",
    description="Obtiene la información que se muestra en la pantalla del surtidor.",
)
def display(
    pump_id: int = Path(ge=1, description="ID del surtidor cuya pantalla se consulta."),
    client: PTS2Client = Depends(get_pts2_client),
) -> CommandResponse:
    """Devuelve los datos del display del surtidor."""
    try:
        return CommandResponse(data=client.pumps.get_display_data(pump_id))
    finally:
        _close(client)


@router.post(
    "/{pump_id}/lock",
    response_model=CommandResponse,
    summary="Bloquear bomba",
    description="Bloquea la bomba indicada para impedir nuevas dispensaciones.",
)
def lock(
    request: Request,
    pump_id: int = Path(ge=1, description="ID del surtidor a bloquear."),
    client: PTS2Client = Depends(get_pts2_client),
) -> CommandResponse:
    """Bloquea el surtidor seleccionado."""
    _require_role(request, ("Admin", "Manager", "Supervisor"))
    try:
        return CommandResponse(data=client.pumps.lock(pump_id))
    finally:
        _close(client)


@router.post(
    "/{pump_id}/unlock",
    response_model=CommandResponse,
    summary="Desbloquear bomba",
    description="Desbloquea la bomba indicada para permitir nuevas dispensaciones.",
)
def unlock(
    request: Request,
    pump_id: int = Path(ge=1, description="ID del surtidor a desbloquear."),
    client: PTS2Client = Depends(get_pts2_client),
) -> CommandResponse:
    """Desbloquea el surtidor seleccionado."""
    _require_role(request, ("Admin", "Manager", "Supervisor"))
    try:
        return CommandResponse(data=client.pumps.unlock(pump_id))
    finally:
        _close(client)


@router.post(
    "/{pump_id}/postpay-authorize",
    response_model=CommandResponse,
    summary="Autorizar bomba en modo postpago",
    description="Autoriza la bomba especificada sin preset (carga libre) para la modalidad de postpago.",
)
def postpay_authorize(
    request: PostpayAuthorizeRequest,
    req: Request,
    pump_id: int = Path(ge=1, description="ID del surtidor a autorizar."),
    client: PTS2Client = Depends(get_pts2_client),
    db: Session = Depends(get_db),
) -> CommandResponse:
    """Envía una solicitud de autorización libre (sin límite) al surtidor."""
    # Misma captura de turno que authorize(): Full/postpay no debe perder el
    # shift_id si el operador cierra/abre turno mid-despacho.
    from ..transaction_store import get_active_shift_id
    shift_at_auth = request.shift_id or get_active_shift_id(db)
    if shift_at_auth:
        auth_shifts: dict[int, str] = getattr(req.app.state, "pump_auth_shifts", {})
        auth_shifts[pump_id] = shift_at_auth
        req.app.state.pump_auth_shifts = auth_shifts

    try:
        data = client.pumps.authorize_free(pump_id, nozzle=request.nozzle)
        # Ver comentario en authorize(): resetear solo tras confirmación del
        # PTS-2, no antes — un intento duplicado rechazado por BUSY no debe
        # borrar el progreso de un despacho real ya en curso.
        live_state.reset_fill_cycle(pump_id)
        return CommandResponse(data={"status": "Authorized", "mode": "Postpay", "detail": data})
    finally:
        _close(client)


@router.post(
    "/{pump_id}/start-dispensing",
    response_model=CommandResponse,
    summary="Iniciar despacho (Surtir)",
    description="Endpoint lógico que simula el inicio físico del despacho de combustible en la bomba (levantamiento de pistola).",
)
def start_dispensing(
    pump_id: int = Path(ge=1, description="ID del surtidor para iniciar el despacho."),
    client: PTS2Client = Depends(get_pts2_client),
) -> CommandResponse:
    """Simula el evento de levantamiento de pistola y comienzo del flujo de combustible."""
    try:
        return CommandResponse(data={"message": "Nozzle lift event simulated successfully", "pump_id": pump_id})
    finally:
        _close(client)


@router.post(
    "/{pump_id}/transactions",
    response_model=CommandResponse,
    summary="Registrar transacción de venta",
    description="Registra de forma persistente la transacción cobrada en la base de datos PostgreSQL de la estación.",
)
def create_transaction(
    request: TransactionCreate,
    pump_id: int = Path(ge=1, description="ID del surtidor donde se realizó la venta."),
    db: Session = Depends(get_db),
) -> CommandResponse:
    """Registra y almacena la transacción en la base de datos local."""
    unit_price = request.unit_price
    if unit_price is None and request.volume > 0:
        unit_price = request.amount / request.volume

    # Este endpoint también puede ser llamado por reintentos del POS. La venta
    # física se identifica por cara + número nativo del PTS-2; no insertar una
    # segunda fila si el mismo despacho ya fue persistido.
    existing = db.query(PumpTransaction).filter(
        PumpTransaction.pump_id == pump_id,
        PumpTransaction.transaction_id == request.transaction_id,
    ).first()
    if existing:
        return CommandResponse(data={
            "id": existing.id,
            "transaction_id": existing.transaction_id,
            "pump_id": existing.pump_id,
            "status": existing.status,
            "created": False,
            "message": "Ya existe",
        })

    # Find current active shift
    active_shift = db.query(Shift).filter(Shift.status == "Active").first()
    active_shift_id = active_shift.shift_id if active_shift else None

    tx = PumpTransaction(
        pump_id=pump_id,
        transaction_id=request.transaction_id,
        nozzle=request.nozzle,
        volume=request.volume,
        amount=request.amount,
        unit_price=unit_price,
        status=f"{request.status} ({request.payment_type})",
        shift_id=active_shift_id,
        payment_type=request.payment_type,
        document_type=request.document_type,
        document_number=request.document_number,
        payment_reference=request.payment_reference,
        cashier_name=request.cashier_name,
        station_code=request.station_code,
        pos_terminal_code=request.pos_terminal_code,
        raw_payload=request.raw_payload,
    )
    db.add(tx)
    db.commit()
    db.refresh(tx)
    return CommandResponse(data={"id": tx.id, "transaction_id": tx.transaction_id, "pump_id": tx.pump_id, "status": tx.status, "created": True})


@router.post(
    "/authorize",
    response_model=CommandResponse,
    summary="Autorizar bomba (Body)",
)
def pump_authorize(
    body: PumpAuthorizeBody,
    client: PTS2Client = Depends(get_pts2_client),
    db: Session = Depends(get_db),
) -> CommandResponse:
    """Autoriza un surtidor utilizando la estructura del cuerpo de la petición."""
    data: dict[str, Any] = {
        "Pump": body.pump,
        "Type": body.type
    }
    if body.nozzle is not None:
        data["Nozzle"] = body.nozzle
    if body.dose is not None:
        from ..ingestion import factor, unit_for
        data["Dose"] = body.dose / factor(unit_for(db, body.pump)) if body.type == "Volume" else body.dose
    if body.price is not None:
        from ..ingestion import factor, unit_for
        data["Price"] = body.price * factor(unit_for(db, body.pump))
    if body.tag is not None:
        data["Tag"] = body.tag

    try:
        res = client.request_data("PumpAuthorize", data)
        return CommandResponse(data=res)
    finally:
        _close(client)


@router.post(
    "/stop",
    response_model=CommandResponse,
    summary="Detener bomba (Body)",
)
def pump_stop(
    body: PumpActionBody,
    client: PTS2Client = Depends(get_pts2_client),
) -> CommandResponse:
    """Detiene la bomba utilizando el cuerpo de la petición."""
    try:
        return CommandResponse(data=client.pumps.stop(body.pump))
    finally:
        _close(client)


@router.post(
    "/emergency-stop",
    response_model=CommandResponse,
    summary="Paro de emergencia (Body)",
)
def pump_emergency_stop(
    body: PumpActionBody,
    client: PTS2Client = Depends(get_pts2_client),
) -> CommandResponse:
    """Detiene en emergencia la bomba utilizando el cuerpo de la petición."""
    try:
        return CommandResponse(data=client.pumps.emergency_stop(body.pump))
    finally:
        _close(client)


@router.post(
    "/suspend",
    response_model=CommandResponse,
    summary="Suspender bomba (Body)",
)
def pump_suspend(
    body: PumpActionBody,
    client: PTS2Client = Depends(get_pts2_client),
) -> CommandResponse:
    """Suspende la bomba utilizando el cuerpo de la petición."""
    try:
        return CommandResponse(data=client.pumps.suspend(body.pump))
    finally:
        _close(client)


@router.post(
    "/resume",
    response_model=CommandResponse,
    summary="Reanudar bomba (Body)",
)
def pump_resume(
    body: PumpActionBody,
    client: PTS2Client = Depends(get_pts2_client),
) -> CommandResponse:
    """Reanuda la bomba utilizando el cuerpo de la petición."""
    try:
        return CommandResponse(data=client.pumps.resume(body.pump))
    finally:
        _close(client)


@router.post(
    "/close-transaction",
    response_model=CommandResponse,
    summary="Cerrar transacción (Body)",
)
def pump_close_transaction(
    body: PumpActionBody,
    client: PTS2Client = Depends(get_pts2_client),
) -> CommandResponse:
    """Cierra la transacción de la bomba utilizando el cuerpo de la petición."""
    try:
        return CommandResponse(data=client.pumps.close_transaction(body.pump))
    finally:
        _close(client)


def _default_nozzles(count: int) -> list[dict]:
    defaults = [
        "Regular Unleaded",
        "Premium Unleaded",
        "Diesel",
        "Kerosene",
        "LPG",
    ]
    n = max(1, int(count or 1))
    out: list[dict] = []
    for i in range(n):
        fuel = defaults[i] if i < len(defaults) else "Regular Unleaded"
        out.append({
            "nozzle": i + 1,
            "fuel_grade_id": i + 1,
            "fuel_type": fuel,
            "name": fuel,
        })
    return out


def _normalize_nozzles(raw: list | None, count: int | None = None) -> list[dict]:
    if not isinstance(raw, list) or len(raw) == 0:
        return _default_nozzles(count or 1)
    out: list[dict] = []
    for i, item in enumerate(raw):
        if not isinstance(item, dict):
            continue
        fuel_type = str(item.get("fuel_type") or item.get("fuelType") or "Regular Unleaded")
        name = str(item.get("name") or fuel_type)
        fuel_grade_id = int(item.get("fuel_grade_id") or item.get("fuelGradeId") or (i + 1))
        nozzle = int(item.get("nozzle") or (i + 1))
        out.append({
            "nozzle": nozzle,
            "fuel_grade_id": fuel_grade_id,
            "fuel_type": fuel_type,
            "name": name,
        })
    return out or _default_nozzles(count or 1)


def _serialize_pump_config(c: PumpConfiguration) -> dict:
    nozzles = _normalize_nozzles(c.nozzles_json, c.nozzles_count)
    return {
        "id": c.pump_id,
        "name": c.pump_name,
        "nozzles_count": c.nozzles_count or len(nozzles),
        "status": c.status,
        "location": c.location,
        "nozzles": nozzles,
    }


def seed_pumps_if_empty(db: Session) -> None:
    """Prepopulate database with default pump configuration if empty."""
    if db.query(PumpConfiguration).count() == 0:
        initial_pumps = [
            PumpConfiguration(
                pump_id=1, pump_name="Cara 1", nozzles_count=3, status="active",
                nozzles_json=_default_nozzles(3),
            ),
            PumpConfiguration(
                pump_id=2, pump_name="Cara 2", nozzles_count=3, status="active",
                nozzles_json=_default_nozzles(3),
            ),
            PumpConfiguration(
                pump_id=3, pump_name="Cara 3", nozzles_count=3, status="active",
                nozzles_json=_default_nozzles(3),
            ),
            PumpConfiguration(
                pump_id=4, pump_name="Cara 4", nozzles_count=3, status="active",
                nozzles_json=_default_nozzles(3),
            ),
        ]
        db.add_all(initial_pumps)
        db.commit()


@router.get(
    "/configuration",
    response_model=CommandResponse,
    summary="Obtener configuración de bombas",
    description="Retorna la lista de bombas configuradas en la base de datos local (incluye mapeo de mangueras) y realiza la precarga inicial si está vacía.",
)
def get_pumps_configuration(db: Session = Depends(get_db)) -> CommandResponse:
    """Obtiene la configuración de los surtidores de la base de datos."""
    seed_pumps_if_empty(db)
    configs = db.query(PumpConfiguration).order_by(PumpConfiguration.pump_id).all()
    serialized = [_serialize_pump_config(c) for c in configs]
    return CommandResponse(data=serialized)


class NozzleMappingItem(BaseModel):
    nozzle: int = 1
    fuel_grade_id: int = Field(default=1, alias="fuelGradeId")
    fuel_type: str = Field(default="Regular Unleaded", alias="fuelType")
    name: str | None = None

    model_config = {"populate_by_name": True}


class LocalPumpConfigCreate(BaseModel):
    pumpId: int = Field(ge=1, le=_MAX_DISPENSER_COUNT)
    name: str
    nozzlesCount: int = Field(default=1, ge=1, le=6)
    nozzles: list[NozzleMappingItem] | None = None


@router.post(
    "/local-configuration",
    response_model=CommandResponse,
    summary="Guardar o actualizar configuración local de bomba",
    description=(
        "Persiste nombre, cantidad de mangueras y el mapeo nozzle→combustible en la BD local. "
        "Complementa al endpoint /configuration/pumps que actúa sobre el PTS-2."
    ),
)
def save_local_pump_configuration(
    request: LocalPumpConfigCreate,
    db: Session = Depends(get_db),
) -> CommandResponse:
    """Crea o actualiza el registro de PumpConfiguration en la BD local."""
    nozzles_payload = None
    if request.nozzles is not None:
        nozzles_payload = _normalize_nozzles(
            [n.model_dump(by_alias=False) for n in request.nozzles],
            request.nozzlesCount,
        )
        nozzles_count = len(nozzles_payload)
    else:
        nozzles_count = request.nozzlesCount

    existing = db.query(PumpConfiguration).filter(PumpConfiguration.pump_id == request.pumpId).first()
    if existing:
        from sqlalchemy.orm.attributes import flag_modified
        existing.pump_name = request.name
        existing.nozzles_count = nozzles_count
        if nozzles_payload is not None:
            existing.nozzles_json = nozzles_payload
            flag_modified(existing, "nozzles_json")
        elif not existing.nozzles_json:
            existing.nozzles_json = _default_nozzles(nozzles_count)
            flag_modified(existing, "nozzles_json")
    else:
        existing = PumpConfiguration(
            pump_id=request.pumpId,
            pump_name=request.name,
            nozzles_count=nozzles_count,
            status="active",
            nozzles_json=nozzles_payload or _default_nozzles(nozzles_count),
        )
        db.add(existing)
    db.commit()
    db.refresh(existing)
    return CommandResponse(data=_serialize_pump_config(existing))


class LocalPumpsReplaceRequest(BaseModel):
    pumps: list[LocalPumpConfigCreate] = Field(max_length=_MAX_DISPENSER_COUNT)


@router.put(
    "/local-configuration",
    response_model=CommandResponse,
    summary="Reemplazar todo el mapeo local de caras",
    description=(
        "Elimina el mapeo local anterior y persiste únicamente el nuevo "
        "(típico tras 'Recuperar desde PTS-2' o importar configuración)."
    ),
)
def replace_local_pumps_configuration(
    request: LocalPumpsReplaceRequest,
    db: Session = Depends(get_db),
) -> CommandResponse:
    """Borra el mapeo previo y guarda solo el importado (reemplazo atómico)."""
    from sqlalchemy.orm.attributes import flag_modified

    pump_ids = [item.pumpId for item in request.pumps]
    if len(pump_ids) != len(set(pump_ids)):
        raise HTTPException(status_code=422, detail="No se permiten IDs de cara duplicados")

    # 1) Quitar mapeo anterior por completo
    db.query(PumpConfiguration).delete(synchronize_session=False)
    db.flush()

    # 2) Persistir solo el nuevo mapeo
    for item in request.pumps:
        if item.nozzles is not None:
            nozzles_payload = _normalize_nozzles(
                [n.model_dump(by_alias=False) for n in item.nozzles],
                item.nozzlesCount,
            )
            nozzles_count = len(nozzles_payload)
        else:
            nozzles_payload = _default_nozzles(item.nozzlesCount)
            nozzles_count = item.nozzlesCount

        row = PumpConfiguration(
            pump_id=item.pumpId,
            pump_name=item.name,
            nozzles_count=nozzles_count,
            status="active",
            nozzles_json=nozzles_payload,
        )
        db.add(row)
        # Asegura que SQLAlchemy persista el JSON aunque el motor sea exigente
        flag_modified(row, "nozzles_json")

    db.commit()
    configs = db.query(PumpConfiguration).order_by(PumpConfiguration.pump_id).all()
    return CommandResponse(data=[_serialize_pump_config(c) for c in configs])


@router.get(
    "/pending-transactions",
    response_model=CommandResponse,
    summary="Listar transacciones pendientes transitorias",
)
def list_pending_transactions(db: Session = Depends(get_db)) -> CommandResponse:
    """Retorna la lista completa de despachos acumulados en pistolas (cola transitoria)."""
    pending = db.query(PendingTransaction).all()
    serialized = [
        serialize_pending_transaction(p)
        for p in pending
        if not is_zero_sale(p.volume, p.amount)
    ]
    return CommandResponse(data=serialized)


@router.post(
    "/{pump_id}/pending-transactions",
    response_model=CommandResponse,
    summary="Registrar transacción pendiente transitoria",
)
def create_pending_transaction(
    request: PendingTransactionCreate,
    pump_id: int = Path(ge=1),
    db: Session = Depends(get_db),
) -> CommandResponse:
    """Almacena un despacho pendiente de forma transitoria en la base de datos."""
    # Nunca registrar ventas en $0.00 o 0 litros
    if is_zero_sale(request.volume, request.amount):
        return CommandResponse(data={
            "created": False,
            "skipped": True,
            "message": "Sin despacho real (monto o volumen en cero) — no se registró como venta.",
            "trx_id": request.trx_id,
        })

    pending, created = upsert_pending_transaction(
        db,
        pump_id=pump_id,
        trx_id=request.trx_id,
        nozzle=request.nozzle,
        volume=request.volume,
        amount=request.amount,
        fuel_type=request.fuel_type,
        pts_transaction_id=request.pts_transaction_id,
        raw_payload=request.raw_payload,
        shift_id=request.shift_id,
        started_at=request.started_at,
        completed_at=request.completed_at,
        status=request.status,
        station_code=request.station_code,
        pos_terminal_code=request.pos_terminal_code,
    )
    data = serialize_pending_transaction(pending)
    data["created"] = created
    data["message"] = "Creada" if created else "Ya existe"
    return CommandResponse(data=data)


@router.post(
    "/{pump_id}/pending-transactions/capture",
    response_model=CommandResponse,
    summary="Capturar transacción pendiente desde PTS-2",
    description="Lee PumpGetTransactionInformation y guarda la venta como pendiente transaccional para que el POS la procese.",
)
def capture_pending_transaction_from_pts(
    req: Request,
    pump_id: int = Path(ge=1),
    client: PTS2Client = Depends(get_pts2_client),
    db: Session = Depends(get_db),
) -> CommandResponse:
    """Captura la última transacción del PTS-2 y la deja en pending_transactions.

    Serializada por bomba (`_get_capture_lock`): varias pestañas/clientes
    detectan el mismo fin de despacho casi al mismo tiempo y cada una
    dispara su propia captura — sin el lock, todas golpean el servidor HTTP
    embebido del PTS-2 (GetTransactionInformation) a la vez, y ese equipo se
    satura y responde con timeouts/reintentos de varios segundos cada uno,
    retrasando el guardado real de la venta hasta 30-40s. Con el lock, la
    segunda request en adelante espera a que la primera termine, encuentra
    la fila ya insertada (upsert_pending_transaction es idempotente por
    trx_id) y responde de inmediato sin volver a llamar al PTS-2.
    """
    with _get_capture_lock(pump_id):
        try:
            transaction = client.pumps.get_transaction_information(pump_id)
            data = transaction.model_dump(by_alias=True, exclude_none=True)
            identifier = client.request_data("GetUniqueIdentifier")
            controller_id = identifier.get("Id") or identifier.get("ID")
            if not controller_id:
                raise HTTPException(502, "No se pudo identificar el controlador")
        finally:
            _close(client)

        from ..ingestion import ingest
        shifts = getattr(req.app.state, "pump_auth_shifts", {})
        event = ingest(db, controller_id, {"Type": "UploadPumpTransaction", "Data": data},
                       shift_id=shifts.get(pump_id), source="capture")
        if event.status == "Persisted":
            shifts.pop(pump_id, None)
        pending = db.query(PendingTransaction).filter_by(sale_key=event.sale_key).first() if event.sale_key else None
        return CommandResponse(data={**(serialize_pending_transaction(pending) if pending else {}),
                                     "event_id": event.id, "status": event.status, "reason": event.reason})


@router.post(
    "/{pump_id}/pending-transactions/{trx_id}/process",
    response_model=CommandResponse,
    summary="Procesar pendiente y mover a transacción completa",
)
def process_pending_transaction(
    request: PendingTransactionProcess,
    pump_id: int = Path(ge=1),
    trx_id: str = Path(...),
    db: Session = Depends(get_db),
) -> CommandResponse:
    """Mueve una transacción pendiente a pump_transactions y elimina la pendiente."""
    try:
        transaction, created = complete_pending_transaction(
            db,
            pump_id=pump_id,
            trx_id=trx_id,
            payment_type=request.payment_type,
            status=request.status,
            document_type=request.document_type,
            document_number=request.document_number,
            payment_reference=request.payment_reference,
            cashier_name=request.cashier_name,
            shift_id=request.shift_id,
        )
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    data = serialize_completed_transaction(transaction)
    data["created"] = created
    data["message"] = "Movida a transacciones completas" if created else "Ya estaba completa"
    return CommandResponse(data=data)


@router.delete(
    "/{pump_id}/pending-transactions/{trx_id}",
    response_model=CommandResponse,
    summary="Bajar transacción pendiente a completadas",
)
def delete_pending_transaction(
    pump_id: int = Path(ge=1),
    trx_id: str = Path(...),
    db: Session = Depends(get_db),
) -> CommandResponse:
    """Compatibilidad: una baja de pendiente se mueve al histórico, no se elimina."""
    try:
        transaction, created = complete_pending_transaction(
            db,
            pump_id=pump_id,
            trx_id=trx_id,
            payment_type="Cash",
            status="Completed",
            document_type="Bajada",
        )
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    data = serialize_completed_transaction(transaction)
    data["created"] = created
    data["message"] = "Movida a transacciones completas como Bajada" if created else "Ya estaba completa"
    return CommandResponse(data=data)


@router.get(
    "/{pump_id}/counters",
    response_model=CommandResponse,
    summary="Contadores mecánicos del surtidor",
    description=(
        "Recupera los totalizadores electrónicos del PTS-2 vía **PumpGetTotals** → "
        "**PumpTotals** (Volume/Amount) por cada manguera configurada, y suma el total "
        "de la cara. Equivale al flujo del demo jsonPTS (no usar PumpGetStatus)."
    ),
)
def get_pump_counters(
    request: Request,
    pump_id: int = Path(ge=1),
    client: PTS2Client = Depends(get_pts2_client),
    db: Session = Depends(get_db),
) -> CommandResponse:
    """Lee los odómetros electrónicos acumulados del surtidor (suma por manguera)."""
    _require_role(request, ("Admin", "Manager", "Supervisor"))
    from ..pump_counters import read_pump_counters
    try:
        data = read_pump_counters(client, db, pump_id)
        return CommandResponse(data={
            "pump_id": data["pump_id"],
            "total_volume": data["volume"],
            "total_amount": data["amount"],
            "nozzles": data["nozzles"],
            "errors": data["errors"],
            "source": data["source"],
        })
    finally:
        _close(client)


@router.get(
    "/{pump_id}/last-saved-totals", response_model=CommandResponse,
    summary="Consultar totalizadores guardados en el PTS-2",
    description=("Una sola consulta PumpGetLastSavedTotals para todas las mangueras. "
                 "Requiere lectura automática de totalizadores ya configurada en el PTS-2. "
                 "No activa parámetros ni fuerza una lectura del surtidor. Volume y Amount "
                 "son valores nativos; queried_at indica la consulta, no la medición."),
)
def get_last_saved_totals(
    pump_id: int = Path(ge=1, le=100),
    client: PTS2Client = Depends(get_pts2_client),
    db: Session = Depends(get_db),
) -> CommandResponse:
    from datetime import datetime, timezone
    from ..ingestion import unit_for
    totals = client.pumps.get_last_saved_totals(pump_id)
    return CommandResponse(data={
        **totals.to_dict(),
        "source": "PumpGetLastSavedTotals",
        "native_unit": unit_for(db, pump_id),
        "queried_at": datetime.now(timezone.utc).isoformat(),
    })
