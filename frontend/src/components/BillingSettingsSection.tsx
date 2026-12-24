import { useEffect, useState } from 'react';
import { CheckCircle2, FileCheck2, Loader2, RefreshCw, Save, ShieldCheck, AlertTriangle } from 'lucide-react';
import { api } from '../api';
import type { BillingConfig, FuelFiscalMappingItem } from '../api/types';

export const BILLING_CONFIG_UPDATED_EVENT = 'gasnova-billing-config-updated';

export default function BillingSettingsSection() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const [config, setConfig] = useState<BillingConfig | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [baseUrl, setBaseUrl] = useState('https://apifacturasbx.solucionesorba.com');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [countryCode, setCountryCode] = useState<'CR' | 'PE'>('CR');
  const [esPrueba, setEsPrueba] = useState(true);
  const [defaultSerie, setDefaultSerie] = useState('W01');
  const [currency, setCurrency] = useState('CRC');
  const [autoEmit, setAutoEmit] = useState(true);
  const [autoPrint, setAutoPrint] = useState(true);
  const [paperWidth, setPaperWidth] = useState<number>(42);
  const [qrEnabled, setQrEnabled] = useState(true);
  const [mappings, setMappings] = useState<FuelFiscalMappingItem[]>([]);

  const applyConfig = (data: BillingConfig) => {
    setConfig(data);
    setEnabled(data.enabled);
    setBaseUrl(data.base_url);
    setCountryCode(data.country_code);
    setEsPrueba(data.es_prueba);
    setDefaultSerie(data.default_serie);
    setCurrency(data.currency);
    setAutoEmit(data.auto_emit);
    setAutoPrint(data.auto_print);
    setMappings(data.fuel_mappings || []);
  };

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [bRes, pRes] = await Promise.all([api.getBillingConfig(), api.getPrintConfig()]);
        if (!active) return;
        if (bRes.ok && bRes.data) {
          applyConfig(bRes.data);
        }
        if (pRes.ok && pRes.data) {
          const pc = pRes.data as Record<string, unknown>;
          if (typeof pc.paper_width_chars === 'number') setPaperWidth(pc.paper_width_chars);
          if (typeof pc.qr_enabled === 'boolean') setQrEnabled(pc.qr_enabled);
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, []);

  const handleSave = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      const shouldSyncProfile =
        Boolean(apiKeyInput.trim()) || Boolean(config?.has_api_key && !config?.emitter_profile);
      const [res, printRes] = await Promise.all([
        api.updateBillingConfig({
          enabled,
          base_url: baseUrl.trim(),
          api_key: apiKeyInput.trim() || undefined,
          es_prueba: esPrueba,
          default_serie: defaultSerie.trim(),
          currency: currency.trim(),
          auto_emit: autoEmit,
          auto_print: autoPrint,
          sync_profile: shouldSyncProfile,
          fuel_mappings: mappings,
        }),
        api.updatePrintConfig({
          paper_width_chars: paperWidth,
          qr_enabled: qrEnabled,
        } as Record<string, unknown>),
      ]);
      if (!res.ok) {
        setFeedback({ kind: 'err', text: res.error || 'No se pudo guardar la configuración.' });
        return;
      }
      if (res.data) {
        applyConfig(res.data);
        window.dispatchEvent(new CustomEvent(BILLING_CONFIG_UPDATED_EVENT, { detail: res.data }));
      }
      setApiKeyInput('');
      if (res.sync_warning) {
        setFeedback({
          kind: 'err',
          text: `Configuración guardada, pero no se pudo validar el API Key con Orba para detectar país: ${res.sync_warning}`,
        });
      } else {
        setFeedback({
          kind: 'ok',
          text: printRes.ok
            ? 'Configuración de facturación electrónica e impresión fiscal guardada.'
            : 'Configuración fiscal guardada (no se pudo actualizar ancho/QR de impresora).',
        });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSync = async () => {
    setSyncing(true);
    setFeedback(null);
    try {
      if (apiKeyInput.trim() || baseUrl.trim() !== config?.base_url) {
        await api.updateBillingConfig({
          base_url: baseUrl.trim(),
          api_key: apiKeyInput.trim() || undefined,
        });
        setApiKeyInput('');
      }
      const res = await api.syncOrbaProfile(false);
      if (!res.ok) {
        setFeedback({ kind: 'err', text: res.error || 'No se pudo sincronizar con FacturacionOrba.' });
        return;
      }
      if (res.data) {
        applyConfig(res.data);
        window.dispatchEvent(new CustomEvent(BILLING_CONFIG_UPDATED_EVENT, { detail: res.data }));
      }
      setFeedback({ kind: 'ok', text: 'Perfil fiscal sincronizado correctamente desde FacturacionOrba.' });
    } finally {
      setSyncing(false);
    }
  };

  const updateMapping = (idx: number, patch: Partial<FuelFiscalMappingItem>) => {
    setMappings((prev) => prev.map((m, i) => (i === idx ? { ...m, ...patch } : m)));
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-500">
        <Loader2 className="h-4 w-4 animate-spin" /> Cargando configuración de FacturacionOrba...
      </div>
    );
  }

  const emitter = config?.emitter_profile?.tenant;
  const isPe = countryCode === 'PE';

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-[#1b365d]">
              <FileCheck2 className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-slate-800">Facturación Electrónica — FacturacionOrba</h3>
              <p className="text-xs text-slate-500">
                Extensión directa para Costa Rica (Hacienda v4.4) y Perú (SUNAT UBL 2.1) con impresión térmica QR.
              </p>
            </div>
          </div>
          <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="h-4 w-4 accent-[#1b365d]"
            />
            Activar facturación
          </label>
        </div>

        {feedback && (
          <div
            className={`mt-4 flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold ${
              feedback.kind === 'ok'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-rose-200 bg-rose-50 text-rose-800'
            }`}
          >
            {feedback.kind === 'ok' ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}
            <span>{feedback.text}</span>
          </div>
        )}

        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label className="mb-1 block text-[11px] font-bold uppercase text-slate-500">URL de FacturacionOrba</label>
            <input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="https://apifacturasbx.solucionesorba.com"
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-800 focus:border-[#1b365d] focus:outline-none"
            />
            <div className="mt-1.5 flex gap-2">
              <button
                type="button"
                onClick={() => setBaseUrl(config?.sandbox_url || 'https://apifacturasbx.solucionesorba.com')}
                className="rounded-lg bg-amber-50 px-2 py-1 text-[10px] font-bold text-amber-800 hover:bg-amber-100 cursor-pointer"
              >
                Usar Sandbox
              </button>
              <button
                type="button"
                onClick={() => setBaseUrl(config?.prod_url || 'https://api.facturacionorba.com')}
                className="rounded-lg bg-emerald-50 px-2 py-1 text-[10px] font-bold text-emerald-800 hover:bg-emerald-100 cursor-pointer"
              >
                Usar Producción
              </button>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-bold uppercase text-slate-500">
              API Key de Integración {config?.has_api_key && <span className="font-mono text-emerald-700">({config.api_key_masked})</span>}
            </label>
            <input
              type="password"
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              placeholder={config?.has_api_key ? 'Dejar vacío para mantener la actual' : 'orba_test_... o orba_live_... (o orba_tpv_...)'}
              className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs text-slate-800 focus:border-[#1b365d] focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-bold uppercase text-slate-500">País fiscal (automático)</label>
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
              {config?.emitter_profile?.tenant?.country_code ? (
                <>
                  <p className="font-bold text-slate-900">
                    {config.emitter_profile.tenant.country_code === 'PE'
                      ? '🇵🇪 Perú (SUNAT UBL 2.1)'
                      : '🇨🇷 Costa Rica (Hacienda v4.4)'}
                  </p>
                  <p className="text-[10px] text-slate-500">
                    Detectado automáticamente por la API Key · {config.api_mode === 'v2' ? 'Public API v2' : 'TPV / CNX'}
                  </p>
                </>
              ) : (
                <>
                  <p className="font-semibold text-slate-600">Se detectará automáticamente según la API Key</p>
                  <p className="text-[10px] text-slate-500">
                    Guarda o sincroniza tu API Key de FacturacionOrba para identificar CR o PE.
                  </p>
                </>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-[11px] font-bold uppercase text-slate-500">Serie TPV</label>
              <input
                value={defaultSerie}
                onChange={(e) => setDefaultSerie(e.target.value.toUpperCase())}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs text-slate-800 focus:border-[#1b365d] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-bold uppercase text-slate-500">Moneda</label>
              <select
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 focus:border-[#1b365d] focus:outline-none"
              >
                <option value="CRC">CRC (Colones)</option>
                <option value="PEN">PEN (Soles)</option>
                <option value="USD">USD (Dólares)</option>
                <option value="GTQ">GTQ (Quetzales)</option>
              </select>
            </div>
          </div>
        </div>

        {/* Toggles operativos e impresión térmica */}
        <div className="mt-4 grid grid-cols-1 gap-3 border-t border-slate-100 pt-4 sm:grid-cols-2 lg:grid-cols-4">
          <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-700">
            <input type="checkbox" checked={esPrueba} onChange={(e) => setEsPrueba(e.target.checked)} className="accent-amber-600" />
            <span>Modo pruebas (Sandbox)</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-700">
            <input type="checkbox" checked={autoEmit} onChange={(e) => setAutoEmit(e.target.checked)} className="accent-[#1b365d]" />
            <span>Emitir al cobrar</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-700">
            <input type="checkbox" checked={autoPrint} onChange={(e) => setAutoPrint(e.target.checked)} className="accent-[#1b365d]" />
            <span>Auto-imprimir térmica</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-700">
            <input type="checkbox" checked={qrEnabled} onChange={(e) => setQrEnabled(e.target.checked)} className="accent-[#1b365d]" />
            <span>Imprimir QR ESC/POS</span>
          </label>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-slate-600">
            <span className="font-bold">Ancho de papel:</span>
            <select
              value={paperWidth}
              onChange={(e) => setPaperWidth(Number(e.target.value))}
              className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs"
            >
              <option value={42}>80 mm (42 columnas)</option>
              <option value={32}>58 mm (32 columnas)</option>
            </select>
          </div>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={handleSync}
              disabled={syncing}
              className="flex items-center gap-1.5 rounded-xl border border-[#1b365d] bg-white px-3.5 py-2 text-xs font-bold text-[#1b365d] hover:bg-blue-50 disabled:opacity-60 cursor-pointer"
            >
              {syncing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              Conectar y sincronizar perfil
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="flex items-center gap-1.5 rounded-xl bg-[#1b365d] px-4 py-2 text-xs font-bold text-white hover:bg-[#244473] disabled:opacity-60 cursor-pointer"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              Guardar cambios
            </button>
          </div>
        </div>

        {emitter && (
          <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50/60 px-4 py-3 text-xs text-emerald-950">
            <ShieldCheck className="h-5 w-5 text-emerald-600 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="font-extrabold truncate">{emitter.name}</p>
              <p className="text-[11px] text-emerald-800">
                {emitter.identification_label || (isPe ? 'R.U.C.' : 'Cédula')}: <span className="font-mono">{emitter.identification}</span>
                {emitter.activity_code ? ` · Act. Econ.: ${emitter.activity_code}` : ''}
                {config?.emitter_profile?.branch?.code ? ` · Suc: ${config.emitter_profile.branch.code}` : ''}
              </p>
            </div>
            <span className={`rounded-full px-2.5 py-1 text-[10px] font-black uppercase ${esPrueba ? 'bg-amber-100 text-amber-800' : 'bg-emerald-600 text-white'}`}>
              {esPrueba ? 'Sandbox' : 'Producción'}
            </span>
          </div>
        )}
      </div>

      {/* Tabla de mapeo fiscal por combustible */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h4 className="text-xs font-extrabold uppercase tracking-wide text-slate-700">
          Mapeo Fiscal por Combustible ({isPe ? 'Perú SUNAT' : 'Costa Rica Hacienda v4.4'})
        </h4>
        <p className="mt-1 text-[11px] text-slate-500">
          {isPe
            ? 'En Perú los combustibles llevan IGV 18% (afectación 10) y unidad GLL.'
            : 'En Costa Rica los combustibles pagan Impuesto Único (Ley 8114) y van 0% IVA (no sujeto o exento) con código CABYS de 13 dígitos.'}
        </p>

        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[680px] text-xs">
            <thead className="border-b border-slate-200 text-left text-[10px] font-bold uppercase text-slate-500">
              <tr>
                <th className="py-2 pr-2">Combustible</th>
                <th className="py-2 pr-2">Descripción en factura</th>
                <th className="py-2 pr-2">{isPe ? 'Cód. Producto' : 'CABYS (13 díg.)'}</th>
                <th className="py-2 pr-2">Unidad</th>
                <th className="py-2 pr-2">{isPe ? 'IGV %' : 'IVA %'}</th>
                {!isPe && <th className="py-2">Tratamiento 0%</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {mappings.map((m, idx) => (
                <tr key={m.fuel_type}>
                  <td className="py-2 pr-2 font-bold text-slate-700">{m.fuel_type}</td>
                  <td className="py-2 pr-2">
                    <input
                      value={m.display_name}
                      onChange={(e) => updateMapping(idx, { display_name: e.target.value })}
                      className="w-full rounded-lg border border-slate-200 px-2 py-1 text-xs"
                    />
                  </td>
                  <td className="py-2 pr-2">
                    {isPe ? (
                      <input
                        value={m.product_code}
                        onChange={(e) => updateMapping(idx, { product_code: e.target.value })}
                        className="w-24 rounded-lg border border-slate-200 px-2 py-1 font-mono text-xs"
                      />
                    ) : (
                      <input
                        value={m.cabys_code}
                        maxLength={13}
                        onChange={(e) => updateMapping(idx, { cabys_code: e.target.value.replace(/\D/g, '').slice(0, 13) })}
                        className="w-36 rounded-lg border border-slate-200 px-2 py-1 font-mono text-xs"
                      />
                    )}
                  </td>
                  <td className="py-2 pr-2">
                    <select
                      value={m.unit_measure}
                      onChange={(e) => updateMapping(idx, { unit_measure: e.target.value })}
                      className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs"
                    >
                      <option value="L">L</option>
                      <option value="GLL">GLL</option>
                      <option value="Gal">Gal</option>
                    </select>
                  </td>
                  <td className="py-2 pr-2">
                    <input
                      type="number"
                      step="0.5"
                      min="0"
                      value={m.tax_rate}
                      onChange={(e) => updateMapping(idx, { tax_rate: Number(e.target.value) })}
                      className="w-16 rounded-lg border border-slate-200 px-2 py-1 font-mono text-xs"
                    />
                  </td>
                  {!isPe && (
                    <td className="py-2">
                      <select
                        value={m.tax_treatment || 'no_sujeto_sin_credito'}
                        onChange={(e) => updateMapping(idx, {
                          tax_treatment: e.target.value,
                          tip_afe_igv: e.target.value === 'exento' ? '20' : '30',
                        })}
                        className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs"
                      >
                        <option value="no_sujeto_sin_credito">No sujeto (cód. 11)</option>
                        <option value="exento">Exento (cód. 10)</option>
                      </select>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
