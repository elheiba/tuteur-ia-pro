import { icone } from "./icones.js";
import { afficherPdf, preparerLecteur } from "./lecteur.js";

const MATIERES = { maths: "Maths", physique: "Physique", chimie: "Chimie", "sciences-naturelles": "Sciences nat.", francais: "Français", anglais: "Anglais" };
const CLASSES = { "5eme": "5e", "6eme": "6e", "7eme": "7e" };
const LANGUES = { arabe: "Arabe", francais: "Français" };
const ETAPES = {
  lancement: "Démarrage", script: "Écriture de la leçon", pdf: "Création du PDF", voix: "Création de la voix",
  animations: "Création des animations", montage: "Montage de la vidéo", depot: "Dernières vérifications",
};
/** Ce que l'élève lit quand la préparation a échoué. */
const ECHECS = {
  gemini: "L'IA ne répond pas ou elle est trop demandée.", voix: "La voix n'a pas pu être créée.",
  montage: "La vidéo n'a pas pu être montée.", depot: "La leçon n'a pas pu être rangée.", github: "La préparation n'a pas pu démarrer.",
  livre: "Le livre de cette matière n'est pas encore disponible pour ta classe.",
};
const FICHIERS = "fichiers-v1";
const ecran = document.getElementById("ecran");
const menu = document.getElementById("menu");

let eleve = null;
let questions = [];
let page = "chat";
let filtre = "toutes";
let horsLigne = new Set(); // adresses réellement présentes sur ce téléphone
let minuterie;
let livres = [];
let ouverte = null; // la leçon ou le livre affiché. « fermer » : ce qu'il faut libérer en quittant la page
let recherche = "";
let enPause = false; // un réglage manque côté serveur : rien ne se prépare
let version; // celle du serveur à l'ouverture de la page
let perimee = false;

// --- Outils -----------------------------------------------------------------

/** Crée un élément. Le texte passe toujours par textContent : une question ne peut pas injecter de HTML. */
function el(balise, attributs = {}, ...enfants) {
  const e = document.createElement(balise);
  for (const [nom, valeur] of Object.entries(attributs)) {
    if (valeur === false || valeur == null) continue;
    if (nom.startsWith("on")) e.addEventListener(nom.slice(2), valeur);
    else if (valeur === true) e.setAttribute(nom, "");
    else e.setAttribute(nom, valeur);
  }
  e.append(...enfants.flat().filter((x) => x != null && x !== false));
  return e;
}

class ErreurServeur extends Error {
  constructor(message, statut) { super(message); this.statut = statut; }
}

async function api(methode, chemin, donnees) {
  let r;
  try {
    r = await fetch(`/api/${chemin}`, {
      method: methode,
      headers: donnees ? { "content-type": "application/json" } : {},
      body: donnees ? JSON.stringify(donnees) : undefined,
    });
  } catch {
    throw new ErreurServeur("Pas d'Internet. Réessaie quand tu es connecté.", 0);
  }
  const recue = r.headers.get("x-version");
  version ||= recue;
  if (recue && recue !== version) perimee = true;
  const reponse = await r.json().catch(() => ({}));
  if (!r.ok) throw new ErreurServeur(reponse.erreur || "Erreur du serveur.", r.status);
  return reponse;
}

function afficher(...contenu) {
  ouverte?.fermer.forEach((f) => f());
  ouverte = null;
  ecran.replaceChildren(...contenu.flat().filter(Boolean));
  scrollTo(0, 0);
}

/** Formulaire avec message d'erreur et bouton bloqué pendant l'envoi. */
function formulaire(envoyer, ...contenu) {
  const erreur = el("p", { class: "erreur", role: "alert", hidden: true });
  const f = el("form", {
    onsubmit: async (e) => {
      e.preventDefault();
      const boutons = [...f.querySelectorAll("button")];
      erreur.hidden = true;
      boutons.forEach((b) => { b.disabled = true; });
      try {
        await envoyer(Object.fromEntries(new FormData(f)));
      } catch (x) {
        erreur.textContent = x.message;
        erreur.hidden = false;
      } finally {
        boutons.forEach((b) => { b.disabled = false; });
      }
    },
  }, ...contenu.slice(0, -1), erreur, contenu.at(-1));
  return f;
}

/** Boutons à choix unique, reliés à un champ caché. */
function choix(titre, nom, options, valeur) {
  const champ = el("input", { type: "hidden", name: nom, value: valeur });
  const boutons = Object.entries(options).map(([v, texte]) => el("button", {
    type: "button", "aria-pressed": String(v === valeur),
    onclick: (e) => {
      champ.value = v;
      boutons.forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget)));
    },
  }, texte));
  return el("fieldset", { class: "choix" }, el("legend", {}, titre), champ, el("div", { class: "rang" }, boutons));
}

const liste = (nom, options, valeur) => el("select", { name: nom, id: nom },
  Object.entries(options).map(([v, t]) => el("option", { value: v, selected: v === valeur }, t)));

const memoire = {
  lire(nom, defaut) { try { return JSON.parse(localStorage.getItem(nom)) ?? defaut; } catch { return defaut; } },
  ecrire(nom, v) { try { localStorage.setItem(nom, JSON.stringify(v)); } catch {} },
};

const dateCourte = (s) => new Date(s * 1000).toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
const minutes = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
const active = (q) => q.statut === "attente" || q.statut === "cours";

// --- Entrée et inscription --------------------------------------------------

const logo = () => el("img", { class: "logo", src: "icone-192.png", alt: "" });

function pageDate() {
  const nombre = (nom, texte, max, exemple) => el("div", {},
    el("label", { for: nom }, texte),
    el("input", { id: nom, name: nom, inputmode: "numeric", pattern: "[0-9]*", maxlength: max, placeholder: exemple, required: true, autocomplete: "off" }));
  afficher(
    logo(),
    el("h1", {}, "Quelle est ta date de naissance ?"),
    el("p", { class: "gris" }, "Tuteur IA est réservé aux 18 ans et plus. Ta date n'est pas enregistrée."),
    formulaire(async (d) => {
      const { groupe } = await api("POST", "age", d);
      pageClasse(d, groupe);
    },
    el("div", { class: "rang" }, nombre("jour", "Jour", 2, "14"), nombre("mois", "Mois", 2, "03"), nombre("annee", "Année", 4, "2007")),
    el("p", {}), el("button", { class: "plein large" }, "Continuer")),
    el("button", { class: "lien", onclick: pageCode }, "J'ai déjà un compte"),
  );
}

