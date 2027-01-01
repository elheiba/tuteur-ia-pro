#!/usr/bin/env bash
# Lance une étape sans rien montrer. En cas d'échec : seulement le code et le type d'erreur.
set -uo pipefail
sortie="${RUNNER_TEMP:-/tmp}/sortie-${GITHUB_JOB:-x}.txt"
debut=$(wc -l 2>/dev/null <"$sortie" || echo 0)
code=0
bash -eo pipefail "$1" >>"$sortie" 2>&1 || code=$?
if [ "$code" = 0 ]; then
  echo "Fait"
else
  genre=$(tail -n "+$((debut + 1))" "$sortie" | grep -oE '^[A-Za-z_.]*(Error|Exception|Timeout|Expired)\b' | tail -n 1 || true)
  echo "Échec (code $code${genre:+, ${genre##*.}})"
fi
exit "$code"
