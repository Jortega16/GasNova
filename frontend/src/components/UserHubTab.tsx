import React, { useState, useRef, useEffect } from 'react';
import { UserProfile, UserRole } from '../types';
import { PERMISSION_GROUPS, PERMISSION_LABELS, can, ALL_ROLES } from '../permissions';
import {
  Users,
  UserPlus,
  Edit2,
  Trash2,
  Key,
  KeyRound,
  Eye,
  EyeOff,
  ShieldCheck,
  Shield, 
  Check, 
  X, 
  AlertTriangle,
  Info
} from 'lucide-react';

interface ActionResult {
  ok: boolean;
  error?: string;
}

interface UserHubTabProps {
  currentUser: UserProfile | null;
  users: UserProfile[];
  onAddUser: (u: Omit<UserProfile, 'id'>) => void;
  onUpdateUser: (u: UserProfile, newPin?: string) => Promise<ActionResult>;
  onChangeUserPin: (userId: string, newPin: string, mustChangePin: boolean) => Promise<ActionResult>;
  onToggleMustChangePin: (userId: string, mustChangePin: boolean) => Promise<ActionResult>;
  onDeleteUser: (userId: string) => void;
}

const roleTranslations: Record<UserRole, string> = {
  Admin: 'Administrador',
  Manager: 'Gerente',
  Supervisor: 'Supervisor',
  Operator: 'Operador'
};