function pageClasse(date, groupe) {
  afficher(
    logo(),
    el("h1", {}, "Crée ton compte"),
    el("p", { class: "gris" }, "Tu verras les leçons de ta classe et de ta série."),
    formulaire(async (d) => {
      const r = await api("POST", "inscription", { ...date, ...d });
      eleve = r.eleve;
      pageNouveauCode(r.code);
    },
    el("label", { for: "prenom" }, "Prénom"),
    el("input", { id: "prenom", name: "prenom", maxlength: 40, required: true, autocomplete: "given-name" }),
    groupe && el("label", { for: "groupe" }, "Code du groupe"),
    groupe && el("input", { id: "groupe", name: "groupe", required: true, autocomplete: "off" }),
    choix("Classe", "classe", CLASSES, "7eme"),
    choix("Série", "serie", { C: "C", D: "D" }, "C"),
    el("p", { class: "gris" }, "Tu pourras changer de classe dans ton profil."),
    el("button", { class: "plein large" }, "Créer mon compte")),
  );
}

function pageNouveauCode(code) {
  afficher(
    logo(),
    el("h1", {}, `Bienvenue ${eleve.prenom}`),
    el("p", {}, "Voici ton code personnel. Fais une capture d'écran : il sert à te reconnecter sur un autre téléphone, et il ne sera plus affiché."),
    el("p", { class: "code" }, code),
    el("button", { class: "plein large", onclick: ouvrirApplication }, "J'ai gardé mon code"),
  );
}

function pageCode() {
  afficher(
    logo(),
    el("h1", {}, "Te revoilà"),
    formulaire(async (d) => {
      eleve = (await api("POST", "entrer", d)).eleve;
      await ouvrirApplication();
    },
    el("label", { for: "code" }, "Ton code personnel"),
    el("input", { id: "code", name: "code", placeholder: "XXXX-XXXX-XXXX", autocapitalize: "characters", autocomplete: "off", required: true }),
    el("button", { class: "plein large" }, "Entrer")),
    el("button", { class: "lien", onclick: pageDate }, "Créer un compte"),
  );
}

// --- Fichiers hors ligne ----------------------------------------------------

async function relireHorsLigne() {
  if (!("caches" in window)) return;
  const cache = await caches.open(FICHIERS);
  horsLigne = new Set((await cache.keys()).map((r) => new URL(r.url).pathname));
}

const fichiers = (q) => [q.pdf, q.video].filter(Boolean);
const surTelephone = (q) => fichiers(q).length > 0 && fichiers(q).every((f) => horsLigne.has(f.url));
const mo = (octets) => (octets < 1e6 ? "moins de 1 Mo" : `${Math.round(octets / 1e6)} Mo`);
const poids = (q) => mo(fichiers(q).reduce((n, f) => n + (f.octets || 0), 0));
const pause = (ms) => new Promise((fin) => { setTimeout(fin, ms); });

/** Télécharge un fichier entier. « dire » reçoit les messages, « avancer » les octets reçus. */
async function recevoir(url, octets, dire, avancer) {
  let r;
  for (let essai = 1; ; essai++) {
    r = await fetch(url).catch(() => { throw new ErreurServeur("Pas d'Internet. Réessaie quand tu es connecté.", 0); });
    if (r.status !== 503 || essai === 7) break;
    dire("Le fichier arrive…");
    await pause(10000);
  }
  if (!r.ok) throw new ErreurServeur((await r.json().catch(() => ({}))).erreur || "Le téléchargement a échoué.", r.status);
  octets ||= Number(r.headers.get("x-octets"));
  const coupe = () => new ErreurServeur("Le téléchargement s'est arrêté avant la fin. Réessaie.", 0);
  const contenu = [];
  let recu = 0;
  const lecteur = r.body.getReader();
  for (;;) {
    const m = await lecteur.read().catch(() => { throw coupe(); });
    if (m.done) break;
    contenu.push(m.value);
    recu += m.value.length;
    avancer(recu);
  }
  if (recu !== octets) throw coupe();
  return new Blob(contenu, { type: r.headers.get("content-type") });
}

const pourcent = (recu, octets) => `Téléchargement : ${Math.min(100, Math.floor((recu / octets) * 100))} %`;

/** Garde un fichier sur le téléphone, et efface ses anciennes versions : les adresses qui commencent par « debut ». */
async function garder(url, blob, debut, sauf = url) {
  const cache = await caches.open(FICHIERS);
  await cache.put(url, new Response(blob, { headers: { "content-type": blob.type } }));
  for (const cle of await cache.keys()) {
    const chemin = new URL(cle.url).pathname;
    if (chemin.startsWith(debut) && !chemin.startsWith(sauf)) await cache.delete(cle);
  }
  navigator.storage?.persist?.();
}

/** Le téléphone n'aura plus à redemander ce fichier. */
async function telecharger(q, type, dire) {
  const { url, octets } = q[type];
  const blob = await recevoir(url, octets, dire, (recu) => dire(pourcent(recu, octets)));
  try {
    await garder(url, blob, url.slice(0, url.lastIndexOf("/") + 1));
    memoire.ecrire("gardes", [q, ...memoire.lire("gardes", []).filter((x) => x.id !== q.id)]);
    await relireHorsLigne();
  } catch { /* Téléphone plein ou navigation privée : la leçon reste lisible, sans être gardée. */ }
  return blob;
}

/** Fait revenir la leçon de MEGA, puis attend qu'elle soit prête. */
async function faireRevenir(q, dire) {
  dire("Ce fichier est rangé. Je vais le chercher : cela prend quelques minutes. Tu peux quitter cette page.");
  let recente = (await api("POST", `questions/${q.id}/fichiers`)).question;
  while (fichiers(recente).some((f) => !f.pret)) {
    if (recente.retour === "echec") throw new ErreurServeur("Le fichier n'a pas pu être récupéré.", 0);
    await pause(15000);
    recente = (await api("GET", `questions/${q.id}`)).question;
  }
  return recente;
}

const enRoute = new Map(); // téléchargements en cours : quitter la page ne les arrête pas

/** Le fichier, depuis le téléphone s'il y est déjà. */
async function obtenir(q, type, dire) {
  const { url } = q[type];
  const copie = "caches" in window && await (await caches.open(FICHIERS)).match(url);
  if (copie) return copie.blob();
  if (!navigator.onLine) throw new ErreurServeur("Pas d'Internet, et ce fichier n'est plus sur ton téléphone.", 0);
  return suivre(url, dire, async (annoncer) => telecharger(q[type].pret ? q : await faireRevenir(q, annoncer), type, annoncer));
}

/** Un seul téléchargement par fichier. Quitter la page ne l'arrête pas, et y revenir montre où il en est. */
function suivre(cle, dire, faire) {
  let trajet = enRoute.get(cle);
  if (!trajet) {
    trajet = { suivre: new Set(), dernier: "" };
    const annoncer = (texte) => { trajet.dernier = texte; trajet.suivre.forEach((f) => f(texte)); };
    trajet.fin = faire(annoncer).finally(() => enRoute.delete(cle));
    enRoute.set(cle, trajet);
  }
  trajet.suivre.add(dire);
  if (trajet.dernier) dire(trajet.dernier);
  return trajet.fin;
}

