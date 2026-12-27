export interface BackendPumpStatus {
  pump?: number;
  status?: string;
  nozzle?: number;
  transaction?: number | string;
  volume?: number;
  amount?: number;
  price?: number;
}

export interface BackendPriceItem {
  Nozzle: number;
  Price: number;
}

export interface BackendTankMeasurement {
  id?: number;
  tank_id?: number;
  probe_id?: number;
  height?: number;
  volume?: number;
  temperature?: number;
  product_code?: string;
  measurement_time?: string;
  ProductVolume?: number;
  product_volume?: number;
  Probe?: number;
  probe?: number;
}

export interface BackendPumpStatusItem {
  pump: number;
  status_type: string;
  nozzle?: number;
  fuel_grade_id?: number;
  fuel_grade_name?: string;
  volume?: number;
  amount?: number;
  price?: number;
  transaction?: number;
  nozzle_prices?: number[];
  last_volume?: number;
  last_amount?: number;
  last_transaction?: number;
  error?: string;
}

export interface BackendPumpsStatusAll {
  pumps: BackendPumpStatusItem[];
}

export interface BackendApiResponse<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface HealthData {
  ok: boolean;
  pts2?: { ok: boolean };
}

/** Fila de `counter_breakdown` guardada en un cierre de turno: contadores
 * mecánicos del PTS-2 (apertura/cierre) vs ventas del sistema (POS), por
 * cara — misma estructura que arma build_shift_counter_breakdown en el
 * backend (pump_counters.py). */
export interface ShiftCounterRow {
  pump_id: number;
  pump_name: string;
  opening_volume: number | null;
  closing_volume: number | null;
  opening_amount: number | null;
  closing_amount: number | null;
  mech_volume: number | null;
  mech_amount: number | null;
  system_volume: number;
  system_amount: number;
  diff_volume: number | null;
  dispatch_count: number;
  has_opening_snapshot: boolean;
}

/** Cierre de turno ya guardado — para revisar la reconciliación (mecánico
 * vs sistema) de un turno que ya cerró, sin depender del recibo impreso. */
export interface ShiftClosureRecord {
  id: number;
  shift_id: string;
  operator_name: string;
  opened_at: string | null;
  closed_at: string | null;
  total_sales: number;
  total_volume: number;
  transaction_count: number;
  fuel_breakdown: Array<{ fuel_type: string; volume: number; amount: number }>;
  payment_breakdown: Array<{ method: string; amount: number }>;
  pending_count: number;
  closure_status: string;
  counter_breakdown: ShiftCounterRow[];
}

export interface PrintReceiptParams {
  doc_type: string;
  doc_number: string;
  station_name?: string;
  station_ruc?: string;
  shift_id?: string;
  pump_name: string;
  fuel_type: string;
  volume_gal: number;
  unit_price: number;
  total_amount: number;
  payment_type: string;
  cashier_name?: string;
  client_name?: string;
  client_ruc?: string;
  date_time?: string;
  print_station_id?: string;
}

export interface PrintClosureParams {
  shift_id: string;
  shift_name?: string;
  operator_name: string;
  start_time: string;
  end_time: string;
  total_sales: number;
  total_volume: number;
  transaction_count: number;
  fuel_breakdown?: unknown[];
  payment_breakdown?: unknown[];
  counter_breakdown?: unknown[];
  print_station_id?: string;
}

export interface PrintNextShiftParams {
  shift_id: string;
  shift_name?: string;
  previous_shift_id?: string;
  previous_shift_name?: string;
  operator_name: string;
  start_time: string;
  print_station_id?: string;
}

export interface PrintStation {
  id: string;
  name: string;
  mode: "local" | "network" | "agent";
  target: string;
}

export interface CreateUserParams {
  username: string;
  name: string;
  role: string;
  avatar?: string;
  pin: string;
  status?: string;
  must_change_pin?: boolean;
}

export interface UpdateUserParams {
  name?: string;
  role?: string;
  avatar?: string;
  status?: string;
  pin?: string;
  must_change_pin?: boolean;
}

export interface ScheduledPriceCreateParams {
  id: string;
  date_time: string;
  fuel_type: string;
  new_price: number;
}

export interface PendingTransactionProcessParams {
  payment_type?: string;
  status?: string;
  document_type?: string;
  document_number?: string;
  payment_reference?: string;
  cashier_name?: string;
  shift_id?: string;
}


