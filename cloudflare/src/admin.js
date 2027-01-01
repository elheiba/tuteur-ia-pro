import { avancer } from "./file.js";
import { demanderListe } from "./livres.js";
import { DUREE_SESSION, Refus, empreinte, exigerJeton, json, limiter, lireCode, maintenant, nouveauCode, jetonValable } from "./outils.js";

/** Pour un élève qui a perdu son code. L'ancien code et les appareils connectés ne marchent plus. */
async function remplacerCode(env, id) {
  const code = nouveauCode();
  const [r] = await env.DB.batch([
    env.DB.prepare("UPDATE eleves SET empreinte = ? WHERE id = ?").bind(await empreinte(lireCode(code)), id),
    env.DB.prepare("DELETE FROM sessions WHERE eleve_id = ?").bind(id),
    env.DB.prepare("DELETE FROM demandes WHERE eleve_id = ?").bind(id),
  ]);
  if (!r.meta.changes) throw new Refus(404, "Élève introuvable.");
  return json({ code });
}

async function lireDemande(env, id) {
  const d = /^[0-9a-f]{64}$/.test(id) && await env.DB.prepare(
    `SELECT d.session, d.eleve_id, EXISTS (SELECT 1 FROM appareils a WHERE a.eleve_id = d.eleve_id) AS connu
     FROM demandes d JOIN sessions s ON s.empreinte = d.session WHERE d.session = ? AND s.expire_le > ?`)
    .bind(id, maintenant()).first();
  if (!d) throw new Refus(404, "Cette demande n'existe plus.");
  return d;
}

/** Un seul téléphone par compte : l'accord déconnecte l'ancien. */
async function approuver(env, id) {
  const d = await lireDemande(env, id);
  const t = maintenant();
  const r = await env.DB.prepare(
    `INSERT INTO appareils (eleve_id, session, le) SELECT ?1, ?2, ?3
     WHERE ?4 OR (SELECT COUNT(*) FROM appareils) < ?5
     ON CONFLICT (eleve_id) DO UPDATE SET session = excluded.session, le = excluded.le`)
    .bind(d.eleve_id, d.session, t, d.connu, Number(env.COMPTES_MAX) || 10).run();
  if (!r.meta.changes) throw new Refus(409, "Nombre maximal de comptes atteint (COMPTES_MAX).");
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE eleve_id = ? AND empreinte <> ?").bind(d.eleve_id, d.session),
    env.DB.prepare("DELETE FROM demandes WHERE eleve_id = ?").bind(d.eleve_id),
    env.DB.prepare("UPDATE sessions SET expire_le = ? WHERE empreinte = ?").bind(t + DUREE_SESSION, d.session),
  ]);
  return json({});
}

/** Un nouveau compte refusé est effacé. Pour un compte déjà accepté, seule cette connexion est refusée. */
async function refuser(env, id) {
  const d = await lireDemande(env, id);
  if (!d.connu) return supprimer(env, d.eleve_id);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE empreinte = ?").bind(d.session),
    env.DB.prepare("DELETE FROM demandes WHERE session = ?").bind(d.session),
  ]);
  return json({});
}

/** Efface l'élève et ses questions. Les leçons restent : elles ne portent aucun nom. */
async function supprimer(env, id) {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE eleve_id = ?").bind(id),
    env.DB.prepare("DELETE FROM appareils WHERE eleve_id = ?").bind(id),
    env.DB.prepare("DELETE FROM demandes WHERE eleve_id = ?").bind(id),
    env.DB.prepare("DELETE FROM signalements WHERE eleve_id = ?").bind(id),
    env.DB.prepare("DELETE FROM questions WHERE eleve_id = ?").bind(id),
    env.DB.prepare("UPDATE lecons SET demande_par = NULL WHERE demande_par = ?").bind(id),
    env.DB.prepare("DELETE FROM eleves WHERE id = ?").bind(id),
  ]);
  return json({});
}

