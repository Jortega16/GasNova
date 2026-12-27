/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  DispenserState,
  FuelType,
  PriceConfig,
  ShiftAlert,
  ShiftDetails,
  TankState,
  Transaction,
} from '../types';
import type { PosPaymentMethodConfig } from '../api/types';
import {
  Clipboard,
  CreditCard,
  Fuel,
  Gauge,
  History,
  ListChecks,
  MessageSquare,
  PieChart,
  RefreshCw,
  Save,
  Search,
} from 'lucide-react';
import { api } from '../api';
import { PAYMENT_METHODS_UPDATED_EVENT } from '../api/client';
import ShiftClosuresHistoryModal from './ShiftClosuresHistoryModal';

type ReportTabId = 'summary' | 'dispensers' | 'transactions' | 'notes';

interface ShiftReportTabProps {
  shiftDetails: ShiftDetails;
  transactions: Transaction[];
  alerts: ShiftAlert[];
  dispensers?: DispenserState[];
  tanks?: TankState[];
  fuelPrices?: PriceConfig[];
  onAddNote: (noteText: string) => void;
  onCloseShift: () => void;
  prices: { [key: string]: number };
  isShiftClosing?: boolean;
  activeDispensingCount?: number;
  currencySymbol?: string;
  unitMeasure?: string;
}

const FUEL_TRANSLATIONS: Record<string, string> = {
  'Regular Unleaded': 'Gasolina Regular',
  'Premium Unleaded': 'Gasolina Premium',
  Diesel: 'Diesel',
  Kerosene: 'Queroseno',
  LPG: 'LPG',
};

const FUEL_COLORS: Record<string, { bar: string; dot: string; hex: string }> = {
  'Regular Unleaded': { bar: 'bg-[#355e9e]', dot: 'bg-[#355e9e]', hex: '#355e9e' },
  'Premium Unleaded': { bar: 'bg-amber-500', dot: 'bg-amber-500', hex: '#f59e0b' },
  Diesel: { bar: 'bg-emerald-600', dot: 'bg-emerald-600', hex: '#059669' },
  Kerosene: { bar: 'bg-purple-600', dot: 'bg-purple-600', hex: '#9333ea' },
  LPG: { bar: 'bg-rose-600', dot: 'bg-rose-600', hex: '#e11d48' },
};

const FALLBACK_PAYMENT_COLORS = [
  '#2563eb',
  '#f59e0b',
  '#10b981',
  '#8b5cf6',
  '#ec4899',
  '#06b6d4',
  '#64748b',
];

const PAYMENT_DISPLAY_ALIASES: Record<string, string> = {
  cash: 'Efectivo',
  efectivo: 'Efectivo',
  'credit card': 'Tarjeta de Crédito',
  'debit card': 'Tarjeta de Débito',
  'fleet card': 'Tarjeta / Vale Flota',
  card: 'Tarjeta',
  tarjeta: 'Tarjeta',
  sinpe: 'SINPE Móvil',
  'sinpe movil': 'SINPE Móvil',
  'sinpe móvil': 'SINPE Móvil',
  transfer: 'Transferencia',
  transferencia: 'Transferencia',
  yape: 'Yape',
  plin: 'Plin',
  auto: 'Automático',
  note: 'Nota',
  system: 'Sistema',
};

function normalizePaymentKey(raw?: string): string {
  const clean = String(raw ?? '').trim().toLowerCase();
  if (!clean) return 'otros';
  if (clean.includes('sinpe')) return 'sinpe móvil';
  if (clean.includes('cash') || clean.includes('efectivo')) return 'efectivo';
  if (clean.includes('fleet') || clean.includes('flot')) return 'tarjeta / vale flota';
  if (clean.includes('credit') || clean.includes('crédit')) return 'tarjeta de crédito';
  if (clean.includes('debit') || clean.includes('débit')) return 'tarjeta de débito';
  if (clean.includes('card') || clean.includes('tarjet')) return 'tarjeta';
  if (clean.includes('transfer') || clean.includes('depósito') || clean.includes('deposito')) {
    return 'transferencia';
  }
  return clean;
}

function formatPaymentLabel(raw?: string): string {
  const clean = String(raw ?? '').trim();
  if (!clean) return 'Sin especificar';
  const low = clean.toLowerCase();
  if (PAYMENT_DISPLAY_ALIASES[low]) return PAYMENT_DISPLAY_ALIASES[low];
  return clean;
}

