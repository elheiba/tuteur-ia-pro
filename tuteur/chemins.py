"""Transforme un sujet libre en dossier de travail : « Équation du 2nd degré » -> Equation_du_2nd_degre."""
import hashlib
import re
import unicodedata
from pathlib import Path

CLASSES = {"5eme": "5ème année", "6eme": "6ème année", "7eme": "7ème année"}
DOSSIERS = {"maths": "Math", "physique": "Physique", "chimie": "Chimie",
            "sciences-naturelles": "Sciences_naturelles", "francais": "Francais", "anglais": "Anglais"}
RACINE = Path(__file__).resolve().parent.parent
MATIERES = {"maths": "mathématiques", "physique": "physique", "chimie": "chimie",
            "sciences-naturelles": "sciences naturelles", "francais": "français", "anglais": "anglais"}
LANGUES_ETUDIEES = ("francais", "anglais")


def nom_dossier(sujet):
    sujet = " ".join(sujet.split())
    if re.fullmatch(r"[A-Z0-9][a-z0-9_]{1,74}", sujet):
        return sujet  # déjà un nom de dossier, copié depuis relecture.md
    if not 2 <= len(sujet) <= 150:
        raise SystemExit("Écris un sujet de 2 à 150 caractères, par exemple : barycentre")
    ascii_ = unicodedata.normalize("NFKD", sujet.lower().replace("œ", "oe")).encode("ascii", "ignore").decode()
    nom = re.sub(r"[^a-z0-9]+", "_", ascii_).strip("_")[:60].strip("_").capitalize()
    # Sujet en arabe, ou coupé : une empreinte évite de confondre deux sujets.
    if len(nom) < 2 or len(ascii_) > 60 or re.search(r"[\u0600-\u06FF]", sujet):
        nom = f"{nom or 'Sujet'}_{hashlib.sha256(sujet.encode()).hexdigest()[:8]}"
    return nom


def dossier_mega(matiere, classe, chapitre, titre, mode):
    """Dossier de travail d'une leçon. La vidéo va à côté, dans le dossier du chapitre :
    Math_5eme_as/Barycentre/Titre_arabe.mp4 (as : année scolaire)."""
    return (f"tuteur-ia/{DOSSIERS[matiere]}_{classe}_as/{nom_dossier(chapitre)}/fichiers/"
            f"{nom_dossier(titre)}_{mode}")


def titre_libre(matiere, classe, chapitre, titre, mode, existants):
    """Titre encore inutilisé : Titre, puis Titre_2, Titre_3… « existants » liste les chemins présents dans tuteur-ia/."""
    pris = {c.strip().rstrip("/").lower() for c in existants}
    base = nom_dossier(titre)
    numero, nom = 1, base
    while True:
        dossier = dossier_mega(matiere, classe, chapitre, nom, mode).removeprefix("tuteur-ia/").lower()
        video = dossier.replace("/fichiers/", "/")
        if not pris & {dossier, f"{video}.mp4", f"{video}_essai.mp4"}:
            return nom
        numero += 1
        nom = f"{base}_{numero}"
