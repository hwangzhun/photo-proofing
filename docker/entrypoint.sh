#!/bin/bash
set -euo pipefail

command="${1:-serve}"
legacy_credentials=false

save_postgres_credentials() {
  local temporary_file
  temporary_file=$(mktemp -- "${credentials_file}.XXXXXX")
  if ! printf '%s\0' "$POSTGRES_USER" "$POSTGRES_PASSWORD" "$POSTGRES_DB" > "$temporary_file" ||
     ! mv -T -- "$temporary_file" "$credentials_file"; then
    rm -f -- "$temporary_file"
    return 1
  fi
}

if [[ "${PROOFING_EMBEDDED_POSTGRES:-false}" == "true" && "$command" != "health" && "$command" != "worker:health" ]]; then
  export PGDATA="${PGDATA:-/var/lib/proofing-postgres/data}"
  credentials_file="${PGDATA}.credentials"
  if [[ "$command" == "serve" ]]; then
    mkdir -p -- "$(dirname -- "$PGDATA")"
    exec 9>"${PGDATA}.lock"
    flock -n 9 || { printf '%s\n' '已有应用正在使用此内置 PostgreSQL 数据卷。' >&2; exit 1; }
  fi
  export POSTGRES_USER POSTGRES_PASSWORD POSTGRES_DB
  if [[ -e "$credentials_file" ]]; then
    if ! {
      IFS= read -r -d '' POSTGRES_USER &&
      IFS= read -r -d '' POSTGRES_PASSWORD &&
      IFS= read -r -d '' POSTGRES_DB &&
      [[ -n "$POSTGRES_USER" && -n "$POSTGRES_PASSWORD" && -n "$POSTGRES_DB" ]]
    } < "$credentials_file"; then
      printf '%s\n' '无法读取内置 PostgreSQL 凭据文件，请检查数据卷及备份。' >&2
      exit 1
    fi
  elif [[ -s "$PGDATA/PG_VERSION" ]]; then
    if [[ -z "${POSTGRES_PASSWORD:-}" ]]; then
      printf '%s\n' '此旧数据卷缺少保存的数据库凭据，请在应用 env_file 中提供原 POSTGRES_USER、POSTGRES_PASSWORD 和 POSTGRES_DB。' >&2
      exit 1
    fi
    POSTGRES_USER="${POSTGRES_USER:-photo}"
    POSTGRES_DB="${POSTGRES_DB:-photo}"
    legacy_credentials=true
  elif [[ "$command" == "serve" ]]; then
    POSTGRES_USER="proofing_$(node -e 'process.stdout.write(require("node:crypto").randomBytes(16).toString("hex"))')"
    POSTGRES_PASSWORD=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("hex"))')
    POSTGRES_DB=photo
    save_postgres_credentials
  else
    printf '%s\n' '请先启动应用以初始化内置 PostgreSQL。' >&2
    exit 1
  fi
  DATABASE_URL=$(node -e 'const user = encodeURIComponent(process.env.POSTGRES_USER); const password = encodeURIComponent(process.env.POSTGRES_PASSWORD); const database = encodeURIComponent(process.env.POSTGRES_DB); process.stdout.write(`postgresql://${user}:${password}@127.0.0.1:5432/${database}`)')
  export DATABASE_URL
fi

case "$command" in
  health)
    proofing health
    proofing worker:health
    exec node -e "fetch('http://127.0.0.1:3000/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
    ;;
  db:dump)
    if [[ "${PROOFING_EMBEDDED_POSTGRES:-false}" != "true" ]]; then
      printf '%s\n' 'db:dump 适用于内置 PostgreSQL。' >&2
      exit 1
    fi
    PGPASSWORD="$POSTGRES_PASSWORD" exec pg_dump -w -h 127.0.0.1 -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"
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
  if [[ "$legacy_credentials" == "true" ]]; then
    if ! PGPASSWORD="$POSTGRES_PASSWORD" psql -w -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c 'SELECT 1' >/dev/null; then
      printf '%s\n' '旧数据卷验证失败，请核对原数据库账号、密码、库名与挂载。' >&2
      exit 1
    fi
    save_postgres_credentials
  elif ! psql -w -h /tmp -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d postgres <<'SQL'
\getenv dbname POSTGRES_DB
SELECT format('CREATE DATABASE %I', :'dbname') WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = :'dbname')\gexec
SQL
  then
    printf '%s\n' '内置 PostgreSQL 初始化检查失败，请核对数据库卷与日志。' >&2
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
