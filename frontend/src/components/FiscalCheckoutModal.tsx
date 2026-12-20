import { useState } from 'react';
import { CheckCircle2, Loader2, Printer, Receipt, Search, X, AlertTriangle, Car } from 'lucide-react';
import { api, printFiscalReceiptWindow } from '../api';
import type { BillingConfig, FiscalDocumentRecord } from '../api/types';

export interface CheckoutLineDraft {
  trx_id: string;
  pump_id: number;
  pump_name: string;
  fuel_type: string;
  volume: number;
  amount: number;
}

interface FiscalCheckoutModalProps {
  open: boolean;
  config: BillingConfig;
  lines: CheckoutLineDraft[];
  shiftId?: string;
  cashierName?: string;
  printStationId?: string | null;
  currencySymbol: string;
  onClose: () => void;
  onConfirmed: (result: {
    documentType: '01' | '03';
    paymentLabel: string;
    fiscalDoc: FiscalDocumentRecord;
    contingency: boolean;
  }) => void;
}

const PAYMENT_OPTIONS = [
  { code: '01', label: 'Efectivo' },
  { code: '02', label: 'Tarjeta' },
  { code: '04', label: 'Transferencia / SINPE' },
  { code: '03', label: 'Cheque' },
];

export default function FiscalCheckoutModal({
  open,
  config,
  lines,
  shiftId,
  cashierName,
  printStationId,
  currencySymbol,
  onClose,
  onConfirmed,
}: FiscalCheckoutModalProps) {
  const isPe = config.country_code === 'PE';
  const totalAmount = lines.reduce((acc, l) => acc + l.amount, 0);
  const peAnonBlocked = isPe && totalAmount >= 700;

  const [docType, setDocType] = useState<'03' | '01'>('03');
  const [identification, setIdentification] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [activityCode, setActivityCode] = useState('');
  const [activities, setActivities] = useState<Array<{ code: string; name: string }>>([]);
  const [idType, setIdType] = useState('');
  const [plate, setPlate] = useState('');
  const [conditionOfSale, setConditionOfSale] = useState<'01' | '02'>('01');
  const [creditDays, setCreditDays] = useState(15);
  const [paymentMethod, setPaymentMethod] = useState('01');
  const [lookingUp, setLookingUp] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [emittedDoc, setEmittedDoc] = useState<{
    doc: FiscalDocumentRecord;
    contingency: boolean;
    printOk: boolean | null;
    printMsg?: string;
  } | null>(null);

  if (!open) return null;

  const handleLookup = async () => {
    const clean = identification.trim();
    if (!clean) return;
    setLookingUp(true);
    setError(null);
    try {
      const res = await api.lookupBillingCustomer(clean);
      if (res.ok && res.data?.found) {
        setName(res.data.name || '');
        setIdType(res.data.identification_type || '');
        if (res.data.email) setEmail(res.data.email);
        if (res.data.phone) setPhone(res.data.phone);
        if (res.data.address) setAddress(res.data.address);
        if (res.data.activities && res.data.activities.length > 0) {
          setActivities(res.data.activities);
          setActivityCode(res.data.selected_activity_code || res.data.activities[0].code);
        }
      } else {
        setError('Cliente no encontrado; puedes ingresar los datos manualmente.');
      }
    } finally {
      setLookingUp(false);
    }
  };

  const emitNow = async (overrideDocType?: '01' | '03', anonymous = false) => {
    const targetDocType = overrideDocType ?? docType;
    setError(null);

    if (isPe && targetDocType === '03' && totalAmount >= 700 && (anonymous || !identification.trim())) {
      setError('En Perú, toda Boleta de S/ 700.00 o más requiere ingresar el DNI/RUC del cliente.');
      return;
    }
    if (isPe && targetDocType === '01' && (identification.trim().length !== 11 || !name.trim())) {
      setError('Para Factura Electrónica en Perú ingresa un RUC de 11 dígitos y razón social.');
      return;
    }
    if (!isPe && targetDocType === '01' && (!identification.trim() || !name.trim() || !email.includes('@'))) {
      setError('Para Factura Electrónica en Costa Rica ingresa cédula, nombre y correo electrónico.');
      return;
    }

    setSubmitting(true);
    try {
      const paymentLabel = PAYMENT_OPTIONS.find((p) => p.code === paymentMethod)?.label || 'Efectivo';
      const res = await api.emitFiscalDocument({
        document_type: targetDocType,
        lines: lines.map((l) => ({
          trx_id: l.trx_id,
          pump_id: l.pump_id,
          pump_name: l.pump_name,
          fuel_type: l.fuel_type,
          volume: l.volume,
          amount: l.amount,
        })),
        receiver: anonymous
          ? undefined
          : {
              identification_type: idType || undefined,
              identification: identification.trim() || undefined,
              name: name.trim() || undefined,
              email: email.trim() || undefined,
              phone: phone.trim() || undefined,
              address: address.trim() || undefined,
              activity_code: activityCode || undefined,
            },
        payment_method: paymentMethod,
        payment_label: paymentLabel,
        condition_of_sale: conditionOfSale,
        credit_days: conditionOfSale === '02' ? creditDays : 0,
        vehicle_plate: isPe ? plate.trim().toUpperCase() : '',
        shift_id: shiftId,
        cashier_name: cashierName,
        print_receipt: config.auto_print,
        print_station_id: printStationId || null,
      });

      if (!res.ok || !res.data) {
        setError(res.error || 'No se pudo emitir el comprobante electrónico.');
        return;
      }

      const contingency = Boolean(res.contingency);
      onConfirmed({
        documentType: targetDocType,
        paymentLabel,
        fiscalDoc: res.data,
        contingency,
      });
      setEmittedDoc({
        doc: res.data,
        contingency,
        printOk: res.print_result ? res.print_result.ok : null,
        printMsg: res.print_result?.message,
      });
    } finally {
      setSubmitting(false);
    }
  };

  if (emittedDoc) {
    const { doc, contingency, printOk, printMsg } = emittedDoc;
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
        <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-6 text-white shadow-2xl">
          <div className="flex items-center gap-3">
            {contingency ? (
              <AlertTriangle className="h-8 w-8 text-amber-400 shrink-0" />
            ) : (
              <CheckCircle2 className="h-8 w-8 text-emerald-400 shrink-0" />
            )}
            <div>
              <h3 className="text-base font-black">
                {contingency ? 'Cobrado en contingencia offline' : 'Comprobante emitido'}
              </h3>
              <p className="text-xs text-slate-400">
                {contingency
                  ? 'Sin conexión con Orba. Se reintentará automáticamente sin duplicar.'
                  : doc.consecutive || doc.fiscal_key}
              </p>
            </div>
          </div>

          {!contingency && doc.fiscal_key && (
            <p className="mt-3 break-all rounded-lg bg-slate-800 px-3 py-2 font-mono text-[10px] text-slate-300">
              Clave: {doc.fiscal_key}
            </p>
          )}
          {printOk === false && (
            <p className="mt-3 rounded-lg border border-amber-500/40 bg-amber-950/40 px-3 py-2 text-[11px] text-amber-200">
              Tiquetera no disponible ({printMsg}). Puedes imprimir desde el navegador.
            </p>
          )}

          <div className="mt-5 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={async () => {
                const r = await api.reprintFiscalDocument(doc.id, printStationId || null);
                if (!r.ok) printFiscalReceiptWindow(doc);
              }}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-3 py-2.5 text-xs font-bold hover:bg-blue-500 cursor-pointer"
            >
              <Printer className="h-4 w-4" /> Reimprimir térmica
            </button>
            <button
              type="button"
              onClick={() => printFiscalReceiptWindow(doc)}
              className="rounded-xl border border-slate-600 px-3 py-2.5 text-xs font-bold text-slate-200 hover:bg-slate-800 cursor-pointer"
            >
              Ver / Navegador
            </button>
            <button
              type="button"
              onClick={onClose}
              className="w-full rounded-xl bg-slate-700 py-2.5 text-xs font-bold text-white hover:bg-slate-600 cursor-pointer"
            >
              Listo
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={onClose}>
      <div
        className="w-full max-w-lg rounded-2xl border border-slate-700 bg-slate-900 text-white shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Receipt className="h-4 w-4 text-blue-400" />
            <div>
              <h3 className="text-sm font-black">Cobro Fiscal ({isPe ? '🇵🇪 SUNAT' : '🇨🇷 Hacienda v4.4'})</h3>
              <p className="text-[10px] text-slate-400">
                {lines.length} {lines.length === 1 ? 'despacho' : 'despachos'} · Total {currencySymbol}{totalAmount.toFixed(2)}
                {config.es_prueba ? ' · SANDBOX' : ''}
              </p>
            </div>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5 max-h-[80vh] overflow-y-auto">
          {/* Botón rápido de 1 clic */}
          <button
            type="button"
            disabled={submitting || peAnonBlocked}
            onClick={() => emitNow('03', true)}
            className="w-full rounded-xl bg-emerald-600 py-3 text-xs font-black text-white shadow-lg hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
          >
            {isPe ? 'Boleta rápida — Clientes Varios' : 'Tiquete Electrónico rápido (1 clic)'} · {currencySymbol}{totalAmount.toFixed(2)}
          </button>
          {peAnonBlocked && (
            <p className="rounded-lg border border-amber-500/40 bg-amber-950/40 px-3 py-2 text-[11px] text-amber-200">
              Boleta ≥ S/ 700.00 en Perú: ingresa el DNI o RUC del cliente para emitir.
            </p>
          )}

          {/* Tipo de comprobante nominativo */}
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setDocType('03')}
              className={`rounded-xl border py-2 text-xs font-bold cursor-pointer ${
                docType === '03'
                  ? 'border-blue-500 bg-blue-600/20 text-blue-300'
                  : 'border-slate-700 bg-slate-800/60 text-slate-400'
              }`}
            >
              {isPe ? 'Boleta (03) con datos' : 'Tiquete (03) con datos'}
            </button>
            <button
              type="button"
              onClick={() => setDocType('01')}
              className={`rounded-xl border py-2 text-xs font-bold cursor-pointer ${
                docType === '01'
                  ? 'border-blue-500 bg-blue-600/20 text-blue-300'
                  : 'border-slate-700 bg-slate-800/60 text-slate-400'
              }`}
            >
              Factura Electrónica (01)
            </button>
          </div>

          {/* Lookup de cliente */}
          <div className="flex gap-2">
            <input
              value={identification}
              onChange={(e) => setIdentification(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleLookup(); } }}
              placeholder={isPe ? 'RUC (11 díg.) o DNI (8 díg.)' : 'Cédula física o jurídica'}
              className="flex-1 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 font-mono text-xs text-white placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={handleLookup}
              disabled={lookingUp}
              className="flex items-center gap-1 rounded-xl bg-slate-700 px-3 py-2 text-xs font-bold hover:bg-slate-600 cursor-pointer"
            >
              {lookingUp ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
              Buscar
            </button>
          </div>

          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Nombre / Razón social del cliente"
            className="w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
          />

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={!isPe && docType === '01' ? 'Correo electrónico (obligatorio)' : 'Correo electrónico (opcional)'}
              className="w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
            />
            {isPe ? (
              <div className="relative">
                <Car className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  value={plate}
                  onChange={(e) => setPlate(e.target.value.toUpperCase())}
                  placeholder="Placa / Matrícula (opc.)"
                  className="w-full rounded-xl border border-slate-700 bg-slate-800 pl-8 pr-3 py-2 font-mono text-xs text-white placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                />
              </div>
            ) : (
              <input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="Teléfono (opcional)"
                className="w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
              />
            )}
          </div>

          {!isPe && activities.length > 0 && (
            <select
              value={activityCode}
              onChange={(e) => setActivityCode(e.target.value)}
              className="w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-white focus:border-blue-500 focus:outline-none"
            >
              {activities.map((a) => (
                <option key={a.code} value={a.code}>{a.code} — {a.name}</option>
              ))}
            </select>
          )}

          {/* Condición y medio de pago */}
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="mb-1 block text-[10px] font-bold uppercase text-slate-400">Medio de pago</label>
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
                className="w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-white"
              >
                {PAYMENT_OPTIONS.map((p) => (
                  <option key={p.code} value={p.code}>{p.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-[10px] font-bold uppercase text-slate-400">Condición de venta</label>
              <select
                value={conditionOfSale}
                onChange={(e) => setConditionOfSale(e.target.value as '01' | '02')}
                className="w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-white"
              >
                <option value="01">Contado</option>
                <option value="02">Crédito</option>
              </select>
            </div>
          </div>

          {conditionOfSale === '02' && (
            <div className="flex items-center gap-2 text-xs">
              <span className="text-slate-400">Días de crédito:</span>
              <input
                type="number"
                min={1}
                value={creditDays}
                onChange={(e) => setCreditDays(Math.max(1, Number(e.target.value) || 15))}
                className="w-20 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 font-mono text-white"
              />
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs text-rose-200">
              {error}
            </div>
          )}

          <button
            type="button"
            disabled={submitting}
            onClick={() => emitNow(docType, false)}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 py-3 text-xs font-black text-white shadow-lg hover:bg-blue-500 disabled:opacity-60 cursor-pointer"
          >
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Printer className="h-4 w-4" />}
            Emitir {docType === '01' ? 'Factura Electrónica' : isPe ? 'Boleta' : 'Tiquete'} e imprimir
          </button>
        </div>
      </div>
    </div>
  );
}
