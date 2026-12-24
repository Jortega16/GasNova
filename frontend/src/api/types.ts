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
  activities?: Array<{ code: string; name: string }>;
  selected_activity_code?: string;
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
  cashier_name?: string | null;
  pump_label?: string | null;
  receiver: Record<string, string>;
  emitter: Record<string, string>;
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
  }>;
  receiver?: {
    identification_type?: string;
    identification?: string;
    name?: string;
    email?: string;
    phone?: string;
    address?: string;
    activity_code?: string;
  };
  payment_method: string;
  payment_label?: string;
  condition_of_sale: '01' | '02';
  credit_days?: number;
  vehicle_plate?: string;
  shift_id?: string;
  cashier_name?: string;
  print_receipt?: boolean;
  print_station_id?: string | null;
  idempotency_key?: string;
}
