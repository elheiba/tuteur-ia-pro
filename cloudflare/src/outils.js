export class Refus extends Error {
  constructor(statut, message) {
    super(message);
    this.statut = statut;
  }
}

export const maintenant = () => Math.floor(Date.now() / 1000);
export const debutDuJour = () => Math.floor(Date.now() / 86400000) * 86400;

/** Une connexion approuvée dure 400 jours, prolongés à chaque ouverture. Une demande attend 7 jours. */
export const DUREE_SESSION = 400 * 86400;
export const DUREE_DEMANDE = 7 * 86400;

export function json(donnees, statut = 200, entetes = {}) {
  return new Response(JSON.stringify(donnees), {
    status: statut,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "strict-transport-security": "max-age=31536000",
      ...entetes,
    },
  });
}

export const MATIERES = ["maths", "physique", "chimie", "sciences-naturelles", "francais", "anglais"];

export async function corps(requete, maximum = 20000) {
  if (Number(requete.headers.get("content-length") || 0) > maximum) throw new Refus(413, "Demande trop longue.");
  try {
    const texte = await requete.text();
    const donnees = texte ? JSON.parse(texte) : {};
    if (donnees && typeof donnees === "object" && !Array.isArray(donnees)) return donnees;
  } catch {}
  throw new Refus(400, "Demande illisible.");
}

const hex = (octets) => [...octets].map((o) => o.toString(16).padStart(2, "0")).join("");
export const hasard = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));

const sha256 = (texte) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(texte));
export const empreinte = async (texte) => hex(new Uint8Array(await sha256(texte)));

export const jetonValable = (jeton) => (jeton || "").length >= 24;

/** Vérifie « Authorization: Bearer … » sans révéler où la comparaison échoue. */
export async function exigerJeton(requete, attendu) {
  const recu = (requete.headers.get("authorization") || "").replace(/^Bearer /, "");
  if (!jetonValable(attendu)) throw new Refus(503, "Jeton absent ou trop court dans les secrets du Worker.");
  const [a, b] = await Promise.all([sha256(recu), sha256(attendu)]);
  if (!crypto.subtle.timingSafeEqual(a, b)) throw new Refus(401, "Accès refusé.");
}

// Sans 0, O, 1, I ni L, faciles à confondre.
const LETTRES = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function nouveauCode() {
  let code = "";
  while (code.length < 12) {
    const [o] = crypto.getRandomValues(new Uint8Array(1));
    if (o < 248) code += LETTRES[o % 31]; // 248 = 8 × 31 : chaque lettre a la même chance
  }
  return code.match(/.{4}/g).join("-");
}

export const lireCode = (code) => String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Âge en années révolues, à la date du serveur (UTC, l'heure de Nouakchott). null si la date n'existe pas. */
export function age(jour, mois, annee, aujourdhui = new Date()) {
  const [j, m, a] = [jour, mois, annee].map(Number);
  if (![j, m, a].every(Number.isInteger) || a < 1900) return null;
  const date = new Date(Date.UTC(a, m - 1, j));
  if (date.getUTCFullYear() !== a || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== j) return null;
  if (date > aujourdhui) return null;
  const avant = aujourdhui.getUTCMonth() + 1 < m || (aujourdhui.getUTCMonth() + 1 === m && aujourdhui.getUTCDate() < j);
  return aujourdhui.getUTCFullYear() - a - (avant ? 1 : 0);
}

/** Même question malgré les majuscules, les accents ou un « ? » final. Les signes de calcul comptent. */
export function simplifier(texte) {
  return texte.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[’`]/g, "'").replace(/\s+/g, " ").replace(/[\s?.!؟]+$/u, "").trim();
}

/** Compte un essai et refuse au-delà de la limite. */
export async function limiter(db, cle, maximum, duree) {
  const t = maintenant();
  const ligne = await db.prepare(
    `INSERT INTO compteurs (cle, nombre, expire_le) VALUES (?1, 1, ?2)
     ON CONFLICT (cle) DO UPDATE SET
       nombre = CASE WHEN expire_le <= ?3 THEN 1 ELSE nombre + 1 END,
       expire_le = CASE WHEN expire_le <= ?3 THEN ?2 ELSE expire_le END
     RETURNING nombre`).bind(cle, t + duree, t).first();
  if (ligne.nombre > maximum) throw new Refus(429, "Trop d'essais. Réessaie plus tard.");
}
