"""Tank and probe endpoints, diagnostics, and inventory movement history."""

from __future__ import annotations

import datetime
from collections import defaultdict
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Path, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from pts2_sdk import PTS2Client

from ..database import get_db
from ..dependencies import get_pts2_client
from ..live_state import live_state
from ..models import InTankDelivery, TankConfiguration, TankInventoryMovement, TankMeasurement
from ..schemas import CommandResponse, DeliveryCreate

router = APIRouter(tags=["tanks"])

VALID_MOVEMENT_TYPES = (
    "delivery",
    "manual_measurement",
    "atg_reading",
    "shrinkage",
    "adjustment",
    "recalibration",
)


class TankMovementCreate(BaseModel):
    movement_type: str = Field(..., description="delivery | manual_measurement | atg_reading | shrinkage | adjustment | recalibration")
    source: Optional[str] = Field(default=None, description="manual | atg_probe | delivery | system")
    volume: Optional[float] = Field(default=None, description="Delta para merma/ajuste/entrega o volumen medido para manual/recalibración")
    new_volume: Optional[float] = Field(default=None, ge=0.0)
    product_height_mm: Optional[float] = Field(default=None, ge=0.0)
    water_height_mm: Optional[float] = Field(default=None, ge=0.0)
    temperature_c: Optional[float] = None
    reference: Optional[str] = Field(default="", max_length=120)
    operator_name: Optional[str] = Field(default="", max_length=100)
    notes: Optional[str] = Field(default="", max_length=500)

class TankProbeMapping(BaseModel):
    probe_id: int = Field(..., ge=1, le=20)
    product_code: Optional[str] = Field(default=None, max_length=50)


@router.get("/tanks/diagnostics", response_model=CommandResponse, summary="Diagnóstico crudo de sondas")
def tanks_diagnostics(
    probe_id: Optional[int] = Query(default=None, ge=1, le=20),
    client: PTS2Client = Depends(get_pts2_client),
) -> CommandResponse:
    """Consulta configuración/mediciones crudas sin incluir secretos de conexión."""
    result: dict[str, Any] = {"connected": True, "configuration": None, "measurements": [], "probe": None, "errors": []}
    try:
        configuration = client.request_data("GetProbesConfiguration") or {}
        result["configuration"] = configuration
        probes = configuration.get("Probes", []) if isinstance(configuration, dict) else []
        ids = [probe_id] if probe_id is not None else [int(p["Id"]) for p in probes if isinstance(p, dict) and str(p.get("Id", "")).isdigit()]
        for current_id in ids:
            try:
                measurement = client.request_data("ProbeGetMeasurements", {"Probe": current_id})
                result["measurements"].append(measurement)
                if probe_id == current_id:
                    result["probe"] = measurement
            except Exception as exc:
                result["errors"].append({"probe_id": current_id, "message": str(exc)})
    except Exception as exc:
        result["connected"] = False
        result["errors"].append({"message": str(exc)})
    return CommandResponse(data=result)

@router.put("/tanks/{tank_id}/probe-mapping", response_model=CommandResponse, summary="Guardar mapeo local de sonda")
def save_probe_mapping(tank_id: int = Path(ge=1), request: TankProbeMapping = ..., db: Session = Depends(get_db)) -> CommandResponse:
    """Guarda solo la asociación local; no intenta escribir configuración en el PTS-2."""
    seed_tanks_if_empty(db)
    tank = db.query(TankConfiguration).filter(TankConfiguration.tank_id == tank_id).first()
    if not tank:
        raise HTTPException(status_code=404, detail="Tanque no encontrado")
    tank.location = f"probe:{request.probe_id}"
    if request.product_code:
        tank.product_code = request.product_code
    db.commit()
    return CommandResponse(data={"tank_id": tank_id, "probe_id": request.probe_id, "product_code": tank.product_code, "local_only": True})


