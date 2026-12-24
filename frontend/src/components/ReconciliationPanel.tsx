import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock3,
  Database,
  FileSearch,
  Gauge,
  Loader2,
  Play,
  RefreshCw,
  Save,
  ShieldCheck,
} from 'lucide-react';
import { apiFetch } from '../api/client';
import { MAX_DISPENSER_COUNT } from '../config';

export const RECONCILIATION_CONFIG_UPDATED_EVENT = 'gasnova-reconciliation-config-updated';

type ReconciliationMode = 'automatic' | 'manual';
type ReconciliationConfig = {
  mode: ReconciliationMode;
  interval_minutes: number;
  lookback_hours: number;
  last_run_at: string | null;
  last_summary: {
    ran?: boolean;
    ok?: boolean;
    at?: string;
    total_proposals?: number;
    actionable?: number;
    applied?: number;
    error?: string | null;
  } | null;
};

type Proposal = {
  id: string;
  source: string;
  reason: string;
  actionable: boolean;
  before: Record<string, unknown> | null;
  proposed: Record<string, unknown>;
};
type Preview = { id: string; proposals: Proposal[] };

export default function ReconciliationPanel() {
  const [controller, setController] = useState('configured-controller');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [pump, setPump] = useState(1);
  const [unit, setUnit] = useState('L');
  const [units, setUnits] = useState<{ pump_id: number; native_unit: string }[]>([]);
  const [events, setEvents] = useState<Record<string, unknown>[]>([]);
  const [mode, setMode] = useState<ReconciliationMode>('automatic');
  const [intervalMinutes, setIntervalMinutes] = useState<number>(15);
  const [lookbackHours, setLookbackHours] = useState<number>(24);
  const [recConfig, setRecConfig] = useState<ReconciliationConfig | null>(null);

  const loadConfig = async () => {
    const res = await apiFetch<ReconciliationConfig>('/sync/reconciliation/config');
    if (res.ok && res.data) {
      setRecConfig(res.data);
      setMode(res.data.mode === 'manual' ? 'manual' : 'automatic');
      setIntervalMinutes(res.data.interval_minutes || 15);
      setLookbackHours(res.data.lookback_hours || 24);
    }
  };

  useEffect(() => {
    void loadConfig();
    void (async () => {
      const unitResponse = await apiFetch<typeof units>('/configuration/device-units');
      if (unitResponse.ok) setUnits(unitResponse.data || []);
      const eventResponse = await apiFetch<typeof events>('/sync/reconciliation/events');
      if (eventResponse.ok) setEvents(eventResponse.data || []);
    })();
  }, []);

  const saveModeConfig = () => execute(async () => {
    const res = await apiFetch<ReconciliationConfig>('/sync/reconciliation/config', {
      method: 'PUT',
      body: JSON.stringify({
        mode,
        interval_minutes: intervalMinutes,
        lookback_hours: lookbackHours,
      }),
    });
    if (!res.ok || !res.data) throw new Error(res.error || 'No se pudo guardar el modo de conciliación');
    setRecConfig(res.data);
    setMode(res.data.mode);
    window.dispatchEvent(new CustomEvent(RECONCILIATION_CONFIG_UPDATED_EVENT, { detail: res.data }));
    setMessage(
      res.data.mode === 'automatic'
        ? `Conciliación automática activada (cada ${res.data.interval_minutes} min, ventana ${res.data.lookback_hours} h).`
        : 'Conciliación manual activada. Solo se ejecutará cuando apliques una vista previa.',
    );
  });

  const runAutoNow = () => execute(async () => {
    const res = await apiFetch<NonNullable<ReconciliationConfig['last_summary']>>('/sync/reconciliation/run-auto', {
      method: 'POST',
    });
    if (!res.ok || !res.data) throw new Error(res.error || 'No se pudo ejecutar la conciliación');
    await loadConfig();
    await consultPending();
    if (res.data.ok === false) {
      setMessage(`Error en conciliación: ${res.data.error || 'sin conexión con el controlador'}`);
    } else {
      setMessage(
        `Conciliación completada: ${res.data.total_proposals ?? 0} propuestas encontradas, ${res.data.applied ?? 0} aplicadas.`,
      );
    }
  });

  const execute = async (operation: () => Promise<void>) => {
    setBusy(true);
    setMessage('');
    try {
      await operation();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const loadPreview = () => execute(async () => {
    const response = await apiFetch<Preview>('/sync/reconciliation/preview', {
      method: 'POST',
      body: JSON.stringify({
        controller_id: controller.trim(),
        date_time_start: start,
        date_time_end: end,
      }),
    });
    if (!response.ok || !response.data) {
      throw new Error(response.error || 'No se pudo generar la vista previa');
    }
    setPreview(response.data);
    setSelected([]);
    setMessage('Vista previa generada. No se modificó ninguna venta.');
  });

  const apply = () => execute(async () => {
    if (!preview) return;
    const response = await apiFetch(`/sync/reconciliation/${preview.id}/apply`, {
      method: 'POST',
      body: JSON.stringify({ proposal_ids: selected }),
    });
    if (!response.ok) throw new Error(response.error);
    setMessage('Selección aplicada. Los históricos conservan el cierre original; revise pago y turno antes de cobrar.');
    setPreview(null);
    setSelected([]);
  });

  const consultPending = () => execute(async () => {
    const unitResponse = await apiFetch<typeof units>('/configuration/device-units');
    if (!unitResponse.ok) throw new Error(unitResponse.error);
    setUnits(unitResponse.data || []);
    const eventResponse = await apiFetch<typeof events>('/sync/reconciliation/events');
    if (!eventResponse.ok) throw new Error(eventResponse.error);
    setEvents(eventResponse.data || []);
    setMessage('Unidades y pendientes actualizados.');
  });

  const actionable = preview?.proposals.filter(item => item.actionable).length || 0;

  return (
    <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-col gap-4 border-b border-slate-200 bg-gradient-to-r from-slate-950 to-[#173e70] px-5 py-5 text-white lg:flex-row lg:items-center lg:justify-between">
        <div>
          <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.18em] text-blue-200">
            <ShieldCheck className="h-4 w-4" />
            Integridad de operación
          </div>
          <h2 className="mt-1 text-xl font-extrabold tracking-tight">Datos y conciliación</h2>
          <p className="mt-1 max-w-2xl text-xs leading-relaxed text-slate-300">
            Confirme las unidades físicas y revise diferencias históricas antes de aplicarlas. Ninguna vista previa modifica ventas.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex">
          <div className={`rounded-xl border px-3 py-2 ${mode === 'automatic' ? 'border-emerald-300/30 bg-emerald-400/15' : 'border-slate-300/20 bg-white/10'}`}>
            <p className="text-[9px] font-bold uppercase tracking-wider text-slate-300">Modo actual</p>
            <p className="mt-0.5 text-sm font-extrabold">{mode === 'automatic' ? 'Automática' : 'Manual'}</p>
          </div>
          <div className="rounded-xl border border-white/10 bg-white/5 px-3 py-2">
            <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400">Unidades registradas</p>
            <p className="mt-0.5 font-mono text-lg font-bold">{units.length}</p>
          </div>
          <div className="rounded-xl border border-amber-300/20 bg-amber-400/10 px-3 py-2">
            <p className="text-[9px] font-bold uppercase tracking-wider text-amber-200/70">Pendientes</p>
            <p className="mt-0.5 font-mono text-lg font-bold text-amber-200">{events.length}</p>
          </div>
        </div>
      </div>

      <div className="space-y-5 p-4 sm:p-5">
        <article className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-extrabold text-slate-800">0. Modo de conciliación</h3>
              <p className="mt-0.5 text-[11px] text-slate-500">
                Por defecto está en <strong>Automática</strong>. Cambia a <strong>Manual</strong> si prefieres revisar y aplicar cada vista previa antes de conciliar.
              </p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={runAutoNow}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3 py-2 text-[11px] font-bold text-emerald-700 hover:bg-emerald-50 disabled:opacity-50 cursor-pointer"
              >
                <Play className="h-3.5 w-3.5" />
                Ejecutar ahora
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={saveModeConfig}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#1b365d] px-3.5 py-2 text-[11px] font-bold text-white hover:bg-[#284a7d] disabled:opacity-50 cursor-pointer"
              >
                <Save className="h-3.5 w-3.5" />
                Guardar modo
              </button>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
            <button
              type="button"
              onClick={() => setMode('automatic')}
              className={`rounded-xl border-2 p-3 text-left transition cursor-pointer ${
                mode === 'automatic'
                  ? 'border-emerald-500 bg-emerald-50'
                  : 'border-slate-200 bg-white hover:border-slate-300'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-extrabold text-slate-800">Automática (Por defecto)</span>
                {mode === 'automatic' && <span className="rounded-full bg-emerald-600 px-2 py-0.5 text-[9px] font-bold text-white">Activa</span>}
              </div>
              <p className="mt-1 text-[11px] text-slate-600">
                El sistema revisa y concilia automáticamente contra el PTS-2 según el intervalo configurado, sin sobrescribir ventas ya cerradas.
              </p>
            </button>

            <button
              type="button"
              onClick={() => setMode('manual')}
              className={`rounded-xl border-2 p-3 text-left transition cursor-pointer ${
                mode === 'manual'
                  ? 'border-[#1b365d] bg-blue-50'
                  : 'border-slate-200 bg-white hover:border-slate-300'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-extrabold text-slate-800">Manual</span>
                {mode === 'manual' && <span className="rounded-full bg-[#1b365d] px-2 py-0.5 text-[9px] font-bold text-white">Activa</span>}
              </div>
              <p className="mt-1 text-[11px] text-slate-600">
                Solo concilia cuando un administrador genera la vista previa y aplica las propuestas seleccionadas abajo.
              </p>
            </button>
          </div>

          {mode === 'automatic' && (
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label className="space-y-1">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Intervalo (min)</span>
                <input
                  type="number"
                  min={1}
                  max={1440}
                  value={intervalMinutes}
                  onChange={e => setIntervalMinutes(Math.max(1, Number(e.target.value) || 15))}
                  className="h-9 w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-xs font-bold text-slate-800"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Ventana (horas)</span>
                <input
                  type="number"
                  min={1}
                  max={168}
                  value={lookbackHours}
                  onChange={e => setLookbackHours(Math.max(1, Number(e.target.value) || 24))}
                  className="h-9 w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-xs font-bold text-slate-800"
                />
              </label>
              <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                <span className="block text-[9px] font-bold uppercase tracking-wider text-slate-400">Última ejecución</span>
                <span className="mt-0.5 block font-mono text-[11px] text-slate-700">
                  {recConfig?.last_run_at ? recConfig.last_run_at.replace('T', ' ').slice(0, 19) : 'Pendiente'}
                </span>
                {recConfig?.last_summary && (
                  <span className={`block text-[10px] ${recConfig.last_summary.ok === false ? 'text-rose-600' : 'text-emerald-700'}`}>
                    {recConfig.last_summary.ok === false
                      ? `Error: ${recConfig.last_summary.error}`
                      : `${recConfig.last_summary.applied ?? 0} aplicada(s) de ${recConfig.last_summary.total_proposals ?? 0}`}
                  </span>
                )}
              </div>
            </div>
          )}
        </article>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <article className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
            <div className="flex items-start gap-3">
              <div className="rounded-lg border border-blue-200 bg-blue-50 p-2 text-blue-700">
                <Gauge className="h-4 w-4" />
              </div>
              <div>
                <h3 className="text-sm font-extrabold text-slate-800">1. Unidad nativa por cara</h3>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                  Define si el controlador entrega litros o galones. Afecta únicamente datos nuevos.
                </p>
              </div>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-[100px_1fr_auto]">
              <label className="space-y-1">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Cara</span>
                <input
                  aria-label="Cara"
                  type="number"
                  min={1}
                  max={MAX_DISPENSER_COUNT}
                  value={pump}
                  onChange={e => setPump(Number(e.target.value))}
                  className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-sm font-bold text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Unidad nativa</span>
                <select
                  aria-label="Unidad nativa"
                  value={unit}
                  onChange={e => setUnit(e.target.value)}
                  className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                >
                  <option value="L">Litros (L)</option>
                  <option value="galUS">Galones estadounidenses</option>
                </select>
              </label>
              <button
                disabled={busy}
                onClick={() => execute(async () => {
                  const response = await apiFetch(`/configuration/device-units/${pump}`, {
                    method: 'PUT',
                    body: JSON.stringify({ native_unit: unit }),
                  });
                  if (!response.ok) throw new Error(response.error);
                  setMessage(`Cara ${pump}: unidad confirmada como ${unit === 'L' ? 'litros' : 'galones'}.`);
                  await consultPending();
                })}
                className="mt-auto inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-[#1b365d] px-4 text-xs font-bold text-white transition hover:bg-[#284a7d] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                Confirmar
              </button>
            </div>
          </article>

          <article className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-amber-700">
                  <Database className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="text-sm font-extrabold text-slate-800">Estado de pendientes</h3>
                  <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                    Cargue las unidades confirmadas y eventos que requieren revisión.
                  </p>
                </div>
              </div>
              <button
                disabled={busy}
                onClick={consultPending}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-[11px] font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
                Actualizar
              </button>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-2">
              <div className="rounded-lg border border-slate-200 bg-white p-3">
                <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400">Unidades</p>
                <p className="mt-1 text-sm font-bold text-slate-800">
                  {units.length ? `${units.length} caras configuradas` : 'Sin consultar'}
                </p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-white p-3">
                <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400">Eventos</p>
                <p className={`mt-1 text-sm font-bold ${events.length ? 'text-amber-700' : 'text-slate-800'}`}>
                  {events.length ? `${events.length} por revisar` : 'Sin pendientes'}
                </p>
              </div>
            </div>

            {units.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {units.map(item => (
                  <span key={item.pump_id} className="rounded-full border border-slate-200 bg-white px-2 py-1 font-mono text-[10px] text-slate-600">
                    Cara {item.pump_id}: <strong>{item.native_unit}</strong>
                  </span>
                ))}
              </div>
            )}
          </article>
        </div>

        <article className="rounded-xl border border-slate-200">
          <div className="flex items-start gap-3 border-b border-slate-200 bg-slate-50 px-4 py-4">
            <div className="rounded-lg border border-violet-200 bg-violet-50 p-2 text-violet-700">
              <FileSearch className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-slate-800">2. Conciliación histórica</h3>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                Seleccione un controlador y rango. La vista previa identifica qué registros pueden corregirse.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 p-4 md:grid-cols-2 xl:grid-cols-[minmax(180px,1fr)_minmax(220px,1fr)_minmax(220px,1fr)_auto]">
            <label className="space-y-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Controlador</span>
              <input
                aria-label="Controlador"
                value={controller}
                onChange={e => setController(e.target.value)}
                className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 font-mono text-xs text-slate-800 outline-none focus:border-violet-500 focus:ring-2 focus:ring-violet-100"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Inicio</span>
              <input
                aria-label="Inicio"
                type="datetime-local"
                step="1"
                value={start}
                onChange={e => setStart(e.target.value)}
                className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-800 outline-none focus:border-violet-500 focus:ring-2 focus:ring-violet-100"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Fin</span>
              <input
                aria-label="Fin"
                type="datetime-local"
                step="1"
                value={end}
                onChange={e => setEnd(e.target.value)}
                className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-800 outline-none focus:border-violet-500 focus:ring-2 focus:ring-violet-100"
              />
            </label>
            <button
              disabled={busy || !controller.trim() || !start || !end}
              onClick={loadPreview}
              className="mt-auto inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-violet-700 px-4 text-xs font-bold text-white transition hover:bg-violet-600 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileSearch className="h-3.5 w-3.5" />}
              Generar vista previa
            </button>
          </div>

          {!preview && (
            <div className="flex flex-col items-center justify-center border-t border-dashed border-slate-200 px-4 py-8 text-center">
              <Clock3 className="h-8 w-8 text-slate-300" />
              <p className="mt-2 text-xs font-bold text-slate-600">Sin vista previa generada</p>
              <p className="mt-1 text-[10px] text-slate-400">Complete el rango y revise los cambios antes de aplicarlos.</p>
            </div>
          )}

          {preview && (
            <div className="border-t border-slate-200">
              <div className="flex flex-wrap items-center justify-between gap-3 bg-violet-50/60 px-4 py-3">
                <div>
                  <p className="text-xs font-bold text-violet-900">{preview.proposals.length} propuesta{preview.proposals.length === 1 ? '' : 's'} encontrada{preview.proposals.length === 1 ? '' : 's'}</p>
                  <p className="text-[10px] text-violet-700">{actionable} aplicable{actionable === 1 ? '' : 's'} · {selected.length} seleccionada{selected.length === 1 ? '' : 's'}</p>
                </div>
                {actionable > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelected(preview.proposals.filter(p => p.actionable).map(p => p.id))}
                    className="text-[10px] font-bold text-violet-700 hover:text-violet-900"
                  >
                    Seleccionar todo lo aplicable
                  </button>
                )}
              </div>

              <div className="max-h-[420px] overflow-auto">
                <table className="w-full min-w-[760px] border-collapse text-left">
                  <thead className="sticky top-0 z-10 bg-slate-50 text-[9px] font-bold uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="w-12 px-4 py-3">Aplicar</th>
                      <th className="px-3 py-3">Fuente y motivo</th>
                      <th className="px-3 py-3">Valor actual</th>
                      <th className="px-3 py-3">Cambio propuesto</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.proposals.map(proposal => (
                      <tr key={proposal.id} className={`border-t border-slate-100 align-top ${selected.includes(proposal.id) ? 'bg-violet-50/50' : 'bg-white'}`}>
                        <td className="px-4 py-3">
                          <input
                            aria-label={`Seleccionar ${proposal.id}`}
                            type="checkbox"
                            disabled={!proposal.actionable || busy}
                            checked={selected.includes(proposal.id)}
                            onChange={e => setSelected(ids => e.target.checked ? [...ids, proposal.id] : ids.filter(id => id !== proposal.id))}
                            className="h-4 w-4 accent-violet-700"
                          />
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex items-center gap-2">
                            <span className="rounded-md bg-slate-100 px-2 py-1 text-[9px] font-bold uppercase tracking-wide text-slate-600">{proposal.source}</span>
                            {!proposal.actionable && (
                              <span className="rounded-md bg-slate-100 px-2 py-1 text-[9px] font-bold text-slate-400">Solo lectura</span>
                            )}
                          </div>
                          <p className="mt-2 max-w-sm text-[11px] leading-relaxed text-slate-600">{proposal.reason}</p>
                        </td>
                        <td className="px-3 py-3">
                          <pre className="max-w-xs whitespace-pre-wrap rounded-lg bg-slate-50 p-2 font-mono text-[10px] text-slate-600">{JSON.stringify(proposal.before, null, 2)}</pre>
                        </td>
                        <td className="px-3 py-3">
                          <pre className="max-w-xs whitespace-pre-wrap rounded-lg border border-violet-100 bg-violet-50/60 p-2 font-mono text-[10px] text-violet-800">{JSON.stringify(proposal.proposed, null, 2)}</pre>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 px-4 py-3">
                <p className="flex items-center gap-1.5 text-[10px] text-slate-500">
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
                  Revise turno y cobro después de aplicar.
                </p>
                <button
                  disabled={busy || !selected.length}
                  onClick={apply}
                  className="inline-flex items-center gap-2 rounded-lg bg-violet-700 px-4 py-2 text-xs font-bold text-white hover:bg-violet-600 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  Aplicar {selected.length} seleccionada{selected.length === 1 ? '' : 's'}
                </button>
              </div>
            </div>
          )}
        </article>

        {message && (
          <div className="flex items-start gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2.5 text-xs text-blue-800" role="status">
            {busy ? <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin" /> : <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />}
            <span>{message}</span>
          </div>
        )}
      </div>
    </section>
  );
}
