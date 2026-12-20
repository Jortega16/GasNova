#!/usr/bin/env bash
#
# Levanta GasNova SIN Docker para backend y frontend (workaround mientras
# Docker Desktop en este Mac no puede rutear hacia la LAN del PTS-2 — ver
# memoria "Entorno corriendo nativo (sin Docker)"). Postgres sigue en Docker
# (gasnova-db, expuesto en localhost:5443) porque eso no necesita la LAN.
#
# Uso:
#   ./scripts/start-local.sh          # arranca backend + frontend
#   ./scripts/start-local.sh stop     # detiene ambos
#   ./scripts/start-local.sh status   # muestra si están corriendo
#
# Backend:  http://localhost:8002  (logs en logs/backend.log)
# Frontend: http://localhost:3000  (logs en logs/frontend.log)

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"
FRONTEND_DIR="$ROOT_DIR/frontend"
LOG_DIR="$ROOT_DIR/logs"
PID_DIR="$ROOT_DIR/.run"
BACKEND_PID_FILE="$PID_DIR/backend.pid"
FRONTEND_PID_FILE="$PID_DIR/frontend.pid"
BACKEND_PORT=8002
FRONTEND_PORT=3000

mkdir -p "$LOG_DIR" "$PID_DIR"

color() { printf "\033[%sm%s\033[0m\n" "$1" "$2"; }
info()  { color "36" "▶ $1"; }
ok()    { color "32" "✓ $1"; }
warn()  { color "33" "⚠ $1"; }
err()   { color "31" "✗ $1"; }

is_running() {
  local pid_file="$1"
  [ -f "$pid_file" ] && kill -0 "$(cat "$pid_file")" 2>/dev/null
}

stop_all() {
  if is_running "$BACKEND_PID_FILE"; then
    kill "$(cat "$BACKEND_PID_FILE")" 2>/dev/null || true
    rm -f "$BACKEND_PID_FILE"
    ok "Backend detenido"
  else
    warn "Backend no estaba corriendo"
  fi
  if is_running "$FRONTEND_PID_FILE"; then
    kill "$(cat "$FRONTEND_PID_FILE")" 2>/dev/null || true
    rm -f "$FRONTEND_PID_FILE"
    ok "Frontend detenido"
  else
    warn "Frontend no estaba corriendo"
  fi
}

status_all() {
  if is_running "$BACKEND_PID_FILE"; then
    ok "Backend corriendo (PID $(cat "$BACKEND_PID_FILE")) — http://localhost:$BACKEND_PORT"
  else
    warn "Backend detenido"
  fi
  if is_running "$FRONTEND_PID_FILE"; then
    ok "Frontend corriendo (PID $(cat "$FRONTEND_PID_FILE")) — http://localhost:$FRONTEND_PORT"
  else
    warn "Frontend detenido"
  fi
}

case "${1:-start}" in
  stop)
    stop_all
    exit 0
    ;;
  status)
    status_all
    exit 0
    ;;
  start) ;;
  *)
    err "Uso: $0 [start|stop|status]"
    exit 1
    ;;
esac

if is_running "$BACKEND_PID_FILE" && is_running "$FRONTEND_PID_FILE"; then
  warn "Ya están corriendo ambos. Usa '$0 stop' primero si quieres reiniciar."
  status_all
  exit 0
fi

# 1) Postgres en Docker (gasnova-db) — expone 5443 en el host para que el
#    backend nativo lo alcance sin depender de la red de Compose.
info "Verificando gasnova-db (Postgres en Docker, puerto 5443)..."
if ! docker ps --format '{{.Names}}' 2>/dev/null | grep -q '^gasnova-db$'; then
  info "gasnova-db no está corriendo — levantándolo..."
  (cd "$ROOT_DIR" && docker compose up -d gasnova-db) || {
    err "No se pudo levantar gasnova-db. ¿Está Docker Desktop abierto?"
    exit 1
  }
fi
for i in $(seq 1 20); do
  nc -z localhost 5443 >/dev/null 2>&1 && break
  sleep 1
done
if ! nc -z localhost 5443 >/dev/null 2>&1; then
  err "Postgres no respondió en localhost:5443 tras esperar. Revisa 'docker logs gasnova-db'."
  exit 1
fi
ok "Postgres respondiendo en localhost:5443"

# 2) Backend (uvicorn nativo, venv de Python)
if ! is_running "$BACKEND_PID_FILE"; then
  info "Preparando backend..."
  if [ ! -d "$BACKEND_DIR/.venv" ]; then
    info "Creando entorno virtual (.venv)..."
    PYTHON_BIN="$(command -v python3.12 || command -v python3)"
    "$PYTHON_BIN" -m venv "$BACKEND_DIR/.venv"
    (cd "$BACKEND_DIR" && source .venv/bin/activate && pip install -q --upgrade pip && pip install -q -r requirements.txt -e .)
    ok "Entorno virtual listo"
  fi

  info "Arrancando backend en :$BACKEND_PORT..."
  (
    cd "$BACKEND_DIR"
    source .venv/bin/activate
    export GIT_COMMIT="$(git -C "$ROOT_DIR" rev-parse --short HEAD 2>/dev/null || echo unknown)"
    export BUILD_TIME="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    export APP_VERSION="$(cat "$ROOT_DIR/VERSION" 2>/dev/null || echo unknown)"
    nohup python -m uvicorn pts2_api.main:app --host 0.0.0.0 --port "$BACKEND_PORT" > "$LOG_DIR/backend.log" 2>&1 &
    echo $! > "$BACKEND_PID_FILE"
  )
  sleep 3
  if is_running "$BACKEND_PID_FILE" && curl -s -o /dev/null -w '' "http://localhost:$BACKEND_PORT/health"; then
    ok "Backend arriba — http://localhost:$BACKEND_PORT (logs: logs/backend.log)"
  else
    err "El backend no respondió — revisa logs/backend.log"
    tail -20 "$LOG_DIR/backend.log" || true
    exit 1
  fi
else
  warn "Backend ya estaba corriendo (PID $(cat "$BACKEND_PID_FILE"))"
fi

# 3) Frontend (Vite dev server)
if ! is_running "$FRONTEND_PID_FILE"; then
  info "Preparando frontend..."
  if [ ! -d "$FRONTEND_DIR/node_modules" ]; then
    info "Instalando dependencias de npm (primera vez)..."
    (cd "$FRONTEND_DIR" && npm install)
  fi

  info "Arrancando frontend en :$FRONTEND_PORT..."
  (
    cd "$FRONTEND_DIR"
    nohup npm run dev > "$LOG_DIR/frontend.log" 2>&1 &
    echo $! > "$FRONTEND_PID_FILE"
  )
  sleep 3
  if is_running "$FRONTEND_PID_FILE"; then
    ok "Frontend arriba — http://localhost:$FRONTEND_PORT (logs: logs/frontend.log)"
  else
    err "El frontend no arrancó — revisa logs/frontend.log"
    tail -20 "$LOG_DIR/frontend.log" || true
    exit 1
  fi
else
  warn "Frontend ya estaba corriendo (PID $(cat "$FRONTEND_PID_FILE"))"
fi

echo
ok "Listo. Abre http://localhost:$FRONTEND_PORT"
info "Para detener: $0 stop"