def _is_probe_online(item: Optional[dict[str, Any]]) -> bool:
    if not item or not isinstance(item, dict):
        return False
    status = str(item.get("Status") or item.get("status") or "").strip().lower()
    if status in ("offline", "error", "disconnected"):
        return False
    dt_raw = str(item.get("DateTime") or item.get("date_time") or "").strip()
    if dt_raw.startswith("2000-00-00"):
        return False
    if status in ("ok", "online", "alarm", "warning"):
        return True
    # Sin estado explícito, verificar si hay volumen/fecha válidos
    return bool(dt_raw and not dt_raw.startswith("2000-00-00"))


def _last_known_tank_volume(db: Session, tank_id: int) -> tuple[float | None, str, str | None]:
    """Devuelve (volumen_litros, fuente, timestamp_iso) del último dato válido en BD."""
    last_mov = (
        db.query(TankInventoryMovement)
        .filter(
            TankInventoryMovement.tank_id == tank_id,
            TankInventoryMovement.new_volume.is_not(None),
        )
        .order_by(TankInventoryMovement.created_at.desc(), TankInventoryMovement.id.desc())
        .first()
    )
    last_meas = (
        db.query(TankMeasurement)
        .filter(
            TankMeasurement.tank_id == tank_id,
            TankMeasurement.volume.is_not(None),
            TankMeasurement.volume > 0,
        )
        .order_by(TankMeasurement.measurement_time.desc(), TankMeasurement.id.desc())
        .first()
    )

    mov_dt = last_mov.created_at if last_mov else None
    meas_dt = last_meas.measurement_time if last_meas else None

    if last_mov and last_meas and mov_dt and meas_dt:
        if mov_dt >= meas_dt:
            src = "manual" if last_mov.movement_type in ("manual_measurement", "adjustment", "shrinkage", "recalibration", "delivery") else "last_valid_db"
            return float(last_mov.new_volume), src, mov_dt.isoformat()
        return float(last_meas.volume), "last_valid_db", meas_dt.isoformat()

    if last_mov and last_mov.new_volume is not None:
        src = "manual" if last_mov.movement_type in ("manual_measurement", "adjustment", "shrinkage", "recalibration", "delivery") else "last_valid_db"
        return float(last_mov.new_volume), src, mov_dt.isoformat() if mov_dt else None

    if last_meas and last_meas.volume is not None:
        return float(last_meas.volume), "last_valid_db", meas_dt.isoformat() if meas_dt else None

    return None, "none", None


def _serialize_movement_row(row: TankInventoryMovement) -> dict[str, Any]:
    return {
        "id": f"mov-{row.id}",
        "db_id": row.id,
        "tank_id": row.tank_id,
        "movement_type": row.movement_type,
        "source": row.source,
        "previous_volume": round(float(row.previous_volume), 3) if row.previous_volume is not None else None,
        "new_volume": round(float(row.new_volume), 3) if row.new_volume is not None else None,
        "delta_volume": round(float(row.delta_volume or 0.0), 3),
        "product_height_mm": round(float(row.product_height_mm), 2) if row.product_height_mm is not None else None,
        "water_height_mm": round(float(row.water_height_mm), 2) if row.water_height_mm is not None else None,
        "temperature_c": round(float(row.temperature_c), 2) if row.temperature_c is not None else None,
        "reference": row.reference or "",
        "operator_name": row.operator_name or "",
        "notes": row.notes or "",
        "created_at": row.created_at.isoformat() if row.created_at else None,
    }


@router.get(
    "/probes/{probe_id}/measurements",
    response_model=CommandResponse,
    summary="Mediciones de sonda",
    description="Recupera las mediciones actuales de la sonda indicada por probe_id.",
)
def probe_measurements(
    probe_id: int = Path(ge=1, description="ID de la sonda para la que se solicitan mediciones."),
    client: PTS2Client = Depends(get_pts2_client),
) -> CommandResponse:
    """Retorna las lecturas de la sonda especificada."""
    data = client.probes.get_measurements(probe_id)
    return CommandResponse(data=data.model_dump(by_alias=True, exclude_none=True))


