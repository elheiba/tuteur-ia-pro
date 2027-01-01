#!/usr/bin/env bash
# Échange de fichiers avec MEGA. Usage :
#   mega.sh envoyer  <dossier local> <dossier MEGA>
#   mega.sh recevoir <dossier MEGA>  <dossier local>
#   mega.sh fichier  <fichier MEGA>  <fichier local>
#   mega.sh catalogue                                  (liste JSON des fichiers, sans rien télécharger)
#   mega.sh livres   <classe> <matière> <série ou vide> <dossier local>   (cherche les PDF, ne les modifie jamais)
set -euo pipefail

# Tâche d'un élève : les noms de fichiers montreraient sa question, on ne garde que la fin des erreurs.
if [ -n "${TACHE:-}" ]; then exec 2> >(sed -E 's/^.*: ([^:]+)$/\1/; s#tuteur-ia/[^ ]*#[dossier]#g' >&2); fi

VERSION=v1.76.1
SHA256=76e009a1d5d9325eeec3f9e0f6140c48f7b06a8cc66cec4d8ce8f1024ffa6c31

if ! command -v rclone >/dev/null; then
  dossier=$(mktemp -d)
  curl -fsSL --retry 3 -o "$dossier/rclone.zip" \
    "https://github.com/rclone/rclone/releases/download/$VERSION/rclone-$VERSION-linux-amd64.zip"
  echo "$SHA256  $dossier/rclone.zip" | sha256sum -c --quiet
  unzip -q -j "$dossier/rclone.zip" '*/rclone' -d "$dossier"
  export PATH="$dossier:$PATH"
fi

if [ -z "${RCLONE_CONFIG_MEGA_TYPE:-}" ]; then
  : "${MEGA_MAIL:?Le secret MEGA_MAIL est vide}" "${MEGA_PASSWORD:?Le secret MEGA_PASSWORD est vide}"
  export RCLONE_CONFIG_MEGA_TYPE=mega RCLONE_CONFIG_MEGA_USER="$MEGA_MAIL"
  RCLONE_CONFIG_MEGA_PASS=$(printf '%s' "$MEGA_PASSWORD" | rclone obscure -)
  export RCLONE_CONFIG_MEGA_PASS
fi

# Peu d'opérations en parallèle : MEGA bloque les comptes qui enchaînent trop de commandes.
options=(--config /dev/null --transfers 2 --checkers 2 --retries 3 --retries-sleep 20s --log-level ERROR)

case "${1:-}" in
  # Un fichier remplacé est gardé dans tuteur-ia/anciens, jamais effacé.
  envoyer) rclone copy "$2" "mega:$3" "${options[@]}" --backup-dir "mega:tuteur-ia/anciens/${GITHUB_RUN_ID:-local}/${3#tuteur-ia/}" ;;
  fichier) rclone copyto "mega:$2" "$3" "${options[@]}" && test -s "$3" ;;
  catalogue) rclone lsjson -R --files-only --no-mimetype --exclude "/tuteur-ia/**" mega: "${options[@]}" ;;
  # Un chemin vide copierait tout le compte : seuls les dossiers de leçons sont acceptés.
  recevoir)
    case "${2:-}" in tuteur-ia/?*) ;; *) echo "Dossier de leçon invalide." >&2; exit 2 ;; esac
    rclone copy "mega:$2" "$3" "${options[@]}"
    ;;
  livres)
    liste=$(mktemp) choix=$(mktemp)
    if ! rclone lsf -R --files-only --exclude "/tuteur-ia/**" mega: "${options[@]}" >"$liste"; then
      echo "Impossible de lire MEGA : vérifie MEGA_MAIL et MEGA_PASSWORD." >&2
      exit 1
    fi
    python -m tuteur.livres --classe "$2" --matiere "$3" --serie "$4" <"$liste" >"$choix"
    rclone copy mega: "$5" "${options[@]}" --files-from-raw "$choix"
    # Texte des livres déjà lus.
    rclone mkdir "mega:tuteur-ia/livres-index" "${options[@]}"
    rclone copy "mega:tuteur-ia/livres-index" index "${options[@]}"
    # Leçons déjà rangées : une nouvelle leçon prend un nom libre.
    rclone lsf -R --exclude "/anciens/**" --exclude "/livres-index/**" "mega:tuteur-ia" "${options[@]}" >existants.txt
    ;;
  *) echo "Commande inconnue" >&2; exit 2 ;;
esac
