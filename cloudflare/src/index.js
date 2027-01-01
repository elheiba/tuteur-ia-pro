import { routesAdmin } from "./admin.js";
import { routesAtelier } from "./atelier.js";
import { routesEleve } from "./eleve.js";
import { preparerBase } from "./base.js";
import { surveiller } from "./file.js";
import { demanderListe } from "./livres.js";
import { DUREE_DEMANDE, Refus, json, maintenant } from "./outils.js";

const ROUTES = { api: routesEleve, atelier: routesAtelier, admin: routesAdmin };

export default {
  async fetch(requete, env, ctx) {
    const url = new URL(requete.url);
    const [zone, ...reste] = url.pathname.split("/").filter(Boolean);
    const routes = ROUTES[zone];
    if (url.protocol === "http:" && url.hostname !== "localhost") {
      if (routes) return json({ erreur: "Connexion non chiffrée refusée : utilise https." }, 403);
      url.protocol = "https:";
      return Response.redirect(url, 308);
    }
    if (!routes) return env.ASSETS.fetch(requete);
    try {
      await preparerBase(env);
      const reponse = await routes(requete, env, ctx, requete.method, reste);
      // Une page restée ouverte voit ainsi qu'une nouvelle version est en ligne.
      if (zone === "api" && env.VERSION?.id) reponse.headers.set("x-version", env.VERSION.id);
      return reponse;
    } catch (e) {
      if (e instanceof Refus) return json({ erreur: e.message }, e.statut);
      console.error(zone, e.message); // jamais le texte d'une question
      return json({ erreur: "Erreur du serveur. Réessaie dans un moment." }, 500);
    }
  },

  async scheduled(_, env, ctx) {
    await preparerBase(env);
    await surveiller(env);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM sessions WHERE expire_le < ?").bind(maintenant()),
      env.DB.prepare("DELETE FROM demandes WHERE session NOT IN (SELECT empreinte FROM sessions)"),
      // Un compte jamais accepté s'efface une semaine après sa demande.
      env.DB.prepare(`DELETE FROM eleves WHERE cree_le < ? AND id NOT IN (SELECT eleve_id FROM appareils)
        AND id NOT IN (SELECT eleve_id FROM sessions)`).bind(maintenant() - DUREE_DEMANDE),
      env.DB.prepare("DELETE FROM morceaux WHERE expire_le < ?").bind(maintenant()),
      env.DB.prepare("DELETE FROM compteurs WHERE expire_le < ?").bind(maintenant()),
    ]);
    if (env.GITHUB_JETON) await demanderListe(env, ctx); // la liste des livres est prête avant le premier élève
  },
};
