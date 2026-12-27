/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import type { PriceConfig, ScheduledPrice, FuelType } from '../types';
import {
  Sparkles,
  Edit2,
  Calendar,
  Clock,
  Plus,
  HelpCircle,
  Check,
  Download,
  Upload,
  Cpu,
  X,
  DollarSign,
  RefreshCw,
} from 'lucide-react';
import { api } from '../api';

type PriceTabId = 'current' | 'scheduled' | 'native';
type ScheduledFilter = 'all' | 'Pending' | 'Applied' | 'Cancelled';

interface PriceConfigTabProps {
  currencySymbol?: string;
  unitMeasure?: 'Litros' | 'Galones';
  prices: PriceConfig[];
  scheduledPrices: ScheduledPrice[];
  onUpdatePrice: (fuelType: FuelType, newPrice: number) => void | Promise<void>;
  onAddScheduledPrice: (dateTime: string, fuelType: FuelType, newPrice: number) => void | Promise<void>;
  onCancelScheduledPrice: (id: string) => void;
  onFetchPricesFromPts2?: () => Promise<void>;
  onSyncPricesToPts2?: () => Promise<void>;
}

interface NativeSchedule {
  id: number;
  enabled: boolean;
  fuelGradeId: number;
  price: number;
  dateTime: string; // YYYY-MM-DDThh:mm:ss
  everyMonday: boolean;
  everyTuesday: boolean;
  everyWednesday: boolean;
  everyThursday: boolean;
  everyFriday: boolean;
  everySaturday: boolean;
  everySunday: boolean;
}

const fuelTypeTranslations: { [key: string]: string } = {
  'Regular Unleaded': 'Gasolina Regular',
  'Premium Unleaded': 'Gasolina Premium',
  Diesel: 'Diesel',
  Kerosene: 'Queroseno',
  LPG: 'LPG',
};

const displayFuelName = (p: PriceConfig): string =>
  (p.name && p.name.trim()) || fuelTypeTranslations[p.fuelType] || p.fuelType;

const emptyNativeSchedule = (id: number): NativeSchedule => ({
  id,
  enabled: true,
  fuelGradeId: 1,
  price: 0,
  dateTime: '',
  everyMonday: false,
  everyTuesday: false,
  everyWednesday: false,
  everyThursday: false,
  everyFriday: false,
  everySaturday: false,
  everySunday: false,
});

