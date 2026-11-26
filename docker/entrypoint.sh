#!/bin/bash
set -euo pipefail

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
}
trap 'shutdown; exit 0' TERM INT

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
wait -n "${processes[@]}" || status=$?
shutdown
if ((status == 0)); then status=1; fi
exit "$status"
