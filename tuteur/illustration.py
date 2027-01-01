"""Illustrations animées : de petits dessins libres qui montrent ce que la voix raconte."""
import json
import subprocess

from .chemins import RACINE

MOUVEMENTS = ["pose", "glisse", "tombe", "monte", "tourne", "grandit", "balance"]
MARQUES = ["oui", "non", "question"]
SIGNES = ["+", "−", "×", "=", "≠", "<", ">", "≤", "≥", "→", "↔"]
OBJETS_MAX, NOMBRE_MAX = 5, 12
SCHEMA = {"type": "array", "items": {
    "type": "object",
    "properties": {
        "image": {"type": "string"}, "nombre": {"type": "integer"}, "texte": {"type": "string"},
        "mouvement": {"type": "string", "enum": MOUVEMENTS}, "marque": {"type": "string", "enum": MARQUES},
        "signe": {"type": "string", "enum": SIGNES},
    },
    "required": ["image", "texte", "mouvement"]}}


def dessins(images):
    """SVG de chaque emoji, ou None s'il n'est pas dans la collection."""
    if not images:
        return []
    r = subprocess.run(["node", "illustrations.mjs"], cwd=RACINE / "remotion", input=json.dumps(images),
                       text=True, capture_output=True, check=True)
    return json.loads(r.stdout)


def controler(objets):
    """Erreurs d'une illustration."""
    err = []
    if not 1 <= len(objets) <= OBJETS_MAX:
        err.append(f"une illustration contient de un à {OBJETS_MAX} objets")
    for o, svg in zip(objets, dessins([o["image"] for o in objets])):
        if svg is None:
            err.append(f"image « {o['image']} » absente de la collection : mets un seul emoji courant")
        if not 1 <= o.get("nombre", 1) <= NOMBRE_MAX:
            err.append(f"« nombre » va de 1 à {NOMBRE_MAX}")
        if len(o["texte"]) > 40:
            err.append(f"texte trop long sous une image, quarante caractères au plus : « {o['texte']} »")
    return err


def preparer(objets):
    """Ajoute à chaque objet son dessin, pour Remotion."""
    return [{**o, "svg": svg} for o, svg in zip(objets, dessins([o["image"] for o in objets]))]
