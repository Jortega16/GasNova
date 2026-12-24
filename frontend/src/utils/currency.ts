export const CURRENCY_BY_COUNTRY: Record<string, string> = {
  CR: 'CRC',
  'COSTA RICA': 'CRC',
  PE: 'PEN',
  PERÚ: 'PEN',
  PERU: 'PEN',
  GT: 'GTQ',
  GUATEMALA: 'GTQ',
  US: 'USD',
  USA: 'USD',
};

export const CURRENCY_SYMBOL: Record<string, string> = {
  CRC: '₡',
  PEN: 'S/',
  GTQ: 'Q',
  USD: '$',
};

export function normalizeCurrencyCode(value?: string | null): string {
  const normalized = String(value || '').trim().toUpperCase();
  if (CURRENCY_SYMBOL[normalized]) return normalized;
  if (normalized === 'Q') return 'GTQ';
  if (normalized === '₡' || normalized === '¢') return 'CRC';
  if (normalized === 'S/') return 'PEN';
  if (normalized === '$') return 'USD';
  return '';
}

export function currencySymbol(code?: string | null, fallback = '$'): string {
  const normalized = normalizeCurrencyCode(code);
  return normalized ? CURRENCY_SYMBOL[normalized] : fallback;
}

export function resolveCurrencyCode(
  fiscalCode?: string | null,
  configuredCode?: string | null,
  configuredSymbol?: string | null,
  country?: string | null,
): string {
  return normalizeCurrencyCode(fiscalCode)
    || normalizeCurrencyCode(configuredCode)
    || normalizeCurrencyCode(configuredSymbol)
    || normalizeCurrencyCode(CURRENCY_BY_COUNTRY[String(country || '').trim().toUpperCase()])
    || 'USD';
}
