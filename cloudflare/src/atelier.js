import { avancer, retourRate, requeteEchec, reserver } from "./file.js";
import { routesTacheLivre, tacheLivre } from "./livres.js";
import { Refus, corps, exigerJeton, hasard, json, maintenant } from "./outils.js";

const ETAPES = ["script", "pdf", "voix", "animations", "montage", "depot"];
const RESERVATION = 60 * 60;
/** Taille maximale en octets : une valeur de Workers KV ne dépasse pas 25 Mio. */
const TYPES = { pdf: 24e6, video: 24e6, vignette: 60e3 };
const GARDE_COPIE = 3 * 86400; // la copie privée s'efface ensuite toute seule ; l'original reste sur MEGA

/** Ce que l'atelier reçoit : jamais le prénom. Kaggle est réservé au compte du propriétaire. */
async function demande(env, l) {
  const auteur = await env.DB.prepare("SELECT kaggle FROM eleves WHERE id = ?").bind(l.demande_par).first();
  return json({
    tache: l.tache, sujet: l.sujet, classe: l.classe, serie: l.serie, matiere: l.matiere, langue: l.langue,
    dossier: l.dossier, kaggle: !!auteur?.kaggle,
    ...(l.recuperation && { fichiers: await manquants(env, l) }),
  });
}

/** Les fichiers d'une leçon qui n'ont plus de copie privée. */
async function manquants(env, l) {
  const { results } = await env.DB.prepare("SELECT type FROM copies WHERE lecon_id = ? AND expire_le > ?")
    .bind(l.id, maintenant() + 3600).all();
  return ["pdf", "video"].filter((type) => l[type] && !results.some((c) => c.type === type));
}

/** La tâche, si sa réservation tient encore. Un ancien lancement reçoit 409 et doit s'arrêter. */
async function enCours(env, tache) {
  const t = maintenant();
  const l = await env.DB.prepare("SELECT * FROM lecons WHERE tache = ? AND statut = 'cours' AND reserve_jusqu > ?")
    .bind(tache, t).first()
    || await env.DB.prepare(
      `SELECT l.*, r.tache, 1 AS recuperation FROM recuperations r JOIN lecons l ON l.id = r.lecon_id
       WHERE r.tache = ? AND r.etat = 'cours' AND r.reserve_jusqu > ?`).bind(tache, t).first();
  if (!l) throw new Refus(409, "Tâche finie ou réservation expirée.");
  return l;
}

const texteCourt = (v, n) => (v === undefined || v === null || v === "" ? null : String(v).slice(0, n));

async function progres(requete, env, tache) {
  const d = await corps(requete);
  if (d.etape && !ETAPES.includes(d.etape)) throw new Refus(400, "Étape inconnue.");
  const minutes = Math.min(350, Math.max(1, Number(d.minutes) || 60));
  const l = await enCours(env, tache);
  if (l.recuperation) return json({});
  const r = await env.DB.prepare(
    `UPDATE lecons SET etape = COALESCE(?, etape), reserve_jusqu = ?, dossier = COALESCE(?, dossier)
     WHERE id = ? AND tache = ? AND statut = 'cours'`)
    .bind(d.etape || null, maintenant() + minutes * 60, texteCourt(d.dossier, 300), l.id, tache).run();
  if (!r.meta.changes) throw new Refus(409, "Tâche finie ou réservation expirée.");
  return json({});
}

/** Reçoit un fichier et le met à disposition du téléphone, sans adresse publique. */
async function deposer(requete, env, tache, type) {
  if (!TYPES[type]) throw new Refus(404, "Type de fichier inconnu.");
  const l = await enCours(env, tache);
  const octets = Number(requete.headers.get("content-length"));
  if (!octets) throw new Refus(411, "Fichier vide ou taille absente.");
  if (octets > TYPES[type]) throw new Refus(413, `Fichier trop lourd : ${TYPES[type]} octets au plus.`);
  const empreinte = requete.headers.get("x-sha256")?.toLowerCase() || null;
  if (empreinte && !/^[0-9a-f]{64}$/.test(empreinte)) throw new Refus(400, "X-Sha256 illisible.");
  const cle = `${type}/${hasard(16)}`; // nouveau nom à chaque envoi : KV peut relire un moment l'ancienne valeur
  const permanent = type === "vignette";
  await env.FICHIERS.put(cle, requete.body, permanent ? {} : { expirationTtl: GARDE_COPIE });
  try {
    await enCours(env, tache); // la réservation a pu expirer pendant l'envoi
  } catch (e) {
    await env.FICHIERS.delete(cle);
    throw e;
  }
  const ancienne = await env.DB.prepare("SELECT cle FROM copies WHERE lecon_id = ? AND type = ?").bind(l.id, type).first();
  const ecritures = [env.DB.prepare(
    `INSERT INTO copies (lecon_id, type, cle, octets, empreinte, expire_le) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (lecon_id, type) DO UPDATE SET cle = excluded.cle, octets = excluded.octets,
       empreinte = excluded.empreinte, expire_le = excluded.expire_le`)
    .bind(l.id, type, cle, octets, empreinte, permanent ? null : maintenant() + GARDE_COPIE)];
  // Une récupération garde la version : les téléphones qui ont déjà le fichier ne le retéléchargent pas.
  if (!permanent && !l.recuperation) {
    ecritures.push(env.DB.prepare(`UPDATE lecons SET ${type} = ? WHERE id = ? AND tache = ?`).bind(hasard(6), l.id, tache));
  }
  await env.DB.batch(ecritures);
  if (ancienne) await env.FICHIERS.delete(ancienne.cle);
  return json({}, 201);
}

