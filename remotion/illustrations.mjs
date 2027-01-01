// Lit une liste d'emojis et renvoie le dessin SVG de chacun, ou null s'il n'existe pas (Fluent Emoji, licence MIT).
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';

const paquet = '@iconify-json/fluent-emoji-flat';
const require = createRequire(import.meta.url);
const noms = require(`${paquet}/chars.json`), {icons, aliases = {}} = require(`${paquet}/icons.json`);
// Ni variante d'affichage, ni couleur de peau : un seul dessin par emoji.
const code = (e) => [...e.trim()].map((c) => c.codePointAt(0)).filter((c) => c !== 0xfe0f && !(c >= 0x1f3fb && c <= 0x1f3ff))
  .map((c) => c.toString(16)).join('-');
const dessin = (e) => {
  const nom = noms[code(e)];
  return (icons[nom] ?? icons[aliases[nom]?.parent])?.body ?? null;
};
process.stdout.write(JSON.stringify(JSON.parse(readFileSync(0, 'utf8')).map(dessin)));