@router.get(
    "/probes/measurements",
    response_model=CommandResponse,
    summary="Todas las mediciones de sondas",
    description="Devuelve las mediciones de todas las sondas disponibles en el controlador.",
)
def all_probe_measurements(client: PTS2Client = Depends(get_pts2_client)) -> CommandResponse:
    """Obtiene todas las mediciones de las sondas conectadas."""
    data = [item.model_dump(by_alias=True, exclude_none=True) for item in client.probes.get_all_measurements()]
    for item in data:
        tank_id = item.get("Probe") or item.get("Tank")
        if tank_id is not None:
            is_online = _is_probe_online(item)
            if is_online:
                live_state.update_tank(int(tank_id), item)
            else:
                # No sobrescribir último nivel válido con ceros de una sonda offline
                live_state.update_tank(
                    int(tank_id),
                    {"Probe": int(tank_id), "Status": item.get("Status") or "Offline", "DateTime": item.get("DateTime")},
                    merge=True,
                )
    return CommandResponse(data=data)


@router.get(
    "/tanks/configuration",
    response_model=CommandResponse,
    summary="Configuración de tanques",
    description="Devuelve la configuración de todos los tanques registrados en el PTS-2.",
)
def tanks_configuration(client: PTS2Client = Depends(get_pts2_client)) -> CommandResponse:
    """Recupera la configuración de los tanques del controlador."""
    data = [item.model_dump(by_alias=True, exclude_none=True) for item in client.tanks.get_tanks_configuration()]
    return CommandResponse(data=data)


@router.get(
    "/tanks/{tank_id}/volume-for-height",
    response_model=CommandResponse,
    summary="Volumen para altura",
    description="Calcula el volumen del tanque a partir de la altura proporcionada.",
)
def tank_volume_for_height(
    tank_id: int = Path(ge=1, description="ID del tanque para el cual se calcula el volumen."),
    height: float = Query(gt=0, description="Altura en milímetros utilizada para calcular el volumen."),
    client: PTS2Client = Depends(get_pts2_client),
) -> CommandResponse:
    """Retorna el volumen estimado del tanque para la altura solicitada."""
    return CommandResponse(data=client.tanks.get_tank_volume_for_height(tank_id, height))


@router.post(
    "/tanks/{tank_id}/deliveries",
    response_model=CommandResponse,
    summary="Registrar recepción de combustible",
    description="Registra la descarga de cisterna para un tanque en la base de datos PostgreSQL.",
)
def create_delivery(
    request: DeliveryCreate,
    tank_id: int = Path(ge=1, description="ID del tanque receptor."),
    db: Session = Depends(get_db),
) -> CommandResponse:
    """Registra y almacena el ingreso de combustible y crea el movimiento de inventario."""
    now = datetime.datetime.now()
    prev_vol, _, _ = _last_known_tank_volume(db, tank_id)
    base_prev = float(prev_vol or 0.0)
    new_vol = round(base_prev + float(request.volume), 3)

    delivery = InTankDelivery(
        tank_id=tank_id,
        delivery_date=now,
        volume=request.volume,
        product_code=request.product_code,
        driver_name=request.driver_name,
        truck_number=request.truck_number,
        notes=request.notes,
    )
    db.add(delivery)
    db.flush()

    note_parts = [p for p in [request.notes, f"Chofer: {request.driver_name}" if request.driver_name else "", f"Cisterna: {request.truck_number}" if request.truck_number else ""] if p]
    movement = TankInventoryMovement(
        tank_id=tank_id,
        movement_type="delivery",
        source="delivery",
        previous_volume=prev_vol,
        new_volume=new_vol,
        delta_volume=round(float(request.volume), 3),
        reference=f"DELIVERY-{delivery.id}",
        operator_name=request.driver_name or "",
        notes=" · ".join(note_parts) or "Recepción de cisterna",
        created_at=now,
    )
    db.add(movement)
    db.commit()
    db.refresh(delivery)
    return CommandResponse(data={
        "id": delivery.id,
        "tank_id": delivery.tank_id,
        "volume": delivery.volume,
        "new_volume": new_vol,
        "delivery_date": delivery.delivery_date.isoformat(),
    })


