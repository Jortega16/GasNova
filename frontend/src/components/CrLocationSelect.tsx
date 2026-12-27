import React, { useMemo } from 'react';
import { formatCrAddress, useCrLocations } from '../hooks/useCrLocations';

export interface CrLocationChangeValue {
  province: string;
  canton: string;
  district: string;
  provinceName: string;
  cantonName: string;
  districtName: string;
  otrasSenas: string;
  formattedAddress: string;
}

interface CrLocationSelectProps {
  province?: string;
  canton?: string;
  district?: string;
  otrasSenas?: string;
  onChange: (next: CrLocationChangeValue) => void;
  theme?: 'light' | 'dark';
  valueMode?: 'code' | 'name';
  showOtrasSenas?: boolean;
  showPreview?: boolean;
  compact?: boolean;
  labels?: {
    province?: string;
    canton?: string;
    district?: string;
    otrasSenas?: string;
  };
}

export const CrLocationSelect: React.FC<CrLocationSelectProps> = ({
  province = '',
  canton = '',
  district = '',
  otrasSenas = '',
  onChange,
  theme = 'light',
  valueMode = 'code',
  showOtrasSenas = true,
  showPreview = true,
  compact = false,
  labels,
}) => {
  const { provinces, loading, findProvince, findCanton, findDistrict, getCantons, getDistricts } =
    useCrLocations(true);

  const selectedProvince = useMemo(() => findProvince(province), [findProvince, province]);
  const cantons = useMemo(
    () => (selectedProvince ? getCantons(selectedProvince.id) : []),
    [selectedProvince, getCantons],
  );
  const selectedCanton = useMemo(
    () => (selectedProvince ? findCanton(selectedProvince.id, canton) : undefined),
    [selectedProvince, findCanton, canton],
  );
  const districts = useMemo(
    () => (selectedCanton ? getDistricts(selectedCanton.id, selectedProvince?.id) : []),
    [selectedCanton, selectedProvince, getDistricts],
  );
  const selectedDistrict = useMemo(
    () =>
      selectedProvince && selectedCanton
        ? findDistrict(selectedProvince.id, selectedCanton.id, district)
        : undefined,
    [selectedProvince, selectedCanton, findDistrict, district],
  );

  const isDark = theme === 'dark';

  const labelCls = isDark
    ? 'block text-[10px] font-bold uppercase tracking-wide text-slate-400 mb-1'
    : 'block text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1';

  const selectCls = isDark
    ? 'w-full rounded-xl border border-slate-700 bg-slate-800 px-2.5 py-2 text-xs text-white focus:border-blue-500 focus:outline-none disabled:opacity-50'
    : 'w-full rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none disabled:bg-slate-50 disabled:text-slate-400';

  const inputCls = isDark
    ? 'w-full rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-blue-500 focus:outline-none'
    : 'w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none';

  const previewCls = isDark
    ? 'flex items-center justify-between gap-2 rounded-lg border border-slate-700 bg-slate-800/70 px-2.5 py-1.5 text-[11px] text-slate-200'
    : 'flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-700';

  const codeBadgeCls = isDark
    ? 'shrink-0 rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] font-bold text-blue-300'
    : 'shrink-0 rounded bg-blue-50 px-1.5 py-0.5 font-mono text-[10px] font-bold text-blue-700 border border-blue-100';

  const emitProvince = (raw: string) => {
    const p = raw ? findProvince(raw) : undefined;
    const pVal = p ? (valueMode === 'name' ? p.name : p.code) : '';
    onChange({
      province: pVal,
      canton: '',
      district: '',
      provinceName: p?.name ?? '',
      cantonName: '',
      districtName: '',
      otrasSenas,
      formattedAddress: formatCrAddress(p?.name, '', '', otrasSenas),
    });
  };

  const emitCanton = (raw: string) => {
    const p = selectedProvince;
    const c = p && raw ? findCanton(p.id, raw) : undefined;
    const pVal = p ? (valueMode === 'name' ? p.name : p.code) : '';
    const cVal = c ? (valueMode === 'name' ? c.name : c.code) : '';
    onChange({
      province: pVal,
      canton: cVal,
      district: '',
      provinceName: p?.name ?? '',
      cantonName: c?.name ?? '',
      districtName: '',
      otrasSenas,
      formattedAddress: formatCrAddress(p?.name, c?.name, '', otrasSenas),
    });
  };

  const emitDistrict = (raw: string) => {
    const p = selectedProvince;
    const c = selectedCanton;
    const d = p && c && raw ? findDistrict(p.id, c.id, raw) : undefined;
    const pVal = p ? (valueMode === 'name' ? p.name : p.code) : '';
    const cVal = c ? (valueMode === 'name' ? c.name : c.code) : '';
    const dVal = d ? (valueMode === 'name' ? d.name : d.code) : '';
    onChange({
      province: pVal,
      canton: cVal,
      district: dVal,
      provinceName: p?.name ?? '',
      cantonName: c?.name ?? '',
      districtName: d?.name ?? '',
      otrasSenas,
      formattedAddress: formatCrAddress(p?.name, c?.name, d?.name, otrasSenas),
    });
  };

  const emitSenas = (nextSenas: string) => {
    const p = selectedProvince;
    const c = selectedCanton;
    const d = selectedDistrict;
    const pVal = p ? (valueMode === 'name' ? p.name : p.code) : province;
    const cVal = c ? (valueMode === 'name' ? c.name : c.code) : canton;
    const dVal = d ? (valueMode === 'name' ? d.name : d.code) : district;
    onChange({
      province: pVal,
      canton: cVal,
      district: dVal,
      provinceName: p?.name ?? '',
      cantonName: c?.name ?? '',
      districtName: d?.name ?? '',
      otrasSenas: nextSenas,
      formattedAddress: formatCrAddress(p?.name, c?.name, d?.name, nextSenas),
    });
  };

  const previewText = formatCrAddress(
    selectedProvince?.name,
    selectedCanton?.name,
    selectedDistrict?.name,
    showOtrasSenas ? otrasSenas : '',
  );
  const codeSummary = selectedProvince
    ? [
        selectedProvince.code,
        selectedCanton?.code,
        selectedDistrict?.code,
      ]
        .filter(Boolean)
        .join('-')
    : '';

  return (
    <div className={compact ? 'space-y-1.5' : 'space-y-2'}>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <div>
          <label className={labelCls}>{labels?.province ?? 'Provincia'}</label>
          <select
            value={selectedProvince ? (valueMode === 'name' ? selectedProvince.name : selectedProvince.code) : ''}
            onChange={(e) => emitProvince(e.target.value)}
            disabled={loading && provinces.length === 0}
            className={selectCls}
          >
            <option value="">{loading ? 'Cargando...' : 'Provincia...'}</option>
            {provinces.map((item) => (
              <option key={item.id} value={valueMode === 'name' ? item.name : item.code}>
                {item.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className={labelCls}>{labels?.canton ?? 'Cantón'}</label>
          <select
            value={selectedCanton ? (valueMode === 'name' ? selectedCanton.name : selectedCanton.code) : ''}
            onChange={(e) => emitCanton(e.target.value)}
            disabled={!selectedProvince}
            className={selectCls}
          >
            <option value="">{selectedProvince ? 'Cantón...' : 'Elija provincia'}</option>
            {cantons.map((item) => (
              <option key={item.id} value={valueMode === 'name' ? item.name : item.code}>
                {item.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className={labelCls}>{labels?.district ?? 'Distrito'}</label>
          <select
            value={selectedDistrict ? (valueMode === 'name' ? selectedDistrict.name : selectedDistrict.code) : ''}
            onChange={(e) => emitDistrict(e.target.value)}
            disabled={!selectedCanton}
            className={selectCls}
          >
            <option value="">{selectedCanton ? 'Distrito...' : 'Elija cantón'}</option>
            {districts.map((item) => (
              <option key={item.id} value={valueMode === 'name' ? item.name : item.code}>
                {item.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {showOtrasSenas && (
        <input
          value={otrasSenas}
          onChange={(e) => emitSenas(e.target.value)}
          placeholder={labels?.otrasSenas ?? 'Otras señas (ej. 200m norte del parque, opcional)'}
          className={inputCls}
        />
      )}

      {showPreview && previewText && (
        <div className={previewCls}>
          <span className="truncate font-medium">{previewText}</span>
          {codeSummary && <span className={codeBadgeCls}>{codeSummary}</span>}
        </div>
      )}
    </div>
  );
};
