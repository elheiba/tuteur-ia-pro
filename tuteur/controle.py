"""Contrôles automatiques d'un script de leçon : structure, langue, glossaire, calculs, LaTeX."""
import json
import re
import shutil
import subprocess
from pathlib import Path

from . import animation, chimie, illustration
from .calculs import CalculInvalide, echantillonner, verifier
from .chemins import LANGUES_ETUDIEES
from .tachkil import normaliser

RACINE = Path(__file__).resolve().parent.parent
EMOTIONS = ["calme", "enthousiaste", "insistante", "encourageante"]
VISUELS = ["titre", "equation", "courbe", "schema", "points", "animation", "illustration"]
ROLES = ["accroche", "definition", "idee", "developpement", "exemple", "resume", "conclusion"]
MOTS_MAX = 45
CALCULS = ["egalite", "approx", "solutions", "inequation", "derivee", "chimie"]

_t = {"type": "string"}
_n = {"type": "number"}


def _obj(props, requis=None):
    return {"type": "object", "properties": props, "required": requis or list(props)}


def _liste(items, **k):
    return {"type": "array", "items": items, **k}


SCHEMA = _obj({
    "titre": _t,
    "molecules": chimie.SCHEMA,
    "segments": _liste(_obj({
        "role": {"type": "string", "enum": ROLES},
        "parties": _liste(_obj({"langue": {"type": "string", "enum": ["fr", "ar", "en"]}, "texte": _t}), minItems=1),
        "emotion": {"type": "string", "enum": EMOTIONS},
        "visuel": _obj({
            "type": {"type": "string", "enum": VISUELS},
            "titre": _t,
            "lignes": _liste(_t),
            "expression": _t, "xmin": _n, "xmax": _n,
            "noeuds": _liste(_t),
            "liens": _liste(_obj({"de": {"type": "integer"}, "vers": {"type": "integer"}, "texte": _t})),
            "animation": animation.SCHEMA,
            "objets": illustration.SCHEMA,
        }, ["type", "titre"]),
        "calculs": _liste(_obj({
            "type": {"type": "string", "enum": CALCULS},
            "expression": _t, "attendu": _t, "variable": _t, "solutions": _liste(_t),
        }, ["type", "expression"])),
    }), minItems=4, maxItems=24),
}, ["titre", "segments"])

ARABE = re.compile(r"[\u0600-\u06FF]")
SIGNES = re.compile(r"[0-9٠-٩=+*/^_{}\\<>$²³√×÷]")
# Mots qui, seuls au milieu de l'arabe, sont trop courts pour être bien prononcés.
NOMBRES = set("zéro un une deux trois quatre cinq six sept huit neuf dix onze douze vingt trente cent mille plus moins sur et".split())
LECTURE = set("égale égal inférieur supérieur strictement ou carré cube zéro delta quarante cinquante soixante l infini ouvert fermé "
              "intervalle union racine de treize quatorze quinze seize".split())
PREFIXES = r"(?:[وف]?(?:[بكل]?ال|لل|[بكل])?)"


def charger_glossaire():
    return json.loads((RACINE / "programme" / "glossaire.json").read_text("utf-8"))["termes"]


_DISCRIMINANT = re.compile(r"(?i)\b(?:(du|au|un|le|ce)\s+)?discriminant(s?)\b(?:\s*\(?\s*(delta\b|Δ|\$\\Delta\$)\s*\)?)?")


def vocabulaire(objet):
    """En classe on dit « delta », jamais « discriminant » : remplace le mot dans tous les textes."""
    if isinstance(objet, dict):
        return {k: vocabulaire(v) for k, v in objet.items()}
    if isinstance(objet, list):
        return [vocabulaire(v) for v in objet]
    if not isinstance(objet, str):
        return objet

    def mot(m):
        article = (m[1] or "").lower()
        nom = m[3] or "delta" + m[2]
        texte = {"du": "de ", "au": "à ", "un": "un "}.get(article, "") + nom
        return texte[0].upper() + texte[1:] if m[0][0].isupper() else texte
    return _DISCRIMINANT.sub(mot, objet)


def termes_traduits(texte, glossaire):
    """Termes techniques dits en arabe alors que le glossaire impose le français."""
    texte = normaliser(texte)
    trouves = []
    for t in glossaire:
        for mot in t["interdits"]:
            if re.search(rf"(?<!\w){PREFIXES}{re.escape(normaliser(mot))}(?!\w)", texte):
                trouves.append((mot, t["fr"]))
    return trouves