async function effacer(q) {
  const cache = await caches.open(FICHIERS);
  for (const f of fichiers(q)) await cache.delete(f.url);
  await relireHorsLigne();
}

function ouvrirFenetre(titre, texte, boutons) {
  const fenetre = el("dialog", { "aria-labelledby": "titre-question" }, el("h2", { id: "titre-question" }, titre), texte.filter(Boolean),
    el("div", { class: "rang" }, boutons.map(([nom, faire, plein]) =>
      el("button", { class: plein && "plein", onclick: async () => { await faire?.(); fenetre.close(); } }, nom))));
  fenetre.addEventListener("close", () => fenetre.remove());
  document.body.append(fenetre);
  fenetre.showModal();
  return fenetre;
}

/** Question avec deux boutons. Rien ne se passe sans le second. */
const demander = (titre, action, faire, ...texte) => ouvrirFenetre(titre, texte, [["Annuler"], [action, faire, true]]);

// --- Enregistrer une vraie copie ---------------------------------------------

const APPAREIL = /iPhone|iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
  ? "iphone" : /Android/.test(navigator.userAgent) ? "android" : "ordinateur";
const ENDROITS = {
  iphone: {
    video: "Le menu de partage va s'ouvrir. Choisis « Enregistrer la vidéo » : tu la trouveras dans l'application Photos.",
    pdf: "Le menu de partage va s'ouvrir. Choisis « Enregistrer dans Fichiers » : tu choisis le dossier, puis tu retrouves le document dans l'application Fichiers.",
  },
  android: {
    video: "Elle ira dans le dossier Téléchargements. Sur la plupart des téléphones, elle apparaît aussi dans la Galerie.",
    pdf: "Il ira dans le dossier Téléchargements. Tu le retrouves dans l'application Fichiers, avec tes documents.",
  },
  ordinateur: { video: "Elle ira dans le dossier Téléchargements.", pdf: "Il ira dans le dossier Téléchargements." },
};

/** Demande à chaque fois, et dit où trouver le fichier. */
async function enregistrer(blob, titre, type) {
  const nom = `${titre.normalize("NFD").replace(/\p{M}/gu, "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "tuteur-ia"}.${type === "pdf" ? "pdf" : "mp4"}`;
  const fichier = new File([blob], nom, { type: blob.type });
  const partager = APPAREIL === "iphone" && navigator.canShare?.({ files: [fichier] });
  const endroit = APPAREIL === "iphone" && !partager ? "Il ira dans l'application Fichiers, dossier Téléchargements." : ENDROITS[APPAREIL][type];
  demander(type === "pdf" ? "Enregistrer le PDF ?" : "Enregistrer la vidéo ?", "Enregistrer", async () => {
    if (partager) {
      await navigator.share({ files: [fichier] }).catch(() => {}); // partage annulé : rien à dire
      return;
    }
    const adresse = URL.createObjectURL(blob);
    el("a", { href: adresse, download: nom }).click();
    setTimeout(() => URL.revokeObjectURL(adresse), 60000);
  }, el("p", {}, endroit),
  el("p", { class: "gris" }, `${nom}, ${mo(blob.size)}. ${type === "pdf" ? "Il" : "Elle"} reste aussi dans l'application, même sans cette copie.`));
}

// --- Pages ------------------------------------------------------------------

const PAGES = {
  chat: ["Chat", pageChat],
  questions: ["Mes questions", pageQuestions],
  livres: ["Livres", pageLivres],
  horsligne: ["Hors ligne", pageHorsLigne],
  profil: ["Profil", pageProfil],
};

function marquerMenu(nom) {
  menu.hidden = false;
  menu.replaceChildren(...Object.entries(PAGES).map(([cle, [texte]]) => el("button", {
    "aria-current": cle === nom ? "page" : false, onclick: () => aller(cle),
  }, el("span", {}, icone(cle)), texte)));
}

function aller(nom) {
  page = nom;
  marquerMenu(nom);
  PAGES[nom][1]();
}

const entete = (titre, droite) => el("div", { class: "entete" }, el("h1", {}, titre),
  droite || el("span", { class: "pastille" }, `${CLASSES[eleve.classe]} ${eleve.serie}`));

function etat(q) {
  if (q.echec) return "La préparation a échoué";
  if (q.statut === "attente") {
    return enPause ? "En attente" : (q.place > 1 ? `Place ${q.place} dans la file` : "Démarrage…");
  }
  return {
    cours: `${ETAPES[q.etape] || "En préparation"}…`, prete: "Prête",
    refusee: "Cette question n'est pas dans le programme de ta classe",
  }[q.statut];
}

const AVANCEES = { lancement: 5, script: 15, pdf: 30, voix: 45, animations: 60, montage: 85, depot: 95 };

function bulleReponse(q) {
  if (q.statut === "refusee") {
    return el("div", { class: "reponse" }, `${etat(q)}. Vérifie la matière, ou pose une question de ton cours.`);
  }
  const partie = (type, titre, detail, bouton) => el("div", { class: "partie" },
    el("span", { class: `rond ${type}` }, icone(type)),
    el("div", {}, el("b", {}, titre), el("p", { class: "gris" }, detail)), bouton);
  const ouvrir = (texte, onglet) => el("button", { class: "lien fort", onclick: () => pageReponse(q, onglet) }, texte);
  const lire = () => partie("pdf", "Explication écrite", "PDF en français", ouvrir("Lire", "pdf"));
  if (q.statut === "prete") {
    return el("div", { class: "reponse" },
      el("p", {}, q.pdf ? "Ta réponse est complète. Lis d'abord l'explication, puis regarde la vidéo." : "Ta vidéo est prête. Il n'y a pas de PDF pour cette leçon."),
      q.pdf && lire(), partie("video", `Vidéo en ${LANGUES[q.langue].toLowerCase()}`, q.duree ? minutes(q.duree) : "Prête", ouvrir("Voir", "video")));
  }
  return el("div", { class: "reponse" },
    q.pdf && el("p", {}, el("b", {}, "Ta réponse écrite est prête. "), "Prends le temps de la lire, la vidéo arrive ensuite."),
    q.pdf && lire(),
    q.echec ? messageEchec(q) : enPreparation(q));
}

const attente = (texte) => el("p", {}, el("span", { class: "points", "aria-hidden": "true" }, el("i"), el("i"), el("i")), el("b", {}, texte));

