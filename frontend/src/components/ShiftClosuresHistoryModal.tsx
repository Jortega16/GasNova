/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, Gauge, ChevronLeft, History, Search } from 'lucide-react';
import { api } from '../api';
import type { ShiftClosureRecord } from '../api/types';

/** `closed_at` no tiene un formato único en los datos existentes — turnos
 * viejos lo guardaron como "YYYY-MM-DD hh:mm AM/PM" y los más recientes como
 * "D/M/YYYY, HH:MM:SS" (toLocaleString). Se normaliza a "YYYY-MM-DD" para
 * poder comparar contra los <input type="date"> del filtro; si no matchea
 * ningún formato conocido, se excluye del filtro por fecha (no del listado). */
function closureDateISO(raw: string | null): string | null {
  if (!raw) return null;
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  return null;
}

interface ShiftClosuresHistoryModalProps {
  show: boolean;
  onClose: () => void;
  currencySymbol: string;
  unitMeasure: string;
}

/**
 * Historial de cierres ya guardados — cada uno trae su `counter_breakdown`
 * (contadores mecánicos del PTS-2 al abrir/cerrar vs ventas del sistema)
 * tal como se calculó al momento de cerrar ese turno. Antes esta
 * comparación solo se veía una vez, en el modal de cierre y en el recibo
 * impreso — este modal permite volver a consultarla para cualquier turno
 * ya cerrado, sin cambiar cómo se calcula ni se guarda (mismo
 * GET /shifts/closures del backend, que lee ShiftClosure.counter_breakdown).
 */
