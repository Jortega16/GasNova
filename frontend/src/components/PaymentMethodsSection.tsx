import { useCallback, useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, CheckCircle2, CreditCard, Loader2, Plus, Save, Star, Trash2 } from 'lucide-react';
import { api } from '../api';
import { BILLING_CONFIG_UPDATED_EVENT } from './BillingSettingsSection';
import type {
  BillingConfig,
  FiscalPaymentCatalogItem,
  PosPaymentCategory,
  PosPaymentMethodConfig,
  PosPaymentMethodsCatalogs,
} from '../api/types';

const DEFAULT_CR_CATALOG: FiscalPaymentCatalogItem[] = [
  { code: '01', label: 'Efectivo' },
  { code: '02', label: 'Tarjeta (débito / crédito)' },
  { code: '03', label: 'Cheque' },
  { code: '04', label: 'Transferencia – Depósito bancario' },
  { code: '05', label: 'Recaudado por terceros' },
  { code: '06', label: 'SINPE Móvil' },
  { code: '07', label: 'Plataforma Digital' },
  { code: '99', label: 'Otros' },
];

const DEFAULT_PE_CATALOG: FiscalPaymentCatalogItem[] = [
  { code: '008', label: 'Efectivo (sin obligación de medio de pago)', orba_code: '01' },
  { code: '009', label: 'Efectivo (en los demás casos)', orba_code: '01' },
  { code: '005', label: 'Tarjeta de débito', orba_code: '02' },
  { code: '006', label: 'Tarjeta de crédito', orba_code: '02' },
  { code: '003', label: 'Transferencia de fondos', orba_code: '04' },
  { code: '001', label: 'Depósito en cuenta', orba_code: '04' },
  { code: '007', label: 'Cheques', orba_code: '03' },
  { code: '002', label: 'Giro', orba_code: '04' },
  { code: '999', label: 'Otros / Billetera digital (Yape / Plin)', orba_code: '04' },
];

const CATEGORY_OPTIONS: Array<{ value: PosPaymentCategory; label: string }> = [
  { value: 'cash', label: 'Efectivo (calcula vuelto)' },
  { value: 'card', label: 'Tarjeta' },
  { value: 'transfer', label: 'Transferencia / Billetera' },
  { value: 'other', label: 'Otro' },
];

function inferCategoryFromHacienda(code: string): PosPaymentCategory {
  if (code === '01') return 'cash';
  if (code === '02') return 'card';
  if (code === '04' || code === '06' || code === '07') return 'transfer';
  return 'other';
}

function inferCategoryFromSunat(code: string): PosPaymentCategory {
  if (code === '008' || code === '009') return 'cash';
  if (code === '005' || code === '006') return 'card';
  if (code === '001' || code === '002' || code === '003' || code === '999') return 'transfer';
  return 'other';
}

function defaultSunatForHacienda(hCode: string): string {
  switch (hCode) {
    case '01': return '008';
    case '02': return '006';
    case '03': return '007';
    case '04': return '003';
    case '06':
    case '07': return '999';
    default: return '999';
  }
}

function defaultHaciendaForSunat(sCode: string): string {
  switch (sCode) {
    case '008':
    case '009': return '01';
    case '005':
    case '006': return '02';
    case '007': return '03';
    case '001':
    case '002':
    case '003': return '04';
    case '999': return '06';
    default: return '99';
  }
}

