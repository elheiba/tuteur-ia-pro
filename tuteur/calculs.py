"""Vérification des calculs annoncés par le modèle, sans jamais exécuter son texte."""
import ast
import re
import signal
from collections import Counter
from contextlib import contextmanager

import sympy as sp

FONCTIONS = {
    "sqrt": sp.sqrt, "sin": sp.sin, "cos": sp.cos, "tan": sp.tan,
    "ln": sp.log, "exp": sp.exp, "abs": sp.Abs,
    "log10": lambda x: sp.log(x, 10),
}
NOM = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,15}$")


class CalculInvalide(ValueError):
    """Calcul faux ou impossible à confirmer."""


class CalculFaux(CalculInvalide):
    """Le résultat annoncé est démontré faux."""


@contextmanager
def delai(secondes=20):
    def stop(*_):
        raise CalculInvalide("calcul trop long à vérifier")
    ancien = signal.signal(signal.SIGALRM, stop)
    signal.alarm(secondes)
    try:
        yield
    finally:
        signal.alarm(0)
        signal.signal(signal.SIGALRM, ancien)


def lire(texte):
    """Convertit « 2*x**2 - 3 » en expression SymPy avec une liste fermée d'opérations."""
    texte = str(texte).strip().replace("^", "**")
    if not texte or len(texte) > 300:
        raise CalculInvalide("expression vide ou trop longue")
    try:
        arbre = ast.parse(texte, mode="eval").body
    except (SyntaxError, ValueError, RecursionError) as e:
        raise CalculInvalide(f"expression illisible : {texte}") from e
    return _noeud(arbre)


def _noeud(n):
    if isinstance(n, ast.Constant) and type(n.value) in (int, float):
        return sp.Rational(repr(n.value))
    if isinstance(n, ast.Name):
        if n.id == "pi":
            return sp.pi
        if not NOM.match(n.id):
            raise CalculInvalide(f"nom refusé : {n.id}")
        return sp.Symbol(n.id, real=True)
    if isinstance(n, ast.UnaryOp) and isinstance(n.op, (ast.USub, ast.UAdd)):
        v = _noeud(n.operand)
        return -v if isinstance(n.op, ast.USub) else v
    if isinstance(n, ast.BinOp):
        a, b = _noeud(n.left), _noeud(n.right)
        if isinstance(n.op, ast.Add):
            return a + b
        if isinstance(n.op, ast.Sub):
            return a - b
        if isinstance(n.op, ast.Mult):
            return a * b
        if isinstance(n.op, ast.Div):
            if b == 0:
                raise CalculInvalide("division par zéro")
            return a / b
        if isinstance(n.op, ast.Pow):
            if b.is_number and abs(b) > 40:
                raise CalculInvalide("exposant trop grand")
            return a ** b
    if (isinstance(n, ast.Call) and isinstance(n.func, ast.Name)
            and n.func.id in FONCTIONS and len(n.args) == 1 and not n.keywords):
        return FONCTIONS[n.func.id](_noeud(n.args[0]))
    raise CalculInvalide("opération non autorisée dans une expression")


def _nul(expr):
    if sp.simplify(expr) == 0:
        return True
    return expr.equals(0) is True


def _atomes(formule):
    """Compte les atomes et la charge : « Ca(OH)2 », « SO4^2- », « Na^+ »."""
    charge = 0
    m = re.fullmatch(r"(.+?)\^(\d*)([+-])", formule)
    if m:
        formule = m[1]
        charge = int(m[2] or 1) * (1 if m[3] == "+" else -1)
    if formule in ("e", "e-"):
        return Counter(), charge or -1
    pile, pos = [Counter()], 0
    for m in re.finditer(r"([A-Z][a-z]?)(\d*)|(\()|\)(\d*)", formule):
        if m.start() != pos:
            break
        pos = m.end()
        if m[1]:
            pile[-1][m[1]] += int(m[2] or 1)
        elif m[3]:
            pile.append(Counter())
        else:
            if len(pile) < 2:
                raise CalculInvalide(f"formule illisible : {formule}")
            groupe = pile.pop()
            for k, v in groupe.items():
                pile[-1][k] += v * int(m[4] or 1)
    if pos != len(formule) or len(pile) != 1:
        raise CalculInvalide(f"formule illisible : {formule}")
    return pile[0], charge


def _cote(texte):
    total, charge = Counter(), 0
    for terme in re.split(r"\s+\+\s+", texte.strip()):
        m = re.fullmatch(r"(\d*)\s*([A-Za-z(].*)", terme.strip())
        if not m:
            raise CalculInvalide(f"terme illisible : {terme}")
        k = int(m[1] or 1)
        atomes, q = _atomes(m[2].strip())
        for a, nb in atomes.items():
            total[a] += k * nb
        charge += k * q
    return total, charge


