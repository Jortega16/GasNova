"""SQLAlchemy ORM models for GasNova database."""

from __future__ import annotations

from datetime import datetime
from typing import Optional

from sqlalchemy import Column, Integer, String, Float, DateTime, Boolean, ForeignKey, Index, JSON
from sqlalchemy.sql import func

from .database import Base


class SaleIdentity:
    sale_key = Column(String(64), nullable=True, unique=True)
    controller_id = Column(String(100), nullable=True)
    native_unit = Column(String(10), nullable=True)
    native_volume = Column(Float, nullable=True)
    native_price = Column(Float, nullable=True)
    volume_liters = Column(Float, nullable=True)
    price_per_liter = Column(Float, nullable=True)


class PumpTransaction(SaleIdentity, Base):
    """Registro de transacciones de bombas."""

    __tablename__ = "pump_transactions"

    id = Column(Integer, primary_key=True, index=True)
    pump_id = Column(Integer, nullable=False, index=True)
    transaction_id = Column(Integer, nullable=False)
    nozzle = Column(Integer, nullable=True)
    fuel_type = Column(String(50), nullable=True, index=True, comment="Tipo de combustible: Regular Unleaded, Diesel, etc.")
    volume = Column(Float, nullable=True, comment="Volumen en litros")
    tc_volume = Column(Float, nullable=True, comment="Volumen compensado por temperatura (TCVolume jsonPTS)")
    amount = Column(Float, nullable=True, comment="Monto en moneda local")
    unit_price = Column(Float, nullable=True, comment="Precio por unidad")
    total_volume = Column(Float, nullable=True, comment="Contador total de volumen acumulado en la bomba (TotalVolume jsonPTS)")
    total_amount = Column(Float, nullable=True, comment="Contador total de monto acumulado en la bomba (TotalAmount jsonPTS)")
    flow_rate = Column(Integer, nullable=True, comment="Caudal de despacho en unidades/min (FlowRate jsonPTS)")
    start_time = Column(DateTime, nullable=True)
    end_time = Column(DateTime, nullable=True)
    status = Column(String(50), nullable=True, comment="Estado: completed, cancelled, etc")
    is_paid = Column(Boolean, nullable=True, comment="Transacción cobrada (IsPaid jsonPTS)")
    is_offline = Column(Boolean, nullable=True, comment="Despacho en modo offline/manual (IsOffline jsonPTS)")
    shift_number = Column(Integer, nullable=True, comment="Número de turno del PTS-2 (ShiftNumber jsonPTS)")
    rfid_tag = Column(String(64), nullable=True, comment="Tag RFID usado en la autorización (Tag jsonPTS)")
    pts_user_id = Column(Integer, nullable=True, comment="ID de usuario PTS-2 que autorizó (UserId jsonPTS)")
    sync_source = Column(String(30), nullable=True, index=True, comment="Origen: websocket | sd_recovery | manual")
    shift_id = Column(String(50), nullable=True, index=True)
    payment_type = Column(String(50), nullable=True)
    document_type = Column(String(50), nullable=True)
    document_number = Column(String(100), nullable=True)
    payment_reference = Column(String(100), nullable=True)
    cashier_name = Column(String(100), nullable=True)
    source_pending_trx_id = Column(String(50), nullable=True, index=True)
    fiscal_document_id = Column(Integer, nullable=True, index=True)
    station_code = Column(String(50), nullable=True)
    pos_terminal_code = Column(String(50), nullable=True)
    raw_payload = Column(JSON, nullable=True)
    created_at = Column(DateTime, server_default=func.now(), nullable=False)
    updated_at = Column(DateTime, server_default=func.now(), onupdate=func.now())


    __table_args__ = (Index("idx_pump_transaction", "pump_id", "transaction_id"),)


