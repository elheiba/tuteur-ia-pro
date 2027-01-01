import '@fontsource/noto-sans/400.css';
import '@fontsource/noto-sans/700.css';
import '@fontsource/noto-sans-arabic/400.css';
import '@fontsource/patrick-hand/400.css';
import './ecriture.css';
import 'katex/dist/katex.min.css';
import {useEffect, useState} from 'react';
import {
  AbsoluteFill, Audio, Sequence, continueRender, delayRender, interpolate,
  staticFile, useCurrentFrame, useVideoConfig,
} from 'remotion';
import {COULEURS, Visuel} from './Visuel';
import {images, type LeconProps, type Segment} from './types';

const POLICE = '"Noto Sans", "Noto Sans Arabic", sans-serif';

// Repère affiché en haut : l'élève sait toujours où il en est.
const repere = (segments: Segment[], i: number) => {
  const total = segments.filter((s) => s.role === 'idee').length;
  const role = segments[i].role;
  if (!total || !role || role === 'accroche') return '';
  if (role === 'definition') return 'Définition';
  if (role === 'conclusion') return 'Conclusion';
  const idee = total > 1 ? `Idée ${segments.slice(0, i + 1).filter((s) => s.role === 'idee').length} sur ${total}` : 'Idée';
  return idee + ({exemple: ' · Exemple', resume: ' · À retenir'}[role] ?? '');
};

// Pas de sous-titres : lire en écoutant gêne la concentration. L'écran montre seulement le visuel du segment.
const Scene = ({segment, position}: {segment: Segment; position: string}) => {
  const image = useCurrentFrame();
  return (
    <AbsoluteFill style={{opacity: interpolate(image, [0, 10], [0, 1], {extrapolateRight: 'clamp'})}}>
      <Audio src={staticFile(segment.audio)} />
      <div style={{position: 'absolute', top: 14, right: 70, fontSize: 22, color: COULEURS.courbe}}>{position}</div>
      <div style={{position: 'absolute', top: 40, left: 70, right: 70, bottom: 50}}>
        <Visuel visuel={segment.visuel} />
      </div>
    </AbsoluteFill>
  );
};

export const Lecon = ({segments}: LeconProps) => {
  const image = useCurrentFrame();
  const {durationInFrames} = useVideoConfig();
  const [attente] = useState(() => delayRender('Chargement des polices'));
  useEffect(() => {
    Promise.all([
      document.fonts.load('400 30px "Noto Sans"', 'aé'),
      document.fonts.load('700 30px "Noto Sans"', 'aé'),
      document.fonts.load('400 30px "Noto Sans Arabic"', 'ا'),
      document.fonts.load('400 30px "Patrick Hand"', 'aé'),
      document.fonts.load('400 30px "Patrick Hand"', 'œ'),
      ...['KaTeX_Main', 'KaTeX_Math', 'KaTeX_Size1', 'KaTeX_Size2'].map((f) =>
        document.fonts.load(`${f === 'KaTeX_Math' ? 'italic ' : ''}30px ${f}`)),
    ]).then(() => continueRender(attente));
  }, [attente]);

  let debut = 0;
  return (
    <AbsoluteFill style={{background: COULEURS.fond, fontFamily: POLICE}}>
      {segments.map((s, i) => {
        const from = debut;
        debut += images(s);
        return (
          <Sequence key={i} from={from} durationInFrames={images(s)}>
            <Scene segment={s} position={repere(segments, i)} />
          </Sequence>
        );
      })}
      <div style={{
        position: 'absolute', left: 0, bottom: 0, height: 8, background: COULEURS.accent,
        width: `${(100 * (image + 1)) / durationInFrames}%`,
      }} />
    </AbsoluteFill>
  );
};