export default function ShiftClosuresHistoryModal({
  show,
  onClose,
  currencySymbol,
  unitMeasure,
}: ShiftClosuresHistoryModalProps) {
  const [closures, setClosures] = useState<ShiftClosureRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<ShiftClosureRecord | null>(null);
  const [search, setSearch] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  useEffect(() => {
    if (!show) {
      setSelected(null);
      setSearch('');
      setDateFrom('');
      setDateTo('');
      return;
    }
    setLoading(true);
    setError(null);
    api.getShiftClosures(50).then(res => {
      if (res.ok && Array.isArray(res.data)) {
        setClosures(res.data);
      } else {
        setError('No se pudo cargar el historial de cierres.');
      }
      setLoading(false);
    }).catch(() => {
      setError('No se pudo cargar el historial de cierres.');
      setLoading(false);
    });
  }, [show]);

  // Suma de contadores de apertura/cierre de todas las caras del turno —
  // para mostrarlo de un vistazo en la fila del listado (el detalle por
  // cara sigue disponible al entrar al turno).
  const closureCounterTotals = (c: ShiftClosureRecord) => {
    const rows = c.counter_breakdown || [];
    const hasAny = rows.some(r => r.opening_volume != null || r.closing_volume != null);
    if (!hasAny) return { opening: null as number | null, closing: null as number | null };
    return {
      opening: rows.reduce((s, r) => s + (r.opening_volume ?? 0), 0),
      closing: rows.reduce((s, r) => s + (r.closing_volume ?? 0), 0),
    };
  };

  const filteredClosures = useMemo(() => {
    const q = search.trim().toLowerCase();
    return closures.filter(c => {
      const dateOnly = closureDateISO(c.closed_at) || closureDateISO(c.opened_at);
      if (dateFrom && (!dateOnly || dateOnly < dateFrom)) return false;
      if (dateTo && (!dateOnly || dateOnly > dateTo)) return false;
      if (!q) return true;
      return (
        c.shift_id.toLowerCase().includes(q) ||
        c.operator_name.toLowerCase().includes(q) ||
        c.total_sales.toFixed(2).includes(q)
      );
    });
  }, [closures, search, dateFrom, dateTo]);

  if (!show) return null;

  const unit = unitMeasure === 'Galones' ? 'gal' : 'L';

  // Portal a document.body: ShiftReportTab vive dentro de un contenedor con
  // transform/animación de cambio de pestaña, que rompe `position: fixed`
  // (queda posicionado dentro del contenedor en vez de la ventana). El
  // portal lo saca de ese árbol para que el overlay cubra toda la pantalla.
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm" onClick={onClose}>
      <div
        className="bg-white text-slate-800 rounded-xl shadow-2xl max-w-4xl w-full max-h-[85vh] overflow-hidden border border-neutral-300 flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-neutral-200 flex items-center justify-between shrink-0 bg-slate-50">
          <div className="flex items-center gap-2">
            {selected && (
              <button onClick={() => setSelected(null)} className="text-slate-500 hover:text-slate-800 cursor-pointer mr-1">
                <ChevronLeft className="w-4 h-4" />
              </button>
            )}
            <History className="w-4 h-4 text-[#355e9e]" />
            <h3 className="font-sans font-bold text-sm text-slate-800">
              {selected ? `Cierre · ${selected.shift_id}` : 'Historial de cierres de turno'}
            </h3>
          </div>
          <button onClick={onClose} className="text-slate-500 hover:text-slate-800 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        {!selected && (
          <div className="p-3 border-b border-neutral-200 shrink-0 flex flex-wrap items-center gap-2 bg-white">
            <div className="relative flex-1 min-w-[180px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar por turno, operador, monto..."
                className="w-full bg-slate-50 border border-neutral-300 rounded-lg pl-9 pr-3 py-2 text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:border-[#355e9e]"
              />
            </div>
            <div className="flex items-center gap-1.5">
              <label className="text-[9px] text-slate-500 uppercase font-mono">Desde</label>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                max={dateTo || undefined}
                className="bg-slate-50 border border-neutral-300 rounded-lg px-2 py-1.5 text-xs text-slate-800 focus:outline-none focus:border-[#355e9e]"
              />
            </div>
            <div className="flex items-center gap-1.5">
              <label className="text-[9px] text-slate-500 uppercase font-mono">Hasta</label>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                min={dateFrom || undefined}
                className="bg-slate-50 border border-neutral-300 rounded-lg px-2 py-1.5 text-xs text-slate-800 focus:outline-none focus:border-[#355e9e]"
              />
            </div>
            {(search || dateFrom || dateTo) && (
              <button
                type="button"
                onClick={() => { setSearch(''); setDateFrom(''); setDateTo(''); }}
                className="text-[10px] text-slate-500 hover:text-slate-800 font-semibold px-2 py-1.5 cursor-pointer transition-colors"
              >
                Limpiar
              </button>
            )}
          </div>
        )}

        <div className="flex-1 overflow-y-auto">
          {loading && (
            <p className="p-6 text-center text-xs text-slate-500">Cargando historial…</p>
          )}
          {error && !loading && (
            <p className="p-6 text-center text-xs font-bold text-rose-600">{error}</p>
          )}

          {!loading && !error && !selected && (
            filteredClosures.length === 0 ? (
              <p className="p-10 text-center text-xs text-slate-500">
                {closures.length === 0
                  ? 'Aún no hay turnos cerrados registrados.'
                  : 'Sin resultados para el filtro/rango de fechas actual.'}
              </p>
            ) : (
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-slate-50 text-[10px] text-slate-500 uppercase font-mono border-b border-neutral-200">
                  <tr>
                    <th className="text-left font-semibold py-2 px-4">Turno</th>
                    <th className="text-left font-semibold py-2">Operador</th>
                    <th className="text-left font-semibold py-2">Cerrado</th>
                    <th className="text-right font-semibold py-2">Apertura</th>
                    <th className="text-right font-semibold py-2">Cierre</th>
                    <th className="text-right font-semibold py-2">Ventas</th>
                    <th className="text-right font-semibold py-2 px-4">Litraje</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredClosures.map(c => {
                    const counters = closureCounterTotals(c);
                    return (
                      <tr
                        key={c.id}
                        className="border-b border-neutral-100 hover:bg-slate-50 cursor-pointer transition-colors"
                        onClick={() => setSelected(c)}
                      >
                        <td className="py-2.5 px-4 font-bold text-slate-700">{c.shift_id}</td>
                        <td className="py-2.5 text-slate-600">{c.operator_name}</td>
                        <td className="py-2.5 text-slate-500 font-mono text-[10px]">{c.closed_at || '—'}</td>
                        <td className="py-2.5 text-right font-mono text-slate-500 text-[11px]">
                          {counters.opening != null ? `${counters.opening.toFixed(2)}${unit}` : '—'}
                        </td>
                        <td className="py-2.5 text-right font-mono text-slate-500 text-[11px]">
                          {counters.closing != null ? `${counters.closing.toFixed(2)}${unit}` : '—'}
                        </td>
                        <td className="py-2.5 text-right font-mono font-bold text-slate-700">
                          {currencySymbol}{c.total_sales.toFixed(2)}
                        </td>
                        <td className="py-2.5 px-4 text-right font-mono text-slate-500">
                          {c.total_volume.toFixed(2)}{unit}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )
          )}

          {!loading && !error && selected && (
            <div className="p-4 space-y-4">
              <div className="grid grid-cols-3 gap-2">
                <div className="bg-slate-50 rounded-lg px-3 py-2 border border-neutral-200">
                  <p className="text-[9px] text-slate-500 uppercase font-mono">Operador</p>
                  <p className="font-bold text-slate-700 text-xs truncate">{selected.operator_name}</p>
                </div>
                <div className="bg-slate-50 rounded-lg px-3 py-2 border border-neutral-200">
                  <p className="text-[9px] text-slate-500 uppercase font-mono">Ventas totales</p>
                  <p className="font-mono font-bold text-[#355e9e] text-sm">{currencySymbol}{selected.total_sales.toFixed(2)}</p>
                </div>
                <div className="bg-slate-50 rounded-lg px-3 py-2 border border-neutral-200">
                  <p className="text-[9px] text-slate-500 uppercase font-mono">Despachos</p>
                  <p className="font-bold text-slate-700 text-sm">{selected.transaction_count}</p>
                </div>
              </div>

              <div className="space-y-1.5">
                <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                  <Gauge className="w-3.5 h-3.5" /> Contadores por cara (mecánico vs sistema)
                </p>
                {selected.counter_breakdown.length === 0 ? (
                  <p className="text-[11px] text-slate-500 px-1">Este cierre no guardó contadores mecánicos.</p>
                ) : (
                  <div className="rounded-xl border border-neutral-200 overflow-hidden">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="bg-slate-50 border-b border-neutral-200">
                          <th className="text-left px-3 py-1.5 text-[10px] font-bold text-slate-500 uppercase tracking-wide">Cara</th>
                          <th className="text-right px-3 py-1.5 text-[10px] font-bold text-slate-500 uppercase tracking-wide">Apertura</th>
                          <th className="text-right px-3 py-1.5 text-[10px] font-bold text-slate-500 uppercase tracking-wide">Cierre</th>
                          <th className="text-right px-3 py-1.5 text-[10px] font-bold text-slate-500 uppercase tracking-wide">PTS turno</th>
                          <th className="text-right px-3 py-1.5 text-[10px] font-bold text-slate-500 uppercase tracking-wide">Sist.</th>
                          <th className="text-right px-3 py-1.5 text-[10px] font-bold text-slate-500 uppercase tracking-wide">Dif.</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selected.counter_breakdown.map(r => {
                          const diff = r.diff_volume;
                          return (
                            <tr key={r.pump_id} className="border-b border-neutral-100 last:border-0 hover:bg-slate-50">
                              <td className="px-3 py-1.5 font-semibold text-slate-700">{r.pump_name}</td>
                              <td className="px-3 py-1.5 text-right font-mono text-slate-500 text-[11px]">
                                {r.opening_volume != null ? r.opening_volume.toFixed(3) : '—'}
                              </td>
                              <td className="px-3 py-1.5 text-right font-mono text-slate-500 text-[11px]">
                                {r.closing_volume != null ? r.closing_volume.toFixed(3) : '—'}
                              </td>
                              <td className="px-3 py-1.5 text-right font-mono text-slate-700 font-bold">
                                {r.mech_volume != null ? r.mech_volume.toFixed(3) : '—'}
                              </td>
                              <td className="px-3 py-1.5 text-right font-mono text-slate-600">{r.system_volume.toFixed(3)}</td>
                              <td className="px-3 py-1.5 text-right">
                                <span className={`font-bold ${
                                  diff == null ? 'text-slate-400' :
                                  Math.abs(diff) < 0.05 ? 'text-emerald-600' :
                                  diff > 0 ? 'text-red-600' : 'text-amber-600'
                                }`}>
                                  {diff == null ? '—' : `${diff >= 0 ? '+' : ''}${diff.toFixed(3)}`}
                                </span>
                                {diff != null && Math.abs(diff) >= 0.05 && (
                                  <span className={`block text-[9px] font-bold uppercase tracking-wide ${diff > 0 ? 'text-red-500' : 'text-amber-500'}`}>
                                    {diff > 0 ? 'Faltante' : 'Exceso'}
                                  </span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
                <p className="text-[10px] text-slate-400 px-1">
                  PTS turno = contador al cierre − contador al abrir (fin del turno anterior). Dif. = PTS turno − ventas del sistema ({unit}). Faltante = se despachó más de lo que se vendió/cobró en el sistema.
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