class TankMeasurement(Base):
    """Registro de mediciones de tanques."""

    __tablename__ = "tank_measurements"

    id = Column(Integer, primary_key=True, index=True)
    tank_id = Column(Integer, nullable=False, index=True)
    probe_id = Column(Integer, nullable=True)
    height = Column(Float, nullable=True, comment="Altura en milímetros")
    volume = Column(Float, nullable=True, comment="Volumen en litros")
    temperature = Column(Float, nullable=True, comment="Temperatura en °C")
    product_code = Column(String(50), nullable=True, comment="Código del producto")
    measurement_time = Column(DateTime, nullable=False)
    created_at = Column(DateTime, server_default=func.now(), nullable=False)

    __table_args__ = (Index("idx_tank_measurement", "tank_id", "measurement_time"),)


class SystemAlert(Base):
    """Registro de alertas del sistema."""

    __tablename__ = "system_alerts"

    id = Column(Integer, primary_key=True, index=True)
    alert_code = Column(Integer, nullable=False, index=True)
    alert_type = Column(String(50), nullable=False, comment="Tipo: warning, error, critical")
    description = Column(String(500), nullable=True)
    device_id = Column(Integer, nullable=True, comment="ID de dispositivo afectado")
    resolved = Column(Boolean, default=False, nullable=False)
    resolved_at = Column(DateTime, nullable=True)
    alert_time = Column(DateTime, nullable=False)
    created_at = Column(DateTime, server_default=func.now(), nullable=False)

    __table_args__ = (Index("idx_alert_time", "alert_time"),)


class InTankDelivery(Base):
    """Registro de entregas internas en tanques."""

    __tablename__ = "in_tank_deliveries"

    id = Column(Integer, primary_key=True, index=True)
    tank_id = Column(Integer, nullable=False, index=True)
    delivery_date = Column(DateTime, nullable=False)
    volume = Column(Float, nullable=False, comment="Volumen entregado en litros")
    product_code = Column(String(50), nullable=True)
    driver_name = Column(String(100), nullable=True)
    truck_number = Column(String(50), nullable=True)
    notes = Column(String(500), nullable=True)
    created_at = Column(DateTime, server_default=func.now(), nullable=False)

    __table_args__ = (Index("idx_delivery_date", "tank_id", "delivery_date"),)


class PumpConfiguration(Base):
    """Configuración de bombas."""

    __tablename__ = "pump_configuration"

    id = Column(Integer, primary_key=True, index=True)
    pump_id = Column(Integer, unique=True, nullable=False, index=True)
    pump_name = Column(String(100), nullable=True)
    status = Column(String(50), default="active", nullable=False)
    location = Column(String(200), nullable=True)
    nozzles_count = Column(Integer, default=1)
    # Mapeo persistente de mangueras: [{nozzle, fuel_grade_id, fuel_type, name}, ...]
    nozzles_json = Column(JSON, nullable=True)
    created_at = Column(DateTime, server_default=func.now(), nullable=False)
    updated_at = Column(DateTime, server_default=func.now(), onupdate=func.now())


class TankConfiguration(Base):
    """Configuración de tanques."""

    __tablename__ = "tank_configuration"

    id = Column(Integer, primary_key=True, index=True)
    tank_id = Column(Integer, unique=True, nullable=False, index=True)
    tank_name = Column(String(100), nullable=True)
    product_code = Column(String(50), nullable=True)
    capacity = Column(Float, nullable=True, comment="Capacidad en litros")
    max_height_mm = Column(Float, nullable=True, default=3500.0, comment="Altura máxima local de la geometría del tanque")
    status = Column(String(50), default="active", nullable=False)
    location = Column(String(200), nullable=True)
    created_at = Column(DateTime, server_default=func.now(), nullable=False)
    updated_at = Column(DateTime, server_default=func.now(), onupdate=func.now())


class User(Base):
    """Modelo para perfiles de operadores de GasNova."""

    __tablename__ = "users"

    id = Column(String(50), primary_key=True, index=True)
    name = Column(String(100), nullable=False)
    username = Column(String(50), unique=True, nullable=False, index=True)
    role = Column(String(50), nullable=False)
    avatar = Column(String(50), nullable=True)
    pin = Column(String(200), nullable=False)  # salt:hash (pbkdf2_hmac), ver security.hash_pin
    status = Column(String(50), default="Active", nullable=False)
    must_change_pin = Column(Boolean, default=False, nullable=False, server_default="false")
    created_at = Column(DateTime, server_default=func.now(), nullable=False)


