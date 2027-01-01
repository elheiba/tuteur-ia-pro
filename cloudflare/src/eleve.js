import { avancer, avancerRetours, demanderRetour } from "./file.js";
import { exigerLivre, routesLivres } from "./livres.js";
import {
  MATIERES, DUREE_DEMANDE, DUREE_SESSION, Refus, age, corps, debutDuJour, empreinte, hasard, jetonValable, json, limiter, lireCode, maintenant, nouveauCode, simplifier,
} from "./outils.js";

export const CLASSES = ["5eme", "6eme", "7eme"];
export const SERIES = ["C", "D"];
export const LANGUES = ["arabe", "francais"];

const choix = (valeur, liste, nom) => {
  if (!liste.includes(valeur)) throw new Refus(400, `${nom} : choix inconnu.`);
  return valeur;
};

const cookie = (jeton, duree) =>
  `session=${jeton}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${duree}`;

const jetonRecu = (requete) =>
  (requete.headers.get("cookie") || "").match(/(?:^|;\s*)session=([0-9a-f]{64})(?:;|$)/)?.[1];

function nomAppareil(requete) {
  const ua = requete.headers.get("user-agent") || "";
  for (const [motif, nom] of [[/iPhone/, "iPhone"], [/iPad/, "iPad"], [/Android/, "Android"], [/Windows/, "Ordinateur Windows"], [/Macintosh/, "Mac"]]) {
    if (motif.test(ua)) return nom;
  }
  return "Autre appareil";
}

/** Crée une connexion en attente. Elle ne sert à rien avant l'accord du responsable. */
async function demanderConnexion(requete, env, eleveId) {
  const jeton = hasard(32);
  const session = await empreinte(jeton);
  const t = maintenant();
  await env.DB.batch([
    // Une seule demande par compte. Le téléphone déjà approuvé reste connecté.
    env.DB.prepare(`DELETE FROM sessions WHERE eleve_id = ?1
      AND empreinte NOT IN (SELECT session FROM appareils WHERE eleve_id = ?1)`).bind(eleveId),
    env.DB.prepare("DELETE FROM demandes WHERE eleve_id = ?").bind(eleveId),
    env.DB.prepare("INSERT INTO sessions (empreinte, eleve_id, expire_le) VALUES (?, ?, ?)")
      .bind(session, eleveId, t + DUREE_DEMANDE),
    env.DB.prepare("INSERT INTO demandes (session, eleve_id, appareil, cree_le) VALUES (?, ?, ?, ?)")
      .bind(session, eleveId, nomAppareil(requete), t),
  ]);
  return { "set-cookie": cookie(jeton, DUREE_SESSION) };
}

/** À chaque ouverture, le téléphone approuvé garde sa connexion plus longtemps. */
async function moi(requete, env, eleve) {
  if (!eleve.approuve) return json({ eleve: profil(eleve) });
  const jeton = jetonRecu(requete);
  await env.DB.prepare("UPDATE sessions SET expire_le = ? WHERE empreinte = ?")
    .bind(maintenant() + DUREE_SESSION, await empreinte(jeton)).run();
  return json({ eleve: profil(eleve) }, 200, { "set-cookie": cookie(jeton, DUREE_SESSION) });
}

async function eleveConnecte(requete, env) {
  const jeton = jetonRecu(requete);
  const eleve = jeton && await env.DB.prepare(
    `SELECT e.*, (SELECT a.session = s.empreinte FROM appareils a WHERE a.eleve_id = e.id) AS approuve FROM sessions s JOIN eleves e ON e.id = s.eleve_id WHERE s.empreinte = ? AND s.expire_le > ?`)
    .bind(await empreinte(jeton), maintenant()).first();
  if (!eleve) throw new Refus(401, "Connecte-toi avec ton code d'accès.");
  return eleve;
}

const limiterAdresse = async (requete, env, action, maximum) =>
  limiter(env.DB, `${action}:${await empreinte(`${requete.headers.get("cf-connecting-ip") || "local"}|${debutDuJour()}`)}`, maximum, 900);

const profil = (e) => ({ prenom: e.prenom, classe: e.classe, serie: e.serie, langue: e.langue, approuve: !!e.approuve });
const ATTENTES_MAX = 30;

/** Retour d'un élève déjà inscrit, avec son code personnel. */
async function entrer(requete, env) {
  await limiterAdresse(requete, env, "code", 20);
  const eleve = await env.DB.prepare("SELECT * FROM eleves WHERE empreinte = ?")
    .bind(await empreinte(lireCode((await corps(requete)).code))).first();
  if (!eleve) throw new Refus(401, "Ce code n'existe pas. Vérifie les lettres et les chiffres.");
  return json({ eleve: profil(eleve) }, 200, await demanderConnexion(requete, env, eleve.id));
}

