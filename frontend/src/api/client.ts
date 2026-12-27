import type { Transaction, UserProfile } from "../types";
import type {
  PumpLastSavedTotals,
  PumpAutomaticOperation,
  AutomaticOperationState,
  BackendPumpStatus,
  BackendPriceItem,
  BackendTankMeasurement,
  BackendPumpStatusItem,
  BackendApiResponse,
  HealthData,
  PrintReceiptParams,
  PrintClosureParams,
  PrintNextShiftParams,
  PrintStation,
  CreateUserParams,
  UpdateUserParams,
  ScheduledPriceCreateParams,
  PendingTransactionProcessParams,
  ShiftClosureRecord,
  BillingConfig,
  CrCantonItem,
  CrDistrictItem,
  CrLocationsTree,
  CrProvinceItem,
  FuelFiscalMappingItem,
  CustomerLookupResult,
  FiscalDocumentRecord,
  EmitFiscalPayload,
  PosPaymentMethodConfig,
  PosPaymentMethodsCatalogs,
  MonthlyAnalyticsData,
  FleetCardRecord,
  FleetCardStats,
  FleetCardMovement,
  FleetCardChargePayload,
  TankInventorySummaryResponse,
  TankDiagnosticsRawResponse,
  TankInventoryMovementItem,
  CreateTankMovementPayload,
} from "./types";

export const PAYMENT_METHODS_UPDATED_EVENT = "gasnova:payment-methods-updated";
import { getPrintStationId } from "../printStation";
import { getAuthToken, clearAuthSession, notifyUnauthorized } from "../auth";

const getApiBaseUrl = (): string => {
  const envUrl = (import.meta as unknown as { env: Record<string, string> }).env
    .VITE_API_BASE_URL;
  if (envUrl) {
    if (typeof window !== "undefined" && envUrl.includes("localhost")) {
      return envUrl.replace("localhost", window.location.hostname);
    }
    return envUrl;
  }
  if (typeof window !== "undefined") {
    return `http://${window.location.hostname}:8002`;
  }
  return "http://localhost:8002";
};

const API_BASE_URL = getApiBaseUrl();

export async function apiFetch<T>(
  path: string,
  options?: RequestInit,
): Promise<BackendApiResponse<T>> {
  try {
    const url = `${API_BASE_URL}${path.startsWith("/") ? "" : "/"}${path}`;
    const token = getAuthToken();
    const customHeaders = (options?.headers || {}) as Record<string, string>;
    const hasCustomAuth = Object.keys(customHeaders).some(
      (k) => k.toLowerCase() === "authorization",
    );
    const res = await fetch(url, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options?.headers || {}),
      },
    });

    if (!res.ok) {
      // 401 en cualquier endpoint (excepto el propio login o peticiones con
      // token temporal explícito) = sesión expirada/inválida → volver al login.
      if (res.status === 401 && !path.includes("users/login") && !hasCustomAuth) {
        clearAuthSession();
        notifyUnauthorized();
      }
      const errText = await res.text();
      let message = errText || res.statusText;
      try {
        const parsed = JSON.parse(errText) as { detail?: unknown; error?: unknown };
        if (typeof parsed.detail === "string") message = parsed.detail;
        else if (typeof parsed.error === "string") message = parsed.error;
      } catch {
        // Respuesta no-JSON: conservar el texto recibido.
      }
      return {
        ok: false,
        error: `API error (${res.status}): ${message}`,
      };
    }

    const json = await res.json();
    if (json && typeof json === "object" && "data" in json) {
      const { ok: _ok, data, ...rest } = json as Record<string, unknown>;
      return { ok: true, data: data as T, ...rest };
    }
    return { ok: true, data: json as T };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Network error";
    console.warn(`[GasNova API] Connection to ${path} failed:`, message);
    return { ok: false, error: message };
  }
}

