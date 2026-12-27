/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ArrowRightLeft,
  Banknote,
  Car,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  CreditCard,
  FileText,
  Fuel,
  Loader2,
  Lock,
  LogOut,
  Menu,
  MinusCircle,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
  Trash2,
  Unlock,
  UserPlus,
  X,
  Zap,
} from 'lucide-react';
import { api, printFiscalReceiptWindow } from '../api';
import { PAYMENT_METHODS_UPDATED_EVENT } from '../api/client';
import type { BillingConfig, FiscalDocumentRecord, FleetCardRecord, PosPaymentMethodConfig } from '../api/types';
import type { DispenserState, FuelType, NozzleTransaction, Transaction } from '../types';
import { CrLocationSelect } from './CrLocationSelect';
import { useCrLocations } from '../hooks/useCrLocations';

/**
 * Punto de venta GasNova · Caja — estética y flujo calcados de Facturación Orba · Caja:
 *   Toolbar blanco superior + 3 columnas (MENÚ | SURTIDORES | ORDEN).
 *   Permite agregar despachos en 1 toque, adjuntar cliente, elegir TE/BV o FE,
 *   medio de pago, vuelto en efectivo y emitir comprobante fiscal directo (CR/PE).
 */

const FUEL_META: Record<FuelType, { short: string; code: string; dot: string }> = {
  'Regular Unleaded': { short: 'Regular', code: 'RG', dot: 'bg-blue-500' },
  'Premium Unleaded': { short: 'Súper', code: 'SP', dot: 'bg-amber-400' },
  Diesel: { short: 'Diésel', code: 'DS', dot: 'bg-emerald-500' },
  Kerosene: { short: 'Queroseno', code: 'KR', dot: 'bg-purple-500' },
  LPG: { short: 'GLP', code: 'GL', dot: 'bg-rose-500' },
};

const FUEL_LABEL = (ft: FuelType) => FUEL_META[ft]?.short || ft;
const NOZZLE_DOT = (ft: FuelType) => FUEL_META[ft]?.dot || 'bg-slate-400';

const STATUS_DOT: Record<string, string> = {
  Dispensing: 'bg-emerald-200',
  Fueling: 'bg-emerald-200',
  Ready: 'bg-amber-900',
  Prepaid: 'bg-amber-500',
  Authorized: 'bg-amber-500',
  Unpaid: 'bg-rose-500',
  EndOfTransaction: 'bg-rose-500',
  Blocked: 'bg-red-200',
  Offline: 'bg-slate-400',
  Idle: 'bg-slate-400',
};

const STATUS_LABEL: Record<string, string> = {
  Dispensing: 'Despachando',
  Fueling: 'Despachando',
  Ready: 'Manguera arriba',
  Prepaid: 'Autorizada',
  Authorized: 'Autorizada',
  Unpaid: 'Por cobrar',
  EndOfTransaction: 'Por cobrar',
  Blocked: 'Bloqueada',
  Offline: 'Sin señal',
  Idle: 'Libre',
};

const STATUS_CARD: Record<string, { cardBg: string; border: string; headerBg: string; headerBorder: string; titleText: string; badge: string }> = {
  Dispensing: {
    cardBg: 'bg-emerald-600',
    border: 'border-emerald-700',
    headerBg: 'bg-emerald-700/55',
    headerBorder: 'border-emerald-500/50',
    titleText: 'text-white',
    badge: 'text-white',
  },
  Fueling: {
    cardBg: 'bg-emerald-600',
    border: 'border-emerald-700',
    headerBg: 'bg-emerald-700/55',
    headerBorder: 'border-emerald-500/50',
    titleText: 'text-white',
    badge: 'text-white',
  },
  Ready: {
    cardBg: 'bg-amber-400',
    border: 'border-amber-500',
    headerBg: 'bg-amber-500/40',
    headerBorder: 'border-amber-600/25',
    titleText: 'text-slate-950',
    badge: 'text-slate-950',
  },
  Prepaid: {
    cardBg: 'bg-amber-50',
    border: 'border-amber-400',
    headerBg: 'bg-amber-100/70',
    headerBorder: 'border-amber-200',
    titleText: 'text-slate-900',
    badge: 'text-amber-800',
  },
  Authorized: {
    cardBg: 'bg-amber-50',
    border: 'border-amber-400',
    headerBg: 'bg-amber-100/70',
    headerBorder: 'border-amber-200',
    titleText: 'text-slate-900',
    badge: 'text-amber-800',
  },
  Unpaid: {
    cardBg: 'bg-white',
    border: 'border-rose-400',
    headerBg: 'bg-rose-50',
    headerBorder: 'border-slate-100',
    titleText: 'text-slate-900',
    badge: 'text-rose-700',
  },
  EndOfTransaction: {
    cardBg: 'bg-white',
    border: 'border-rose-400',
    headerBg: 'bg-rose-50',
    headerBorder: 'border-slate-100',
    titleText: 'text-slate-900',
    badge: 'text-rose-700',
  },
  Blocked: {
    cardBg: 'bg-red-600',
    border: 'border-red-700',
    headerBg: 'bg-red-700/65',
    headerBorder: 'border-red-500/50',
    titleText: 'text-white',
    badge: 'text-white',
  },
  Offline: {
    cardBg: 'bg-slate-100',
    border: 'border-slate-300',
    headerBg: 'bg-slate-200/70',
    headerBorder: 'border-slate-200',
    titleText: 'text-slate-700',
    badge: 'text-slate-600',
  },
  Idle: {
    cardBg: 'bg-white',
    border: 'border-slate-200',
    headerBg: 'bg-slate-50/80',
    headerBorder: 'border-slate-100',
    titleText: 'text-slate-900',
    badge: 'text-slate-600',
  },
};

