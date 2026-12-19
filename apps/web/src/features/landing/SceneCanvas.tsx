import { useGSAP } from '@gsap/react';
import { Environment, Lightformer } from '@react-three/drei';
import { Canvas, useThree } from '@react-three/fiber';
import gsap from 'gsap';
import { useEffect, useRef } from 'react';
import { PaxMascot } from './pax/PaxMascot';
import { createPaxMotionChannels, type PaxEmotion, type PaxMotionChannels } from './pax/paxTypes';

gsap.registerPlugin(useGSAP);

interface SceneCanvasProps {
  emotion: PaxEmotion;
  reducedMotion: boolean;
  onPaxClick: () => void;
  onContextLost: () => void;
  onReady?: () => void;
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
        shadow-camera-left={-3.5}
        shadow-camera-right={3.5}
        shadow-camera-top={3.5}
        shadow-camera-bottom={-3.5}
      />
      {/* Cool mint rim light separates kraft orange silhouette cleanly from backdrop */}
      <directionalLight position={[-4.5, 3.2, -3.5]} intensity={0.95} color="#D8FFF0" />

      {/* Local procedural studio reflections — zero remote HDRI downloads */}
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
  reducedMotion,
  onPaxClick,
  onContextLost,
  onReady,
}: SceneCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const motionRef = useRef<PaxMotionChannels>(createPaxMotionChannels(reducedMotion));
  const quickPointerX = useRef<gsap.QuickToFunc | null>(null);
  const quickPointerY = useRef<gsap.QuickToFunc | null>(null);
  const hasPlayedEntrance = useRef(false);

  // GSAP owns plain numeric channels only (entrance drop, bounce, pointer smoothing, reactions).
  useGSAP(
    () => {
      const ch = motionRef.current;

      if (reducedMotion) {
        gsap.killTweensOf(ch);
        ch.dropY = 0;
        ch.hopY = 0;
        ch.squashY = 1;
        ch.pointerX = 0;
        ch.pointerY = 0;
        ch.reactionTiltZ = 0;
        ch.reactionPitchX = 0;
        ch.flapLeft = 0;
        ch.flapRight = 0;
        ch.tagSwing = 0;
        hasPlayedEntrance.current = true;
        return;
      }

      if (!hasPlayedEntrance.current) {
        hasPlayedEntrance.current = true;
        ch.dropY = 2.9;
        ch.squashY = 1.12;
        const intro = gsap.timeline({ defaults: { overwrite: 'auto' } });
        intro
          .to(ch, { dropY: 0, duration: 0.72, ease: 'bounce.out' })
          .to(ch, { squashY: 0.76, duration: 0.09, ease: 'power2.out' }, 0.25)
          .to(ch, { squashY: 1.07, duration: 0.14, ease: 'power2.out' }, 0.34)
          .to(ch, { squashY: 0.94, duration: 0.11, ease: 'power2.inOut' }, 0.48)
          .to(ch, { squashY: 1.0, duration: 0.26, ease: 'elastic.out(1, 0.45)' }, 0.59)
          .to(ch, { tagSwing: 0.32, duration: 0.14, ease: 'power2.out' }, 0.25)
          .to(ch, { tagSwing: 0, duration: 0.65, ease: 'elastic.out(1, 0.35)' }, 0.39);
      }

      quickPointerX.current = gsap.quickTo(ch, 'pointerX', {
        duration: 0.38,
        ease: 'power3.out',
      });
      quickPointerY.current = gsap.quickTo(ch, 'pointerY', {
        duration: 0.38,
        ease: 'power3.out',
      });

      const finePointer =
        typeof window.matchMedia === 'function' && window.matchMedia('(pointer: fine)').matches;

      if (!finePointer) {
        return;
      }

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

  // Discrete emotional reaction pulses (curious hop / surprised double-take)
  useGSAP(
    () => {
      if (reducedMotion || emotion === 'idle') {
        return;
      }
      const ch = motionRef.current;
      const tl = gsap.timeline({ defaults: { overwrite: 'auto' } });
      if (emotion === 'curious') {
        tl.to(ch, { squashY: 0.9, hopY: 0, duration: 0.08, ease: 'power2.out' })
          .to(ch, { squashY: 1.09, hopY: 0.28, flapLeft: 0.14, tagSwing: 0.25, duration: 0.18, ease: 'power2.out' })
          .to(ch, { hopY: 0, duration: 0.28, ease: 'bounce.out' })
          .to(ch, { squashY: 0.89, flapLeft: 0.02, duration: 0.08, ease: 'power2.out' }, '<0.12')
          .to(ch, { squashY: 1.0, tagSwing: 0, duration: 0.36, ease: 'elastic.out(1, 0.45)' });
      } else if (emotion === 'surprised') {
        tl.to(ch, { squashY: 0.82, duration: 0.07, ease: 'power2.out' })
          .to(ch, {
            squashY: 1.2,
            hopY: 0.48,
            flapLeft: 0.28,
            flapRight: 0.28,
            reactionPitchX: -0.1,
            tagSwing: -0.35,
            duration: 0.16,
            ease: 'power3.out',
          })
          .to(ch, { hopY: 0, reactionPitchX: 0, duration: 0.36, ease: 'bounce.out' })
          .to(ch, { squashY: 0.84, duration: 0.09, ease: 'power2.out' }, '<0.14')
          .to(ch, {
            squashY: 1.0,
            flapLeft: 0,
            flapRight: 0,
            tagSwing: 0,
            duration: 0.42,
            ease: 'elastic.out(1, 0.4)',
          });
      }
    },
    { scope: containerRef, dependencies: [emotion, reducedMotion] },
  );

  return (
    <div ref={containerRef} style={{ width: '100%', height: '100%' }}>
      <Canvas
        shadows="percentage"
        dpr={[1, 1.5]}
        camera={{ position: [0.36, 0.72, 4.42], fov: 31, near: 0.1, far: 40 }}
        gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
        onCreated={({ gl }) => {
          onReady?.();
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
        <StudioLighting />
        <PaxMascot
          emotion={emotion}
          reducedMotion={reducedMotion}
          motionRef={motionRef}
          onInteract={onPaxClick}
        />
      </Canvas>
    </div>
  );
}
