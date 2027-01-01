const ecran = document.getElementById("ecran");
const STATUTS = { attente: "En attente", cours: "En cours", prete: "Prête", relancer: "À relancer", refusee: "Refusée" };
let jeton = sessionStorage.getItem("jeton") || "";
let message = "";

function el(balise, attributs = {}, ...enfants) {
  const e = document.createElement(balise);
  for (const [nom, v] of Object.entries(attributs)) {
    if (nom.startsWith("on")) e.addEventListener(nom.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(nom, v);
  }
  e.append(...enfants.flat().filter((x) => x != null && x !== false).map((x) => (typeof x === "number" ? String(x) : x)));
  return e;
}

async function appel(methode, chemin) {
  const r = await fetch(`/admin/${chemin}`, { method: methode, headers: { authorization: `Bearer ${jeton}` } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.erreur || "Erreur du serveur."), { statut: r.status });
  return d;
}

/** Bouton qui agit puis recharge. Avec « confirmer », il faut le toucher deux fois. */
function action(texte, methode, chemin, { confirmer = false, apres = () => "" } = {}) {
  let sur = !confirmer;
  return el("button", {
    onclick: async (e) => {
      if (!sur) { sur = true; e.currentTarget.textContent = "Confirmer ?"; return; }
      e.currentTarget.disabled = true;
      try { message = apres(await appel(methode, chemin)); } catch (x) { message = x.message; }
      await charger();
    },
  }, texte);
}

const tableau = (titres, lignes) => (lignes.length
  ? el("div", { class: "defile" }, el("table", {}, el("tr", {}, titres.map((t) => el("th", {}, t))),
    lignes.map((l) => el("tr", {}, l.map((c) => el("td", {}, c))))))
  : el("p", { class: "gris" }, "Rien pour le moment."));

function connexion(erreur) {
  ecran.replaceChildren(el("h1", {}, "Gestion de Tuteur IA"), el("form", {
    onsubmit: (e) => {
      e.preventDefault();
      jeton = new FormData(e.target).get("jeton").trim();
      sessionStorage.setItem("jeton", jeton);
      charger();
    },
  }, el("label", { for: "jeton" }, "ADMIN_TOKEN"), el("input", { id: "jeton", name: "jeton", type: "password", required: "", autocomplete: "off" }),
  erreur ? el("p", { class: "erreur" }, erreur) : el("p"), el("button", { class: "plein" }, "Entrer")));
}

async function charger() {
  let d;
  try {
    d = await appel("GET", "tout");
  } catch (x) {
    return connexion(jeton ? x.message : "");
  }
  const r = d.reglages;
  ecran.replaceChildren(...[
    el("div", { class: "entete" }, el("h1", {}, "Gestion de Tuteur IA"), el("button", { onclick: charger }, "Actualiser")),
    message && el("p", { class: "info" }, message),
    el("p", { class: "gris" }, [
      `Lancement GitHub : ${r.github ? "prêt" : "GITHUB_JETON manque"}`, `Atelier : ${{ pret: "prêt", court: "ATELIER_TOKEN trop court, 24 caractères au moins. Les leçons attendent.", absent: "ATELIER_TOKEN manque. Les leçons attendent." }[r.atelier]}`,
      "Fichiers : MEGA, copie privée de 3 jours", `Inscription : ${r.groupe ? "avec code du groupe, puis ton accord" : "avec ton accord"}`].join(" · ")),
    el("h2", {}, `Connexions à approuver (${d.demandes.length})`),
    tableau(["Prénom", "Classe", "Demande", "Appareil", "Le", ""], d.demandes.map((x) => [
      x.prenom, `${x.classe} ${x.serie}`, x.connu ? "Nouvelle connexion" : "Nouveau compte", x.appareil,
      new Date(x.cree_le * 1000).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }),
      [action("Approuver", "POST", `demandes/${x.id}/approuver`), " ", action("Refuser", "DELETE", `demandes/${x.id}`, { confirmer: true })]])),
    el("p", { class: "gris" }, "Un compte marche sur un seul téléphone : ton accord déconnecte l'ancien. Demande à la personne si c'est bien elle avant d'approuver une nouvelle connexion."),
    el("h2", {}, "Élèves"),
    tableau(["Prénom", "Classe", "Questions", "Voix sur Kaggle", ""], d.eleves.map((e) => [
      e.prenom, `${e.classe} ${e.serie}`, e.questions,
      action(e.kaggle ? "Oui" : "Non", "POST", `eleves/${e.id}/kaggle`),
      [action("Nouveau code", "POST", `eleves/${e.id}/code`, { confirmer: true, apres: (x) => `Nouveau code de ${e.prenom} : ${x.code}. Il ne sera plus affiché.` }), " ",
        action("Supprimer", "DELETE", `eleves/${e.id}`, { confirmer: true })]])),
    el("p", { class: "gris" }, "« Voix sur Kaggle » : active-le seulement pour ton propre compte."),
    el("h2", {}, "Livres"),
    el("p", {}, `${d.livres.nombre} livre(s) trouvé(s) sur MEGA. `, { attente: "Lecture de la liste en attente…", cours: "Lecture de la liste en cours…" }[d.livres.etat]
      || action("Relire la liste sur MEGA", "POST", "livres"), d.livres.etat === "echec" && " La dernière lecture a échoué."),
    d.livres.aRenommer.length > 0 && el("p", {}, "À renommer, car la classe ou la matière n'est pas claire dans le nom (exemple : MA-6AS-C.pdf) : ",
      d.livres.aRenommer.join(", ")),
    el("h2", {}, "Erreurs signalées"),
    tableau(["Leçon", "Message", ""], d.signalements.map((s) => [s.lecon, s.texte, action("Traité", "DELETE", `signalements/${s.id}`)])),
    el("h2", {}, "Leçons"),
    tableau(["Leçon", "Classe", "Statut", "Modèle", ""], d.lecons.map((l) => [
      l.titre || l.sujet, `${l.classe} ${l.serie}, ${l.matiere}, ${l.langue}`,
      [STATUTS[l.statut], l.etape && ` (${l.etape})`, l.raison && l.statut !== "prete" && ` : ${l.raison}`], l.modele || "",
      [l.statut === "prete" && (l.relue ? "Relue " : action("Marquer relue", "POST", `lecons/${l.id}/relue`)), " ",
        !["attente", "cours"].includes(l.statut) && action("Refaire", "POST", `lecons/${l.id}/refaire`, { confirmer: true })]])),
  ].filter(Boolean));
  message = "";
}

charger();
