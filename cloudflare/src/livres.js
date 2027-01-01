import { avancerRetours, demanderRetour } from "./file.js";
import { MATIERES, Refus, corps, hasard, json, limiter, maintenant } from "./outils.js";

/**
 * Les livres restent sur MEGA. L'atelier envoie d'abord leur liste, puis, à la demande, un livre en morceaux :
 * une valeur de Workers KV ne dépasse pas 25 Mio. Le téléphone rassemble les morceaux et garde le livre.
 */
const MORCEAU = 24e6;
const GARDE = 7 * 86400;
const FRAICHEUR = 86400; // la liste est relue chaque jour
const PLACE = 600e6; // sur 1 Go gratuit, partagé avec les leçons
const CLASSES = ["5eme", "6eme", "7eme"];
const SERIES = ["C", "D"];
const LISTE = "liste-livres-5"; // changer ce nom fait relire la liste sur MEGA

// --- Atelier ------------------------------------------------------------------

/** La tâche d'un livre, si sa réservation tient encore. Livre 0 : la liste. */
export async function tacheLivre(env, tache) {
  return env.DB.prepare(
    `SELECT t.livre_id, t.tache, l.chemin, l.octets, l.version FROM taches_livres t LEFT JOIN livres l ON l.id = t.livre_id
     WHERE t.tache = ? AND t.etat = 'cours' AND t.reserve_jusqu > ?`).bind(tache, maintenant()).first();
}

async function recevoirListe(requete, env, t) {
  if (t.livre_id) throw new Refus(400, "Cette tâche concerne un seul livre.");
  const { livres } = await corps(requete, 500000);
  if (!Array.isArray(livres) || livres.length > 500) throw new Refus(400, "Liste illisible.");
  const propres = livres.map((l) => {
    const siennes = SERIES.filter((s) => l?.series?.includes?.(s));
    const series = siennes.length ? siennes : SERIES; // sans série : un livre commun
    const propre = {
      chemin: String(l?.chemin || ""), octets: Number(l?.octets), version: String(l?.version || ""),
      classes: CLASSES.filter((c) => l?.classes?.includes?.(c)).flatMap((c) => series.map((s) => `${c}-${s}`)), matieres: MATIERES.filter((m) => l?.matieres?.includes?.(m)),
    };
    if (!propre.chemin.toLowerCase().endsWith(".pdf") || propre.chemin.length > 500 || !Number.isInteger(propre.octets) || propre.octets < 1
      || !/^[0-9a-f]{12}$/.test(propre.version)) throw new Refus(400, "Livre illisible dans la liste.");
    return propre;
  });
  const vu = maintenant();
  await env.DB.batch([
    ...propres.map((l) => env.DB.prepare(
      `INSERT INTO livres (chemin, classes, matieres, octets, version, vu_le) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (chemin) DO UPDATE SET classes = excluded.classes, matieres = excluded.matieres, octets = excluded.octets,
         parties = CASE WHEN version = excluded.version THEN parties END, version = excluded.version, vu_le = excluded.vu_le`)
      .bind(l.chemin, l.classes.join(" "), l.matieres.join(" "), l.octets, l.version, vu)),
    env.DB.prepare("DELETE FROM livres WHERE vu_le < ?").bind(vu),
    env.DB.prepare("INSERT INTO compteurs (cle, nombre, expire_le) VALUES (?2, 1, ?1) ON CONFLICT (cle) DO UPDATE SET expire_le = ?1")
      .bind(vu + FRAICHEUR, LISTE),
  ]);
  return json({}, 201);
}

/** Retire les livres les plus anciens s'il n'y a plus de place. Ils restent sur MEGA. */
async function faireDeLaPlace(env, livreId, octets) {
  const { results } = await env.DB.prepare(
    `SELECT livre_id, SUM(octets) AS octets FROM morceaux WHERE expire_le > ? GROUP BY livre_id ORDER BY MAX(expire_le)`).bind(maintenant()).all();
  let total = results.reduce((n, l) => n + l.octets, octets);
  for (const l of results) {
    if (total <= PLACE) return;
    if (l.livre_id === livreId) continue;
    const { results: cles } = await env.DB.prepare("DELETE FROM morceaux WHERE livre_id = ? RETURNING cle").bind(l.livre_id).all();
    await Promise.all(cles.map(({ cle }) => env.FICHIERS.delete(cle)));
    total -= l.octets;
  }
}

