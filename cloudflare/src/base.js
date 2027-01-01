/**
 * Les tables. Le Worker crée lui-même celles qui manquent : rien n'est à coller dans la console, et rien n'est effacé.
 *
 * lecons : une réponse partagée. La file d'attente est la colonne « statut ». « pdf » et « video » portent la version
 *   du fichier, « dossier » l'endroit où il est rangé sur MEGA.
 * copies : la copie privée et temporaire d'un fichier, dans Workers KV, pour que le téléphone la télécharge.
 * recuperations : les leçons dont il faut aller rechercher les fichiers sur MEGA.
 * livres : la liste des livres rangés sur MEGA. morceaux : leur copie privée et temporaire.
 * taches_livres : les livres à aller chercher ; le numéro 0 est la liste elle-même.
 * appareils : le seul téléphone approuvé de chaque compte. demandes : les connexions qui attendent un accord.
 */
const TABLES = [
  `CREATE TABLE IF NOT EXISTS eleves (
  id INTEGER PRIMARY KEY,
  empreinte TEXT NOT NULL UNIQUE,
  prenom TEXT NOT NULL,
  classe TEXT NOT NULL,
  serie TEXT NOT NULL,
  langue TEXT NOT NULL DEFAULT 'arabe',
  kaggle INTEGER NOT NULL DEFAULT 0,
  majeur_le TEXT NOT NULL,
  cree_le INTEGER NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS sessions (
  empreinte TEXT PRIMARY KEY,
  eleve_id INTEGER NOT NULL REFERENCES eleves(id) ON DELETE CASCADE,
  expire_le INTEGER NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS lecons (
  id INTEGER PRIMARY KEY,
  cle TEXT NOT NULL UNIQUE,
  classe TEXT NOT NULL,
  serie TEXT NOT NULL,
  matiere TEXT NOT NULL,
  langue TEXT NOT NULL,
  sujet TEXT NOT NULL,
  titre TEXT,
  chapitre TEXT,
  duree INTEGER,
  modele TEXT,
  statut TEXT NOT NULL DEFAULT 'attente' CHECK (statut IN ('attente', 'cours', 'prete', 'relancer', 'refusee')),
  etape TEXT,
  echecs INTEGER NOT NULL DEFAULT 0,
  raison TEXT,
  pas_avant INTEGER NOT NULL DEFAULT 0,
  tache TEXT UNIQUE,
  reserve_jusqu INTEGER,
  lance_le INTEGER,
  dossier TEXT,
  pdf TEXT,
  video TEXT,
  relue INTEGER NOT NULL DEFAULT 0,
  demande_par INTEGER,
  cree_le INTEGER NOT NULL
)`,
  `CREATE INDEX IF NOT EXISTS lecons_file ON lecons (statut, pas_avant, cree_le)`,
  `CREATE INDEX IF NOT EXISTS lecons_demande ON lecons (demande_par, cree_le)`,
  `CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY,
  eleve_id INTEGER NOT NULL REFERENCES eleves(id) ON DELETE CASCADE,
  lecon_id INTEGER NOT NULL REFERENCES lecons(id),
  texte TEXT NOT NULL,
  cree_le INTEGER NOT NULL,
  UNIQUE (eleve_id, lecon_id)
)`,
  `CREATE TABLE IF NOT EXISTS signalements (
  id INTEGER PRIMARY KEY,
  lecon_id INTEGER NOT NULL REFERENCES lecons(id),
  eleve_id INTEGER REFERENCES eleves(id) ON DELETE CASCADE,
  texte TEXT NOT NULL,
  cree_le INTEGER NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS compteurs (
  cle TEXT PRIMARY KEY,
  nombre INTEGER NOT NULL,
  expire_le INTEGER NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS appareils (
  eleve_id INTEGER PRIMARY KEY REFERENCES eleves(id) ON DELETE CASCADE,
  session TEXT NOT NULL,
  le INTEGER NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS demandes (
  session TEXT PRIMARY KEY,
  eleve_id INTEGER NOT NULL REFERENCES eleves(id) ON DELETE CASCADE,
  appareil TEXT NOT NULL,
  cree_le INTEGER NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS copies (
  lecon_id INTEGER NOT NULL REFERENCES lecons(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  cle TEXT NOT NULL,
  octets INTEGER NOT NULL,
  empreinte TEXT,
  expire_le INTEGER,
  PRIMARY KEY (lecon_id, type)
)`,
  `CREATE TABLE IF NOT EXISTS recuperations (
  lecon_id INTEGER PRIMARY KEY REFERENCES lecons(id) ON DELETE CASCADE,
  etat TEXT NOT NULL CHECK (etat IN ('attente', 'cours', 'echec')),
  tache TEXT UNIQUE,
  echecs INTEGER NOT NULL DEFAULT 0,
  pas_avant INTEGER NOT NULL DEFAULT 0,
  reserve_jusqu INTEGER,
  demande_le INTEGER NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS livres (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chemin TEXT NOT NULL UNIQUE,
  classes TEXT NOT NULL,
  matieres TEXT NOT NULL,
  octets INTEGER NOT NULL,
  version TEXT NOT NULL,
  parties INTEGER,
  vu_le INTEGER NOT NULL
)`,
  `CREATE TABLE IF NOT EXISTS morceaux (
  livre_id INTEGER NOT NULL,
  numero INTEGER NOT NULL,
  version TEXT NOT NULL,
  cle TEXT NOT NULL,
  octets INTEGER NOT NULL,
  expire_le INTEGER NOT NULL,
  PRIMARY KEY (livre_id, numero)
)`,
  `CREATE TABLE IF NOT EXISTS taches_livres (
  livre_id INTEGER PRIMARY KEY,
  etat TEXT NOT NULL CHECK (etat IN ('attente', 'cours', 'echec')),
  tache TEXT UNIQUE,
  echecs INTEGER NOT NULL DEFAULT 0,
  pas_avant INTEGER NOT NULL DEFAULT 0,
  reserve_jusqu INTEGER,
  demande_le INTEGER NOT NULL
)`,
];

let pretes;

export function preparerBase(env) {
  pretes ||= env.DB.batch(TABLES.map((sql) => env.DB.prepare(sql))).catch((e) => {
    pretes = null;
    throw e;
  });
  return pretes;
}
