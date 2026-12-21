/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useMemo, useState } from 'react';
import { Fuel, Receipt, X, History, Lock, Unlock, Search, Eye, Gauge, ChevronRight, Rows3, Grid2X2 } from 'lucide-react';
import type { DispenserState, FuelType, NozzleTransaction, Transaction } from '../types';

/**
 * Vista principal del Dashboard, estilo POS de 3 columnas (menú / productos /
 * ventas) — reemplaza la consola clásica de tarjetas. La lógica de
 * autorizar/bloquear/parada de emergencia sigue viviendo en el header del
 * Dashboard (botones ya existentes arriba de esta vista); esta vista es
 * específicamente para VER ventas por cara y COBRARLAS directamente desde
 * este mismo panel — individualmente, seleccionando varias, o todas de una
 * vez — sin pasar por un carrito intermedio.
 *
 * El almacenamiento de las transacciones NO cambia: se sigue usando
 * exactamente el mismo camino que ya existía (processPendingTransactionInBackend
 * vía handleProcessSelectedNozzleTrxs en App.tsx) — esta vista solo cambia
 * cómo se seleccionan/agrupan antes de cobrar, no dónde ni cómo se guardan.
 */

const NOZZLE_DOT: Record<FuelType, string> = {
  'Regular Unleaded': 'bg-blue-500',
  'Premium Unleaded': 'bg-amber-400',
  'Diesel': 'bg-emerald-500',
  'Kerosene': 'bg-purple-400',
  'LPG': 'bg-rose-400',
};

const FUEL_LABEL = (ft: FuelType) =>
  ft === 'Regular Unleaded' ? 'Regular' : ft === 'Premium Unleaded' ? 'Súper' : ft;

const STATUS_DOT: Record<string, string> = {
  Dispensing: 'bg-emerald-500',
  Ready: 'bg-emerald-400',
  Prepaid: 'bg-amber-400',
  Authorized: 'bg-amber-400',
  Unpaid: 'bg-rose-500',
  EndOfTransaction: 'bg-rose-500',
  Blocked: 'bg-red-600',
  Offline: 'bg-slate-500',
  Idle: 'bg-slate-600',
  Fueling: 'bg-emerald-500',
};

const STATUS_LABEL: Record<string, string> = {
  Dispensing: 'Despachando',
  Ready: 'Manguera levantada',
  Prepaid: 'Autorizada',
  Authorized: 'Autorizada',
  Unpaid: 'Cobro pendiente',
  EndOfTransaction: 'Fin de despacho',
  Blocked: 'Bloqueada',
  Offline: 'Sin señal',
  Idle: 'En reposo',
  Fueling: 'Despachando',
};

/** Color de toda la tarjeta según estado (no solo el punto) — para que el
 * cambio sea visible de un vistazo en la grilla de productos, no solo al
 * fijarse en el indicador chico. */
const STATUS_CARD: Record<string, { border: string; bg: string; ring: string }> = {
  Dispensing: { border: 'border-emerald-500', bg: 'bg-emerald-950/40', ring: 'ring-emerald-500/30' },
  Fueling: { border: 'border-emerald-500', bg: 'bg-emerald-950/40', ring: 'ring-emerald-500/30' },
  Ready: { border: 'border-emerald-400/70', bg: 'bg-emerald-950/20', ring: 'ring-emerald-400/20' },
  Prepaid: { border: 'border-amber-400/70', bg: 'bg-amber-950/30', ring: 'ring-amber-400/20' },
  Authorized: { border: 'border-amber-400/70', bg: 'bg-amber-950/30', ring: 'ring-amber-400/20' },
  Unpaid: { border: 'border-rose-500/70', bg: 'bg-rose-950/30', ring: 'ring-rose-500/20' },
  EndOfTransaction: { border: 'border-rose-500/70', bg: 'bg-rose-950/30', ring: 'ring-rose-500/20' },
  Blocked: { border: 'border-red-600/70', bg: 'bg-red-950/40', ring: 'ring-red-600/20' },
  Offline: { border: 'border-slate-600', bg: 'bg-slate-900/40', ring: 'ring-slate-600/10' },
  Idle: { border: 'border-slate-700/50', bg: 'bg-slate-800/60', ring: '' },
};

/** Solo despachando parpadea de verdad (animate-pulse en toda la tarjeta) —
 * los demás estados cambian de color pero quedan fijos, para no saturar la
 * pantalla de parpadeos cuando hay varias caras en distintos estados. */
const isDispensingStatus = (status: string) => status === 'Dispensing' || status === 'Fueling';

/** Una fila de venta con la referencia a su cara/manguera de origen — hace
 * falta cargarla así (no solo el id) porque el carrito puede mezclar caras
 * distintas, y para cobrar cada grupo hay que saber a qué cara/combustible
 * pertenece cada línea. */
interface SaleLine extends NozzleTransaction {
  dispenserId: number;
  fuelType: FuelType;
}

