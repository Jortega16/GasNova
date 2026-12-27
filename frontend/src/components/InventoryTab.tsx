/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { TankState, FuelType } from '../types';
import type {
  TankDiagnostics,
  TankDiagnosticsRawResponse,
  TankInventoryMovementItem,
  TankMovementType,
  TankSummaryItem,
} from '../api/types';
import {
  AlertOctagon,
  AlertTriangle,
  ArrowDownCircle,
  CheckCircle2,
  ClipboardList,
  Database,
  History,
  Plus,
  RefreshCw,
  Ruler,
  Search,
  ShieldAlert,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { api } from '../api';

type InventoryTabId = 'status' | 'history';

interface InventoryTabProps {
  tanks: TankState[];
  onRefillTank: (tankId: string, volume: number) => void;
  onAddTank?: (name: string, fuelType: FuelType, maxCapacity: number) => void;
  setTanks?: React.Dispatch<React.SetStateAction<TankState[]>>;
  isSimulating?: boolean;
  unitMeasure?: string;
  operatorName?: string;
}

const GAL_IN_LITERS = 3.785411784;

const fuelTypeTranslations: Record<string, string> = {
  'Regular Unleaded': 'Gasolina Regular',
  'Premium Unleaded': 'Gasolina Premium',
  Diesel: 'Diesel',
  Kerosene: 'Queroseno',
  LPG: 'LPG',
};

const MOVEMENT_TYPE_META: Record<string, { label: string; cls: string }> = {
  delivery: { label: 'Entrega Cisterna', cls: 'bg-emerald-100 text-emerald-800' },
  manual_measurement: { label: 'Medición Manual', cls: 'bg-blue-100 text-blue-800' },
  atg_reading: { label: 'Telemedidor ATG', cls: 'bg-cyan-100 text-cyan-800' },
  shrinkage: { label: 'Merma', cls: 'bg-rose-100 text-rose-800' },
  adjustment: { label: 'Ajuste / Reajuste', cls: 'bg-amber-100 text-amber-800' },
  recalibration: { label: 'Recalibración', cls: 'bg-purple-100 text-purple-800' },
};

const SOURCE_LABELS: Record<string, string> = {
  atg_probe: 'Telemedidor',
  manual: 'Manual',
  delivery: 'Cisterna',
  system: 'Sistema',
  last_valid_db: 'Última lectura BD',
  atg_live: 'En vivo ATG',
  none: 'Sin lectura',
};

function tankDbId(tankId: string): number {
  const n = parseInt(String(tankId || '').replace(/\D/g, ''), 10);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

export default function InventoryTab({
  tanks,
  onRefillTank,
  onAddTank,
  setTanks,
  isSimulating = false,
  unitMeasure = 'Litros',
  operatorName = '',
}: InventoryTabProps) {
  const isGal = unitMeasure === 'Galones';
  const unitShort = isGal ? 'Gal' : 'L';
  const toDisplay = useCallback((liters: number) => (isGal ? liters / GAL_IN_LITERS : liters), [isGal]);
  const toLiters = useCallback((displayVal: number) => (isGal ? displayVal * GAL_IN_LITERS : displayVal), [isGal]);

  const [activeTab, setActiveTab] = useState<InventoryTabId>('status');
  const [diagnostics, setDiagnostics] = useState<TankDiagnostics | null>(null);
  const [summaryByTankId, setSummaryByTankId] = useState<Record<number, TankSummaryItem>>({});
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [rawDiagnostics, setRawDiagnostics] = useState<TankDiagnosticsRawResponse | null>(null);
  const [rawProbeId, setRawProbeId] = useState('');
  const [loadingRawDiagnostics, setLoadingRawDiagnostics] = useState(false);
  const [assistantProbe, setAssistantProbe] = useState<number | null>(null);
  const [assistantTank, setAssistantTank] = useState('');
  const [assistantConfirmed, setAssistantConfirmed] = useState(false);
  const [assistantNotice, setAssistantNotice] = useState('');

  const [movements, setMovements] = useState<TankInventoryMovementItem[]>([]);
  const [loadingMovements, setLoadingMovements] = useState(false);
  const [movTankFilter, setMovTankFilter] = useState<string>('all');
  const [movTypeFilter, setMovTypeFilter] = useState<string>('all');
  const [movSearch, setMovSearch] = useState('');

  // Delivery / Add tank (Status tab)
  const [selectedTankId, setSelectedTankId] = useState<string>(tanks[0]?.id || 'T-01');
  const [refillAmount, setRefillAmount] = useState<string>('3000');
  const [refillSuccess, setRefillSuccess] = useState<boolean>(false);

  const [newTankName, setNewTankName] = useState<string>('');
  const [newTankFuelType, setNewTankFuelType] = useState<FuelType>('Regular Unleaded');
  const [newTankCapacity, setNewTankCapacity] = useState<string>('100000');
  const [addTankSuccess, setAddTankSuccess] = useState<boolean>(false);

  // Movement registration form (History tab)
  const [movFormTankId, setMovFormTankId] = useState<number>(1);
  const [movFormType, setMovFormType] = useState<TankMovementType>('manual_measurement');
  const [movFormVolume, setMovFormVolume] = useState<string>('');
  const [movFormHeightMm, setMovFormHeightMm] = useState<string>('');
  const [movFormWaterMm, setMovFormWaterMm] = useState<string>('');
  const [movFormTempC, setMovFormTempC] = useState<string>('');
  const [movFormRef, setMovFormRef] = useState<string>('');
  const [movFormNotes, setMovFormNotes] = useState<string>('');
  const [movFormSaving, setMovFormSaving] = useState(false);
  const [movFormNotice, setMovFormNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const loadSummary = useCallback(
    async (refresh = false) => {
      setLoadingSummary(true);
      try {
        const res = await api.getTankInventorySummary(refresh);
        if (res.ok && res.data) {
          setDiagnostics(res.data.diagnostics);
          const map: Record<number, TankSummaryItem> = {};
          for (const item of res.data.tanks || []) {
            map[item.db_id] = item;
          }
          setSummaryByTankId(map);

          // Sync UI tank levels with backend last valid level when probes are offline
          if (setTanks && !isSimulating && Array.isArray(res.data.tanks)) {
            setTanks((prev) =>
              prev.map((t) => {
                const dbId = tankDbId(t.id);
                const info = map[dbId];
                if (!info) return t;
                const displayLevel = parseFloat(toDisplay(info.current_volume).toFixed(1));
                const nextStatus =
                  info.probe_status === 'Offline' && info.current_volume === 0
                    ? 'OK'
                    : t.maxCapacity > 0 && displayLevel / t.maxCapacity < 0.15
                      ? 'Low Level Alert'
                      : 'OK';
                return {
                  ...t,
                  currentLevel: info.current_volume > 0 ? displayLevel : t.currentLevel,
                  probeStatus: info.probe_status,
                  volumeSource: info.volume_source,
                  temperatureC: info.temperature_c,
                  waterVolume: info.water_volume,
                  productHeightMm: info.product_height_mm,
                  lastReadingAt: info.last_reading_at,
                  status: nextStatus,
                };
              }),
            );
          }
        }
      } catch {
        // Keep last state
      } finally {
        setLoadingSummary(false);
      }
    },
    [setTanks, isSimulating, toDisplay],
  );

  const loadRawDiagnostics = useCallback(async () => {
    setLoadingRawDiagnostics(true);
    const res = await api.getTankDiagnostics(rawProbeId ? Number(rawProbeId) : undefined);
    if (res.ok && res.data) setRawDiagnostics(res.data);
    setLoadingRawDiagnostics(false);
  }, [rawProbeId]);

  useEffect(() => { void loadRawDiagnostics(); }, [loadRawDiagnostics]);

  const loadMovements = useCallback(async () => {
    setLoadingMovements(true);
    try {
      const res = await api.listTankMovements({ limit: 200 });
      if (res.ok && Array.isArray(res.data)) {
        setMovements(res.data);
      }
    } catch {
      // Keep last state
    } finally {
      setLoadingMovements(false);
    }
  }, []);

  useEffect(() => {
    void loadSummary(false);
    void loadMovements();
  }, [loadSummary, loadMovements]);

  const handleRefillSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const vol = parseFloat(refillAmount);
    if (isNaN(vol) || vol <= 0) {
      alert(`Ingrese una cantidad válida en ${unitShort}.`);
      return;
    }
    onRefillTank(selectedTankId, vol);
    setRefillSuccess(true);
    setTimeout(() => setRefillSuccess(false), 3000);
    setTimeout(() => {
      void loadSummary(false);
      void loadMovements();
    }, 600);
  };

  const handleAddTankSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const capacityVal = parseFloat(newTankCapacity);
    if (isNaN(capacityVal) || capacityVal <= 1000) {
      alert(`Por favor ingrese una capacidad mínima válida (> 1,000 ${unitShort}).`);
      return;
    }
    if (onAddTank) {
      const name = newTankName.trim() || `Tanque ${tanks.length + 1}`;
      onAddTank(name, newTankFuelType, capacityVal);
      setAddTankSuccess(true);
      setNewTankName('');
      setTimeout(() => setAddTankSuccess(false), 3000);
    }
  };

  const handleMovementSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = parseFloat(movFormVolume);
    if (!Number.isFinite(val)) {
      setMovFormNotice({ type: 'err', text: 'Ingresa un valor numérico válido.' });
      return;
    }
    setMovFormSaving(true);
    setMovFormNotice(null);
    try {
      const litersVal = toLiters(val);
      const isAbsolute =
        movFormType === 'manual_measurement' ||
        movFormType === 'recalibration' ||
        movFormType === 'atg_reading';
      const res = await api.createTankMovement(movFormTankId, {
        movement_type: movFormType,
        volume: isAbsolute ? undefined : litersVal,
        new_volume: isAbsolute ? litersVal : undefined,
        product_height_mm: movFormHeightMm.trim() ? parseFloat(movFormHeightMm) : undefined,
        water_height_mm: movFormWaterMm.trim() ? parseFloat(movFormWaterMm) : undefined,
        temperature_c: movFormTempC.trim() ? parseFloat(movFormTempC) : undefined,
        reference: movFormRef.trim() || undefined,
        operator_name: operatorName || undefined,
        notes: movFormNotes.trim() || undefined,
      });
      if (!res.ok || !res.data) {
        setMovFormNotice({ type: 'err', text: res.error || 'No se pudo registrar el movimiento.' });
        return;
      }
      setMovFormNotice({
        type: 'ok',
        text: `✓ Movimiento registrado. Nuevo nivel: ${toDisplay(res.data.new_volume).toFixed(1)} ${unitShort}.`,
      });
      setMovFormVolume('');
      setMovFormHeightMm('');
      setMovFormWaterMm('');
      setMovFormTempC('');
      setMovFormRef('');
      setMovFormNotes('');
      await Promise.all([loadSummary(false), loadMovements()]);
    } finally {
      setMovFormSaving(false);
    }
  };

  const filteredMovements = useMemo(() => {
    const q = movSearch.trim().toLowerCase();
    return movements.filter((m) => {
      if (movTankFilter !== 'all' && String(m.tank_id) !== movTankFilter) return false;
      if (movTypeFilter !== 'all' && m.movement_type !== movTypeFilter) return false;
      if (!q) return true;
      return (
        m.notes.toLowerCase().includes(q) ||
        m.reference.toLowerCase().includes(q) ||
        m.operator_name.toLowerCase().includes(q) ||
        (MOVEMENT_TYPE_META[m.movement_type]?.label || m.movement_type).toLowerCase().includes(q)
      );
    });
  }, [movements, movTankFilter, movTypeFilter, movSearch]);

  const getTankColorClasses = (type: FuelType) => {
    switch (type) {
      case 'Regular Unleaded':
        return { gradient: 'from-blue-700 to-blue-400' };
      case 'Premium Unleaded':
        return { gradient: 'from-amber-600 to-amber-300' };
      case 'Diesel':
        return { gradient: 'from-emerald-700 to-emerald-400' };
      case 'LPG':
      default:
        return { gradient: 'from-indigo-700 to-indigo-400' };
    }
  };

  const onlineCount = diagnostics?.probes_online.length ?? 0;
  const offlineCount = diagnostics?.probes_offline.length ?? 0;

  return (
    <div className="space-y-5 animate-fadeIn" id="inventory-tab-main-grid">
      {/* Header + Diagnostics + Tabs */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="bg-gradient-to-r from-slate-950 via-[#102d55] to-[#173e70] px-5 py-4 text-white">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="rounded-lg border border-white/15 bg-white/10 p-2">
                  <Database className="h-5 w-5 text-blue-200" />
                </span>
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-blue-200">
                    Telemedición ATG y control de inventarios
                  </p>
                  <h2 className="font-sans text-lg font-extrabold tracking-tight">
                    Inventario de Tanques ({unitShort})
                  </h2>
                </div>
                {diagnostics && (
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase ${
                      onlineCount > 0 && offlineCount === 0
                        ? 'border border-emerald-300/30 bg-emerald-400/15 text-emerald-200'
                        : 'border border-amber-300/30 bg-amber-400/15 text-amber-100'
                    }`}
                  >
                    {onlineCount > 0 && offlineCount === 0 ? (
                      <Wifi className="h-3 w-3" />
                    ) : (
                      <WifiOff className="h-3 w-3" />
                    )}
                    {onlineCount} online · {offlineCount} offline
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-300">
                Estado real de sondas del PTS-2, respaldo en base de datos y registro de mermas, ajustes y mediciones manuales.
              </p>
            </div>

            <button
              type="button"
              disabled={loadingSummary}
              onClick={() => {
                void loadSummary(true);
                void loadMovements();
              }}
              className="inline-flex w-fit items-center gap-1.5 rounded-lg border border-white/20 bg-white/10 px-3 py-1.5 text-xs font-bold text-white transition-colors hover:bg-white/20 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingSummary ? 'animate-spin' : ''}`} />
              {loadingSummary ? 'Consultando...' : 'Consultar Telemedidor'}
            </button>
          </div>
        </div>

        {/* Diagnostic Banner if probes are offline or misaddressed */}
        {diagnostics && diagnostics.issues.length > 0 && (
          <div className="space-y-2 border-b border-amber-200 bg-amber-50 px-5 py-3 text-xs text-amber-950">
            {diagnostics.issues.map((issue, idx) => (
              <div key={idx} className="flex items-start gap-2">
                <AlertTriangle className={`mt-0.5 h-4 w-4 shrink-0 ${issue.severity === 'error' ? 'text-rose-600' : 'text-amber-600'}`} />
                <div>
                  <p className="font-extrabold">{issue.title}</p>
                  <p className="text-[11px] text-amber-900">{issue.detail}</p>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="border-b border-slate-200 bg-slate-50 px-5 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-extrabold text-slate-800">Diagnóstico de conexión y JSON crudo</p>
              <p className="text-[11px] text-slate-500">GetProbesConfiguration / ProbeGetMeasurements · sin credenciales</p>
            </div>
            <div className="flex gap-2">
              <input value={rawProbeId} onChange={(e) => setRawProbeId(e.target.value.replace(/\D/g, '').slice(0, 2))} placeholder="ID sonda" className="w-24 rounded border border-slate-300 px-2 py-1 text-xs" aria-label="ID de sonda" />
              <button type="button" onClick={() => void loadRawDiagnostics()} disabled={loadingRawDiagnostics} className="rounded bg-slate-800 px-2.5 py-1 text-xs font-bold text-white disabled:opacity-50">
                {loadingRawDiagnostics ? 'Consultando…' : 'Forzar actualización'}
              </button>
            </div>
          </div>
          {rawDiagnostics && <>
            <p className={`mt-2 text-xs font-bold ${rawDiagnostics.connected ? 'text-emerald-700' : 'text-rose-700'}`}>{rawDiagnostics.connected ? 'Conexión PTS-2 disponible' : 'No se pudo conectar al PTS-2'}</p>
            {rawDiagnostics.errors.length > 0 && <p className="mt-1 text-xs text-amber-700">{rawDiagnostics.errors.map((e) => e.message).join(' · ')}</p>}
            <pre className="mt-2 max-h-56 overflow-auto rounded bg-slate-950 p-3 text-[10px] leading-relaxed text-slate-100">{JSON.stringify({ configuration: rawDiagnostics.configuration, measurements: rawDiagnostics.measurements, selected_probe: rawDiagnostics.probe }, null, 2)}</pre>
            {Array.isArray((rawDiagnostics.configuration as { Probes?: unknown[] } | null)?.Probes) && (
              <div className="mt-3 rounded-lg border border-blue-200 bg-blue-50 p-3">
                <p className="text-xs font-extrabold text-blue-950">Asistente de asociación</p>
                <p className="mb-2 text-[11px] text-blue-900">Detectadas {(rawDiagnostics.configuration as { Probes: unknown[] }).Probes.length} sondas. Tanques locales 1–3: altura máxima 3500 mm. Selecciona una, valida su lectura y confirma para guardar el mapeo local.</p>
                <div className="flex flex-wrap gap-2">
                  <select value={assistantProbe ?? ''} onChange={e => { setAssistantProbe(e.target.value ? Number(e.target.value) : null); setAssistantConfirmed(false); }} className="rounded border px-2 py-1 text-xs">
                    <option value="">Sonda…</option>
                    {(rawDiagnostics.configuration as { Probes: Array<{ Id?: number; Status?: string }> }).Probes.map((p, i) => <option key={i} value={p.Id}>{`Sonda ${p.Id ?? '?'}`}{p.Status ? ` · ${p.Status}` : ''}</option>)}
                  </select>
                  <select value={assistantTank} onChange={e => { setAssistantTank(e.target.value); setAssistantConfirmed(false); }} className="rounded border px-2 py-1 text-xs">
                    <option value="">Tanque existente…</option>
                    {tanks.map(t => <option key={t.id} value={tankDbId(t.id)}>{t.name} · {fuelTypeTranslations[t.fuelType] || t.fuelType}</option>)}
                  </select>
                  <button type="button" disabled={!assistantProbe || !assistantTank} onClick={async () => { const res = await api.getTankDiagnostics(assistantProbe!); if (res.ok && res.data?.probe) { setRawDiagnostics(res.data); setAssistantConfirmed(true); setAssistantNotice('Lectura de la sonda validada. Confirma para guardar.'); } else { setAssistantConfirmed(false); setAssistantNotice('No se recibió una lectura válida para esa sonda.'); } }} className="rounded bg-blue-700 px-2.5 py-1 text-xs font-bold text-white disabled:opacity-40">Validar lectura</button>
                  <button type="button" disabled={!assistantConfirmed} onClick={async () => { const t = tanks.find(x => tankDbId(x.id) === Number(assistantTank)); const res = await api.saveTankProbeMapping(Number(assistantTank), Number(assistantProbe), t?.fuelType); setAssistantNotice(res.ok ? 'Mapeo local guardado.' : (res.error || 'No se pudo guardar')); }} className="rounded bg-emerald-700 px-2.5 py-1 text-xs font-bold text-white disabled:opacity-40">Confirmar y guardar</button>
                </div>
                {assistantNotice && <p className="mt-2 text-[11px] font-bold text-blue-900">{assistantNotice}</p>}
                <p className="mt-2 text-[10px] text-blue-800">El asistente no modifica el PTS-2: jsonPTS no expone aquí un comando de escritura de asociación; solo guarda el mapeo en GasNova.</p>
              </div>
            )}
          </>}
        </div>

        {/* 2 Tabs */}
        <div className="border-b border-slate-200 bg-slate-50/80 px-3 pt-3 sm:px-4">
          <div className="flex gap-2 overflow-x-auto pb-3" role="tablist" aria-label="Secciones de inventario de tanques">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'status'}
              onClick={() => setActiveTab('status')}
              className={`group min-w-[200px] flex-1 rounded-xl border px-3.5 py-2.5 text-left transition-all cursor-pointer sm:flex-none sm:min-w-[220px] ${
                activeTab === 'status'
                  ? 'border-[#1b365d] bg-[#1b365d] text-white shadow-md'
                  : 'border-slate-200 bg-white text-slate-600 hover:border-blue-300 hover:bg-blue-50/60'
              }`}
            >
              <div className="flex items-center gap-2">
                <Database className={`h-4 w-4 ${activeTab === 'status' ? 'text-blue-200' : 'text-slate-400'}`} />
                <span className="text-xs font-extrabold">Estado Actual</span>
                <span className={`ml-auto rounded-full px-1.5 py-0.5 font-mono text-[10px] font-bold ${activeTab === 'status' ? 'bg-white/15 text-blue-100' : 'bg-slate-100 text-slate-600'}`}>
                  {tanks.length} tanques
                </span>
              </div>
              <p className={`mt-1 pl-6 text-[9px] ${activeTab === 'status' ? 'text-blue-100/80' : 'text-slate-400'}`}>
                Niveles, sondas ATG y entregas
              </p>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'history'}
              onClick={() => setActiveTab('history')}
              className={`group min-w-[200px] flex-1 rounded-xl border px-3.5 py-2.5 text-left transition-all cursor-pointer sm:flex-none sm:min-w-[235px] ${
                activeTab === 'history'
                  ? 'border-[#1b365d] bg-[#1b365d] text-white shadow-md'
                  : 'border-slate-200 bg-white text-slate-600 hover:border-blue-300 hover:bg-blue-50/60'
              }`}
            >
              <div className="flex items-center gap-2">
                <History className={`h-4 w-4 ${activeTab === 'history' ? 'text-blue-200' : 'text-slate-400'}`} />
                <span className="text-xs font-extrabold">Historial y Movimientos</span>
                <span className={`ml-auto rounded-full px-1.5 py-0.5 font-mono text-[10px] font-bold ${activeTab === 'history' ? 'bg-white/15 text-blue-100' : 'bg-slate-100 text-slate-600'}`}>
                  {movements.length}
                </span>
              </div>
              <p className={`mt-1 pl-6 text-[9px] ${activeTab === 'history' ? 'text-blue-100/80' : 'text-slate-400'}`}>
                Mermas, ajustes, vara y telemedidor
              </p>
            </button>
          </div>
        </div>
      </div>

      {/* ── TAB 1: Estado Actual ─────────────────────────────────────────── */}
      {activeTab === 'status' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="col-span-1 space-y-6 lg:col-span-9">
            <div className="rounded-xl border border-neutral-300 bg-white p-6 shadow" id="fuel-tanks-visualizer-card">
              <div className="mb-5 flex flex-col gap-3 border-b border-neutral-200 pb-3 sm:flex-row sm:items-center sm:justify-between">
                <h3 className="flex items-center gap-2 font-sans text-base font-bold text-slate-800">
                  <Database className="h-4 w-4 text-[#355e9e]" />
                  Nivel Actual por Tanque
                </h3>
                {setTanks && isSimulating && (
                  <button
                    type="button"
                    onClick={() => {
                      setTanks((prev) =>
                        prev.map((t) =>
                          t.id === 'T-02' ? { ...t, currentLevel: 1200, status: 'Low Level Alert' } : t,
                        ),
                      );
                    }}
                    className="flex cursor-pointer items-center gap-1.5 self-start rounded bg-amber-600 px-3 py-1.5 text-xs font-bold text-white shadow-sm hover:bg-amber-700 sm:self-auto"
                  >
                    <AlertOctagon className="h-3.5 w-3.5" />
                    Simular Tanque Bajo
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
                {tanks.map((tank) => {
                  const dbId = tankDbId(tank.id);
                  const info = summaryByTankId[dbId];
                  const probeSt = info?.probe_status || tank.probeStatus || 'Unknown';
                  const volSrc = info?.volume_source || tank.volumeSource || 'none';
                  const pct = tank.maxCapacity > 0 ? Math.min(100, Math.round((tank.currentLevel / tank.maxCapacity) * 100)) : 0;
                  const colorConfig = getTankColorClasses(tank.fuelType);
                  const isOffline = probeSt === 'Offline' || probeSt === 'Error';

                  return (
                    <div
                      key={tank.id}
                      id={`visual-tank-block-${tank.id}`}
                      className={`flex flex-col items-center rounded-xl border p-4 ${
                        isOffline ? 'border-amber-200 bg-amber-50/40' : 'border-neutral-200 bg-slate-50'
                      }`}
                    >
                      <div className="mb-2 text-center">
                        <p className="font-sans text-sm font-bold text-slate-800">{tank.name}</p>
                        <span className="text-xs font-medium text-slate-500">
                          {fuelTypeTranslations[tank.fuelType] || tank.fuelType}
                        </span>
                      </div>

                      <span
                        className={`mb-3 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                          probeSt === 'Online'
                            ? 'bg-emerald-100 text-emerald-800'
                            : isOffline
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-slate-200 text-slate-700'
                        }`}
                      >
                        {probeSt === 'Online' ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
                        {probeSt === 'Online' ? 'Sonda Online' : isOffline ? 'Sonda Offline' : 'Sin telemetría'}
                      </span>

                      <div className="relative flex h-32 w-full max-w-[220px] flex-col justify-end overflow-hidden rounded-2xl border-4 border-neutral-400 bg-neutral-200 shadow-inner">
                        <div className="pointer-events-none absolute inset-0 z-10 flex flex-col justify-between p-2 font-mono text-[9px] font-bold text-neutral-500">
                          <span className="text-right">100% —</span>
                          <span className="text-right">75% —</span>
                          <span className="text-right">50% —</span>
                          <span className="text-right">25% —</span>
                          <span className="text-right">0% —</span>
                        </div>

                        <div
                          className={`relative w-full rounded-b-xl bg-gradient-to-t ${colorConfig.gradient} transition-all duration-1000`}
                          style={{ height: `${pct}%` }}
                        >
                          <div className="absolute left-0 right-0 top-0 h-2 animate-pulse bg-white/20" />
                        </div>

                        <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center text-center font-mono text-white drop-shadow-[0_2px_4px_rgba(0,0,0,0.85)]">
                          <span className="text-sm font-extrabold">
                            {tank.currentLevel.toLocaleString()} {unitShort}
                          </span>
                          <span className="text-xs font-semibold">{pct}%</span>
                        </div>
                      </div>

                      <div className="mt-3 space-y-1 text-center text-[11px] text-slate-600">
                        <p className="font-mono font-bold">
                          Cap.: {tank.maxCapacity.toLocaleString()} {unitShort}
                        </p>
                        <p className="text-[10px] text-slate-500">
                          Fuente: <strong>{SOURCE_LABELS[volSrc] || volSrc}</strong>
                          {info?.probe_port ? ` · ${info.probe_port} #${info.probe_address ?? '-'}` : ''}
                        </p>
                        {info?.temperature_c != null && probeSt === 'Online' && (
                          <p className="font-mono text-[10px] text-slate-500">
                            Temp: {info.temperature_c.toFixed(1)}°C
                            {info.water_volume != null ? ` · Agua: ${toDisplay(info.water_volume).toFixed(1)} ${unitShort}` : ''}
                          </p>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="overflow-hidden rounded-xl border border-neutral-300 bg-white shadow" id="inventory-details-card">
              <div className="bg-[#1b365d] px-5 py-3">
                <h3 className="font-sans text-sm font-bold text-white">Detalles de Sondas y Niveles</h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs" id="inventory-details-table">
                  <thead>
                    <tr className="border-b border-neutral-300 bg-slate-100 font-bold uppercase tracking-wider text-slate-700">
                      <th className="px-4 py-3">Tanque</th>
                      <th className="px-4 py-3">Combustible</th>
                      <th className="px-4 py-3">Sonda / Dirección</th>
                      <th className="px-4 py-3">Última Lectura</th>
                      <th className="px-4 py-3 text-right">Nivel Actual ({unitShort})</th>
                      <th className="px-4 py-3 text-center">Estado Sonda</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-200">
                    {tanks.map((tank) => {
                      const info = summaryByTankId[tankDbId(tank.id)];
                      const probeSt = info?.probe_status || tank.probeStatus || 'Unknown';
                      const lastTs = info?.last_reading_at || tank.lastReadingAt;
                      return (
                        <tr key={tank.id} className="hover:bg-slate-50">
                          <td className="px-4 py-3 font-mono font-bold text-slate-700">{tank.id} · {tank.name}</td>
                          <td className="px-4 py-3 font-semibold text-slate-900">
                            {fuelTypeTranslations[tank.fuelType] || tank.fuelType}
                          </td>
                          <td className="px-4 py-3 font-mono text-[11px] text-slate-600">
                            {info?.probe_port ? `${info.probe_port} · Dir. ${info.probe_address ?? '-'}` : 'No configurada'}
                          </td>
                          <td className="px-4 py-3 font-mono text-[11px] text-slate-500">
                            {lastTs ? new Date(lastTs).toLocaleString() : 'Sin registro'}
                          </td>
                          <td className="px-4 py-3 text-right font-mono font-bold text-slate-900">
                            {tank.currentLevel.toLocaleString()} {unitShort}
                          </td>
                          <td className="px-4 py-3 text-center">
                            <span
                              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                                probeSt === 'Online'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : probeSt === 'Offline' || probeSt === 'Error'
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-slate-200 text-slate-700'
                              }`}
                            >
                              {probeSt === 'Online' ? <CheckCircle2 className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
                              {probeSt}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          <div className="col-span-1 space-y-4 lg:col-span-3">
            <div className="space-y-4 rounded-xl border border-slate-800 bg-[#191c1e] p-5 text-white" id="inventory-refill-panel">
              <div className="border-b border-slate-800 pb-3">
                <h3 className="flex items-center gap-2 text-sm font-bold uppercase tracking-wider">
                  <ArrowDownCircle className="h-4 w-4 text-[#4CAF50]" />
                  Registrar Entrega de Cisterna
                </h3>
                <p className="mt-1 text-[11px] text-[#87a0cd]">
                  Registra la descarga de pipa y genera el movimiento en el historial.
                </p>
              </div>
              <form onSubmit={handleRefillSubmit} className="space-y-3" id="tank-refill-form">
                <select
                  value={selectedTankId}
                  onChange={(e) => setSelectedTankId(e.target.value)}
                  className="w-full rounded border border-[#355e9e] bg-[#1b365d]/60 p-2 text-xs text-white focus:outline-none"
                >
                  {tanks.map((t) => (
                    <option key={t.id} value={t.id} className="bg-[#002046]">
                      {t.name} ({fuelTypeTranslations[t.fuelType] || t.fuelType})
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  step="100"
                  required
                  value={refillAmount}
                  onChange={(e) => setRefillAmount(e.target.value)}
                  placeholder={`Cantidad (${unitShort})`}
                  className="w-full rounded border border-[#355e9e] bg-[#1b365d]/30 px-3 py-2 font-mono text-sm text-white focus:outline-none"
                />
                <button
                  type="submit"
                  id="refill-tank-button"
                  className="w-full cursor-pointer rounded border border-green-700 bg-[#2E7D32] py-2.5 text-xs font-bold text-white shadow hover:bg-[#2E7D32]/80"
                >
                  Registrar Entrega ({unitShort})
                </button>
              </form>
              {refillSuccess && (
                <div className="rounded border border-emerald-500/30 bg-emerald-950/40 p-2 text-center text-xs font-bold text-[#4CAF50]">
                  ✓ Entrega registrada en BD.
                </div>
              )}
              <div className="space-y-1 rounded-lg border border-[#355e9e]/30 bg-[#1b365d]/25 p-3 text-[10px] text-[#87a0cd]">
                <span className="flex items-center gap-1 font-bold text-white">
                  <ShieldAlert className="h-3.5 w-3.5 text-amber-500" /> Nota:
                </span>
                <p>Confirma conexión a tierra antes de descargar combustible al tanque.</p>
              </div>
            </div>

            {onAddTank && (
              <div className="space-y-3 rounded-xl border border-slate-800 bg-[#191c1e] p-5 text-white shadow-md" id="inventory-add-tank-panel">
                <h3 className="flex items-center gap-2 border-b border-slate-800 pb-2 text-sm font-bold uppercase tracking-wider">
                  <Plus className="h-4 w-4 text-emerald-500" />
                  Nuevo Tanque
                </h3>
                <form onSubmit={handleAddTankSubmit} className="space-y-2.5" id="tank-add-new-form">
                  <input
                    type="text"
                    value={newTankName}
                    onChange={(e) => setNewTankName(e.target.value)}
                    placeholder={`ej. Tanque ${tanks.length + 1}`}
                    className="w-full rounded border border-[#355e9e] bg-[#1b365d]/40 p-2 text-xs text-white placeholder-slate-500"
                  />
                  <select
                    value={newTankFuelType}
                    onChange={(e) => setNewTankFuelType(e.target.value as FuelType)}
                    className="w-full rounded border border-[#355e9e] bg-[#1b365d]/60 p-2 text-xs text-white"
                  >
                    <option value="Regular Unleaded" className="bg-[#002046]">Gasolina Regular</option>
                    <option value="Premium Unleaded" className="bg-[#002046]">Gasolina Premium</option>
                    <option value="Diesel" className="bg-[#002046]">Diesel</option>
                    <option value="LPG" className="bg-[#002046]">GLP</option>
                  </select>
                  <input
                    type="number"
                    step="1000"
                    required
                    value={newTankCapacity}
                    onChange={(e) => setNewTankCapacity(e.target.value)}
                    placeholder={`Capacidad (${unitShort})`}
                    className="w-full rounded border border-[#355e9e] bg-[#1b365d]/30 px-3 py-1.5 font-mono text-xs text-white"
                  />
                  <button type="submit" className="flex w-full cursor-pointer items-center justify-center gap-1 rounded bg-emerald-600 py-2 text-xs font-bold text-white hover:bg-emerald-700">
                    <Plus className="h-3.5 w-3.5" /> Agregar Tanque
                  </button>
                </form>
                {addTankSuccess && (
                  <p className="text-center text-[11px] font-bold text-emerald-400">✓ Tanque agregado.</p>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── TAB 2: Historial y Movimientos ───────────────────────────────── */}
      {activeTab === 'history' && (
        <div className="space-y-5">
          {/* Registrar movimiento / medición manual */}
          <form
            onSubmit={handleMovementSubmit}
            className="space-y-4 rounded-xl border border-neutral-300 bg-white p-5 shadow-sm"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
              <h3 className="flex items-center gap-2 text-sm font-extrabold text-slate-900">
                <Ruler className="h-4 w-4 text-[#355e9e]" />
                Registrar Movimiento, Merma, Ajuste o Medición Manual
              </h3>
              <span className="font-mono text-[11px] text-slate-500">Unidades en {unitShort}</span>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
              <div>
                <label className="mb-1 block text-[10px] font-bold uppercase text-slate-500">Tanque</label>
                <select
                  value={movFormTankId}
                  onChange={(e) => setMovFormTankId(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-bold text-slate-800"
                >
                  {tanks.map((t) => {
                    const id = tankDbId(t.id);
                    return (
                      <option key={t.id} value={id}>
                        {t.name} ({fuelTypeTranslations[t.fuelType] || t.fuelType})
                      </option>
                    );
                  })}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[10px] font-bold uppercase text-slate-500">Tipo de movimiento</label>
                <select
                  value={movFormType}
                  onChange={(e) => setMovFormType(e.target.value as TankMovementType)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs font-bold text-slate-800"
                >
                  <option value="manual_measurement">Medición Manual (Vara)</option>
                  <option value="shrinkage">Merma (pérdida / evaporación)</option>
                  <option value="adjustment">Ajuste / Reajuste (+ o -)</option>
                  <option value="recalibration">Recalibración de aforo</option>
                  <option value="delivery">Entrega de Cisterna</option>
                  <option value="atg_reading">Lectura Telemedidor ATG</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[10px] font-bold uppercase text-slate-500">
                  {movFormType === 'manual_measurement' || movFormType === 'recalibration' || movFormType === 'atg_reading'
                    ? `Volumen medido (${unitShort})`
                    : movFormType === 'shrinkage'
                      ? `Merma (${unitShort})`
                      : movFormType === 'delivery'
                        ? `Ingreso (${unitShort})`
                        : `Diferencia (+ / - ${unitShort})`}
                </label>
                <input
                  type="number"
                  step="any"
                  required
                  value={movFormVolume}
                  onChange={(e) => setMovFormVolume(e.target.value)}
                  placeholder={movFormType === 'adjustment' ? 'ej. -50 o +120' : 'ej. 28000'}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs font-bold focus:border-[#355e9e] focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-[10px] font-bold uppercase text-slate-500">Referencia (opcional)</label>
                <input
                  value={movFormRef}
                  onChange={(e) => setMovFormRef(e.target.value)}
                  placeholder="Boleta / Vara / Orden"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#355e9e] focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
              <input
                type="number"
                step="any"
                value={movFormHeightMm}
                onChange={(e) => setMovFormHeightMm(e.target.value)}
                placeholder="Altura producto (mm, opc.)"
                className="rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs focus:outline-none"
              />
              <input
                type="number"
                step="any"
                value={movFormWaterMm}
                onChange={(e) => setMovFormWaterMm(e.target.value)}
                placeholder="Altura agua (mm, opc.)"
                className="rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs focus:outline-none"
              />
              <input
                type="number"
                step="any"
                value={movFormTempC}
                onChange={(e) => setMovFormTempC(e.target.value)}
                placeholder="Temperatura °C (opc.)"
                className="rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs focus:outline-none"
              />
              <input
                value={movFormNotes}
                onChange={(e) => setMovFormNotes(e.target.value)}
                placeholder="Motivo / observaciones..."
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              {movFormNotice ? (
                <span className={`text-xs font-bold ${movFormNotice.type === 'ok' ? 'text-emerald-700' : 'text-rose-700'}`}>
                  {movFormNotice.text}
                </span>
              ) : (
                <span />
              )}
              <button
                type="submit"
                disabled={movFormSaving}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#1b365d] px-4 py-2 text-xs font-bold text-white shadow hover:bg-[#2a4f8f] disabled:opacity-60"
              >
                <ClipboardList className="h-3.5 w-3.5" />
                {movFormSaving ? 'Guardando...' : 'Registrar Movimiento'}
              </button>
            </div>
          </form>

          {/* Filtros e historial unificado */}
          <div className="overflow-hidden rounded-xl border border-neutral-300 bg-white shadow-sm">
            <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 bg-slate-50 px-5 py-3.5">
              <div className="relative min-w-[200px] flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  value={movSearch}
                  onChange={(e) => setMovSearch(e.target.value)}
                  placeholder="Buscar por nota, referencia u operador..."
                  className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-8 pr-3 text-xs focus:outline-none"
                />
              </div>
              <select
                value={movTankFilter}
                onChange={(e) => setMovTankFilter(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700"
              >
                <option value="all">Todos los tanques</option>
                {tanks.map((t) => (
                  <option key={t.id} value={String(tankDbId(t.id))}>
                    {t.name}
                  </option>
                ))}
              </select>
              <select
                value={movTypeFilter}
                onChange={(e) => setMovTypeFilter(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700"
              >
                <option value="all">Todos los tipos</option>
                <option value="manual_measurement">Medición Manual</option>
                <option value="atg_reading">Telemedidor ATG</option>
                <option value="shrinkage">Mermas</option>
                <option value="adjustment">Ajustes / Reajustes</option>
                <option value="delivery">Entregas</option>
                <option value="recalibration">Recalibración</option>
              </select>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-100 font-bold uppercase tracking-wider text-slate-600">
                    <th className="px-4 py-3">Fecha / Hora</th>
                    <th className="px-4 py-3">Tanque</th>
                    <th className="px-4 py-3">Tipo</th>
                    <th className="px-4 py-3">Origen</th>
                    <th className="px-4 py-3 text-right">Anterior ({unitShort})</th>
                    <th className="px-4 py-3 text-right">Variación ({unitShort})</th>
                    <th className="px-4 py-3 text-right">Nuevo ({unitShort})</th>
                    <th className="px-4 py-3">Altura / Temp.</th>
                    <th className="px-4 py-3">Detalle / Operador</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {loadingMovements && movements.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="px-4 py-8 text-center text-slate-400">
                        Cargando historial de tanques...
                      </td>
                    </tr>
                  ) : filteredMovements.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="px-4 py-8 text-center text-slate-400">
                        No hay movimientos que coincidan con los filtros.
                      </td>
                    </tr>
                  ) : (
                    filteredMovements.map((m) => {
                      const meta = MOVEMENT_TYPE_META[m.movement_type] || { label: m.movement_type, cls: 'bg-slate-100 text-slate-700' };
                      const tankName = summaryByTankId[m.tank_id]?.name || `Tanque ${m.tank_id}`;
                      return (
                        <tr key={m.id} className="hover:bg-slate-50">
                          <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[11px] text-slate-500">
                            {m.created_at ? new Date(m.created_at).toLocaleString() : '—'}
                          </td>
                          <td className="px-4 py-2.5 font-bold text-slate-800">{tankName}</td>
                          <td className="px-4 py-2.5">
                            <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${meta.cls}`}>{meta.label}</span>
                          </td>
                          <td className="px-4 py-2.5 text-slate-600">{SOURCE_LABELS[m.source] || m.source}</td>
                          <td className="px-4 py-2.5 text-right font-mono text-slate-600">
                            {m.previous_volume !== null ? toDisplay(m.previous_volume).toFixed(1) : '—'}
                          </td>
                          <td
                            className={`px-4 py-2.5 text-right font-mono font-bold ${
                              m.delta_volume > 0
                                ? 'text-emerald-700'
                                : m.delta_volume < 0
                                  ? 'text-rose-700'
                                  : 'text-slate-400'
                            }`}
                          >
                            {m.delta_volume !== 0
                              ? `${m.delta_volume > 0 ? '+' : ''}${toDisplay(m.delta_volume).toFixed(1)}`
                              : '—'}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono font-bold text-slate-900">
                            {m.new_volume !== null ? toDisplay(m.new_volume).toFixed(1) : '—'}
                          </td>
                          <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[11px] text-slate-600">
                            {[
                              m.product_height_mm !== null ? `${m.product_height_mm} mm` : '',
                              m.temperature_c !== null ? `${m.temperature_c}°C` : '',
                            ]
                              .filter(Boolean)
                              .join(' · ') || '—'}
                          </td>
                          <td className="px-4 py-2.5 text-slate-600">
                            <p className="truncate max-w-[240px]">{m.notes || m.reference || '—'}</p>
                            {m.operator_name && <p className="text-[10px] text-slate-400">{m.operator_name}</p>}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
