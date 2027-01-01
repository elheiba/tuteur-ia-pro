"""Étape 1 : Gemini écrit la leçon, le code la contrôle, puis Gemini corrige si besoin."""
import argparse
import json
import sys
from pathlib import Path

from google.genai import types

from .chemins import CLASSES, LANGUES_ETUDIEES, MATIERES, RACINE, dossier_mega, nom_dossier, titre_libre
from .controle import SCHEMA, charger_glossaire, controler, vocabulaire
from .gemini import Indisponible, appeler, ouvrir, sans_limites, utilise
from .livres import charger, chercher, image
from .relecteur import GRAVES, RELECTURES, phrase, relire
from .tachkil import vocaliser

ESSAIS = 10  # les petits modèles se corrigent en plusieurs fois, en quelques secondes
def consignes(mode, programme, matiere="maths"):
    texte = lire_consigne("consignes.md")
    if matiere in LANGUES_ETUDIEES:
        texte += "\n\n# Leçon de langue\n" + lire_consigne("consignes-langue.md").replace("{langue}", MATIERES[matiere])
        texte += lire_consigne("consignes-anglais.md" if matiere == "anglais" else "consignes-francais-matiere.md")
    if mode == "francais":
        langue = "L'explication est en français (langue « fr »)."
    elif matiere in LANGUES_ETUDIEES:
        langue = lire_consigne("consignes-arabe.md").replace("Termes obligatoires en français :", "").rstrip()
    else:
        termes = "\n".join(f"- {t['fr']} (jamais : {', '.join(t['interdits'])})" for t in charger_glossaire())
        langue = lire_consigne("consignes-arabe.md") + "\n\n" + termes
    return f"{texte}\n\n# Langue\n{langue}\n\n# Programme (seule source autorisée)\n{programme}"


FILTRE = {
    "type": "object",
    "properties": {"au_lycee": {"type": "boolean"},
                   "mots_cles": {"type": "array", "items": {"type": "string"}, "maxItems": 12}},
    "required": ["au_lycee", "mots_cles"],
}
PLAN = {
    "type": "object",
    "properties": {
        "traite": {"type": "boolean"}, "chapitre": {"type": "string"}, "titre": {"type": "string"},
        "notions": {"type": "array", "maxItems": 12, "items": {
            "type": "object", "properties": {"texte": {"type": "string"}, "page": {"type": "integer"}},
            "required": ["texte", "page"]}},
        "erreurs_frequentes": {"type": "array", "items": {"type": "string"}, "maxItems": 5},
    },
    "required": ["traite", "chapitre", "titre", "notions", "erreurs_frequentes"],
}
ABSENT = "Sujet refusé : il n'est pas enseigné dans les livres de cette classe et de cette matière."


class Refus(SystemExit):
    """Question hors programme : inutile de réessayer."""


def lire_consigne(nom):
    return (RACINE / "programme" / nom).read_text("utf-8")


def preparer(client, question, livres):
    """Trouve le sujet dans les livres. Renvoie le chapitre, le titre, le plan, les sources et les images des pages."""
    filtre = json.loads(appeler(client, question, lire_consigne("filtre.md"), FILTRE, "filtre"))
    if not filtre["au_lycee"]:
        raise Refus("Sujet refusé : il ne correspond pas à cette matière au lycée.")
    pages = chercher(livres, filtre["mots_cles"])
    if not pages:
        raise Refus(ABSENT)
    images = []
    for n, (pdf, page) in enumerate(pages, 1):
        images += [f"Page source {n}", types.Part.from_bytes(data=image(pdf, page), mime_type="image/jpeg")]
    plan = json.loads(appeler(client, [*images, question], lire_consigne("plan.md"), PLAN, "lecture des pages"))
    plan = {**vocabulaire(plan), "chapitre": plan["chapitre"]}  # le chapitre garde le nom du livre
    notions = [n for n in plan["notions"] if 1 <= n["page"] <= len(pages)]
    if not plan["traite"] or not notions:
        raise Refus(ABSENT)
    print(f"Sujet trouvé : {len(notions)} notions tirées de {len({n['page'] for n in notions})} page(s)", flush=True)
    texte = "\n".join([f"Chapitre : {plan['chapitre']}", f"Titre : {plan['titre']}", "", "## Notions", *[f"- {n['texte']}" for n in notions],
                       "", "## Erreurs fréquentes", *[f"- {e}" for e in plan["erreurs_frequentes"]]])
    sources = [f"{n['texte']} (*{pages[n['page'] - 1][0].stem}*, page {pages[n['page'] - 1][1]} du PDF)"
               for n in notions]
    return plan["chapitre"], plan["titre"], texte, sources, images


