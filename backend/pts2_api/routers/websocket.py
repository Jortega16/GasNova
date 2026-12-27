"""WebSocket event stream endpoints."""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from pts2_sdk.exceptions import PTS2Error

from ..dependencies import get_pts2_client
from ..live_broadcast import live_broadcaster
from ..live_state import live_state
from ..pts_ws_bridge import pts_ws_bridge

router = APIRouter(tags=["websocket"])


def _publish_live_snapshot(db: Session) -> None:
    """Actualiza el snapshot cacheado de live_broadcaster antes de notificar.

    Best-effort: nunca debe bloquear o romper la confirmación al PTS-2 si
    falta alguna tabla en pruebas unitarias aisladas.
    """
    try:
        from .live import build_cached_live_snapshot
        snapshot = build_cached_live_snapshot(db)
        if snapshot["pumps"] or snapshot["tanks"]:
            live_broadcaster.set_latest_snapshot(snapshot)
    except Exception as exc:
        logger.debug("No se pudo construir snapshot en caché para WS: %s", exc)


@router.websocket("/ws/live-state")
async def live_state_stream(websocket: WebSocket) -> None:
    """Envía el snapshot en vivo al dashboard cuando hay cambios en el PTS-2.

    Al conectar, envía el último snapshot disponible (si existe). Ante cada
    paquete entrante, `live_broadcaster` difunde el estado actualizado (con
    throttle suave en ráfagas de `UploadStatus`). Si esta conexión se cae,
    el dashboard vuelve a su polling normal como respaldo.
    """
    await live_broadcaster.connect(websocket)
    try:
        while True:
            # No esperamos mensajes del cliente; solo detectamos la desconexión.
            await websocket.receive_text()
    except WebSocketDisconnect:
        pass
    finally:
        live_broadcaster.disconnect(websocket)


@router.websocket("/ws/pumps")
async def pump_events(websocket: WebSocket, pump_id: int = 1, interval: float = 2.0) -> None:
    await websocket.accept()
    client = websocket.app.state.pts2_client
    try:
        while True:
            try:
                status = client.pumps.get_status(pump_id)
                payload = {
                    "type": "pump_status",
                    "pump": pump_id,
                    "timestamp": datetime.now(timezone.utc).isoformat(),
                    "data": status.model_dump(by_alias=True, exclude_none=True),
                }
            except PTS2Error as exc:
                payload = {
                    "type": "pts2_error",
                    "pump": pump_id,
                    "timestamp": datetime.now(timezone.utc).isoformat(),
                    "error": str(exc),
                    "error_type": exc.__class__.__name__,
                }
            await websocket.send_json(payload)
            await asyncio.sleep(max(interval, 0.5))
    except WebSocketDisconnect:
        return


# ─── PTS-2 Event Server WebSocket ──────────────────────────────────────────

from sqlalchemy.orm import Session
from ..database import SessionLocal
from ..models import TankMeasurement, InTankDelivery, SystemAlert, PumpEventLog
from ..transaction_store import upsert_pending_transaction
from ..volume_utils import derive_volume, is_zero_sale, resolve_unit_price
import json
import logging
import threading

logger = logging.getLogger("pts2-ws")


def confirmation(packet_id: int, request_type: str | None = None):
    """Respuesta de confirmación al PTS-2 (jsonPTS "CONFIRMATION/ERROR RESPONSE
    MESSAGE"): debe repetir el "Type" del paquete original que se está
    confirmando y usar "Message":"OK" — no un "Type":"Confirmation" genérico
    con un objeto "Data". El controlador usa esto (junto con "Id") para saber
    que su Upload* fue recibido y no reintentarlo.
    """
    return {
        "Protocol": "jsonPTS",
        "Packets": [
            {
                "Id": packet_id,
                "Type": request_type or "Confirmation",
                "Message": "OK",
            }
        ]
    }


def tags_information_response(packet_id: int):
    return {
        "Protocol": "jsonPTS",
        "Packets": [
            {
                "Id": packet_id,
                "Type": "TagsInformation",
                "Data": {
                    "Tags": []
                }
            }
        ]
    }