def seed_tanks_if_empty(db: Session) -> None:
    """Prepopulate database with default tank configuration if empty."""
    if db.query(TankConfiguration).count() == 0:
        initial_tanks = [
            TankConfiguration(tank_id=1, tank_name="Tanque 1", product_code="Regular Unleaded", capacity=100000.0, max_height_mm=3500.0, status="active"),
            TankConfiguration(tank_id=2, tank_name="Tanque 2", product_code="Diesel", capacity=100000.0, max_height_mm=3500.0, status="active"),
            TankConfiguration(tank_id=3, tank_name="Tanque 3", product_code="LPG", capacity=100000.0, max_height_mm=3500.0, status="active"),
        ]
        db.add_all(initial_tanks)
        db.commit()


@router.get(
    "/tanks/db-configuration",
    response_model=CommandResponse,
    summary="Obtener configuración de tanques desde BD",
    description="Retorna la lista de tanques configurados en la base de datos local y realiza la precarga inicial si está vacía.",
)
def get_tanks_db_configuration(db: Session = Depends(get_db)) -> CommandResponse:
    """Obtiene la configuración de los tanques de la base de datos."""
    seed_tanks_if_empty(db)
    configs = db.query(TankConfiguration).order_by(TankConfiguration.tank_id).all()
    serialized = [
        {
            "id": f"T-{str(c.tank_id).zfill(2)}",
            "db_id": c.tank_id,
            "name": c.tank_name,
            "fuelType": c.product_code,
            "maxCapacity": c.capacity,
            "maxHeightMm": c.max_height_mm,
            "status": c.status,
            "location": c.location,
        }
        for c in configs
    ]
    return CommandResponse(data=serialized)


