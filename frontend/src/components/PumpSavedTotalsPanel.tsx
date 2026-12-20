import React, { useState } from 'react';
import { Clock3, DatabaseBackup, Fuel, Gauge, Info, Loader2, Search } from 'lucide-react';
import { api } from '../api';
import { MAX_DISPENSER_COUNT } from '../config';
import type { PumpLastSavedTotals } from '../api/types';

const number = (value: number) => value.toLocaleString('es-CR', { minimumFractionDigits: 3, maximumFractionDigits: 3 });

export default function PumpSavedTotalsPanel() {
  const [pump, setPump] = useState('1');
  const [totals, setTotals] = useState<PumpLastSavedTotals | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const id = Number(pump);
  const valid = Number.isInteger(id) && id >= 1 && id <= MAX_DISPENSER_COUNT;

  async function read() {
    setBusy(true); setError(''); setTotals(null);
    try {
      const result = await api.getPumpLastSavedTotals(id);
      if (!result.ok || !result.data) throw new Error(result.error || 'No se recibieron totalizadores.');
      setTotals(result.data);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudieron consultar los totalizadores.');
    } finally { setBusy(false); }
  }

  const unit = totals?.native_unit === 'L' ? 'L' : totals?.native_unit === 'galUS' ? 'gal US' : 'unidades nativas';
  return (
    <section aria-labelledby="saved-totals-title" className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-col gap-3 border-b border-slate-200 bg-gradient-to-r from-slate-950 to-[#173e70] px-5 py-4 text-white sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="rounded-xl border border-white/10 bg-white/10 p-2.5 text-emerald-200"><DatabaseBackup className="h-5 w-5" /></div>
          <div>
            <p className="text-[9px] font-bold uppercase tracking-[0.18em] text-emerald-200">Memoria del controlador</p>
            <h2 id="saved-totals-title" className="text-lg font-extrabold">Totalizadores guardados</h2>
          </div>
        </div>
        <span className="w-fit rounded-full border border-emerald-300/20 bg-emerald-400/10 px-3 py-1 text-[10px] font-bold text-emerald-100">Solo lectura · Sin activar parámetros</span>
      </div>

      <div className="space-y-4 p-5">
        <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 sm:grid-cols-[150px_auto_1fr] sm:items-end">
          <label className="space-y-1">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Bomba</span>
            <div className="relative">
              <Gauge className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                id="saved-totals-pump"
                aria-label="Bomba (1–100)"
                type="number"
                min="1"
                max={MAX_DISPENSER_COUNT}
                step="1"
                value={pump}
                disabled={busy}
                onChange={e => { setPump(e.target.value); setTotals(null); setError(''); }}
                className="h-10 w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 font-mono text-sm font-bold text-slate-800 outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100"
              />
            </div>
          </label>
          <button
            type="button"
            onClick={read}
            disabled={busy || !valid}
            className="inline-flex h-10 items-center justify-center gap-2 rounded-lg bg-emerald-700 px-4 text-xs font-bold text-white transition hover:bg-emerald-600 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
            {busy ? 'Consultando…' : 'Consultar totalizadores guardados'}
          </button>
          <p className="text-[10px] leading-relaxed text-slate-500 sm:pl-2">
            Recupera los acumulados ya almacenados. No solicita una lectura física nueva al surtidor.
          </p>
        </div>

        <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50/70 p-3.5">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
          <p className="text-[10px] leading-relaxed text-amber-900">
            Requiere «Read pump totals automatically» habilitado previamente. Los valores se actualizan tras ventas, reconexiones y reinicios del PTS-2; esta consulta no modifica esa configuración.
          </p>
        </div>

        {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-xs font-medium text-red-700">{error} No se activó una lectura directa ni se cambiaron parámetros.</p>}

        {totals && (
          <div className="overflow-hidden rounded-xl border border-slate-200">
            <div role="status" className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-4 py-3">
              <div className="flex items-center gap-2">
                <span className="rounded-lg bg-emerald-100 p-1.5 text-emerald-700"><Fuel className="h-4 w-4" /></span>
                <div>
                  <p className="text-xs font-extrabold text-slate-800">Bomba {totals.Pump}</p>
                  <p className="flex items-center gap-1 text-[9px] text-slate-500"><Clock3 className="h-3 w-3" /> Consulta: {new Date(totals.queried_at).toLocaleString('es-CR')}</p>
                </div>
              </div>
              <span className={`rounded-full px-2.5 py-1 text-[9px] font-bold ${totals.native_unit ? 'bg-blue-100 text-blue-700' : 'bg-amber-100 text-amber-700'}`}>
                {totals.native_unit ? `Unidad: ${unit}` : 'Unidad sin confirmar'}
              </span>
              <span className="sr-only">La fecha de medición no está disponible; estos valores pueden estar desactualizados.</span>
            </div>

            {!totals.native_unit && (
              <p className="border-b border-amber-100 bg-amber-50 px-4 py-2 text-[10px] text-amber-800">Unidad nativa sin confirmar. Los volúmenes se muestran tal como los entrega el controlador, sin conversión.</p>
            )}

            {totals.Nozzles.length === 0 ? (
              <p className="p-6 text-center text-xs text-slate-500">El controlador no devolvió totalizadores de mangueras.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[620px] text-left">
                  <caption className="sr-only">Acumulados guardados de bomba {totals.Pump}</caption>
                  <thead className="bg-white text-[9px] font-bold uppercase tracking-wider text-slate-400">
                    <tr className="border-b border-slate-200">
                      <th className="px-4 py-3">Manguera</th>
                      <th className="px-3 py-3">Combustible</th>
                      <th className="px-3 py-3 text-right">Volumen ({unit})</th>
                      <th className="px-4 py-3 text-right">Importe acumulado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {totals.Nozzles.map(n => (
                      <tr key={n.Nozzle} className="border-b border-slate-100 last:border-0 hover:bg-slate-50/70">
                        <td className="px-4 py-3">
                          <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-slate-100 font-mono text-xs font-bold text-slate-700">{n.Nozzle}</span>
                        </td>
                        <td className="px-3 py-3 text-xs font-bold text-slate-700">{n.FuelGradeName || (n.FuelGradeId ? `Grado ${n.FuelGradeId}` : 'Sin asignación')}</td>
                        <td className="px-3 py-3 text-right font-mono text-xs font-bold tabular-nums text-blue-700">{number(n.Volume)}</td>
                        <td className="px-4 py-3 text-right font-mono text-xs font-bold tabular-nums text-emerald-700">{number(n.Amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="border-t border-slate-100 bg-slate-50 px-4 py-2.5">
              <p className="text-[9px] leading-relaxed text-slate-500">Los importes usan la moneda del surtidor y representan acumulados históricos, no ventas del turno actual. La fecha de medición original no está disponible.</p>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