async function recevoirMorceau(requete, env, t, numero) {
  if (!t.chemin) throw new Refus(400, "Cette tâche n'attend pas de fichier.");
  const octets = Number(requete.headers.get("content-length"));
  if (!octets) throw new Refus(411, "Fichier vide ou taille absente.");
  if (octets > MORCEAU || numero > 40) throw new Refus(413, `Morceau trop lourd : ${MORCEAU} octets au plus.`);
  await faireDeLaPlace(env, t.livre_id, octets);
  const cle = `livre/${hasard(16)}`;
  await env.FICHIERS.put(cle, requete.body, { expirationTtl: GARDE });
  if (!await tacheLivre(env, t.tache)) { // la réservation a pu expirer pendant l'envoi
    await env.FICHIERS.delete(cle);
    throw new Refus(409, "Tâche finie ou réservation expirée.");
  }
  const ancien = await env.DB.prepare("SELECT cle FROM morceaux WHERE livre_id = ? AND numero = ?").bind(t.livre_id, numero).first();
  await env.DB.prepare(
    `INSERT INTO morceaux (livre_id, numero, version, cle, octets, expire_le) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (livre_id, numero) DO UPDATE SET version = excluded.version, cle = excluded.cle, octets = excluded.octets, expire_le = excluded.expire_le`)
    .bind(t.livre_id, numero, t.version, cle, octets, maintenant() + GARDE).run();
  if (ancien) await env.FICHIERS.delete(ancien.cle);
  return json({}, 201);
}

/** Le livre est prêt quand tous ses morceaux sont là et font le bon poids. */
async function finirLivre(env, t, parties) {
  if (t.livre_id) {
    const n = Number(parties);
    const { nombre, octets } = await env.DB.prepare(
      "SELECT COUNT(*) AS nombre, SUM(octets) AS octets FROM morceaux WHERE livre_id = ? AND version = ? AND numero <= ? AND expire_le > ?")
      .bind(t.livre_id, t.version, n || 0, maintenant()).first();
    if (!n || nombre !== n || octets !== t.octets) throw new Refus(400, "Livre incomplet.");
    await env.DB.prepare("UPDATE livres SET parties = ? WHERE id = ? AND version = ?").bind(n, t.livre_id, t.version).run();
  } else if (!await env.DB.prepare("SELECT 1 FROM compteurs WHERE cle = ? AND expire_le > ?").bind(LISTE, maintenant()).first()) {
    throw new Refus(400, "Liste non reçue.");
  }
  await env.DB.prepare("DELETE FROM taches_livres WHERE tache = ?").bind(t.tache).run();
}

/** Les appels de l'atelier pour une tâche de livre. La fin est décidée par « echouer », commun à toutes les récupérations. */
export async function routesTacheLivre(requete, env, t, methode, action, type, echouer) {
  if (methode === "POST" && action === "prendre") return json({ tache: t.tache, livre: t.chemin });
  if (methode === "POST" && action === "progres") return json({});
  if (methode === "POST" && action === "catalogue") return recevoirListe(requete, env, t);
  const numero = Number(/^partie-([1-9]\d?)$/.exec(type || "")?.[1]);
  if (methode === "PUT" && action === "fichiers" && numero) return recevoirMorceau(requete, env, t, numero);
  if (methode === "POST" && action === "resultat") {
    const d = await corps(requete);
    if (d.statut === "prete") await finirLivre(env, t, d.parties);
    else if (d.statut === "echec") await echouer();
    else throw new Refus(400, "Statut inconnu.");
    return json({});
  }
  throw new Refus(404, "Appel inconnu.");
}

// --- Élève --------------------------------------------------------------------

const SELECTION = `
  SELECT l.id, l.chemin, l.classes, l.matieres, l.octets, l.version, l.parties, t.etat,
    l.parties = (SELECT COUNT(*) FROM morceaux m WHERE m.livre_id = l.id AND m.version = l.version
      AND m.numero <= l.parties AND m.expire_le > unixepoch() + 600) AS pret
  FROM livres l LEFT JOIN taches_livres t ON t.livre_id = l.id`;

/** Dans la table, « classes » contient par exemple « 5eme-C 5eme-D » pour un livre commun de 5e. */
const groupe = (eleve) => `${eleve.classe}-${eleve.serie}`;

const presenter = (l) => ({
  id: l.id, nom: l.chemin.split("/").at(-1).slice(0, -4).replaceAll("_", " "), matieres: l.matieres.split(" ").filter(Boolean),
  octets: l.octets, version: l.version, parties: l.pret ? l.parties : null, retour: l.etat,
});

