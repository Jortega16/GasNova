/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Calendar,
  Clock,
  CreditCard,
  Droplets,
  FileCheck2,
  Fuel,
  Gauge,
  Info,
  Lightbulb,
  Receipt,
  RefreshCw,
  TrendingDown,
  TrendingUp,
  Truck,
} from 'lucide-react';
import { api } from '../api';
import type { MonthlyAnalyticsData, MonthlyAnalyticsPoint } from '../api/types';
import type { TankState } from '../types';

type AnalyticsTabId = 'overview' | 'demand' | 'mix' | 'operations';
type TrendView = 'weekly' | 'daily' | 'monthly';
type ChartMetric = 'sales' | 'volume';

interface MonthlyAnalyticsViewProps {
  tanks?: TankState[];
  currencySymbol?: string;
  unitMeasure?: string;
}

const GAL_IN_LITERS = 3.785411784;

const FUEL_TRANSLATIONS: Record<string, string> = {
  'Regular Unleaded': 'Gasolina Regular',
  'Premium Unleaded': 'Gasolina Premium',
  Diesel: 'Diesel',
  Kerosene: 'Queroseno',
  LPG: 'LPG',
};

const FUEL_COLORS: Record<string, string> = {
  'Regular Unleaded': '#2563eb',
  'Premium Unleaded': '#f59e0b',
  Diesel: '#10b981',
  Kerosene: '#8b5cf6',
  LPG: '#e11d48',
};

const FALLBACK_COLORS = ['#2563eb', '#f59e0b', '#10b981', '#8b5cf6', '#ec4899', '#06b6d4', '#64748b'];

const DOC_TYPE_LABELS: Record<string, string> = {
  '01': 'Facturas Electrónicas (FE)',
  '03': 'Tiquetes / Boletas (TE/BV)',
  '07': 'Notas de Crédito (NC)',
  '08': 'Notas de Débito (ND)',
};

const DOC_STATUS_LABELS: Record<string, { label: string; cls: string }> = {
  accepted: { label: 'Aceptados', cls: 'bg-emerald-100 text-emerald-800' },
  accepted_with_observations: { label: 'Acept. c/obs.', cls: 'bg-emerald-50 text-emerald-700' },
  sent: { label: 'Enviados', cls: 'bg-blue-100 text-blue-800' },
  pending_emit: { label: 'Pendientes', cls: 'bg-amber-100 text-amber-800' },
  contingency_retry: { label: 'Contingencia', cls: 'bg-amber-100 text-amber-800' },
  rejected: { label: 'Rechazados', cls: 'bg-rose-100 text-rose-800' },
  voided: { label: 'Anulados', cls: 'bg-slate-200 text-slate-700' },
};

function formatMoney(amount: number, symbol: string): string {
  return `${symbol}${amount.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatCompact(val: number): string {
  if (Math.abs(val) >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M`;
  if (Math.abs(val) >= 1_000) return `${(val / 1_000).toFixed(1)}k`;
  return val.toFixed(0);
}

function DeltaBadge({ pct, label }: { pct: number | null; label?: string }) {
  if (pct === null) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-500">
        {label || 'Sin base mes previo'}
      </span>
    );
  }
  const positive = pct >= 0;
  return (
    <span
      className={`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[10px] font-bold ${
        positive ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-700'
      }`}
    >
      {positive ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />}
      {positive ? '+' : ''}
      {pct.toFixed(1)}% {label || 'vs mes ant.'}
    </span>
  );
}

