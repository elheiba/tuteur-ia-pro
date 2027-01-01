"""Livres que l'élève peut lire dans l'application. Les journaux ne montrent que des nombres, jamais les noms."""
import argparse
import hashlib
import json
import os
import sys
from pathlib import Path

from .chemins import CLASSES, MATIERES
from .livres import classes_du_livre, livres_mega, matieres_du_livre, series_du_livre


def catalogue(fichiers):
    """fichiers : la liste JSON de rclone (Path, Size, ModTime)."""
    infos = {f["Path"]: f for f in fichiers}
    livres = []
    for c in sorted(livres_mega(infos)):
        numeros, f = classes_du_livre(c), infos[c]
        classes = [k for k in CLASSES if k[0] in numeros]
        if f["Size"] > 0:  # sans classe claire : seulement montré au propriétaire, pour le renommer
            livres.append({"chemin": c, "classes": classes, "octets": f["Size"], "series": series_du_livre(c),
                           "matieres": matieres_du_livre(c),
                           "version": hashlib.sha256(f"{f['Size']} {f['ModTime']}".encode()).hexdigest()[:12]})
    return livres


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--sortie", type=Path, required=True)
    p.add_argument("--demande", type=Path, help="vérifie que le livre demandé est dans le catalogue")
    a = p.parse_args()
    fichiers = json.load(sys.stdin)
    livres = catalogue(fichiers)
    if a.demande:
        voulu = json.loads(a.demande.read_text("utf-8")).get("livre")
        if voulu and voulu not in {l["chemin"] for l in livres if l["classes"]}:
            raise SystemExit("Ce livre n'est plus dans les dossiers de livres, ou sa classe n'est pas claire.")
    a.sortie.write_text(json.dumps({"livres": livres}, ensure_ascii=False), "utf-8")
    avec = sum(bool(l["classes"]) for l in livres)
    print(f"{avec} livre(s) avec une classe, {len(livres_mega(f['Path'] for f in fichiers)) - avec} écarté(s)")
    a_revoir = [l["chemin"] for l in livres if not l["classes"] or not l["matieres"]]
    if a_revoir:
        print(f"::warning::{len(a_revoir)} livre(s) sans classe ou sans matière claire dans le nom.")
        # Les noms vont dans le résumé du lancement, visible du propriétaire, jamais dans le journal.
        if os.environ.get("GITHUB_STEP_SUMMARY") and not os.environ.get("TACHE"):
            with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as r:
                print("### Livres à renommer\nLe nom doit donner la matière et la classe, par exemple MA-5AS-C.pdf.\n",
                      *(f"- `{c}`" for c in a_revoir), sep="\n", file=r)
    for k in CLASSES:
        tailles = sorted((round(l["octets"] / 1e6, 1) for l in livres if k in l["classes"]), reverse=True)
        print(f"{k} : {len(tailles)} livre(s), {sum(tailles):.0f} Mo, tailles en Mo : {tailles}")
        for nom, series in (("communs", ["C", "D"]), ("série C", ["C"]), ("série D", ["D"])):
            siens = [l for l in livres if k in l["classes"] and l["series"] == series]
            par = {m: sum(m in l["matieres"] for l in siens) for m in MATIERES}
            par["matière inconnue"] = sum(not l["matieres"] for l in siens)
            print(f"  {nom} : {', '.join(f'{m} {n}' for m, n in par.items() if n) or 'aucun'}")


if __name__ == "__main__":
    main()
