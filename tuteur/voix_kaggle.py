"""Étape 2a sur Kaggle : la carte graphique gratuite lit la leçon bien plus vite que GitHub.

Si Kaggle échoue ou tarde, on sort sans erreur : GitHub produit les segments qui manquent."""
import argparse
import base64
import io
import json
import os
import time
import wave
import zipfile
from pathlib import Path

from .chemins import RACINE

SECONDES_PAR_MOT = 0.55  # mesuré sur les premières leçons
SEUIL = 30
ATTENTE_DEPART, DUREE_MAX = 10 * 60, 45 * 60

PROGRAMME = '''# Voix d'une leçon. Ce programme est privé et supprimé après usage.
import base64, io, json, os, subprocess, sys, zipfile
D = "/tmp/atelier"
zipfile.ZipFile(io.BytesIO(base64.b64decode("""@@CODE@@"""))).extractall(D)
def lance(*c): subprocess.run(c, check=True, cwd=D)
cartes = subprocess.run(["nvidia-smi", "-L"], capture_output=True, text=True).stdout.count("GPU ")
if not cartes: sys.exit("Pas de carte graphique")
lance(sys.executable, "-m", "pip", "install", "-q", "uv")
lance("uv", "venv", "-q", "--python", "3.11", "/tmp/v")
lance("uv", "pip", "install", "-q", "-p", "/tmp/v/bin/python", "torch==2.6.0", "torchaudio==2.6.0", "-r", "requirements-voix.txt")
parts = [[] for _ in range(cartes)]
for i, mots in sorted(json.load(open(D + "/segments.json")), key=lambda x: -x[1]):
    min(parts, key=lambda p: sum(x[1] for x in p)).append((i, mots))
print("Cartes :", cartes, flush=True)
taches = [subprocess.Popen(["/tmp/v/bin/python", "-m", "tuteur.voix", "--script", "script.json", "--audio", "/kaggle/working",
                            "--segments", ",".join(str(i) for i, _ in p)], cwd=D, env={**os.environ, "CUDA_VISIBLE_DEVICES": str(g)})
          for g, p in enumerate(parts) if p]
sys.exit(max(t.wait() for t in taches))
'''


def mots(segment):
    return sum(len(p["texte"].split()) for p in segment["parties"])


def estimer(segments):
    """Durée probable de la voix de toute la leçon, en secondes."""
    return sum(mots(s) for s in segments) * SECONDES_PAR_MOT


def programme(script, segments, a_faire):
    paquet = io.BytesIO()
    with zipfile.ZipFile(paquet, "w", zipfile.ZIP_DEFLATED) as z:
        for f in ("tuteur/__init__.py", "tuteur/chemins.py", "tuteur/tachkil.py", "tuteur/voix.py", "requirements-voix.txt",
                  "voix/professeur.wav"):
            if (RACINE / f).is_file():
                z.write(RACINE / f, f)
        z.write(script, "script.json")
        z.writestr("segments.json", json.dumps([[i, mots(segments[i - 1])] for i in a_faire]))
    return PROGRAMME.replace("@@CODE@@", base64.b64encode(paquet.getvalue()).decode())


def lisible(f):
    try:
        with wave.open(str(f)) as w:
            return w.getnframes() > 0
    except (wave.Error, EOFError, OSError):
        return False


def produire(api, script, audio, segments, a_faire, travail, dormir=time.sleep, heure=time.monotonic):
    code = programme(script, segments, a_faire)
    if len(code) > 900_000:
        raise RuntimeError("la voix de référence est trop lourde pour Kaggle")
    nom = f"atelier-voix-{os.environ.get('GITHUB_RUN_ID', 'local')}-{os.environ.get('GITHUB_RUN_ATTEMPT', '1')}"
    ref = f"{api.config_values['username']}/{nom}"
    travail.mkdir(parents=True, exist_ok=True)
    (travail / "programme.py").write_text(code, "utf-8")
    (travail / "kernel-metadata.json").write_text(json.dumps({
        "id": ref, "title": nom, "code_file": "programme.py", "language": "python", "kernel_type": "script",
        "is_private": True, "enable_gpu": True, "enable_internet": True, "machine_shape": "NvidiaTeslaT4"}))
    r = api.kernels_push(str(travail), timeout=str(DUREE_MAX))
    if r is None or r.error:
        raise RuntimeError(f"Kaggle refuse le lancement : {getattr(r, 'error', '')}")
    try:
        debut, parti, pannes = heure(), None, 0
        while True:
            dormir(20)
            passe = heure() - debut
            try:
                etat, pannes = str(api.kernels_status(ref).status).rsplit(".", 1)[-1].upper(), 0
            except Exception as e:
                pannes += 1
                if pannes >= 6:
                    raise RuntimeError(f"Kaggle ne répond plus ({type(e).__name__})") from None
                continue
            if etat == "RUNNING" and parti is None:
                parti = passe
                print(f"Kaggle a démarré après {passe:.0f} s", flush=True)
            if etat in ("COMPLETE", "ERROR") or etat.startswith("CANCEL"):
                print(f"Kaggle : {etat} après {passe:.0f} s", flush=True)
                break
            if parti is None and passe > ATTENTE_DEPART:
                raise RuntimeError("pas de départ après 10 minutes")
            if passe > DUREE_MAX:
                raise RuntimeError("trop long")
        # Même après une erreur, les segments déjà faits sont gardés.
        page = None
        while True:
            _, page = api.kernels_output(ref, str(travail / "sortie"), file_pattern=r"\.wav$", force=True, page_token=page)
            if not page:
                break
    finally:
        try:
            api.kernels_delete(ref, no_confirm=True)
        except Exception as e:
            print(f"Programme Kaggle à supprimer à la main ({type(e).__name__}) : {nom}")


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--script", type=Path, required=True)
    p.add_argument("--audio", type=Path, required=True)
    p.add_argument("--choisir", action="store_true", help="dit oui ou non : la leçon doit-elle passer par Kaggle ?")
    p.add_argument("--demande", type=Path, default=Path("demande.json"))
    a = p.parse_args()
    segments = json.loads(a.script.read_text("utf-8"))["segments"]
    if a.choisir:
        permis = json.loads(a.demande.read_text("utf-8"))["kaggle"]
        print("oui" if permis and os.environ.get("KAGGLE_API_TOKEN") and estimer(segments) > SEUIL else "non")
        return
    from .voix import cle
    noms = {i: f"{cle(s, 'chatterbox')}.wav" for i, s in enumerate(segments, 1)}
    a_faire = [i for i, n in noms.items() if not (a.audio / n).exists()]
    travail = Path("kaggle-travail")
    try:
        from kaggle.api.kaggle_api_extended import KaggleApi
        api = KaggleApi()
        api.authenticate()
        produire(api, a.script, a.audio, segments, a_faire, travail)
    except (Exception, SystemExit) as e:
        print(f"::warning::Kaggle n'a pas fait la voix ({str(e)[:200] or type(e).__name__}). GitHub prend le relais.")
    a.audio.mkdir(parents=True, exist_ok=True)
    faits = 0
    for i in a_faire:
        f = travail / "sortie" / noms[i]
        if lisible(f):
            f.replace(a.audio / noms[i])
            faits += 1
    print(f"Voix faites par Kaggle : {faits} segment(s) sur {len(a_faire)}")


if __name__ == "__main__":
    main()
