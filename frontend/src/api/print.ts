import { api } from "./client";

export interface ReceiptData {
  docType: "ticket" | "factura";
  docNumber: string;
  stationName?: string;
  stationRuc?: string;
  shiftId?: string;
  pumpName: string;
  fuelType: string;
  volumeGal: number;
  unitPrice: number;
  totalAmount: number;
  paymentType: string;
  cashierName?: string;
  clientName?: string;
  clientRuc?: string;
  dateTime?: string;
  currencySymbol?: string;
}

const FUEL_LABELS: Record<string, string> = {
  "Regular Unleaded": "Gasolina Regular 87",
  "Premium Unleaded": "Gasolina Super Premium 93",
  Diesel: "Diesel B5",
  Kerosene: "Queroseno",
};

export function printReceiptWindow(r: ReceiptData): void {
  const now = r.dateTime ||
    new Date().toLocaleString("es-GT", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  const fuelLabel = FUEL_LABELS[r.fuelType] || r.fuelType;
  const docLabel = r.docType === "factura"
    ? "FACTURA ELECTRÓNICA"
    : "BOLETA DE VENTA";
  const stName = r.stationName || "GASNOVA OUTLET";
  const stRuc = r.stationRuc || "20459871402";
  const currencySymbol = r.currencySymbol || "$";

  const html = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <title>${docLabel} ${r.docNumber}</title>
  <style>
    @page { size: 80mm auto; margin: 2mm 3mm; }
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: 'Courier New', Courier, monospace;
      font-size: 10pt;
      width: 76mm;
      color: #000;
    }
    .center  { text-align: center; }
    .right   { text-align: right; }
    .bold    { font-weight: bold; }
    .xl      { font-size: 13pt; font-weight: 900; }
    .divider { border-top: 1px dashed #000; margin: 3px 0; }
    .divider-solid { border-top: 1px solid #000; margin: 3px 0; }
    .row     { display: flex; justify-content: space-between; }
    .mt      { margin-top: 4px; }
    .mb      { margin-bottom: 4px; }
    .block   { display: block; }
    .total-row { font-size: 12pt; font-weight: 900; }
  </style>
</head>
<body>
  <div class="center bold mt mb">⛽ ${stName}</div>
  <div class="center" style="font-size:8pt">R.U.C. ${stRuc} · ESTACIÓN DE SERVICIO</div>
  <div class="divider-solid mt"></div>
  <div class="center bold mb">${docLabel}</div>
  <div class="center mb">N° ${r.docNumber}</div>
  <div class="divider"></div>
  <div class="row"><span>FECHA:</span><span>${now}</span></div>
  <div class="row"><span>SURTIDOR:</span><span>${r.pumpName}</span></div>
  ${r.shiftId ? `<div class="row"><span>TURNO:</span><span>${r.shiftId}</span></div>` : ""}
  ${r.cashierName ? `<div class="row"><span>CAJERO:</span><span>${r.cashierName}</span></div>` : ""}
  <div class="divider"></div>
  ${r.docType === "factura" && r.clientName ? `
  <div class="block bold">CLIENTE:</div>
  <div class="block">${r.clientName}</div>
  ${r.clientRuc ? `<div class="row"><span>RUC:</span><span>${r.clientRuc}</span></div>` : ""}
  <div class="divider"></div>
  ` : ""}
  <div class="block bold mb">PRODUCTO:</div>
  <div class="block mb">${fuelLabel}</div>
  <div class="divider"></div>
  <div class="row"><span>GALONES:</span><span>${r.volumeGal.toFixed(3)} Gal</span></div>
  <div class="row"><span>PRECIO/GAL:</span><span>${currencySymbol}${r.unitPrice.toFixed(3)}</span></div>
  <div class="divider"></div>
  <div class="row total-row mt mb"><span>TOTAL:</span><span>${currencySymbol}${r.totalAmount.toFixed(2)}</span></div>
  <div class="row"><span>FORMA PAGO:</span><span>${r.paymentType}</span></div>
  <div class="divider-solid mt mb"></div>
  <div class="center mb">¡Gracias por su preferencia!</div>
  <div class="center" style="font-size:8pt">Conserve este comprobante</div>
  <div class="center" style="font-size:7pt; margin-top:3px; color:#555">Representación impresa de comprobante electrónico</div>
  <br><br>
</body>
</html>`;

  const w = window.open(
    "",
    "_blank",
    "width=320,height=600,scrollbars=no,toolbar=no,menubar=no",
  );
  if (!w) {
    alert("Permita las ventanas emergentes para imprimir el comprobante.");
    return;
  }
  w.document.open();
  w.document.write(html);
  w.document.close();
  w.onload = () => {
    w.focus();
    w.print();
  };
}

export async function printReceiptWithFallback(
  r: ReceiptData,
): Promise<void> {
  const backendRes = await api.printReceipt({
    doc_type: r.docType,
    doc_number: r.docNumber,
    shift_id: r.shiftId,
    pump_name: r.pumpName,
    fuel_type: r.fuelType,
    volume_gal: r.volumeGal,
    unit_price: r.unitPrice,
    total_amount: r.totalAmount,
    payment_type: r.paymentType,
    cashier_name: r.cashierName,
    client_name: r.clientName,
    client_ruc: r.clientRuc,
  });
  if (!backendRes.ok) {
    printReceiptWindow(r);
  }
}

export interface PrintableFiscalDoc {
  id?: number;
  idempotency_key?: string | null;
  ticket_html_b64?: string | null;
  consecutive?: string | null;
  serie?: string | null;
  correlativo?: string | null;
  fiscal_key?: string | null;
  digest_hash?: string | null;
  qr_string?: string | null;
  cpe_query_url?: string | null;
  cpe_user?: string | null;
  cpe_pass?: string | null;
  document_type?: string;
  environment?: string;
  status?: string;
  country_code?: string;
  currency?: string;
  condition_of_sale?: string;
  credit_days?: number;
  payment_method?: string;
  payment_label?: string | null;
  vehicle_plate?: string | null;
  cashier_name?: string | null;
  pump_label?: string | null;
  shift_id?: string | null;
  emitted_at?: string | null;
  created_at?: string | null;
  dispensed_at?: string | null;
  notes?: string | null;
  extra_fields?: Array<{ label: string; value: string }>;
  observations?: string | null;
  emitter?: Record<string, string>;
  receiver?: Record<string, string>;
  reference?: {
    document_type?: string;
    number?: string;
    code?: string;
    reason?: string;
  } | null;
  totals?: Record<string, unknown>;
  lines?: Array<Record<string, unknown>>;
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function decodeBase64Utf8(raw: string): string {
  try {
    return decodeURIComponent(escape(atob(raw)));
  } catch {
    return atob(raw);
  }
}

function decodeDigestHash(raw?: string | null): string {
  const val = String(raw || "").trim();
  if (!val) return "";
  try {
    const decoded = atob(val).trim();
    if (decoded && decoded.length >= 16 && /^[A-Za-z0-9+/=_-]+$/.test(decoded)) {
      return decoded;
    }
  } catch {
    // Mantener valor original si no está doblemente codificado
  }
  return val;
}

function extractQrImageFromTicketHtml(ticketHtmlB64?: string | null): string {
  if (!ticketHtmlB64) return "";
  try {
    const decoded = decodeBase64Utf8(ticketHtmlB64);
    const match = decoded.match(/<img[^>]+src=['"](data:image\/[^'"]+)['"][^>]*>/i);
    return match ? match[1] : "";
  } catch {
    return "";
  }
}

function fiscalCurrencySymbol(currency: string): string {
  const map: Record<string, string> = {
    PEN: "S/",
    CRC: "₡",
    GTQ: "Q",
    USD: "$",
  };
  return map[currency.toUpperCase()] || currency || "$";
}

function fiscalPaymentLabel(code?: string, fallback?: string | null): string {
  if (fallback && fallback.trim()) return fallback.trim();
  const map: Record<string, string> = {
    "01": "Efectivo",
    "02": "Tarjeta",
    "03": "Cheque",
    "04": "Transferencia / Depósito",
    "05": "Recaudado por terceros",
    "06": "SINPE Móvil",
    "07": "Plataforma Digital",
    "99": "Otros",
  };
  return map[String(code || "01")] || String(code || "Efectivo");
}

function refDocTypeLabel(code?: string, isPe?: boolean): string {
  const map: Record<string, string> = {
    "01": "Factura Electrónica (FE)",
    "03": isPe ? "Boleta de Venta (BV)" : "Tiquete Electrónico (TE)",
    "04": "Tiquete Electrónico (TE)",
    "07": "Nota de Crédito (NC)",
    "08": "Nota de Débito (ND)",
  };
  return map[String(code || "")] || String(code || "Comprobante");
}

export function printFiscalReceiptWindow(fiscalDoc: PrintableFiscalDoc): void {
  const country = String(fiscalDoc.country_code || "CR").toUpperCase();
  const isPe = country === "PE";
  const env = String(fiscalDoc.environment || "STAG").toUpperCase();
  const status = String(fiscalDoc.status || "").toLowerCase();
  const isContingency = status === "contingency_retry";
  const isRejected = status === "rejected";
  const currency = String(fiscalDoc.currency || (isPe ? "PEN" : "CRC")).toUpperCase();
  const cur = fiscalCurrencySymbol(currency);
  const docType = String(fiscalDoc.document_type || "03");

  const emitter = fiscalDoc.emitter || {};
  const receiver = fiscalDoc.receiver || {};
  const totals = (fiscalDoc.totals || {}) as Record<string, unknown>;
  const lines = fiscalDoc.lines || [];

  const peTitles: Record<string, string> = {
    "01": "FACTURA ELECTRÓNICA",
    "03": "BOLETA DE VENTA ELECTRÓNICA",
    "07": "NOTA DE CRÉDITO ELECTRÓNICA",
    "08": "NOTA DE DÉBITO ELECTRÓNICA",
  };
  const crTitles: Record<string, string> = {
    "01": "FACTURA ELECTRÓNICA",
    "03": "TIQUETE ELECTRÓNICO",
    "07": "NOTA DE CRÉDITO ELECTRÓNICA",
    "08": "NOTA DE DÉBITO ELECTRÓNICA",
  };
  const peLegends: Record<string, string> = {
    "01": "Representación impresa de la factura electrónica.",
    "03": "Representación impresa de la boleta de venta electrónica.",
    "07": "Representación impresa de la nota de crédito electrónica.",
    "08": "Representación impresa de la nota de débito electrónica.",
  };

  const title = isContingency
    ? "COMPROBANTE DE CONTINGENCIA"
    : String(totals.document_title || (isPe ? peTitles : crTitles)[docType] || "COMPROBANTE ELECTRÓNICO");
  const schemaLabel = isPe
    ? `SUNAT UBL ${String(totals.schema_version || "2.1")}`
    : `Hacienda v${String(totals.schema_version || "4.4")}`;
  const emIdLabel = emitter.identification_label || (isPe ? "R.U.C." : "Cédula");

  const consecutive =
    fiscalDoc.consecutive ||
    [fiscalDoc.serie, fiscalDoc.correlativo].filter(Boolean).join("-") ||
    fiscalDoc.idempotency_key ||
    "Pendiente";
  const clave = String(fiscalDoc.fiscal_key || "").trim();
  const formattedClave =
    !isPe && clave.length === 50 ? `${clave.slice(0, 25)}<br>${clave.slice(25)}` : escapeHtml(clave);

  const emittedRaw = fiscalDoc.emitted_at || fiscalDoc.created_at || "";
  const emittedStr = emittedRaw ? String(emittedRaw).slice(0, 19).replace("T", " ") : new Date().toLocaleString();
  const dispensedTxt = String(fiscalDoc.dispensed_at || "").trim();

  const recName = String(receiver.rznSocial || receiver.name || "Clientes Varios").trim();
  const recId = String(receiver.numDoc || receiver.identification || "").trim();
  const recIdLabel = isPe ? (recId.length === 11 ? "R.U.C." : "DNI / Doc.") : "Cédula / ID";
  const recEmail = String(receiver.email || "").trim();
  const recPhone = String(receiver.phone || receiver.telefono || "").trim();
  const recAddr = String(receiver.direccion || receiver.address || "").trim();
  const recAct = String(receiver.actividadEconomica || receiver.activity_code || "").trim();
  const plate = String(fiscalDoc.vehicle_plate || "").trim().toUpperCase();

  const ref = fiscalDoc.reference;
  const refHtml =
    ref && (ref.number || ref.reason)
      ? `<div class="divider"></div>
         <div class="section-title">DOCUMENTO DE REFERENCIA</div>
         <div class="small"><strong>Tipo:</strong> ${escapeHtml(refDocTypeLabel(ref.document_type, isPe))}</div>
         ${ref.number ? `<div class="small break-all"><strong>Ref.:</strong> ${escapeHtml(ref.number)}</div>` : ""}
         ${ref.reason || ref.code ? `<div class="small"><strong>Motivo${ref.code ? ` (Cód. ${escapeHtml(ref.code)})` : ""}:</strong> ${escapeHtml(ref.reason || "")}</div>` : ""}`
      : "";

  const linesHtml = lines
    .map((line) => {
      const desc = String(line.description || line.descripcion || line.fuel_type || "Combustible");
      const cabys = String(line.cabys_code || line.codigoCabys || "").trim();
      const prodCode = String(line.product_code || line.codProducto || line.sku || "").trim();
      const codeLine = !isPe && cabys
        ? `CAByS: ${escapeHtml(cabys)}${prodCode ? ` · Cód.: ${escapeHtml(prodCode)}` : ""}`
        : prodCode
          ? `Cód.: ${escapeHtml(prodCode)}`
          : "";
      const qty = Number(line.quantity ?? line.cantidad ?? line.volume ?? 0);
      const unit = String(line.unit_measure || line.unidad || (isPe ? "GLL" : "L"));
      const tot = Number(line.total_line ?? line.amount ?? line.mtoValorVenta ?? 0);
      const unitPrice = Number(
        line.unit_price ?? line.mtoPrecioUnitario ?? line.mtoValorUnitario ?? (qty > 0 ? tot / qty : 0),
      );
      const attrs = Array.isArray(line.attributes)
        ? line.attributes
        : Array.isArray(line.atributos)
          ? line.atributos
          : [];
      const attrHtml = (attrs as Array<Record<string, unknown>>)
        .filter((a) => String(a.value || "").trim())
        .map((a) => {
          const code = String(a.code || "");
          const lbl = code === "7000" ? "Placa / Matrícula" : `Attr. ${code}`;
          return `<div class="tiny">${escapeHtml(lbl)}: ${escapeHtml(a.value)}</div>`;
        })
        .join("");

      return `
        <tr>
          <td colspan="3" class="item-desc">
            <strong>${escapeHtml(desc)}</strong>
            ${codeLine ? `<div class="tiny muted">${codeLine}</div>` : ""}
            ${attrHtml}
          </td>
        </tr>
        <tr class="item-sub">
          <td colspan="2">${qty.toFixed(3)} ${escapeHtml(unit)} × ${cur}${unitPrice.toFixed(2)}</td>
          <td class="right bold">${cur}${tot.toFixed(2)}</td>
        </tr>`;
    })
    .join("");

  const subGrav = Number(totals.subtotal_gravado ?? 0);
  const subExo = Number(totals.subtotal_exento ?? 0);
  const subNs = Number(totals.subtotal_no_sujeto ?? 0);
  const discTot = Number(totals.discount_total ?? 0);
  const taxTot = Number(totals.tax_total ?? 0);
  const grandTot = Number(totals.grand_total ?? 0);
  const amountInWords = String(totals.amount_in_words || "").trim();
  const taxBreakdown = Array.isArray(totals.tax_breakdown)
    ? (totals.tax_breakdown as Array<Record<string, unknown>>)
    : [];

  let totalsRows = "";
  if (isPe) {
    if (subGrav > 0) totalsRows += `<div class="row"><span>Op. Gravada:</span><span>${cur}${subGrav.toFixed(2)}</span></div>`;
    if (subExo > 0) totalsRows += `<div class="row"><span>Op. Exonerada:</span><span>${cur}${subExo.toFixed(2)}</span></div>`;
    if (subNs > 0) totalsRows += `<div class="row"><span>Op. Inafecta:</span><span>${cur}${subNs.toFixed(2)}</span></div>`;
    if (discTot > 0) totalsRows += `<div class="row"><span>Descuento:</span><span>-${cur}${discTot.toFixed(2)}</span></div>`;
    totalsRows += `<div class="row"><span>IGV (18%):</span><span>${cur}${taxTot.toFixed(2)}</span></div>`;
  } else {
    const subAll = subGrav + subExo + subNs;
    if (subAll > 0) totalsRows += `<div class="row"><span>Subtotal:</span><span>${cur}${subAll.toFixed(2)}</span></div>`;
    if (discTot > 0) totalsRows += `<div class="row"><span>Descuento:</span><span>-${cur}${discTot.toFixed(2)}</span></div>`;
    if (taxBreakdown.length > 0) {
      for (const tb of taxBreakdown) {
        const lbl = String(tb.label || "IVA");
        const base = Number(tb.base ?? 0);
        const tax = Number(tb.tax ?? 0);
        totalsRows += `<div class="row"><span>${escapeHtml(lbl)}${base > 0 ? ` (${cur}${base.toFixed(2)})` : ""}:</span><span>${cur}${tax.toFixed(2)}</span></div>`;
      }
    } else {
      totalsRows += `<div class="row"><span>IVA:</span><span>${cur}${taxTot.toFixed(2)}</span></div>`;
    }
  }

  const condLabel =
    String(fiscalDoc.condition_of_sale || "01") === "02"
      ? `Crédito${fiscalDoc.credit_days ? ` (${fiscalDoc.credit_days} días)` : ""}`
      : "Contado";
  const payLabel = fiscalPaymentLabel(fiscalDoc.payment_method, fiscalDoc.payment_label);

  const extraRows = (fiscalDoc.extra_fields || []).filter(
    (ef) =>
      ef &&
      String(ef.label || "").trim() &&
      String(ef.value || "").trim() &&
      !(dispensedTxt && ["hora despacho", "fecha despacho", "despacho"].includes(String(ef.label || "").trim().toLowerCase())),
  );
  const noteTxt = String(fiscalDoc.notes || "").trim();
  const obsHtml =
    extraRows.length > 0 || noteTxt
      ? `<div class="divider"></div>
         <div class="section-title">OBSERVACIONES</div>
         ${extraRows.map((ef) => `<div class="small"><strong>${escapeHtml(ef.label.trim())}:</strong> ${escapeHtml(ef.value.trim())}</div>`).join("")}
         ${noteTxt ? `<div class="small">${escapeHtml(noteTxt)}</div>` : ""}`
      : "";

  const qrImgSrc = extractQrImageFromTicketHtml(fiscalDoc.ticket_html_b64);
  const digestText = decodeDigestHash(fiscalDoc.digest_hash);
  const legalLegend = String(
    totals.legal_legend ||
      (isPe
        ? peLegends[docType] || "Representación impresa del comprobante electrónico."
        : "Autorizada mediante resolución N° MH-DGT-RES-0027-2024"),
  );

  const bannerHtml = [
    env !== "PROD" ? `<div class="banner">*** COMPROBANTE DE PRUEBA ***</div>` : "",
    isContingency ? `<div class="banner warn">*** PENDIENTE EMISIÓN FISCAL ***</div>` : "",
    isRejected ? `<div class="banner err">*** RECHAZADO POR ENTIDAD FISCAL ***</div>` : "",
  ].join("");

  const emitterContactParts = [
    emitter.phone ? `Tel: ${escapeHtml(emitter.phone)}` : "",
    emitter.email ? escapeHtml(emitter.email) : "",
  ].filter(Boolean);

  const html = `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(title)} ${escapeHtml(consecutive)}</title>
  <style>
    @page { size: 80mm auto; margin: 2mm 3mm; }
    * { box-sizing: border-box; }
    body {
      font-family: 'Courier New', Courier, monospace;
      font-size: 11px;
      line-height: 1.32;
      color: #000;
      background: #fff;
      width: 74mm;
      margin: 0 auto;
      padding: 6px 4px;
    }
    .center { text-align: center; }
    .right { text-align: right; }
    .bold { font-weight: bold; }
    .small { font-size: 10px; }
    .tiny { font-size: 9px; }
    .muted { color: #333; }
    .break-all { word-break: break-all; }
    .divider { border-top: 1px dashed #000; margin: 5px 0; }
    .divider-solid { border-top: 1.5px solid #000; margin: 5px 0; }
    .row { display: flex; justify-content: space-between; gap: 6px; }
    .section-title { font-weight: bold; font-size: 10px; letter-spacing: 0.4px; margin-bottom: 2px; }
    .banner { text-align: center; font-weight: bold; font-size: 10px; padding: 2px 0; }
    .banner.warn { border: 1px dashed #000; margin: 2px 0; }
    .banner.err { border: 1px solid #000; margin: 2px 0; }
    .title { font-size: 12px; font-weight: 900; margin: 2px 0; }
    .total-row { font-size: 13px; font-weight: 900; margin: 3px 0; }
    table { width: 100%; border-collapse: collapse; }
    .item-desc td { padding-top: 4px; }
    .item-sub td { padding-bottom: 4px; border-bottom: 1px dotted #999; font-size: 10px; }
    .qr { text-align: center; margin-top: 6px; }
    .qr img { width: 120px; height: 120px; }
    @media print { body { width: 74mm; margin: 0; padding: 0; } }
  </style>
</head>
<body>
  ${bannerHtml}
  <div class="center">
    <div class="bold" style="font-size:12px">${escapeHtml((emitter.name || "GASNOVA").toUpperCase())}</div>
    ${emitter.trade_name && emitter.trade_name !== emitter.name ? `<div class="small">${escapeHtml(emitter.trade_name)}</div>` : ""}
    ${emitter.identification ? `<div class="small bold">${escapeHtml(emIdLabel)}: ${escapeHtml(emitter.identification)}</div>` : ""}
    ${!isPe && emitter.activity_code ? `<div class="tiny">Act. Econ.: ${escapeHtml(emitter.activity_code)}</div>` : ""}
    ${(emitter.branch_code || emitter.terminal_code) ? `<div class="tiny">Suc.: ${escapeHtml(emitter.branch_code || "-")}${emitter.branch_name ? ` (${escapeHtml(emitter.branch_name)})` : ""} · TPV: ${escapeHtml(emitter.terminal_code || "-")}</div>` : ""}
    ${emitter.address ? `<div class="tiny">${escapeHtml(emitter.address)}</div>` : ""}
    ${emitterContactParts.length ? `<div class="tiny">${emitterContactParts.join(" · ")}</div>` : ""}
  </div>

  <div class="divider-solid"></div>
  <div class="center">
    <div class="title">${escapeHtml(title)}</div>
    ${!isContingency ? `<div class="tiny muted">${escapeHtml(schemaLabel)}</div>` : ""}
    <div class="small bold">${isContingency ? "Ref.:" : "No.:"} ${escapeHtml(consecutive)}</div>
    ${!isPe && clave ? `<div class="tiny break-all" style="margin-top:2px"><strong>Clave numérica:</strong><br>${formattedClave}</div>` : ""}
  </div>

  <div class="divider"></div>
  <div class="row small"><span>FECHA EMISIÓN:</span><span>${escapeHtml(emittedStr)}</span></div>
  ${dispensedTxt ? `<div class="row small"><span>HORA DESPACHO:</span><span class="bold">${escapeHtml(dispensedTxt)}</span></div>` : ""}
  ${fiscalDoc.pump_label ? `<div class="row small"><span>SURTIDOR:</span><span>${escapeHtml(fiscalDoc.pump_label)}</span></div>` : ""}
  ${fiscalDoc.shift_id ? `<div class="row small"><span>TURNO:</span><span>${escapeHtml(fiscalDoc.shift_id)}</span></div>` : ""}
  ${fiscalDoc.cashier_name ? `<div class="row small"><span>CAJERO:</span><span>${escapeHtml(fiscalDoc.cashier_name)}</span></div>` : ""}
  <div class="row small"><span>MONEDA:</span><span>${escapeHtml(currency)}</span></div>

  <div class="divider"></div>
  <div class="section-title">CLIENTE</div>
  <div class="small bold">${escapeHtml(recName)}</div>
  ${recId && recId !== "00000000" ? `<div class="small">${escapeHtml(recIdLabel)}: ${escapeHtml(recId)}</div>` : ""}
  ${!isPe && recAct ? `<div class="tiny">Act. Econ.: ${escapeHtml(recAct)}</div>` : ""}
  ${recEmail ? `<div class="tiny break-all">Correo: ${escapeHtml(recEmail)}</div>` : ""}
  ${recPhone ? `<div class="tiny">Tel.: ${escapeHtml(recPhone)}</div>` : ""}
  ${recAddr ? `<div class="tiny">${escapeHtml(recAddr)}</div>` : ""}
  ${plate ? `<div class="small bold">PLACA / MATRÍCULA: ${escapeHtml(plate)}</div>` : ""}

  ${refHtml}

  <div class="divider"></div>
  <table>
    <thead>
      <tr class="tiny bold" style="border-bottom:1px dashed #000">
        <th colspan="2" style="text-align:left;padding-bottom:3px">DESCRIPCIÓN</th>
        <th style="text-align:right;padding-bottom:3px">TOTAL</th>
      </tr>
    </thead>
    <tbody>${linesHtml}</tbody>
  </table>

  <div class="divider"></div>
  <div class="small">${totalsRows}</div>
  <div class="row total-row"><span>TOTAL:</span><span>${cur}${grandTot.toFixed(2)}</span></div>
  ${amountInWords ? `<div class="tiny" style="margin-top:2px"><strong>SON:</strong> ${escapeHtml(amountInWords)}</div>` : ""}

  <div class="divider"></div>
  <div class="row small"><span>CONDICIÓN:</span><span>${escapeHtml(condLabel)}</span></div>
  <div class="row small"><span>MEDIO PAGO:</span><span>${escapeHtml(payLabel)}</span></div>

  ${obsHtml}

  <div class="divider-solid"></div>
  ${
    isContingency
      ? `<div class="center tiny">Venta registrada. El comprobante electrónico se emitirá automáticamente al restablecer conexión.</div>`
      : `<div class="qr">
           ${qrImgSrc ? `<img src="${qrImgSrc}" alt="Código QR">` : ""}
           ${digestText ? `<div class="tiny break-all"><strong>Valor Resumen:</strong> ${escapeHtml(digestText)}</div>` : ""}
           ${fiscalDoc.cpe_query_url ? `<div class="tiny" style="margin-top:3px">Consulte su comprobante en:<br>${escapeHtml(fiscalDoc.cpe_query_url)}${fiscalDoc.cpe_user ? `<br>Usuario: ${escapeHtml(fiscalDoc.cpe_user)} · Clave: ${escapeHtml(fiscalDoc.cpe_pass || "")}` : ""}</div>` : ""}
         </div>
         <div class="center tiny" style="margin-top:4px">${escapeHtml(legalLegend)}</div>`
  }
  <div class="center small bold" style="margin-top:6px">¡Gracias por su preferencia!</div>
  <div class="center tiny muted">GasNova POS</div>
</body>
</html>`;

  const w = window.open("", "_blank", "width=380,height=680,scrollbars=yes,resizable=yes");
  if (!w) {
    alert("Permita las ventanas emergentes para imprimir el comprobante fiscal.");
    return;
  }
  w.document.open();
  w.document.write(html);
  w.document.close();
  w.onload = () => {
    w.focus();
    w.print();
  };
}
