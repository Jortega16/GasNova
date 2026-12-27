/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, useCallback, lazy, Suspense } from 'react';
import Sidebar from './components/Sidebar';
import Footer from './components/Footer';
import { DispenserState, TankState, PriceConfig, ScheduledPrice, Transaction, ShiftAlert, ShiftDetails, FuelType, NozzleState, PaymentMethod, UserProfile, NozzleTransaction, PumpStatus } from './types';
import { INITIAL_DISPENSERS, INITIAL_TANKS, INITIAL_PRICES, INITIAL_SCHEDULED_PRICES, INITIAL_SHIFTS, INITIAL_USERS } from './data';
import { AlertOctagon, Fuel, Printer, Lock, Unlock, RefreshCw, Settings, Power, Gauge } from 'lucide-react';
import LoginScreen from './components/LoginScreen';
import { api, printReceiptWindow, printFiscalReceiptWindow } from './api';
import SimUniPumpPanel from './components/SimUniPumpPanel';
import PosDashboardView from './components/PosDashboardView';
import QuickSwitchModal from './components/QuickSwitchModal';
import ForceChangePinModal from './components/ForceChangePinModal';
import PreAuthDialog from './components/PreAuthDialog';
import PumpConfigWizard from './components/PumpConfigWizard';
import ShiftReceiptModal from './components/ShiftReceiptModal';
import ShiftCloseConfirmModal from './components/ShiftCloseConfirmModal';
import PumpCountersModal from './components/PumpCountersModal';
import NozzleTransactionsModal from './components/NozzleTransactionsModal';
import FiscalCheckoutModal, { type CheckoutLineDraft } from './components/FiscalCheckoutModal';
import FiscalDocumentsModal from './components/FiscalDocumentsModal';
import { BILLING_CONFIG_UPDATED_EVENT } from './components/BillingSettingsSection';
import { RECONCILIATION_CONFIG_UPDATED_EVENT } from './components/ReconciliationPanel';
import type { BillingConfig, FiscalDocumentRecord } from './api/types';
import { getPrintStationId } from './printStation';
import { useSystemSettings } from './hooks/useSystemSettings';
import { getAuthToken, getStoredAuthUser, setAuthSession, clearAuthSession, UNAUTHORIZED_EVENT } from './auth';
import Swal from 'sweetalert2';
import { useVisibilityPolling } from './hooks/useVisibilityPolling';
import { useLiveState } from './hooks/useLiveState';
import { usePermissions } from './hooks/usePermissions';
import { litersToDisplay, displayToLiters, unitLabel, formatVolume } from './utils/units';
import {
  findNozzleByPtsNumber,
  hadRealDispense,
  isCapturingPtsId,
  isReadyProtected,
} from './utils/nozzleState';
import { mapPumpConfigToDispenser, mapNameToFuelType, idleNozzle, resolveNozzleNumber } from './utils/pumpMapping';
import { MAX_DISPENSER_COUNT } from './config';

const PriceConfigTab = lazy(() => import('./components/PriceConfigTab'));
const ShiftReportTab = lazy(() => import('./components/ShiftReportTab'));
const InventoryTab = lazy(() => import('./components/InventoryTab'));
const UserHubTab = lazy(() => import('./components/UserHubTab'));
const OtherTabs = lazy(() => import('./components/OtherTabs'));

function TabFallback() {
  return (
    <div className="flex items-center justify-center h-64">
      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
    </div>
  );
}

const getShiftNameFromId = (id: string, shiftBrackets: any[]) => {
  if (!id) return 'Matutino';
  const parts = id.split('-');
  const lastPart = parts[parts.length - 1];
  const shiftNum = parseInt(lastPart, 10);
  if (isNaN(shiftNum)) return 'Matutino';
  const defaults = ['Matutino', 'Vespertino', 'Nocturno'];
  if (!shiftBrackets || shiftBrackets.length === 0) {
    return defaults[(shiftNum - 1) % defaults.length];
  }
  const index = (shiftNum - 1) % shiftBrackets.length;
  const bracket = shiftBrackets[index];
  if (!bracket) return defaults[(shiftNum - 1) % defaults.length];
  return String(bracket.name || '').replace('Turno ', '') || defaults[(shiftNum - 1) % defaults.length];
};

const getOperationalInitialDispensers = (): DispenserState[] => (
  INITIAL_DISPENSERS.map(dispenser => ({
    ...dispenser,
    nozzles: dispenser.nozzles.map(nozzle => ({
      ...nozzle,
      status: nozzle.status === 'Blocked' ? 'Blocked' : 'Idle',
      currentAmount: 0,
      currentVolume: 0,
      limitAmount: undefined,
      progressPercent: 0,
      isPostpaid: false,
      pendingTransactions: [],
    })),
  }))
);

const normalizeBackendTransaction = (item: any): Transaction => {
  const fuelGrades: FuelType[] = ['Regular Unleaded', 'Premium Unleaded', 'Diesel', 'Kerosene'];
  const nozzle = Number(item.nozzle || item.Nozzle || 1);
  const inferredFuel = fuelGrades[nozzle - 1] || 'Regular Unleaded';
  const rawFuel = item.fuelType || item.fuel_type || item.FuelGradeName || item.ProductName || item.Product || inferredFuel;
  const fuelType = fuelGrades.includes(rawFuel as FuelType) ? rawFuel as FuelType : inferredFuel;
  const pumpId = Number(item.pumpId || item.pump_id || item.Pump || 1);
  const pumpName = item.pumpName || item.pump_name || `Cara ${pumpId}`;
  const amount = Number(item.amount || 0);
  let volume = Number(item.volume || 0);
  // Si el PTS/BD guardó monto sin volumen, estimar litraje con precio unitario
  if (!(volume > 0) && amount > 0) {
    const unitPrice = Number(item.unit_price || item.unitPrice || item.price || 0);
    if (unitPrice > 0) volume = amount / unitPrice;
  }

  return {
    id: String(item.id || item.transaction_id || item.trx_id || `TRX-${Date.now()}`),
    dateTime: item.dateTime || item.date_time || item.created_at || 'N/A',
    pumpId,
    pumpName: pumpName.includes('(') ? pumpName : `${pumpName} (${fuelType === 'Regular Unleaded' ? 'Regular' : fuelType === 'Premium Unleaded' ? 'Súper' : fuelType === 'Diesel' ? 'Diesel' : fuelType})`,
    volume,
    amount,
    fuelType,
    paymentType: item.paymentType || item.payment_type || 'Cash',
    shiftId: item.shiftId || item.shift_id || undefined,
  };
};

/** Volumen en vivo: Volume del PTS, o Amount/precio si Volume viene en 0. */
const resolveLiveDispenseVolume = (
  pumpData: any,
  nozzle: { currentVolume?: number; currentAmount?: number },
  fuelPrice: number,
): number => {
  const rawVol = Number(pumpData?.volume);
  if (Number.isFinite(rawVol) && rawVol > 0) return rawVol;
  const amt = Number(pumpData?.amount ?? nozzle.currentAmount ?? 0);
  const price = Number(pumpData?.price ?? fuelPrice ?? 0);
  if (amt > 0 && price > 0) return parseFloat((amt / price).toFixed(3));
  const prev = Number(nozzle.currentVolume || 0);
  return prev > 0 ? prev : 0;
};

