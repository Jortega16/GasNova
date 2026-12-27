import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { useVisibilityPolling } from './useVisibilityPolling';
import type { BackendPumpStatusItem, BackendTankMeasurement } from '../api/types';

export interface LiveState {
  pumps: BackendPumpStatusItem[] | null;
  tanks: BackendTankMeasurement[] | null;
}

const FAST_POLL_MS = 1000;
const WS_HEARTBEAT_POLL_MS = 5000;
const WS_STALE_PUSH_MS = 3500;
const WS_RECONNECT_BASE_MS = 1000;
const WS_RECONNECT_MAX_MS = 15000;

function liveStateWsUrl(): string {
  const baseApiUrl = (import.meta as any).env.VITE_API_BASE_URL || 'http://localhost:8002';
  const isAbsolute = /^https?:\/\//.test(baseApiUrl);

  // /ws/ vive en la raíz del sitio, proxiado aparte por nginx con los headers
  // de upgrade — nunca bajo el prefijo de la API (/api/), aunque
  // VITE_API_BASE_URL lo tenga (como en producción: VITE_API_BASE_URL=/api).
  // Por eso no se deriva de baseApiUrl con un simple replace de esquema:
  // en dev es una URL absoluta (http://localhost:8002, sin /api) y en
  // producción es una ruta relativa (/api) que resolvería mal contra sí misma.
  if (isAbsolute) {
    const url = new URL(baseApiUrl);
    const wsScheme = url.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsScheme}//${url.host}/ws/live-state`;
  }

  const wsScheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${wsScheme}//${window.location.host}/ws/live-state`;
}

/**
 * Sondea GET /live/state (bombas + tanques en una sola llamada, con la
 * caché de precios del PTS-2 ya resuelta) y expone el último snapshot
 * recibido. Además abre /ws/live-state: cuando el PTS-2 real empuja un
 * paquete (venta, medición de tanque, cambio de estado), el backend avisa
 * por ese socket y este hook vuelve a pedir /live/state de inmediato en
 * vez de esperar al siguiente tick del polling.
 *
 * El polling nunca se apaga del todo — mientras el WS está conectado baja
 * de cadencia a un "latido" de respaldo (por si se pierde algún push); si
 * el WS se cae, vuelve a la cadencia rápida y reintenta la conexión con
 * backoff exponencial. Así el dashboard sigue funcionando igual de bien
 * si el PTS-2 nunca llega a empujar nada (WS deshabilitado, red distinta).
 */
export function useLiveState(
  pumpCount: number,
  enabled: boolean,
  onEvent?: (reason: string, pumpId: number | null) => void,
): LiveState {
  const [state, setState] = useState<LiveState>({ pumps: null, tanks: null });
  const [wsConnected, setWsConnected] = useState(false);
  const [pushFresh, setPushFresh] = useState(false);
  const lastPushAtRef = useRef<number>(0);

  const fetchNow = useCallback(async () => {
    const res = await api.getLiveState(pumpCount);
    if (res.ok) {
      setState({ pumps: res.pumps ?? null, tanks: res.tanks ?? null });
    }
  }, [pumpCount]);

  const fetchNowRef = useRef(fetchNow);
  fetchNowRef.current = fetchNow;

  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  // Vigilar si el WS sigue entregando pushes frescos; si no, bajar al polling rápido de 1 s.
  useEffect(() => {
    if (!wsConnected) {
      setPushFresh(false);
      return;
    }
    const id = setInterval(() => {
      setPushFresh(Date.now() - lastPushAtRef.current < WS_STALE_PUSH_MS);
    }, 1000);
    return () => clearInterval(id);
  }, [wsConnected]);

  // Polling: 1 s si no hay WS o no llegan pushes recientes; 5 s de respaldo con push activo.
  useVisibilityPolling(
    () => { fetchNowRef.current(); },
    wsConnected && pushFresh ? WS_HEARTBEAT_POLL_MS : FAST_POLL_MS,
    enabled,
  );

  useEffect(() => {
    if (!enabled) return;

    let stopped = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let reconnectDelay = WS_RECONNECT_BASE_MS;

    const connect = () => {
      if (stopped) return;
      ws = new WebSocket(liveStateWsUrl());

      ws.onopen = () => {
        reconnectDelay = WS_RECONNECT_BASE_MS;
        setWsConnected(true);
        fetchNowRef.current();
      };
      ws.onmessage = (event) => {
        // Flag inmediato: además de aplicar el snapshot empujado por el WS,
        // avisa YA con la razón del push (p.ej. "UploadPumpTransaction" — la
        // venta ya quedó guardada en pending_transactions) para que quien
        // escuche pueda actuar en el mismo tick, sin esperar a que cambie la
        // referencia de `pumps`/`tanks` y dispare un efecto derivado después.
        let handledFromPush = false;
        try {
          const msg = JSON.parse(event.data);
          if (msg?.type === "live_state_changed") {
            onEventRef.current?.(msg.reason ?? "unknown", msg.pump ?? null);
          }
          if (msg?.type === "live_state_changed" || msg?.type === "live_state_snapshot") {
            const pushedPumps: BackendPumpStatusItem[] | null =
              Array.isArray(msg?.data?.pumps) && msg.data.pumps.length > 0
                ? msg.data.pumps
                : null;
            const pushedTanks: BackendTankMeasurement[] | null =
              Array.isArray(msg?.data?.tanks) && msg.data.tanks.length > 0
                ? msg.data.tanks
                : null;

            if (pushedPumps || pushedTanks) {
              lastPushAtRef.current = Date.now();
              setPushFresh(true);
              setState((prev) => {
                let nextPumps = prev.pumps;
                if (pushedPumps) {
                  if (!prev.pumps || prev.pumps.length === 0) {
                    nextPumps = pushedPumps;
                  } else {
                    const merged = new Map<number, BackendPumpStatusItem>();
                    for (const p of prev.pumps) merged.set(p.pump, p);
                    for (const p of pushedPumps) merged.set(p.pump, p);
                    nextPumps = Array.from(merged.values()).sort((a, b) => a.pump - b.pump);
                  }
                }
                return {
                  pumps: nextPumps,
                  tanks: pushedTanks ?? prev.tanks,
                };
              });
              handledFromPush = true;
            }
          }
        } catch {
          // Mensaje no-JSON o inesperado: cae al refresco por HTTP.
        }
        if (!handledFromPush) {
          fetchNowRef.current();
        }
      };
      ws.onerror = () => {
        // El backoff y la caída a polling rápido se manejan en onclose.
      };
      ws.onclose = () => {
        setWsConnected(false);
        if (stopped) return;
        reconnectTimer = setTimeout(connect, reconnectDelay);
        reconnectDelay = Math.min(reconnectDelay * 2, WS_RECONNECT_MAX_MS);
      };
    };

    connect();

    return () => {
      stopped = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      setWsConnected(false);
      ws?.close();
    };
  }, [enabled]);

  return state;
}