/** Montre que la préparation avance. Elle se fait sur le serveur : fermer l'application ne l'arrête pas. */
const enPreparation = (q) => el("div", { class: "preparation" },
  attente(enPause ? "Ta question est gardée" : q.place > 1 ? "Ta question est dans la file" : q.pdf ? "Je prépare ta vidéo" : "Je prépare ta réponse"),
  el("p", { class: "etape" }, etat(q)),
  el("progress", { max: 100, value: AVANCEES[q.etape] || 2, "aria-label": "Avancement" }),
  !q.pdf && !enPause && el("p", { class: "gris" }, "Patiente quelques minutes : l'explication écrite arrive en premier. La vidéo demande plus de temps, parfois une demi-heure. Tu peux fermer l'application, la préparation continue."));

const boutonRelancer = (q) => el("button", {
  onclick: async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try {
      remplacer((await api("POST", `questions/${q.id}/relancer`)).question);
      aller("chat");
    } catch (x) { b.textContent = x.message; }
  },
}, "Réessayer");

const messageEchec = (q) => el("div", { class: "erreur", role: "alert" },
  el("b", {}, "La préparation a échoué"),
  el("p", {}, ECHECS[q.echec] || "Elle s'est arrêtée avant la fin.",
    q.statut === "attente" ? " Un nouvel essai part tout seul dans quelques minutes, ou réessaie maintenant." : " Tu peux réessayer maintenant."),
  boutonRelancer(q));

function remplacer(q) {
  questions = [q, ...questions.filter((x) => x.id !== q.id)];
  memoire.ecrire("questions", questions);
}

function filDeDiscussion() {
  const recentes = questions.slice(0, 5).reverse();
  if (!recentes.length) {
    return [logo(), el("h1", {}, "Quelle est ta question ?"), el("p", { class: "gris" }, "Choisis une matière, puis écris.")];
  }
  return [
    enPause && recentes.some(active) && el("p", { class: "info" }, "Les leçons sont en pause : un réglage manque. Préviens le responsable. Ta question garde sa place."),
    ...recentes.flatMap((q) => [el("p", { class: "bulle" }, q.texte), bulleReponse(q)]),
  ].filter(Boolean);
}

const zoneQuestion = (exemple) => el("div", { class: "envoi" },
  el("input", { name: "texte", "aria-label": "Ta question", placeholder: exemple, maxlength: 300, minlength: 5, required: true, autocomplete: "off" }),
  el("button", { class: "plein", "aria-label": "Envoyer" }, icone("envoyer")));

function pageChat() {
  const fil = el("div", { id: "fil" }, filDeDiscussion());
  afficher(entete("Tuteur IA"), fil, el("div", { class: "poser" }, formulaire(async (d) => {
    remplacer((await api("POST", "questions", d)).question);
    memoire.ecrire("matiere", d.matiere);
    aller("chat");
  },
  el("div", { class: "rang" },
    el("label", { class: "champ" }, "Matière", liste("matiere", { ...MATIERES, "sciences-naturelles": "Sciences naturelles" }, memoire.lire("matiere", "maths"))),
    el("label", { class: "champ" }, "Langue de la vidéo", liste("langue", LANGUES, eleve.langue))),
  zoneQuestion(questions.length ? "Pose une autre question…" : "Écris ta question…"))));
  if (questions.length) scrollTo(0, document.body.scrollHeight);
}

function filtres(redessiner) {
  return el("div", { class: "filtres" }, Object.entries({ toutes: "Toutes", ...MATIERES }).map(([cle, texte]) => el("button", {
    "aria-pressed": String(filtre === cle), onclick: () => { filtre = cle; redessiner(); },
  }, texte)));
}

const filtrer = (l) => l.filter((q) => filtre === "toutes" || q.matiere === filtre);

const jour = (s) => {
  const ecart = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(s * 1000).setHours(0, 0, 0, 0)) / 86400000);
  return ecart === 0 ? "Aujourd'hui" : ecart === 1 ? "Hier" : dateCourte(s);
};

function vignette(q) {
  const cadre = el("div", { class: `vignette fond-${q.matiere}`, "aria-hidden": "true" }, icone("video"));
  if (q.vignette) {
    const image = el("img", { src: q.vignette, alt: "", loading: "lazy" });
    image.addEventListener("load", () => cadre.classList.add("image"));
    image.addEventListener("error", () => image.remove());
    cadre.append(image);
  }
  if (q.duree) cadre.append(el("span", {}, minutes(q.duree)));
  return cadre;
}

const carte = (q) => el("button", { class: "carte", onclick: () => pageReponse(q) },
  vignette(q),
  el("span", { class: `matiere ${q.matiere}` }, MATIERES[q.matiere]),
  el("b", {}, q.titre || q.texte),
  el("span", { class: "ligne gris" }, jour(q.date), surTelephone(q) && el("span", { class: "ici" }, icone("ok"), "Hors ligne")),
  q.statut === "prete"
    ? el("span", { class: "ligne" }, q.pdf && el("span", { class: "etiquette" }, icone("pdf"), "PDF"),
      el("span", { class: "etiquette" }, icone("video"), `Vidéo ${q.langue === "arabe" ? "AR" : "FR"}`))
    : el("span", { class: "gris" }, etat(q)));

const sansAccent = (t) => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

function pageQuestions() {
  const resultats = el("div");
  const montrer = () => {
    const l = filtrer(questions).filter((q) => sansAccent(`${q.titre || ""} ${q.texte}`).includes(sansAccent(recherche.trim())));
    resultats.replaceChildren(l.length ? el("div", { class: "grille" }, l.map(carte))
      : el("p", { class: "gris" }, recherche ? "Aucune question ne correspond." : "Aucune question ici pour le moment."));
  };
  const champ = el("input", {
    type: "search", "aria-label": "Chercher dans mes questions", placeholder: "Chercher…", value: recherche, hidden: !recherche,
    oninput: (e) => { recherche = e.target.value; montrer(); },
  });
  const loupe = el("button", {
    class: "nu", "aria-label": "Chercher", "aria-expanded": String(!champ.hidden),
    onclick: () => {
      champ.hidden = !champ.hidden;
      loupe.setAttribute("aria-expanded", String(!champ.hidden));
      if (!champ.hidden) return champ.focus();
      champ.value = recherche = "";
      montrer();
    },
  }, icone("chercher"));
  afficher(entete("Mes questions", loupe), champ, filtres(pageQuestions), resultats);
  montrer();
}