def parse_datetime(dt_str: str | None) -> datetime:
    if not dt_str:
        return datetime.now(timezone.utc)
    try:
        return datetime.fromisoformat(dt_str.replace("Z", "+00:00"))
    except ValueError:
        return datetime.now(timezone.utc)


def _auto_close_transaction(app: Any, pump_id: int, transaction: int | None = None) -> None:
    """Envía PumpCloseTransaction al PTS-2 en un hilo separado para no bloquear el caller.

    Esto implementa el gap 2: cuando el PTS-2 envía UploadPumpTransaction (por
    WebSocket o por HTTP push), el backend confirma automáticamente cerrando
    la transacción vía HTTP saliente, liberando la bomba sin necesidad de que
    el POS lo haga explícitamente. `app` es la instancia FastAPI — no hace
    falta el socket entrante, esta llamada siempre sale por su propio cliente
    HTTP hacia el PTS-2, sin importar por cuál canal llegó el paquete.

    jsonPTS §124: PumpCloseTransaction requiere "Transaction" — debe coincidir con el
    número reportado en PumpEndOfTransactionStatus/UploadPumpTransaction. Antes solo se
    enviaba "Pump", una solicitud incompleta según el protocolo (podía fallar en
    silencio y dejar la bomba colgada en EndOfTransaction).
    """
    def _close() -> None:
        try:
            client = app.state.pts2_client
            # client.pumps.close_transaction() ya arma "Transaction"; si no se
            # conoce aquí, hace su propio PumpGetStatus como respaldo.
            client.pumps.close_transaction(pump_id, transaction=transaction)
            logger.info("Auto-close PumpCloseTransaction pump=%s transaction=%s", pump_id, transaction)
        except Exception as exc:
            logger.warning("Auto-close falló pump=%s transaction=%s: %s", pump_id, transaction, exc)

    threading.Thread(target=_close, daemon=True).start()


def _consume_auth_shift(app: Any, pump_id: int) -> str | None:
    """Recupera y limpia el shift_id capturado en la autorización para este pump.

    Best-effort: si no hay `app` (p. ej. en tests con un fake), simplemente no
    hay turno capturado y se usa el turno activo.
    """
    if app is None:
        return None
    auth_shifts: dict = getattr(app.state, "pump_auth_shifts", {})
    return auth_shifts.pop(pump_id, None)


def _trigger_immediate_closure(app: Any) -> None:
    """Dispara retry_closures en segundo plano para liberar la bomba de inmediato."""
    def _run() -> None:
        try:
            client = getattr(app.state, "pts2_client", None) if app is not None else None
            if client is None:
                return
            from ..ingestion import retry_closures
            with SessionLocal() as closure_db:
                retry_closures(closure_db, client)
        except Exception as exc:
            logger.debug("Cierre inmediato tras UploadPumpTransaction falló: %s", exc)

    threading.Thread(target=_run, daemon=True).start()


