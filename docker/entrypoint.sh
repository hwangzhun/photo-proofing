#!/bin/bash
set -euo pipefail

if [[ "${PROOFING_EMBEDDED_POSTGRES:-false}" == "true" ]]; then
  : "${POSTGRES_PASSWORD:?内置 PostgreSQL 必须配置 POSTGRES_PASSWORD}"
  export POSTGRES_USER="${POSTGRES_USER:-photo}" POSTGRES_DB="${POSTGRES_DB:-photo}"
  export DATABASE_URL
  DATABASE_URL=$(node -e 'const u = encodeURIComponent(process.env.POSTGRES_USER); const p = encodeURIComponent(process.env.POSTGRES_PASSWORD); const d = encodeURIComponent(process.env.POSTGRES_DB); process.stdout.write(`postgresql://${u}:${p}@127.0.0.1:5432/${d}`)')
fi

case "${1:-serve}" in
  health)
    proofing health
    proofing worker:health
    exec node -e "fetch('http://127.0.0.1:3000/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
    ;;
  serve)
    ;;
  *)
    exec proofing "$@"
    ;;
esac

processes=()
postgres_pid=""
shutdown() {
  trap '' TERM INT
  if ((${#processes[@]})); then
    kill -TERM "${processes[@]}" 2>/dev/null || true
    (
      sleep 30
      kill -KILL "${processes[@]}" 2>/dev/null || true
    ) &
    watchdog=$!
    for process in "${processes[@]}"; do
      wait "$process" 2>/dev/null || true
    done
    kill -KILL "$watchdog" 2>/dev/null || true
    wait "$watchdog" 2>/dev/null || true
  fi
  if [[ -n "$postgres_pid" ]]; then
    kill -TERM "$postgres_pid" 2>/dev/null || true
    wait "$postgres_pid" 2>/dev/null || true
  fi
}
trap 'exit 0' TERM INT
trap shutdown EXIT

if [[ "${PROOFING_EMBEDDED_POSTGRES:-false}" == "true" ]]; then
  PGDATA="${PGDATA:-/var/lib/proofing-postgres/data}"
  export PGDATA
  if [[ ! -s "$PGDATA/PG_VERSION" ]]; then
    mkdir -p "$PGDATA"
    password_file=$(mktemp)
    chmod 600 "$password_file"
    printf '%s\n' "$POSTGRES_PASSWORD" > "$password_file"
    initdb -D "$PGDATA" -U "$POSTGRES_USER" --auth-local=trust --auth-host=scram-sha-256 --pwfile="$password_file" || { rm -f "$password_file"; exit 1; }
    rm -f "$password_file"
  fi
  postgres -D "$PGDATA" -c listen_addresses=127.0.0.1 -c unix_socket_directories=/tmp &
  postgres_pid=$!
  for ((attempt=0; attempt<60; attempt++)); do
    if pg_isready -h 127.0.0.1 -p 5432 -U "$POSTGRES_USER" -d postgres >/dev/null 2>&1; then break; fi
    if ! kill -0 "$postgres_pid" 2>/dev/null; then wait "$postgres_pid" || true; exit 1; fi
    sleep 1
  done
  pg_isready -h 127.0.0.1 -p 5432 -U "$POSTGRES_USER" -d postgres >/dev/null
  # An interrupted first start can safely retry database creation.
  if ! psql -h /tmp -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres <<'SQL'
\getenv dbname POSTGRES_DB
SELECT format('CREATE DATABASE %I', :'dbname') WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = :'dbname')\gexec
SQL
  then
    printf '%s\n' '数据库初始化检查失败：确认 POSTGRES_USER 与此数据卷首次初始化时的账户一致，并检查数据库日志。不会修改已有数据库账户或删除数据。' >&2
    exit 1
  fi
fi

proofing migrate &
processes=("$!")
wait "${processes[0]}"
processes=()

proofing api &
processes+=("$!")
proofing worker &
processes+=("$!")
node server.js &
processes+=("$!")

status=0
wait -n "${processes[@]}" ${postgres_pid:+"$postgres_pid"} || status=$?
if ((status == 0)); then status=1; fi
exit "$status"