function pageHorsLigne() {
  const gardes = filtrer(memoire.lire("gardes", []));
  const contenu = (q) => (q.pdf && q.video ? "PDF et vidéo" : q.pdf ? "PDF" : "Vidéo");
  const ligne = (q, ici) => el("button", { class: `garde${ici ? "" : " perdu"}`, onclick: () => pageReponse(q) },
    vignette(q), el("div", {}, el("b", {}, q.titre || q.texte), el("p", { class: "gris" }, `${ici ? contenu(q) : "Gardé sur MEGA"}, ${poids(q)}`)),
    icone(ici ? "ok" : "nuage"));
  const perdus = gardes.filter((q) => !surTelephone(q));
  const livresIci = memoire.lire("livresGardes", []).filter(livreIci);
  afficher(entete("Hors ligne"),
    !navigator.onLine && el("p", { class: "info" }, icone("coupe"), "Pas d'Internet. Ces fichiers restent lisibles."),
    filtres(pageHorsLigne),
    Object.entries(MATIERES).map(([cle, nom]) => {
      const l = gardes.filter((q) => q.matiere === cle && surTelephone(q));
      return l.length > 0 && [el("h2", { class: cle }, nom), l.map((q) => ligne(q, true))];
    }).flat(2),
    livresIci.length > 0 && [el("h2", {}, "Livres"), ...livresIci.map(ligneLivre)],
    !gardes.length && !livresIci.length && el("p", { class: "gris" }, "Les leçons que tu ouvres sont gardées ici toutes seules. Tu pourras les relire sans Internet."),
    perdus.length > 0 && [el("h2", {}, "À retélécharger"), ...perdus.map((q) => ligne(q, false))]);
}

// --- Livres ------------------------------------------------------------------

const adresse = (l, n) => `/api/livres/${l.id}/${l.version}/${n}`;
/** Un livre arrive en plusieurs morceaux. Il est sur le téléphone quand ils y sont tous. */
const morceaux = (l) => Array.from({ length: l.parties || 0 }, (_, i) => adresse(l, i + 1));
const livreGarde = (id) => memoire.lire("livresGardes", []).find((l) => l.id === id);
const livreIci = (l) => {
  const garde = livreGarde(l.id);
  return !!garde && garde.version === l.version && morceaux(garde).every((url) => horsLigne.has(url));
};
const matiereLivre = (l) => l.matieres.map((m) => MATIERES[m]).join(" et ");
const titreLivre = (l) => (matiereLivre(l) ? `${matiereLivre(l)}, ${l.nom}` : l.nom);

const ligneLivre = (l) => el("button", { class: "garde livre", onclick: () => pageLivre(l) },
  el("span", { class: `rond ${l.matieres[0] || ""}` }, icone("livres")),
  el("div", {}, el("b", {}, matiereLivre(l) || l.nom), el("p", { class: "gris" }, matiereLivre(l) ? `${l.nom}, ${mo(l.octets)}` : mo(l.octets))),
  icone(livreIci(l) ? "ok" : "nuage"));

async function pageLivres() {
  const liste = el("div");
  const montrer = (etat, erreur) => {
    const rang = (l) => (l.matieres.length ? Object.keys(MATIERES).indexOf(l.matieres[0]) : 9);
    const tri = [...livres].sort((a, b) => rang(a) - rang(b) || a.nom.localeCompare(b.nom, "fr"));
    liste.replaceChildren(...tri.map(ligneLivre), ...[
      !tri.length && etat && etat !== "echec" && el("div", { class: "preparation seule" }, attente("Je cherche les livres de ta classe"),
        el("p", { class: "gris" }, "Patiente une ou deux minutes, la liste arrive de MEGA.")),
      !tri.length && !etat && !erreur && el("p", { class: "gris" }, "Aucun livre pour ta classe pour le moment."),
      !tri.length && etat === "echec" && el("div", { class: "erreur", role: "alert" }, el("p", {}, "La liste des livres n'a pas pu être lue."),
        el("button", { onclick: () => charger("POST", "livres/liste") }, "Réessayer")),
      erreur && el("p", { class: "erreur", role: "alert" }, erreur)].filter(Boolean));
  };
  const charger = async (methode, chemin) => {
    try {
      const r = await api(methode, chemin);
      livres = r.livres;
      memoire.ecrire("livres", livres);
      if (page !== "livres" || !liste.isConnected) return;
      montrer(r.liste);
      if (!livres.length && r.liste && r.liste !== "echec") {
        await pause(10000);
        if (page === "livres" && liste.isConnected) await charger("GET", "livres");
      }
    } catch (x) {
      if (liste.isConnected) montrer(null, x.statut === 0 && livres.length ? "" : x.message);
    }
  };
  livres = memoire.lire("livres", []);
  afficher(entete("Livres"), el("p", { class: "gris" }, `Les livres de ${CLASSES[eleve.classe]} ${eleve.serie}. Un livre ouvert reste sur ton téléphone.`), liste);
  if (livres.length) montrer();
  await charger("GET", "livres");
}

/** Le livre entier, morceau par morceau. Un téléchargement coupé reprend au morceau manquant. */
async function telechargerLivre(l, dire) {
  if (!l.parties) {
    dire("Je vais chercher ce livre sur MEGA. Cela prend quelques minutes, tu peux quitter cette page.");
    l = (await api("POST", `livres/${l.id}`)).livre;
    while (!l.parties) {
      if (l.retour === "echec") throw new ErreurServeur("Le livre n'a pas pu être récupéré.", 0);
      await pause(15000);
      l = (await api("GET", `livres/${l.id}`)).livre;
    }
  }
  const cache = "caches" in window ? await caches.open(FICHIERS) : null;
  const blobs = [];
  let recus = 0;
  for (const url of morceaux(l)) {
    const copie = await cache?.match(url);
    const blob = copie ? await copie.blob() : await recevoir(url, 0, dire, (n) => dire(pourcent(recus + n, l.octets)));
    if (!copie) await garder(url, blob, `/api/livres/${l.id}/`, `/api/livres/${l.id}/${l.version}/`).catch(() => {}); // téléphone plein : lisible, sans être gardé
    blobs.push(blob);
    recus += blob.size;
  }
  memoire.ecrire("livresGardes", [l, ...memoire.lire("livresGardes", []).filter((x) => x.id !== l.id)]);
  await relireHorsLigne();
  return new Blob(blobs, { type: "application/pdf" });
}