@router.get(
    "/tanks/inventory-summary",
    response_model=CommandResponse,
    summary="Resumen y diagnóstico de inventario de tanques y sondas ATG",
)
def get_tank_inventory_summary(
    refresh: bool = Query(default=False, description="Si true, consulta en vivo al PTS-2."),
    client: PTS2Client = Depends(get_pts2_client),
    db: Session = Depends(get_db),
) -> CommandResponse:
    """Combina configuración local, estado real de sondas ATG y último nivel válido en BD."""
    seed_tanks_if_empty(db)
    db_tanks = db.query(TankConfiguration).order_by(TankConfiguration.tank_id.asc()).all()

    pts2_reachable = False
    probes_config: list[dict[str, Any]] = []
    live_probe_map: dict[int, dict[str, Any]] = {}

    if refresh:
        try:
            cfg = client.request_data("GetProbesConfiguration", None) or {}
            pts2_reachable = True
            probes_config = list(cfg.get("Probes") or [])
        except Exception:
            pts2_reachable = False
        try:
            meas_list = [m.model_dump(by_alias=True, exclude_none=True) for m in client.probes.get_all_measurements()]
            pts2_reachable = True
            for item in meas_list:
                pid = int(item.get("Probe") or item.get("Tank") or 0)
                if pid <= 0:
                    continue
                live_probe_map[pid] = item
                if _is_probe_online(item):
                    live_state.update_tank(pid, item)
                else:
                    live_state.update_tank(
                        pid,
                        {"Probe": pid, "Status": item.get("Status") or "Offline", "DateTime": item.get("DateTime")},
                        merge=True,
                    )
        except Exception:
            pass
    else:
        cached = live_state.get_all_tanks(max_age_seconds=300.0)
        for pid, snap in cached.items():
            live_probe_map[int(pid)] = snap
        try:
            cfg = client.request_data("GetProbesConfiguration", None) or {}
            pts2_reachable = True
            probes_config = list(cfg.get("Probes") or [])
        except Exception:
            pts2_reachable = bool(cached)

    probe_cfg_by_id = {int(p.get("Id", 0)): p for p in probes_config if p.get("Id") is not None}

    # Detectar colisiones de dirección (ej. todas las sondas en DISP / Address 1)
    addr_groups: dict[tuple[str, int], list[int]] = defaultdict(list)
    for p in probes_config:
        if p.get("Id") is None or p.get("Address") is None:
            continue
        key = (str(p.get("Port") or ""), int(p.get("Address")))
        addr_groups[key].append(int(p["Id"]))
    duplicate_addresses = [
        {"port": port, "address": addr, "probe_ids": sorted(ids)}
        for (port, addr), ids in addr_groups.items()
        if len(ids) > 1
    ]

    probes_online: list[int] = []
    probes_offline: list[int] = []
    issues: list[dict[str, str]] = []
    tanks_out: list[dict[str, Any]] = []

    for c in db_tanks:
        tid = int(c.tank_id)
        live = live_probe_map.get(tid)
        is_online = _is_probe_online(live)
        raw_status = str((live or {}).get("Status") or "").strip()
        if is_online:
            probe_status = "Online"
            probes_online.append(tid)
        elif live and raw_status.lower() == "error":
            probe_status = "Error"
            probes_offline.append(tid)
        elif live:
            probe_status = "Offline"
            probes_offline.append(tid)
        else:
            probe_status = "Unknown"
            probes_offline.append(tid)

        db_vol, db_src, db_ts = _last_known_tank_volume(db, tid)

        if is_online and live and (live.get("ProductVolume") is not None or live.get("product_volume") is not None):
            current_vol = float(live.get("ProductVolume") if live.get("ProductVolume") is not None else live.get("product_volume") or 0.0)
            vol_source = "atg_live"
            last_reading_at = str(live.get("DateTime") or live.get("date_time") or "") or db_ts
            temp_c = live.get("Temperature") if live.get("Temperature") is not None else live.get("temperature")
            water_vol = live.get("WaterVolume") if live.get("WaterVolume") is not None else live.get("water_volume")
            height_mm = live.get("ProductHeight") if live.get("ProductHeight") is not None else live.get("product_level")
        else:
            current_vol = float(db_vol) if db_vol is not None else 0.0
            vol_source = db_src
            last_reading_at = db_ts
            temp_c = None
            water_vol = None
            height_mm = None

        last_del = (
            db.query(InTankDelivery)
            .filter(InTankDelivery.tank_id == tid)
            .order_by(InTankDelivery.delivery_date.desc(), InTankDelivery.id.desc())
            .first()
        )
        p_cfg = probe_cfg_by_id.get(tid) or {}

        tanks_out.append({
            "id": f"T-{str(tid).zfill(2)}",
            "db_id": tid,
            "name": c.tank_name or f"Tanque {tid}",
            "fuel_type": c.product_code or "Regular Unleaded",
            "capacity": float(c.capacity or 0.0),
            "max_height_mm": float(c.max_height_mm or 3500.0),
            "current_volume": round(current_vol, 3),
            "volume_source": vol_source,
            "probe_status": probe_status,
            "probe_port": str(p_cfg.get("Port") or ""),
            "probe_address": p_cfg.get("Address"),
            "temperature_c": float(temp_c) if temp_c is not None else None,
            "water_volume": float(water_vol) if water_vol is not None else None,
            "product_height_mm": float(height_mm) if height_mm is not None else None,
            "last_reading_at": last_reading_at,
            "last_delivery_at": last_del.delivery_date.isoformat() if last_del and last_del.delivery_date else None,
            "last_delivery_volume": round(float(last_del.volume), 2) if last_del and last_del.volume is not None else None,
        })

    if not pts2_reachable:
        issues.append({
            "severity": "error",
            "title": "Controlador PTS-2 sin respuesta para sondas",
            "detail": "No fue posible consultar GetProbesConfiguration. Se muestra el último inventario válido almacenado en base de datos.",
        })
    if probes_offline:
        issues.append({
            "severity": "warning",
            "title": f"{len(probes_offline)} sonda(s) reportan estado Offline en el PTS-2",
            "detail": (
                f"Sondas sin telemetría: {', '.join(str(p) for p in sorted(probes_offline))}. "
                "GasNova conserva el último nivel válido en BD para evitar mostrar 0 o falsas alertas de tanque bajo."
            ),
        })
    for dup in duplicate_addresses:
        issues.append({
            "severity": "warning",
            "title": f"Posible colisión de dirección en puerto {dup['port']}",
            "detail": (
                f"Las sondas {', '.join(str(p) for p in dup['probe_ids'])} comparten la dirección "
                f"{dup['address']} en el puerto {dup['port']}. Verifique el direccionamiento RS-485/telemedidor en el PTS-2."
            ),
        })

    return CommandResponse(data={
        "tanks": tanks_out,
        "diagnostics": {
            "pts2_reachable": pts2_reachable,
            "probes_configured": len(probes_config),
            "probes_online": sorted(probes_online),
            "probes_offline": sorted(probes_offline),
            "duplicate_addresses": duplicate_addresses,
            "probes_config": probes_config,
            "issues": issues,
        },
    })


