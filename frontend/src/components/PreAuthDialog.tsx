import React, { useState, useEffect } from "react";
import { Fuel, Check, Info } from "lucide-react";
import type { FuelType, DispenserState, PriceConfig } from "../types";

interface PreAuthDialogProps {
  preauthorizingPumpId: number | null;
  initialFuelType?: FuelType;
  dispensers: DispenserState[];
  prices: PriceConfig[];
  unitMeasure: string;
  currencySymbol: string;
  onConfirm: (params: {
    pumpId: number;
    fuelType: FuelType;
    mode: "Limit" | "Full";
    limitType: "Amount" | "Volume";
    amount: number;
  }) => void;
  onCancel: () => void;
}

function fuelShortLabel(ft: FuelType): string {
  if (ft === 'Regular Unleaded') return 'Regular';
  if (ft === 'Premium Unleaded') return 'Súper';
  if (ft === 'Diesel') return 'Diésel';
  if (ft === 'Kerosene') return 'Queroseno';
  if (ft === 'LPG') return 'GLP';
  return ft;
}

export default function PreAuthDialog({
  preauthorizingPumpId,
  initialFuelType = "Regular Unleaded",
  dispensers,
  prices,
  unitMeasure,
  currencySymbol,
  onConfirm,
  onCancel,
}: PreAuthDialogProps) {
  const isCrc = currencySymbol.includes("₡");
  const isPen = currencySymbol.includes("S/");
  const amountPresets = isCrc
    ? ["5000", "10000", "20000", "30000"]
    : isPen
      ? ["20", "50", "100", "150"]
      : ["10", "20", "40", "60"];
  const defaultAmount = isCrc ? "10000" : isPen ? "50" : "20";
  const amountStep = isCrc ? "1000" : isPen ? "10" : "5";

  const [fuelGrade, setFuelGrade] = useState<FuelType>("Regular Unleaded");
  const [mode, setMode] = useState<"Limit" | "Full">("Limit");
  const [limitType, setLimitType] = useState<"Amount" | "Volume">("Amount");
  const [amount, setAmount] = useState(defaultAmount);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // El diálogo nunca se desmonta (solo renderiza null cuando está cerrado),
  // así que sin esto el monto de la última pre-autorización quedaba pegado
  // la próxima vez que se abre, incluso para otra cara/bomba.
  useEffect(() => {
    if (preauthorizingPumpId !== null) {
      setMode("Limit");
      setLimitType("Amount");
      setAmount(defaultAmount);
      setFuelGrade(initialFuelType);
      setErrorMsg(null);
    }
  }, [preauthorizingPumpId, initialFuelType, defaultAmount]);

  if (preauthorizingPumpId === null) return null;

  const currentDispenser = dispensers.find(
    (d) => d.id === preauthorizingPumpId,
  );
  const allowedFuelTypes = currentDispenser
    ? currentDispenser.nozzles.map((n) => n.fuelType)
    : [];

  const valLimit = parseFloat(amount);

  const handleConfirm = () => {
    if (mode === "Limit" && (!valLimit || isNaN(valLimit) || valLimit <= 0)) {
      setErrorMsg("Ingresa un monto o volumen válido mayor a cero.");
      return;
    }
    setErrorMsg(null);
    onConfirm({
      pumpId: preauthorizingPumpId,
      fuelType: fuelGrade,
      mode,
      limitType,
      amount: valLimit || 0,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm animate-fadeIn"
      id="preauth-dialog-modal"
    >
      <div className="bg-[#191c1e] text-white rounded-xl shadow-2xl max-w-md w-full overflow-hidden border border-slate-800">
        <div className="bg-[#1b365d] px-6 py-4 flex justify-between items-center border-b border-slate-800">
          <div className="flex items-center gap-2">
            <Fuel className="w-5 h-5 text-[#93b9ff]" />
            <h3 className="font-sans font-bold text-base text-white">
              Pre-autorizar Bomba {preauthorizingPumpId}
            </h3>
          </div>
          <button
            onClick={onCancel}
            className="text-slate-400 hover:text-white transition-all text-xl"
          >
            ×
          </button>
        </div>

        <div className="p-6 space-y-4">
          <div>
            <label className="block text-xs font-bold text-[#87a0cd] uppercase tracking-wider mb-2 font-sans">
              Seleccionar Octanaje / Grado
            </label>
            <div className="grid grid-cols-3 gap-2">
              {prices
                .filter((p) => allowedFuelTypes.includes(p.fuelType))
                .map((p) => (
                  <button
                    key={p.fuelType}
                    type="button"
                    onClick={() => setFuelGrade(p.fuelType)}
                    className={`py-2 px-1 text-center font-bold font-sans text-xs rounded border transition-all cursor-pointer ${
                      fuelGrade === p.fuelType
                        ? "bg-[#355e9e] border-[#93b9ff] text-white"
                        : "bg-[#133562]/30 border-[#133562] text-[#87a0cd] hover:border-[#355e9e]"
                    }`}
                  >
                    <p className="truncate text-xs leading-tight">
                      {fuelShortLabel(p.fuelType)}
                    </p>
                    <span className="font-mono text-[10px] text-slate-300 block font-normal">
                      {currencySymbol}
                      {p.price.toFixed(2)}/{unitMeasure === "Galones" ? "G" : "L"}
                    </span>
                  </button>
                ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-[#87a0cd] uppercase tracking-wider mb-2 font-sans">
              Modalidad de Despacho
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setMode("Limit")}
                className={`py-2 text-center text-xs font-bold rounded border cursor-pointer transition-all ${
                  mode === "Limit"
                    ? "bg-[#355e9e] border-[#93b9ff] text-white shadow-lg shadow-[#355e9e]/30"
                    : "bg-slate-800/40 border-slate-700 text-[#87a0cd] hover:bg-slate-800/60"
                }`}
              >
                Prepago
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode("Full");
                  setAmount("999");
                }}
                className={`py-2 text-center text-xs font-bold rounded border cursor-pointer transition-all ${
                  mode === "Full"
                    ? "bg-[#355e9e] border-[#93b9ff] text-white shadow-lg shadow-[#355e9e]/30"
                    : "bg-slate-800/40 border-slate-700 text-[#87a0cd] hover:bg-slate-800/60"
                }`}
              >
                Tanque Lleno
              </button>
            </div>
          </div>

          {mode === "Limit" && (
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-[#87a0cd] uppercase tracking-wider mb-1.5 font-sans">
                  Tipo de Límite
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setLimitType("Amount");
                      setAmount(defaultAmount);
                      setErrorMsg(null);
                    }}
                    className={`py-2 text-center text-xs font-bold rounded border cursor-pointer transition-all ${
                      limitType === "Amount"
                        ? "bg-[#355e9e] border-[#93b9ff] text-white"
                        : "bg-slate-800/40 border-slate-700 text-[#87a0cd]"
                    }`}
                  >
                    Por Monto ({currencySymbol})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setLimitType("Volume");
                      setAmount("10");
                      setErrorMsg(null);
                    }}
                    className={`py-2 text-center text-xs font-bold rounded border cursor-pointer transition-all ${
                      limitType === "Volume"
                        ? "bg-[#355e9e] border-[#93b9ff] text-white"
                        : "bg-slate-800/40 border-slate-700 text-[#87a0cd]"
                    }`}
                  >
                    Por Volumen (
                    {unitMeasure === "Galones" ? "GAL" : "L"})
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-[#87a0cd] uppercase tracking-wider mb-2 font-sans">
                  {limitType === "Amount"
                    ? `Importe Precargado (${currencySymbol})`
                    : `Volumen Precargado (${unitMeasure === "Galones" ? "GAL" : "L"})`}
                </label>
                <div className="relative">
                  <span className="absolute left-3 top-2.5 text-[#87a0cd] font-mono text-sm">
                    {limitType === "Amount"
                      ? currencySymbol
                      : unitMeasure === "Galones"
                        ? "G"
                        : "L"}
                  </span>
                  <input
                    type="number"
                    step={limitType === "Amount" ? amountStep : "1"}
                    value={amount}
                    onChange={(e) => {
                      setAmount(e.target.value);
                      setErrorMsg(null);
                    }}
                    className="w-full bg-[#1b365d]/50 border border-[#355e9e] rounded-lg py-2 pl-9 pr-3 text-base text-white font-mono font-bold focus:outline-none focus:ring-1 focus:ring-[#93b9ff]"
                  />
                </div>

                <div className="grid grid-cols-4 gap-2 mt-2">
                  {(limitType === "Amount"
                    ? amountPresets
                    : ["5", "10", "20", "30"]
                  ).map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        setAmount(preset);
                        setErrorMsg(null);
                      }}
                      className="min-h-10 bg-[#2d3133] hover:bg-[#355e9e] font-mono text-xs font-bold rounded-lg text-slate-200 hover:text-white py-1.5 cursor-pointer border border-[#44474e]/40 transition-colors"
                    >
                      {limitType === "Amount"
                        ? `${currencySymbol}${Number(preset).toLocaleString()}`
                        : `${preset} ${unitMeasure === "Galones" ? "G" : "L"}`}
                    </button>
                  ))}
                </div>
              </div>
              {errorMsg && (
                <p className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-xs font-bold text-rose-200">
                  {errorMsg}
                </p>
              )}
            </div>
          )}

          {mode === "Full" && (
            <div className="p-3 rounded-lg bg-[#355e9e]/15 border border-[#355e9e]/30 flex gap-2 items-start text-xs text-[#87a0cd]">
              <Info className="w-4 h-4 text-[#93b9ff] shrink-0 mt-0.5" />
              <p>
                <strong>Tanque Lleno (Postpago)</strong>. El combustible fluirá
                libremente hasta detenerse. Al terminar, la transacción quedará{" "}
                <strong>Pendiente de Pago</strong> para ser cobrada en caja.
              </p>
            </div>
          )}
        </div>

        <div className="bg-slate-900/60 p-4 border-t border-slate-800 flex justify-between gap-3 text-xs font-sans">
          <button
            type="button"
            onClick={onCancel}
            className="flex-1 bg-slate-800 hover:bg-slate-700 font-semibold text-slate-300 py-2 rounded text-center cursor-pointer transition-colors"
          >
            Cancelar
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            className="flex-1 min-h-11 bg-[#2E7D32] hover:bg-[#2E7D32]/80 text-white font-bold py-2 rounded-lg text-center cursor-pointer transition-all border border-green-700 shadow flex items-center justify-center gap-1"
          >
            <Check className="w-4 h-4" />
            <span>Autorizar Cara {preauthorizingPumpId} · {fuelShortLabel(fuelGrade)}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
