"""Choisit les livres d'une classe sur MEGA, puis y trouve les pages d'un sujet, même scannées."""
import argparse
import hashlib
import json
import math
import os
import re
import subprocess
import sys
import tempfile
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .chemins import CLASSES, LANGUES_ETUDIEES, MATIERES
from .tachkil import normaliser as normaliser_arabe

MAX_PAGES = 16
COURANTS = re.compile(r"(?<!\w)(?:le|la|les|de|des|est|une|the|and|is|of|في|من|على|هذا|التي)(?!\w)")


# Mots ou codes qui signalent la matière : « MA-5AS-M.pdf » est un livre de maths de 5ème année.
INDICES = {
    "maths": r"math|(?<!\w)ma(?!\w)|رياضيات",
    "physique": r"phy|(?<!\w)(?:pc|ph)(?!\w)|فيزياء",
    "chimie": r"s?chim|(?<!\w)(?:pc|ch|s?chi)(?!\w)|كيمياء",
    "sciences-naturelles": r"scien|svt|(?<!\w)sn(?!\w)|biolo|natur|العلوم|علوم",
    "francais": r"franc|(?<!\w)fr(?!\w)|فرنسي",
    "anglais": r"anglai|englis|(?<!\w)(?:an|ang|en)(?!\w)|انجليزي",
}
COMMUNES = ("francais", "anglais", "chimie")  # même livre pour toutes les séries ; ailleurs, chaque série a son programme
CLASSE_ARABE = {"5": "خامس", "6": "سادس", "7": "سابع"}


def simplifier(texte):
    texte = normaliser_arabe(unicodedata.normalize("NFKC", texte)).lower().replace("œ", "oe")
    texte = unicodedata.normalize("NFD", texte)
    return " ".join("".join(c for c in texte if not unicodedata.combining(c)).split())


def _mots(texte):
    return simplifier(re.sub(r"[_./-]", " ", texte))


def livres_mega(chemins):
    """PDF rangés sous un dossier « livres », « ressources » ou « lycee », où qu'il soit sur MEGA."""
    racines = re.compile(r"livres?|ressources?|lycee")
    return [c for c in chemins if c.lower().endswith(".pdf")
            and any(racines.fullmatch(_mots(d)) for d in c.split("/")[:-1])]


def classes_du_livre(chemin):
    """Classe d'un livre, comme {"5"}. Le nom du fichier doit la donner : « MA-5AS-C.pdf ».

    Ensemble vide si elle manque, s'il y en a plusieurs, ou si le dossier en dit une autre : on ne devine pas."""
    def classes(texte):
        texte = _mots(texte)
        trouvees = set(re.findall(r"(?<![a-z0-9])([567])\s*(?:e|eme|em|ieme|as|c|d)(?![a-z0-9])", texte))
        return trouvees | {n for n, mot in CLASSE_ARABE.items() if mot in texte}

    dossiers, _, fichier = chemin.rpartition("/")
    nom, dossier = classes(fichier), classes(dossiers)
    return nom if len(nom) == 1 and (not dossier or nom <= dossier) else set()


def matieres_du_livre(chemin):
    """Matières d'un livre. « Maths en français.pdf » est un livre de maths. Vide si le nom ne la dit pas : on ne devine pas."""
    trouvees = [m for m, motif in INDICES.items() if re.search(motif, _mots(chemin))]
    return [m for m in trouvees if m not in LANGUES_ETUDIEES] or trouvees


def series_du_livre(chemin):
    """Séries d'un livre : le dossier « Serie C », sinon le nom « MA-5AS-C.pdf ». Sans indice, le livre est commun."""
    def series(texte, motif):
        return {s for m in re.findall(motif, _mots(texte)) for s in m.upper() if s in "CD"}

    dossiers, _, fichier = chemin.rpartition("/")
    en_clair = r"(?<![a-z0-9])series?\s*(c\s*(?:et\s*)?d|c|d)(?![a-z0-9])"
    code = r"(?<![a-z0-9])[567]\s*(?:eme|em|ieme|e|as)?\s*(c\s*(?:et\s*)?d|c|d)(?![a-z0-9])"
    return sorted(series(dossiers, en_clair) or series(fichier, en_clair) or series(fichier, code)) or ["C", "D"]


def choisir(chemins, classe, matiere, serie=""):
    """Livres de la classe pour la matière, jamais ceux d'une autre série."""
    de_classe = [c for c in livres_mega(chemins) if classe[0] in classes_du_livre(c)
                 and (not serie or serie in series_du_livre(c))]
    trouves = [c for c in de_classe if matiere in matieres_du_livre(c)]
    if serie:
        propres = [c for c in trouves if series_du_livre(c) == [serie]]
        communs = [c for c in trouves if c not in propres]
        # Un livre de maths sans série ne sert que si la série n'a pas le sien.
        return (communs or propres) if matiere in COMMUNES else (propres or communs)
    return trouves


def _commande(*args):
    r = subprocess.run(args, capture_output=True, env={**os.environ, "OMP_THREAD_LIMIT": "1"})
    if r.returncode:
        raise RuntimeError(f"{args[0]} a échoué")
    return r.stdout