@router.get(
    "/tanks/movements",
    response_model=CommandResponse,
    summary="Historial unificado de movimientos y mediciones de tanques",
)
def list_tank_movements(
    tank_id: Optional[int] = Query(default=None, ge=1),
    movement_type: Optional[str] = Query(default=None),
    source: Optional[str] = Query(default=None),
    limit: int = Query(default=150, ge=1, le=500),
    db: Session = Depends(get_db),
) -> CommandResponse:
    """Unifica mermas, ajustes, mediciones manuales, entregas históricas y lecturas del telemedidor."""
    events: list[dict[str, Any]] = []
    linked_delivery_refs: set[str] = set()

    mov_q = db.query(TankInventoryMovement)
    if tank_id is not None:
        mov_q = mov_q.filter(TankInventoryMovement.tank_id == tank_id)
    for row in mov_q.order_by(TankInventoryMovement.created_at.desc(), TankInventoryMovement.id.desc()).limit(limit).all():
        if row.reference and row.reference.startswith("DELIVERY-"):
            linked_delivery_refs.add(row.reference)
        events.append(_serialize_movement_row(row))

    # Incluir entregas históricas previas a TankInventoryMovement
    del_q = db.query(InTankDelivery)
    if tank_id is not None:
        del_q = del_q.filter(InTankDelivery.tank_id == tank_id)
    for dlv in del_q.order_by(InTankDelivery.delivery_date.desc(), InTankDelivery.id.desc()).limit(limit).all():
        ref = f"DELIVERY-{dlv.id}"
        if ref in linked_delivery_refs:
            continue
        note_parts = [p for p in [dlv.notes, f"Chofer: {dlv.driver_name}" if dlv.driver_name else "", f"Cisterna: {dlv.truck_number}" if dlv.truck_number else ""] if p]
        events.append({
            "id": f"dlv-{dlv.id}",
            "db_id": dlv.id,
            "tank_id": dlv.tank_id,
            "movement_type": "delivery",
            "source": "delivery",
            "previous_volume": None,
            "new_volume": None,
            "delta_volume": round(float(dlv.volume or 0.0), 3),
            "product_height_mm": None,
            "water_height_mm": None,
            "temperature_c": None,
            "reference": ref,
            "operator_name": dlv.driver_name or "",
            "notes": " · ".join(note_parts) or "Entrega de cisterna",
            "created_at": dlv.delivery_date.isoformat() if dlv.delivery_date else (dlv.created_at.isoformat() if dlv.created_at else None),
        })

    # Incluir últimas lecturas históricas del telemedidor (TankMeasurement)
    meas_q = db.query(TankMeasurement).filter(TankMeasurement.volume > 0)
    if tank_id is not None:
        meas_q = meas_q.filter(TankMeasurement.tank_id == tank_id)
    for m in meas_q.order_by(TankMeasurement.measurement_time.desc(), TankMeasurement.id.desc()).limit(40).all():
        events.append({
            "id": f"atg-{m.id}",
            "db_id": m.id,
            "tank_id": m.tank_id,
            "movement_type": "atg_reading",
            "source": "atg_probe",
            "previous_volume": None,
            "new_volume": round(float(m.volume or 0.0), 3),
            "delta_volume": 0.0,
            "product_height_mm": round(float(m.height), 2) if m.height is not None else None,
            "water_height_mm": None,
            "temperature_c": round(float(m.temperature), 2) if m.temperature is not None else None,
            "reference": f"Sonda #{m.probe_id or m.tank_id}",
            "operator_name": "Telemedidor ATG",
            "notes": "Lectura automática de sonda",
            "created_at": m.measurement_time.isoformat() if m.measurement_time else (m.created_at.isoformat() if m.created_at else None),
        })

    if movement_type and movement_type != "all":
        events = [e for e in events if e["movement_type"] == movement_type]
    if source and source != "all":
        events = [e for e in events if e["source"] == source]

    events.sort(key=lambda e: e["created_at"] or "", reverse=True)
    return CommandResponse(data=events[:limit])