export const api = {
  async getPumpLastSavedTotals(pumpId: number): Promise<BackendApiResponse<PumpLastSavedTotals>> {
    return apiFetch(`pumps/${pumpId}/last-saved-totals`);
  },

  async getPumpAutomaticOperation(pumpId: number): Promise<BackendApiResponse<PumpAutomaticOperation>> {
    return apiFetch(`configuration/pumps/${pumpId}/automatic-operation`);
  },

  async setPumpAutomaticOperation(pumpId: number, state: AutomaticOperationState, autoClose: AutomaticOperationState): Promise<BackendApiResponse<PumpAutomaticOperation>> {
    return apiFetch(`configuration/pumps/${pumpId}/automatic-operation`, {
      method: 'PUT',
      body: JSON.stringify({ state, auto_close_transaction: autoClose }),
    });
  },

  async checkHealth(): Promise<boolean> {
    const res = await apiFetch<{ ok: boolean }>("health");
    return !!(res.ok && res.data?.ok);
  },

  async checkPts2Health(): Promise<{
    apiConnected: boolean;
    pts2Connected: boolean;
  }> {
    const res = await apiFetch<HealthData>("health");
    if (res.ok && res.data) {
      return {
        apiConnected: !!res.data.ok,
        pts2Connected: !!(res.data.pts2 && res.data.pts2.ok),
      };
    }
    return { apiConnected: false, pts2Connected: false };
  },

  /** Commit de git y fecha de build de la imagen del backend que está corriendo ahora. */
  async getVersion(): Promise<BackendApiResponse<{ version: string; commit: string; built_at: string }>> {
    return apiFetch("version");
  },

  async getPumpStatus(
    pumpId: number,
  ): Promise<{ ok: boolean; status?: BackendPumpStatus; error?: string }> {
    const res = await apiFetch<BackendPumpStatus>(`pumps/${pumpId}/status`);
    return { ok: res.ok, status: res.data, error: res.error };
  },

  async getAllPumpsStatus(
    pumpCount: number = 25,
  ): Promise<{
    ok: boolean;
    pumps?: BackendPumpStatusItem[];
    error?: string;
  }> {
    const res = await apiFetch<{ pumps: BackendPumpStatusItem[] }>(
      `pumps/status-all?pump_count=${pumpCount}`,
    );
    return { ok: res.ok, pumps: res.data?.pumps, error: res.error };
  },

  async getLiveState(
    pumpCount: number = 25,
  ): Promise<{
    ok: boolean;
    pumps?: BackendPumpStatusItem[];
    tanks?: BackendTankMeasurement[];
    error?: string;
  }> {
    const res = await apiFetch<{
      pumps: BackendPumpStatusItem[];
      tanks: BackendTankMeasurement[];
    }>(`live/state?pump_count=${pumpCount}`);
    return {
      ok: res.ok,
      pumps: res.data?.pumps,
      tanks: res.data?.tanks,
      error: res.error,
    };
  },

  async authorizePump(
    pumpId: number,
    nozzle: number,
    type?: "Volume" | "Amount",
    dose?: number,
    shiftId?: string,
    price?: number,
  ): Promise<BackendApiResponse> {
    const body: Record<string, unknown> = { nozzle };
    if (type && dose !== undefined) {
      body.type = type;
      body.dose = dose;
    }
    if (shiftId) body.shift_id = shiftId;
    // jsonPTS §116 nota 4: si se omite, el PTS-2 usa el precio configurado en
    // el grado de combustible — si ese precio no está bien configurado en el
    // controlador (o está en 0), la autorización puede fallar/rechazarse.
    // Mandar el precio vigente de GasNova evita depender de esa config.
    if (price !== undefined && price > 0) body.price = price;
    return apiFetch(`pumps/${pumpId}/authorize`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  async stopPump(pumpId: number): Promise<BackendApiResponse> {
    return apiFetch(`pumps/${pumpId}/stop`, { method: "POST" });
  },

  async emergencyStopPump(pumpId: number): Promise<BackendApiResponse> {
    return apiFetch(`pumps/${pumpId}/emergency-stop`, { method: "POST" });
  },

  async emergencyStopAll(): Promise<BackendApiResponse> {
    return apiFetch("pumps/emergency-stop-all", { method: "POST" });
  },

  async lockPump(pumpId: number): Promise<BackendApiResponse> {
    return apiFetch(`pumps/${pumpId}/lock`, { method: "POST" });
  },

  async unlockPump(pumpId: number): Promise<BackendApiResponse> {
    return apiFetch(`pumps/${pumpId}/unlock`, { method: "POST" });
  },

  async getPumpPrices(
    pumpId: number,
  ): Promise<{
    ok: boolean;
    prices?: BackendPriceItem[];
    error?: string;
  }> {
    // El backend devuelve la forma jsonPTS { Pump, NozzlePrices: number[] },
    // no un array de { Nozzle, Price } — se transforma aquí para el resto del app.
    const res = await apiFetch<{ Pump?: number; NozzlePrices?: number[] }>(
      `pumps/${pumpId}/prices`,
    );
    if (!res.ok || !res.data) {
      return { ok: res.ok, error: res.error };
    }
    const nozzlePrices = res.data.NozzlePrices ?? [];
    const prices: BackendPriceItem[] = nozzlePrices.map((price, idx) => ({
      Nozzle: idx + 1,
      Price: price,
    }));
    return { ok: true, prices };
  },

  async setPumpPrices(
    pumpId: number,
    prices: { nozzle: number; price: number }[],
  ): Promise<BackendApiResponse> {
    const payload = {
      prices: prices.map((p) => ({ Nozzle: p.nozzle, Price: p.price })),
    };
    return apiFetch(`pumps/${pumpId}/prices`, {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  },

  async closeTransaction(pumpId: number): Promise<BackendApiResponse> {
    return apiFetch(`pumps/${pumpId}/close-transaction`, { method: "POST" });
  },

  async postpayAuthorizePump(
    pumpId: number,
    nozzle: number,
    shiftId?: string,
  ): Promise<BackendApiResponse> {
    const body: Record<string, unknown> = { nozzle };
    if (shiftId) body.shift_id = shiftId;
    return apiFetch(`pumps/${pumpId}/postpay-authorize`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  },

  async startDispensing(pumpId: number): Promise<BackendApiResponse> {
    return apiFetch(`pumps/${pumpId}/start-dispensing`, { method: "POST" });
  },

  async getProbeMeasurements(): Promise<{
    ok: boolean;
    measurements?: BackendTankMeasurement[];
    error?: string;
  }> {
    const res = await apiFetch<BackendTankMeasurement[]>(
      "probes/measurements",
    );
    return { ok: res.ok, measurements: res.data, error: res.error };
  },

  async saveTransaction(
    pumpId: number,
    transactionId: number,
    nozzle: number,
    volume: number,
    amount: number,
    paymentType: string,
  ): Promise<BackendApiResponse> {
    return apiFetch(`pumps/${pumpId}/transactions`, {
      method: "POST",
      body: JSON.stringify({
        transaction_id: transactionId,
        nozzle,
        volume,
        amount,
        payment_type: paymentType,
        status: "Completed",
      }),
    });
  },

  async saveTankDelivery(
    tankId: number,
    volume: number,
    productCode?: string,
    driverName?: string,
    truckNumber?: string,
    notes?: string,
  ): Promise<BackendApiResponse> {
    return apiFetch(`tanks/${tankId}/deliveries`, {
      method: "POST",
      body: JSON.stringify({
        volume,
        product_code: productCode,
        driver_name: driverName,
        truck_number: truckNumber,
        notes,
      }),
    });
  },

  async getPumpsConfiguration(): Promise<BackendApiResponse<unknown[]>> {
    return apiFetch<unknown[]>("pumps/configuration");
  },

  async getTanksConfiguration(): Promise<BackendApiResponse<unknown[]>> {
    return apiFetch<unknown[]>("tanks/db-configuration");
  },

  async getUsers(): Promise<BackendApiResponse<UserProfile[]>> {
    return apiFetch<UserProfile[]>("users");
  },

  async createUser(
    user: CreateUserParams,
  ): Promise<BackendApiResponse<UserProfile>> {
    return apiFetch("users", {
      method: "POST",
      body: JSON.stringify(user),
    });
  },

  async updateUser(
    userId: string,
    payload: UpdateUserParams,
  ): Promise<BackendApiResponse<UserProfile>> {
    return apiFetch(`users/${userId}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  },

  async adminChangeUserPin(
    userId: string,
    newPin: string,
    mustChangePin: boolean,
  ): Promise<BackendApiResponse<UserProfile>> {
    return apiFetch(`users/${userId}/change-pin`, {
      method: "POST",
      body: JSON.stringify({
        new_pin: newPin,
        must_change_pin: mustChangePin,
      }),
    });
  },

  async changeOwnPin(
    currentPin: string,
    newPin: string,
    tokenOverride?: string,
  ): Promise<BackendApiResponse<UserProfile & { token?: string }>> {
    return apiFetch("users/me/change-pin", {
      method: "POST",
      headers: tokenOverride
        ? { Authorization: `Bearer ${tokenOverride}` }
        : undefined,
      body: JSON.stringify({
        current_pin: currentPin,
        new_pin: newPin,
      }),
    });
  },

  async deleteUser(userId: string): Promise<BackendApiResponse> {
    return apiFetch(`users/${userId}`, { method: "DELETE" });
  },

  async verifyUserPin(
    username: string,
    pin: string,
  ): Promise<BackendApiResponse<UserProfile & { token?: string }>> {
    return apiFetch("users/login", {
      method: "POST",
      body: JSON.stringify({ username, pin }),
    });
  },

  async closeShift(
    shiftId: string,
    operatorName: string,
    endTime: string,
    counterBreakdown?: unknown[],
    setClosing: boolean = true,
  ): Promise<BackendApiResponse> {
    return apiFetch("shifts/close", {
      method: "POST",
      body: JSON.stringify({
        shift_id: shiftId,
        operator_name: operatorName,
        end_time: endTime,
        status: "Closed",
        counter_breakdown: counterBreakdown ?? [],
        set_closing: setClosing,
      }),
    });
  },

  async captureShiftOpeningCounters(
    shiftId: string,
    force: boolean = false,
  ): Promise<BackendApiResponse<{
    shift_id: string;
    opening_counters: unknown[];
    captured: boolean;
  }>> {
    const qs = force ? "?force=true" : "";
    return apiFetch(`shifts/${encodeURIComponent(shiftId)}/opening-counters${qs}`, {
      method: "POST",
    });
  },

  async getShifts(): Promise<BackendApiResponse<{shift_id: string; operator_name: string; start_time: string; status: string; opening_counters?: unknown[]}[]>> {
    return apiFetch("shifts");
  },

  /** Historial de cierres ya guardados — cada uno trae su counter_breakdown
   * (apertura/cierre/delta mecánico vs sistema) calculado al momento del
   * cierre, para poder revisarlo después sin depender del recibo impreso. */
  async getShiftClosures(limit: number = 50): Promise<BackendApiResponse<ShiftClosureRecord[]>> {
    return apiFetch<ShiftClosureRecord[]>(`shifts/closures?limit=${limit}`);
  },

  async getShiftClosure(shiftId: string): Promise<BackendApiResponse<ShiftClosureRecord>> {
    return apiFetch<ShiftClosureRecord>(`shifts/${encodeURIComponent(shiftId)}/closure`);
  },

  async getSystemSettings(): Promise<BackendApiResponse<Record<string, string>>> {
    return apiFetch("settings");
  },

  async updateSystemSetting(
    key: string,
    value: string,
  ): Promise<BackendApiResponse> {
    return apiFetch(`settings/${key}`, {
      method: "PUT",
      body: JSON.stringify({ value }),
    });
  },

  async getScheduledPrices(): Promise<BackendApiResponse<unknown[]>> {
    return apiFetch<unknown[]>("scheduled-prices");
  },

  async createScheduledPrice(
    price: ScheduledPriceCreateParams,
  ): Promise<BackendApiResponse> {
    return apiFetch("scheduled-prices", {
      method: "POST",
      body: JSON.stringify(price),
    });
  },

  async cancelScheduledPrice(
    priceId: string,
  ): Promise<BackendApiResponse> {
    return apiFetch(`scheduled-prices/${priceId}/cancel`, {
      method: "PUT",
    });
  },

  async getShiftTransactions(
    shiftId: string,
  ): Promise<BackendApiResponse<Transaction[]>> {
    return apiFetch<Transaction[]>(`shifts/${shiftId}/transactions`);
  },

  async printReceipt(
    params: PrintReceiptParams,
  ): Promise<BackendApiResponse> {
    return apiFetch("print/receipt", {
      method: "POST",
      body: JSON.stringify({ ...params, print_station_id: params.print_station_id ?? getPrintStationId() }),
    });
  },

  async printClosure(
    params: PrintClosureParams,
  ): Promise<BackendApiResponse> {
    return apiFetch("print/closure", {
      method: "POST",
      body: JSON.stringify({ ...params, print_station_id: params.print_station_id ?? getPrintStationId() }),
    });
  },

  async printNextShift(
    params: PrintNextShiftParams,
  ): Promise<BackendApiResponse> {
    return apiFetch("print/next-shift", {
      method: "POST",
      body: JSON.stringify({ ...params, print_station_id: params.print_station_id ?? getPrintStationId() }),
    });
  },

  async getPrinterStatus(): Promise<BackendApiResponse> {
    return apiFetch("print/status");
  },

  async getPrintStations(): Promise<BackendApiResponse<{ stations: PrintStation[] }>> {
    return apiFetch("print/stations");
  },

  async updatePrintStations(stations: PrintStation[]): Promise<BackendApiResponse<{ stations: PrintStation[] }>> {
    return apiFetch("print/stations", {
      method: "PUT",
      body: JSON.stringify(stations),
    });
  },

  async testPrintStation(stationId: string): Promise<BackendApiResponse> {
    return apiFetch(`print/stations/${encodeURIComponent(stationId)}/test`, {
      method: "POST",
    });
  },

  async getPendingTransactions(): Promise<BackendApiResponse<unknown[]>> {
    return apiFetch<unknown[]>("pumps/pending-transactions");
  },

  async savePendingTransaction(
    pumpId: number,
    trxId: string,
    nozzle: number,
    volume: number,
    amount: number,
    fuelType: string,
  ): Promise<BackendApiResponse> {
    return apiFetch(`pumps/${pumpId}/pending-transactions`, {
      method: "POST",
      body: JSON.stringify({
        trx_id: trxId,
        nozzle,
        volume,
        amount,
        fuel_type: fuelType,
      }),
    });
  },

  async capturePendingTransaction(pumpId: number): Promise<BackendApiResponse<{
    trx_id: string;
    pts_transaction_id: string | null;
    pump_id: number;
    nozzle: number | null;
    volume: number;
    amount: number;
    fuel_type: string | null;
    created: boolean;
  }>> {
    return apiFetch(`pumps/${pumpId}/pending-transactions/capture`, { method: "POST" });
  },

  async deletePendingTransaction(
    pumpId: number,
    trxId: string,
  ): Promise<BackendApiResponse> {
    return apiFetch(`pumps/${pumpId}/pending-transactions/${trxId}`, {
      method: "DELETE",
    });
  },

  async processPendingTransaction(
    pumpId: number,
    trxId: string,
    params: PendingTransactionProcessParams = {},
  ): Promise<BackendApiResponse> {
    return apiFetch(
      `pumps/${pumpId}/pending-transactions/${trxId}/process`,
      {
        method: "POST",
        body: JSON.stringify({
          payment_type: params.payment_type || "Cash",
          status: params.status || "Completed",
          document_type: params.document_type,
          document_number: params.document_number,
          payment_reference: params.payment_reference,
          cashier_name: params.cashier_name,
          shift_id: params.shift_id,
        }),
      },
    );
  },

  // ── Configuration endpoints ──────────────────────────────────────────────

  async getFuelGradesConfiguration(): Promise<BackendApiResponse> {
    return apiFetch("configuration/fuel-grades");
  },

  async setFuelGradesPrices(
    prices: { fuelGradeId: number; price: number }[],
  ): Promise<BackendApiResponse> {
    return apiFetch("configuration/fuel-grades/prices", {
      method: "PUT",
      body: JSON.stringify({
        fuel_grades_prices: prices.map((p) => ({
          fuel_grade_id: p.fuelGradeId,
          price: p.price,
        })),
      }),
    });
  },

  async getPumpsConfigurationPts(): Promise<BackendApiResponse> {
    return apiFetch("configuration/pumps");
  },

  async getNozzlesConfiguration(): Promise<BackendApiResponse> {
    return apiFetch("configuration/nozzles");
  },

  async getPricesSchedulerConfiguration(): Promise<BackendApiResponse> {
    return apiFetch("configuration/prices-scheduler");
  },

  async getRemoteServerConfiguration(): Promise<BackendApiResponse> {
    return apiFetch("configuration/remote-server");
  },

  /** Cada cuánto el PTS-2 empuja Volume/Amount en vivo por WebSocket (1-3600s). */
  async setLiveRefreshRate(
    websocketsPeriodSeconds: number,
    httpPeriodSeconds?: number,
  ): Promise<BackendApiResponse> {
    return apiFetch("configuration/remote-server/refresh-rate", {
      method: "PUT",
      body: JSON.stringify({
        websockets_period_seconds: websocketsPeriodSeconds,
        ...(httpPeriodSeconds !== undefined ? { http_period_seconds: httpPeriodSeconds } : {}),
      }),
    });
  },

  /** A dónde/cómo se conecta el PTS-2 por WebSocket para el push en vivo (venta/estado). */
  async setRemoteServerConnection(params: {
    ipAddress?: string;
    domainName?: string;
    websocketsPort: number;
    websocketsUri?: string;
    useWebsocketsCommunication?: boolean;
  }): Promise<BackendApiResponse> {
    return apiFetch("configuration/remote-server/connection", {
      method: "PUT",
      body: JSON.stringify({
        ip_address: params.ipAddress || undefined,
        domain_name: params.domainName || undefined,
        websockets_port: params.websocketsPort,
        websockets_uri: params.websocketsUri || "ptsWebSocket",
        use_websockets_communication: params.useWebsocketsCommunication ?? true,
      }),
    });
  },

  /** Alternativa a setRemoteServerConnection: el PTS-2 manda cada evento por un
   * POST HTTP independiente a esta URI (/pts-push) en vez de mantener un WebSocket. */
  async setRemoteServerHttpPush(params: {
    ipAddress?: string;
    domainName?: string;
    port: number;
    uri?: string;
  }): Promise<BackendApiResponse> {
    return apiFetch("configuration/remote-server/http-push", {
      method: "PUT",
      body: JSON.stringify({
        ip_address: params.ipAddress || undefined,
        domain_name: params.domainName || undefined,
        port: params.port,
        uri: params.uri || "/pts-push",
      }),
    });
  },

  async setPricesSchedulerConfiguration(
    schedules: {
      id: number;
      enabled: boolean;
      fuelGradeId: number;
      price: number;
      dateTime: string;
      everyMonday?: boolean;
      everyTuesday?: boolean;
      everyWednesday?: boolean;
      everyThursday?: boolean;
      everyFriday?: boolean;
      everySaturday?: boolean;
      everySunday?: boolean;
    }[],
  ): Promise<BackendApiResponse> {
    return apiFetch("configuration/prices-scheduler", {
      method: "PUT",
      body: JSON.stringify({
        price_schedules: schedules.map((s) => ({
          id: s.id,
          enabled: s.enabled,
          fuel_grade_id: s.fuelGradeId,
          price: s.price,
          date_time: s.dateTime,
          every_monday: s.everyMonday ?? false,
          every_tuesday: s.everyTuesday ?? false,
          every_wednesday: s.everyWednesday ?? false,
          every_thursday: s.everyThursday ?? false,
          every_friday: s.everyFriday ?? false,
          every_saturday: s.everySaturday ?? false,
          every_sunday: s.everySunday ?? false,
        })),
      }),
    });
  },

  async setupPumpConfiguration(params: {
    pump: { id: number; port: number; address: number; protocol: number; baudRate: number };
    nozzles: { fuelGradeId: number; fuelGradeName: string; price: number }[];
    fuelGrades: { id: number; name: string; price: number }[];
  }): Promise<BackendApiResponse> {
    // Step 1 — fuel grades
    const fgRes = await apiFetch("configuration/fuel-grades", {
      method: "POST",
      body: JSON.stringify({
        fuel_grades: params.fuelGrades.map((fg) => ({
          id: fg.id,
          name: fg.name,
          price: fg.price,
          expansion_coefficient: 0.00110,
        })),
      }),
    });
    if (!fgRes.ok) return fgRes;

    // Step 2 — pump RS-485
    const pumpRes = await apiFetch("configuration/pumps", {
      method: "POST",
      body: JSON.stringify({
        ports: [
          {
            id: params.pump.port,
            protocol: params.pump.protocol,
            baud_rate: params.pump.baudRate,
          },
        ],
        pumps: [
          {
            id: params.pump.id,
            port: params.pump.port,
            address: params.pump.address,
          },
        ],
      }),
    });
    if (!pumpRes.ok) return pumpRes;

    // Step 3 — nozzle mapping
    const nozzleRes = await apiFetch("configuration/nozzles", {
      method: "POST",
      body: JSON.stringify({
        pump_nozzles: [
          {
            pump_id: params.pump.id,
            fuel_grade_ids: params.nozzles.map((n) => n.fuelGradeId),
          },
        ],
      }),
    });
    return nozzleRes;
  },

  async getPumpCounters(pumpId: number): Promise<BackendApiResponse<{
    pump_id: number;
    total_volume: number | null;
    total_amount: number | null;
    nozzles?: Array<{ nozzle: number; volume: number; amount: number }>;
    source?: string;
    errors?: string[] | null;
  }>> {
    return apiFetch(`pumps/${pumpId}/counters`);
  },

  async saveLocalPumpConfig(params: {
    pumpId: number;
    name: string;
    nozzlesCount: number;
    nozzles?: {
      nozzle: number;
      fuelGradeId: number;
      fuelType: string;
      name?: string;
    }[];
  }): Promise<BackendApiResponse> {
    return apiFetch("pumps/local-configuration", {
      method: "POST",
      body: JSON.stringify({
        pumpId: params.pumpId,
        name: params.name,
        nozzlesCount: params.nozzlesCount,
        nozzles: params.nozzles?.map((n) => ({
          nozzle: n.nozzle,
          fuelGradeId: n.fuelGradeId,
          fuelType: n.fuelType,
          name: n.name ?? n.fuelType,
        })),
      }),
    });
  },

  async replaceLocalPumpsConfiguration(
    pumps: {
      pumpId: number;
      name: string;
      nozzlesCount: number;
      nozzles?: {
        nozzle: number;
        fuelGradeId: number;
        fuelType: string;
        name?: string;
      }[];
    }[],
  ): Promise<BackendApiResponse<unknown[]>> {
    return apiFetch<unknown[]>("pumps/local-configuration", {
      method: "PUT",
      body: JSON.stringify({
        pumps: pumps.map((p) => ({
          pumpId: p.pumpId,
          name: p.name,
          nozzlesCount: p.nozzlesCount,
          nozzles: p.nozzles?.map((n) => ({
            nozzle: n.nozzle,
            fuelGradeId: n.fuelGradeId,
            fuelType: n.fuelType,
            name: n.name ?? n.fuelType,
          })),
        })),
      }),
    });
  },

  async getSyncStatus(): Promise<BackendApiResponse<{
    sd_total?: number;
    sd_uploaded?: number;
    sd_gap?: number;
    local_db_count?: number;
    sync_needed?: boolean;
    pts_available?: boolean;
    error?: string;
  }>> {
    return apiFetch("sync/status");
  },

  async syncPumpTransactions(
    dateTimeStart?: string,
    dateTimeEnd?: string,
    pumpId?: number,
  ): Promise<BackendApiResponse<{
    retrieved_from_pts?: number;
    inserted?: number;
    pending_inserted?: number;
    skipped_duplicates?: number;
    skipped_zero?: number;
    sync_source?: string;
    error?: string;
    pts_available?: boolean;
  }>> {
    const params = new URLSearchParams();
    if (dateTimeStart) params.set("date_time_start", dateTimeStart);
    if (dateTimeEnd) params.set("date_time_end", dateTimeEnd);
    if (pumpId != null) params.set("pump_id", String(pumpId));
    const qs = params.toString();
    return apiFetch(`sync/pump-transactions${qs ? `?${qs}` : ""}`, {
      method: "POST",
    });
  },

  // ── Facturación Electrónica (FacturacionOrba CR / PE) ────────────────────

  async getBillingConfig(): Promise<BackendApiResponse<BillingConfig>> {
    return apiFetch<BillingConfig>("billing/config");
  },

  async getFiscalPaymentMethods(): Promise<
    BackendApiResponse<PosPaymentMethodConfig[]> & { catalogs?: PosPaymentMethodsCatalogs }
  > {
    return apiFetch<PosPaymentMethodConfig[]>("billing/payment-methods") as Promise<
      BackendApiResponse<PosPaymentMethodConfig[]> & { catalogs?: PosPaymentMethodsCatalogs }
    >;
  },

  async updateFiscalPaymentMethods(
    methods: PosPaymentMethodConfig[],
  ): Promise<BackendApiResponse<PosPaymentMethodConfig[]> & { catalogs?: PosPaymentMethodsCatalogs }> {
    const res = (await apiFetch<PosPaymentMethodConfig[]>("billing/payment-methods", {
      method: "PUT",
      body: JSON.stringify({ methods }),
    })) as BackendApiResponse<PosPaymentMethodConfig[]> & { catalogs?: PosPaymentMethodsCatalogs };
    if (res.ok && res.data && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(PAYMENT_METHODS_UPDATED_EVENT, { detail: res.data }));
    }
    return res;
  },

  async updateBillingConfig(payload: {
    enabled?: boolean;
    base_url?: string;
    api_key?: string;
    country_code?: "CR" | "PE";
    es_prueba?: boolean;
    default_serie?: string;
    currency?: string;
    auto_emit?: boolean;
    auto_print?: boolean;
    sync_profile?: boolean;
    fuel_mappings?: FuelFiscalMappingItem[];
  }): Promise<BackendApiResponse<BillingConfig> & { sync_warning?: string | null }> {
    return apiFetch<BillingConfig>("billing/config", {
      method: "PUT",
      body: JSON.stringify(payload),
    }) as Promise<BackendApiResponse<BillingConfig> & { sync_warning?: string | null }>;
  },

  async syncOrbaProfile(overwriteMappings = false): Promise<BackendApiResponse<BillingConfig>> {
    return apiFetch<BillingConfig>(`billing/sync-profile?overwrite_mappings=${overwriteMappings}`, {
      method: "POST",
    });
  },

  async getCrLocationsTree(): Promise<BackendApiResponse<CrLocationsTree>> {
    return apiFetch<CrLocationsTree>("billing/cr-locations/tree");
  },

  async getCrProvinces(): Promise<BackendApiResponse<CrProvinceItem[]>> {
    return apiFetch<CrProvinceItem[]>("billing/cr-locations/provinces");
  },

  async getCrCantons(params?: {
    province_id?: number;
    province_code?: string;
  }): Promise<BackendApiResponse<CrCantonItem[]>> {
    const qs = new URLSearchParams();
    if (params?.province_id !== undefined) qs.set("province_id", String(params.province_id));
    if (params?.province_code) qs.set("province_code", params.province_code);
    const q = qs.toString();
    return apiFetch<CrCantonItem[]>(`billing/cr-locations/cantons${q ? `?${q}` : ""}`);
  },

  async getCrDistricts(params?: {
    canton_id?: number;
    province_code?: string;
    canton_code?: string;
  }): Promise<BackendApiResponse<CrDistrictItem[]>> {
    const qs = new URLSearchParams();
    if (params?.canton_id !== undefined) qs.set("canton_id", String(params.canton_id));
    if (params?.province_code) qs.set("province_code", params.province_code);
    if (params?.canton_code) qs.set("canton_code", params.canton_code);
    const q = qs.toString();
    return apiFetch<CrDistrictItem[]>(`billing/cr-locations/districts${q ? `?${q}` : ""}`);
  },

  async lookupBillingCustomer(identification: string): Promise<BackendApiResponse<CustomerLookupResult>> {
    return apiFetch<CustomerLookupResult>(
      `billing/customers/lookup?identification=${encodeURIComponent(identification.trim())}`,
    );
  },

  async emitFiscalDocument(payload: EmitFiscalPayload): Promise<
    BackendApiResponse<FiscalDocumentRecord> & {
      contingency?: boolean;
      replay?: boolean;
      print_result?: { ok: boolean; message: string; printer?: string | null } | null;
    }
  > {
    return apiFetch<FiscalDocumentRecord>("billing/emit", {
      method: "POST",
      body: JSON.stringify(payload),
    }) as Promise<
      BackendApiResponse<FiscalDocumentRecord> & {
        contingency?: boolean;
        replay?: boolean;
        print_result?: { ok: boolean; message: string; printer?: string | null } | null;
      }
    >;
  },

  async listFiscalDocuments(params?: {
    shift_id?: string;
    status?: string;
    search?: string;
    limit?: number;
  }): Promise<BackendApiResponse<FiscalDocumentRecord[]>> {
    const qs = new URLSearchParams();
    if (params?.shift_id) qs.set("shift_id", params.shift_id);
    if (params?.status) qs.set("status", params.status);
    if (params?.search) qs.set("search", params.search);
    if (params?.limit) qs.set("limit", String(params.limit));
    const q = qs.toString();
    return apiFetch<FiscalDocumentRecord[]>(`billing/documents${q ? `?${q}` : ""}`);
  },

  async retryFiscalDocument(
    docId: number,
    payload?: {
      receiver?: EmitFiscalPayload["receiver"];
      vehicle_plate?: string;
      print_receipt?: boolean;
      print_station_id?: string | null;
    },
  ): Promise<BackendApiResponse<FiscalDocumentRecord> & { contingency?: boolean }> {
    return apiFetch<FiscalDocumentRecord>(`billing/documents/${docId}/retry`, {
      method: "POST",
      body: JSON.stringify(payload || { print_receipt: true }),
    }) as Promise<BackendApiResponse<FiscalDocumentRecord> & { contingency?: boolean }>;
  },

  async emitCreditNote(
    docId: number,
    payload: {
      cod_motivo: string;
      des_motivo: string;
      print_receipt?: boolean;
      print_station_id?: string | null;
    },
  ): Promise<BackendApiResponse<FiscalDocumentRecord> & { print_result?: { ok: boolean; message: string } | null }> {
    return apiFetch<FiscalDocumentRecord>(`billing/documents/${docId}/credit-note`, {
      method: "POST",
      body: JSON.stringify(payload),
    }) as Promise<BackendApiResponse<FiscalDocumentRecord> & { print_result?: { ok: boolean; message: string } | null }>;
  },

  async convertFiscalDocumentToInvoice(
    docId: number,
    payload: {
      receiver: NonNullable<EmitFiscalPayload["receiver"]>;
      vehicle_plate?: string;
      des_motivo?: string;
      print_receipt?: boolean;
      print_station_id?: string | null;
    },
  ): Promise<
    BackendApiResponse<FiscalDocumentRecord> & {
      credit_note?: FiscalDocumentRecord;
      invoice?: FiscalDocumentRecord;
      contingency?: boolean;
      print_result?: { ok: boolean; message: string } | null;
    }
  > {
    return apiFetch<FiscalDocumentRecord>(`billing/documents/${docId}/convert-to-invoice`, {
      method: "POST",
      body: JSON.stringify(payload),
    }) as Promise<
      BackendApiResponse<FiscalDocumentRecord> & {
        credit_note?: FiscalDocumentRecord;
        invoice?: FiscalDocumentRecord;
        contingency?: boolean;
        print_result?: { ok: boolean; message: string } | null;
      }
    >;
  },

  async reprintFiscalDocument(
    docId: number,
    printStationId?: string | null,
  ): Promise<BackendApiResponse<{ ok: boolean; print_result?: { ok: boolean; message: string } }>> {
    return apiFetch(`billing/documents/${docId}/reprint`, {
      method: "POST",
      body: JSON.stringify({ print_station_id: printStationId || null }),
    });
  },

  async getPrintConfig(): Promise<BackendApiResponse<Record<string, unknown>>> {
    return apiFetch<Record<string, unknown>>("print/config");
  },

  async updatePrintConfig(payload: Record<string, unknown>): Promise<BackendApiResponse<Record<string, unknown>>> {
    return apiFetch<Record<string, unknown>>("print/config", {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  },

  async getMonthlyAnalytics(month?: string): Promise<BackendApiResponse<MonthlyAnalyticsData>> {
    const q = month ? `?month=${encodeURIComponent(month)}` : "";
    return apiFetch<MonthlyAnalyticsData>(`reports/monthly-analytics${q}`);
  },

  async listFleetCards(params?: {
    card_type?: string;
    status?: string;
    search?: string;
  }): Promise<BackendApiResponse<FleetCardRecord[]> & { stats?: FleetCardStats }> {
    const qs = new URLSearchParams();
    if (params?.card_type) qs.set("card_type", params.card_type);
    if (params?.status) qs.set("status", params.status);
    if (params?.search) qs.set("search", params.search);
    const q = qs.toString();
    return apiFetch<FleetCardRecord[]>(`fleet/cards${q ? `?${q}` : ""}`) as Promise<
      BackendApiResponse<FleetCardRecord[]> & { stats?: FleetCardStats }
    >;
  },

  async lookupFleetCards(
    query: string,
  ): Promise<{ ok: boolean; exact?: FleetCardRecord | null; matches?: FleetCardRecord[]; error?: string }> {
    return apiFetch(`fleet/cards/lookup?q=${encodeURIComponent(query.trim())}`) as Promise<{
      ok: boolean;
      exact?: FleetCardRecord | null;
      matches?: FleetCardRecord[];
      error?: string;
    }>;
  },

  async createFleetCard(payload: {
    card_code?: string;
    rfid_tag?: string;
    card_type: "prepaid" | "postpaid" | "loyalty";
    holder_name: string;
    company_name?: string;
    identification?: string;
    email?: string;
    phone?: string;
    vehicle_plate?: string;
    allowed_fuels?: string[];
    require_odometer?: boolean;
    initial_balance?: number;
    credit_limit?: number;
    daily_limit?: number;
    points_balance?: number;
    points_rate?: number;
    discount_pct?: number;
    status?: string;
    notes?: string;
  }): Promise<BackendApiResponse<FleetCardRecord>> {
    return apiFetch<FleetCardRecord>("fleet/cards", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  async updateFleetCard(
    cardId: number,
    payload: Partial<{
      card_code: string;
      rfid_tag: string;
      holder_name: string;
      company_name: string;
      identification: string;
      email: string;
      phone: string;
      vehicle_plate: string;
      allowed_fuels: string[];
      require_odometer: boolean;
      credit_limit: number;
      daily_limit: number;
      points_rate: number;
      discount_pct: number;
      status: string;
      notes: string;
    }>,
  ): Promise<BackendApiResponse<FleetCardRecord>> {
    return apiFetch<FleetCardRecord>(`fleet/cards/${cardId}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    });
  },

  async deleteFleetCard(cardId: number): Promise<BackendApiResponse<FleetCardRecord> & { action?: string; message?: string }> {
    return apiFetch<FleetCardRecord>(`fleet/cards/${cardId}`, {
      method: "DELETE",
    }) as Promise<BackendApiResponse<FleetCardRecord> & { action?: string; message?: string }>;
  },

  async topupFleetCard(
    cardId: number,
    payload: { amount: number; reference?: string; notes?: string; operator_name?: string; shift_id?: string },
  ): Promise<BackendApiResponse<{ card: FleetCardRecord; movement: FleetCardMovement }>> {
    return apiFetch(`fleet/cards/${cardId}/topup`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  async redeemFleetPoints(
    cardId: number,
    payload: { points: number; reference?: string; notes?: string; operator_name?: string; shift_id?: string },
  ): Promise<BackendApiResponse<{ card: FleetCardRecord; movement: FleetCardMovement }>> {
    return apiFetch(`fleet/cards/${cardId}/redeem-points`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  async chargeFleetCard(
    cardId: number,
    payload: FleetCardChargePayload,
  ): Promise<BackendApiResponse<{ card: FleetCardRecord; movement: FleetCardMovement; points_earned: number }>> {
    return apiFetch(`fleet/cards/${cardId}/charge`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  async listFleetMovements(params?: {
    card_id?: number;
    tx_type?: string;
    limit?: number;
  }): Promise<BackendApiResponse<FleetCardMovement[]>> {
    const qs = new URLSearchParams();
    if (params?.card_id !== undefined) qs.set("card_id", String(params.card_id));
    if (params?.tx_type) qs.set("tx_type", params.tx_type);
    if (params?.limit !== undefined) qs.set("limit", String(params.limit));
    const q = qs.toString();
    return apiFetch<FleetCardMovement[]>(`fleet/movements${q ? `?${q}` : ""}`);
  },

  async getTankInventorySummary(
    refresh = false,
  ): Promise<BackendApiResponse<TankInventorySummaryResponse>> {
    return apiFetch<TankInventorySummaryResponse>(
      `tanks/inventory-summary${refresh ? "?refresh=true" : ""}`,
    );
  },

  async getTankDiagnostics(probeId?: number): Promise<BackendApiResponse<TankDiagnosticsRawResponse>> {
    return apiFetch<TankDiagnosticsRawResponse>(`tanks/diagnostics${probeId ? `?probe_id=${probeId}` : ''}`);
  },

  async listTankMovements(params?: {
    tank_id?: number;
    movement_type?: string;
    source?: string;
    limit?: number;
  }): Promise<BackendApiResponse<TankInventoryMovementItem[]>> {
    const qs = new URLSearchParams();
    if (params?.tank_id !== undefined) qs.set("tank_id", String(params.tank_id));
    if (params?.movement_type && params.movement_type !== "all") qs.set("movement_type", params.movement_type);
    if (params?.source && params.source !== "all") qs.set("source", params.source);
    if (params?.limit !== undefined) qs.set("limit", String(params.limit));
    const q = qs.toString();
    return apiFetch<TankInventoryMovementItem[]>(`tanks/movements${q ? `?${q}` : ""}`);
  },

  async createTankMovement(
    tankId: number,
    payload: CreateTankMovementPayload,
  ): Promise<BackendApiResponse<{ movement: TankInventoryMovementItem; new_volume: number }>> {
    return apiFetch(`tanks/${tankId}/movements`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  async printFiscalReceipt(
    document: Record<string, unknown>,
    printStationId?: string | null,
  ): Promise<BackendApiResponse<{ ok: boolean; printer?: string; message?: string }>> {
    return apiFetch("print/fiscal-receipt", {
      method: "POST",
      body: JSON.stringify({
        document,
        print_station_id: printStationId || null,
      }),
    });
  },
};
