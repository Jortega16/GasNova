import React, { useState } from 'react';
import { KeyRound, ShieldAlert, Eye, EyeOff, Check, LogOut } from 'lucide-react';
import type { UserProfile } from '../types';
import { api } from '../api';
import { setAuthSession } from '../auth';

interface ForceChangePinModalProps {
  user: UserProfile;
  onChanged: (updatedUser: UserProfile) => void;
  onLogout: () => void;
}

export default function ForceChangePinModal({
  user,
  onChanged,
  onLogout,
}: ForceChangePinModalProps) {
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [showPins, setShowPins] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    if (!/^\d{4}$/.test(currentPin)) {
      setError('Ingrese su PIN actual de 4 dígitos.');
      return;
    }
    if (!/^\d{4}$/.test(newPin)) {
      setError('El nuevo PIN debe tener exactamente 4 dígitos numéricos.');
      return;
    }
    if (newPin === currentPin) {
      setError('El nuevo PIN debe ser diferente al PIN actual.');
      return;
    }
    if (newPin !== confirmPin) {
      setError('Los nuevos códigos PIN no coinciden.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.changeOwnPin(currentPin, newPin);
      if (!res.ok || !res.data) {
        setError(res.error?.replace(/^API error \(\d+\):\s*/, '') || 'No se pudo actualizar el PIN.');
        return;
      }

      const data = res.data;
      const updatedUser: UserProfile = {
        ...user,
        id: data.id || user.id,
        name: data.name || user.name,
        username: data.username || user.username,
        role: (data.role as UserProfile['role']) || user.role,
        avatar: data.avatar || user.avatar,
        status: (data.status as UserProfile['status']) || user.status,
        must_change_pin: false,
      };
      if (data.token) {
        setAuthSession(data.token, {
          id: updatedUser.id,
          name: updatedUser.name,
          username: updatedUser.username,
          role: updatedUser.role,
          avatar: updatedUser.avatar,
          must_change_pin: false,
        });
      }
      onChanged(updatedUser);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
      id="force-change-pin-modal"
    >
      <div className="bg-white rounded-3xl shadow-2xl max-w-md w-full border border-neutral-300 overflow-hidden">
        <div className="bg-amber-50 border-b border-amber-200 px-6 py-4 flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
            <ShieldAlert className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-sans font-extrabold text-base text-slate-900">
              Cambio de contraseña (PIN) requerido
            </h2>
            <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
              Hola <strong>{user.name}</strong>. Por seguridad, debes establecer un nuevo PIN personal de 4 dígitos antes de continuar.
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div className="p-3 bg-red-50 border border-red-200 text-red-700 rounded-xl text-xs font-semibold">
              {error}
            </div>
          )}

          <div>
            <label className="block text-xs font-bold text-slate-600 uppercase mb-1">
              PIN Actual (4 dígitos)
            </label>
            <input
              type={showPins ? 'text' : 'password'}
              inputMode="numeric"
              maxLength={4}
              value={currentPin}
              onChange={(e) => setCurrentPin(e.target.value.replace(/\D/g, ''))}
              placeholder="••••"
              className="w-full bg-slate-50 border border-neutral-300 rounded-xl p-2.5 text-center text-lg font-mono tracking-[0.4em] focus:outline-none focus:ring-2 focus:ring-[#1b365d]"
              required
              autoFocus
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-600 uppercase mb-1">
                Nuevo PIN
              </label>
              <input
                type={showPins ? 'text' : 'password'}
                inputMode="numeric"
                maxLength={4}
                value={newPin}
                onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ''))}
                placeholder="••••"
                className="w-full bg-slate-50 border border-neutral-300 rounded-xl p-2.5 text-center text-lg font-mono tracking-[0.4em] focus:outline-none focus:ring-2 focus:ring-emerald-600"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 uppercase mb-1">
                Confirmar PIN
              </label>
              <input
                type={showPins ? 'text' : 'password'}
                inputMode="numeric"
                maxLength={4}
                value={confirmPin}
                onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, ''))}
                placeholder="••••"
                className="w-full bg-slate-50 border border-neutral-300 rounded-xl p-2.5 text-center text-lg font-mono tracking-[0.4em] focus:outline-none focus:ring-2 focus:ring-emerald-600"
                required
              />
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowPins((prev) => !prev)}
            className="text-xs font-semibold text-slate-500 hover:text-slate-800 flex items-center gap-1.5 cursor-pointer"
          >
            {showPins ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            <span>{showPins ? 'Ocultar dígitos' : 'Mostrar dígitos'}</span>
          </button>

          <div className="pt-2 flex items-center gap-2">
            <button
              type="button"
              onClick={onLogout}
              disabled={submitting}
              className="px-4 py-2.5 rounded-xl border border-neutral-300 text-slate-700 font-sans font-bold text-xs hover:bg-slate-50 flex items-center gap-1.5 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Cerrar sesión
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="flex-1 bg-[#1b365d] hover:bg-[#132a4e] disabled:opacity-60 text-white font-sans font-bold text-xs py-2.5 px-4 rounded-xl shadow flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {submitting ? (
                <span>Guardando...</span>
              ) : (
                <>
                  <KeyRound className="w-4 h-4" />
                  <span>Guardar nuevo PIN</span>
                  <Check className="w-4 h-4" />
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
