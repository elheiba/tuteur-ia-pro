"""Fiche de cours en PDF, toujours en français."""
import argparse
import json
import os
import shutil
import subprocess
from pathlib import Path

from .chemins import RACINE
from .chimie import SCIENCES, latex, noms, texte
from .controle import ARABE, _latex, _type_ok, vocabulaire

BLOCS = ["paragraphe", "formule", "exemple", "retenir"]
_t = {"type": "string"}


def _obj(props):
    return {"type": "object", "properties": props, "required": list(props)}


SCHEMA = _obj({
    "titre": _t,
    "sections": {"type": "array", "items": _obj({
        "titre": _t,
        "blocs": {"type": "array", "items": _obj({"type": {"type": "string", "enum": BLOCS}, "texte": _t})},
    })},
    "erreur": _t,
})


def controler(f):
    err = []
    _type_ok(f, SCHEMA, "fiche", err)
    if err:
        return err
    if not 1 <= len(f["sections"]) <= 3:
        err.append("la fiche contient de une à trois sections")
    latex, textes = [], [("titre", f["titre"]), ("erreur", f["erreur"])]
    for i, s in enumerate(f["sections"], 1):
        textes.append((f"section {i}", s["titre"]))
        if not s["blocs"] or s["blocs"][-1]["type"] != "retenir":
            err.append(f"section {i} : elle finit par un bloc « retenir »")
        for b in s["blocs"]:
            if b["type"] == "formule":
                latex.append((i, b["texte"]))
                if "$" in b["texte"]:
                    err.append(f"section {i} : une « formule » s'écrit sans signe dollar")
            else:
                textes.append((f"section {i}", b["texte"]))
    for lieu, t in textes:
        if not t.strip():
            err.append(f"{lieu} : texte vide")
        morceaux = t.split("$")
        if len(morceaux) % 2 == 0:
            err.append(f"{lieu} : signe dollar non fermé")
        latex += [(1, m) for m in morceaux[1::2]]
    if ARABE.search(json.dumps(f, ensure_ascii=False)):
        err.append("la fiche doit être entièrement en français")
    return err + _latex(latex)


def rediger(client, lecon, essais=5):
    from .gemini import appeler
    # Seul le contenu utile part : ni la voix, ni les noms de fichiers.
    base = json.dumps({"titre": lecon["titre"], "segments": [
        {k: s[k] for k in ("role", "parties", "visuel", "calculs") if k in s} for s in lecon["segments"]]}, ensure_ascii=False)
    demande = base
    for essai in range(1, essais + 1):
        brut = appeler(client, demande, (RACINE / "programme" / "fiche.md").read_text("utf-8"), SCHEMA, "fiche")
        f = vocabulaire(json.loads(brut))
        err = controler(f)
        print(f"Fiche, essai {essai} : {len(err)} erreur(s)", flush=True)
        if not err:
            return f
        demande = f"{base}\n\nTa version précédente :\n{brut}\n\nCorrige ces erreurs :\n- " + "\n- ".join(err[:30])
    raise SystemExit("Aucune fiche correcte.")


def nommer(f, lecon):
    """Souligne et nomme les molécules, comme dans la vidéo."""
    connus, sciences = noms(lecon), lecon.get("matiere") in SCIENCES

    def t(x):
        return texte(x, connus, "#14746f", sciences)
    return {**f, "titre": t(f["titre"]), "erreur": t(f["erreur"]), "sections": [
        {"titre": t(s["titre"]), "blocs": [{**b, "texte": (latex(b["texte"], connus, "#14746f") if b["type"] == "formule" else t(b["texte"]))}
                                           for b in s["blocs"]]} for s in f["sections"]]}


def imprimer(f, sortie):
    """JSON -> HTML (KaTeX) -> PDF, avec le Chrome déjà installé."""
    page = RACINE / "remotion" / "fiche.html"
    subprocess.run(["node", "fiche.mjs", page.name], cwd=page.parent, input=json.dumps(f), text=True, check=True)
    chrome = os.environ.get("CHROME") or shutil.which("google-chrome") or shutil.which("chromium")
    sortie.parent.mkdir(parents=True, exist_ok=True)
    try:
        subprocess.run([chrome, "--headless", "--no-sandbox", "--disable-gpu", "--no-pdf-header-footer",
                        "--virtual-time-budget=10000", f"--print-to-pdf={sortie.resolve()}", page.resolve().as_uri()],
                       check=True, capture_output=True, timeout=120)
    finally:
        page.unlink(missing_ok=True)
    if not sortie.is_file() or not sortie.read_bytes().startswith(b"%PDF"):
        raise SystemExit("Le PDF n'a pas été produit.")


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--script", type=Path, required=True)
    p.add_argument("--fiche", type=Path, required=True, help="texte de la fiche ; relu s'il existe déjà")
    p.add_argument("--sortie", type=Path, required=True)
    a = p.parse_args()
    lecon = json.loads(a.script.read_text("utf-8"))
    if a.fiche.exists():
        f = json.loads(a.fiche.read_text("utf-8"))
        if controler(f):
            raise SystemExit("fiche.json contient une erreur.")
    else:
        from .gemini import ouvrir
        f = rediger(ouvrir(), lecon)
        a.fiche.write_text(json.dumps(f, ensure_ascii=False, indent=2), "utf-8")
    imprimer(nommer(f, lecon), a.sortie)
    print("Fiche PDF prête")


if __name__ == "__main__":
    main()