function pageLivre(l) {
  page = "livre";
  marquerMenu("livres");
  const zone = el("div", { class: "papier" });
  const actions = el("div");
  const position = el("div", { class: "position", hidden: true });
  afficher(
    el("div", { class: "titre-lecon" },
      el("button", { class: "nu", "aria-label": "Retour aux livres", onclick: () => aller("livres") }, icone("retour")),
      el("div", {}, el("span", { class: `matiere ${l.matieres[0] || ""}` }, matiereLivre(l)), el("h1", {}, l.nom))),
    position, actions, zone);
  const ici = { fermer: [] };
  ouverte = ici;
  const dire = (texte) => { if (ouverte === ici) zone.replaceChildren(el("div", { class: "preparation" }, attente("Je prépare ton livre"), el("p", {}, texte))); };

  const ouvrir = async () => {
    actions.replaceChildren();
    dire("Ouverture…");
    try {
      const garde = livreIci(l) && livreGarde(l.id);
      if (!garde && !navigator.onLine) throw new ErreurServeur("Pas d'Internet, et ce livre n'est pas sur ton téléphone.", 0);
      const blob = await suivre(`livre/${l.id}`, dire, (annoncer) => telechargerLivre(garde || l, annoncer));
      if (ouverte !== ici) return;
      const numero = el("input", { type: "number", min: 1, inputmode: "numeric", "aria-label": "Numéro de page", value: 1 });
      const lue = memoire.lire("pagesLues", {})[l.id] || 1;
      let suivi = false; // l'ouverture passe par la page 1 : ne pas oublier la page déjà lue
      const pdf = await montrerPdf(ici, zone, blob, (n) => {
        if (document.activeElement !== numero) numero.value = n;
        if (suivi) memoire.ecrire("pagesLues", { ...memoire.lire("pagesLues", {}), [l.id]: n });
      });
      if (ouverte !== ici) return;
      numero.addEventListener("change", () => { pdf.allerA(Number(numero.value) || 1); numero.blur(); });
      position.replaceChildren(el("label", {}, "Page ", numero, ` sur ${pdf.pages}`));
      position.hidden = false;
      actions.replaceChildren(boutonEnregistrer("Enregistrer le PDF", async () => blob, titreLivre(l), "pdf"),
        livreIci(l) && reglage("ok", "Disponible hors ligne", `Livre de ${mo(l.octets)} sur ce téléphone`, () => demander("Effacer de ce téléphone ?", "Effacer", async () => {
          const cache = await caches.open(FICHIERS);
          for (const url of morceaux(livreGarde(l.id))) await cache.delete(url);
          await relireHorsLigne();
          aller("livres");
        }, el("p", {}, "Tu pourras le retélécharger avec Internet."))) || "");
      if (lue > 1) pdf.allerA(lue);
      setTimeout(() => { suivi = true; }, 500);
    } catch (x) {
      if (ouverte !== ici) return;
      zone.replaceChildren(el("p", { class: "erreur", role: "alert" }, x.message || "Ce livre ne s'ouvre pas."), el("button", { class: "large", onclick: ouvrir }, "Réessayer"));
    }
  };
  if (livreIci(l) || enRoute.has(`livre/${l.id}`)) return void ouvrir();
  // Un livre peut être lourd : l'élève décide avant d'utiliser sa connexion.
  zone.replaceChildren(el("div", { class: "preparation" }, el("p", {}, el("b", {}, `Ce livre pèse ${mo(l.octets)}`)),
    el("p", {}, "Il se télécharge une seule fois, puis se lit sans Internet. Utilise le Wi-Fi si tu peux."),
    el("button", { class: "plein large", onclick: ouvrir }, icone("horsligne"), "Télécharger et lire")));
}

const reglage = (signe, titre, detail, onclick) => el(onclick ? "button" : "div", { class: "reglage", onclick },
  icone(signe), el("div", {}, el("b", {}, titre), detail && el("p", { class: "gris" }, detail)), onclick && icone("suite"));

/** Ce qui oblige à redessiner la leçon ouverte. */
const trace = (q) => JSON.stringify([q.statut, q.etape, q.echec, q.pdf?.url, q.video?.url]);

function pageReponse(ancienne, onglet) {
  const q = questions.find((x) => x.id === ancienne.id) || ancienne;
  onglet ||= q.pdf ? "pdf" : "video";
  page = "reponse";
  marquerMenu("questions");
  const vues = { pdf: el("section", { "aria-label": "Lire" }), video: el("section", { "aria-label": "Regarder" }) };
  const onglets = Object.entries({ pdf: "Lire", video: "Regarder" }).map(([type, texte]) => el("button", {
    "data-type": type, onclick: () => montrer(type),
  }, icone(type), texte));
  const montrer = (type) => {
    if (ici) ici.onglet = type;
    onglets.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.type === type)));
    Object.entries(vues).forEach(([t, vue]) => { vue.hidden = t !== type; });
    if (type === "pdf") vues.video.querySelector("video")?.pause();
  };
  let ici = null;
  montrer(onglet);
  afficher(
    el("div", { class: "titre-lecon" },
      el("button", { class: "nu", "aria-label": "Retour à mes questions", onclick: () => aller("questions") }, icone("retour")),
      el("div", {}, el("span", { class: `matiere ${q.matiere}` }, MATIERES[q.matiere]), el("h1", {}, q.titre || q.texte))),
    el("div", { class: "onglets" }, onglets), vues.pdf, vues.video);
  ici = { id: q.id, onglet, fermer: [], etat: trace(q) };
  ouverte = ici;
  remplirReponse(q, vues, ici);
}

/** Le fichier est lu avant la question : le menu de partage de l'iPhone exige un toucher tout récent. */
const boutonEnregistrer = (texte, lire, titre, type) => el("button", {
  class: "plein large", onclick: async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try { await enregistrer(await lire(), titre, type); } catch { /* la page dit déjà pourquoi le fichier manque */ }
    b.disabled = false;
  },
}, icone("horsligne"), texte);

/** Affiche le PDF, et le ferme avec la page. */
async function montrerPdf(ici, zone, blob, surPage) {
  const pdf = await afficherPdf(zone, blob, surPage);
  if (ouverte === ici) ici.fermer.push(pdf.fermer);
  else pdf.fermer();
  return pdf;
}

