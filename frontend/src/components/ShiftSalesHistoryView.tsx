/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  BarChart3,
  Clock,
  CreditCard,
  Droplets,
  Fuel,
  Gauge,
  History,
  ListChecks,
  RefreshCw,
  Search,
  TrendingUp,
  Users,
} from 'lucide-react';
import { api } from '../api';
import type { ShiftClosureRecord } from '../api/types';
import type { DispenserState, ShiftDetails, TankState, Transaction } from '../types';

type HistoryTabId = 'dashboard' | 'table' | 'shifts';
type ChartMetric = 'sales' | 'volume';

interface ShiftRecordItem {
  shift_id: string;
  operator_name: string;
  start_time: string;
  end_time: string;
  status: string;
}

interface UnifiedShiftRow {
  shiftId: string;
  operatorName: string;
  startTime: string;
  endTime: string;
  isActive: boolean;
  totalSales: number;
  totalVolume: number;
  transactionCount: number;
  pendingCount: number;
  fuelBreakdown: Array<{ fuel_type: string; volume: number; amount: number }>;
  paymentBreakdown: Array<{ method: string; amount: number }>;
}

interface ShiftSalesHistoryViewProps {
  transactions: Transaction[];
  dispensers?: DispenserState[];
  tanks?: TankState[];
  shiftDetails?: ShiftDetails;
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

const FUEL_HEX: Record<string, string> = {
  'Regular Unleaded': '#2563eb',
  'Premium Unleaded': '#f59e0b',
  Diesel: '#10b981',
  Kerosene: '#8b5cf6',
  LPG: '#e11d48',
};

const FALLBACK_COLORS = ['#2563eb', '#f59e0b', '#10b981', '#8b5cf6', '#ec4899', '#06b6d4', '#64748b'];

const PAYMENT_TRANSLATIONS: Record<string, string> = {
  Cash: 'Efectivo',
  'Credit Card': 'Tarjeta de Crédito',
  'Debit Card': 'Tarjeta de Débito',
  'Fleet Card': 'Tarjeta de Flota',
  Auto: 'Automático',
};

function normalizePaymentLabel(raw?: string): string {
  const clean = String(raw ?? '').trim();
  if (!clean) return 'Sin especificar';
  const low = clean.toLowerCase();
  if (low.includes('sinpe')) return 'SINPE Móvil';
  if (low.includes('cash') || low.includes('efectivo')) return 'Efectivo';
  if (low.includes('fleet') || low.includes('flot')) return 'Tarjeta / Vale Flota';
  if (low.includes('credit') || low.includes('crédit')) return 'Tarjeta de Crédito';
  if (low.includes('debit') || low.includes('débit')) return 'Tarjeta de Débito';
  if (low.includes('card') || low.includes('tarjet')) return 'Tarjeta';
  if (low.includes('transfer') || low.includes('depósito') || low.includes('deposito')) return 'Transferencia';
  return PAYMENT_TRANSLATIONS[clean] || clean;
}

function formatMoney(amount: number, symbol: string): string {
  return `${symbol}${amount.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatCompact(amount: number): string {
  if (amount >= 1_000_000) return `${(amount / 1_000_000).toFixed(1)}M`;
  if (amount >= 1_000) return `${(amount / 1_000).toFixed(1)}k`;
  return amount.toFixed(0);
}

function shortShiftLabel(shiftId: string): string {
  const parts = shiftId.split('-');
  if (parts.length >= 3 && parts[1].length === 8) {
    const mm = parts[1].slice(4, 6);
    const dd = parts[1].slice(6, 8);
    return `${dd}/${mm}#${parts[2]}`;
  }
  return shiftId.slice(-8);
}