class Shift(Base):
    """Modelo para registro de control de turnos."""

    __tablename__ = "shifts"

    id = Column(Integer, primary_key=True, index=True)
    shift_id = Column(String(50), unique=True, nullable=False, index=True)
    operator_name = Column(String(100), nullable=False)
    start_time = Column(String(100), nullable=True)
    end_time = Column(String(100), nullable=True)
    status = Column(String(50), default="Active", nullable=False)
    opening_counters = Column(
        JSON,
        nullable=True,
        comment="Snapshot PumpGetTotals por cara al abrir el turno [{pump_id, volume, amount, ...}]",
    )
    created_at = Column(DateTime, server_default=func.now(), nullable=False)


class DbScheduledPrice(Base):
    """Modelo para programaciones de precios a futuro."""

    __tablename__ = "scheduled_prices"

    id = Column(String(50), primary_key=True, index=True)
    date_time = Column(String(100), nullable=False)
    fuel_type = Column(String(100), nullable=False)
    new_price = Column(Float, nullable=False)
    results = Column(JSON, nullable=True)
    status = Column(String(50), default="Pending", nullable=False)
    created_at = Column(DateTime, server_default=func.now(), nullable=False)


class SystemSetting(Base):
    """Modelo para configuraciones de parámetros del sistema."""

    __tablename__ = "system_settings"

    key = Column(String(100), primary_key=True, index=True)
    value = Column(String(500), nullable=False)


class BillingIntegration(Base):
    """Configuración de facturación por empresa y ambiente."""
    __tablename__ = "billing_integrations"
    id = Column(Integer, primary_key=True, index=True)
    tenant_id = Column(String(100), nullable=False, index=True)
    name = Column(String(150), nullable=False)
    environment = Column(String(12), nullable=False, default="sandbox")
    endpoint = Column(String(500), nullable=False)
    secret_ref = Column(String(150), nullable=True)
    api_mode = Column(String(10), nullable=False, default="legacy")
    series = Column(String(32), nullable=False, default="W01")
    test_mode = Column(Boolean, nullable=False, default=True)
    country_code = Column(String(4), nullable=False, default="CR")
    currency = Column(String(8), nullable=False, default="CRC")
    enabled = Column(Boolean, nullable=False, default=True)
    created_at = Column(DateTime, server_default=func.now(), nullable=False)
    updated_at = Column(DateTime, server_default=func.now(), onupdate=func.now())


    __table_args__ = (Index("uq_billing_integration_tenant_env", "tenant_id", "environment", unique=True),)


class PendingTransaction(SaleIdentity, Base):
    """Registro de transacciones de manguera pendientes (despachos en cola transitoria)."""

    __tablename__ = "pending_transactions"

    id = Column(Integer, primary_key=True, index=True)
    trx_id = Column(String(50), unique=True, nullable=False, index=True)
    pump_id = Column(Integer, nullable=False, index=True)
    nozzle = Column(Integer, nullable=False)
    volume = Column(Float, nullable=False, comment="Volumen en litros")
    amount = Column(Float, nullable=False, comment="Monto cobrado")
    fuel_type = Column(String(50), nullable=False)
    pts_transaction_id = Column(String(100), nullable=True, index=True)
    raw_payload = Column(JSON, nullable=True)
    shift_id = Column(String(50), nullable=True, index=True)
    started_at = Column(DateTime, nullable=True)
    completed_at = Column(DateTime, nullable=True)
    status = Column(String(50), default="Pending", nullable=False)
    station_code = Column(String(50), nullable=True)
    pos_terminal_code = Column(String(50), nullable=True)
    created_at = Column(DateTime, server_default=func.now(), nullable=False)


