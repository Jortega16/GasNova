/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Ban,
  CheckCircle2,
  CreditCard,
  Edit2,
  Gift,
  History,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Unlock,
  Wallet,
  X,
} from 'lucide-react';
import { api } from '../api';
import type {
  FleetCardMovement,
  FleetCardRecord,
  FleetCardStats,
  FleetCardType,
} from '../api/types';

type FleetTabId = 'cards' | 'create' | 'operations' | 'movements';

interface FleetCardsViewProps {
  currencySymbol?: string;
  unitMeasure?: string;
}

const FUEL_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'Regular Unleaded', label: 'Regular' },
  { value: 'Premium Unleaded', label: 'Premium' },
  { value: 'Diesel', label: 'Diesel' },
  { value: 'LPG', label: 'GLP' },
  { value: 'Kerosene', label: 'Queroseno' },
];

const CARD_TYPE_META: Record<
  FleetCardType,
  { label: string; badgeCls: string; cardCls: string; desc: string }
> = {
  prepaid: {
    label: 'Prepago',
    badgeCls: 'bg-emerald-100 text-emerald-800 border-emerald-200',
    cardCls: 'border-emerald-300 bg-emerald-50/70',
    desc: 'Saldo recargado por adelantado. Se descuenta en cada despacho.',
  },
  postpaid: {
    label: 'Pospago / Crédito',
    badgeCls: 'bg-blue-100 text-blue-800 border-blue-200',
    cardCls: 'border-blue-300 bg-blue-50/70',
    desc: 'Línea de crédito corporativa con límite mensual y abonos.',
  },
  loyalty: {
    label: 'Fidelidad',
    badgeCls: 'bg-amber-100 text-amber-800 border-amber-200',
    cardCls: 'border-amber-300 bg-amber-50/70',
    desc: 'Acumula puntos por consumo y permite canjes en estación.',
  },
};

const TX_TYPE_META: Record<string, { label: string; cls: string }> = {
  charge: { label: 'Consumo POS', cls: 'bg-rose-100 text-rose-800' },
  topup: { label: 'Recarga', cls: 'bg-emerald-100 text-emerald-800' },
  payment: { label: 'Abono', cls: 'bg-blue-100 text-blue-800' },
  points_earn: { label: 'Pts ganados', cls: 'bg-amber-100 text-amber-800' },
  points_redeem: { label: 'Canje pts', cls: 'bg-purple-100 text-purple-800' },
  adjustment: { label: 'Ajuste', cls: 'bg-slate-200 text-slate-700' },
};