/** 18 ans révolus, calculés ici avec la date du serveur. La date de naissance n'est jamais enregistrée. */
function exigerMajeur({ jour, mois, annee }) {
  const ans = age(jour, mois, annee);
  if (ans === null) throw new Refus(400, "Cette date n'existe pas. Vérifie le jour, le mois et l'année.");
  if (ans < 18) throw new Refus(403, "Interdit aux mineurs : il faut avoir 18 ans ou plus pour utiliser Tuteur IA.");
}

async function inscrire(requete, env) {
  const d = await corps(requete);
  exigerMajeur(d); // contrôlé une seconde fois ici : l'écran précédent peut être contourné
  await limiterAdresse(requete, env, "inscription", 20);
  if (env.CODE_GROUPE && lireCode(d.groupe) !== lireCode(env.CODE_GROUPE)) {
    throw new Refus(403, "Le code du groupe n'est pas bon.");
  }
  const prenom = String(d.prenom || "").trim().slice(0, 40);
  if (!prenom) throw new Refus(400, "Écris ton prénom.");
  const classe = choix(d.classe, CLASSES, "Classe");
  const serie = choix(d.serie, SERIES, "Série");
  const code = nouveauCode();
  const eleve = await env.DB.prepare(
    `INSERT INTO eleves (empreinte, prenom, classe, serie, majeur_le, cree_le)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE (SELECT COUNT(*) FROM appareils) < ?7
       AND (SELECT COUNT(*) FROM eleves) - (SELECT COUNT(*) FROM appareils) < ?8 RETURNING *`)
    .bind(await empreinte(lireCode(code)), prenom, classe, serie, new Date().toISOString().slice(0, 10), maintenant(),
      Number(env.COMPTES_MAX) || 10, ATTENTES_MAX).first();
  if (!eleve) throw new Refus(403, "Toutes les places sont prises pour le moment.");
  return json({ code, eleve: profil(eleve) }, 201, await demanderConnexion(requete, env, eleve.id));
}

async function sortir(requete, env) {
  const jeton = jetonRecu(requete);
  if (jeton) {
    const session = await empreinte(jeton);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM sessions WHERE empreinte = ?").bind(session),
      env.DB.prepare("DELETE FROM demandes WHERE session = ?").bind(session),
    ]);
  }
  return json({}, 200, { "set-cookie": cookie("", 0) });
}

async function changerProfil(requete, env, eleve) {
  const d = await corps(requete);
  const classe = choix(d.classe ?? eleve.classe, CLASSES, "Classe");
  const serie = choix(d.serie ?? eleve.serie, SERIES, "Série");
  const langue = choix(d.langue ?? eleve.langue, LANGUES, "Langue");
  await env.DB.prepare("UPDATE eleves SET classe = ?, serie = ?, langue = ? WHERE id = ?")
    .bind(classe, serie, langue, eleve.id).run();
  return json({ eleve: profil({ ...eleve, classe, serie, langue }) });
}

/** « pret » : une copie privée attend le téléphone. Sinon il faut d'abord la faire revenir de MEGA. */
const fichier = (l, type) => l[type] && {
  url: `/api/fichiers/${l.lecon_id}/${type}/${l[type]}`, octets: l[`${type}_octets`], pret: !!l[`${type}_pret`],
};

const presenter = (l) => ({
  id: l.id, texte: l.texte, date: l.cree_le, titre: l.titre, matiere: l.matiere, classe: l.classe, serie: l.serie,
  langue: l.langue, duree: l.duree, statut: l.statut, etape: l.etape, essais: l.echecs, echec: l.echec, place: l.place, relue: !!l.relue,
  pdf: fichier(l, "pdf"), video: fichier(l, "video"), retour: l.retour,
  vignette: l.vignette && `/api/fichiers/${l.lecon_id}/vignette/${l.vignette}`,
});