/** Redemande la liste à MEGA si elle manque ou si elle a plus d'un jour. Après trois échecs, nouvel essai six heures plus tard. */
export async function demanderListe(env, ctx, forcer = false) {
  const recente = await env.DB.prepare("SELECT 1 FROM compteurs WHERE cle = ? AND expire_le > ?").bind(LISTE, maintenant()).first();
  if (recente && !forcer) return;
  const { ancien } = await env.DB.prepare("SELECT COUNT(*) AS ancien FROM taches_livres WHERE livre_id = 0 AND demande_le < ?").bind(maintenant() - 6 * 3600).first();
  await demanderRetour(env, "livres", 0, forcer || ancien > 0);
  ctx.waitUntil(avancerRetours(env));
}

/** Les livres communs de la classe inscrite dans le profil, et ceux de sa série. */
async function lister(env, eleve, ctx) {
  await demanderListe(env, ctx);
  const [livres, liste] = await env.DB.batch([
    env.DB.prepare(`${SELECTION} WHERE instr(l.classes, ?) ORDER BY l.chemin`).bind(groupe(eleve)),
    env.DB.prepare("SELECT etat FROM taches_livres WHERE livre_id = 0"),
  ]);
  return json({ livres: livres.results.map(presenter), liste: liste.results[0]?.etat || null });
}

/**
 * Sans livre de la matière, la leçon échouerait à chaque essai : autant le dire avant d'user une question du jour.
 * Un livre sans matière reconnue ne sert à aucune leçon. Tant que la liste est inconnue, rien n'est bloqué.
 */
export async function exigerLivre(env, ctx, eleve, matiere) {
  const liste = await env.DB.prepare("SELECT expire_le FROM compteurs WHERE cle = ? AND expire_le > ?").bind(LISTE, maintenant()).first();
  if (!liste) return;
  const livre = await env.DB.prepare("SELECT 1 FROM livres WHERE instr(classes, ?) AND instr(matieres, ?)").bind(groupe(eleve), matiere).first();
  if (livre) return;
  // Un livre a pu être ajouté depuis : la liste est relue, au plus toutes les dix minutes.
  if (liste.expire_le - FRAICHEUR < maintenant() - 600) await demanderListe(env, ctx, true);
  throw new Refus(409, "Il n'y a pas encore de livre de cette matière pour ta classe. Choisis une autre matière, ou réessaie plus tard.");
}

async function lireLivre(env, eleve, id) {
  const l = await env.DB.prepare(`${SELECTION} WHERE l.id = ? AND instr(l.classes, ?)`).bind(Number(id), groupe(eleve)).first();
  if (!l) throw new Refus(404, "Ce livre n'est plus dans la liste.");
  return l;
}

async function demanderLivre(env, eleve, id, ctx) {
  const l = await lireLivre(env, eleve, id);
  if (!l.pret) {
    if (!l.etat || l.etat === "echec") await limiter(env.DB, `livre:${eleve.id}`, 10, 86400);
    await demanderRetour(env, "livres", l.id, true);
    ctx.waitUntil(avancerRetours(env));
  }
  return json({ livre: presenter(await lireLivre(env, eleve, id)) });
}

async function lireMorceau(env, id, version, numero) {
  const m = await env.DB.prepare(
    "SELECT cle, octets FROM morceaux WHERE livre_id = ? AND version = ? AND numero = ? AND expire_le > ?")
    .bind(Number(id), version, Number(numero), maintenant()).first();
  if (!m) throw new Refus(404, "Livre introuvable.");
  const contenu = await env.FICHIERS.get(m.cle, { type: "stream" });
  if (!contenu) throw new Refus(503, "Le livre arrive. Réessaie dans une minute."); // KV met parfois un moment à le voir
  return new Response(contenu, {
    headers: {
      "content-type": "application/pdf", "x-octets": String(m.octets), "cache-control": "private, no-store",
      "x-content-type-options": "nosniff", "strict-transport-security": "max-age=31536000",
    },
  });
}

/** /api/livres. L'élève est déjà connecté et accepté. */
export async function routesLivres(env, eleve, ctx, methode, [id, version, numero]) {
  if (methode === "GET" && !id) return lister(env, eleve, ctx);
  if (methode === "GET" && id && !version) return json({ livre: presenter(await lireLivre(env, eleve, id)) });
  if (methode === "GET" && numero) return lireMorceau(env, id, version, numero);
  if (methode === "POST" && id === "liste" && !version) {
    await limiter(env.DB, `livre:${eleve.id}`, 10, 86400);
    await demanderListe(env, ctx, true);
    return lister(env, eleve, ctx);
  }
  if (methode === "POST" && id && !version) return demanderLivre(env, eleve, id, ctx);
  throw new Refus(404, "Page introuvable.");
}
