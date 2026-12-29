'use client';

import { useEffect, useImperativeHandle, useRef, type Ref } from 'react';
import { CurtainStage, type CurtainOpening, type CurtainSetting } from './curtainStage';

export interface StageCurtainHandle {
  /** 0–1: how much light the filling word throws on the cloth. */
  setGlow: (level: number) => void;
  /** Parts the curtain. Returns false if there is no cloth on screen to move. */
  open: (opening: CurtainOpening) => boolean;
}

interface StageCurtainProps {
  ref?: Ref<StageCurtainHandle>;
  /** Where the halves meet and what lights them. Null until the word is measured. */
  setting: CurtainSetting | null;
  /** Draw the curtain without any movement. */
  calm: boolean;
  className?: string;
}

/** A velvet stage curtain filling its positioned parent. */
export function StageCurtain({ ref, setting, calm, className }: StageCurtainProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<CurtainStage | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    // The stage makes its own canvas each time: a released WebGL context cannot be
    // revived, and React re-runs effects in development.
    const stage = new CurtainStage(host, calm);
    stageRef.current = stage;
    return () => {
      stageRef.current = null;
      stage.dispose();
    };
  }, [calm]);

  useEffect(() => {
    if (setting) stageRef.current?.arrange(setting);
  }, [setting, calm]);

  useImperativeHandle(
    ref,
    () => ({
      setGlow: (level) => stageRef.current?.setGlow(level),
      open: (opening) => stageRef.current?.open(opening) ?? false,
    }),
    [],
  );

  return <div ref={hostRef} className={className} aria-hidden="true" />;
}