def verifier(c):
    """Lève CalculInvalide si le calcul est faux ou impossible à confirmer."""
    genre, gauche, droite = c["type"], c["expression"], c.get("attendu", "")
    if genre == "chimie":
        cotes = gauche.replace("→", "->").split("->")
        if len(cotes) != 2:
            raise CalculInvalide("réaction attendue sous la forme « A + B -> C »")
        if _cote(cotes[0]) != _cote(cotes[1]):
            raise CalculFaux(f"réaction non équilibrée : {gauche}")
        return
    if genre == "inequation":
        with delai():
            _inequation(gauche, _variable(c), c.get("solutions", []))
        return
    with delai():
        a, b = lire(gauche), lire(droite or "0")
        if genre == "egalite":
            ok = _nul(a - b)
        elif genre == "approx":
            va, vb = sp.N(a), sp.N(b)
            if not (va.is_Number and vb.is_Number):
                raise CalculInvalide("« approx » n'accepte que des nombres")
            ok = abs(va - vb) <= max(abs(va) * sp.Float("0.01"), sp.Float("1e-30"))
        elif genre == "derivee":
            ok = _nul(sp.diff(a, _variable(c)) - b)
        elif genre == "solutions":
            var = _variable(c)
            attendues = [lire(s) for s in c.get("solutions", [])]
            trouvees = sp.solveset(a - b, var, sp.S.Reals)
            if not isinstance(trouvees, sp.FiniteSet) and trouvees != sp.S.EmptySet:
                raise CalculInvalide("ensemble de solutions impossible à confirmer")
            restantes = list(trouvees)
            for s in attendues:
                egale = next((t for t in restantes if _nul(t - s)), None)
                if egale is None:
                    raise CalculFaux(f"{s} n'est pas solution de {gauche} = {droite or 0}")
                restantes.remove(egale)
            if restantes:
                raise CalculFaux(f"solutions oubliées pour {gauche} = {droite or 0}")
            ok = True
        else:
            raise CalculInvalide(f"type de vérification inconnu : {genre}")
    if not ok:
        raise CalculFaux(f"calcul faux ({genre}) : {gauche} et {droite}")


def _borne(texte):
    t = texte.replace(" ", "").replace("∞", "oo").replace("−", "-")
    infinis = {"-oo": -sp.oo, "+oo": sp.oo, "oo": sp.oo}
    return infinis[t] if t in infinis else lire(t)


def _ensemble(morceaux):
    """« ]-oo;3[ », « [1;2] », « {4} » ou « R », réunis."""
    total = sp.S.EmptySet
    for m in morceaux:
        t = m.strip()
        if t in ("R", "ℝ"):
            total = total.union(sp.S.Reals)
        elif t.startswith("{") and t.endswith("}"):
            total = total.union(sp.FiniteSet(*[lire(v) for v in t[1:-1].split(";")]))
        elif len(t) > 3 and t[0] in "[]" and t[-1] in "[]" and t.count(";") == 1:
            bas, haut = (_borne(v) for v in t[1:-1].split(";"))
            total = total.union(sp.Interval(bas, haut, left_open=t[0] == "]", right_open=t[-1] == "["))
        else:
            raise CalculInvalide(f"intervalle illisible : {m}")
    return total


def _inequation(texte, var, solutions):
    m = re.fullmatch(r"([^<>≤≥]+)(<=|>=|<|>|≤|≥)([^<>≤≥=]+)", texte.strip())
    if not m:
        raise CalculInvalide("inéquation attendue sous la forme « 2*x - 6 < 0 »")
    a, b = lire(m[1]), lire(m[3])
    if (a - b).free_symbols != {var}:
        raise CalculInvalide("une inéquation vérifiée ne contient que son inconnue")
    relation = {"<": sp.Lt, "<=": sp.Le, "≤": sp.Le, ">": sp.Gt, ">=": sp.Ge, "≥": sp.Ge}[m[2]]
    annonce = _ensemble(solutions)
    try:
        trouve = sp.solveset(relation(a, b), var, sp.S.Reals)
        ecart = sp.SymmetricDifference(trouve, annonce).doit()
        vide = ecart.is_empty if ecart.is_empty is not None else sp.simplify(ecart).is_empty
    except (NotImplementedError, TypeError, ValueError) as e:
        raise CalculInvalide("inéquation impossible à confirmer") from e
    if vide is None:
        raise CalculInvalide("inéquation impossible à confirmer")
    if not vide:
        raise CalculFaux(f"solutions fausses pour {texte} : {' et '.join(solutions) or 'aucune'}")


def _variable(c):
    nom = c.get("variable") or "x"
    if not NOM.match(nom):
        raise CalculInvalide("variable invalide")
    return sp.Symbol(nom, real=True)


def echantillonner(expression, xmin, xmax, n=241):
    """Points de la courbe ; None là où la fonction n'est pas définie."""
    if not xmax > xmin:
        raise CalculInvalide("intervalle de la courbe invalide")
    expr = lire(expression)
    x = sp.Symbol("x", real=True)
    if expr.free_symbols - {x}:
        raise CalculInvalide("une courbe ne doit dépendre que de x")
    points = []
    with delai():
        for i in range(n):
            vx = xmin + (xmax - xmin) * i / (n - 1)
            v = sp.N(expr.subs(x, sp.Float(vx)))
            points.append([vx, float(v) if v.is_real and v.is_finite else None])
    if not any(p[1] is not None for p in points):
        raise CalculInvalide("la courbe n'est définie nulle part sur cet intervalle")
    return points
