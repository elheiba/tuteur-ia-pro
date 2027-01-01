// Lit la fiche en JSON sur l'entrée standard et écrit une page HTML prête à imprimer.
import {readFileSync, writeFileSync} from 'node:fs';
import katex from 'katex';
import 'katex/contrib/mhchem';

const f = JSON.parse(readFileSync(0, 'utf8'));
const net = (t) => t.replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const math = (t, displayMode) => katex.renderToString(t, {displayMode, throwOnError: true, strict: 'ignore'});
const texte = (t) => t.split('$').map((m, i) => (i % 2 ? math(m, false) : net(m).replace(/\n/g, '<br>'))).join('');
const titres = {exemple: 'Exemple', retenir: 'À retenir'};
const bloc = (b) => b.type === 'formule' ? `<div class="formule">${math(b.texte, true)}</div>`
  : `<div class="${b.type}">${titres[b.type] ? `<b>${titres[b.type]}</b>` : ''}<p>${texte(b.texte)}</p></div>`;

writeFileSync(process.argv[2], `<!doctype html><html lang="fr"><meta charset="utf-8"><title>${net(f.titre.replaceAll('$', ''))}</title>
<link rel="stylesheet" href="node_modules/katex/dist/katex.min.css">
<link rel="stylesheet" href="node_modules/@fontsource/noto-sans/400.css">
<link rel="stylesheet" href="node_modules/@fontsource/noto-sans/700.css">
<style>
@page { size: A4; margin: 18mm 17mm; }
body { font: 11.5pt/1.55 "Noto Sans", sans-serif; color: #17212b; margin: 0; }
h1 { font-size: 21pt; line-height: 1.25; margin: 0 0 4mm; color: #10243a; border-bottom: 1.2mm solid #ffc857; padding-bottom: 3mm; }
h2 { font-size: 14pt; margin: 8mm 0 2mm; color: #14746f; break-after: avoid; }
p { margin: 2mm 0; }
.formule, .exemple, .retenir, .erreur { break-inside: avoid; }
.formule { margin: 3mm 0; font-size: 12.5pt; }
.exemple, .retenir, .erreur { margin: 4mm 0; padding: 3mm 5mm; border-radius: 2mm; }
.exemple { background: #eef3f8; }
.retenir { background: #e4f5f1; }
.erreur { background: #fdeee9; }
footer { margin-top: 9mm; font-size: 9pt; color: #5b6b7a; }
</style>
<h1>${texte(f.titre)}</h1>
${f.sections.map((s, i) => `<h2>${i + 1}. ${texte(s.titre)}</h2>${s.blocs.map(bloc).join('')}`).join('')}
<div class="erreur"><b>Erreur à éviter</b><p>${texte(f.erreur)}</p></div>
<footer>Réponse écrite par une IA à partir de ton manuel. Vérifie avec ton professeur en cas de doute.</footer></html>`);