async function remplirReponse(q, vues, ici) {
  /** Montre l'avancement, puis le fichier. En cas d'échec, un bouton permet de recommencer. */
  const charger = async (type, zone, poser) => {
    const dire = (texte) => { if (ouverte === ici) zone.replaceChildren(el("p", { class: "attente" }, texte)); };
    dire("Ouverture…");
    try {
      const blob = await obtenir(q, type, dire);
      if (ouverte === ici) await poser(blob);
    } catch (x) {
      if (ouverte !== ici) return;
      zone.replaceChildren(el("p", { class: "erreur", role: "alert" }, x.message || "Ce fichier ne s'ouvre pas."),
        el("button", { class: "large", onclick: () => charger(type, zone, poser) }, "Réessayer"));
    }
  };
  const bouton = (type, texte) => boutonEnregistrer(texte, () => obtenir(q, type, () => {}), q.titre || q.texte, type);
  const pasPrete = () => [q.echec ? messageEchec(q) : enPreparation(q)];

  const [papier, ecranVideo, gardee] = [el("div", { class: "papier" }), el("div", { class: "lecteur" }), el("div")];
  const direGardee = () => gardee.replaceChildren(surTelephone(q)
    ? reglage("ok", "Disponible hors ligne", `Leçon de ${poids(q)} sur ce téléphone`, () => demander("Effacer de ce téléphone ?", "Effacer",
      async () => { await effacer(q); aller("horsligne"); },
      el("p", {}, "Tu pourras la retélécharger avec Internet. Cela peut prendre quelques minutes.")))
    : "");
  const avis = el("p", { class: "gris avis" }, q.relue ? "Réponse écrite par une IA, relue."
    : "Réponse écrite par une IA, pas encore relue : elle peut contenir une erreur.");
  const signaler = el("details", {}, el("summary", {}, "Signaler une erreur"),
    formulaire(async (d) => {
      await api("POST", `questions/${q.id}/signaler`, d);
      signaler.replaceChildren(el("p", { class: "info" }, "Merci, ton message est envoyé."));
    }, el("textarea", { name: "texte", rows: 3, maxlength: 500, required: true, "aria-label": "Quelle erreur as-tu vue ?" }),
    el("button", {}, "Envoyer")));

  if (q.pdf) vues.pdf.append(papier, bouton("pdf", "Enregistrer le PDF"), avis);
  else vues.pdf.append(...(q.statut === "prete" ? [el("p", { class: "attente" }, "Pas de PDF pour cette leçon. Regarde la vidéo.")] : pasPrete()));
  if (q.video && q.statut === "prete") {
    vues.video.append(ecranVideo,
      reglage("langue", `Langue : ${LANGUES[q.langue].toLowerCase()}`, q.langue === "arabe" ? "Termes techniques en français" : ""), gardee,
      bouton("video", "Enregistrer la vidéo"),
      el("h2", {}, "Tu n'as pas compris un point ?"),
      formulaire(async (d) => {
        remplacer((await api("POST", "questions", { ...d, langue: q.langue, suite: q.id })).question);
        aller("chat");
      }, zoneQuestion("Pose une question de suivi…")),
      signaler);
  } else {
    vues.video.append(...pasPrete());
  }

  // Tout ce qui est ouvert est gardé : le PDF d'abord, il est léger, puis la vidéo.
  if (q.pdf) {
    await charger("pdf", papier, (blob) => montrerPdf(ici, papier, blob));
    preparerLecteur().catch(() => {}); // sur le téléphone aussi, pour lire sans Internet
  }
  if (q.video && q.statut === "prete") {
    await charger("video", ecranVideo, (blob) => {
      const src = URL.createObjectURL(blob);
      ici.fermer.push(() => URL.revokeObjectURL(src));
      ecranVideo.replaceChildren(el("video", { controls: true, playsinline: true, preload: "metadata", src }));
      direGardee();
    });
  }
}

async function pageProfil() {
  const place = await navigator.storage?.estimate?.().catch(() => null);
  if (page !== "profil") return;
  const changer = async (d) => {
    eleve = (await api("PUT", "moi", d)).eleve;
    memoire.ecrire("eleve", eleve);
    aller("profil");
  };
  const autre = eleve.langue === "arabe" ? "francais" : "arabe";
  const fiche = el("div", { class: "fiche" },
    el("div", {}, el("span", {}, "Classe"), el("b", {}, CLASSES[eleve.classe])), el("div", {}, el("span", {}, "Série"), el("b", {}, eleve.serie)),
    el("button", {
      class: "plein", onclick: () => fiche.replaceWith(formulaire(changer,
        choix("Classe", "classe", CLASSES, eleve.classe), choix("Série", "serie", { C: "C", D: "D" }, eleve.serie),
        el("button", { class: "plein large" }, "Enregistrer"))),
    }, "Changer"));
  afficher(el("div", { class: "entete" }, el("h1", {}, "Profil")),
    el("div", { class: "identite" }, el("span", { "aria-hidden": "true" }, [...eleve.prenom][0].toUpperCase()),
      el("div", {}, el("b", {}, eleve.prenom), el("p", { class: "gris" }, `Élève de ${CLASSES[eleve.classe]} ${eleve.serie}`))),
    el("h2", {}, "Ma classe"), fiche,
    el("p", { class: "gris" }, "Une seule classe par élève. Tes nouvelles questions suivent ta classe."),
    el("h2", {}, "Réglages"),
    reglage("langue", "Langue des vidéos", `${LANGUES[eleve.langue]}. Toucher pour passer en ${LANGUES[autre].toLowerCase()}.`,
      () => changer({ langue: autre }).catch((x) => alerteProfil(x.message))),
    reglage("disque", "Espace utilisé", place ? `${mo(place.usage || 0)} sur ce téléphone` : "Voir les leçons gardées", () => aller("horsligne")),
    reglage("sortir", "Se déconnecter", "Efface aussi les leçons gardées. Pour revenir, il faut ton code et un nouvel accord.", confirmerSortie));
}

const confirmerSortie = () => demander("Te déconnecter ?", "Se déconnecter", deconnecter,
  el("p", {}, "Les leçons gardées sur ce téléphone seront effacées. Pour revenir, il te faudra ton code personnel et un nouvel accord du responsable."));

async function deconnecter() {
  try {
    await api("POST", "sortir");
  } catch (x) {
    return alerteProfil(x.message);
  }
  await toutOublier();
}

function alerteProfil(message) {
  ecran.append(el("p", { class: "erreur", role: "alert" }, message));
}

async function toutOublier() {
  localStorage.clear();
  if ("caches" in window) await caches.delete(FICHIERS);
  [eleve, questions, livres, horsLigne] = [null, [], [], new Set()];
  clearInterval(minuterie);
  menu.hidden = true;
  pageCode();
}

// --- Démarrage --------------------------------------------------------------

async function actualiser() {
  const avant = JSON.stringify([questions, enPause]);
  ({ questions, pause: enPause } = await api("GET", "questions"));
  memoire.ecrire("questions", questions);
  // Une leçon corrigée change d'adresse : elle passe alors dans « À retélécharger ».
  memoire.ecrire("gardes", memoire.lire("gardes", []).map((g) => questions.find((q) => q.id === g.id) || g));
  return avant !== JSON.stringify([questions, enPause]);
}

