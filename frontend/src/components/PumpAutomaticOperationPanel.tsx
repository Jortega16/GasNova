import React, { useState } from 'react';
import { CheckCircle2, Fuel, Loader2, LockKeyhole, Search, ShieldCheck, SlidersHorizontal, Zap } from 'lucide-react';
import { api } from '../api';
import { MAX_DISPENSER_COUNT } from '../config';
import { getStoredAuthUser } from '../auth';
import type { AutomaticOperationState, PumpAutomaticOperation } from '../api/types';

export default function PumpAutomaticOperationPanel() {
  const [pump, setPump] = useState('1');
  const [current, setCurrent] = useState<PumpAutomaticOperation | null>(null);
  const [state, setState] = useState<AutomaticOperationState>('Off');
  const [close, setClose] = useState<AutomaticOperationState>('Off');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const canEdit = ['Admin', 'Manager'].includes(getStoredAuthUser()?.role || '');
  const id = Number(pump);
  const valid = Number.isInteger(id) && id >= 1 && id <= MAX_DISPENSER_COUNT;
  const dirty = current && (current.State !== state || current.AutoCloseTransaction !== close);

  function accept(data: PumpAutomaticOperation) {
    setCurrent(data);
    setState(data.State);
    setClose(data.AutoCloseTransaction);
  }

  async function read() {
    setBusy(true); setError(''); setMessage(''); setCurrent(null);
    try {
      const result = await api.getPumpAutomaticOperation(id);
      if (!result.ok || !result.data) throw new Error(result.error || 'No se pudo consultar la bomba.');
      accept(result.data);
      setMessage(`Estado consultado para la bomba ${id}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error de consulta.');
    } finally { setBusy(false); }
  }

  async function save() {
    if (!current || !dirty || !canEdit) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const result = await api.setPumpAutomaticOperation(id, state, close);
      if (!result.ok || !result.data) throw new Error(result.error || 'No se pudo verificar el cambio.');
      accept(result.data);
      setMessage(`Configuración aplicada y verificada en la bomba ${id}.`);
    } catch (e) {
      setCurrent(null);
      setError(`${e instanceof Error ? e.message : 'Error al guardar.'} El estado puede haber cambiado. Consulte la bomba antes de volver a aplicar.`);
    } finally { setBusy(false); }
  }

  return (
    <section aria-labelledby="automatic-operation-title" className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-col gap-3 border-b border-slate-200 bg-gradient-to-r from-slate-950 to-[#173e70] px-5 py-4 text-white sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="rounded-xl border border-white/10 bg-white/10 p-2.5 text-blue-200"><Zap className="h-5 w-5" /></div>
          <div>
            <p className="text-[9px] font-bold uppercase tracking-[0.18em] text-blue-200">Control del PTS-2</p>
            <h2 id="automatic-operation-title" className="text-lg font-extrabold">Operación automática</h2>
          </div>
        </div>
        <span className="w-fit rounded-full border border-blue-300/20 bg-blue-400/10 px-3 py-1 text-[10px] font-bold text-blue-100">Activa incluso con GasNova desconectado</span>
      </div>

      <div className="space-y-4 p-5">
        <div className="flex items-start gap-3 rounded-xl border border-blue-100 bg-blue-50/60 p-3.5">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-blue-700" />
          <p className="text-xs leading-relaxed text-blue-950">
            El controlador autoriza al levantar la pistola y puede cerrar la transacción al terminar el despacho. La primera autorización recibida controla la venta.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:grid-cols-[150px_auto_1fr] sm:items-end">
          <label className="space-y-1">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Bomba</span>
            <div className="relative">
              <Fuel className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                aria-label="Bomba"
                type="number"
                min="1"
                max={MAX_DISPENSER_COUNT}
                step="1"
                value={pump}
                disabled={busy}
                onChange={e => { setPump(e.target.value); setCurrent(null); setMessage(''); setError(''); }}
                className="h-10 w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 font-mono text-sm font-bold text-slate-800 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
              />
            </div>
          </label>
          <button
            type="button"
            disabled={busy || !valid}
            onClick={read}
            className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-[#1b365d] px-4 text-xs font-bold text-white transition hover:bg-[#284a7d] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
            {busy ? 'Procesando…' : 'Consultar bomba'}
          </button>
          <p className="text-[10px] leading-relaxed text-slate-500 sm:pl-2">
            IDs válidos: 1–25. Primero consulte el controlador; los ajustes solo se habilitan con una lectura correcta.
          </p>
        </div>

        {!current && !busy && (
          <div className="flex items-center gap-3 rounded-xl border border-dashed border-slate-300 bg-white p-4 text-slate-500">
            <SlidersHorizontal className="h-5 w-5 text-slate-300" />
            <div>
              <p className="text-xs font-bold text-slate-600">Estado sin consultar.</p>
              <p className="text-[10px]">Seleccione una bomba y ejecute la consulta para ver su configuración actual.</p>
            </div>
          </div>
        )}

        {current && (
          <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <p className="text-xs font-bold text-slate-700">Bomba {id} · Configuración recibida</p>
              <div className="flex flex-wrap gap-2">
                <span className={`rounded-full px-2.5 py-1 text-[10px] font-bold ${current.State === 'On' ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>
                  Autorización: {current.State === 'On' ? 'Activa' : 'Inactiva'}
                </span>
                <span className={`rounded-full px-2.5 py-1 text-[10px] font-bold ${current.AutoCloseTransaction === 'On' ? 'bg-blue-100 text-blue-700' : 'bg-slate-100 text-slate-500'}`}>
                  Cierre: {current.AutoCloseTransaction === 'On' ? 'Activo' : 'Inactivo'}
                </span>
              </div>
            </div>

            <fieldset disabled={busy || !canEdit} className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <legend className="sr-only">Configuración deseada</legend>
              <label className={`cursor-pointer rounded-xl border-2 p-4 transition ${state === 'On' ? 'border-emerald-400 bg-emerald-50/70' : 'border-slate-200 bg-slate-50 hover:border-slate-300'}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Fuel className={`h-4 w-4 ${state === 'On' ? 'text-emerald-700' : 'text-slate-400'}`} />
                    <span className="text-xs font-extrabold text-slate-800">Autorizar al levantar</span>
                  </div>
                  <input aria-label="Autorizar automáticamente al levantar la pistola" type="checkbox" checked={state === 'On'} onChange={e => setState(e.target.checked ? 'On' : 'Off')} className="h-4 w-4 accent-emerald-600" />
                </div>
                <p className="mt-2 text-[10px] leading-relaxed text-slate-500">Habilita el despacho con tanque lleno o preset ingresado en el surtidor.</p>
              </label>

              <label className={`cursor-pointer rounded-xl border-2 p-4 transition ${close === 'On' ? 'border-blue-400 bg-blue-50/70' : 'border-slate-200 bg-slate-50 hover:border-slate-300'}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <LockKeyhole className={`h-4 w-4 ${close === 'On' ? 'text-blue-700' : 'text-slate-400'}`} />
                    <span className="text-xs font-extrabold text-slate-800">Cerrar al terminar</span>
                  </div>
                  <input aria-label="Cerrar automáticamente al terminar el despacho" type="checkbox" checked={close === 'On'} onChange={e => setClose(e.target.checked ? 'On' : 'Off')} className="h-4 w-4 accent-blue-600" />
                </div>
                <p className="mt-2 text-[10px] leading-relaxed text-slate-500">Libera la transacción en el controlador; no confirma el cobro en GasNova.</p>
              </label>
            </fieldset>

            {dirty && (
              <div className="flex items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5">
                <p className="text-[10px] font-bold text-amber-900">Hay cambios pendientes para la bomba {id}.</p>
              </div>
            )}
            <button
              type="button"
              onClick={save}
              disabled={busy || !dirty || !canEdit}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1b365d] px-4 py-2 text-xs font-bold text-white hover:bg-[#284a7d] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
              Aplicar a bomba {id} y verificar
            </button>
          </div>
        )}

        {!canEdit && <p className="text-[10px] font-bold text-slate-500">Solo Administrador o Gerente pueden aplicar cambios.</p>}
        <p className="text-[10px] leading-relaxed text-slate-400">Esta configuración no establece el timeout de cierre. Las ventas sin POS pueden requerir conciliación, asignación de turno y revisión de cobro.</p>
        {message && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-800">{message}</p>}
        {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700">{error}</p>}
      </div>
    </section>
  );
}