const FISCAL_STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  accepted: { label: 'Aceptado', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  accepted_with_observations: { label: 'Aceptado c/ obs.', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  sent: { label: 'Enviado', cls: 'bg-blue-50 text-blue-700 border-blue-200' },
  contingency_retry: { label: 'Pendiente offline', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  rejected: { label: 'Rechazado', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
  voided: { label: 'Anulado (NC)', cls: 'bg-slate-100 text-slate-600 border-slate-200' },
};

const CR_ID_TYPES = [
  { code: '01', label: 'Cédula Física (9 díg.)' },
  { code: '02', label: 'Cédula Jurídica (10 díg.)' },
  { code: '03', label: 'DIMEX (11-12 díg.)' },
  { code: '04', label: 'NITE (10 díg.)' },
];

const PE_ID_TYPES = [
  { code: '6', label: 'RUC (11 díg.)' },
  { code: '1', label: 'DNI (8 díg.)' },
  { code: '4', label: 'Carnet de Extranjería' },
  { code: '7', label: 'Pasaporte' },
];

function inferCrIdType(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10) return '02';
  if (digits.length === 11 || digits.length === 12) return '03';
  return '01';
}

const isDispensingStatus = (status: string) => status === 'Dispensing' || status === 'Fueling';

const formatAgeMinutes = (createdAt: number | undefined, nowMs: number): { label: string; minutes: number } => {
  if (!createdAt || !Number.isFinite(createdAt)) return { label: 'ahora', minutes: 0 };
  const diffSec = Math.max(0, Math.floor((nowMs - createdAt) / 1000));
  const mins = Math.floor(diffSec / 60);
  if (mins < 1) return { label: `${diffSec}s`, minutes: 0 };
  if (mins < 60) return { label: `${mins}m`, minutes: mins };
  const hrs = Math.floor(mins / 60);
  return { label: `${hrs}h ${mins % 60}m`, minutes: mins };
};

interface SaleLine extends NozzleTransaction {
  dispenserId: number;
  fuelType: FuelType;
}

interface AttachedCustomer {
  identification_type: string;
  identification: string;
  name: string;
  email: string;
  phone: string;
  address: string;
  province: string;
  canton: string;
  district: string;
  otras_senas: string;
  activity_code: string;
  activities: Array<{ code: string; name: string }>;
}

const EMPTY_CUSTOMER: AttachedCustomer = {
  identification_type: '01',
  identification: '',
  name: '',
  email: '',
  phone: '',
  address: '',
  province: '',
  canton: '',
  district: '',
  otras_senas: '',
  activity_code: '',
  activities: [],
};

const FALLBACK_POS_PAYMENT_METHODS: PosPaymentMethodConfig[] = [
  {
    id: 'pm-card',
    name: 'Tarjeta',
    short_label: 'TARJETA',
    hacienda_code: '02',
    sunat_code: '006',
    category: 'card',
    enabled: true,
    is_default: true,
    sort_order: 0,
  },
  {
    id: 'pm-cash',
    name: 'Efectivo',
    short_label: 'EFECTIVO',
    hacienda_code: '01',
    sunat_code: '008',
    category: 'cash',
    enabled: true,
    is_default: false,
    sort_order: 1,
  },
  {
    id: 'pm-sinpe',
    name: 'SINPE Móvil',
    short_label: 'SINPE',
    hacienda_code: '06',
    sunat_code: '999',
    category: 'transfer',
    enabled: true,
    is_default: false,
    sort_order: 2,
  },
];

type MenuFilter = 'all' | 'pending' | 'active' | 'history';

interface PosDashboardViewProps {
  dispensers: DispenserState[];
  currencySymbol: string;
  unitMeasure?: 'Galones' | 'Litros';
  searchQuery?: string;
  activePrices: { [key in FuelType]: number };
  onCollectSelected: (dispenserId: number, fuelType: FuelType, trxIds: string[]) => void;
  onCollectLines?: (
    lines: Array<{
      trx_id: string;
      pump_id: number;
      pump_name: string;
      fuel_type: FuelType;
      volume: number;
      amount: number;
    }>,
    onDone: () => void,
    opts?: { docType?: '01' | '03'; paymentMethod?: string; promotionLabel?: string },
  ) => void;
  onOrderEmitted?: (result: {
    lines: Array<{
      trx_id: string;
      pump_id: number;
      pump_name: string;
      fuel_type: FuelType;
      volume: number;
      amount: number;
    }>;
    documentType: '01' | '03';
    paymentLabel: string;
    fiscalDoc: FiscalDocumentRecord;
    contingency: boolean;
  }) => void | Promise<void>;
  completedTransactions: Transaction[];
  onPreAuthorize?: (dispenserId: number, fuelType: FuelType) => void;
  onQuickAuthorize?: (dispenserId: number, fuelType: FuelType) => void;
  preAuthAvailable?: boolean;
  onToggleBlock?: (dispenserId: number) => void;
  onEmergencyStop?: (dispenserId: number, fuelType: FuelType) => void;
  onOpenFiscalDocuments?: () => void;
  onToggleSidebar?: () => void;
  onReprintLast?: () => void | Promise<void>;
  lastReceiptLabel?: string;
  operatorMode?: boolean;
  canCollect?: boolean;
  canViewHistory?: boolean;
  canIssueInvoice?: boolean;
  canReprint?: boolean;
  canCloseShift?: boolean;
  onOpenShiftClose?: () => void;
  onLogout?: () => void;
  isPts2Online?: boolean;
  isSimulating?: boolean;
  autoAuthorizeMode?: boolean;
  billingStatus?: { enabled: boolean; countryCode: 'CR' | 'PE'; esPrueba: boolean };
  billingConfig?: BillingConfig | null;
  shiftId?: string;
  cashierName?: string;
  printStationId?: string | null;
  shiftSalesTotal?: number;
}

export default function PosDashboardView({
  dispensers,
  currencySymbol,
  unitMeasure = 'Litros',
  searchQuery = '',
  activePrices,
  onCollectSelected,
  onCollectLines,
  onOrderEmitted,
  completedTransactions,
  onPreAuthorize,
  onQuickAuthorize,
  preAuthAvailable = true,
  onToggleBlock,
  onEmergencyStop,
  onOpenFiscalDocuments,
  onToggleSidebar,
  onReprintLast,
  lastReceiptLabel,
  operatorMode = false,
  canCollect = true,
  canViewHistory = true,
  canIssueInvoice = true,
  canReprint = true,
  canCloseShift = false,
  onOpenShiftClose,
  onLogout,
  isPts2Online = false,
  isSimulating = false,
  billingStatus,
  billingConfig,
  shiftId,
  cashierName,
  printStationId,
  shiftSalesTotal = 0,
}: PosDashboardViewProps) {
  const [menuFilter, setMenuFilter] = useState<MenuFilter>('all');
  const [localSearch, setLocalSearch] = useState('');
  const [selectedSaleIds, setSelectedSaleIds] = useState<string[]>([]);
  const [selectedOrderIdx, setSelectedOrderIdx] = useState<number | null>(null);
  const [quickAddPump, setQuickAddPump] = useState('');

  // Documento, cliente y pago dentro de ORDEN
  const countryCode: 'CR' | 'PE' =
    billingConfig?.emitter_profile?.tenant?.country_code === 'PE' ||
    billingConfig?.country_code === 'PE' ||
    billingStatus?.countryCode === 'PE'
      ? 'PE'
      : 'CR';
  const isPe = countryCode === 'PE';
  const { parseCrAddressText } = useCrLocations(!isPe);
  const orbaReady = Boolean(
    billingConfig ? (billingConfig.enabled && billingConfig.has_api_key) : billingStatus?.enabled,
  );
  const effectiveCurrency = isPe ? 'PEN' : 'CRC';
  const displayCur = isPe ? 'S/' : (currencySymbol || '₡');
  const curUnit = unitMeasure === 'Galones' ? 'gal' : 'L';
  const docCodeReceipt = isPe ? 'BV' : 'TE';

  const [docType, setDocType] = useState<'03' | '01'>('03');
  const [posPaymentMethods, setPosPaymentMethods] = useState<PosPaymentMethodConfig[]>(FALLBACK_POS_PAYMENT_METHODS);
  const [selectedPaymentId, setSelectedPaymentId] = useState<string>('pm-card');
  const [conditionOfSale, setConditionOfSale] = useState<'01' | '02'>('01');

  useEffect(() => {
    const loadPaymentMethods = () => {
      void api.getFiscalPaymentMethods().then(res => {
        if (res.ok && Array.isArray(res.data) && res.data.length > 0) {
          setPosPaymentMethods(res.data);
        }
      });
    };
    loadPaymentMethods();
    const onUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<PosPaymentMethodConfig[]>).detail;
      if (Array.isArray(detail) && detail.length > 0) {
        setPosPaymentMethods(detail);
      } else {
        loadPaymentMethods();
      }
    };
    window.addEventListener(PAYMENT_METHODS_UPDATED_EVENT, onUpdated);
    return () => window.removeEventListener(PAYMENT_METHODS_UPDATED_EVENT, onUpdated);
  }, []);

  const activePaymentMethods = useMemo(
    () =>
      posPaymentMethods
        .filter(m => m.enabled)
        .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0)),
    [posPaymentMethods],
  );

  useEffect(() => {
    if (activePaymentMethods.length === 0) return;
    if (!activePaymentMethods.some(m => m.id === selectedPaymentId)) {
      const preferred = activePaymentMethods.find(m => m.is_default) || activePaymentMethods[0];
      setSelectedPaymentId(preferred.id);
    }
  }, [activePaymentMethods, selectedPaymentId]);

  const selectedPaymentObj =
    activePaymentMethods.find(m => m.id === selectedPaymentId) ||
    activePaymentMethods.find(m => m.is_default) ||
    activePaymentMethods[0] ||
    FALLBACK_POS_PAYMENT_METHODS[0];
  const paymentMethod = isPe ? selectedPaymentObj.sunat_code : selectedPaymentObj.hacienda_code;
  const paymentLabel = selectedPaymentObj.name;
  const isCashPayment =
    selectedPaymentObj.category === 'cash' ||
    paymentMethod === '01' ||
    paymentMethod === '008' ||
    paymentMethod === '009';
  const [creditDays, setCreditDays] = useState(15);
  const [vehiclePlate, setVehiclePlate] = useState('');
  const [orderNotes, setOrderNotes] = useState('');
  const [orderExtraFields, setOrderExtraFields] = useState<Array<{ id: string; label: string; value: string }>>([]);
  const [showObservationsBox, setShowObservationsBox] = useState(false);
  const [cashReceived, setCashReceived] = useState('');
  const [checkoutModalOpen, setCheckoutModalOpen] = useState(false);
  const [detailsExpanded, setDetailsExpanded] = useState(false);

  // Tarjeta de flota / fidelidad (opcional) en el modal de cobro
  const [fleetQuery, setFleetQuery] = useState('');
  const [fleetMatches, setFleetMatches] = useState<FleetCardRecord[]>([]);
  const [fleetSearching, setFleetSearching] = useState(false);
  const [selectedFleetCard, setSelectedFleetCard] = useState<FleetCardRecord | null>(null);
  const [useFleetCardPayment, setUseFleetCardPayment] = useState(false);
  const [fleetOdometer, setFleetOdometer] = useState('');
  const [fleetLookupError, setFleetLookupError] = useState<string | null>(null);

  // Cliente adjunto & modal
  const [attachedCustomer, setAttachedCustomer] = useState<AttachedCustomer | null>(null);
  const [customerModalOpen, setCustomerModalOpen] = useState(false);
  const [draftCustomer, setDraftCustomer] = useState<AttachedCustomer>(EMPTY_CUSTOMER);
  const [lookingUpCustomer, setLookingUpCustomer] = useState(false);
  const [customerError, setCustomerError] = useState<string | null>(null);

  // Emisión & modales
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [emittedDoc, setEmittedDoc] = useState<{
    doc: FiscalDocumentRecord;
    contingency: boolean;
    localOnly: boolean;
    printOk: boolean | null;
    printMsg?: string;
  } | null>(null);

  const [historyTab, setHistoryTab] = useState<'invoices' | 'sales'>('invoices');
  const [historySearch, setHistorySearch] = useState('');
  const [historyDateFrom, setHistoryDateFrom] = useState('');
  const [historyDateTo, setHistoryDateTo] = useState('');
  const [fiscalDocs, setFiscalDocs] = useState<FiscalDocumentRecord[]>([]);
  const [loadingFiscalDocs, setLoadingFiscalDocs] = useState(false);
  const [fiscalDocBusyId, setFiscalDocBusyId] = useState<number | null>(null);
  const [fiscalDocNotice, setFiscalDocNotice] = useState<string | null>(null);

  // Conversión de Tiquete/Boleta (03) a Factura Electrónica (01)
  const [convertDoc, setConvertDoc] = useState<FiscalDocumentRecord | null>(null);
  const [convertCustomer, setConvertCustomer] = useState<AttachedCustomer>(EMPTY_CUSTOMER);
  const [convertPlate, setConvertPlate] = useState('');
  const [convertLookingUp, setConvertLookingUp] = useState(false);
  const [convertSubmitting, setConvertSubmitting] = useState(false);
  const [convertError, setConvertError] = useState<string | null>(null);

  const [salesModalPumpId, setSalesModalPumpId] = useState<number | null>(null);
  const [salesModalFuelFilter, setSalesModalFuelFilter] = useState<'all' | FuelType>('all');
  const [stopConfirm, setStopConfirm] = useState<{ dispenserId: number; fuelType: FuelType } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 15000);
    return () => window.clearInterval(id);
  }, []);

  const loadFiscalDocs = useCallback(async () => {
    setLoadingFiscalDocs(true);
    try {
      const res = await api.listFiscalDocuments({ limit: 200 });
      if (res.ok && res.data) {
        setFiscalDocs(res.data);
      }
    } finally {
      setLoadingFiscalDocs(false);
    }
  }, []);

  useEffect(() => {
    void loadFiscalDocs();
  }, [loadFiscalDocs]);

  useEffect(() => {
    if (menuFilter === 'history') {
      void loadFiscalDocs();
    }
  }, [menuFilter, loadFiscalDocs]);

  const dispenserPendingLines = (d: DispenserState): SaleLine[] =>
    d.nozzles
      .flatMap(n => (n.pendingTransactions || []).map(t => ({ ...t, dispenserId: d.id, fuelType: n.fuelType })))
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

  const dispenserStatus = (d: DispenserState): string => {
    if (d.isBlocked) return 'Blocked';
    const priority = ['Dispensing', 'Fueling', 'Ready', 'Prepaid', 'Authorized', 'Unpaid', 'EndOfTransaction', 'Offline'];
    for (const st of priority) {
      if (d.nozzles.some(n => n.status === st)) return st;
    }
    if (d.nozzles.some(n => (n.pendingTransactions?.length || 0) > 0)) return 'Unpaid';
    return 'Idle';
  };

  const pendingAll: SaleLine[] = useMemo(() => {
    const rows = dispensers.flatMap(d =>
      d.nozzles.flatMap(n =>
        (n.pendingTransactions || []).map(t => ({ ...t, dispenserId: d.id, fuelType: n.fuelType })),
      ),
    );
    return rows.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  }, [dispensers]);

  // Limpiar automáticamente IDs que ya fueron cobrados fuera de esta vista
  useEffect(() => {
    const validIds = new Set(pendingAll.map(p => p.id));
    setSelectedSaleIds(prev => {
      const next = prev.filter(id => validIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [pendingAll]);

  const orderLines: SaleLine[] = useMemo(() => {
    const byId = new Map(pendingAll.map(p => [p.id, p]));
    return selectedSaleIds.map(id => byId.get(id)).filter((x): x is SaleLine => Boolean(x));
  }, [pendingAll, selectedSaleIds]);

  const orderIdSet = useMemo(() => new Set(selectedSaleIds), [selectedSaleIds]);

  const orderTotal = useMemo(() => orderLines.reduce((acc, l) => acc + l.amount, 0), [orderLines]);
  const orderVolume = useMemo(() => orderLines.reduce((acc, l) => acc + l.volume, 0), [orderLines]);
  const distinctPumpsInOrder = useMemo(() => new Set(orderLines.map(l => l.dispenserId)).size, [orderLines]);
  const orderDispensedSummary = useMemo(() => {
    const stamps = orderLines
      .map(l => (l.dateTime || '').trim())
      .filter(s => s && s !== 'N/A');
    if (stamps.length === 0) return '';
    const unique = Array.from(new Set(stamps));
    if (unique.length === 1) return unique[0];
    return `${unique[0]} a ${unique[unique.length - 1]}`;
  }, [orderLines]);

  const taxPreview = useMemo(() => {
    if (isPe) {
      const gravado = orderTotal / 1.18;
      const igv = orderTotal - gravado;
      return { base: gravado, tax: igv };
    }
    return { base: orderTotal, tax: 0 };
  }, [isPe, orderTotal]);

  const cashReceivedNum = parseFloat(cashReceived);
  const hasCashInput = isCashPayment && cashReceived.trim() !== '' && Number.isFinite(cashReceivedNum);
  const changeDue = hasCashInput ? Math.max(0, cashReceivedNum - orderTotal) : 0;
  const missingCash = hasCashInput && cashReceivedNum < orderTotal ? orderTotal - cashReceivedNum : 0;

  const quickCashBills = isPe
    ? [20, 50, 100, 200]
    : displayCur.includes('₡')
      ? [5000, 10000, 20000, 50000]
      : [10, 20, 50, 100];

  const pendingPumpCount = useMemo(
    () => dispensers.filter(d => d.nozzles.some(n => (n.pendingTransactions?.length || 0) > 0)).length,
    [dispensers],
  );

  const activePumpCount = useMemo(
    () => dispensers.filter(d => {
      const st = dispenserStatus(d);
      return isDispensingStatus(st) || st === 'Ready';
    }).length,
    [dispensers],
  );

  const combinedSearch = (localSearch || searchQuery || '').trim().toLowerCase();

  const filtered = useMemo(() => {
    return dispensers.filter(d => {
      const st = dispenserStatus(d);
      const hasPending = d.nozzles.some(n => (n.pendingTransactions?.length || 0) > 0);
      if (menuFilter === 'pending' && !hasPending) return false;
      if (menuFilter === 'active' && !isDispensingStatus(st) && st !== 'Ready') return false;
      if (!combinedSearch) return true;
      return (
        `cara ${d.id} ${d.name}`.toLowerCase().includes(combinedSearch) ||
        d.nozzles.some(n =>
          `${n.fuelType} ${FUEL_LABEL(n.fuelType)} ${n.status} ${STATUS_LABEL[n.status] || ''}`.toLowerCase().includes(combinedSearch),
        )
      );
    });
  }, [dispensers, menuFilter, combinedSearch]);

  const activeMenuLabel = useMemo(() => {
    if (menuFilter === 'all') return 'TODOS LOS SURTIDORES';
    if (menuFilter === 'pending') return 'POR COBRAR';
    if (menuFilter === 'active') return 'ACTIVOS EN PISTA';
    if (menuFilter === 'history') return 'HISTORIAL DE VENTAS';
    return 'SURTIDORES';
  }, [menuFilter]);

  const history: Transaction[] = useMemo(
    () => [...completedTransactions].sort((a, b) => (b.dateTime || '').localeCompare(a.dateTime || '')),
    [completedTransactions],
  );

  const filteredHistory: Transaction[] = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return history.filter(t => {
      const dateOnly = t.dateTime.slice(0, 10);
      if (historyDateFrom && dateOnly < historyDateFrom) return false;
      if (historyDateTo && dateOnly > historyDateTo) return false;
      if (!q) return true;
      return (
        (t.pumpName || `Cara ${t.pumpId}`).toLowerCase().includes(q) ||
        FUEL_LABEL(t.fuelType).toLowerCase().includes(q) ||
        (t.paymentType || '').toLowerCase().includes(q) ||
        (t.shiftId || shiftId || '').toLowerCase().includes(q) ||
        t.dateTime.toLowerCase().includes(q) ||
        t.amount.toFixed(2).includes(q)
      );
    });
  }, [history, historySearch, historyDateFrom, historyDateTo, shiftId]);

  // Acciones de la orden
  const toggleSaleInOrder = (id: string) => {
    setOrderError(null);
    setSelectedSaleIds(prev => {
      if (prev.includes(id)) {
        setSelectedOrderIdx(null);
        return prev.filter(x => x !== id);
      }
      return [...prev, id];
    });
  };

  const togglePumpPendingInOrder = (pumpLines: SaleLine[]) => {
    setOrderError(null);
    const ids = pumpLines.map(l => l.id);
    const allInOrder = ids.length > 0 && ids.every(id => orderIdSet.has(id));
    setSelectedSaleIds(prev => {
      if (allInOrder) {
        setSelectedOrderIdx(null);
        return prev.filter(id => !ids.includes(id));
      }
      const next = [...prev];
      ids.forEach(id => {
        if (!next.includes(id)) next.push(id);
      });
      return next;
    });
  };

  const addAllPendingToOrder = () => {
    setOrderError(null);
    setSelectedSaleIds(pendingAll.map(p => p.id));
  };

  const removeSelectedOrderLine = () => {
    if (selectedOrderIdx === null) return;
    const target = orderLines[selectedOrderIdx];
    if (!target) return;
    setSelectedSaleIds(prev => prev.filter(id => id !== target.id));
    setSelectedOrderIdx(null);
  };

  const clearOrder = () => {
    setSelectedSaleIds([]);
    setSelectedOrderIdx(null);
    setCashReceived('');
    setOrderNotes('');
    setOrderExtraFields([]);
    setShowObservationsBox(false);
    setOrderError(null);
  };

  const EXTRA_FIELD_PRESETS = ['Placa', 'Kilometraje', 'Orden de compra', 'Chofer', 'Unidad / Flota'];

  const addExtraFieldRow = (presetLabel = '') => {
    setOrderExtraFields(prev => {
      if (prev.length >= 12) return prev;
      return [
        ...prev,
        { id: `ef-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, label: presetLabel, value: '' },
      ];
    });
    setShowObservationsBox(true);
  };

  const updateExtraFieldRow = (id: string, field: 'label' | 'value', val: string) => {
    setOrderExtraFields(prev => prev.map(row => (row.id === id ? { ...row, [field]: val } : row)));
  };

  const removeExtraFieldRow = (id: string) => {
    setOrderExtraFields(prev => prev.filter(row => row.id !== id));
  };

  const validExtraFields = useMemo(
    () =>
      orderExtraFields
        .map(f => ({ label: f.label.trim().slice(0, 60), value: f.value.trim().slice(0, 200) }))
        .filter(f => f.label && f.value),
    [orderExtraFields],
  );

  const observationsPreview = useMemo(() => {
    const parts: string[] = [];
    for (const ef of validExtraFields) {
      parts.push(`${ef.label}: ${ef.value}`);
    }
    const cleanNote = orderNotes.trim();
    if (cleanNote) parts.push(cleanNote);
    return parts.join(' | ').slice(0, 500);
  }, [validExtraFields, orderNotes]);

  const handleQuickAddByPump = () => {
    setOrderError(null);
    const raw = quickAddPump.trim();
    if (!raw) {
      const oldest = pendingAll.find(p => !orderIdSet.has(p.id));
      if (!oldest) {
        setOrderError('No hay más despachos pendientes para agregar.');
        return;
      }
      setSelectedSaleIds(prev => [...prev, oldest.id]);
      return;
    }
    const pumpNum = Number(raw.replace(/\D/g, ''));
    if (!Number.isFinite(pumpNum) || pumpNum <= 0) {
      setOrderError('Ingresa un número de cara válido (ej. 1).');
      return;
    }
    const match = pendingAll.find(p => p.dispenserId === pumpNum && !orderIdSet.has(p.id));
    if (!match) {
      setOrderError(`No hay despachos pendientes sin agregar en Cara ${pumpNum}.`);
      return;
    }
    setSelectedSaleIds(prev => [...prev, match.id]);
    setQuickAddPump('');
  };

  // Modal de cliente
  const openCustomerModal = () => {
    setCustomerError(null);
    setDraftCustomer(
      attachedCustomer
        ? { ...attachedCustomer }
        : {
            ...EMPTY_CUSTOMER,
            identification_type: isPe ? (docType === '01' ? '6' : '1') : '01',
          },
    );
    setCustomerModalOpen(true);
  };

  const handleLookupCustomer = async () => {
    const clean = draftCustomer.identification.trim();
    if (!clean) return;
    if (!orbaReady) {
      setCustomerError('FacturacionOrba no está conectado: completa los datos manualmente.');
      return;
    }
    setLookingUpCustomer(true);
    setCustomerError(null);
    try {
      const res = await api.lookupBillingCustomer(clean);
      if (res.ok && res.data?.found) {
        const d = res.data;
        const parsedCr = !isPe
          ? parseCrAddressText(d.address || '', {
              province: d.province || '',
              canton: d.canton || '',
              district: d.district || '',
              otrasSenas: d.otras_senas || '',
            })
          : null;
        setDraftCustomer(prev => ({
          ...prev,
          identification_type: d.identification_type || (!isPe ? inferCrIdType(clean) : prev.identification_type),
          name: d.name || prev.name,
          email: d.email || prev.email,
          phone: d.phone || prev.phone,
          address: parsedCr && parsedCr.provinceCode ? parsedCr.formattedAddress : (d.address || prev.address),
          province: parsedCr?.provinceCode || d.province || prev.province,
          canton: parsedCr?.cantonCode || d.canton || prev.canton,
          district: parsedCr?.districtCode || d.district || prev.district,
          otras_senas: parsedCr ? parsedCr.otrasSenas : (d.otras_senas || prev.otras_senas),
          activities: d.activities || [],
          activity_code: d.selected_activity_code || (d.activities && d.activities[0]?.code) || prev.activity_code,
        }));
      } else {
        setCustomerError('Cliente no encontrado; puedes llenar los datos manualmente.');
      }
    } finally {
      setLookingUpCustomer(false);
    }
  };

  const saveDraftCustomer = () => {
    setAttachedCustomer({ ...draftCustomer });
    setCustomerModalOpen(false);
    setOrderError(null);
  };

  const removeAttachedCustomer = () => {
    setAttachedCustomer(null);
    setCustomerModalOpen(false);
    if (docType === '01') setDocType('03');
  };

  const handleLookupFleetCard = async () => {
    const q = fleetQuery.trim();
    if (!q) return;
    setFleetSearching(true);
    setFleetLookupError(null);
    try {
      const res = await api.lookupFleetCards(q);
      if (!res.ok) {
        setFleetLookupError(res.error || 'Error buscando tarjeta.');
        return;
      }
      const list = res.matches || [];
      setFleetMatches(list);
      if (res.exact) {
        setSelectedFleetCard(res.exact);
        setUseFleetCardPayment(res.exact.card_type !== 'loyalty');
        setFleetMatches([]);
      } else if (list.length === 1) {
        setSelectedFleetCard(list[0]);
        setUseFleetCardPayment(list[0].card_type !== 'loyalty');
        setFleetMatches([]);
      } else if (list.length === 0) {
        setFleetLookupError('No se encontró ninguna tarjeta con ese dato.');
      }
    } catch {
      setFleetLookupError('No se pudo consultar el servicio de tarjetas.');
    } finally {
      setFleetSearching(false);
    }
  };

  const applyFleetCardToCustomer = (card: FleetCardRecord) => {
    setAttachedCustomer(prev => {
      const base = prev || EMPTY_CUSTOMER;
      return {
        ...base,
        identification: card.identification || base.identification,
        identification_type:
          !isPe && card.identification
            ? inferCrIdType(card.identification)
            : isPe && card.identification.replace(/\D/g, '').length === 11
              ? '6'
              : base.identification_type,
        name: card.company_name || card.holder_name || base.name,
        email: card.email || base.email,
        phone: card.phone || base.phone,
      };
    });
  };

  const clearFleetSelection = () => {
    setSelectedFleetCard(null);
    setUseFleetCardPayment(false);
    setFleetOdometer('');
    setFleetLookupError(null);
  };

  // Emisión fiscal directa en 1 paso desde ORDEN (o tras modal de efectivo)
  const executeCheckout = async () => {
    if (!canCollect || orderLines.length === 0 || submitting || submittingRef.current) return;
    setOrderError(null);

    const activeFleet = selectedFleetCard;
    const isFleetPay = Boolean(activeFleet && useFleetCardPayment && activeFleet.card_type !== 'loyalty');
    const isPostpaidFleet = Boolean(isFleetPay && activeFleet?.card_type === 'postpaid');
    const effectiveCondition: '01' | '02' = isPostpaidFleet ? '02' : conditionOfSale;
    const effectiveCreditDays = effectiveCondition === '02' ? Math.max(1, creditDays || 30) : 0;
    const effectivePaymentMethod = isFleetPay ? '99' : paymentMethod;
    const effectivePaymentLabel = isFleetPay && activeFleet
      ? activeFleet.card_type === 'prepaid'
        ? `Prepago ${activeFleet.card_code}`
        : `Crédito Flota ${activeFleet.card_code}`
      : paymentLabel;

    const rec = attachedCustomer;
    const cleanId = (rec?.identification || '').trim();
    const cleanName = (rec?.name || '').trim();
    const cleanEmail = (rec?.email || '').trim();

    const mappedLines = orderLines.map(l => ({
      trx_id: l.id,
      pump_id: l.dispenserId,
      pump_name: `Cara ${l.dispenserId}`,
      fuel_type: l.fuelType,
      volume: l.volume,
      amount: l.amount,
      dispensed_at: l.dateTime && l.dateTime !== 'N/A' ? l.dateTime : undefined,
    }));

    // Compatibilidad si el padre no pasa `onOrderEmitted`
    if (!onOrderEmitted) {
      if (onCollectLines) {
        onCollectLines(mappedLines, clearOrder, { docType, paymentMethod: effectivePaymentMethod });
      } else {
        const groups = new Map<string, { dispenserId: number; fuelType: FuelType; trxIds: string[] }>();
        for (const line of orderLines) {
          const key = `${line.dispenserId}::${line.fuelType}`;
          const g = groups.get(key) || { dispenserId: line.dispenserId, fuelType: line.fuelType, trxIds: [] };
          g.trxIds.push(line.id);
          groups.set(key, g);
        }
        groups.forEach(g => onCollectSelected(g.dispenserId, g.fuelType, g.trxIds));
        clearOrder();
      }
      setCheckoutModalOpen(false);
      return;
    }

    const cleanNotes = orderNotes.trim().slice(0, 500);
    const cleanedExtras = [...validExtraFields];
    if (activeFleet) {
      if (!cleanedExtras.some(e => e.label.toLowerCase() === 'tarjeta')) {
        cleanedExtras.push({ label: 'Tarjeta', value: activeFleet.card_code });
      }
      if (activeFleet.vehicle_plate && !cleanedExtras.some(e => e.label.toLowerCase() === 'placa')) {
        cleanedExtras.push({ label: 'Placa', value: activeFleet.vehicle_plate });
      }
      if (fleetOdometer.trim() && !cleanedExtras.some(e => e.label.toLowerCase().includes('kilomet'))) {
        cleanedExtras.push({ label: 'Kilometraje', value: fleetOdometer.trim() });
      }
    }
    const plateFromExtras = cleanedExtras.find(ef =>
      ['placa', 'matricula', 'placa / matricula', 'placa/matricula'].includes(
        ef.label.trim().toLowerCase().replace('í', 'i'),
      ),
    )?.value;
    const effectivePlate = (vehiclePlate.trim() || activeFleet?.vehicle_plate || plateFromExtras || '').toUpperCase();

    const processFleetCharge = async (fiscalDocId?: number) => {
      if (!activeFleet) return;
      try {
        const chargeRes = await api.chargeFleetCard(activeFleet.id, {
          amount: orderTotal,
          volume: orderVolume,
          fuel_types: Array.from(new Set(mappedLines.map(l => l.fuel_type))),
          vehicle_plate: effectivePlate || undefined,
          odometer_km: fleetOdometer.trim() || undefined,
          fiscal_document_id: fiscalDocId && fiscalDocId > 0 ? fiscalDocId : undefined,
          shift_id: shiftId,
          operator_name: cashierName,
          reference: mappedLines.map(l => l.trx_id).slice(0, 3).join(','),
        });
        if (chargeRes.ok && chargeRes.data) {
          const pts = chargeRes.data.points_earned;
          setFiscalDocNotice(
            activeFleet.card_type === 'loyalty'
              ? `Tarjeta ${activeFleet.card_code}: +${pts} pts acumulados (total: ${chargeRes.data.card.points_balance} pts).`
              : `Tarjeta ${activeFleet.card_code}: movimiento aplicado. Disponible: ${displayCur}${chargeRes.data.card.available_amount.toFixed(2)}.`,
          );
        } else {
          setFiscalDocNotice(`Comprobante emitido, pero no se pudo actualizar tarjeta ${activeFleet.card_code}: ${chargeRes.error || 'Error'}`);
        }
      } catch {
        setFiscalDocNotice(`Comprobante emitido, pero falló la actualización de tarjeta ${activeFleet.card_code}.`);
      }
    };

    submittingRef.current = true;
    setSubmitting(true);
    try {
      if (!orbaReady) {
        const refNumber = `LOC-${Date.now().toString().slice(-8)}`;
        const localDoc: FiscalDocumentRecord = {
          id: 0,
          idempotency_key: refNumber,
          shift_id: shiftId || null,
          country_code: countryCode,
          environment: 'LOCAL',
          document_type: docType,
          consecutive: refNumber,
          fiscal_key: '',
          currency: effectiveCurrency,
          condition_of_sale: conditionOfSale,
          credit_days: conditionOfSale === '02' ? creditDays : 0,
          payment_method: paymentMethod,
          payment_label: paymentLabel,
          vehicle_plate: effectivePlate,
          dispensed_at: orderDispensedSummary,
          notes: cleanNotes,
          extra_fields: cleanedExtras,
          observations: orderDispensedSummary
            ? `Hora despacho: ${orderDispensedSummary}${observationsPreview ? ` | ${observationsPreview}` : ''}`
            : observationsPreview,
          cashier_name: cashierName || '',
          pump_label: Array.from(new Set(mappedLines.map(l => l.pump_name))).join(', '),
          receiver: rec && cleanId
            ? {
                identification_type: rec.identification_type,
                identification: cleanId,
                name: cleanName || 'Clientes Varios',
                email: cleanEmail,
                phone: rec.phone,
                address: rec.address,
                ...(!isPe
                  ? {
                      province: rec.province || '',
                      canton: rec.canton || '',
                      district: rec.district || '',
                      otras_senas: rec.otras_senas || '',
                    }
                  : {}),
                activity_code: rec.activity_code,
              }
            : { name: 'Clientes Varios', identification: '00000000', identification_type: isPe ? '1' : '01' },
          emitter: billingConfig?.emitter_profile?.tenant
            ? {
                name: billingConfig.emitter_profile.tenant.name || '',
                identification: billingConfig.emitter_profile.tenant.identification || '',
              }
            : {},
          lines: mappedLines.map(l => ({
            description: FUEL_LABEL(l.fuel_type),
            fuel_type: l.fuel_type,
            quantity: l.volume,
            unit_measure: isPe ? 'GLL' : 'L',
            unit_price: l.volume > 0 ? l.amount / l.volume : l.amount,
            total_line: l.amount,
          })),
          totals: {
            subtotal_gravado: isPe ? taxPreview.base.toFixed(2) : '0.00',
            subtotal_no_sujeto: isPe ? '0.00' : taxPreview.base.toFixed(2),
            tax_total: taxPreview.tax.toFixed(2),
            grand_total: orderTotal.toFixed(2),
            document_title:
              docType === '01'
                ? 'FACTURA ELECTRÓNICA'
                : isPe
                  ? 'BOLETA DE VENTA ELECTRÓNICA'
                  : 'TIQUETE ELECTRÓNICO',
          },
          status: 'contingency_retry',
          attempts: 0,
          created_at: new Date().toISOString(),
        };

        const printRes = await api.printFiscalReceipt(
          localDoc as unknown as Record<string, unknown>,
          printStationId || null,
        );
        await onOrderEmitted({
          lines: mappedLines,
          documentType: docType,
          paymentLabel: effectivePaymentLabel,
          fiscalDoc: localDoc,
          contingency: true,
        });
        await processFleetCharge(0);
        setEmittedDoc({
          doc: localDoc,
          contingency: true,
          localOnly: true,
          printOk: printRes.ok,
          printMsg: printRes.ok ? undefined : (printRes.error || 'Tiquetera no disponible'),
        });
        setCheckoutModalOpen(false);
        clearOrder();
        clearFleetSelection();
        setFleetQuery('');
        setFleetMatches([]);
        setAttachedCustomer(null);
        setVehiclePlate('');
        setDocType('03');
        return;
      }

      const res = await api.emitFiscalDocument({
        document_type: docType,
        lines: mappedLines,
        receiver: rec && (cleanId || cleanName)
          ? {
              identification_type: rec.identification_type || undefined,
              identification: cleanId || undefined,
              name: cleanName || undefined,
              email: cleanEmail || undefined,
              phone: rec.phone.trim() || undefined,
              address: rec.address.trim() || undefined,
              province: !isPe ? (rec.province.trim() || undefined) : undefined,
              canton: !isPe ? (rec.canton.trim() || undefined) : undefined,
              district: !isPe ? (rec.district.trim() || undefined) : undefined,
              otras_senas: !isPe ? (rec.otras_senas.trim() || undefined) : undefined,
              activity_code: rec.activity_code.trim() || undefined,
            }
          : undefined,
        payment_method: effectivePaymentMethod,
        payment_label: effectivePaymentLabel,
        condition_of_sale: effectiveCondition,
        credit_days: effectiveCreditDays,
        vehicle_plate: effectivePlate,
        notes: cleanNotes || undefined,
        extra_fields: cleanedExtras.length > 0 ? cleanedExtras : undefined,
        shift_id: shiftId,
        cashier_name: cashierName,
        print_receipt: billingConfig?.auto_print ?? true,
        print_station_id: printStationId || null,
      });

      if (!res.ok || !res.data) {
        setOrderError(res.error || 'No se pudo emitir el comprobante electrónico.');
        return;
      }

      const contingency = Boolean(res.contingency);
      await onOrderEmitted({
        lines: mappedLines,
        documentType: docType,
        paymentLabel: effectivePaymentLabel,
        fiscalDoc: res.data,
        contingency,
      });
      await processFleetCharge(res.data.id);
      setEmittedDoc({
        doc: res.data,
        contingency,
        localOnly: false,
        printOk: res.print_result ? res.print_result.ok : null,
        printMsg: res.print_result?.message,
      });
      setCheckoutModalOpen(false);
      clearOrder();
      clearFleetSelection();
      setFleetQuery('');
      setFleetMatches([]);
      setAttachedCustomer(null);
      setVehiclePlate('');
      setDocType('03');
      void loadFiscalDocs();
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const openCheckoutModal = () => {
    if (!canCollect || orderLines.length === 0 || submitting || submittingRef.current) return;
    setOrderError(null);
    setCashReceived('');
    setCheckoutModalOpen(true);
  };

  const confirmCheckout = async () => {
    if (!canCollect || orderLines.length === 0 || submitting || submittingRef.current) return;
    const isFleetPay = Boolean(
      selectedFleetCard && useFleetCardPayment && selectedFleetCard.card_type !== 'loyalty',
    );
    if (!isFleetPay && isCashPayment && missingCash > 0) return;
    setOrderError(null);

    if (selectedFleetCard) {
      if (selectedFleetCard.status !== 'active') {
        setOrderError(`La tarjeta ${selectedFleetCard.card_code} está ${selectedFleetCard.status}.`);
        return;
      }
      if (selectedFleetCard.allowed_fuels.length > 0) {
        const allowedLow = new Set(selectedFleetCard.allowed_fuels.map(f => f.toLowerCase()));
        const badFuel = orderLines.find(l => !allowedLow.has(l.fuelType.toLowerCase()));
        if (badFuel) {
          setOrderError(`La tarjeta ${selectedFleetCard.card_code} no permite ${FUEL_LABEL(badFuel.fuelType)}.`);
          return;
        }
      }
      if (selectedFleetCard.require_odometer && !fleetOdometer.trim()) {
        setOrderError(`Ingresa el kilometraje requerido para la tarjeta ${selectedFleetCard.card_code}.`);
        return;
      }
      if (isFleetPay && selectedFleetCard.available_amount + 0.009 < orderTotal) {
        setOrderError(
          selectedFleetCard.card_type === 'prepaid'
            ? `Saldo prepago insuficiente (${displayCur}${selectedFleetCard.available_amount.toFixed(2)}).`
            : `Crédito pospago insuficiente (${displayCur}${selectedFleetCard.available_amount.toFixed(2)}).`,
        );
        return;
      }
      if (
        isFleetPay &&
        selectedFleetCard.daily_limit > 0 &&
        selectedFleetCard.today_spent + orderTotal > selectedFleetCard.daily_limit + 0.009
      ) {
        setOrderError(
          `Excede el tope diario de ${selectedFleetCard.card_code} (${displayCur}${selectedFleetCard.today_spent.toFixed(2)} / ${displayCur}${selectedFleetCard.daily_limit.toFixed(2)}).`,
        );
        return;
      }
    }

    const rec = attachedCustomer;
    const cleanId = (rec?.identification || '').trim();
    const cleanDigits = cleanId.replace(/\D/g, '');
    const cleanName = (rec?.name || '').trim();
    const cleanEmail = (rec?.email || '').trim();

    if (isPe) {
      if (docType === '03' && orderTotal >= 700 && (!cleanId || cleanId === '00000000')) {
        setOrderError('Boleta ≥ S/ 700.00 en Perú: agrega DNI/CE/RUC del cliente.');
        openCustomerModal();
        return;
      }
      if (docType === '01' && (cleanDigits.length !== 11 || !cleanName)) {
        setOrderError('Para Factura en Perú agrega RUC de 11 dígitos y razón social.');
        openCustomerModal();
        return;
      }
    } else if (docType === '01') {
      if (!cleanId || cleanId === '00000000' || !cleanName || !cleanEmail || !cleanEmail.includes('@')) {
        setOrderError('Para Factura Electrónica CR agrega cédula, nombre y correo válido.');
        openCustomerModal();
        return;
      }
    }

    await executeCheckout();
  };

  const filteredFiscalDocs = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return fiscalDocs.filter(doc => {
      const stamp = (doc.emitted_at || doc.created_at || '');
      const dateOnly = stamp.slice(0, 10);
      if (historyDateFrom && dateOnly < historyDateFrom) return false;
      if (historyDateTo && dateOnly > historyDateTo) return false;
      if (!q) return true;
      const client = (doc.receiver?.rznSocial || doc.receiver?.name || '').toLowerCase();
      const totalVal = String((doc.totals as Record<string, unknown>)?.grand_total ?? '');
      const statusLbl = (FISCAL_STATUS_BADGE[doc.status]?.label || doc.status).toLowerCase();
      const extraText = (doc.extra_fields || []).map(ef => `${ef.label} ${ef.value}`).join(' ').toLowerCase();
      return (
        (doc.consecutive || '').toLowerCase().includes(q) ||
        (doc.fiscal_key || '').toLowerCase().includes(q) ||
        (doc.vehicle_plate || '').toLowerCase().includes(q) ||
        (doc.dispensed_at || '').toLowerCase().includes(q) ||
        (doc.notes || '').toLowerCase().includes(q) ||
        (doc.observations || '').toLowerCase().includes(q) ||
        extraText.includes(q) ||
        (doc.pump_label || '').toLowerCase().includes(q) ||
        (doc.payment_label || '').toLowerCase().includes(q) ||
        (doc.shift_id || '').toLowerCase().includes(q) ||
        client.includes(q) ||
        totalVal.includes(q) ||
        statusLbl.includes(q) ||
        `#${doc.id}`.includes(q)
      );
    });
  }, [fiscalDocs, historySearch, historyDateFrom, historyDateTo]);

  const handleFiscalReprint = async (doc: FiscalDocumentRecord) => {
    setFiscalDocBusyId(doc.id);
    setFiscalDocNotice(null);
    try {
      const r = await api.reprintFiscalDocument(doc.id, printStationId || null);
      if (!r.ok) {
        setFiscalDocNotice(`Tiquetera no disponible (${r.error}). Abriendo respaldo en navegador.`);
        printFiscalReceiptWindow(doc);
      } else {
        setFiscalDocNotice(`Comprobante ${doc.consecutive || `#${doc.id}`} enviado a imprimir.`);
      }
    } finally {
      setFiscalDocBusyId(null);
    }
  };

  const handleFiscalRetry = async (doc: FiscalDocumentRecord) => {
    setFiscalDocBusyId(doc.id);
    setFiscalDocNotice(null);
    try {
      const r = await api.retryFiscalDocument(doc.id, {
        print_receipt: true,
        print_station_id: printStationId || null,
      });
      if (!r.ok) {
        setFiscalDocNotice(`Error reintentando: ${r.error}`);
      } else {
        setFiscalDocNotice(
          r.contingency ? 'Aún sin conexión; permanece en cola offline.' : 'Comprobante emitido correctamente.',
        );
      }
      await loadFiscalDocs();
    } finally {
      setFiscalDocBusyId(null);
    }
  };

  const handleFiscalCreditNote = async (doc: FiscalDocumentRecord) => {
    const reason = window.prompt('Motivo de la Nota de Crédito (anulación):', 'Anulación de la operación');
    if (!reason) return;
    setFiscalDocBusyId(doc.id);
    setFiscalDocNotice(null);
    try {
      const r = await api.emitCreditNote(doc.id, {
        cod_motivo: '01',
        des_motivo: reason,
        print_receipt: true,
        print_station_id: printStationId || null,
      });
      if (!r.ok) {
        setFiscalDocNotice(`Error emitiendo NC: ${r.error}`);
      } else {
        setFiscalDocNotice(`Nota de Crédito emitida (${r.data?.consecutive || ''}).`);
      }
      await loadFiscalDocs();
    } finally {
      setFiscalDocBusyId(null);
    }
  };

  const openConvertModal = (doc: FiscalDocumentRecord) => {
    const docIsPe = doc.country_code === 'PE';
    setConvertDoc(doc);
    setConvertCustomer({
      ...EMPTY_CUSTOMER,
      identification_type: docIsPe ? '6' : '01',
    });
    setConvertPlate(doc.vehicle_plate || '');
    setConvertError(null);
  };

  const handleConvertLookup = async () => {
    if (!convertDoc) return;
    const clean = convertCustomer.identification.trim();
    if (!clean) return;
    const docIsPe = convertDoc.country_code === 'PE';
    if (!orbaReady) {
      setConvertError('FacturacionOrba no está conectado: completa los datos manualmente.');
      return;
    }
    setConvertLookingUp(true);
    setConvertError(null);
    try {
      const res = await api.lookupBillingCustomer(clean);
      if (res.ok && res.data?.found) {
        const d = res.data;
        const parsedCr = !docIsPe
          ? parseCrAddressText(d.address || '', {
              province: d.province || '',
              canton: d.canton || '',
              district: d.district || '',
              otrasSenas: d.otras_senas || '',
            })
          : null;
        setConvertCustomer(prev => ({
          ...prev,
          identification_type: d.identification_type || (!docIsPe ? inferCrIdType(clean) : prev.identification_type),
          name: d.name || prev.name,
          email: d.email || prev.email,
          phone: d.phone || prev.phone,
          address: parsedCr && parsedCr.provinceCode ? parsedCr.formattedAddress : (d.address || prev.address),
          province: parsedCr?.provinceCode || d.province || prev.province,
          canton: parsedCr?.cantonCode || d.canton || prev.canton,
          district: parsedCr?.districtCode || d.district || prev.district,
          otras_senas: parsedCr ? parsedCr.otrasSenas : (d.otras_senas || prev.otras_senas),
          activities: d.activities || [],
          activity_code: d.selected_activity_code || (d.activities && d.activities[0]?.code) || prev.activity_code,
        }));
      } else {
        setConvertError('Cliente no encontrado; puedes llenar los datos manualmente.');
      }
    } finally {
      setConvertLookingUp(false);
    }
  };

  const handleSubmitConvert = async () => {
    if (!convertDoc || convertSubmitting) return;
    setConvertError(null);

    const docIsPe = convertDoc.country_code === 'PE';
    const cleanId = convertCustomer.identification.trim();
    const cleanDigits = cleanId.replace(/\D/g, '');
    const cleanName = convertCustomer.name.trim();
    const cleanEmail = convertCustomer.email.trim();

    if (docIsPe) {
      if (cleanDigits.length !== 11 || !cleanName) {
        setConvertError('Para Factura Electrónica en Perú se requiere RUC de 11 dígitos y razón social.');
        return;
      }
    } else {
      if (!cleanId || cleanId === '00000000' || !cleanName || !cleanEmail || !cleanEmail.includes('@')) {
        setConvertError('Para Factura Electrónica en Costa Rica se requiere cédula, nombre y correo válido.');
        return;
      }
    }

    setConvertSubmitting(true);
    try {
      const res = await api.convertFiscalDocumentToInvoice(convertDoc.id, {
        receiver: {
          identification_type: convertCustomer.identification_type || undefined,
          identification: cleanId,
          name: cleanName,
          email: cleanEmail || undefined,
          phone: convertCustomer.phone.trim() || undefined,
          address: convertCustomer.address.trim() || undefined,
          province: !docIsPe ? (convertCustomer.province.trim() || undefined) : undefined,
          canton: !docIsPe ? (convertCustomer.canton.trim() || undefined) : undefined,
          district: !docIsPe ? (convertCustomer.district.trim() || undefined) : undefined,
          otras_senas: !docIsPe ? (convertCustomer.otras_senas.trim() || undefined) : undefined,
          activity_code: convertCustomer.activity_code.trim() || undefined,
        },
        vehicle_plate: docIsPe ? convertPlate.trim().toUpperCase() : undefined,
        print_receipt: billingConfig?.auto_print ?? true,
        print_station_id: printStationId || null,
      });
      if (!res.ok || !res.data) {
        setConvertError(res.error || 'No se pudo convertir el tiquete a factura.');
        return;
      }
      const ncConsec = res.credit_note?.consecutive || `#${res.credit_note?.id ?? ''}`;
      const feConsec = res.invoice?.consecutive || res.data.consecutive || `#${res.data.id}`;
      setFiscalDocNotice(`Tiquete anulado con NC ${ncConsec} y reemplazado por Factura ${feConsec}.`);
      setConvertDoc(null);
      setEmittedDoc({
        doc: res.invoice || res.data,
        contingency: Boolean(res.contingency),
        localOnly: false,
        printOk: res.print_result ? res.print_result.ok : null,
        printMsg: res.print_result?.message,
      });
      await loadFiscalDocs();
    } finally {
      setConvertSubmitting(false);
    }
  };

  const openPumpSalesModal = (pumpId: number) => {
    const pump = dispensers.find(d => d.id === pumpId);
    if (!pump) return;
    setSalesModalFuelFilter('all');
    setSalesModalPumpId(pumpId);
  };

  const addSaleToOrder = (saleId: string) => {
    if (!canCollect) return;
    setOrderError(null);
    setSelectedSaleIds(prev => (prev.includes(saleId) ? prev : [...prev, saleId]));
  };

  const removeSaleFromOrder = (saleId: string) => {
    setOrderError(null);
    setSelectedSaleIds(prev => prev.filter(id => id !== saleId));
  };

  const salesModalPump = salesModalPumpId !== null ? dispensers.find(d => d.id === salesModalPumpId) || null : null;
  const salesModalLines = useMemo(
    () => (salesModalPump ? dispenserPendingLines(salesModalPump) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [salesModalPump, pendingAll],
  );
  const salesModalFuelGroups = useMemo(() => {
    const map = new Map<FuelType, number>();
    for (const line of salesModalLines) {
      map.set(line.fuelType, (map.get(line.fuelType) || 0) + 1);
    }
    return Array.from(map.entries());
  }, [salesModalLines]);
  const filteredModalLines = useMemo(
    () => (salesModalFuelFilter === 'all' ? salesModalLines : salesModalLines.filter(l => l.fuelType === salesModalFuelFilter)),
    [salesModalLines, salesModalFuelFilter],
  );
  const modalAvailableLines = useMemo(
    () => filteredModalLines.filter(l => !orderIdSet.has(l.id)),
    [filteredModalLines, orderIdSet],
  );
  const modalInOrderLines = useMemo(
    () => salesModalLines.filter(l => orderIdSet.has(l.id)),
    [salesModalLines, orderIdSet],
  );
  const modalInOrderTotal = useMemo(
    () => modalInOrderLines.reduce((acc, l) => acc + l.amount, 0),
    [modalInOrderLines],
  );

  const addAllFilteredModalSales = () => {
    if (!canCollect || modalAvailableLines.length === 0) return;
    setOrderError(null);
    const toAdd = modalAvailableLines.map(l => l.id);
    setSelectedSaleIds(prev => {
      const next = new Set(prev);
      toAdd.forEach(id => next.add(id));
      return Array.from(next);
    });
  };

  const removeAllPumpModalSales = () => {
    if (salesModalLines.length === 0) return;
    setOrderError(null);
    const removeSet = new Set(salesModalLines.map(l => l.id));
    setSelectedSaleIds(prev => prev.filter(id => !removeSet.has(id)));
  };
  const terminalCode = billingConfig?.emitter_profile?.terminal?.code || '00001';
  const branchInfo = billingConfig?.emitter_profile?.branch;
  const activityCode = billingConfig?.emitter_profile?.tenant?.activity_code;
  const docBadgeLabel = docType === '01' ? 'FE' : docCodeReceipt;
  const docHintLabel = docType === '01' ? 'Factura Electrónica' : isPe ? 'Boleta de Venta' : 'Tiquete Electrónico';

  const checkoutBtnText = submitting
    ? 'Procesando...'
    : !canCollect
      ? 'Sin permiso para cobrar'
      : 'Cobrar';

  return (
    <div
      id="pos-dashboard-view"
      className="flex flex-col w-full bg-[#f4f6fb] text-slate-900 overflow-hidden flex-1 min-h-[600px] lg:h-screen"
    >
      {/* ── Toolbar superior estilo Facturación Orba · Caja ── */}
      <header className="flex flex-wrap items-center justify-between gap-2 bg-white border-b border-slate-200 px-4 py-2.5 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          {onToggleSidebar && (
            <button
              type="button"
              onClick={onToggleSidebar}
              aria-label="Abrir menú principal"
              title="Abrir menú principal"
              className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-700 hover:bg-blue-50 hover:border-blue-200 hover:text-blue-700 cursor-pointer transition-colors shrink-0"
            >
              <Menu className="w-4 h-4" />
            </button>
          )}
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-[#1d2cff] to-[#2563eb] text-white font-black text-sm flex items-center justify-center shadow-sm shrink-0">
            GN
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <p className="text-sm font-extrabold text-slate-900 leading-tight truncate">GasNova · Caja</p>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold border ${
                  isSimulating
                    ? 'bg-amber-50 border-amber-200 text-amber-700'
                    : isPts2Online
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                      : 'bg-rose-50 border-rose-200 text-rose-700'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${isSimulating ? 'bg-amber-500' : isPts2Online ? 'bg-emerald-500' : 'bg-rose-500'}`} />
                {isSimulating ? 'Sim' : isPts2Online ? 'PTS-2' : 'Offline'}
              </span>
              {!operatorMode && (
                <span className="hidden sm:inline-flex items-center rounded-full bg-slate-100 border border-slate-200 px-2 py-0.5 text-[10px] font-bold text-slate-600">
                  Turno: {displayCur}{shiftSalesTotal.toFixed(2)}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 truncate">
              Turno {shiftId ? `#${shiftId}` : '—'} · {cashierName || 'Operador'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={selectedOrderIdx === null}
            onClick={removeSelectedOrderLine}
            className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50/70 px-3 py-1.5 text-xs font-bold text-rose-500 hover:bg-rose-100 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer transition-colors"
          >
            <MinusCircle className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Quitar línea</span>
          </button>
          <button
            type="button"
            disabled={orderLines.length === 0}
            onClick={clearOrder}
            className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-bold text-rose-600 hover:bg-rose-100 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Limpiar todo</span>
          </button>
          <button
            type="button"
            onClick={openCustomerModal}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold cursor-pointer transition-colors ${
              attachedCustomer
                ? 'border-blue-500 bg-blue-600 text-white hover:bg-blue-700'
                : 'border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100'
            }`}
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>{attachedCustomer ? 'Cambiar cliente' : 'Agregar cliente'}</span>
          </button>
          {canReprint && (
            <button
              type="button"
              disabled={!onReprintLast}
              onClick={() => onReprintLast && void onReprintLast()}
              title={lastReceiptLabel ? `Reimprimir ${lastReceiptLabel}` : 'Reimprimir último comprobante'}
              className="inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
            >
              <Printer className="w-4 h-4" />
            </button>
          )}
          {canViewHistory && (
            <button
              type="button"
              onClick={() => setMenuFilter(prev => (prev === 'history' ? 'all' : 'history'))}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold cursor-pointer transition-colors ${
                menuFilter === 'history'
                  ? 'border-blue-500 bg-blue-600 text-white hover:bg-blue-700'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Clock className="w-3.5 h-3.5" />
              <span>Historial</span>
            </button>
          )}
          {canCloseShift && onOpenShiftClose && (
            <button
              type="button"
              onClick={onOpenShiftClose}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer transition-colors"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>Cierre</span>
            </button>
          )}
          {onLogout && (
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer transition-colors"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Salir</span>
            </button>
          )}
          <span
            className="inline-flex items-center rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-[11px] font-bold text-slate-700"
            title={orbaReady ? 'FacturacionOrba conectado' : 'Modo local (sin API Key Orba)'}
          >
            {orbaReady
              ? (activityCode ? `${countryCode} · ${activityCode}` : `${countryCode} · ${isPe ? 'SUNAT' : 'v4.4'}`)
              : `${countryCode} · Local`}
          </span>
        </div>
      </header>

      {/* ── Workspace de 3 columnas idéntico a Facturación Orba · Caja ── */}
      <div className="grid flex-1 min-h-0 grid-cols-1 lg:grid-cols-[112px_minmax(0,1fr)_400px] xl:grid-cols-[116px_minmax(0,1fr)_430px]">
        {/* COLUMNA 1: MENÚ */}
        <aside className="bg-white border-b lg:border-b-0 lg:border-r border-slate-200 p-2.5 flex flex-row lg:flex-col gap-2 overflow-x-auto lg:overflow-y-auto shrink-0">
          <h2 className="hidden lg:block text-[11px] font-extrabold uppercase tracking-wider text-slate-900 px-1 pt-1">
            Menú
          </h2>
          {([
            { id: 'all' as MenuFilter, code: 'TD', label: 'Todos', badge: 0, badgeTone: 'bg-rose-600' },
            { id: 'pending' as MenuFilter, code: 'PC', label: 'Por cobrar', badge: pendingAll.length, badgeTone: 'bg-rose-600' },
            { id: 'active' as MenuFilter, code: 'AC', label: 'Activos', badge: activePumpCount, badgeTone: 'bg-emerald-600' },
            ...(canViewHistory
              ? [{ id: 'history' as MenuFilter, code: 'HS', label: 'Historial', badge: fiscalDocs.length > 0 ? fiscalDocs.length : history.length, badgeTone: 'bg-blue-600' }]
              : []),
          ]).map(item => {
            const active = menuFilter === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setMenuFilter(item.id)}
                className={`relative flex flex-col items-center justify-center gap-1.5 rounded-xl border p-2.5 min-w-[78px] lg:w-full cursor-pointer transition-all ${
                  active
                    ? 'border-blue-500 border-2 bg-blue-50/70 text-blue-900 shadow-xs'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {item.badge > 0 && (item.id === 'pending' || item.id === 'history') && (
                  <span className={`absolute -top-1.5 -right-1.5 min-w-5 h-5 px-1 rounded-full ${item.badgeTone} text-white text-[10px] font-black flex items-center justify-center shadow`}>
                    {item.badge}
                  </span>
                )}
                <span className={`w-9 h-9 rounded-lg flex items-center justify-center text-xs font-black ${
                  active
                    ? 'bg-gradient-to-br from-[#1d2cff] to-[#2563eb] text-white'
                    : 'bg-slate-100 text-slate-700'
                }`}>
                  {item.code}
                </span>
                <span className="text-[11px] font-bold leading-tight text-center">{item.label}</span>
              </button>
            );
          })}

          {onOpenFiscalDocuments && (
            <button
              type="button"
              onClick={onOpenFiscalDocuments}
              className="lg:mt-auto flex flex-col items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 p-2.5 min-w-[78px] lg:w-full text-slate-700 hover:bg-blue-50 hover:border-blue-200 hover:text-blue-700 cursor-pointer transition-all"
            >
              <span className="w-9 h-9 rounded-lg bg-white border border-slate-200 flex items-center justify-center text-blue-600">
                <Receipt className="w-4 h-4" />
              </span>
              <span className="text-[11px] font-bold leading-tight text-center">Facturas</span>
            </button>
          )}
        </aside>

        {/* COLUMNA 2: SURTIDORES / HISTORIAL */}
        <section className="flex flex-col min-w-0 min-h-[380px] bg-[#f4f6fb]">
          {menuFilter === 'history' ? (
            <>
              <div className="px-4 pt-3 pb-2 shrink-0 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 gap-1 shadow-2xs">
                    <button
                      type="button"
                      onClick={() => setHistoryTab('invoices')}
                      className={`rounded-lg px-3 py-1.5 text-xs font-extrabold cursor-pointer transition-colors ${
                        historyTab === 'invoices'
                          ? 'bg-gradient-to-r from-[#1d2cff] to-[#2563eb] text-white shadow-xs'
                          : 'text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      Facturas creadas ({filteredFiscalDocs.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setHistoryTab('sales')}
                      className={`rounded-lg px-3 py-1.5 text-xs font-extrabold cursor-pointer transition-colors ${
                        historyTab === 'sales'
                          ? 'bg-gradient-to-r from-[#1d2cff] to-[#2563eb] text-white shadow-xs'
                          : 'text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      Despachos del turno ({filteredHistory.length})
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-slate-500 whitespace-nowrap">
                      {historyTab === 'invoices' ? (
                        <>
                          {filteredFiscalDocs.length} {filteredFiscalDocs.length === 1 ? 'comprobante' : 'comprobantes'} ·{' '}
                          <span className="font-mono font-black text-slate-800">
                            {displayCur}
                            {filteredFiscalDocs
                              .reduce(
                                (acc, d) => acc + (parseFloat(String((d.totals as Record<string, unknown>)?.grand_total ?? '0')) || 0),
                                0,
                              )
                              .toFixed(2)}
                          </span>
                        </>
                      ) : (
                        <>
                          {filteredHistory.length} {filteredHistory.length === 1 ? 'venta' : 'ventas'} ·{' '}
                          <span className="font-mono font-black text-slate-800">
                            {displayCur}{filteredHistory.reduce((acc, t) => acc + t.amount, 0).toFixed(2)}
                          </span>
                        </>
                      )}
                    </span>
                    {historyTab === 'invoices' && (
                      <button
                        type="button"
                        onClick={() => void loadFiscalDocs()}
                        disabled={loadingFiscalDocs}
                        className="inline-flex items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${loadingFiscalDocs ? 'animate-spin' : ''}`} />
                        <span>Actualizar</span>
                      </button>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 min-w-[200px]">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      value={historySearch}
                      onChange={e => setHistorySearch(e.target.value)}
                      placeholder={
                        historyTab === 'invoices'
                          ? 'Buscar por turno, consecutivo, clave, cliente, placa o estado...'
                          : 'Buscar por turno, cara, combustible, pago, monto...'
                      }
                      className="w-full rounded-xl border border-slate-200 bg-white pl-9 pr-3 py-2 text-xs text-slate-800 placeholder:text-slate-400 shadow-2xs focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
                    />
                  </div>
                  <input
                    type="date"
                    value={historyDateFrom}
                    onChange={e => setHistoryDateFrom(e.target.value)}
                    max={historyDateTo || undefined}
                    className="bg-white border border-slate-200 rounded-xl px-2.5 py-2 text-xs text-slate-800"
                  />
                  <input
                    type="date"
                    value={historyDateTo}
                    onChange={e => setHistoryDateTo(e.target.value)}
                    min={historyDateFrom || undefined}
                    className="bg-white border border-slate-200 rounded-xl px-2.5 py-2 text-xs text-slate-800"
                  />
                  {(historySearch || historyDateFrom || historyDateTo) && (
                    <button
                      type="button"
                      onClick={() => { setHistorySearch(''); setHistoryDateFrom(''); setHistoryDateTo(''); }}
                      className="text-xs text-slate-500 hover:text-slate-900 font-bold px-2 py-1.5 cursor-pointer"
                    >
                      Limpiar
                    </button>
                  )}
                </div>
                {historyTab === 'invoices' && fiscalDocNotice && (
                  <div className="rounded-xl border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-800 flex items-center justify-between gap-2">
                    <span>{fiscalDocNotice}</span>
                    <button type="button" onClick={() => setFiscalDocNotice(null)} className="text-blue-500 hover:text-blue-800 cursor-pointer">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>

              <div className="flex-1 overflow-y-auto px-4 pb-4 pt-1">
                <div className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden">
                  {historyTab === 'invoices' ? (
                    filteredFiscalDocs.length === 0 ? (
                      <div className="py-16 text-center text-sm text-slate-400">
                        {loadingFiscalDocs
                          ? 'Cargando facturas creadas...'
                          : fiscalDocs.length === 0
                            ? 'Aún no hay facturas o comprobantes registrados.'
                            : 'Sin resultados para el filtro/rango de fechas actual.'}
                      </div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs">
                          <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-[11px] text-slate-600 font-bold uppercase">
                            <tr>
                              <th className="text-left py-2.5 px-4">Fecha</th>
                              <th className="text-left py-2.5 px-2">Turno</th>
                              <th className="text-left py-2.5 px-2">Tipo / Número</th>
                              <th className="text-left py-2.5 px-2">Cliente</th>
                              <th className="text-left py-2.5 px-2">Surtidor / Pago</th>
                              <th className="text-center py-2.5 px-2">Estado</th>
                              <th className="text-right py-2.5 px-2">Total</th>
                              <th className="text-right py-2.5 px-4">Acciones</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {filteredFiscalDocs.map(doc => {
                              const badge = FISCAL_STATUS_BADGE[doc.status] || {
                                label: doc.status,
                                cls: 'bg-slate-100 text-slate-600 border-slate-200',
                              };
                              const typeLbl =
                                doc.document_type === '01'
                                  ? 'FE'
                                  : doc.document_type === '07'
                                    ? 'NC'
                                    : doc.country_code === 'PE'
                                      ? 'BV'
                                      : 'TE';
                              const totalVal = String((doc.totals as Record<string, unknown>)?.grand_total ?? '0.00');
                              return (
                                <tr key={doc.id} className="hover:bg-slate-50">
                                  <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                                    <span className="block">
                                      {(doc.emitted_at || doc.created_at || '').slice(0, 16).replace('T', ' ')}
                                    </span>
                                    {doc.dispensed_at && (
                                      <span className="block text-[10px] text-blue-700/80" title="Hora original de despacho">
                                        Desp: {doc.dispensed_at}
                                      </span>
                                    )}
                                  </td>
                                  <td className="py-2.5 px-2 font-mono text-[11px] font-semibold text-slate-600 whitespace-nowrap">
                                    {doc.shift_id || '—'}
                                  </td>
                                  <td className="py-2.5 px-2 whitespace-nowrap">
                                    <span className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-black mr-1.5 ${
                                      typeLbl === 'FE'
                                        ? 'bg-blue-100 text-blue-800'
                                        : typeLbl === 'NC'
                                          ? 'bg-rose-100 text-rose-700'
                                          : 'bg-amber-100 text-amber-800'
                                    }`}>
                                      {typeLbl}
                                    </span>
                                    <span className="font-mono font-bold text-slate-900">
                                      {doc.consecutive || `#${doc.id}`}
                                    </span>
                                    {doc.vehicle_plate && (
                                      <span className="ml-1.5 text-[10px] font-mono text-amber-700">
                                        {doc.vehicle_plate}
                                      </span>
                                    )}
                                  </td>
                                  <td className="py-2.5 px-2 text-slate-700 font-medium max-w-[200px]">
                                    <span className="block truncate">
                                      {doc.receiver?.rznSocial || doc.receiver?.name || 'Clientes Varios'}
                                    </span>
                                    {(doc.observations || doc.notes) && (
                                      <span
                                        title={doc.observations || doc.notes || ''}
                                        className="block truncate text-[10px] font-normal text-slate-500"
                                      >
                                        Obs: {doc.observations || doc.notes}
                                      </span>
                                    )}
                                  </td>
                                  <td className="py-2.5 px-2 text-slate-500 whitespace-nowrap">
                                    {doc.pump_label || '—'}{doc.payment_label ? ` · ${doc.payment_label}` : ''}
                                  </td>
                                  <td className="py-2.5 px-2 text-center">
                                    <span className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-bold whitespace-nowrap ${badge.cls}`}>
                                      {badge.label}
                                    </span>
                                    {doc.last_error && (
                                      <p title={doc.last_error} className="mt-0.5 max-w-[180px] mx-auto truncate text-[10px] text-rose-600">
                                        {doc.last_error}
                                      </p>
                                    )}
                                  </td>
                                  <td className="py-2.5 px-2 text-right font-mono font-black text-slate-900 whitespace-nowrap">
                                    {doc.currency} {totalVal}
                                  </td>
                                  <td className="py-2.5 px-4 text-right whitespace-nowrap">
                                    <div className="inline-flex items-center gap-1">
                                      <button
                                        type="button"
                                        disabled={fiscalDocBusyId === doc.id}
                                        onClick={() => void handleFiscalReprint(doc)}
                                        title="Reimprimir térmica"
                                        className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-blue-50 hover:text-blue-700 hover:border-blue-200 cursor-pointer disabled:opacity-50"
                                      >
                                        {fiscalDocBusyId === doc.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Printer className="w-3.5 h-3.5" />}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => printFiscalReceiptWindow(doc)}
                                        title="Ver tiquete"
                                        className="rounded-lg border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-100 cursor-pointer"
                                      >
                                        <FileText className="w-3.5 h-3.5" />
                                      </button>
                                      {(doc.status === 'contingency_retry' || doc.status === 'rejected') && (
                                        <button
                                          type="button"
                                          disabled={fiscalDocBusyId === doc.id}
                                          onClick={() => void handleFiscalRetry(doc)}
                                          title="Reintentar emisión"
                                          className="rounded-lg border border-amber-200 bg-amber-50 p-1.5 text-amber-700 hover:bg-amber-100 cursor-pointer disabled:opacity-50"
                                        >
                                          <RefreshCw className="w-3.5 h-3.5" />
                                        </button>
                                      )}
                                      {canIssueInvoice &&
                                        doc.document_type === '03' &&
                                        (doc.status === 'sent' || doc.status === 'accepted' || doc.status === 'accepted_with_observations') && (
                                          <button
                                            type="button"
                                            disabled={fiscalDocBusyId === doc.id}
                                            onClick={() => openConvertModal(doc)}
                                            title="Convertir Tiquete/Boleta a Factura Electrónica (emite NC y nueva FE)"
                                            className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2 py-1 text-[10px] font-extrabold text-blue-700 hover:bg-blue-100 cursor-pointer disabled:opacity-50"
                                          >
                                            <ArrowRightLeft className="w-3 h-3" />
                                            <span>FE</span>
                                          </button>
                                        )}
                                      {(doc.document_type === '01' || doc.document_type === '03') &&
                                        (doc.status === 'sent' || doc.status === 'accepted' || doc.status === 'accepted_with_observations') && (
                                          <button
                                            type="button"
                                            disabled={fiscalDocBusyId === doc.id}
                                            onClick={() => void handleFiscalCreditNote(doc)}
                                            title="Emitir Nota de Crédito"
                                            className="rounded-lg border border-rose-200 bg-rose-50 p-1.5 text-rose-600 hover:bg-rose-100 cursor-pointer disabled:opacity-50"
                                          >
                                            <RotateCcw className="w-3.5 h-3.5" />
                                          </button>
                                        )}
                                    </div>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )
                  ) : filteredHistory.length === 0 ? (
                    <div className="py-16 text-center text-sm text-slate-400">
                      {history.length === 0
                        ? 'Aún no se ha cobrado ninguna venta en este turno.'
                        : 'Sin resultados para el filtro/rango de fechas actual.'}
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-[11px] text-slate-600 font-bold uppercase">
                          <tr>
                            <th className="text-left py-2.5 px-4">Hora</th>
                            <th className="text-left py-2.5 px-2">Turno</th>
                            <th className="text-left py-2.5 px-2">Cara</th>
                            <th className="text-left py-2.5 px-2">Combustible</th>
                            <th className="text-left py-2.5 px-2">Pago / Doc</th>
                            <th className="text-right py-2.5 px-2">{unitMeasure}</th>
                            <th className="text-right py-2.5 px-4">Monto</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {filteredHistory.map(t => (
                            <tr key={t.id} className="hover:bg-slate-50">
                              <td className="py-2.5 px-4 text-slate-500 font-mono whitespace-nowrap">{t.dateTime}</td>
                              <td className="py-2.5 px-2 font-mono text-[11px] font-semibold text-slate-600 whitespace-nowrap">{t.shiftId || shiftId || '—'}</td>
                              <td className="py-2.5 px-2 text-slate-900 font-bold whitespace-nowrap">{t.pumpName || `Cara ${t.pumpId}`}</td>
                              <td className="py-2.5 px-2 whitespace-nowrap">
                                <span className="inline-flex items-center gap-1.5">
                                  <span className={`w-2 h-2 rounded-full ${NOZZLE_DOT(t.fuelType)}`} />
                                  <span className="text-slate-700 font-semibold">{FUEL_LABEL(t.fuelType)}</span>
                                </span>
                              </td>
                              <td className="py-2.5 px-2 text-slate-600 whitespace-nowrap">{t.paymentType || '—'}</td>
                              <td className="py-2.5 px-2 text-right text-slate-700 font-mono whitespace-nowrap">{t.volume.toFixed(2)} {curUnit}</td>
                              <td className="py-2.5 px-4 text-right text-slate-900 font-mono font-black whitespace-nowrap">{displayCur}{t.amount.toFixed(2)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="px-4 pt-3 pb-2">
                <h2 className="text-xs font-extrabold uppercase tracking-wider text-slate-900 mb-2">
                  Surtidores · {activeMenuLabel}
                </h2>
            <div className="flex items-center gap-3">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  value={localSearch}
                  onChange={e => setLocalSearch(e.target.value)}
                  placeholder="Buscar cara, combustible o estado..."
                  className="w-full rounded-xl border border-slate-200 bg-white pl-10 pr-8 py-2 text-sm text-slate-800 placeholder:text-slate-400 shadow-2xs focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
                />
                {localSearch && (
                  <button
                    type="button"
                    onClick={() => setLocalSearch('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
              <span className="text-xs font-semibold text-slate-500 whitespace-nowrap shrink-0">
                {filtered.length} {filtered.length === 1 ? 'cara' : 'caras'} · {pendingPumpCount} pend.
              </span>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto px-4 pb-4 pt-1">
            {filtered.length === 0 ? (
              <div className="py-16 text-center text-sm text-slate-500">
                No hay surtidores en esta categoría.
              </div>
            ) : (
              <div className="flex flex-wrap items-stretch gap-2.5 content-start">
                {filtered.map(d => {
                  const status = dispenserStatus(d);
                  const pumpPending = dispenserPendingLines(d);
                  const pendingCount = pumpPending.length;
                  const getLineTs = (l: SaleLine) => {
                    const parsed = Date.parse(l.dateTime || '');
                    return Number.isFinite(parsed) ? parsed : (l.createdAt || 0);
                  };
                  const latestPending = pendingCount > 0
                    ? pumpPending.reduce((best, curr) => (getLineTs(curr) >= getLineTs(best) ? curr : best))
                    : null;
                  const someInOrder = pendingCount > 0 && pumpPending.some(p => orderIdSet.has(p.id));
                  const allInOrder = pendingCount > 0 && pumpPending.every(p => orderIdSet.has(p.id));
                  const dispensing = isDispensingStatus(status);
                  const activeNozzle = d.nozzles.find(n => isDispensingStatus(n.status)) || null;
                  const readyNozzle = !activeNozzle ? (d.nozzles.find(n => n.status === 'Ready') || null) : null;
                  const firstFuel = d.nozzles[0]?.fuelType || 'Regular Unleaded';
                  const canPreauth = status === 'Idle' && pendingCount === 0 && !!onPreAuthorize && preAuthAvailable;
                  const style = STATUS_CARD[status] || STATUS_CARD.Idle;

                  // Lectura digital tipo display de surtidor (Monto / Volumen / Precio)
                  // Muestra solo la cara (1–6 mangueras asociadas internamente).
                  // En reposo muestra 0; con ventas pendientes muestra únicamente la última.
                  const lcdAmount = activeNozzle
                    ? activeNozzle.currentAmount
                    : latestPending
                      ? latestPending.amount
                      : 0;
                  const lcdVolume = activeNozzle
                    ? activeNozzle.currentVolume
                    : latestPending
                      ? latestPending.volume
                      : 0;
                  const lcdPrice = activeNozzle
                    ? (activePrices[activeNozzle.fuelType] || 0)
                    : latestPending
                      ? (latestPending.volume > 0
                          ? latestPending.amount / latestPending.volume
                          : (activePrices[latestPending.fuelType] || 0))
                      : readyNozzle
                        ? (activePrices[readyNozzle.fuelType] || 0)
                        : (activePrices[firstFuel] || 0);
                  const isLiveOrPending = Boolean(activeNozzle) || pendingCount > 0;
                  const hasFooter =
                    Boolean(dispensing && onEmergencyStop && activeNozzle) ||
                    Boolean(readyNozzle && onQuickAuthorize) ||
                    pendingCount > 0 ||
                    Boolean(d.isBlocked) ||
                    canPreauth;

                  const handleTileClick = () => {
                    if (pendingCount > 0) {
                      openPumpSalesModal(d.id);
                      return;
                    }
                    if (dispensing && onEmergencyStop && activeNozzle) {
                      setStopConfirm({ dispenserId: d.id, fuelType: activeNozzle.fuelType });
                      return;
                    }
                    if (onToggleBlock) {
                      onToggleBlock(d.id);
                    }
                  };

                  return (
                    <div
                      key={d.id}
                      role="button"
                      tabIndex={0}
                      onClick={handleTileClick}
                      onKeyDown={e => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleTileClick();
                        }
                      }}
                      title={
                        pendingCount > 0
                          ? `Cara ${d.id}: ver ${pendingCount} venta(s) pendiente(s)`
                          : dispensing
                            ? `Cara ${d.id}: detener despacho`
                            : d.isBlocked
                              ? `Cara ${d.id}: clic para desbloquear`
                              : onToggleBlock
                                ? `Cara ${d.id}: clic para bloquear`
                                : `Cara ${d.id}`
                      }
                      className={`group flex flex-col min-w-[148px] w-fit max-w-full shrink-0 rounded-2xl border shadow-sm cursor-pointer overflow-hidden transition-all hover:shadow-md active:scale-[0.99] ${style.cardBg} ${style.border} ${
                        allInOrder
                          ? 'ring-2 ring-emerald-500/40'
                          : someInOrder
                            ? 'ring-2 ring-blue-500/35'
                            : ''
                      }`}
                    >
                      {/* Cabecera compacta: únicamente la cara */}
                      <div className={`flex items-center justify-between gap-2 px-2.5 py-1.5 border-b ${style.headerBg} ${style.headerBorder}`}>
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className={`relative w-2 h-2 rounded-full shrink-0 shadow-xs ${STATUS_DOT[status] || 'bg-slate-400'}`}>
                            {dispensing && <span className="absolute inset-0 rounded-full animate-ping bg-emerald-200" />}
                          </span>
                          <span className={`text-xs font-black tracking-tight whitespace-nowrap ${style.titleText}`}>
                            Cara {d.id}
                          </span>
                        </div>

                        {pendingCount > 0 ? (
                          <span
                            className={`min-w-4.5 h-4.5 px-1 rounded-full font-mono text-[10px] font-black flex items-center justify-center shrink-0 shadow-xs ${
                              allInOrder
                                ? 'bg-emerald-600 text-white'
                                : 'bg-rose-600 text-white'
                            }`}
                          >
                            {allInOrder ? <Check className="w-2.5 h-2.5" /> : pendingCount}
                          </span>
                        ) : d.isBlocked ? (
                          <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-white/20 text-white shrink-0">
                            <Lock className="w-3 h-3" />
                          </span>
                        ) : (
                          <span
                            className={`inline-flex h-5 w-5 items-center justify-center rounded-full transition-colors shrink-0 ${
                              dispensing
                                ? 'bg-white/15 text-emerald-100'
                                : status === 'Ready'
                                  ? 'bg-slate-950/10 text-slate-900'
                                  : 'bg-white/80 text-slate-300 group-hover:bg-amber-50 group-hover:text-amber-600'
                            }`}
                          >
                            <Unlock className="w-3 h-3" />
                          </span>
                        )}
                      </div>

                      {/* Pantalla digital compacta: crece hacia la derecha según cifras */}
                      <div className="p-2 flex-1 flex flex-col justify-center">
                        <div className="rounded-xl bg-gradient-to-b from-[#0b192c] to-[#0f2440] p-1.5 border border-slate-800/80 shadow-inner space-y-1">
                          {/* Monto */}
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="text-[8px] font-bold uppercase tracking-wider text-sky-300/80 shrink-0 pl-0.5">
                              Monto
                            </span>
                            <div className="flex-1 rounded-md bg-[#07111f]/90 border border-sky-400/20 px-1.5 py-0.5 text-right">
                              <span
                                className={`font-mono tabular-nums text-[13px] font-black tracking-tight leading-none block whitespace-nowrap ${
                                  activeNozzle
                                    ? 'text-emerald-400'
                                    : pendingCount > 0
                                      ? 'text-sky-100'
                                      : 'text-sky-300/35'
                                }`}
                              >
                                {displayCur}{lcdAmount.toFixed(2)}
                              </span>
                            </div>
                          </div>

                          {/* Volumen */}
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="text-[8px] font-bold uppercase tracking-wider text-sky-300/80 shrink-0 pl-0.5">
                              Vol ({curUnit})
                            </span>
                            <div className="flex-1 rounded-md bg-[#07111f]/90 border border-sky-400/15 px-1.5 py-0.5 text-right">
                              <span
                                className={`font-mono tabular-nums text-[11px] font-extrabold tracking-tight leading-none block whitespace-nowrap ${
                                  isLiveOrPending ? 'text-sky-200' : 'text-sky-300/35'
                                }`}
                              >
                                {lcdVolume.toFixed(2)}
                              </span>
                            </div>
                          </div>

                          {/* Precio */}
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="text-[8px] font-bold uppercase tracking-wider text-sky-300/80 shrink-0 pl-0.5">
                              Precio
                            </span>
                            <div className="flex-1 rounded-md bg-[#07111f]/90 border border-amber-400/15 px-1.5 py-0.5 text-right">
                              <span className="font-mono tabular-nums text-[11px] font-bold tracking-tight leading-none block whitespace-nowrap text-amber-300/90">
                                {displayCur}{lcdPrice.toFixed(2)}
                              </span>
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* Pie ultra-limpio (solo cuando hay acción o estado relevante) */}
                      {hasFooter && (
                        <div className="flex items-center justify-between gap-1.5 px-2 pb-2 mt-auto">
                          {dispensing && onEmergencyStop && activeNozzle ? (
                            <button
                              type="button"
                              onClick={e => {
                                e.stopPropagation();
                                setStopConfirm({ dispenserId: d.id, fuelType: activeNozzle.fuelType });
                              }}
                              className="w-full flex items-center justify-center gap-1 rounded-lg bg-white hover:bg-rose-50 py-1 text-[10px] font-extrabold text-rose-700 cursor-pointer shadow-xs transition-colors"
                            >
                              <Square className="w-2.5 h-2.5 fill-current" />
                              Parar
                            </button>
                          ) : readyNozzle && onQuickAuthorize ? (
                            <button
                              type="button"
                              onClick={e => {
                                e.stopPropagation();
                                onQuickAuthorize(d.id, readyNozzle.fuelType);
                              }}
                              className="w-full flex items-center justify-center gap-1 rounded-lg bg-slate-900 hover:bg-slate-800 py-1 text-[10px] font-extrabold text-white cursor-pointer shadow-xs transition-colors"
                            >
                              <Zap className="w-3 h-3" />
                              Autorizar
                            </button>
                          ) : pendingCount > 0 ? (
                            <div
                              className={`w-full flex items-center justify-between gap-2 rounded-lg px-2 py-0.5 text-[10px] font-extrabold whitespace-nowrap ${
                                allInOrder
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : 'bg-blue-50 text-blue-700 border border-blue-200'
                              }`}
                            >
                              <span>{pendingCount} {pendingCount === 1 ? 'venta' : 'ventas'}</span>
                              <span>{allInOrder ? 'En orden' : '→'}</span>
                            </div>
                          ) : d.isBlocked ? (
                            <span className="w-full rounded-lg bg-white/20 border border-white/30 px-2 py-0.5 text-center text-[10px] font-bold text-white whitespace-nowrap">
                              Bloqueada
                            </span>
                          ) : canPreauth ? (
                            <button
                              type="button"
                              onClick={e => {
                                e.stopPropagation();
                                onPreAuthorize!(d.id, firstFuel);
                              }}
                              className="w-full rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 py-0.5 text-[10px] font-extrabold text-blue-700 cursor-pointer transition-colors"
                            >
                              Prepago
                            </button>
                          ) : null}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
            </>
          )}
        </section>

        {/* COLUMNA 3: ORDEN (Calcado de Facturación Orba · Caja) */}
        <aside className="bg-white border-t lg:border-t-0 lg:border-l border-slate-200 flex flex-col min-w-0 min-h-0">
          {/* Cabecera ORDEN */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 border-b border-slate-200 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="text-xs font-extrabold uppercase tracking-wider text-slate-900">Orden</h2>
              {orderLines.length > 0 && (
                <span className="rounded-full bg-blue-50 border border-blue-200 px-2 py-0.5 text-[10px] font-black text-blue-700 font-mono">
                  {orderLines.length}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={openCustomerModal}
              className="text-xs font-extrabold text-blue-600 hover:text-blue-800 cursor-pointer"
            >
              {attachedCustomer ? 'Cambiar' : '+ Cliente'}
            </button>
          </div>

          {/* Acordeón de detalles */}
          <div className="border-b border-slate-200 border-l-4 border-l-blue-500 bg-slate-50/70 shrink-0">
            <button
              type="button"
              onClick={() => setDetailsExpanded(v => !v)}
              className="w-full flex items-center justify-between px-3.5 py-2 text-left text-xs font-semibold text-slate-700 cursor-pointer"
            >
              <span className="truncate">
                {terminalCode} · {cashierName || 'Operador'}
                {attachedCustomer?.name ? ` · ${attachedCustomer.name}` : ''}
              </span>
              {detailsExpanded ? <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" /> : <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />}
            </button>
            {detailsExpanded && (
              <div className="px-3.5 pb-3 pt-1 space-y-2 text-xs text-slate-700 border-t border-slate-200/70 bg-white/80">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <span className="text-[10px] uppercase font-bold text-slate-400 block">Sucursal</span>
                    <span className="font-semibold">{branchInfo?.name || 'Estación Principal'}</span>
                  </div>
                  <div>
                    <span className="text-[10px] uppercase font-bold text-slate-400 block">Condición</span>
                    <select
                      value={conditionOfSale}
                      onChange={e => setConditionOfSale(e.target.value as '01' | '02')}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-semibold"
                    >
                      <option value="01">Contado</option>
                      <option value="02">Crédito</option>
                    </select>
                  </div>
                </div>
                {conditionOfSale === '02' && (
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-bold text-slate-500">Plazo (días):</span>
                    <input
                      type="number"
                      min={1}
                      value={creditDays}
                      onChange={e => setCreditDays(Math.max(1, Number(e.target.value) || 15))}
                      className="w-20 rounded-lg border border-slate-200 px-2 py-1 font-mono text-xs"
                    />
                  </div>
                )}
                {isPe && (
                  <div className="relative">
                    <Car className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      value={vehiclePlate}
                      onChange={e => setVehiclePlate(e.target.value.toUpperCase())}
                      placeholder="Placa / Matrícula (attr. 7000)"
                      className="w-full rounded-lg border border-slate-200 pl-8 pr-2.5 py-1.5 font-mono text-xs uppercase"
                    />
                  </div>
                )}
                {attachedCustomer && (
                  <div className="rounded-lg border border-blue-200 bg-blue-50/60 p-2 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-bold text-slate-900 truncate">{attachedCustomer.name || 'Sin nombre'}</p>
                      <p className="text-[11px] font-mono text-slate-600">{attachedCustomer.identification}</p>
                      {attachedCustomer.email && <p className="text-[10px] text-slate-500 truncate">{attachedCustomer.email}</p>}
                    </div>
                    <button
                      type="button"
                      onClick={removeAttachedCustomer}
                      className="text-[11px] font-bold text-rose-600 hover:underline shrink-0 cursor-pointer"
                    >
                      Quitar
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Entrada rápida de cara */}
          <div className="flex items-center gap-2 px-3 py-2.5 border-b border-slate-100 shrink-0">
            <input
              value={quickAddPump}
              onChange={e => setQuickAddPump(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleQuickAddByPump(); } }}
              placeholder="Cara # rápida (ej. 1)"
              className="flex-1 min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-800 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={handleQuickAddByPump}
              className="rounded-xl bg-gradient-to-r from-[#1d2cff] to-[#2563eb] px-3.5 py-1.5 text-xs font-bold text-white hover:opacity-95 cursor-pointer shrink-0"
            >
              Agregar
            </button>
            {pendingAll.length > 0 && (
              <button
                type="button"
                onClick={addAllPendingToOrder}
                title="Cargar todas las ventas pendientes"
                className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-100 cursor-pointer shrink-0"
              >
                Todas ({pendingAll.length})
              </button>
            )}
          </div>

          {/* Tabla de líneas en la orden */}
          <div className="flex-1 overflow-y-auto min-h-[120px]">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-white border-b border-slate-200 text-[11px] font-bold text-slate-600">
                <tr>
                  <th className="py-2 pl-3 pr-1 text-left w-7">#</th>
                  <th className="py-2 px-1 text-left">Descripción</th>
                  <th className="py-2 px-1 text-right">Cant</th>
                  <th className="py-2 px-1 text-right">Precio</th>
                  <th className="py-2 pl-1 pr-3 text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {orderLines.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-sm text-slate-400">
                      Sin despachos en la orden
                    </td>
                  </tr>
                ) : (
                  orderLines.map((item, idx) => {
                    const unitPrice = item.volume > 0 ? item.amount / item.volume : item.amount;
                    const rowSelected = selectedOrderIdx === idx;
                    return (
                      <tr
                        key={item.id}
                        onClick={() => setSelectedOrderIdx(rowSelected ? null : idx)}
                        className={`border-b border-slate-100 cursor-pointer transition-colors ${
                          rowSelected ? 'bg-blue-50 text-blue-950' : 'hover:bg-slate-50 text-slate-800'
                        }`}
                      >
                        <td className="py-2.5 pl-3 pr-1 font-mono text-slate-500">{idx + 1}</td>
                        <td className="py-2.5 px-1">
                          <span className="font-bold block leading-tight">
                            Cara {item.dispenserId} · {FUEL_LABEL(item.fuelType)}
                          </span>
                          <span className="text-[10px] font-mono text-slate-400">{item.dateTime}</span>
                        </td>
                        <td className="py-2.5 px-1 text-right font-mono">{item.volume.toFixed(2)}{curUnit}</td>
                        <td className="py-2.5 px-1 text-right font-mono text-slate-500">{displayCur}{unitPrice.toFixed(0)}</td>
                        <td className="py-2.5 pl-1 pr-3 text-right font-mono font-black">{displayCur}{item.amount.toFixed(2)}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          {distinctPumpsInOrder > 1 && (
            <div className="mx-3 mb-1 flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] font-bold text-amber-800">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>Combinando {distinctPumpsInOrder} caras ({orderLines.length} despachos)</span>
            </div>
          )}

          {/* 6 cajas resumen (3×2 igual a Facturación Orba · Caja) */}
          <div className="grid grid-cols-3 gap-2 px-3 pt-2.5 shrink-0 border-t border-slate-100">
            <div className="rounded-xl border border-slate-200 bg-white px-2.5 py-2">
              <span className="block text-[10px] font-bold uppercase text-slate-500">Cantidad</span>
              <strong className="font-mono text-sm font-black text-slate-900">{orderLines.length}</strong>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white px-2.5 py-2">
              <span className="block text-[10px] font-bold uppercase text-slate-500">Subtotal</span>
              <strong className="font-mono text-sm font-black text-slate-900">{displayCur}{taxPreview.base.toFixed(2)}</strong>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white px-2.5 py-2">
              <span className="block text-[10px] font-bold uppercase text-slate-500">Impuestos</span>
              <strong className="font-mono text-sm font-black text-slate-900">{displayCur}{taxPreview.tax.toFixed(2)}</strong>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white px-2.5 py-2">
              <span className="block text-[10px] font-bold uppercase text-slate-500">Volumen</span>
              <strong className="font-mono text-sm font-black text-slate-900">{orderVolume.toFixed(2)} {curUnit}</strong>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white px-2.5 py-2">
              <span className="block text-[10px] font-bold uppercase text-slate-500">Total</span>
              <strong className="font-mono text-sm font-black text-blue-600">{displayCur}{orderTotal.toFixed(2)}</strong>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white px-2.5 py-2">
              <span className="block text-[10px] font-bold uppercase text-slate-500">Saldo</span>
              <strong className="font-mono text-sm font-black text-amber-700">{displayCur}{orderTotal.toFixed(2)}</strong>
            </div>
          </div>

          {orderError && !checkoutModalOpen && (
            <div className="mx-3 mt-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 shrink-0">
              {orderError}
            </div>
          )}

          {/* Botón principal de cobro */}
          <div className="p-3 shrink-0">
            <button
              type="button"
              disabled={!canCollect || orderLines.length === 0 || submitting}
              onClick={openCheckoutModal}
              className="w-full min-h-[48px] rounded-xl bg-gradient-to-r from-[#1d2cff] to-[#2563eb] px-4 text-sm font-extrabold text-white shadow-md hover:opacity-95 disabled:from-[#818cf8] disabled:to-[#93a5fd] disabled:opacity-75 disabled:cursor-not-allowed cursor-pointer transition-all flex items-center justify-center gap-2"
            >
              {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{checkoutBtnText}</span>
            </button>
          </div>
        </aside>
      </div>

      {/* ── Modal Unificado de Cobro (comprobante, forma de pago y efectivo) ── */}
      {checkoutModalOpen && (() => {
        const rec = attachedCustomer;
        const cleanId = (rec?.identification || '').trim();
        const cleanDigits = cleanId.replace(/\D/g, '');
        const cleanName = (rec?.name || '').trim();
        const cleanEmail = (rec?.email || '').trim();
        const needsCustomer =
          (isPe && docType === '03' && orderTotal >= 700 && (!cleanId || cleanId === '00000000')) ||
          (isPe && docType === '01' && (cleanDigits.length !== 11 || !cleanName)) ||
          (!isPe && docType === '01' && (!cleanId || cleanId === '00000000' || !cleanName || !cleanEmail || !cleanEmail.includes('@')));

        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4"
            onClick={() => { if (!submitting) setCheckoutModalOpen(false); }}
          >
            <div
              className="w-full max-w-lg max-h-[90vh] rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl flex flex-col overflow-hidden"
              onClick={e => e.stopPropagation()}
            >
              {/* Header */}
              <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 shrink-0">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-blue-50 border border-blue-200 text-blue-600 flex items-center justify-center shrink-0">
                    <Receipt className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-black text-slate-900">Cobrar orden</h3>
                    <p className="text-xs text-slate-500">
                      {orderLines.length} {orderLines.length === 1 ? 'despacho' : 'despachos'} · {orderVolume.toFixed(2)} {curUnit}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setCheckoutModalOpen(false)}
                  aria-label="Cerrar ventana de cobro"
                  className="text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Cuerpo scrollable */}
              <div className="p-5 space-y-4 overflow-y-auto">
                {/* 1. Total a cobrar */}
                <div className="rounded-xl bg-[#1b365d] px-4 py-3.5 flex items-center justify-between text-white">
                  <div>
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-300 block">Total a cobrar</span>
                    {isPe && (
                      <span className="text-[10px] font-mono text-slate-300/90">
                        Gravado {displayCur}{taxPreview.base.toFixed(2)} · IGV {displayCur}{taxPreview.tax.toFixed(2)}
                      </span>
                    )}
                  </div>
                  <span className="font-mono text-2xl font-black">{displayCur}{orderTotal.toFixed(2)}</span>
                </div>

                {/* Separación explícita: hora de despacho vs. hora de emisión fiscal */}
                {orderDispensedSummary && (
                  <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="inline-flex items-center gap-1.5 text-slate-700 font-semibold">
                      <Clock className="w-3.5 h-3.5 text-blue-600 shrink-0" />
                      <span>Despacho: <strong className="font-mono text-slate-900">{orderDispensedSummary}</strong></span>
                    </span>
                    <span className="text-[10px] font-bold text-slate-500">
                      Emisión fiscal: hora actual ({isPe ? 'SUNAT' : 'Hacienda'})
                    </span>
                  </div>
                )}

                {/* Resumen de consolidación cuando hay varias transacciones */}
                {orderLines.length > 1 && (
                  <div className="rounded-xl border border-blue-200 bg-blue-50/50 overflow-hidden">
                    <div className="flex items-center justify-between px-3 py-2 border-b border-blue-100 text-[11px] font-extrabold text-blue-900">
                      <span>Se emitirá 1 solo comprobante con {orderLines.length} transacciones</span>
                      <span className="font-mono">{orderVolume.toFixed(2)} {curUnit}</span>
                    </div>
                    <div className="max-h-28 overflow-y-auto divide-y divide-blue-100/70 bg-white/80">
                      {orderLines.map(line => (
                        <div key={line.id} className="flex items-center justify-between gap-2 px-3 py-1.5 text-[11px]">
                          <span className="font-semibold text-slate-700 truncate">
                            Cara {line.dispenserId} · {FUEL_LABEL(line.fuelType)}
                          </span>
                          <div className="flex items-center gap-2 shrink-0 font-mono">
                            <span className="text-slate-500">{line.volume.toFixed(2)} {curUnit}</span>
                            <span className="font-bold text-slate-900">{displayCur}{line.amount.toFixed(2)}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* 2. Tipo de comprobante */}
                <div className="space-y-2">
                  <label className="block text-[11px] font-extrabold uppercase tracking-wide text-slate-600">
                    Tipo de comprobante
                  </label>
                  <div className={`grid gap-2 ${canIssueInvoice ? 'grid-cols-2' : 'grid-cols-1'}`}>
                    <button
                      type="button"
                      onClick={() => { setDocType('03'); setOrderError(null); }}
                      className={`flex flex-col items-start rounded-xl border-2 px-3.5 py-2.5 text-left cursor-pointer transition-all ${
                        docType === '03'
                          ? 'border-blue-600 bg-blue-50 text-blue-950 shadow-xs'
                          : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      <div className="flex items-center justify-between w-full gap-1">
                        <span className="text-xs font-black">
                          {isPe ? 'Boleta de Venta' : 'Tiquete Electrónico'}
                        </span>
                        <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-black ${
                          docType === '03' ? 'bg-blue-600 text-white' : 'bg-amber-100 text-amber-800'
                        }`}>
                          {docCodeReceipt}
                        </span>
                      </div>
                      <span className="text-[10px] text-slate-500 mt-0.5">Consumidor final · rápido</span>
                    </button>

                    {canIssueInvoice && (
                      <button
                        type="button"
                        onClick={() => { setDocType('01'); setOrderError(null); }}
                        className={`flex flex-col items-start rounded-xl border-2 px-3.5 py-2.5 text-left cursor-pointer transition-all ${
                          docType === '01'
                            ? 'border-blue-600 bg-blue-50 text-blue-950 shadow-xs'
                            : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center justify-between w-full gap-1">
                          <span className="text-xs font-black">Factura Electrónica</span>
                          <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-black ${
                            docType === '01' ? 'bg-blue-600 text-white' : 'bg-blue-100 text-blue-800'
                          }`}>
                            FE
                          </span>
                        </div>
                        <span className="text-[10px] text-slate-500 mt-0.5">Con datos fiscales del cliente</span>
                      </button>
                    )}
                  </div>

                  {/* Bloque de cliente para FE, Boleta >= 700 o si ya hay cliente adjunto */}
                  {(docType === '01' || (isPe && docType === '03' && orderTotal >= 700) || Boolean(attachedCustomer)) && (
                    <div
                      className={`rounded-xl border px-3.5 py-2.5 flex items-center justify-between gap-2 ${
                        needsCustomer
                          ? 'border-amber-300 bg-amber-50 text-amber-900'
                          : 'border-blue-200 bg-blue-50/50 text-slate-800'
                      }`}
                    >
                      <div className="min-w-0">
                        {attachedCustomer ? (
                          <>
                            <p className="text-xs font-bold truncate">{attachedCustomer.name || 'Sin nombre'}</p>
                            <p className="text-[11px] font-mono text-slate-600 truncate">
                              {attachedCustomer.identification || 'Sin identificación'}
                              {attachedCustomer.email ? ` · ${attachedCustomer.email}` : ''}
                            </p>
                          </>
                        ) : (
                          <p className="text-xs font-semibold">
                            {isPe && docType === '03'
                              ? 'Boleta ≥ S/ 700.00 requiere identificación del cliente.'
                              : `Agrega los datos del cliente para ${docHintLabel}.`}
                          </p>
                        )}
                        {needsCustomer && attachedCustomer && (
                          <p className="text-[10px] font-bold text-amber-800 mt-0.5">
                            {isPe ? 'Faltan datos requeridos (RUC 11 díg. y razón social).' : 'Faltan cédula, nombre o correo válido.'}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={openCustomerModal}
                        className="shrink-0 inline-flex items-center gap-1 rounded-lg bg-white border border-slate-300 px-2.5 py-1.5 text-[11px] font-extrabold text-blue-700 hover:bg-blue-50 cursor-pointer"
                      >
                        <UserPlus className="w-3.5 h-3.5" />
                        {attachedCustomer ? 'Cambiar' : 'Agregar'}
                      </button>
                    </div>
                  )}
                </div>

                {/* 2.5 Tarjeta de Flota / Fidelidad (opcional) */}
                <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wide text-slate-700">
                      <CreditCard className="w-3.5 h-3.5 text-blue-600" />
                      Tarjeta de Flota / Fidelidad (opcional)
                    </label>
                    {selectedFleetCard && (
                      <button
                        type="button"
                        onClick={clearFleetSelection}
                        className="text-[10px] font-bold text-rose-600 hover:underline cursor-pointer"
                      >
                        Quitar
                      </button>
                    )}
                  </div>

                  {!selectedFleetCard ? (
                    <div className="space-y-1.5">
                      <div className="flex gap-1.5">
                        <input
                          value={fleetQuery}
                          onChange={e => setFleetQuery(e.target.value)}
                          onKeyDown={e => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void handleLookupFleetCard();
                            }
                          }}
                          placeholder="Código, placa, RFID o titular..."
                          className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs focus:border-blue-500 focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={fleetSearching}
                          onClick={() => void handleLookupFleetCard()}
                          className="inline-flex items-center gap-1 rounded-lg bg-slate-800 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-slate-700 cursor-pointer"
                        >
                          {fleetSearching ? <Loader2 className="w-3 h-3 animate-spin" /> : <Search className="w-3 h-3" />}
                          Buscar
                        </button>
                      </div>
                      {fleetLookupError && (
                        <p className="text-[10px] font-semibold text-amber-700">{fleetLookupError}</p>
                      )}
                      {fleetMatches.length > 0 && (
                        <div className="max-h-36 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200 bg-white">
                          {fleetMatches.map(c => (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => {
                                setSelectedFleetCard(c);
                                setUseFleetCardPayment(c.card_type !== 'loyalty');
                                setFleetMatches([]);
                                setFleetLookupError(null);
                              }}
                              className="flex w-full items-center justify-between px-2.5 py-2 text-left text-xs hover:bg-blue-50 cursor-pointer"
                            >
                              <span className="truncate font-bold text-slate-800">
                                <span className="font-mono">{c.card_code}</span> · {c.holder_name}
                                {c.vehicle_plate ? ` (${c.vehicle_plate})` : ''}
                              </span>
                              <span className="ml-2 shrink-0 font-mono text-[10px] font-bold text-slate-600">
                                {c.card_type === 'loyalty'
                                  ? `${c.points_balance} pts`
                                  : `${displayCur}${c.available_amount.toFixed(2)}`}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div
                      className={`space-y-2 rounded-lg border p-2.5 text-xs ${
                        selectedFleetCard.card_type === 'prepaid'
                          ? 'border-emerald-200 bg-emerald-50/70'
                          : selectedFleetCard.card_type === 'postpaid'
                            ? 'border-blue-200 bg-blue-50/70'
                            : 'border-amber-200 bg-amber-50/70'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-mono font-black text-slate-900 truncate">
                            {selectedFleetCard.card_code} · {selectedFleetCard.holder_name}
                          </p>
                          <p className="text-[10px] text-slate-600">
                            {selectedFleetCard.card_type === 'prepaid'
                              ? `Prepago · Disponible: ${displayCur}${selectedFleetCard.available_amount.toFixed(2)}`
                              : selectedFleetCard.card_type === 'postpaid'
                                ? `Pospago (Crédito) · Disponible: ${displayCur}${selectedFleetCard.available_amount.toFixed(2)}`
                                : `Fidelidad · ${selectedFleetCard.points_balance} pts (+${Math.max(1, Math.round(orderVolume * (selectedFleetCard.points_rate || 1)))} pts aprox.)`}
                          </p>
                        </div>
                        {(selectedFleetCard.identification || selectedFleetCard.email) && (
                          <button
                            type="button"
                            onClick={() => applyFleetCardToCustomer(selectedFleetCard)}
                            className="shrink-0 rounded-md border border-slate-300 bg-white px-2 py-1 text-[10px] font-bold text-blue-700 hover:bg-blue-50 cursor-pointer"
                          >
                            Usar p/ factura
                          </button>
                        )}
                      </div>

                      {selectedFleetCard.card_type !== 'loyalty' && (
                        <label className="flex items-center gap-2 text-[11px] font-bold text-slate-800 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={useFleetCardPayment}
                            onChange={e => setUseFleetCardPayment(e.target.checked)}
                            className="cursor-pointer"
                          />
                          {selectedFleetCard.card_type === 'prepaid'
                            ? 'Descontar del saldo Prepago'
                            : 'Cargar a cuenta Pospago (Crédito)'}
                        </label>
                      )}

                      {(selectedFleetCard.require_odometer || selectedFleetCard.card_type !== 'loyalty') && (
                        <input
                          value={fleetOdometer}
                          onChange={e => setFleetOdometer(e.target.value)}
                          placeholder={
                            selectedFleetCard.require_odometer
                              ? 'Kilometraje / Odómetro (obligatorio) *'
                              : 'Kilometraje / Odómetro (opcional)'
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs focus:border-blue-500 focus:outline-none"
                        />
                      )}
                    </div>
                  )}
                </div>

                {/* 3. Formas de pago */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label className="text-[11px] font-extrabold uppercase tracking-wide text-slate-600">
                      Forma de pago
                    </label>
                    <span className="text-[10px] font-bold text-slate-400 uppercase">
                      {isPe ? 'SUNAT PE' : 'Hacienda CR'}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {activePaymentMethods.map(pm => {
                      const isSelected = pm.id === selectedPaymentObj.id;
                      const fiscalHint = isPe ? `SUNAT PE: ${pm.sunat_code}` : `Hacienda CR: ${pm.hacienda_code}`;
                      return (
                        <button
                          key={pm.id}
                          type="button"
                          title={`${pm.name} (${fiscalHint})`}
                          onClick={() => setSelectedPaymentId(pm.id)}
                          className={`min-h-10 rounded-xl border-2 px-2.5 py-1.5 text-xs font-extrabold uppercase truncate cursor-pointer transition-all ${
                            isSelected
                              ? 'bg-gradient-to-r from-[#1d2cff] to-[#2563eb] border-[#2563eb] text-white shadow-xs'
                              : 'bg-white border-slate-200 text-slate-700 hover:border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          {pm.short_label || pm.name}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 4. Desglose en efectivo */}
                {isCashPayment && (
                  <div className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50/40 p-3.5">
                    <div className="flex items-center gap-2 text-emerald-800">
                      <Banknote className="w-4 h-4 shrink-0" />
                      <label className="text-[11px] font-extrabold uppercase tracking-wide">
                        ¿Con cuánto paga? ({displayCur})
                      </label>
                    </div>

                    <div className="space-y-1.5">
                      <input
                        type="number"
                        autoFocus
                        min="0"
                        step="any"
                        value={cashReceived}
                        onChange={e => setCashReceived(e.target.value)}
                        onKeyDown={e => {
                          if (e.key === 'Enter' && missingCash === 0 && !submitting) {
                            e.preventDefault();
                            void confirmCheckout();
                          }
                        }}
                        placeholder={`Ej. ${orderTotal.toFixed(2)} (vacío = exacto)`}
                        className="w-full rounded-xl border-2 border-slate-200 bg-white px-4 py-2.5 font-mono text-xl font-black text-slate-900 focus:border-blue-500 focus:outline-none"
                      />
                      <div className="grid grid-cols-5 gap-1.5 pt-0.5">
                        <button
                          type="button"
                          onClick={() => setCashReceived(orderTotal.toFixed(2))}
                          className="rounded-lg border border-slate-200 bg-white py-1.5 text-[11px] font-extrabold text-slate-700 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 cursor-pointer transition-colors"
                        >
                          Exacto
                        </button>
                        {quickCashBills.map(bill => (
                          <button
                            key={bill}
                            type="button"
                            onClick={() => setCashReceived(String(bill))}
                            className="rounded-lg border border-slate-200 bg-white py-1.5 font-mono text-[11px] font-extrabold text-slate-700 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 cursor-pointer transition-colors"
                          >
                            {bill >= 1000 ? `${bill / 1000}k` : bill}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Desglose claro: total, recibido y vuelto/faltante */}
                    <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100 text-xs overflow-hidden">
                      <div className="flex items-center justify-between px-3.5 py-2">
                        <span className="font-semibold text-slate-500">Total a cobrar</span>
                        <span className="font-mono font-bold text-slate-900">{displayCur}{orderTotal.toFixed(2)}</span>
                      </div>
                      <div className="flex items-center justify-between px-3.5 py-2">
                        <span className="font-semibold text-slate-500">Monto recibido</span>
                        <span className="font-mono font-bold text-slate-900">
                          {displayCur}{(hasCashInput ? cashReceivedNum : orderTotal).toFixed(2)}
                        </span>
                      </div>
                      <div
                        className={`flex items-center justify-between px-3.5 py-2.5 ${
                          missingCash > 0 ? 'bg-rose-50 text-rose-700' : 'bg-emerald-50 text-emerald-800'
                        }`}
                      >
                        <span className="font-extrabold uppercase tracking-wide">
                          {missingCash > 0 ? 'Faltante' : 'Vuelto / Cambio'}
                        </span>
                        <span className="font-mono text-lg font-black">
                          {displayCur}{(missingCash > 0 ? missingCash : changeDue).toFixed(2)}
                        </span>
                      </div>
                    </div>
                  </div>
                )}

                {/* 5. Observaciones / Otros datos (TE/BV y FE) */}
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowObservationsBox(v => !v)}
                    className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 text-left cursor-pointer hover:bg-slate-100/70 transition-colors"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText className="w-4 h-4 text-slate-500 shrink-0" />
                      <span className="text-[11px] font-extrabold uppercase tracking-wide text-slate-700 truncate">
                        Observaciones / Otros datos (opcional)
                      </span>
                      {(validExtraFields.length > 0 || orderNotes.trim().length > 0) && (
                        <span className="rounded-full bg-blue-100 px-2 py-0.5 text-[10px] font-black text-blue-800 shrink-0">
                          {validExtraFields.length + (orderNotes.trim() ? 1 : 0)}
                        </span>
                      )}
                    </div>
                    {showObservationsBox ? (
                      <ChevronUp className="w-4 h-4 text-slate-500 shrink-0" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" />
                    )}
                  </button>

                  {showObservationsBox && (
                    <div className="px-3.5 pb-3.5 pt-2 space-y-2.5 border-t border-slate-200 bg-white">
                      {/* Presets rápidos */}
                      <div className="flex flex-wrap gap-1.5">
                        {EXTRA_FIELD_PRESETS.map(preset => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => addExtraFieldRow(preset)}
                            className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 px-2.5 py-1 text-[10px] font-bold text-slate-600 cursor-pointer transition-colors"
                          >
                            <Plus className="w-3 h-3" />
                            {preset}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => addExtraFieldRow('')}
                          className="inline-flex items-center gap-1 rounded-full border border-dashed border-blue-300 bg-blue-50/50 hover:bg-blue-100 px-2.5 py-1 text-[10px] font-bold text-blue-700 cursor-pointer transition-colors"
                        >
                          <Plus className="w-3 h-3" />
                          Otro dato
                        </button>
                      </div>

                      {/* Filas editables etiqueta / valor */}
                      {orderExtraFields.length > 0 && (
                        <div className="space-y-1.5">
                          {orderExtraFields.map(row => (
                            <div key={row.id} className="grid grid-cols-[120px_1fr_auto] sm:grid-cols-[140px_1fr_auto] gap-1.5 items-center">
                              <input
                                type="text"
                                maxLength={60}
                                value={row.label}
                                onChange={e => updateExtraFieldRow(row.id, 'label', e.target.value)}
                                placeholder="Dato (ej. Placa)"
                                className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-bold text-slate-800 focus:border-blue-500 focus:bg-white focus:outline-none"
                              />
                              <input
                                type="text"
                                maxLength={200}
                                value={row.value}
                                onChange={e => updateExtraFieldRow(row.id, 'value', e.target.value)}
                                placeholder="Valor"
                                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-blue-500 focus:outline-none"
                              />
                              <button
                                type="button"
                                onClick={() => removeExtraFieldRow(row.id)}
                                aria-label="Quitar dato adicional"
                                className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-400 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 cursor-pointer"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Nota libre */}
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[10px] font-bold text-slate-500">
                          <span>Nota / observación adicional</span>
                          <span className="font-mono">{orderNotes.length}/500</span>
                        </div>
                        <textarea
                          rows={2}
                          maxLength={500}
                          value={orderNotes}
                          onChange={e => setOrderNotes(e.target.value)}
                          placeholder="Ej. Entregado a flotilla norte, orden #4582, detalle interno..."
                          className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none resize-none"
                        />
                      </div>

                      {observationsPreview && (
                        <div className="rounded-lg border border-blue-100 bg-blue-50/50 px-2.5 py-1.5 text-[10px] text-slate-600">
                          <span className="font-extrabold text-blue-800">En observaciones: </span>
                          <span className="break-words">{observationsPreview}</span>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {orderError && (
                  <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
                    {orderError}
                  </div>
                )}
              </div>

              {/* Pie */}
              <div className="flex items-center gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3 shrink-0">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setCheckoutModalOpen(false)}
                  className="flex-1 rounded-xl border border-slate-200 bg-white py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={submitting || (isCashPayment && missingCash > 0)}
                  onClick={() => void confirmCheckout()}
                  className="flex-1 rounded-xl bg-gradient-to-r from-[#1d2cff] to-[#2563eb] py-2.5 text-xs font-extrabold text-white hover:opacity-95 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer inline-flex items-center justify-center gap-1.5"
                >
                  {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>Confirmar cobro · {docBadgeLabel}</span>
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ── Modal Convertir Tiquete/Boleta (03) a Factura Electrónica (01) ── */}
      {convertDoc && (() => {
        const docIsPe = convertDoc.country_code === 'PE';
        const totalVal = String((convertDoc.totals as Record<string, unknown>)?.grand_total ?? '0.00');
        return (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-xs p-4"
            onClick={() => { if (!convertSubmitting) setConvertDoc(null); }}
          >
            <div
              className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl overflow-hidden"
              onClick={e => e.stopPropagation()}
            >
              <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-blue-50 border border-blue-200 text-blue-700 flex items-center justify-center shrink-0">
                    <ArrowRightLeft className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-sm font-extrabold text-slate-900">
                      Convertir {docIsPe ? 'Boleta' : 'Tiquete'} a Factura (FE)
                    </h3>
                    <p className="text-xs text-slate-500 font-mono">
                      {convertDoc.consecutive || `#${convertDoc.id}`} · {convertDoc.currency} {totalVal}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={convertSubmitting}
                  onClick={() => setConvertDoc(null)}
                  className="text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="p-5 space-y-3">
                <div className="rounded-xl border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-xs text-blue-900">
                  <p className="font-bold">Normativa {docIsPe ? 'SUNAT (UBL 2.1)' : 'Hacienda CR (v4.4)'}</p>
                  <p className="mt-0.5 text-[11px] leading-snug">
                    El comprobante original se anulará automáticamente con una <strong>Nota de Crédito (NC)</strong> y se emitirá la nueva <strong>Factura Electrónica (FE)</strong> con los datos del cliente.
                  </p>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-[165px_1fr_auto]">
                  <select
                    value={convertCustomer.identification_type}
                    onChange={e => setConvertCustomer(p => ({ ...p, identification_type: e.target.value }))}
                    className="rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold text-slate-800"
                  >
                    {(docIsPe ? PE_ID_TYPES : CR_ID_TYPES).map(t => (
                      <option key={t.code} value={t.code}>{t.label}</option>
                    ))}
                  </select>
                  <input
                    value={convertCustomer.identification}
                    onChange={e => {
                      const v = e.target.value;
                      setConvertCustomer(p => ({
                        ...p,
                        identification: v,
                        identification_type: !docIsPe && v.replace(/\D/g, '').length >= 9 ? inferCrIdType(v) : p.identification_type,
                      }));
                    }}
                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void handleConvertLookup(); } }}
                    placeholder={docIsPe ? 'RUC (11 díg.)' : 'Cédula física o jurídica'}
                    className="rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={convertLookingUp}
                    onClick={() => void handleConvertLookup()}
                    className="inline-flex items-center justify-center gap-1 rounded-xl bg-slate-900 px-3 py-2 text-xs font-bold text-white hover:bg-slate-800 cursor-pointer"
                  >
                    {convertLookingUp ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                    Buscar
                  </button>
                </div>
                <input
                  value={convertCustomer.name}
                  onChange={e => setConvertCustomer(p => ({ ...p, name: e.target.value }))}
                  placeholder="Nombre completo o razón social *"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                />
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input
                    type="email"
                    value={convertCustomer.email}
                    onChange={e => setConvertCustomer(p => ({ ...p, email: e.target.value }))}
                    placeholder={!docIsPe ? 'Correo electrónico *' : 'Correo electrónico (opcional)'}
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                  />
                  {docIsPe ? (
                    <input
                      value={convertPlate}
                      onChange={e => setConvertPlate(e.target.value.toUpperCase())}
                      placeholder="Placa / Matrícula (attr. 7000)"
                      className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs uppercase text-slate-900 focus:border-blue-500 focus:outline-none"
                    />
                  ) : (
                    <input
                      value={convertCustomer.phone}
                      onChange={e => setConvertCustomer(p => ({ ...p, phone: e.target.value }))}
                      placeholder="Teléfono (opcional)"
                      className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                    />
                  )}
                </div>
                {docIsPe ? (
                  <input
                    value={convertCustomer.address}
                    onChange={e => setConvertCustomer(p => ({ ...p, address: e.target.value }))}
                    placeholder="Dirección fiscal (opcional)"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                  />
                ) : (
                  <CrLocationSelect
                    theme="light"
                    valueMode="code"
                    compact
                    province={convertCustomer.province}
                    canton={convertCustomer.canton}
                    district={convertCustomer.district}
                    otrasSenas={convertCustomer.otras_senas}
                    onChange={next =>
                      setConvertCustomer(p => ({
                        ...p,
                        province: next.province,
                        canton: next.canton,
                        district: next.district,
                        otras_senas: next.otrasSenas,
                        address: next.formattedAddress,
                      }))
                    }
                  />
                )}
                {!docIsPe && (
                  convertCustomer.activities.length > 0 ? (
                    <select
                      value={convertCustomer.activity_code}
                      onChange={e => setConvertCustomer(p => ({ ...p, activity_code: e.target.value }))}
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900"
                    >
                      {convertCustomer.activities.map(a => (
                        <option key={a.code} value={a.code}>{a.code} — {a.name}</option>
                      ))}
                    </select>
                  ) : (
                    <input
                      value={convertCustomer.activity_code}
                      onChange={e => setConvertCustomer(p => ({ ...p, activity_code: e.target.value.replace(/[^\d.]/g, '').slice(0, 10) }))}
                      placeholder="Actividad económica CR (6 dígitos, opcional)"
                      className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                    />
                  )
                )}
                {convertError && (
                  <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
                    {convertError}
                  </p>
                )}
              </div>
              <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
                <button
                  type="button"
                  disabled={convertSubmitting}
                  onClick={() => setConvertDoc(null)}
                  className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={convertSubmitting}
                  onClick={() => void handleSubmitConvert()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#1d2cff] to-[#2563eb] px-4 py-2 text-xs font-extrabold text-white hover:opacity-95 disabled:opacity-60 cursor-pointer"
                >
                  {convertSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Anular {docIsPe ? 'BV' : 'TE'} y Generar FE</span>
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ── Modal Cliente (estilo claro Facturación Orba) ── */}
      {customerModalOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/45 backdrop-blur-xs p-4" onClick={() => setCustomerModalOpen(false)}>
          <div className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl overflow-hidden" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <div>
                <h3 className="text-sm font-extrabold text-slate-900">Datos del cliente ({isPe ? 'Perú SUNAT' : 'Costa Rica v4.4'})</h3>
                <p className="text-xs text-slate-500">Busca por {isPe ? 'RUC / DNI' : 'cédula'} o ingresa los datos manualmente.</p>
              </div>
              <button onClick={() => setCustomerModalOpen(false)} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[165px_1fr_auto]">
                <select
                  value={draftCustomer.identification_type}
                  onChange={e => setDraftCustomer(p => ({ ...p, identification_type: e.target.value }))}
                  className="rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-semibold text-slate-800"
                >
                  {(isPe ? PE_ID_TYPES : CR_ID_TYPES).map(t => (
                    <option key={t.code} value={t.code}>{t.label}</option>
                  ))}
                </select>
                <input
                  value={draftCustomer.identification}
                  onChange={e => {
                    const v = e.target.value;
                    setDraftCustomer(p => ({
                      ...p,
                      identification: v,
                      identification_type: !isPe && v.replace(/\D/g, '').length >= 9 ? inferCrIdType(v) : p.identification_type,
                    }));
                  }}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void handleLookupCustomer(); } }}
                  placeholder={isPe ? 'RUC (11 díg.) o DNI (8 díg.)' : 'Cédula física o jurídica'}
                  className="rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                />
                <button
                  type="button"
                  disabled={lookingUpCustomer}
                  onClick={() => void handleLookupCustomer()}
                  className="inline-flex items-center justify-center gap-1 rounded-xl bg-slate-900 px-3 py-2 text-xs font-bold text-white hover:bg-slate-800 cursor-pointer"
                >
                  {lookingUpCustomer ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                  Buscar
                </button>
              </div>
              <input
                value={draftCustomer.name}
                onChange={e => setDraftCustomer(p => ({ ...p, name: e.target.value }))}
                placeholder="Nombre completo o razón social"
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
              />
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <input
                  type="email"
                  value={draftCustomer.email}
                  onChange={e => setDraftCustomer(p => ({ ...p, email: e.target.value }))}
                  placeholder={!isPe && docType === '01' ? 'Correo (obligatorio en FE CR)' : 'Correo (opcional)'}
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                />
                {isPe ? (
                  <input
                    value={vehiclePlate}
                    onChange={e => setVehiclePlate(e.target.value.toUpperCase())}
                    placeholder="Placa / Matrícula (attr. 7000)"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs uppercase text-slate-900 focus:border-blue-500 focus:outline-none"
                  />
                ) : (
                  <input
                    value={draftCustomer.phone}
                    onChange={e => setDraftCustomer(p => ({ ...p, phone: e.target.value }))}
                    placeholder="Teléfono (opcional)"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                  />
                )}
              </div>
              {isPe ? (
                <input
                  value={draftCustomer.address}
                  onChange={e => setDraftCustomer(p => ({ ...p, address: e.target.value }))}
                  placeholder="Dirección fiscal (opcional)"
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                />
              ) : (
                <CrLocationSelect
                  theme="light"
                  valueMode="code"
                  compact
                  province={draftCustomer.province}
                  canton={draftCustomer.canton}
                  district={draftCustomer.district}
                  otrasSenas={draftCustomer.otras_senas}
                  onChange={next =>
                    setDraftCustomer(p => ({
                      ...p,
                      province: next.province,
                      canton: next.canton,
                      district: next.district,
                      otras_senas: next.otrasSenas,
                      address: next.formattedAddress,
                    }))
                  }
                />
              )}
              {!isPe && (
                draftCustomer.activities.length > 0 ? (
                  <select
                    value={draftCustomer.activity_code}
                    onChange={e => setDraftCustomer(p => ({ ...p, activity_code: e.target.value }))}
                    className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900"
                  >
                    {draftCustomer.activities.map(a => (
                      <option key={a.code} value={a.code}>{a.code} — {a.name}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    value={draftCustomer.activity_code}
                    onChange={e => setDraftCustomer(p => ({ ...p, activity_code: e.target.value.replace(/[^\d.]/g, '').slice(0, 10) }))}
                    placeholder="Actividad económica CR (6 dígitos, opcional)"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
                  />
                )
              )}
              {customerError && (
                <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">
                  {customerError}
                </p>
              )}
            </div>
            <div className="flex items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
              {attachedCustomer ? (
                <button
                  type="button"
                  onClick={removeAttachedCustomer}
                  className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-bold text-rose-600 hover:bg-rose-100 cursor-pointer"
                >
                  Quitar cliente
                </button>
              ) : <span />}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setCustomerModalOpen(false)}
                  className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={saveDraftCustomer}
                  className="rounded-xl bg-gradient-to-r from-[#1d2cff] to-[#2563eb] px-4 py-2 text-xs font-bold text-white hover:opacity-95 cursor-pointer"
                >
                  Guardar cliente
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal Comprobante Emitido ── */}
      {emittedDoc && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-slate-900 shadow-2xl">
            <div className="flex items-center gap-3">
              {emittedDoc.contingency ? (
                <AlertTriangle className="w-8 h-8 text-amber-500 shrink-0" />
              ) : (
                <CheckCircle2 className="w-8 h-8 text-emerald-500 shrink-0" />
              )}
              <div>
                <h3 className="text-base font-black text-slate-900">
                  {emittedDoc.localOnly
                    ? 'Cobrado con comprobante local'
                    : emittedDoc.contingency
                      ? 'Cobrado en contingencia offline'
                      : 'Comprobante emitido'}
                </h3>
                <p className="text-xs text-slate-500">
                  {emittedDoc.doc.consecutive || emittedDoc.doc.fiscal_key}
                </p>
              </div>
            </div>
            {!emittedDoc.contingency && emittedDoc.doc.fiscal_key && (
              <p className="mt-3 break-all rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-[10px] text-slate-600">
                Clave: {emittedDoc.doc.fiscal_key}
              </p>
            )}
            {emittedDoc.doc.dispensed_at && (
              <div className="mt-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-700 flex items-center justify-between gap-2">
                <span className="font-bold text-slate-600">Hora de despacho:</span>
                <span className="font-mono font-bold text-slate-900">{emittedDoc.doc.dispensed_at}</span>
              </div>
            )}
            {(emittedDoc.doc.observations || emittedDoc.doc.notes || (emittedDoc.doc.extra_fields?.length ?? 0) > 0) && (
              <div className="mt-2.5 rounded-xl border border-blue-100 bg-blue-50/60 px-3 py-2 text-[11px] text-slate-700">
                <span className="font-extrabold text-blue-900">Observaciones: </span>
                <span className="break-words">
                  {emittedDoc.doc.observations ||
                    [
                      ...(emittedDoc.doc.extra_fields || []).map(ef => `${ef.label}: ${ef.value}`),
                      emittedDoc.doc.notes || '',
                    ]
                      .filter(Boolean)
                      .join(' | ')}
                </span>
              </div>
            )}
            {emittedDoc.printOk === false && (
              <p className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                Tiquetera no disponible ({emittedDoc.printMsg}). Puedes imprimir desde el navegador.
              </p>
            )}
            <div className="mt-5 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={async () => {
                  if (emittedDoc.doc.id > 0) {
                    const r = await api.reprintFiscalDocument(emittedDoc.doc.id, printStationId || null);
                    if (!r.ok) printFiscalReceiptWindow(emittedDoc.doc);
                  } else {
                    const r = await api.printFiscalReceipt(
                      emittedDoc.doc as unknown as Record<string, unknown>,
                      printStationId || null,
                    );
                    if (!r.ok) printFiscalReceiptWindow(emittedDoc.doc);
                  }
                }}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-[#1d2cff] to-[#2563eb] px-3 py-2.5 text-xs font-bold text-white cursor-pointer"
              >
                <Printer className="w-4 h-4" /> Reimprimir térmica
              </button>
              <button
                type="button"
                onClick={() => printFiscalReceiptWindow(emittedDoc.doc)}
                className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <FileText className="w-4 h-4 inline mr-1" /> Ver
              </button>
              <button
                type="button"
                onClick={() => setEmittedDoc(null)}
                className="w-full rounded-xl bg-slate-100 py-2.5 text-xs font-bold text-slate-800 hover:bg-slate-200 cursor-pointer"
              >
                Listo
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal de ventas pendientes por cara (multi-producto) ── */}
      {salesModalPump && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-xs p-4"
          onClick={() => setSalesModalPumpId(null)}
        >
          <div
            className="w-full max-w-2xl max-h-[85vh] rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl flex flex-col overflow-hidden"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-9 h-9 rounded-xl bg-rose-50 border border-rose-200 text-rose-600 flex items-center justify-center shrink-0">
                  <Fuel className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-black text-slate-900 truncate">
                    Cara {salesModalPump.id} · Ventas pendientes ({salesModalLines.length})
                  </h3>
                  <p className="text-xs text-slate-500">
                    Total pendiente:{' '}
                    <span className="font-mono font-bold text-slate-800">
                      {displayCur}{salesModalLines.reduce((acc, l) => acc + l.amount, 0).toFixed(2)}
                    </span>
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {onToggleBlock && (
                  <button
                    type="button"
                    onClick={() => onToggleBlock(salesModalPump.id)}
                    className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold cursor-pointer transition-colors ${
                      salesModalPump.isBlocked
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                        : 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100'
                    }`}
                  >
                    {salesModalPump.isBlocked ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
                    <span>{salesModalPump.isBlocked ? 'Desbloquear' : 'Bloquear'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSalesModalPumpId(null)}
                  aria-label="Cerrar ventas del surtidor"
                  className="text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {salesModalFuelGroups.length > 1 && (
              <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-100 bg-slate-50/70 px-5 py-2.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setSalesModalFuelFilter('all')}
                  className={`rounded-full border px-3 py-1 text-[11px] font-bold cursor-pointer transition-colors ${
                    salesModalFuelFilter === 'all'
                      ? 'border-blue-600 bg-blue-600 text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  Todos ({salesModalLines.length})
                </button>
                {salesModalFuelGroups.map(([ft, count]) => (
                  <button
                    key={ft}
                    type="button"
                    onClick={() => setSalesModalFuelFilter(ft)}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-bold cursor-pointer transition-colors ${
                      salesModalFuelFilter === ft
                        ? 'border-blue-600 bg-blue-600 text-white'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <span className={`w-2 h-2 rounded-full ${salesModalFuelFilter === ft ? 'bg-white' : NOZZLE_DOT(ft)}`} />
                    {FUEL_LABEL(ft)} ({count})
                  </button>
                ))}
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-4 space-y-4 bg-slate-50/40">
              {/* Bloque 1: Por agregar */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 px-1">
                  <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500">
                    Por agregar ({modalAvailableLines.length})
                  </span>
                  {modalAvailableLines.length > 1 && canCollect && (
                    <button
                      type="button"
                      onClick={addAllFilteredModalSales}
                      className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-bold text-blue-700 hover:bg-blue-100 cursor-pointer transition-colors"
                    >
                      <Plus className="w-3 h-3" />
                      Agregar todas
                    </button>
                  )}
                </div>

                {modalAvailableLines.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 bg-white py-6 px-4 text-center text-xs font-medium text-slate-400">
                    {filteredModalLines.length === 0
                      ? 'No hay ventas pendientes para este producto.'
                      : 'Todas las ventas de esta cara ya están en la orden.'}
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {modalAvailableLines.map(line => {
                      const age = formatAgeMinutes(line.createdAt, nowMs);
                      return (
                        <button
                          key={line.id}
                          type="button"
                          disabled={!canCollect}
                          onClick={() => addSaleToOrder(line.id)}
                          className="group w-full flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-left text-slate-800 hover:border-blue-400 hover:bg-blue-50/50 active:scale-[0.995] disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer transition-all shadow-2xs"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] font-bold text-slate-700">
                                <span className={`w-2 h-2 rounded-full ${NOZZLE_DOT(line.fuelType)}`} />
                                {FUEL_LABEL(line.fuelType)}
                              </span>
                              <span className="font-mono text-[11px] text-slate-500">
                                {line.volume.toFixed(2)} {curUnit}
                              </span>
                              <span className="font-mono text-[10px] text-slate-400">
                                hace {age.label}
                              </span>
                            </div>
                            <p className="text-[11px] font-mono text-slate-400 mt-0.5 truncate">
                              {line.dateTime} · {line.id}
                            </p>
                          </div>
                          <div className="flex items-center gap-2.5 shrink-0">
                            <span className="font-mono text-sm font-black text-slate-900">
                              {displayCur}{line.amount.toFixed(2)}
                            </span>
                            <span className="inline-flex items-center gap-1 rounded-lg bg-blue-600 group-hover:bg-blue-700 px-2.5 py-1.5 text-[11px] font-bold text-white transition-colors">
                              <Plus className="w-3.5 h-3.5" />
                              <span className="hidden sm:inline">Agregar</span>
                              <ArrowRight className="w-3 h-3" />
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Bloque 2: En la orden */}
              <div className="space-y-2 border-t border-slate-200 pt-3">
                <div className="flex items-center justify-between gap-2 px-1">
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-700">
                      En la orden ({modalInOrderLines.length})
                    </span>
                    {modalInOrderLines.length > 0 && (
                      <span className="font-mono text-xs font-black text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md px-2 py-0.5">
                        {displayCur}{modalInOrderTotal.toFixed(2)}
                      </span>
                    )}
                  </div>
                  {modalInOrderLines.length > 0 && (
                    <button
                      type="button"
                      onClick={removeAllPumpModalSales}
                      className="text-[11px] font-bold text-rose-600 hover:text-rose-800 cursor-pointer"
                    >
                      Quitar todas
                    </button>
                  )}
                </div>

                {modalInOrderLines.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-200 bg-white/70 py-4 px-4 text-center text-xs text-slate-400">
                    Toca cualquier transacción arriba para agregarla a la orden.
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {modalInOrderLines.map(line => {
                      const age = formatAgeMinutes(line.createdAt, nowMs);
                      return (
                        <button
                          key={line.id}
                          type="button"
                          onClick={() => removeSaleFromOrder(line.id)}
                          title="Clic para quitar de la orden"
                          className="group w-full flex items-center justify-between gap-3 rounded-xl border border-emerald-300 bg-emerald-50/70 hover:bg-rose-50/60 hover:border-rose-300 px-3.5 py-2.5 text-left text-slate-900 active:scale-[0.995] cursor-pointer transition-all"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <CheckCircle2 className="w-4.5 h-4.5 text-emerald-600 group-hover:text-rose-500 shrink-0 transition-colors" />
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-white px-1.5 py-0.5 text-[11px] font-bold text-slate-700">
                                  <span className={`w-2 h-2 rounded-full ${NOZZLE_DOT(line.fuelType)}`} />
                                  {FUEL_LABEL(line.fuelType)}
                                </span>
                                <span className="font-mono text-[11px] text-slate-600">
                                  {line.volume.toFixed(2)} {curUnit}
                                </span>
                                <span className="font-mono text-[10px] text-slate-400">
                                  hace {age.label}
                                </span>
                              </div>
                              <p className="text-[11px] font-mono text-slate-500 mt-0.5 truncate">
                                {line.dateTime} · {line.id}
                              </p>
                            </div>
                          </div>
                          <div className="flex items-center gap-2.5 shrink-0">
                            <span className="font-mono text-sm font-black text-emerald-900 group-hover:text-rose-700 transition-colors">
                              {displayCur}{line.amount.toFixed(2)}
                            </span>
                            <span className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white group-hover:border-rose-200 group-hover:bg-rose-100 group-hover:text-rose-700 px-2 py-1 text-[11px] font-bold text-slate-600 transition-colors">
                              <X className="w-3 h-3" />
                              <span className="hidden sm:inline">Quitar</span>
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-white px-5 py-3 shrink-0">
              <div className="flex items-center gap-3">
                <span className="text-xs font-semibold text-slate-500">
                  {modalInOrderLines.length} en orden ·{' '}
                  <span className="font-mono font-black text-slate-900">{displayCur}{modalInOrderTotal.toFixed(2)}</span>
                </span>
                {!canCollect && (
                  <span className="text-[11px] font-bold text-amber-700 bg-amber-50 border border-amber-200 rounded-md px-2 py-0.5">
                    Sin permiso para cobrar
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                {modalInOrderLines.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => setSalesModalPumpId(null)}
                    className="rounded-xl bg-gradient-to-r from-[#1d2cff] to-[#2563eb] px-4 py-2 text-xs font-extrabold text-white hover:opacity-95 cursor-pointer"
                  >
                    Listo · Ir a cobrar
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setSalesModalPumpId(null)}
                    className="rounded-xl border border-slate-200 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
                  >
                    Cerrar
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Confirmación de parada individual ── */}
      {stopConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4" onClick={() => setStopConfirm(null)}>
          <div className="w-full max-w-sm rounded-2xl border border-rose-200 bg-white p-5 text-slate-900 shadow-2xl space-y-4" onClick={e => e.stopPropagation()}>
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-rose-100 text-rose-600">
                <Square className="h-5 w-5 fill-current" />
              </div>
              <div>
                <h3 className="text-base font-black">¿Detener Cara {stopConfirm.dispenserId}?</h3>
                <p className="text-xs text-slate-500">Solo se detiene {FUEL_LABEL(stopConfirm.fuelType)}; las demás caras siguen operando.</p>
              </div>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setStopConfirm(null)}
                className="min-h-[44px] flex-1 rounded-xl border border-slate-200 bg-white text-sm font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = stopConfirm;
                  setStopConfirm(null);
                  onEmergencyStop?.(target.dispenserId, target.fuelType);
                }}
                className="min-h-[44px] flex-1 rounded-xl bg-rose-600 text-sm font-black text-white hover:bg-rose-700 cursor-pointer"
              >
                Detener ahora
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
