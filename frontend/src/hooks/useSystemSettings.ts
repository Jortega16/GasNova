import { useState, useEffect } from 'react';
import { api } from '../api';
import type { FuelType, PriceConfig } from '../types';
import { INITIAL_PRICES } from '../data';
import type { UnitMeasure } from '../utils/units';
import { currencySymbol, resolveCurrencyCode } from '../utils/currency';

export interface SystemSettings {
  unitMeasure: UnitMeasure;
  currencySymbol: string;
  currencyCode: string;
  stationCountry: string;
  stationCity: string;
  stationCanton: string;
  stationDepartment: string;
  autoAuthorizeOnNozzleUp: boolean;
  autoConsolidateEnabled: boolean;
  autoConsolidateMinutes: number;
}

interface UseSystemSettingsReturn {
  settings: SystemSettings;
  prices: PriceConfig[];
  priceWarning: string | null;
  setPrices: React.Dispatch<React.SetStateAction<PriceConfig[]>>;
  updateSetting: <K extends keyof SystemSettings>(key: K, value: SystemSettings[K]) => void;
  saveSetting: (key: string, value: string) => Promise<void>;
  refetch: () => void;
}

const DEFAULTS: SystemSettings = {
  unitMeasure: 'Litros',
  currencySymbol: '$',
  currencyCode: 'USD',
  stationCountry: 'Guatemala',
  stationCity: 'Ciudad de Guatemala',
  stationCanton: '',
  stationDepartment: 'Guatemala',
  autoAuthorizeOnNozzleUp: false,
  autoConsolidateEnabled: true,
  autoConsolidateMinutes: 5,
};

const PRICE_KEY_MAP: Record<FuelType, string> = {
  'Regular Unleaded': 'price_regular_unleaded',
  'Premium Unleaded': 'price_premium_unleaded',
  'Diesel': 'price_diesel',
  'Kerosene': 'price_kerosene',
  'LPG': 'price_lpg',
};

const NAME_KEY_MAP: Record<FuelType, string> = {
  'Regular Unleaded': 'fuel_name_regular_unleaded',
  'Premium Unleaded': 'fuel_name_premium_unleaded',
  'Diesel': 'fuel_name_diesel',
  'Kerosene': 'fuel_name_kerosene',
  'LPG': 'fuel_name_lpg',
};

export function useSystemSettings(): UseSystemSettingsReturn {
  const [settings, setSettings] = useState<SystemSettings>(DEFAULTS);
  const [prices, setPrices] = useState<PriceConfig[]>(INITIAL_PRICES);
  const [priceWarning, setPriceWarning] = useState<string | null>(null);

  const load = () => {
    api.getSystemSettings().then(res => {
      if (!res.ok || !res.data) return;
      const data = res.data;

      const rawCountry = data.station_country ?? DEFAULTS.stationCountry;
      const effectiveCurrencyCode = resolveCurrencyCode(
        data.orba_currency,
        data.currency_code,
        data.currency_symbol,
        data.station_country,
      );
      const rawCurrency = currencySymbol(effectiveCurrencyCode, data.currency_symbol ?? DEFAULTS.currencySymbol);
      const effectiveCountry =
        (data.orba_country_code === 'PE' || data.orba_country_code === 'CR') &&
        (!data.station_country || (data.station_country === 'Guatemala' && rawCurrency !== 'Q'))
          ? (data.orba_country_code === 'PE' ? 'Perú' : 'Costa Rica')
          : rawCountry;

      setSettings({
        unitMeasure: data.unit_measure === 'Galones' ? 'Galones' : 'Litros',
        currencySymbol: rawCurrency,
        currencyCode: effectiveCurrencyCode,
        stationCountry: effectiveCountry,
        stationCity: data.station_city ?? DEFAULTS.stationCity,
        stationCanton: data.station_canton ?? DEFAULTS.stationCanton,
        stationDepartment: data.station_department ?? DEFAULTS.stationDepartment,
        autoAuthorizeOnNozzleUp: data.auto_authorize_on_nozzle_up === 'true',
        autoConsolidateEnabled: data.auto_consolidate_enabled === 'true',
        autoConsolidateMinutes: (() => {
          const parsed = parseFloat(data.auto_consolidate_minutes);
          return !isNaN(parsed) && parsed > 0 ? parsed : DEFAULTS.autoConsolidateMinutes;
        })(),
      });

      setPrices(prev => {
        const byFuel = new Map(prev.map(p => [p.fuelType, p]));
        let normalizedGuatemalaPrice = false;
        (Object.keys(PRICE_KEY_MAP) as FuelType[]).forEach((fuelType) => {
          const priceKey = PRICE_KEY_MAP[fuelType];
          const nameKey = NAME_KEY_MAP[fuelType];
          const parsed = priceKey && data[priceKey] ? parseFloat(data[priceKey]) : NaN;
          const ptsName = nameKey && data[nameKey] ? String(data[nameKey]).trim() : '';
          const existing = byFuel.get(fuelType);
          if ((!isNaN(parsed) && parsed > 0) || ptsName) {
            let resolvedPrice = !isNaN(parsed) && parsed > 0 ? parsed : (existing?.price ?? 0);
            if (effectiveCountry === 'Guatemala' && rawCurrency === 'Q' && resolvedPrice >= 100) {
              resolvedPrice /= 100;
              normalizedGuatemalaPrice = true;
            }
            byFuel.set(fuelType, {
              fuelType,
              price: resolvedPrice,
              name: ptsName || existing?.name,
              lastUpdated: existing?.lastUpdated ?? 'PTS-2',
            });
          }
        });
        setPriceWarning(normalizedGuatemalaPrice
          ? 'El PTS-2/reportes usan centavos en al menos un precio. GasNova lo interpretó en moneda decimal; confirme los precios en Config. Precios.'
          : null);
        const order: FuelType[] = ['Regular Unleaded', 'Premium Unleaded', 'Diesel', 'Kerosene', 'LPG'];
        return order.filter(ft => byFuel.has(ft)).map(ft => byFuel.get(ft)!);
      });
    });
  };

  useEffect(() => { load(); }, []);

  const updateSetting = <K extends keyof SystemSettings>(key: K, value: SystemSettings[K]) => {
    setSettings(prev => ({ ...prev, [key]: value }));
  };

  const saveSetting = async (key: string, value: string) => {
    await api.updateSystemSetting(key, value);
  };

  return { settings, prices, priceWarning, setPrices, updateSetting, saveSetting, refetch: load };
}
