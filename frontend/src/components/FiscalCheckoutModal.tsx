import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Loader2, Printer, Receipt, Search, X, AlertTriangle, Car, Info } from 'lucide-react';
import { api, printFiscalReceiptWindow } from '../api';
import type { BillingConfig, FiscalDocumentRecord } from '../api/types';
import { CrLocationSelect } from './CrLocationSelect';
import { useCrLocations } from '../hooks/useCrLocations';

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
  initialDocType?: '01' | '03';
  initialPaymentMethod?: string;
  promotionLabel?: string;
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

const PAYMENT_OPTIONS_CR = [
  { code: '01', label: 'Efectivo' },
  { code: '02', label: 'Tarjeta' },
  { code: '04', label: 'SINPE / Transferencia' },
  { code: '03', label: 'Cheque' },
];

const PAYMENT_OPTIONS_PE = [
  { code: '01', label: 'Efectivo' },
  { code: '02', label: 'Tarjeta' },
  { code: '04', label: 'Transferencia / Yape / Plin' },
  { code: '03', label: 'Cheque' },
];

const CR_ID_TYPES = [
  { code: '01', label: 'Cédula Física (9 díg.)' },
  { code: '02', label: 'Cédula Jurídica (10 díg.)' },
  { code: '03', label: 'DIMEX (11-12 díg.)' },
  { code: '04', label: 'NITE (10 díg.)' },
];

const PE_ID_TYPES = [
  { code: '6', label: 'RUC (11 díg.)' },
  { code: '1', label: 'DNI (8 díg.)' },
  { code: '4', label: 'Carnet de Extranjería' },
  { code: '7', label: 'Pasaporte' },
];

function inferCrIdType(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10) return '02';
  if (digits.length === 11 || digits.length === 12) return '03';
  return '01';
}

function fuelShortLabel(ft: string): string {
  if (ft === 'Regular Unleaded') return 'Regular';
  if (ft === 'Premium Unleaded') return 'Súper';
  return ft;
}

