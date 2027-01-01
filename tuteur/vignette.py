"""Image de la leçon pour l'application : l'animation ou l'illustration si elle existe, sinon le premier exemple."""
import argparse
import json
import subprocess
from pathlib import Path


def instant(segments):
    """Seconde à montrer : aux trois quarts du segment choisi, quand tout est affiché."""
    choix = next((i for i, s in enumerate(segments) if s.get("visuel", {}).get("type") == "animation"), None)
    if choix is None:
        choix = next((i for i, s in enumerate(segments) if s.get("visuel", {}).get("type") == "illustration"), None)
    if choix is None:
        choix = next((i for i, s in enumerate(segments) if s.get("role") == "exemple"), min(1, len(segments) - 1))
    return sum(s["duree"] for s in segments[:choix]) + 0.75 * segments[choix]["duree"]


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--props", type=Path, required=True)
    p.add_argument("--video", type=Path, required=True)
    p.add_argument("--sortie", type=Path, required=True)
    a = p.parse_args()
    t = instant(json.loads(a.props.read_text("utf-8"))["segments"])
    for qualite in (4, 10, 20, 31):
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{t:.2f}", "-i", a.video, "-frames:v", "1",
                        "-vf", "scale=480:270", "-q:v", str(qualite), a.sortie], check=True)
        if a.sortie.stat().st_size <= 60_000:
            return
    raise SystemExit("Vignette trop lourde.")


if __name__ == "__main__":
    main()
