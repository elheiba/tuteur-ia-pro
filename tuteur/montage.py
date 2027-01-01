"""Étape 2b : prépare les données que Remotion affiche, calées sur la durée de chaque voix."""
import argparse
import json
from pathlib import Path

import soundfile as sf

from .animation import fichier
from .calculs import echantillonner
from .chimie import SCIENCES, annoter, noms
from .controle import controler
from .illustration import preparer


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--script", type=Path, required=True)
    p.add_argument("--mode", choices=["francais", "arabe"], required=True)
    p.add_argument("--audio", type=Path)
    p.add_argument("--sortie", type=Path)
    p.add_argument("--controle-seul", action="store_true")
    a = p.parse_args()
    lecon = json.loads(a.script.read_text("utf-8"))
    # Le script a pu être corrigé à la main sur MEGA : on le contrôle de nouveau.
    err, _ = controler(lecon, a.mode, matiere=lecon.get("matiere", ""))
    if err:
        # Seulement le numéro des segments : le journal est public.
        lieux = sorted({e.split(" : ")[0] for e in err})
        raise SystemExit(f"Script refusé, {len(err)} erreur(s) : {', '.join(lieux)}")
    if a.controle_seul:
        print("Script valide")
        return
    ordre = json.loads((a.audio / "ordre.json").read_text())
    segments, connus = [], noms(lecon)
    for s, wav in zip(lecon["segments"], ordre, strict=True):
        v = dict(s["visuel"])
        if v["type"] == "courbe":
            v["courbe"] = echantillonner(v["expression"], v.get("xmin", -5), v.get("xmax", 5))
        if v["type"] == "illustration":
            v["objets"] = preparer(v["objets"])
        if v["type"] == "animation":
            v["video"] = fichier(v.pop("animation"))
            if not (a.audio / v["video"]).exists():
                # La leçon reste utilisable : on montre le texte seul.
                print(f"::warning::Animation manquante au segment {len(segments) + 1} : relance 2-video pour l'ajouter.")
                v = {"type": "points", "titre": v["titre"], "lignes": v["lignes"]}
        v = annoter(v, connus, lecon.get("matiere") in SCIENCES)
        segments.append({"role": s.get("role", ""), "parties": s["parties"], "visuel": v, "audio": wav,
                         "duree": sf.info(a.audio / wav).duration + 0.6})
    a.sortie.write_text(json.dumps({"titre": lecon["titre"], "mode": a.mode, "segments": segments},
                                   ensure_ascii=False), "utf-8")
    print(f"Vidéo prévue : {sum(s['duree'] for s in segments):.0f} s")


if __name__ == "__main__":
    main()
