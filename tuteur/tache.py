"""La demande à traiter : saisie à la main, ou prise dans l'application avec un simple numéro de tâche.

La question n'apparaît jamais dans les journaux : elle passe par demande.json, pas par des variables."""
import argparse
import hashlib
import json
import os
import re
import time
import urllib.error
import urllib.request
from pathlib import Path

from .chemins import CLASSES, MATIERES, dossier_mega

DEMANDE = Path("demande.json")
SERIES = ("", "C", "D")
LANGUES = ("arabe", "francais")
MAXI = {"pdf": 24_000_000, "video": 24_000_000, "vignette": 60_000}  # limites de l'application
PARTIE = 24_000_000  # un livre plus lourd part en plusieurs parties
DOSSIER = re.compile(r"tuteur-ia/[A-Za-z0-9_]+/[A-Za-z0-9_]+/fichiers/[A-Za-z0-9_]+")


def appeler(methode, chemin, corps=None, entetes=None):
    """Appelle le Worker. Renvoie (code, réponse)."""
    url, jeton = os.environ.get("APP_URL", "").rstrip("/"), os.environ.get("ATELIER_TOKEN", "")
    if not url.startswith("https://") or not jeton:
        raise SystemExit("Il manque la variable APP_URL (https) ou le secret ATELIER_TOKEN.")
    if isinstance(corps, dict):
        corps, entetes = json.dumps(corps, ensure_ascii=False).encode(), {"Content-Type": "application/json"}
    requete = urllib.request.Request(f"{url}/atelier/taches/{chemin}", data=corps, method=methode, headers={
        "Authorization": f"Bearer {jeton}", "User-Agent": "atelier", **(entetes or {})})
    for essai in (1, 2, 3):
        try:
            with urllib.request.urlopen(requete, timeout=120) as r:
                texte = r.read()
                return r.status, json.loads(texte) if texte.strip() else {}
        except urllib.error.HTTPError as e:
            if e.code < 500 or essai == 3:
                return e.code, {}
        except (urllib.error.URLError, TimeoutError):
            if essai == 3:
                raise SystemExit("L'application ne répond pas.") from None
        time.sleep(5 * essai)


def _verifier(code):
    if code == 409:
        raise SystemExit("Tâche finie ou reprise ailleurs : arrêt.")
    if code == 503:
        raise SystemExit("ATELIER_TOKEN manque dans Cloudflare, ou il a moins de 24 caractères.")
    if code == 401:
        raise SystemExit("ATELIER_TOKEN n'est pas le même sur GitHub et sur Cloudflare.")
    if not 200 <= code < 300:
        raise SystemExit(f"L'application a répondu {code}.")


def controler(d):
    """Les valeurs viennent d'Internet : seules les valeurs prévues passent."""
    sujet = " ".join(str(d.get("sujet") or "").split())
    if not 2 <= len(sujet) <= 300:
        raise SystemExit("Écris un sujet ou une question de 2 à 300 caractères.")
    propre = {"sujet": sujet, "classe": d.get("classe"), "matiere": d.get("matiere"), "langue": d.get("langue"),
              "serie": d.get("serie") or "", "dossier": d.get("dossier") or "", "kaggle": d.get("kaggle") is True}
    if d.get("fichiers") is not None:
        propre["fichiers"] = [g for g in ("pdf", "video") if g in d["fichiers"]]
    if (propre["classe"] not in CLASSES or propre["matiere"] not in MATIERES or propre["langue"] not in LANGUES
            or propre["serie"] not in SERIES):
        raise SystemExit("Demande refusée : classe, série, matière ou langue inconnue.")
    if propre["dossier"] and not DOSSIER.fullmatch(propre["dossier"]):
        raise SystemExit("Demande refusée : dossier invalide.")
    return propre


def prendre_livre(tache):
    """Étape 4-livres : le chemin d'un livre à transmettre, ou rien pour envoyer le catalogue."""
    if not re.fullmatch(r"[0-9a-f]{32}", tache):
        raise SystemExit("Numéro de tâche invalide.")
    code, recu = appeler("POST", f"{tache}/prendre", b"")
    _verifier(code)
    livre = recu.get("livre")
    if livre is not None and (not isinstance(livre, str) or not livre.lower().endswith(".pdf")
                              or ".." in livre.split("/") or livre.startswith("/") or "\n" in livre):
        raise SystemExit("Demande refusée : livre invalide.")
    return {"tache": tache, "livre": livre}


