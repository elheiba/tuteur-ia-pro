import katex from 'katex';
import 'katex/contrib/mhchem';
import {interpolate, useCurrentFrame, useVideoConfig} from 'remotion';
import {MAIN} from './dessin-main';

export const MANUSCRITE = '"Patrick Hand", "Noto Sans", sans-serif';
const TAILLE = 120;

/** La main qui tient le crayon. Son point d'origine est la pointe du crayon. */
export const Main = () => (
  <svg x={(-4.7 / 32) * TAILLE} y={(-30 / 32) * TAILLE} width={TAILLE} height={TAILLE} viewBox="0 0 32 32"
    dangerouslySetInnerHTML={{__html: MAIN}} />
);

const formule = (latex: string, displayMode: boolean) =>
  // Le style « display » sans le bloc centré de KaTeX : la largeur reste celle de la formule.
  katex.renderToString(displayMode ? `\\displaystyle ${latex}` : latex, {throwOnError: false, strict: 'ignore'});

/** Nombre de signes à tracer, pour que la main avance à vitesse régulière. */
const poids = (html: string) => Math.max(1, html.replace(/<annotation[\s\S]*?<\/annotation>|<math[\s\S]*?<\/math>|<[^>]*>/g, '').length);

/** Texte écrit par une main, mot après mot. Les formules sont entre deux signes dollar. */
export const Ecrit = ({texte, debut, duree, grand = false}: {texte: string; debut: number; duree: number; grand?: boolean}) => {
  const image = useCurrentFrame();
  const {fps} = useVideoConfig();
  const mots = texte.split('$').flatMap((m, i) => (i % 2
    ? [{html: formule(m, grand), n: 0, brut: ''}]
    : m.split(/(\s+)/).filter(Boolean).map((brut) => ({html: '', n: brut.trim() ? brut.length : 0, brut}))))
    .map((m) => ({...m, n: m.html ? poids(m.html) : m.n}));
  const total = mots.reduce((s, m) => s + m.n, 0);
  // Une ligne courte ne doit pas s'écrire au ralenti.
  const temps = Math.max(1, Math.min(duree, (total * fps) / 7));
  const fait = interpolate(image, [debut, debut + temps], [0, total], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const actif = image >= debut && image < debut + temps + 4;
  let avant = 0;
  return (
    <span className="manuscrit">
      {mots.map((m, i) => {
        if (!m.n) return <span key={i}>{m.brut}</span>;
        const part = Math.min(1, Math.max(0, (fait - avant) / m.n));
        const ici = actif && ((fait >= avant && fait < avant + m.n) || (fait >= total && avant + m.n >= total));
        avant += m.n;
        return (
          <span key={i} style={{position: 'relative', display: 'inline-block'}}>
            <span style={{display: 'inline-block', clipPath: part >= 1 ? undefined : `inset(-40% ${100 - 100 * part}% -40% -10%)`,
              visibility: part > 0 ? 'visible' : 'hidden'}}
              {...(m.html ? {dangerouslySetInnerHTML: {__html: m.html}} : {children: m.brut})} />
            {ici && (
              <svg width={1} height={1} style={{position: 'absolute', overflow: 'visible', zIndex: 2, left: `${100 * part}%`,
                top: `${62 + 22 * Math.sin(image * 1.1)}%`}}><Main /></svg>
            )}
          </span>
        );
      })}
    </span>
  );
};