export default function PaymentMethodsSection() {
  const [methods, setMethods] = useState<PosPaymentMethodConfig[]>([]);
  const [catalogs, setCatalogs] = useState<PosPaymentMethodsCatalogs>({
    CR: DEFAULT_CR_CATALOG,
    PE: DEFAULT_PE_CATALOG,
  });
  const [activeCountry, setActiveCountry] = useState<'CR' | 'PE'>('CR');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Formulario para crear un nuevo método
  const [newName, setNewName] = useState('');
  const [newShortLabel, setNewShortLabel] = useState('');
  const [newHaciendaCode, setNewHaciendaCode] = useState('06');
  const [newSunatCode, setNewSunatCode] = useState('999');
  const [newCategory, setNewCategory] = useState<PosPaymentCategory>('transfer');

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [pmRes, cfgRes] = await Promise.all([
        api.getFiscalPaymentMethods(),
        api.getBillingConfig(),
      ]);
      if (pmRes.ok && pmRes.data) {
        setMethods(pmRes.data);
      }
      if (pmRes.catalogs) {
        setCatalogs(pmRes.catalogs);
      }
      if (cfgRes.ok && cfgRes.data) {
        const cc =
          cfgRes.data.emitter_profile?.tenant?.country_code === 'PE' || cfgRes.data.country_code === 'PE'
            ? 'PE'
            : 'CR';
        setActiveCountry(cc);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
    const onBillingUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<BillingConfig>).detail;
      if (!detail) return;
      const cc =
        detail.emitter_profile?.tenant?.country_code === 'PE' || detail.country_code === 'PE'
          ? 'PE'
          : 'CR';
      setActiveCountry(cc);
    };
    window.addEventListener(BILLING_CONFIG_UPDATED_EVENT, onBillingUpdated);
    return () => window.removeEventListener(BILLING_CONFIG_UPDATED_EVENT, onBillingUpdated);
  }, [loadData]);

  const updateRow = (id: string, patch: Partial<PosPaymentMethodConfig>) => {
    setMethods(prev => prev.map(m => (m.id === id ? { ...m, ...patch } : m)));
  };

  const setDefaultRow = (id: string) => {
    setMethods(prev =>
      prev.map(m => ({
        ...m,
        is_default: m.id === id,
        enabled: m.id === id ? true : m.enabled,
      })),
    );
  };

  const moveRow = (idx: number, dir: -1 | 1) => {
    setMethods(prev => {
      const next = [...prev];
      const target = idx + dir;
      if (target < 0 || target >= next.length) return prev;
      [next[idx], next[target]] = [next[target], next[idx]];
      return next.map((m, i) => ({ ...m, sort_order: i }));
    });
  };

  const deleteRow = (id: string) => {
    setNotice(null);
    setMethods(prev => {
      const next = prev.filter(m => m.id !== id);
      if (next.length === 0 || !next.some(m => m.enabled)) {
        setNotice({ type: 'err', text: 'Debe permanecer al menos un método de pago activo.' });
        return prev;
      }
      if (!next.some(m => m.is_default)) {
        const firstEnabled = next.find(m => m.enabled);
        if (firstEnabled) firstEnabled.is_default = true;
      }
      return next.map((m, i) => ({ ...m, sort_order: i }));
    });
  };

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    const cleanName = newName.trim();
    if (!cleanName) {
      setNotice({ type: 'err', text: 'Ingresa el nombre del método de pago.' });
      return;
    }
    const cleanShort = (newShortLabel.trim() || cleanName.slice(0, 14)).toUpperCase();
    const resolvedHacienda = activeCountry === 'CR' ? newHaciendaCode : defaultHaciendaForSunat(newSunatCode);
    const resolvedSunat = activeCountry === 'PE' ? newSunatCode : defaultSunatForHacienda(newHaciendaCode);
    const created: PosPaymentMethodConfig = {
      id: `pm-${Date.now()}`,
      name: cleanName,
      short_label: cleanShort,
      hacienda_code: resolvedHacienda,
      sunat_code: resolvedSunat,
      category: newCategory,
      enabled: true,
      is_default: false,
      sort_order: methods.length,
    };
    setMethods(prev => [...prev, created]);
    setNewName('');
    setNewShortLabel('');
    setNotice({
      type: 'ok',
      text: `Método "${cleanName}" agregado. Presiona "Guardar cambios" para aplicarlo en Caja.`,
    });
  };

  const handleSave = async () => {
    if (!methods.some(m => m.enabled)) {
      setNotice({ type: 'err', text: 'Debes mantener al menos un método de pago activo.' });
      return;
    }
    setSaving(true);
    setNotice(null);
    try {
      const payload = methods.map((m, idx) => ({
        ...m,
        name: m.name.trim(),
        short_label: (m.short_label.trim() || m.name.trim().slice(0, 14)).toUpperCase(),
        sort_order: idx,
      }));
      const res = await api.updateFiscalPaymentMethods(payload);
      if (!res.ok || !res.data) {
        setNotice({ type: 'err', text: res.error || 'No se pudieron guardar los métodos de pago.' });
        return;
      }
      setMethods(res.data);
      setNotice({
        type: 'ok',
        text: 'Métodos de pago guardados y actualizados en GasNova · Caja.',
      });
    } finally {
      setSaving(false);
    }
  };

  const activePreview = methods.filter(m => m.enabled);

  return (
    <div className="space-y-5 animate-fadeIn" id="fiscal-payment-methods-section">
      {/* Encabezado */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-blue-50 border border-blue-200 text-blue-700 flex items-center justify-center shrink-0">
              <CreditCard className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-extrabold text-slate-900">
                Métodos de Pago · {activeCountry === 'PE' ? 'SUNAT Perú (Catálogo 59)' : 'Hacienda Costa Rica (v4.4)'}
              </h3>
              <p className="text-xs text-slate-500">
                {activeCountry === 'PE'
                  ? 'Crea y asocia los botones de pago de Caja según el Catálogo 59 de SUNAT (detectado automáticamente por tu API Key).'
                  : 'Crea y asocia los botones de pago de Caja según el TipoMedioPago de Hacienda CR v4.4 (detectado automáticamente por tu API Key).'}
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-[11px] font-bold text-slate-700">
            País activo: {activeCountry === 'PE' ? '🇵🇪 Perú (SUNAT)' : '🇨🇷 Costa Rica (Hacienda v4.4)'}
          </span>
        </div>

        {/* Vista previa de botones en Caja */}
        <div className="mt-4">
          <p className="text-[10px] font-extrabold uppercase tracking-wider text-slate-400 mb-2">
            Vista previa en GasNova · Caja ({activePreview.length} activos)
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2 max-w-2xl">
            {activePreview.map((pm, idx) => {
              const active = pm.is_default || (!activePreview.some(x => x.is_default) && idx === 0);
              return (
                <div
                  key={pm.id}
                  className={`rounded-xl border px-3 py-2 text-center text-[11px] font-extrabold uppercase tracking-wide ${
                    active
                      ? 'bg-gradient-to-r from-[#1d2cff] to-[#2563eb] border-[#2563eb] text-white shadow-xs'
                      : 'bg-white border-slate-200 text-slate-700'
                  }`}
                >
                  <span className="block truncate">{pm.short_label || pm.name}</span>
                  <span className={`block text-[9px] font-mono mt-0.5 ${active ? 'text-blue-100' : 'text-slate-400'}`}>
                    {activeCountry === 'PE' ? `SUNAT PE: ${pm.sunat_code}` : `Hacienda CR: ${pm.hacienda_code}`}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Formulario para crear nuevo método */}
      <form
        onSubmit={handleAdd}
        className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3"
      >
        <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
          Crear nuevo método de pago
        </h4>
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
          <div className="md:col-span-3">
            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
              Nombre visible *
            </label>
            <input
              value={newName}
              onChange={e => setNewName(e.target.value)}
              placeholder="Ej. SINPE Móvil, Visa, Yape"
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
              Botón en Caja
            </label>
            <input
              value={newShortLabel}
              onChange={e => setNewShortLabel(e.target.value.toUpperCase().slice(0, 16))}
              placeholder="Ej. SINPE"
              className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs uppercase text-slate-900 focus:border-blue-500 focus:outline-none"
            />
          </div>
          <div className="md:col-span-5">
            {activeCountry === 'CR' ? (
              <>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                  🇨🇷 Forma de pago Hacienda CR (v4.4)
                </label>
                <select
                  value={newHaciendaCode}
                  onChange={e => {
                    const code = e.target.value;
                    setNewHaciendaCode(code);
                    setNewSunatCode(defaultSunatForHacienda(code));
                    setNewCategory(inferCategoryFromHacienda(code));
                  }}
                  className="w-full rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-800"
                >
                  {catalogs.CR.map(opt => (
                    <option key={opt.code} value={opt.code}>
                      {opt.code} — {opt.label}
                    </option>
                  ))}
                </select>
              </>
            ) : (
              <>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                  🇵🇪 Forma de pago SUNAT PE (Catálogo 59)
                </label>
                <select
                  value={newSunatCode}
                  onChange={e => {
                    const code = e.target.value;
                    setNewSunatCode(code);
                    setNewHaciendaCode(defaultHaciendaForSunat(code));
                    setNewCategory(inferCategoryFromSunat(code));
                  }}
                  className="w-full rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-800"
                >
                  {catalogs.PE.map(opt => (
                    <option key={opt.code} value={opt.code}>
                      {opt.code} — {opt.label}
                    </option>
                  ))}
                </select>
              </>
            )}
          </div>
          <div className="md:col-span-2">
            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 px-3 py-2 text-xs font-extrabold text-white cursor-pointer transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              Agregar
            </button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <span className="text-[10px] font-bold uppercase text-slate-500">Categoría en caja:</span>
          <select
            value={newCategory}
            onChange={e => setNewCategory(e.target.value as PosPaymentCategory)}
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-700"
          >
            {CATEGORY_OPTIONS.map(c => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
      </form>

      {/* Tabla editable de métodos configurados */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-700">
            Métodos configurados ({methods.length})
          </h4>
          <button
            type="button"
            disabled={saving || loading}
            onClick={() => void handleSave()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#1d2cff] to-[#2563eb] px-4 py-2 text-xs font-extrabold text-white hover:opacity-95 disabled:opacity-60 cursor-pointer shadow-sm"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
            <span>Guardar cambios</span>
          </button>
        </div>

        {notice && (
          <div
            className={`rounded-xl border px-3 py-2 text-xs font-semibold flex items-center gap-2 ${
              notice.type === 'ok'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-rose-200 bg-rose-50 text-rose-700'
            }`}
          >
            {notice.type === 'ok' && <CheckCircle2 className="w-4 h-4 shrink-0" />}
            <span>{notice.text}</span>
          </div>
        )}

        {loading ? (
          <div className="py-10 text-center text-xs text-slate-400">Cargando métodos de pago...</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-xs">
              <thead className="border-b border-slate-200 text-left text-[10px] font-bold uppercase text-slate-500">
                <tr>
                  <th className="py-2 pr-2 w-14">Orden</th>
                  <th className="py-2 pr-2">Nombre</th>
                  <th className="py-2 pr-2 w-28">Botón POS</th>
                  <th className="py-2 pr-2 text-blue-700">
                    {activeCountry === 'PE' ? '🇵🇪 Forma de pago SUNAT PE (Cat. 59)' : '🇨🇷 Forma de pago Hacienda CR (v4.4)'}
                  </th>
                  <th className="py-2 pr-2">Categoría</th>
                  <th className="py-2 pr-2 text-center">Default</th>
                  <th className="py-2 pr-2 text-center">Estado</th>
                  <th className="py-2 text-right">Eliminar</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {methods.map((m, idx) => (
                  <tr key={m.id} className={m.enabled ? '' : 'opacity-60 bg-slate-50/50'}>
                    <td className="py-2 pr-2">
                      <div className="inline-flex gap-0.5">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => moveRow(idx, -1)}
                          className="rounded border border-slate-200 p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                          title="Subir"
                        >
                          <ArrowUp className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === methods.length - 1}
                          onClick={() => moveRow(idx, 1)}
                          className="rounded border border-slate-200 p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-30 cursor-pointer"
                          title="Bajar"
                        >
                          <ArrowDown className="w-3 h-3" />
                        </button>
                      </div>
                    </td>
                    <td className="py-2 pr-2">
                      <input
                        value={m.name}
                        onChange={e => updateRow(m.id, { name: e.target.value })}
                        className="w-full rounded-lg border border-slate-200 px-2 py-1 text-xs font-semibold text-slate-800"
                      />
                    </td>
                    <td className="py-2 pr-2">
                      <input
                        value={m.short_label}
                        onChange={e => updateRow(m.id, { short_label: e.target.value.toUpperCase().slice(0, 16) })}
                        className="w-full rounded-lg border border-slate-200 px-2 py-1 font-mono text-xs uppercase text-slate-800"
                      />
                    </td>
                    <td className="py-2 pr-2">
                      {activeCountry === 'CR' ? (
                        <select
                          value={m.hacienda_code}
                          onChange={e => {
                            const code = e.target.value;
                            updateRow(m.id, {
                              hacienda_code: code,
                              sunat_code: defaultSunatForHacienda(code),
                              category: inferCategoryFromHacienda(code),
                            });
                          }}
                          className="w-full rounded-lg border border-blue-300 font-semibold px-2 py-1 text-xs bg-white"
                        >
                          {catalogs.CR.map(opt => (
                            <option key={opt.code} value={opt.code}>
                              {opt.code} — {opt.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <select
                          value={m.sunat_code}
                          onChange={e => {
                            const code = e.target.value;
                            updateRow(m.id, {
                              sunat_code: code,
                              hacienda_code: defaultHaciendaForSunat(code),
                              category: inferCategoryFromSunat(code),
                            });
                          }}
                          className="w-full rounded-lg border border-blue-300 font-semibold px-2 py-1 text-xs bg-white"
                        >
                          {catalogs.PE.map(opt => (
                            <option key={opt.code} value={opt.code}>
                              {opt.code} — {opt.label}
                            </option>
                          ))}
                        </select>
                      )}
                    </td>
                    <td className="py-2 pr-2">
                      <select
                        value={m.category}
                        onChange={e => updateRow(m.id, { category: e.target.value as PosPaymentCategory })}
                        className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs"
                      >
                        {CATEGORY_OPTIONS.map(c => (
                          <option key={c.value} value={c.value}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="py-2 pr-2 text-center">
                      <button
                        type="button"
                        onClick={() => setDefaultRow(m.id)}
                        title={m.is_default ? 'Método predeterminado' : 'Marcar como predeterminado'}
                        className={`rounded-lg p-1.5 cursor-pointer ${
                          m.is_default
                            ? 'bg-amber-100 text-amber-600'
                            : 'text-slate-300 hover:text-amber-500 hover:bg-amber-50'
                        }`}
                      >
                        <Star className={`w-3.5 h-3.5 ${m.is_default ? 'fill-current' : ''}`} />
                      </button>
                    </td>
                    <td className="py-2 pr-2 text-center">
                      <button
                        type="button"
                        onClick={() => {
                          if (m.enabled && methods.filter(x => x.enabled).length <= 1) {
                            setNotice({ type: 'err', text: 'Debe permanecer al menos un método de pago activo.' });
                            return;
                          }
                          updateRow(m.id, { enabled: !m.enabled, is_default: m.enabled ? false : m.is_default });
                        }}
                        className={`rounded-lg px-2 py-1 text-[10px] font-bold uppercase cursor-pointer ${
                          m.enabled
                            ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                            : 'bg-slate-200 text-slate-600 hover:bg-slate-300'
                        }`}
                      >
                        {m.enabled ? 'Activo' : 'Inactivo'}
                      </button>
                    </td>
                    <td className="py-2 text-right">
                      <button
                        type="button"
                        onClick={() => deleteRow(m.id)}
                        title="Eliminar método"
                        className="rounded-lg p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