export default function UserHubTab({ 
  currentUser, 
  users, 
  onAddUser, 
  onUpdateUser,
  onChangeUserPin,
  onToggleMustChangePin,
  onDeleteUser 
}: UserHubTabProps) {
  
  // Local states for management forms
  const [isAdding, setIsAdding] = useState(false);
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const passwordCardRef = useRef<HTMLDivElement>(null);

  // Dedicated password / PIN change section state
  const [pwdUserId, setPwdUserId] = useState<string>(() => users[0]?.id || '');
  const [pwdNewPin, setPwdNewPin] = useState('');
  const [pwdConfirmPin, setPwdConfirmPin] = useState('');
  const [pwdShowDigits, setPwdShowDigits] = useState(false);
  const [pwdMustChange, setPwdMustChange] = useState(false);
  const [pwdSaving, setPwdSaving] = useState(false);
  const [pwdFeedback, setPwdFeedback] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);
  const [togglingUserId, setTogglingUserId] = useState<string | null>(null);

  useEffect(() => {
    if (!users.length) return;
    if (!pwdUserId || !users.some(u => u.id === pwdUserId)) {
      setPwdUserId(users[0].id);
    }
  }, [users, pwdUserId]);

  // Form states
  const [username, setUsername] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<UserRole>('Operator');
  const [avatar, setAvatar] = useState('👨‍🔧');
  const [pin, setPin] = useState('');
  const [status, setStatus] = useState<'Active' | 'Inactive'>('Active');
  const [mustChangePin, setMustChangePin] = useState(false);
  const [formError, setFormError] = useState('');

  // Edits local state copy
  const [editName, setEditName] = useState('');
  const [editRole, setEditRole] = useState<UserRole>('Operator');
  const [editAvatar, setEditAvatar] = useState('👨‍🔧');
  const [editPin, setEditPin] = useState('');
  const [editStatus, setEditStatus] = useState<'Active' | 'Inactive'>('Active');
  const [editMustChangePin, setEditMustChangePin] = useState(false);
  const [editError, setEditError] = useState('');

  // Static list of emojis for avatars
  const avatarPresets = ['👨‍🔧', '👩‍🔬', '👨‍💼', '👩‍💼', '🛡️', '⚡', '⛽', '🌟', '👤', '🔧'];

  // Check permissions: Only Admin or Manager can modify users
  const isAuthorized = currentUser?.role === 'Admin' || currentUser?.role === 'Manager';

  const openPasswordSectionForUser = (user: UserProfile) => {
    setPwdUserId(user.id);
    setPwdNewPin('');
    setPwdConfirmPin('');
    setPwdMustChange(Boolean(user.must_change_pin));
    setPwdFeedback(null);
    passwordCardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const handlePasswordResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwdFeedback(null);

    if (!pwdUserId) {
      setPwdFeedback({ type: 'error', text: 'Seleccione un usuario.' });
      return;
    }
    if (!/^\d{4}$/.test(pwdNewPin)) {
      setPwdFeedback({ type: 'error', text: 'El nuevo PIN debe tener exactamente 4 dígitos numéricos.' });
      return;
    }
    if (pwdNewPin !== pwdConfirmPin) {
      setPwdFeedback({ type: 'error', text: 'La confirmación no coincide con el nuevo PIN.' });
      return;
    }

    setPwdSaving(true);
    try {
      const targetUser = users.find(u => u.id === pwdUserId);
      const res = await onChangeUserPin(pwdUserId, pwdNewPin, pwdMustChange);
      if (res.ok) {
        setPwdNewPin('');
        setPwdConfirmPin('');
        setPwdFeedback({
          type: 'ok',
          text: pwdMustChange
            ? `PIN actualizado para ${targetUser?.name || 'el usuario'}. Se le solicitará cambiarlo en su próximo ingreso.`
            : `PIN actualizado para ${targetUser?.name || 'el usuario'}. Podrá ingresar con este PIN sin cambio obligatorio.`,
        });
      } else {
        setPwdFeedback({
          type: 'error',
          text: res.error?.replace(/^API error \(\d+\):\s*/, '') || 'No se pudo actualizar el PIN.',
        });
      }
    } finally {
      setPwdSaving(false);
    }
  };

  const handleToggleMustChangeRow = async (user: UserProfile, checked: boolean) => {
    setTogglingUserId(user.id);
    setPwdFeedback(null);
    try {
      const res = await onToggleMustChangePin(user.id, checked);
      if (!res.ok) {
        setPwdFeedback({
          type: 'error',
          text: res.error?.replace(/^API error \(\d+\):\s*/, '') || 'No se pudo actualizar la preferencia de cambio de PIN.',
        });
      }
    } finally {
      setTogglingUserId(null);
    }
  };

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');

    if (!name.trim()) return setFormError('El nombre completo es requerido.');
    if (!username.trim()) return setFormError('El nombre de usuario es requerido.');
    if (users.some(u => u.username.toLowerCase() === username.toLowerCase())) {
      return setFormError('El nombre de usuario ya está registrado.');
    }
    if (!/^\d{4}$/.test(pin)) {
      return setFormError('El PIN de seguridad debe tener exactamente 4 números.');
    }

    onAddUser({
      name: name.trim(),
      username: username.toLowerCase().trim(),
      role,
      avatar,
      pin,
      status,
      must_change_pin: mustChangePin,
    });

    // Reset Form
    setName('');
    setUsername('');
    setRole('Operator');
    setAvatar('👨‍🔧');
    setPin('');
    setStatus('Active');
    setMustChangePin(false);
    setIsAdding(false);
  };

  const startEdit = (user: UserProfile) => {
    setEditingUserId(user.id);
    setEditName(user.name);
    setEditRole(user.role);
    setEditAvatar(user.avatar);
    setEditPin('');
    setEditStatus(user.status);
    setEditMustChangePin(Boolean(user.must_change_pin));
    setEditError('');
  };

  const handleEditSave = async (user: UserProfile) => {
    setEditError('');
    if (!editName.trim()) {
      setEditError('El nombre completo es requerido.');
      return;
    }
    if (editPin && !/^\d{4}$/.test(editPin)) {
      setEditError('El PIN de seguridad debe tener exactamente 4 números.');
      return;
    }

    const res = await onUpdateUser(
      {
        ...user,
        name: editName.trim(),
        role: editRole,
        avatar: editAvatar,
        status: editStatus,
        must_change_pin: editMustChangePin,
      },
      editPin || undefined,
    );
    if (res.ok) {
      setEditingUserId(null);
      setEditPin('');
    } else {
      setEditError(res.error?.replace(/^API error \(\d+\):\s*/, '') || 'No se pudieron guardar los cambios.');
    }
  };

  // Matrix roles definition
  const rolePermissionsMap = {
    Admin: {
      desc: 'Acceso total y absoluto al sistema central de control, base de datos y configuraciones.',
      caps: ['Control Total', 'Gestión de Precios', 'Abastecer Tanques', 'Cierre de Turno', 'Mantenimiento Usuarios', 'Configuración de Puertos']
    },
    Manager: {
      desc: 'Administrador de nivel de operaciones. Administra turnos, inventario general y equipos.',
      caps: ['Gestión de Precios', 'Abastecer Tanques', 'Cierre de Turno', 'Mantenimiento Usuarios (Solo Lectura/Edición)', 'Monitoreo Completo']
    },
    Supervisor: {
      desc: 'Encargado técnico del turno. Visualiza cierres, despacha emergencias e interactúa con tanques.',
      caps: ['Gestión de Precios', 'Abastecer Tanques', 'Registrar Alertas', 'Cierre del Turno (Parcial)', 'Monitoreo de Mangueras']
    },
    Operator: {
      desc: 'Personal de pista y tiendas. Encargado de levantar mangueras, ingresar cobranzas y cobrar despachos.',
      caps: ['Lanzar Bombas', 'Autorizar Prepago', 'Cobrar Transacciones', 'Imprimir Recibos', 'Ver Estado de Turno']
    }
  };

  return (
    <div className="space-y-6" id="user-hub-tab-panel">
      {/* Upper header */}
      <div className="bg-[#002046]/5 border border-[#1b365d]/20 rounded-2xl p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="font-sans font-extrabold text-xl text-slate-800 flex items-center gap-2">
            <Users className="w-6 h-6 text-[#1b365d]" />
            Control de Personal y Matriz de Roles
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            Defina los operadores de pista en turno, asigne permisos de seguridad, configure códigos PIN de acceso rápido y audite credenciales de la estación.
          </p>
        </div>

        {isAuthorized && !isAdding && (
          <button
            onClick={() => setIsAdding(true)}
            className="bg-emerald-600 hover:bg-emerald-700 text-white font-sans font-bold text-xs py-2 px-4 rounded-xl flex items-center gap-1.5 transition-all shadow-md self-start md:self-auto cursor-pointer"
            id="btn-add-new-operator"
          >
            <UserPlus className="w-4 h-4" />
            <span>Registrar Nuevo Operador</span>
          </button>
        )}
      </div>

      {/* Permission alert warning */}
      {!isAuthorized && (
        <div className="bg-amber-50 border-2 border-amber-300 text-slate-800 rounded-xl p-4 flex items-start gap-3 shadow-inner">
          <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="text-xs font-sans">
            <p className="font-bold uppercase text-amber-900 leading-none">MODO SÓLO LECTURA HABILITADO</p>
            <p className="mt-1 text-slate-600">
              Usted está conectado como <strong>{currentUser?.name || 'Invitado'}</strong> ({currentUser?.role ? (roleTranslations[currentUser.role] || currentUser.role) : 'Ninguno'}). 
              La creación, edición y visualización de códigos PIN requiere perfil de **Administrador** o **Manager**.
            </p>
          </div>
        </div>
      )}

      {/* Body grids */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        
        {/* Left Side: Users list and editor cards */}
        <div className="col-span-1 lg:col-span-8 space-y-4">
          
          {/* New User Form if triggered */}
          {isAdding && isAuthorized && (
            <div className="bg-white rounded-xl shadow-lg border-2 border-emerald-500 p-6 space-y-4 animate-fadeIn" id="new-user-form-card">
              <div className="flex items-center justify-between border-b border-neutral-100 pb-3">
                <h3 className="font-sans font-bold text-slate-800 flex items-center gap-2">
                  <UserPlus className="w-5 h-5 text-emerald-600" />
                  Registrar Operador Nuevo
                </h3>
                <button 
                  onClick={() => setIsAdding(false)}
                  className="text-slate-400 hover:text-slate-600 cursor-pointer text-sm"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {formError && (
                <div className="p-3 bg-red-50 text-red-700 rounded-lg text-xs font-sans border border-red-200">
                  ⚠️ {formError}
                </div>
              )}

              <form onSubmit={handleCreateSubmit} className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-600 uppercase mb-1">Nombre Completo</label>
                  <input
                    type="text"
                    required
                    maxLength={30}
                    placeholder="Ej. Carlos Ruiz"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="w-full bg-slate-50 border border-neutral-300 rounded p-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500 font-sans"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-600 uppercase mb-1">Nombre de Usuario (Log-In)</label>
                  <input
                    type="text"
                    required
                    maxLength={15}
                    placeholder="Ej. cruiz"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className="w-full bg-slate-50 border border-neutral-300 rounded p-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500 font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-600 uppercase mb-1">Rol Operativo</label>
                  <select
                    value={role}
                    onChange={(e) => setRole(e.target.value as UserRole)}
                    className="w-full bg-slate-50 border border-neutral-300 rounded p-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500 font-sans cursor-pointer"
                  >
                    <option value="Operator">Operador (Pista/Cajas)</option>
                    <option value="Supervisor">Supervisor de Turno</option>
                    <option value="Manager">Gerente de Estación</option>
                    <option value="Admin">Administrador (Control Total)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-600 uppercase mb-1">PIN Secreto (4 números)</label>
                  <input
                    type="password"
                    required
                    maxLength={4}
                    pattern="\d{4}"
                    placeholder="Ej. 1111"
                    value={pin}
                    onChange={(e) => {
                      const val = e.target.value.replace(/\D/g, '');
                      setPin(val);
                    }}
                    className="w-full bg-slate-50 border border-neutral-300 rounded p-2 text-sm tracking-widest text-center focus:outline-none focus:ring-2 focus:ring-emerald-500 font-mono"
                  />
                  <p className="text-[10px] text-slate-400 mt-1">Este código servirá para cambiar a esta cuenta desde la cabecera rápida.</p>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-600 uppercase mb-2 text-slate-600">Avatar / Emoticono Representativo</label>
                  <div className="flex flex-wrap gap-2">
                    {avatarPresets.map(preset => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setAvatar(preset)}
                        className={`text-lg p-1.5 rounded border-2 transition-all ${
                          avatar === preset 
                            ? 'border-emerald-600 bg-emerald-50 scale-110' 
                            : 'border-neutral-200 hover:border-slate-300'
                        }`}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-600 uppercase mb-1">Estado de Cuenta</label>
                  <div className="flex gap-4 mt-2">
                    <label className="flex items-center gap-1.5 cursor-pointer text-xs font-semibold text-slate-700">
                      <input
                        type="radio"
                        checked={status === 'Active'}
                        onChange={() => setStatus('Active')}
                        className="text-emerald-600"
                      />
                      <span>✓ Activo</span>
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer text-xs font-semibold text-slate-700">
                      <input
                        type="radio"
                        checked={status === 'Inactive'}
                        onChange={() => setStatus('Inactive')}
                        className="text-red-600"
                      />
                      <span>🛑 Inactivo</span>
                    </label>
                  </div>
                </div>

                <div className="md:col-span-2">
                  <label className="flex items-start gap-2.5 cursor-pointer rounded-xl border border-amber-200 bg-amber-50/60 p-3">
                    <input
                      type="checkbox"
                      checked={mustChangePin}
                      onChange={(e) => setMustChangePin(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-[#1b365d] cursor-pointer"
                    />
                    <div className="text-xs font-sans">
                      <span className="font-bold text-slate-800 block">
                        Solicitar cambio de PIN en el primer ingreso
                      </span>
                      <span className="text-[11px] text-slate-600">
                        Si permanece desmarcado, el usuario ingresará directamente con este PIN. Si lo marca, deberá crear uno propio al acceder.
                      </span>
                    </div>
                  </label>
                </div>

                <div className="md:col-span-2 pt-2 flex items-center justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => setIsAdding(false)}
                    className="border border-neutral-300 text-slate-700 font-sans font-bold text-xs py-2 px-4 rounded-lg cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    className="bg-emerald-600 hover:bg-emerald-700 text-white font-sans font-bold text-xs py-2 px-5 rounded-lg shadow cursor-pointer"
                  >
                    Guardar Operador
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* Dedicated Password / PIN Management Section */}
          {isAuthorized && (
            <div
              ref={passwordCardRef}
              className="bg-white rounded-xl shadow border border-neutral-300 overflow-hidden"
              id="password-management-card"
            >
              <div className="px-5 py-4 border-b border-neutral-200 bg-slate-50 flex items-center justify-between gap-2">
                <div>
                  <h3 className="font-sans font-extrabold text-sm text-slate-800 flex items-center gap-2">
                    <KeyRound className="w-4 h-4 text-[#1b365d]" />
                    Cambio de Contraseñas (PIN) y Primer Ingreso
                  </h3>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    Asigne un nuevo PIN de 4 dígitos y defina si el usuario deberá cambiarlo por uno propio al iniciar sesión.
                  </p>
                </div>
              </div>

              <form onSubmit={handlePasswordResetSubmit} className="p-5 space-y-4">
                {pwdFeedback && (
                  <div
                    className={`p-3 rounded-lg text-xs font-sans border ${
                      pwdFeedback.type === 'ok'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                        : 'bg-red-50 border-red-200 text-red-700'
                    }`}
                  >
                    {pwdFeedback.type === 'ok' ? '✓ ' : '⚠️ '}
                    {pwdFeedback.text}
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-end">
                  <div className="md:col-span-5">
                    <label className="block text-xs font-bold text-slate-600 uppercase mb-1">
                      Usuario
                    </label>
                    <select
                      value={pwdUserId}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        setPwdUserId(nextId);
                        const match = users.find(u => u.id === nextId);
                        if (match) setPwdMustChange(Boolean(match.must_change_pin));
                        setPwdFeedback(null);
                      }}
                      className="w-full bg-slate-50 border border-neutral-300 rounded-lg p-2 text-sm font-sans focus:outline-none focus:ring-2 focus:ring-[#1b365d] cursor-pointer"
                    >
                      {users.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.avatar || '👤'} {u.name} (@{u.username} · {roleTranslations[u.role] || u.role})
                          {u.must_change_pin ? ' [Cambio pendiente]' : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="md:col-span-3">
                    <label className="block text-xs font-bold text-slate-600 uppercase mb-1">
                      Nuevo PIN (4 dígitos)
                    </label>
                    <div className="relative">
                      <input
                        type={pwdShowDigits ? 'text' : 'password'}
                        inputMode="numeric"
                        maxLength={4}
                        value={pwdNewPin}
                        onChange={(e) => setPwdNewPin(e.target.value.replace(/\D/g, ''))}
                        placeholder="••••"
                        className="w-full bg-slate-50 border border-neutral-300 rounded-lg p-2 pr-8 text-sm tracking-widest text-center font-mono focus:outline-none focus:ring-2 focus:ring-[#1b365d]"
                        required
                      />
                      <button
                        type="button"
                        onClick={() => setPwdShowDigits((prev) => !prev)}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                        title={pwdShowDigits ? 'Ocultar PIN' : 'Mostrar PIN'}
                      >
                        {pwdShowDigits ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                  </div>

                  <div className="md:col-span-4">
                    <label className="block text-xs font-bold text-slate-600 uppercase mb-1">
                      Confirmar Nuevo PIN
                    </label>
                    <input
                      type={pwdShowDigits ? 'text' : 'password'}
                      inputMode="numeric"
                      maxLength={4}
                      value={pwdConfirmPin}
                      onChange={(e) => setPwdConfirmPin(e.target.value.replace(/\D/g, ''))}
                      placeholder="••••"
                      className="w-full bg-slate-50 border border-neutral-300 rounded-lg p-2 text-sm tracking-widest text-center font-mono focus:outline-none focus:ring-2 focus:ring-[#1b365d]"
                      required
                    />
                  </div>
                </div>

                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pt-1">
                  <label className="flex items-start gap-2.5 cursor-pointer rounded-xl border border-neutral-200 bg-slate-50 px-3 py-2.5 flex-1">
                    <input
                      type="checkbox"
                      checked={pwdMustChange}
                      onChange={(e) => setPwdMustChange(e.target.checked)}
                      className="mt-0.5 h-4 w-4 accent-[#1b365d] cursor-pointer"
                      id="chk-force-pin-change"
                    />
                    <div className="text-xs font-sans">
                      <span className="font-bold text-slate-800 block">
                        Solicitar cambio de contraseña (PIN) en el próximo ingreso
                      </span>
                      <span className="text-[11px] text-slate-500">
                        Si permanece desmarcado, el usuario ingresará normalmente con el PIN asignado. Si lo marca, la próxima vez que acceda deberá crear un PIN propio antes de entrar.
                      </span>
                    </div>
                  </label>

                  <button
                    type="submit"
                    disabled={pwdSaving}
                    className="bg-[#1b365d] hover:bg-[#132a4e] disabled:opacity-60 text-white font-sans font-bold text-xs py-2.5 px-5 rounded-xl shadow flex items-center justify-center gap-1.5 cursor-pointer shrink-0"
                    id="btn-save-user-pin"
                  >
                    <KeyRound className="w-4 h-4" />
                    <span>{pwdSaving ? 'Guardando...' : 'Guardar nueva contraseña (PIN)'}</span>
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* Core Table listing all operators */}
          <div className="bg-white rounded-xl shadow border border-neutral-300 overflow-hidden" id="users-directory-table-card">
            <div className="px-5 py-4 border-b border-neutral-200 bg-slate-50 flex items-center justify-between">
              <h3 className="font-sans font-extrabold text-sm text-slate-800 flex items-center gap-2">
                <Users className="w-4 h-4 text-slate-500" />
                Listado Oficial de Usuarios y Contraseñas PIN
              </h3>
              <span className="text-xs font-mono font-bold bg-[#1b365d] text-white px-2.5 py-0.5 rounded-full">
                {users.length} Registrados
              </span>
            </div>

            {editError && (
              <div className="mx-5 mt-3 p-2.5 bg-red-50 border border-red-200 text-red-700 rounded-lg text-xs font-sans">
                ⚠️ {editError}
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm border-collapse" id="users-master-table">
                <thead>
                  <tr className="bg-slate-100 text-[10px] font-sans font-bold border-b border-neutral-200 text-slate-600 uppercase tracking-widest">
                    <th className="px-4 py-3 text-center w-12">Avatar</th>
                    <th className="px-4 py-3">Nombre Completo / Usuario</th>
                    <th className="px-4 py-3">Rol Asignado</th>
                    <th className="px-4 py-3 text-center">PIN Acceso</th>
                    <th className="px-4 py-3 text-center">Cambio al ingresar</th>
                    <th className="px-4 py-3 text-center">Estado</th>
                    <th className="px-4 py-3 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-200">
                  {users.map((user) => {
                    const isEditing = editingUserId === user.id;
                    const isSelf = currentUser?.id === user.id;

                    return (
                      <tr 
                        key={user.id} 
                        className={`hover:bg-slate-50/50 transition-colors ${
                          isSelf ? 'bg-blue-50/20' : ''
                        }`}
                      >
                        {/* Avatar Column */}
                        <td className="px-4 py-3 text-center">
                          {isEditing ? (
                            <div className="grid grid-cols-2 gap-1 w-16 mx-auto">
                              {avatarPresets.slice(0, 4).map(av => (
                                <button
                                  key={av}
                                  type="button"
                                  onClick={() => setEditAvatar(av)}
                                  className={`text-xs p-0.5 rounded ${
                                    editAvatar === av ? 'bg-indigo-100 border border-indigo-400' : 'bg-slate-100'
                                  }`}
                                >
                                  {av}
                                </button>
                              ))}
                            </div>
                          ) : (
                            <span className="text-xl shadow-xs inline-block bg-slate-100 p-1.5 rounded-full">
                              {user.avatar || '👤'}
                            </span>
                          )}
                        </td>

                        {/* Name / User Column */}
                        <td className="px-4 py-3">
                          {isEditing ? (
                            <div className="space-y-1">
                              <input 
                                type="text"
                                value={editName}
                                onChange={(e) => setEditName(e.target.value)}
                                className="border border-neutral-300 rounded p-1 text-xs w-full font-sans"
                              />
                              <div className="text-[10px] text-slate-400 font-mono">@{user.username}</div>
                            </div>
                          ) : (
                            <div>
                              <div className="font-sans font-bold text-slate-800 flex items-center gap-1.5">
                                <span>{user.name}</span>
                                {isSelf && (
                                  <span className="bg-[#1b365d] text-white text-[9px] px-1.5 py-0.2 rounded font-sans uppercase">
                                    Yo
                                  </span>
                                )}
                              </div>
                              <div className="text-xs text-slate-400 font-mono">Usuario: @{user.username}</div>
                            </div>
                          )}
                        </td>

                        {/* Role Column */}
                        <td className="px-4 py-3">
                          {isEditing ? (
                            <select
                              value={editRole}
                              onChange={(e) => setEditRole(e.target.value as UserRole)}
                              className="border border-neutral-300 rounded p-1 text-xs w-full bg-white cursor-pointer"
                            >
                              <option value="Operator">Operador</option>
                              <option value="Supervisor">Supervisor</option>
                              <option value="Manager">Gerente</option>
                              <option value="Admin">Administrador</option>
                            </select>
                          ) : (
                            <span className={`px-2 py-0.5 rounded text-xs font-mono font-bold leading-none ${
                              user.role === 'Admin' ? 'bg-red-100 text-red-800' :
                              user.role === 'Manager' ? 'bg-blue-100 text-blue-800' :
                              user.role === 'Supervisor' ? 'bg-amber-100 text-amber-800' :
                              'bg-green-100 text-green-800'
                            }`}>
                              {roleTranslations[user.role] || user.role}
                            </span>
                          )}
                        </td>

                        {/* PIN Column */}
                        <td className="px-4 py-3 text-center font-mono">
                          {isEditing ? (
                            <input 
                              type="password"
                              inputMode="numeric"
                              maxLength={4}
                              placeholder="Mantener"
                              value={editPin}
                              onChange={(e) => setEditPin(e.target.value.replace(/\D/g, ''))}
                              className="border border-neutral-300 rounded p-1 text-xs w-20 text-center font-mono"
                              title="Dejar en blanco para conservar el PIN actual"
                            />
                          ) : (
                            <div className="flex items-center justify-center gap-1.5">
                              <span className="text-[11px] font-bold text-slate-600 bg-slate-100 border border-neutral-200 rounded px-2 py-0.5 whitespace-nowrap">
                                •••• Cifrado
                              </span>
                              {isAuthorized && (
                                <button
                                  type="button"
                                  onClick={() => openPasswordSectionForUser(user)}
                                  className="text-[#1b365d] hover:bg-blue-50 p-1 rounded transition-colors cursor-pointer shrink-0"
                                  title="Cambiar contraseña (PIN)"
                                >
                                  <KeyRound className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          )}
                        </td>

                        {/* Force Change on Next Login Column */}
                        <td className="px-4 py-3 text-center">
                          {isEditing ? (
                            <label className="inline-flex items-center gap-1.5 text-[11px] font-sans font-semibold text-slate-700 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={editMustChangePin}
                                onChange={(e) => setEditMustChangePin(e.target.checked)}
                                className="h-4 w-4 accent-[#1b365d] cursor-pointer"
                              />
                              <span>{editMustChangePin ? 'Sí' : 'No'}</span>
                            </label>
                          ) : (
                            <label
                              className={`inline-flex items-center gap-1.5 text-[11px] font-sans font-semibold ${
                                isAuthorized ? 'cursor-pointer' : 'cursor-not-allowed opacity-70'
                              }`}
                              title={
                                isAuthorized
                                  ? 'Marcar para exigir cambio de PIN en el próximo ingreso'
                                  : 'Requiere rol Administrador o Gerente'
                              }
                            >
                              <input
                                type="checkbox"
                                checked={Boolean(user.must_change_pin)}
                                disabled={!isAuthorized || togglingUserId === user.id}
                                onChange={(e) => handleToggleMustChangeRow(user, e.target.checked)}
                                className="h-4 w-4 accent-amber-600 cursor-pointer disabled:cursor-not-allowed"
                              />
                              <span
                                className={
                                  user.must_change_pin
                                    ? 'text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded text-[10px]'
                                    : 'text-slate-400 text-[10px]'
                                }
                              >
                                {user.must_change_pin ? 'Pendiente' : 'No'}
                              </span>
                            </label>
                          )}
                        </td>

                        {/* Status Column */}
                        <td className="px-4 py-3 text-center">
                          {isEditing ? (
                            <select
                              value={editStatus}
                              onChange={(e) => setEditStatus(e.target.value as 'Active' | 'Inactive')}
                              className="border border-neutral-300 rounded p-1 text-xs w-full bg-white cursor-pointer"
                            >
                              <option value="Active">✓ Activo</option>
                              <option value="Inactive">🛑 Inactivo</option>
                            </select>
                          ) : (
                            <span className={`inline-flex items-center gap-1 text-[10px] font-bold ${
                              user.status === 'Active' ? 'text-emerald-700' : 'text-slate-400'
                            }`}>
                              <span className={`w-1.5 h-1.5 rounded-full ${user.status === 'Active' ? 'bg-emerald-600' : 'bg-slate-400'}`} />
                              {user.status === 'Active' ? 'Habilitado' : 'Suspendido'}
                            </span>
                          )}
                        </td>

                        {/* Actions buttons */}
                        <td className="px-4 py-3 text-right">
                          {isAuthorized ? (
                            isEditing ? (
                              <div className="flex justify-end gap-1.5">
                                <button
                                  onClick={() => handleEditSave(user)}
                                  className="bg-emerald-500 hover:bg-emerald-600 text-white p-1 rounded cursor-pointer"
                                  title="Guardar Cambios"
                                >
                                  <Check className="w-4 h-4" />
                                </button>
                                <button
                                  onClick={() => setEditingUserId(null)}
                                  className="bg-neutral-200 hover:bg-neutral-300 text-slate-700 p-1 rounded cursor-pointer"
                                  title="Cancelar"
                                >
                                  <X className="w-4 h-4" />
                                </button>
                              </div>
                            ) : (
                              <div className="flex justify-end gap-1.5">
                                <button
                                  onClick={() => startEdit(user)}
                                  className="text-indigo-600 hover:bg-indigo-50 p-1.5 rounded transition-all cursor-pointer"
                                  title="Editar Usuario"
                                >
                                  <Edit2 className="w-4 h-4" />
                                </button>
                                {!isSelf && (
                                  <button
                                    onClick={() => {
                                      if (confirm(`¿De verdad desea eliminar al operador "${user.name}"?`)) {
                                        onDeleteUser(user.id);
                                      }
                                    }}
                                    className="text-red-500 hover:bg-red-50 p-1.5 rounded transition-all cursor-pointer"
                                    title="Remover Operador"
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                )}
                              </div>
                            )
                          ) : (
                            <span className="text-[10px] text-slate-400 italic">No permitido</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Right Side: Matrix Roles summary details and help */}
        <div className="col-span-1 lg:col-span-4 space-y-4">
          
          <div className="bg-white rounded-xl shadow border border-neutral-300 p-5 space-y-4" id="matrix-roles-info-card">
            <h3 className="font-sans font-bold text-sm text-slate-800 flex items-center gap-1.5 border-b pb-2">
              <Shield className="w-4.5 h-4.5 text-[#1b365d]" />
              Esquema de Permisos por Rol
            </h3>

            <div className="space-y-4">
              {Object.entries(rolePermissionsMap).map(([roleKey, value]) => (
                <div key={roleKey} className="border-l-4 border-[#1b365d]/20 pl-3 py-1 space-y-1">
                  <span className={`inline-block font-mono text-[10px] font-bold uppercase rounded px-2 py-0.5 ${
                    roleKey === 'Admin' ? 'bg-red-100 text-red-800 border border-red-200' :
                    roleKey === 'Manager' ? 'bg-blue-100 text-blue-800 border border-blue-200' :
                    roleKey === 'Supervisor' ? 'bg-amber-100 text-amber-800 border border-amber-200' :
                    'bg-green-100 text-green-800 border border-green-200'
                  }`}>
                    {roleTranslations[roleKey as UserRole] || roleKey}
                  </span>
                  <p className="text-xs text-slate-600 leading-relaxed font-sans">{value.desc}</p>
                  <div className="flex flex-wrap gap-1 mt-1.5">
                    {value.caps.map(cap => (
                      <span key={cap} className="text-[9px] bg-slate-100 text-slate-600 font-sans border border-slate-200 rounded px-1 px-1.5">
                        {cap}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-[#1b365d] text-white rounded-xl shadow-md p-5 space-y-3" id="quick-switch-howitworks-box">
            <div className="flex items-center gap-2">
              <Key className="w-5 h-5 text-[#93b9ff]" />
              <h4 className="font-sans font-extrabold text-sm tracking-tight text-white">¿Cómo alternar de operador?</h4>
            </div>
            <p className="text-xs text-slate-200 leading-relaxed font-sans">
              No es necesario cerrar el navegador para relevar al operador de turno:
            </p>
            <ol className="text-xs text-slate-200 leading-relaxed list-decimal list-inside space-y-1.5 font-sans pl-1">
              <li>Diríjase a la esquina superior derecha.</li>
              <li>Haga clic en la tarjeta del usuario actual ("John Doe").</li>
              <li>Aparecerá el menú <strong>"Cambio Rápido de Usuario"</strong>.</li>
              <li>Seleccione cualqueira de la lista.</li>
              <li>Ingrese su <strong>PIN de 4 dígitos</strong> exclusivo registrado en esta pestaña.</li>
            </ol>
            <div className="bg-white/10 p-2.5 rounded text-[10.5px] font-mono flex items-start gap-1 text-[#b3d1ff] border border-white/5">
              <Info className="w-4.5 h-4.5 text-[#93b9ff] shrink-0 mt-0.5" />
              <span>Tip: El PIN por defecto de Carlos Ruiz es <strong>1111</strong> y John Doe es <strong>0000</strong>.</span>
            </div>
          </div>

        </div>

      </div>

      {/* ── PERMISSIONS MATRIX ─────────────────────────────────────────── */}
      <div className="mt-8 bg-white rounded-xl shadow border border-neutral-200 overflow-hidden" id="roles-permissions-matrix">
        <div className="bg-slate-50 border-b border-neutral-200 px-6 py-4 flex items-center gap-3">
          <ShieldCheck className="w-5 h-5 text-[#355e9e]" />
          <div>
            <h2 className="font-sans font-bold text-base text-slate-800">Matriz de Roles y Permisos</h2>
            <p className="text-[11px] text-slate-500 font-sans mt-0.5">Permisos asignados por rol en el sistema GasNova POS.</p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs font-sans border-collapse">
            <thead>
              <tr className="bg-[#0b284e] text-white">
                <th className="text-left px-5 py-3 font-semibold text-[11px] uppercase tracking-wider w-64">Permiso</th>
                {ALL_ROLES.map(role => (
                  <th key={role} className="text-center px-4 py-3 font-semibold text-[11px] uppercase tracking-wider min-w-[110px]">
                    <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold ${
                      role === 'Admin'      ? 'bg-red-600' :
                      role === 'Manager'    ? 'bg-blue-600' :
                      role === 'Supervisor' ? 'bg-purple-600' :
                                             'bg-emerald-700'
                    }`}>
                      { role === 'Admin' ? 'Administrador' :
                        role === 'Manager' ? 'Gerente' :
                        role === 'Supervisor' ? 'Supervisor' : 'Operador' }
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {PERMISSION_GROUPS.map((group, gi) => (
                <React.Fragment key={group.label}>
                  <tr className="bg-slate-100 border-t border-neutral-300">
                    <td colSpan={ALL_ROLES.length + 1} className="px-5 py-1.5 font-bold text-[10px] uppercase tracking-widest text-slate-500">
                      {group.label}
                    </td>
                  </tr>
                  {group.perms.map((perm, pi) => (
                    <tr
                      key={perm}
                      className={`border-b border-neutral-100 ${(gi + pi) % 2 === 0 ? 'bg-white' : 'bg-slate-50/50'} hover:bg-blue-50/40 transition-colors`}
                    >
                      <td className="px-5 py-2 text-slate-700 font-medium">{PERMISSION_LABELS[perm]}</td>
                      {ALL_ROLES.map(role => {
                        const allowed = can(role, perm);
                        return (
                          <td key={role} className="text-center px-4 py-2">
                            {allowed ? (
                              <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-emerald-100 text-emerald-600" title="Permitido">
                                <svg className="w-3 h-3" viewBox="0 0 12 12" fill="none">
                                  <path d="M2 6l3 3 5-5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                                </svg>
                              </span>
                            ) : (
                              <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-red-50 text-red-400" title="No permitido">
                                <svg className="w-3 h-3" viewBox="0 0 12 12" fill="none">
                                  <path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
                                </svg>
                              </span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>

        <div className="px-6 py-3 bg-slate-50 border-t border-neutral-200 flex items-center gap-4 text-[11px] text-slate-500">
          <span className="flex items-center gap-1.5">
            <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-emerald-100 text-emerald-600 text-[9px]">✓</span>
            Permitido
          </span>
          <span className="flex items-center gap-1.5">
            <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-red-50 text-red-400 text-[9px]">✕</span>
            No permitido
          </span>
          <span className="ml-auto font-sans text-slate-400">Los permisos se aplican en tiempo real según el usuario activo en sesión.</span>
        </div>
      </div>

    </div>
  );
}