async function tout(env) {
  const [eleves, lecons, signalements, demandes, livres, aRenommer] = await env.DB.batch([
    env.DB.prepare(`SELECT e.id, e.prenom, e.classe, e.serie, e.kaggle,
        (SELECT COUNT(*) FROM questions q WHERE q.eleve_id = e.id) AS questions FROM eleves e JOIN appareils a ON a.eleve_id = e.id ORDER BY e.id DESC LIMIT 200`),
    env.DB.prepare(`SELECT id, sujet, titre, classe, serie, matiere, langue, statut, etape, echecs, raison, modele, relue, cree_le
      FROM lecons ORDER BY cree_le DESC LIMIT 100`),
    env.DB.prepare(`SELECT s.id, s.lecon_id, s.texte, s.cree_le, COALESCE(l.titre, l.sujet) AS lecon
      FROM signalements s JOIN lecons l ON l.id = s.lecon_id ORDER BY s.id DESC LIMIT 100`),
    env.DB.prepare(`SELECT d.session AS id, d.appareil, d.cree_le, e.prenom, e.classe, e.serie,
        EXISTS (SELECT 1 FROM appareils a WHERE a.eleve_id = e.id) AS connu
      FROM demandes d JOIN eleves e ON e.id = d.eleve_id JOIN sessions s ON s.empreinte = d.session
      WHERE s.expire_le > ? ORDER BY d.cree_le LIMIT 200`).bind(maintenant()),
    env.DB.prepare("SELECT (SELECT COUNT(*) FROM livres) AS nombre, (SELECT etat FROM taches_livres WHERE livre_id = 0) AS etat"),
    env.DB.prepare("SELECT chemin FROM livres WHERE classes = '' OR matieres = '' ORDER BY chemin"),
  ]);
  return json({
    eleves: eleves.results, lecons: lecons.results, signalements: signalements.results, demandes: demandes.results, livres: { ...livres.results[0], aRenommer: aRenommer.results.map((l) => l.chemin) },
    reglages: { github: !!env.GITHUB_JETON, atelier: jetonValable(env.ATELIER_TOKEN) ? "pret" : env.ATELIER_TOKEN ? "court" : "absent", groupe: !!env.CODE_GROUPE },
  });
}

export async function routesAdmin(requete, env, ctx, methode, [nom, id, action]) {
  try {
    await exigerJeton(requete, env.ADMIN_TOKEN);
  } catch (e) {
    await limiter(env.DB, `admin:${await empreinte(requete.headers.get("cf-connecting-ip") || "local")}`, 20, 900);
    throw e;
  }
  const n = Number(id);
  const route = `${methode} ${nom}${id ? "/:id" : ""}${action ? `/${action}` : ""}`;
  switch (route) {
    case "GET tout": return tout(env);
    case "POST eleves/:id/code": return remplacerCode(env, n);
    case "POST demandes/:id/approuver": return approuver(env, id);
    case "DELETE demandes/:id": return refuser(env, id);
    case "DELETE eleves/:id": return supprimer(env, n);
    case "POST eleves/:id/kaggle":
      await env.DB.prepare("UPDATE eleves SET kaggle = 1 - kaggle WHERE id = ?").bind(n).run();
      return json({});
    case "POST lecons/:id/relue":
      await env.DB.prepare("UPDATE lecons SET relue = 1 WHERE id = ? AND statut = 'prete'").bind(n).run();
      return json({});
    case "POST lecons/:id/refaire":
      await env.DB.prepare(
        `UPDATE lecons SET statut = 'attente', echecs = 0, pas_avant = 0, relue = 0, dossier = NULL, pdf = NULL, video = NULL
         WHERE id = ? AND statut IN ('prete', 'relancer', 'refusee')`).bind(n).run();
      ctx.waitUntil(avancer(env));
      return json({});
    case "POST livres":
      await demanderListe(env, ctx, true);
      return json({});
    case "DELETE signalements/:id":
      await env.DB.prepare("DELETE FROM signalements WHERE id = ?").bind(n).run();
      return json({});
  }
  throw new Refus(404, "Appel inconnu.");
}
