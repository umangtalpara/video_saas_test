#!/usr/bin/env bash
set -u

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_PORT="${BACKEND_PORT:-3001}"
FRONTEND_PORT="${FRONTEND_PORT:-3000}"

# Detect Windows (Git Bash / MSYS / Cygwin)
IS_WINDOWS=0
case "$(uname -s 2>/dev/null || echo "")" in
  MINGW*|MSYS*|CYGWIN*) IS_WINDOWS=1 ;;
esac

if [ "$IS_WINDOWS" -eq 1 ]; then
  NPM_BIN="npm.cmd"
else
  NPM_BIN="npm"
fi

BACKEND_PID=""
FRONTEND_PID=""
CTRL_C_COUNT=0
LAST_CTRL_C=0
CLEANED_UP=0

free_port() {
  local port="$1"
  if [ "$IS_WINDOWS" -eq 1 ]; then
    # Find PIDs listening on the port via netstat and force-kill them
    local pids
    pids="$(netstat -ano 2>/dev/null | grep -E "[:.]${port}[[:space:]]+.*LISTENING" | awk '{print $NF}' | sort -u)"
    for pid in $pids; do
      if [ -n "$pid" ] && [ "$pid" != "0" ]; then
        echo "[dev.sh] Force-freeing port ${port} (PID ${pid})..."
        taskkill //F //T //PID "$pid" >/dev/null 2>&1 || true
      fi
    done
  else
    if command -v lsof >/dev/null 2>&1; then
      local pids
      pids="$(lsof -ti tcp:"$port" 2>/dev/null || true)"
      for pid in $pids; do
        echo "[dev.sh] Force-freeing port ${port} (PID ${pid})..."
        kill -9 "$pid" >/dev/null 2>&1 || true
      done
    elif command -v fuser >/dev/null 2>&1; then
      fuser -k -9 "${port}/tcp" >/dev/null 2>&1 || true
    fi
  fi
}

kill_tree() {
  local pid="$1"
  local force="${2:-0}"
  [ -z "$pid" ] && return 0

  if [ "$IS_WINDOWS" -eq 1 ]; then
    local winpid="$pid"
    if [ -r "/proc/${pid}/winpid" ]; then
      winpid="$(cat "/proc/${pid}/winpid" 2>/dev/null || echo "$pid")"
    fi
    if [ "$force" -eq 1 ]; then
      taskkill //F //T //PID "$winpid" >/dev/null 2>&1 || true
      kill -9 "$pid" >/dev/null 2>&1 || true
    else
      taskkill //T //PID "$winpid" >/dev/null 2>&1 || true
      kill -TERM "$pid" >/dev/null 2>&1 || true
    fi
  else
    if [ "$force" -eq 1 ]; then
      pkill -9 -P "$pid" >/dev/null 2>&1 || true
      kill -9 "$pid" >/dev/null 2>&1 || true
    else
      pkill -TERM -P "$pid" >/dev/null 2>&1 || true
      kill -TERM "$pid" >/dev/null 2>&1 || true
    fi
  fi
}

force_shutdown() {
  echo ""
  echo "[dev.sh] Force-closing backend, frontend, and ports ${BACKEND_PORT}/${FRONTEND_PORT}..."
  kill_tree "$BACKEND_PID" 1
  kill_tree "$FRONTEND_PID" 1
  free_port "$BACKEND_PORT"
  free_port "$FRONTEND_PORT"
  CLEANED_UP=1
  echo "[dev.sh] Done. Ports ${BACKEND_PORT} and ${FRONTEND_PORT} are free."
  exit 130
}

handle_sigint() {
  local now
  now="$(date +%s)"

  # Reset counter if previous Ctrl+C was more than 5 seconds ago
  if [ "$LAST_CTRL_C" -gt 0 ] && [ $((now - LAST_CTRL_C)) -gt 5 ]; then
    CTRL_C_COUNT=0
  fi

  CTRL_C_COUNT=$((CTRL_C_COUNT + 1))
  LAST_CTRL_C="$now"

  if [ "$CTRL_C_COUNT" -ge 2 ]; then
    force_shutdown
  fi

  echo ""
  echo "[dev.sh] Ctrl+C received (1/2) — stopping gracefully... Press Ctrl+C again to FORCE close and free ports ${BACKEND_PORT}/${FRONTEND_PORT}."
  kill_tree "$BACKEND_PID" 0
  kill_tree "$FRONTEND_PID" 0
}

cleanup_on_exit() {
  if [ "$CLEANED_UP" -eq 1 ]; then
    return 0
  fi
  CLEANED_UP=1
  kill_tree "$BACKEND_PID" 1
  kill_tree "$FRONTEND_PID" 1
  free_port "$BACKEND_PORT"
  free_port "$FRONTEND_PORT"
}

trap handle_sigint INT
trap force_shutdown TERM
trap cleanup_on_exit EXIT

echo "[dev.sh] Checking ports ${BACKEND_PORT} (backend) and ${FRONTEND_PORT} (frontend)..."
free_port "$BACKEND_PORT"
free_port "$FRONTEND_PORT"

echo "[dev.sh] Starting backend (http://localhost:${BACKEND_PORT}/api/v1)..."
(cd "$ROOT_DIR/codebase/backend" && exec "$NPM_BIN" run start:dev) > >(sed -u 's/^/[backend]  /') 2>&1 &
BACKEND_PID=$!

echo "[dev.sh] Starting frontend (http://localhost:${FRONTEND_PORT})..."
(cd "$ROOT_DIR/codebase/frontend" && exec "$NPM_BIN" run dev) > >(sed -u 's/^/[frontend] /') 2>&1 &
FRONTEND_PID=$!

echo "[dev.sh] Both servers starting. Press Ctrl+C once for graceful stop, twice to force-close & free ports."

# Keep running until both exit (handles single Ctrl+C pause cleanly)
while true; do
  b_alive=0
  f_alive=0
  [ -n "$BACKEND_PID" ] && kill -0 "$BACKEND_PID" >/dev/null 2>&1 && b_alive=1
  [ -n "$FRONTEND_PID" ] && kill -0 "$FRONTEND_PID" >/dev/null 2>&1 && f_alive=1
  if [ "$b_alive" -eq 0 ] && [ "$f_alive" -eq 0 ]; then
    break
  fi
  sleep 1
done

echo "[dev.sh] Both processes stopped."
