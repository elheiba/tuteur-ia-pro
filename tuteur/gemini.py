"""Appels à Gemini : dix modèles gratuits, essayés l'un après l'autre."""
import json
import os
import re
import time

from google import genai
from google.genai import errors, types

# Modèles gratuits de l'API Gemini, du plus performant au plus simple.
# Le premier qui répond est utilisé ; s'il est saturé ou son quota épuisé, on passe au suivant.
MODELES = list(dict.fromkeys(filter(None, [
    os.environ.get("GEMINI_MODEL"),
    "gemini-helium",
    "gemini-4-hydrogen",
    "gemini-3.8-flash",
    "gemini-3.6-flash",
    "gemini-3-flash-preview",
    "gemini-3.5-flash-lite",
    "gemma-4-31b-it",
    "gemma-4-26b-a4b-it",
    "gemini-3.1-flash-lite",
    "gemini-2.5-flash-lite",
])))
DELAI = 180  # secondes par réponse


def disponibles(client):
    """Retire de MODELES ceux que Google ne propose pas à cette clé (sans utiliser de quota)."""
    try:
        connus = {m.name.removeprefix("models/") for m in client.models.list()}
    except Exception as e:
        print(f"Liste des modèles illisible ({type(e).__name__}) : je les essaie tous.", flush=True)
        return
    for rang, modele in enumerate(MODELES, 1):
        print(f"{rang:2}. {modele} : {'proposé' if modele in connus else 'absent'}", flush=True)
    autres = sorted(m for m in connus - set(MODELES) if re.match(r"gemini-[^-]+(-(flash|flash-lite|preview|hydrogen))*$", m))
    print(f"Autres modèles visibles, non utilisés : {', '.join(autres) or 'aucun'}", flush=True)
    MODELES[:] = [m for m in MODELES if m in connus] or MODELES


class Indisponible(SystemExit):
    """Aucun modèle ne répond : à relancer plus tard."""


utilise = {}  # étape -> modèle qui a répondu


def ouvrir():
    if not os.environ.get("GEMINI_API_KEY"):
        raise SystemExit("Le secret GEMINI_API_KEY est vide.")
    client = genai.Client(api_key=os.environ["GEMINI_API_KEY"],
                          http_options=types.HttpOptions(timeout=DELAI * 1000))
    disponibles(client)
    return client


def sans_limites(s):
    """Le même schéma sans nombre minimal ou maximal d'éléments."""
    if isinstance(s, dict):
        return {k: sans_limites(v) for k, v in s.items() if k not in ("minItems", "maxItems")}
    return [sans_limites(v) for v in s] if isinstance(s, list) else s


def formes(systeme, schema):
    """Façons de demander le JSON, de la plus stricte à la plus simple.

    Google refuse (400) un schéma qu'il juge trop complexe. controle.py vérifie la réponse dans tous les cas."""
    texte = json.dumps(schema, ensure_ascii=False)
    return [
        ("schéma complet", systeme, schema),
        *([("schéma allégé", systeme, sans_limites(schema))] if sans_limites(schema) != schema else []),
        ("schéma dans la consigne", f"{systeme}\n\nRéponds uniquement par un objet JSON conforme à ce schéma :\n{texte}", None),
    ]


def appeler(client, contenu, systeme, schema, etape, eviter=None):
    code, possibles = "aucun modèle", formes(systeme, schema)
    for attente in (15, 60, 120, 0):
        # Le modèle à éviter passe après les autres, mais avant les petits modèles, trop superficiels.
        file = sorted(MODELES, key=lambda m: (bool(eviter) and ("lite" in m or "gemma" in m), m == eviter))
        while file:
            modele = file.pop(0)
            nom, instruction, json_schema = possibles[0]
            debut = time.monotonic()
            try:
                r = client.models.generate_content(
                    model=modele, contents=contenu,
                    config=types.GenerateContentConfig(
                        system_instruction=instruction,
                        response_mime_type="application/json",
                        response_json_schema=json_schema,
                    ))
                json.loads(r.text or "")
                print(f"Gemini, {etape} : {modele}, {nom}, {time.monotonic() - debut:.0f} s", flush=True)
                utilise[etape] = modele
                return r.text
            except errors.APIError as e:
                code = e.code
                if code in (401, 403) or "api key" in (e.message or "").lower():
                    raise SystemExit(f"Clé Gemini refusée ({code}) : {(e.message or '')[:200]}") from None
                if code == 400:
                    print(f"Gemini, {etape} : {modele} refuse la demande ({nom}) : {(e.message or '')[:300]}", flush=True)
                    if len(possibles) > 1:
                        possibles.pop(0)
                        file.insert(0, modele)  # même modèle, demande plus simple
                        continue
                # 400, 404 : modèle retiré ou demande refusée. 504 : trop lent aujourd'hui, ne pas l'attendre à chaque étape.
                if code in (400, 404, 504):
                    MODELES.remove(modele)
            except json.JSONDecodeError:
                code = "réponse illisible"
            except Exception as e:
                # La bibliothèque réseau de Google change de nom selon les versions : on reconnaît la famille d'erreur.
                familles = {c.__name__ for c in type(e).__mro__}
                if "HTTPError" not in familles:
                    raise
                code = type(e).__name__  # connexion coupée : on passe au suivant
                if "TimeoutException" in familles:
                    code = "délai dépassé"
                    MODELES.remove(modele)
            print(f"Gemini, {etape} : {modele} indisponible ({code}), {time.monotonic() - debut:.0f} s", flush=True)
        if not MODELES:
            break
        time.sleep(attente)
    aide = "Quota gratuit atteint, réessaie demain." if code == 429 else "Réessaie plus tard."
    raise Indisponible(f"Aucun modèle Gemini n'a répondu (dernier refus : {code}). {aide}")
