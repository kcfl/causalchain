'use client';

import { useGSAP } from '@gsap/react';
import { Environment, Lightformer } from '@react-three/drei';
import { Canvas, useThree } from '@react-three/fiber';
import gsap from 'gsap';
import { useCallback, useEffect, useRef } from 'react';
import { JourneyTrack } from './pax/JourneyTrack';
import { PaxMascot } from './pax/PaxMascot';
import { createPaxMotionChannels, type PaxEmotion, type PaxMotionChannels } from './pax/paxTypes';

gsap.registerPlugin(useGSAP);

interface SceneCanvasProps {
  emotion: PaxEmotion;
  reactionNonce: number;
  ctaHovered: boolean;
  stageHovered: boolean;
  reducedMotion: boolean;
  scrollProgressRef: React.RefObject<number>;
  onPaxClick: () => void;
  onContextLost: () => void;
  onFirstFrame: () => void;
}

function VisibilityPauseController() {
  const { setFrameloop, invalidate } = useThree();

  useEffect(() => {
    const handleVisibility = () => {
      if (document.hidden) {
        setFrameloop('demand');
      } else {
        setFrameloop('always');
        invalidate();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [setFrameloop, invalidate]);

  return null;
}

function ScrollChannelBridge({
  scrollProgressRef,
  motionRef,
}: {
  scrollProgressRef: React.RefObject<number>;
  motionRef: React.RefObject<PaxMotionChannels>;
}) {
  useEffect(() => {
    let rafId = 0;
    const sync = () => {
      motionRef.current.scrollProgress = scrollProgressRef.current;
      rafId = requestAnimationFrame(sync);
    };
    rafId = requestAnimationFrame(sync);
    return () => cancelAnimationFrame(rafId);
  }, [scrollProgressRef, motionRef]);

  return null;
}

function StudioLighting() {
  return (
    <>
      <hemisphereLight args={['#ECFFF5', '#4D7B66', 1.15]} />
      <directionalLight
        position={[4.2, 6.8, 5.2]}
        intensity={2.35}
        color="#FFF8EE"
        castShadow
        shadow-mapSize={[1024, 1024]}
        shadow-bias={-0.0004}
        shadow-normalBias={0.03}
        shadow-camera-near={1}
        shadow-camera-far={20}
        shadow-camera-left={-4}
        shadow-camera-right={4}
        shadow-camera-top={4}
        shadow-camera-bottom={-4}
      />
      <directionalLight position={[-4.5, 3.2, -3.5]} intensity={0.95} color="#D8FFF0" />

      <Environment resolution={128} frames={1} environmentIntensity={0.62}>
        <Lightformer
          form="rect"
          intensity={2.2}
          color="#FFFFFF"
          position={[0, 5, 3]}
          rotation={[Math.PI / 2.4, 0, 0]}
          scale={[6, 4, 1]}
        />
        <Lightformer
          form="circle"
          intensity={1.6}
          color="#FFF2DC"
          position={[5, 2, 4]}
          scale={3.5}
        />
        <Lightformer
          form="rect"
          intensity={1.1}
          color="#B8F2D6"
          position={[-5, 1, -2]}
          rotation={[0, Math.PI / 2, 0]}
          scale={[5, 3, 1]}
        />
      </Environment>
    </>
  );
}

export function SceneCanvas({
  emotion,
  reactionNonce,
  ctaHovered,
  stageHovered,
  reducedMotion,
  scrollProgressRef,
  onPaxClick,
  onContextLost,
  onFirstFrame,
}: SceneCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const motionRef = useRef<PaxMotionChannels>(createPaxMotionChannels(reducedMotion));
  const quickPointerX = useRef<gsap.QuickToFunc | null>(null);
  const quickPointerY = useRef<gsap.QuickToFunc | null>(null);
  const reactionTlRef = useRef<gsap.core.Timeline | null>(null);
  const hasPlayedEntrance = useRef(false);

  const handleStageHoverChange = useCallback(
    (hovered: boolean) => {
      if (reducedMotion) {
        motionRef.current.stageHover = hovered ? 1 : 0;
        return;
      }
      gsap.to(motionRef.current, {
        stageHover: hovered ? 1 : 0,
        duration: 0.28,
        ease: 'power2.out',
        overwrite: 'auto',
      });
    },
    [reducedMotion],
  );

  // Coordinated opening entrance + pointer tracking.
  useGSAP(
    () => {
      const ch = motionRef.current;

      if (reducedMotion) {
        reactionTlRef.current?.kill();
        gsap.killTweensOf(ch);
        ch.dropY = 0;
        ch.hopY = 0;
        ch.squashY = 1;
        ch.pointerX = 0;
        ch.pointerY = 0;
        ch.reactionTiltZ = 0;
        ch.reactionPitchX = 0;
        ch.reactionYawY = 0;
        ch.flapLeft = 0;
        ch.flapRight = 0;
        ch.tagSwing = 0;
        ch.ctaAttention = ctaHovered ? 1 : 0;
        hasPlayedEntrance.current = true;
        return;
      }

      if (!hasPlayedEntrance.current) {
        hasPlayedEntrance.current = true;
        ch.dropY = 2.65;
        ch.squashY = 1.1;
        const intro = gsap.timeline({ defaults: { overwrite: 'auto' } });
        intro
          .to(ch, { dropY: 0, duration: 0.68, ease: 'bounce.out' })
          .to(ch, { squashY: 0.77, duration: 0.08, ease: 'power2.out' }, 0.24)
          .to(ch, { squashY: 1.07, duration: 0.13, ease: 'power2.out' }, 0.32)
          .to(ch, { squashY: 0.94, duration: 0.1, ease: 'power2.inOut' }, 0.45)
          .to(ch, { squashY: 1.0, duration: 0.25, ease: 'elastic.out(1, 0.48)' }, 0.55)
          .to(ch, { flapLeft: 0.16, flapRight: 0.14, duration: 0.11, ease: 'power2.out' }, 0.24)
          .to(ch, { flapLeft: 0, flapRight: 0, duration: 0.42, ease: 'elastic.out(1, 0.42)' }, 0.35)
          .to(ch, { tagSwing: 0.28, duration: 0.13, ease: 'power2.out' }, 0.24)
          .to(ch, { tagSwing: 0, duration: 0.58, ease: 'elastic.out(1, 0.38)' }, 0.37)
          // Subtle attentive notice once settled
          .to(ch, { reactionYawY: -0.06, duration: 0.22, ease: 'power2.out' }, 0.78)
          .to(ch, { reactionYawY: 0, duration: 0.36, ease: 'power2.inOut' }, 1.05);
      }

      quickPointerX.current = gsap.quickTo(ch, 'pointerX', {
        duration: 0.36,
        ease: 'power3.out',
      });
      quickPointerY.current = gsap.quickTo(ch, 'pointerY', {
        duration: 0.36,
        ease: 'power3.out',
      });

      const finePointer =
        typeof window.matchMedia === 'function' && window.matchMedia('(pointer: fine)').matches;
      if (!finePointer) return;

      const handlePointerMove = (event: PointerEvent) => {
        const nx = (event.clientX / window.innerWidth) * 2 - 1;
        const ny = -(event.clientY / window.innerHeight) * 2 + 1;
        quickPointerX.current?.(Math.max(-1, Math.min(1, nx)));
        quickPointerY.current?.(Math.max(-1, Math.min(1, ny)));
      };

      const handlePointerLeave = () => {
        quickPointerX.current?.(0);
        quickPointerY.current?.(0);
      };

      window.addEventListener('pointermove', handlePointerMove, { passive: true });
      document.addEventListener('pointerleave', handlePointerLeave);
      return () => {
        window.removeEventListener('pointermove', handlePointerMove);
        document.removeEventListener('pointerleave', handlePointerLeave);
      };
    },
    { scope: containerRef, dependencies: [reducedMotion] },
  );

  // Subtle attentive turn when visitor hovers/focuses the primary CTA or PAX stage.
  useGSAP(
    () => {
      gsap.to(motionRef.current, {
        ctaAttention: ctaHovered ? 1 : 0,
        stageHover: stageHovered ? 1 : 0,
        duration: reducedMotion ? 0 : 0.26,
        ease: 'power2.out',
        overwrite: 'auto',
      });
    },
    { scope: containerRef, dependencies: [ctaHovered, stageHovered, reducedMotion] },
  );

  // Safe cancellable reaction timeline prevents overlapping rapid clicks from breaking PAX's pose.
  useGSAP(
    () => {
      reactionTlRef.current?.kill();
      const ch = motionRef.current;

      if (reducedMotion || reactionNonce === 0) {
        ch.hopY = 0;
        ch.squashY = 1;
        ch.flapLeft = 0;
        ch.flapRight = 0;
        ch.reactionPitchX = 0;
        ch.reactionTiltZ = 0;
        ch.reactionYawY = 0;
        ch.tagSwing = 0;
        return;
      }

      if (emotion === 'idle' || emotion === 'sleepy') {
        reactionTlRef.current = gsap.timeline({ defaults: { overwrite: 'auto' } }).to(ch, {
          hopY: 0,
          squashY: 1,
          flapLeft: 0,
          flapRight: 0,
          reactionPitchX: 0,
          reactionTiltZ: 0,
          reactionYawY: 0,
          tagSwing: 0,
          duration: 0.28,
          ease: 'power2.out',
        });
        return;
      }

      const tl = gsap.timeline({
        defaults: { overwrite: 'auto' },
        onInterrupt: () => {
          ch.hopY = 0;
          ch.reactionPitchX = 0;
        },
      });
      reactionTlRef.current = tl;

      if (emotion === 'curious') {
        tl.to(ch, { squashY: 0.89, hopY: 0, reactionYawY: 0.04, duration: 0.07, ease: 'power2.out' })
          .to(ch, {
            squashY: 1.08,
            hopY: 0.24,
            flapLeft: 0.14,
            tagSwing: 0.22,
            duration: 0.16,
            ease: 'power2.out',
          })
          .to(ch, { hopY: 0, duration: 0.26, ease: 'bounce.out' })
          .to(ch, { squashY: 0.9, flapLeft: 0, duration: 0.08, ease: 'power2.out' }, '<0.12')
          .to(ch, { squashY: 1, tagSwing: 0, reactionYawY: 0, duration: 0.34, ease: 'elastic.out(1, 0.45)' });
      } else if (emotion === 'surprised') {
        tl.to(ch, { squashY: 0.82, hopY: 0, duration: 0.06, ease: 'power2.out' })
          .to(ch, {
            squashY: 1.18,
            hopY: 0.42,
            flapLeft: 0.26,
            flapRight: 0.26,
            reactionPitchX: -0.09,
            tagSwing: -0.32,
            duration: 0.15,
            ease: 'power3.out',
          })
          .to(ch, { hopY: 0, reactionPitchX: 0, duration: 0.34, ease: 'bounce.out' })
          .to(ch, { squashY: 0.85, duration: 0.08, ease: 'power2.out' }, '<0.14')
          .to(ch, {
            squashY: 1,
            flapLeft: 0,
            flapRight: 0,
            tagSwing: 0,
            duration: 0.4,
            ease: 'elastic.out(1, 0.42)',
          });
      } else if (emotion === 'wink') {
        tl.to(ch, { squashY: 0.93, reactionYawY: -0.14, duration: 0.12, ease: 'power2.out' }).to(ch, {
          squashY: 1,
          hopY: 0,
          reactionYawY: 0,
          reactionPitchX: 0,
          flapLeft: 0,
          flapRight: 0,
          tagSwing: 0,
          duration: 0.6,
          ease: 'elastic.out(1, 0.5)',
        });
      } else {
        // happy / love: two quick, light bounces
        tl.to(ch, { squashY: 0.88, duration: 0.07, ease: 'power2.out' })
          .to(ch, { squashY: 1.08, hopY: 0.2, flapLeft: 0.12, flapRight: 0.12, duration: 0.14, ease: 'power2.out' })
          .to(ch, { squashY: 0.94, hopY: 0, duration: 0.15, ease: 'power2.in' })
          .to(ch, { squashY: 1.04, hopY: 0.12, tagSwing: 0.2, duration: 0.12, ease: 'power2.out' })
          .to(ch, { hopY: 0, duration: 0.15, ease: 'power2.in' })
          .to(ch, {
            squashY: 1,
            flapLeft: 0,
            flapRight: 0,
            tagSwing: 0,
            reactionYawY: 0,
            reactionPitchX: 0,
            duration: 0.36,
            ease: 'elastic.out(1, 0.45)',
          });
      }
    },
    { scope: containerRef, dependencies: [emotion, reactionNonce, reducedMotion] },
  );

  return (
    <div ref={containerRef} style={{ width: '100%', height: '100%' }}>
      <Canvas
        shadows="percentage"
        dpr={[1, 1.5]}
        camera={{ position: [0.36, 0.72, 4.35], fov: 32, near: 0.1, far: 40 }}
        gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
        onCreated={({ gl }) => {
          const canvas = gl.domElement;
          const handleLost = (event: Event) => {
            event.preventDefault();
            onContextLost();
          };
          canvas.addEventListener('webglcontextlost', handleLost, false);
        }}
        role="img"
        aria-label={`Interactive 3D PAX parcel mascot in ${emotion} state. Click to trigger a reaction.`}
      >
        <VisibilityPauseController />
        <ScrollChannelBridge scrollProgressRef={scrollProgressRef} motionRef={motionRef} />
        <StudioLighting />
        <JourneyTrack motionRef={motionRef} />
        <PaxMascot
          emotion={emotion}
          reducedMotion={reducedMotion}
          motionRef={motionRef}
          onInteract={onPaxClick}
          onStageHoverChange={handleStageHoverChange}
          onFirstFrame={onFirstFrame}
        />
      </Canvas>
    </div>
  );
}