async def handle_packet(packet: dict[str, Any], app: Any, db: Session) -> dict | None:
    """Procesa un paquete jsonPTS entrante y devuelve la respuesta a mandarle
    al PTS-2 (o None si no aplica ninguna). Independiente del transporte: lo
    llaman tanto el WebSocket entrante (/ptsWebSocket) como los endpoints de
    push por HTTP (/pts-push) — mismo procesamiento, solo cambia quién envía
    la respuesta de vuelta (el propio socket vs. el cuerpo de la respuesta
    HTTP). `app` es la instancia FastAPI, para las llamadas salientes al
    PTS-2 (auto-close, shift capturado) que no dependen del canal de entrada.
    """
    packet_id = packet.get("Id", 1)
    packet_type = packet.get("Type")
    data = packet.get("Data", {})

    logger.info("PTS-2 packet Type=%s Id=%s Data=%s", packet_type, packet_id, data)

    def record_pump_event() -> None:
        try:
            transaction = data.get("Transaction") or data.get("TransactionId") or data.get("Id")
            event = PumpEventLog(
                event_type=packet_type or "Unknown",
                pump_id=data.get("Pump"),
                nozzle=data.get("Nozzle"),
                pts_transaction_id=str(transaction) if transaction is not None else None,
                raw_payload=data,
            )
            db.add(event)
            db.commit()
        except Exception as exc:
            logger.error("Error saving PumpEventLog: %s", exc)
            db.rollback()

    if packet_type == "Ping":
        return {
            "Protocol": "jsonPTS",
            "Packets": [
                {
                    "Id": packet_id,
                    "Type": "Pong"
                }
            ]
        }

    if isinstance(packet_type, str) and packet_type.startswith("Upload") and packet_type != "UploadStatus":
        from ..ingestion import ingest
        state = getattr(app, "state", None)
        controller = packet.get("_controller_id") or getattr(state, "controller_id", None) or "configured-controller"
        shifts = getattr(state, "pump_auth_shifts", {})
        pump = data.get("Pump")
        try:
            event = ingest(db, controller, packet, shift_id=shifts.get(pump))
        except Exception:
            db.rollback()
            logger.exception("No se confirmó el evento: falló persistencia")
            return {"Protocol": "jsonPTS", "Packets": [{"Id": packet_id, "Type": packet_type,
                    "Error": True, "Code": 1, "Message": "Persistence failed; retry"}]}
        if event.status == "Persisted" and pump in shifts:
            shifts.pop(pump, None)
        if packet_type == "UploadTankMeasurement":
            live_state.update_tank(data.get("Tank", 1), data, from_push=True)
        if packet_type == "UploadPumpTransaction" and event.status == "Persisted" and pump is not None:
            live_state.update_pump(
                int(pump),
                status_type="PumpIdleStatus",
                nozzle=0,
                last_volume=data.get("Volume"),
                last_amount=data.get("Amount"),
                last_transaction=data.get("Transaction"),
                from_push=True,
            )
            if event.close_state == "Pending":
                _trigger_immediate_closure(app)
        _publish_live_snapshot(db)
        await live_broadcaster.notify_changed(packet_type if event.status == "Persisted" else "EventReview", pump)
        return confirmation(packet_id, packet_type)

    if packet_type == "UploadStatus":
        # Empuje periódico de estado de bomba (equivalente a lo que devuelve
        # PumpGetStatus, pero sin tener que sondear). Solo trae LastPrices
        # (precio activo), no el arreglo completo de NozzlePrices — por eso
        # no se pasa nozzle_prices aquí y update_pump conserva el último
        # arreglo completo que sí llegó por sondeo (ver live_state.py).
        last_pump_id: int | None = None

        if data.get("Pump") is not None:
            # Forma plana (algún firmware/config la manda así): un solo pump
            # por paquete, campos sueltos "Pump"/"Status"/"Nozzle"/etc.
            pump_id_val = data.get("Pump")
            raw_nozzle = data.get("Nozzle")
            if raw_nozzle is None:
                raw_nozzle = data.get("NozzleUp")
            try:
                active_nozzle = int(raw_nozzle) if raw_nozzle is not None else None
            except (TypeError, ValueError):
                active_nozzle = None
            live_state.update_pump(
                pump_id_val,
                status_type=data.get("Status") or data.get("Type") or data.get("StatusType"),
                nozzle=active_nozzle,
                volume=data.get("Volume"),
                amount=data.get("Amount"),
                transaction=data.get("Transaction"),
                fuel_grade_id=data.get("FuelGradeId"),
                fuel_grade_name=data.get("FuelGradeName"),
                price=data.get("Price"),
                last_volume=data.get("LastVolume"),
                last_amount=data.get("LastAmount"),
                last_transaction=data.get("LastTransaction"),
                from_push=True,
            )
            last_pump_id = pump_id_val
        else:
            # Forma real observada en campo: "Pumps" agrupa TODAS las bombas
            # por categoría de estado (FillingStatus/IdleStatus/
            # EndOfTransactionStatus/OfflineStatus), cada una con arreglos
            # paralelos indexados por posición (Ids[i] <-> Nozzles[i] <->
            # Volumes[i] <-> ...). Sin este parseo, ninguna bomba pasaba por
            # aquí con status_type="PumpFillingStatus" — fill_seen quedaba
            # SIEMPRE False y UploadPumpTransaction descartaba toda venta real
            # como "sin despacho real", forzando a depender del respaldo más
            # lento (capture al detectar colgada desde el frontend).
            pumps = data.get("Pumps") or {}

            def _at(arr: Any, i: int) -> Any:
                try:
                    return arr[i]
                except (TypeError, IndexError):
                    return None

            filling = pumps.get("FillingStatus") or {}
            for i, pid in enumerate(filling.get("Ids") or []):
                live_state.update_pump(
                    pid,
                    status_type="PumpFillingStatus",
                    nozzle=_at(filling.get("Nozzles"), i),
                    volume=_at(filling.get("Volumes"), i),
                    amount=_at(filling.get("Amounts"), i),
                    transaction=_at(filling.get("Transactions"), i),
                    price=_at(filling.get("Prices"), i),
                    fuel_grade_id=_at(filling.get("FuelGradeIds"), i),
                    fuel_grade_name=_at(filling.get("FuelGradeNames"), i),
                    from_push=True,
                )
                last_pump_id = pid

            eot = pumps.get("EndOfTransactionStatus") or {}
            for i, pid in enumerate(eot.get("Ids") or []):
                live_state.update_pump(
                    pid,
                    status_type="PumpEndOfTransactionStatus",
                    nozzle=_at(eot.get("Nozzles"), i),
                    volume=_at(eot.get("Volumes"), i),
                    amount=_at(eot.get("Amounts"), i),
                    transaction=_at(eot.get("Transactions"), i),
                    price=_at(eot.get("Prices"), i),
                    fuel_grade_id=_at(eot.get("FuelGradeIds"), i),
                    fuel_grade_name=_at(eot.get("FuelGradeNames"), i),
                    from_push=True,
                )
                last_pump_id = pid

            idle = pumps.get("IdleStatus") or {}
            for i, pid in enumerate(idle.get("Ids") or []):
                raw_nozzle_up = _at(idle.get("NozzlesUp"), i)
                try:
                    nozzle_up = int(raw_nozzle_up) if raw_nozzle_up is not None else 0
                except (TypeError, ValueError):
                    nozzle_up = 0
                # NozzlesUp=0 significa manguera colgada: nunca usar LastNozzles como fallback,
                # o la tarjeta parpadeará en amarillo (Ready) cada segundo.
                live_state.update_pump(
                    pid,
                    status_type="PumpIdleStatus",
                    nozzle=nozzle_up,
                    volume=_at(idle.get("LastVolumes"), i),
                    amount=_at(idle.get("LastAmounts"), i),
                    transaction=_at(idle.get("LastTransactions"), i),
                    price=_at(idle.get("LastPrices"), i),
                    last_volume=_at(idle.get("LastVolumes"), i),
                    last_amount=_at(idle.get("LastAmounts"), i),
                    last_transaction=_at(idle.get("LastTransactions"), i),
                    from_push=True,
                )
                last_pump_id = pid

            offline = pumps.get("OfflineStatus") or {}
            for pid in offline.get("Ids") or []:
                live_state.update_pump(pid, status_type="PumpOfflineStatus", from_push=True)
                last_pump_id = pid

        # Actualizar estado de sondas/telemedidores reportado por el PTS-2 en UploadStatus
        probes = data.get("Probes") or {}
        if isinstance(probes, dict):
            probes_online = probes.get("OnlineStatus") or {}
            for i, raw_pid in enumerate(probes_online.get("Ids") or []):
                try:
                    pid = int(raw_pid)
                except (TypeError, ValueError):
                    continue
                patch: dict[str, Any] = {"Probe": pid, "Status": "OK"}
                for src_key, dst_key in (
                    ("ProductHeights", "ProductHeight"),
                    ("WaterHeights", "WaterHeight"),
                    ("Temperatures", "Temperature"),
                    ("ProductVolumes", "ProductVolume"),
                    ("ProductUllages", "ProductUllage"),
                    ("ProductTCVolumes", "ProductTCVolume"),
                    ("ProductDensities", "ProductDensity"),
                    ("ProductMasses", "ProductMass"),
                    ("WaterVolumes", "WaterVolume"),
                    ("FuelGradeIds", "FuelGradeId"),
                    ("FuelGradeNames", "FuelGradeName"),
                ):
                    arr = probes_online.get(src_key)
                    if isinstance(arr, list) and i < len(arr) and arr[i] is not None:
                        patch[dst_key] = arr[i]
                live_state.update_tank(pid, patch, from_push=True, merge=True)

            probes_offline = probes.get("OfflineStatus") or {}
            for raw_pid in probes_offline.get("Ids") or []:
                try:
                    pid = int(raw_pid)
                except (TypeError, ValueError):
                    continue
                live_state.update_tank(pid, {"Probe": pid, "Status": "Offline"}, from_push=True, merge=True)

        _publish_live_snapshot(db)
        # Si alguna bomba entró en EndOfTransactionStatus, difundir sin throttle
        push_reason = "EndOfTransaction" if (data.get("Pumps") or {}).get("EndOfTransactionStatus", {}).get("Ids") else "UploadStatus"
        await live_broadcaster.notify_changed(push_reason, last_pump_id)
        return confirmation(packet_id, packet_type)

    if packet_type in {
        "UploadGpsRecord", "UploadPayment", "UploadShift", "UploadConfiguration",
    }:
        logger.info("%s recibido: %s", packet_type, data)
        return confirmation(packet_id, packet_type)

    if packet_type == "RequestTagsInformation":
        # Protocolo jsonPTS cmd #215: TagsInformation response.
        # Cada tag solicitado debe aparecer en la respuesta con Valid=true/false.
        # Tags: [] con Valid=false deja al PTS-2 rechazar el tag (sin autorización).
        # Para producción: consultar la base de datos de tags RFID y devolver saldo/permisos.
        logger.info("Solicitud de TAG/RFID recibida: %s", data)
        requested_tags = data.get("Tags", [])
        tag_responses = [
            {
                "Tag": t.get("Tag", ""),
                "Valid": False,
            }
            for t in requested_tags
        ]
        return {
            "Protocol": "jsonPTS",
            "Packets": [
                {
                    "Id": packet_id,
                    "Type": "TagsInformation",
                    "Data": {"Tags": tag_responses},
                }
            ],
        }

    logger.warning("Tipo no manejado: %s", packet_type)
    return confirmation(packet_id, packet_type)


