import { debutDuJour, hasard, jetonValable, maintenant } from "./outils.js";

const RESERVATION_LANCEMENT = 15 * 60; // le temps que la machine GitHub démarre

/** Après un échec : nouvel essai dans 1 puis 5 minutes. Au troisième, ou s'il manque le livre, on attend l'élève. */
export function requeteEchec(db, condition, raison, ...valeurs) {
  return db.prepare(
    `UPDATE lecons SET
       echecs = echecs + 1,
       statut = CASE WHEN echecs + 1 >= 3 OR ?2 = 'livre' THEN 'relancer' ELSE 'attente' END,
       pas_avant = ?1 + CASE WHEN echecs = 0 THEN 60 ELSE 300 END,
       raison = ?2, tache = NULL, reserve_jusqu = NULL, etape = NULL
     WHERE statut = 'cours' AND ${condition}`).bind(maintenant(), raison, ...valeurs);
}

/** Réserve la prochaine leçon. Le numéro change à chaque réservation : un ancien lancement est donc refusé. */
export async function reserver(env, duree) {
  const t = maintenant();
  return env.DB.prepare(
    `UPDATE lecons SET statut = 'cours', tache = ?1, reserve_jusqu = ?2, lance_le = ?3, etape = 'lancement'
     WHERE id = (
       SELECT l.id FROM lecons l
       WHERE l.statut = 'attente' AND l.pas_avant <= ?3
       ORDER BY
         (SELECT COUNT(*) FROM lecons x WHERE x.demande_par = l.demande_par AND x.lance_le >= ?4),
         l.cree_le, l.id
       LIMIT 1)
     AND (SELECT COUNT(*) FROM lecons WHERE statut = 'cours') < ?5
     RETURNING *`)
    .bind(hasard(16), t + duree, t, debutDuJour(), Number(env.EN_MEME_TEMPS) || 1).first();
}

const github = (env, chemin, options = {}) => fetch(
  `${env.GITHUB_API || "https://api.github.com"}/repos/${env.GITHUB_DEPOT}/actions/workflows/${env.GITHUB_WORKFLOW}/${chemin}`, {
    ...options,
    headers: {
      authorization: `Bearer ${env.GITHUB_JETON}`,
      accept: "application/vnd.github+json",
      "user-agent": "tuteur-ia",
      "x-github-api-version": "2022-11-28",
    },
  });

/** Lance le workflow. Seul le numéro au hasard part vers GitHub. */
export async function declencher(env, tache, etape) {
  const reponse = await github(env, "dispatches", {
    method: "POST", body: JSON.stringify({ ref: env.GITHUB_BRANCHE, inputs: { tache, etape } }),
  });
  if (!reponse.ok) {
    console.error(`GitHub a refusé le lancement (${reponse.status})`);
    return false;
  }
  return true;
}

/** Un lancement terminé sans avoir rendu de résultat s'est arrêté en route : inutile d'attendre la fin de sa réservation. */
async function repererArrets(env) {
  const { results } = await env.DB.prepare(
    "SELECT tache, 0 AS retour FROM lecons WHERE statut = 'cours' UNION ALL SELECT tache, 1 FROM recuperations WHERE etat = 'cours' UNION ALL SELECT tache, 1 FROM taches_livres WHERE etat = 'cours'").all();
  if (!results.length) return;
  const reponse = await github(env, "runs?event=workflow_dispatch&per_page=10").catch(() => null);
  if (!reponse?.ok) return;
  const { workflow_runs: lancements } = await reponse.json();
  const titres = (fini) => lancements.filter((l) => (l.status === "completed") === fini).map((l) => l.display_title); // « Atelier <tache> »
  const finis = new Set(titres(true)).difference(new Set(titres(false))); // une même tâche a pu être relancée à la main
  for (const { tache, retour } of results) {
    if (!finis.has(`Atelier ${tache}`)) continue;
    if (retour) await retourRate(env, tache);
    else await requeteEchec(env.DB, "tache = ?3", "arret", tache).run();
  }
}

/** Chaque minute. */
export async function surveiller(env) {
  if (env.GITHUB_JETON && jetonValable(env.ATELIER_TOKEN)) await repererArrets(env);
  await avancer(env);
}

const RETOURS_MAX = 2;
const RESERVATION_RETOUR = 40 * 60; // un livre entier peut être long à transmettre