/** Nouveau compte ou nouveau téléphone, pas encore accepté : aucun accès aux questions. */
function pageAttente() {
  const verifier = async () => {
    eleve = (await api("GET", "moi")).eleve;
    if (eleve.approuve) await ouvrirApplication();
  };
  menu.hidden = true;
  afficher(
    logo(),
    el("h1", {}, "Ta connexion attend un accord"),
    el("p", {}, "Le responsable de Tuteur IA doit l'accepter. Un compte marche sur un seul téléphone : si tu en utilisais un autre, il sera déconnecté."),
    formulaire(async () => {
      await verifier();
      if (!eleve.approuve) throw new Error("Pas encore accepté. Réessaie plus tard.");
    }, el("button", { class: "plein large" }, "Vérifier maintenant")),
    el("button", { class: "lien", onclick: deconnecter }, "Se déconnecter"),
  );
  clearInterval(minuterie);
  minuterie = setInterval(() => {
    if (!document.hidden && navigator.onLine) verifier().catch((x) => x.statut === 401 && toutOublier());
  }, 30000);
}

// --- Installer l'application --------------------------------------------------

let invitation; // Chrome sur Android : permet un vrai bouton d'installation
let fenetreInstallation;

addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  invitation = e;
  memoire.ecrire("installee", false);
  if (fenetreInstallation?.open && fenetreInstallation.proposition) { // l'invitation arrive parfois après la fenêtre
    fenetreInstallation.close();
    proposerInstallation();
  }
});
addEventListener("appinstalled", () => {
  invitation = null;
  memoire.ecrire("installee", true);
  if (fenetreInstallation?.proposition) fenetreInstallation.close();
});

/** Chrome sur Android sait si l'application est là, même après une suppression. Ailleurs : null. */
async function presenteSurAndroid() {
  if (APPAREIL !== "android" || !navigator.getInstalledRelatedApps) return null;
  return navigator.getInstalledRelatedApps().then((l) => l.length > 0, () => null);
}

/** À chaque ouverture dans le navigateur, jamais dans l'application installée. */
async function proposerInstallation() {
  if (matchMedia("(display-mode: standalone)").matches || navigator.standalone) return;
  if (await presenteSurAndroid() ?? memoire.lire("installee", false)) return;
  if (!navigator.onLine || document.querySelector("dialog[open]")) return;
  const comment = invitation ? null
    : APPAREIL === "iphone" ? "Dans Safari, touche le bouton Partager, puis « Sur l'écran d'accueil »."
      : "Ouvre le menu du navigateur, puis touche « Installer l'application » ou « Ajouter à l'écran d'accueil ».";
  fenetreInstallation = ouvrirFenetre("Installe Tuteur IA", [
    el("p", {}, "Tu l'ouvriras depuis ton écran d'accueil, et tes leçons resteront mieux gardées sur ce téléphone."),
    comment && el("p", {}, comment),
  ], invitation ? [["Plus tard"], ["Installer", installer, true]] : [["J'ai compris", null, true]]);
  fenetreInstallation.proposition = true;
}

/** Après l'accord, Android fabrique l'application en silence : la fenêtre dit où il en est. */
async function installer() {
  const demande = invitation;
  invitation = null;
  const accepte = await demande.prompt().then(() => demande.userChoice).then((c) => c.outcome === "accepted", () => false);
  if (!accepte || APPAREIL !== "android") return;
  const texte = el("div", { "aria-live": "polite" }, attente("Installation en cours"),
    el("p", {}, "Ton téléphone prépare l'application. Garde Internet, cela peut prendre une minute."));
  const fenetre = fenetreInstallation = ouvrirFenetre("Installe Tuteur IA", [texte], [["Fermer", null, true]]);
  const trouver = "Cherche l'icône « Tuteur IA » sur ton écran d'accueil, ou dans la liste de toutes tes applications.";
  let presente = false;
  for (let i = 0; i < 20 && !presente && fenetre.open; i++) {
    await pause(3000);
    presente = await presenteSurAndroid();
  }
  texte.replaceChildren(...(presente ? [el("p", {}, el("b", {}, "C'est installé.")), el("p", {}, trouver)] : [
    el("p", {}, el("b", {}, "Tu ne vois pas l'icône ?")),
    el("ol", {}, el("li", {}, trouver), el("li", {}, "Sinon, redémarre ton téléphone et regarde encore."),
      el("li", {}, "Toujours rien ? Ouvre cette page dans Chrome, touche le menu ⋮, puis « Installer l'application » ou « Ajouter à l'écran d'accueil ».")),
  ]));
}

async function ouvrirApplication() {
  memoire.ecrire("eleve", eleve);
  if (!eleve.approuve) return pageAttente();
  await relireHorsLigne();
  questions = memoire.lire("questions", []);
  await actualiser().catch(() => {});
  const reprise = sessionStorage.getItem("page"); // rechargée pour une nouvelle version
  sessionStorage.removeItem("page");
  aller(reprise in PAGES ? reprise : "chat");
  if (!reprise) proposerInstallation();
  clearInterval(minuterie);
  minuterie = setInterval(() => { if (perimee || questions.some(active)) rafraichir(); }, 10000);
}

/** Recharge la page si une nouvelle version est en ligne, sans interrompre ce que fait l'élève. */
function passerALaNouvelleVersion() {
  const occupe = page === "reponse" || page === "livre" || enRoute.size || document.querySelector("dialog[open]")
    || [...document.querySelectorAll("input:not([type=hidden]), textarea")].some((c) => c.value);
  const recent = Date.now() - Number(sessionStorage.getItem("recharge")) < 300000; // jamais en boucle
  if (!perimee || occupe || recent) return false;
  sessionStorage.setItem("recharge", Date.now());
  sessionStorage.setItem("page", page);
  location.reload();
  return true;
}

async function rafraichir() {
  if (document.hidden || !navigator.onLine || !eleve?.approuve || passerALaNouvelleVersion()) return;
  try {
    const change = await actualiser();
    if (passerALaNouvelleVersion() || !change) return;
    // Seul le fil change : une question en cours d'écriture n'est pas effacée.
    if (page === "chat") document.getElementById("fil")?.replaceChildren(...filDeDiscussion());
    if (page === "questions" && !recherche) pageQuestions();
    const q = page === "reponse" && ouverte && questions.find((x) => x.id === ouverte.id);
    if (q && ouverte.etat !== trace(q)) pageReponse(q, ouverte.onglet);
  } catch (x) {
    if (x.statut === 401) await toutOublier();
  }
}

document.addEventListener("visibilitychange", rafraichir); // l'élève revient sur l'application

async function demarrer() {
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  try {
    eleve = (await api("GET", "moi")).eleve;
  } catch (x) {
    eleve = memoire.lire("eleve", null);
    if (x.statut === 401) return eleve ? toutOublier() : pageDate();
    if (!eleve) { // pas d'Internet, et jamais connecté ici
      return afficher(logo(), el("h1", {}, "Pas de connexion"), el("p", {}, x.message),
        el("button", { class: "plein large", onclick: () => location.reload() }, "Réessayer"));
    }
    await ouvrirApplication();
    return eleve.approuve && aller("horsligne");
  }
  await ouvrirApplication();
}

demarrer();
