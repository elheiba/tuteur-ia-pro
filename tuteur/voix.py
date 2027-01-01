"""Étape 2a : voix de chaque segment. L'audio déjà produit est réutilisé."""
import argparse
import hashlib
import json
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import numpy as np
import soundfile as sf

from .chemins import RACINE
from .tachkil import sans_tachkil

SR = 24000
REFERENCE = RACINE / "voix" / "professeur.wav"
# exaggeration, cfg_weight : réglages Chatterbox, à ajuster à l'oreille.
REGLAGES = {"calme": (0.4, 0.5), "enthousiaste": (0.7, 0.4), "insistante": (0.6, 0.4), "encourageante": (0.55, 0.5)}


# Sigles lus lettre par lettre. Le script garde « pH », la voix dit « pé hache ».
SIGLES = {"fr": {"ph": "pé hache", "poh": "pé au hache", "pka": "pé ka a", "pke": "pé ka eu", "ke": "ka eu", "adn": "a dé enne", "arn": "a erre enne"},
          "en": {"ph": "pee aitch", "dna": "dee en ay", "rna": "ar en ay"}}


def epeler(texte, langue):
    """Écrit les sigles comme ils se prononcent."""
    for sigle, lu in SIGLES.get(langue, {}).items():
        texte = re.sub(r"(?<!\w)" + r"[\s.-]?".join(sigle) + r"(?!\w)", lu, texte, flags=re.I)
    return texte


def decouper(texte, maxi=220):
    """Chatterbox s'arrête vers 40 secondes : on lui donne des phrases courtes. Le tachkil ne compte pas."""
    morceaux = []
    maxi = int(maxi * len(texte) / max(1, len(sans_tachkil(texte))))
    for phrase in re.split(r"(?<=[.!?؟])\s+", texte.strip()):
        while len(phrase) > maxi:
            coupe = max(phrase.rfind(c, 0, maxi) for c in ",،;؛ ")
            coupe = coupe if coupe > 40 else maxi
            morceaux.append(phrase[:coupe + 1].strip())
            phrase = phrase[coupe + 1:].strip()
        if phrase:
            morceaux.append(phrase)
    # Un « . » seul entre deux langues n'est pas une phrase : la voix produirait un silence ou un bruit.
    return [m for m in morceaux if any(c.isalnum() for c in m)]


def duree_maxi(texte):
    """Durée au-delà de laquelle la voix a sûrement ajouté des mots."""
    lettres = sum(c.isalnum() for c in sans_tachkil(texte))
    return 0.8 + lettres / 9 if lettres <= 15 else 2 + lettres / 7


class Chatterbox:
    def __init__(self):
        import torch
        from chatterbox.mtl_tts import ChatterboxMultilingualTTS
        self.torch = torch
        self.m = ChatterboxMultilingualTTS.from_pretrained(
            device="cuda" if torch.cuda.is_available() else "cpu", t3_model="v3")
        if REFERENCE.is_file():
            self.m.prepare_conditionals(str(REFERENCE))

    def dire(self, texte, langue, emotion):
        exag, cfg = REGLAGES[emotion]
        texte, limite = re.sub(r"[,،;؛:\s]+$", ".", texte), duree_maxi(texte)
        meilleur = None
        # Après un texte très court, la voix invente parfois la suite : on recommence, et on garde la version la plus courte.
        for graine in (7, 11, 23, 42):
            self.torch.manual_seed(graine)
            wav = self.m.generate(texte, language_id=langue, exaggeration=exag, cfg_weight=cfg)
            assert self.m.sr == SR
            y = wav.squeeze(0).numpy()
            fort = np.flatnonzero(np.abs(y) > 0.01)
            duree = (fort[-1] - fort[0]) / SR if len(fort) else float("inf")
            if meilleur is None or duree < meilleur[0]:
                meilleur = duree, y
            if duree <= limite:
                break
        return meilleur[1]


