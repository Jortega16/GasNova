import React, { useState, useEffect } from "react";
import { Delete, KeyRound } from "lucide-react";
import type { UserProfile } from "../types";
import { api } from "../api";
import { setAuthSession } from "../auth";

interface QuickSwitchModalProps {
  pendingSwitchUser: UserProfile | null;
  onClose: () => void;
  onSwitchSuccess: (user: UserProfile) => void;
}

interface ForcedSwitchPinState {
  user: UserProfile;
  currentPin: string;
  token: string;
  phase: "new" | "confirm";
  newPin: string;
}

export default function QuickSwitchModal({
  pendingSwitchUser,
  onClose,
  onSwitchSuccess,
}: QuickSwitchModalProps) {
  const [pin, setPin] = useState("");
  const [error, setError] = useState("");
  const [forcedChange, setForcedChange] = useState<ForcedSwitchPinState | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (pendingSwitchUser) {
      setPin("");
      setError("");
      setForcedChange(null);
      setSaving(false);
    }
  }, [pendingSwitchUser]);

  useEffect(() => {
    if (pin.length === 4 && !saving) {
      const t = setTimeout(() => {
        if (forcedChange) {
          handleForcedSubmit(pin);
        } else {
          handleSubmit();
        }
      }, 150);
      return () => clearTimeout(t);
    }
  }, [pin, forcedChange, saving]);

  const handleForcedSubmit = async (value: string) => {
    if (!forcedChange) return;

    if (forcedChange.phase === "new") {
      if (value === forcedChange.currentPin) {
        setError("El nuevo PIN debe ser diferente al PIN actual.");
        setPin("");
        return;
      }
      setForcedChange({ ...forcedChange, phase: "confirm", newPin: value });
      setPin("");
      setError("");
      return;
    }

    if (value !== forcedChange.newPin) {
      setError("Los códigos PIN no coinciden. Intente de nuevo.");
      setPin("");
      return;
    }

    setSaving(true);
    const res = await api.changeOwnPin(forcedChange.currentPin, value, forcedChange.token);
    setSaving(false);
    if (res.ok && res.data) {
      const data = res.data;
      const updatedUser: UserProfile = {
        ...forcedChange.user,
        id: data.id || forcedChange.user.id,
        name: data.name || forcedChange.user.name,
        username: data.username || forcedChange.user.username,
        role: (data.role as UserProfile["role"]) || forcedChange.user.role,
        avatar: data.avatar || forcedChange.user.avatar,
        status: (data.status as UserProfile["status"]) || forcedChange.user.status,
        must_change_pin: false,
      };
      const finalToken = data.token || forcedChange.token;
      if (finalToken) {
        setAuthSession(finalToken, {
          id: updatedUser.id,
          name: updatedUser.name,
          username: updatedUser.username,
          role: updatedUser.role,
          avatar: updatedUser.avatar,
          must_change_pin: false,
        });
      }
      onSwitchSuccess(updatedUser);
    } else {
      setError(
        res.error?.replace(/^API error \(\d+\):\s*/, "") || "No se pudo actualizar el PIN."
      );
      setPin("");
    }
  };

  const handleSubmit = async () => {
    if (!pendingSwitchUser) return;

    if (forcedChange) {
      if (pin.length === 4) {
        await handleForcedSubmit(pin);
      } else {
        setError("Ingrese exactamente 4 dígitos.");
      }
      return;
    }

    const res = await api.verifyUserPin(pendingSwitchUser.username, pin);
    if (res.ok && res.data) {
      const session = res.data as Partial<UserProfile> & { token?: string };
      const switchedUser: UserProfile = {
        ...pendingSwitchUser,
        id: session.id || pendingSwitchUser.id,
        name: session.name || pendingSwitchUser.name,
        username: session.username || pendingSwitchUser.username,
        role: (session.role as UserProfile["role"]) || pendingSwitchUser.role,
        avatar: session.avatar || pendingSwitchUser.avatar,
        status: (session.status as UserProfile["status"]) || pendingSwitchUser.status,
        must_change_pin: Boolean(session.must_change_pin),
      };

      // No sobrescribir la sesión actual hasta completar el cambio obligatorio
      if (switchedUser.must_change_pin) {
        setForcedChange({
          user: switchedUser,
          currentPin: pin,
          token: session.token || "",
          phase: "new",
          newPin: "",
        });
        setPin("");
        setError("");
        return;
      }

      if (session.token) {
        setAuthSession(session.token, {
          id: switchedUser.id,
          name: switchedUser.name,
          username: switchedUser.username,
          role: switchedUser.role,
          avatar: switchedUser.avatar,
          must_change_pin: false,
        });
      }
      onSwitchSuccess(switchedUser);
    } else if (!res.ok && (!res.error || !res.error.startsWith("API error"))) {
      if (pendingSwitchUser.pin === pin) {
        onSwitchSuccess(pendingSwitchUser);
      } else {
        setError("Código PIN inválido. Intente de nuevo.");
        setPin("");
      }
    } else {
      setError("Código PIN inválido. Intente de nuevo.");
      setPin("");
    }
  };

  if (!pendingSwitchUser) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm animate-fadeIn"
      id="quick-switch-pin-modal"
    >
      <div className="bg-white rounded-3xl shadow-2xl max-w-sm w-full p-6 border border-neutral-300 space-y-4">
        <div className="text-center">
          <span className="text-4xl bg-slate-100 p-2 rounded-full inline-block mb-2">
            {pendingSwitchUser.avatar}
          </span>
          <h3 className="font-sans font-extrabold text-base text-slate-800">
            {forcedChange ? "Cambio Obligatorio de PIN" : "Clave de Seguridad Relevo"}
          </h3>
          <p className="text-xs text-slate-500 mt-1">
            {forcedChange
              ? forcedChange.phase === "new"
                ? `Crea un nuevo PIN personal de 4 dígitos para ${pendingSwitchUser.name}.`
                : "Confirma tu nuevo PIN personal de 4 dígitos."
              : `Ingrese el PIN de ${pendingSwitchUser.name} para relevar la sesión.`}
          </p>
        </div>

        {forcedChange && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 flex items-start gap-2 text-left">
            <KeyRound className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <p className="text-[11px] text-amber-900 leading-snug">
              Paso {forcedChange.phase === "new" ? "1" : "2"} de 2. Debe ser diferente al PIN anterior. Si cancelas, permanecerá la sesión actual.
            </p>
          </div>
        )}

        <div className="flex items-center justify-center gap-2.5 py-1">
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className={`w-3.5 h-3.5 rounded-full border-2 transition-all duration-150 ${
                pin.length > idx
                  ? "bg-[#1b365d] border-[#1b365d] scale-110"
                  : "bg-white border-neutral-300"
              }`}
            />
          ))}
        </div>

        {error && (
          <p className="text-[11px] text-red-600 font-sans font-bold text-center leading-none animate-pulse">
            {error}
          </p>
        )}

        {forcedChange?.phase === "confirm" && !error && (
          <div className="text-center">
            <button
              type="button"
              onClick={() => {
                setForcedChange({ ...forcedChange, phase: "new", newPin: "" });
                setPin("");
              }}
              className="text-[10px] text-[#355e9e] underline cursor-pointer"
            >
              Volver a ingresar nuevo PIN
            </button>
          </div>
        )}

        <div
          className="grid grid-cols-3 gap-2 max-w-[210px] mx-auto"
          id="quick-switch-pad"
        >
          {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((num) => (
            <button
              key={num}
              disabled={saving}
              onClick={() => {
                setError("");
                if (pin.length < 4) setPin((prev) => prev + num);
              }}
              className="h-10 text-base font-mono font-black border border-neutral-200 bg-slate-50 hover:bg-slate-100 rounded-xl cursor-pointer flex items-center justify-center"
            >
              {num}
            </button>
          ))}
          <button
            disabled={saving}
            onClick={() => {
              setError("");
              setPin("");
            }}
            className="text-[9px] font-bold text-red-600 bg-red-50 hover:bg-red-100 rounded-xl cursor-pointer flex items-center justify-center border border-red-100"
          >
            BORRAR
          </button>
          <button
            disabled={saving}
            onClick={() => {
              setError("");
              if (pin.length < 4) setPin((prev) => prev + "0");
            }}
            className="h-10 text-base font-mono font-black border border-neutral-200 bg-slate-50 hover:bg-slate-100 rounded-xl cursor-pointer flex items-center justify-center"
          >
            0
          </button>
          <button
            disabled={saving}
            onClick={() => setPin((prev) => prev.slice(0, -1))}
            className="bg-blue-50 hover:bg-blue-100 border border-blue-100 rounded-xl cursor-pointer flex items-center justify-center"
          >
            <Delete className="w-4 h-4 text-[#355e9e]" />
          </button>
        </div>

        <div className="flex gap-2 pt-2">
          <button
            onClick={onClose}
            disabled={saving}
            className="flex-1 border border-neutral-300 text-slate-700 font-sans font-bold text-xs py-2 px-3 rounded-xl cursor-pointer transition-colors hover:bg-slate-50"
          >
            Cancelar
          </button>
          <button
            onClick={handleSubmit}
            disabled={saving}
            className="flex-1 bg-[#1b365d] hover:bg-[#132a4e] disabled:opacity-60 text-white font-sans font-bold text-xs py-2 px-3 rounded-xl shadow-md cursor-pointer transition-colors"
          >
            {saving ? "Guardando..." : forcedChange ? "Continuar" : "Verificar PIN"}
          </button>
        </div>

        <p className="text-[10px] text-center text-slate-400">
          El relevo quedará registrado con la identidad del usuario seleccionado.
        </p>
      </div>
    </div>
  );
}