class ShiftClosure(Base):
    """Resumen congelado del cierre formal de un turno."""

    __tablename__ = "shift_closures"

    id = Column(Integer, primary_key=True, index=True)
    shift_id = Column(String(50), nullable=False, index=True)
    operator_name = Column(String(100), nullable=False)
    opened_at = Column(String(100), nullable=True)
    closed_at = Column(String(100), nullable=True)
    total_sales = Column(Float, default=0.0, nullable=False)
    total_volume = Column(Float, default=0.0, nullable=False)
    transaction_count = Column(Integer, default=0, nullable=False)
    fuel_breakdown = Column(JSON, nullable=True)
    payment_breakdown = Column(JSON, nullable=True)
    pending_count = Column(Integer, default=0, nullable=False)
    closure_status = Column(String(50), default="Closed", nullable=False)
    counter_breakdown = Column(JSON, nullable=True, comment="Contadores mecánicos por cara al momento del cierre")
    created_at = Column(DateTime, server_default=func.now(), nullable=False)


class PumpEventLog(Base):
    """Evento crudo del PTS-2 conservado para auditoría técnica."""

    __tablename__ = "pump_event_logs"

    id = Column(Integer, primary_key=True, index=True)
    event_type = Column(String(100), nullable=False, index=True)
    pump_id = Column(Integer, nullable=True, index=True)
    nozzle = Column(Integer, nullable=True)
    pts_transaction_id = Column(String(100), nullable=True, index=True)
    raw_payload = Column(JSON, nullable=True)
    received_at = Column(DateTime, server_default=func.now(), nullable=False)


class DeviceUnit(Base):
    __tablename__ = "device_units"
    pump_id = Column(Integer, primary_key=True)
    native_unit = Column(String(10), nullable=False)


class ControllerEvent(Base):
    __tablename__ = "controller_events"
    id = Column(String(64), primary_key=True)
    controller_id = Column(String(100), nullable=False)
    event_type = Column(String(100), nullable=False)
    payload = Column(JSON, nullable=False)
    status = Column(String(30), nullable=False)
    reason = Column(String(500), nullable=True)
    sale_key = Column(String(64), nullable=True, index=True)
    close_state = Column(String(30), nullable=True)
    close_error = Column(String(500), nullable=True)
    created_at = Column(DateTime, server_default=func.now(), nullable=False)


class Reconciliation(Base):
    __tablename__ = "reconciliations"
    id = Column(String(36), primary_key=True)
    proposals = Column(JSON, nullable=False)
    created_at = Column(DateTime, server_default=func.now(), nullable=False)


class ReconciliationAudit(Base):
    __tablename__ = "reconciliation_audits"
    id = Column(String(80), primary_key=True)
    reconciliation_id = Column(String(36), nullable=False)
    actor = Column(String(100), nullable=False)
    before = Column(JSON, nullable=True)
    after = Column(JSON, nullable=False)
    created_at = Column(DateTime, server_default=func.now(), nullable=False)


class PumpAuthorization(Base):
    __tablename__ = "pump_authorizations"
    pump_id = Column(Integer, primary_key=True)
    shift_id = Column(String(50), nullable=True)
    authorized_at = Column(DateTime, nullable=False)


class FuelFiscalMapping(Base):
    """Mapeo fiscal por tipo de combustible para emisión en FacturacionOrba (CR/PE)."""

    __tablename__ = "fuel_fiscal_mapping"

    id = Column(Integer, primary_key=True, index=True)
    fuel_type = Column(String(60), unique=True, nullable=False, index=True)
    display_name = Column(String(120), nullable=True)
    product_code = Column(String(32), default="", nullable=False)
    cabys_code = Column(String(13), default="", nullable=False)
    unit_measure = Column(String(10), default="L", nullable=False)
    tax_rate = Column(Float, default=0.0, nullable=False)
    tip_afe_igv = Column(String(4), default="30", nullable=False)
    tax_treatment = Column(String(40), default="no_sujeto_sin_credito", nullable=False)
    updated_at = Column(DateTime, server_default=func.now(), onupdate=func.now())


