#!/usr/bin/env bash
# Usage : video.sh <dossier de travail> <mode> <voix> [nom de la vidéo]
set -euo pipefail
travail=$(realpath "$1")
python -m tuteur.montage --script "$travail/script.json" --mode "$2" --audio "$travail/audio" --sortie "$travail/props.json"
nom=${4:-video}
if [ "$3" = essai ]; then nom=${nom}_essai; fi
mkdir -p "$travail/video"
cd remotion
# Trois fois plus léger que les réglages d'origine, sans différence visible : utile sur un téléphone.
npx remotion render src/index.ts Lecon "$travail/video/$nom.mp4" --props="$travail/props.json" \
  --public-dir="$travail/audio" --crf=23 --audio-bitrate=96k --log=error ${CHROME:+--browser-executable="$CHROME"}
# L'application accepte 24 Mo au plus : une vidéo plus lourde est compressée.
fichier="$travail/video/$nom.mp4"
if [ -n "${TACHE:-}" ] && [ "$(stat -c %s "$fichier")" -gt "${MAXI_VIDEO:-24000000}" ]; then
  duree=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$fichier")
  debit=$(awk -v d="$duree" -v m="${MAXI_VIDEO:-24000000}" 'BEGIN {printf "%d", m * 8 * 0.9 / d - 64000}')
  ffmpeg -v error -y -i "$fichier" -c:v libx264 -preset medium -b:v "$debit" -maxrate "$debit" -bufsize "$debit" \
    -c:a aac -b:a 64k -movflags +faststart "$travail/reduite.mp4"
  mv "$travail/reduite.mp4" "$fichier"
fi