function formatMoney(amount: number, currencySymbol: string): string {
  return `${currencySymbol}${amount.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export default function ShiftReportTab({
  shiftDetails,
  transactions,
  alerts,
  dispensers = [],
  tanks = [],
  fuelPrices = [],
  onAddNote,
  onCloseShift,
  prices,
  isShiftClosing = false,
  activeDispensingCount = 0,
  currencySymbol = '$',
  unitMeasure = 'Litros',
}: ShiftReportTabProps) {
  const unitShort = unitMeasure === 'Galones' ? 'Gal' : 'L';

  const [activeTab, setActiveTab] = useState<ReportTabId>('summary');
  const [showClosuresHistory, setShowClosuresHistory] = useState<boolean>(false);

  // Payment methods configured in Settings (dynamic)
  const [configuredPayments, setConfiguredPayments] = useState<PosPaymentMethodConfig[]>([]);

  // Live PTS-2 counters per mapped dispenser
  const [ptsCounters, setPtsCounters] = useState<
    Record<number, { vol: number; amt: number; ok: boolean; source?: string }>
  >({});
  const [countersLoading, setCountersLoading] = useState(false);
  const [countersError, setCountersError] = useState<string | null>(null);
  const hasFetchedCountersRef = useRef(false);

  // Optional physical odometer entry per mapped dispenser
  const [manualMeters, setManualMeters] = useState<Record<number, string>>({});

  // Transactions tab filters
  const [txSearch, setTxSearch] = useState('');
  const [txPumpFilter, setTxPumpFilter] = useState<string>('all');
  const [txFuelFilter, setTxFuelFilter] = useState<string>('all');
  const [txPaymentFilter, setTxPaymentFilter] = useState<string>('all');

  // Notes form
  const [newNote, setNewNote] = useState<string>('');
  const [noteSuccess, setNoteSuccess] = useState<boolean>(false);

  // Load configured payment methods & listen for updates
  useEffect(() => {
    let mounted = true;
    api
      .getFiscalPaymentMethods()
      .then((res) => {
        if (mounted && res.ok && Array.isArray(res.data)) {
          setConfiguredPayments(res.data);
        }
      })
      .catch(() => {
        // Fallback: report still derives methods directly from transactions
      });

    const onUpdated = (evt: Event) => {
      const detail = (evt as CustomEvent<PosPaymentMethodConfig[]>).detail;
      if (Array.isArray(detail)) {
        setConfiguredPayments(detail);
      }
    };
    window.addEventListener(PAYMENT_METHODS_UPDATED_EVENT, onUpdated);
    return () => {
      mounted = false;
      window.removeEventListener(PAYMENT_METHODS_UPDATED_EVENT, onUpdated);
    };
  }, []);

  const fetchPtsCounters = useCallback(async () => {
    if (dispensers.length === 0) return;
    setCountersLoading(true);
    setCountersError(null);
    hasFetchedCountersRef.current = true;
    const next: Record<number, { vol: number; amt: number; ok: boolean; source?: string }> = {};
    let failedCount = 0;

    await Promise.allSettled(
      dispensers.map(async (d) => {
        const res = await api.getPumpCounters(d.id);
        const vol =
          res.ok && res.data && typeof res.data.total_volume === 'number' && Number.isFinite(res.data.total_volume)
            ? res.data.total_volume
            : null;
        const amt =
          res.ok && res.data && typeof res.data.total_amount === 'number' && Number.isFinite(res.data.total_amount)
            ? res.data.total_amount
            : 0;
        if (vol === null) failedCount += 1;
        next[d.id] = {
          vol: vol ?? 0,
          amt,
          ok: vol !== null,
          source: res.data?.source,
        };
      }),
    );

    setPtsCounters(next);
    if (failedCount > 0) {
      setCountersError(
        `No se pudieron leer contadores en ${failedCount} de ${dispensers.length} cara(s) del PTS-2.`,
      );
    }
    setCountersLoading(false);
  }, [dispensers]);

  useEffect(() => {
    if (activeTab === 'dispensers' && !hasFetchedCountersRef.current && dispensers.length > 0) {
      void fetchPtsCounters();
    }
  }, [activeTab, dispensers.length, fetchPtsCounters]);

  // Helper to resolve display label for a fuel type using mapped station names
  const resolveFuelLabel = useCallback(
    (fuelType: string): string => {
      const fromPrices = fuelPrices.find((p) => p.fuelType === fuelType)?.name?.trim();
      if (fromPrices) return fromPrices;
      for (const d of dispensers) {
        const nz = d.nozzles.find((n) => n.fuelType === fuelType && n.fuelName?.trim());
        if (nz?.fuelName?.trim()) return nz.fuelName.trim();
      }
      return FUEL_TRANSLATIONS[fuelType] || fuelType;
    },
    [fuelPrices, dispensers],
  );

  // Opening counter map keyed by pump_id
  const openingByPumpId = useMemo(() => {
    const map: Record<number, { volume: number; amount: number }> = {};
    (shiftDetails.openingCounters || []).forEach((row) => {
      map[row.pump_id] = { volume: Number(row.volume || 0), amount: Number(row.amount || 0) };
    });
    return map;
  }, [shiftDetails.openingCounters]);

  // Dual totals (collected vs pending vs total shift)
  const totals = useMemo(() => {
    const collectedAmount = transactions.reduce((s, t) => s + t.amount, 0);
    const collectedVolume = transactions.reduce((s, t) => s + t.volume, 0);

    let pendingCount = 0;
    let pendingAmount = 0;
    let pendingVolume = 0;
    for (const d of dispensers) {
      for (const n of d.nozzles) {
        for (const p of n.pendingTransactions || []) {
          pendingCount += 1;
          pendingAmount += p.amount;
          pendingVolume += p.volume;
        }
      }
    }

    return {
      collectedCount: transactions.length,
      collectedAmount,
      collectedVolume,
      pendingCount,
      pendingAmount,
      pendingVolume,
      totalShiftCount: transactions.length + pendingCount,
      totalShiftAmount: collectedAmount + pendingAmount,
      totalShiftVolume: collectedVolume + pendingVolume,
    };
  }, [transactions, dispensers]);

  // Dynamic fuel breakdown derived from mapped nozzles, tanks, and actual transactions
  const mappedFuelRows = useMemo(() => {
    const fuelSet = new Set<string>();
    for (const d of dispensers) {
      for (const n of d.nozzles) fuelSet.add(n.fuelType);
    }
    for (const t of tanks) fuelSet.add(t.fuelType);
    for (const tx of transactions) fuelSet.add(tx.fuelType);

    return Array.from(fuelSet).map((ft) => {
      const txList = transactions.filter((tx) => tx.fuelType === ft);
      const collectedVol = txList.reduce((s, tx) => s + tx.volume, 0);
      const collectedAmt = txList.reduce((s, tx) => s + tx.amount, 0);

      let pendingVol = 0;
      let pendingAmt = 0;
      let pendingCount = 0;
      let nozzleCount = 0;
      for (const d of dispensers) {
        for (const n of d.nozzles) {
          if (n.fuelType === ft) {
            nozzleCount += 1;
            for (const p of n.pendingTransactions || []) {
              pendingVol += p.volume;
              pendingAmt += p.amount;
              pendingCount += 1;
            }
          }
        }
      }

      const associatedTanks = tanks.filter((t) => t.fuelType === ft).map((t) => t.name);
      const activePrice =
        fuelPrices.find((p) => p.fuelType === ft)?.price ??
        prices[ft] ??
        null;

      const totalAmt = collectedAmt + pendingAmt;
      const pct = totals.collectedAmount > 0 ? (collectedAmt / totals.collectedAmount) * 100 : 0;

      return {
        fuelType: ft,
        label: resolveFuelLabel(ft),
        color: FUEL_COLORS[ft] || { bar: 'bg-slate-600', dot: 'bg-slate-600', hex: '#475569' },
        activePrice,
        associatedTanks,
        nozzleCount,
        collectedVol,
        collectedAmt,
        collectedCount: txList.length,
        pendingVol,
        pendingAmt,
        pendingCount,
        totalAmt,
        pct,
      };
    });
  }, [dispensers, tanks, transactions, fuelPrices, prices, totals.collectedAmount, resolveFuelLabel]);

  // Dynamic payment methods breakdown from configured methods + actual transactions
  const paymentRows = useMemo(() => {
    const bucketMap = new Map<
      string,
      { key: string; label: string; amount: number; count: number; color: string }
    >();

    // Seed with enabled configured methods so the structure matches station settings
    configuredPayments
      .filter((m) => m.enabled)
      .forEach((m) => {
        const key = normalizePaymentKey(m.name);
        if (!bucketMap.has(key)) {
          bucketMap.set(key, {
            key,
            label: m.name,
            amount: 0,
            count: 0,
            color: FALLBACK_PAYMENT_COLORS[bucketMap.size % FALLBACK_PAYMENT_COLORS.length],
          });
        }
      });

    for (const tx of transactions) {
      const key = normalizePaymentKey(tx.paymentType);
      const existing = bucketMap.get(key);
      if (existing) {
        existing.amount += tx.amount;
        existing.count += 1;
      } else {
        bucketMap.set(key, {
          key,
          label: formatPaymentLabel(tx.paymentType),
          amount: tx.amount,
          count: 1,
          color: FALLBACK_PAYMENT_COLORS[bucketMap.size % FALLBACK_PAYMENT_COLORS.length],
        });
      }
    }

    const rows = Array.from(bucketMap.values()).map((r) => ({
      ...r,
      pct: totals.collectedAmount > 0 ? (r.amount / totals.collectedAmount) * 100 : 0,
    }));
    rows.sort((a, b) => b.amount - a.amount || a.label.localeCompare(b.label));
    return rows;
  }, [configuredPayments, transactions, totals.collectedAmount]);

  const paymentDonutGradient = useMemo(() => {
    if (totals.collectedAmount <= 0) return 'conic-gradient(#e2e8f0 0% 100%)';
    let cursor = 0;
    const stops: string[] = [];
    for (const row of paymentRows) {
      if (row.amount <= 0) continue;
      const pct = (row.amount / totals.collectedAmount) * 100;
      const start = cursor;
      cursor += pct;
      stops.push(`${row.color} ${start.toFixed(2)}% ${cursor.toFixed(2)}%`);
    }
    return stops.length > 0 ? `conic-gradient(${stops.join(', ')})` : 'conic-gradient(#e2e8f0 0% 100%)';
  }, [paymentRows, totals.collectedAmount]);

  // Dispenser / Nozzle breakdown mapped directly to station architecture
  const dispenserRows = useMemo(() => {
    return dispensers.map((d) => {
      const pumpTxs = transactions.filter((tx) => tx.pumpId === d.id);
      const systemVol = pumpTxs.reduce((s, tx) => s + tx.volume, 0);
      const systemAmt = pumpTxs.reduce((s, tx) => s + tx.amount, 0);
      const opening = openingByPumpId[d.id] ?? null;
      const closing = ptsCounters[d.id] ?? null;
      const hasClosing = Boolean(closing && closing.ok);
      const ptsDelta = opening && hasClosing ? closing!.vol - opening.volume : null;
      const diff = ptsDelta !== null ? ptsDelta - systemVol : null;

      const nozzleBreakdown = d.nozzles.map((n, idx) => {
        const nzTxs = pumpTxs.filter((tx) => tx.fuelType === n.fuelType);
        const nzVol = nzTxs.reduce((s, tx) => s + tx.volume, 0);
        const nzAmt = nzTxs.reduce((s, tx) => s + tx.amount, 0);
        const pendingList = n.pendingTransactions || [];
        const pendVol = pendingList.reduce((s, p) => s + p.volume, 0);
        const pendAmt = pendingList.reduce((s, p) => s + p.amount, 0);
        return {
          index: idx + 1,
          fuelType: n.fuelType,
          label: n.fuelName?.trim() || resolveFuelLabel(n.fuelType),
          status: n.status,
          collectedCount: nzTxs.length,
          collectedVol: nzVol,
          collectedAmt: nzAmt,
          pendingCount: pendingList.length,
          pendingVol: pendVol,
          pendingAmt: pendAmt,
        };
      });

      const pendingCount = nozzleBreakdown.reduce((s, n) => s + n.pendingCount, 0);
      const pendingAmt = nozzleBreakdown.reduce((s, n) => s + n.pendingAmt, 0);

      return {
        id: d.id,
        name: d.name,
        nozzles: nozzleBreakdown,
        txCount: pumpTxs.length,
        systemVol,
        systemAmt,
        pendingCount,
        pendingAmt,
        openingVol: opening ? opening.volume : null,
        closingVol: hasClosing ? closing!.vol : null,
        ptsDelta,
        diff,
      };
    });
  }, [dispensers, transactions, openingByPumpId, ptsCounters, resolveFuelLabel]);

  // Distinct filter options for Transactions tab
  const txPaymentOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const tx of transactions) {
      const k = normalizePaymentKey(tx.paymentType);
      if (!map.has(k)) map.set(k, formatPaymentLabel(tx.paymentType));
    }
    return Array.from(map.entries()).map(([key, label]) => ({ key, label }));
  }, [transactions]);

  const filteredTransactions = useMemo(() => {
    const q = txSearch.trim().toLowerCase();
    return transactions.filter((tx) => {
      if (txPumpFilter !== 'all' && String(tx.pumpId) !== txPumpFilter) return false;
      if (txFuelFilter !== 'all' && tx.fuelType !== txFuelFilter) return false;
      if (txPaymentFilter !== 'all' && normalizePaymentKey(tx.paymentType) !== txPaymentFilter) {
        return false;
      }
      if (!q) return true;
      return (
        tx.id.toLowerCase().includes(q) ||
        tx.pumpName.toLowerCase().includes(q) ||
        resolveFuelLabel(tx.fuelType).toLowerCase().includes(q) ||
        formatPaymentLabel(tx.paymentType).toLowerCase().includes(q)
      );
    });
  }, [transactions, txSearch, txPumpFilter, txFuelFilter, txPaymentFilter, resolveFuelLabel]);

  const handleNotesSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newNote.trim()) return;
    onAddNote(newNote);
    setNewNote('');
    setNoteSuccess(true);
    setTimeout(() => setNoteSuccess(false), 2000);
  };

  const tabs: Array<{
    id: ReportTabId;
    label: string;
    hint: string;
    icon: React.ComponentType<{ className?: string }>;
    badge: string;
  }> = [
    {
      id: 'summary',
      label: 'Resumen',
      hint: 'Combustibles y pagos',
      icon: PieChart,
      badge: String(totals.collectedCount),
    },
    {
      id: 'dispensers',
      label: 'Surtidores y Contadores',
      hint: 'Caras, mangueras y PTS-2',
      icon: Gauge,
      badge: `${dispensers.length} caras`,
    },
    {
      id: 'transactions',
      label: 'Detalle de Ventas',
      hint: 'Transacciones del turno',
      icon: ListChecks,
      badge: String(transactions.length),
    },
    {
      id: 'notes',
      label: 'Notas y Alertas',
      hint: 'Bitácora del operador',
      icon: MessageSquare,
      badge: String(alerts.length),
    },
  ];

  return (
    <div className="space-y-5 animate-fadeIn" id="shift-report-main-grid">
      {/* Cabecera unificada + Barra de Tabs */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="bg-gradient-to-r from-slate-950 via-[#102d55] to-[#173e70] px-5 py-4 text-white">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="rounded-lg border border-white/15 bg-white/10 p-2">
                  <Fuel className="h-5 w-5 text-blue-200" />
                </span>
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-blue-200">
                    Turno {shiftDetails.shiftId} · {shiftDetails.operatorName}
                  </p>
                  <h1 className="font-sans text-lg font-extrabold tracking-tight">
                    Reporte de Ventas del Turno
                  </h1>
                </div>
                <span
                  className={`rounded-full px-2.5 py-0.5 font-mono text-[10px] font-bold uppercase ${
                    shiftDetails.status === 'Active'
                      ? 'border border-emerald-300/30 bg-emerald-400/15 text-emerald-200'
                      : 'border border-red-300/30 bg-red-400/15 text-red-200'
                  }`}
                >
                  {shiftDetails.status === 'Active' ? 'Activo' : 'Cerrado'}
                </span>
              </div>
              <p className="text-xs text-slate-300">
                Inicio: <span className="font-mono text-blue-100">{shiftDetails.startTime}</span>
                {shiftDetails.endTime && shiftDetails.endTime !== 'En curso' && (
                  <>
                    {' '}· Cierre: <span className="font-mono text-blue-100">{shiftDetails.endTime}</span>
                  </>
                )}
                {' '}· Arquitectura: <strong className="text-white">{dispensers.length}</strong> caras ·{' '}
                <strong className="text-white">{tanks.length}</strong> tanques ·{' '}
                <strong className="text-white">{mappedFuelRows.length}</strong> combustibles ({unitShort})
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowClosuresHistory(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/20 bg-white/10 px-3 py-2 text-xs font-bold text-white transition-colors hover:bg-white/20 cursor-pointer"
                title="Ver comparación de turnos cerrados anteriormente"
              >
                <History className="h-3.5 w-3.5 text-blue-200" />
                Historial de Cierres
              </button>

              <button
                type="button"
                disabled={isShiftClosing}
                onClick={onCloseShift}
                id="close-shift-ctabutton"
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-bold shadow transition-all ${
                  isShiftClosing
                    ? 'cursor-not-allowed bg-amber-500 text-slate-950 animate-pulse'
                    : 'cursor-pointer bg-emerald-600 text-white hover:bg-emerald-500'
                }`}
              >
                <Clipboard className="h-3.5 w-3.5" />
                {isShiftClosing
                  ? `Cierre retenido (${activeDispensingCount} mangueras)`
                  : 'Cerrar Turno'}
              </button>
            </div>
          </div>
        </div>

        {isShiftClosing && (
          <div className="border-b border-amber-300 bg-amber-50 px-5 py-3 text-xs text-amber-900">
            <strong>Cierre de turno retenido:</strong> hay{' '}
            <strong className="font-mono">{activeDispensingCount} manguera(s) despachando</strong>. El sistema
            sellará el turno automáticamente en cuanto finalicen el despacho.
          </div>
        )}

        <div className="border-b border-slate-200 bg-slate-50/80 px-3 pt-3 sm:px-4">
          <div className="flex gap-2 overflow-x-auto pb-3" role="tablist" aria-label="Secciones del reporte de turno">
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(tab.id)}
                  className={`group min-w-[180px] flex-1 rounded-xl border px-3.5 py-2.5 text-left transition-all cursor-pointer sm:flex-none sm:min-w-[195px] ${
                    active
                      ? 'border-[#1b365d] bg-[#1b365d] text-white shadow-md'
                      : 'border-slate-200 bg-white text-slate-600 hover:border-blue-300 hover:bg-blue-50/60'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <Icon
                      className={`h-4 w-4 shrink-0 ${
                        active ? 'text-blue-200' : 'text-slate-400 group-hover:text-[#355e9e]'
                      }`}
                    />
                    <span className="text-xs font-extrabold">{tab.label}</span>
                    <span
                      className={`ml-auto rounded-full px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                        active ? 'bg-white/15 text-blue-100' : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {tab.badge}
                    </span>
                  </div>
                  <p className={`mt-1 pl-6 text-[9px] ${active ? 'text-blue-100/80' : 'text-slate-400'}`}>
                    {tab.hint}
                  </p>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* ── TAB 1: Resumen (Combustibles y Pagos) ─────────────────────────── */}
      {activeTab === 'summary' && (
        <div className="space-y-6">
          {/* 4 KPIs */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Total Recaudado</p>
              <p className="mt-1 font-mono text-2xl font-extrabold text-[#1b365d]">
                {formatMoney(totals.collectedAmount, currencySymbol)}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                {totals.collectedCount} cobrada(s) · {totals.collectedVolume.toFixed(3)} {unitShort}
              </p>
            </div>

            <div className="rounded-xl border border-blue-200 bg-blue-50/60 p-4 shadow-sm">
              <p className="text-[11px] font-bold uppercase tracking-wider text-blue-800">Total Ventas del Turno</p>
              <p className="mt-1 font-mono text-2xl font-extrabold text-blue-950">
                {formatMoney(totals.totalShiftAmount, currencySymbol)}
              </p>
              <p className="mt-1 text-[11px] text-blue-700">
                {totals.totalShiftCount} venta(s) · {totals.totalShiftVolume.toFixed(3)} {unitShort}
              </p>
            </div>

            <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-4 shadow-sm">
              <p className="text-[11px] font-bold uppercase tracking-wider text-amber-800">Pendientes por Cobrar</p>
              <p className="mt-1 font-mono text-2xl font-extrabold text-amber-900">
                {formatMoney(totals.pendingAmount, currencySymbol)}
              </p>
              <p className="mt-1 text-[11px] text-amber-700">
                {totals.pendingCount} pendiente(s) · {totals.pendingVolume.toFixed(3)} {unitShort}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Volumen del Turno ({unitShort})
              </p>
              <p className="mt-1 font-mono text-2xl font-extrabold text-slate-900">
                {totals.totalShiftVolume.toFixed(3)} {unitShort}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                Cobrado: {totals.collectedVolume.toFixed(3)} · Pendiente: {totals.pendingVolume.toFixed(3)}
              </p>
            </div>
          </div>

          {/* Combustibles + Métodos de pago */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Ventas por combustible mapeado */}
            <div className="overflow-hidden rounded-xl border border-neutral-300 bg-white shadow-sm" id="fuel-sales-summary">
              <div className="flex items-center justify-between bg-[#1b365d] px-5 py-3 text-white">
                <h3 className="flex items-center gap-2 font-sans text-sm font-bold">
                  <Fuel className="h-4 w-4 text-blue-200" />
                  Ventas por Combustible (Mapeados)
                </h3>
                <span className="rounded bg-white/10 px-2 py-0.5 font-mono text-[10px]">
                  {mappedFuelRows.length} grados
                </span>
              </div>

              <div className="space-y-4 p-5">
                {mappedFuelRows.length === 0 ? (
                  <p className="py-6 text-center text-xs text-slate-400">
                    No hay combustibles mapeados en la estación.
                  </p>
                ) : (
                  mappedFuelRows.map((row) => (
                    <div key={row.fuelType} className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2">
                          <span className={`h-2.5 w-2.5 rounded-full ${row.color.dot}`} />
                          <span className="font-bold text-slate-800">{row.label}</span>
                          {row.activePrice !== null && (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
                              {currencySymbol}
                              {row.activePrice.toFixed(2)}/{unitShort}
                            </span>
                          )}
                        </div>
                        <span className="font-mono text-slate-700">
                          {row.collectedVol.toFixed(3)} {unitShort} ·{' '}
                          <strong>{formatMoney(row.collectedAmt, currencySymbol)}</strong>
                        </span>
                      </div>

                      <div className="relative flex h-6 w-full items-center overflow-hidden rounded bg-slate-100">
                        <div
                          className={`h-full transition-all ${row.color.bar}`}
                          style={{ width: `${Math.min(100, row.pct)}%` }}
                        />
                        <span
                          className={`absolute left-2 font-mono text-[10px] font-bold ${
                            row.pct >= 12 ? 'text-white drop-shadow' : 'text-slate-600'
                          }`}
                        >
                          {row.pct.toFixed(1)}%
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-500">
                        <span>
                          {row.nozzleCount} manguera(s)
                          {row.associatedTanks.length > 0 ? ` · Tanques: ${row.associatedTanks.join(', ')}` : ''}
                        </span>
                        {row.pendingCount > 0 && (
                          <span className="font-mono font-bold text-amber-700">
                            +{row.pendingCount} pend.: {row.pendingVol.toFixed(3)} {unitShort} (
                            {formatMoney(row.pendingAmt, currencySymbol)})
                          </span>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* Desglose dinámico de métodos de pago */}
            <div
              className="overflow-hidden rounded-xl border border-neutral-300 bg-white shadow-sm"
              id="payment-method-breakdown"
            >
              <div className="flex items-center justify-between bg-[#1b365d] px-5 py-3 text-white">
                <h3 className="flex items-center gap-2 font-sans text-sm font-bold">
                  <CreditCard className="h-4 w-4 text-blue-200" />
                  Desglose por Métodos de Pago
                </h3>
                <span className="rounded bg-white/10 px-2 py-0.5 font-mono text-[10px]">
                  {paymentRows.length} métodos
                </span>
              </div>

              <div className="space-y-4 p-5">
                <div className="flex flex-col items-center gap-5 sm:flex-row">
                  <div
                    className="relative flex h-28 w-28 shrink-0 items-center justify-center rounded-full border-4 border-slate-100"
                    style={{ background: paymentDonutGradient }}
                  >
                    <div className="flex h-16 w-16 flex-col items-center justify-center rounded-full bg-white text-center shadow-inner">
                      <span className="text-[9px] font-bold uppercase text-slate-400">Cobrado</span>
                      <span className="font-mono text-xs font-extrabold text-slate-900">
                        {totals.collectedCount}
                      </span>
                    </div>
                  </div>

                  <div className="w-full flex-1 space-y-2 text-xs">
                    {paymentRows.length === 0 ? (
                      <p className="text-slate-400">Sin métodos de pago registrados.</p>
                    ) : (
                      paymentRows.map((row) => (
                        <div
                          key={row.key}
                          className="flex items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50 px-2.5 py-1.5"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              className="h-3 w-3 shrink-0 rounded"
                              style={{ backgroundColor: row.color }}
                            />
                            <span className="truncate font-semibold text-slate-700">{row.label}</span>
                            <span className="shrink-0 font-mono text-[10px] text-slate-400">
                              ({row.count})
                            </span>
                          </div>
                          <span className="shrink-0 font-mono font-bold text-slate-900">
                            {formatMoney(row.amount, currencySymbol)}{' '}
                            <span className="text-[10px] font-normal text-slate-500">
                              ({row.pct.toFixed(1)}%)
                            </span>
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {totals.collectedAmount === 0 && (
                  <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-center text-[11px] text-slate-500">
                    Aún no hay ventas cobradas en este turno. Los porcentajes se actualizarán automáticamente al
                    cobrar.
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── TAB 2: Surtidores y Contadores (Arquitectura Mapeada + PTS-2) ─── */}
      {activeTab === 'dispensers' && (
        <div className="space-y-6">
          {/* Tabla de contadores PTS-2 vs Sistema */}
          <div className="overflow-hidden rounded-xl border border-neutral-300 bg-white shadow-sm" id="manual-meter-readings-card">
            <div className="flex flex-wrap items-center justify-between gap-2 bg-[#1b365d] px-5 py-3 text-white">
              <div className="flex items-center gap-2">
                <Gauge className="h-4 w-4 text-blue-200" />
                <h3 className="font-sans text-sm font-bold">
                  Contadores PTS-2 vs Sistema (Caras Mapeadas)
                </h3>
              </div>
              <button
                type="button"
                disabled={countersLoading || dispensers.length === 0}
                onClick={() => void fetchPtsCounters()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-blue-300/30 bg-white/10 px-3 py-1.5 text-xs font-bold text-white transition-colors hover:bg-white/20 disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${countersLoading ? 'animate-spin' : ''}`} />
                {countersLoading ? 'Consultando...' : 'Consultar Contadores PTS-2'}
              </button>
            </div>

            {countersError && (
              <div className="border-b border-amber-200 bg-amber-50 px-5 py-2 text-xs font-semibold text-amber-800">
                {countersError}
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-neutral-200 bg-slate-50 font-bold uppercase tracking-wider text-slate-500">
                    <th className="px-4 py-3">Cara</th>
                    <th className="px-4 py-3 text-right">Apertura ({unitShort})</th>
                    <th className="px-4 py-3 text-right">Actual PTS-2 ({unitShort})</th>
                    <th className="px-4 py-3 text-right">PTS Turno ({unitShort})</th>
                    <th className="px-4 py-3 text-right">Sistema ({unitShort})</th>
                    <th className="px-4 py-3 text-right">Dif. ({unitShort})</th>
                    <th className="px-4 py-3 text-right">Odómetro Físico</th>
                    <th className="px-4 py-3 text-right">Dif. Manual</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-200 font-mono">
                  {dispenserRows.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center font-sans text-slate-400">
                        No hay caras configuradas en la estación.
                      </td>
                    </tr>
                  ) : (
                    dispenserRows.map((row) => {
                      const manualRaw = manualMeters[row.id] ?? '';
                      const manualVal = manualRaw.trim() !== '' ? parseFloat(manualRaw) : null;
                      const manualDiff =
                        manualVal !== null && Number.isFinite(manualVal)
                          ? manualVal - row.systemVol
                          : null;
                      return (
                        <tr key={row.id} className="hover:bg-slate-50">
                          <td className="px-4 py-3 font-sans">
                            <span className="font-bold text-slate-900">{row.name}</span>
                            <span className="ml-2 text-[10px] text-slate-500">
                              {row.txCount} cobr.
                              {row.pendingCount > 0 ? ` · ${row.pendingCount} pend.` : ''}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right text-slate-600">
                            {row.openingVol !== null ? row.openingVol.toFixed(3) : '—'}
                          </td>
                          <td className="px-4 py-3 text-right text-slate-800">
                            {row.closingVol !== null ? row.closingVol.toFixed(3) : '—'}
                          </td>
                          <td className="px-4 py-3 text-right font-bold text-slate-900">
                            {row.ptsDelta !== null ? row.ptsDelta.toFixed(3) : '—'}
                          </td>
                          <td className="px-4 py-3 text-right text-blue-700">
                            {row.systemVol.toFixed(3)}
                          </td>
                          <td
                            className={`px-4 py-3 text-right font-bold ${
                              row.diff === null
                                ? 'text-slate-400'
                                : Math.abs(row.diff) < 0.05
                                  ? 'text-emerald-700'
                                  : 'text-amber-700'
                            }`}
                          >
                            {row.diff !== null ? `${row.diff >= 0 ? '+' : ''}${row.diff.toFixed(3)}` : '—'}
                          </td>
                          <td className="px-4 py-2 text-right">
                            <input
                              type="number"
                              step="0.001"
                              placeholder="0.000"
                              value={manualRaw}
                              onChange={(e) =>
                                setManualMeters((prev) => ({ ...prev, [row.id]: e.target.value }))
                              }
                              className="w-24 rounded border border-neutral-300 bg-white px-2 py-1 text-right text-xs focus:border-[#355e9e] focus:outline-none"
                            />
                          </td>
                          <td
                            className={`px-4 py-3 text-right font-bold ${
                              manualDiff === null
                                ? 'text-slate-400'
                                : Math.abs(manualDiff) < 0.05
                                  ? 'text-emerald-700'
                                  : 'text-rose-700'
                            }`}
                          >
                            {manualDiff !== null
                              ? `${manualDiff >= 0 ? '+' : ''}${manualDiff.toFixed(3)}`
                              : '—'}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
            <p className="border-t border-slate-200 bg-slate-50 px-5 py-2.5 text-[11px] text-slate-500">
              PTS Turno = Actual PTS-2 − Apertura del turno. Dif. = PTS Turno − Volumen del sistema ({unitShort}). El
              odómetro físico es opcional y se compara contra el volumen registrado en el sistema para esa cara.
            </p>
          </div>

          {/* Desglose por Cara y Manguera mapeada */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {dispenserRows.map((d) => (
              <div
                key={d.id}
                className="overflow-hidden rounded-xl border border-neutral-300 bg-white shadow-sm"
              >
                <div className="flex items-center justify-between border-b border-slate-200 bg-slate-100 px-4 py-2.5">
                  <span className="font-sans text-sm font-extrabold text-slate-900">{d.name}</span>
                  <span className="font-mono text-xs font-bold text-[#1b365d]">
                    {formatMoney(d.systemAmt + d.pendingAmt, currencySymbol)}
                  </span>
                </div>
                <div className="divide-y divide-slate-100 p-3 text-xs">
                  {d.nozzles.map((nz) => (
                    <div key={`${d.id}-${nz.index}`} className="flex items-center justify-between gap-2 py-2">
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-slate-800">
                          Manguera #{nz.index} · {nz.label}
                        </p>
                        <p className="text-[10px] text-slate-500">
                          {nz.collectedCount} cobr.
                          {nz.pendingCount > 0 && (
                            <span className="ml-1 font-bold text-amber-700">
                              · {nz.pendingCount} pend. ({formatMoney(nz.pendingAmt, currencySymbol)})
                            </span>
                          )}
                        </p>
                      </div>
                      <div className="shrink-0 text-right font-mono">
                        <p className="font-bold text-slate-900">
                          {formatMoney(nz.collectedAmt, currencySymbol)}
                        </p>
                        <p className="text-[10px] text-slate-500">
                          {nz.collectedVol.toFixed(3)} {unitShort}
                        </p>
                      </div>
                    </div>
                  ))}
                  {d.nozzles.length === 0 && (
                    <p className="py-3 text-center text-slate-400">Sin mangueras mapeadas.</p>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ── TAB 3: Detalle de Ventas (Transacciones del turno) ────────────── */}
      {activeTab === 'transactions' && (
        <div className="overflow-hidden rounded-xl border border-neutral-300 bg-white shadow-sm">
          <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 bg-slate-50 px-5 py-3.5">
            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={txSearch}
                onChange={(e) => setTxSearch(e.target.value)}
                placeholder="Buscar por ID, cara, combustible o pago..."
                className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-8 pr-3 text-xs text-slate-800 focus:border-[#355e9e] focus:outline-none"
              />
            </div>

            <select
              value={txPumpFilter}
              onChange={(e) => setTxPumpFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
            >
              <option value="all">Todas las caras</option>
              {dispensers.map((d) => (
                <option key={d.id} value={String(d.id)}>
                  {d.name}
                </option>
              ))}
            </select>

            <select
              value={txFuelFilter}
              onChange={(e) => setTxFuelFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
            >
              <option value="all">Todos los combustibles</option>
              {mappedFuelRows.map((f) => (
                <option key={f.fuelType} value={f.fuelType}>
                  {f.label}
                </option>
              ))}
            </select>

            <select
              value={txPaymentFilter}
              onChange={(e) => setTxPaymentFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
            >
              <option value="all">Todos los pagos</option>
              {txPaymentOptions.map((opt) => (
                <option key={opt.key} value={opt.key}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-neutral-200 bg-slate-100 font-bold uppercase tracking-wider text-slate-600">
                  <th className="px-5 py-3">Fecha / Hora</th>
                  <th className="px-5 py-3">ID</th>
                  <th className="px-5 py-3">Cara</th>
                  <th className="px-5 py-3">Combustible</th>
                  <th className="px-5 py-3 text-right">Volumen ({unitShort})</th>
                  <th className="px-5 py-3 text-right">Monto</th>
                  <th className="px-5 py-3">Método de Pago</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200">
                {filteredTransactions.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-5 py-8 text-center text-slate-400">
                      {transactions.length === 0
                        ? 'Aún no hay transacciones cobradas en este turno.'
                        : 'No hay transacciones que coincidan con los filtros.'}
                    </td>
                  </tr>
                ) : (
                  filteredTransactions.map((tx) => (
                    <tr key={tx.id} className="hover:bg-slate-50">
                      <td className="whitespace-nowrap px-5 py-2.5 font-mono text-slate-600">
                        {tx.dateTime}
                      </td>
                      <td className="whitespace-nowrap px-5 py-2.5 font-mono text-[11px] text-slate-500">
                        {tx.id}
                      </td>
                      <td className="px-5 py-2.5 font-semibold text-slate-800">{tx.pumpName}</td>
                      <td className="px-5 py-2.5 text-slate-700">{resolveFuelLabel(tx.fuelType)}</td>
                      <td className="px-5 py-2.5 text-right font-mono text-slate-800">
                        {tx.volume.toFixed(3)}
                      </td>
                      <td className="px-5 py-2.5 text-right font-mono font-bold text-slate-900">
                        {formatMoney(tx.amount, currencySymbol)}
                      </td>
                      <td className="px-5 py-2.5">
                        <span className="rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700">
                          {formatPaymentLabel(tx.paymentType)}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── TAB 4: Notas y Alertas del Turno ──────────────────────────────── */}
      {activeTab === 'notes' && (
        <div
          className="overflow-hidden rounded-xl border border-slate-800 bg-[#191c1e] text-[#e0e3e5] shadow-sm"
          id="shift-alerts-side-panel"
        >
          <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/60 px-5 py-3.5">
            <h3 className="flex items-center gap-2 font-sans text-sm font-bold uppercase tracking-wider text-white">
              <MessageSquare className="h-4 w-4 text-amber-400" />
              Alertas y Notas del Turno
            </h3>
            <span className="rounded-full bg-slate-800 px-2.5 py-0.5 font-mono text-[10px] font-bold text-slate-300">
              {alerts.length} registros
            </span>
          </div>

          <div className="max-h-[420px] space-y-3 overflow-y-auto p-5">
            {alerts.length === 0 ? (
              <p className="py-8 text-center text-xs text-slate-400">
                No hay alertas ni notas registradas en este turno.
              </p>
            ) : (
              alerts.map((a) => (
                <div
                  key={a.id}
                  className={`rounded-lg border p-3.5 text-xs leading-normal ${
                    a.isCustomNote
                      ? 'border-[#355e9e]/40 bg-[#1b365d]/50 text-slate-100'
                      : 'border-slate-700/60 bg-slate-800/40 text-slate-300'
                  }`}
                >
                  <div className="mb-1.5 flex justify-between border-b border-slate-700/40 pb-1 font-mono text-[10px] font-bold text-[#87a0cd]">
                    <span>{a.dateTime}</span>
                    <span className="uppercase text-[9px]">{a.isCustomNote ? 'Nota' : 'Alerta'}</span>
                  </div>

                  {a.isCustomNote ? (
                    <p className="italic text-white">&quot;{a.message || 'Sin mensaje'}&quot;</p>
                  ) : (
                    <div className="space-y-1">
                      <p className="font-semibold text-[#aec7f7]">
                        {a.pumpName.replace('Pump', 'Bomba')} - Transacción registrada
                      </p>
                      <p className="font-mono text-[11px]">
                        Vol: {a.volume} · Monto: {a.amount} · Pago: {formatPaymentLabel(a.paymentType)}
                      </p>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>

          <form onSubmit={handleNotesSubmit} className="space-y-2.5 border-t border-slate-800 bg-slate-900 p-5">
            <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#87a0cd]">
              Agregar Nota / Alerta del Operador
            </label>
            <div className="flex gap-2">
              <textarea
                value={newNote}
                onChange={(e) => setNewNote(e.target.value)}
                placeholder="ej. Manguera 3 gotea un poco, requiere revisión..."
                className="h-16 flex-1 resize-none rounded border border-[#355e9e] bg-[#1b365d]/40 p-2.5 text-xs text-white placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-[#93b9ff]"
              />
              <button
                type="submit"
                className="flex items-center justify-center rounded border border-blue-500/30 bg-[#355e9e] px-4 text-white transition-colors hover:bg-[#355e9e]/80 cursor-pointer"
                title="Guardar Nota"
              >
                <Save className="h-4 w-4" />
              </button>
            </div>
            {noteSuccess && (
              <p className="animate-pulse text-center text-[10px] font-bold text-emerald-400">
                ✓ Nota guardada para el próximo turno.
              </p>
            )}
          </form>
        </div>
      )}

      <ShiftClosuresHistoryModal
        show={showClosuresHistory}
        onClose={() => setShowClosuresHistory(false)}
        currencySymbol={currencySymbol}
        unitMeasure={unitMeasure}
      />
    </div>
  );
}