export type AutomaticOperationState = 'On' | 'Off';
export interface PumpAutomaticOperation {
  Pump: number;
  State: AutomaticOperationState;
  AutoCloseTransaction: AutomaticOperationState;
}


export interface PumpLastSavedTotals {
  Pump: number;
  Nozzles: {
    Nozzle: number;
    FuelGradeId?: number;
    FuelGradeName?: string;
    Volume: number;
    Amount: number;
  }[];
  source: 'PumpGetLastSavedTotals';
  native_unit: 'L' | 'galUS' | null;
  queried_at: string;
}

export interface FuelFiscalMappingItem {
  id?: number;
  fuel_type: string;
  display_name: string;
  product_code: string;
  cabys_code: string;
  unit_measure: string;
  tax_rate: number;
  tip_afe_igv: string;
  tax_treatment: string;
}

export interface BillingEmitterProfile {
  tenant?: {
    id?: number;
    name?: string;
    trade_name?: string;
    identification?: string;
    identification_label?: string;
    country_code?: 'CR' | 'PE' | string;
    address?: string;
    phone?: string;
    email?: string;
    activity_code?: string;
  };
  branch?: { id?: number | null; code?: string; name?: string };
  terminal?: { id?: number | null; code?: string; name?: string };
  integration?: {
    default_serie?: string;
    es_prueba?: boolean;
    environment?: string;
    cpe_query_url?: string;
    currency_default?: string;
  };
  fiscal_rules?: {
    schema_version?: string;
    boleta_id_threshold?: number | null;
    requires_cabys?: boolean;
    supports_plate_attr?: boolean;
    default_tax_rate?: number;
  };
}

export interface BillingConfig {
  enabled: boolean;
  base_url: string;
  api_key_masked: string;
  has_api_key: boolean;
  api_mode?: 'v2' | 'cnx';
  country_code: 'CR' | 'PE';
  es_prueba: boolean;
  default_serie: string;
  currency: string;
  auto_emit: boolean;
  auto_print: boolean;
  emitter_profile: BillingEmitterProfile | null;
  sandbox_url: string;
  prod_url: string;
  fuel_mappings: FuelFiscalMappingItem[];
}

export interface CrProvinceItem {
  id: number;
  code: string;
  name: string;
}

export interface CrCantonItem {
  id: number;
  province_id: number;
  code: string;
  name: string;
}

export interface CrDistrictItem {
  id: number;
  canton_id: number;
  province_id: number;
  code: string;
  name: string;
}

export interface CrLocationsTree {
  provinces: CrProvinceItem[];
  cantons: CrCantonItem[];
  districts: CrDistrictItem[];
}

export interface CustomerLookupResult {
  found: boolean;
  unavailable?: boolean;
  source?: string;
  identification?: string;
  identification_type?: string;
  name?: string;
  email?: string;
  phone?: string;
  address?: string;
  province?: string;
  canton?: string;
  district?: string;
  province_name?: string;
  canton_name?: string;
  district_name?: string;
  otras_senas?: string;
  activities?: Array<{ code: string; name: string }>;
  selected_activity_code?: string;
}

export interface FiscalExtraField {
  label: string;
  value: string;
}

export interface FiscalDocumentRecord {
  id: number;
  idempotency_key: string;
  shift_id?: string | null;
  country_code: 'CR' | 'PE' | string;
  environment: string;
  document_type: string;
  reference_document_id?: number | null;
  orba_document_id?: number | null;
  serie?: string | null;
  correlativo?: string | null;
  consecutive?: string | null;
  fiscal_key?: string | null;
  digest_hash?: string | null;
  qr_string?: string | null;
  cpe_query_url?: string | null;
  cpe_user?: string | null;
  cpe_pass?: string | null;
  currency: string;
  condition_of_sale: string;
  credit_days: number;
  payment_method: string;
  payment_label?: string | null;
  vehicle_plate?: string | null;
  dispensed_at?: string | null;
  notes?: string | null;
  extra_fields?: FiscalExtraField[];
  observations?: string | null;
  cashier_name?: string | null;
  pump_label?: string | null;
  receiver: Record<string, string>;
  emitter: Record<string, string>;
  reference?: {
    document_type?: string;
    number?: string;
    code?: string;
    reason?: string;
  } | null;
  lines: Array<Record<string, unknown>>;
  totals: Record<string, unknown>;
  ticket_html_b64?: string | null;
  status: string;
  attempts: number;
  last_error?: string | null;
  emitted_at?: string | null;
  created_at?: string | null;
}

