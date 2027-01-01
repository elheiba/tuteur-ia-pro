// Lit une liste de formules LaTeX et renvoie celles que KaTeX refuse.
import katex from 'katex';
import 'katex/contrib/mhchem';
import {readFileSync} from 'node:fs';

const erreurs = [];
JSON.parse(readFileSync(0, 'utf8')).forEach((ligne, i) => {
  try {
    katex.renderToString(ligne, {displayMode: true, throwOnError: true, strict: 'ignore'});
  } catch (e) {
    erreurs.push({i, erreur: String(e.message).slice(0, 200)});
  }
});
process.stdout.write(JSON.stringify(erreurs));