class FiscalDocument(Base):
    """Cola outbox y registro persistente de comprobantes electrónicos emitidos vía Orba."""

    __tablename__ = "fiscal_documents"

    id = Column(Integer, primary_key=True, index=True)
    idempotency_key = Column(String(128), unique=True, nullable=False, index=True)
    shift_id = Column(String(50), nullable=True, index=True)
    pump_transaction_ids = Column(JSON, nullable=True)
    source_trx_ids = Column(JSON, nullable=True)
    country_code = Column(String(4), default="CR", nullable=False)
    environment = Column(String(10), default="STAG", nullable=False)
    document_type = Column(String(4), default="03", nullable=False)  # 01, 03, 07, 08
    reference_document_id = Column(Integer, nullable=True, index=True)
    orba_document_id = Column(Integer, nullable=True, index=True)

    serie = Column(String(16), nullable=True)
    correlativo = Column(String(32), nullable=True)
    consecutive = Column(String(40), nullable=True, index=True)
    fiscal_key = Column(String(64), nullable=True, index=True)
    digest_hash = Column(String(128), nullable=True)
    qr_string = Column(String(512), nullable=True)
    cpe_query_url = Column(String(500), nullable=True)
    cpe_user = Column(String(64), nullable=True)
    cpe_pass = Column(String(64), nullable=True)

    currency = Column(String(8), default="CRC", nullable=False)
    condition_of_sale = Column(String(4), default="01", nullable=False)
    credit_days = Column(Integer, default=0, nullable=False)
    payment_method = Column(String(4), default="01", nullable=False)
    payment_label = Column(String(50), nullable=True)
    vehicle_plate = Column(String(32), nullable=True)
    dispensed_at = Column(String(80), nullable=True)
    notes = Column(String(500), nullable=True)
    extra_fields_json = Column(JSON, nullable=True)
    cashier_name = Column(String(100), nullable=True)
    pump_label = Column(String(100), nullable=True)

    receiver_json = Column(JSON, nullable=True)
    emitter_json = Column(JSON, nullable=True)
    lines_json = Column(JSON, nullable=True)
    totals_json = Column(JSON, nullable=True)
    request_payload = Column(JSON, nullable=True)
    response_payload = Column(JSON, nullable=True)
    ticket_html_b64 = Column(String, nullable=True)

    status = Column(String(30), default="pending_emit", nullable=False, index=True)
    attempts = Column(Integer, default=0, nullable=False)
    next_retry_at = Column(DateTime, nullable=True, index=True)
    last_error = Column(String(1000), nullable=True)
    emitted_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, server_default=func.now(), nullable=False)
    updated_at = Column(DateTime, server_default=func.now(), onupdate=func.now())


class CrProvince(Base):
    """Catálogo territorial de Costa Rica — Provincias (código Hacienda 1..7)."""

    __tablename__ = "cr_provinces"

    id = Column(Integer, primary_key=True)
    code = Column(String(2), nullable=False, unique=True, index=True)
    name = Column(String(100), nullable=False)


class CrCanton(Base):
    """Catálogo territorial de Costa Rica — Cantones (código Hacienda 01..XX)."""

    __tablename__ = "cr_cantons"

    id = Column(Integer, primary_key=True)
    province_id = Column(Integer, ForeignKey("cr_provinces.id"), nullable=False, index=True)
    code = Column(String(2), nullable=False, index=True)
    name = Column(String(120), nullable=False)


class CrDistrict(Base):
    """Catálogo territorial de Costa Rica — Distritos (código Hacienda 01..XX)."""

    __tablename__ = "cr_districts"

    id = Column(Integer, primary_key=True)
    canton_id = Column(Integer, ForeignKey("cr_cantons.id"), nullable=False, index=True)
    province_id = Column(Integer, ForeignKey("cr_provinces.id"), nullable=False, index=True)
    code = Column(String(2), nullable=False, index=True)
    name = Column(String(120), nullable=False)