export default function MonthlyAnalyticsView({
  tanks = [],
  currencySymbol = '$',
  unitMeasure = 'Litros',
}: MonthlyAnalyticsViewProps) {
  const isGal = unitMeasure === 'Galones';
  const unitShort = isGal ? 'Gal' : 'L';
  const convVol = useCallback((liters: number) => (isGal ? liters / GAL_IN_LITERS : liters), [isGal]);

  const [selectedMonth, setSelectedMonth] = useState<string>('');
  const [data, setData] = useState<MonthlyAnalyticsData | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<AnalyticsTabId>('overview');
  const [trendView, setTrendView] = useState<TrendView>('weekly');
  const [chartMetric, setChartMetric] = useState<ChartMetric>('sales');
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const loadAnalytics = useCallback(async (monthArg?: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getMonthlyAnalytics(monthArg || undefined);
      if (res.ok && res.data) {
        setData(res.data);
        if (!monthArg) {
          setSelectedMonth(res.data.selected_month);
        }
      } else {
        setError(res.error || 'No se pudieron cargar las métricas mensuales.');
      }
    } catch {
      setError('Error de conexión al consultar la analítica mensual.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAnalytics(selectedMonth || undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleMonthChange = (nextMonth: string) => {
    setSelectedMonth(nextMonth);
    setHoveredIdx(null);
    if (nextMonth === 'all' && trendView === 'daily') {
      setTrendView('monthly');
    }
    void loadAnalytics(nextMonth);
  };

  // Active series for main SVG chart
  const activeSeries = useMemo<MonthlyAnalyticsPoint[]>(() => {
    if (!data) return [];
    if (trendView === 'monthly') return data.monthly_trend;
    if (trendView === 'daily') return data.daily_series;
    return data.weekly_breakdown;
  }, [data, trendView]);

  const seriesMax = useMemo(() => {
    if (activeSeries.length === 0) return 1;
    return Math.max(
      1,
      ...activeSeries.map((pt) => (chartMetric === 'sales' ? pt.sales : convVol(pt.volume))),
    );
  }, [activeSeries, chartMetric, convVol]);

  // Fuel donut SVG
  const fuelDonut = useMemo(() => {
    if (!data || data.fuel_breakdown.length === 0) return [];
    const total = data.fuel_breakdown.reduce((s, r) => s + r.amount, 0);
    if (total <= 0) return [];
    const radius = 42;
    const circumference = 2 * Math.PI * radius;
    let offset = 0;
    return data.fuel_breakdown.map((row, i) => {
      const dash = (row.amount / total) * circumference;
      const item = {
        ...row,
        label: FUEL_TRANSLATIONS[row.fuel_type] || row.fuel_type,
        color: FUEL_COLORS[row.fuel_type] || FALLBACK_COLORS[i % FALLBACK_COLORS.length],
        radius,
        circumference,
        dash,
        offset,
      };
      offset += dash;
      return item;
    });
  }, [data]);

  // Estimated tank autonomy using daily average consumption from selected period
  const tankAutonomyRows = useMemo(() => {
    if (!data) return [];
    return tanks.map((tank) => {
      const fuelRow = data.fuel_breakdown.find((f) => f.fuel_type === tank.fuelType);
      const dailyVolDisplay = fuelRow ? convVol(fuelRow.daily_avg_volume) : 0;
      const tanksOfSameFuel = Math.max(1, tanks.filter((t) => t.fuelType === tank.fuelType).length);
      const estDailyTankUse = dailyVolDisplay / tanksOfSameFuel;
      const estDays = estDailyTankUse > 0 ? tank.currentLevel / estDailyTankUse : null;
      const pct = tank.maxCapacity > 0 ? (tank.currentLevel / tank.maxCapacity) * 100 : 0;
      return {
        id: tank.id,
        name: tank.name,
        fuelLabel: FUEL_TRANSLATIONS[tank.fuelType] || tank.fuelType,
        currentLevel: tank.currentLevel,
        maxCapacity: tank.maxCapacity,
        pct,
        dailyUse: estDailyTankUse,
        estDays,
      };
    });
  }, [data, tanks, convVol]);

  // SVG dimensions
  const svgW = 700;
  const svgH = 240;
  const padL = 56;
  const padR = 20;
  const padT = 20;
  const padB = 42;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;
  const slotW = activeSeries.length > 0 ? plotW / activeSeries.length : plotW;
  const barW = Math.min(44, Math.max(6, slotW * 0.62));
  const trendLinePath = activeSeries
    .map((pt, i) => {
      const val = chartMetric === 'sales' ? pt.sales : convVol(pt.volume);
      const x = padL + i * slotW + slotW / 2;
      const y = padT + plotH - (val / seriesMax) * plotH;
      return `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(' ');

  const hoveredPoint = hoveredIdx !== null ? activeSeries[hoveredIdx] ?? null : null;

  const tabs: Array<{
    id: AnalyticsTabId;
    label: string;
    hint: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: string;
  }> = [
    {
      id: 'overview',
      label: 'Resumen Ejecutivo',
      hint: 'KPIs, proyección y tendencia',
      icon: BarChart3,
      badge: data ? `${data.summary.transaction_count}` : undefined,
    },
    {
      id: 'demand',
      label: 'Demanda y Horarios',
      hint: 'Horas y días pico',
      icon: Clock,
      badge: data?.summary.peak_hour?.label,
    },
    {
      id: 'mix',
      label: 'Combustibles y Caras',
      hint: 'Productos, surtidores y pagos',
      icon: Fuel,
      badge: data ? `${data.fuel_breakdown.length}` : undefined,
    },
    {
      id: 'operations',
      label: 'Fiscal y Operación',
      hint: 'Facturación, cierres y tanques',
      icon: FileCheck2,
      badge: data ? `${data.fiscal_summary.total_docs}` : undefined,
    },
  ];

  return (
    <div className="space-y-5 animate-fadeIn" id="monthly-summary-performance-view">
      {/* Cabecera ejecutiva + Selector de período + Tabs */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="bg-gradient-to-r from-slate-950 via-[#102d55] to-[#173e70] px-5 py-4 text-white">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="space-y-1">
              <div className="flex items-center gap-2.5">
                <span className="rounded-lg border border-white/15 bg-white/10 p-2">
                  <BarChart3 className="h-5 w-5 text-blue-200" />
                </span>
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-blue-200">
                    Inteligencia de negocio · Datos reales
                  </p>
                  <h2 className="font-sans text-lg font-extrabold tracking-tight">
                    Resumen de Desempeño Mensual
                  </h2>
                </div>
              </div>
              <p className="text-xs text-slate-300">
                Analítica agregada de ventas, horarios pico, rendimiento por cara, facturación electrónica y operación ({unitShort}).
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-2 rounded-lg border border-white/20 bg-white/10 px-2.5 py-1.5">
                <Calendar className="h-3.5 w-3.5 text-blue-200" />
                <select
                  value={selectedMonth}
                  onChange={(e) => handleMonthChange(e.target.value)}
                  className="bg-transparent text-xs font-bold text-white focus:outline-none cursor-pointer"
                >
                  {(data?.available_months || []).map((m) => (
                    <option key={m.month} value={m.month} className="bg-slate-900 text-white">
                      {m.label} ({m.transactions} trx)
                    </option>
                  ))}
                  <option value="all" className="bg-slate-900 text-white">
                    Histórico completo (Todos)
                  </option>
                </select>
              </div>
              <button
                type="button"
                disabled={loading}
                onClick={() => void loadAnalytics(selectedMonth || undefined)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/20 bg-white/10 px-3 py-1.5 text-xs font-bold text-white transition-colors hover:bg-white/20 disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                Actualizar
              </button>
            </div>
          </div>
        </div>

        <div className="border-b border-slate-200 bg-slate-50/80 px-3 pt-3 sm:px-4">
          <div className="flex gap-2 overflow-x-auto pb-3" role="tablist" aria-label="Secciones de analítica mensual">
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
                    {tab.badge && (
                      <span
                        className={`ml-auto rounded-full px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                          active ? 'bg-white/15 text-blue-100' : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {tab.badge}
                      </span>
                    )}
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

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-800">
          {error}
        </div>
      )}

      {loading && !data ? (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white py-16 text-xs font-semibold text-slate-500">
          <RefreshCw className="h-4 w-4 animate-spin text-[#355e9e]" />
          Calculando analítica mensual desde la base de datos...
        </div>
      ) : data ? (
        <>
          {/* ── TAB 1: Resumen Ejecutivo ─────────────────────────────────── */}
          {activeTab === 'overview' && (
            <div className="space-y-6">
              {/* 6 KPIs */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <div className="rounded-xl border border-blue-200 bg-blue-50/50 p-4 shadow-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-blue-800">Facturación del Período</span>
                    <TrendingUp className="h-4 w-4 text-blue-600" />
                  </div>
                  <p className="mt-1 font-mono text-2xl font-extrabold text-blue-950">
                    {formatMoney(data.summary.total_sales, currencySymbol)}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-[11px] text-blue-700">
                    <DeltaBadge pct={data.summary.sales_delta_pct} />
                    <span>{data.summary.active_days} días con venta</span>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Volumen Despachado</span>
                    <Droplets className="h-4 w-4 text-cyan-600" />
                  </div>
                  <p className="mt-1 font-mono text-2xl font-extrabold text-slate-900">
                    {convVol(data.summary.total_volume).toLocaleString('en-US', {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}{' '}
                    {unitShort}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-500">
                    <DeltaBadge pct={data.summary.volume_delta_pct} />
                    <span>Prom.: {convVol(data.summary.avg_volume_per_tx).toFixed(2)} {unitShort}/trx</span>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Proyección de Cierre</span>
                    <Activity className="h-4 w-4 text-indigo-600" />
                  </div>
                  <p className="mt-1 font-mono text-2xl font-extrabold text-[#1b365d]">
                    {formatMoney(data.summary.projected_month_sales, currencySymbol)}
                  </p>
                  <p className="mt-2 text-[11px] text-slate-500">
                    Ritmo diario: <strong>{formatMoney(data.summary.daily_avg_sales, currencySymbol)}</strong>/día ·{' '}
                    {convVol(data.summary.daily_avg_volume).toFixed(1)} {unitShort}/día
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Ticket Promedio</span>
                    <Receipt className="h-4 w-4 text-emerald-600" />
                  </div>
                  <p className="mt-1 font-mono text-2xl font-extrabold text-slate-900">
                    {formatMoney(data.summary.avg_ticket, currencySymbol)}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-500">
                    <DeltaBadge pct={data.summary.transactions_delta_pct} label="en trx" />
                    <span>{data.summary.transaction_count} despachos</span>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Hora y Día Pico</span>
                    <Clock className="h-4 w-4 text-amber-600" />
                  </div>
                  <p className="mt-1 font-mono text-2xl font-extrabold text-slate-900">
                    {data.summary.peak_hour ? data.summary.peak_hour.label : '—'}
                    {data.summary.peak_weekday ? ` · ${data.summary.peak_weekday.label}` : ''}
                  </p>
                  <p className="mt-2 text-[11px] text-slate-500">
                    {data.summary.best_day
                      ? `Mejor fecha: ${data.summary.best_day.date} (${formatMoney(data.summary.best_day.sales, currencySymbol)})`
                      : 'Sin despachos en este período'}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Facturación Electrónica</span>
                    <FileCheck2 className="h-4 w-4 text-emerald-600" />
                  </div>
                  <p className="mt-1 font-mono text-2xl font-extrabold text-slate-900">
                    {data.fiscal_summary.billed_tx_pct.toFixed(1)}%
                  </p>
                  <p className="mt-2 text-[11px] text-slate-500">
                    {data.fiscal_summary.total_docs} comprobantes · {data.summary.shifts_count} turno(s) con venta
                  </p>
                </div>
              </div>

              {/* Insights automáticos */}
              {data.operational_health.insights.length > 0 && (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                  <h3 className="mb-3 flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-slate-700">
                    <Lightbulb className="h-4 w-4 text-amber-500" />
                    Hallazgos Clave del Período ({data.selected_label})
                  </h3>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                    {data.operational_health.insights.map((ins, i) => (
                      <div
                        key={i}
                        className={`rounded-lg border p-3 text-xs ${
                          ins.tone === 'warning'
                            ? 'border-amber-200 bg-amber-50 text-amber-900'
                            : ins.tone === 'positive'
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                              : 'border-blue-200 bg-blue-50 text-blue-900'
                        }`}
                      >
                        <p className="flex items-center gap-1.5 font-bold">
                          {ins.tone === 'warning' ? (
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                          ) : (
                            <Info className="h-3.5 w-3.5 shrink-0" />
                          )}
                          {ins.title}
                        </p>
                        <p className="mt-1 text-[11px] opacity-90">{ins.detail}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Gráfico principal interactivo */}
              <div className="overflow-hidden rounded-xl border border-neutral-300 bg-white shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-5 py-3">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      {trendView === 'weekly'
                        ? `Comportamiento Semanal · ${data.selected_label}`
                        : trendView === 'daily'
                          ? `Comportamiento Diario · ${data.selected_label}`
                          : 'Tendencia Histórica Mensual'}
                    </h3>
                    <p className="text-[11px] text-slate-500">
                      Pase el cursor sobre cualquier barra para consultar ventas, volumen y transacciones.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex rounded-lg border border-slate-200 bg-white p-0.5 text-[11px] font-bold">
                      {(['weekly', 'daily', 'monthly'] as TrendView[]).map((v) => (
                        <button
                          key={v}
                          type="button"
                          onClick={() => {
                            setTrendView(v);
                            setHoveredIdx(null);
                          }}
                          className={`rounded-md px-2.5 py-1 transition-colors cursor-pointer ${
                            trendView === v ? 'bg-[#1b365d] text-white' : 'text-slate-600 hover:bg-slate-100'
                          }`}
                        >
                          {v === 'weekly' ? 'Semanal' : v === 'daily' ? 'Diario' : 'Mensual'}
                        </button>
                      ))}
                    </div>
                    <div className="flex rounded-lg border border-slate-200 bg-white p-0.5 text-[11px] font-bold">
                      <button
                        type="button"
                        onClick={() => setChartMetric('sales')}
                        className={`rounded-md px-2.5 py-1 transition-colors cursor-pointer ${
                          chartMetric === 'sales' ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        {currencySymbol}
                      </button>
                      <button
                        type="button"
                        onClick={() => setChartMetric('volume')}
                        className={`rounded-md px-2.5 py-1 transition-colors cursor-pointer ${
                          chartMetric === 'volume' ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        {unitShort}
                      </button>
                    </div>
                  </div>
                </div>

                <div className="p-4">
                  {activeSeries.length === 0 ? (
                    <p className="py-12 text-center text-xs text-slate-400">
                      Sin transacciones registradas para el período seleccionado.
                    </p>
                  ) : (
                    <>
                      <svg viewBox={`0 0 ${svgW} ${svgH}`} className="h-auto w-full select-none" role="img" aria-label="Gráfico de tendencia mensual">
                        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
                          const y = padT + plotH - t * plotH;
                          return (
                            <g key={t}>
                              <line
                                x1={padL}
                                y1={y}
                                x2={svgW - padR}
                                y2={y}
                                stroke="#e2e8f0"
                                strokeDasharray={t === 0 ? undefined : '4 4'}
                              />
                              <text x={padL - 8} y={y + 4} textAnchor="end" fontSize="10" fill="#64748b" fontFamily="monospace">
                                {formatCompact(seriesMax * t)}
                              </text>
                            </g>
                          );
                        })}

                        {activeSeries.length > 1 && (
                          <path d={trendLinePath} fill="none" stroke="#f59e0b" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                        )}

                        {activeSeries.map((pt, idx) => {
                          const val = chartMetric === 'sales' ? pt.sales : convVol(pt.volume);
                          const h = val > 0 ? Math.max(4, (val / seriesMax) * plotH) : 1;
                          const cx = padL + idx * slotW + slotW / 2;
                          const x = cx - barW / 2;
                          const y = padT + plotH - h;
                          const hovered = hoveredIdx === idx;
                          const showLabel =
                            activeSeries.length <= 12 || idx % Math.ceil(activeSeries.length / 10) === 0;
                          return (
                            <g
                              key={`${pt.label}-${idx}`}
                              className="cursor-pointer"
                              onMouseEnter={() => setHoveredIdx(idx)}
                              onMouseLeave={() => setHoveredIdx(null)}
                            >
                              <rect
                                x={x}
                                y={y}
                                width={barW}
                                height={h}
                                rx={activeSeries.length > 20 ? 2 : 5}
                                fill={hovered ? '#1d4ed8' : val > 0 ? '#355e9e' : '#e2e8f0'}
                              />
                              {showLabel && (
                                <text
                                  x={cx}
                                  y={svgH - 18}
                                  textAnchor="middle"
                                  fontSize="9"
                                  fill="#475569"
                                  fontFamily="monospace"
                                >
                                  {pt.short_label || pt.label}
                                </text>
                              )}
                            </g>
                          );
                        })}
                      </svg>

                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px]">
                        {hoveredPoint ? (
                          <>
                            <span className="font-mono font-bold text-slate-900">
                              {hoveredPoint.date || hoveredPoint.label}
                            </span>
                            <span className="font-mono font-bold text-[#1b365d]">
                              {formatMoney(hoveredPoint.sales, currencySymbol)} ·{' '}
                              {convVol(hoveredPoint.volume).toFixed(2)} {unitShort} · {hoveredPoint.transactions} trx
                            </span>
                          </>
                        ) : (
                          <span className="text-slate-500">
                            Total del gráfico: <strong>{formatMoney(data.summary.total_sales, currencySymbol)}</strong> ·{' '}
                            {convVol(data.summary.total_volume).toFixed(2)} {unitShort} ({data.summary.transaction_count} despachos)
                          </span>
                        )}
                      </div>
                    </>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ── TAB 2: Demanda y Horarios ────────────────────────────────── */}
          {activeTab === 'demand' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-4">
                  <p className="text-[11px] font-bold uppercase text-amber-800">Hora Pico</p>
                  <p className="mt-1 font-mono text-2xl font-extrabold text-amber-950">
                    {data.summary.peak_hour?.label || '—'}
                  </p>
                  <p className="mt-1 text-[11px] text-amber-700">
                    {data.summary.peak_hour
                      ? `${data.summary.peak_hour.transactions} trx · ${formatMoney(data.summary.peak_hour.sales, currencySymbol)}`
                      : 'Sin datos'}
                  </p>
                </div>
                <div className="rounded-xl border border-blue-200 bg-blue-50/60 p-4">
                  <p className="text-[11px] font-bold uppercase text-blue-800">Día de Mayor Demanda</p>
                  <p className="mt-1 font-mono text-2xl font-extrabold text-blue-950">
                    {data.summary.peak_weekday?.label || '—'}
                  </p>
                  <p className="mt-1 text-[11px] text-blue-700">
                    {data.summary.peak_weekday
                      ? `${data.summary.peak_weekday.transactions} trx · ${formatMoney(data.summary.peak_weekday.sales, currencySymbol)}`
                      : 'Sin datos'}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <p className="text-[11px] font-bold uppercase text-slate-500">Mejor Fecha</p>
                  <p className="mt-1 font-mono text-xl font-extrabold text-slate-900">
                    {data.summary.best_day?.date || '—'}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500">
                    {data.summary.best_day ? formatMoney(data.summary.best_day.sales, currencySymbol) : 'Sin datos'}
                  </p>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <p className="text-[11px] font-bold uppercase text-slate-500">Ritmo Promedio Diario</p>
                  <p className="mt-1 font-mono text-xl font-extrabold text-slate-900">
                    {formatMoney(data.summary.daily_avg_sales, currencySymbol)}
                  </p>
                  <p className="mt-1 text-[11px] text-slate-500">
                    {convVol(data.summary.daily_avg_volume).toFixed(2)} {unitShort}/día ({data.summary.active_days} días activos)
                  </p>
                </div>
              </div>

              {/* Perfil horario 00-23h */}
              <div className="overflow-hidden rounded-xl border border-neutral-300 bg-white shadow-sm">
                <div className="bg-[#1b365d] px-5 py-3 text-white">
                  <h3 className="flex items-center gap-2 text-sm font-bold">
                    <Clock className="h-4 w-4 text-blue-200" />
                    Demanda por Hora del Día (00h – 23h)
                  </h3>
                </div>
                <div className="p-5">
                  {(() => {
                    const maxH = Math.max(1, ...data.hourly_profile.map((h) => h.sales));
                    const peakH = data.summary.peak_hour?.hour;
                    return (
                      <div className="flex h-44 items-end gap-1.5 border-b border-slate-200 pb-1">
                        {data.hourly_profile.map((h) => {
                          const pct = h.sales > 0 ? Math.max(4, (h.sales / maxH) * 100) : 2;
                          const isPeak = peakH !== undefined && h.hour === peakH && h.sales > 0;
                          return (
                            <div
                              key={h.label}
                              className="group relative flex flex-1 flex-col items-center justify-end h-full"
                              title={`${h.label}: ${formatMoney(h.sales, currencySymbol)} · ${h.transactions} trx`}
                            >
                              <div
                                className={`w-full rounded-t transition-all ${
                                  isPeak ? 'bg-amber-500' : h.sales > 0 ? 'bg-[#355e9e] group-hover:bg-blue-500' : 'bg-slate-200'
                                }`}
                                style={{ height: `${pct}%` }}
                              />
                              <span className="mt-1 font-mono text-[8.5px] text-slate-500">{String(h.hour).padStart(2, '0')}</span>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}
                </div>
              </div>

              {/* Perfil por día de la semana */}
              <div className="overflow-hidden rounded-xl border border-neutral-300 bg-white shadow-sm">
                <div className="bg-[#1b365d] px-5 py-3 text-white">
                  <h3 className="text-sm font-bold">Ventas por Día de la Semana (Lun – Dom)</h3>
                </div>
                <div className="space-y-3 p-5">
                  {(() => {
                    const maxW = Math.max(1, ...data.weekday_profile.map((w) => w.sales));
                    const peakW = data.summary.peak_weekday?.weekday;
                    return data.weekday_profile.map((w) => {
                      const pct = w.sales > 0 ? (w.sales / maxW) * 100 : 0;
                      const isPeak = peakW !== undefined && w.weekday === peakW && w.sales > 0;
                      return (
                        <div key={w.label} className="grid grid-cols-[44px_1fr_140px] items-center gap-3 text-xs">
                          <span className={`font-bold ${isPeak ? 'text-amber-700' : 'text-slate-700'}`}>{w.label}</span>
                          <div className="h-5 overflow-hidden rounded-full bg-slate-100">
                            <div
                              className={`h-full rounded-full ${isPeak ? 'bg-amber-500' : 'bg-[#355e9e]'}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <span className="text-right font-mono text-[11px] font-bold text-slate-800">
                            {formatMoney(w.sales, currencySymbol)} ({w.transactions})
                          </span>
                        </div>
                      );
                    });
                  })()}
                </div>
              </div>
            </div>
          )}

          {/* ── TAB 3: Combustibles, Caras y Pagos ───────────────────────── */}
          {activeTab === 'mix' && (
            <div className="space-y-6">
              {/* Combustibles */}
              <div className="overflow-hidden rounded-xl border border-neutral-300 bg-white shadow-sm">
                <div className="bg-[#1b365d] px-5 py-3 text-white">
                  <h3 className="flex items-center gap-2 text-sm font-bold">
                    <Fuel className="h-4 w-4 text-blue-200" />
                    Mix de Combustibles ({data.selected_label})
                  </h3>
                </div>
                <div className="grid grid-cols-1 gap-6 p-5 lg:grid-cols-12">
                  <div className="flex items-center justify-center lg:col-span-4">
                    {fuelDonut.length === 0 ? (
                      <p className="text-xs text-slate-400">Sin datos</p>
                    ) : (
                      <svg viewBox="0 0 110 110" className="h-44 w-44">
                        <circle cx="55" cy="55" r="42" fill="none" stroke="#f1f5f9" strokeWidth="16" />
                        <g transform="rotate(-90 55 55)">
                          {fuelDonut.map((seg) => (
                            <circle
                              key={seg.fuel_type}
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
                        <text x="55" y="52" textAnchor="middle" fontSize="9" fill="#64748b" fontWeight="bold">TOTAL</text>
                        <text x="55" y="65" textAnchor="middle" fontSize="11" fill="#0f172a" fontWeight="bold" fontFamily="monospace">
                          {formatCompact(data.summary.total_sales)}
                        </text>
                      </svg>
                    )}
                  </div>
                  <div className="overflow-x-auto lg:col-span-8">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50 font-bold uppercase text-slate-600">
                          <th className="px-3 py-2">Combustible</th>
                          <th className="px-3 py-2 text-right">Volumen ({unitShort})</th>
                          <th className="px-3 py-2 text-right">Precio Prom.</th>
                          <th className="px-3 py-2 text-right">Monto</th>
                          <th className="px-3 py-2 text-right">Part.</th>
                          <th className="px-3 py-2 text-right">vs Mes Ant.</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {fuelDonut.map((f) => (
                          <tr key={f.fuel_type} className="hover:bg-slate-50">
                            <td className="px-3 py-2.5 font-bold text-slate-800">
                              <span className="mr-2 inline-block h-2.5 w-2.5 rounded-full" style={{ backgroundColor: f.color }} />
                              {f.label}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono">{convVol(f.volume).toFixed(2)}</td>
                            <td className="px-3 py-2.5 text-right font-mono">
                              {formatMoney(isGal ? f.avg_price * GAL_IN_LITERS : f.avg_price, currencySymbol)}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono font-bold text-slate-900">
                              {formatMoney(f.amount, currencySymbol)}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono">{f.share_pct.toFixed(1)}%</td>
                            <td className="px-3 py-2.5 text-right">
                              <DeltaBadge pct={f.volume_delta_pct} label="vol." />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                {/* Rendimiento por Cara */}
                <div className="overflow-hidden rounded-xl border border-neutral-300 bg-white shadow-sm">
                  <div className="bg-[#1b365d] px-5 py-3 text-white">
                    <h3 className="flex items-center gap-2 text-sm font-bold">
                      <Gauge className="h-4 w-4 text-blue-200" />
                      Rendimiento por Cara / Surtidor
                    </h3>
                  </div>
                  <div className="space-y-3 p-5">
                    {data.pump_performance.length === 0 ? (
                      <p className="py-6 text-center text-xs text-slate-400">Sin ventas por cara.</p>
                    ) : (
                      data.pump_performance.map((p) => (
                        <div key={p.pump_id} className="space-y-1 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-slate-800">
                              {p.pump_name} <span className="font-mono text-[10px] text-slate-500">({p.transactions} trx · prom. {formatMoney(p.avg_ticket, currencySymbol)})</span>
                            </span>
                            <span className="font-mono font-bold text-slate-900">
                              {formatMoney(p.amount, currencySymbol)} ({p.share_pct.toFixed(1)}%)
                            </span>
                          </div>
                          <div className="h-3.5 overflow-hidden rounded-full bg-slate-100">
                            <div className="h-full rounded-full bg-[#355e9e]" style={{ width: `${Math.min(100, p.share_pct)}%` }} />
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {/* Mix de Pagos */}
                <div className="overflow-hidden rounded-xl border border-neutral-300 bg-white shadow-sm">
                  <div className="bg-[#1b365d] px-5 py-3 text-white">
                    <h3 className="flex items-center gap-2 text-sm font-bold">
                      <CreditCard className="h-4 w-4 text-blue-200" />
                      Mix de Métodos de Pago
                    </h3>
                  </div>
                  <div className="space-y-3 p-5">
                    {data.payment_breakdown.length === 0 ? (
                      <p className="py-6 text-center text-xs text-slate-400">Sin pagos registrados.</p>
                    ) : (
                      data.payment_breakdown.map((p, idx) => (
                        <div key={p.method} className="space-y-1 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-slate-800">
                              {p.method} <span className="font-mono text-[10px] text-slate-500">({p.transactions} trx)</span>
                            </span>
                            <span className="font-mono font-bold text-slate-900">
                              {formatMoney(p.amount, currencySymbol)} ({p.share_pct.toFixed(1)}%)
                            </span>
                          </div>
                          <div className="h-3.5 overflow-hidden rounded-full bg-slate-100">
                            <div
                              className="h-full rounded-full"
                              style={{
                                width: `${Math.min(100, p.share_pct)}%`,
                                backgroundColor: FALLBACK_COLORS[idx % FALLBACK_COLORS.length],
                              }}
                            />
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ── TAB 4: Fiscal y Operación ────────────────────────────────── */}
          {activeTab === 'operations' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
                {/* Facturación Electrónica */}
                <div className="overflow-hidden rounded-xl border border-neutral-300 bg-white shadow-sm">
                  <div className="bg-[#1b365d] px-5 py-3 text-white">
                    <h3 className="flex items-center gap-2 text-sm font-bold">
                      <FileCheck2 className="h-4 w-4 text-blue-200" />
                      Salud de Facturación Electrónica
                    </h3>
                  </div>
                  <div className="space-y-4 p-5 text-xs">
                    <div className="grid grid-cols-2 gap-3">
                      <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                        <p className="text-[10px] font-bold uppercase text-slate-500">Comprobantes Emitidos</p>
                        <p className="mt-1 font-mono text-2xl font-extrabold text-slate-900">
                          {data.fiscal_summary.total_docs}
                        </p>
                      </div>
                      <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3">
                        <p className="text-[10px] font-bold uppercase text-emerald-700">Monto Facturado</p>
                        <p className="mt-1 font-mono text-xl font-extrabold text-emerald-900">
                          {formatMoney(data.fiscal_summary.fiscal_total_amount, currencySymbol)}
                        </p>
                      </div>
                    </div>

                    <div>
                      <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">Por Tipo</p>
                      <div className="space-y-1.5">
                        {Object.entries(data.fiscal_summary.by_type).length === 0 ? (
                          <p className="text-slate-400">Sin comprobantes en este período.</p>
                        ) : (
                          Object.entries(data.fiscal_summary.by_type).map(([code, cnt]) => (
                            <div key={code} className="flex items-center justify-between rounded bg-slate-50 px-3 py-1.5">
                              <span className="font-semibold text-slate-700">{DOC_TYPE_LABELS[code] || code}</span>
                              <span className="font-mono font-bold text-slate-900">{cnt}</span>
                            </div>
                          ))
                        )}
                      </div>
                    </div>

                    <div>
                      <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">Por Estado</p>
                      <div className="flex flex-wrap gap-2">
                        {Object.entries(data.fiscal_summary.by_status).map(([st, cnt]) => {
                          const meta = DOC_STATUS_LABELS[st] || { label: st, cls: 'bg-slate-100 text-slate-700' };
                          return (
                            <span key={st} className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${meta.cls}`}>
                              {meta.label}: {cnt}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Cierres y Entregas */}
                <div className="overflow-hidden rounded-xl border border-neutral-300 bg-white shadow-sm">
                  <div className="bg-[#1b365d] px-5 py-3 text-white">
                    <h3 className="flex items-center gap-2 text-sm font-bold">
                      <Truck className="h-4 w-4 text-blue-200" />
                      Auditoría de Cierres y Entregas
                    </h3>
                  </div>
                  <div className="grid grid-cols-1 gap-3 p-5 sm:grid-cols-2 text-xs">
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                      <p className="text-[10px] font-bold uppercase text-slate-500">Cierres Registrados</p>
                      <p className="mt-1 font-mono text-2xl font-extrabold text-slate-900">
                        {data.operational_health.closures_count}
                      </p>
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                      <p className="text-[10px] font-bold uppercase text-slate-500">Dif. Contadores PTS</p>
                      <p
                        className={`mt-1 font-mono text-xl font-extrabold ${
                          Math.abs(data.operational_health.total_counter_diff_vol) > 1
                            ? 'text-amber-700'
                            : 'text-emerald-700'
                        }`}
                      >
                        {convVol(data.operational_health.total_counter_diff_vol).toFixed(3)} {unitShort}
                      </p>
                    </div>
                    <div className="rounded-lg border border-blue-200 bg-blue-50 p-3">
                      <p className="text-[10px] font-bold uppercase text-blue-700">Entregas en Tanque</p>
                      <p className="mt-1 font-mono text-2xl font-extrabold text-blue-950">
                        {data.operational_health.deliveries_count}
                      </p>
                    </div>
                    <div className="rounded-lg border border-blue-200 bg-blue-50 p-3">
                      <p className="text-[10px] font-bold uppercase text-blue-700">Volumen Recibido</p>
                      <p className="mt-1 font-mono text-xl font-extrabold text-blue-950">
                        {convVol(data.operational_health.deliveries_volume).toFixed(2)} {unitShort}
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              {/* Autonomía estimada de tanques */}
              <div className="overflow-hidden rounded-xl border border-neutral-300 bg-white shadow-sm">
                <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-5 py-3">
                  <h3 className="text-sm font-bold text-slate-900">
                    Autonomía Estimada de Tanques (Basada en Consumo Diario Promedio)
                  </h3>
                  <span className="font-mono text-[11px] text-slate-500">{tankAutonomyRows.length} tanque(s)</span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-100 font-bold uppercase text-slate-600">
                        <th className="px-5 py-2.5">Tanque</th>
                        <th className="px-5 py-2.5">Combustible</th>
                        <th className="px-5 py-2.5 text-right">Nivel Actual ({unitShort})</th>
                        <th className="px-5 py-2.5 text-right">% Capacidad</th>
                        <th className="px-5 py-2.5 text-right">Consumo Prom./Día</th>
                        <th className="px-5 py-2.5 text-right">Autonomía Est.</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {tankAutonomyRows.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-5 py-6 text-center text-slate-400">
                            No hay tanques configurados.
                          </td>
                        </tr>
                      ) : (
                        tankAutonomyRows.map((t) => (
                          <tr key={t.id} className="hover:bg-slate-50">
                            <td className="px-5 py-2.5 font-bold text-slate-800">{t.name}</td>
                            <td className="px-5 py-2.5 text-slate-700">{t.fuelLabel}</td>
                            <td className="px-5 py-2.5 text-right font-mono">{t.currentLevel.toFixed(1)}</td>
                            <td className="px-5 py-2.5 text-right">
                              <span
                                className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-bold ${
                                  t.pct < 15
                                    ? 'bg-rose-100 text-rose-800'
                                    : t.pct < 35
                                      ? 'bg-amber-100 text-amber-800'
                                      : 'bg-emerald-100 text-emerald-800'
                                }`}
                              >
                                {t.pct.toFixed(1)}%
                              </span>
                            </td>
                            <td className="px-5 py-2.5 text-right font-mono text-slate-600">
                              {t.dailyUse > 0 ? `${t.dailyUse.toFixed(1)} ${unitShort}` : '—'}
                            </td>
                            <td className="px-5 py-2.5 text-right font-mono font-bold text-slate-900">
                              {t.estDays !== null ? `${t.estDays.toFixed(1)} días` : '—'}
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
        </>
      ) : null}
    </div>
  );
}
