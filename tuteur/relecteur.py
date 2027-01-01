"""Contrôleur : relit le script avant la vidéo, comme un second professeur, puis vérifie les calculs par le code."""
import json

from .calculs import CalculFaux, CalculInvalide, verifier
from .controle import CALCULS, RACINE

GENRES = ["faux", "hors_sujet", "source", "logique", "terme", "ecran", "clarte"]
GRAVES = {"faux", "hors_sujet", "source"}  # jamais de vidéo avec un de ces défauts
RELECTURES = 3
# Questions posées une par une : même un modèle simple doit chercher la preuve de chaque point.
GRILLE = {
    "question": "logique",  # la question du début est claire et concrète
    "definition": "logique",  # le terme de la question est défini simplement, avec un exemple, avant la première idée
    "sens": "logique",  # ce que l'on cherche est expliqué avant la première règle
    "cas": "logique",  # tous les cas de chaque règle sont dits
    "etapes": "logique",  # chaque étape des exemples est justifiée à voix haute
    "resultats": "ecran",  # chaque résultat final est dit en entier par la voix
    "illustration": "ecran",  # les images du début et de la définition montrent des choses précises, liées à ce que dit la voix
    "resume": "logique",  # la fin répond à la question et résume l'explication
}
_t, _n = {"type": "string"}, {"type": "integer"}


def _liste(props, requis):
    return {"type": "array", "items": {"type": "object", "properties": props, "required": requis}}


SCHEMA = {"type": "object", "required": ["pages", "grille", "calculs", "defauts"], "properties": {
    "pages": _liste({"page": _n, "utile": {"type": "boolean"}}, ["page", "utile"]),
    "grille": _liste({"point": {"type": "string", "enum": list(GRILLE)}, "preuve": _t, "respecte": {"type": "boolean"},
                      "segment": _n, "correction": _t}, ["point", "preuve", "respecte", "segment", "correction"]),
    "calculs": _liste({"segment": _n, "type": {"type": "string", "enum": CALCULS}, "expression": _t, "attendu": _t,
                       "variable": _t, "solutions": {"type": "array", "items": _t}}, ["segment", "type", "expression"]),
    "defauts": _liste({"segment": _n, "genre": {"type": "string", "enum": GENRES}, "probleme": _t, "correction": _t},
                      ["segment", "genre", "probleme", "correction"]),
}}


def juger(avis, lecon):
    """Avis du relecteur -> (défauts, nombre de calculs confirmés). Le code tranche pour les calculs."""
    n = len(lecon["segments"])
    defauts, confirmes = [], 0
    for d in avis.get("defauts", []):
        if d.get("genre") in GENRES and str(d.get("probleme", "")).strip() and isinstance(d.get("segment"), int):
            defauts.append({**d, "segment": d["segment"] if 0 <= d["segment"] <= n else 0})
    for g in avis.get("grille", []):
        if g.get("point") in GRILLE and g.get("respecte") is False:
            s = g.get("segment")
            defauts.append({"segment": s if isinstance(s, int) and 0 <= s <= n else 0, "genre": GRILLE[g["point"]],
                            "probleme": f"point « {g['point']} » non respecté. {g.get('preuve', '')}",
                            "correction": g.get("correction", "")})
    for c in avis.get("calculs", []):
        try:
            verifier(c)
            confirmes += 1
        except CalculFaux as e:
            defauts.append({"segment": c.get("segment", 0), "genre": "faux", "probleme": str(e),
                            "correction": "refais ce calcul, puis corrige la voix, l'écran et « calculs »"})
        except (CalculInvalide, ArithmeticError, TypeError, NotImplementedError, KeyError, AttributeError):
            pass  # mal recopié ou impossible à vérifier par le code : ce n'est pas une preuve d'erreur
    pages = avis.get("pages", [])
    if pages and not any(p.get("utile") for p in pages):
        defauts.append({"segment": 0, "genre": "hors_sujet", "probleme": "aucune page du livre n'a de lien avec la question",
                        "correction": "réponds à la question à partir des notions du programme"})
    return defauts, confirmes


def phrase(d):
    lieu = f"segment {d['segment']}" if d["segment"] else "leçon"
    return f"{lieu} ({d['genre']}) : {d['probleme']} Correction proposée : {d.get('correction', '')}"


def relire(client, lecon, question, images, precedents=()):
    """Une relecture. Renvoie la liste des défauts."""
    from .gemini import appeler, utilise
    # Seulement ce que l'élève entend et voit.
    script = json.dumps({"titre": lecon["titre"], "matiere": lecon.get("matiere", ""), "molecules": lecon.get("molecules", []), "segments": [
        {"numero": i, **{k: s[k] for k in ("role", "parties", "visuel", "calculs") if k in s}}
        for i, s in enumerate(lecon["segments"], 1)]}, ensure_ascii=False)
    demande = f"# Question de l'élève\n{question}\n\n# Script à relire\n{script}"
    if precedents:
        demande += ("\n\n# Défauts signalés à la relecture précédente\nVérifie qu'ils sont corrigés. "
                    "Si l'un d'eux n'en était pas un, ne le signale plus.\n- " + "\n- ".join(map(phrase, precedents)))
    consigne = (RACINE / "programme" / "relecteur.md").read_text("utf-8")
    # Un autre modèle que l'auteur, si possible : il voit mieux ses erreurs, et chaque modèle a son propre quota.
    avis = json.loads(appeler(client, [*images, demande], consigne, SCHEMA, "relecture", eviter=utilise.get("leçon")))
    defauts, confirmes = juger(avis if isinstance(avis, dict) else {}, lecon)
    utiles = sum(bool(p.get("utile")) for p in avis.get("pages", [])) if isinstance(avis, dict) else 0
    print(f"Relecture : {len(defauts)} défaut(s), dont {sum(d['genre'] in GRAVES for d in defauts)} grave(s) ; "
          f"{confirmes} calcul(s) confirmé(s) par le code ; {utiles} page(s) liée(s) à la question", flush=True)
    return defauts