interface PosDashboardViewProps {
  dispensers: DispenserState[];
  currencySymbol: string;
  unitMeasure?: 'Galones' | 'Litros';
  searchQuery?: string;
  activePrices: { [key in FuelType]: number };
  /** Cobra un lote de trxIds que pertenecen a la MISMA cara+combustible —
   * el carrito agrupa por eso antes de llamar (misma ruta que ya usaba el
   * modal de transacciones por manguera: handleProcessSelectedNozzleTrxs). */
  onCollectSelected: (dispenserId: number, fuelType: FuelType, trxIds: string[]) => void;
  /** Cobra/factura un lote completo de líneas (incluso de varias caras o
   * combustibles) en un solo flujo de facturación. `onDone` limpia la selección
   * únicamente cuando el cajero confirma el cobro (no al cancelar). */
  onCollectLines?: (
    lines: Array<{
      trx_id: string;
      pump_id: number;
      pump_name: string;
      fuel_type: FuelType;
      volume: number;
      amount: number;
    }>,
    onDone: () => void,
  ) => void;
  /** Ventas YA cobradas del turno (mismo estado `transactions` de App.tsx,
   * ya no están en pendingTransactions) — el modal de Historial muestra
   * estas, no las pendientes. */
  completedTransactions: Transaction[];
  /** Abre el diálogo de pre-autorización (Prepago por Monto/Volumen, o
   * Tanque Lleno) para esa cara+combustible — misma ruta de siempre
   * (handlePreAuthorizeClick → PreAuthDialog → authorizePtsNow en App.tsx). */
  onPreAuthorize?: (dispenserId: number, fuelType: FuelType) => void;
  /** false cuando el Modo de Operación está en "Autoservicio (autoriza
   * solo)" — ahí la cara se autoriza sola al descolgar la pistola, así que
   * el botón "Prepago" (autorización manual) no aplica y se oculta. */
  preAuthAvailable?: boolean;
  /** Bloquea/desbloquea esa cara (mismo lockPump/unlockPump real al PTS-2
   * de siempre — handleToggleBlockDispenser en App.tsx). Botón por cara;
   * el bloqueo general de todas vive en el header del Dashboard. */
  onToggleBlock?: (dispenserId: number) => void;
  /** Abre el modal de comprobantes fiscales emitidos (FacturacionOrba). */
  onOpenFiscalDocuments?: () => void;
}