const SELECTION = `
  SELECT q.id, q.texte, q.cree_le, l.id AS lecon_id, l.titre, l.matiere, l.classe, l.serie, l.langue, l.duree,
    l.statut, l.etape, l.echecs,
    CASE WHEN l.statut = 'relancer' OR (l.statut = 'attente' AND l.pas_avant > unixepoch()) THEN COALESCE(l.raison, 'arret') END AS echec, l.relue, l.pdf, l.video, l.dossier, r.etat AS retour, substr(cv.cle, 10, 12) AS vignette,
    cp.octets AS pdf_octets, cp.expire_le > unixepoch() + 60 AS pdf_pret,
    cm.octets AS video_octets, cm.expire_le > unixepoch() + 60 AS video_pret,
    CASE WHEN l.statut = 'attente' THEN
      1 + (SELECT COUNT(*) FROM lecons x WHERE x.statut = 'cours' OR (x.statut = 'attente' AND x.cree_le < l.cree_le))
    END AS place
  FROM questions q JOIN lecons l ON l.id = q.lecon_id
    LEFT JOIN copies cp ON cp.lecon_id = l.id AND cp.type = 'pdf'
    LEFT JOIN copies cm ON cm.lecon_id = l.id AND cm.type = 'video'
    LEFT JOIN copies cv ON cv.lecon_id = l.id AND cv.type = 'vignette'
    LEFT JOIN recuperations r ON r.lecon_id = l.id
  WHERE q.eleve_id = ?1`;

async function uneQuestion(env, eleve, id) {
  const ligne = await env.DB.prepare(`${SELECTION} AND q.id = ?2`).bind(eleve.id, Number(id)).first();
  if (!ligne) throw new Refus(404, "Question introuvable.");
  return ligne;
}

async function listerQuestions(env, eleve) {
  const { results } = await env.DB.prepare(`${SELECTION} ORDER BY q.cree_le DESC, q.id DESC LIMIT 200`).bind(eleve.id).all();
  return json({ questions: results.map(presenter), pause: !jetonValable(env.ATELIER_TOKEN) });
}

async function poserQuestion(requete, env, eleve, ctx) {
  const d = await corps(requete);
  const suite = d.suite && await uneQuestion(env, eleve, d.suite); // question posée sous une leçon
  const matiere = suite ? suite.matiere : choix(d.matiere, MATIERES, "Matière");
  const langue = choix(d.langue, LANGUES, "Langue");
  const texte = String(d.texte || "").replace(/\s+/g, " ").trim();
  if (texte.length < 5) throw new Refus(400, "Écris une question un peu plus longue.");
  if (texte.length > 300) throw new Refus(400, "Ta question est trop longue : 300 caractères au plus.");
  // L'atelier reçoit au plus 300 caractères : le titre de la leçon est raccourci, jamais la question.
  const sujet = suite ? `${texte} (au sujet de : ${suite.titre || suite.texte}`.slice(0, 299) + ")" : texte;
  const t = maintenant();
  const cle = [eleve.classe, eleve.serie, matiere, langue, simplifier(sujet)].join("|");
  const limite = Number(env.LIMITE_PAR_JOUR) || 3;
  if (!await env.DB.prepare("SELECT 1 FROM lecons WHERE cle = ?").bind(cle).first()) await exigerLivre(env, ctx, eleve, matiere);

  // Crée la leçon seulement si elle n'existe pas et si la limite du jour le permet.
  await env.DB.prepare(
    `INSERT INTO lecons (cle, classe, serie, matiere, langue, sujet, demande_par, cree_le)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
     WHERE (SELECT COUNT(*) FROM lecons WHERE demande_par = ?7 AND cree_le >= ?9) < ?10
     ON CONFLICT (cle) DO NOTHING`)
    .bind(cle, eleve.classe, eleve.serie, matiere, langue, sujet, eleve.id, t, debutDuJour(), limite).run();
  const lecon = await env.DB.prepare("SELECT id FROM lecons WHERE cle = ?").bind(cle).first();
  if (!lecon) throw new Refus(429, `Tu as déjà demandé ${limite} nouvelles leçons aujourd'hui. Reviens demain.`);

  const question = await env.DB.prepare(
    `INSERT INTO questions (eleve_id, lecon_id, texte, cree_le) VALUES (?, ?, ?, ?)
     ON CONFLICT (eleve_id, lecon_id) DO UPDATE SET cree_le = excluded.cree_le RETURNING id`)
    .bind(eleve.id, lecon.id, texte, t).first();
  ctx.waitUntil(avancer(env));
  return json({ question: presenter(await uneQuestion(env, eleve, question.id)) }, 201);
}

async function relancer(env, eleve, id, ctx) {
  const q = await uneQuestion(env, eleve, id);
  if (!q.echec) throw new Refus(409, "Cette leçon est déjà en route.");
  await limiter(env.DB, `relance:${eleve.id}`, 10, 86400);
  // La même leçon reprend sa place dans la file : appuyer deux fois ne la lance pas deux fois.
  await env.DB.prepare(`UPDATE lecons SET statut = 'attente', pas_avant = 0, echecs = CASE WHEN statut = 'relancer' THEN 0 ELSE echecs END
    WHERE id = ? AND statut IN ('relancer', 'attente')`).bind(q.lecon_id).run();
  ctx.waitUntil(avancer(env));
  return json({ question: presenter(await uneQuestion(env, eleve, id)) });
}