def relecture(lecon, relire, sources=(), question="", nom=""):
    l = [f"# {lecon['titre']}", "", question, "", "Relis tout avant de montrer la vidéo aux élèves. Pour corriger : modifie script.json, "
         f"puis lance l'étape 2-video avec ce sujet : {nom}", ""]
    if relire:
        l += ["## À vérifier à la main", *[f"- {r}" for r in relire], ""]
    if sources:
        l += ["## Notions tirées des livres", *[f"- {s}" for s in sources], ""]
    for i, s in enumerate(lecon["segments"], 1):
        v = s["visuel"]
        l += [f"## {i}. {v['titre']} ({s['role']}, {v['type']}, voix {s['emotion']})", "",
              " ".join(p["texte"] for p in s["parties"]), ""]
        l += [f"- À l'écran : `{x}`" for x in v.get("lignes", []) + v.get("noeuds", [])]
        l += [f"- Illustration : {o['image']} × {o.get('nombre', 1)}, {o['texte']}" for o in v.get("objets", [])]
        if v["type"] == "courbe":
            l.append(f"- Courbe : `{v['expression']}` de {v.get('xmin', -5)} à {v.get('xmax', 5)}")
        l += [f"- Calcul vérifié ({c['type']}) : `{c['expression']}` ; `{c.get('attendu', '')}` "
              f"{', '.join(c.get('solutions', []))}" for c in s.get("calculs", [])]
        l.append("")
    return "\n".join(l)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--demande", type=Path, default=Path("demande.json"))
    p.add_argument("--existants", type=Path, help="chemins déjà présents dans tuteur-ia/ sur MEGA")
    p.add_argument("--livres", type=Path, required=True)
    p.add_argument("--index", type=Path, required=True)
    p.add_argument("--sortie", type=Path, required=True)
    a = p.parse_args()
    d = json.loads(a.demande.read_text("utf-8"))
    a.classe, a.matiere, a.mode, demande = d["classe"], d["matiere"], d["langue"], d["sujet"]
    client = ouvrir()
    serie = f", série {d['serie']}" if d.get("serie") else ""
    question = (f"Classe : {CLASSES[a.classe]}{serie} du lycée mauritanien\nMatière : {MATIERES[a.matiere]}\n"
                f"Demande de l'élève : {demande}")
    livres = charger(a.livres, a.index)
    chapitre, titre, programme, sources, images = preparer(client, question, livres)
    # Le workflow lit ce fichier pour savoir où ranger la leçon.
    existants = a.existants.read_text("utf-8").splitlines() if a.existants else []
    nom = titre_libre(a.matiere, a.classe, chapitre, titre, a.mode, existants)
    d["dossier"] = dossier_mega(a.matiere, a.classe, chapitre, nom, a.mode)
    if d.get("tache"):  # deux élèves peuvent poser la même question au même moment
        d["dossier"] = d["dossier"].removesuffix(a.mode) + f"{d['tache'][:6]}_{a.mode}"
    a.demande.write_text(json.dumps(d, ensure_ascii=False), "utf-8")
    systeme = consignes(a.mode, programme, a.matiere)
    demande = f"Écris la leçon vidéo complète.\n{question}\nChapitre : {chapitre}\nTitre de la leçon : {titre}"
    contenu, relectures, defauts, gardee = demande, 0, [], None
    a.sortie.mkdir(parents=True, exist_ok=True)
    for essai in range(1, ESSAIS + 1):
        brut = appeler(client, [*images, contenu], systeme, sans_limites(SCHEMA), "leçon")  # Google refuse la version avec limites
        try:
            lecon = json.loads(brut)
            if a.matiere not in LANGUES_ETUDIEES:
                lecon = vocabulaire(lecon)
            if isinstance(lecon, dict):
                lecon["matiere"] = a.matiere
            err, points = controler(lecon, a.mode, nouvelle=True, matiere=a.matiere)
        except json.JSONDecodeError:
            err = ["la réponse n'est pas un JSON complet"]
        # La leçon d'un élève n'apparaît jamais dans les journaux.
        print(f"Essai {essai} : {len(err)} erreur(s) détectée(s)", flush=True)
        if not d.get("tache"):  # leçon d'essai lancée à la main : le détail aide à corriger les consignes
            print("\n".join(f"  - {e[:300]}" for e in err[:12]), flush=True)
        if not err:
            # Le contrôleur relit la leçon ; un défaut est corrigé avant de fabriquer la vidéo.
            defauts = relire(client, lecon, question, images, defauts)
            relectures += 1
            if not d.get("tache"):
                print("\n".join(f"  - {phrase(x)[:400]}" for x in defauts[:20]), flush=True)
            modele = utilise.get("leçon", "")
            if not any(d["genre"] in GRAVES for d in defauts):
                gardee = lecon, points + [phrase(d) for d in defauts], modele
            if defauts and relectures < RELECTURES:
                contenu = (f"{demande}\n\nTa version précédente :\n{brut}\n\nUn professeur l'a relue. Corrige ces défauts, "
                           "garde le reste, et renvoie la leçon entière. Si une correction proposée est fausse, écris la version juste :\n- "
                           + "\n- ".join(phrase(d) for d in defauts[:30]))
                continue
            err = [phrase(d) for d in defauts]
            break
        contenu = (f"{demande}\n\nTa version précédente :\n{brut}\n\nElle a été refusée. "
                   "Corrige ces erreurs et renvoie la leçon entière :\n- " + "\n- ".join(err[:40]))
    if gardee:
        lecon, points, modele = gardee
        points += vocaliser(client, lecon)
        lecon["modele"] = modele
        (a.sortie / "script.json").write_text(json.dumps(lecon, ensure_ascii=False, indent=2), "utf-8")
        (a.sortie / "relecture.md").write_text(relecture(lecon, points, sources, question if not d.get("tache") else f"Classe : {CLASSES[a.classe]}{serie}", f"{nom_dossier(chapitre)}/{nom}"), "utf-8")
        print("Progression : " + " > ".join(s["role"] for s in lecon["segments"]))
        print(f"Leçon acceptée : {len(lecon['segments'])} segments, {relectures} relecture(s), {len(points)} point(s) à relire")
        return
    (a.sortie / "erreurs.md").write_text("# Dernières erreurs\n- " + "\n- ".join(err), "utf-8")
    (a.sortie / "script-refuse.json").write_text(brut, "utf-8")
    sys.exit("Aucune version correcte. Le détail est dans erreurs.md sur MEGA.")


if __name__ == "__main__":
    try:
        main()
    except (Refus, Indisponible) as e:
        # Lu par le workflow pour savoir s'il faut réessayer.
        Path("raison.txt").write_text("refusee" if isinstance(e, Refus) else "gemini", "utf-8")
        raise