def _type_ok(valeur, schema, chemin, err):
    genre = schema["type"]
    attendu = {"object": dict, "array": list, "string": str, "integer": int, "number": (int, float)}[genre]
    if not isinstance(valeur, attendu) or isinstance(valeur, bool):
        err.append(f"{chemin} : {genre} attendu")
    elif genre == "object":
        for k in schema["required"]:
            if k not in valeur:
                err.append(f"{chemin} : champ « {k} » manquant")
        for k, v in valeur.items():
            if k in schema["properties"]:
                _type_ok(v, schema["properties"][k], f"{chemin}.{k}", err)
    elif genre == "array":
        if len(valeur) < schema.get("minItems", 0):
            err.append(f"{chemin} : pas assez d'éléments")
        if len(valeur) > schema.get("maxItems", 999):
            err.append(f"{chemin} : trop d'éléments")
        for i, v in enumerate(valeur, 1):
            _type_ok(v, schema["items"], f"{chemin}[{i}]", err)
    elif "enum" in schema and valeur not in schema["enum"]:
        err.append(f"{chemin} : valeur « {valeur} » refusée")


def _latex(lignes):
    """Compile le LaTeX avec KaTeX, comme le fera la vidéo."""
    if not lignes:
        return []
    if not shutil.which("node") or not (RACINE / "remotion/node_modules/katex").exists():
        raise RuntimeError("KaTeX absent : lance « npm ci » dans remotion/")
    r = subprocess.run(["node", "verifier-latex.mjs"], cwd=RACINE / "remotion",
                       input=json.dumps([l for _, l in lignes]), text=True, capture_output=True, check=True)
    return [f"segment {lignes[e['i']][0]} : LaTeX invalide ({e['erreur']})" for e in json.loads(r.stdout)]


def progression(segments):
    """Une idée à la fois : annoncée, développée, résumée, avant de passer à la suivante."""
    err, etat, idees, definitions = [], "debut", 0, 0
    for i, s in enumerate(segments, 1):
        role, ici = s["role"], f"segment {i}"
        if role == "accroche" and i > 1:
            err.append(f"{ici} : l'accroche est réservée au premier segment")
        elif role == "definition":
            if etat != "debut":
                err.append(f"{ici} : la définition vient au début, avant la première idée")
            definitions += 1
            if s.get("visuel", {}).get("type") not in ("illustration", "animation"):
                err.append(f"{ici} : la définition est montrée par une « illustration » ou une « animation » de son exemple")
        elif role == "idee":
            if etat in ("idee", "developpee"):
                err.append(f"{ici} : résume l'idée {idees} (segment « resume ») avant d'annoncer la suivante")
            idees, etat = idees + 1, "idee"
        elif role in ("developpement", "exemple"):
            if etat not in ("idee", "developpee"):
                err.append(f"{ici} : « {role} » doit suivre l'annonce d'une idée (segment « idee »)")
            etat = "developpee"
        elif role == "resume":
            if etat != "developpee":
                err.append(f"{ici} : un résumé vient après le développement d'une idée")
            etat = "resumee"
        elif role == "conclusion" and (i < len(segments) or etat != "resumee"):
            err.append(f"{ici} : la conclusion est le dernier segment, après le résumé de la dernière idée")
        mots = sum(len(p["texte"].split()) for p in s["parties"])
        if mots > MOTS_MAX:
            err.append(f"{ici} : {mots} mots, trop long pour un élève ; {MOTS_MAX} au plus, coupe ou simplifie")
    if segments[-1]["role"] != "conclusion":
        err.append("la leçon finit par un segment « conclusion »")
    if definitions > 2:
        err.append("une définition tient en deux segments au plus")
    if not 1 <= idees <= 3:
        err.append(f"{idees} idées : garde de une à trois idées, les plus importantes")
    if not any(s["role"] == "exemple" for s in segments):
        err.append("il manque un exemple résolu (segment « exemple »)")
    return err