function fmtMoney(val: number, symbol: string): string {
  return `${symbol}${val.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export default function FleetCardsView({
  currencySymbol = '$',
  unitMeasure = 'Litros',
}: FleetCardsViewProps) {
  const unitShort = unitMeasure === 'Galones' ? 'Gal' : 'L';

  const [activeTab, setActiveTab] = useState<FleetTabId>('cards');
  const [cards, setCards] = useState<FleetCardRecord[]>([]);
  const [stats, setStats] = useState<FleetCardStats>({
    total: 0,
    active: 0,
    prepaid_count: 0,
    postpaid_count: 0,
    loyalty_count: 0,
    total_prepaid_balance: 0,
    total_postpaid_used: 0,
    total_postpaid_limit: 0,
    total_points: 0,
  });
  const [movements, setMovements] = useState<FleetCardMovement[]>([]);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Filters
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [movTypeFilter, setMovTypeFilter] = useState<string>('all');
  const [movSearch, setMovSearch] = useState('');

  // Create form
  const [newType, setNewType] = useState<FleetCardType>('prepaid');
  const [newCode, setNewCode] = useState('');
  const [newRfid, setNewRfid] = useState('');
  const [newHolder, setNewHolder] = useState('');
  const [newCompany, setNewCompany] = useState('');
  const [newIdentification, setNewIdentification] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newPlate, setNewPlate] = useState('');
  const [newAllowedFuels, setNewAllowedFuels] = useState<string[]>([]);
  const [newRequireOdometer, setNewRequireOdometer] = useState(false);
  const [newInitialBalance, setNewInitialBalance] = useState('');
  const [newCreditLimit, setNewCreditLimit] = useState('');
  const [newDailyLimit, setNewDailyLimit] = useState('');
  const [newPointsBalance, setNewPointsBalance] = useState('');
  const [newPointsRate, setNewPointsRate] = useState('1');
  const [newDiscountPct, setNewDiscountPct] = useState('0');
  const [newNotes, setNewNotes] = useState('');
  const [creating, setCreating] = useState(false);

  // Quick Operations tab
  const [opQuery, setOpQuery] = useState('');
  const [opMatches, setOpMatches] = useState<FleetCardRecord[]>([]);
  const [opCard, setOpCard] = useState<FleetCardRecord | null>(null);
  const [opAmount, setOpAmount] = useState('');
  const [opPoints, setOpPoints] = useState('');
  const [opRef, setOpRef] = useState('');
  const [opNotes, setOpNotes] = useState('');
  const [opBusy, setOpBusy] = useState(false);

  // Modal for quick topup/redeem/edit
  const [actionModal, setActionModal] = useState<{
    mode: 'topup' | 'redeem' | 'edit';
    card: FleetCardRecord;
  } | null>(null);
  const [modalAmount, setModalAmount] = useState('');
  const [modalRef, setModalRef] = useState('');
  const [modalHolder, setModalHolder] = useState('');
  const [modalCompany, setModalCompany] = useState('');
  const [modalPlate, setModalPlate] = useState('');
  const [modalCreditLimit, setModalCreditLimit] = useState('');
  const [modalDailyLimit, setModalDailyLimit] = useState('');
  const [modalPointsRate, setModalPointsRate] = useState('1');
  const [modalDiscountPct, setModalDiscountPct] = useState('0');
  const [modalRequireOdo, setModalRequireOdo] = useState(false);
  const [modalBusy, setModalBusy] = useState(false);

  const flash = (type: 'ok' | 'err', text: string) => {
    setNotice({ type, text });
    setTimeout(() => setNotice(null), 4500);
  };

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [cardsRes, movsRes] = await Promise.all([
        api.listFleetCards(),
        api.listFleetMovements({ limit: 150 }),
      ]);
      if (cardsRes.ok && Array.isArray(cardsRes.data)) {
        setCards(cardsRes.data);
        if (cardsRes.stats) setStats(cardsRes.stats);
      }
      if (movsRes.ok && Array.isArray(movsRes.data)) {
        setMovements(movsRes.data);
      }
    } catch {
      flash('err', 'No se pudo cargar la información de tarjetas y flota.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const filteredCards = useMemo(() => {
    const q = search.trim().toLowerCase();
    return cards.filter((c) => {
      if (typeFilter !== 'all' && c.card_type !== typeFilter) return false;
      if (statusFilter !== 'all' && c.status !== statusFilter) return false;
      if (!q) return true;
      return (
        c.card_code.toLowerCase().includes(q) ||
        c.holder_name.toLowerCase().includes(q) ||
        c.company_name.toLowerCase().includes(q) ||
        c.vehicle_plate.toLowerCase().includes(q) ||
        c.rfid_tag.toLowerCase().includes(q) ||
        c.identification.toLowerCase().includes(q)
      );
    });
  }, [cards, typeFilter, statusFilter, search]);

  const filteredMovements = useMemo(() => {
    const q = movSearch.trim().toLowerCase();
    return movements.filter((m) => {
      if (movTypeFilter !== 'all' && m.tx_type !== movTypeFilter) return false;
      if (!q) return true;
      return (
        m.card_code.toLowerCase().includes(q) ||
        m.holder_name.toLowerCase().includes(q) ||
        m.reference.toLowerCase().includes(q) ||
        m.vehicle_plate.toLowerCase().includes(q) ||
        m.notes.toLowerCase().includes(q)
      );
    });
  }, [movements, movTypeFilter, movSearch]);

  const toggleAllowedFuel = (fuel: string) => {
    setNewAllowedFuels((prev) =>
      prev.includes(fuel) ? prev.filter((f) => f !== fuel) : [...prev, fuel],
    );
  };

  const resetCreateForm = () => {
    setNewCode('');
    setNewRfid('');
    setNewHolder('');
    setNewCompany('');
    setNewIdentification('');
    setNewEmail('');
    setNewPhone('');
    setNewPlate('');
    setNewAllowedFuels([]);
    setNewRequireOdometer(false);
    setNewInitialBalance('');
    setNewCreditLimit('');
    setNewDailyLimit('');
    setNewPointsBalance('');
    setNewPointsRate('1');
    setNewDiscountPct('0');
    setNewNotes('');
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newHolder.trim()) return;
    setCreating(true);
    try {
      const res = await api.createFleetCard({
        card_type: newType,
        card_code: newCode.trim() || undefined,
        rfid_tag: newRfid.trim() || undefined,
        holder_name: newHolder.trim(),
        company_name: newCompany.trim() || undefined,
        identification: newIdentification.trim() || undefined,
        email: newEmail.trim() || undefined,
        phone: newPhone.trim() || undefined,
        vehicle_plate: newPlate.trim().toUpperCase() || undefined,
        allowed_fuels: newAllowedFuels.length > 0 ? newAllowedFuels : undefined,
        require_odometer: newRequireOdometer,
        initial_balance: newType === 'prepaid' ? parseFloat(newInitialBalance || '0') || 0 : 0,
        credit_limit: newType === 'postpaid' ? parseFloat(newCreditLimit || '0') || 0 : 0,
        daily_limit: newType !== 'loyalty' ? parseFloat(newDailyLimit || '0') || 0 : 0,
        points_balance: newType === 'loyalty' ? parseInt(newPointsBalance || '0', 10) || 0 : 0,
        points_rate: newType === 'loyalty' ? parseFloat(newPointsRate || '1') || 1 : 1,
        discount_pct: parseFloat(newDiscountPct || '0') || 0,
        notes: newNotes.trim() || undefined,
      });
      if (!res.ok || !res.data) {
        flash('err', res.error || 'No se pudo crear la tarjeta.');
        return;
      }
      flash('ok', `✓ Tarjeta ${res.data.card_code} (${CARD_TYPE_META[res.data.card_type].label}) creada.`);
      resetCreateForm();
      await loadData();
      setActiveTab('cards');
    } finally {
      setCreating(false);
    }
  };

  const handleToggleStatus = async (card: FleetCardRecord) => {
    const nextStatus = card.status === 'active' ? 'blocked' : 'active';
    const res = await api.updateFleetCard(card.id, { status: nextStatus });
    if (!res.ok) {
      flash('err', res.error || 'No se pudo cambiar el estado.');
      return;
    }
    flash('ok', `Tarjeta ${card.card_code} ahora está ${nextStatus === 'active' ? 'activa' : 'bloqueada'}.`);
    await loadData();
  };

  const handleDelete = async (card: FleetCardRecord) => {
    if (!window.confirm(`¿Eliminar o bloquear la tarjeta ${card.card_code} (${card.holder_name})?`)) return;
    const res = await api.deleteFleetCard(card.id);
    if (!res.ok) {
      flash('err', res.error || 'No se pudo eliminar la tarjeta.');
      return;
    }
    flash('ok', res.message || `Tarjeta ${card.card_code} procesada.`);
    await loadData();
  };

  const openModal = (mode: 'topup' | 'redeem' | 'edit', card: FleetCardRecord) => {
    setActionModal({ mode, card });
    setModalAmount('');
    setModalRef('');
    setModalHolder(card.holder_name);
    setModalCompany(card.company_name);
    setModalPlate(card.vehicle_plate);
    setModalCreditLimit(String(card.credit_limit || 0));
    setModalDailyLimit(String(card.daily_limit || 0));
    setModalPointsRate(String(card.points_rate || 1));
    setModalDiscountPct(String(card.discount_pct || 0));
    setModalRequireOdo(card.require_odometer);
  };

  const submitModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!actionModal) return;
    setModalBusy(true);
    try {
      const { mode, card } = actionModal;
      if (mode === 'topup') {
        const amt = parseFloat(modalAmount);
        if (!Number.isFinite(amt) || amt <= 0) return;
        const res = await api.topupFleetCard(card.id, { amount: amt, reference: modalRef.trim() || undefined });
        if (!res.ok) {
          flash('err', res.error || 'No se pudo procesar la operación.');
          return;
        }
        flash(
          'ok',
          card.card_type === 'prepaid'
            ? `✓ Recarga de ${fmtMoney(amt, currencySymbol)} aplicada a ${card.card_code}.`
            : `✓ Abono de ${fmtMoney(amt, currencySymbol)} aplicado a ${card.card_code}.`,
        );
      } else if (mode === 'redeem') {
        const pts = parseInt(modalAmount, 10);
        if (!Number.isFinite(pts) || pts <= 0) return;
        const res = await api.redeemFleetPoints(card.id, { points: pts, reference: modalRef.trim() || undefined });
        if (!res.ok) {
          flash('err', res.error || 'No se pudo canjear los puntos.');
          return;
        }
        flash('ok', `✓ Se canjearon ${pts} pts en ${card.card_code}.`);
      } else {
        const res = await api.updateFleetCard(card.id, {
          holder_name: modalHolder.trim(),
          company_name: modalCompany.trim(),
          vehicle_plate: modalPlate.trim().toUpperCase(),
          credit_limit: card.card_type === 'postpaid' ? parseFloat(modalCreditLimit || '0') || 0 : undefined,
          daily_limit: card.card_type !== 'loyalty' ? parseFloat(modalDailyLimit || '0') || 0 : undefined,
          points_rate: card.card_type === 'loyalty' ? parseFloat(modalPointsRate || '1') || 1 : undefined,
          discount_pct: parseFloat(modalDiscountPct || '0') || 0,
          require_odometer: modalRequireOdo,
        });
        if (!res.ok) {
          flash('err', res.error || 'No se pudo actualizar la tarjeta.');
          return;
        }
        flash('ok', `✓ Tarjeta ${card.card_code} actualizada.`);
      }
      setActionModal(null);
      await loadData();
    } finally {
      setModalBusy(false);
    }
  };

  const handleOpLookup = async () => {
    const q = opQuery.trim();
    if (!q) return;
    const res = await api.lookupFleetCards(q);
    if (res.ok) {
      setOpMatches(res.matches || []);
      if (res.exact) {
        setOpCard(res.exact);
      } else if ((res.matches || []).length === 1) {
        setOpCard(res.matches![0]);
      }
    }
  };

  const handleOpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!opCard) return;
    setOpBusy(true);
    try {
      if (opCard.card_type === 'loyalty') {
        const pts = parseInt(opPoints, 10);
        if (!Number.isFinite(pts) || pts <= 0) return;
        const res = await api.redeemFleetPoints(opCard.id, {
          points: pts,
          reference: opRef.trim() || undefined,
          notes: opNotes.trim() || undefined,
        });
        if (!res.ok || !res.data) {
          flash('err', res.error || 'No se pudo canjear puntos.');
          return;
        }
        setOpCard(res.data.card);
        setOpPoints('');
        setOpRef('');
        setOpNotes('');
        flash('ok', `✓ Canje aplicado. Puntos restantes: ${res.data.card.points_balance} pts.`);
      } else {
        const amt = parseFloat(opAmount);
        if (!Number.isFinite(amt) || amt <= 0) return;
        const res = await api.topupFleetCard(opCard.id, {
          amount: amt,
          reference: opRef.trim() || undefined,
          notes: opNotes.trim() || undefined,
        });
        if (!res.ok || !res.data) {
          flash('err', res.error || 'No se pudo aplicar la operación.');
          return;
        }
        setOpCard(res.data.card);
        setOpAmount('');
        setOpRef('');
        setOpNotes('');
        flash(
          'ok',
          opCard.card_type === 'prepaid'
            ? `✓ Recarga aplicada. Nuevo saldo: ${fmtMoney(res.data.card.balance, currencySymbol)}.`
            : `✓ Abono aplicado. Crédito disponible: ${fmtMoney(res.data.card.available_amount, currencySymbol)}.`,
        );
      }
      await loadData();
    } finally {
      setOpBusy(false);
    }
  };

  const tabs: Array<{
    id: FleetTabId;
    label: string;
    hint: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: string;
  }> = [
    { id: 'cards', label: 'Directorio', hint: 'Prepago, pospago y fidelidad', icon: CreditCard, badge: String(stats.total) },
    { id: 'create', label: 'Nueva Tarjeta', hint: 'Alta rápida de tarjeta', icon: Plus },
    { id: 'operations', label: 'Recargas y Abonos', hint: 'Caja rápida y canjes', icon: Wallet },
    { id: 'movements', label: 'Movimientos', hint: 'Auditoría y consumos', icon: History, badge: String(movements.length) },
  ];

  return (
    <div className="space-y-5 animate-fadeIn" id="fleet-card-management-grid">
      {/* Header + KPIs + Tabs */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="bg-gradient-to-r from-slate-950 via-[#102d55] to-[#173e70] px-5 py-4 text-white">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="space-y-1">
              <div className="flex items-center gap-2.5">
                <span className="rounded-lg border border-white/15 bg-white/10 p-2">
                  <CreditCard className="h-5 w-5 text-blue-200" />
                </span>
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-blue-200">
                    Integrado con Punto de Venta
                  </p>
                  <h2 className="font-sans text-lg font-extrabold tracking-tight">
                    Gestión de Tarjetas y Flota
                  </h2>
                </div>
              </div>
              <p className="text-xs text-slate-300">
                Administra tarjetas <strong>Prepago</strong>, <strong>Pospago (Crédito)</strong> y{' '}
                <strong>Fidelidad (Puntos)</strong> con validación inmediata en caja.
              </p>
            </div>
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadData()}
              className="inline-flex w-fit items-center gap-1.5 rounded-lg border border-white/20 bg-white/10 px-3 py-1.5 text-xs font-bold text-white transition-colors hover:bg-white/20 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Actualizar
            </button>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-xl border border-white/10 bg-white/10 px-3.5 py-2.5">
              <p className="text-[10px] font-bold uppercase tracking-wider text-blue-200">Tarjetas Activas</p>
              <p className="mt-0.5 font-mono text-xl font-extrabold">{stats.active} / {stats.total}</p>
            </div>
            <div className="rounded-xl border border-emerald-300/20 bg-emerald-400/10 px-3.5 py-2.5">
              <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-200">Saldo Prepago ({stats.prepaid_count})</p>
              <p className="mt-0.5 font-mono text-xl font-extrabold text-emerald-100">
                {fmtMoney(stats.total_prepaid_balance, currencySymbol)}
              </p>
            </div>
            <div className="rounded-xl border border-blue-300/20 bg-blue-400/10 px-3.5 py-2.5">
              <p className="text-[10px] font-bold uppercase tracking-wider text-blue-200">Cartera Pospago ({stats.postpaid_count})</p>
              <p className="mt-0.5 font-mono text-base font-extrabold text-blue-100">
                {fmtMoney(stats.total_postpaid_used, currencySymbol)}{' '}
                <span className="text-[11px] font-normal text-blue-200">
                  / {fmtMoney(stats.total_postpaid_limit, currencySymbol)}
                </span>
              </p>
            </div>
            <div className="rounded-xl border border-amber-300/20 bg-amber-400/10 px-3.5 py-2.5">
              <p className="text-[10px] font-bold uppercase tracking-wider text-amber-200">Puntos Fidelidad ({stats.loyalty_count})</p>
              <p className="mt-0.5 font-mono text-xl font-extrabold text-amber-100">
                {stats.total_points.toLocaleString('en-US')} pts
              </p>
            </div>
          </div>
        </div>

        {notice && (
          <div
            className={`border-b px-5 py-2.5 text-xs font-bold ${
              notice.type === 'ok'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-rose-200 bg-rose-50 text-rose-800'
            }`}
          >
            {notice.text}
          </div>
        )}

        <div className="border-b border-slate-200 bg-slate-50/80 px-3 pt-3 sm:px-4">
          <div className="flex gap-2 overflow-x-auto pb-3" role="tablist" aria-label="Secciones de gestión de tarjetas">
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(tab.id)}
                  className={`group min-w-[170px] flex-1 rounded-xl border px-3.5 py-2.5 text-left transition-all cursor-pointer sm:flex-none sm:min-w-[190px] ${
                    active
                      ? 'border-[#1b365d] bg-[#1b365d] text-white shadow-md'
                      : 'border-slate-200 bg-white text-slate-600 hover:border-blue-300 hover:bg-blue-50/60'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-blue-200' : 'text-slate-400 group-hover:text-[#355e9e]'}`} />
                    <span className="text-xs font-extrabold">{tab.label}</span>
                    {tab.badge && (
                      <span
                        className={`ml-auto rounded-full px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                          active ? 'bg-white/15 text-blue-100' : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {tab.badge}
                      </span>
                    )}
                  </div>
                  <p className={`mt-1 pl-6 text-[9px] ${active ? 'text-blue-100/80' : 'text-slate-400'}`}>{tab.hint}</p>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* ── TAB 1: Directorio ─────────────────────────────────────────────── */}
      {activeTab === 'cards' && (
        <div className="overflow-hidden rounded-xl border border-neutral-300 bg-white shadow-sm">
          <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 bg-slate-50 px-5 py-3.5">
            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar por código, placa, RFID, titular o cédula..."
                className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-8 pr-3 text-xs focus:border-[#355e9e] focus:outline-none"
              />
            </div>
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700"
            >
              <option value="all">Todos los tipos</option>
              <option value="prepaid">Prepago</option>
              <option value="postpaid">Pospago / Crédito</option>
              <option value="loyalty">Fidelidad</option>
            </select>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700"
            >
              <option value="all">Todos los estados</option>
              <option value="active">Activas</option>
              <option value="suspended">Suspendidas</option>
              <option value="blocked">Bloqueadas</option>
            </select>
            <button
              type="button"
              onClick={() => setActiveTab('create')}
              className="inline-flex items-center gap-1 rounded-lg bg-[#1b365d] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#2a4f8f] cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" /> Nueva
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs" id="fleet-cards-table">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-100 font-bold uppercase tracking-wider text-slate-600">
                  <th className="px-4 py-3">Tarjeta / Placa</th>
                  <th className="px-4 py-3">Tipo</th>
                  <th className="px-4 py-3">Titular / Empresa</th>
                  <th className="px-4 py-3 text-right">Saldo / Crédito / Pts</th>
                  <th className="px-4 py-3">Reglas</th>
                  <th className="px-4 py-3 text-center">Estado</th>
                  <th className="px-4 py-3 text-right">Acciones</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredCards.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-slate-400">
                      {cards.length === 0
                        ? 'Aún no hay tarjetas registradas. Crea la primera en "Nueva Tarjeta".'
                        : 'No hay tarjetas que coincidan con el filtro.'}
                    </td>
                  </tr>
                ) : (
                  filteredCards.map((card) => {
                    const meta = CARD_TYPE_META[card.card_type];
                    return (
                      <tr key={card.id} className="hover:bg-slate-50">
                        <td className="px-4 py-3">
                          <p className="font-mono font-bold text-slate-900">{card.card_code}</p>
                          <p className="font-mono text-[10px] text-slate-500">
                            {card.vehicle_plate ? `Placa: ${card.vehicle_plate}` : 'Sin placa'}
                            {card.rfid_tag ? ` · RFID: ${card.rfid_tag}` : ''}
                          </p>
                        </td>
                        <td className="px-4 py-3">
                          <span className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-bold ${meta.badgeCls}`}>
                            {meta.label}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <p className="font-bold text-slate-800">{card.holder_name}</p>
                          <p className="text-[10px] text-slate-500">
                            {[card.company_name, card.identification].filter(Boolean).join(' · ') || '—'}
                          </p>
                        </td>
                        <td className="px-4 py-3 text-right font-mono">
                          {card.card_type === 'prepaid' && (
                            <>
                              <p className="font-bold text-emerald-700">{fmtMoney(card.balance, currencySymbol)}</p>
                              <p className="text-[10px] text-slate-500">Disponible</p>
                            </>
                          )}
                          {card.card_type === 'postpaid' && (
                            <>
                              <p className="font-bold text-blue-800">{fmtMoney(card.available_amount, currencySymbol)}</p>
                              <p className="text-[10px] text-slate-500">
                                Usado: {fmtMoney(card.credit_used, currencySymbol)} / {fmtMoney(card.credit_limit, currencySymbol)}
                              </p>
                            </>
                          )}
                          {card.card_type === 'loyalty' && (
                            <>
                              <p className="font-bold text-amber-700">{card.points_balance.toLocaleString('en-US')} pts</p>
                              <p className="text-[10px] text-slate-500">{card.points_rate} pts/{unitShort}</p>
                            </>
                          )}
                        </td>
                        <td className="px-4 py-3 text-[10px] text-slate-600">
                          <p>{card.allowed_fuels.length > 0 ? card.allowed_fuels.map((f) => FUEL_OPTIONS.find((o) => o.value === f)?.label || f).join(', ') : 'Todos los comb.'}</p>
                          <p className="text-slate-400">
                            {card.daily_limit > 0 ? `Tope diario: ${fmtMoney(card.daily_limit, currencySymbol)}` : 'Sin tope diario'}
                            {card.require_odometer ? ' · Pide km' : ''}
                            {card.discount_pct > 0 ? ` · ${card.discount_pct}% desc.` : ''}
                          </p>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                              card.status === 'active'
                                ? 'bg-emerald-100 text-emerald-800'
                                : card.status === 'suspended'
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-rose-100 text-rose-800'
                            }`}
                          >
                            {card.status === 'active' ? 'Activa' : card.status === 'suspended' ? 'Suspendida' : 'Bloqueada'}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="flex items-center justify-end gap-1">
                            {card.card_type === 'loyalty' ? (
                              <button
                                type="button"
                                onClick={() => openModal('redeem', card)}
                                className="rounded bg-amber-100 px-2 py-1 text-[10px] font-bold text-amber-900 hover:bg-amber-200 cursor-pointer"
                                title="Canjear puntos"
                              >
                                <Gift className="h-3.5 w-3.5" />
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => openModal('topup', card)}
                                className="rounded bg-emerald-100 px-2 py-1 text-[10px] font-bold text-emerald-900 hover:bg-emerald-200 cursor-pointer"
                                title={card.card_type === 'prepaid' ? 'Recargar saldo' : 'Registrar abono'}
                              >
                                <Wallet className="h-3.5 w-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => openModal('edit', card)}
                              className="rounded bg-slate-100 p-1 text-slate-700 hover:bg-slate-200 cursor-pointer"
                              title="Editar"
                            >
                              <Edit2 className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleToggleStatus(card)}
                              className="rounded bg-slate-100 p-1 text-slate-700 hover:bg-slate-200 cursor-pointer"
                              title={card.status === 'active' ? 'Bloquear' : 'Activar'}
                            >
                              {card.status === 'active' ? <Lock className="h-3.5 w-3.5 text-amber-700" /> : <Unlock className="h-3.5 w-3.5 text-emerald-700" />}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDelete(card)}
                              className="rounded bg-rose-50 p-1 text-rose-600 hover:bg-rose-100 cursor-pointer"
                              title="Eliminar / Bloquear"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── TAB 2: Nueva Tarjeta ──────────────────────────────────────────── */}
      {activeTab === 'create' && (
        <form onSubmit={handleCreate} className="space-y-5 rounded-xl border border-neutral-300 bg-white p-6 shadow-sm" id="fleet-card-creation-form">
          <div>
            <h3 className="text-sm font-extrabold text-slate-900">1. Selecciona el tipo de tarjeta</h3>
            <div className="mt-2.5 grid grid-cols-1 gap-3 md:grid-cols-3">
              {(['prepaid', 'postpaid', 'loyalty'] as FleetCardType[]).map((t) => {
                const meta = CARD_TYPE_META[t];
                const selected = newType === t;
                return (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setNewType(t)}
                    className={`rounded-xl border-2 p-4 text-left transition-all cursor-pointer ${
                      selected ? `${meta.cardCls} shadow-sm` : 'border-slate-200 bg-white hover:border-slate-300'
                    }`}
                  >
                    <p className="flex items-center justify-between text-sm font-extrabold text-slate-900">
                      <span>{meta.label}</span>
                      {selected && <CheckCircle2 className="h-4 w-4 text-slate-800" />}
                    </p>
                    <p className="mt-1 text-xs text-slate-600">{meta.desc}</p>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div>
              <label className="mb-1 block text-[10px] font-bold uppercase text-slate-500">Titular / Chofer *</label>
              <input
                required
                value={newHolder}
                onChange={(e) => setNewHolder(e.target.value)}
                placeholder="Ej. Carlos Méndez"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#355e9e] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[10px] font-bold uppercase text-slate-500">Empresa / Flota (opcional)</label>
              <input
                value={newCompany}
                onChange={(e) => setNewCompany(e.target.value)}
                placeholder="Ej. Transportes del Valle S.A."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#355e9e] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[10px] font-bold uppercase text-slate-500">Placa del Vehículo</label>
              <input
                value={newPlate}
                onChange={(e) => setNewPlate(e.target.value.toUpperCase())}
                placeholder="Ej. ABC-123"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs uppercase focus:border-[#355e9e] focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-[10px] font-bold uppercase text-slate-500">Código Tarjeta (vacío = automático)</label>
              <input
                value={newCode}
                onChange={(e) => setNewCode(e.target.value.toUpperCase())}
                placeholder={`Auto (${newType === 'prepaid' ? 'PRE-0001' : newType === 'postpaid' ? 'POS-0001' : 'FID-0001'})`}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs uppercase focus:border-[#355e9e] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[10px] font-bold uppercase text-slate-500">Tag RFID (opcional)</label>
              <input
                value={newRfid}
                onChange={(e) => setNewRfid(e.target.value.toUpperCase())}
                placeholder="Hex / UID del lector"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs uppercase focus:border-[#355e9e] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[10px] font-bold uppercase text-slate-500">Cédula / RUC (para factura)</label>
              <input
                value={newIdentification}
                onChange={(e) => setNewIdentification(e.target.value)}
                placeholder="Para rellenar cliente en POS"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs focus:border-[#355e9e] focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1 block text-[10px] font-bold uppercase text-slate-500">Correo electrónico</label>
              <input
                type="email"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="facturacion@empresa.com"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#355e9e] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[10px] font-bold uppercase text-slate-500">Teléfono</label>
              <input
                value={newPhone}
                onChange={(e) => setNewPhone(e.target.value)}
                placeholder="8888-8888"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#355e9e] focus:outline-none"
              />
            </div>

            {newType === 'prepaid' && (
              <div>
                <label className="mb-1 block text-[10px] font-bold uppercase text-emerald-700">Saldo Inicial ({currencySymbol})</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={newInitialBalance}
                  onChange={(e) => setNewInitialBalance(e.target.value)}
                  placeholder="0.00"
                  className="w-full rounded-lg border border-emerald-300 bg-emerald-50/40 px-3 py-2 font-mono text-xs focus:outline-none"
                />
              </div>
            )}
            {newType === 'postpaid' && (
              <div>
                <label className="mb-1 block text-[10px] font-bold uppercase text-blue-700">Límite de Crédito ({currencySymbol})</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={newCreditLimit}
                  onChange={(e) => setNewCreditLimit(e.target.value)}
                  placeholder="50000"
                  className="w-full rounded-lg border border-blue-300 bg-blue-50/40 px-3 py-2 font-mono text-xs focus:outline-none"
                />
              </div>
            )}
            {newType === 'loyalty' && (
              <div>
                <label className="mb-1 block text-[10px] font-bold uppercase text-amber-700">Puntos Iniciales</label>
                <input
                  type="number"
                  min="0"
                  value={newPointsBalance}
                  onChange={(e) => setNewPointsBalance(e.target.value)}
                  placeholder="0"
                  className="w-full rounded-lg border border-amber-300 bg-amber-50/40 px-3 py-2 font-mono text-xs focus:outline-none"
                />
              </div>
            )}

            {newType !== 'loyalty' ? (
              <div>
                <label className="mb-1 block text-[10px] font-bold uppercase text-slate-500">Tope Diario ({currencySymbol}, 0 = sin tope)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={newDailyLimit}
                  onChange={(e) => setNewDailyLimit(e.target.value)}
                  placeholder="0"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs focus:outline-none"
                />
              </div>
            ) : (
              <div>
                <label className="mb-1 block text-[10px] font-bold uppercase text-slate-500">Puntos por {unitShort}</label>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  value={newPointsRate}
                  onChange={(e) => setNewPointsRate(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs focus:outline-none"
                />
              </div>
            )}

            <div>
              <label className="mb-1 block text-[10px] font-bold uppercase text-slate-500">Descuento informativo (%)</label>
              <input
                type="number"
                step="0.1"
                min="0"
                max="100"
                value={newDiscountPct}
                onChange={(e) => setNewDiscountPct(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 rounded-xl border border-slate-200 bg-slate-50 p-4 md:grid-cols-2">
            <div>
              <p className="mb-2 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                Combustibles permitidos (ninguno marcado = todos)
              </p>
              <div className="flex flex-wrap gap-2">
                {FUEL_OPTIONS.map((f) => {
                  const checked = newAllowedFuels.includes(f.value);
                  return (
                    <button
                      key={f.value}
                      type="button"
                      onClick={() => toggleAllowedFuel(f.value)}
                      className={`rounded-full border px-3 py-1 text-xs font-bold transition-colors cursor-pointer ${
                        checked
                          ? 'border-[#1b365d] bg-[#1b365d] text-white'
                          : 'border-slate-300 bg-white text-slate-600 hover:border-blue-300'
                      }`}
                    >
                      {f.label}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="flex items-center">
              <label className="flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newRequireOdometer}
                  onChange={(e) => setNewRequireOdometer(e.target.checked)}
                  className="h-4 w-4 cursor-pointer"
                />
                Solicitar kilometraje (odómetro) en pista al cobrar
              </label>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={resetCreateForm}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              Limpiar
            </button>
            <button
              type="submit"
              disabled={creating}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#1b365d] px-5 py-2 text-xs font-extrabold text-white shadow hover:bg-[#2a4f8f] disabled:opacity-60 cursor-pointer"
            >
              <Sparkles className="h-4 w-4" />
              {creating ? 'Guardando...' : 'Registrar Tarjeta'}
            </button>
          </div>
        </form>
      )}

      {/* ── TAB 3: Recargas, Abonos y Canjes ──────────────────────────────── */}
      {activeTab === 'operations' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="space-y-4 rounded-xl border border-neutral-300 bg-white p-5 shadow-sm lg:col-span-5">
            <h3 className="text-sm font-extrabold text-slate-900">Buscar tarjeta</h3>
            <div className="flex gap-2">
              <input
                value={opQuery}
                onChange={(e) => setOpQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleOpLookup();
                  }
                }}
                placeholder="Código, placa, RFID o titular..."
                className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-[#355e9e] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void handleOpLookup()}
                className="rounded-lg bg-[#1b365d] px-4 py-2 text-xs font-bold text-white hover:bg-[#2a4f8f] cursor-pointer"
              >
                Buscar
              </button>
            </div>
            <div className="max-h-72 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
              {(opMatches.length > 0 ? opMatches : cards.slice(0, 8)).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setOpCard(c)}
                  className={`flex w-full items-center justify-between px-3 py-2.5 text-left text-xs transition-colors cursor-pointer ${
                    opCard?.id === c.id ? 'bg-blue-50' : 'hover:bg-slate-50'
                  }`}
                >
                  <div>
                    <p className="font-mono font-bold text-slate-900">{c.card_code} · {c.holder_name}</p>
                    <p className="text-[10px] text-slate-500">{CARD_TYPE_META[c.card_type].label}{c.vehicle_plate ? ` · ${c.vehicle_plate}` : ''}</p>
                  </div>
                  <span className="font-mono font-bold text-slate-800">
                    {c.card_type === 'loyalty'
                      ? `${c.points_balance} pts`
                      : fmtMoney(c.available_amount, currencySymbol)}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-neutral-300 bg-white p-5 shadow-sm lg:col-span-7">
            {!opCard ? (
              <p className="py-12 text-center text-xs text-slate-400">
                Selecciona una tarjeta para aplicar una recarga, un abono o un canje de puntos.
              </p>
            ) : (
              <form onSubmit={handleOpSubmit} className="space-y-4">
                <div className={`rounded-xl border p-4 ${CARD_TYPE_META[opCard.card_type].cardCls}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-mono text-sm font-extrabold text-slate-900">{opCard.card_code}</p>
                      <p className="text-xs font-bold text-slate-700">{opCard.holder_name}{opCard.company_name ? ` · ${opCard.company_name}` : ''}</p>
                    </div>
                    <span className={`rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${CARD_TYPE_META[opCard.card_type].badgeCls}`}>
                      {CARD_TYPE_META[opCard.card_type].label}
                    </span>
                  </div>
                  <p className="mt-2 font-mono text-lg font-black text-slate-900">
                    {opCard.card_type === 'prepaid' && `Saldo actual: ${fmtMoney(opCard.balance, currencySymbol)}`}
                    {opCard.card_type === 'postpaid' && `Crédito disponible: ${fmtMoney(opCard.available_amount, currencySymbol)} (Deuda: ${fmtMoney(opCard.credit_used, currencySymbol)})`}
                    {opCard.card_type === 'loyalty' && `Puntos disponibles: ${opCard.points_balance.toLocaleString('en-US')} pts`}
                  </p>
                </div>

                {opCard.card_type === 'loyalty' ? (
                  <div>
                    <label className="mb-1 block text-xs font-bold text-slate-700">Puntos a canjear</label>
                    <input
                      type="number"
                      min="1"
                      max={opCard.points_balance}
                      required
                      value={opPoints}
                      onChange={(e) => setOpPoints(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2.5 font-mono text-lg font-bold focus:outline-none"
                    />
                  </div>
                ) : (
                  <div>
                    <label className="mb-1 block text-xs font-bold text-slate-700">
                      {opCard.card_type === 'prepaid' ? `Monto a recargar (${currencySymbol})` : `Monto del abono (${currencySymbol})`}
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      required
                      value={opAmount}
                      onChange={(e) => setOpAmount(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2.5 font-mono text-lg font-bold focus:outline-none"
                    />
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <input
                    value={opRef}
                    onChange={(e) => setOpRef(e.target.value)}
                    placeholder="Referencia / Comprobante (opcional)"
                    className="rounded-lg border border-slate-300 px-3 py-2 text-xs focus:outline-none"
                  />
                  <input
                    value={opNotes}
                    onChange={(e) => setOpNotes(e.target.value)}
                    placeholder="Nota (opcional)"
                    className="rounded-lg border border-slate-300 px-3 py-2 text-xs focus:outline-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={opBusy}
                  className="w-full rounded-xl bg-emerald-600 py-2.5 text-xs font-extrabold text-white shadow hover:bg-emerald-500 disabled:opacity-60 cursor-pointer"
                >
                  {opBusy
                    ? 'Procesando...'
                    : opCard.card_type === 'prepaid'
                      ? 'Aplicar Recarga Prepago'
                      : opCard.card_type === 'postpaid'
                        ? 'Registrar Abono a Cuenta'
                        : 'Aplicar Canje de Puntos'}
                </button>
              </form>
            )}
          </div>
        </div>
      )}

      {/* ── TAB 4: Movimientos ────────────────────────────────────────────── */}
      {activeTab === 'movements' && (
        <div className="overflow-hidden rounded-xl border border-neutral-300 bg-white shadow-sm">
          <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 bg-slate-50 px-5 py-3.5">
            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                value={movSearch}
                onChange={(e) => setMovSearch(e.target.value)}
                placeholder="Buscar por tarjeta, titular, placa o referencia..."
                className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-8 pr-3 text-xs focus:outline-none"
              />
            </div>
            <select
              value={movTypeFilter}
              onChange={(e) => setMovTypeFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700"
            >
              <option value="all">Todos los movimientos</option>
              <option value="charge">Consumos POS</option>
              <option value="topup">Recargas</option>
              <option value="payment">Abonos</option>
              <option value="points_earn">Puntos ganados</option>
              <option value="points_redeem">Canjes de puntos</option>
            </select>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-100 font-bold uppercase text-slate-600">
                  <th className="px-4 py-2.5">Fecha</th>
                  <th className="px-4 py-2.5">Tarjeta</th>
                  <th className="px-4 py-2.5">Tipo</th>
                  <th className="px-4 py-2.5 text-right">Monto</th>
                  <th className="px-4 py-2.5 text-right">Puntos</th>
                  <th className="px-4 py-2.5">Placa / Km</th>
                  <th className="px-4 py-2.5">Detalle</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredMovements.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-400">
                      Sin movimientos registrados todavía.
                    </td>
                  </tr>
                ) : (
                  filteredMovements.map((m) => {
                    const meta = TX_TYPE_META[m.tx_type] || { label: m.tx_type, cls: 'bg-slate-100 text-slate-700' };
                    return (
                      <tr key={m.id} className="hover:bg-slate-50">
                        <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[11px] text-slate-500">
                          {m.created_at ? new Date(m.created_at).toLocaleString() : '—'}
                        </td>
                        <td className="px-4 py-2.5">
                          <p className="font-mono font-bold text-slate-900">{m.card_code}</p>
                          <p className="text-[10px] text-slate-500">{m.holder_name}</p>
                        </td>
                        <td className="px-4 py-2.5">
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${meta.cls}`}>{meta.label}</span>
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono font-bold text-slate-900">
                          {m.amount > 0 ? fmtMoney(m.amount, currencySymbol) : '—'}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono font-bold text-amber-700">
                          {m.points_delta !== 0 ? `${m.points_delta > 0 ? '+' : ''}${m.points_delta}` : '—'}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[11px] text-slate-600">
                          {[m.vehicle_plate, m.odometer_km ? `${m.odometer_km} km` : ''].filter(Boolean).join(' · ') || '—'}
                        </td>
                        <td className="px-4 py-2.5 text-slate-600">{m.notes || m.reference || '—'}</td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Quick Action Modal */}
      {actionModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs" onClick={() => setActionModal(null)}>
          <div className="w-full max-w-md overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-slate-200 bg-[#1b365d] px-5 py-3.5 text-white">
              <h3 className="text-sm font-extrabold">
                {actionModal.mode === 'topup'
                  ? actionModal.card.card_type === 'prepaid'
                    ? `Recargar ${actionModal.card.card_code}`
                    : `Abonar a ${actionModal.card.card_code}`
                  : actionModal.mode === 'redeem'
                    ? `Canjear puntos · ${actionModal.card.card_code}`
                    : `Editar ${actionModal.card.card_code}`}
              </h3>
              <button type="button" onClick={() => setActionModal(null)} className="text-blue-200 hover:text-white cursor-pointer">
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={submitModal} className="space-y-3 p-5 text-xs">
              {actionModal.mode === 'topup' && (
                <>
                  <p className="text-slate-600">
                    Disponible actual:{' '}
                    <strong>{fmtMoney(actionModal.card.available_amount, currencySymbol)}</strong>
                  </p>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    autoFocus
                    value={modalAmount}
                    onChange={(e) => setModalAmount(e.target.value)}
                    placeholder={`Monto (${currencySymbol})`}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-base font-bold focus:outline-none"
                  />
                  <input
                    value={modalRef}
                    onChange={(e) => setModalRef(e.target.value)}
                    placeholder="Referencia / SINPE / Recibo (opcional)"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 focus:outline-none"
                  />
                </>
              )}
              {actionModal.mode === 'redeem' && (
                <>
                  <p className="text-slate-600">
                    Puntos disponibles: <strong>{actionModal.card.points_balance} pts</strong>
                  </p>
                  <input
                    type="number"
                    min="1"
                    max={actionModal.card.points_balance}
                    required
                    autoFocus
                    value={modalAmount}
                    onChange={(e) => setModalAmount(e.target.value)}
                    placeholder="Cantidad de puntos"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-base font-bold focus:outline-none"
                  />
                  <input
                    value={modalRef}
                    onChange={(e) => setModalRef(e.target.value)}
                    placeholder="Motivo / Premio (opcional)"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 focus:outline-none"
                  />
                </>
              )}
              {actionModal.mode === 'edit' && (
                <>
                  <input value={modalHolder} onChange={(e) => setModalHolder(e.target.value)} placeholder="Titular" required className="w-full rounded-lg border border-slate-300 px-3 py-2" />
                  <input value={modalCompany} onChange={(e) => setModalCompany(e.target.value)} placeholder="Empresa" className="w-full rounded-lg border border-slate-300 px-3 py-2" />
                  <input value={modalPlate} onChange={(e) => setModalPlate(e.target.value.toUpperCase())} placeholder="Placa" className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono uppercase" />
                  {actionModal.card.card_type === 'postpaid' && (
                    <input type="number" step="0.01" min="0" value={modalCreditLimit} onChange={(e) => setModalCreditLimit(e.target.value)} placeholder="Límite de crédito" className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono" />
                  )}
                  {actionModal.card.card_type !== 'loyalty' ? (
                    <input type="number" step="0.01" min="0" value={modalDailyLimit} onChange={(e) => setModalDailyLimit(e.target.value)} placeholder="Tope diario (0 = sin tope)" className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono" />
                  ) : (
                    <input type="number" step="0.1" min="0" value={modalPointsRate} onChange={(e) => setModalPointsRate(e.target.value)} placeholder={`Puntos por ${unitShort}`} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono" />
                  )}
                  <input type="number" step="0.1" min="0" max="100" value={modalDiscountPct} onChange={(e) => setModalDiscountPct(e.target.value)} placeholder="Descuento %" className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono" />
                  <label className="flex items-center gap-2 font-semibold text-slate-700">
                    <input type="checkbox" checked={modalRequireOdo} onChange={(e) => setModalRequireOdo(e.target.checked)} />
                    Solicitar kilometraje en pista
                  </label>
                </>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setActionModal(null)} className="rounded-lg border border-slate-300 bg-white px-4 py-2 font-bold text-slate-700 cursor-pointer">
                  Cancelar
                </button>
                <button type="submit" disabled={modalBusy} className="rounded-lg bg-[#1b365d] px-4 py-2 font-bold text-white cursor-pointer disabled:opacity-60">
                  {modalBusy ? 'Guardando...' : 'Confirmar'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
