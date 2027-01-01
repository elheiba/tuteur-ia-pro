import {interpolate, spring, useCurrentFrame, useVideoConfig} from 'remotion';
import {Ecrit} from './Ecriture';
import type {Visuel} from './types';
import {Ajuste, COULEURS, Ligne} from './Visuel';

type Objet = NonNullable<Visuel['objets']>[number];
const MARQUES: Record<string, [string, string]> = {oui: ['✓', '#3ecf8e'], non: ['✕', '#ff6b6b'], question: ['?', '#ffc857']};

// Arrivée puis mouvement continu, discret, pour que l'image reste vivante.
const mouvement = (genre: string, arrivee: number, t: number) => {
  const reste = 1 - arrivee, onde = Math.sin(t * 2);
  switch (genre) {
    case 'glisse': return `translateX(${-260 * reste + 7 * onde}px)`;
    case 'tombe': return `translateY(${-260 * reste}px)`;
    case 'monte': return `translateY(${200 * reste - 9 - 9 * onde}px)`;
    case 'tourne': return `rotate(${-200 * reste + t * 40}deg)`;
    case 'grandit': return `scale(${0.15 + 0.85 * arrivee + 0.03 * onde * arrivee})`;
    case 'balance': return `rotate(${14 * onde}deg)`;
    default: return `translateY(${3 * onde}px) scale(${arrivee})`;
  }
};

const Groupe = ({objet: o, debut, duree, cote}: {objet: Objet; debut: number; duree: number; cote: number}) => {
  const image = useCurrentFrame();
  const {fps} = useVideoConfig();
  const n = Math.max(1, o.nombre ?? 1);
  // Les dessins arrivent un par un : l'élève peut les compter.
  const pas = Math.min(12, duree / n);
  const colonnes = n <= 3 ? n : n === 4 ? 2 : n <= 9 ? 3 : 4;
  const taille = n === 1 ? cote : Math.min(cote * 0.62, cote * 1.25 / colonnes);
  const lent = o.mouvement === 'grandit' && n === 1;
  const texte = interpolate(image, [debut + 4, debut + 14], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const fin = debut + pas * (n - 1) + 14;
  const marque = o.marque ? MARQUES[o.marque] : undefined;
  return (
    <div style={{display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 18}}>
      <div style={{position: 'relative', height: cote * 1.15, display: 'flex', alignItems: 'center'}}>
        <div style={{display: 'grid', gridTemplateColumns: `repeat(${colonnes}, ${taille}px)`, gap: 8}}>
          {Array.from({length: n}, (_, i) => {
            const depart = debut + i * pas;
            const arrivee = spring({frame: image - depart, fps, config: {damping: 13}, durationInFrames: lent ? 60 : 24});
            const t = Math.max(0, image - depart) / fps;
            return (
              <svg key={i} viewBox="0 0 32 32" width={taille} height={taille}
                style={{opacity: interpolate(image, [depart, depart + 6], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'}),
                  transform: mouvement(o.mouvement, arrivee, t + i * 0.4)}}
                dangerouslySetInnerHTML={{__html: o.svg ?? ''}} />
            );
          })}
        </div>
        {marque && (
          <div style={{
            position: 'absolute', right: -44, top: -14, width: 58, height: 58, borderRadius: 29, background: marque[1],
            color: COULEURS.fond, fontSize: 38, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center',
            transform: `scale(${spring({frame: image - fin, fps, config: {damping: 11}, durationInFrames: 20})})`,
          }}>{marque[0]}</div>
        )}
      </div>
      <div className="manuscrit" style={{fontSize: 34, lineHeight: 1.25, textAlign: 'center', maxWidth: Math.max(180, cote * 1.55), opacity: texte}}><Ligne texte={o.texte} /></div>
    </div>
  );
};

export const Illustration = ({objets, lignes}: {objets: Objet[]; lignes: string[]}) => {
  const image = useCurrentFrame();
  const {durationInFrames} = useVideoConfig();
  const etapes = objets.length + lignes.length;
  const duree = (durationInFrames * 0.7) / Math.max(1, etapes);
  const debut = (i: number) => 6 + i * duree;
  const cote = [260, 260, 230, 190, 160, 135][objets.length] ?? 135;
  const visible = (i: number) => interpolate(image, [debut(i), debut(i) + 10], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  return (
    <Ajuste>
      <div style={{display: 'flex', alignItems: 'center', justifyContent: 'center', gap: objets.length > 3 ? 18 : 46, padding: '10px 24px'}}>
        {objets.map((o, i) => [
          i > 0 && o.signe ? (
            <div key={`s${i}`} style={{fontSize: objets.length > 3 ? 56 : 74, fontWeight: 700, color: COULEURS.accent, marginBottom: 60, opacity: visible(i)}}>{o.signe}</div>
          ) : null,
          <Groupe key={i} objet={o} debut={debut(i)} duree={duree} cote={cote} />,
        ])}
      </div>
      {lignes.map((l, i) => (
        <div key={i} style={{fontSize: 42, textAlign: 'center', marginTop: 16}}><Ecrit texte={l} debut={debut(objets.length + i)} duree={duree * 0.85} /></div>
      ))}
    </Ajuste>
  );
};
