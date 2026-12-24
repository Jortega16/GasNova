import { Check, Fuel, Receipt, X } from 'lucide-react';
import type { FuelType, NozzleTransaction } from '../types';

export interface FaceSaleLine extends NozzleTransaction {
  dispenserId: number;
  fuelType: FuelType;
}

interface FaceSalesModalProps {
  open: boolean;
  faceId: number | null;
  lines: FaceSaleLine[];
  currencySymbol: string;
  unitLabel: string;
  selectedIds: Set<string>;
  onToggle: (line: FaceSaleLine) => void;
  onApply: () => void;
  onClose: () => void;
}

const fuelLabel = (fuelType: FuelType) => {
  if (fuelType === 'Regular Unleaded') return 'Regular';
  if (fuelType === 'Premium Unleaded') return 'Súper';
  if (fuelType === 'Diesel') return 'Diésel';
  if (fuelType === 'Kerosene') return 'Queroseno';
  if (fuelType === 'LPG') return 'GLP';
  return fuelType;
};

const fuelDot: Record<FuelType, string> = {
  'Regular Unleaded': 'bg-blue-500',
  'Premium Unleaded': 'bg-amber-400',
  Diesel: 'bg-emerald-500',
  Kerosene: 'bg-purple-400',
  LPG: 'bg-rose-400',
};

export default function FaceSalesModal({
  open,
  faceId,
  lines,
  currencySymbol,
  unitLabel,
  selectedIds,
  onToggle,
  onApply,
  onClose,
}: FaceSalesModalProps) {
  if (!open || faceId === null) return null;

  const selectedLines = lines.filter((line) => selectedIds.has(line.id));
  const selectedTotal = selectedLines.reduce((sum, line) => sum + line.amount, 0);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm" onClick={onClose}>
      <section
        className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl border border-slate-700 bg-slate-900 text-white shadow-2xl"
        onClick={(event) => event.stopPropagation()}
        aria-labelledby="face-sales-modal-title"
      >
        <header className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-rose-500/15 text-rose-300">
              <Receipt className="h-5 w-5" />
            </div>
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-slate-500">Ventas persistidas por cara</p>
              <h2 id="face-sales-modal-title" className="text-lg font-black">Cara {faceId}</h2>
            </div>
          </div>
          <button type="button" onClick={onClose} aria-label="Cerrar ventas de la cara" className="rounded-xl p-2 text-slate-400 hover:bg-slate-800 hover:text-white">
            <X className="h-5 w-5" />
          </button>
        </header>

        <div className="border-b border-slate-800 bg-slate-950/50 px-5 py-3">
          <div className="flex items-center justify-between gap-3 text-xs">
            <span className="flex items-center gap-2 font-semibold text-slate-300">
              <Fuel className="h-4 w-4 text-blue-400" />
              {lines.length} {lines.length === 1 ? 'tiquete disponible' : 'tiquetes disponibles'} en esta cara
            </span>
            <span className="font-mono font-black text-rose-300">{currencySymbol}{lines.reduce((sum, line) => sum + line.amount, 0).toFixed(2)}</span>
          </div>
          <p className="mt-1 text-[11px] text-slate-500">Selecciona uno o varios despachos para formar una sola orden de cobro.</p>
        </div>

        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-4">
          {lines.length === 0 ? (
            <div className="flex min-h-48 flex-col items-center justify-center gap-2 text-center text-slate-500">
              <Receipt className="h-9 w-9 opacity-40" />
              <p className="text-sm font-bold">Esta cara no tiene ventas pendientes</p>
              <p className="text-xs">Los despachos nuevos aparecerán aquí al finalizar.</p>
            </div>
          ) : (
            lines.map((line) => {
              const checked = selectedIds.has(line.id);
              return (
                <button
                  key={line.id}
                  type="button"
                  onClick={() => onToggle(line)}
                  className={`flex w-full items-center gap-3 rounded-2xl border-2 px-3 py-3 text-left transition-colors ${
                    checked ? 'border-blue-500 bg-blue-950/50' : 'border-slate-800 bg-slate-950/50 hover:border-slate-600'
                  }`}
                >
                  <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${checked ? 'border-blue-400 bg-blue-600 text-white' : 'border-slate-600 bg-slate-800 text-transparent'}`}>
                    <Check className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className={`h-2.5 w-2.5 rounded-full ${fuelDot[line.fuelType]}`} />
                      <span className="text-sm font-black">{fuelLabel(line.fuelType)}</span>
                      <span className="truncate font-mono text-[10px] text-slate-500">{line.id}</span>
                    </span>
                    <span className="mt-1 block text-xs text-slate-400">{line.dateTime} · {line.volume.toFixed(3)} {unitLabel}</span>
                  </span>
                  <span className="font-mono text-sm font-black text-white">{currencySymbol}{line.amount.toFixed(2)}</span>
                </button>
              );
            })
          )}
        </div>

        <footer className="border-t border-slate-800 bg-slate-950/70 px-5 py-4">
          <div className="mb-3 flex items-center justify-between text-xs">
            <span className="font-bold text-slate-400">{selectedLines.length} seleccionada(s) pasan al pago</span>
            <span className="font-mono text-lg font-black text-emerald-300">{currencySymbol}{selectedTotal.toFixed(2)}</span>
          </div>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="min-h-11 flex-1 rounded-xl border border-slate-700 bg-slate-800 px-3 text-sm font-bold text-slate-200 hover:bg-slate-700">
              Cancelar
            </button>
            <button
              type="button"
              onClick={onApply}
              disabled={selectedLines.length === 0}
              className="min-h-11 flex-[1.5] rounded-xl bg-blue-600 px-3 text-sm font-black text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Pasar al cobro{selectedLines.length > 0 ? ` · ${selectedLines.length}` : ''}
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