@router.post(
    "/tanks/{tank_id}/movements",
    response_model=CommandResponse,
    summary="Registrar merma, ajuste, reajuste, medición manual o lectura ATG",
)
def create_tank_movement(
    req: TankMovementCreate,
    tank_id: int = Path(..., ge=1),
    db: Session = Depends(get_db),
) -> CommandResponse:
    mtype = req.movement_type.strip().lower()
    if mtype not in VALID_MOVEMENT_TYPES:
        raise HTTPException(
            status_code=422,
            detail=f"movement_type inválido. Valores permitidos: {', '.join(VALID_MOVEMENT_TYPES)}.",
        )

    prev_vol, _, _ = _last_known_tank_volume(db, tank_id)
    base_prev = float(prev_vol or 0.0)

    if mtype in ("manual_measurement", "recalibration", "atg_reading"):
        target = req.new_volume if req.new_volume is not None else req.volume
        if target is None or float(target) < 0:
            raise HTTPException(status_code=422, detail="Debes indicar el volumen medido (>= 0).")
        new_vol = round(float(target), 3)
        delta_vol = round(new_vol - base_prev, 3) if prev_vol is not None else 0.0
    elif mtype == "shrinkage":
        if req.volume is None or float(req.volume) <= 0:
            raise HTTPException(status_code=422, detail="La merma debe ser mayor a 0.")
        delta_vol = -round(abs(float(req.volume)), 3)
        new_vol = round(base_prev + delta_vol, 3)
        if new_vol < 0:
            raise HTTPException(status_code=422, detail=f"La merma excede el nivel actual del tanque ({base_prev:.2f} L).")
    elif mtype == "delivery":
        if req.volume is None or float(req.volume) <= 0:
            raise HTTPException(status_code=422, detail="La entrega debe ser mayor a 0.")
        delta_vol = round(abs(float(req.volume)), 3)
        new_vol = round(base_prev + delta_vol, 3)
    else:  # adjustment
        if req.volume is None or float(req.volume) == 0:
            raise HTTPException(status_code=422, detail="El ajuste debe ser distinto de 0 (positivo o negativo).")
        delta_vol = round(float(req.volume), 3)
        new_vol = round(base_prev + delta_vol, 3)
        if new_vol < 0:
            raise HTTPException(status_code=422, detail=f"El ajuste negativo deja el tanque por debajo de 0 (actual: {base_prev:.2f} L).")

    default_source = {
        "delivery": "delivery",
        "atg_reading": "atg_probe",
        "manual_measurement": "manual",
        "shrinkage": "manual",
        "adjustment": "manual",
        "recalibration": "system",
    }[mtype]
    source = (req.source or default_source).strip().lower()

    now = datetime.datetime.now()
    ref = (req.reference or "").strip()
    if mtype == "delivery":
        dlv = InTankDelivery(
            tank_id=tank_id,
            delivery_date=now,
            volume=delta_vol,
            driver_name=(req.operator_name or "").strip() or None,
            notes=(req.notes or "").strip() or None,
        )
        db.add(dlv)
        db.flush()
        if not ref:
            ref = f"DELIVERY-{dlv.id}"

    mov = TankInventoryMovement(
        tank_id=tank_id,
        movement_type=mtype,
        source=source,
        previous_volume=round(base_prev, 3) if prev_vol is not None else None,
        new_volume=new_vol,
        delta_volume=delta_vol,
        product_height_mm=req.product_height_mm,
        water_height_mm=req.water_height_mm,
        temperature_c=req.temperature_c,
        reference=ref or None,
        operator_name=(req.operator_name or "").strip() or None,
        notes=(req.notes or "").strip() or None,
        created_at=now,
    )
    db.add(mov)
    db.commit()
    db.refresh(mov)
    return CommandResponse(data={
        "movement": _serialize_movement_row(mov),
        "new_volume": new_vol,
    })
