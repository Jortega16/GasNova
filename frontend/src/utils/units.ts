/** Unidad de visualización de la estación (presentación). */
export type UnitMeasure = 'Litros' | 'Galones';

/** Decimales fijos para litraje / volumen en toda la UI. */
export const VOLUME_DECIMALS = 3;

/**
 * La API entrega litros; la presentación convierte explícitamente.
 * Los galones son estadounidenses (3,785411784 L).
 * La unidad nativa del equipo se normaliza en el backend.
 */
export function litersToDisplay(value: number, _unit: UnitMeasure): number {
  return _unit === 'Galones' ? value / 3.785411784 : value;
}

/** Convierte la entrada de presentación a litros de API. */
export function displayToLiters(value: number, _unit: UnitMeasure): number {
  return _unit === 'Galones' ? value * 3.785411784 : value;
}

/** Etiqueta corta de la unidad actual. */
export function unitLabel(unit: UnitMeasure): string {
  return unit === 'Galones' ? 'Gal' : 'L';
}

/** Número de volumen con exactamente 3 decimales. */
export function formatVolumeValue(value: number): string {
  return Number(value || 0).toFixed(VOLUME_DECIMALS);
}

/** Formatea un volumen con 3 decimales y la unidad correcta (con conversión). */
export function formatVolume(value: number, unit: UnitMeasure): string {
  return `${formatVolumeValue(value)} ${unitLabel(unit)}`;
}