export default function App() {
  const checkIsActiveNozzle = (nozzleFuelType: string, nozzleNumber: number, pumpData: any) => {
    const rawStatus = pumpData.status_type || pumpData.Status || pumpData.status;
    const activeNozzleNumber = (() => {
      const raw = pumpData.nozzle ?? pumpData.Nozzle ?? pumpData.NozzleUp;
      if (raw === null || raw === undefined) return 0;
      return Number(raw) || 0;
    })();

    if (rawStatus === 'PumpOfflineStatus') {
      return false;
    }

    // Preferir empareje por número físico de manguera (todas las caras).
    if (activeNozzleNumber > 0) {
      return activeNozzleNumber === nozzleNumber;
    }

    const gradeName = pumpData.fuel_grade_name || pumpData.FuelGradeName;
    if (gradeName) {
      const grade = gradeName.toLowerCase();
      const type = nozzleFuelType.toLowerCase();
      if (grade.includes('diesel') && type.includes('diesel')) return true;
      if ((grade.includes('petrol') || grade.includes('regular')) && type.includes('regular')) return true;
      if ((grade.includes('premium') || grade.includes('super')) && type.includes('premium')) return true;
      if (grade.includes('lpg') && type.includes('lpg')) return true;
      if (grade.includes('kerosene') && type.includes('kerosene')) return true;
    }

    return false;
  };

  // Navigation Tabs
  const [activeTab, setActiveTab] = useState<string>('dashboard');
  const [posSidebarOpen, setPosSidebarOpen] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [reconciliationRequired, setReconciliationRequired] = useState(false);
  const [livePriceWarning, setLivePriceWarning] = useState<string | null>(null);

  useEffect(() => {
    setPosSidebarOpen(false);
  }, [activeTab]);

  // Authentication & Users State Database.
  // Sin sesión guardada, arranca en la pantalla de login (currentUser=null);
  // con token en localStorage, restaura el operador de la sesión anterior.
  const [users, setUsers] = useState<UserProfile[]>(INITIAL_USERS);
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(() => {
    const stored = getStoredAuthUser();
    if (getAuthToken() && stored) {
      return {
        id: stored.id,
        name: stored.name,
        username: stored.username,
        role: stored.role as UserProfile['role'],
        avatar: stored.avatar || '👤',
        pin: '',
        status: 'Active',
        must_change_pin: Boolean(stored.must_change_pin),
      };
    }
    return null;
  });
  const [pendingSwitchUser, setPendingSwitchUser] = useState<UserProfile | null>(null);
  const [quickSwitchPin, setQuickSwitchPin] = useState<string>('');
  const [quickSwitchError, setQuickSwitchError] = useState<string>('');

  // Sesión expirada o token inválido (401 del backend) → volver al login
  useEffect(() => {
    const onUnauthorized = () => setCurrentUser(null);
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, []);

  // Primary state models
  const [dispensers, setDispensers] = useState<DispenserState[]>(getOperationalInitialDispensers);
  const dispensersRef = useRef(dispensers);
  dispensersRef.current = dispensers;

  /** Manguera PTS (1-based) según mapeo de la cara, no índice global de combustible. */
  const resolveNozzleForPump = (pumpId: number, fuelType: FuelType): number => {
    const d = dispensersRef.current.find((x) => x.id === pumpId);
    return resolveNozzleNumber(d?.nozzles, fuelType);
  };
  const [tanks, setTanks] = useState<TankState[]>(INITIAL_TANKS);
  // prices / setPrices come from useSystemSettings (defined below)
  const [scheduledPrices, setScheduledPrices] = useState<ScheduledPrice[]>(INITIAL_SCHEDULED_PRICES);
  const scheduledPricesRef = useRef(scheduledPrices);
  scheduledPricesRef.current = scheduledPrices;
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [alerts, setAlerts] = useState<ShiftAlert[]>(INITIAL_SHIFTS);

  // Simulation play state — arranca en modo PTS-2 real (no simulando) por defecto.
  const [isSimulating, setIsSimulating] = useState<boolean>(false);

  // SimUniPump web states
  const [nozzleUpStates, setNozzleUpStates] = useState<{ [key: string]: boolean }>({});
  const [triggerStates, setTriggerStates] = useState<{ [key: string]: boolean }>({});

  // Connection health states
  const [isApiOnline, setIsApiOnline] = useState<boolean>(true);
  const [isPts2Online, setIsPts2Online] = useState<boolean>(false);

  // States for Nozzle pending transactions, modal & countdown scheduler
  const [consolidationSeconds, setConsolidationSeconds] = useState<number>(300);
  const [selectedNozzleForTrx, setSelectedNozzleForTrx] = useState<{ dispenserId: number; fuelType: FuelType } | null>(null);
  const completingNozzlesRef = useRef<Set<string>>(new Set());
  // Evita que executeShiftClosureFinal se dispare dos veces en paralelo: al
  // bloquear las caras (paso 1) cambia `dispensers`, y el watcher de abajo
  // que espera a que terminen los despachos también depende de `dispensers`
  // — sin este guard, ese cambio lo vuelve a disparar mientras el primer
  // intento de cierre todavía está esperando la respuesta del backend.
  const shiftClosingInFlightRef = useRef<boolean>(false);

  // Shift metadata state
  const [shiftDetails, setShiftDetails] = useState<ShiftDetails>(() => {
    const now = new Date();
    const datePart = now.toISOString().slice(0, 10).replace(/-/g, '');
    return {
      shiftId: `SH-${datePart}-01`,
      operatorName: 'John Doe',
      startTime: now.toLocaleString('es-GT', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }),
      endTime: '',
      status: 'Active',
    };
  });
  const [nextShiftData, setNextShiftData] = useState<any>(null);

  // Active Pre-authorization dialog state
  const [preauthorizingPumpId, setPreauthorizingPumpId] = useState<number | null>(null);
  const [preauthFuelGrade, setPreauthFuelGrade] = useState<FuelType>('Regular Unleaded');
  const [preauthMode, setPreauthMode] = useState<'Limit' | 'Full'>('Limit');
  const [preauthLimitType, setPreauthLimitType] = useState<'Amount' | 'Volume'>('Amount');
  const [preauthAmount, setPreauthAmount] = useState<string>('20.00');

  // Create Cara/Dispenser Dialog modal state
  const [isAddCaraModalOpen, setIsAddCaraModalOpen] = useState<boolean>(false);

  // Facturación electrónica (FacturacionOrba CR / PE)
  const [billingConfig, setBillingConfig] = useState<BillingConfig | null>(null);
  const [lastFiscalDoc, setLastFiscalDoc] = useState<FiscalDocumentRecord | null>(null);
  const [fiscalCheckoutDraft, setFiscalCheckoutDraft] = useState<{
    lines: CheckoutLineDraft[];
    initialDocType?: '01' | '03';
    initialPaymentMethod?: string;
    promotionLabel?: string;
    onDone?: () => void;
  } | null>(null);
  const [showFiscalDocuments, setShowFiscalDocuments] = useState<boolean>(false);

  // Configuración de Turnos y Métodos de Pago
  const [shiftCount, setShiftCount] = useState<number>(3);

  // System Settings — loaded via hook (centralizes fetch + price mapping)
  const {
    settings: systemSettings,
    prices,
    priceWarning: configuredPriceWarning,
    setPrices,
    updateSetting: updateSystemSetting,
    saveSetting: saveSystemSetting,
    refetch: fetchSystemSettings,
  } = useSystemSettings();
  const pricesRef = useRef(prices);
  pricesRef.current = prices;

  const { can } = usePermissions(currentUser);
  const isOperatorMode = currentUser?.role === 'Operator';

  useEffect(() => {
    if (!currentUser) return;
    const tabPermissionMap: Record<string, Parameters<typeof can>[0]> = {
      settings: 'settings.view',
      pts2RawApi: 'simulator.access',
      priceConfig: 'prices.view',
      shiftReport: 'shift.report',
      inventory: 'inventory.view',
      transactions: 'reports.daily',
      monthlySummary: 'reports.monthly',
      cards: 'cards.manage',
      users: 'users.view',
    };
    const required = tabPermissionMap[activeTab];
    if (required && !can(required)) {
      setActiveTab('dashboard');
    }
  }, [currentUser, activeTab, can]);

  const handleQuickAuthorize = (dispenserId: number, fuelType: FuelType) => {
    if (isShiftClosing) {
      const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setAlerts(prev => [{
        id: `AL-SH-AUTH-ERR-${Math.random()}`,
        dateTime: `Hoy ${timeStr}`,
        pumpName: 'Pistas',
        volume: '—',
        amount: '—',
        paymentType: 'System',
        message: 'Bloqueo de Cierre: No se permiten nuevas autorizaciones durante el cierre de turno.',
        isCustomNote: true,
      }, ...prev]);
      return;
    }
    const nozzleNumber = resolveNozzleForPump(dispenserId, fuelType);
    authorizePtsNow(dispenserId, {
      nozzle: nozzleNumber,
      fuelType,
      mode: 'full',
      shiftId: shiftDetails.shiftId,
    });
  };

  const handleReprintLastDoc = async () => {
    if (!lastFiscalDoc) return;
    const stationId = getPrintStationId();
    const res = lastFiscalDoc.id > 0
      ? await api.reprintFiscalDocument(lastFiscalDoc.id, stationId)
      : await api.printFiscalReceipt(lastFiscalDoc as unknown as Record<string, unknown>, stationId);
    if (!res.ok) {
      printFiscalReceiptWindow(lastFiscalDoc);
    }
  };

  // Ref con el valor más reciente del toggle, para que el intervalo de polling
  // (definido una sola vez por [dispensers.length, isSimulating]) siempre lea
  // el estado actual sin necesidad de reiniciar el intervalo en cada cambio.
  const autoAuthorizeEnabledRef = useRef<boolean>(systemSettings.autoAuthorizeOnNozzleUp);
  useEffect(() => {
    autoAuthorizeEnabledRef.current = systemSettings.autoAuthorizeOnNozzleUp;
  }, [systemSettings.autoAuthorizeOnNozzleUp]);

  /** Mapeo de caras cargado desde BD — sin esto no se autoriza el PTS. */
  const [pumpConfigLoaded, setPumpConfigLoaded] = useState(false);
  const pumpConfigLoadedRef = useRef(false);
  useEffect(() => { pumpConfigLoadedRef.current = pumpConfigLoaded; }, [pumpConfigLoaded]);

  type PendingPtsAuth = {
    nozzle: number;
    fuelType: FuelType;
    mode: 'limit' | 'full' | 'free';
    limitType?: 'Amount' | 'Volume';
    dose?: number;
    shiftId?: string;
    /** Intentos fallidos de envío al PTS-2 (no llega al surtidor: red caída, PTS-2 offline, etc.) */
    attempts?: number;
  };
  const PTS_AUTH_MAX_ATTEMPTS = 1;
  /** Auth local pendiente: solo se envía al PTS cuando la manguera está levantada. */
  const pendingPtsAuthRef = useRef<Map<number, PendingPtsAuth>>(new Map());
  /** Caras con un preset/prepago recién enviado al PTS-2 (badge "📋 PROGRAMADA"
   * temporal, se limpia sola a los 8s o en cuanto el PTS-2 confirma "Prepaid"). */
  const [recentlyProgrammed, setRecentlyProgrammed] = useState<Set<number>>(new Set());
  const ptsAuthInFlightRef = useRef<Set<number>>(new Set());
  /** Auth ya programada (evita autoFree entre delete pending y sendPtsAuthorize). */
  const ptsAuthScheduledRef = useRef<Set<number>>(new Set());
  /** Evita re-autorizar / autoFree justo después de auth o capture. */
  const authCooldownUntilRef = useRef<Map<number, number>>(new Map());

  const armAuthCooldown = (pumpId: number, ms = 4000) => {
    authCooldownUntilRef.current.set(pumpId, Date.now() + ms);
  };

  const isAuthCoolingDown = (pumpId: number): boolean => {
    const until = authCooldownUntilRef.current.get(pumpId) || 0;
    return Date.now() < until;
  };

  const refreshPendingFromDb = () => {
    api.getPendingTransactions().then(pRes => {
      if (pRes.ok && Array.isArray(pRes.data)) {
        applyPendingFromDb(pRes.data as any[]);
      }
    });
  };

  const hasPumpMapping = (pumpId: number): boolean => {
    const d = dispensersRef.current.find((x) => x.id === pumpId);
    return !!(d && Array.isArray(d.nozzles) && d.nozzles.length > 0);
  };

  /**
   * 'ok'      — el PTS-2 confirmó la autorización.
   * 'failed'  — se intentó de verdad (llegó a llamar la API) y falló.
   * 'skipped' — nunca se intentó (mapeo no cargado, nozzle inválido, ya hay
   *             uno en vuelo, o todavía en cooldown de un intento anterior).
   *
   * Distinguir 'failed' de 'skipped' importa: los llamadores cuentan
   * reintentos fallidos contra un límite (PTS_AUTH_MAX_ATTEMPTS) — si un
   * bloqueo por cooldown/in-flight contara igual que un fallo real, el
   * límite se agotaría con intentos que ni siquiera tocaron la red, dejando
   * la manguera "detectada como levantada" pero sin autorizar nunca de verdad.
   */
  const sendPtsAuthorize = async (pumpId: number, auth: PendingPtsAuth): Promise<'ok' | 'failed' | 'skipped'> => {
    if (!pumpConfigLoadedRef.current || !hasPumpMapping(pumpId)) {
      console.warn(`[auth] Bloqueado: mapeo no cargado para cara ${pumpId}`);
      return 'skipped';
    }
    if (auth.nozzle < 1) {
      console.warn(`[auth] Bloqueado: nozzle inválido para cara ${pumpId}`);
      return 'skipped';
    }
    if (ptsAuthInFlightRef.current.has(pumpId) || isAuthCoolingDown(pumpId)) return 'skipped';
    ptsAuthInFlightRef.current.add(pumpId);
    try {
      if (auth.mode === 'full' || auth.mode === 'free') {
        const res = await api.postpayAuthorizePump(pumpId, auth.nozzle, auth.shiftId);
        if (res.ok) {
          pendingPtsAuthRef.current.delete(pumpId);
          armAuthCooldown(pumpId);
          return 'ok';
        }
        // Sin esto, autoFree (autoservicio) reintenta en cada tick de
        // polling sin ningún freno si el PTS-2 sigue rechazando/timeouteando
        // — no depende de pendingPtsAuthRef como el flujo con preset, así
        // que nada más lo frena. Cooldown más largo que en éxito para no
        // bombardear un controlador que ya está fallando.
        console.warn(`[auth] postpay-authorize falló para cara ${pumpId}: ${res.error}`);
        armAuthCooldown(pumpId, 10000);
        return 'failed';
      }
      const fuelPrice = prices.find(p => p.fuelType === auth.fuelType)?.price;
      const res = await api.authorizePump(
        pumpId,
        auth.nozzle,
        auth.limitType,
        auth.dose,
        auth.shiftId,
        fuelPrice,
      );
      if (res.ok) {
        pendingPtsAuthRef.current.delete(pumpId);
        armAuthCooldown(pumpId);
        return 'ok';
      }
      // Mismo freno para el flujo con preset: aunque este SÍ tiene límite de
      // reintentos vía pendingPtsAuthRef (ver más abajo), sin cooldown cada
      // intento fallido se dispara en el siguiente tick de polling casi
      // inmediatamente.
      armAuthCooldown(pumpId, 10000);
      return 'failed';
    } finally {
      setTimeout(() => ptsAuthInFlightRef.current.delete(pumpId), 2500);
    }
  };

  /** Valida mapeo/nozzle antes de encolar o enviar authorize al PTS. */
  const validatePtsAuth = (pumpId: number, auth: PendingPtsAuth): boolean => {
    if (!pumpConfigLoadedRef.current || !hasPumpMapping(pumpId)) {
      const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setAlerts(prev => [{
        id: `AL-AUTH-MAP-${Math.random()}`,
        dateTime: `Hoy ${timeStr}`,
        pumpName: `Cara ${pumpId}`,
        volume: '—',
        amount: '—',
        paymentType: 'System',
        message: `🚫 Sin mapeo: cargue la configuración de caras antes de autorizar el surtidor.`,
        isCustomNote: true,
      }, ...prev]);
      return false;
    }
    if (auth.nozzle < 1) {
      const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setAlerts(prev => [{
        id: `AL-AUTH-NZ-${Math.random()}`,
        dateTime: `Hoy ${timeStr}`,
        pumpName: `Cara ${pumpId}`,
        volume: '—',
        amount: '—',
        paymentType: 'System',
        message: `🚫 Manguera no mapeada para ${auth.fuelType} en Cara ${pumpId}.`,
        isCustomNote: true,
      }, ...prev]);
      return false;
    }
    return true;
  };

  /** Guarda auth local; se usa como reintento si el envío inmediato falla (p. ej. manguera aún no lista). */
  const queuePtsAuth = (pumpId: number, auth: PendingPtsAuth): boolean => {
    if (!validatePtsAuth(pumpId, auth)) return false;
    pendingPtsAuthRef.current.set(pumpId, auth);
    return true;
  };

  /**
   * Prepago (Amount/Volume) y Full: envía PumpAuthorize al PTS-2 de inmediato
   * al confirmar. Si falla, deja la auth en cola para reintentar al levantar.
   */
  const authorizePtsNow = (pumpId: number, auth: PendingPtsAuth): boolean => {
    if (!validatePtsAuth(pumpId, auth)) return false;
    // Evita que el poll de live-state dispare un segundo authorize en paralelo
    ptsAuthScheduledRef.current.add(pumpId);
    pendingPtsAuthRef.current.delete(pumpId);
    void sendPtsAuthorize(pumpId, auth).then((result) => {
      ptsAuthScheduledRef.current.delete(pumpId);
      const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      if (result === 'ok') {
        // Badge temporal "📋 PROGRAMADA" en la tarjeta de la cara: visible de
        // inmediato, se apaga sola a los 8s (para entonces ya debería haber
        // llegado la confirmación real del PTS-2 y cambiar a "✓ AUTORIZADA").
        setRecentlyProgrammed(prev => new Set(prev).add(pumpId));
        setTimeout(() => {
          setRecentlyProgrammed(prev => {
            if (!prev.has(pumpId)) return prev;
            const next = new Set(prev);
            next.delete(pumpId);
            return next;
          });
        }, 8000);
        // Rastro auditable de "esto sí se mandó al PTS-2" — independiente del
        // badge "✓ AUTORIZADA" (que solo aparece cuando el PTS-2 ya confirmó
        // el estado por su propio WebSocket). Esto queda apenas se envía.
        const modeLabel = auth.mode === 'full' ? 'Full (sin límite)'
          : auth.mode === 'free' ? 'Autoservicio'
            : `Preset ${auth.limitType === 'Volume' ? auth.dose + ' Gal' : currencySymbol + auth.dose}`;
        setAlerts(prev => [{
          id: `AL-PROG-${Math.random()}`,
          dateTime: `Hoy ${timeStr}`,
          pumpName: `Cara ${pumpId}`,
          volume: '—',
          amount: auth.dose ? `${currencySymbol}${auth.dose}` : '—',
          paymentType: 'System',
          message: `📋 Venta programada enviada a Cara ${pumpId} (${auth.fuelType}, ${modeLabel}).`,
          isCustomNote: true,
        }, ...prev]);
      } else {
        pendingPtsAuthRef.current.set(pumpId, auth);
      }
    });
    return true;
  };

  // Mismo patrón para el auto-consolidado de despachos pendientes: el
  // intervalo de abajo se define una sola vez y necesita leer el valor
  // vigente sin reiniciarse en cada cambio de ajuste.
  const autoConsolidateEnabledRef = useRef<boolean>(systemSettings.autoConsolidateEnabled);
  const autoConsolidateMinutesRef = useRef<number>(systemSettings.autoConsolidateMinutes);
  useEffect(() => {
    autoConsolidateEnabledRef.current = systemSettings.autoConsolidateEnabled;
    autoConsolidateMinutesRef.current = systemSettings.autoConsolidateMinutes;
  }, [systemSettings.autoConsolidateEnabled, systemSettings.autoConsolidateMinutes]);

  const unitMeasure = systemSettings.unitMeasure;
  const currencySymbol = systemSettings.currencySymbol;
  const stationCountry = systemSettings.stationCountry;
  const stationCity = systemSettings.stationCity;
  const stationCanton = systemSettings.stationCanton;
  const stationDepartment = systemSettings.stationDepartment;

  // Aliases so handlers that call the old setters still compile
  const setUnitMeasure = (v: 'Galones' | 'Litros') => updateSystemSetting('unitMeasure', v);
  const setCurrencySymbol = (v: string) => updateSystemSetting('currencySymbol', v);
  const setStationCountry = (v: string) => updateSystemSetting('stationCountry', v);
  const setStationCity = (v: string) => updateSystemSetting('stationCity', v);
  const setStationCanton = (v: string) => updateSystemSetting('stationCanton', v);
  const setStationDepartment = (v: string) => updateSystemSetting('stationDepartment', v);

  const mergePendingIntoDispensers = (dispensersList: DispenserState[], dbPending: any[]): DispenserState[] => {
    return dispensersList.map(d => ({
      ...d,
      nozzles: d.nozzles.map(n => {
        const matches = dbPending.filter((pt: any) => {
          const pumpId = Number(pt.pumpId ?? pt.pump_id);
          if (pumpId !== d.id) return false;
          const vol = Number(pt.volume || 0);
          const amt = Number(pt.amount || 0);
          // No mostrar ni restaurar ventas en $0.00 / 0 litros
          if (!(vol > 0 && amt > 0)) return false;
          const mappedFuel = mapNameToFuelType(String(pt.fuelType || pt.fuel_type || ''));
          return mappedFuel === n.fuelType || pt.fuelType === n.fuelType;
        });
        const mapped = matches.map((pt: any) => ({
          id: pt.id || pt.trx_id,
          dateTime: pt.dateTime || 'N/A',
          dispenserId: Number(pt.pumpId ?? pt.pump_id),
          volume: litersToDisplay(Number(pt.volume || 0), unitMeasure),
          amount: Number(pt.amount || 0),
          fuelType: n.fuelType,
          status: 'Pending' as const,
          billingType: 'Ticket' as const,
          createdAt: Date.now(),
        }));
        return { ...n, pendingTransactions: mapped };
      }),
    }));
  };

  const applyPendingFromDb = (dbPending: any[]) => {
    setDispensers(prev => mergePendingIntoDispensers(prev, dbPending));
  };

  const recoverSdTransactions = async (): Promise<{
    inserted: number;
    pendingInserted: number;
    error?: string;
  }> => {
    const syncRes = await api.syncPumpTransactions();
    if (!syncRes.ok || !syncRes.data) {
      return { inserted: 0, pendingInserted: 0, error: syncRes.error || 'Error al recuperar SD' };
    }
    if ((syncRes.data as any).error) {
      return { inserted: 0, pendingInserted: 0, error: String((syncRes.data as any).error) };
    }
    return {
      inserted: Number(syncRes.data.inserted || 0),
      pendingInserted: Number(syncRes.data.pending_inserted || 0),
    };
  };

  /** Recuperación SD automática: abre POS, PTS online, o botón Sincronizar. */
  const sdSyncInFlightRef = useRef(false);
  const runAutomaticSdSync = async (opts?: { silent?: boolean; reason?: string }) => {
    if (isSimulating || sdSyncInFlightRef.current) {
      return { inserted: 0, pendingInserted: 0 };
    }
    sdSyncInFlightRef.current = true;
    try {
      const sd = await recoverSdTransactions();
      if (sd.error) {
        if (sd.error.includes('409') || sd.error.includes('/sync/reconciliation/preview')) {
          setReconciliationRequired(true);
        }
        if (!opts?.silent) {
          console.warn(`[SD sync/${opts?.reason || 'auto'}]`, sd.error);
        }
        return sd;
      }

      setReconciliationRequired(false);

      if (sd.pendingInserted > 0 || sd.inserted > 0) {
        const pendingRes = await api.getPendingTransactions();
        if (pendingRes.ok && pendingRes.data) {
          applyPendingFromDb(pendingRes.data as any[]);
        }
        if (shiftDetails.shiftId) {
          reloadShiftTransactions(shiftDetails.shiftId);
        }
        if (!opts?.silent) {
          const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          setAlerts(prev => [{
            id: `AL-SD-${Math.random()}`,
            dateTime: `Hoy ${timeStr}`,
            pumpName: 'SISTEMA',
            volume: '—',
            amount: '—',
            paymentType: 'Auto',
            message: `📦 Recuperación SD automática: ${sd.pendingInserted} pendiente(s) de cobro, ${sd.inserted} ya cobrada(s).`,
            isCustomNote: true,
          }, ...prev]);
        }
      }
      return sd;
    } finally {
      sdSyncInFlightRef.current = false;
    }
  };

  // Load pending transactions once system settings are ready
  useEffect(() => {
    api.getPendingTransactions().then(pRes => {
      if (pRes.ok && pRes.data) {
        applyPendingFromDb(pRes.data as any[]);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unitMeasure]);

  const reloadShiftTransactions = (shiftId: string) => {
    if (!shiftId) return;
    api.getShiftTransactions(shiftId).then(tRes => {
      if (tRes.ok && Array.isArray(tRes.data)) {
        const normalized = (tRes.data as any[])
          .map(normalizeBackendTransaction)
          .filter((tx) => tx.volume > 0 && tx.amount > 0);
        const uniqueTx = normalized.filter((tx, index, self) =>
          self.findIndex(t => t.id === tx.id) === index
        );
        setTransactions(uniqueTx);
      }
    });
  };

  // Abre el modal de confirmación de cierre recargando primero las ventas del
  // turno desde la BD (fuente de verdad que también usa el backend al
  // cerrar). El estado local `transactions` se arma con eventos en vivo —
  // si se perdió alguno (pestaña en segundo plano, reconexión de WS, etc.)
  // la columna "Sistema" del resumen queda incompleta y nunca se autocorrige
  // hasta el próximo sync manual. Este recargo evita mostrar un total viejo
  // justo en el momento en que el operador decide si es seguro cerrar.
  const openShiftCloseConfirm = () => {
    if (shiftDetails.shiftId) {
      reloadShiftTransactions(shiftDetails.shiftId);
    }
    setShowShiftCloseConfirm(true);
  };

  const reloadPendingAfterConfig = () => {
    api.getPendingTransactions().then(pRes => {
      if (pRes.ok && pRes.data) {
        applyPendingFromDb(pRes.data as any[]);
      }
    });
  };

  // Periodic health check — pauses when the tab is hidden (useVisibilityPolling)
  useVisibilityPolling(async () => {
    const health = await api.checkPts2Health();
    setIsApiOnline(health.apiConnected);
    setIsPts2Online(health.pts2Connected);
  }, 5000);

  // ─── PTS-2 Real-time pump status polling (every 2 seconds) ───────────────────
  // El sondeo en sí vive en useLiveState (un solo GET /live/state); este efecto
  // solo reacciona cuando llega un snapshot nuevo y traduce jsonPTS → estado UI.
  const liveState = useLiveState(
    dispensers.length > 0 ? Math.max(...dispensers.map(d => d.id)) : 4,
    !isSimulating,
    // Flag inmediato: en cuanto el backend confirma por WS que guardó una
    // venta (UploadPumpTransaction), refresca pendientes YA — no espera al
    // round-trip de /live/state ni al efecto derivado de más abajo.
    useCallback((reason: string) => {
      if (reason === 'UploadPumpTransaction' || reason === 'EventReview') {
        refreshPendingFromDb();
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
  );

  useEffect(() => {
    if (isSimulating || !liveState.pumps) return;
    const res = liveState;
    /**
     * Maps a jsonPTS status_type string to a dashboard PumpStatus.
     *
     * Flujo contado / autoservicio:
     * 1. Reposo              → Idle
     * 2. Levanta manguera    → Ready  (auto-authorize free si está activo)
     * 3. Gatillo / surte     → Dispensing
     * 4. Fin despacho ↑      → EndOfTransaction (totales; aún no cobro)
     * 5. Cuelga manguera     → Idle + venta a pendientes de cobro
     * Prepago Amount/Volume  → PumpAuthorize al confirmar (no espera levantar)
     *    Sin señal           → Offline
     */
    const mapPts2Status = (statusType: string, nozzleUp: number = 0): PumpStatus => {
      switch (statusType) {
        case 'PumpFillingStatus':
          return 'Dispensing';
        case 'PumpEndOfTransactionStatus':
          return 'EndOfTransaction';
        case 'PumpAuthorizedStatus':
          return 'Authorized';
        case 'PumpOfflineStatus':
          return 'Offline';
        case 'PumpIdleStatus':
          return nozzleUp > 0 ? 'Ready' : 'Idle';
        default:
          return nozzleUp > 0 ? 'Ready' : 'Idle';
      }
    };

    // Niveles de tanque (nunca sobrescribir el último nivel válido con 0 de una sonda Offline)
    if (res.tanks) {
      setTanks(prev => prev.map(t => {
        const matchId = parseInt(t.id.replace(/\D/g, ''), 10) || 0;
        const meas: any = res.tanks?.find((m: any) => (m.Probe || m.probe || m.tank_id) === matchId);
        if (!meas) return t;
        const rawStatus = String(meas.Status ?? meas.status ?? '').trim().toLowerCase();
        const rawDt = String(meas.DateTime ?? meas.date_time ?? '').trim();
        const isOffline = rawStatus === 'offline' || rawStatus === 'error' || rawDt.startsWith('2000-00-00');
        if (isOffline) {
          return {
            ...t,
            probeStatus: rawStatus === 'error' ? 'Error' : 'Offline',
          };
        }
        const rawVol = meas.ProductVolume ?? meas.product_volume ?? meas.volume;
        if (rawVol !== undefined && rawVol !== null) {
          const displayVol = parseFloat(litersToDisplay(Number(rawVol), unitMeasure).toFixed(1));
          const rawTemp = meas.Temperature ?? meas.temperature;
          const rawWater = meas.WaterVolume ?? meas.water_volume;
          const rawHeight = meas.ProductHeight ?? meas.product_level ?? meas.height;
          return {
            ...t,
            currentLevel: displayVol,
            probeStatus: 'Online',
            volumeSource: 'atg_live',
            temperatureC: rawTemp !== undefined ? Number(rawTemp) : t.temperatureC,
            waterVolume: rawWater !== undefined ? Number(rawWater) : t.waterVolume,
            productHeightMm: rawHeight !== undefined ? Number(rawHeight) : t.productHeightMm,
            lastReadingAt: rawDt || t.lastReadingAt,
            status: (displayVol / t.maxCapacity) < 0.15 ? 'Low Level Alert' : 'OK',
          };
        }
        return { ...t, probeStatus: 'Online' };
      }));
    }

    // Precios de la cara 1 (mismas manguera→combustible que /pumps/1/prices)
    if (isPts2Online && res.pumps) {
      const pump1 = res.pumps.find(p => p.pump === 1);
      const nozzlePrices = pump1?.nozzle_prices?.map(p => p * (unitMeasure === "Galones" ? 3.785411784 : 1));
      if (nozzlePrices && nozzlePrices.length > 0) {
        const suspicious = pricesRef.current.find(p => {
          const priceVal = nozzlePrices[resolveNozzleForPump(1, p.fuelType) - 1];
          return Number.isFinite(priceVal) && p.price > 0 && priceVal > Math.max(100, p.price * 20);
        });
        setLivePriceWarning(suspicious
          ? 'Se detectó un precio PTS-2 fuera de escala. GasNova conserva el último precio válido hasta confirmar la unidad/configuración.'
          : null);
        setPrices(currentPrices => {
          return currentPrices.map(p => {
            const nozzleNumber = resolveNozzleForPump(1, p.fuelType);
            const priceVal = nozzlePrices[nozzleNumber - 1];
            const implausible = Number.isFinite(priceVal) && p.price > 0 && priceVal > Math.max(100, p.price * 20);
            if (priceVal !== undefined && !implausible && p.price !== priceVal) {
              return { ...p, price: priceVal, lastUpdated: `Hoy ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` };
            }
            return p;
          });
        });
      }
    }

    if (!res.pumps) return;

    setDispensers(prev => prev.map(dispenser => {
      const rawPump = res.pumps!.find(p => p.pump === dispenser.id);
      if (!rawPump) return dispenser;
      const pumpData = {
        ...rawPump,
        volume: rawPump.volume == null ? null : litersToDisplay(rawPump.volume, unitMeasure),
        last_volume: rawPump.last_volume == null ? null : litersToDisplay(rawPump.last_volume, unitMeasure),
        price: rawPump.price == null ? null : rawPump.price * (unitMeasure === 'Galones' ? 3.785411784 : 1),
      };

      const liftedRaw = (pumpData as any).nozzle ?? (pumpData as any).Nozzle ?? (pumpData as any).NozzleUp;
      const liftedNozzleNumber = liftedRaw === null || liftedRaw === undefined ? 0 : Number(liftedRaw) || 0;
      const pts2Status = mapPts2Status(pumpData.status_type, liftedNozzleNumber);

      // ── Autorizar en PTS ──
      // Prepago Amount/Volume/Full ya se envía al confirmar (authorizePtsNow).
      // Aquí solo: reintento si falló el envío, o auto-authorize free al levantar.
      if (
        !dispenser.isBlocked &&
        liftedNozzleNumber > 0 &&
        (pts2Status === 'Ready' || pts2Status === 'Idle') &&
        pumpConfigLoadedRef.current &&
        hasPumpMapping(dispenser.id) &&
        !ptsAuthInFlightRef.current.has(dispenser.id) &&
        !ptsAuthScheduledRef.current.has(dispenser.id) &&
        !isAuthCoolingDown(dispenser.id)
      ) {
        const liftedNozzle = findNozzleByPtsNumber(dispenser.nozzles, liftedNozzleNumber);
        const pending = pendingPtsAuthRef.current.get(dispenser.id);
        const pendingMatches =
          pending &&
          pending.nozzle === liftedNozzleNumber &&
          liftedNozzle &&
          (liftedNozzle.status === 'Idle' ||
            liftedNozzle.status === 'Ready' ||
            liftedNozzle.status === 'Prepaid' ||
            liftedNozzle.status === 'Authorized');

        const autoFree =
          autoAuthorizeEnabledRef.current &&
          !pending &&
          liftedNozzle &&
          (liftedNozzle.status === 'Idle' || liftedNozzle.status === 'Ready');

        if (pendingMatches || autoFree) {
          const auth: PendingPtsAuth = pendingMatches
            ? pending!
            : {
              nozzle: liftedNozzleNumber,
              fuelType: liftedNozzle!.fuelType,
              mode: 'free',
              shiftId: shiftDetails.shiftId,
            };
          const pumpIdToAuth = dispenser.id;
          // Reservar ANTES de borrar pending — evita ventana donde autoFree dispara otra auth
          ptsAuthScheduledRef.current.add(pumpIdToAuth);
          pendingPtsAuthRef.current.delete(pumpIdToAuth);
          setTimeout(() => {
            ptsAuthScheduledRef.current.delete(pumpIdToAuth);
            void sendPtsAuthorize(pumpIdToAuth, auth).then((result) => {
              if (result === 'skipped' && pendingMatches) {
                // Nunca se intentó de verdad (cooldown, in-flight, mapeo
                // aún cargando) — no cuenta como intento fallido: se
                // reencola tal cual para el próximo tick, sin gastar
                // presupuesto del límite de reintentos de abajo.
                pendingPtsAuthRef.current.set(pumpIdToAuth, auth);
              } else if (result === 'failed' && pendingMatches) {
                const attempts = (auth.attempts || 0) + 1;
                if (attempts >= PTS_AUTH_MAX_ATTEMPTS) {
                  // No llegó al PTS-2 tras varios intentos (controlador
                  // offline, red caída, etc.) — antes se reintentaba en
                  // silencio para siempre: la manguera se quedaba mostrando
                  // "Autorizada/Prepago" sin que nada llegara realmente al
                  // surtidor y sin ningún aviso al operador.
                  pendingPtsAuthRef.current.delete(pumpIdToAuth);
                  const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                  setAlerts(prevAlerts => [{
                    id: `AL-AUTH-FAIL-${Math.random()}`,
                    dateTime: `Hoy ${timeStr}`,
                    pumpName: `Cara ${pumpIdToAuth}`,
                    volume: '—',
                    amount: '—',
                    paymentType: 'System',
                    message: `❌ No se pudo autorizar la Cara ${pumpIdToAuth} en el PTS-2 tras ${attempts} intentos — revise la conexión al controlador. La pre-autorización fue cancelada.`,
                    isCustomNote: true,
                  }, ...prevAlerts]);
                  setDispensers(prevDispensers => prevDispensers.map(d => d.id === pumpIdToAuth ? {
                    ...d,
                    nozzles: d.nozzles.map(n => n.fuelType === auth.fuelType ? {
                      ...n,
                      status: 'Idle' as PumpStatus,
                      limitAmount: undefined,
                      isPostpaid: false,
                      currentAmount: 0,
                      currentVolume: 0,
                      progressPercent: 0,
                    } : n),
                  } : d));
                } else {
                  pendingPtsAuthRef.current.set(pumpIdToAuth, { ...auth, attempts });
                }
              }
            });
          }, 10);
        }
      }

      return {
        ...dispenser,
        nozzles: dispenser.nozzles.map((nozzle, nozzleIdx) => {
          // Número PTS 1-based = posición en el mapeo de la cara
          const thisNozzleNumber = nozzleIdx + 1;
          const isActiveNozzle = checkIsActiveNozzle(nozzle.fuelType, thisNozzleNumber, pumpData);

          // --- State update logic ---
          // Only update nozzles from PTS-2 data when:
          //  a) The nozzle is actively dispensing or end-of-transaction (PTS-2 is authoritative)
          //  b) The nozzle was 'Authorized' (PTS-2 confirmed the authorization)
          //  c) The nozzle is offline
          //  d) Ready = manguera levantada en reposo
          //
          // We DON'T override 'Blocked' or 'Prepaid' that the operator set locally
          // (the PTS-2 can take up to 1-2s to reflect those — optimistic local state).

          if (pts2Status === 'Dispensing' && isActiveNozzle) {
            // Live dispensing: update volume, amount and progress
            const fuelPrice = prices.find(p => p.fuelType === nozzle.fuelType)?.price
              ?? Number(pumpData.price || 0);
            const vol = resolveLiveDispenseVolume(pumpData, nozzle, fuelPrice);
            const amt = Number(pumpData.amount ?? nozzle.currentAmount ?? 0);
            const limit = nozzle.limitAmount;
            const progress = limit && limit > 0
              ? Math.min(100, Math.round((amt / limit) * 100))
              : nozzle.progressPercent;

            return {
              ...nozzle,
              status: 'Dispensing',
              currentVolume: vol,
              currentAmount: amt,
              progressPercent: progress,
            };
          }

          // 2) Manguera levantada en Idle → Ready
          if (pts2Status === 'Ready' && isActiveNozzle) {
            // No pisar fin de despacho / auth / cobro / captura en curso
            if (isReadyProtected(nozzle.status) || isCapturingPtsId(nozzle.ptsTransactionId)) {
              return nozzle;
            }
            return {
              ...nozzle,
              status: 'Ready',
            };
          }

          // Otras mangueras vuelven a Idle si la activa está levantada/despachando
          if ((pts2Status === 'Ready' || pts2Status === 'Dispensing' || pts2Status === 'EndOfTransaction') && !isActiveNozzle) {
            if (nozzle.status === 'Blocked' || nozzle.status === 'Prepaid' || nozzle.status === 'Unpaid' || nozzle.status === 'Authorized') {
              return nozzle;
            }
            if (nozzle.status === 'Ready' || nozzle.status === 'Dispensing' || nozzle.status === 'EndOfTransaction') {
              return { ...nozzle, status: 'Idle' };
            }
          }

          if (pts2Status === 'EndOfTransaction' && isActiveNozzle) {
            // Preferir totales live del ciclo actual. LastVolume/LastAmount del PTS
            // suelen ser de la trx ANTERIOR si solo levantó/bajó sin surtir.
            const fuelPrice = prices.find(p => p.fuelType === nozzle.fuelType)?.price
              ?? Number(pumpData.price || 0);
            const derivedLive = resolveLiveDispenseVolume(pumpData, nozzle, fuelPrice);
            const liveVol = Math.max(Number(nozzle.currentVolume || 0), derivedLive);
            const liveAmt = Number(nozzle.currentAmount || pumpData.amount || 0);
            // Solo vol/monto > 0 cuenta como despacho real (no un Filling vacío)
            const hadRealFill = hadRealDispense(liveVol, liveAmt);

            // Solo levantó y bajó manguera → no capturar venta fantasma
            if (!hadRealFill && !nozzle.ptsTransactionId) {
              const pumpIdHang = dispenser.id;
              setTimeout(() => { api.closeTransaction(pumpIdHang); }, 10);
              pendingPtsAuthRef.current.delete(pumpIdHang);
              return {
                ...nozzle,
                status: 'Idle',
                currentVolume: 0,
                currentAmount: 0,
                progressPercent: 0,
                limitAmount: undefined,
                isPostpaid: false,
                ptsTransactionId: undefined,
              };
            }

            const lastVol = liveVol > 0
              ? liveVol
              : resolveLiveDispenseVolume(
                { volume: pumpData.last_volume ?? pumpData.volume, amount: pumpData.last_amount ?? pumpData.amount, price: pumpData.price },
                nozzle,
                fuelPrice,
              );
            const lastAmt = liveAmt > 0 ? liveAmt : Number(pumpData.last_amount ?? pumpData.amount ?? 0);

            // Estado 4: fin de despacho (manguera aún arriba) — solo totales en UI.
            // La venta pasa a pendientes de cobro AL COLGAR (flujo contado/autoservicio).
            if (!nozzle.ptsTransactionId) {
              const pumpIdCapture = dispenser.id;
              const nozzleFuelType = nozzle.fuelType;

              setTimeout(async () => {
                const captureRes = await api.capturePendingTransaction(pumpIdCapture);
                const skipped = !!(captureRes.ok && (captureRes.data as any)?.skipped);
                if (skipped || !captureRes.ok) {
                  // Sin venta real: cerrar PTS; al colgar volverá a Idle
                  api.closeTransaction(pumpIdCapture);
                  armAuthCooldown(pumpIdCapture);
                  setDispensers(prev => prev.map(d => d.id === pumpIdCapture ? {
                    ...d,
                    nozzles: d.nozzles.map(n => n.fuelType === nozzleFuelType ? {
                      ...n,
                      ptsTransactionId: undefined,
                      // Mantener EOT visual solo si aún hay totales; si no, Idle
                      status: (hadRealDispense(lastVol, lastAmt) ? 'EndOfTransaction' : 'Idle') as PumpStatus,
                      currentVolume: hadRealDispense(lastVol, lastAmt) ? lastVol : 0,
                      currentAmount: hadRealDispense(lastVol, lastAmt) ? lastAmt : 0,
                      progressPercent: hadRealDispense(lastVol, lastAmt) ? 100 : 0,
                      limitAmount: undefined,
                      isPostpaid: false,
                    } : n),
                  } : d));
                  return;
                }

                const realTrxId = String((captureRes.data as any).trx_id || (captureRes.data as any).id || '');
                const capVol = Number((captureRes.data as any).volume ?? lastVol);
                const capAmt = Number((captureRes.data as any).amount ?? lastAmt);

                api.closeTransaction(pumpIdCapture);
                armAuthCooldown(pumpIdCapture);

                if (!realTrxId || !hadRealDispense(capVol, capAmt)) {
                  setDispensers(prev => prev.map(d => d.id === pumpIdCapture ? {
                    ...d,
                    nozzles: d.nozzles.map(n => n.fuelType === nozzleFuelType ? {
                      ...n,
                      status: 'Idle' as PumpStatus,
                      currentVolume: 0,
                      currentAmount: 0,
                      progressPercent: 0,
                      ptsTransactionId: undefined,
                    } : n),
                  } : d));
                  return;
                }

                // Totales listos; pendientes de cobro se cargan al COLGAR (no aquí)
                setDispensers(prev => prev.map(d => d.id === pumpIdCapture ? {
                  ...d,
                  nozzles: d.nozzles.map(n => n.fuelType === nozzleFuelType ? {
                    ...n,
                    status: 'EndOfTransaction' as PumpStatus,
                    ptsTransactionId: realTrxId,
                    currentVolume: capVol,
                    currentAmount: capAmt,
                    progressPercent: 100,
                  } : n),
                } : d));
              }, 50);

              return {
                ...nozzle,
                status: 'EndOfTransaction',
                currentVolume: lastVol,
                currentAmount: lastAmt,
                progressPercent: 100,
                ptsTransactionId: '__capturing__',
              };
            }

            // Ya capturando/capturado: mantener totales en EndOfTransaction
            if (
              nozzle.status === 'EndOfTransaction' ||
              nozzle.status === 'Dispensing' ||
              nozzle.status === 'Unpaid' ||
              isCapturingPtsId(nozzle.ptsTransactionId)
            ) {
              return {
                ...nozzle,
                status: 'EndOfTransaction',
                currentVolume: Math.max(lastVol, Number(nozzle.currentVolume || 0)),
                currentAmount: Math.max(lastAmt, Number(nozzle.currentAmount || 0)),
                progressPercent: 100,
              };
            }
            return nozzle;
          }

          if (pts2Status === 'Authorized' && isActiveNozzle) {
            // Confirmed authorized by PTS-2 — keep as Prepaid in UI
            if (nozzle.status !== 'Prepaid' && nozzle.status !== 'Authorized') {
              return { ...nozzle, status: 'Prepaid' };
            }
          }

          if (pts2Status === 'Offline') {
            return { ...nozzle, status: 'Offline' };
          }

          // Estado 5: manguera COLGADA (Idle + Nozzle/NozzleUp = 0).
          const nozzleHung = pts2Status === 'Idle' && liftedNozzleNumber <= 0;

          if (nozzleHung) {
            // Contado / autoservicio: al COLGAR → venta a pendientes de cobro
            if (nozzle.status === 'Unpaid' || nozzle.status === 'EndOfTransaction') {
              const vol = Number(nozzle.currentVolume || 0);
              const amt = Number(nozzle.currentAmount || 0);
              const pumpIdHang = dispenser.id;
              const stillCapturing = !nozzle.ptsTransactionId || isCapturingPtsId(nozzle.ptsTransactionId);

              if (!hadRealDispense(vol, amt) && stillCapturing) {
                setTimeout(() => { api.closeTransaction(pumpIdHang); }, 10);
                pendingPtsAuthRef.current.delete(pumpIdHang);
                armAuthCooldown(pumpIdHang);
                return {
                  ...nozzle,
                  status: 'Idle',
                  currentVolume: 0,
                  currentAmount: 0,
                  progressPercent: 0,
                  isPostpaid: false,
                  limitAmount: undefined,
                  ptsTransactionId: undefined,
                };
              }

              // Despacho real: asegurar capture + pasar a cola pendiente al colgar
              setTimeout(async () => {
                if (stillCapturing && hadRealDispense(vol, amt)) {
                  const captureRes = await api.capturePendingTransaction(pumpIdHang);
                  const skipped = !!(captureRes.ok && (captureRes.data as any)?.skipped);
                  if (!skipped && captureRes.ok && captureRes.data) {
                    const capVol = Number((captureRes.data as any).volume ?? vol);
                    const capAmt = Number((captureRes.data as any).amount ?? amt);
                    if (!hadRealDispense(capVol, capAmt)) {
                      api.closeTransaction(pumpIdHang);
                      armAuthCooldown(pumpIdHang);
                      return;
                    }
                  }
                  api.closeTransaction(pumpIdHang);
                }
                refreshPendingFromDb();
                armAuthCooldown(pumpIdHang);
              }, 10);

              pendingPtsAuthRef.current.delete(pumpIdHang);
              return {
                ...nozzle,
                status: 'Idle',
                currentVolume: 0,
                currentAmount: 0,
                progressPercent: 0,
                isPostpaid: false,
                limitAmount: undefined,
                ptsTransactionId: undefined,
              };
            }

            // Levantó/autorizó y colgó sin despacho → reposo (incluye Prepaid)
            if (
              nozzle.status === 'Ready' ||
              nozzle.status === 'Authorized' ||
              nozzle.status === 'Dispensing' ||
              nozzle.status === 'Prepaid'
            ) {
              pendingPtsAuthRef.current.delete(dispenser.id);
              armAuthCooldown(dispenser.id);
              return {
                ...nozzle,
                status: 'Idle',
                currentVolume: 0,
                currentAmount: 0,
                progressPercent: 0,
                isPostpaid: false,
                limitAmount: undefined,
                ptsTransactionId: undefined,
              };
            }
          }

          return nozzle;
        }),
      };
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveState.pumps, liveState.tanks, isSimulating, unitMeasure, isPts2Online]);

  // El backend guarda cada UploadPumpTransaction real en pending_transactions
  // de forma independiente a este navegador (su propio WebSocket al PTS-2,
  // ver websocket.py) y avisa por /ws/live-state — pero ese socket solo
  // dispara un refetch de /live/state (estados de bomba), no de
  // /pumps/pending-transactions. Sin este efecto, un despacho capturado así
  // (p.ej. este cliente se conectó después de que colgara la manguera, o lo
  // capturó otra pestaña/terminal) nunca aparece en "Despachos en Pistolera"
  // para que el operador decida Ticket/Factura/descarga hasta el próximo
  // mount o sync manual. Se engancha a la misma señal que ya refresca
  // /live/state (push del WS o el heartbeat de respaldo) para no agregar
  // un poll aparte.
  useEffect(() => {
    if (isSimulating) return;
    refreshPendingFromDb();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveState.pumps, liveState.tanks, isSimulating]);

  const [shiftBrackets, setShiftBrackets] = useState([
    { id: '1', name: 'Turno Matutino', start: '06:00', end: '14:00' },
    { id: '2', name: 'Turno Vespertino', start: '14:00', end: '22:00' },
    { id: '3', name: 'Turno Nocturno', start: '22:00', end: '06:00' },
  ]);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([
    { id: 'Cash', name: 'Efectivo / Cash', emoji: '💵', color: 'emerald', enabled: true },
    { id: 'Credit Card', name: 'Tarjeta de Crédito', emoji: '💳', color: 'blue', enabled: true },
    { id: 'Debit Card', name: 'Tarjeta de Débito', emoji: '🏦', color: 'amber', enabled: true },
    { id: 'Fleet Card', name: 'Vales y Flotillas Corporativas', emoji: '🚚', color: 'slate', enabled: true }
  ]);
  const [themeMode, setThemeMode] = useState<string>('slate');

  const enabledPaymentMethods = paymentMethods.filter(p => p.enabled).map(p => p.id);

  // Cierre de Turno states
  const [isShiftClosing, setIsShiftClosing] = useState<boolean>(false);
  const [pendingMeters, setPendingMeters] = useState<{ [key: string]: string } | null>(null);
  const [pendingMechCounters, setPendingMechCounters] = useState<Record<number, { vol: number; amt: number }>>({});
  const [showShiftReceipt, setShowShiftReceipt] = useState<boolean>(false);
  const [receiptShiftDetails, setReceiptShiftDetails] = useState<ShiftDetails | null>(null);
  const [receiptTransactions, setReceiptTransactions] = useState<Transaction[]>([]);
  const [showShiftCloseConfirm, setShowShiftCloseConfirm] = useState<boolean>(false);
  const [shiftCloseError, setShiftCloseError] = useState<string | null>(null);
  const [showPumpCounters, setShowPumpCounters] = useState<boolean>(false);
  // Confirmación en pantalla (no window.confirm) para "Bloquear/Desbloquear
  // Todas" — en terminales POS/kiosko el diálogo nativo del navegador puede
  // quedar bloqueado o descartarse solo, dejando el botón "sin hacer nada"
  // en apariencia.
  const [showBlockAllConfirm, setShowBlockAllConfirm] = useState<boolean>(false);

  const handleManualSync = async () => {
    // Misma recuperación SD automática, forzada por el operador
    const sd = await runAutomaticSdSync({ silent: true, reason: 'manual' });

    // Refrescar pendientes por si no hubo inserts nuevos pero cambió la cola
    const pendingRes = await api.getPendingTransactions();
    if (pendingRes.ok && pendingRes.data) {
      applyPendingFromDb(pendingRes.data as any[]);
    }

    if (shiftDetails.shiftId) {
      reloadShiftTransactions(shiftDetails.shiftId);
    }

    api.getScheduledPrices().then(res => {
      if (res.ok && res.data) {
        const mapped = res.data.map((item: any) => ({
          id: item.id,
          dateTime: item.date_time,
          fuelType: item.fuel_type as FuelType,
          newPrice: item.new_price * (unitMeasure === "Galones" ? 3.785411784 : 1),
          status: item.status as any
        }));
        setScheduledPrices(mapped);
      }
    });

    const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const sdMsg = sd.error
      ? `⚠️ SD: ${sd.error}`
      : `SD: ${sd.pendingInserted} pendientes + ${sd.inserted} cobradas`;
    setAlerts(prev => [{
      id: `AL-SYNC-${Math.random()}`,
      dateTime: `Hoy ${timeStr}`,
      pumpName: 'SISTEMA',
      volume: '—',
      amount: '—',
      paymentType: 'Auto',
      message: `🔄 Sincronización completada. ${sdMsg}`,
      isCustomNote: true
    }, ...prev]);
  };

  // Recuperación SD automática:
  // 1) al abrir / cuando PTS-2 queda online
  // 2) en segundo plano cada 60 s (sin pulsar Sincronizar)
  useEffect(() => {
    if (isSimulating || !isPts2Online) return;
    runAutomaticSdSync({ reason: 'pts-online' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSimulating, isPts2Online]);

  useVisibilityPolling(
    () => { runAutomaticSdSync({ silent: true, reason: 'interval' }); },
    60_000,
    !isSimulating && isPts2Online && !reconciliationRequired,
  );

  // Pre-authorization handler
  const handlePreAuthorizeClick = (dispenserId: number, fuelType: FuelType) => {
    if (isShiftClosing) {
      const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const errorAlert: ShiftAlert = {
        id: `AL-SH-PREAUTH-ERR-${Math.random()}`,
        dateTime: `Hoy ${timeStr}`,
        pumpName: `Pistas`,
        volume: '—',
        amount: '—',
        paymentType: 'System',
        message: `🚫 Bloqueo de Cierre: No se permiten nuevas pre-autorizaciones durante el proceso de cierre de turno.`,
        isCustomNote: true
      };
      setAlerts(prev => [errorAlert, ...prev]);
      return;
    }

    // Check if Cara is already in use by another nozzle
    const disp = dispensers.find(d => d.id === dispenserId);
    if (disp) {
      const activeNozzle = disp.nozzles.find(n =>
        n.status === 'Dispensing' || n.status === 'Prepaid' || n.status === 'Unpaid' || n.status === 'EndOfTransaction' || n.status === 'Ready'
      );
      if (activeNozzle && activeNozzle.fuelType !== fuelType) {
        const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        const errorAlert: ShiftAlert = {
          id: `AL-ERR-${Math.random()}`,
          dateTime: `Hoy ${timeStr}`,
          pumpName: `Cara ${dispenserId}`,
          volume: '—',
          amount: '—',
          paymentType: 'System',
          message: `🚫 Enclavamiento: La Cara ${dispenserId} ya está ocupada con ${activeNozzle.fuelType}. La manguera de ${fuelType} permanecerá inactiva.`,
          isCustomNote: true
        };
        setAlerts(prev => [errorAlert, ...prev]);
        return;
      }
    }
    setPreauthorizingPumpId(dispenserId);
    setPreauthFuelGrade(fuelType);
    setPreauthMode('Limit');
    setPreauthAmount('20.00');
  };

  const handleConfirmPreauth = () => {
    if (preauthorizingPumpId === null) return;

    const valLimit = preauthMode === 'Limit' ? parseFloat(preauthAmount) : undefined;
    if (preauthMode === 'Limit' && (!valLimit || isNaN(valLimit) || valLimit <= 0)) {
      alert('Por favor ingrese un monto o volumen válido para pre-autorizar.');
      return;
    }

    const nozzleNumber = resolveNozzleForPump(preauthorizingPumpId, preauthFuelGrade);
    const auth: PendingPtsAuth = {
      nozzle: nozzleNumber,
      fuelType: preauthFuelGrade,
      mode: preauthMode === 'Full' ? 'full' : 'limit',
      limitType: preauthMode === 'Limit' ? preauthLimitType : undefined,
      dose: preauthMode === 'Limit' ? valLimit : undefined,
      shiftId: shiftDetails.shiftId,
    };
    const sent = authorizePtsNow(preauthorizingPumpId, auth);
    if (!sent) return;

    setDispensers(prev => prev.map(d => {
      if (d.id === preauthorizingPumpId) {
        return {
          ...d,
          nozzles: d.nozzles.map(n => {
            if (n.fuelType === preauthFuelGrade) {
              return {
                ...n,
                status: 'Prepaid',
                limitAmount: valLimit,
                isPostpaid: preauthMode === 'Full',
                currentAmount: 0.0,
                currentVolume: 0.0,
                progressPercent: 0
              };
            }
            return n;
          })
        };
      }
      return d;
    }));

    // Add alert log
    const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const getModeLabel = () => {
      if (preauthMode === 'Limit') {
        return preauthLimitType === 'Amount'
          ? `Prepago ${currencySymbol}${valLimit?.toFixed(2)}`
          : `Prepago ${valLimit?.toFixed(2)} ${unitMeasure === 'Galones' ? 'Gal' : 'L'}`;
      }
      return 'Tanque Lleno';
    };

    const authNote: ShiftAlert = {
      id: `AL-AUTH-${Math.random()}`,
      dateTime: `Hoy ${timeStr}`,
      pumpName: `Cara ${preauthorizingPumpId} (${preauthFuelGrade})`,
      volume: preauthMode === 'Limit' && preauthLimitType === 'Volume' && valLimit ? `${valLimit.toFixed(3)} ${unitMeasure === 'Galones' ? 'Gal' : 'L'}` : '0.000 Gal',
      amount: preauthMode === 'Full' ? 'Tanque Lleno' : (preauthMode === 'Limit' && preauthLimitType === 'Amount' && valLimit ? `${currencySymbol}${valLimit.toFixed(2)}` : 'S/L'),
      paymentType: preauthMode === 'Full' ? 'Postpago' : 'Pre-auth',
      message: `Cara ${preauthorizingPumpId}: ${getModeLabel()} enviado al PTS-2 — levante la manguera de ${preauthFuelGrade} para surtir`,
      isCustomNote: true
    };
    setAlerts(prev => [authNote, ...prev]);
    setPreauthorizingPumpId(null);
  };

  // SimUniPump web simulator event handlers
  const handleToggleNozzleUp = (dispenserId: number, fuelType: FuelType) => {
    const key = `${dispenserId}-${fuelType}`;
    const wasUp = !!nozzleUpStates[key];
    const nextUp = !wasUp;

    setNozzleUpStates(prev => ({
      ...prev,
      [key]: nextUp
    }));

    if (!nextUp) {
      // Nozzle is hung up: clear trigger and if it was dispensing, complete it
      setTriggerStates(prev => ({
        ...prev,
        [key]: false
      }));

      setDispensers(prev => prev.map(d => {
        if (d.id === dispenserId) {
          return {
            ...d,
            nozzles: d.nozzles.map(n => {
              if (n.fuelType !== fuelType) return n;

              if (n.status === 'Dispensing') {
                const finalAmount = n.currentAmount;
                const finalVolume = n.currentVolume;
                setTimeout(() => {
                  completeFuelingJob(dispenserId, finalVolume, finalAmount, fuelType);
                }, 10);
                return {
                  ...n,
                  status: 'Idle',
                  currentAmount: 0.0,
                  currentVolume: 0.0,
                  progressPercent: 0,
                  isPostpaid: false,
                  limitAmount: undefined
                };
              }

              if (n.status === 'Prepaid') {
                // Se autorizó pero nunca se apretó el gatillo: no hubo
                // despacho real, así que no se genera venta — solo se
                // cancela la autorización local.
                return {
                  ...n,
                  status: 'Idle',
                  currentAmount: 0.0,
                  currentVolume: 0.0,
                  progressPercent: 0,
                  isPostpaid: false,
                  limitAmount: undefined
                };
              }

              return n;
            })
          };
        }
        return d;
      }));
    }
  };

  const handleToggleTrigger = (dispenserId: number, fuelType: FuelType) => {
    const key = `${dispenserId}-${fuelType}`;
    const wasActive = !!triggerStates[key];
    const nextActive = !wasActive;

    setTriggerStates(prev => ({
      ...prev,
      [key]: nextActive
    }));

    if (nextActive) {
      // If nozzle is up and authorized (Prepaid or postpaid), transition to Dispensing
      setDispensers(prev => prev.map(d => {
        if (d.id === dispenserId) {
          return {
            ...d,
            nozzles: d.nozzles.map(n => {
              if (n.fuelType === fuelType) {
                if (n.status === 'Prepaid' || n.isPostpaid) {
                  api.startDispensing(dispenserId);
                  return {
                    ...n,
                    status: 'Dispensing',
                    progressPercent: n.progressPercent || 0
                  };
                }
              }
              return n;
            })
          };
        }
        return d;
      }));
    }
  };

  const handleResetAllSimulator = () => {
    setNozzleUpStates({});
    setTriggerStates({});
    setDispensers(prev => prev.map(d => ({
      ...d,
      nozzles: d.nozzles.map(n => ({
        ...n,
        status: n.status === 'Dispensing' || n.status === 'Prepaid' ? 'Idle' : n.status,
        currentAmount: 0.0,
        currentVolume: 0.0,
        progressPercent: 0,
        limitAmount: undefined,
        isPostpaid: false
      }))
    })));
  };

  // Launch pre-authorized fuel load or simulate free refueling trigger
  const handleStartFuelingJob = (dispenserId: number, fuelType: FuelType) => {
    // Sync SimUniPump visual state: set nozzle to Up
    const key = `${dispenserId}-${fuelType}`;
    setNozzleUpStates(prev => ({ ...prev, [key]: true }));

    setDispensers(prev => prev.map(d => {
      if (d.id === dispenserId) {
        return {
          ...d,
          nozzles: d.nozzles.map(n => {
            if (n.fuelType === fuelType && n.status === 'Prepaid') {
              return {
                ...n,
                status: 'Dispensing', // transitions to dispensing and starts count increment
                progressPercent: 0
              };
            }
            return n;
          })
        };
      }
      return d;
    }));

    // Call backend start-dispensing logical endpoint
    api.startDispensing(dispenserId);
  };

  // Direct descolgar (lift) & start dispensing immediately (autoservicio)
  const handleDirectLiftAndStart = (dispenserId: number, fuelType: FuelType) => {
    if (isShiftClosing) {
      const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const errorAlert: ShiftAlert = {
        id: `AL-SH-LIFT-ERR-${Math.random()}`,
        dateTime: `Hoy ${timeStr}`,
        pumpName: `Pistas`,
        volume: '—',
        amount: '—',
        paymentType: 'System',
        message: `🚫 Bloqueo de Cierre: No se permite iniciar despachos directos durante el proceso de cierre de turno.`,
        isCustomNote: true
      };
      setAlerts(prev => [errorAlert, ...prev]);
      return;
    }

    // Check if Cara is already in use by another nozzle
    const disp = dispensers.find(d => d.id === dispenserId);
    if (disp) {
      const activeNozzle = disp.nozzles.find(n =>
        n.status === 'Dispensing' || n.status === 'Prepaid' || n.status === 'Unpaid' || n.status === 'EndOfTransaction' || n.status === 'Ready'
      );
      if (activeNozzle && activeNozzle.fuelType !== fuelType) {
        const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        const errorAlert: ShiftAlert = {
          id: `AL-LIFT-ERR-${Math.random()}`,
          dateTime: `Hoy ${timeStr}`,
          pumpName: `Cara ${dispenserId}`,
          volume: '—',
          amount: '—',
          paymentType: 'System',
          message: `🚫 Bloqueo Mecánico: No se puede activar la manguera de ${fuelType} en la Cara ${dispenserId} porque ya está activa la manguera de ${activeNozzle.fuelType}.`,
          isCustomNote: true
        };
        setAlerts(prev => [errorAlert, ...prev]);
        return;
      }
    }

    // Sync SimUniPump visual state: set nozzle to Up
    const key = `${dispenserId}-${fuelType}`;
    setNozzleUpStates(prev => ({ ...prev, [key]: true }));

    const nozzleNumber = resolveNozzleForPump(dispenserId, fuelType);
    const queued = queuePtsAuth(dispenserId, {
      nozzle: nozzleNumber,
      fuelType,
      mode: 'full',
      shiftId: shiftDetails.shiftId,
    });
    if (!queued) return;

    setDispensers(prev => prev.map(d => {
      if (d.id === dispenserId) {
        return {
          ...d,
          nozzles: d.nozzles.map(n => {
            if (n.fuelType === fuelType && (n.status === 'Idle' || n.status === 'Ready')) {
              return {
                ...n,
                status: 'Prepaid',
                isPostpaid: true,
                currentAmount: 0.0,
                currentVolume: 0.0,
                progressPercent: 0
              };
            }
            return n;
          })
        };
      }
      return d;
    }));

    // En simulador la manguera ya quedó “arriba”: activar PTS de inmediato.
    // En PTS real, el poll envía authorize al ver NozzleUp / Ready.
    if (isSimulating) {
      void sendPtsAuthorize(dispenserId, {
        nozzle: nozzleNumber,
        fuelType,
        mode: 'full',
        shiftId: shiftDetails.shiftId,
      }).then((result) => {
        if (result === 'ok') api.startDispensing(dispenserId);
      });
    }

    // Add alert log
    const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const liftAlert: ShiftAlert = {
      id: `AL-LIFT-${Math.random()}`,
      dateTime: `Hoy ${timeStr}`,
      pumpName: `Cara ${dispenserId} (${fuelType.split(' ')[0]})`,
      volume: '0.000 Gal',
      amount: 'Postpago',
      paymentType: 'Postpago',
      message: isSimulating
        ? `⚡ Cara ${dispenserId}: despacho directo de ${fuelType}`
        : `⚡ Cara ${dispenserId}: postpago listo — active el surtidor levantando la manguera de ${fuelType}`,
      isCustomNote: true
    };
    setAlerts(prev => [liftAlert, ...prev]);
  };

  // Emergency Stop Handler (instant transition to Blocked)
  const handleEmergencyStopClick = (dispenserId: number, fuelType: FuelType) => {
    let stoppedAmount = 0;
    let stoppedVolume = 0;
    let wasDispensing = false;

    // First pass: capture current values from the dispensing nozzle
    setDispensers(prev => prev.map(d => {
      if (d.id === dispenserId) {
        return {
          ...d,
          nozzles: d.nozzles.map(n => {
            if (n.fuelType === fuelType) {
              if (n.status === 'Dispensing') {
                wasDispensing = true;
                stoppedAmount = n.currentAmount;
                stoppedVolume = n.currentVolume;

                // Build pending transaction with what was dispensed so far
                const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
                const stopTrxId = `TRX-S${Math.floor(100 + Math.random() * 900)}`;
                const pendingTrx: NozzleTransaction = {
                  id: stopTrxId,
                  dateTime: `Hoy ${timeStr}`,
                  dispenserId,
                  volume: stoppedVolume,
                  amount: stoppedAmount,
                  fuelType,
                  status: 'Pending',
                  billingType: 'Ticket',
                  createdAt: Date.now()
                };

                // Reset nozzle to Idle and attach the pending transaction
                return {
                  ...n,
                  status: 'Idle' as PumpStatus,
                  currentAmount: 0,
                  currentVolume: 0,
                  progressPercent: 0,
                  isPostpaid: false,
                  limitAmount: undefined,
                  pendingTransactions: [...(n.pendingTransactions || []), pendingTrx]
                };
              }
              // Non-dispensing nozzle (e.g. Blocked) → just reset to Idle
              return {
                ...n,
                status: 'Idle' as PumpStatus,
                currentAmount: 0,
                currentVolume: 0,
                progressPercent: 0,
                isPostpaid: false,
                limitAmount: undefined
              };
            }
            return n;
          })
        };
      }
      return d;
    }));

    // Call backend to trigger emergency stop
    api.emergencyStopPump(dispenserId);

    // Deduct dispensed volume from tank
    if (wasDispensing && stoppedVolume > 0) {
      setTanks(prevTanks => prevTanks.map(tank => {
        if (tank.fuelType === fuelType) {
          const nextLvl = Math.max(0, tank.currentLevel - stoppedVolume);
          return {
            ...tank,
            currentLevel: parseFloat(nextLvl.toFixed(1)),
            status: nextLvl < 3500 ? 'Low Level Alert' : 'OK'
          };
        }
        return tank;
      }));
    }

    // Add shift alert
    const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const stopAlert: ShiftAlert = {
      id: `AL-EMG-${Math.random()}`,
      dateTime: `Hoy ${timeStr}`,
      pumpName: `Cara ${dispenserId} (${fuelType === 'Regular Unleaded' ? 'Regular' : fuelType === 'Premium Unleaded' ? 'Súper' : 'Diesel'})`,
      volume: wasDispensing ? `${stoppedVolume.toFixed(3)} Gal` : '0.000 Gal',
      amount: wasDispensing ? `${currencySymbol}${stoppedAmount.toFixed(2)}` : `${currencySymbol}0.00`,
      paymentType: wasDispensing ? 'Hose Pend.' : 'S.O.S',
      message: wasDispensing
        ? `■ Despacho detenido manualmente en Cara ${dispenserId} (${fuelType === 'Regular Unleaded' ? 'Regular' : fuelType === 'Premium Unleaded' ? 'Súper' : 'Diesel'}). ${stoppedVolume.toFixed(3)} Gal · ${currencySymbol}${stoppedAmount.toFixed(2)} agregados a despachos pendientes.`
        : `🛑 PARADA DE EMERGENCIA en Cara ${dispenserId} - Manguera ${fuelType === 'Regular Unleaded' ? 'Regular' : fuelType === 'Premium Unleaded' ? 'Súper' : 'Diesel'} (sin despacho activo).`,
      isCustomNote: true
    };
    setAlerts(prev => [stopAlert, ...prev]);
  };

  // Parada de emergencia GENERAL — detiene TODAS las caras/mangueras de una vez.
  // Usa el comando nativo PumpEmergencyStop con Pump=0 (una sola llamada al PTS-2
  // en vez de una por bomba), y localmente resetea cada manguera a Idle,
  // preservando lo ya despachado como pendiente por cobrar.
  const handleEmergencyStopAllClick = () => {
    const tankDeductions: Record<string, number> = {};

    setDispensers(prev => prev.map(d => ({
      ...d,
      nozzles: d.nozzles.map(n => {
        if (n.status === 'Dispensing') {
          const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          const stopTrxId = `TRX-S${Math.floor(100 + Math.random() * 900)}`;
          const pendingTrx: NozzleTransaction = {
            id: stopTrxId,
            dateTime: `Hoy ${timeStr}`,
            dispenserId: d.id,
            volume: n.currentVolume,
            amount: n.currentAmount,
            fuelType: n.fuelType,
            status: 'Pending',
            billingType: 'Ticket',
            createdAt: Date.now(),
          };
          if (n.currentVolume > 0) {
            tankDeductions[n.fuelType] = (tankDeductions[n.fuelType] || 0) + n.currentVolume;
          }
          return {
            ...n,
            status: 'Idle' as PumpStatus,
            currentAmount: 0,
            currentVolume: 0,
            progressPercent: 0,
            isPostpaid: false,
            limitAmount: undefined,
            pendingTransactions: [...(n.pendingTransactions || []), pendingTrx],
          };
        }
        return {
          ...n,
          status: 'Idle' as PumpStatus,
          currentAmount: 0,
          currentVolume: 0,
          progressPercent: 0,
          isPostpaid: false,
          limitAmount: undefined,
        };
      }),
    })));

    // Un solo comando nativo al PTS-2 (Pump=0 = todas las bombas)
    api.emergencyStopAll();

    if (Object.keys(tankDeductions).length > 0) {
      setTanks(prevTanks => prevTanks.map(tank => {
        const deducted = tankDeductions[tank.fuelType];
        if (!deducted) return tank;
        const nextLvl = Math.max(0, tank.currentLevel - deducted);
        return {
          ...tank,
          currentLevel: parseFloat(nextLvl.toFixed(1)),
          status: nextLvl < 3500 ? 'Low Level Alert' : 'OK',
        };
      }));
    }

    const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const stopAllAlert: ShiftAlert = {
      id: `AL-EMG-ALL-${Math.random()}`,
      dateTime: `Hoy ${timeStr}`,
      pumpName: 'TODAS LAS CARAS',
      volume: '—',
      amount: '—',
      paymentType: 'S.O.S',
      message: '🛑 PARADA DE EMERGENCIA GENERAL — todas las caras detenidas. Despachos en curso movidos a pendientes por cobrar.',
      isCustomNote: true,
    };
    setAlerts(prev => [stopAllAlert, ...prev]);
  };

  // Stop dispenser logically (PumpStop)
  const handleStopPump = (dispenserId: number, fuelType: FuelType) => {
    // Call backend to trigger stop
    api.stopPump(dispenserId).then(() => {
      // Add shift alert log
      const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const stopNote: ShiftAlert = {
        id: `AL-STP-${Math.random()}`,
        dateTime: `Hoy ${timeStr}`,
        pumpName: `Cara ${dispenserId}`,
        volume: '0.00 Gal',
        amount: `${currencySymbol}0.00`,
        paymentType: 'Stop',
        message: `Mando de Detener (PumpStop) enviado a la Cara ${dispenserId} (${fuelType})`,
        isCustomNote: true
      };
      setAlerts(prev => [stopNote, ...prev]);
    });
  };

  // Unlock / reset pump to general Ready state
  const handleResetPumpClick = (dispenserId: number, fuelType: FuelType) => {
    setDispensers(prev => prev.map(d => {
      if (d.id === dispenserId) {
        return {
          ...d,
          nozzles: d.nozzles.map(n => {
            if (n.fuelType === fuelType) {
              return {
                ...n,
                status: 'Idle',
                currentAmount: 0.0,
                currentVolume: 0.0,
                progressPercent: 0
              };
            }
            return n;
          })
        };
      }
      return d;
    }));

    // Call backend to unlock pump
    api.unlockPump(dispenserId);

    // Shift Note log
    const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const resetNote: ShiftAlert = {
      id: `AL-RST-${Math.random()}`,
      dateTime: `Hoy ${timeStr}`,
      pumpName: `Cara ${dispenserId}`,
      volume: '0.00 Gal',
      amount: `${currencySymbol}0.00`,
      paymentType: 'Reset',
      message: `Manguera ${fuelType === 'Regular Unleaded' ? 'Regular' : fuelType === 'Premium Unleaded' ? 'Súper' : 'Diesel'} de la Cara ${dispenserId} desbloqueada y armada exitosamente.`,
      isCustomNote: true
    };
    setAlerts(prev => [resetNote, ...prev]);
  };

  // Navega a la pestaña de Gestión donde está el panel de caras
  const handleAddDispenser = () => {
    setActiveTab('settings');
  };

  // Toggle Dispenser Global Block Handler
  const handleToggleBlockDispenser = (dispenserId: number) => {
    let nextState = false;
    setDispensers(prev => prev.map(d => {
      if (d.id === dispenserId) {
        nextState = !d.isBlocked;
        return {
          ...d,
          isBlocked: nextState,
          nozzles: d.nozzles.map(n => {
            if (nextState) {
              return {
                ...n,
                status: n.status === 'Dispensing' ? 'Dispensing' : 'Blocked'
              };
            } else {
              return {
                ...n,
                status: n.status === 'Blocked' ? 'Idle' : n.status
              };
            }
          })
        };
      }
      return d;
    }));

    // Call backend to lock or unlock dispenser
    if (nextState) {
      api.lockPump(dispenserId);
    } else {
      api.unlockPump(dispenserId);
    }

    // Audit log update
    const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const blockMsg = nextState
      ? `🛑 Consola: Cara ${dispenserId} BLOQUEADA por seguridad del operador. Todas las mangueras inhabilitadas.`
      : `✓ Consola: Cara ${dispenserId} DESBLOQUEADA y re-armada de forma remota.`;

    const alertNote: ShiftAlert = {
      id: `AL-LCK-${Math.random()}`,
      dateTime: `Hoy ${timeStr}`,
      pumpName: `Cara ${dispenserId}`,
      volume: '—',
      amount: '—',
      paymentType: 'System',
      message: blockMsg,
      isCustomNote: true
    };
    setAlerts(prev => [alertNote, ...prev]);
  };

  // Bloqueo/desbloqueo general: si alguna cara sigue libre, bloquea todas
  // las que falten; si ya están todas bloqueadas, las desbloquea todas.
  // Reusa handleToggleBlockDispenser cara por cara (mismo lockPump/unlockPump
  // real al PTS-2 y mismo log de auditoría que el bloqueo individual).
  const handleToggleBlockAllDispensers = () => {
    const allBlocked = dispensers.length > 0 && dispensers.every(d => d.isBlocked);
    dispensers.forEach(d => {
      if (allBlocked ? d.isBlocked : !d.isBlocked) {
        handleToggleBlockDispenser(d.id);
      }
    });
  };

  // Update customize nozzle list for a dispenser (1-4 products)
  const handleUpdateNozzles = (dispenserId: number, updatedNozzles: NozzleState[]) => {
    setDispensers(prev => {
      const next = prev.map(d => {
        if (d.id !== dispenserId) return d;
        const updated = { ...d, nozzles: updatedNozzles };
        void api.saveLocalPumpConfig({
          pumpId: updated.id,
          name: updated.name,
          nozzlesCount: updated.nozzles.length,
          nozzles: updated.nozzles.map((n, i) => ({
            nozzle: i + 1,
            fuelGradeId: ['Regular Unleaded', 'Premium Unleaded', 'Diesel', 'Kerosene', 'LPG'].indexOf(n.fuelType) + 1 || i + 1,
            fuelType: n.fuelType,
            name: n.fuelType,
          })),
        });
        return updated;
      });
      return next;
    });

    // Log update
    const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const alertNote: ShiftAlert = {
      id: `AL-HOS-${Math.random()}`,
      dateTime: `Hoy ${timeStr}`,
      pumpName: `Cara ${dispenserId}`,
      volume: '—',
      amount: '—',
      paymentType: 'System',
      message: `Configuración: Cara ${dispenserId} actualizada con ${updatedNozzles.length} producto(s): ${updatedNozzles.map(u => u.fuelType.split(' ')[0]).join(', ')}.`,
      isCustomNote: true
    };
    setAlerts(prev => [alertNote, ...prev]);
  };

  // Collect Postpaid Payment — también desde EndOfTransaction (Unpaid no se usa en path PTS)
  const handleCollectPayment = (
    dispenserId: number,
    fuelType: FuelType,
    paymentType: 'Credit Card' | 'Debit Card' | 'Cash' | 'Fleet Card'
  ) => {
    let collectedAmount = 0;
    let collectedVolume = 0;
    let capturedTrxId: string | undefined;

    setDispensers(prev => prev.map(d => {
      if (d.id === dispenserId) {
        return {
          ...d,
          nozzles: d.nozzles.map(n => {
            const collectable =
              n.fuelType === fuelType &&
              (n.status === 'Unpaid' || n.status === 'EndOfTransaction') &&
              hadRealDispense(n.currentVolume, n.currentAmount);
            if (collectable) {
              collectedAmount = n.currentAmount;
              collectedVolume = n.currentVolume;
              capturedTrxId = n.ptsTransactionId && !isCapturingPtsId(n.ptsTransactionId)
                ? n.ptsTransactionId : undefined;
              return {
                ...n,
                status: 'Idle',
                currentAmount: 0.0,
                currentVolume: 0.0,
                progressPercent: 0,
                isPostpaid: false,
                ptsTransactionId: undefined,
              };
            }
            return n;
          })
        };
      }
      return d;
    }));

    // Cobro vía cola de pendientes (BD); si hay totales en pantalla sin trx, no inventar
    if (collectedAmount > 0 || collectedVolume > 0) {
      if (capturedTrxId) {
        // La venta ya está (o debería estar) en pending_transactions del PTS
        refreshPendingFromDb();
      }
      if (!capturedTrxId) api.closeTransaction(dispenserId);
      armAuthCooldown(dispenserId);

      const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const methodLabels = {
        'Cash': 'Efectivo',
        'Credit Card': 'Tarjeta de Crédito',
        'Debit Card': 'Tarjeta de Débito',
        'Fleet Card': 'Vale Corporativo / Flotas'
      };

      const customAlert: ShiftAlert = {
        id: `AL-PAID-${Math.random()}`,
        dateTime: `Hoy ${timeStr}`,
        pumpName: `Cara ${dispenserId}`,
        volume: formatVolume(collectedVolume, unitMeasure),
        amount: `${currencySymbol}${collectedAmount.toFixed(2)}`,
        paymentType: paymentType,
        message: `✓ Pago Recibido: Cobro de ${currencySymbol}${collectedAmount.toFixed(2)} liquidado con ${methodLabels[paymentType]} para la Cara ${dispenserId} (${fuelType}).`,
        isCustomNote: true
      };
      setAlerts(prev => [customAlert, ...prev]);
    }
  };

  // Add Fuel Tank dynamically
  const handleAddTank = (name: string, fuelType: FuelType, maxCapacity: number) => {
    const nextId = `T-${String(tanks.length + 1).padStart(2, '0')}`;
    const newTank: TankState = {
      id: nextId,
      name: name,
      fuelType,
      currentLevel: Math.round(maxCapacity * 0.5), // Starts 50% filled for immediate fidelity
      maxCapacity,
      recentDelivery: 'N/A',
      estDaysRemaining: 5,
      status: 'OK'
    };
    setTanks(prev => [...prev, newTank]);

    // Note alert log
    const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const logItem: ShiftAlert = {
      id: `AL-ADD-TANK-${Math.random()}`,
      dateTime: `Hoy ${timeStr}`,
      pumpName: nextId,
      volume: '—',
      amount: '—',
      paymentType: 'System',
      message: `NUEVO TANQUE REGISTRADO: Se ha dado de alta el tanque ${nextId} (${name}) para guardar ${fuelType === 'Regular Unleaded' ? 'Regular' : fuelType === 'Premium Unleaded' ? 'Súper' : 'Diesel'} de hasta ${maxCapacity} Galones.`,
      isCustomNote: true
    };
    setAlerts(prev => [logItem, ...prev]);
  };

  const FUEL_GRADES: FuelType[] = ['Regular Unleaded', 'Premium Unleaded', 'Diesel', 'Kerosene', 'LPG'];
  const PRICE_SETTING_KEY: Record<FuelType, string> = {
    'Regular Unleaded': 'price_regular_unleaded',
    'Premium Unleaded': 'price_premium_unleaded',
    'Diesel': 'price_diesel',
    'Kerosene': 'price_kerosene',
    'LPG': 'price_lpg',
  };
  const NAME_SETTING_KEY: Record<FuelType, string> = {
    'Regular Unleaded': 'fuel_name_regular_unleaded',
    'Premium Unleaded': 'fuel_name_premium_unleaded',
    'Diesel': 'fuel_name_diesel',
    'Kerosene': 'fuel_name_kerosene',
    'LPG': 'fuel_name_lpg',
  };

  /** Mapea el Name/Id del PTS-2 (cmd #57 GetFuelGradesConfiguration) a FuelType interno. */
  const mapPtsFuelGradeToFuelType = (name: string, id: number): FuelType | null => {
    const lower = name.toLowerCase().trim();
    const known: [string, FuelType][] = [
      ['premium', 'Premium Unleaded'],
      ['super', 'Premium Unleaded'],
      ['regular', 'Regular Unleaded'],
      ['diesel', 'Diesel'],
      ['kerosene', 'Kerosene'],
      ['queroseno', 'Kerosene'],
      ['glp', 'LPG'],
      ['lpg', 'LPG'],
      ['gasolina', 'Regular Unleaded'],
    ];
    for (const [key, fuelType] of known) {
      if (lower.includes(key)) return fuelType;
    }
    return FUEL_GRADES[id - 1] ?? null;
  };

  // Price updates (Configurator Panel) — inmediato: BD + PTS-2 (SetFuelGradesPrices + PumpSetPrices)
  const resolvePtsFuelGradeId = async (fuelType: FuelType): Promise<number> => {
    const res = await api.getFuelGradesConfiguration();
    if (!res.ok || !res.data) {
      throw new Error(res.error || 'No se pudo leer FuelGrades del PTS-2.');
    }
    const grades: Array<Record<string, unknown>> =
      (res.data as { FuelGrades?: Array<Record<string, unknown>> }).FuelGrades
      ?? (res.data as { fuel_grades?: Array<Record<string, unknown>> }).fuel_grades
      ?? [];
    for (const g of grades) {
      const id = Number(g.Id ?? g.id ?? 0);
      const name = String(g.Name ?? g.name ?? '');
      if (id > 0 && mapPtsFuelGradeToFuelType(name, id) === fuelType) {
        return id;
      }
    }
    const fallback = FUEL_GRADES.indexOf(fuelType) + 1;
    if (fallback > 0) return fallback;
    throw new Error(`No hay FuelGradeId en el PTS-2 para ${fuelType}.`);
  };

  const pushPriceToPts2 = async (fuelType: FuelType, newPrice: number): Promise<void> => {
    const gradeId = await resolvePtsFuelGradeId(fuelType);
    const result = await api.setFuelGradesPrices([{ fuelGradeId: gradeId, price: newPrice / (unitMeasure === 'Galones' ? 3.785411784 : 1) }]);
    if (!result.ok) throw new Error(result.error || 'No se pudo verificar el precio');
    const grades = result.data as Record<string, Record<string, { status: string }>>;
    if (Object.values(grades || {}).some(pumps => Object.values(pumps).some(p => p.status !== 'Applied'))) {
      throw new Error('Precio parcialmente aplicado: revise las bombas desconectadas antes de continuar.');
    }
  };

  const handleUpdatePrice = async (fuelType: FuelType, newPrice: number) => {
    await pushPriceToPts2(fuelType, newPrice);
    const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    setPrices(prev => prev.map(p =>
      p.fuelType === fuelType ? { ...p, price: newPrice, lastUpdated: `Hoy ${timeStr}` } : p
    ));
    await saveSystemSetting(PRICE_SETTING_KEY[fuelType], String(newPrice));
  };

  // Importar precios + nombres desde PTS-2 vía GetFuelGradesConfiguration (jsonPTS cmd #57).
  // PumpGetPrices solo trae floats por boquilla; no incluye Name.
  const handleFetchPricesFromPts2 = async () => {
    const res = await api.getFuelGradesConfiguration();
    if (!res.ok || !res.data) {
      throw new Error(res.error || 'No se pudo leer GetFuelGradesConfiguration del PTS-2.');
    }
    const grades: Array<Record<string, unknown>> =
      (res.data as { FuelGrades?: Array<Record<string, unknown>>; fuel_grades?: Array<Record<string, unknown>> }).FuelGrades
      ?? (res.data as { fuel_grades?: Array<Record<string, unknown>> }).fuel_grades
      ?? [];
    const configured = grades.filter((g) => {
      const id = Number(g.Id ?? g.id ?? 0);
      const name = String(g.Name ?? g.name ?? '').trim();
      return id > 0 && name.length > 0;
    });
    if (configured.length === 0) {
      throw new Error('El PTS-2 no tiene grados de combustible configurados (FuelGrades vacío).');
    }

    const timeStr = `Hoy ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    const updates = new Map<FuelType, { price: number; name: string }>();
    for (const g of configured) {
      const id = Number(g.Id ?? g.id);
      const name = String(g.Name ?? g.name).trim();
      const price = Number(g.Price ?? g.price);
      if (!name || Number.isNaN(price) || price < 0) continue;
      const fuelType = mapPtsFuelGradeToFuelType(name, id);
      if (!fuelType) continue;
      updates.set(fuelType, { price, name });
    }
    if (updates.size === 0) {
      throw new Error('No se pudo mapear ningún grado FuelGrades del PTS-2 a combustibles conocidos.');
    }

    setPrices((prev) => {
      const byFuel = new Map(prev.map((p) => [p.fuelType, p]));
      for (const [fuelType, u] of updates) {
        byFuel.set(fuelType, {
          fuelType,
          price: u.price,
          name: u.name,
          lastUpdated: timeStr,
        });
      }
      return FUEL_GRADES.filter((ft) => byFuel.has(ft)).map((ft) => byFuel.get(ft)!);
    });

    for (const [fuelType, u] of updates) {
      await saveSystemSetting(PRICE_SETTING_KEY[fuelType], String(u.price));
      await saveSystemSetting(NAME_SETTING_KEY[fuelType], u.name);
    }
  };

  const handleSyncPricesToPts2 = async () => {
    for (const p of prices) {
      await saveSystemSetting(PRICE_SETTING_KEY[p.fuelType], String(p.price));
      await pushPriceToPts2(p.fuelType, p.price);
    }
  };

  // Programado: guarda en BD GasNova + agenda en el scheduler nativo del PTS-2 (cmd #61)
  const handleAddScheduledPrice = async (dateTime: string, fuelType: FuelType, newPrice: number) => {
    const randomId = `SP-${Math.floor(100 + Math.random() * 900)}`;
    setScheduledPrices(prev => [{ id: randomId, dateTime, fuelType, newPrice, status: 'Pending' }, ...prev]);
    const createRes = await api.createScheduledPrice({
      id: randomId,
      date_time: dateTime,
      fuel_type: fuelType,
      new_price: newPrice / (unitMeasure === "Galones" ? 3.785411784 : 1),
    });
    if (!createRes.ok) {
      throw new Error(createRes.error || 'No se pudo guardar el precio programado en BD.');
    }

    // Empujar también al scheduler del controlador PTS-2
    const gradeId = await resolvePtsFuelGradeId(fuelType);
    const existingRes = await api.getPricesSchedulerConfiguration();
    const raw = (existingRes.data as { PriceSchedules?: Array<Record<string, unknown>> })?.PriceSchedules ?? [];
    const existing = raw
      .filter((s) => Number(s.FuelGradeId ?? s.Id ?? 0) > 0 || s.Enabled === true)
      .map((s) => ({
        id: Number(s.Id),
        enabled: !!s.Enabled,
        fuelGradeId: Number(s.FuelGradeId ?? 0),
        price: Number(s.Price ?? 0),
        dateTime: String(s.DateTime ?? ''),
        everyMonday: !!s.EveryMonday,
        everyTuesday: !!s.EveryTuesday,
        everyWednesday: !!s.EveryWednesday,
        everyThursday: !!s.EveryThursday,
        everyFriday: !!s.EveryFriday,
        everySaturday: !!s.EverySaturday,
        everySunday: !!s.EverySunday,
      }))
      .filter((s) => s.id >= 1 && s.id <= 10 && s.enabled && s.fuelGradeId > 0);

    const usedIds = new Set(existing.map((s) => s.id));
    let nextId = 1;
    while (usedIds.has(nextId) && nextId <= 10) nextId++;
    if (nextId > 10) {
      throw new Error('El PTS-2 ya tiene 10 programas de precio (máximo). Cancele uno antes de agendar.');
    }

    // dateTime UI: "YYYY-MM-DD HH:MM" → PTS: "YYYY-MM-DDThh:mm:ss"
    const normalizedPtsDateTime = (() => {
      const m = dateTime.trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/);
      if (!m) throw new Error(`Fecha/hora inválida para el PTS-2: ${dateTime}`);
      return `${m[1]}T${m[2]}:${m[3] ?? '00'}`;
    })();

    const schedules = [
      ...existing,
      {
        id: nextId,
        enabled: true,
        fuelGradeId: gradeId,
        price: newPrice,
        dateTime: normalizedPtsDateTime,
        everyMonday: false,
        everyTuesday: false,
        everyWednesday: false,
        everyThursday: false,
        everyFriday: false,
        everySaturday: false,
        everySunday: false,
      },
    ];

    const ptsRes = await api.setPricesSchedulerConfiguration(schedules);
    if (!ptsRes.ok) {
      throw new Error(ptsRes.error || 'No se pudo programar el precio en el PTS-2.');
    }
  };

  const handleCancelScheduledPrice = (id: string) => {
    setScheduledPrices(prev => prev.map(sp => sp.id === id ? { ...sp, status: 'Cancelled' } : sp));

    api.cancelScheduledPrice(id).then(res => {
      if (!res.ok) {
        console.error("Error al cancelar precio programado en backend:", res.error);
      }
    });
  };

  // Inventory Replenish delivery function
  const handleRefillTank = (tankId: string, amount: number) => {
    const label = unitLabel(unitMeasure);
    setTanks(prev => prev.map(t => {
      if (t.id === tankId) {
        const newLvl = Math.min(t.maxCapacity, t.currentLevel + amount);
        const dayRemaining = newLvl >= 5000 ? 5 : newLvl >= 3000 ? 3 : 1;
        return {
          ...t,
          currentLevel: newLvl,
          recentDelivery: `Hoy ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} (${amount} ${label})`,
          status: newLvl < 3500 ? 'Low Level Alert' : 'OK',
          estDaysRemaining: dayRemaining,
        };
      }
      return t;
    }));

    // DB always stores liters
    const liters = displayToLiters(amount, unitMeasure);
    const tankNum = parseInt(tankId.replace('T-', '')) || 1;
    api.saveTankDelivery(tankNum, liters, undefined, 'Chofer Cisterna', 'TRUCK-109', `Recarga de ${amount} ${label}`);
  };

  // Notes left during active shift
  const handleAddShiftNote = (text: string) => {
    const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const note: ShiftAlert = {
      id: `AL-CUSTOM-${Math.random()}`,
      dateTime: `Hoy ${timeStr}`,
      pumpName: 'AUDIT',
      volume: '—',
      amount: '—',
      paymentType: 'Note',
      message: text,
      isCustomNote: true
    };
    setAlerts(prev => [note, ...prev]);
  };

  // Consolidate all pending nozzle transactions into the main transactions history
  const handleConsolidateAllPending = () => {
    const allNewTransactions: Transaction[] = [];
    for (const d of dispensersRef.current) {
      for (const n of d.nozzles) {
        if (n.pendingTransactions && n.pendingTransactions.length > 0) {
          const formatted = n.pendingTransactions.map(pt => ({
            id: pt.id,
            dateTime: pt.dateTime,
            pumpId: d.id,
            pumpName: `Cara ${d.id} (${n.fuelType === 'Regular Unleaded' ? 'Regular' : n.fuelType === 'Premium Unleaded' ? 'Super' : 'Diesel'})`,
            volume: pt.volume,
            amount: pt.amount,
            fuelType: pt.fuelType,
            paymentType: pt.billingType || 'Auto-Lote',
            shiftId: shiftDetails.shiftId,
          }));
          allNewTransactions.push(...formatted);
        }
      }
    }

    if (allNewTransactions.length > 0) {
      setDispensers(prevDispensers =>
        prevDispensers.map(d => ({
          ...d,
          nozzles: d.nozzles.map(n =>
            n.pendingTransactions && n.pendingTransactions.length > 0
              ? { ...n, pendingTransactions: [] }
              : n
          ),
        }))
      );

      setTransactions(prev => {
        const seen = new Set(prev.map(t => t.id));
        const fresh = allNewTransactions.filter(t => !seen.has(t.id));
        return [...fresh, ...prev];
      });

      // Move pending rows into the final backend ledger
      void Promise.all(
        allNewTransactions.map(tx =>
          processPendingTransactionInBackend(tx.pumpId, tx.id, tx.fuelType, tx.volume, tx.amount, tx.paymentType, 'Bajada')
        )
      ).finally(() => {
        refreshPendingFromDb();
        if (shiftDetails.shiftId) reloadShiftTransactions(shiftDetails.shiftId);
      });

      // Update alerts with batch consolidated notification
      const now = new Date();
      const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const summaryAlert: ShiftAlert = {
        id: `SYS-AL-${Math.random()}`,
        dateTime: `Hoy ${timeStr}`,
        pumpName: 'SISTEMA',
        volume: `${allNewTransactions.reduce((acc, t) => acc + t.volume, 0).toFixed(3)} G`,
        amount: `${currencySymbol}${allNewTransactions.reduce((acc, t) => acc + t.amount, 0).toFixed(2)}`,
        paymentType: 'Auto-Batch',
        message: `Consolidación de ${allNewTransactions.length} despachos acumulados finalizada correctamente (Ciclo 5 min).`,
        isCustomNote: true
      };
      setAlerts(prev => [summaryAlert, ...prev]);
    }

    setConsolidationSeconds(300); // Reset timer
  };

  // 5 Minutos background auto consolidator clock effect
  useEffect(() => {
    let timerId: NodeJS.Timeout;
    if (isSimulating) {
      timerId = setInterval(() => {
        setConsolidationSeconds(prev => {
          if (prev <= 1) {
            // Execute consolidation asynchronously outside state transition to prevent nested updates
            setTimeout(() => {
              handleConsolidateAllPending();
            }, 10);
            return 300;
          }
          return prev - 1;
        });
      }, 1000);
    }
    return () => {
      if (timerId) clearInterval(timerId);
    };
  }, [isSimulating]);

  // Generate quick mock dispatch on dispenser nozzle for testing convenience
  const handleGenerateMockDispatch = (dispenserId: number, fuelType: FuelType) => {
    const randomTrxId = `TRX-${Math.floor(200 + Math.random() * 800)}`;
    const now = new Date();
    const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    // Calculate volume based on price
    const unitPrice = prices.find(p => p.fuelType === fuelType)?.price || 4.19;
    const amount = parseFloat((30 + Math.random() * 40).toFixed(2));
    const volume = parseFloat((amount / unitPrice).toFixed(3));

    const mockTrx: NozzleTransaction = {
      id: randomTrxId,
      dateTime: `Simulado ${timeStr}`,
      dispenserId,
      volume,
      amount,
      fuelType,
      status: 'Pending',
      billingType: 'Ticket',
      createdAt: Date.now()
    };

    setDispensers(prev => prev.map(d => {
      if (d.id === dispenserId) {
        return {
          ...d,
          nozzles: d.nozzles.map(n => {
            if (n.fuelType === fuelType) {
              return {
                ...n,
                pendingTransactions: [...(n.pendingTransactions || []), mockTrx]
              };
            }
            return n;
          })
        };
      }
      return d;
    }));

    // Save to transient pending transactions database (DB always stores liters)
    const nozzleNumber = resolveNozzleForPump(dispenserId, fuelType);
    api.savePendingTransaction(dispenserId, randomTrxId, nozzleNumber, displayToLiters(volume, unitMeasure), amount, fuelType);

    // Trigger alert
    const newAlertItem: ShiftAlert = {
      id: `AL-MOCK-${Math.random()}`,
      dateTime: `Simulado ${timeStr}`,
      pumpName: `Cara ${dispenserId}`,
      volume: `${volume.toFixed(3)} Gal`,
      amount: `${currencySymbol}${amount.toFixed(2)}`,
      paymentType: 'Auto-Sim.',
      message: `Despacho de prueba generado en manguera ${fuelType === 'Regular Unleaded' ? 'Regular' : fuelType === 'Premium Unleaded' ? 'Super' : 'Diesel'}.`,
    };
    setAlerts(prev => [newAlertItem, ...prev]);
  };

  const buildCombinedNozzleTransaction = (
    transactionsToCombine: NozzleTransaction[],
    dispenserId: number,
    fuelType: FuelType,
    documentNumber?: string
  ): NozzleTransaction => ({
    id: transactionsToCombine.length === 1 ? transactionsToCombine[0].id : documentNumber || `LOTE-${Date.now()}`,
    dateTime: transactionsToCombine.length === 1 ? transactionsToCombine[0].dateTime : `Lote ${transactionsToCombine.length} despachos`,
    dispenserId,
    volume: transactionsToCombine.reduce((sum, tx) => sum + tx.volume, 0),
    amount: transactionsToCombine.reduce((sum, tx) => sum + tx.amount, 0),
    fuelType,
    status: 'Processed',
    createdAt: Date.now(),
  });

  const processSelectedNozzleTrxsCore = (
    dispenserId: number,
    fuelType: FuelType,
    trxIds: string[],
    billingType: 'Bajada' | 'Ticket' | 'Factura' = 'Bajada',
    clientName?: string,
    clientRuc?: string,
    documentNumber?: string,
    paymentMethodLabel?: string,
    fallbackLines?: Array<{ id: string; volume: number; amount: number; dateTime?: string }>
  ): { combined: NozzleTransaction | null; done: Promise<void> } => {
    const trxIdSet = new Set(trxIds);
    const dispenser = dispensersRef.current.find(d => d.id === dispenserId);
    const extractedById = new Map<string, NozzleTransaction>();

    if (dispenser) {
      for (const n of dispenser.nozzles) {
        for (const t of n.pendingTransactions || []) {
          if (trxIdSet.has(t.id) && !extractedById.has(t.id)) {
            extractedById.set(t.id, { ...t, status: 'Processed', billingType });
          }
        }
      }
    }

    if (fallbackLines && fallbackLines.length > 0) {
      const nowLabel = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      for (const fl of fallbackLines) {
        if (trxIdSet.has(fl.id) && !extractedById.has(fl.id)) {
          extractedById.set(fl.id, {
            id: fl.id,
            dateTime: fl.dateTime || nowLabel,
            dispenserId,
            volume: fl.volume,
            amount: fl.amount,
            fuelType,
            status: 'Processed',
            billingType,
            createdAt: Date.now(),
          });
        }
      }
    }

    const processedTrxs = Array.from(extractedById.values());

    setDispensers(prev => prev.map(d => {
      if (d.id !== dispenserId) return d;
      return {
        ...d,
        nozzles: d.nozzles.map(n => {
          const trxs = n.pendingTransactions || [];
          if (trxs.length === 0) return n;
          const remaining = trxs.filter(t => !trxIdSet.has(t.id));
          return remaining.length === trxs.length ? n : { ...n, pendingTransactions: remaining };
        }),
      };
    }));

    if (processedTrxs.length === 0) {
      return { combined: null, done: Promise.resolve() };
    }

    const effectivePaymentType = paymentMethodLabel || (billingType === 'Factura' ? 'Tarjeta' : 'Efectivo');
    const fuelShort =
      fuelType === 'Regular Unleaded'
        ? 'Regular'
        : fuelType === 'Premium Unleaded'
          ? 'Super'
          : fuelType === 'Diesel'
            ? 'Diesel'
            : fuelType;

    const formattedTransactions: Transaction[] = processedTrxs.map(pTx => ({
      id: pTx.id,
      dateTime: pTx.dateTime,
      pumpId: dispenserId,
      pumpName: `Cara ${dispenserId} (${fuelShort})`,
      volume: pTx.volume,
      amount: pTx.amount,
      fuelType: pTx.fuelType || fuelType,
      paymentType: effectivePaymentType,
      shiftId: shiftDetails.shiftId,
    }));

    setTransactions(prev => {
      const seen = new Set(prev.map(t => t.id));
      const fresh = formattedTransactions.filter(t => !seen.has(t.id));
      return [...fresh, ...prev];
    });

    // Move from pending_transactions into pump_transactions in the backend ledger
    const activeShiftId = shiftDetails.shiftId;
    const done = Promise.all(
      processedTrxs.map(pTx =>
        processPendingTransactionInBackend(
          dispenserId,
          pTx.id,
          pTx.fuelType || fuelType,
          pTx.volume,
          pTx.amount,
          effectivePaymentType,
          billingType,
          documentNumber,
          activeShiftId
        )
      )
    ).then(() => {
      refreshPendingFromDb();
      if (activeShiftId) reloadShiftTransactions(activeShiftId);
    });

    // Trigger safety log note
    const now = new Date();
    const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const combinedTx = buildCombinedNozzleTransaction(processedTrxs, dispenserId, fuelType, documentNumber);
    const verifyNote: ShiftAlert = {
      id: `SYS-${Math.random()}`,
      dateTime: `Hoy ${timeStr}`,
      pumpName: `Cara ${dispenserId}`,
      volume: `${combinedTx.volume.toFixed(3)} ${unitMeasure === 'Galones' ? 'Gal' : 'L'}`,
      amount: `${currencySymbol}${combinedTx.amount.toFixed(2)}`,
      paymentType: billingType,
      message: `${processedTrxs.length === 1 ? `Despacho ${processedTrxs[0].id}` : `Lote de ${processedTrxs.length} despachos`} procesado como ${billingType === 'Factura' ? `Factura (RUC: ${clientRuc || '—'})` : billingType === 'Ticket' ? 'Ticket de Venta' : 'Bajada directa'}${clientName ? ` — ${clientName}` : ''}.`,
      isCustomNote: true
    };
    setAlerts(prev => [verifyNote, ...prev]);
    return { combined: combinedTx, done };
  };

  const handleProcessSelectedNozzleTrxs = (
    dispenserId: number,
    fuelType: FuelType,
    trxIds: string[],
    billingType: 'Bajada' | 'Ticket' | 'Factura' = 'Bajada',
    clientName?: string,
    clientRuc?: string,
    documentNumber?: string,
    paymentMethodLabel?: string,
    fallbackLines?: Array<{ id: string; volume: number; amount: number; dateTime?: string }>
  ): NozzleTransaction | null => {
    return processSelectedNozzleTrxsCore(
      dispenserId,
      fuelType,
      trxIds,
      billingType,
      clientName,
      clientRuc,
      documentNumber,
      paymentMethodLabel,
      fallbackLines
    ).combined;
  };

  // Process single pending nozzle transaction manually
  const handleProcessSingleNozzleTrx = (
    dispenserId: number,
    fuelType: FuelType,
    trxId: string,
    billingType: 'Bajada' | 'Ticket' | 'Factura' = 'Bajada',
    clientName?: string,
    clientRuc?: string,
    documentNumber?: string
  ) => {
    return handleProcessSelectedNozzleTrxs(dispenserId, fuelType, [trxId], billingType, clientName, clientRuc, documentNumber);
  };

  // Process all pending transactions of a specific nozzle
  const handleProcessAllNozzleTrxs = (dispenserId: number, fuelType: FuelType) => {
    const dispenser = dispensersRef.current.find(d => d.id === dispenserId);
    const nozzle = dispenser?.nozzles.find(n => n.fuelType === fuelType);
    const trxs = nozzle?.pendingTransactions || [];
    if (trxs.length === 0) return;

    const newTransactions: Transaction[] = trxs.map(pt => ({
      id: pt.id,
      dateTime: pt.dateTime,
      pumpId: dispenserId,
      pumpName: `Cara ${dispenserId} (${fuelType === 'Regular Unleaded' ? 'Regular' : fuelType === 'Premium Unleaded' ? 'Super' : 'Diesel'})`,
      volume: pt.volume,
      amount: pt.amount,
      fuelType: pt.fuelType,
      paymentType: 'Cash' as const,
      shiftId: shiftDetails.shiftId,
    }));

    setDispensers(prev => prev.map(d => {
      if (d.id !== dispenserId) return d;
      return {
        ...d,
        nozzles: d.nozzles.map(n =>
          n.fuelType === fuelType ? { ...n, pendingTransactions: [] } : n
        ),
      };
    }));

    setTransactions(prev => {
      const seen = new Set(prev.map(t => t.id));
      const fresh = newTransactions.filter(t => !seen.has(t.id));
      return [...fresh, ...prev];
    });

    // Move pending rows into the final backend ledger
    void Promise.all(
      newTransactions.map(tx =>
        processPendingTransactionInBackend(tx.pumpId, tx.id, tx.fuelType, tx.volume, tx.amount, tx.paymentType, 'Bajada')
      )
    ).finally(() => {
      refreshPendingFromDb();
      if (shiftDetails.shiftId) reloadShiftTransactions(shiftDetails.shiftId);
    });

    const now = new Date();
    const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const summaryAlert: ShiftAlert = {
      id: `SYS-AL-${Math.random()}`,
      dateTime: `Hoy ${timeStr}`,
      pumpName: `Cara ${dispenserId}`,
      volume: `${newTransactions.reduce((acc, t) => acc + t.volume, 0).toFixed(3)} ${unitMeasure === 'Galones' ? 'Gal' : 'L'}`,
      amount: `${currencySymbol}${newTransactions.reduce((acc, t) => acc + t.amount, 0).toFixed(2)}`,
      paymentType: 'Manguera-Batch',
      message: `Vaciado y procesamiento de lote completo (${newTransactions.length} despachos) de la manguera finalizado correctamente por el operador.`,
      isCustomNote: true
    };
    setAlerts(prev => [summaryAlert, ...prev]);
  };

  useEffect(() => {
    const onBillingUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<BillingConfig>).detail;
      if (detail) setBillingConfig(detail);
      fetchSystemSettings();
    };
    const onReconciliationUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<{ mode?: string }>).detail;
      if (detail?.mode === 'manual') {
        setReconciliationRequired(true);
      } else if (detail?.mode === 'automatic') {
        setReconciliationRequired(false);
      }
    };
    window.addEventListener(BILLING_CONFIG_UPDATED_EVENT, onBillingUpdated);
    window.addEventListener(RECONCILIATION_CONFIG_UPDATED_EVENT, onReconciliationUpdated);
    return () => {
      window.removeEventListener(BILLING_CONFIG_UPDATED_EVENT, onBillingUpdated);
      window.removeEventListener(RECONCILIATION_CONFIG_UPDATED_EVENT, onReconciliationUpdated);
    };
  }, []);

  // Keep active shift operator synchronized with logged-in user
  useEffect(() => {
    if (currentUser) {
      setShiftDetails(prev => ({
        ...prev,
        operatorName: currentUser.name
      }));
      void api.getBillingConfig().then((res) => {
        if (res.ok && res.data) setBillingConfig(res.data);
      });
      void api.listFiscalDocuments({ limit: 1 }).then((res) => {
        if (res.ok && res.data && res.data.length > 0) setLastFiscalDoc(res.data[0]);
      });
    }
  }, [currentUser]);

  // Nota: la actualización de dispensadores en tiempo real (antes un WebSocket
  // por bomba contra /ws/pumps) ahora vive en useLiveState + el efecto de
  // arriba — un solo pipeline con push por /ws/live-state y fallback a
  // polling, en vez de dos pipelines paralelos con vocabularios de estado
  // distintos escribiendo al mismo `dispensers`.

  // Polling effect to sync scheduled prices with the backend when online (isSimulating = false)
  // Tanks y precios en vivo se sincronizan desde el polling de bombas (/live/state, cada 2s).
  useEffect(() => {
    if (isSimulating) return;

    let active = true;
    const interval = setInterval(async () => {
      // Fetch scheduled prices to check if any transitioned from Pending to Applied
      const schedRes = await api.getScheduledPrices();
      if (!active) return;
      if (schedRes.ok && schedRes.data) {
        const mapped = schedRes.data.map((item: any) => ({
          id: item.id,
          dateTime: item.date_time,
          fuelType: item.fuel_type as FuelType,
          newPrice: item.new_price * (unitMeasure === "Galones" ? 3.785411784 : 1),
          status: item.status as any
        }));

        // Diff puro contra el último snapshot conocido (ref, no el `prev` del
        // updater de setState): con StrictMode, React invoca la función
        // pasada a setState dos veces a propósito para detectar efectos
        // secundarios impuros dentro de ella — si setPrices/setAlerts/Swal
        // se disparan ahí adentro, se disparan doble. Se calcula el diff
        // aparte y se aplican los efectos una sola vez, luego se actualiza
        // el estado con un valor plano (sin función).
        const previous = scheduledPricesRef.current;
        const newlyApplied = mapped.filter((newSp: any) => {
          const oldSp = previous.find(p => p.id === newSp.id);
          return oldSp && oldSp.status === 'Pending' && newSp.status === 'Applied';
        });

        setScheduledPrices(mapped);

        newlyApplied.forEach((newSp: any) => {
          // Update fuel price locally
          setPrices(currentPrices => currentPrices.map(p =>
            p.fuelType === newSp.fuelType
              ? { ...p, price: newSp.newPrice, lastUpdated: `Hoy ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` }
              : p
          ));

          // Add a shift alert
          const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          const newAlert: ShiftAlert = {
            id: `AL-SCHED-APP-${Math.random()}`,
            dateTime: `Hoy ${timeStr}`,
            pumpName: 'SISTEMA',
            volume: '0.00 Gal',
            amount: `${currencySymbol}0.00`,
            paymentType: 'Auto',
            message: `Precio programado aplicado para ${newSp.fuelType}: ${currencySymbol}${newSp.newPrice.toFixed(2)}/Gal`,
            isCustomNote: true
          };
          setAlerts(currentAlerts => [newAlert, ...currentAlerts]);

          Swal.fire({
            toast: true,
            position: 'top-end',
            icon: 'success',
            title: 'Precio programado aplicado',
            text: `${newSp.fuelType}: ${currencySymbol}${newSp.newPrice.toFixed(2)}/Gal`,
            showConfirmButton: false,
            timer: 5000,
            timerProgressBar: true,
            background: '#0b284e',
            color: '#ffffff',
          });
        });
      }
    }, 3000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [isSimulating]);

  // Auto-consolidation logic per individual transaction — el umbral y si
  // está activo se leen de los refs para no reiniciar el intervalo cada
  // vez que el operador cambia el ajuste en Configuración.
  useEffect(() => {
    const checkInterval = setInterval(() => {
      if (!autoConsolidateEnabledRef.current) return;
      const now = Date.now();
      const thresholdMs = autoConsolidateMinutesRef.current * 60000;
      const expiredTransactions: NozzleTransaction[] = [];

      setDispensers(prev => {
        let changed = false;
        const next = prev.map(d => {
          let dispenserChanged = false;
          const nextNozzles = d.nozzles.map((n): NozzleState => {
            const trxs = n.pendingTransactions || [];
            if (trxs.length === 0) return n;

            // Filter out transactions that have been pending past the configured threshold
            const expiredInNozzle = trxs.filter(t => {
              const created = t.createdAt || now;
              return now - created >= thresholdMs;
            });

            if (expiredInNozzle.length > 0) {
              expiredTransactions.push(...expiredInNozzle);
              dispenserChanged = true;
              changed = true;
              return {
                ...n,
                pendingTransactions: trxs.filter(t => !expiredInNozzle.some(exp => exp.id === t.id))
              };
            }
            return n;
          });

          if (dispenserChanged) {
            return { ...d, nozzles: nextNozzles };
          }
          return d;
        });

        return changed ? next : prev;
      });

      if (expiredTransactions.length > 0) {
        // Add all expired ones to the active shift history transactions
        const nowObj = new Date();
        const timeStr = nowObj.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

        const formattedTrxs: Transaction[] = expiredTransactions.map(pTx => {
          return {
            id: pTx.id,
            dateTime: `Autoconsol. ${timeStr}`,
            pumpId: pTx.dispenserId,
            pumpName: `Cara ${pTx.dispenserId} (${pTx.fuelType === 'Regular Unleaded' ? 'Regular' : pTx.fuelType === 'Premium Unleaded' ? 'Super' : 'Diesel'})`,
            volume: pTx.volume,
            amount: pTx.amount,
            fuelType: pTx.fuelType,
            paymentType: 'Cash' // Default auto-consolidation payment method
          };
        });

        setTransactions(prev => [...formattedTrxs, ...prev]);

        // Persist all auto-consolidated transactions to backend
        formattedTrxs.forEach(tx => {
          processPendingTransactionInBackend(tx.pumpId, tx.id, tx.fuelType, tx.volume, tx.amount, tx.paymentType, 'Bajada');
        });

        // Trigger safety alert log for each auto-consolidation
        expiredTransactions.forEach(pTx => {
          const autoAlert: ShiftAlert = {
            id: `AL-AUTO-${Math.random()}`,
            dateTime: `Hoy ${timeStr}`,
            pumpName: `Cara ${pTx.dispenserId}`,
            volume: `${pTx.volume.toFixed(3)} G`,
            amount: `${currencySymbol}${pTx.amount.toFixed(2)}`,
            paymentType: 'Auto-Cons.',
            message: `Despacho ${pTx.id} consolidado automáticamente (tiempo límite de ${autoConsolidateMinutesRef.current} min por despacho superado).`,
            isCustomNote: true
          };
          setAlerts(prev => [autoAlert, ...prev]);
        });
      }
    }, 1000); // Check every second

    return () => clearInterval(checkInterval);
  }, []);

  // Load users, active shift, and scheduled prices from backend on mount
  useEffect(() => {
    let cancelled = false;

    // Fetch pumps configuration (mapeo persistido en BD), luego pendientes
    // en un solo setState para no perder la cola al reemplazar caras.
    //
    // Con reintentos: si esta llamada golpea un 401 transitorio (carrera
    // entre este efecto de montaje y el login terminando de guardar el
    // token), `pumpConfigLoaded` se quedaba en `false` para el resto de la
    // sesión — sin reintento nunca vuelve a intentarse, y sendPtsAuthorize
    // bloquea en silencio TODA autorización futura (nada llega al PTS-2, la
    // venta nunca se guarda en pendientes, sin ningún aviso al operador).
    const loadPumpsConfig = async (attempt = 0): Promise<void> => {
      const res = await api.getPumpsConfiguration();
      if (cancelled) return;
      if (res.ok && Array.isArray(res.data) && res.data.length > 0) {
        const nextDispensers = (res.data as any[]).map(mapPumpConfigToDispenser);
        setPumpConfigLoaded(true);
        const pRes = await api.getPendingTransactions();
        if (cancelled) return;
        const pending = (pRes.ok && Array.isArray(pRes.data)) ? (pRes.data as any[]) : [];
        setDispensers(mergePendingIntoDispensers(nextDispensers, pending));
        return;
      }
      if (attempt < 5) {
        setTimeout(() => { if (!cancelled) loadPumpsConfig(attempt + 1); }, 2000 * (attempt + 1));
        return;
      }
      console.error(`[mount] No se pudo cargar la configuración de caras tras ${attempt + 1} intentos (${res.error || 'sin datos'}).`);
      const pRes = await api.getPendingTransactions();
      if (!cancelled && pRes.ok && Array.isArray(pRes.data) && pRes.data.length > 0) {
        applyPendingFromDb(pRes.data as any[]);
      }
    };
    loadPumpsConfig().catch(() => {
      if (!cancelled) reloadPendingAfterConfig();
    });

    // Fetch tanks configuration
    api.getTanksConfiguration().then(res => {
      if (res.ok && res.data) {
        const mappedTanks = res.data.map((item: any) => ({
          id: item.id,
          name: item.name,
          fuelType: item.fuelType as FuelType,
          currentLevel: item.fuelType === 'Regular Unleaded' ? 6525.0 : item.fuelType === 'Diesel' ? 6736.4 : 412.1,
          maxCapacity: item.maxCapacity || 26417.0,
          recentDelivery: item.fuelType === 'Regular Unleaded' ? '2024-05-25 (2000 Gal)' : item.fuelType === 'Diesel' ? '2024-05-20 (1500 Gal)' : '2024-05-26 (3000 Gal)',
          estDaysRemaining: item.fuelType === 'Regular Unleaded' ? 5 : item.fuelType === 'Diesel' ? 8 : 2,
          status: item.fuelType === 'LPG' ? 'Low Level Alert' as const : 'OK' as const
        }));
        setTanks(mappedTanks);
      }
    });

    api.getUsers().then(res => {
      if (res.ok && res.data) {
        const list = res.data;
        setUsers(list);
        setCurrentUser(prev => {
          if (!prev) return prev;
          const match = list.find(u => u.id === prev.id || u.username === prev.username);
          if (!match) return prev;
          return {
            ...prev,
            must_change_pin: Boolean(match.must_change_pin),
          };
        });
      }
    });

    api.getShifts().then(res => {
      if (res.ok && res.data) {
        const active = res.data.find((s: any) => s.status === 'Active');
        if (active) {
          const opening = Array.isArray(active.opening_counters)
            ? active.opening_counters.map((row: any) => ({
              pump_id: Number(row.pump_id),
              pump_name: row.pump_name,
              volume: Number(row.volume || 0),
              amount: Number(row.amount || 0),
            }))
            : undefined;
          setShiftDetails({
            shiftId: active.shift_id,
            operatorName: active.operator_name,
            startTime: active.start_time || 'N/A',
            endTime: '',
            status: 'Active',
            openingCounters: opening,
          });

          if (!opening || opening.length === 0) {
            api.captureShiftOpeningCounters(active.shift_id).then(cap => {
              if (cap.ok && cap.data?.opening_counters) {
                setShiftDetails(prev => ({
                  ...prev,
                  openingCounters: (cap.data!.opening_counters as any[]).map((row: any) => ({
                    pump_id: Number(row.pump_id),
                    pump_name: row.pump_name,
                    volume: Number(row.volume || 0),
                    amount: Number(row.amount || 0),
                  })),
                }));
              }
            });
          }

          // Cargar las transacciones del turno activo desde la base de datos
          reloadShiftTransactions(active.shift_id);
        }
      }
    });

    api.getScheduledPrices().then(res => {
      if (res.ok && res.data) {
        const mapped = res.data.map((item: any) => ({
          id: item.id,
          dateTime: item.date_time,
          fuelType: item.fuel_type as FuelType,
          newPrice: item.new_price * (unitMeasure === "Galones" ? 3.785411784 : 1),
          status: item.status as any
        }));
        setScheduledPrices(mapped);
      }
    });

    return () => { cancelled = true; };
  }, []);

  // User Management callbacks
  const handleAddUser = (newUser: Omit<UserProfile, 'id'>) => {
    api.createUser({
      username: newUser.username,
      name: newUser.name,
      role: newUser.role,
      avatar: newUser.avatar,
      pin: newUser.pin,
      status: newUser.status,
      must_change_pin: Boolean(newUser.must_change_pin),
    }).then(res => {
      if (res.ok && res.data) {
        const createdUser: UserProfile = {
          id: res.data.id,
          name: res.data.name,
          username: res.data.username,
          role: res.data.role as any,
          avatar: res.data.avatar || '👤',
          pin: '', // backend stores hashed PIN only
          status: res.data.status as any,
          must_change_pin: Boolean(res.data.must_change_pin),
        };
        setUsers(prev => [...prev, createdUser]);
      } else {
        // Fallback local check
        const nextId = `U-${String(users.length + 1).padStart(2, '0')}`;
        const user: UserProfile = {
          id: nextId,
          ...newUser,
          must_change_pin: Boolean(newUser.must_change_pin),
        };
        setUsers(prev => [...prev, user]);
      }
    });
  };

  const handleUpdateUser = async (updatedUser: UserProfile, newPin?: string): Promise<{ ok: boolean; error?: string }> => {
    const res = await api.updateUser(updatedUser.id, {
      name: updatedUser.name,
      role: updatedUser.role,
      avatar: updatedUser.avatar,
      status: updatedUser.status,
      must_change_pin: Boolean(updatedUser.must_change_pin),
      ...(newPin ? { pin: newPin } : {}),
    });
    if (!res.ok || !res.data) {
      return { ok: false, error: res.error || 'Error al actualizar el usuario.' };
    }
    const saved: UserProfile = {
      ...updatedUser,
      name: res.data.name,
      username: res.data.username,
      role: res.data.role as UserProfile['role'],
      avatar: res.data.avatar || updatedUser.avatar,
      status: res.data.status as UserProfile['status'],
      must_change_pin: Boolean(res.data.must_change_pin),
      pin: '',
    };
    setUsers(prev => prev.map(u => u.id === saved.id ? saved : u));
    if (currentUser && currentUser.id === saved.id) {
      // No bloquear la sesión activa del administrador al actualizar su perfil;
      // el cambio de PIN obligatorio aplicará en el próximo ingreso.
      const nextCurrent: UserProfile = {
        ...saved,
        must_change_pin: currentUser.must_change_pin,
      };
      setCurrentUser(nextCurrent);
      const token = getAuthToken();
      if (token) {
        setAuthSession(token, {
          id: nextCurrent.id,
          name: nextCurrent.name,
          username: nextCurrent.username,
          role: nextCurrent.role,
          avatar: nextCurrent.avatar,
          must_change_pin: nextCurrent.must_change_pin,
        });
      }
    }
    return { ok: true };
  };

  const handleChangeUserPin = async (
    userId: string,
    newPin: string,
    mustChangePin: boolean,
  ): Promise<{ ok: boolean; error?: string }> => {
    const res = await api.adminChangeUserPin(userId, newPin, mustChangePin);
    if (!res.ok || !res.data) {
      return { ok: false, error: res.error || 'Error al cambiar el PIN.' };
    }
    const saved = res.data;
    setUsers(prev => prev.map(u => u.id === userId ? {
      ...u,
      must_change_pin: Boolean(saved.must_change_pin),
      pin: '',
    } : u));
    return { ok: true };
  };

  const handleToggleMustChangePin = async (
    userId: string,
    mustChangePin: boolean,
  ): Promise<{ ok: boolean; error?: string }> => {
    const res = await api.updateUser(userId, { must_change_pin: mustChangePin });
    if (!res.ok || !res.data) {
      return { ok: false, error: res.error || 'Error al actualizar la opción de cambio de PIN.' };
    }
    const saved = res.data;
    // Solo actualizar la lista (no bloquear la sesión actual; aplicará en el próximo ingreso)
    setUsers(prev => prev.map(u => u.id === userId ? {
      ...u,
      must_change_pin: Boolean(saved.must_change_pin),
    } : u));
    return { ok: true };
  };

  const handleDeleteUser = (userId: string) => {
    api.deleteUser(userId).then(res => {
      if (res.ok) {
        setUsers(prev => prev.filter(u => u.id !== userId));
      } else {
        // Fallback local check
        setUsers(prev => prev.filter(u => u.id !== userId));
      }
    });
  };

  const handleLogout = () => {
    clearAuthSession();
    setCurrentUser(null);
    setPendingSwitchUser(null);
    setQuickSwitchPin('');
    setQuickSwitchError('');
  };

  const handleQuickSwitchInitiate = (user: UserProfile) => {
    setPendingSwitchUser(user);
    setQuickSwitchPin('');
    setQuickSwitchError('');
  };

  const handleQuickSwitchPinSubmit = () => {
    if (!pendingSwitchUser) return;

    api.verifyUserPin(pendingSwitchUser.username, quickSwitchPin).then(res => {
      if (res.ok && res.data) {
        // Rotar la sesión de la API al operador entrante
        const data = res.data as { token?: string };
        if (data.token) {
          setAuthSession(data.token, {
            id: pendingSwitchUser.id,
            name: pendingSwitchUser.name,
            username: pendingSwitchUser.username,
            role: pendingSwitchUser.role,
            avatar: pendingSwitchUser.avatar,
          });
        }
        setCurrentUser(pendingSwitchUser);
        setPendingSwitchUser(null);
        setQuickSwitchPin('');
        setQuickSwitchError('');
      } else {
        // Fallback local check if connection failed (network error)
        if (!res.ok && (!res.error || !res.error.startsWith('API error'))) {
          if (pendingSwitchUser.pin === quickSwitchPin) {
            setCurrentUser(pendingSwitchUser);
            setPendingSwitchUser(null);
            setQuickSwitchPin('');
            setQuickSwitchError('');
          } else {
            setQuickSwitchError('Código PIN inválido. Intente de nuevo.');
            setQuickSwitchPin('');
          }
        } else {
          // Reached API but PIN was incorrect
          setQuickSwitchError('Código PIN inválido. Intente de nuevo.');
          setQuickSwitchPin('');
        }
      }
    });
  };

  // Submit automatically when input gets to 4 digits inside the quick switcher modal
  useEffect(() => {
    if (pendingSwitchUser && quickSwitchPin.length === 4) {
      const t = setTimeout(() => {
        handleQuickSwitchPinSubmit();
      }, 150);
      return () => clearTimeout(t);
    }
  }, [quickSwitchPin, pendingSwitchUser]);

  // Extrae un mensaje legible del error crudo de apiFetch, que para /shifts/close
  // trae el detail de FastAPI como texto JSON (ej. el 409 de despachos pendientes).
  const parseCloseShiftError = (rawError?: string): string => {
    if (!rawError) return 'Error desconocido al comunicarse con el servidor.';
    const jsonStart = rawError.indexOf('{');
    if (jsonStart === -1) return rawError;
    try {
      const parsed = JSON.parse(rawError.slice(jsonStart));
      const detail = parsed?.detail;
      if (typeof detail === 'string') return detail;
      if (detail && typeof detail === 'object') {
        const count = Array.isArray(detail.pending_transactions) ? detail.pending_transactions.length : undefined;
        if (detail.message) {
          return count
            ? `${detail.message} (${count} despacho${count === 1 ? '' : 's'} pendiente${count === 1 ? '' : 's'} sin cobrar).`
            : detail.message;
        }
      }
    } catch {
      // No era JSON parseable — usar el texto crudo tal cual.
    }
    return rawError;
  };

  const executeShiftClosureFinal = async (meters: { [key: string]: string }, mechCounters: Record<number, { vol: number; amt: number }> = {}) => {
    // Guard de reentrancia (ver comentario en la declaración del ref) + ya
    // no estamos "esperando mangueras" — a partir de aquí se intenta el
    // cierre en firme, así que se limpia isShiftClosing de inmediato en vez
    // de al final: si se dejara para el final, bloquear las caras (paso 1,
    // abajo) cambia `dispensers` mientras isShiftClosing sigue en true, y el
    // watcher que espera despachos volvería a llamar a esta función.
    if (shiftClosingInFlightRef.current) return;
    shiftClosingInFlightRef.current = true;
    setIsShiftClosing(false);

    // Snapshot del estado actual ANTES de tocar nada — si el cierre falla en
    // el backend, se restaura tal cual para no dejar el POS en un estado
    // optimista que nunca ocurrió de verdad.
    const dispensersSnapshot = dispensers;
    const expiredTransactions: Transaction[] = [];
    dispensersSnapshot.forEach(d => {
      d.nozzles.forEach(n => {
        (n.pendingTransactions || []).forEach(pt => {
          expiredTransactions.push({
            id: pt.id,
            dateTime: pt.dateTime,
            pumpId: d.id,
            pumpName: `Cara ${d.id} (${n.fuelType === 'Regular Unleaded' ? 'Regular' : n.fuelType === 'Premium Unleaded' ? 'Super' : 'Diesel'})`,
            volume: pt.volume,
            amount: pt.amount,
            fuelType: pt.fuelType,
            paymentType: 'Cash'
          });
        });
      });
    });

    // 1. Bloquea todas las caras de inmediato — evita que arranque un despacho
    // nuevo mientras se intenta el cierre. Se revierte si el cierre falla.
    setDispensers(prev => prev.map(d => ({
      ...d,
      isBlocked: true,
      nozzles: d.nozzles.map(n => ({ ...n, status: 'Blocked', pendingTransactions: [] })),
    })));

    // 2. Si aún hay pendientes locales, NO liquidar a ciegas como Cash:
    // el modal ya bloquea el cierre. Si llegaron aquí por carrera, el backend
    // responderá 409 y se restaurará el estado.
    const pendingLocalCount = expiredTransactions.length;

    // Calculate totals for physical print closure receipt
    const endTimeStr = new Date().toLocaleString();
    const allShiftTransactions = [...transactions];
    const regularSales = allShiftTransactions.filter(t => t.fuelType === 'Regular Unleaded');
    const premiumSales = allShiftTransactions.filter(t => t.fuelType === 'Premium Unleaded');
    const dieselSales = allShiftTransactions.filter(t => t.fuelType === 'Diesel');

    const regularVol = regularSales.reduce((sum, t) => sum + t.volume, 0);
    const regularAmt = regularSales.reduce((sum, t) => sum + t.amount, 0);
    const premiumVol = premiumSales.reduce((sum, t) => sum + t.volume, 0);
    const premiumAmt = premiumSales.reduce((sum, t) => sum + t.amount, 0);
    const dieselVol = dieselSales.reduce((sum, t) => sum + t.volume, 0);
    const dieselAmt = dieselSales.reduce((sum, t) => sum + t.amount, 0);

    const totalSales = allShiftTransactions.reduce((sum, t) => sum + t.amount, 0);
    const totalVolume = allShiftTransactions.reduce((sum, t) => sum + t.volume, 0);
    const transactionCount = allShiftTransactions.length;

    const fuelBreakdown = [
      { fuel_type: 'Regular Unleaded', volume: regularVol, amount: regularAmt },
      { fuel_type: 'Premium Unleaded', volume: premiumVol, amount: premiumAmt },
      { fuel_type: 'Diesel', volume: dieselVol, amount: dieselAmt }
    ];

    const paymentBreakdown = [
      { method: 'Tarjeta', amount: allShiftTransactions.filter(t => t.paymentType !== 'Cash').reduce((sum, t) => sum + t.amount, 0) },
      { method: 'Efectivo', amount: allShiftTransactions.filter(t => t.paymentType === 'Cash').reduce((sum, t) => sum + t.amount, 0) }
    ];

    const closedShiftName = getShiftNameFromId(shiftDetails.shiftId, shiftBrackets);
    const counterBreakdown = dispensersSnapshot.map(d => ({
      pump_id: d.id,
      pump_name: d.name,
      system_volume: allShiftTransactions.filter(t => t.pumpId === d.id).reduce((s, t) => s + t.volume, 0),
      system_amount: allShiftTransactions.filter(t => t.pumpId === d.id).reduce((s, t) => s + t.amount, 0),
      closing_volume: mechCounters[d.id]?.vol ?? 0,
      closing_amount: mechCounters[d.id]?.amt ?? 0,
      mech_volume: mechCounters[d.id]?.vol ?? 0,
      mech_amount: mechCounters[d.id]?.amt ?? 0,
      dispatch_count: allShiftTransactions.filter(t => t.pumpId === d.id).length,
    }));

    if (pendingLocalCount > 0) {
      setDispensers(dispensersSnapshot);
      setShiftCloseError(`Hay ${pendingLocalCount} venta(s) pendiente(s) de cobro. Cóbrelas antes de cerrar el turno.`);
      shiftClosingInFlightRef.current = false;
      return;
    }

    // 3. Cierre real (SetClosing + validación + contadores en backend)
    const res = await api.closeShift(shiftDetails.shiftId, shiftDetails.operatorName, endTimeStr, counterBreakdown, true);

    if (!res.ok) {
      setDispensers(dispensersSnapshot);
      const message = parseCloseShiftError(res.error);
      setShiftCloseError(message);

      const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const failAlert: ShiftAlert = {
        id: `AL-SH-CLOSE-FAIL-${Math.random()}`,
        dateTime: `Hoy ${timeStr}`,
        pumpName: `Sistema`,
        volume: '—',
        amount: '—',
        paymentType: 'System',
        message: `❌ No se pudo cerrar el turno: ${message}`,
        isCustomNote: true
      };
      setAlerts(prev => [failAlert, ...prev]);
      shiftClosingInFlightRef.current = false;
      return;
    }

    setShiftCloseError(null);

    // Preferir desglose enriquecido del backend (delta apertura→cierre)
    const printedBreakdown = (res.data as any)?.closure?.counter_breakdown || counterBreakdown;

    // Snapshot del turno cerrado para el recibo (antes de activar el nuevo)
    const closedForReceipt: ShiftDetails = {
      ...shiftDetails,
      status: 'Closed',
      endTime: endTimeStr,
    };
    setReceiptShiftDetails(closedForReceipt);
    setReceiptTransactions([...allShiftTransactions]);

    // 4. Éxito — activar turno nuevo en UI (sin esperar recarga)
    const newShift = (res.data as any)?.new_shift;
    if (newShift?.shift_id) {
      const opening = Array.isArray(newShift.opening_counters)
        ? newShift.opening_counters.map((row: any) => ({
          pump_id: Number(row.pump_id),
          pump_name: row.pump_name,
          volume: Number(row.volume || 0),
          amount: Number(row.amount || 0),
        }))
        : undefined;
      setShiftDetails({
        shiftId: newShift.shift_id,
        operatorName: newShift.operator_name || currentUser?.name || shiftDetails.operatorName,
        startTime: newShift.start_time || endTimeStr,
        endTime: '',
        status: 'Active',
        openingCounters: opening,
      });
      setTransactions([]);
      setNextShiftData(newShift);

      // Confirmar contra BD (evita footer pegado al turno anterior)
      api.getShifts().then(listRes => {
        if (!listRes.ok || !Array.isArray(listRes.data)) return;
        const active = (listRes.data as any[]).find((s: any) => s.status === 'Active');
        if (!active?.shift_id) return;
        const openingRows = Array.isArray(active.opening_counters)
          ? active.opening_counters.map((row: any) => ({
            pump_id: Number(row.pump_id),
            pump_name: row.pump_name,
            volume: Number(row.volume || 0),
            amount: Number(row.amount || 0),
          }))
          : opening;
        setShiftDetails({
          shiftId: active.shift_id,
          operatorName: active.operator_name || currentUser?.name || shiftDetails.operatorName,
          startTime: active.start_time || endTimeStr,
          endTime: '',
          status: 'Active',
          openingCounters: openingRows,
        });
      }).catch(() => { /* offline — ya aplicamos new_shift local */ });
    } else {
      setShiftDetails(prev => ({
        ...prev,
        status: 'Closed',
        endTime: endTimeStr,
      }));
    }

    api.printClosure({
      shift_id: shiftDetails.shiftId,
      shift_name: closedShiftName,
      operator_name: shiftDetails.operatorName,
      start_time: shiftDetails.startTime,
      end_time: endTimeStr,
      total_sales: totalSales,
      total_volume: totalVolume,
      transaction_count: transactionCount,
      fuel_breakdown: fuelBreakdown,
      payment_breakdown: paymentBreakdown,
      counter_breakdown: printedBreakdown,
    }).catch(err => console.error("Error printing physical closure:", err));

    // Desbloquear todas las caras para el turno nuevo
    setDispensers(prev => prev.map(d => ({
      ...d,
      isBlocked: false,
      nozzles: d.nozzles.map(n => ({
        ...n,
        status: 'Idle' as PumpStatus,
        currentAmount: 0,
        currentVolume: 0,
        progressPercent: 0,
        pendingTransactions: [],
      })),
    })));

    if (newShift?.shift_id) {
      const nextShiftName = getShiftNameFromId(newShift.shift_id, shiftBrackets);
      api.printNextShift({
        shift_id: newShift.shift_id,
        shift_name: nextShiftName,
        previous_shift_id: shiftDetails.shiftId,
        previous_shift_name: closedShiftName,
        operator_name: newShift.operator_name,
        start_time: newShift.start_time
      }).catch(err => console.error("Error printing physical next shift:", err));
    }

    setIsShiftClosing(false);

    const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const customAlert: ShiftAlert = {
      id: `AL-SH-CLOSED-${Math.random()}`,
      dateTime: `Hoy ${timeStr}`,
      pumpName: `Sistema`,
      volume: '—',
      amount: '—',
      paymentType: 'System',
      message: newShift?.shift_id
        ? `🔒 Turno cerrado. Nuevo turno activo: ${newShift.shift_id}.`
        : `🔒 Cierre de Turno Exitoso.`,
      isCustomNote: true
    };
    setAlerts(prev => [customAlert, ...prev]);

    setShowShiftReceipt(true);
    shiftClosingInFlightRef.current = false;
  };

  const handleCloseShift = (manualMeters: { [key: string]: string }, mechCounters: Record<number, { vol: number; amt: number }> = {}) => {
    // Check if any dispenser has an active nozzle in 'Dispensing' state
    const currentlyDispensingCount = dispensers.reduce((cnt, d) => {
      return cnt + d.nozzles.filter(n => n.status === 'Dispensing').length;
    }, 0);

    setPendingMeters(manualMeters);
    setPendingMechCounters(mechCounters);

    if (currentlyDispensingCount > 0) {
      // Enter "Waiting to complete" state
      setIsShiftClosing(true);

      const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const customAlert: ShiftAlert = {
        id: `AL-SH-PRE-${Math.random()}`,
        dateTime: `Hoy ${timeStr}`,
        pumpName: `Pistas`,
        volume: '—',
        amount: '—',
        paymentType: 'System',
        message: `⏳ Cierre de Turno Retenido: Esperando que finalicen las ${currentlyDispensingCount} manguera(s) que están despachando...`,
        isCustomNote: true
      };
      setAlerts(prev => [customAlert, ...prev]);
    } else {
      executeShiftClosureFinal(manualMeters, mechCounters);
    }
  };

  // Monitor when isShiftClosing is true and count of dispensing nozzles becomes 0
  useEffect(() => {
    if (!isShiftClosing) return;

    const currentlyDispensingCount = dispensers.reduce((cnt, d) => {
      return cnt + d.nozzles.filter(n => n.status === 'Dispensing').length;
    }, 0);

    if (currentlyDispensingCount === 0) {
      executeShiftClosureFinal(pendingMeters || {}, pendingMechCounters);
    }
  }, [dispensers, isShiftClosing, pendingMeters]);

  // Global Engine looping simulated increments for 'Dispensing' or 'Fueling' pumps
  useEffect(() => {
    if (!isSimulating) return;

    const interval = setInterval(() => {
      setDispensers(prevDispensers => {
        let isUpdated = false;
        const nextDispensers = prevDispensers.map(d => {
          let hasDispensingNozzle = false;
          const nextNozzles = d.nozzles.map((n): NozzleState => {
            const key = `${d.id}-${n.fuelType}`;
            const isTriggerActive = !!triggerStates[key];
            if (n.status === 'Dispensing' && isTriggerActive) {
              isUpdated = true;
              hasDispensingNozzle = true;

              // Get current price
              const activePriceObj = prices.find(p => p.fuelType === n.fuelType);
              const activePrice = activePriceObj ? activePriceObj.price : 4.19;

              // Random increments per simulated 1.2s tick
              const amountIncrement = parseFloat((Math.random() * 2.2 + 0.5).toFixed(2));
              const targetAmount = n.currentAmount + amountIncrement;
              const targetVolume = targetAmount / activePrice;

              // Compute percent
              const progress = Math.min(100, n.progressPercent + Math.round(Math.random() * 15 + 5));

              // Check if postpaid flow is completed → add to pending dispatches, reset to Idle
              if (n.isPostpaid && targetVolume >= 10.5 + (d.id * 1.5)) {
                const finalAmount = parseFloat(targetAmount.toFixed(2));
                const finalVolume = parseFloat(targetVolume.toFixed(3));
                setTimeout(() => {
                  completeFuelingJob(d.id, finalVolume, finalAmount, n.fuelType);
                }, 10);
                return {
                  ...n,
                  currentAmount: 0,
                  currentVolume: 0,
                  status: 'Idle' as PumpStatus,
                  progressPercent: 0,
                  isPostpaid: false,
                  limitAmount: undefined
                };
              }

              // Check pre-paid bounds
              if (n.limitAmount && targetAmount >= n.limitAmount) {
                const finalAmount = n.limitAmount;
                const finalVolume = finalAmount / activePrice;

                setTimeout(() => {
                  completeFuelingJob(d.id, finalVolume, finalAmount, n.fuelType);
                }, 10);

                return {
                  ...n,
                  currentAmount: 0.0,
                  currentVolume: 0.0,
                  status: 'Idle',
                  progressPercent: 0,
                  limitAmount: undefined,
                  isPostpaid: false
                };
              }

              // Free load auto finishes around 11 to 14 gallons
              if (!n.limitAmount && targetVolume >= 11.2 + (d.id * 1.5)) {
                setTimeout(() => {
                  completeFuelingJob(d.id, targetVolume, targetAmount, n.fuelType);
                }, 10);

                return {
                  ...n,
                  currentAmount: 0.0,
                  currentVolume: 0.0,
                  status: 'Idle',
                  progressPercent: 0,
                  isPostpaid: false
                };
              }

              return {
                ...n,
                currentAmount: targetAmount,
                currentVolume: targetVolume,
                progressPercent: progress
              };
            }
            return n;
          });

          return {
            ...d,
            nozzles: nextNozzles
          };
        });

        return isUpdated ? nextDispensers : prevDispensers;
      });
    }, 1200);

    return () => clearInterval(interval);
  }, [isSimulating, prices, triggerStates]);

  // Helper to persist transaction to Postgres backend database
  const persistTransaction = (
    pumpId: number,
    trxId: string,
    fuelType: FuelType,
    volume: number,
    amount: number,
    paymentType: string
  ) => {
    let numericTrxId = 0;
    for (let i = 0; i < trxId.length; i++) {
      const char = trxId.charCodeAt(i);
      numericTrxId = (numericTrxId << 5) - numericTrxId + char;
      numericTrxId = numericTrxId & numericTrxId;
    }
    numericTrxId = Math.abs(numericTrxId) % 10000000;
    const nozzleNumber = resolveNozzleForPump(pumpId, fuelType);

    // Sin conversión Gal↔L: el valor se guarda tal cual (la etiqueta es solo visual).
    api.saveTransaction(pumpId, numericTrxId, nozzleNumber, volume, amount, paymentType).then(res => {
      if (res.ok) {
        console.log(`Transaction ${trxId} persisted in Postgres successfully`);
      }
    });
  };

  const processPendingTransactionInBackend = (
    pumpId: number,
    trxId: string,
    fuelType: FuelType,
    volume: number,
    amount: number,
    paymentType: string,
    documentType?: 'Bajada' | 'Ticket' | 'Factura',
    documentNumber?: string,
    shiftId?: string
  ): Promise<void> => {
    const nozzleNumber = resolveNozzleForPump(pumpId, fuelType);
    const processPayload = {
      payment_type: paymentType,
      status: 'Completed',
      document_type: documentType,
      document_number: documentNumber,
      cashier_name: currentUser?.name,
      shift_id: shiftId || shiftDetails.shiftId || undefined,
    };

    // Se retorna la promesa (antes era "fire and forget") para que el cierre
    // de turno y el checkout puedan esperar a que estas liquidaciones terminen.
    return api.processPendingTransaction(pumpId, trxId, processPayload).then(async res => {
      if (!res.ok) {
        const isNotFound = Boolean(res.error?.includes('(404)'));
        if (!isNotFound) {
          console.error(`[processPendingTransactionInBackend] Error procesando pending ${trxId}:`, res.error);
          return;
        }
        const pendingRes = await api.savePendingTransaction(pumpId, trxId, nozzleNumber, volume, amount, fuelType);
        if (pendingRes.ok) {
          await api.processPendingTransaction(pumpId, trxId, processPayload);
        } else {
          console.error(`[processPendingTransactionInBackend] No se pudo garantizar pending ${trxId}:`, pendingRes.error);
        }
      }
    });
  };

  // Completions logic: Deduct fuel from tanks, register transaction, make sound alert
  const completeFuelingJob = (
    dispenserId: number,
    volume: number,
    amount: number,
    fuelType: FuelType,
    paymentType?: 'Credit Card' | 'Debit Card' | 'Cash' | 'Fleet Card',
    trxId?: string,
    dateTimeStr?: string
  ) => {
    // Derivar litraje si el PTS solo mandó monto, luego exigir ambos > 0
    let resolvedVolume = volume;
    if (!(resolvedVolume > 0) && amount > 0) {
      const unitPrice = prices.find(p => p.fuelType === fuelType)?.price || 0;
      if (unitPrice > 0) {
        resolvedVolume = parseFloat((amount / unitPrice).toFixed(3));
      }
    }

    // Nunca crear ventas en $0.00 / 0 litros
    if (!(resolvedVolume > 0 && amount > 0)) {
      console.log(`[completeFuelingJob] Ignorado: venta cero (volume=${resolvedVolume}, amount=${amount}) — pump=${dispenserId}, fuel=${fuelType}`);
      return;
    }

    volume = resolvedVolume;

    const completionKey = `${dispenserId}:${fuelType}`;
    if (!trxId && completingNozzlesRef.current.has(completionKey)) {
      return;
    }
    if (!trxId) {
      completingNozzlesRef.current.add(completionKey);
      window.setTimeout(() => {
        completingNozzlesRef.current.delete(completionKey);
      }, 2000);
    }

    // 1. Add Transaction Log (Pending at Nozzle Level)
    const randomTrxId = trxId || `TRX-${Math.floor(200 + Math.random() * 800)}`;
    const now = new Date();
    const timeStr = dateTimeStr || `Hoy ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    const randPayment: 'Credit Card' | 'Debit Card' | 'Cash' | 'Fleet Card' =
      paymentType || (Math.random() > 0.6 ? 'Credit Card' : Math.random() > 0.4 ? 'Debit Card' : Math.random() > 0.2 ? 'Cash' : 'Fleet Card');

    const nozzleTrx: NozzleTransaction = {
      id: randomTrxId,
      dateTime: timeStr.includes('Hoy') ? timeStr : `Hoy ${timeStr}`,
      dispenserId,
      volume,
      amount,
      fuelType,
      status: 'Pending',
      billingType: randPayment === 'Cash' ? 'Ticket' : 'Ticket', // Default sub-type
      createdAt: Date.now()
    };

    setDispensers(prev => prev.map(d => {
      if (d.id === dispenserId) {
        return {
          ...d,
          nozzles: d.nozzles.map(n => {
            if (n.fuelType === fuelType) {
              const alreadyExists = n.pendingTransactions?.some(pt => pt.id === randomTrxId);
              if (alreadyExists) return n;
              return {
                ...n,
                pendingTransactions: [...(n.pendingTransactions || []), nozzleTrx]
              };
            }
            return n;
          })
        };
      }
      return d;
    }));

    // Save to transient pending transactions database if it's a new completed sale (not restoring from DB)
    if (!trxId) {
      const nozzleNumber = resolveNozzleForPump(dispenserId, fuelType);
      console.log(`[completeFuelingJob] Guardando venta en cola en BD: pump=${dispenserId}, trx=${randomTrxId}, nozzle=${nozzleNumber}, volume=${volume}, amount=${amount}`);
      api.savePendingTransaction(dispenserId, randomTrxId, nozzleNumber, volume, amount, fuelType).then(res => {
        if (res.ok) {
          console.log(`[completeFuelingJob] Venta en cola ${randomTrxId} guardada en BD exitosamente.`);
        } else {
          console.error(`[completeFuelingJob] Error guardando venta en cola ${randomTrxId} en BD:`, res.error);
        }
      });
    }

    // 2. Reduce Tank Levels
    setTanks(prevTanks => prevTanks.map(tank => {
      if (tank.fuelType === fuelType) {
        const nextLvl = Math.max(0, tank.currentLevel - volume);
        const isLow = nextLvl < 3500;
        return {
          ...tank,
          currentLevel: parseFloat(nextLvl.toFixed(1)),
          status: isLow ? 'Low Level Alert' : 'OK',
          estDaysRemaining: isLow ? 2 : 5
        };
      }
      return tank;
    }));

    // 3. Add to Shift Alert List
    const newAlertItem: ShiftAlert = {
      id: `AL-${Math.random()}`,
      dateTime: `Hoy ${timeStr}`,
      pumpName: `Cara ${dispenserId}`,
      volume: `${volume.toFixed(3)} Gal`,
      amount: `${currencySymbol}${amount.toFixed(2)}`,
      paymentType: 'Hose Pend.',
      message: `Despacho completado en manguera ${fuelType === 'Regular Unleaded' ? 'Regular' : fuelType === 'Premium Unleaded' ? 'Super' : 'Diesel'}. Listo para procesar/comprobar.`,
    };
    setAlerts(prev => [newAlertItem, ...prev]);
  };

  // Helper inline selector prices of first load
  const activeRegularPrice = prices.find(p => p.fuelType === 'Regular Unleaded')?.price || 4.19;

  // Render Main Tab
  const renderTabContent = () => {
    switch (activeTab) {
      case 'dashboard':
        return (
          <div className="flex flex-col h-full bg-[#f4f6fb]" id="dashboard-tab-layout">
            {!isApiOnline && (
              <div className="flex items-center gap-3 bg-rose-50 border-b border-rose-200 px-4 py-2 text-rose-800 shrink-0">
                <AlertOctagon className="w-4 h-4 text-rose-600 shrink-0" />
                <p className="text-xs font-bold">
                  Sin conexión con el servidor API. Los datos mostrados pueden estar desactualizados.
                </p>
              </div>
            )}
            {reconciliationRequired && (
              <div className="flex flex-wrap items-center justify-between gap-2 bg-amber-50 border-b border-amber-200 px-4 py-2 text-amber-900 shrink-0">
                <p className="text-xs font-semibold">
                  {isOperatorMode
                    ? 'Hay ventas por revisar. Continúa operando con normalidad; un supervisor las verificará.'
                    : 'Se requiere conciliación de datos. La recuperación automática se pausó.'}
                </p>
                {can('settings.view') && (
                  <button
                    onClick={() => setActiveTab('settings')}
                    className="shrink-0 rounded-lg bg-amber-500 px-3 py-1 text-xs font-bold text-slate-950 hover:bg-amber-400 cursor-pointer"
                  >
                    Revisar pendientes
                  </button>
                )}
              </div>
            )}
            {(livePriceWarning || configuredPriceWarning) && (
              <div className="flex items-center justify-between gap-2 bg-orange-50 border-b border-orange-200 px-4 py-2 text-orange-900 shrink-0">
                <p className="text-xs font-medium">{livePriceWarning || configuredPriceWarning}</p>
                {can('settings.view') && (
                  <button
                    onClick={() => setActiveTab('settings')}
                    className="shrink-0 text-xs font-bold text-orange-800 underline cursor-pointer"
                  >
                    Confirmar unidad
                  </button>
                )}
              </div>
            )}
            {!isOperatorMode && (
              <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border-b border-slate-200 px-4 py-1.5 shrink-0">
                <div className="flex items-center gap-2 text-xs text-slate-600 font-semibold">
                  <Fuel className="w-3.5 h-3.5 text-blue-600" />
                  <span>{dispensers.length} caras · Turno {shiftDetails.shiftId}</span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {can('pump.emergency_stop_all') && (
                    <button
                      onClick={() => {
                        if (window.confirm('¿Confirmas la PARADA DE EMERGENCIA GENERAL? Esto detiene TODAS las caras de inmediato.')) {
                          handleEmergencyStopAllClick();
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold text-[11px] py-1 px-2.5 cursor-pointer transition-colors"
                      title="Detiene TODAS las caras de inmediato (PumpEmergencyStop, Pump=0)"
                    >
                      <Power className="w-3 h-3" />
                      <span>Parada Total</span>
                    </button>
                  )}
                  {can('pump.block') && (
                    <button
                      onClick={() => setShowBlockAllConfirm(true)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white hover:bg-amber-50 text-slate-700 font-bold text-[11px] py-1 px-2.5 cursor-pointer transition-colors"
                      title="Bloquea o desbloquea TODAS las caras"
                    >
                      <Lock className="w-3 h-3 text-amber-600" />
                      <span>{dispensers.length > 0 && dispensers.every(d => d.isBlocked) ? 'Desbloquear Todas' : 'Bloquear Todas'}</span>
                    </button>
                  )}
                  {can('pump.counters.view') && (
                    <button
                      onClick={() => setShowPumpCounters(true)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 font-bold text-[11px] py-1 px-2.5 cursor-pointer transition-colors"
                      title="Ver totalizadores electrónicos del PTS-2"
                    >
                      <Gauge className="w-3 h-3" />
                      <span>Contadores</span>
                    </button>
                  )}
                  {can('shift.close') && (
                    <button
                      onClick={openShiftCloseConfirm}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 font-bold text-[11px] py-1 px-2.5 cursor-pointer transition-colors"
                      title="Cerrar turno"
                    >
                      <Lock className="w-3 h-3" />
                      <span>Cerrar Turno</span>
                    </button>
                  )}
                  {isSimulating && (
                    <button
                      onClick={() => {
                        setDispensers(prev => prev.map(d => d.id === 3 ? {
                          ...d,
                          nozzles: d.nozzles.map(n => n.fuelType === 'Regular Unleaded' ? {
                            ...n,
                            status: 'Dispensing',
                            currentAmount: 2.50,
                            currentVolume: 0.60,
                            progressPercent: 15
                          } : n)
                        } : d));
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-700 font-bold text-[11px] py-1 px-2.5 cursor-pointer transition-colors"
                    >
                      <Fuel className="w-3 h-3" />
                      <span>Demo Cara 3</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {isShiftClosing && (
              <div className="bg-gradient-to-r from-amber-500/15 via-amber-600/10 to-amber-500/5 border-2 border-amber-300 text-slate-800 rounded-xl p-4 shadow-sm flex flex-col sm:flex-row items-center justify-between gap-4 animate-pulse" id="shift-closure-waiting-banner">
                <div className="flex items-center gap-3">
                  <span className="text-2xl animate-spin shrink-0" style={{ animationDuration: '4s', display: 'inline-block' }}>⏳</span>
                  <div>
                    <p className="font-sans font-extrabold text-xs uppercase tracking-wide text-amber-900 flex items-center gap-1.5">
                      <span className="inline-block w-2.5 h-2.5 rounded-full bg-amber-600"></span>
                      CIERRE DE TURNO EN ESPERA (MANGUERAS ACTIVAS)
                    </p>
                    <p className="text-xs text-slate-600 mt-1">
                      Esperando que terminen las cargas en: <strong className="font-mono text-slate-900">{dispensers.filter(d => d.nozzles.some(n => n.status === 'Dispensing')).map(d => `Cara ${d.id}`).join(', ') || 'procesando...'}</strong>
                    </p>
                    <p className="text-[10px] text-slate-500">
                      No se permiten nuevas pre-autorizaciones. Todas las caras se bloquearán automáticamente al finalizar los despachos en curso.
                    </p>
                  </div>
                </div>
                <div className="flex gap-2 shrink-0">
                  <button
                    onClick={() => {
                      setIsShiftClosing(false);
                      setPendingMeters(null);
                    }}
                    className="bg-amber-600 hover:bg-amber-700 text-white font-sans font-bold text-[10px] uppercase px-3 py-1.5 rounded transition-all shadow-sm cursor-pointer"
                  >
                    Cancelar Cierre
                  </button>
                </div>
              </div>
            )}

            {shiftCloseError && (
              <div className="bg-gradient-to-r from-red-500/15 via-red-600/10 to-red-500/5 border-2 border-red-300 text-slate-800 rounded-xl p-4 shadow-sm flex flex-col sm:flex-row items-center justify-between gap-4" id="shift-closure-error-banner">
                <div className="flex items-center gap-3">
                  <span className="text-2xl shrink-0">⛔</span>
                  <div>
                    <p className="font-sans font-extrabold text-xs uppercase tracking-wide text-red-900 flex items-center gap-1.5">
                      <span className="inline-block w-2.5 h-2.5 rounded-full bg-red-600"></span>
                      NO SE PUDO CERRAR EL TURNO
                    </p>
                    <p className="text-xs text-slate-600 mt-1">{shiftCloseError}</p>
                    <p className="text-[10px] text-slate-500">
                      El turno sigue activo — corrige lo indicado (ej. despachos pendientes sin cobrar) e inténtalo de nuevo.
                    </p>
                  </div>
                </div>
                <div className="flex gap-2 shrink-0">
                  <button
                    onClick={() => setShiftCloseError(null)}
                    className="bg-red-600 hover:bg-red-700 text-white font-sans font-bold text-[10px] uppercase px-3 py-1.5 rounded transition-all shadow-sm cursor-pointer"
                  >
                    Entendido
                  </button>
                </div>
              </div>
            )}

            <PosDashboardView
              dispensers={dispensers}
              currencySymbol={currencySymbol}
              unitMeasure={unitMeasure}
              searchQuery={searchQuery}
              activePrices={{
                'Regular Unleaded': prices.find(p => p.fuelType === 'Regular Unleaded')?.price || 4.19,
                'Premium Unleaded': prices.find(p => p.fuelType === 'Premium Unleaded')?.price || 4.69,
                'Diesel': prices.find(p => p.fuelType === 'Diesel')?.price || 4.49,
                'Kerosene': prices.find(p => p.fuelType === 'Kerosene')?.price || 3.89,
                'LPG': prices.find(p => p.fuelType === 'LPG')?.price || 3.50,
              }}
              onCollectSelected={(dispenserId, fuelType, trxIds) => {
                const disp = dispensers.find(d => d.id === dispenserId);
                const nozzle = disp?.nozzles.find(n => n.fuelType === fuelType);
                const idSet = new Set(trxIds);
                const lines: CheckoutLineDraft[] = (nozzle?.pendingTransactions || [])
                  .filter(t => idSet.has(t.id))
                  .map(t => ({
                    trx_id: t.id,
                    pump_id: dispenserId,
                    pump_name: `Cara ${dispenserId}`,
                    fuel_type: fuelType,
                    volume: t.volume,
                    amount: t.amount,
                  }));
                if (lines.length > 0) {
                  setFiscalCheckoutDraft({ lines });
                  return;
                }
                handleProcessSelectedNozzleTrxs(dispenserId, fuelType, trxIds, 'Ticket');
              }}
              onCollectLines={(lines, onDone, opts) => {
                if (lines.length > 0) {
                  setFiscalCheckoutDraft({
                    lines,
                    initialDocType: opts?.docType,
                    initialPaymentMethod: opts?.paymentMethod,
                    promotionLabel: opts?.promotionLabel,
                    onDone,
                  });
                }
              }}
              onOpenFiscalDocuments={() => setShowFiscalDocuments(true)}
              onToggleSidebar={!isOperatorMode ? () => setPosSidebarOpen(prev => !prev) : undefined}
              completedTransactions={transactions}
              onPreAuthorize={can('pump.preauth') ? handlePreAuthorizeClick : undefined}
              preAuthAvailable={!systemSettings.autoAuthorizeOnNozzleUp}
              onToggleBlock={can('pump.block') ? handleToggleBlockDispenser : undefined}
              operatorMode={isOperatorMode}
              canCollect={can('sales.collect')}
              canViewHistory={can('sales.view_history')}
              canIssueInvoice={can('sales.issue_invoice')}
              canReprint={can('sales.reprint')}
              onEmergencyStop={can('pump.emergency_stop') ? handleStopPump : undefined}
              onQuickAuthorize={can('pump.preauth') ? handleQuickAuthorize : undefined}
              onReprintLast={can('sales.reprint') && lastFiscalDoc ? handleReprintLastDoc : undefined}
              lastReceiptLabel={lastFiscalDoc ? (lastFiscalDoc.consecutive || `#${lastFiscalDoc.id}`) : undefined}
              isPts2Online={isPts2Online}
              isSimulating={isSimulating}
              autoAuthorizeMode={systemSettings.autoAuthorizeOnNozzleUp}
              billingStatus={{
                enabled: Boolean(billingConfig?.enabled && billingConfig?.has_api_key),
                countryCode:
                  billingConfig?.emitter_profile?.tenant?.country_code === 'PE' || billingConfig?.country_code === 'PE'
                    ? 'PE'
                    : 'CR',
                esPrueba: Boolean(billingConfig?.es_prueba),
              }}
              billingConfig={billingConfig}
              shiftId={shiftDetails.shiftId}
              cashierName={currentUser?.name}
              printStationId={getPrintStationId()}
              canCloseShift={can('shift.close')}
              onOpenShiftClose={openShiftCloseConfirm}
              onLogout={handleLogout}
              onOrderEmitted={async ({ lines, documentType, paymentLabel, fiscalDoc }) => {
                setLastFiscalDoc(fiscalDoc);
                const groups = new Map<
                  string,
                  {
                    dispenserId: number;
                    fuelType: FuelType;
                    trxIds: string[];
                    fallbackLines: Array<{ id: string; volume: number; amount: number }>;
                  }
                >();
                for (const line of lines) {
                  const key = `${line.pump_id}::${line.fuel_type}`;
                  const g = groups.get(key) || {
                    dispenserId: line.pump_id,
                    fuelType: line.fuel_type,
                    trxIds: [],
                    fallbackLines: [],
                  };
                  g.trxIds.push(line.trx_id);
                  g.fallbackLines.push({ id: line.trx_id, volume: line.volume, amount: line.amount });
                  groups.set(key, g);
                }
                const clientName = fiscalDoc.receiver?.rznSocial || fiscalDoc.receiver?.name;
                const clientRuc = fiscalDoc.receiver?.numDoc || fiscalDoc.receiver?.identification;
                const docNumber = fiscalDoc.consecutive || fiscalDoc.fiscal_key || undefined;
                const resolvedPaymentLabel = fiscalDoc.payment_label || paymentLabel;
                const jobs: Promise<void>[] = [];
                groups.forEach((g) => {
                  jobs.push(
                    processSelectedNozzleTrxsCore(
                      g.dispenserId,
                      g.fuelType,
                      g.trxIds,
                      documentType === '01' ? 'Factura' : 'Ticket',
                      clientName,
                      clientRuc,
                      docNumber,
                      resolvedPaymentLabel,
                      g.fallbackLines,
                    ).done
                  );
                });
                await Promise.all(jobs);
                refreshPendingFromDb();
                if (shiftDetails.shiftId) reloadShiftTransactions(shiftDetails.shiftId);
              }}
              shiftSalesTotal={transactions.reduce((acc, t) => acc + t.amount, 0)}
            />

            {isSimulating && !isOperatorMode && (
              <div className="my-4 px-4">
                <SimUniPumpPanel
                  dispensers={dispensers}
                  isSimulating={isSimulating}
                  setIsSimulating={setIsSimulating}
                  onToggleNozzleUp={handleToggleNozzleUp}
                  nozzleUpStates={nozzleUpStates}
                  triggerStates={triggerStates}
                  onToggleTrigger={handleToggleTrigger}
                  onResetAllSimulator={handleResetAllSimulator}
                />
              </div>
            )}
          </div>
        );

      case 'priceConfig': {
        const enrichedPrices = prices
          .filter(p => tanks.some(t => t.fuelType === p.fuelType))
          .map(p => {
            const matchedTanks = tanks.filter(t => t.fuelType === p.fuelType).map(t => t.name);
            return {
              ...p,
              tankNames: matchedTanks.join(', ')
            };
          });

        const filteredScheduledPrices = scheduledPrices.filter(sp =>
          tanks.some(t => t.fuelType === sp.fuelType)
        );

        return (
          <Suspense fallback={<TabFallback />}>
            <PriceConfigTab
              currencySymbol={currencySymbol}
              unitMeasure={unitMeasure}
              prices={enrichedPrices}
              scheduledPrices={filteredScheduledPrices}
              onUpdatePrice={handleUpdatePrice}
              onAddScheduledPrice={handleAddScheduledPrice}
              onCancelScheduledPrice={handleCancelScheduledPrice}
              onFetchPricesFromPts2={handleFetchPricesFromPts2}
              onSyncPricesToPts2={handleSyncPricesToPts2}
            />
          </Suspense>
        );
      }

      case 'shiftReport': {
        const currentlyDispensingCount = dispensers.reduce((cnt, d) => {
          return cnt + d.nozzles.filter(n => n.status === 'Dispensing').length;
        }, 0);
        const priceMap = prices.reduce<Record<string, number>>((acc, p) => {
          acc[p.fuelType] = p.price;
          return acc;
        }, {});
        return (
          <Suspense fallback={<TabFallback />}>
            <ShiftReportTab
              shiftDetails={shiftDetails}
              transactions={transactions}
              alerts={alerts}
              dispensers={dispensers}
              tanks={tanks}
              fuelPrices={prices}
              onAddNote={handleAddShiftNote}
              onCloseShift={openShiftCloseConfirm}
              isShiftClosing={isShiftClosing}
              activeDispensingCount={currentlyDispensingCount}
              currencySymbol={currencySymbol}
              unitMeasure={unitMeasure}
              prices={priceMap}
            />
          </Suspense>
        );
      }

      case 'inventory': {
        const realLowTanks = tanks.filter(
          tank =>
            tank.maxCapacity > 0 &&
            (tank.currentLevel / tank.maxCapacity) < 0.15 &&
            !(tank.probeStatus === 'Offline' && tank.currentLevel === 0),
        );
        return (
          <div className="space-y-6">
            {/* Alerta de Tanque Bajo (Menos del 15% con animación de pulso) */}
            {realLowTanks.length > 0 && (
              <div className="bg-red-50 border-2 border-red-500 rounded-xl p-4 shadow-md flex flex-col md:flex-row items-center justify-between gap-4 animate-pulse-alert" id="tank-low-capacity-danger-alert">
                <div className="flex items-center gap-3">
                  <span className="text-red-600 bg-red-100 p-2.5 rounded-full shrink-0 flex items-center justify-center">
                    <AlertOctagon className="w-5 h-5 text-red-600" />
                  </span>
                  <div>
                    <p className="font-sans font-extrabold text-xs uppercase tracking-wider text-red-800 flex items-center gap-1.5">
                      ALERTA DE SEGURIDAD: INVENTARIO DE TANQUE BAJO (MENOS DEL 15%)
                    </p>
                    <p className="text-xs text-slate-700 mt-1">
                      Los siguientes tanques de almacenamiento están por debajo del nivel de contingencia (15%):
                    </p>
                    <div className="flex flex-wrap gap-2 mt-2">
                      {realLowTanks
                        .map(tank => {
                          const pct = ((tank.currentLevel / tank.maxCapacity) * 100).toFixed(1);
                          return (
                            <div key={tank.id} className="bg-white border border-red-200 rounded px-2.5 py-1.5 text-slate-800 font-mono text-[10.5px] font-bold flex items-center gap-1.5 shadow-sm">
                              <span className="inline-block w-2 h-2 rounded-full bg-red-600 animate-ping" />
                              <span className="font-sans text-slate-500">{tank.name} ({tank.fuelType === 'Regular Unleaded' ? 'Regular' : tank.fuelType === 'Premium Unleaded' ? 'Súper' : tank.fuelType === 'Diesel' ? 'Diesel' : 'LPG'}):</span>
                              <span className="text-red-700 font-extrabold">{tank.currentLevel.toLocaleString()} {unitMeasure === 'Galones' ? 'Gal' : 'L'} ({pct}%)</span>
                            </div>
                          );
                        })}
                    </div>
                  </div>
                </div>

                {/* Action block to quickly refill */}
                <div className="flex flex-wrap gap-1.5 shrink-0 self-end md:self-center">
                  {realLowTanks
                    .map(tank => (
                      <button
                        key={tank.id}
                        onClick={() => handleRefillTank(tank.id, 5000)}
                        className="bg-red-700 hover:bg-red-800 text-white font-sans font-bold text-[10px] uppercase px-3 py-1.5 rounded transition-all shadow-sm cursor-pointer flex items-center gap-1 hover:scale-105 active:scale-95"
                        title={`Suministrar 5,000 a ${tank.name}`}
                      >
                        <RefreshCw className="w-3.5 h-3.5 text-white" />
                        <span>Reabastecer {tank.name} (+5k)</span>
                      </button>
                    ))}
                </div>
              </div>
            )}
            <Suspense fallback={<TabFallback />}>
              <InventoryTab
                tanks={tanks}
                onRefillTank={handleRefillTank}
                onAddTank={handleAddTank}
                setTanks={setTanks}
                isSimulating={isSimulating}
                unitMeasure={unitMeasure}
                operatorName={currentUser?.name}
              />
            </Suspense>
          </div>
        );
      }

      case 'users':
        return (
          <Suspense fallback={<TabFallback />}>
            <UserHubTab
              currentUser={currentUser}
              users={users}
              onAddUser={handleAddUser}
              onUpdateUser={handleUpdateUser}
              onChangeUserPin={handleChangeUserPin}
              onToggleMustChangePin={handleToggleMustChangePin}
              onDeleteUser={handleDeleteUser}
            />
          </Suspense>
        );

      default:
        // Transactions, Monthly summary, Cards/Flotas, Settings, Help tabs
        return (
          <Suspense fallback={<TabFallback />}>
            <OtherTabs
              tabId={activeTab}
              transactions={transactions}
              shiftCount={shiftCount}
              setShiftCount={setShiftCount}
              shiftBrackets={shiftBrackets}
              setShiftBrackets={setShiftBrackets}
              paymentMethods={paymentMethods}
              setPaymentMethods={setPaymentMethods}
              themeMode={themeMode}
              setThemeMode={setThemeMode}
              dispensers={dispensers}
              tanks={tanks}
              shiftDetails={shiftDetails}
              currencySymbol={currencySymbol}
              unitMeasure={unitMeasure}
              setDispensers={(updater) => {
                setDispensers(updater);
                setPumpConfigLoaded(true);
              }}
              onSettingsChange={fetchSystemSettings}
              onOpenWizard={() => setIsAddCaraModalOpen(true)}
            />
          </Suspense>
        );
    }
  };

  const getThemeClasses = () => {
    switch (themeMode) {
      case 'retro-delta':
        return 'bg-[#e5e7eb] text-[#111827] border-[12px] border-neutral-400 p-2 shadow-inner rounded-3xl transition-all duration-300';
      case 'neon':
        return 'bg-neutral-950 text-emerald-400 border-4 border-emerald-500/20 p-2 transition-all duration-300';
      case 'slate':
      default:
        return 'bg-[#f8f9fb] text-[#191c1e] transition-all duration-300';
    }
  };

  if (!currentUser) {
    return (
      <LoginScreen
        users={users}
        onLoginSuccess={(user) => {
          setUsers(prev => prev.map(u => u.id === user.id ? { ...u, must_change_pin: false } : u));
          setCurrentUser({ ...user, must_change_pin: false });
          setActiveTab('dashboard');
        }}
      />
    );
  }

  // Find shortest remaining seconds for any pending transaction across all dispensers
  const getMinPendingTransactionTimeLeft = () => {
    if (!systemSettings.autoConsolidateEnabled) return null;

    let minTimeLeftMs = Infinity;
    let shortestTrxId = '';
    const now = Date.now();
    const thresholdMs = systemSettings.autoConsolidateMinutes * 60000;
    let totalPending = 0;

    dispensers.forEach(d => {
      d.nozzles.forEach(n => {
        const trxs = n.pendingTransactions || [];
        trxs.forEach(t => {
          totalPending++;
          const cr = t.createdAt || now;
          const elapsed = now - cr;
          const left = thresholdMs - elapsed;
          if (left < minTimeLeftMs) {
            minTimeLeftMs = left;
            shortestTrxId = t.id;
          }
        });
      });
    });

    if (totalPending === 0) {
      return null;
    }

    const secLeft = Math.max(0, Math.ceil(minTimeLeftMs / 1000));
    return {
      shortestTrxId,
      secLeft,
      totalPending
    };
  };

  const pendingAutoConsolidationInfo = getMinPendingTransactionTimeLeft();

  return (
    <div className={`min-h-screen flex flex-col lg:flex-row select-none scale-100 ${getThemeClasses()}`} id="main-terminal-app-frame">

      {/* Sidebar element (hidden 100% on dashboard for edge-to-edge Orba Caja layout; opens as drawer in 1 click) */}
      {!(isOperatorMode && activeTab === 'dashboard') && (
        <Sidebar
          activeTab={activeTab}
          setActiveTab={setActiveTab}
          currentUser={currentUser}
          allUsers={users}
          onLogout={handleLogout}
          onQuickSwitchUser={handleQuickSwitchInitiate}
          can={can}
          alerts={alerts}
          hiddenDesktop={activeTab === 'dashboard'}
          drawerOpen={posSidebarOpen}
          onCloseDrawer={() => setPosSidebarOpen(false)}
        />
      )}

      <div className="flex-1 flex flex-col min-w-0 min-h-screen">
        {/* Primary Context Workspace container */}
        <main
          className={
            activeTab === 'dashboard'
              ? 'flex-1 p-0 overflow-hidden w-full bg-[#f4f6fb] flex flex-col'
              : 'flex-1 px-4 lg:px-6 py-6 overflow-y-auto w-full max-w-7xl mx-auto'
          }
          id="terminal-workspace-window"
        >
          {renderTabContent()}
        </main>

        {/* Footer element */}
        <Footer
          shiftId={shiftDetails.shiftId}
          shiftName={getShiftNameFromId(shiftDetails.shiftId, shiftBrackets)}
          isSimulating={isSimulating}
          setIsSimulating={setIsSimulating}
          onManualSync={handleManualSync}
          pendingAutoConsolidationInfo={pendingAutoConsolidationInfo}
          autoConsolidateMinutes={systemSettings.autoConsolidateMinutes}
          isApiOnline={isApiOnline}
          isPts2Online={isPts2Online}
          operatorMode={isOperatorMode}
        />
      </div>

      <QuickSwitchModal
        pendingSwitchUser={pendingSwitchUser}
        onClose={() => {
          setPendingSwitchUser(null);
          setQuickSwitchPin('');
          setQuickSwitchError('');
        }}
        onSwitchSuccess={(user) => {
          setUsers(prev => prev.map(u => u.id === user.id ? { ...u, must_change_pin: false } : u));
          setCurrentUser({ ...user, must_change_pin: false });
          setPendingSwitchUser(null);
          setQuickSwitchPin('');
          setQuickSwitchError('');
        }}
      />

      {currentUser.must_change_pin && (
        <ForceChangePinModal
          user={currentUser}
          onChanged={(updatedUser) => {
            setUsers(prev => prev.map(u => u.id === updatedUser.id ? { ...u, must_change_pin: false } : u));
            setCurrentUser({ ...updatedUser, must_change_pin: false });
          }}
          onLogout={handleLogout}
        />
      )}

      <NozzleTransactionsModal
        selectedNozzleForTrx={selectedNozzleForTrx}
        onClose={() => setSelectedNozzleForTrx(null)}
        dispensers={dispensers}
        prices={prices}
        unitMeasure={unitMeasure}
        currencySymbol={currencySymbol}
        shiftDetails={shiftDetails}
        currentUser={currentUser}
        onGenerateMockDispatch={handleGenerateMockDispatch}
        onProcessAllNozzleTrxs={handleProcessAllNozzleTrxs}
        onProcessSelectedNozzleTrxs={handleProcessSelectedNozzleTrxs}
        buildCombinedNozzleTransaction={buildCombinedNozzleTransaction}
        autoConsolidateEnabled={systemSettings.autoConsolidateEnabled}
        autoConsolidateMinutes={systemSettings.autoConsolidateMinutes}
        onOpenFiscalCheckout={(lines) => setFiscalCheckoutDraft({ lines })}
      />

      {fiscalCheckoutDraft && (() => {
        const inferredCountry: 'CR' | 'PE' = (systemSettings.stationCountry || '').toLowerCase().includes('per') ? 'PE' : 'CR';
        const effectiveBillingConfig: BillingConfig = billingConfig || {
          enabled: false,
          base_url: 'https://apifacturasbx.solucionesorba.com',
          api_key_masked: '',
          has_api_key: false,
          country_code: inferredCountry,
          es_prueba: true,
          default_serie: 'W01',
          currency: inferredCountry === 'PE' ? 'PEN' : 'CRC',
          auto_emit: true,
          auto_print: true,
          emitter_profile: null,
          sandbox_url: 'https://apifacturasbx.solucionesorba.com',
          prod_url: 'https://api.facturacionorba.com',
          fuel_mappings: [],
        };
        return (
          <FiscalCheckoutModal
            open={Boolean(fiscalCheckoutDraft)}
            config={effectiveBillingConfig}
            lines={fiscalCheckoutDraft.lines}
            initialDocType={fiscalCheckoutDraft.initialDocType}
            initialPaymentMethod={fiscalCheckoutDraft.initialPaymentMethod}
            promotionLabel={fiscalCheckoutDraft.promotionLabel}
            shiftId={shiftDetails.shiftId}
            cashierName={currentUser?.name}
            printStationId={getPrintStationId()}
            currencySymbol={currencySymbol}
            onClose={() => setFiscalCheckoutDraft(null)}
            onConfirmed={({ documentType, fiscalDoc }) => {
              setLastFiscalDoc(fiscalDoc);
              const groups = new Map<
                string,
                {
                  dispenserId: number;
                  fuelType: FuelType;
                  trxIds: string[];
                  fallbackLines: Array<{ id: string; volume: number; amount: number }>;
                }
              >();
              for (const line of fiscalCheckoutDraft.lines) {
                const key = `${line.pump_id}::${line.fuel_type}`;
                const g = groups.get(key) || {
                  dispenserId: line.pump_id,
                  fuelType: line.fuel_type as FuelType,
                  trxIds: [],
                  fallbackLines: [],
                };
                g.trxIds.push(line.trx_id);
                g.fallbackLines.push({ id: line.trx_id, volume: line.volume, amount: line.amount });
                groups.set(key, g);
              }
              const clientName = fiscalDoc.receiver?.rznSocial || fiscalDoc.receiver?.name;
              const clientRuc = fiscalDoc.receiver?.numDoc || fiscalDoc.receiver?.identification;
              const docNumber = fiscalDoc.consecutive || fiscalDoc.fiscal_key || undefined;
              const resolvedPaymentLabel = fiscalDoc.payment_label || undefined;
              const jobs: Promise<void>[] = [];
              groups.forEach((g) => {
                jobs.push(
                  processSelectedNozzleTrxsCore(
                    g.dispenserId,
                    g.fuelType,
                    g.trxIds,
                    documentType === '01' ? 'Factura' : 'Ticket',
                    clientName,
                    clientRuc,
                    docNumber,
                    resolvedPaymentLabel,
                    g.fallbackLines,
                  ).done
                );
              });
              void Promise.all(jobs).finally(() => {
                refreshPendingFromDb();
                if (shiftDetails.shiftId) reloadShiftTransactions(shiftDetails.shiftId);
              });
              fiscalCheckoutDraft.onDone?.();
            }}
          />
        );
      })()}

      <FiscalDocumentsModal
        open={showFiscalDocuments}
        onClose={() => setShowFiscalDocuments(false)}
        printStationId={getPrintStationId()}
      />

      <PreAuthDialog
        preauthorizingPumpId={preauthorizingPumpId}
        initialFuelType={preauthFuelGrade}
        dispensers={dispensers}
        prices={prices}
        unitMeasure={unitMeasure}
        currencySymbol={currencySymbol}
        onConfirm={({ pumpId, fuelType, mode, limitType, amount: valLimit }) => {
          if (isShiftClosing) {
            const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            const errorAlert: ShiftAlert = {
              id: `AL-SH-PREAUTH-ERR-${Math.random()}`,
              dateTime: `Hoy ${timeStr}`,
              pumpName: 'Pistas',
              volume: '—',
              amount: '—',
              paymentType: 'System',
              message: '🚫 Bloqueo de Cierre: No se permiten nuevas pre-autorizaciones durante el proceso de cierre de turno.',
              isCustomNote: true,
            };
            setAlerts(prev => [errorAlert, ...prev]);
            return;
          }

          const nozzleNumber = resolveNozzleForPump(pumpId, fuelType);
          const auth: PendingPtsAuth = {
            nozzle: nozzleNumber,
            fuelType,
            mode: mode === 'Full' ? 'full' : 'limit',
            limitType: mode === 'Limit' ? limitType : undefined,
            dose: mode === 'Limit' && valLimit !== undefined ? (limitType === 'Volume' ? displayToLiters(valLimit, unitMeasure) : valLimit) : undefined,
            shiftId: shiftDetails.shiftId,
          };
          const sent = authorizePtsNow(pumpId, auth);
          if (!sent) return;

          setDispensers(prev => prev.map(d => {
            if (d.id === pumpId) {
              return {
                ...d,
                nozzles: d.nozzles.map(n => {
                  if (n.fuelType === fuelType) {
                    return {
                      ...n,
                      status: 'Prepaid',
                      limitAmount: mode === 'Limit' ? valLimit : undefined,
                      isPostpaid: mode === 'Full',
                      currentAmount: 0.0,
                      currentVolume: 0.0,
                      progressPercent: 0,
                    };
                  }
                  return n;
                }),
              };
            }
            return d;
          }));

          const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          const getModeLabel = () => {
            if (mode === 'Limit') {
              return limitType === 'Amount'
                ? `Prepago ${currencySymbol}${valLimit?.toFixed(2)}`
                : `Prepago ${valLimit?.toFixed(2)} ${unitMeasure === 'Galones' ? 'Gal' : 'L'}`;
            }
            return 'Tanque Lleno';
          };

          const authNote: ShiftAlert = {
            id: `AL-AUTH-${Math.random()}`,
            dateTime: `Hoy ${timeStr}`,
            pumpName: `Cara ${pumpId} (${fuelType})`,
            volume: mode === 'Limit' && limitType === 'Volume' && valLimit ? `${valLimit.toFixed(3)} ${unitMeasure === 'Galones' ? 'Gal' : 'L'}` : '0.000 Gal',
            amount: mode === 'Full' ? 'Tanque Lleno' : (mode === 'Limit' && limitType === 'Amount' && valLimit ? `${currencySymbol}${valLimit.toFixed(2)}` : 'S/L'),
            paymentType: mode === 'Full' ? 'Postpago' : 'Pre-auth',
            message: `Cara ${pumpId}: ${getModeLabel()} enviado al PTS-2 — levante la manguera de ${fuelType} para surtir`,
            isCustomNote: true,
          };
          setAlerts(prev => [authNote, ...prev]);
          setPreauthorizingPumpId(null);
        }}
        onCancel={() => setPreauthorizingPumpId(null)}
      />

      <PumpConfigWizard
        isOpen={isAddCaraModalOpen}
        currencySymbol={currencySymbol}
        existingPumpIds={dispensers.map(d => d.id)}
        nextPumpId={Array.from({ length: MAX_DISPENSER_COUNT }, (_, index) => index + 1)
          .find(id => !dispensers.some(d => d.id === id)) ?? MAX_DISPENSER_COUNT}
        onSuccess={({ id, name, nozzles }) => {
          if (dispensers.length >= MAX_DISPENSER_COUNT || dispensers.some(d => d.id === id)) {
            setAlerts(prev => [{
              id: `AL-ADD-LIMIT-${Math.random()}`,
              dateTime: 'Ahora',
              pumpName: 'Configuración',
              volume: '—',
              amount: '—',
              paymentType: 'System',
              message: `No se pudo agregar la cara: ya existen ${dispensers.length} caras o el ID ${id} está duplicado.`,
              isCustomNote: true,
            }, ...prev]);
            return;
          }
          const newDispenser: DispenserState = {
            id,
            name,
            nozzles: nozzles.map((n) => idleNozzle(mapNameToFuelType(n.fuelType || n.name, n.fuelGradeId))),
          };
          setDispensers(prev => [...prev, newDispenser]);
          setPumpConfigLoaded(true);

          const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          const alertNote: ShiftAlert = {
            id: `AL-ADD-${Math.random()}`,
            dateTime: `Hoy ${timeStr}`,
            pumpName: name,
            volume: '—',
            amount: '—',
            paymentType: 'System',
            message: `NUEVO DISPENSADOR INSTALADO: Se ha habilitado ${name} con ${newDispenser.nozzles.length} mangueras configuradas en el PTS-2.`,
            isCustomNote: true,
          };
          setAlerts(prev => [alertNote, ...prev]);
          setIsAddCaraModalOpen(false);
        }}
        onCancel={() => setIsAddCaraModalOpen(false)}
      />

      <ShiftCloseConfirmModal
        show={showShiftCloseConfirm}
        shiftDetails={shiftDetails}
        transactions={transactions}
        dispensers={dispensers}
        currencySymbol={currencySymbol}
        unitMeasure={unitMeasure}
        onConfirm={(mechCounters) => {
          setShowShiftCloseConfirm(false);
          handleCloseShift({}, mechCounters);
        }}
        onCancel={() => setShowShiftCloseConfirm(false)}
      />

      {showBlockAllConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
          id="block-all-confirm-modal"
          onClick={() => setShowBlockAllConfirm(false)}
        >
          <div
            className="bg-[#191c1e] text-white rounded-xl shadow-2xl max-w-sm w-full overflow-hidden border border-slate-800"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-5 space-y-3">
              <div className="flex items-center gap-2">
                <Lock className="w-5 h-5 text-amber-400 shrink-0" />
                <h3 className="font-sans font-bold text-base text-white">
                  {dispensers.length > 0 && dispensers.every(d => d.isBlocked) ? 'Desbloquear todas las caras' : 'Bloquear todas las caras'}
                </h3>
              </div>
              <p className="text-xs text-slate-400">
                {dispensers.length > 0 && dispensers.every(d => d.isBlocked)
                  ? '¿Confirmas desbloquear todas las caras?'
                  : '¿Confirmas bloquear todas las caras? Ninguna podrá despachar hasta que las desbloquees.'}
              </p>
            </div>
            <div className="bg-slate-900/60 p-4 border-t border-slate-800 flex justify-between gap-3 text-xs font-sans">
              <button
                type="button"
                onClick={() => setShowBlockAllConfirm(false)}
                className="flex-1 bg-slate-800 hover:bg-slate-700 font-semibold text-slate-300 py-2 rounded text-center cursor-pointer transition-colors"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => {
                  handleToggleBlockAllDispensers();
                  setShowBlockAllConfirm(false);
                }}
                className="flex-1 bg-amber-700 hover:bg-amber-600 text-white font-bold py-2 rounded text-center cursor-pointer transition-all border border-amber-600 shadow"
              >
                Confirmar
              </button>
            </div>
          </div>
        </div>
      )}

      <PumpCountersModal
        show={showPumpCounters}
        dispensers={dispensers}
        unitMeasure={unitMeasure}
        currencySymbol={currencySymbol}
        onClose={() => setShowPumpCounters(false)}
      />

      <ShiftReceiptModal
        show={showShiftReceipt}
        shiftDetails={receiptShiftDetails || shiftDetails}
        transactions={receiptTransactions.length > 0 ? receiptTransactions : transactions}
        dispensers={dispensers}
        unitMeasure={unitMeasure}
        currencySymbol={currencySymbol}
        pendingMeters={pendingMeters}
        onClose={() => {
          setShowShiftReceipt(false);
          setReceiptShiftDetails(null);
          setReceiptTransactions([]);
        }}
      />

    </div>
  );
}