def prendre(env):
    tache, etape = env.get("TACHE", ""), env.get("ETAPE", "complet")
    if tache:
        if not re.fullmatch(r"[0-9a-f]{32}", tache):
            raise SystemExit("Numéro de tâche invalide.")
        code, recu = appeler("POST", f"{tache}/prendre", b"")
        _verifier(code)
        d = controler(recu)
        if etape != "complet" and not d["dossier"]:
            raise SystemExit("Reprise impossible : aucun dossier enregistré.")
        if etape == "3-fichiers" and not d.get("fichiers"):
            raise SystemExit("Aucun fichier demandé.")
    else:
        d = controler({"sujet": env.get("SUJET"), "classe": env.get("CLASSE"), "matiere": env.get("MATIERE"),
                       "langue": env.get("MODE"), "kaggle": True,
                       "serie": env.get("SERIE", "").replace("toutes", "")})
        if etape == "2-video":
            if d["sujet"].count("/") != 1:
                raise SystemExit("Pour l'étape 2-video, écris Chapitre/Titre, comme indiqué en haut de relecture.md.")
            d["dossier"] = dossier_mega(d["matiere"], d["classe"], *d["sujet"].split("/"), d["langue"])
    return {"tache": tache, **d}


def main():
    p = argparse.ArgumentParser()
    s = p.add_subparsers(dest="action", required=True)
    s.add_parser("prendre")
    s.add_parser("prendre-livre")
    a = s.add_parser("catalogue")
    a.add_argument("chemin", type=Path)
    a = s.add_parser("livre")
    a.add_argument("chemin", type=Path)
    a = s.add_parser("progres")
    a.add_argument("etape", choices=["script", "pdf", "voix", "animations", "montage", "depot"])
    a.add_argument("--minutes", type=int, default=60)
    a = s.add_parser("fichier")
    a.add_argument("genre", choices=list(MAXI))
    a.add_argument("chemin", type=Path)
    a = s.add_parser("resultat")
    a.add_argument("statut", choices=["prete", "refusee", "echec"])
    a.add_argument("--raison", default="")
    a.add_argument("--script", type=Path)
    a.add_argument("--props", type=Path)
    a = p.parse_args()
    if a.action == "prendre":
        DEMANDE.write_text(json.dumps(prendre(os.environ), ensure_ascii=False), "utf-8")
        print("Demande prête")
        return
    if a.action == "prendre-livre":
        DEMANDE.write_text(json.dumps(prendre_livre(os.environ.get("TACHE", "")), ensure_ascii=False), "utf-8")
        print("Demande prête")
        return
    # Le bilan d'un échec doit marcher même si demande.json n'a jamais été écrit.
    d = json.loads(DEMANDE.read_text("utf-8")) if DEMANDE.exists() else {}
    tache = d.get("tache") or os.environ.get("TACHE", "")
    if not tache:
        return
    if a.action == "progres":
        corps = {"etape": a.etape, "minutes": a.minutes, **({"dossier": d["dossier"]} if d.get("dossier") else {})}
        code, _ = appeler("POST", f"{tache}/progres", corps)
        _verifier(code)
    elif a.action == "fichier":
        octets = a.chemin.read_bytes()
        if not 0 < len(octets) <= MAXI[a.genre]:
            raise SystemExit(f"Fichier {a.genre} vide ou trop lourd : {len(octets)} octets.")
        type_ = {"pdf": "application/pdf", "video": "video/mp4", "vignette": "image/jpeg"}[a.genre]
        code, _ = appeler("PUT", f"{tache}/fichiers/{a.genre}", octets, {
            "Content-Type": type_, "X-Sha256": hashlib.sha256(octets).hexdigest()})
        _verifier(code)
        print(f"Fichier {a.genre} transmis : {len(octets) / 1e6:.1f} Mo")
    elif a.action == "catalogue":
        code, _ = appeler("POST", f"{tache}/catalogue", json.loads(a.chemin.read_text("utf-8")))
        _verifier(code)
        code, _ = appeler("POST", f"{tache}/resultat", {"statut": "prete"})
        _verifier(code)
        print("Catalogue envoyé")
    elif a.action == "livre":
        n = 0
        with a.chemin.open("rb") as f:
            while morceau := f.read(PARTIE):
                n += 1
                code, _ = appeler("PUT", f"{tache}/fichiers/partie-{n}", morceau, {
                    "Content-Type": "application/octet-stream", "X-Sha256": hashlib.sha256(morceau).hexdigest()})
                _verifier(code)
        if not n:
            raise SystemExit("Livre vide.")
        code, _ = appeler("POST", f"{tache}/resultat", {"statut": "prete", "parties": n})
        _verifier(code)
        print(f"Livre transmis en {n} partie(s)")
    else:
        corps = {"statut": a.statut}
        if a.statut == "prete" and a.script:  # sans script : l'application garde le titre et la durée qu'elle connaît
            lecon, props = json.loads(a.script.read_text("utf-8")), json.loads(a.props.read_text("utf-8"))
            corps |= {"titre": lecon["titre"], "chapitre": d["dossier"].split("/")[2].replace("_", " "),
                      "duree": round(sum(s["duree"] for s in props["segments"])), "modele": lecon.get("modele", "")}
        if a.raison:
            corps["raison"] = a.raison
        code, _ = appeler("POST", f"{tache}/resultat", corps)
        if code == 409 and a.statut != "prete":
            return  # déjà terminée
        _verifier(code)
        print("Résultat envoyé")


if __name__ == "__main__":
    main()