export default function FiscalCheckoutModal({
  open,
  config,
  lines,
  initialDocType,
  initialPaymentMethod,
  promotionLabel,
  shiftId,
  cashierName,
  printStationId,
  currencySymbol,
  onClose,
  onConfirmed,
}: FiscalCheckoutModalProps) {
  const orbaReady = Boolean(config.enabled && config.has_api_key);
  const countryCode: 'CR' | 'PE' =
    config.emitter_profile?.tenant?.country_code === 'PE' || config.country_code === 'PE'
      ? 'PE'
      : 'CR';
  const isPe = countryCode === 'PE';
  const effectiveCurrency = isPe ? 'PEN' : 'CRC';
  const displayCur = isPe ? 'S/' : (currencySymbol || '₡');
  const paymentOptions = isPe ? PAYMENT_OPTIONS_PE : PAYMENT_OPTIONS_CR;

  const totalAmount = useMemo(() => lines.reduce((acc, l) => acc + l.amount, 0), [lines]);
  const totalVolume = useMemo(() => lines.reduce((acc, l) => acc + l.volume, 0), [lines]);
  const peAnonBlocked = isPe && totalAmount >= 700;

  const taxPreview = useMemo(() => {
    if (isPe) {
      const gravado = totalAmount / 1.18;
      const igv = totalAmount - gravado;
      return { base: gravado, tax: igv, label: 'IGV (18%)', baseLabel: 'Op. Gravada' };
    }
    return { base: totalAmount, tax: 0, label: 'IVA (0% Ley 8114)', baseLabel: 'Subtotal' };
  }, [isPe, totalAmount]);

  const [docType, setDocType] = useState<'03' | '01'>(initialDocType || '03');
  const [idType, setIdType] = useState<string>(isPe ? '1' : '01');
  const [identification, setIdentification] = useState('');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [province, setProvince] = useState('');
  const [canton, setCanton] = useState('');
  const [district, setDistrict] = useState('');
  const [otrasSenas, setOtrasSenas] = useState('');
  const [activityCode, setActivityCode] = useState('');
  const { parseCrAddressText } = useCrLocations(!isPe);
  const [activities, setActivities] = useState<Array<{ code: string; name: string }>>([]);
  const [plate, setPlate] = useState('');
  const [conditionOfSale, setConditionOfSale] = useState<'01' | '02'>('01');
  const [creditDays, setCreditDays] = useState(15);
  const [paymentMethod, setPaymentMethod] = useState(initialPaymentMethod || '01');
  const [orderReference, setOrderReference] = useState('');
  const [cashReceived, setCashReceived] = useState('');
  const [lookingUp, setLookingUp] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [emittedDoc, setEmittedDoc] = useState<{
    doc: FiscalDocumentRecord;
    contingency: boolean;
    localOnly: boolean;
    printOk: boolean | null;
    printMsg?: string;
  } | null>(null);

  const distinctPumps = useMemo(() => new Set(lines.map(l => l.pump_id)).size, [lines]);
  const cashReceivedNum = parseFloat(cashReceived);
  const hasCashInput = paymentMethod === '01' && conditionOfSale === '01' && cashReceived.trim() !== '' && Number.isFinite(cashReceivedNum);
  const cashDiff = hasCashInput ? cashReceivedNum - totalAmount : 0;

  useEffect(() => {
    if (open) {
      if (initialDocType) setDocType(initialDocType);
      if (initialPaymentMethod) setPaymentMethod(initialPaymentMethod);
      setCashReceived('');
      setOrderReference(`ORD-${lines[0]?.trx_id?.slice(-6) || Date.now().toString().slice(-6)}`);
    }
  }, [open, initialDocType, initialPaymentMethod, lines]);

  useEffect(() => {
    if (isPe) {
      setIdType(docType === '01' ? '6' : '1');
    } else {
      setIdType(identification.trim() ? inferCrIdType(identification) : '01');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [countryCode, docType]);

  if (!open) return null;

  const handleLookup = async () => {
    const clean = identification.trim();
    if (!clean) return;
    if (!orbaReady) {
      setError('FacturacionOrba no está conectado: ingresa los datos del cliente manualmente.');
      return;
    }
    setLookingUp(true);
    setError(null);
    try {
      const res = await api.lookupBillingCustomer(clean);
      if (res.ok && res.data?.found) {
        setName(res.data.name || '');
        if (res.data.identification_type) setIdType(res.data.identification_type);
        else if (!isPe) setIdType(inferCrIdType(clean));
        if (res.data.email) setEmail(res.data.email);
        if (res.data.phone) setPhone(res.data.phone);
        if (!isPe) {
          const parsedCr = parseCrAddressText(res.data.address || '', {
            province: res.data.province || '',
            canton: res.data.canton || '',
            district: res.data.district || '',
            otrasSenas: res.data.otras_senas || '',
          });
          setProvince(parsedCr.provinceCode || res.data.province || '');
          setCanton(parsedCr.cantonCode || res.data.canton || '');
          setDistrict(parsedCr.districtCode || res.data.district || '');
          setOtrasSenas(parsedCr.otrasSenas || res.data.otras_senas || '');
          if (parsedCr.formattedAddress) setAddress(parsedCr.formattedAddress);
          else if (res.data.address) setAddress(res.data.address);
        } else if (res.data.address) {
          setAddress(res.data.address);
        }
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

    const cleanId = identification.trim();
    const cleanDigits = cleanId.replace(/\D/g, '');

    if (isPe) {
      if (targetDocType === '03' && totalAmount >= 700 && (anonymous || !cleanId || cleanId === '00000000')) {
        setError('En Perú, toda Boleta de S/ 700.00 o más requiere ingresar el DNI/CE/RUC del cliente.');
        return;
      }
      if (targetDocType === '01' && (cleanDigits.length !== 11 || !name.trim())) {
        setError('Para Factura Electrónica en Perú ingresa un RUC válido de 11 dígitos y razón social.');
        return;
      }
      if (!anonymous && targetDocType === '03' && cleanId && idType === '1' && cleanDigits.length !== 8) {
        setError('El DNI en Perú debe tener 8 dígitos.');
        return;
      }
    } else {
      if (targetDocType === '01') {
        if (!cleanId || cleanId === '00000000') {
          setError('Para Factura Electrónica en Costa Rica ingresa la cédula del receptor.');
          return;
        }
        if (!name.trim()) {
          setError('Para Factura Electrónica en Costa Rica ingresa el nombre o razón social.');
          return;
        }
        if (!email.trim() || !email.includes('@')) {
          setError('Para Factura Electrónica en Costa Rica ingresa un correo electrónico válido.');
          return;
        }
      }
    }

    setSubmitting(true);
    try {
      const paymentLabel = paymentOptions.find((p) => p.code === paymentMethod)?.label || 'Efectivo';

      // Modo local cuando FacturacionOrba aún no está habilitado / sin API Key
      if (!orbaReady) {
        const refNumber = `LOC-${Date.now().toString().slice(-8)}`;
        const localDoc: FiscalDocumentRecord = {
          id: 0,
          idempotency_key: refNumber,
          shift_id: shiftId || null,
          country_code: countryCode,
          environment: 'LOCAL',
          document_type: targetDocType,
          consecutive: refNumber,
          fiscal_key: '',
          currency: effectiveCurrency,
          condition_of_sale: conditionOfSale,
          credit_days: conditionOfSale === '02' ? creditDays : 0,
          payment_method: paymentMethod,
          payment_label: paymentLabel,
          vehicle_plate: isPe ? plate.trim().toUpperCase() : '',
          cashier_name: cashierName || '',
          pump_label: Array.from(new Set(lines.map(l => l.pump_name))).join(', '),
          receiver: anonymous
            ? { name: 'Clientes Varios', identification: '00000000', identification_type: isPe ? '1' : '01' }
            : {
                identification_type: idType,
                identification: cleanId,
                name: name.trim() || 'Clientes Varios',
                email: email.trim(),
                phone: phone.trim(),
                address: address.trim(),
                ...(!isPe
                  ? {
                      province: province.trim(),
                      canton: canton.trim(),
                      district: district.trim(),
                      otras_senas: otrasSenas.trim(),
                    }
                  : {}),
                activity_code: activityCode.trim(),
              },
          emitter: config.emitter_profile?.tenant
            ? {
                name: config.emitter_profile.tenant.name || '',
                identification: config.emitter_profile.tenant.identification || '',
              }
            : {},
          lines: lines.map((l) => ({
            description: fuelShortLabel(l.fuel_type),
            fuel_type: l.fuel_type,
            quantity: l.volume,
            unit_measure: isPe ? 'GLL' : 'L',
            unit_price: l.volume > 0 ? l.amount / l.volume : l.amount,
            total_line: l.amount,
          })),
          totals: {
            subtotal_gravado: isPe ? taxPreview.base.toFixed(2) : '0.00',
            subtotal_no_sujeto: isPe ? '0.00' : taxPreview.base.toFixed(2),
            tax_total: taxPreview.tax.toFixed(2),
            grand_total: totalAmount.toFixed(2),
            document_title:
              targetDocType === '01'
                ? 'FACTURA ELECTRÓNICA'
                : isPe
                ? 'BOLETA DE VENTA ELECTRÓNICA'
                : 'TIQUETE ELECTRÓNICO',
          },
          status: 'contingency_retry',
          attempts: 0,
          created_at: new Date().toISOString(),
        };

        const printRes = await api.printFiscalReceipt(
          localDoc as unknown as Record<string, unknown>,
          printStationId || null,
        );
        onConfirmed({
          documentType: targetDocType,
          paymentLabel,
          fiscalDoc: localDoc,
          contingency: true,
        });
        setEmittedDoc({
          doc: localDoc,
          contingency: true,
          localOnly: true,
          printOk: printRes.ok,
          printMsg: printRes.ok ? undefined : (printRes.error || 'Tiquetera no disponible'),
        });
        return;
      }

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
              identification: cleanId || undefined,
              name: name.trim() || undefined,
              email: email.trim() || undefined,
              phone: phone.trim() || undefined,
              address: address.trim() || undefined,
              province: !isPe ? (province.trim() || undefined) : undefined,
              canton: !isPe ? (canton.trim() || undefined) : undefined,
              district: !isPe ? (district.trim() || undefined) : undefined,
              otras_senas: !isPe ? (otrasSenas.trim() || undefined) : undefined,
              activity_code: activityCode.trim() || undefined,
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
        localOnly: false,
        printOk: res.print_result ? res.print_result.ok : null,
        printMsg: res.print_result?.message,
      });
    } finally {
      setSubmitting(false);
    }
  };

  if (emittedDoc) {
    const { doc, contingency, localOnly, printOk, printMsg } = emittedDoc;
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
                {localOnly
                  ? 'Cobrado con comprobante local'
                  : contingency
                  ? 'Cobrado en contingencia offline'
                  : 'Comprobante emitido'}
              </h3>
              <p className="text-xs text-slate-400">
                {localOnly
                  ? `Ref.: ${doc.consecutive} (conecta Orba en Ajustes → Facturación para envío fiscal)`
                  : contingency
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
                if (doc.id > 0) {
                  const r = await api.reprintFiscalDocument(doc.id, printStationId || null);
                  if (!r.ok) printFiscalReceiptWindow(doc);
                } else {
                  const r = await api.printFiscalReceipt(
                    doc as unknown as Record<string, unknown>,
                    printStationId || null,
                  );
                  if (!r.ok) printFiscalReceiptWindow(doc);
                }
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
        className="w-full max-w-xl rounded-2xl border border-slate-700 bg-slate-900 text-white shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Receipt className="h-4 w-4 text-blue-400" />
            <div>
              <h3 className="text-sm font-black">
                Facturar / Cobrar ({isPe ? '🇵🇪 Perú · SUNAT UBL 2.1' : '🇨🇷 Costa Rica · Hacienda v4.4'})
              </h3>
              <p className="text-[10px] text-slate-400">
                {lines.length} {lines.length === 1 ? 'despacho' : 'despachos'} · {totalVolume.toFixed(3)} {isPe ? 'GLL' : 'L'} · Total {displayCur}{totalAmount.toFixed(2)}
                {orbaReady && config.es_prueba ? ' · SANDBOX' : ''}
              </p>
            </div>
          </div>
          <button onClick={onClose} aria-label="Cerrar facturación" className="text-slate-400 hover:text-white cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3.5 p-5 max-h-[82vh] overflow-y-auto">
          {!orbaReady && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-950/30 px-3 py-2 text-[11px] text-amber-200">
              <Info className="h-4 w-4 shrink-0 mt-0.5 text-amber-400" />
              <span>
                FacturacionOrba aún no está habilitado/conectado en <strong>Ajustes → Facturación</strong>. Se registrará el cobro e imprimirá el comprobante local con todos los datos fiscales ingresados.
              </span>
            </div>
          )}

          {distinctPumps > 1 && (
            <div className="flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-950/35 px-3 py-2 text-xs font-bold text-amber-200">
              <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
              <span>Combinando despachos de {distinctPumps} caras distintas ({lines.length} líneas). Verifica el total antes de emitir.</span>
            </div>
          )}

          {/* Resumen de transacciones seleccionadas + desglose fiscal */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 text-xs space-y-1.5">
            <div className="max-h-24 overflow-y-auto space-y-1 pr-1">
              {lines.map((l) => (
                <div key={l.trx_id} className="flex items-center justify-between text-[11px] text-slate-300">
              <span className="truncate">
                    {l.pump_name} · {fuelShortLabel(l.fuel_type)} ({l.volume.toFixed(3)} {isPe ? 'GLL' : 'L'})
                  </span>
                  <span className="font-mono font-bold text-white">{displayCur}{l.amount.toFixed(2)}</span>
                </div>
              ))}
            </div>
            {promotionLabel && (
              <div className="rounded-lg border border-amber-500/30 bg-amber-950/30 px-2.5 py-2 text-[11px] text-amber-200">
                Promo asociada a la orden: <strong>{promotionLabel}</strong>. El total no cambia sin una regla fiscal configurada.
              </div>
            )}
            <div className="border-t border-slate-800 pt-1.5 grid grid-cols-3 gap-2 text-[10px]">
              <div>
                <span className="text-slate-500 block">{taxPreview.baseLabel}</span>
                <span className="font-mono font-bold text-slate-200">{displayCur}{taxPreview.base.toFixed(2)}</span>
              </div>
              <div>
                <span className="text-slate-500 block">{taxPreview.label}</span>
                <span className="font-mono font-bold text-slate-200">{displayCur}{taxPreview.tax.toFixed(2)}</span>
              </div>
              <div className="text-right">
                <span className="text-slate-500 block">TOTAL</span>
                <span className="font-mono font-black text-emerald-400 text-xs">{displayCur}{totalAmount.toFixed(2)}</span>
              </div>
            </div>
          </div>

          {/* Botón rápido de 1 clic */}
          <button
            type="button"
            disabled={submitting || peAnonBlocked}
            onClick={() => emitNow('03', true)}
            className="w-full rounded-xl bg-emerald-600 py-2.5 text-xs font-black text-white shadow-lg hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
          >
            {isPe ? 'Boleta rápida — Clientes Varios' : 'Tiquete Electrónico rápido (1 clic)'} · {displayCur}{totalAmount.toFixed(2)}
          </button>
          {peAnonBlocked && (
            <p className="rounded-lg border border-amber-500/40 bg-amber-950/40 px-3 py-2 text-[11px] text-amber-200">
              Boleta ≥ S/ 700.00 en Perú: ingresa el DNI, CE o RUC del cliente para emitir.
            </p>
          )}

          {/* Tipo de comprobante nominativo */}
          <div>
            <label className="mb-1.5 block text-[10px] font-bold uppercase tracking-wider text-slate-400">Tipo de documento</label>
            <div className="grid grid-cols-4 gap-2">
            <button
              type="button"
              onClick={() => setDocType('03')}
              className={`rounded-xl border py-2 text-xs font-bold cursor-pointer ${
                docType === '03'
                  ? 'border-blue-500 bg-blue-600/20 text-blue-300'
                  : 'border-slate-700 bg-slate-800/60 text-slate-400'
              }`}
            >
              <span className="block text-sm font-black">TE</span>
              <span className="text-[10px] font-normal">{isPe ? 'Boleta' : 'Tiquete'} · 03</span>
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
              <span className="block text-sm font-black">FE</span>
              <span className="text-[10px] font-normal">Factura · 01</span>
            </button>
            <button type="button" disabled className="cursor-not-allowed rounded-xl border border-slate-800 bg-slate-950/40 py-2 text-slate-600">
              <span className="block text-sm font-black">NC</span>
              <span className="text-[10px]">Desde documento</span>
            </button>
            <button type="button" disabled className="cursor-not-allowed rounded-xl border border-slate-800 bg-slate-950/40 py-2 text-slate-600">
              <span className="block text-sm font-black">ND</span>
              <span className="text-[10px]">Desde documento</span>
            </button>
            </div>
            <p className="mt-1.5 text-[10px] text-slate-500">NC y ND se habilitan desde el documento emitido para conservar las reglas fiscales existentes.</p>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1.4fr]">
            <div className="rounded-xl border border-blue-500/30 bg-blue-950/20 px-3 py-2">
              <span className="block text-[10px] font-bold uppercase tracking-wider text-blue-300">Orden de cobro</span>
              <span className="font-mono text-sm font-black text-white">{orderReference}</span>
            </div>
            <div className="rounded-xl border border-slate-700 bg-slate-800/60 px-3 py-2">
              <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-500">Origen</span>
              <span className="text-xs font-semibold text-slate-300">{new Set(lines.map((line) => line.pump_id)).size === 1 ? `${lines[0]?.pump_name} · ventas seleccionadas` : 'Ventas agrupadas de varias caras'}</span>
            </div>
          </div>

          {/* Tipo y número de identificación + lookup */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[175px_1fr_auto]">
            <select
              value={idType}
              onChange={(e) => setIdType(e.target.value)}
              className="rounded-xl border border-slate-700 bg-slate-800 px-2.5 py-2 text-xs text-white focus:border-blue-500 focus:outline-none"
            >
              {(isPe ? PE_ID_TYPES : CR_ID_TYPES).map((t) => (
                <option key={t.code} value={t.code}>{t.label}</option>
              ))}
            </select>
            <input
              value={identification}
              onChange={(e) => {
                const v = e.target.value;
                setIdentification(v);
                if (!isPe && v.replace(/\D/g, '').length >= 9) {
                  setIdType(inferCrIdType(v));
                }
              }}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleLookup(); } }}
              placeholder={isPe ? 'RUC (11 díg.) / DNI (8 díg.)' : 'Cédula física o jurídica'}
              className="rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 font-mono text-xs text-white placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={handleLookup}
              disabled={lookingUp}
              className="flex items-center justify-center gap-1 rounded-xl bg-slate-700 px-3 py-2 text-xs font-bold hover:bg-slate-600 cursor-pointer"
            >
              {lookingUp ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
              Buscar
            </button>
          </div>

          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Nombre completo / Razón social del cliente"
            className="w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
          />

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={!isPe && docType === '01' ? 'Correo electrónico (obligatorio FE CR)' : 'Correo electrónico (opcional)'}
              className="w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
            />
            {isPe ? (
              <div className="relative">
                <Car className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  value={plate}
                  onChange={(e) => setPlate(e.target.value.toUpperCase())}
                  placeholder="Placa / Matrícula (attr. 7000)"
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

          {isPe ? (
            <input
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="Dirección fiscal del cliente (recomendada en Factura)"
              className="w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
            />
          ) : (
            <CrLocationSelect
              theme="dark"
              valueMode="code"
              compact
              province={province}
              canton={canton}
              district={district}
              otrasSenas={otrasSenas}
              onChange={(next) => {
                setProvince(next.province);
                setCanton(next.canton);
                setDistrict(next.district);
                setOtrasSenas(next.otrasSenas);
                setAddress(next.formattedAddress);
              }}
            />
          )}

          {/* Actividad económica del receptor (Costa Rica v4.4) */}
          {!isPe && (
            <div className="space-y-1.5">
              <label className="block text-[10px] font-bold uppercase text-slate-400">
                Actividad económica del receptor (CR v4.4 — 6 dígitos)
              </label>
              {activities.length > 0 ? (
                <select
                  value={activityCode}
                  onChange={(e) => setActivityCode(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-white focus:border-blue-500 focus:outline-none"
                >
                  {activities.map((a) => (
                    <option key={a.code} value={a.code}>{a.code} — {a.name}</option>
                  ))}
                </select>
              ) : (
                <input
                  value={activityCode}
                  onChange={(e) => setActivityCode(e.target.value.replace(/[^\d.]/g, '').slice(0, 10))}
                  placeholder="Ej. 492301 (opcional si no es contribuyente)"
                  className="w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 font-mono text-xs text-white placeholder:text-slate-500 focus:border-blue-500 focus:outline-none"
                />
              )}
            </div>
          )}

          {/* Condición y medio de pago (1 toque) */}
          <div className="space-y-2">
            <label className="block text-[10px] font-bold uppercase text-slate-400">Medio de pago</label>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {paymentOptions.map((p) => (
                <button
                  key={p.code}
                  type="button"
                  onClick={() => setPaymentMethod(p.code)}
                  className={`min-h-10 rounded-xl border px-2 text-xs font-bold cursor-pointer transition-colors ${
                    paymentMethod === p.code
                      ? 'border-emerald-500 bg-emerald-600/25 text-emerald-200'
                      : 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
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
            {paymentMethod === '01' && conditionOfSale === '01' && (
              <div>
                <label className="mb-1 block text-[10px] font-bold uppercase text-slate-400">Recibe efectivo ({displayCur})</label>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={cashReceived}
                    onChange={(e) => setCashReceived(e.target.value)}
                    placeholder={totalAmount.toFixed(0)}
                    className="w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 font-mono text-xs font-bold text-white focus:border-emerald-500 focus:outline-none"
                  />
                  {hasCashInput && (
                    <span className={`shrink-0 text-xs font-black font-mono ${cashDiff >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {cashDiff >= 0 ? `Vuelto ${displayCur}${cashDiff.toFixed(2)}` : `Falta ${displayCur}${Math.abs(cashDiff).toFixed(2)}`}
                    </span>
                  )}
                </div>
              </div>
            )}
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