export interface EmitFiscalPayload {
  document_type: '01' | '03';
  lines: Array<{
    trx_id?: string;
    pump_transaction_id?: number;
    pump_id?: number;
    pump_name?: string;
    fuel_type: string;
    description?: string;
    volume: number;
    unit_price?: number;
    amount: number;
    dispensed_at?: string;
  }>;
  receiver?: {
    identification_type?: string;
    identification?: string;
    name?: string;
    email?: string;
    phone?: string;
    address?: string;
    province?: string;
    canton?: string;
    district?: string;
    otras_senas?: string;
    activity_code?: string;
  };
  payment_method: string;
  payment_label?: string;
  condition_of_sale: '01' | '02';
  credit_days?: number;
  vehicle_plate?: string;
  notes?: string;
  extra_fields?: FiscalExtraField[];
  shift_id?: string;
  cashier_name?: string;
  print_receipt?: boolean;
  print_station_id?: string | null;
  idempotency_key?: string;
}

export interface FiscalPaymentCatalogItem {
  code: string;
  label: string;
  orba_code?: string;
}

export type PosPaymentCategory = 'cash' | 'card' | 'transfer' | 'other';

export interface PosPaymentMethodConfig {
  id: string;
  name: string;
  short_label: string;
  hacienda_code: string;
  sunat_code: string;
  category: PosPaymentCategory;
  enabled: boolean;
  is_default: boolean;
  sort_order: number;
}

export interface PosPaymentMethodsCatalogs {
  CR: FiscalPaymentCatalogItem[];
  PE: FiscalPaymentCatalogItem[];
}

export interface MonthlyAnalyticsPoint {
  label: string;
  sales: number;
  volume: number;
  transactions: number;
  date?: string;
  month?: string;
  short_label?: string;
  hour?: number;
  weekday?: number;
}

export interface MonthlyAnalyticsData {
  selected_month: string;
  selected_label: string;
  prev_month: string | null;
  prev_label: string | null;
  available_months: Array<{
    month: string;
    label: string;
    sales: number;
    volume: number;
    transactions: number;
  }>;
  summary: {
    total_sales: number;
    prev_month_sales: number;
    sales_delta_pct: number | null;
    total_volume: number;
    prev_month_volume: number;
    volume_delta_pct: number | null;
    transaction_count: number;
    prev_month_transactions: number;
    transactions_delta_pct: number | null;
    avg_ticket: number;
    avg_volume_per_tx: number;
    active_days: number;
    days_in_month: number;
    daily_avg_sales: number;
    daily_avg_volume: number;
    projected_month_sales: number;
    projected_month_volume: number;
    shifts_count: number;
    pending_count: number;
    pending_amount: number;
    pending_volume: number;
    peak_hour: { hour: number; label: string; sales: number; volume: number; transactions: number } | null;
    peak_weekday: { weekday: number; label: string; sales: number; volume: number; transactions: number } | null;
    best_day: { date: string; sales: number; volume: number; transactions: number } | null;
  };
  monthly_trend: MonthlyAnalyticsPoint[];
  weekly_breakdown: MonthlyAnalyticsPoint[];
  daily_series: MonthlyAnalyticsPoint[];
  hourly_profile: MonthlyAnalyticsPoint[];
  weekday_profile: MonthlyAnalyticsPoint[];
  fuel_breakdown: Array<{
    fuel_type: string;
    volume: number;
    amount: number;
    transactions: number;
    avg_price: number;
    share_pct: number;
    prev_volume: number;
    volume_delta_pct: number | null;
    daily_avg_volume: number;
  }>;
  pump_performance: Array<{
    pump_id: number;
    pump_name: string;
    transactions: number;
    volume: number;
    amount: number;
    avg_ticket: number;
    share_pct: number;
  }>;
  payment_breakdown: Array<{
    method: string;
    transactions: number;
    amount: number;
    share_pct: number;
  }>;
  fiscal_summary: {
    total_docs: number;
    by_type: Record<string, number>;
    by_status: Record<string, number>;
    billed_transactions: number;
    billed_tx_pct: number;
    fiscal_total_amount: number;
  };
  operational_health: {
    closures_count: number;
    total_counter_diff_vol: number;
    deliveries_count: number;
    deliveries_volume: number;
    insights: Array<{
      tone: 'positive' | 'warning' | 'info' | string;
      title: string;
      detail: string;
    }>;
  };
}

