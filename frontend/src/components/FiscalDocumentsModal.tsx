import { useCallback, useEffect, useState } from 'react';
import { FileText, Loader2, Printer, RefreshCw, RotateCcw, Search, X } from 'lucide-react';
import { api, printFiscalReceiptWindow } from '../api';
import type { FiscalDocumentRecord } from '../api/types';

interface FiscalDocumentsModalProps {
  open: boolean;
  onClose: () => void;
  printStationId?: string | null;
}

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  accepted: { label: 'Aceptado', cls: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30' },
  accepted_with_observations: { label: 'Aceptado c/ obs.', cls: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30' },
  sent: { label: 'Enviado', cls: 'bg-blue-500/20 text-blue-300 border-blue-500/30' },
  contingency_retry: { label: 'Pendiente offline', cls: 'bg-amber-500/20 text-amber-300 border-amber-500/30' },
  rejected: { label: 'Rechazado', cls: 'bg-rose-500/20 text-rose-300 border-rose-500/30' },
  voided: { label: 'Anulado (NC)', cls: 'bg-slate-600/30 text-slate-300 border-slate-500/30' },
};

export default function FiscalDocumentsModal({ open, onClose, printStationId }: FiscalDocumentsModalProps) {
  const [docs, setDocs] = useState<FiscalDocumentRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [busyId, setBusyId] = useState<number | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listFiscalDocuments({ search: search.trim() || undefined, limit: 100 });
      if (res.ok && res.data) setDocs(res.data);
    } finally {
      setLoading(false);
    }
  }, [search]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  if (!open) return null;

  const handleReprint = async (doc: FiscalDocumentRecord) => {
    setBusyId(doc.id);
    setMsg(null);
    try {
      const r = await api.reprintFiscalDocument(doc.id, printStationId || null);
      if (!r.ok) {
        setMsg(`Tiquetera falló (${r.error}). Abriendo respaldo en navegador.`);
        printFiscalReceiptWindow(doc);
      } else {
        setMsg(`Comprobante ${doc.consecutive || doc.id} reimpreso.`);
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleRetry = async (doc: FiscalDocumentRecord) => {
    setBusyId(doc.id);
    setMsg(null);
    try {
      const r = await api.retryFiscalDocument(doc.id, { print_receipt: true, print_station_id: printStationId || null });
      if (!r.ok) {
        setMsg(`Error reintentando: ${r.error}`);
      } else {
        setMsg(r.contingency ? 'Aún sin conexión; permanece en cola offline.' : 'Comprobante emitido correctamente.');
      }
      await load();
    } finally {
      setBusyId(null);
    }
  };

  const handleCreditNote = async (doc: FiscalDocumentRecord) => {
    const reason = window.prompt('Motivo de la Nota de Crédito (anulación):', 'Anulación de la operación');
    if (!reason) return;
    setBusyId(doc.id);
    setMsg(null);
    try {
      const r = await api.emitCreditNote(doc.id, {
        cod_motivo: '01',
        des_motivo: reason,
        print_receipt: true,
        print_station_id: printStationId || null,
      });
      if (!r.ok) {
        setMsg(`Error emitiendo NC: ${r.error}`);
      } else {
        setMsg(`Nota de Crédito emitida (${r.data?.consecutive || ''}).`);
      }
      await load();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={onClose}>
      <div
        className="flex h-[82vh] w-full max-w-5xl flex-col rounded-2xl border border-slate-700 bg-slate-900 text-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-blue-400" />
            <h3 className="text-sm font-black">Comprobantes Fiscales (FacturacionOrba)</h3>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center gap-2 border-b border-slate-800 px-4 py-3">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void load(); }}
              placeholder="Buscar por consecutivo, clave, placa o surtidor..."
              className="w-full rounded-lg border border-slate-700 bg-slate-800 pl-8 pr-3 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={() => void load()}
            className="flex items-center gap-1 rounded-lg bg-slate-700 px-3 py-1.5 text-xs font-bold hover:bg-slate-600 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Actualizar
          </button>
        </div>

        {msg && (
          <div className="mx-4 mt-2 rounded-lg border border-blue-500/30 bg-blue-950/40 px-3 py-1.5 text-[11px] text-blue-200">
            {msg}
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-2">
          {docs.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              {loading ? 'Cargando comprobantes...' : 'No hay comprobantes fiscales registrados.'}
            </div>
          ) : (
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-slate-900 text-[10px] uppercase text-slate-500">
                <tr>
                  <th className="py-2 px-3 text-left">Fecha</th>
                  <th className="py-2 text-left">Turno</th>
                  <th className="py-2 text-left">Tipo / Número</th>
                  <th className="py-2 text-left">Cliente</th>
                  <th className="py-2 text-right">Total</th>
                  <th className="py-2 text-center">Estado</th>
                  <th className="py-2 px-3 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {docs.map((doc) => {
                  const badge = STATUS_BADGE[doc.status] || { label: doc.status, cls: 'bg-slate-700 text-slate-300 border-slate-600' };
                  const typeLbl = doc.document_type === '01' ? 'FE' : doc.document_type === '07' ? 'NC' : (doc.country_code === 'PE' ? 'BV' : 'TE');
                  const totalVal = String((doc.totals as Record<string, unknown>)?.grand_total ?? '0.00');
                  return (
                    <tr key={doc.id} className="hover:bg-slate-800/40">
                      <td className="py-2 px-3 font-mono text-[10px] text-slate-400">
                        {(doc.emitted_at || doc.created_at || '').slice(0, 16).replace('T', ' ')}
                      </td>
                      <td className="py-2 font-mono text-[10px] text-slate-400">
                        {doc.shift_id || '—'}
                      </td>
                      <td className="py-2">
                        <span className="font-bold text-white">{typeLbl}</span>{' '}
                        <span className="font-mono text-[11px] text-slate-300">{doc.consecutive || `#${doc.id}`}</span>
                        {doc.vehicle_plate && <span className="ml-1.5 text-[10px] text-amber-300">Placa: {doc.vehicle_plate}</span>}
                      </td>
                      <td className="py-2 text-[11px] text-slate-300">
                        {doc.receiver?.rznSocial || doc.receiver?.name || 'Clientes Varios'}
                      </td>
                      <td className="py-2 text-right font-mono font-bold text-white">
                        {doc.currency} {totalVal}
                      </td>
                      <td className="py-2 text-center">
                        <span className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-bold ${badge.cls}`}>
                          {badge.label}
                        </span>
                        {doc.last_error && (
                          <p
                            title={doc.last_error}
                            className="mt-1 max-w-[240px] mx-auto truncate text-[10px] text-rose-300"
                          >
                            {doc.last_error}
                          </p>
                        )}
                      </td>
                      <td className="py-2 px-3 text-right">
                        <div className="inline-flex gap-1">
                          <button
                            disabled={busyId === doc.id}
                            onClick={() => handleReprint(doc)}
                            title="Reimprimir térmica"
                            className="rounded-lg bg-slate-800 p-1.5 text-slate-200 hover:bg-blue-600 cursor-pointer"
                          >
                            {busyId === doc.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Printer className="h-3.5 w-3.5" />}
                          </button>
                          {(doc.status === 'contingency_retry' || doc.status === 'rejected') && (
                            <button
                              disabled={busyId === doc.id}
                              onClick={() => handleRetry(doc)}
                              title="Reintentar emisión"
                              className="rounded-lg bg-amber-600/30 p-1.5 text-amber-200 hover:bg-amber-600 cursor-pointer"
                            >
                              <RefreshCw className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {(doc.document_type === '01' || doc.document_type === '03') &&
                            (doc.status === 'sent' || doc.status === 'accepted' || doc.status === 'accepted_with_observations') && (
                              <button
                                disabled={busyId === doc.id}
                                onClick={() => handleCreditNote(doc)}
                                title="Emitir Nota de Crédito"
                                className="rounded-lg bg-rose-600/30 p-1.5 text-rose-200 hover:bg-rose-600 cursor-pointer"
                              >
                                <RotateCcw className="h-3.5 w-3.5" />
                              </button>
                            )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