def controler(lecon, mode, nouvelle=False, matiere=""):
    """Renvoie (erreurs bloquantes, points à relire à la main)."""
    err, relire = [], []
    segments = lecon.get("segments") if isinstance(lecon, dict) else None
    # Les leçons écrites avant cette règle n'ont pas de rôles : elles restent utilisables.
    ancienne = isinstance(segments, list) and all(isinstance(s, dict) and "role" not in s for s in segments)
    if ancienne and not nouvelle:
        lecon = {**lecon, "segments": [{**s, "role": "developpement"} for s in segments]}
    _type_ok(lecon, SCHEMA, "leçon", err)
    if err:
        return err, relire
    if nouvelle or not ancienne:
        err += progression(lecon["segments"])
    if nouvelle:
        for f in chimie.sans_nom(lecon, matiere in chimie.SCIENCES):
            err.append(f"leçon : ajoute « {f} » à « molecules », avec son nom en français")
    # Le glossaire est scientifique : en leçon de langue, ses mots arabes sont des mots courants.
    glossaire = [] if matiere in LANGUES_ETUDIEES else charger_glossaire()
    latex, arabe_vu, animations = [], False, 0
    for i, s in enumerate(lecon["segments"], 1):
        ici = f"segment {i}"
        for p in s["parties"]:
            texte = p["texte"]
            if not texte.strip():
                err.append(f"{ici} : texte vide")
            if SIGNES.search(texte):
                err.append(f"{ici} : chiffre ou symbole dans le texte lu, écris-le en toutes lettres : « {texte} »")
            if p["langue"] != "ar" and ARABE.search(texte):
                err.append(f"{ici} : arabe dans une partie « {p['langue']} »")
            mots = re.findall(r"\w+", texte.lower())
            if nouvelle and mode == "arabe" and p["langue"] == "fr" and mots and all(m in NOMBRES or len(m) == 1 for m in mots):
                err.append(f"{ici} : « {texte} » est trop court pour la voix ; dis toute l'expression en français, "
                           "par exemple « x égale trois », « le nombre trois » ou « le signe de a » ; pour une espèce chimique, son nom : « les ions hydroxyde »")
            if nouvelle and p["langue"] == "en" and matiere != "anglais":
                err.append(f"{ici} : une partie « en » est réservée à la matière anglais")
            if p["langue"] == "ar":
                arabe_vu = True
                if mode == "francais":
                    err.append(f"{ici} : le mode français ne doit pas contenir d'arabe")
                if re.search(r"[A-Za-zÀ-ÿ]", texte):
                    err.append(f"{ici} : mot latin dans une partie arabe, mets-le dans une partie « fr » : « {texte} »")
                for mot, fr in termes_traduits(texte, glossaire):
                    # Une leçon déjà acceptée reste utilisable quand le glossaire s'allonge.
                    (err if nouvelle else relire).append(f"{ici} : « {mot} » doit être dit en français : « {fr} »")
        if nouvelle and mode == "arabe":
            arabe = sum(len(p["texte"].split()) for p in s["parties"] if p["langue"] == "ar")
            autres = [m for p in s["parties"] if p["langue"] != "ar" for m in re.findall(r"\w+", p["texte"].lower())]
            # La lecture d'une expression (« x carré moins six inférieur à zéro ») ne compte pas.
            autres = sum(len(m) > 1 and m not in NOMBRES | LECTURE for m in autres)
            if autres > 2.4 * arabe:
                err.append(f"{ici} : trop de français, {autres} mots pour {arabe} en arabe ; explique en arabe, garde en français "
                           "seulement les termes et la lecture des expressions")
        v = s["visuel"]
        if nouvelle and v["type"] != "equation" and any("^" in m for l in v.get("lignes", []) for m in l.split("$")[::2]):
            err.append(f"{ici} : puissance hors d'une formule, écris-la entre deux signes dollar : $10^{{-3}}$")
        if v["type"] in ("equation", "points") and not v.get("lignes"):
            err.append(f"{ici} : visuel « {v['type']} » sans lignes")
        if v["type"] == "equation":
            for l in v.get("lignes", []):
                if ARABE.search(l):
                    err.append(f"{ici} : arabe dans une équation")
                latex.append((i, l))
            if any(re.search(r"\d", l) for l in v.get("lignes", [])) and not s.get("calculs"):
                relire.append(f"{ici} : équation affichée sans calcul vérifié")
        if v["type"] == "courbe":
            try:
                echantillonner(v.get("expression", ""), v.get("xmin", -5), v.get("xmax", 5), 21)
            except (CalculInvalide, ArithmeticError, TypeError) as e:
                err.append(f"{ici} : courbe refusée ({e})")
        if v["type"] == "schema":
            nb = len(v.get("noeuds", []))
            if not 2 <= nb <= 6:
                err.append(f"{ici} : un schéma contient de deux à six éléments")
            for l in v.get("liens", []):
                if not (0 <= l["de"] < nb and 0 <= l["vers"] < nb):
                    err.append(f"{ici} : lien vers un élément inexistant (numérotation à partir de zéro)")
        if v["type"] == "animation":
            animations += 1
            try:
                if "animation" not in v:
                    raise CalculInvalide("visuel « animation » sans champ animation")
                animation.preparer(v["animation"])
            except (CalculInvalide, ArithmeticError, TypeError) as e:
                err.append(f"{ici} : {e}")
            if not 1 <= len(v.get("lignes", [])) <= 4:
                err.append(f"{ici} : une animation est accompagnée de une à quatre lignes de texte")
        if v["type"] == "illustration":
            err += [f"{ici} : {e}" for e in illustration.controler(v.get("objets", []))]
            if len(v.get("lignes", [])) > 2:
                err.append(f"{ici} : une illustration est accompagnée de deux lignes au plus")
        if nouvelle and s["role"] == "accroche" and v["type"] == "titre":
            err.append(f"{ici} : montre ce que la voix raconte, avec un visuel « illustration »")
        if v["type"] in ("animation", "points", "illustration"):
            for l in v.get("lignes", []):
                morceaux = l.split("$")
                if len(morceaux) % 2 == 0:
                    err.append(f"{ici} : signe dollar non fermé")
                latex += [(i, m) for m in morceaux[1::2]]
        for c in s.get("calculs", []):
            try:
                verifier(c)
            except (CalculInvalide, ArithmeticError, TypeError, NotImplementedError) as e:
                err.append(f"{ici} : {e}")
    if animations > 3:
        err.append("trois animations au plus par leçon : garde les plus utiles")
    if mode == "arabe" and not arabe_vu:
        err.append("le mode arabe demande une explication en arabe standard")
    return err + _latex(latex), relire