export default function PosDashboardView({
  dispensers,
  currencySymbol,
  unitMeasure = 'Litros',
  searchQuery = '',
  activePrices,
  onCollectSelected,
  onCollectLines,
  completedTransactions,
  onPreAuthorize,
  preAuthAvailable = true,
  onToggleBlock,
  onOpenFiscalDocuments,
}: PosDashboardViewProps) {
  const [selectedId, setSelectedId] = useState<number | null>(dispensers[0]?.id ?? null);
  const [selectedSaleIds, setSelectedSaleIds] = useState<Set<string>>(new Set());
  const [showHistory, setShowHistory] = useState(false);
  const [historySearch, setHistorySearch] = useState('');
  const [historyDateFrom, setHistoryDateFrom] = useState('');
  const [historyDateTo, setHistoryDateTo] = useState('');
  const [compactCards, setCompactCards] = useState(false);
  /** Modal de resumen que se abre al hacer clic en una cara: surtidor en
   * grande + combustible/total venta/total litraje en 2 columnas. Las
   * ventas de esa cara siguen guardadas ahí mismo (mismos pendingTransactions
   * de siempre) — este modal solo las resume, no cambia dónde se guardan. */
  const [summaryId, setSummaryId] = useState<number | null>(null);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return dispensers;
    return dispensers.filter(d =>
      `cara ${d.id} ${d.name}`.toLowerCase().includes(q) ||
      d.nozzles.some(n =>
        `${n.fuelType} ${FUEL_LABEL(n.fuelType)} ${n.status} ${STATUS_LABEL[n.status] || ''}`.toLowerCase().includes(q)
      )
    );
  }, [dispensers, searchQuery]);

  const selected = dispensers.find(d => d.id === selectedId) || dispensers[0] || null;

  // "Ventas realizadas" de la cara seleccionada: todas las pendingTransactions
  // de todas sus mangueras, más recientes primero.
  const sales: SaleLine[] = useMemo(() => {
    if (!selected) return [];
    const rows = selected.nozzles.flatMap(n =>
      (n.pendingTransactions || []).map(t => ({ ...t, dispenserId: selected.id, fuelType: n.fuelType }))
    );
    return rows.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }, [selected]);

  // Historial: ventas YA cobradas (completedTransactions, ya no están en
  // pendingTransactions) — el modal de Historial muestra lo cerrado, no lo
  // pendiente de cobro (eso vive en el modal de resumen de cada cara).
  const history: Transaction[] = useMemo(() => {
    return [...completedTransactions].sort((a, b) => (b.dateTime || '').localeCompare(a.dateTime || ''));
  }, [completedTransactions]);

  // Filtro del buscador del modal de historial — por cara, combustible,
  // tipo de documento (Ticket/Factura/Bajada), monto, y/o rango de fechas.
  // dateTime viene del backend como "YYYY-MM-DD hh:mm AM/PM" — los primeros
  // 10 caracteres ya son la fecha en formato ISO, comparable como string
  // directamente contra los <input type="date"> (mismo formato YYYY-MM-DD).
  const filteredHistory: Transaction[] = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    return history.filter(t => {
      const dateOnly = t.dateTime.slice(0, 10);
      if (historyDateFrom && dateOnly < historyDateFrom) return false;
      if (historyDateTo && dateOnly > historyDateTo) return false;
      if (!q) return true;
      return (
        (t.pumpName || `Cara ${t.pumpId}`).toLowerCase().includes(q) ||
        FUEL_LABEL(t.fuelType).toLowerCase().includes(q) ||
        (t.paymentType || '').toLowerCase().includes(q) ||
        t.dateTime.toLowerCase().includes(q) ||
        t.amount.toFixed(2).includes(q)
      );
    });
  }, [history, historySearch, historyDateFrom, historyDateTo]);

  // Todas las ventas pendientes de TODAS las caras — hace falta para poder
  // marcar ventas de surtidores distintos y juntarlas en "Ventas a cobrar"
  // sin perderlas al cambiar de cara seleccionada en la columna de productos.
  const pendingAll: SaleLine[] = useMemo(() => {
    const rows = dispensers.flatMap(d =>
      d.nozzles.flatMap(n =>
        (n.pendingTransactions || []).map(t => ({ ...t, dispenserId: d.id, fuelType: n.fuelType }))
      )
    );
    return rows.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }, [dispensers]);

  // Ventas marcadas para cobrar, sin importar de qué cara son — así se
  // pueden combinar varios surtidores en un mismo cobro.
  const toCollect: SaleLine[] = useMemo(
    () => pendingAll.filter(t => selectedSaleIds.has(t.id)),
    [pendingAll, selectedSaleIds]
  );

  const totalAmount = sales.reduce((s, t) => s + t.amount, 0);
  const totalVolume = sales.reduce((s, t) => s + t.volume, 0);
  const selectedTotal = toCollect.reduce((s, t) => s + t.amount, 0);

  const isSelected = (id: string) => selectedSaleIds.has(id);
  const toggleSaleLine = (line: SaleLine) => {
    setSelectedSaleIds(prev => {
      const next = new Set(prev);
      if (next.has(line.id)) next.delete(line.id); else next.add(line.id);
      return next;
    });
  };

  // Cobra directamente desde este panel — sin carrito intermedio. Agrupa por
  // (dispenserId, fuelType) porque una cara puede tener varias mangueras con
  // combustibles distintos, y cada grupo se cobra con una sola llamada, igual
  // que ya hacía el flujo anterior de transacciones por manguera.
  const collectLines = (lines: SaleLine[]) => {
    if (lines.length === 0) return;
    const clearLines = () => {
      setSelectedSaleIds(prev => {
        const next = new Set(prev);
        lines.forEach(l => next.delete(l.id));
        return next;
      });
    };
    if (onCollectLines) {
      setSummaryId(null);
      onCollectLines(
        lines.map(l => ({
          trx_id: l.id,
          pump_id: l.dispenserId,
          pump_name: `Cara ${l.dispenserId}`,
          fuel_type: l.fuelType,
          volume: l.volume,
          amount: l.amount,
        })),
        clearLines,
      );
      return;
    }
    const groups = new Map<string, { dispenserId: number; fuelType: FuelType; trxIds: string[] }>();
    for (const line of lines) {
      const key = `${line.dispenserId}::${line.fuelType}`;
      const g = groups.get(key) || { dispenserId: line.dispenserId, fuelType: line.fuelType, trxIds: [] };
      g.trxIds.push(line.id);
      groups.set(key, g);
    }
    groups.forEach(g => onCollectSelected(g.dispenserId, g.fuelType, g.trxIds));
    clearLines();
  };

  const collectAllSales = () => collectLines(sales);
  const collectSelectedSales = () => collectLines(toCollect);

  const dispenserStatus = (d: DispenserState): string => {
    if (d.isBlocked) return 'Blocked';
    const priority = ['Dispensing', 'Fueling', 'Unpaid', 'EndOfTransaction', 'Ready', 'Prepaid', 'Authorized', 'Offline'];
    for (const st of priority) {
      if (d.nozzles.some(n => n.status === st)) return st;
    }
    return 'Idle';
  };

  const dispenserPending = (d: DispenserState) =>
    d.nozzles.reduce((s, n) => s + (n.pendingTransactions?.length || 0), 0);

  return (
    <div className="relative">
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_360px_140px] gap-0 rounded-2xl overflow-hidden border border-slate-700/50 shadow-lg xl:h-[calc(100vh-250px)] xl:min-h-[620px] bg-slate-900 w-full" id="pos-dashboard-view">
        {/* ── Columna: PRODUCTOS (caras) ── */}
        <div className="flex flex-col min-w-0 bg-slate-900 min-h-[420px]">
          <div className="flex items-center justify-between gap-3 border-b border-slate-800 px-4 py-3 bg-slate-950/35">
            <div>
              <p className="text-[10px] font-bold text-slate-500 uppercase tracking-widest">Surtidores</p>
              <p className="text-xs text-slate-300 font-medium">
                Seleccione una cara para ver sus ventas
                {searchQuery && <span className="text-blue-400"> · {filtered.length} resultado{filtered.length === 1 ? '' : 's'}</span>}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <div className="flex items-center gap-1.5 rounded-full bg-slate-800/80 border border-slate-700 px-2.5 py-1 text-[10px] text-slate-400">
                <Gauge className="w-3.5 h-3.5 text-emerald-400" />
                {dispensers.filter(d => dispenserStatus(d) === 'Dispensing' || dispenserStatus(d) === 'Fueling').length} activas
              </div>
              {dispensers.length > 8 && (
                <button
                  type="button"
                  onClick={() => setCompactCards(v => !v)}
                  className="flex items-center gap-1 rounded-full border border-slate-700 bg-slate-800 px-2.5 py-1 text-[10px] font-bold text-slate-300 hover:bg-slate-700 cursor-pointer"
                  aria-pressed={compactCards}
                  title={compactCards ? 'Mostrar tarjetas normales' : 'Mostrar más caras por fila'}
                >
                  {compactCards ? <Rows3 className="w-3.5 h-3.5" /> : <Grid2X2 className="w-3.5 h-3.5" />}
                  {compactCards ? 'Normal' : 'Compacta'}
                </button>
              )}
            </div>
          </div>
          <div className="flex-1 overflow-y-auto p-3 sm:p-4">
            <div className={`grid grid-cols-1 gap-3 ${compactCards ? 'sm:grid-cols-3 2xl:grid-cols-5' : 'sm:grid-cols-2 2xl:grid-cols-3'}`}>
              {filtered.map(d => {
                const status = dispenserStatus(d);
                const pending = dispenserPending(d);
                const isSelected = d.id === selectedId;
                const firstFuel = d.nozzles[0]?.fuelType;
                const price = (firstFuel ? activePrices[firstFuel] : 0) || 0;
                const dispensing = isDispensingStatus(status);
                const card = STATUS_CARD[status] || STATUS_CARD.Idle;
                // Solo se puede prepagar/autorizar una cara que está libre —
                // si ya está despachando, cobrando o con una manguera
                // levantada, el botón "Prepago" no aplica (evita doble
                // autorización sobre una venta ya en curso).
                const canPreauth = status === 'Idle' && !!onPreAuthorize && preAuthAvailable;
                const activeNozzle = d.nozzles.find(n => isDispensingStatus(n.status)) || null;
                return (
                  <article
                    key={d.id}
                    className={`relative flex min-h-[210px] flex-col overflow-hidden rounded-2xl border transition-all duration-200 ${card.border} ${card.bg} ${
                      isSelected ? `ring-2 ring-offset-2 ring-offset-slate-900 ${card.ring || 'ring-blue-500/60'}` : 'hover:-translate-y-0.5 hover:border-slate-500/80'
                    }`}
                  >
                    {pending > 0 && (
                      <span className="absolute top-3 right-3 bg-rose-500 text-white text-[10px] font-black rounded-full min-w-6 h-6 px-1.5 flex items-center justify-center shadow-lg z-10" title={`${pending} ventas pendientes`}>
                        {pending}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => setSelectedId(d.id)}
                      className="flex-1 w-full text-left cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-400"
                      aria-pressed={isSelected}
                      aria-label={`Seleccionar Cara ${d.id}, ${STATUS_LABEL[status] || status}`}
                    >
                      <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-white/5 bg-black/15">
                        <div className="flex items-center gap-2">
                          <span className={`relative w-2.5 h-2.5 rounded-full ${STATUS_DOT[status] || 'bg-slate-600'}`}>
                            {dispensing && <span className={`absolute inset-0 rounded-full animate-ping ${STATUS_DOT[status]}`} />}
                          </span>
                          <span className="text-[10px] text-slate-400 uppercase font-mono font-bold">{STATUS_LABEL[status] || status}</span>
                        </div>
                        <Fuel className={`w-5 h-5 ${dispensing ? 'text-emerald-300' : 'text-slate-400'}`} />
                      </div>

                      <div className="p-4">
                        <div className="flex items-end justify-between gap-3">
                          <div>
                            <p className="font-sans font-black text-xl text-white">Cara {d.id}</p>
                            <p className="text-[11px] text-slate-400 font-medium mt-0.5">
                              {d.nozzles.map(n => FUEL_LABEL(n.fuelType)).join(' · ')}
                            </p>
                          </div>
                          <div className="text-right">
                            <p className="text-[9px] uppercase font-mono text-slate-500">Precio base</p>
                            <p className="font-mono font-black text-lg text-blue-300">
                              {currencySymbol}{price.toFixed(2)}
                            </p>
                          </div>
                        </div>

                        {activeNozzle ? (
                          <div className="grid grid-cols-2 gap-2 mt-4">
                            <div className="rounded-xl bg-black/20 border border-white/5 px-3 py-2">
                              <p className="text-[9px] uppercase font-mono text-slate-500">Volumen</p>
                              <p className="font-mono font-bold text-white text-sm">{activeNozzle.currentVolume.toFixed(2)} <span className="text-[9px] text-slate-400">{unitMeasure === 'Galones' ? 'gal' : 'L'}</span></p>
                            </div>
                            <div className="rounded-xl bg-black/20 border border-white/5 px-3 py-2">
                              <p className="text-[9px] uppercase font-mono text-slate-500">Venta actual</p>
                              <p className="font-mono font-bold text-emerald-300 text-sm">{currencySymbol}{activeNozzle.currentAmount.toFixed(2)}</p>
                            </div>
                          </div>
                        ) : (
                          <div className="mt-4 rounded-xl bg-black/15 border border-white/5 px-3 py-2 flex items-center justify-between">
                            <span className="text-[11px] text-slate-400">{pending > 0 ? 'Ventas esperando cobro' : 'Sin despacho en curso'}</span>
                            <span className={`font-mono font-bold ${pending > 0 ? 'text-rose-300' : 'text-slate-500'}`}>{pending}</span>
                          </div>
                        )}
                      </div>
                    </button>

                    <div className="grid grid-cols-[1fr_auto] gap-2 px-3 pb-3">
                      <div className="flex gap-2 min-w-0">
                        {canPreauth && (
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); onPreAuthorize!(d.id, firstFuel || 'Regular Unleaded'); }}
                            className="flex-1 bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-bold py-2 rounded-lg cursor-pointer transition-colors"
                          >
                            Prepago
                          </button>
                        )}
                        {onToggleBlock && (
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); onToggleBlock(d.id); }}
                            className={`flex-1 flex items-center justify-center gap-1.5 text-[11px] font-bold py-2 px-2 rounded-lg cursor-pointer transition-colors ${
                              d.isBlocked
                                ? 'bg-emerald-600/90 hover:bg-emerald-500 text-white'
                                : 'bg-slate-700/80 hover:bg-amber-700/80 text-slate-200'
                            }`}
                          >
                            {d.isBlocked ? <Unlock className="w-3 h-3" /> : <Lock className="w-3 h-3" />}
                            {d.isBlocked ? 'Desbloquear' : 'Bloquear'}
                          </button>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => { setSelectedId(d.id); setSummaryId(d.id); }}
                        className="flex items-center justify-center gap-1 rounded-lg border border-slate-600 bg-slate-800 px-2.5 text-[11px] font-bold text-slate-300 hover:bg-slate-700 hover:text-white cursor-pointer transition-colors"
                        aria-label={`Ver detalle de Cara ${d.id}`}
                      >
                        <Eye className="w-3.5 h-3.5" />
                        Ver
                      </button>
                    </div>
                  </article>
                );
              })}
              {filtered.length === 0 && (
                <div className="col-span-full text-center py-16 text-slate-500 text-sm">
                  <Search className="w-8 h-8 mx-auto mb-2 opacity-50" />
                  Sin caras que coincidan con “{searchQuery}”.
                </div>
              )}
            </div>
          </div>
        </div>

        {/* ── Columna derecha: VENTAS DE LA CARA SELECCIONADA ── */}
        <div className="bg-slate-950/60 border-l border-slate-800 flex flex-col min-w-0">
          <div className="p-3 border-b border-slate-800 shrink-0">
            <p className="text-[10px] font-bold text-slate-500 uppercase tracking-widest">Ventas a cobrar</p>
          </div>

          <div className="flex-1 overflow-y-auto">
            {sales.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full text-slate-600 gap-2 px-6 text-center">
                <Receipt className="w-8 h-8 opacity-40" />
                <p className="text-xs font-semibold text-slate-500">Sin ventas registradas</p>
                <p className="text-[10px] text-slate-600">Las ventas de esta cara aparecerán aquí en cuanto se despachen.</p>
              </div>
            ) : (
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-slate-950/95 backdrop-blur text-[9px] text-slate-500 uppercase font-mono">
                  <tr>
                    <th className="w-8"></th>
                    <th className="text-left font-semibold py-2">Hora</th>
                    <th className="text-left font-semibold py-2">Combustible</th>
                    <th className="text-right font-semibold py-2">Lts</th>
                    <th className="text-right font-semibold py-2 px-3">Monto</th>
                  </tr>
                </thead>
                <tbody>
                  {sales.map((t) => (
                    <tr
                      key={t.id}
                      className={`border-t border-slate-800/60 hover:bg-slate-800/40 cursor-pointer ${isSelected(t.id) ? 'bg-blue-900/20' : ''}`}
                      onClick={() => toggleSaleLine(t)}
                    >
                      <td className="pl-3">
                        <input
                          type="checkbox"
                          checked={isSelected(t.id)}
                          onChange={() => toggleSaleLine(t)}
                          onClick={(e) => e.stopPropagation()}
                          className="cursor-pointer accent-blue-600"
                        />
                      </td>
                      <td className="py-2 text-slate-400 font-mono text-[10px]">{t.dateTime}</td>
                      <td className="py-2 flex items-center gap-1.5">
                        <span className={`w-1.5 h-1.5 rounded-full ${NOZZLE_DOT[t.fuelType]}`} />
                        <span className="text-slate-300 text-[10px]">{FUEL_LABEL(t.fuelType)}</span>
                      </td>
                      <td className="py-2 text-right text-slate-300 font-mono text-[10px]">
                        {t.volume.toFixed(2)}{unitMeasure === 'Galones' ? 'gal' : 'L'}
                      </td>
                      <td className="py-2 px-3 text-right text-white font-mono font-bold text-[11px]">
                        {currencySymbol}{t.amount.toFixed(2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="p-3 border-t border-slate-800 shrink-0 space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <div className="bg-slate-800/60 rounded-lg px-3 py-2 border border-slate-700/40">
                <p className="text-[9px] text-slate-500 uppercase font-mono">{unitMeasure}</p>
                <p className="font-mono font-bold text-white text-sm">{totalVolume.toFixed(2)}</p>
              </div>
              <div className="bg-slate-800/60 rounded-lg px-3 py-2 border border-slate-700/40">
                <p className="text-[9px] text-slate-500 uppercase font-mono">Total</p>
                <p className="font-mono font-bold text-blue-400 text-sm">{currencySymbol}{totalAmount.toFixed(2)}</p>
              </div>
            </div>
            <button
              disabled={sales.length === 0}
              onClick={collectAllSales}
              className="w-full bg-gradient-to-r from-blue-600 to-blue-700 hover:from-blue-500 hover:to-blue-600 disabled:opacity-40 disabled:cursor-not-allowed text-white font-sans font-bold text-xs py-2.5 rounded-lg cursor-pointer transition-all shadow-lg"
            >
              Cobrar / Facturar Cara {selected?.id ?? '—'} ({sales.length} {sales.length === 1 ? 'venta' : 'ventas'} · {currencySymbol}{totalAmount.toFixed(2)})
            </button>

            {/* ── Ventas a cobrar: combinadas de una o varias caras. La X
                solo desmarca (la venta sigue pendiente hasta cobrarla). ── */}
            {toCollect.length > 0 && (
              <div className="border border-blue-900/50 bg-blue-950/20 rounded-lg p-2.5 space-y-2">
                <p className="text-[9px] font-bold text-blue-400 uppercase tracking-widest">
                  Ventas a cobrar ({toCollect.length})
                </p>
                <ul className="space-y-1 max-h-32 overflow-y-auto">
                  {toCollect.map(t => (
                    <li key={t.id} className="flex items-center justify-between gap-2 bg-slate-900/70 rounded-lg px-2 py-1.5">
                      <span className="flex items-center gap-1.5 min-w-0">
                        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${NOZZLE_DOT[t.fuelType]}`} />
                        <span className="text-[10px] text-slate-300 truncate">
                          Cara {t.dispenserId} · {FUEL_LABEL(t.fuelType)}
                        </span>
                      </span>
                      <span className="flex items-center gap-2 shrink-0">
                        <span className="font-mono font-bold text-blue-400 text-[11px]">{currencySymbol}{t.amount.toFixed(2)}</span>
                        <button onClick={() => toggleSaleLine(t)} className="text-slate-500 hover:text-rose-400 cursor-pointer" title="Quitar de la lista">
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
                <button
                  onClick={collectSelectedSales}
                  className="w-full bg-gradient-to-r from-blue-600 to-blue-700 hover:from-blue-500 hover:to-blue-600 text-white font-sans font-bold text-[11px] py-2 rounded-lg cursor-pointer transition-all shadow-lg"
                >
                  Cobrar / Facturar seleccionadas ({toCollect.length} · {currencySymbol}{selectedTotal.toFixed(2)})
                </button>
              </div>
            )}
          </div>
        </div>

        {/* ── Columna derecha: MENÚ (historial/carrito — el filtro por
            combustible ya lo cubre el buscador de la columna de productos) ── */}
        <div className="bg-slate-950/60 border-t xl:border-t-0 xl:border-l border-slate-800 p-3 flex xl:flex-col gap-2 overflow-y-auto">
          <p className="hidden xl:block text-[10px] font-bold text-slate-500 uppercase tracking-widest px-1 mb-1">Menú</p>
          <button
            onClick={() => setShowHistory(true)}
            className="flex-1 xl:flex-none w-full py-3 rounded-lg bg-slate-800/70 hover:bg-slate-700/70 border border-slate-700/50 text-slate-300 text-[10px] font-bold uppercase flex xl:flex-col items-center justify-center gap-1.5 cursor-pointer transition-all"
          >
            <History className="w-5 h-5" />
            Historial
          </button>
          {onOpenFiscalDocuments && (
            <button
              onClick={onOpenFiscalDocuments}
              className="flex-1 xl:flex-none w-full py-3 rounded-lg bg-blue-950/60 hover:bg-blue-900/60 border border-blue-700/50 text-blue-300 text-[10px] font-bold uppercase flex xl:flex-col items-center justify-center gap-1.5 cursor-pointer transition-all"
            >
              <Receipt className="w-5 h-5" />
              Facturas
            </button>
          )}
        </div>
      </div>

      {/* ── Modal resumen de la cara (surtidor grande + 2 columnas) ── */}
      {summaryId !== null && selected && selected.id === summaryId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 sm:p-6" onClick={() => setSummaryId(null)}>
          <div className="w-full max-w-xl max-h-full bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl overflow-hidden flex flex-col" onClick={(e) => e.stopPropagation()}>
            <div className="p-4 border-b border-slate-800 flex items-center justify-between">
              <p className="font-sans font-black text-white text-sm">Resumen · Cara {selected.id}</p>
              <button onClick={() => setSummaryId(null)} aria-label="Cerrar detalle del surtidor" className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 bg-slate-950/45 border-b border-slate-800">
              <div className="flex items-center justify-between gap-4 mb-3">
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-xl bg-blue-500/10 border border-blue-500/20 flex items-center justify-center">
                    <Fuel className="w-6 h-6 text-blue-300" />
                  </div>
                  <div>
                    <p className="font-black text-white">Cara {selected.id}</p>
                    <p className="text-[10px] uppercase font-mono text-slate-500">{STATUS_LABEL[dispenserStatus(selected)] || dispenserStatus(selected)}</p>
                  </div>
                </div>
                <div className="text-right">
                  <p className="text-[9px] uppercase font-mono text-slate-500">Pendiente</p>
                  <p className="font-mono font-black text-lg text-rose-300">{currencySymbol}{totalAmount.toFixed(2)}</p>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {selected.nozzles.map((nozzle, index) => (
                  <div key={`${selected.id}-${nozzle.fuelType}`} className="rounded-xl border border-slate-700/70 bg-slate-800/60 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 text-xs font-bold text-white">
                        <span className={`w-2 h-2 rounded-full ${NOZZLE_DOT[nozzle.fuelType]}`} />
                        {FUEL_LABEL(nozzle.fuelType)}
                      </span>
                      <span className="text-[9px] font-mono text-slate-500">M{index + 1}</span>
                    </div>
                    <div className="mt-2 flex items-center justify-between text-[10px]">
                      <span className="text-slate-400">{STATUS_LABEL[nozzle.status] || nozzle.status}</span>
                      <span className="font-mono text-blue-300 font-bold">{currencySymbol}{(activePrices[nozzle.fuelType] || 0).toFixed(2)}</span>
                    </div>
                    <div className="mt-2 flex items-center justify-between font-mono text-xs">
                      <span className="text-slate-300">{nozzle.currentVolume.toFixed(2)} <small className="text-slate-500">{unitMeasure === 'Galones' ? 'gal' : 'L'}</small></span>
                      <ChevronRight className="w-3 h-3 text-slate-600" />
                      <span className="text-emerald-300 font-bold">{currencySymbol}{nozzle.currentAmount.toFixed(2)}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
            {/* ── Ventas pendientes de esta cara: marcar las que se van a
                cobrar (no se quitan de "pendientes" hasta que se cobren de
                verdad) — cada una marcada aparece abajo en "Ventas a
                realizar" con una X para solo desmarcarla, sin borrar la venta. ── */}
            <div className="border-t border-slate-800 flex-1 min-h-0 flex flex-col">
              <div className="p-3 border-b border-slate-800 shrink-0">
                <p className="text-[10px] font-bold text-slate-500 uppercase tracking-widest">
                  Ventas pendientes de cobro
                </p>
              </div>
              <div className="overflow-y-auto max-h-40">
                {sales.length === 0 ? (
                  <div className="py-6 text-center text-[11px] text-slate-500">Sin ventas pendientes en esta cara.</div>
                ) : (
                  <table className="w-full text-xs">
                    <tbody>
                      {sales.map(t => (
                        <tr
                          key={t.id}
                          className={`border-t border-slate-800/60 hover:bg-slate-800/40 cursor-pointer ${isSelected(t.id) ? 'bg-blue-900/20' : ''}`}
                          onClick={() => toggleSaleLine(t)}
                        >
                          <td className="pl-3 py-1.5 w-8">
                            <input
                              type="checkbox"
                              checked={isSelected(t.id)}
                              onChange={() => toggleSaleLine(t)}
                              onClick={(e) => e.stopPropagation()}
                              className="cursor-pointer accent-blue-600"
                            />
                          </td>
                          <td className="py-1.5 text-slate-400 font-mono text-[10px]">{t.dateTime}</td>
                          <td className="py-1.5">
                            <span className="flex items-center gap-1.5">
                              <span className={`w-1.5 h-1.5 rounded-full ${NOZZLE_DOT[t.fuelType]}`} />
                              <span className="text-slate-300 text-[10px]">{FUEL_LABEL(t.fuelType)}</span>
                            </span>
                          </td>
                          <td className="py-1.5 text-right text-slate-300 font-mono text-[10px] pr-2">
                            {t.volume.toFixed(2)}{unitMeasure === 'Galones' ? 'gal' : 'L'}
                          </td>
                          <td className="py-1.5 pr-3 text-right text-white font-mono font-bold text-[11px]">
                            {currencySymbol}{t.amount.toFixed(2)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              {/* ── Ventas a realizar: las marcadas arriba, listas para
                  cobrar. La X solo las desmarca (vuelven a quedar como
                  pendientes normales) — no borra la venta ni la cobra. ── */}
              {sales.some(t => isSelected(t.id)) && (
                <div className="border-t border-slate-800 p-3 shrink-0 space-y-2 bg-slate-950/40">
                  <p className="text-[9px] font-bold text-blue-400 uppercase tracking-widest">Ventas a realizar</p>
                  <ul className="space-y-1 max-h-28 overflow-y-auto">
                    {sales.filter(t => isSelected(t.id)).map(t => (
                      <li key={t.id} className="flex items-center justify-between gap-2 bg-slate-900/70 rounded-lg px-2.5 py-1.5">
                        <span className="flex items-center gap-1.5 min-w-0">
                          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${NOZZLE_DOT[t.fuelType]}`} />
                          <span className="text-[10px] text-slate-300 truncate">{FUEL_LABEL(t.fuelType)} · {t.dateTime}</span>
                        </span>
                        <span className="flex items-center gap-2 shrink-0">
                          <span className="font-mono font-bold text-blue-400 text-[11px]">{currencySymbol}{t.amount.toFixed(2)}</span>
                          <button onClick={() => toggleSaleLine(t)} className="text-slate-500 hover:text-rose-400 cursor-pointer" title="Quitar de la lista">
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </span>
                      </li>
                    ))}
                  </ul>
                  <button
                    onClick={() => collectLines(sales.filter(t => isSelected(t.id)))}
                    className="w-full bg-gradient-to-r from-blue-600 to-blue-700 hover:from-blue-500 hover:to-blue-600 text-white font-sans font-bold text-xs py-2.5 rounded-lg cursor-pointer transition-all shadow-lg"
                  >
                    Cobrar / Facturar ({sales.filter(t => isSelected(t.id)).length} {sales.filter(t => isSelected(t.id)).length === 1 ? 'venta' : 'ventas'} · {currencySymbol}{sales.filter(t => isSelected(t.id)).reduce((s, t) => s + t.amount, 0).toFixed(2)})
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Modal de historial (todas las caras) ── */}
      {showHistory && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/60 p-6" onClick={() => setShowHistory(false)}>
          <div className="w-full max-w-5xl h-[85vh] bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl flex flex-col" onClick={(e) => e.stopPropagation()}>
            <div className="p-4 border-b border-slate-800 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2">
                <History className="w-4 h-4 text-blue-400" />
                <p className="font-sans font-black text-white text-sm">Historial de ventas · Cobradas</p>
              </div>
              <button onClick={() => setShowHistory(false)} aria-label="Cerrar historial" className="text-slate-400 hover:text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-3 border-b border-slate-800 shrink-0 flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={historySearch}
                  onChange={(e) => setHistorySearch(e.target.value)}
                  placeholder="Buscar por cara, combustible, documento, monto..."
                  className="w-full bg-slate-800/70 border border-slate-700/50 rounded-lg pl-9 pr-3 py-2 text-xs text-white placeholder:text-slate-500 focus:outline-none focus:border-blue-500/60"
                />
              </div>
              <div className="flex items-center gap-1.5">
                <label className="text-[9px] text-slate-500 uppercase font-mono">Desde</label>
                <input
                  type="date"
                  value={historyDateFrom}
                  onChange={(e) => setHistoryDateFrom(e.target.value)}
                  max={historyDateTo || undefined}
                  className="bg-slate-800/70 border border-slate-700/50 rounded-lg px-2 py-1.5 text-xs text-white focus:outline-none focus:border-blue-500/60 [color-scheme:dark]"
                />
              </div>
              <div className="flex items-center gap-1.5">
                <label className="text-[9px] text-slate-500 uppercase font-mono">Hasta</label>
                <input
                  type="date"
                  value={historyDateTo}
                  onChange={(e) => setHistoryDateTo(e.target.value)}
                  min={historyDateFrom || undefined}
                  className="bg-slate-800/70 border border-slate-700/50 rounded-lg px-2 py-1.5 text-xs text-white focus:outline-none focus:border-blue-500/60 [color-scheme:dark]"
                />
              </div>
              {(historySearch || historyDateFrom || historyDateTo) && (
                <button
                  type="button"
                  onClick={() => { setHistorySearch(''); setHistoryDateFrom(''); setHistoryDateTo(''); }}
                  className="text-[10px] text-slate-400 hover:text-white font-semibold px-2 py-1.5 cursor-pointer transition-colors"
                >
                  Limpiar
                </button>
              )}
            </div>
            <div className="flex-1 overflow-y-auto">
              {filteredHistory.length === 0 ? (
                <div className="p-10 text-center text-xs text-slate-500">
                  {history.length === 0
                    ? 'Aún no se ha cobrado ninguna venta en este turno.'
                    : 'Sin resultados para el filtro/rango de fechas actual.'}
                </div>
              ) : (
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-slate-900/95 backdrop-blur text-[9px] text-slate-500 uppercase font-mono">
                    <tr>
                      <th className="text-left font-semibold py-2 px-4">Hora</th>
                      <th className="text-left font-semibold py-2">Cara</th>
                      <th className="text-left font-semibold py-2">Combustible</th>
                      <th className="text-left font-semibold py-2">Documento</th>
                      <th className="text-right font-semibold py-2">Lts</th>
                      <th className="text-right font-semibold py-2 px-4">Monto</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredHistory.map(t => (
                      <tr key={t.id} className="border-t border-slate-800/60">
                        <td className="py-2 px-4 text-slate-400 font-mono text-[10px]">{t.dateTime}</td>
                        <td className="py-2 text-slate-300 font-bold">{t.pumpName || `Cara ${t.pumpId}`}</td>
                        <td className="py-2 flex items-center gap-1.5">
                          <span className={`w-1.5 h-1.5 rounded-full ${NOZZLE_DOT[t.fuelType]}`} />
                          <span className="text-slate-300 text-[10px]">{FUEL_LABEL(t.fuelType)}</span>
                        </td>
                        <td className="py-2 text-slate-300 text-[10px]">{t.paymentType || '—'}</td>
                        <td className="py-2 text-right text-slate-300 font-mono text-[10px]">
                          {t.volume.toFixed(2)}{unitMeasure === 'Galones' ? 'gal' : 'L'}
                        </td>
                        <td className="py-2 px-4 text-right text-white font-mono font-bold text-[11px]">
                          {currencySymbol}{t.amount.toFixed(2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
