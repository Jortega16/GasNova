import React, { useCallback, useEffect, useState } from "react";
import { X, Gauge, RefreshCw, AlertTriangle } from "lucide-react";
import type { DispenserState } from "../types";
import { api } from "../api";
import { litersToDisplay } from "../utils/units";

interface PumpCountersModalProps {
  show: boolean;
  dispensers: DispenserState[];
  unitMeasure: string;
  currencySymbol: string;
  onClose: () => void;
}

interface CounterResult {
  totalVolume: number | null;
  totalAmount: number | null;
  nozzles: Array<{ nozzle: number; volume: number; amount: number }>;
  source?: string;
  errors: string[] | null;
  loading: boolean;
}

const FUEL_LABELS: Record<string, string> = {
  "Regular Unleaded": "Regular",
  "Premium Unleaded": "Súper",
  "Diesel": "Diésel",
  "Kerosene": "Queroseno",
  "LPG": "GLP",
};

const asFiniteNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

export default function PumpCountersModal({
  show,
  dispensers,
  unitMeasure,
  currencySymbol,
  onClose,
}: PumpCountersModalProps) {
  const [results, setResults] = useState<Record<number, CounterResult>>({});
  const [loading, setLoading] = useState(false);

  const unitMode = unitMeasure === "Galones" ? "Galones" : "Litros";
  const unit = unitMode === "Galones" ? "Gal" : "L";

  const formatVol = (liters: number | null): string => {
    if (liters === null) return "—";
    return litersToDisplay(liters, unitMode).toFixed(3);
  };

  const fetchAll = useCallback(async () => {
    setLoading(true);
    setResults(prev => {
      const next: Record<number, CounterResult> = { ...prev };
      dispensers.forEach(d => {
        next[d.id] = {
          ...(next[d.id] ?? { totalVolume: null, totalAmount: null, nozzles: [], errors: null }),
          loading: true,
        };
      });
      return next;
    });

    await Promise.allSettled(
      dispensers.map(async d => {
        const res = await api.getPumpCounters(d.id);
        const rawNozzles = res.ok && Array.isArray(res.data?.nozzles) ? res.data.nozzles : [];
        const safeNozzles = rawNozzles.map(n => ({
          nozzle: Number(n.nozzle || 0),
          volume: asFiniteNumber(n.volume) ?? 0,
          amount: asFiniteNumber(n.amount) ?? 0,
        }));
        setResults(prev => ({
          ...prev,
          [d.id]: {
            totalVolume: res.ok && res.data ? asFiniteNumber(res.data.total_volume) : null,
            totalAmount: res.ok && res.data ? asFiniteNumber(res.data.total_amount) : null,
            nozzles: safeNozzles,
            source: res.ok ? res.data?.source : undefined,
            errors: res.ok ? (res.data?.errors ?? null) : [res.error || "No se pudo leer el controlador PTS-2."],
            loading: false,
          },
        }));
      }),
    );
    setLoading(false);
  }, [dispensers]);

  useEffect(() => {
    if (!show) return;
    fetchAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show]);

  if (!show) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-xs" onClick={onClose}>
      <div
        className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl overflow-hidden border border-slate-200"
        onClick={e => e.stopPropagation()}
      >
        <div className="bg-white border-b border-slate-200 px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-[#1d2cff] to-[#2563eb] text-white flex items-center justify-center shadow-xs">
              <Gauge className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-slate-900 font-extrabold text-base font-sans leading-tight">Contadores del Surtidor</h3>
              <p className="text-xs text-slate-500">Totalizadores por manguera (en vivo o memoria del PTS-2)</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={fetchAll}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer disabled:opacity-50"
              title="Actualizar"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>Actualizar</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar contadores"
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="p-5 space-y-3 max-h-[70vh] overflow-y-auto bg-[#f4f6fb]">
          {dispensers.map(d => {
            const r = results[d.id];
            const isFallback = r?.source === "PumpGetLastSavedTotals";
            return (
              <div key={d.id} className="rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-xs">
                <div className="bg-slate-50 border-b border-slate-200 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-extrabold text-slate-900">{d.name}</span>
                    {r?.source && !r.loading && (
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                          isFallback
                            ? "border-amber-200 bg-amber-50 text-amber-800"
                            : "border-emerald-200 bg-emerald-50 text-emerald-700"
                        }`}
                      >
                        {isFallback ? "Memoria PTS-2 · PumpGetLastSavedTotals" : "En vivo · PumpGetTotals"}
                      </span>
                    )}
                  </div>
                  {!r || r.loading ? (
                    <span className="text-xs text-slate-400">Cargando...</span>
                  ) : (
                    <span className="text-xs font-mono font-black text-slate-900">
                      {formatVol(r.totalVolume)} {unit} · {r.totalAmount !== null ? `${currencySymbol}${r.totalAmount.toFixed(2)}` : "—"}
                    </span>
                  )}
                </div>

                {r?.errors && r.errors.length > 0 && (
                  <div
                    className={`px-4 py-2 border-b text-xs flex items-start gap-2 ${
                      isFallback
                        ? "bg-amber-50 border-amber-200 text-amber-800"
                        : "bg-rose-50 border-rose-200 text-rose-700"
                    }`}
                  >
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{r.errors.join(" · ")}</span>
                  </div>
                )}

                {r && r.nozzles.length > 0 ? (
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="bg-white border-b border-slate-100">
                        <th className="text-left px-4 py-2 text-[10px] font-bold text-slate-400 uppercase tracking-wide">Manguera</th>
                        <th className="text-right px-4 py-2 text-[10px] font-bold text-slate-400 uppercase tracking-wide">{unit}</th>
                        <th className="text-right px-4 py-2 text-[10px] font-bold text-slate-400 uppercase tracking-wide">Monto</th>
                      </tr>
                    </thead>
                    <tbody>
                      {r.nozzles.map(n => {
                        const fuel = d.nozzles[n.nozzle - 1]?.fuelType;
                        return (
                          <tr key={n.nozzle} className="border-b border-slate-50 last:border-0">
                            <td className="px-4 py-2 text-slate-700 font-semibold">
                              Boq. {n.nozzle}{fuel ? ` — ${FUEL_LABELS[fuel] ?? fuel}` : ""}
                            </td>
                            <td className="px-4 py-2 text-right font-mono text-slate-800">{formatVol(n.volume)}</td>
                            <td className="px-4 py-2 text-right font-mono font-bold text-slate-900">{currencySymbol}{n.amount.toFixed(2)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                ) : (
                  r && !r.loading && (
                    <p className="px-4 py-3 text-xs text-slate-500">Sin lecturas de mangueras disponibles para esta cara.</p>
                  )
                )}
              </div>
            );
          })}
        </div>

        <div className="bg-white px-6 py-3.5 border-t border-slate-200 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 font-bold text-xs px-5 py-2 transition-colors cursor-pointer"
          >
            Cerrar
          </button>
        </div>
      </div>
    </div>
  );
}
