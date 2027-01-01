import {Composition} from 'remotion';
import {Lecon} from './Lecon';
import {FPS, images, type LeconProps} from './types';

const vide: LeconProps = {titre: '', mode: 'francais', segments: []};

export const Racine = () => (
  <Composition
    id="Lecon"
    component={Lecon}
    width={1280}
    height={720}
    fps={FPS}
    durationInFrames={FPS}
    defaultProps={vide}
    calculateMetadata={({props}) => ({
      durationInFrames: Math.max(1, props.segments.reduce((n, s) => n + images(s), 0)),
    })}
  />
);