export type FleetCardType = 'prepaid' | 'postpaid' | 'loyalty';
export type FleetCardStatus = 'active' | 'suspended' | 'blocked';

export interface FleetCardRecord {
  id: number;
  card_code: string;
  rfid_tag: string;
  card_type: FleetCardType;
  holder_name: string;
  company_name: string;
  identification: string;
  email: string;
  phone: string;
  vehicle_plate: string;
  allowed_fuels: string[];
  require_odometer: boolean;
  balance: number;
  credit_limit: number;
  credit_used: number;
  available_amount: number;
  daily_limit: number;
  today_spent: number;
  points_balance: number;
  points_rate: number;
  discount_pct: number;
  status: FleetCardStatus;
  notes: string;
  last_used_at: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface FleetCardStats {
  total: number;
  active: number;
  prepaid_count: number;
  postpaid_count: number;
  loyalty_count: number;
  total_prepaid_balance: number;
  total_postpaid_used: number;
  total_postpaid_limit: number;
  total_points: number;
}

export interface FleetCardMovement {
  id: number;
  card_id: number;
  card_code: string;
  holder_name: string;
  card_type: FleetCardType | string;
  tx_type: 'charge' | 'topup' | 'payment' | 'points_earn' | 'points_redeem' | 'adjustment' | string;
  amount: number;
  volume: number;
  points_delta: number;
  balance_after: number;
  points_after: number;
  fuel_type: string;
  vehicle_plate: string;
  odometer_km: string;
  fiscal_document_id: number | null;
  shift_id: string;
  operator_name: string;
  reference: string;
  notes: string;
  created_at: string | null;
}

export interface TankSummaryItem {
  id: string;
  db_id: number;
  name: string;
  fuel_type: string;
  capacity: number;
  max_height_mm?: number;
  current_volume: number;
  volume_source: 'atg_live' | 'last_valid_db' | 'manual' | 'none';
  probe_status: 'Online' | 'Offline' | 'Error' | 'Unknown';
  probe_port: string;
  probe_address: number | null;
  temperature_c: number | null;
  water_volume: number | null;
  product_height_mm: number | null;
  last_reading_at: string | null;
  last_delivery_at: string | null;
  last_delivery_volume: number | null;
}

export interface TankDiagnostics {
  pts2_reachable: boolean;
  probes_configured: number;
  probes_online: number[];
  probes_offline: number[];
  duplicate_addresses: Array<{ port: string; address: number; probe_ids: number[] }>;
  probes_config: Array<{ Id?: number; Port?: string; Address?: number }>;
  issues: Array<{ severity: 'warning' | 'error' | 'info' | string; title: string; detail: string }>;
}

export interface TankInventorySummaryResponse {
  tanks: TankSummaryItem[];
  diagnostics: TankDiagnostics;
}

export interface TankDiagnosticsRawResponse {
  connected: boolean;
  configuration: unknown;
  measurements: unknown[];
  probe: unknown;
  errors: Array<{ probe_id?: number; message: string }>;
}

export type TankMovementType =
  | 'delivery'
  | 'manual_measurement'
  | 'atg_reading'
  | 'shrinkage'
  | 'adjustment'
  | 'recalibration';

export interface TankInventoryMovementItem {
  id: string;
  db_id: number;
  tank_id: number;
  movement_type: TankMovementType | string;
  source: 'manual' | 'atg_probe' | 'delivery' | 'system' | string;
  previous_volume: number | null;
  new_volume: number | null;
  delta_volume: number;
  product_height_mm: number | null;
  water_height_mm: number | null;
  temperature_c: number | null;
  reference: string;
  operator_name: string;
  notes: string;
  created_at: string | null;
}

export interface CreateTankMovementPayload {
  movement_type: TankMovementType;
  source?: string;
  volume?: number;
  new_volume?: number;
  product_height_mm?: number;
  water_height_mm?: number;
  temperature_c?: number;
  reference?: string;
  operator_name?: string;
  notes?: string;
}

export interface FleetCardChargePayload {
  amount: number;
  volume?: number;
  fuel_types?: string[];
  fuel_type?: string;
  vehicle_plate?: string;
  odometer_km?: string;
  fiscal_document_id?: number;
  shift_id?: string;
  operator_name?: string;
  reference?: string;
  notes?: string;
}
