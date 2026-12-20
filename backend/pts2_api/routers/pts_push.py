"""Recepción de eventos del PTS-2 por HTTP push (alternativa a /ptsWebSocket).

El controlador soporta dos formas de empujar datos hacia este backend:

1. **WebSocket** (/ptsWebSocket, ver websocket.py) — conexión persistente,
   push instantáneo, pero requiere que el WebSocket se mantenga vivo.
2. **HTTP push** (este archivo) — el PTS-2 hace un POST normal por cada
   evento (venta, alerta, medición de tanque, estado, etc.) a la URI
   configurada en cada campo `Upload*Uri` de SetRemoteServerConfiguration.
   Sin conexión persistente que mantener — cada evento es una request HTTP
   independiente — a cambio de un poco más de overhead por evento (handshake
   HTTP en cada uno) y de depender de que el PTS-2 reintente si no confirmamos.

El PTS-2 exige responder con el mismo "Id" del paquete recibido (jsonPTS
"CONFIRMATION/ERROR RESPONSE MESSAGE") o reintentará el mismo registro
indefinidamente — por eso reutilizamos exactamente el mismo `handle_packet()`
que ya usa el WebSocket: procesa el paquete (mismo efecto en BD/live_state/
notify_changed) y devuelve la confirmación correcta, sin duplicar lógica.

Todas las URIs (`UploadPumpTransactionsUri`, `UploadStatusUri`, etc.) pueden
apuntar al MISMO endpoint (`/pts-push`) — el paquete ya trae su propio "Type",
así que un solo receptor basta para todos los tipos de evento; no hace falta
una ruta separada por cada uno.
"""

from __future__ import annotations

import logging

from fastapi import APIRouter, Request
from sqlalchemy.orm import Session

from ..database import SessionLocal
from .websocket import confirmation, handle_packet

router = APIRouter(tags=["pts-push"])

logger = logging.getLogger("pts2-http-push")


@router.post(
    "/pts-push",
    summary="Recibe eventos del PTS-2 por HTTP push (UploadPumpTransaction, UploadStatus, etc.)",
    description=(
        "Endpoint único para todos los Upload* del PTS-2 cuando el canal de "
        "eventos está configurado en modo HTTP en vez de WebSocket. Apuntar "
        "aquí todos los campos 'Upload*Uri' en la configuración remota del "
        "PTS-2 (ver PUT /configuration/remote-server/connection). Sin "
        "autenticación de sesión — el propio PTS-2 no maneja el token del "
        "dashboard (ver excepción en main.py)."
    ),
)
async def receive_pts_push(request: Request) -> dict:
    try:
        message = await request.json()
    except Exception:
        logger.error("HTTP push: cuerpo no es JSON válido")
        return {"Protocol": "jsonPTS", "Packets": []}

    packets = message.get("Packets", []) if isinstance(message, dict) else []
    if not packets:
        logger.warning("HTTP push: paquete sin 'Packets' — body=%s", message)
        return {"Protocol": "jsonPTS", "Packets": []}

    logger.info("HTTP push recibido: %s", message)

    responses = []
    # Mismo patrón que el WebSocket: una sesión de BD corta por paquete, no
    # una compartida para todo el request (aunque aquí ya es de por sí una
    # request corta, se mantiene consistente con websocket.py).
    for packet in packets:
        db: Session = SessionLocal()
        try:
            packet = dict(packet, _controller_id=message.get("PtsId") or request.headers.get("x-pts-id") or "configured-controller")
            response = await handle_packet(packet, request.app, db)
        finally:
            db.close()
        if response is not None:
            # handle_packet devuelve un sobre completo {"Protocol":...,
            # "Packets":[...]}; para agregar varias respuestas en un solo
            # POST con múltiples paquetes, solo se necesita el paquete de
            # confirmación individual, no el sobre repetido.
            responses.extend(response.get("Packets", []))

    if not responses:
        packet_id = packets[0].get("Id", 1) if packets else 1
        responses = confirmation(packet_id).get("Packets", [])

    return {"Protocol": "jsonPTS", "Packets": responses}
