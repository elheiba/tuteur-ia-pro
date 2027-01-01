import katex from 'katex';
import 'katex/contrib/mhchem';
import {useLayoutEffect, useRef, useState, type ReactNode} from 'react';
import {Freeze, OffthreadVideo, interpolate, staticFile, useCurrentFrame, useVideoConfig} from 'remotion';
import {Ecrit, Main, MANUSCRITE} from './Ecriture';
import {Illustration} from './Illustration';
import type {Visuel as V} from './types';

export const COULEURS = {fond: '#10243a', texte: '#f3f6fa', doux: '#9db2c8', accent: '#ffc857', courbe: '#5fd3bc'};

// Fait apparaître l'élément i sur n pendant la première partie du segment.
export const useApparition = () => {
  const image = useCurrentFrame();
  const {durationInFrames} = useVideoConfig();
  return (i: number, n: number) => {
    const depart = 8 + (i * durationInFrames * 0.65) / Math.max(1, n);
    return interpolate(image, [depart, depart + 12], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  };
};

// Réduit le contenu s'il dépasse la zone disponible.
export const Ajuste = ({children}: {children: ReactNode}) => {
  const zone = useRef<HTMLDivElement>(null);
  const contenu = useRef<HTMLDivElement>(null);
  const [echelle, setEchelle] = useState(1);
  useLayoutEffect(() => {
    const mesurer = () => {
      const z = zone.current, c = contenu.current;
      if (z && c) setEchelle(Math.min(1, z.clientWidth / c.offsetWidth, z.clientHeight / c.offsetHeight));
    };
    mesurer();
    document.fonts.ready.then(mesurer);
  });
  return (
    <div ref={zone} style={{flex: 1, minHeight: 0, display: 'flex', alignItems: 'center', justifyContent: 'center'}}>
      <div ref={contenu} style={{transform: `scale(${echelle})`, flexShrink: 0}}>{children}</div>
    </div>
  );
};

// Moment où la main écrit la ligne i sur n : une ligne après l'autre, avec une courte pause.
const useLigne = () => {
  const {durationInFrames} = useVideoConfig();
  return (i: number, n: number) => {
    const part = (durationInFrames * 0.75) / Math.max(1, n);
    return {debut: 8 + i * part, duree: part * 0.85};
  };
};

const Equation = ({lignes}: {lignes: string[]}) => {
  const ligne = useLigne();
  return (
    <Ajuste>
      {lignes.map((l, i) => (
        <div key={i} style={{fontSize: 46, margin: '30px 0', textAlign: 'center'}}>
          <Ecrit texte={`$${l}$`} grand {...ligne(i, lignes.length)} />
        </div>
      ))}
    </Ajuste>
  );
};

// Texte où une formule LaTeX s'écrit entre deux signes dollar.
export const Ligne = ({texte}: {texte: string}) => (
  <>
    {texte.split('$').map((m, i) => (i % 2
      ? <span key={i} dangerouslySetInnerHTML={{__html: katex.renderToString(m, {throwOnError: false, strict: 'ignore'})}} />
      : <span key={i}>{m}</span>))}
  </>
);

// Écran divisé en deux : le texte à gauche, l'animation Blender à droite.
const DUREE_ANIMATION = 8, PAUSE = 3;
const Animation = ({lignes, video}: {lignes: string[]; video: string}) => {
  const ligne = useLigne();
  const image = useCurrentFrame();
  const {durationInFrames, fps} = useVideoConfig();
  const total = durationInFrames / fps;
  // Un peu plus vite si la voix est courte ; rejouée si la voix est longue.
  const vitesse = Math.max(1, DUREE_ANIMATION / Math.max(1, total - 1.5));
  const periode = DUREE_ANIMATION / vitesse + PAUSE;
  const passages = Math.max(1, Math.floor((total + PAUSE - 1) / periode));
  const t = Math.max(0, image / fps - 0.4);
  const dans = t - Math.min(passages - 1, Math.floor(t / periode)) * periode;
  const position = Math.min(Math.round(dans * vitesse * fps), DUREE_ANIMATION * fps - 3);
  return (
    <div style={{flex: 1, minHeight: 0, display: 'flex', gap: 40, alignItems: 'center'}}>
      <div style={{flex: 1, alignSelf: 'stretch', display: 'flex'}}>
        <Ajuste>
          <div style={{fontSize: 38, lineHeight: 1.45, width: 520}}>
            {lignes.map((l, i) => <div key={i} style={{margin: '18px 0'}}><Ecrit texte={l} {...ligne(i, lignes.length)} /></div>)}
          </div>
        </Ajuste>
      </div>
      <div style={{width: 500, height: 437, borderRadius: 18, overflow: 'hidden', border: `3px solid ${COULEURS.courbe}`}}>
        <Freeze frame={position}>
          <OffthreadVideo muted src={staticFile(video)} style={{width: '100%', height: '100%'}} />
        </Freeze>
      </div>
    </div>
  );
};

const Points = ({lignes}: {lignes: string[]}) => {
  const opacite = useApparition();
  const ligne = useLigne();
  return (
    <Ajuste>
      <ul style={{fontSize: 42, lineHeight: 1.4, width: 1000, margin: 0}}>
        {lignes.map((l, i) => <li key={i} style={{margin: '14px 0', opacity: opacite(i, lignes.length)}}><Ecrit texte={l} {...ligne(i, lignes.length)} /></li>)}
      </ul>
    </Ajuste>
  );
};

const pas = (etendue: number) => {
  const brut = etendue / 8;
  const p = 10 ** Math.floor(Math.log10(brut));
  return [1, 2, 5, 10].map((k) => k * p).find((v) => v >= brut)!;
};
const graduations = (min: number, max: number) => {
  const p = pas(max - min);
  const liste: number[] = [];
  for (let k = Math.ceil(min / p); k * p <= max + 1e-9; k++) liste.push(Number((k * p).toPrecision(6)));
  return liste;
};

const Courbe = ({points}: {points: [number, number | null][]}) => {
  const image = useCurrentFrame();
  const {durationInFrames} = useVideoConfig();
  const L = 1000, H = 420;
  // Écarte les valeurs extrêmes, par exemple près d'une asymptote.
  const ys = points.flatMap((p) => (p[1] === null ? [] : [p[1]])).sort((a, b) => a - b);
  const q = (t: number) => ys[Math.round(t * (ys.length - 1))];
  const marge = (q(0.95) - q(0.05)) * 3;
  let ymin = Math.max(ys[0], q(0.05) - marge), ymax = Math.min(ys[ys.length - 1], q(0.95) + marge);
  if (ymin > 0 && ymin < (ymax - ymin)) ymin = 0;
  if (ymax < 0 && -ymax < (ymax - ymin)) ymax = 0;
  const bord = (ymax - ymin) * 0.08 || 1;
  ymin -= bord;
  ymax += bord;
  const xmin = points[0][0], xmax = points[points.length - 1][0];
  const X = (x: number) => ((x - xmin) / (xmax - xmin)) * L;
  const Y = (y: number) => H - ((y - ymin) / (ymax - ymin)) * H;
  const fin = interpolate(image, [10, Math.max(11, durationInFrames * 0.6)], [0, points.length], {
    extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
  });
  let d = '', leve = true;
  let bout: [number, number] | null = null;
  points.slice(0, Math.ceil(fin)).forEach(([x, y], i) => {
    const avant = i ? points[i - 1][1] : null;
    if (y === null || y < ymin || y > ymax) {
      leve = true;
      return;
    }
    if (avant !== null && Math.abs(y - avant) > (ymax - ymin) * 0.6) leve = true;
    d += `${leve ? 'M' : 'L'}${X(x).toFixed(1)},${Y(y).toFixed(1)}`;
    leve = false;
    bout = [X(x), Y(y)];
  });
  const x0 = xmin <= 0 && xmax >= 0 ? X(0) : 0;
  const y0 = ymin <= 0 && ymax >= 0 ? Y(0) : H;
  const ecrire = (v: number) => String(v).replace('.', ',').replace('-', '−');
  return (
    <Ajuste>
      <svg width={L + 80} height={H + 50} viewBox={`-60 -10 ${L + 80} ${H + 50}`} fontSize={20} fill={COULEURS.doux}>
        {graduations(xmin, xmax).map((v) => (
          <g key={`x${v}`}>
            <line x1={X(v)} x2={X(v)} y1={0} y2={H} stroke="#ffffff18" />
            {v !== 0 && <text x={X(v)} y={Math.min(y0 + 26, H + 26)} textAnchor="middle">{ecrire(v)}</text>}
          </g>
        ))}
        {graduations(ymin, ymax).map((v) => (
          <g key={`y${v}`}>
            <line x1={0} x2={L} y1={Y(v)} y2={Y(v)} stroke="#ffffff18" />
            {v !== 0 && <text x={x0 - 8} y={Y(v) + 7} textAnchor="end">{ecrire(v)}</text>}
          </g>
        ))}
        <line x1={0} x2={L} y1={y0} y2={y0} stroke={COULEURS.doux} strokeWidth={2} />
        <line x1={x0} x2={x0} y1={0} y2={H} stroke={COULEURS.doux} strokeWidth={2} />
        <path d={d} fill="none" stroke={COULEURS.courbe} strokeWidth={5} strokeLinejoin="round" />
        {bout && fin < points.length && <g transform={`translate(${bout[0]} ${bout[1]})`}><Main /></g>}
      </svg>
    </Ajuste>
  );
};

const Schema = ({noeuds, liens}: {noeuds: string[]; liens: NonNullable<V['liens']>}) => {
  const opacite = useApparition();
  const n = noeuds.length, l = 230, h = 92, L = 1100, H = 440;
  const ligne = n <= 3;
  const centre = (i: number) => {
    if (ligne) return {x: (L * (i + 0.5)) / n, y: H / 2};
    const a = (2 * Math.PI * i) / n - Math.PI / 2;
    return {x: L / 2 + 420 * Math.cos(a), y: H / 2 + 170 * Math.sin(a)};
  };
  // Point où la flèche touche le bord de la boîte.
  const bord = (de: {x: number; y: number}, vers: {x: number; y: number}) => {
    const dx = vers.x - de.x, dy = vers.y - de.y;
    const t = Math.min((l / 2 + 8) / (Math.abs(dx) || 1e-6), (h / 2 + 8) / (Math.abs(dy) || 1e-6));
    return {x: de.x + dx * t, y: de.y + dy * t};
  };
  return (
    <Ajuste>
      <svg width={L} height={H} viewBox={`0 -10 ${L} ${H + 20}`}>
        <defs>
          <marker id="fleche" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto">
            <path d="M0,0L10,5L0,10z" fill={COULEURS.accent} />
          </marker>
        </defs>
        {liens.filter((k) => k.de !== k.vers).map((k, i) => {
          const a = centre(k.de), b = centre(k.vers), p = bord(a, b), r = bord(b, a);
          // Sur une rangée, un lien qui saute une boîte passe au-dessus.
          const saut = ligne && Math.abs(k.de - k.vers) > 1;
          const mx = (p.x + r.x) / 2, my = (p.y + r.y) / 2;
          const haut = H / 2 - h / 2 - 8;
          const trace = saut ? `M${a.x},${haut}Q${mx},${haut - 170} ${b.x},${haut}` : `M${p.x},${p.y}L${r.x},${r.y}`;
          return (
            <g key={i} opacity={opacite(Math.max(k.de, k.vers), n)}>
              <path d={trace} fill="none" stroke={COULEURS.accent} strokeWidth={4} markerEnd="url(#fleche)" />
              <text x={mx} y={saut ? haut - 95 : my - (ligne ? h / 2 + 18 : 10)} textAnchor="middle" fontSize={22}
                fill={COULEURS.texte} stroke={COULEURS.fond} strokeWidth={14} strokeLinejoin="round" paintOrder="stroke">{k.texte}</text>
            </g>
          );
        })}
        {noeuds.map((t, i) => {
          const c = centre(i);
          return (
            <g key={i} opacity={opacite(i, n)}>
              <rect x={c.x - l / 2} y={c.y - h / 2} width={l} height={h} rx={14} fill="#1d3b5c" stroke={COULEURS.courbe} strokeWidth={3} />
              <foreignObject x={c.x - l / 2 + 8} y={c.y - h / 2} width={l - 16} height={h}>
                <div style={{height: h, display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center',
                  color: COULEURS.texte, fontFamily: MANUSCRITE, fontSize: t.replace(/\$[^$]*\$/g, 'H2O').length > 34 ? 20 : 27, lineHeight: 1.2}}><div className="manuscrit"><Ligne texte={t} /></div></div>
              </foreignObject>
            </g>
          );
        })}
      </svg>
    </Ajuste>
  );
};

export const Visuel = ({visuel: v}: {visuel: V}) => {
  if (v.type === 'titre') {
    return (
      <div style={{height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center',
        color: COULEURS.texte, fontSize: 68, fontWeight: 700, lineHeight: 1.25}}><div><Ligne texte={v.titre} /></div></div>
    );
  }
  return (
    <div style={{height: '100%', display: 'flex', flexDirection: 'column', color: COULEURS.texte}}>
      <div style={{fontSize: 40, fontWeight: 700, color: COULEURS.accent, marginBottom: 12}}><Ligne texte={v.titre} /></div>
      {v.type === 'equation' && <Equation lignes={v.lignes ?? []} />}
      {v.type === 'points' && <Points lignes={v.lignes ?? []} />}
      {v.type === 'animation' && v.video && <Animation lignes={v.lignes ?? []} video={v.video} />}
      {v.type === 'courbe' && <Courbe points={v.courbe ?? []} />}
      {v.type === 'illustration' && <Illustration objets={v.objets ?? []} lignes={v.lignes ?? []} />}
      {v.type === 'schema' && <Schema noeuds={v.noeuds ?? []} liens={v.liens ?? []} />}
    </div>
  );
};
