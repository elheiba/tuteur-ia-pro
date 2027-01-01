"""Molécules à l'écran et dans la fiche : chaque formule chimique est soulignée, avec son nom français dessous."""
import re
import unicodedata

SCHEMA = {"type": "array", "items": {"type": "object", "properties": {"formule": {"type": "string"}, "nom": {"type": "string"}},
                                     "required": ["formule", "nom"]}}
SCIENCES = ("chimie", "physique", "sciences-naturelles")
# Secours quand la leçon oublie un nom courant.
NOMS = dict(l.split(" = ") for l in """H2 = dihydrogène
O2 = dioxygène
N2 = diazote
Cl2 = dichlore
Br2 = dibrome
I2 = diiode
F2 = difluor
O3 = ozone
H2O = eau
H2O2 = peroxyde d'hydrogène
CO = monoxyde de carbone
CO2 = dioxyde de carbone
SO2 = dioxyde de soufre
SO3 = trioxyde de soufre
NO = monoxyde d'azote
NO2 = dioxyde d'azote
NH3 = ammoniac
NH4+ = ion ammonium
CH4 = méthane
C2H6 = éthane
C3H8 = propane
C4H10 = butane
C2H4 = éthylène
C2H2 = acétylène
C6H6 = benzène
C6H12O6 = glucose
CH3OH = méthanol
C2H5OH = éthanol
CH3CH2OH = éthanol
CH3COOH = acide éthanoïque
CH3COO- = ion éthanoate
HCOOH = acide méthanoïque
HCl = chlorure d'hydrogène
H2SO4 = acide sulfurique
HNO3 = acide nitrique
H3PO4 = acide phosphorique
H2S = sulfure d'hydrogène
NaOH = hydroxyde de sodium
KOH = hydroxyde de potassium
Ca(OH)2 = hydroxyde de calcium
NaCl = chlorure de sodium
AgCl = chlorure d'argent
AgNO3 = nitrate d'argent
CaCO3 = carbonate de calcium
CaO = oxyde de calcium
CuSO4 = sulfate de cuivre
CuO = oxyde de cuivre
Al2O3 = oxyde d'aluminium
Fe2O3 = oxyde de fer III
Fe3O4 = oxyde magnétique de fer
KMnO4 = permanganate de potassium
H+ = ion hydrogène
H3O+ = ion oxonium
OH- = ion hydroxyde
HO- = ion hydroxyde
Na+ = ion sodium
K+ = ion potassium
Ca2+ = ion calcium
Mg2+ = ion magnésium
Cu2+ = ion cuivre II
Fe2+ = ion fer II
Fe3+ = ion fer III
Zn2+ = ion zinc
Al3+ = ion aluminium
Ag+ = ion argent
Cl- = ion chlorure
Br- = ion bromure
I- = ion iodure
SO42- = ion sulfate
NO3- = ion nitrate
CO32- = ion carbonate
HCO3- = ion hydrogénocarbonate
MnO4- = ion permanganate
e- = électron
C = carbone
S = soufre
H = hydrogène
O = oxygène
N = azote
P = phosphore
Na = sodium
K = potassium
Ca = calcium
Mg = magnésium
Al = aluminium
Fe = fer
Cu = cuivre
Zn = zinc
Ag = argent
Pb = plomb""".splitlines())
ELEMENTS = ("H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Ag Cd Sn Sb I Xe "
            "Cs Ba Pt Au Hg Pb Bi U").split()
_ELEMENT = "(?:" + "|".join(sorted(ELEMENTS, key=len, reverse=True)) + ")"
_BRUTE = re.compile(rf"(?<![\w$\\])(?:{_ELEMENT}\d*){{2,}}(?:[+-](?![\w]))?(?![\w])")  # H2O, NaCl, H3O+... dans un texte simple
_FLECHE = re.compile(r"((?:<=>>|<<=>|<-->|<=>|<->|->|<-)(?:\[[^\]]*\]){0,2})")
_TERME = re.compile(r"(\d+(?:[/.,]\d+)?|n(?=\s*[A-Z(]))?\s*(.+?)\s*(\((?:s|l|g|aq)\))?\s*([v^↓↑]?)")


def cle(formule):
    """Une seule écriture par espèce : SO4^{2-}, SO₄²⁻ et SO4^2- donnent SO42-."""
    return re.sub(r"[\s{}_^$]|\\ce", "", unicodedata.normalize("NFKC", formule).replace("−", "-"))


def noms(lecon):
    """Noms de la leçon, complétés par les noms courants."""
    return NOMS | {cle(m["formule"]): m["nom"].strip() for m in lecon.get("molecules") or [] if m["nom"].strip()}


def _ce(latex):
    """Découpe le LaTeX : (avant, contenu de \\ce ou None)."""
    i = 0
    while (j := latex.find("\\ce{", i)) >= 0:
        k, n = j + 4, 1
        while k < len(latex) and n:
            n += {"{": 1, "}": -1}.get(latex[k], 0)
            k += 1
        if n:
            break
        yield latex[i:j], latex[j + 4:k - 1]
        i = k
    yield latex[i:], None


def _termes(contenu):
    """Termes d'une équation : flèches et « + » tels quels, espèces en (coefficient, formule, état, signe)."""
    for i, cote in enumerate(_FLECHE.split(contenu)):
        if i % 2:
            yield cote, None
            continue
        for j, t in enumerate(re.split(r"\s\+\s", cote) if cote.strip() else []):
            if j:
                yield "+", None
            m = _TERME.fullmatch(t.strip())
            # Un noyau (^{14}_{6}C) ou un texte n'est pas une molécule.
            ok = m and re.match(r"[A-Z(\[]|e\^?\{?-", m[2])
            yield t.strip(), m.groups() if ok else None