/** L'élève rouvre une leçon qui n'est plus sur son téléphone, et la copie privée s'est effacée. */
async function recuperer(env, eleve, id, ctx) {
  const q = await uneQuestion(env, eleve, id);
  const absent = ["pdf", "video"].some((type) => q[type] && !q[`${type}_pret`]);
  if (absent) {
    if (!q.dossier) throw new Refus(409, "Ces fichiers ne sont plus disponibles. Préviens le responsable.");
    if (!q.retour || q.retour === "echec") await limiter(env.DB, `retour:${eleve.id}`, 10, 86400);
    await demanderRetour(env, "lecons", q.lecon_id);
    ctx.waitUntil(avancerRetours(env));
  }
  return json({ question: presenter(await uneQuestion(env, eleve, id)) });
}

async function signaler(requete, env, eleve, id) {
  const q = await uneQuestion(env, eleve, id);
  const texte = String((await corps(requete)).texte || "").trim().slice(0, 500);
  if (!texte) throw new Refus(400, "Explique l'erreur en quelques mots.");
  await limiter(env.DB, `signalement:${eleve.id}`, 10, 86400);
  await env.DB.prepare("INSERT INTO signalements (lecon_id, eleve_id, texte, cree_le) VALUES (?, ?, ?, ?)")
    .bind(q.lecon_id, eleve.id, texte, maintenant()).run();
  return json({}, 201);
}

const CONTENUS = { pdf: "application/pdf", video: "video/mp4", vignette: "image/jpeg" };

/** Le téléphone télécharge le fichier entier, puis le garde. Seul un élève qui a posé la question y a droit. */
async function lireFichier(env, eleve, leconId, type) {
  const c = CONTENUS[type] && await env.DB.prepare(
    `SELECT c.cle, c.empreinte FROM copies c JOIN questions q ON q.lecon_id = c.lecon_id
     WHERE c.lecon_id = ?1 AND c.type = ?2 AND q.eleve_id = ?3 AND (c.expire_le IS NULL OR c.expire_le > unixepoch())`)
    .bind(Number(leconId), type, eleve.id).first();
  if (!c) throw new Refus(404, "Fichier introuvable.");
  const contenu = await env.FICHIERS.get(c.cle, { type: "stream" });
  if (!contenu) throw new Refus(503, "Le fichier arrive. Réessaie dans une minute."); // KV met parfois un moment à le voir
  return new Response(contenu, {
    headers: {
      "content-type": CONTENUS[type],
      "cache-control": "private, no-store", // le téléphone le garde lui-même, voir app.js
      "x-content-type-options": "nosniff",
      "strict-transport-security": "max-age=31536000",
      ...(c.empreinte && { "x-sha256": c.empreinte }),
    },
  });
}

export async function routesEleve(requete, env, ctx, methode, [nom, id, action, numero]) {
  if (methode !== "GET" && requete.headers.get("origin") !== new URL(requete.url).origin) {
    throw new Refus(403, "Demande venue d'un autre site.");
  }
  const route = `${methode} ${nom}${id ? "/:id" : ""}${action ? `/${action}` : ""}`;
  if (route === "POST entrer") return entrer(requete, env);
  if (route === "POST age") {
    exigerMajeur(await corps(requete));
    return json({ groupe: !!env.CODE_GROUPE });
  }
  if (route === "POST inscription") return inscrire(requete, env);
  if (route === "POST sortir") return sortir(requete, env);

  const eleve = await eleveConnecte(requete, env);
  if (route === "GET moi") return moi(requete, env, eleve);
  // Contrôlé ici pour toutes les autres demandes : l'écran d'attente peut être contourné.
  if (!eleve.approuve) throw new Refus(403, "Cette connexion attend l'accord du responsable.");
  if (methode === "GET" && nom === "fichiers") return lireFichier(env, eleve, id, action);
  if (nom === "livres") return routesLivres(env, eleve, ctx, methode, [id, action, numero]);
  switch (route) {
    case "PUT moi": return changerProfil(requete, env, eleve);
    case "GET questions": return listerQuestions(env, eleve);
    case "POST questions": return poserQuestion(requete, env, eleve, ctx);
    case "GET questions/:id": return json({ question: presenter(await uneQuestion(env, eleve, id)) });
    case "POST questions/:id/relancer": return relancer(env, eleve, id, ctx);
    case "POST questions/:id/signaler": return signaler(requete, env, eleve, id);
    case "POST questions/:id/fichiers": return recuperer(env, eleve, id, ctx);
  }
  throw new Refus(404, "Page introuvable.");
}
