"""Animations Blender : le modèle choisit une scène et ses données, ce fichier calcule et contrôle les positions."""
import argparse
import hashlib
import json
import math
import re
from pathlib import Path

import sympy as sp

from .calculs import CalculInvalide, delai, lire

SCENES = ["balance", "mouvement", "molecule"]
IMAGES, FPS = 120, 15
ETIQUETTE = re.compile(r"^[A-Za-z][A-Za-z0-9']{0,3}$")
# Électrons de valence et nombre de liaisons d'un atome neutre.
ATOMES = {"H": (1, 1), "C": (4, 4), "N": (5, 3), "O": (6, 2), "F": (7, 1), "Cl": (7, 1), "Br": (7, 1), "I": (7, 1),
          "S": (6, 2)}

_t, _n, _i = {"type": "string"}, {"type": "number"}, {"type": "integer"}


def _obj(props, requis):
    return {"type": "object", "properties": props, "required": requis}


SCHEMA = _obj({
    "scene": {"type": "string", "enum": SCENES},
    "masses": {"type": "array", "items": _obj({"nom": _t, "coefficient": _n, "position": _n},
                                              ["nom", "coefficient", "position"])},
    "x": _t, "y": _t, "duree": _n,
    "atomes": {"type": "array", "items": _t},
    "liaisons": {"type": "array", "items": _obj({"de": _i, "vers": _i, "ordre": _i}, ["de", "vers", "ordre"])},
}, ["scene"])


def preparer(a):
    """Vérifie la demande et renvoie les nombres que Blender doit dessiner."""
    return {"balance": _balance, "mouvement": _mouvement, "molecule": _molecule}[a["scene"]](a)


def _balance(a):
    masses = a.get("masses", [])
    if not 2 <= len(masses) <= 4:
        raise CalculInvalide("animation balance : il faut de deux à quatre masses")
    if any(not 0 < m["coefficient"] <= 1000 for m in masses):
        raise CalculInvalide("animation balance : les coefficients doivent être positifs, sinon choisis un autre visuel")
    if any(not ETIQUETTE.match(m["nom"]) for m in masses) or len({m["nom"] for m in masses} | {"G"}) <= len(masses):
        raise CalculInvalide("animation balance : noms courts et différents, comme A et B ; G est réservé au barycentre")
    xs = [m["position"] for m in masses]
    etendue = max(xs) - min(xs)
    if len(set(xs)) < len(xs) or not 0 < etendue <= 1000:
        raise CalculInvalide("animation balance : positions toutes différentes, sur moins de mille unités")
    g = sum(m["coefficient"] * m["position"] for m in masses) / sum(m["coefficient"] for m in masses)
    return {"scene": "balance", "masses": masses, "g": g}


def _mouvement(a):
    duree = a.get("duree", 0)
    if not 0 < duree <= 1e6:
        raise CalculInvalide("animation mouvement : « duree » doit être positive")
    t, axes = sp.Symbol("t", real=True), []
    for axe in ("x", "y"):
        e = lire(a.get(axe) or "0")
        if e.free_symbols - {t}:
            raise CalculInvalide(f"animation mouvement : {axe} ne doit dépendre que de t")
        axes.append(e)
    points = []
    with delai():
        for k in range(IMAGES):
            v = [sp.N(e.subs(t, sp.Float(duree * k / (IMAGES - 1)))) for e in axes]
            if not all(c.is_real and c.is_finite for c in v):
                raise CalculInvalide("animation mouvement : position non définie pendant le mouvement")
            points.append([float(c) for c in v])
    if max(max(p[i] for p in points) - min(p[i] for p in points) for i in (0, 1)) < 1e-9:
        raise CalculInvalide("animation mouvement : l'objet ne bouge pas")
    return {"scene": "mouvement", "points": points}


