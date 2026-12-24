/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState } from 'react';
import {
  BarChart3,
  Bell,
  ChevronRight,
  CreditCard,
  DollarSign,
  FileText,
  HelpCircle,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  Terminal,
  TrendingUp,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import type { ShiftAlert, UserProfile } from '../types';
import type { Permission } from '../permissions';

interface SidebarProps {
  activeTab: string;
  setActiveTab: (tab: string) => void;
  currentUser: UserProfile | null;
  allUsers: UserProfile[];
  onLogout: () => void;
  onQuickSwitchUser: (user: UserProfile) => void;
  can?: (permission: Permission) => boolean;
  alerts?: ShiftAlert[];
  hiddenDesktop?: boolean;
  drawerOpen?: boolean;
  onCloseDrawer?: () => void;
}

const roleTranslations: Record<string, string> = {
  Admin: 'Administrador',
  Manager: 'Gerente',
  Supervisor: 'Supervisor',
  Operator: 'Operador',
};

const roleAvatarColor: Record<string, string> = {
  Admin: 'bg-rose-600 text-white',
  Manager: 'bg-blue-600 text-white',
  Supervisor: 'bg-purple-600 text-white',
  Operator: 'bg-emerald-600 text-white',
};

interface NavItem {
  id: string;
  label: string;
  shortLabel: string;
  icon: typeof LayoutDashboard;
  permission: Permission | null;
}

const NAV_GROUPS: Array<{ title: string; items: NavItem[] }> = [
  {
    title: 'Operación',
    items: [
      { id: 'dashboard', label: 'Caja / POS', shortLabel: 'Caja', icon: LayoutDashboard, permission: 'dashboard.view' },
      { id: 'priceConfig', label: 'Config. Precios', shortLabel: 'Precios', icon: DollarSign, permission: 'prices.view' },
      { id: 'shiftReport', label: 'Reporte Turno', shortLabel: 'Turno', icon: FileText, permission: 'shift.report' },
    ],
  },
  {
    title: 'Gestión',
    items: [
      { id: 'transactions', label: 'Ventas Diarias', shortLabel: 'Ventas', icon: TrendingUp, permission: 'reports.daily' },
      { id: 'monthlySummary', label: 'Resumen Mensual', shortLabel: 'Mensual', icon: BarChart3, permission: 'reports.monthly' },
      { id: 'cards', label: 'Gestión Tarjetas', shortLabel: 'Tarjetas', icon: CreditCard, permission: 'cards.manage' },
      { id: 'inventory', label: 'Inventario', shortLabel: 'Tanques', icon: Package, permission: 'inventory.view' },
    ],
  },
  {
    title: 'Sistema',
    items: [
      { id: 'users', label: 'Usuarios / Roles', shortLabel: 'Usuarios', icon: Users, permission: 'users.view' },
      { id: 'settings', label: 'Ajustes', shortLabel: 'Ajustes', icon: Settings, permission: 'settings.view' },
      { id: 'pts2RawApi', label: 'Simulador PTS-2', shortLabel: 'PTS-2', icon: Terminal, permission: 'simulator.access' },
      { id: 'help', label: 'Ayuda', shortLabel: 'Ayuda', icon: HelpCircle, permission: null },
    ],
  },
];

const getInitials = (name: string) =>
  name.split(' ').map(n => n[0]).join('').substring(0, 2).toUpperCase();

export default function Sidebar({
  activeTab,
  setActiveTab,
  currentUser,
  allUsers,
  onLogout,
  onQuickSwitchUser,
  can = () => true,
  alerts = [],
  hiddenDesktop = false,
  drawerOpen = false,
  onCloseDrawer,
}: SidebarProps) {
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('gasnova_sidebar_collapsed');
      return saved === null ? true : saved === '1';
    } catch {
      return true;
    }
  });
  const [mobileOpen, setMobileOpen] = useState(false);
  const [showUserMenu, setShowUserMenu] = useState(false);
  const [showAlerts, setShowAlerts] = useState(false);

  const toggleCollapsed = () => {
    setCollapsed(prev => {
      const next = !prev;
      try {
        localStorage.setItem('gasnova_sidebar_collapsed', next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const visibleGroups = NAV_GROUPS
    .map(g => ({
      ...g,
      items: g.items.filter(item => item.permission === null || can(item.permission)),
    }))
    .filter(g => g.items.length > 0);

  const activeItemLabel =
    visibleGroups.flatMap(g => g.items).find(i => i.id === activeTab)?.label || 'GasNova';

  const isDrawerVisible = mobileOpen || Boolean(drawerOpen);

  const closeAllDrawers = () => {
    setMobileOpen(false);
    onCloseDrawer?.();
  };

  const handleSelectTab = (id: string) => {
    setActiveTab(id);
    closeAllDrawers();
  };

  const appVersion = (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_APP_VERSION || '';

  return (
    <>
      {/* ── Barra superior compacta solo para móvil/tablet (< lg) cuando el sidebar desktop está activo ── */}
      {!hiddenDesktop && (
      <div className="lg:hidden flex items-center justify-between gap-2 bg-white border-b border-slate-200 px-3 py-2 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            aria-label="Abrir menú"
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 cursor-pointer shrink-0"
          >
            <Menu className="w-5 h-5" />
          </button>
          <div className="flex items-center gap-2 min-w-0 cursor-pointer" onClick={() => handleSelectTab('dashboard')}>
            <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-[#1d2cff] to-[#2563eb] text-white font-black text-xs flex items-center justify-center shadow-xs shrink-0">
              GN
            </div>
            <span className="text-sm font-extrabold text-slate-900 truncate">{activeItemLabel}</span>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => { setShowAlerts(v => !v); setShowUserMenu(false); }}
            aria-label="Alertas"
            className="relative flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <Bell className="w-4 h-4" />
            {alerts.length > 0 && (
              <span className="absolute -top-1 -right-1 min-w-4 h-4 px-1 rounded-full bg-rose-600 text-white text-[9px] font-black flex items-center justify-center">
                {alerts.length > 9 ? '9+' : alerts.length}
              </span>
            )}
          </button>
          {currentUser && (
            <button
              type="button"
              onClick={() => { setShowUserMenu(v => !v); setShowAlerts(false); }}
              className={`h-9 w-9 rounded-full text-xs font-black flex items-center justify-center cursor-pointer ${
                roleAvatarColor[currentUser.role] || 'bg-slate-700 text-white'
              }`}
              title={currentUser.name}
            >
              {getInitials(currentUser.name)}
            </button>
          )}
        </div>
      </div>
      )}

      {/* ── Sidebar Desktop (oculto al 100% cuando hiddenDesktop es true) ── */}
      {!hiddenDesktop && (
      <aside
        id="global-sidebar"
        className={`hidden lg:flex flex-col shrink-0 bg-white border-r border-slate-200 text-slate-700 select-none z-30 transition-[width] duration-200 relative ${
          collapsed ? 'w-[78px]' : 'w-60'
        }`}
      >
        {/* Cabecera / Logo */}
        <div className={`flex items-center border-b border-slate-100 shrink-0 ${
          collapsed ? 'flex-col gap-2 py-3 px-2' : 'justify-between px-3.5 py-3'
        }`}>
          <button
            type="button"
            onClick={() => handleSelectTab('dashboard')}
            className={`flex items-center gap-2.5 text-left cursor-pointer ${collapsed ? 'justify-center' : 'min-w-0'}`}
            title="Ir a Caja / POS"
          >
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-[#1d2cff] to-[#2563eb] text-white font-black text-sm flex items-center justify-center shadow-sm shrink-0">
              GN
            </div>
            {!collapsed && (
              <div className="min-w-0">
                <p className="font-sans font-black text-sm tracking-tight text-slate-900 leading-none">GASNOVA</p>
                <p className="text-[10px] font-mono text-slate-500 mt-1 truncate">
                  POS {appVersion ? `v${appVersion}` : 'Estación'}
                </p>
              </div>
            )}
          </button>

          <button
            type="button"
            onClick={toggleCollapsed}
            title={collapsed ? 'Expandir menú' : 'Contraer menú'}
            aria-label={collapsed ? 'Expandir menú' : 'Contraer menú'}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 hover:text-slate-900 cursor-pointer transition-colors shrink-0"
          >
            {collapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
          </button>
        </div>

        {/* Lista de navegación */}
        <nav className="flex-1 overflow-y-auto px-2 py-3 space-y-4" id="navigation-tabs-list">
          {visibleGroups.map(group => (
            <div key={group.title} className="space-y-1">
              {!collapsed && (
                <p className="px-2.5 pb-1 text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
                  {group.title}
                </p>
              )}
              {group.items.map(item => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    id={`tab-button-${item.id}`}
                    type="button"
                    onClick={() => handleSelectTab(item.id)}
                    title={collapsed ? item.label : undefined}
                    className={`w-full cursor-pointer transition-all rounded-xl flex items-center ${
                      collapsed
                        ? 'flex-col justify-center gap-1 py-2.5 px-1'
                        : 'gap-2.5 px-3 py-2 text-left'
                    } ${
                      isActive
                        ? 'bg-gradient-to-r from-[#1d2cff] to-[#2563eb] text-white shadow-sm font-bold'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 font-semibold'
                    }`}
                  >
                    <Icon className={`shrink-0 ${collapsed ? 'w-5 h-5' : 'w-4 h-4'}`} />
                    <span className={collapsed ? 'text-[10px] leading-tight text-center truncate max-w-full' : 'text-xs truncate flex-1'}>
                      {collapsed ? item.shortLabel : item.label}
                    </span>
                    {!collapsed && isActive && <ChevronRight className="w-3.5 h-3.5 opacity-80 shrink-0" />}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        {/* Pie: Alertas + Usuario */}
        <div className="border-t border-slate-100 p-2 space-y-1.5 shrink-0">
          <button
            type="button"
            onClick={() => { setShowAlerts(v => !v); setShowUserMenu(false); }}
            title="Alertas del turno"
            className={`relative w-full flex items-center rounded-xl text-slate-600 hover:bg-slate-100 hover:text-slate-900 cursor-pointer transition-colors ${
              collapsed ? 'justify-center py-2.5' : 'gap-2.5 px-3 py-2'
            }`}
          >
            <Bell className="w-4 h-4 shrink-0" />
            {!collapsed && <span className="text-xs font-semibold flex-1 text-left">Alertas</span>}
            {alerts.length > 0 && (
              <span className={`min-w-5 h-5 px-1 rounded-full bg-rose-600 text-white text-[10px] font-black flex items-center justify-center ${
                collapsed ? 'absolute top-1 right-2 min-w-4 h-4 text-[9px]' : ''
              }`}>
                {alerts.length > 99 ? '99+' : alerts.length}
              </span>
            )}
          </button>

          {currentUser && (
            <button
              id="user-profile-button"
              type="button"
              onClick={() => { setShowUserMenu(v => !v); setShowAlerts(false); }}
              className={`w-full flex items-center rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 cursor-pointer transition-colors ${
                collapsed ? 'justify-center p-2' : 'gap-2.5 px-2.5 py-2 text-left'
              }`}
              title={collapsed ? `${currentUser.name} (${roleTranslations[currentUser.role] || currentUser.role})` : undefined}
            >
              <div className={`relative w-8 h-8 rounded-full flex items-center justify-center text-xs font-black shrink-0 ${
                roleAvatarColor[currentUser.role] || 'bg-slate-600 text-white'
              }`}>
                {getInitials(currentUser.name)}
                <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-emerald-500 ring-2 ring-white" />
              </div>
              {!collapsed && (
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-bold text-slate-900 truncate leading-tight">{currentUser.name}</p>
                  <p className="text-[10px] font-mono text-slate-500 uppercase truncate">
                    {roleTranslations[currentUser.role] || currentUser.role}
                  </p>
                </div>
              )}
            </button>
          )}
        </div>

        {/* Popover Alertas */}
        {showAlerts && (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setShowAlerts(false)} />
            <div className="absolute left-full bottom-16 ml-2 w-80 max-h-[60vh] bg-white rounded-2xl border border-slate-200 shadow-2xl z-50 flex flex-col overflow-hidden">
              <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100">
                <span className="text-xs font-extrabold uppercase tracking-wider text-slate-800">
                  Alertas ({alerts.length})
                </span>
                <button onClick={() => setShowAlerts(false)} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
                {alerts.length === 0 ? (
                  <p className="p-6 text-center text-xs text-slate-400">Sin alertas en este turno.</p>
                ) : (
                  alerts.slice(0, 20).map(a => (
                    <div key={a.id} className="px-4 py-2.5 text-xs">
                      <div className="flex items-center justify-between gap-2 text-[10px] text-slate-500 font-mono">
                        <span className="font-bold text-slate-700">{a.pumpName}</span>
                        <span>{a.dateTime}</span>
                      </div>
                      <p className="text-slate-700 mt-0.5 leading-snug">{a.message}</p>
                    </div>
                  ))
                )}
              </div>
            </div>
          </>
        )}

        {/* Popover Usuario / Cambio rápido */}
        {showUserMenu && currentUser && (
          <>
            <div className="fixed inset-0 z-40" onClick={() => setShowUserMenu(false)} />
            <div
              id="user-profile-dropdown"
              className="absolute left-full bottom-2 ml-2 w-64 bg-white rounded-2xl border border-slate-200 shadow-2xl py-2.5 z-50 text-slate-800"
            >
              <div className="px-4 py-2 border-b border-slate-100">
                <p className="text-[10px] uppercase font-mono tracking-wider text-slate-400 font-bold">Sesión Activa</p>
                <p className="text-xs font-bold text-slate-900 mt-0.5">{currentUser.name}</p>
                <span className="inline-block mt-1 bg-blue-50 text-blue-700 text-[9px] rounded font-mono font-extrabold px-1.5 py-0.5 border border-blue-200">
                  Rol: {roleTranslations[currentUser.role] || currentUser.role}
                </span>
              </div>

              <div className="px-3 py-2">
                <p className="text-[10px] uppercase font-mono tracking-wider text-slate-400 font-bold px-1 mb-1.5 flex items-center gap-1">
                  <UserCheck className="w-3 h-3 text-slate-400" />
                  Cambio Rápido de Usuario
                </p>
                <div className="max-h-40 overflow-y-auto space-y-1 pr-1" id="quick-switch-users-list">
                  {allUsers
                    .filter(u => u.id !== currentUser.id && u.status === 'Active')
                    .map(u => (
                      <button
                        key={u.id}
                        type="button"
                        onClick={() => {
                          onQuickSwitchUser(u);
                          setShowUserMenu(false);
                        }}
                        className="w-full text-left text-xs hover:bg-slate-50 p-1.5 rounded-lg flex items-center justify-between transition-colors border border-transparent hover:border-slate-200 cursor-pointer"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-sm">{u.avatar}</span>
                          <div className="min-w-0">
                            <p className="font-semibold text-slate-700 leading-tight truncate">{u.name}</p>
                            <span className="text-[9px] text-slate-400 font-mono uppercase">
                              {roleTranslations[u.role] || u.role}
                            </span>
                          </div>
                        </div>
                        <span className="text-[9px] bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded font-bold shrink-0">
                          Cambiar
                        </span>
                      </button>
                    ))}
                </div>
              </div>

              <div className="border-t border-slate-100 pt-1 px-2.5 mt-1">
                <button
                  id="logout-button-header"
                  type="button"
                  onClick={() => {
                    onLogout();
                    setShowUserMenu(false);
                  }}
                  className="w-full text-left font-bold text-xs text-rose-600 hover:bg-rose-50 p-2 rounded-lg flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
                  <span>Cerrar Sesión</span>
                </button>
              </div>
            </div>
          </>
        )}
      </aside>
      )}

      {/* ── Drawer slide-over (móvil o apertura rápida en 1 clic desde Caja / POS) ── */}
      {isDrawerVisible && (
        <div className={`fixed inset-0 z-50 flex ${drawerOpen ? '' : 'lg:hidden'}`}>
          <div className="fixed inset-0 bg-slate-900/45" onClick={closeAllDrawers} />
          <div className="relative w-72 max-w-[85vw] bg-white h-full shadow-2xl flex flex-col">
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-[#1d2cff] to-[#2563eb] text-white font-black text-xs flex items-center justify-center">
                  GN
                </div>
                <div>
                  <p className="text-sm font-black text-slate-900 leading-none">GASNOVA</p>
                  <p className="text-[10px] font-mono text-slate-500 mt-0.5">Menú principal</p>
                </div>
              </div>
              <button onClick={closeAllDrawers} aria-label="Cerrar menú" className="text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-4">
              {visibleGroups.map(group => (
                <div key={group.title} className="space-y-1">
                  <p className="px-2.5 pb-1 text-[10px] font-extrabold uppercase tracking-wider text-slate-400">
                    {group.title}
                  </p>
                  {group.items.map(item => {
                    const Icon = item.icon;
                    const isActive = activeTab === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleSelectTab(item.id)}
                        className={`w-full flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold cursor-pointer ${
                          isActive
                            ? 'bg-gradient-to-r from-[#1d2cff] to-[#2563eb] text-white shadow-sm'
                            : 'text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <Icon className="w-4 h-4 shrink-0" />
                        <span>{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              ))}
            </nav>
            <div className="border-t border-slate-200 p-3 space-y-2">
              {currentUser && (
                <div className="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                  <div className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-black shrink-0 ${
                    roleAvatarColor[currentUser.role] || 'bg-slate-600 text-white'
                  }`}>
                    {getInitials(currentUser.name)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-bold text-slate-900 truncate">{currentUser.name}</p>
                    <p className="text-[10px] font-mono text-slate-500 uppercase truncate">
                      {roleTranslations[currentUser.role] || currentUser.role}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => { setShowUserMenu(true); setShowAlerts(false); closeAllDrawers(); }}
                    className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[10px] font-bold text-blue-600 hover:bg-blue-50 cursor-pointer shrink-0"
                  >
                    Cambiar
                  </button>
                </div>
              )}
              <button
                type="button"
                onClick={() => { closeAllDrawers(); onLogout(); }}
                className="w-full flex items-center justify-center gap-2 rounded-xl border border-rose-200 bg-rose-50 py-2.5 text-xs font-bold text-rose-600 hover:bg-rose-100 cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                Cerrar Sesión
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Popovers flotantes en móvil (o cambio rápido desde drawer POS) */}
      {showUserMenu && currentUser && (
        <div className={`fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4 bg-slate-900/40 ${hiddenDesktop ? '' : 'lg:hidden'}`} onClick={() => setShowUserMenu(false)}>
          <div className="w-full max-w-sm bg-white rounded-2xl border border-slate-200 shadow-2xl p-4 space-y-3" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
              <div>
                <p className="text-sm font-black text-slate-900">{currentUser.name}</p>
                <p className="text-xs text-slate-500">{roleTranslations[currentUser.role] || currentUser.role}</p>
              </div>
              <button onClick={() => setShowUserMenu(false)} className="text-slate-400">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-1 max-h-40 overflow-y-auto">
              {allUsers
                .filter(u => u.id !== currentUser.id && u.status === 'Active')
                .map(u => (
                  <button
                    key={u.id}
                    type="button"
                    onClick={() => { onQuickSwitchUser(u); setShowUserMenu(false); }}
                    className="w-full flex items-center justify-between rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700"
                  >
                    <span>{u.avatar} {u.name}</span>
                    <span className="text-[10px] font-bold text-blue-600">Cambiar</span>
                  </button>
                ))}
            </div>
            <button
              type="button"
              onClick={() => { onLogout(); setShowUserMenu(false); }}
              className="w-full flex items-center justify-center gap-2 rounded-xl bg-rose-600 py-2.5 text-xs font-bold text-white"
            >
              <LogOut className="w-4 h-4" />
              Cerrar Sesión
            </button>
          </div>
        </div>
      )}

      {showAlerts && (
        <div className="fixed inset-0 z-50 lg:hidden flex items-end justify-center p-4 bg-slate-900/40" onClick={() => setShowAlerts(false)}>
          <div className="w-full max-w-sm max-h-[70vh] bg-white rounded-2xl border border-slate-200 shadow-2xl flex flex-col overflow-hidden" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100">
              <span className="text-xs font-extrabold uppercase text-slate-800">Alertas ({alerts.length})</span>
              <button onClick={() => setShowAlerts(false)} className="text-slate-400">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
              {alerts.length === 0 ? (
                <p className="p-6 text-center text-xs text-slate-400">Sin alertas en este turno.</p>
              ) : (
                alerts.slice(0, 20).map(a => (
                  <div key={a.id} className="px-4 py-2.5 text-xs">
                    <div className="flex justify-between text-[10px] font-mono text-slate-500">
                      <span className="font-bold text-slate-700">{a.pumpName}</span>
                      <span>{a.dateTime}</span>
                    </div>
                    <p className="text-slate-700 mt-0.5">{a.message}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