export default function ShiftSalesHistoryView({
  transactions,
  dispensers = [],
  tanks = [],
  shiftDetails,
  currencySymbol = '$',
  unitMeasure = 'Litros',
}: ShiftSalesHistoryViewProps) {
  const unitShort = unitMeasure === 'Galones' ? 'Gal' : 'L';

  const [activeTab, setActiveTab] = useState<HistoryTabId>('dashboard');
  const [chartMetric, setChartMetric] = useState<ChartMetric>('sales');
  const [hoveredBarIdx, setHoveredBarIdx] = useState<number | null>(null);

  const [shiftsHistory, setShiftsHistory] = useState<ShiftRecordItem[]>([]);
  const [closuresHistory, setClosuresHistory] = useState<ShiftClosureRecord[]>([]);
  const [loadingOverview, setLoadingOverview] = useState(false);

  // Table tab state (matches previous behavior 1:1)
  const [selectedShiftFilter, setSelectedShiftFilter] = useState<string>('');
  const [shiftTrxList, setShiftTrxList] = useState<Transaction[]>(transactions);
  const [loadingTrxs, setLoadingTrxs] = useState(false);
  const [trxSearchQuery, setTrxSearchQuery] = useState('');
  const [trxDateFilter, setTrxDateFilter] = useState('');

  const loadOverview = useCallback(async () => {
    setLoadingOverview(true);
    try {
      const [shiftsRes, closuresRes] = await Promise.all([
        api.getShifts(),
        api.getShiftClosures(100),
      ]);
      if (shiftsRes?.ok && Array.isArray(shiftsRes.data)) {
        setShiftsHistory(shiftsRes.data as ShiftRecordItem[]);
      }
      if (closuresRes?.ok && Array.isArray(closuresRes.data)) {
        setClosuresHistory(closuresRes.data);
      }
    } catch {
      // Keep previous cached data on transient network errors
    } finally {
      setLoadingOverview(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (!selectedShiftFilter) {
      setShiftTrxList(transactions);
      return;
    }
    setLoadingTrxs(true);
    api
      .getShiftTransactions(selectedShiftFilter)
      .then((res) => {
        if (res && res.ok && Array.isArray(res.data)) {
          setShiftTrxList(res.data);
        } else {
          setShiftTrxList([]);
        }
      })
      .catch(() => {
        setShiftTrxList([]);
      })
      .finally(() => setLoadingTrxs(false));
  }, [selectedShiftFilter, transactions]);

  // Live station snapshot
  const stationStats = useMemo(() => {
    let totalNozzles = 0;
    let dispensingNozzles = 0;
    let pendingCount = 0;
    let pendingAmount = 0;
    let pendingVolume = 0;

    for (const d of dispensers) {
      for (const n of d.nozzles) {
        totalNozzles += 1;
        if (n.status === 'Dispensing' || n.status === 'Fueling') dispensingNozzles += 1;
        for (const p of n.pendingTransactions || []) {
          pendingCount += 1;
          pendingAmount += p.amount;
          pendingVolume += p.volume;
        }
      }
    }

    const avgTankPct =
      tanks.length > 0
        ? tanks.reduce(
            (sum, t) => sum + (t.maxCapacity > 0 ? Math.min(100, (t.currentLevel / t.maxCapacity) * 100) : 0),
            0,
          ) / tanks.length
        : 0;
    const lowTankCount = tanks.filter(
      (t) => t.maxCapacity > 0 && t.currentLevel / t.maxCapacity < 0.15,
    ).length;

    return {
      pumpCount: dispensers.length,
      totalNozzles,
      dispensingNozzles,
      pendingCount,
      pendingAmount,
      pendingVolume,
      tankCount: tanks.length,
      avgTankPct,
      lowTankCount,
    };
  }, [dispensers, tanks]);

  // Live active shift breakdowns computed from props.transactions
  const liveActiveShiftMetrics = useMemo(() => {
    const fuelMap = new Map<string, { fuel_type: string; volume: number; amount: number }>();
    const payMap = new Map<string, { method: string; amount: number }>();
    let totalSales = 0;
    let totalVolume = 0;

    for (const tx of transactions) {
      totalSales += tx.amount;
      totalVolume += tx.volume;

      const fKey = tx.fuelType || 'Regular Unleaded';
      const fCur = fuelMap.get(fKey) || { fuel_type: fKey, volume: 0, amount: 0 };
      fCur.volume += tx.volume;
      fCur.amount += tx.amount;
      fuelMap.set(fKey, fCur);

      const pKey = normalizePaymentLabel(tx.paymentType);
      const pCur = payMap.get(pKey) || { method: pKey, amount: 0 };
      pCur.amount += tx.amount;
      payMap.set(pKey, pCur);
    }

    return {
      totalSales,
      totalVolume,
      transactionCount: transactions.length,
      fuelBreakdown: Array.from(fuelMap.values()),
      paymentBreakdown: Array.from(payMap.values()),
    };
  }, [transactions]);

  // Merge shifts + closures + live active shift
  const unifiedShifts = useMemo<UnifiedShiftRow[]>(() => {
    const closureByShift = new Map<string, ShiftClosureRecord>();
    for (const c of closuresHistory) {
      if (!closureByShift.has(c.shift_id)) {
        closureByShift.set(c.shift_id, c);
      }
    }

    const rows: UnifiedShiftRow[] = [];
    const seen = new Set<string>();

    for (const s of shiftsHistory) {
      seen.add(s.shift_id);
      const isActive = s.status === 'Active';
      const cl = closureByShift.get(s.shift_id);
      if (isActive) {
        rows.push({
          shiftId: s.shift_id,
          operatorName: s.operator_name || shiftDetails?.operatorName || 'Operador',
          startTime: s.start_time || shiftDetails?.startTime || '—',
          endTime: 'En curso',
          isActive: true,
          totalSales: liveActiveShiftMetrics.totalSales,
          totalVolume: liveActiveShiftMetrics.totalVolume,
          transactionCount: liveActiveShiftMetrics.transactionCount,
          pendingCount: stationStats.pendingCount,
          fuelBreakdown: liveActiveShiftMetrics.fuelBreakdown,
          paymentBreakdown: liveActiveShiftMetrics.paymentBreakdown,
        });
      } else {
        rows.push({
          shiftId: s.shift_id,
          operatorName: cl?.operator_name || s.operator_name || 'Operador',
          startTime: s.start_time || cl?.opened_at || '—',
          endTime: s.end_time || cl?.closed_at || '—',
          isActive: false,
          totalSales: Number(cl?.total_sales || 0),
          totalVolume: Number(cl?.total_volume || 0),
          transactionCount: Number(cl?.transaction_count || 0),
          pendingCount: Number(cl?.pending_count || 0),
          fuelBreakdown: Array.isArray(cl?.fuel_breakdown) ? cl!.fuel_breakdown : [],
          paymentBreakdown: Array.isArray(cl?.payment_breakdown) ? cl!.payment_breakdown : [],
        });
      }
    }

    // Include any closure whose shift row wasn't returned
    for (const cl of closuresHistory) {
      if (seen.has(cl.shift_id)) continue;
      rows.push({
        shiftId: cl.shift_id,
        operatorName: cl.operator_name || 'Operador',
        startTime: cl.opened_at || '—',
        endTime: cl.closed_at || '—',
        isActive: false,
        totalSales: Number(cl.total_sales || 0),
        totalVolume: Number(cl.total_volume || 0),
        transactionCount: Number(cl.transaction_count || 0),
        pendingCount: Number(cl.pending_count || 0),
        fuelBreakdown: Array.isArray(cl.fuel_breakdown) ? cl.fuel_breakdown : [],
        paymentBreakdown: Array.isArray(cl.payment_breakdown) ? cl.payment_breakdown : [],
      });
    }

    // Ensure active shift is present even if /shifts hasn't loaded yet
    if (!rows.some((r) => r.isActive) && shiftDetails?.shiftId) {
      rows.unshift({
        shiftId: shiftDetails.shiftId,
        operatorName: shiftDetails.operatorName || 'Operador',
        startTime: shiftDetails.startTime || '—',
        endTime: 'En curso',
        isActive: true,
        totalSales: liveActiveShiftMetrics.totalSales,
        totalVolume: liveActiveShiftMetrics.totalVolume,
        transactionCount: liveActiveShiftMetrics.transactionCount,
        pendingCount: stationStats.pendingCount,
        fuelBreakdown: liveActiveShiftMetrics.fuelBreakdown,
        paymentBreakdown: liveActiveShiftMetrics.paymentBreakdown,
      });
    }

    // Put active shift first, rest preserve backend DESC order
    return rows.sort((a, b) => (a.isActive === b.isActive ? 0 : a.isActive ? -1 : 1));
  }, [shiftsHistory, closuresHistory, shiftDetails, liveActiveShiftMetrics, stationStats.pendingCount]);

  const activeShiftRow = useMemo(() => unifiedShifts.find((s) => s.isActive) ?? null, [unifiedShifts]);
  const closedCount = useMemo(() => unifiedShifts.filter((s) => !s.isActive).length, [unifiedShifts]);

  // Global aggregated statistics
  const globalStats = useMemo(() => {
    const totalSales = unifiedShifts.reduce((s, r) => s + r.totalSales, 0);
    const totalVolume = unifiedShifts.reduce((s, r) => s + r.totalVolume, 0);
    const totalTransactions = unifiedShifts.reduce((s, r) => s + r.transactionCount, 0);
    const avgTicket = totalTransactions > 0 ? totalSales / totalTransactions : 0;
    const avgSalesPerShift = unifiedShifts.length > 0 ? totalSales / unifiedShifts.length : 0;
    const avgVolPerShift = unifiedShifts.length > 0 ? totalVolume / unifiedShifts.length : 0;

    // Fuels aggregation
    const fuelMap = new Map<string, { fuelType: string; label: string; volume: number; amount: number; color: string }>();
    const payMap = new Map<string, { label: string; amount: number; color: string }>();
    const opMap = new Map<
      string,
      { operator: string; shifts: number; transactions: number; volume: number; sales: number }
    >();

    for (const shift of unifiedShifts) {
      for (const f of shift.fuelBreakdown) {
        const key = f.fuel_type || 'Regular Unleaded';
        const cur = fuelMap.get(key) || {
          fuelType: key,
          label: FUEL_TRANSLATIONS[key] || key,
          volume: 0,
          amount: 0,
          color: FUEL_HEX[key] || FALLBACK_COLORS[fuelMap.size % FALLBACK_COLORS.length],
        };
        cur.volume += Number(f.volume || 0);
        cur.amount += Number(f.amount || 0);
        fuelMap.set(key, cur);
      }

      for (const p of shift.paymentBreakdown) {
        const label = normalizePaymentLabel(p.method);
        const cur = payMap.get(label) || {
          label,
          amount: 0,
          color: FALLBACK_COLORS[payMap.size % FALLBACK_COLORS.length],
        };
        cur.amount += Number(p.amount || 0);
        payMap.set(label, cur);
      }

      const opName = shift.operatorName || 'Operador';
      const opCur = opMap.get(opName) || {
        operator: opName,
        shifts: 0,
        transactions: 0,
        volume: 0,
        sales: 0,
      };
      opCur.shifts += 1;
      opCur.transactions += shift.transactionCount;
      opCur.volume += shift.totalVolume;
      opCur.sales += shift.totalSales;
      opMap.set(opName, opCur);
    }

    const fuelRows = Array.from(fuelMap.values())
      .map((r) => ({ ...r, pct: totalSales > 0 ? (r.amount / totalSales) * 100 : 0 }))
      .sort((a, b) => b.amount - a.amount);

    const totalPayAmt = Array.from(payMap.values()).reduce((s, r) => s + r.amount, 0);
    const paymentRows = Array.from(payMap.values())
      .map((r) => ({ ...r, pct: totalPayAmt > 0 ? (r.amount / totalPayAmt) * 100 : 0 }))
      .sort((a, b) => b.amount - a.amount);

    const operatorRows = Array.from(opMap.values()).sort((a, b) => b.sales - a.sales);

    return {
      totalSales,
      totalVolume,
      totalTransactions,
      avgTicket,
      avgSalesPerShift,
      avgVolPerShift,
      fuelRows,
      paymentRows,
      operatorRows,
      totalFuelAmt: fuelRows.reduce((s, r) => s + r.amount, 0),
    };
  }, [unifiedShifts]);

  // Last 12 shifts chronologically (oldest → newest, active shift rightmost)
  const chartShifts = useMemo(() => {
    const ordered = [...unifiedShifts].reverse();
    return ordered.slice(-12);
  }, [unifiedShifts]);

  // Donut SVG geometry for fuel distribution
  const fuelDonutSegments = useMemo(() => {
    const total = globalStats.totalFuelAmt;
    if (total <= 0) return [];
    const radius = 42;
    const circumference = 2 * Math.PI * radius;
    let offset = 0;
    return globalStats.fuelRows.map((row) => {
      const frac = row.amount / total;
      const dash = frac * circumference;
      const seg = { ...row, radius, circumference, dash, offset };
      offset += dash;
      return seg;
    });
  }, [globalStats.fuelRows, globalStats.totalFuelAmt]);

  // Filtered transactions for existing Table tab
  const displayedTransactions = useMemo(() => {
    return shiftTrxList.filter((t) => {
      if (trxDateFilter && !t.dateTime.startsWith(trxDateFilter)) return false;
      if (trxSearchQuery.trim()) {
        const q = trxSearchQuery.toLowerCase();
        const matchId = t.id.toLowerCase().includes(q);
        const matchPump = t.pumpName.toLowerCase().includes(q);
        const matchFuel = (FUEL_TRANSLATIONS[t.fuelType] || t.fuelType).toLowerCase().includes(q);
        const matchPayment = normalizePaymentLabel(t.paymentType).toLowerCase().includes(q);
        if (!matchId && !matchPump && !matchFuel && !matchPayment) return false;
      }
      return true;
    });
  }, [shiftTrxList, trxDateFilter, trxSearchQuery]);

  const openShiftInTable = (shiftId: string, isActive: boolean) => {
    setSelectedShiftFilter(isActive ? '' : shiftId);
    setTrxDateFilter('');
    setTrxSearchQuery('');
    setActiveTab('table');
  };

  // Bar + Trend chart SVG geometry
  const svgW = 680;
  const svgH = 240;
  const padL = 56;
  const padR = 20;
  const padT = 22;
  const padB = 46;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;
  const maxVal = Math.max(
    1,
    ...chartShifts.map((s) => (chartMetric === 'sales' ? s.totalSales : s.totalVolume)),
  );
  const slotW = chartShifts.length > 0 ? plotW / chartShifts.length : plotW;
  const barW = Math.min(38, Math.max(12, slotW * 0.58));

  const trendPath = chartShifts
    .map((s, idx) => {
      const val = chartMetric === 'sales' ? s.totalSales : s.totalVolume;
      const x = padL + idx * slotW + slotW / 2;
      const y = padT + plotH - (val / maxVal) * plotH;
      return `${idx === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(' ');

  const hoveredShift = hoveredBarIdx !== null ? chartShifts[hoveredBarIdx] ?? null : null;

  const tabs: Array<{
    id: HistoryTabId;
    label: string;
    hint: string;
    icon: React.ComponentType<{ className?: string }>;
    badge: string;
  }> = [
    {
      id: 'dashboard',
      label: 'Dashboard Estadístico',
      hint: 'Estado actual y gráficos',
      icon: BarChart3,
      badge: `${unifiedShifts.length} turnos`,
    },
    {
      id: 'table',
      label: 'Ventas por Turno',
      hint: 'Tabla detallada de transacciones',
      icon: ListChecks,
      badge: String(displayedTransactions.length),
    },
    {
      id: 'shifts',
      label: 'Turnos Registrados',
      hint: 'Comparativa activo e históricos',
      icon: History,
      badge: String(unifiedShifts.length),
    },
  ];

  return (
    <div className="space-y-5 animate-fadeIn" id="daily-sales-history-view">
      {/* Cabecera unificada + Barra de Tabs */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="bg-gradient-to-r from-slate-950 via-[#102d55] to-[#173e70] px-5 py-4 text-white">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="rounded-lg border border-white/15 bg-white/10 p-2">
                  <TrendingUp className="h-5 w-5 text-blue-200" />
                </span>
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-blue-200">
                    Analítica y auditoría de estación
                  </p>
                  <h2 className="font-sans text-lg font-extrabold tracking-tight">
                    Historial de Ventas por Turno
                  </h2>
                </div>
              </div>
              <p className="text-xs text-slate-300">
                Resumen estadístico acumulado, estado del turno abierto y tabla detallada de transacciones.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {activeShiftRow && (
                <span className="inline-flex items-center gap-2 rounded-full border border-emerald-300/30 bg-emerald-400/15 px-3 py-1.5 text-[11px] font-bold text-emerald-100">
                  <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                  Abierto: <span className="font-mono">{activeShiftRow.shiftId}</span> · {activeShiftRow.operatorName}
                </span>
              )}
              <button
                type="button"
                disabled={loadingOverview}
                onClick={() => void loadOverview()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/20 bg-white/10 px-3 py-1.5 text-xs font-bold text-white transition-colors hover:bg-white/20 disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingOverview ? 'animate-spin' : ''}`} />
                Actualizar
              </button>
            </div>
          </div>
        </div>

        <div className="border-b border-slate-200 bg-slate-50/80 px-3 pt-3 sm:px-4">
          <div className="flex gap-2 overflow-x-auto pb-3" role="tablist" aria-label="Secciones del historial de ventas por turno">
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
                  className={`group min-w-[190px] flex-1 rounded-xl border px-3.5 py-2.5 text-left transition-all cursor-pointer sm:flex-none sm:min-w-[215px] ${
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

      {/* ── TAB 1: Dashboard Estadístico ─────────────────────────────────── */}
      {activeTab === 'dashboard' && (
        <div className="space-y-6">
          {/* 6 KPIs ejecutivos */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4 shadow-sm">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-800">Turno Abierto Actual</p>
                <Clock className="h-4 w-4 text-emerald-600" />
              </div>
              <p className="mt-1 font-mono text-xl font-extrabold text-emerald-950">
                {activeShiftRow ? activeShiftRow.shiftId : 'Sin turno abierto'}
              </p>
              <p className="mt-1 text-[11px] text-emerald-800">
                {activeShiftRow ? (
                  <>
                    {activeShiftRow.operatorName} · {formatMoney(activeShiftRow.totalSales, currencySymbol)}
                    {stationStats.pendingCount > 0 && ` · ${stationStats.pendingCount} pend.`}
                  </>
                ) : (
                  'Abre un turno para registrar ventas.'
                )}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Total de Turnos</p>
                <History className="h-4 w-4 text-[#355e9e]" />
              </div>
              <p className="mt-1 font-mono text-2xl font-extrabold text-[#1b365d]">
                {unifiedShifts.length}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                {activeShiftRow ? '1 abierto' : '0 abiertos'} · {closedCount} cerrados
              </p>
            </div>

            <div className="rounded-xl border border-blue-200 bg-blue-50/50 p-4 shadow-sm">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-bold uppercase tracking-wider text-blue-800">Recaudación Acumulada</p>
                <TrendingUp className="h-4 w-4 text-blue-600" />
              </div>
              <p className="mt-1 font-mono text-2xl font-extrabold text-blue-950">
                {formatMoney(globalStats.totalSales, currencySymbol)}
              </p>
              <p className="mt-1 text-[11px] text-blue-700">
                Ticket prom.: {formatMoney(globalStats.avgTicket, currencySymbol)} · Prom./turno:{' '}
                {formatMoney(globalStats.avgSalesPerShift, currencySymbol)}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Volumen Total ({unitShort})
                </p>
                <Droplets className="h-4 w-4 text-cyan-600" />
              </div>
              <p className="mt-1 font-mono text-2xl font-extrabold text-slate-900">
                {globalStats.totalVolume.toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 })}{' '}
                {unitShort}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                Prom. por turno: {globalStats.avgVolPerShift.toFixed(2)} {unitShort}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Total Transacciones</p>
                <Activity className="h-4 w-4 text-indigo-600" />
              </div>
              <p className="mt-1 font-mono text-2xl font-extrabold text-slate-900">
                {globalStats.totalTransactions.toLocaleString('en-US')}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                {stationStats.pendingCount > 0
                  ? `${stationStats.pendingCount} pendiente(s) en pista (${formatMoney(stationStats.pendingAmount, currencySymbol)})`
                  : 'Sin despachos pendientes por cobrar'}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Estado de la Estación</p>
                <Gauge className="h-4 w-4 text-slate-600" />
              </div>
              <p className="mt-1 font-mono text-2xl font-extrabold text-slate-900">
                {stationStats.pumpCount} caras · {stationStats.tankCount} tanques
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                {stationStats.dispensingNozzles}/{stationStats.totalNozzles} mangueras despachando · Tanques prom.:{' '}
                {stationStats.avgTankPct.toFixed(0)}%
                {stationStats.lowTankCount > 0 && (
                  <span className="ml-1 font-bold text-rose-600">({stationStats.lowTankCount} bajo 15%)</span>
                )}
              </p>
            </div>
          </div>

          {/* Gráfico 1: Evolución por turno (Barras + Tendencia SVG) */}
          <div className="overflow-hidden rounded-xl border border-neutral-300 bg-white shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-5 py-3">
              <div>
                <h3 className="flex items-center gap-2 font-sans text-sm font-bold text-slate-900">
                  <BarChart3 className="h-4 w-4 text-[#355e9e]" />
                  Evolución por Turno (Últimos {chartShifts.length})
                </h3>
                <p className="text-[11px] text-slate-500">
                  Pase el cursor para ver detalle o haga clic en una barra para abrir sus ventas.
                </p>
              </div>
              <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white p-0.5">
                <button
                  type="button"
                  onClick={() => setChartMetric('sales')}
                  className={`rounded-md px-3 py-1 text-[11px] font-bold transition-colors cursor-pointer ${
                    chartMetric === 'sales' ? 'bg-[#1b365d] text-white' : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  Ingresos ({currencySymbol})
                </button>
                <button
                  type="button"
                  onClick={() => setChartMetric('volume')}
                  className={`rounded-md px-3 py-1 text-[11px] font-bold transition-colors cursor-pointer ${
                    chartMetric === 'volume' ? 'bg-[#1b365d] text-white' : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  Volumen ({unitShort})
                </button>
              </div>
            </div>

            <div className="relative p-4">
              {chartShifts.length === 0 ? (
                <p className="py-12 text-center text-xs text-slate-400">
                  Sin datos de turnos para graficar todavía.
                </p>
              ) : (
                <>
                  <svg viewBox={`0 0 ${svgW} ${svgH}`} className="h-auto w-full select-none" role="img" aria-label="Gráfico de evolución de ventas por turno">
                    {[0, 0.25, 0.5, 0.75, 1].map((t) => {
                      const y = padT + plotH - t * plotH;
                      const labelVal = maxVal * t;
                      return (
                        <g key={t}>
                          <line
                            x1={padL}
                            y1={y}
                            x2={svgW - padR}
                            y2={y}
                            stroke="#e2e8f0"
                            strokeWidth="1"
                            strokeDasharray={t === 0 ? undefined : '4 4'}
                          />
                          <text x={padL - 8} y={y + 4} textAnchor="end" fontSize="10" fill="#64748b" fontFamily="monospace">
                            {formatCompact(labelVal)}
                          </text>
                        </g>
                      );
                    })}

                    {/* Trend line */}
                    {chartShifts.length > 1 && (
                      <path
                        d={trendPath}
                        fill="none"
                        stroke="#f59e0b"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    )}

                    {/* Bars */}
                    {chartShifts.map((s, idx) => {
                      const val = chartMetric === 'sales' ? s.totalSales : s.totalVolume;
                      const h = val > 0 ? Math.max(4, (val / maxVal) * plotH) : 2;
                      const cx = padL + idx * slotW + slotW / 2;
                      const x = cx - barW / 2;
                      const y = padT + plotH - h;
                      const isHovered = hoveredBarIdx === idx;
                      const fill = s.isActive ? (isHovered ? '#059669' : '#10b981') : isHovered ? '#1d4ed8' : '#355e9e';
                      return (
                        <g
                          key={s.shiftId}
                          className="cursor-pointer"
                          onMouseEnter={() => setHoveredBarIdx(idx)}
                          onMouseLeave={() => setHoveredBarIdx(null)}
                          onClick={() => openShiftInTable(s.shiftId, s.isActive)}
                        >
                          <rect x={x} y={y} width={barW} height={h} rx={5} fill={fill} />
                          <circle cx={cx} cy={y} r={isHovered ? 4 : 2.5} fill="#f59e0b" stroke="#fff" strokeWidth="1" />
                          <text
                            x={cx}
                            y={svgH - 22}
                            textAnchor="middle"
                            fontSize="9.5"
                            fontWeight={s.isActive ? 'bold' : 'normal'}
                            fill={s.isActive ? '#059669' : '#475569'}
                            fontFamily="monospace"
                          >
                            {shortShiftLabel(s.shiftId)}
                          </text>
                          {s.isActive && (
                            <text x={cx} y={svgH - 9} textAnchor="middle" fontSize="8.5" fontWeight="bold" fill="#059669">
                              ABIERTO
                            </text>
                          )}
                        </g>
                      );
                    })}
                  </svg>

                  {/* Interactive hover detail bar */}
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px]">
                    {hoveredShift ? (
                      <>
                        <span className="font-mono font-bold text-slate-900">
                          {hoveredShift.shiftId} {hoveredShift.isActive ? '(ABIERTO)' : '(CERRADO)'}
                        </span>
                        <span className="text-slate-600">{hoveredShift.operatorName}</span>
                        <span className="font-mono font-bold text-[#1b365d]">
                          {formatMoney(hoveredShift.totalSales, currencySymbol)} ·{' '}
                          {hoveredShift.totalVolume.toFixed(3)} {unitShort} · {hoveredShift.transactionCount} trx
                        </span>
                      </>
                    ) : (
                      <>
                        <div className="flex items-center gap-4 text-slate-600">
                          <span className="inline-flex items-center gap-1.5">
                            <span className="h-2.5 w-2.5 rounded-sm bg-[#355e9e]" /> Turno cerrado
                          </span>
                          <span className="inline-flex items-center gap-1.5">
                            <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500" /> Turno abierto
                          </span>
                          <span className="inline-flex items-center gap-1.5">
                            <span className="h-0.5 w-4 bg-amber-500" /> Tendencia
                          </span>
                        </div>
                        <span className="text-slate-400">Haga clic en un turno para ver sus transacciones.</span>
                      </>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>

          {/* Grid: Combustibles Donut + Métodos de Pago */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            {/* Combustible Donut SVG */}
            <div className="overflow-hidden rounded-xl border border-neutral-300 bg-white shadow-sm">
              <div className="flex items-center justify-between bg-[#1b365d] px-5 py-3 text-white">
                <h3 className="flex items-center gap-2 font-sans text-sm font-bold">
                  <Fuel className="h-4 w-4 text-blue-200" />
                  Distribución Acumulada por Combustible
                </h3>
                <span className="rounded bg-white/10 px-2 py-0.5 font-mono text-[10px]">
                  {globalStats.fuelRows.length} grados
                </span>
              </div>

              <div className="p-5">
                {globalStats.fuelRows.length === 0 ? (
                  <p className="py-8 text-center text-xs text-slate-400">Sin datos de combustible registrados.</p>
                ) : (
                  <div className="flex flex-col items-center gap-5 sm:flex-row">
                    <svg viewBox="0 0 110 110" className="h-36 w-36 shrink-0" role="img" aria-label="Distribución por combustible">
                      <circle cx="55" cy="55" r="42" fill="none" stroke="#f1f5f9" strokeWidth="16" />
                      <g transform="rotate(-90 55 55)">
                        {fuelDonutSegments.map((seg) => (
                          <circle
                            key={seg.fuelType}
                            cx="55"
                            cy="55"
                            r={seg.radius}
                            fill="none"
                            stroke={seg.color}
                            strokeWidth="16"
                            strokeDasharray={`${seg.dash} ${seg.circumference - seg.dash}`}
                            strokeDashoffset={-seg.offset}
                          />
                        ))}
                      </g>
                      <text x="55" y="52" textAnchor="middle" fontSize="9" fill="#64748b" fontWeight="bold">
                        TOTAL
                      </text>
                      <text x="55" y="65" textAnchor="middle" fontSize="11" fill="#0f172a" fontWeight="bold" fontFamily="monospace">
                        {formatCompact(globalStats.totalFuelAmt)}
                      </text>
                    </svg>

                    <div className="w-full flex-1 space-y-2 text-xs">
                      {globalStats.fuelRows.map((row) => (
                        <div key={row.fuelType} className="flex items-center justify-between gap-2 rounded-lg border border-slate-100 bg-slate-50 px-3 py-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="h-3 w-3 shrink-0 rounded" style={{ backgroundColor: row.color }} />
                            <div className="min-w-0">
                              <p className="truncate font-bold text-slate-800">{row.label}</p>
                              <p className="font-mono text-[10px] text-slate-500">
                                {row.volume.toFixed(3)} {unitShort}
                              </p>
                            </div>
                          </div>
                          <div className="shrink-0 text-right font-mono">
                            <p className="font-bold text-slate-900">{formatMoney(row.amount, currencySymbol)}</p>
                            <p className="text-[10px] text-slate-500">{row.pct.toFixed(1)}%</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Métodos de pago barras horizontales */}
            <div className="overflow-hidden rounded-xl border border-neutral-300 bg-white shadow-sm">
              <div className="flex items-center justify-between bg-[#1b365d] px-5 py-3 text-white">
                <h3 className="flex items-center gap-2 font-sans text-sm font-bold">
                  <CreditCard className="h-4 w-4 text-blue-200" />
                  Distribución por Métodos de Pago
                </h3>
                <span className="rounded bg-white/10 px-2 py-0.5 font-mono text-[10px]">
                  {globalStats.paymentRows.length} métodos
                </span>
              </div>

              <div className="space-y-3.5 p-5">
                {globalStats.paymentRows.length === 0 ? (
                  <p className="py-8 text-center text-xs text-slate-400">Sin pagos registrados todavía.</p>
                ) : (
                  globalStats.paymentRows.map((row) => (
                    <div key={row.label} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-bold text-slate-800">{row.label}</span>
                        <span className="font-mono text-slate-700">
                          <strong>{formatMoney(row.amount, currencySymbol)}</strong> ({row.pct.toFixed(1)}%)
                        </span>
                      </div>
                      <div className="h-4 w-full overflow-hidden rounded-full bg-slate-100">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{ width: `${Math.min(100, row.pct)}%`, backgroundColor: row.color }}
                        />
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          {/* Desempeño por operador */}
          <div className="overflow-hidden rounded-xl border border-neutral-300 bg-white shadow-sm">
            <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-5 py-3">
              <h3 className="flex items-center gap-2 font-sans text-sm font-bold text-slate-900">
                <Users className="h-4 w-4 text-[#355e9e]" />
                Resumen por Operador
              </h3>
              <span className="font-mono text-[11px] text-slate-500">
                {globalStats.operatorRows.length} operador(es)
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-neutral-200 bg-slate-100 font-bold uppercase tracking-wider text-slate-600">
                    <th className="px-5 py-2.5">Operador</th>
                    <th className="px-5 py-2.5 text-right">Turnos</th>
                    <th className="px-5 py-2.5 text-right">Transacciones</th>
                    <th className="px-5 py-2.5 text-right">Volumen ({unitShort})</th>
                    <th className="px-5 py-2.5 text-right">Total Recaudado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-200">
                  {globalStats.operatorRows.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-5 py-6 text-center text-slate-400">
                        Sin datos de operadores.
                      </td>
                    </tr>
                  ) : (
                    globalStats.operatorRows.map((op) => (
                      <tr key={op.operator} className="hover:bg-slate-50">
                        <td className="px-5 py-2.5 font-bold text-slate-800">{op.operator}</td>
                        <td className="px-5 py-2.5 text-right font-mono text-slate-700">{op.shifts}</td>
                        <td className="px-5 py-2.5 text-right font-mono text-slate-700">{op.transactions}</td>
                        <td className="px-5 py-2.5 text-right font-mono text-slate-700">{op.volume.toFixed(3)}</td>
                        <td className="px-5 py-2.5 text-right font-mono font-bold text-[#1b365d]">
                          {formatMoney(op.sales, currencySymbol)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ── TAB 2: Tabla detallada de Ventas por Turno (original intacta) ─── */}
      {activeTab === 'table' && (
        <div className="space-y-5 rounded-xl border border-neutral-300 bg-white p-6 shadow">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-neutral-200 pb-3">
            <div>
              <h3 className="flex items-center gap-2 font-sans text-base font-bold text-slate-800">
                <ListChecks className="h-4 w-4 text-[#355e9e]" />
                Detalle de Ventas por Turno
              </h3>
              <p className="mt-0.5 text-xs text-slate-500">
                Consulte el historial de ventas del turno actual o de turnos anteriores cerrados.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-[#355e9e] px-3 py-1 font-mono text-xs font-bold text-white shadow-sm">
                {displayedTransactions.length} {displayedTransactions.length === 1 ? 'Transacción' : 'Transacciones'}
              </span>
              <span className="rounded-full bg-slate-200 px-3 py-1 font-mono text-xs font-bold text-slate-800">
                {displayedTransactions.reduce((s, t) => s + t.volume, 0).toFixed(3)} {unitShort}
              </span>
              <span className="rounded-full bg-[#1b365d] px-3 py-1 font-mono text-xs font-bold text-white shadow-sm">
                Total Recaudado: {formatMoney(displayedTransactions.reduce((s, t) => s + t.amount, 0), currencySymbol)}
              </span>
            </div>
          </div>

          {/* Filtros de Búsqueda, Turno y Día */}
          <div className="grid grid-cols-1 gap-4 rounded-xl border border-neutral-200 bg-slate-50 p-4 md:grid-cols-3">
            <div>
              <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">Turno</label>
              <select
                value={selectedShiftFilter}
                onChange={(e) => setSelectedShiftFilter(e.target.value)}
                className="w-full cursor-pointer rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-bold text-slate-800 focus:outline-none"
              >
                <option value="">-- Turno Activo (Actual) --</option>
                {shiftsHistory.map((s) => (
                  <option key={s.shift_id} value={s.shift_id}>
                    {s.shift_id} - {s.operator_name} ({s.status === 'Active' ? 'Activo' : 'Cerrado'})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">Filtrar por Día</label>
              <input
                type="date"
                value={trxDateFilter}
                onChange={(e) => setTrxDateFilter(e.target.value)}
                className="w-full cursor-pointer rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs text-slate-800 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-[10px] font-bold uppercase tracking-wider text-slate-500">Buscar Transacción</label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={trxSearchQuery}
                  onChange={(e) => setTrxSearchQuery(e.target.value)}
                  placeholder="Ej: TRX-20, Cara 1, Efectivo, Regular..."
                  className="w-full rounded-lg border border-neutral-300 bg-white py-2 pl-8 pr-3 text-xs text-slate-800 focus:outline-none"
                />
              </div>
            </div>
          </div>

          <div className="relative overflow-x-auto">
            {loadingTrxs && (
              <div className="absolute inset-0 z-10 flex items-center justify-center bg-white/70">
                <span className="animate-pulse font-sans text-xs font-bold text-slate-600">
                  Cargando transacciones del turno...
                </span>
              </div>
            )}
            <table className="w-full border-collapse text-left text-sm" id="exhaustive-transactions-table">
              <thead>
                <tr className="border-b border-neutral-200 bg-slate-100 font-sans text-xs font-bold uppercase tracking-wider text-slate-700">
                  <th className="px-4 py-3">Código TRX</th>
                  <th className="px-4 py-3">Fecha y Hora</th>
                  <th className="px-4 py-3">Dispensador</th>
                  <th className="px-4 py-3">Grado Combustible</th>
                  <th className="px-4 py-3 text-right">Volumen ({unitShort})</th>
                  <th className="px-4 py-3 text-right">Importe Cobrado</th>
                  <th className="px-4 py-3 text-right">Método de Pago</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200 font-sans">
                {displayedTransactions.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="bg-red-50/30 px-4 py-8 text-center text-xs font-bold text-red-500">
                      ⚠ Turno sin transacciones.
                    </td>
                  </tr>
                ) : (
                  displayedTransactions.map((t) => (
                    <tr key={t.id} className="transition-colors hover:bg-slate-50">
                      <td className="px-4 py-3 font-mono text-xs font-bold text-slate-600">{t.id}</td>
                      <td className="px-4 py-3 text-xs text-slate-500">{t.dateTime}</td>
                      <td className="px-4 py-3 font-mono text-xs font-bold text-slate-800">{t.pumpName}</td>
                      <td className="px-4 py-3 font-semibold text-slate-800">
                        {FUEL_TRANSLATIONS[t.fuelType] || t.fuelType}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-medium text-slate-600">
                        {t.volume.toFixed(3)} {unitMeasure === 'Galones' ? 'G' : 'L'}
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-bold text-slate-900">
                        {currencySymbol}
                        {t.amount.toFixed(2)}
                      </td>
                      <td className="px-4 py-3 text-right text-xs">
                        <span
                          className={`rounded px-2 py-0.5 font-mono font-bold ${
                            t.paymentType === 'Cash'
                              ? 'bg-green-100 text-green-800'
                              : 'bg-blue-100 text-blue-800'
                          }`}
                        >
                          {normalizePaymentLabel(t.paymentType)}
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

      {/* ── TAB 3: Turnos Registrados (Comparativa) ───────────────────────── */}
      {activeTab === 'shifts' && (
        <div className="overflow-hidden rounded-xl border border-neutral-300 bg-white shadow-sm">
          <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-5 py-3">
            <h3 className="flex items-center gap-2 font-sans text-sm font-bold text-slate-900">
              <History className="h-4 w-4 text-[#355e9e]" />
              Comparativa de Turnos Registrados
            </h3>
            <span className="font-mono text-[11px] text-slate-500">
              {activeShiftRow ? '1 abierto' : '0 abiertos'} · {closedCount} cerrados
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-neutral-200 bg-slate-100 font-bold uppercase tracking-wider text-slate-600">
                  <th className="px-4 py-3">Turno</th>
                  <th className="px-4 py-3">Estado</th>
                  <th className="px-4 py-3">Operador</th>
                  <th className="px-4 py-3">Apertura</th>
                  <th className="px-4 py-3">Cierre</th>
                  <th className="px-4 py-3 text-right">Transacciones</th>
                  <th className="px-4 py-3 text-right">Volumen ({unitShort})</th>
                  <th className="px-4 py-3 text-right">Total Recaudado</th>
                  <th className="px-4 py-3 text-right">Acción</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200">
                {unifiedShifts.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-8 text-center text-slate-400">
                      No hay turnos registrados.
                    </td>
                  </tr>
                ) : (
                  unifiedShifts.map((s) => (
                    <tr key={s.shiftId} className={s.isActive ? 'bg-emerald-50/40 hover:bg-emerald-50/70' : 'hover:bg-slate-50'}>
                      <td className="px-4 py-3 font-mono font-bold text-slate-900">{s.shiftId}</td>
                      <td className="px-4 py-3">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${
                            s.isActive
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-slate-200 text-slate-700'
                          }`}
                        >
                          {s.isActive && <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />}
                          {s.isActive ? 'Abierto' : 'Cerrado'}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-semibold text-slate-700">{s.operatorName}</td>
                      <td className="whitespace-nowrap px-4 py-3 font-mono text-[11px] text-slate-500">{s.startTime}</td>
                      <td className="whitespace-nowrap px-4 py-3 font-mono text-[11px] text-slate-500">{s.endTime}</td>
                      <td className="px-4 py-3 text-right font-mono text-slate-700">
                        {s.transactionCount}
                        {s.isActive && s.pendingCount > 0 && (
                          <span className="ml-1 text-[10px] font-bold text-amber-700">+{s.pendingCount}p</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-mono text-slate-700">{s.totalVolume.toFixed(3)}</td>
                      <td className="px-4 py-3 text-right font-mono font-bold text-[#1b365d]">
                        {formatMoney(s.totalSales, currencySymbol)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => openShiftInTable(s.shiftId, s.isActive)}
                          className="rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-bold text-[#1b365d] transition-colors hover:bg-[#1b365d] hover:text-white cursor-pointer"
                        >
                          Ver ventas
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
