/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type FuelType = 'Regular Unleaded' | 'Premium Unleaded' | 'Diesel' | 'Kerosene' | 'LPG';

export type PumpStatus = 'Dispensing' | 'Blocked' | 'Ready' | 'Prepaid' | 'Fueling' | 'Idle' | 'Unpaid' | 'Offline' | 'EndOfTransaction' | 'Authorized';

export interface NozzleTransaction {
  id: string;
  dateTime: string;
  dispenserId: number;
  volume: number;
  amount: number;
  fuelType: FuelType;
  status: 'Pending' | 'Processed';
  billingType?: 'Bajada' | 'Ticket' | 'Factura';
  createdAt?: number;
}

export interface NozzleState {
  fuelType: FuelType;
  status: PumpStatus;
  currentAmount: number;
  currentVolume: number;
  limitAmount?: number;
  progressPercent: number;
  isPostpaid?: boolean;
  pendingTransactions?: NozzleTransaction[];
  /** ID real de la transacción en el PTS-2, capturado en EndOfTransaction. */
  ptsTransactionId?: string;
  /** FuelGradeId del PTS-2 / BD (mapeo de manguera). */
  fuelGradeId?: number;
  /** Nombre de grado tal como viene del PTS-2. */
  fuelName?: string;
}

export interface DispenserState {
  id: number;
  name: string;
  nozzles: NozzleState[];
  isBlocked?: boolean;
}

export interface PumpState {
  id: number;
  name: string;
  nozzle: string;
  status: PumpStatus;
  fuelType: FuelType;
  currentAmount: number;
  currentVolume: number;
  limitAmount?: number;
  preauthorizedAmount?: number;
  progressPercent: number;
}

export interface TankState {
  id: string;
  name: string;
  fuelType: FuelType;
  currentLevel: number; // in display unit
  maxCapacity: number; // in display unit
  recentDelivery: string; // e.g., "2024-05-25 (2000 Gal)"
  estDaysRemaining: number;
  status: 'OK' | 'Low Level Alert';
  probeStatus?: 'Online' | 'Offline' | 'Error' | 'Unknown';
  volumeSource?: 'atg_live' | 'last_valid_db' | 'manual' | 'none';
  temperatureC?: number | null;
  waterVolume?: number | null;
  productHeightMm?: number | null;
  lastReadingAt?: string | null;
}

export interface PriceConfig {
  fuelType: FuelType;
  /** Nombre asignado en el PTS-2 (GetFuelGradesConfiguration.Name). */
  name?: string;
  price: number;
  lastUpdated: string;
}

export interface ScheduledPrice {
  id: string;
  dateTime: string;
  fuelType: FuelType;
  newPrice: number;
  status: 'Pending' | 'Applied' | 'Cancelled';
}

export interface PaymentMethod {
  id: string;
  name: string;
  emoji: string;
  color: string; // Tailwind bg color class or hex, e.g. "bg-emerald-50 text-emerald-700"
  enabled: boolean;
  isCustom?: boolean;
}

export interface Transaction {
  id: string;
  dateTime: string;
  pumpId: number;
  pumpName: string;
  volume: number; // in Gal
  amount: number; // in USD
  fuelType: FuelType;
  paymentType: string;
  shiftId?: string;
}

export interface ShiftAlert {
  id: string;
  dateTime: string;
  pumpName: string;
  volume: string;
  amount: string;
  paymentType: string;
  message?: string;
  isCustomNote?: boolean;
}

export interface ShiftDetails {
  shiftId: string;
  operatorName: string;
  startTime: string;
  endTime: string;
  status: 'Active' | 'Closed';
  /** Snapshot PTS al abrir: [{pump_id, volume, amount, ...}] */
  openingCounters?: Array<{
    pump_id: number;
    pump_name?: string;
    volume: number;
    amount: number;
  }>;
}

export type UserRole = 'Admin' | 'Manager' | 'Supervisor' | 'Operator';

export interface UserProfile {
  id: string;
  name: string;
  username: string;
  role: UserRole;
  avatar: string; // emoji or high contrast color or initials
  pin: string; // 4 digit passcode
  status: 'Active' | 'Inactive';
  must_change_pin?: boolean;
}
