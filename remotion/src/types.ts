export type Partie = {langue: 'fr' | 'ar' | 'en'; texte: string};
export type Visuel = {
  type: 'titre' | 'equation' | 'courbe' | 'schema' | 'points' | 'animation' | 'illustration';
  titre: string;
  lignes?: string[];
  video?: string;
  expression?: string;
  courbe?: [number, number | null][];
  objets?: {svg: string | null; nombre?: number; texte: string; mouvement: string; marque?: string; signe?: string}[];
  noeuds?: string[];
  liens?: {de: number; vers: number; texte: string}[];
};
export type Segment = {role?: string; parties: Partie[]; visuel: Visuel; audio: string; duree: number};
export type LeconProps = {titre: string; mode: 'francais' | 'arabe'; segments: Segment[]};
export const FPS = 30;
export const images = (s: Segment) => Math.ceil(s.duree * FPS);