class Essai:
    """Voix robotique espeak-ng : sert à tester la chaîne en quelques minutes."""
    def dire(self, texte, langue, emotion):
        with tempfile.TemporaryDirectory() as d:
            subprocess.run(["espeak-ng", "-v", langue, "-s", "145", "-w", f"{d}/a.wav", "--", texte], check=True)
            subprocess.run(["ffmpeg", "-v", "error", "-i", f"{d}/a.wav", "-ar", str(SR), "-ac", "1", f"{d}/b.wav"],
                           check=True)
            return sf.read(f"{d}/b.wav", dtype="float32")[0]


def nettoyer(y):
    """Retire les silences du début et de la fin, et égalise le volume."""
    y = np.asarray(y, dtype=np.float32)
    fort = np.flatnonzero(np.abs(y) > 0.01)
    if not len(fort):
        raise RuntimeError("la voix a produit un silence")
    y = y[max(0, fort[0] - SR // 20): fort[-1] + SR // 10]
    y = y * (0.08 / max(np.sqrt(np.mean(y ** 2)), 1e-6))
    return y * min(1.0, 0.95 / np.abs(y).max())


def cle(segment, moteur):
    ref = hashlib.sha256(REFERENCE.read_bytes()).hexdigest() if REFERENCE.is_file() else ""
    base = json.dumps([moteur, ref, REGLAGES[segment["emotion"]],
                       [{**p, "texte": epeler(p["texte"], p["langue"])} for p in segment["parties"]]], ensure_ascii=False)
    return hashlib.sha256(base.encode()).hexdigest()[:16]


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--script", type=Path, required=True)
    p.add_argument("--audio", type=Path, required=True)
    p.add_argument("--moteur", choices=["chatterbox", "essai"], default="chatterbox")
    p.add_argument("--segments", default="", help="produit seulement ces segments, par exemple 2,5")
    p.add_argument("--a-faire", action="store_true", help="affiche la liste JSON des segments sans audio")
    p.add_argument("--assembler", action="store_true", help="vérifie que tout l'audio est là, sans rien produire")
    a = p.parse_args()
    segments = json.loads(a.script.read_text("utf-8"))["segments"]
    a.audio.mkdir(parents=True, exist_ok=True)
    fichiers = [a.audio / f"{cle(s, a.moteur)}.wav" for s in segments]
    if a.a_faire:
        print(json.dumps([i for i, f in enumerate(fichiers, 1) if not f.exists()]))
        return
    if a.assembler:
        manquants = [str(i) for i, f in enumerate(fichiers, 1) if not f.exists()]
        if manquants:
            sys.exit(f"Audio manquant pour les segments {', '.join(manquants)} : relance l'étape 2-video pour continuer.")
        a.audio.joinpath("ordre.json").write_text(json.dumps([f.name for f in fichiers]))
        return
    moteur, choisis = None, {int(n) for n in a.segments.split(",") if n}
    for i, (s, f) in enumerate(zip(segments, fichiers), 1):
        if choisis and i not in choisis:
            continue
        if f.exists():
            print(f"Segment {i}/{len(segments)} : déjà prêt", flush=True)
            continue
        moteur = moteur or (Chatterbox() if a.moteur == "chatterbox" else Essai())
        t, blocs = time.monotonic(), []
        for partie in s["parties"]:
            for m in decouper(epeler(partie["texte"], partie["langue"])):
                blocs += [nettoyer(moteur.dire(m, partie["langue"], s["emotion"])), np.zeros(SR // 7, np.float32)]
        tmp = f.with_suffix(".tmp")
        sf.write(tmp, np.concatenate(blocs), SR, format="WAV", subtype="PCM_16")
        tmp.rename(f)
        print(f"Segment {i}/{len(segments)} : {sf.info(f).duration:.0f} s d'audio en "
              f"{time.monotonic() - t:.0f} s", flush=True)


if __name__ == "__main__":
    main()