/** Ce qu'il faut aller rechercher sur MEGA : les fichiers d'une leçon, ou un livre. */
const RETOURS = {
  lecons: { table: "recuperations", cle: "lecon_id", etape: "3-fichiers" },
  livres: { table: "taches_livres", cle: "livre_id", etape: "4-livres" },
};

const echecRetour = (db, table, condition, ...valeurs) => db.prepare(
  `UPDATE ${table} SET echecs = echecs + 1, etat = CASE WHEN echecs + 1 >= 3 THEN 'echec' ELSE 'attente' END,
     pas_avant = ?1 + 60, tache = NULL, reserve_jusqu = NULL
   WHERE etat = 'cours' AND ${condition}`).bind(maintenant(), ...valeurs);

/** Le numéro d'une tâche est unique : il n'existe que dans une des deux tables. */
export const retourRate = (env, tache) => env.DB.batch(
  Object.values(RETOURS).map(({ table }) => echecRetour(env.DB, table, "tache = ?2", tache)));

/** Plusieurs élèves peuvent attendre le même retour. Après trois échecs, il faut « reprendre ». */
export async function demanderRetour(env, genre, id, reprendre = true) {
  const { table, cle } = RETOURS[genre];
  await env.DB.prepare(
    `INSERT INTO ${table} (${cle}, etat, demande_le) VALUES (?1, 'attente', ?2)
     ON CONFLICT (${cle}) DO UPDATE SET etat = 'attente', echecs = 0, pas_avant = 0, demande_le = ?2 WHERE etat = 'echec' AND ?3`)
    .bind(id, maintenant(), reprendre ? 1 : 0).run();
}

/** Sans jeton valable, GitHub démarrerait pour rien : ce qui n'a pas commencé attend, sans compter d'échec. */
async function atelierJoignable(env) {
  if (jetonValable(env.ATELIER_TOKEN)) return true;
  await env.DB.batch([
    env.DB.prepare(`UPDATE lecons SET statut = 'attente', tache = NULL, reserve_jusqu = NULL, etape = NULL
      WHERE statut = 'cours' AND etape = 'lancement'`),
    ...Object.values(RETOURS).map(({ table }) => env.DB.prepare(
      `UPDATE ${table} SET etat = 'attente', tache = NULL, reserve_jusqu = NULL WHERE etat = 'cours'`)),
  ]);
  return false;
}

export async function avancerRetours(env) {
  if (!await atelierJoignable(env)) return;
  for (const { table, cle, etape } of Object.values(RETOURS)) {
    await echecRetour(env.DB, table, "reserve_jusqu < ?2", maintenant()).run();
    if (!env.GITHUB_JETON) continue;
    for (let i = 0; i < RETOURS_MAX; i++) {
      const t = maintenant();
      const r = await env.DB.prepare(
        `UPDATE ${table} SET etat = 'cours', tache = ?1, reserve_jusqu = ?2
         WHERE ${cle} = (SELECT ${cle} FROM ${table} WHERE etat = 'attente' AND pas_avant <= ?3 ORDER BY demande_le LIMIT 1)
           AND (SELECT COUNT(*) FROM ${table} WHERE etat = 'cours') < ?4
         RETURNING tache`).bind(hasard(16), t + RESERVATION_RETOUR, t, RETOURS_MAX).first();
      if (!r) break;
      if (!await declencher(env, r.tache, etape).catch(() => false)) {
        await retourRate(env, r.tache);
        break;
      }
    }
  }
}

export async function avancer(env) {
  if (!await atelierJoignable(env)) return;
  await avancerRetours(env);
  await requeteEchec(env.DB, "reserve_jusqu < ?3", "delai", maintenant()).run();
  if (!env.GITHUB_JETON) return; // un atelier sur ordinateur viendra chercher les tâches
  const places = Number(env.EN_MEME_TEMPS) || 1;
  for (let i = 0; i < places; i++) {
    const lecon = await reserver(env, RESERVATION_LANCEMENT);
    if (!lecon) return;
    let lance = false;
    try {
      lance = await declencher(env, lecon.tache, lecon.dossier ? "2-video" : "complet");
    } catch (e) {
      console.error("GitHub injoignable");
    }
    if (!lance) {
      await requeteEchec(env.DB, "tache = ?3", "github", lecon.tache).run();
      return;
    }
  }
}