def image(pdf, page, dpi=110):
    """Image JPEG d'une page : Gemini voit ainsi les formules et les figures."""
    return _commande("pdftoppm", "-jpeg", "-r", str(dpi), "-f", str(page), "-l", str(page), str(pdf))


def _ocr(pdf, page):
    with tempfile.NamedTemporaryFile(suffix=".jpg") as f:
        f.write(image(pdf, page, 170))
        f.flush()
        return _commande("tesseract", f.name, "-", "-l", "fra+ara", "--psm", "3").decode("utf-8", "ignore")


def lire_pdf(pdf):
    """Texte de chaque page. Les pages scannées ou au texte illisible passent par la reconnaissance."""
    pages = _commande("pdftotext", "-layout", str(pdf), "-").decode("utf-8", "ignore").split("\f")[:-1]
    if not pages:
        raise RuntimeError("PDF sans page")
    mots_courants = len(COURANTS.findall(simplifier(" ".join(pages))))
    texte_fiable = mots_courants > 2 * len(pages)
    a_lire = [i for i, t in enumerate(pages) if not texte_fiable or len(t.split()) < 8]
    if a_lire:
        print(f"Reconnaissance de {len(a_lire)} page(s) scannée(s), une seule fois par livre", flush=True)
        with ThreadPoolExecutor(os.cpu_count()) as pool:
            for i, t in zip(a_lire, pool.map(lambda n: _ocr(pdf, n + 1), a_lire)):
                pages[i] = t
    return pages


def charger(dossier, index):
    """Liste (pdf, textes des pages). Les textes sont gardés dans index/ pour les prochains lancements."""
    index.mkdir(parents=True, exist_ok=True)
    tous = sorted(p for p in dossier.rglob("*") if p.suffix.lower() == ".pdf")
    if not tous:
        raise SystemExit("Aucun livre PDF pour cette classe et cette matière.")
    livres = []
    for pdf in tous:
        with pdf.open("rb") as f:
            fiche = index / f"{hashlib.file_digest(f, 'sha256').hexdigest()[:20]}.json"
        if not fiche.exists():
            try:
                fiche.write_text(json.dumps(lire_pdf(pdf), ensure_ascii=False), "utf-8")
            except RuntimeError as e:
                print(f"Un livre est illisible et ignoré ({e})", flush=True)
                continue
        livres.append((pdf, json.loads(fiche.read_text("utf-8"))))
    if not livres:
        raise SystemExit("Aucun des livres n'est lisible.")
    print(f"{len(livres)} livre(s), {sum(len(p) for _, p in livres)} pages", flush=True)
    return livres


def chercher(livres, mots):
    """Pages les plus liées aux mots-clés, dans l'ordre du livre : [(pdf, numéro de page)]."""
    textes = [[simplifier(t) for t in pages] for _, pages in livres]
    total = sum(map(len, textes))
    scores = [[0.0] * len(t) for t in textes]
    for mot in {simplifier(m) for m in mots} - {""}:
        prefixe = r"(?:[وف]?(?:[بكل]?ال|لل|[بكل])?)" if re.search(r"[\u0600-\u06FF]", mot) else ""
        motif = re.compile(rf"(?<!\w){prefixe}{re.escape(mot)}(?:s|x)?(?!\w)")
        trouves = [[min(5, len(motif.findall(t))) for t in livre] for livre in textes]
        df = sum(1 for livre in trouves for n in livre if n)
        if df:
            poids = math.log(1 + total / df)
            for s, livre in zip(scores, trouves):
                for i, n in enumerate(livre):
                    s[i] += n * poids
    candidats = []
    for k, s in enumerate(scores):
        for i, v in enumerate(s):
            # Une page compte plus si ses voisines parlent aussi du sujet : c'est le chapitre.
            voisin = sum(s[j] for j in (i - 1, i + 1) if 0 <= j < len(s))
            if v or voisin:
                candidats.append((v + voisin / 2, k, i))
    candidats.sort(key=lambda c: (-c[0], c[1], c[2]))
    return [(livres[k][0], i + 1) for k, i in sorted((k, i) for _, k, i in candidats[:MAX_PAGES])]


if __name__ == "__main__":
    # Lit la liste des fichiers de MEGA et renvoie les livres à télécharger.
    p = argparse.ArgumentParser()
    p.add_argument("--classe", choices=CLASSES, required=True)
    p.add_argument("--matiere", choices=MATIERES, required=True)
    p.add_argument("--serie", choices=["", "C", "D"], default="")
    a = p.parse_args()
    liste = sys.stdin.read().splitlines()
    livres = choisir(liste, a.classe, a.matiere, a.serie)
    if not livres:
        Path("raison.txt").write_text("livre", "utf-8")  # inutile de réessayer tant que le livre manque
        vus = livres_mega(liste)
        print(f"Aucun livre de {a.matiere} trouvé pour la {a.classe}. {len(vus)} PDF vus dans les dossiers de livres :",
              *sorted(vus)[:40], sep="\n  ", file=sys.stderr)
        sys.exit("Le nom de chaque livre donne la matière et la classe : par exemple ANG-5AS.pdf dans « lycee », "
                 "ou MA-5AS-C.pdf dans « lycee/Serie C ».")
    print("\n".join(livres))