export default function PriceConfigTab({
  currencySymbol = '$',
  unitMeasure = 'Litros',
  prices,
  scheduledPrices,
  onUpdatePrice,
  onAddScheduledPrice,
  onCancelScheduledPrice,
  onFetchPricesFromPts2,
  onSyncPricesToPts2,
}: PriceConfigTabProps) {
  const unitSingular = unitMeasure === 'Galones' ? 'Galón' : 'Litro';
  const unitShort = unitMeasure === 'Galones' ? 'gal' : 'L';

  const [activeTab, setActiveTab] = useState<PriceTabId>('current');
  const [scheduledFilter, setScheduledFilter] = useState<ScheduledFilter>('all');

  const [isFetchingPts2, setIsFetchingPts2] = useState(false);
  const [isSyncingPts2, setIsSyncingPts2] = useState(false);
  const [syncMessage, setSyncMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Quick Price Update Panel
  const [quickFuelType, setQuickFuelType] = useState<FuelType>('Regular Unleaded');
  const [quickPrice, setQuickPrice] = useState<string>('');
  const [quickSuccess, setQuickSuccess] = useState<boolean>(false);

  // Scheduling
  const [showScheduleForm, setShowScheduleForm] = useState<boolean>(false);
  const [schedDate, setSchedDate] = useState<string>('');
  const [schedTime, setSchedTime] = useState<string>('');
  const [schedFuelType, setSchedFuelType] = useState<FuelType>('Regular Unleaded');
  const [schedPrice, setSchedPrice] = useState<string>('');
  const [schedSuccess, setSchedSuccess] = useState<boolean>(false);

  // Inline Edit
  const [editingType, setEditingType] = useState<FuelType | null>(null);
  const [editPriceVal, setEditPriceVal] = useState<string>('');

  // Native PTS-2 hardware price scheduler (SetPricesSchedulerConfiguration)
  const [nativeSchedules, setNativeSchedules] = useState<NativeSchedule[]>([]);
  const [nativeLoading, setNativeLoading] = useState(false);
  const [nativeSaving, setNativeSaving] = useState(false);
  const [nativeMessage, setNativeMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const hasLoadedNativeRef = useRef(false);

  const loadNativeSchedules = async () => {
    setNativeLoading(true);
    setNativeMessage(null);
    hasLoadedNativeRef.current = true;
    try {
      const res = await api.getPricesSchedulerConfiguration();
      const raw = (res.data as { PriceSchedules?: Array<Record<string, unknown>> })?.PriceSchedules ?? [];
      const loaded: NativeSchedule[] = raw
        .filter((s) => Number(s.FuelGradeId ?? 0) > 0)
        .map((s) => ({
          id: Number(s.Id),
          enabled: Boolean(s.Enabled),
          fuelGradeId: Number(s.FuelGradeId),
          price: Number(s.Price ?? 0),
          dateTime: String(s.DateTime ?? ''),
          everyMonday: Boolean(s.EveryMonday),
          everyTuesday: Boolean(s.EveryTuesday),
          everyWednesday: Boolean(s.EveryWednesday),
          everyThursday: Boolean(s.EveryThursday),
          everyFriday: Boolean(s.EveryFriday),
          everySaturday: Boolean(s.EverySaturday),
          everySunday: Boolean(s.EverySunday),
        }));
      setNativeSchedules(loaded);
      if (!res.ok) {
        setNativeMessage({ type: 'error', text: res.error || 'No se pudo leer la programación del PTS-2.' });
      }
    } catch {
      setNativeMessage({ type: 'error', text: 'Error de conexión al leer la programación del PTS-2.' });
    } finally {
      setNativeLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'native' && !hasLoadedNativeRef.current) {
      void loadNativeSchedules();
    }
  }, [activeTab]);

  useEffect(() => {
    if (prices.length > 0) {
      if (!prices.some((p) => p.fuelType === quickFuelType)) {
        setQuickFuelType(prices[0].fuelType);
      }
      if (!prices.some((p) => p.fuelType === schedFuelType)) {
        setSchedFuelType(prices[0].fuelType);
      }
    }
  }, [prices, quickFuelType, schedFuelType]);

  const pendingScheduledCount = useMemo(
    () => scheduledPrices.filter((sp) => sp.status === 'Pending').length,
    [scheduledPrices],
  );

  const filteredScheduledPrices = useMemo(() => {
    if (scheduledFilter === 'all') return scheduledPrices;
    return scheduledPrices.filter((sp) => sp.status === scheduledFilter);
  }, [scheduledPrices, scheduledFilter]);

  const handleAddNativeSchedule = () => {
    const usedIds = new Set(nativeSchedules.map((s) => s.id));
    let nextId = 1;
    while (usedIds.has(nextId) && nextId <= 10) nextId++;
    if (nextId > 10) return;
    setNativeSchedules((prev) => [...prev, emptyNativeSchedule(nextId)]);
  };

  const handleUpdateNativeSchedule = (id: number, patch: Partial<NativeSchedule>) => {
    setNativeSchedules((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  };

  const handleRemoveNativeSchedule = (id: number) => {
    setNativeSchedules((prev) => prev.filter((s) => s.id !== id));
  };

  const handleSaveNativeSchedules = async () => {
    setNativeSaving(true);
    setNativeMessage(null);
    try {
      const res = await api.setPricesSchedulerConfiguration(nativeSchedules);
      if (res.ok) {
        setNativeMessage({ type: 'success', text: '✓ Programación guardada en el controlador PTS-2.' });
      } else {
        setNativeMessage({ type: 'error', text: res.error || 'Error al guardar en el PTS-2.' });
      }
    } catch {
      setNativeMessage({ type: 'error', text: 'Error de conexión al guardar en el PTS-2.' });
    } finally {
      setNativeSaving(false);
    }
  };

  const fuelGradeIdLabel = (id: number): string => {
    const byOrder = ['Regular Unleaded', 'Premium Unleaded', 'Diesel', 'Kerosene'];
    const name = byOrder[id - 1];
    return name ? fuelTypeTranslations[name] || name : `Grado #${id}`;
  };

  const handleQuickApply = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = parseFloat(quickPrice);
    if (isNaN(val) || val <= 0) {
      alert('Por favor ingrese un precio numérico válido (mayor a 0).');
      return;
    }
    try {
      await onUpdatePrice(quickFuelType, val);
      setQuickSuccess(true);
      setQuickPrice('');
      setSyncMessage({ type: 'success', text: '✓ Precio aplicado en GasNova y enviado al PTS-2.' });
      setTimeout(() => setQuickSuccess(false), 3000);
      setTimeout(() => setSyncMessage(null), 4000);
    } catch (err: any) {
      setSyncMessage({ type: 'error', text: `✗ No se pudo aplicar en PTS-2: ${err.message || err}` });
      setTimeout(() => setSyncMessage(null), 6000);
    }
  };

  const handleAddScheduleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = parseFloat(schedPrice);
    if (!schedDate || !schedTime || isNaN(val) || val <= 0) {
      alert('Por favor complete todos los datos con valores correctos.');
      return;
    }

    const formattedDateTime = `${schedDate} ${schedTime}`;
    try {
      await onAddScheduledPrice(formattedDateTime, schedFuelType, val);
      setSchedSuccess(true);
      setSchedPrice('');
      setSchedDate('');
      setSchedTime('');
      setSyncMessage({ type: 'success', text: '✓ Precio programado en GasNova y en el scheduler del PTS-2.' });
      setTimeout(() => {
        setSchedSuccess(false);
        setShowScheduleForm(false);
      }, 2000);
      setTimeout(() => setSyncMessage(null), 5000);
    } catch (err: any) {
      setSyncMessage({ type: 'error', text: `✗ No se pudo programar en PTS-2: ${err.message || err}` });
      setTimeout(() => setSyncMessage(null), 6000);
    }
  };

  const startEditInline = (type: FuelType, curPrice: number) => {
    setEditingType(type);
    setEditPriceVal(curPrice.toFixed(2));
  };

  const cancelEditInline = () => {
    setEditingType(null);
    setEditPriceVal('');
  };

  const saveEditInline = async () => {
    if (editingType) {
      const val = parseFloat(editPriceVal);
      if (!isNaN(val) && val > 0) {
        try {
          await onUpdatePrice(editingType, val);
          setSyncMessage({ type: 'success', text: '✓ Precio actualizado y enviado al PTS-2.' });
          setTimeout(() => setSyncMessage(null), 4000);
        } catch (err: any) {
          setSyncMessage({ type: 'error', text: `✗ Error al enviar al PTS-2: ${err.message || err}` });
          setTimeout(() => setSyncMessage(null), 6000);
        }
      }
      setEditingType(null);
    }
  };

  const handleFetchPts2 = async () => {
    if (!onFetchPricesFromPts2) return;
    setIsFetchingPts2(true);
    setSyncMessage(null);
    try {
      await onFetchPricesFromPts2();
      setSyncMessage({
        type: 'success',
        text: '✓ Precios y nombres importados del PTS-2 (GetFuelGradesConfiguration) y guardados en BD.',
      });
      setTimeout(() => setSyncMessage(null), 4000);
    } catch (err: any) {
      setSyncMessage({ type: 'error', text: `✗ Error al obtener precios: ${err.message || err}` });
      setTimeout(() => setSyncMessage(null), 5000);
    } finally {
      setIsFetchingPts2(false);
    }
  };

  const handleSyncPts2 = async () => {
    if (!onSyncPricesToPts2) return;
    setIsSyncingPts2(true);
    setSyncMessage(null);
    try {
      await onSyncPricesToPts2();
      setSyncMessage({ type: 'success', text: '✓ Precios enviados al PTS-2 y sincronizados en la BD con éxito.' });
      setTimeout(() => setSyncMessage(null), 4000);
    } catch (err: any) {
      setSyncMessage({ type: 'error', text: `✗ Error al sincronizar precios: ${err.message || err}` });
      setTimeout(() => setSyncMessage(null), 5000);
    } finally {
      setIsSyncingPts2(false);
    }
  };

  const tabs: Array<{
    id: PriceTabId;
    label: string;
    hint: string;
    icon: React.ComponentType<{ className?: string }>;
    badge: string;
    badgeAlert?: boolean;
  }> = [
    {
      id: 'current',
      label: 'Precios Vigentes',
      hint: 'Tarifas activas y cambio rápido',
      icon: DollarSign,
      badge: String(prices.length),
    },
    {
      id: 'scheduled',
      label: 'Programados',
      hint: 'Cambios por fecha y hora',
      icon: Calendar,
      badge: String(pendingScheduledCount),
      badgeAlert: pendingScheduledCount > 0,
    },
    {
      id: 'native',
      label: 'Controlador PTS-2',
      hint: 'Programación nativa en hardware',
      icon: Cpu,
      badge: `${nativeSchedules.length}/10`,
    },
  ];

  return (
    <div className="space-y-5 animate-fadeIn" id="price-configuration-container">
      {/* Cabecera unificada + Barra de Tabs (consistente con Ajustes del sistema) */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="bg-gradient-to-r from-slate-950 via-[#102d55] to-[#173e70] px-5 py-4 text-white">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="flex items-center gap-2.5">
                <div className="rounded-lg border border-white/15 bg-white/10 p-2">
                  <DollarSign className="h-5 w-5 text-blue-200" />
                </div>
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-blue-200">
                    Tarifas de combustible · {unitMeasure}
                  </p>
                  <h2 className="font-sans text-lg font-extrabold tracking-tight">Gestión de Precios</h2>
                </div>
              </div>
              <p className="mt-2 max-w-2xl text-xs leading-relaxed text-slate-300">
                Tarifas vigentes, cambios programados y scheduler nativo del PTS-2.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleFetchPts2}
                disabled={isFetchingPts2 || isSyncingPts2}
                className="flex items-center gap-1.5 rounded-lg border border-[#93b9ff]/30 bg-[#93b9ff]/20 px-3 py-1.5 text-xs font-bold text-white shadow-sm transition-colors hover:bg-[#93b9ff]/35 disabled:opacity-50 cursor-pointer"
                title="Importa nombres y precios del PTS-2 (GetFuelGradesConfiguration)"
              >
                <Download className="h-3.5 w-3.5" />
                {isFetchingPts2 ? 'Obteniendo...' : 'Importar de PTS-2'}
              </button>

              <button
                type="button"
                onClick={handleSyncPts2}
                disabled={isFetchingPts2 || isSyncingPts2}
                className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white shadow-md transition-colors hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
                title="Actualiza los precios en la BD local y envía la configuración al PTS-2"
              >
                <Upload className="h-3.5 w-3.5" />
                {isSyncingPts2 ? 'Sincronizando...' : 'Enviar a PTS-2 / BD'}
              </button>
            </div>
          </div>
        </div>

        {syncMessage && (
          <div
            className={`border-b px-5 py-2.5 text-xs font-bold transition-all ${
              syncMessage.type === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-rose-200 bg-rose-50 text-rose-800'
            }`}
          >
            {syncMessage.text}
          </div>
        )}

        <div className="border-b border-slate-200 bg-slate-50/80 px-3 pt-3 sm:px-4">
          <div className="flex gap-2 overflow-x-auto pb-3" role="tablist" aria-label="Secciones de gestión de precios">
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
                  className={`group min-w-[185px] flex-1 rounded-xl border px-3.5 py-2.5 text-left transition-all cursor-pointer sm:flex-none sm:min-w-[200px] ${
                    active
                      ? 'border-[#1b365d] bg-[#1b365d] text-white shadow-md'
                      : 'border-slate-200 bg-white text-slate-600 hover:border-blue-300 hover:bg-blue-50/60'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-blue-200' : 'text-slate-400 group-hover:text-[#355e9e]'}`} />
                    <span className="text-xs font-extrabold">{tab.label}</span>
                    <span
                      className={`ml-auto rounded-full px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                        active
                          ? tab.badgeAlert
                            ? 'bg-amber-400 text-slate-900'
                            : 'bg-white/15 text-blue-100'
                          : tab.badgeAlert
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      {tab.badge}
                    </span>
                  </div>
                  <p className={`mt-1 pl-6 text-[9px] ${active ? 'text-blue-100/80' : 'text-slate-400'}`}>{tab.hint}</p>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* ── TAB 1: Precios Vigentes + Actualización Rápida ──────────────── */}
      {activeTab === 'current' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="col-span-1 lg:col-span-8">
            <div className="overflow-hidden rounded-xl border border-neutral-300 bg-white shadow-md" id="active-prices-management">
              <div className="flex items-center justify-between border-b border-neutral-200 bg-slate-100 px-5 py-3">
                <h3 className="font-sans text-sm font-bold text-[#191c1e]">Tarifas Activas</h3>
                <span className="rounded-full bg-white px-2.5 py-0.5 font-mono text-[10px] font-bold text-slate-600 border border-slate-200">
                  {currencySymbol} / {unitShort}
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left" id="active-prices-table">
                  <thead>
                    <tr className="border-b border-neutral-300 bg-slate-50 font-sans text-xs font-bold uppercase tracking-wider text-slate-600">
                      <th className="px-6 py-3">Combustible</th>
                      <th className="px-6 py-3 text-right">Precio Actual ({currencySymbol}/{unitShort})</th>
                      <th className="px-6 py-3">Última Actualización</th>
                      <th className="px-6 py-3 text-center">Acciones</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-200 font-sans text-sm">
                    {prices.length === 0 ? (
                      <tr>
                        <td colSpan={4} className="px-6 py-8 text-center text-xs text-slate-400">
                          No hay combustibles configurados para mostrar.
                        </td>
                      </tr>
                    ) : (
                      prices.map((p) => (
                        <tr key={p.fuelType} className="transition-colors hover:bg-slate-50">
                          <td className="px-6 py-4 font-semibold text-slate-800">
                            <div className="flex flex-col">
                              <div className="flex items-center gap-2">
                                <span
                                  className={`h-3 w-3 rounded-full ${
                                    p.fuelType === 'Regular Unleaded'
                                      ? 'bg-[#355e9e]'
                                      : p.fuelType === 'Premium Unleaded'
                                        ? 'bg-amber-600'
                                        : 'bg-emerald-600'
                                  }`}
                                />
                                <span>{displayFuelName(p)}</span>
                              </div>
                              {(p as PriceConfig & { tankNames?: string }).tankNames && (
                                <span className="ml-5 mt-0.5 font-mono text-[10px] text-slate-400">
                                  Asociado a: {(p as PriceConfig & { tankNames?: string }).tankNames}
                                </span>
                              )}
                            </div>
                          </td>

                          <td className="px-6 py-4 text-right font-mono text-base font-bold text-slate-900">
                            {editingType === p.fuelType ? (
                              <div className="flex items-center justify-end gap-1.5">
                                <span className="text-sm font-normal text-slate-400">{currencySymbol}</span>
                                <input
                                  type="text"
                                  value={editPriceVal}
                                  autoFocus
                                  onChange={(e) => setEditPriceVal(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') void saveEditInline();
                                    if (e.key === 'Escape') cancelEditInline();
                                  }}
                                  className="w-24 rounded border border-[#355e9e] bg-neutral-100 px-2 py-0.5 text-right focus:outline-none focus:ring-1 focus:ring-[#355e9e]"
                                />
                              </div>
                            ) : (
                              <span>
                                {currencySymbol}
                                {p.price.toFixed(2)}
                              </span>
                            )}
                          </td>

                          <td className="px-6 py-4 font-mono text-xs text-slate-500">{p.lastUpdated}</td>

                          <td className="px-6 py-4 text-center">
                            {editingType === p.fuelType ? (
                              <div className="flex items-center justify-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void saveEditInline()}
                                  className="rounded bg-green-700 px-3 py-1 text-xs font-semibold text-white shadow hover:bg-green-700/80 cursor-pointer"
                                >
                                  Guardar
                                </button>
                                <button
                                  type="button"
                                  onClick={cancelEditInline}
                                  className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer"
                                >
                                  Cancelar
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => startEditInline(p.fuelType, p.price)}
                                className="inline-flex items-center gap-1 rounded bg-[#1b365d] px-2.5 py-1 text-xs font-semibold text-white shadow-sm transition-all hover:bg-[#1b365d]/80 cursor-pointer"
                              >
                                <Edit2 className="h-3 w-3" />
                                <span>Editar Precio</span>
                              </button>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          <div className="col-span-1 lg:col-span-4">
            <div
              className="sticky top-6 space-y-4 rounded-xl border border-slate-800 bg-[#191c1e] p-5 text-white shadow-md"
              id="quick-price-update-card"
            >
              <div className="border-b border-slate-800 pb-3">
                <h3 className="flex items-center gap-2 font-sans text-sm font-bold uppercase tracking-wider text-white">
                  <Sparkles className="h-4 w-4 text-[#93b9ff]" />
                  Actualización Rápida
                </h3>
                <p className="mt-1 font-sans text-[11px] leading-relaxed text-[#87a0cd]">
                  Modifica los precios vigentes de un grado para todas las bombas de inmediato.
                </p>
              </div>

              <form onSubmit={handleQuickApply} className="space-y-4" id="quick-price-update-form">
                <div>
                  <label className="mb-1 block font-sans text-[11px] font-medium text-[#87a0cd]">
                    Tipo de Combustible
                  </label>
                  <select
                    value={quickFuelType}
                    onChange={(e) => setQuickFuelType(e.target.value as FuelType)}
                    className="w-full rounded border border-[#355e9e] bg-[#1b365d]/60 p-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-[#93b9ff]"
                  >
                    {prices.map((p) => (
                      <option key={p.fuelType} value={p.fuelType} className="bg-[#002046]">
                        {displayFuelName(p)}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block font-sans text-[11px] font-medium text-[#87a0cd]">
                    Nuevo Precio por {unitSingular}
                  </label>
                  <div className="relative">
                    <span className="absolute left-3 top-2.5 font-mono text-xs text-slate-400">{currencySymbol}</span>
                    <input
                      type="number"
                      step="0.01"
                      required
                      placeholder={unitMeasure === 'Galones' ? 'ej. 4.19' : 'ej. 740.00'}
                      value={quickPrice}
                      onChange={(e) => setQuickPrice(e.target.value)}
                      className="w-full rounded border border-[#355e9e] bg-[#1b365d]/30 py-2 pl-7 pr-3 font-mono text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-[#93b9ff]"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  className="w-full rounded border border-[#93b9ff]/30 bg-[#355e9e] px-3 py-2.5 text-center font-sans text-xs font-bold text-white shadow transition-all hover:bg-[#355e9e]/80 cursor-pointer"
                  id="apply-all-pumps-button"
                >
                  Aplicar a Todas las Bombas
                </button>
              </form>

              {quickSuccess && (
                <div className="flex animate-pulse items-center justify-center gap-1.5 rounded border border-[#4CAF50]/30 bg-[#2E7D32]/20 p-3 text-center font-sans text-xs text-[#4CAF50]">
                  <Check className="h-4 w-4 text-[#4CAF50]" />
                  <span>¡Precios actualizados en todas las mangueras!</span>
                </div>
              )}

              <div className="space-y-2 rounded-lg border border-[#355e9e]/20 bg-[#1b365d]/20 p-3 text-[10.5px] leading-relaxed text-[#87a0cd]">
                <span className="flex items-center gap-1 font-bold text-white">
                  <HelpCircle className="h-3.5 w-3.5 text-[#93b9ff]" /> Nota Informativa:
                </span>
                <p>
                  Al presionar &quot;Aplicar a Todas las Bombas&quot;, la computadora central recalcula inmediatamente la
                  tarifa cobrada por manguera en el dispensador físico ({currencySymbol}/{unitShort}).
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── TAB 2: Cambios de Precio Programados ─────────────────────────── */}
      {activeTab === 'scheduled' && (
        <div className="overflow-hidden rounded-xl border border-neutral-300 bg-white shadow-md" id="scheduled-prices-management">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-300 bg-slate-100 px-5 py-3.5">
            <div className="flex flex-wrap items-center gap-3">
              <h3 className="flex items-center gap-2 font-sans text-base font-bold text-[#191c1e]">
                <Calendar className="h-4 w-4 text-[#355e9e]" />
                Cambios de Precio Programados
              </h3>
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    ['all', 'Todos'],
                    ['Pending', 'Pendientes'],
                    ['Applied', 'Aplicados'],
                    ['Cancelled', 'Cancelados'],
                  ] as Array<[ScheduledFilter, string]>
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setScheduledFilter(value)}
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold transition-colors cursor-pointer ${
                      scheduledFilter === value
                        ? 'border-[#1b365d] bg-[#1b365d] text-white'
                        : 'border-slate-300 bg-white text-slate-600 hover:border-blue-300 hover:text-[#1b365d]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowScheduleForm((prev) => !prev)}
              className="flex items-center gap-1 rounded bg-[#2E7D32] px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-[#2E7D32]/80 cursor-pointer"
              id="add-schedule-button"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{showScheduleForm ? 'Cerrar formulario' : 'Programar Precio'}</span>
            </button>
          </div>

          {showScheduleForm && (
            <form
              onSubmit={handleAddScheduleSubmit}
              className="grid animate-fadeIn grid-cols-1 items-end gap-4 border-b border-amber-200 bg-yellow-50 p-4 md:grid-cols-4"
            >
              <div>
                <label className="mb-1 block font-sans text-xs font-bold uppercase text-slate-700">Combustible</label>
                <select
                  value={schedFuelType}
                  onChange={(e) => setSchedFuelType(e.target.value as FuelType)}
                  className="w-full rounded border border-neutral-300 bg-white p-1.5 font-sans text-xs focus:outline-none focus:ring-1 focus:ring-[#355e9e]"
                >
                  {prices.map((p) => (
                    <option key={p.fuelType} value={p.fuelType}>
                      {displayFuelName(p)}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block font-sans text-xs font-bold uppercase text-slate-700">
                  Precio Nuevo ({currencySymbol}/{unitShort})
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={schedPrice}
                  required
                  onChange={(e) => setSchedPrice(e.target.value)}
                  placeholder={unitMeasure === 'Galones' ? 'ej. 4.25' : 'ej. 755.00'}
                  className="w-full rounded border border-neutral-300 bg-white p-1.5 font-sans text-xs focus:outline-none focus:ring-1 focus:ring-[#355e9e]"
                />
              </div>

              <div>
                <label className="mb-1 block font-sans text-xs font-bold uppercase text-slate-700">Fecha y Hora</label>
                <div className="flex gap-1.5">
                  <input
                    type="date"
                    value={schedDate}
                    required
                    onChange={(e) => setSchedDate(e.target.value)}
                    className="w-full rounded border border-neutral-300 bg-white p-1 text-xs focus:outline-none"
                  />
                  <input
                    type="time"
                    value={schedTime}
                    required
                    onChange={(e) => setSchedTime(e.target.value)}
                    className="w-full rounded border border-neutral-300 bg-white p-1 text-xs focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowScheduleForm(false)}
                  className="rounded bg-neutral-300 px-3 py-1.5 text-xs font-semibold text-slate-700 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="flex items-center gap-1 rounded bg-[#1b365d] px-4 py-1.5 text-xs font-semibold text-white shadow hover:bg-[#1b365d]/80 cursor-pointer"
                >
                  Confirmar
                </button>
              </div>
            </form>
          )}

          {schedSuccess && (
            <div className="border-b border-emerald-200 bg-emerald-50 p-2 text-center text-xs font-semibold text-emerald-800">
              ✓ ¡Cambio programado exitosamente! El sistema lo aplicará automáticamente en la fecha indicada.
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left" id="scheduled-prices-table">
              <thead>
                <tr className="border-b border-neutral-200 bg-slate-50 font-sans text-xs uppercase tracking-wider text-slate-500">
                  <th className="px-6 py-2.5">Fecha / Hora Programada</th>
                  <th className="px-6 py-2.5">Grado de Combustible</th>
                  <th className="px-6 py-2.5 text-right">Precio ({currencySymbol}/{unitShort})</th>
                  <th className="px-6 py-2.5 text-center">Estado</th>
                  <th className="px-6 py-2.5 text-right">Acción</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-200 font-sans text-xs">
                {filteredScheduledPrices.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-6 py-8 text-center font-sans text-slate-400">
                      {scheduledPrices.length === 0
                        ? 'Sin cambios de precios programados para las próximas 72 horas.'
                        : 'No hay cambios de precio que coincidan con el filtro seleccionado.'}
                    </td>
                  </tr>
                ) : (
                  filteredScheduledPrices.map((sp) => (
                    <tr key={sp.id} className="hover:bg-slate-50">
                      <td className="flex items-center gap-2 px-6 py-3 font-mono font-medium text-slate-700">
                        <Clock className="h-3.5 w-3.5 text-slate-400" />
                        {sp.dateTime}
                      </td>
                      <td className="px-6 py-3 font-semibold text-slate-800">
                        {fuelTypeTranslations[sp.fuelType] || sp.fuelType}
                      </td>
                      <td className="px-6 py-3 text-right font-mono font-bold text-slate-900">
                        {currencySymbol}
                        {sp.newPrice.toFixed(2)}
                      </td>
                      <td className="px-6 py-3 text-center">
                        <span
                          className={`rounded px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${
                            sp.status === 'Pending'
                              ? 'bg-amber-100 text-amber-800'
                              : sp.status === 'Applied'
                                ? 'bg-green-100 text-green-800'
                                : 'bg-red-100 text-red-800'
                          }`}
                        >
                          {sp.status === 'Pending'
                            ? 'Pendiente'
                            : sp.status === 'Applied'
                              ? 'Aplicado'
                              : sp.status === 'Cancelled'
                                ? 'Cancelado'
                                : sp.status}
                        </span>
                      </td>
                      <td className="px-6 py-3 text-right">
                        {sp.status === 'Pending' && (
                          <button
                            type="button"
                            onClick={() => onCancelScheduledPrice(sp.id)}
                            className="rounded bg-red-800 px-2 py-0.5 text-[10px] font-bold text-white hover:bg-red-800/80 hover:shadow-sm cursor-pointer"
                          >
                            Cancelar
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── TAB 3: Programación Nativa del Controlador PTS-2 ─────────────── */}
      {activeTab === 'native' && (
        <div className="overflow-hidden rounded-xl border border-neutral-300 bg-white shadow-md" id="native-prices-scheduler">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-200 bg-slate-100 px-5 py-3.5">
            <div className="flex items-center gap-2">
              <Cpu className="h-4 w-4 text-[#355e9e]" />
              <h3 className="font-sans text-sm font-bold text-slate-800">Programación Nativa del Controlador PTS-2</h3>
            </div>
            <span className="font-sans text-[11px] text-slate-500">
              El propio controlador aplica el cambio, aunque el backend esté apagado
            </span>
          </div>

          <div className="space-y-4 p-5">
            <p className="font-sans text-xs leading-relaxed text-slate-500">
              Hasta 10 programas guardados directamente en el hardware del PTS-2 ({currencySymbol}/{unitShort}). Marca
              días de la semana para que se repita automáticamente; sin ningún día marcado, se aplica una sola vez en la
              fecha indicada.
            </p>

            {nativeMessage && (
              <div
                className={`rounded-lg p-2.5 text-xs font-semibold ${
                  nativeMessage.type === 'success'
                    ? 'border border-emerald-200 bg-emerald-50 text-emerald-800'
                    : 'border border-red-200 bg-red-50 text-red-800'
                }`}
              >
                {nativeMessage.text}
              </div>
            )}

            {nativeLoading ? (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-400">
                <RefreshCw className="h-4 w-4 animate-spin" />
                Cargando programación del controlador...
              </div>
            ) : (
              <div className="space-y-2.5">
                {nativeSchedules.length === 0 && (
                  <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 py-6 text-center text-xs italic text-slate-400">
                    No hay programas configurados en el controlador.
                  </div>
                )}
                {nativeSchedules.map((s) => (
                  <div key={s.id} className="space-y-2 rounded-lg border border-neutral-200 bg-slate-50 p-3.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded border bg-white px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-500">
                        #{s.id}
                      </span>
                      <label className="flex items-center gap-1 text-[11px] font-bold text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={s.enabled}
                          onChange={(e) => handleUpdateNativeSchedule(s.id, { enabled: e.target.checked })}
                          className="cursor-pointer"
                        />
                        Activo
                      </label>
                      <select
                        value={s.fuelGradeId}
                        onChange={(e) => handleUpdateNativeSchedule(s.id, { fuelGradeId: Number(e.target.value) })}
                        className="rounded border border-neutral-300 bg-white px-2 py-1 text-xs cursor-pointer"
                      >
                        {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((id) => (
                          <option key={id} value={id}>
                            {fuelGradeIdLabel(id)}
                          </option>
                        ))}
                      </select>
                      <div className="relative">
                        <span className="absolute left-2 top-1.5 text-[10px] text-slate-400">{currencySymbol}</span>
                        <input
                          type="number"
                          step="0.01"
                          value={s.price}
                          onChange={(e) => handleUpdateNativeSchedule(s.id, { price: Number(e.target.value) })}
                          className="w-28 rounded border border-neutral-300 bg-white py-1 pl-5 pr-2 font-mono text-xs"
                        />
                      </div>
                      <input
                        type="datetime-local"
                        value={s.dateTime.slice(0, 16)}
                        onChange={(e) =>
                          handleUpdateNativeSchedule(s.id, { dateTime: e.target.value ? `${e.target.value}:00` : '' })
                        }
                        className="rounded border border-neutral-300 bg-white px-2 py-1 font-mono text-xs"
                      />
                      <button
                        type="button"
                        onClick={() => handleRemoveNativeSchedule(s.id)}
                        className="ml-auto rounded p-1.5 text-red-500 hover:bg-red-100 cursor-pointer"
                        title="Eliminar programa"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-2.5 text-[10px] font-bold text-slate-500">
                      <span className="uppercase tracking-wide text-slate-400">Repetir:</span>
                      {(
                        [
                          ['everyMonday', 'Lun'],
                          ['everyTuesday', 'Mar'],
                          ['everyWednesday', 'Mié'],
                          ['everyThursday', 'Jue'],
                          ['everyFriday', 'Vie'],
                          ['everySaturday', 'Sáb'],
                          ['everySunday', 'Dom'],
                        ] as [keyof NativeSchedule, string][]
                      ).map(([key, label]) => (
                        <label key={key} className="flex items-center gap-1 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={s[key] as boolean}
                            onChange={(e) =>
                              handleUpdateNativeSchedule(s.id, { [key]: e.target.checked } as Partial<NativeSchedule>)
                            }
                            className="cursor-pointer"
                          />
                          {label}
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3">
              <button
                type="button"
                onClick={handleAddNativeSchedule}
                disabled={nativeSchedules.length >= 10}
                className="flex items-center gap-1.5 text-xs font-bold text-[#355e9e] hover:text-[#1b365d] disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" /> Agregar programa ({nativeSchedules.length}/10)
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void loadNativeSchedules()}
                  disabled={nativeLoading}
                  className="rounded bg-slate-200 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-300 disabled:opacity-50 cursor-pointer"
                >
                  Recargar del PTS-2
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveNativeSchedules()}
                  disabled={nativeSaving}
                  className="rounded bg-[#1b365d] px-4 py-1.5 text-xs font-bold text-white hover:bg-[#2a4f8f] disabled:opacity-60 cursor-pointer"
                >
                  {nativeSaving ? 'Guardando...' : 'Guardar en PTS-2'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