class FleetCard(Base):
    """Tarjeta de flota o fidelidad (Prepago, Pospago/Crédito o Fidelidad)."""

    __tablename__ = "fleet_cards"

    id = Column(Integer, primary_key=True, index=True)
    card_code = Column(String(64), unique=True, nullable=False, index=True)
    rfid_tag = Column(String(64), nullable=True, index=True)
    card_type = Column(String(20), nullable=False, default="prepaid", index=True)  # prepaid | postpaid | loyalty
    holder_name = Column(String(160), nullable=False)
    company_name = Column(String(160), nullable=True)
    identification = Column(String(30), nullable=True)
    email = Column(String(160), nullable=True)
    phone = Column(String(40), nullable=True)
    vehicle_plate = Column(String(32), nullable=True, index=True)
    allowed_fuels = Column(JSON, nullable=True)  # list[str] | None (all allowed)
    require_odometer = Column(Boolean, default=False, nullable=False)
    balance = Column(Float, default=0.0, nullable=False)
    credit_limit = Column(Float, default=0.0, nullable=False)
    credit_used = Column(Float, default=0.0, nullable=False)
    daily_limit = Column(Float, default=0.0, nullable=False)
    points_balance = Column(Integer, default=0, nullable=False)
    points_rate = Column(Float, default=1.0, nullable=False)
    discount_pct = Column(Float, default=0.0, nullable=False)
    status = Column(String(20), default="active", nullable=False, index=True)  # active | suspended | blocked
    notes = Column(String(500), nullable=True)
    last_used_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, server_default=func.now(), nullable=False)
    updated_at = Column(DateTime, server_default=func.now(), onupdate=func.now())


class FleetCardTransaction(Base):
    """Movimientos de saldo, crédito y puntos de tarjetas de flota/fidelidad."""

    __tablename__ = "fleet_card_transactions"

    id = Column(Integer, primary_key=True, index=True)
    card_id = Column(Integer, ForeignKey("fleet_cards.id"), nullable=False, index=True)
    tx_type = Column(String(24), nullable=False, index=True)  # charge | topup | payment | points_earn | points_redeem | adjustment
    amount = Column(Float, default=0.0, nullable=False)
    volume = Column(Float, default=0.0, nullable=False)
    points_delta = Column(Integer, default=0, nullable=False)
    balance_after = Column(Float, default=0.0, nullable=False)
    points_after = Column(Integer, default=0, nullable=False)
    fuel_type = Column(String(50), nullable=True)
    vehicle_plate = Column(String(32), nullable=True)
    odometer_km = Column(String(32), nullable=True)
    fiscal_document_id = Column(Integer, nullable=True)
    shift_id = Column(String(50), nullable=True)
    operator_name = Column(String(100), nullable=True)
    reference = Column(String(120), nullable=True)
    notes = Column(String(300), nullable=True)
    created_at = Column(DateTime, server_default=func.now(), nullable=False)


class TankInventoryMovement(Base):
    """Historial de movimientos de inventario de tanques (mermas, ajustes, vara, ATG, entregas)."""

    __tablename__ = "tank_inventory_movements"

    id = Column(Integer, primary_key=True, index=True)
    tank_id = Column(Integer, nullable=False, index=True)
    movement_type = Column(String(32), nullable=False, index=True)  # delivery | manual_measurement | atg_reading | shrinkage | adjustment | recalibration
    source = Column(String(24), nullable=False, index=True)  # manual | atg_probe | delivery | system
    previous_volume = Column(Float, nullable=True)
    new_volume = Column(Float, nullable=True)
    delta_volume = Column(Float, default=0.0, nullable=False)
    product_height_mm = Column(Float, nullable=True)
    water_height_mm = Column(Float, nullable=True)
    temperature_c = Column(Float, nullable=True)
    reference = Column(String(120), nullable=True)
    operator_name = Column(String(100), nullable=True)
    notes = Column(String(500), nullable=True)
    created_at = Column(DateTime, server_default=func.now(), nullable=False)