@router.websocket("/ptsWebSocket")
async def pts_websocket(websocket: WebSocket):
    pts_id = websocket.headers.get("x-pts-id")
    firmware = websocket.headers.get("x-pts-firmware-version-datetime")
    config_id = websocket.headers.get("x-pts-configuration-identifier")

    logger.info("Conexión PTS-2")
    logger.info("PTS ID: %s", pts_id)
    logger.info("Firmware: %s", firmware)
    logger.info("Config ID: %s", config_id)

    protocols = websocket.headers.get("sec-websocket-protocol", "").split(",")
    subprotocol = None
    if "chat" in [p.strip() for p in protocols]:
        subprotocol = "chat"
    await websocket.accept(subprotocol=subprotocol)
    pts_ws_bridge.register(
        websocket,
        asyncio.get_running_loop(),
        pts_id=pts_id,
        firmware=firmware,
    )

    try:
        while True:
            raw = await websocket.receive_text()
            logger.debug("Mensaje crudo recibido: %s", raw)

            try:
                message = json.loads(raw)
            except json.JSONDecodeError:
                logger.error("JSON inválido recibido")
                continue

            packets = message.get("Packets", [])

            # Sesión corta por lote de paquetes: la conexión del PTS-2 vive
            # días, y una sesión de BD retenida todo ese tiempo queda inservible
            # si PostgreSQL se reinicia (pool_pre_ping solo valida al prestar
            # la conexión, no las ya prestadas).
            for packet in packets:
                # Si es respuesta a un comando enviado bidireccionalmente desde FastAPI,
                # resolver su Future y no tratarlo como evento entrante Upload*.
                if pts_ws_bridge.try_resolve_packet(packet):
                    continue
                db = SessionLocal()
                try:
                    packet = dict(packet, _controller_id=message.get("PtsId") or pts_id or "configured-controller")
                    response = await handle_packet(packet, websocket.app, db)
                    if response is not None:
                        await websocket.send_text(json.dumps(response))
                finally:
                    db.close()

    except WebSocketDisconnect:
        logger.warning("PTS-2 desconectado")
    finally:
        pts_ws_bridge.unregister(websocket)