def _molecule(a):
    atomes, liaisons = a.get("atomes", []), a.get("liaisons", [])
    n = len(atomes)
    if not 2 <= n <= 14:
        raise CalculInvalide("animation molecule : de deux à quatorze atomes")
    if any(s not in ATOMES for s in atomes):
        raise CalculInvalide(f"animation molecule : atomes acceptés : {', '.join(ATOMES)}")
    ordres, paires, relies = [0] * n, set(), {0}
    for k in liaisons:
        i, j = k["de"], k["vers"]
        if not (0 <= i < n and 0 <= j < n) or i == j or k["ordre"] not in (1, 2, 3) or frozenset((i, j)) in paires:
            raise CalculInvalide("animation molecule : liaison invalide (atomes numérotés à partir de zéro)")
        paires.add(frozenset((i, j)))
        ordres[i] += k["ordre"]
        ordres[j] += k["ordre"]
    for _ in range(n):
        relies |= {i for p in paires if p & relies for i in p}
    if len(relies) < n:
        raise CalculInvalide("animation molecule : tous les atomes doivent être reliés")
    for s, o in zip(atomes, ordres):
        if o != ATOMES[s][1]:
            raise CalculInvalide(f"animation molecule : {s} forme {ATOMES[s][1]} liaison(s), pas {o}")
    # Les doublets non liants occupent une place : c'est ce qui rend l'eau coudée.
    liens = [tuple(sorted(p)) for p in paires]
    total = n
    for i, s in enumerate(atomes):
        for _ in range((ATOMES[s][0] - ordres[i]) // 2):
            liens.append((i, total))
            total += 1
    return {"scene": "molecule", "atomes": atomes, "positions": _placer(total, liens)[:n],
            "liaisons": [[k["de"], k["vers"], k["ordre"]] for k in liaisons]}


def _placer(n, liens):
    """Écarte les voisins d'un même atome le plus possible (règle de répulsion des doublets)."""
    p = [[math.cos(2.4 * i) * (1 + i * .1), math.sin(2.4 * i) * (1 + i * .1), math.cos(1.7 * i + .3)] for i in range(n)]
    voisins = {i: set() for i in range(n)}
    for i, j in liens:
        voisins[i].add(j)
        voisins[j].add(i)
    for tour in range(3000):
        pas = .08 * (1 - tour / 3000) + .002
        f = [[0.0] * 3 for _ in range(n)]
        for i in range(n):
            for j in range(i):
                d = [a - b for a, b in zip(p[i], p[j])]
                r = max(math.hypot(*d), 1e-3)
                force = 0.0
                if j in voisins[i]:
                    force = 8 * (1 - r)
                elif voisins[i] & voisins[j]:
                    force = 1 / r ** 2
                else:
                    force = .15 / r ** 2
                for c in range(3):
                    f[i][c] += force * d[c] / r
                    f[j][c] -= force * d[c] / r
        for i in range(n):
            for c in range(3):
                p[i][c] += pas * max(-1, min(1, f[i][c]))
    return p


def fichier(a):
    """Nom du fichier vidéo : il change dès que la demande ou le dessin change."""
    dessin = Path(__file__).with_name("blender.py").read_bytes() + Path(__file__).read_bytes()
    base = json.dumps(a, sort_keys=True, ensure_ascii=False).encode() + dessin
    return f"anim-{hashlib.sha256(base).hexdigest()[:16]}.mp4"


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--script", type=Path, required=True)
    p.add_argument("--sortie", type=Path, required=True)
    p.add_argument("--segment", type=int, help="produit l'animation de ce segment")
    p.add_argument("--a-faire", action="store_true", help="affiche la liste JSON des segments sans animation")
    a = p.parse_args()
    demandes = {i: s["visuel"]["animation"] for i, s in enumerate(json.loads(a.script.read_text("utf-8"))["segments"], 1)
                if s["visuel"]["type"] == "animation"}
    if a.a_faire:
        print(json.dumps([i for i, d in demandes.items() if not (a.sortie / fichier(d)).exists()]))
        return
    from .blender import produire
    a.sortie.mkdir(parents=True, exist_ok=True)
    produire(preparer(demandes[a.segment]), a.sortie / fichier(demandes[a.segment]), IMAGES, FPS)


if __name__ == "__main__":
    main()