def _nom_latex(nom, couleur):
    nom = re.sub(r"[\\{}$%#&_^]", "", nom)
    coupes = [m.start() for m in re.finditer(" ", nom)]
    if len(nom) > 14 and coupes:
        c = min(coupes, key=lambda x: abs(x - len(nom) / 2))
        texte = rf"\substack{{\text{{{nom[:c]}}}\\\text{{{nom[c + 1:]}}}}}"
    else:
        texte = rf"\text{{{nom}}}"
    return rf"\textcolor{{{couleur}}}{{{texte}}}"


def latex(l, connus, couleur):
    """Souligne chaque espèce écrite avec \\ce et met son nom dessous."""
    sortie = ""
    for avant, contenu in _ce(l):
        sortie += avant
        if contenu is None:
            continue
        # En indice ou en exposant, le nom serait illisible : la formule est seulement soulignée.
        petit = re.search(r"[_^]\{?[^{}]*$", avant)
        morceaux = []
        for brut, espece in _termes(contenu):
            if not espece:
                morceaux.append("+" if brut == "+" else rf"\;\ce{{{brut}}}\;" if _FLECHE.fullmatch(brut) else rf"\ce{{{brut}}}")
                continue
            coef, formule, etat, signe = espece
            f, nom = rf"\underline{{\ce{{{formule}}}}}", connus.get(cle(formule))
            if nom and not petit:
                f = rf"\underset{{{_nom_latex(nom, couleur)}}}{{{f}}}"
            fraction = re.fullmatch(r"(\d+)/(\d+)", coef or "")
            coef = rf"\tfrac{{{fraction[1]}}}{{{fraction[2]}}}\," if fraction else (coef + r"\," if coef else "")
            fin = {"v": r"\downarrow", "↓": r"\downarrow", "^": r"\uparrow", "↑": r"\uparrow"}.get(signe, "")
            morceaux.append(rf"{coef}\mathord{{{f}}}" + (rf"\,\text{{{etat}}}" if etat else "") + fin)
        sortie += "{" + " ".join(morceaux) + "}"
    return sortie


def _plates(connus):
    """Formules à chercher dans un texte simple. « Au » ou « Ni » seuls sont aussi des mots français."""
    return [f for f in sorted(connus, key=len, reverse=True) if re.search(r"\d|[+-]$", f) or len(re.findall("[A-Z]", f)) > 1]


def texte(t, connus, couleur, sciences=True):
    """Même chose dans un texte où les formules sont entre deux signes dollar, ou écrites simplement : H2O."""
    morceaux = t.split("$")
    motif = "|".join(map(re.escape, _plates(connus)))
    sans = [m if i % 2 == 0 else "" for i, m in enumerate(morceaux)]
    dit = " ".join(sans).lower()

    def une(m):
        f = m[0]
        ecrite = re.sub(r"(?<=\D)(\d?[+-])$", r"^{\1}", f) if not re.search(r"\d\d[+-]$", f) else f[:-2] + "^{" + f[-2:] + "}"
        nom = connus[f]
        return rf"$\underline{{\ce{{{ecrite}}}}}$" + ("" if nom.lower() in dit else f" ({nom})")
    for i, m in enumerate(morceaux):
        if i % 2:
            morceaux[i] = latex(m, connus, couleur)
        elif sciences and motif:
            morceaux[i] = re.sub(rf"(?<![\w$\\])(?:{motif})(?![\w+])", une, unicodedata.normalize("NFC", m).translate(_INDICES))
    return "$".join(morceaux)


_INDICES = str.maketrans("₀₁₂₃₄₅₆₇₈₉⁺⁻²³", "0123456789+-23")


def annoter(visuel, connus, sciences, couleur="#5fd3bc"):
    """Visuel prêt pour la vidéo."""
    v, t = dict(visuel), lambda x: texte(x, connus, couleur, sciences)
    if "titre" in v:
        v["titre"] = t(v["titre"])
    if v.get("lignes"):
        v["lignes"] = [latex(l, connus, couleur) if v["type"] == "equation" else t(l) for l in v["lignes"]]
    if v.get("noeuds"):
        v["noeuds"] = [t(n) for n in v["noeuds"]]
    if v.get("objets"):
        v["objets"] = [{**o, "texte": t(o["texte"])} for o in v["objets"]]
    return v


def sans_nom(lecon, sciences):
    """Formules montrées à l'écran dont le nom français manque."""
    connus, manque = noms(lecon), []
    for s in lecon["segments"]:
        v = s["visuel"]
        textes = [v["titre"], *v.get("noeuds", []), *[o["texte"] for o in v.get("objets", [])]]
        maths = v.get("lignes", []) if v["type"] == "equation" else []
        for l in textes + ([] if maths else v.get("lignes", [])):
            for i, m in enumerate(l.split("$")):
                if i % 2:
                    maths = [*maths, m]
                elif sciences:
                    manque += [f for f in _BRUTE.findall(m.translate(_INDICES)) if re.search(r"\d", f) and f not in connus]
        for l in maths:
            for _, contenu in _ce(l):
                manque += [e[1] for _, e in _termes(contenu or "") if e and cle(e[1]) not in connus]
    return list(dict.fromkeys(manque))
