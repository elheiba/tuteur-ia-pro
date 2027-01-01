/** Lit un PDF dans la page. Les navigateurs de téléphone ne savent pas tous le faire eux-mêmes. */
const DOSSIER = "/pdf/";
let lecteur;

export function preparerLecteur() {
  lecteur ||= import(`${DOSSIER}pdf.min.mjs`).then((pdfjs) => {
    pdfjs.GlobalWorkerOptions.workerSrc = `${DOSSIER}pdf.worker.min.mjs`;
    // Images des livres scannés : gardées dès maintenant, pour lire ensuite sans Internet.
    for (const nom of ["openjpeg.wasm", "jbig2.wasm"]) fetch(`${DOSSIER}wasm/${nom}`).catch(() => {});
    return pdfjs;
  }).catch((e) => {
    lecteur = null;
    throw new Error("Le lecteur de PDF n'a pas pu s'ouvrir. Vérifie ta connexion.", { cause: e });
  });
  return lecteur;
}

/** Lit le fichier par morceaux : un gros livre n'entre pas en entier dans la mémoire du téléphone. */
function ouvrir(pdfjs, blob) {
  const range = new pdfjs.PDFDataRangeTransport(blob.size, null);
  range.requestDataRange = async (debut, fin) => {
    range.onDataRange(debut, new Uint8Array(await blob.slice(debut, fin).arrayBuffer()));
  };
  return pdfjs.getDocument({
    range, disableAutoFetch: true, disableStream: true,
    wasmUrl: `${DOSSIER}wasm/`, cMapUrl: `${DOSSIER}cmaps/`, cMapPacked: true, standardFontDataUrl: `${DOSSIER}polices/`,
  });
}

/**
 * Affiche toutes les pages, mais ne dessine que celles qui sont proches de l'écran.
 * « surPage » reçoit le numéro de la page regardée. Renvoie { pages, allerA, fermer }.
 */
export async function afficherPdf(zone, blob, surPage = () => {}) {
  const pdfjs = await preparerLecteur();
  const tache = ouvrir(pdfjs, blob);
  const pdf = await tache.promise.catch((e) => {
    tache.destroy();
    throw new Error("Ce PDF ne s'ouvre pas.", { cause: e });
  });
  const densite = Math.min(2, devicePixelRatio || 1);
  const premiere = (await pdf.getPage(1)).getViewport({ scale: 1 });
  const feuilles = Array.from({ length: pdf.numPages }, (_, i) => {
    const feuille = document.createElement("div");
    feuille.className = "feuille";
    feuille.dataset.page = i + 1;
    feuille.style.aspectRatio = `${premiere.width} / ${premiere.height}`;
    return feuille;
  });
  zone.replaceChildren(...feuilles.flatMap((feuille, i) => {
    const numero = document.createElement("p");
    numero.textContent = `Page ${i + 1} sur ${pdf.numPages}`;
    return [feuille, numero];
  }));

  const dessins = new Map(); // page proche de l'écran -> dessin en cours
  async function dessiner(feuille) {
    const etat = {};
    dessins.set(feuille, etat);
    const page = await pdf.getPage(Number(feuille.dataset.page));
    if (dessins.get(feuille) !== etat) return;
    const taille = page.getViewport({ scale: 1 });
    feuille.style.aspectRatio = `${taille.width} / ${taille.height}`;
    const vue = page.getViewport({ scale: (feuille.clientWidth / taille.width) * densite });
    const toile = document.createElement("canvas");
    toile.width = Math.round(vue.width);
    toile.height = Math.round(vue.height);
    toile.setAttribute("role", "img");
    etat.rendu = page.render({ canvas: toile, canvasContext: toile.getContext("2d"), viewport: vue });
    await etat.rendu.promise;
    if (dessins.get(feuille) !== etat) return;
    feuille.replaceChildren(toile);
    toile.setAttribute("aria-label", (await page.getTextContent()).items.map((i) => i.str).join(" ") || `Page ${feuille.dataset.page}`);
  }
  function oublier(feuille) {
    dessins.get(feuille)?.rendu?.cancel();
    dessins.delete(feuille);
    const toile = feuille.querySelector("canvas");
    if (toile) toile.width = toile.height = 0; // rend la mémoire tout de suite
    feuille.replaceChildren();
  }
  const proches = new IntersectionObserver((vues) => {
    for (const { target, isIntersecting } of vues) {
      if (!isIntersecting) oublier(target);
      else if (!dessins.has(target)) dessiner(target).catch(() => {}); // dessin annulé, ou page abîmée
    }
  }, { rootMargin: "1200px 0px" });
  const milieu = new IntersectionObserver((vues) => {
    const vue = vues.find((v) => v.isIntersecting);
    if (vue) surPage(Number(vue.target.dataset.page));
  }, { rootMargin: "-49% 0px -49% 0px" });
  feuilles.forEach((f) => { proches.observe(f); milieu.observe(f); });

  return {
    pages: pdf.numPages,
    allerA(n) { feuilles[Math.min(Math.max(1, n), feuilles.length) - 1].scrollIntoView(); },
    fermer() {
      proches.disconnect();
      milieu.disconnect();
      feuilles.forEach(oublier);
      tache.destroy();
    },
  };
}