async function finirRecuperation(env, l, d) {
  if (d.statut === "prete") {
    const reste = await manquants(env, l);
    if (reste.length) throw new Refus(400, `Fichier non reçu : ${reste.join(", ")}.`);
    await env.DB.prepare("DELETE FROM recuperations WHERE tache = ?").bind(l.tache).run();
  } else if (d.statut === "echec") {
    await retourRate(env, l.tache);
  } else {
    throw new Refus(400, "Statut inconnu.");
  }
}

async function resultat(requete, env, tache, ctx) {
  const d = await corps(requete);
  const l = await enCours(env, tache);
  if (l.recuperation) {
    await finirRecuperation(env, l, d);
    ctx.waitUntil(avancer(env));
    return json({});
  }
  let r;
  if (d.statut === "echec") {
    r = await requeteEchec(env.DB, "tache = ?3", texteCourt(d.raison, 40), tache).run();
  } else if (d.statut === "refusee") {
    r = await env.DB.prepare(
      "UPDATE lecons SET statut = 'refusee', tache = NULL, reserve_jusqu = NULL, etape = NULL WHERE tache = ? AND statut = 'cours'")
      .bind(tache).run();
  } else if (d.statut === "prete") {
    const absent = ["video", "dossier"].filter((nom) => !l[nom]);
    if (absent.length) throw new Refus(400, `Il manque : ${absent.join(", ")}.`);
    r = await env.DB.prepare(
      `UPDATE lecons SET statut = 'prete', titre = ?, chapitre = ?, duree = ?, modele = ?,
         tache = NULL, reserve_jusqu = NULL, etape = NULL, raison = NULL WHERE tache = ? AND statut = 'cours'`)
      .bind(texteCourt(d.titre, 200), texteCourt(d.chapitre, 200), Math.round(Number(d.duree)) || null, texteCourt(d.modele, 60), tache).run();
  } else {
    throw new Refus(400, "Statut inconnu.");
  }
  if (!r.meta.changes) throw new Refus(409, "Tâche finie ou réservation expirée.");
  ctx.waitUntil(avancer(env));
  return json({});
}

export async function routesAtelier(requete, env, ctx, methode, [nom, tache, action, type]) {
  await exigerJeton(requete, env.ATELIER_TOKEN);
  if (methode === "POST" && nom === "suivante" && !tache) {
    const l = await reserver(env, RESERVATION);
    return l ? demande(env, l) : new Response(null, { status: 204 });
  }
  if (nom !== "taches" || !/^[0-9a-f]{32}$/.test(tache || "")) throw new Refus(404, "Tâche introuvable.");
  const livre = await tacheLivre(env, tache);
  if (livre) {
    const reponse = await routesTacheLivre(requete, env, livre, methode, action, type, () => retourRate(env, tache));
    if (action === "resultat") ctx.waitUntil(avancer(env));
    return reponse;
  }
  if (methode === "PUT" && action === "fichiers") return deposer(requete, env, tache, type);
  if (methode === "POST" && action === "prendre") {
    const l = await enCours(env, tache);
    if (l.recuperation) return demande(env, l);
    await env.DB.prepare("UPDATE lecons SET reserve_jusqu = ? WHERE id = ? AND tache = ?")
      .bind(maintenant() + RESERVATION, l.id, tache).run();
    return demande(env, l);
  }
  if (methode === "POST" && action === "progres") return progres(requete, env, tache);
  if (methode === "POST" && action === "resultat") return resultat(requete, env, tache, ctx);
  throw new Refus(404, "Appel inconnu.");
}
