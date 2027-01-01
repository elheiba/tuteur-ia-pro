"""Tachkil : chaque mot arabe reçoit ses voyelles, pour que la voix ne change pas le sens."""
import argparse
import json
import re
import time
from pathlib import Path

from .chemins import RACINE

SIGNES = "\u064B-\u0652\u0670"
MOT = re.compile(rf"[\u0621-\u063A\u0641-\u064A\u0671{SIGNES}]+")
LETTRE = re.compile(rf"([^{SIGNES}])([{SIGNES}]*)")
ESSAIS = 8
DIACRITIQUES = re.compile(r"[\u064B-\u0652\u0670\u0640]")


def normaliser(t):
    t = DIACRITIQUES.sub("", t)
    return re.sub("[أإآ]", "ا", t)


def sans_tachkil(t):
    return re.sub(f"[{SIGNES}\u0640]", "", t).replace("\u0671", "ا")


def _lettres(t):
    """Le texte sans tachkil ; une hamza ajoutée ou retirée sur l'alif n'est pas un autre mot."""
    return " ".join(re.sub("[أإآ]", "ا", sans_tachkil(t)).split())


def _complet(mot, pause):
    """Vrai si chaque lettre qui se prononce porte son signe. Les voyelles longues n'en ont pas besoin."""
    l = LETTRE.findall(mot)
    for i, (lettre, signes) in enumerate(l):
        if signes or lettre in "اآإى\u0671" or (lettre in "وي" and i and l[i - 1][1]):
            continue
        if lettre == "ل" and i and (l[i - 1][0] in "ا\u0671" or l[i - 1][0] == "ل") and i < len(l) - 1:
            continue  # lam de l'article
        if i == len(l) - 1 and pause and i:
            continue  # à la pause, la dernière voyelle ne se prononce pas
        return False
    return True


def incomplets(texte):
    """Mots arabes auxquels il manque du tachkil."""
    return [m.group() for m in MOT.finditer(texte)
            if not _complet(m.group(), not texte[m.end():].strip() or texte[m.end()] in ".!?؟،,؛:")]


def _parties(lecon):
    return [p for s in lecon["segments"] for p in s["parties"] if p["langue"] == "ar"]


def vocaliser(client, lecon):
    """Complète le tachkil dans la leçon. Renvoie les points à relire à la main."""
    from .gemini import appeler, utilise
    parties = _parties(lecon)
    total = sum(len(MOT.findall(p["texte"])) for p in parties)
    for essai in range(ESSAIS):
        # Le français reste dans la phrase envoyée : il aide à choisir les voyelles de fin de mot.
        demandes = [(p, "".join(f"[[{q['texte']}]]" if q is p else f" {q['texte']} " for q in s["parties"]))
                    for s in lecon["segments"] for p in s["parties"] if p["langue"] == "ar" and incomplets(p["texte"])]
        if not demandes:
            break
        n = len(demandes)
        if essai > 2:
            if sum(len(incomplets(p["texte"])) for p in parties) <= total * .05:
                break
            time.sleep(45)  # le quota de la minute se libère : un meilleur modèle peut répondre
        schema = {"type": "object", "required": ["textes"], "properties": {"textes": {
            "type": "array", "minItems": n, "maxItems": n, "items": {"type": "string"}}}}
        liste = "\n".join(f"{i}. {d}" for i, (_, d) in enumerate(demandes, 1))
        recu = json.loads(appeler(client, liste, (RACINE / "programme" / "tachkil.md").read_text("utf-8"), schema, "tachkil",
                                  eviter=utilise.get("tachkil") if essai else None))
        recu = recu.get("textes", []) if isinstance(recu, dict) else []
        if len(recu) != n:
            continue
        for (p, _), t in zip(demandes, recu):
            t = str(t).replace("[[", "").replace("]]", "").strip()
            # Seuls les signes peuvent changer, et la nouvelle version doit être meilleure.
            if _lettres(t) == _lettres(p["texte"]) and len(incomplets(t)) < len(incomplets(p["texte"])):
                p["texte"] = t
    reste = [m for p in parties for m in incomplets(p["texte"])]
    print(f"Tachkil : {total - len(reste)} mots complets sur {total}", flush=True)
    if len(reste) > total * .05:
        raise SystemExit("Tachkil incomplet : la voix risquerait de changer le sens. Relance l'étape.")
    return [f"tachkil à compléter à la main : « {m} »" for m in reste]


def main():
    p = argparse.ArgumentParser(description="Complète une leçon déjà écrite, sans appeler Gemini si tout est prêt.")
    p.add_argument("--script", type=Path, required=True)
    a = p.parse_args()
    lecon = json.loads(a.script.read_text("utf-8"))
    if not any(incomplets(q["texte"]) for q in _parties(lecon)):
        print("Tachkil déjà complet")
        return
    from .gemini import ouvrir
    vocaliser(ouvrir(), lecon)
    a.script.write_text(json.dumps(lecon, ensure_ascii=False, indent=2), "utf-8")


if __name__ == "__main__":
    main()
