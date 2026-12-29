'use client';

import { useFrame, type ThreeEvent } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { createPaxTextureSet } from './paxTextures';
import type { PaxEmotion, PaxMotionChannels } from './paxTypes';

interface PaxMascotProps {
  emotion: PaxEmotion;
  reducedMotion: boolean;
  motionRef: React.RefObject<PaxMotionChannels>;
  onInteract: () => void;
  onStageHoverChange: (hovered: boolean) => void;
  onFirstFrame?: () => void;
}

const BODY_W = 1.66;
const BODY_H = 1.24;
const BODY_D = 1.44;
const FOOT_H = 0.08;
const BODY_CENTER_Y = FOOT_H + BODY_H / 2 - 0.02;

function damp(current: number, target: number, lambda: number, dt: number): number {
  return THREE.MathUtils.lerp(current, target, 1 - Math.exp(-lambda * dt));
}

/**
 * A flat plate with truly rounded corners. RoundedBoxGeometry cannot do this:
 * its radius is limited by the thinnest side, so thin plates come out square.
 */
function createRoundedPlate(width: number, height: number, depth: number, radius: number) {
  const bevel = depth * 0.3;
  const w = width / 2 - bevel;
  const h = height / 2 - bevel;
  const r = Math.min(radius, w, h);
  const shape = new THREE.Shape();
  shape.moveTo(-w + r, -h);
  shape.lineTo(w - r, -h);
  shape.absarc(w - r, -h + r, r, -Math.PI / 2, 0, false);
  shape.lineTo(w, h - r);
  shape.absarc(w - r, h - r, r, 0, Math.PI / 2, false);
  shape.lineTo(-w + r, h);
  shape.absarc(-w + r, h - r, r, Math.PI / 2, Math.PI, false);
  shape.lineTo(-w, -h + r);
  shape.absarc(-w + r, -h + r, r, Math.PI, Math.PI * 1.5, false);
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: depth - bevel * 2,
    bevelEnabled: true,
    bevelSize: bevel,
    bevelThickness: bevel,
    bevelSegments: 3,
    curveSegments: 14,
  });
  geometry.center();
  return geometry;
}

function createHeartGeometry() {
  const shape = new THREE.Shape();
  shape.moveTo(0, -0.1);
  shape.bezierCurveTo(-0.05, -0.055, -0.115, -0.01, -0.115, 0.045);
  shape.bezierCurveTo(-0.115, 0.115, -0.03, 0.125, 0, 0.06);
  shape.bezierCurveTo(0.03, 0.125, 0.115, 0.115, 0.115, 0.045);
  shape.bezierCurveTo(0.115, -0.01, 0.05, -0.055, 0, -0.1);
  return new THREE.ExtrudeGeometry(shape, {
    depth: 0.018,
    bevelEnabled: true,
    bevelSize: 0.008,
    bevelThickness: 0.01,
    bevelSegments: 3,
    curveSegments: 12,
  });
}

function createGrinGeometry() {
  const shape = new THREE.Shape();
  shape.moveTo(-0.105, 0);
  shape.absarc(0, 0, 0.105, Math.PI, Math.PI * 2, false);
  shape.closePath();
  return new THREE.ShapeGeometry(shape, 20);
}

export function PaxMascot({
  emotion,
  reducedMotion,
  motionRef,
  onInteract,
  onStageHoverChange,
  onFirstFrame,
}: PaxMascotProps) {
  const rootRef = useRef<THREE.Group>(null);
  const bodyScaleRef = useRef<THREE.Group>(null);
  const leftFlapRef = useRef<THREE.Group>(null);
  const rightFlapRef = useRef<THREE.Group>(null);
  const eyeLeftRef = useRef<THREE.Group>(null);
  const eyeRightRef = useRef<THREE.Group>(null);
  const browLeftRef = useRef<THREE.Mesh>(null);
  const browRightRef = useRef<THREE.Mesh>(null);
  const tagRef = useRef<THREE.Group>(null);
  const shadowRef = useRef<THREE.Mesh>(null);
  const shadowMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const eyeSocketGroupRef = useRef<THREE.Group>(null);
  const firstFrameFiredRef = useRef(false);
  const statsFrameRef = useRef(0);

  const blinkRef = useRef({
    nextAt: 2.9,
    closing: false,
    progress: 0,
    elapsed: 0,
  });

  const cheekLeftRef = useRef<THREE.Mesh>(null);
  const cheekRightRef = useRef<THREE.Mesh>(null);

  const joyful = emotion === 'happy' || emotion === 'love';
  const heartEyes = emotion === 'love';
  const leftArc = emotion === 'happy' || emotion === 'sleepy';
  const rightArc = leftArc || emotion === 'wink';
  const arcTurn = emotion === 'sleepy' ? Math.PI : 0;

  const textures = useMemo(() => createPaxTextureSet(), []);

  const geometries = useMemo(() => {
    const body = new RoundedBoxGeometry(BODY_W, BODY_H, BODY_D, 5, 0.22);
    const flap = new RoundedBoxGeometry(BODY_W * 0.46, 0.075, BODY_D * 0.86, 3, 0.032);
    const tapeTop = new RoundedBoxGeometry(0.4, 0.032, BODY_D * 0.96, 2, 0.012);
    const tapeFront = new RoundedBoxGeometry(0.4, 0.19, 0.032, 2, 0.012);
    const tapeBack = new RoundedBoxGeometry(0.4, 0.3, 0.032, 2, 0.012);
    const tapeCorner = new THREE.CylinderGeometry(0.055, 0.055, 0.4, 12);
    const facePlate = createRoundedPlate(1.12, 0.56, 0.036, 0.2);
    const eyeCapsule = new THREE.CapsuleGeometry(0.088, 0.115, 6, 16);
    const eyeGlint = new THREE.SphereGeometry(0.028, 12, 12);
    const eyeGlintMini = new THREE.SphereGeometry(0.014, 10, 10);
    const brow = new RoundedBoxGeometry(0.24, 0.048, 0.035, 2, 0.02);
    const foot = new RoundedBoxGeometry(0.32, FOOT_H + 0.03, 0.28, 2, 0.05);
    const sideHandle = new RoundedBoxGeometry(0.035, 0.14, 0.48, 2, 0.06);
    const labelBacking = new RoundedBoxGeometry(0.76, 0.48, 0.016, 2, 0.012);
    const labelPlane = new THREE.PlaneGeometry(0.73, 0.455);
    const tagCard = new RoundedBoxGeometry(0.18, 0.24, 0.022, 2, 0.026);
    const tagRing = new THREE.TorusGeometry(0.048, 0.01, 8, 20);
    const mouthSmile = new THREE.TorusGeometry(0.085, 0.019, 8, 24, Math.PI);
    const mouthOh = new THREE.TorusGeometry(0.062, 0.021, 8, 24);
    const cheek = new THREE.CircleGeometry(0.062, 24);
    const faceFrame = createRoundedPlate(1.2, 0.64, 0.03, 0.235);
    const eyeArc = new THREE.TorusGeometry(0.085, 0.024, 10, 24, Math.PI);
    const heart = createHeartGeometry();
    const grin = createGrinGeometry();
    const tongue = new THREE.CircleGeometry(0.042, 20);
    const shadowPlane = new THREE.PlaneGeometry(2.9, 2.5);
    const sideStencilPlane = new THREE.PlaneGeometry(0.68, 0.68);
    const cavityPlane = new THREE.PlaneGeometry(BODY_W * 0.84, BODY_D * 0.78);
    const seamStrip = new THREE.BoxGeometry(0.028, 0.016, BODY_D * 0.86);

    return {
      body,
      flap,
      tapeTop,
      tapeFront,
      tapeBack,
      tapeCorner,
      facePlate,
      eyeCapsule,
      eyeGlint,
      eyeGlintMini,
      brow,
      foot,
      sideHandle,
      labelBacking,
      labelPlane,
      tagCard,
      tagRing,
      mouthSmile,
      mouthOh,
      cheek,
      faceFrame,
      eyeArc,
      heart,
      grin,
      tongue,
      shadowPlane,
      sideStencilPlane,
      cavityPlane,
      seamStrip,
      dispose: () => {
        body.dispose();
        flap.dispose();
        tapeTop.dispose();
        tapeFront.dispose();
        tapeBack.dispose();
        tapeCorner.dispose();
        facePlate.dispose();
        eyeCapsule.dispose();
        eyeGlint.dispose();
        eyeGlintMini.dispose();
        brow.dispose();
        foot.dispose();
        sideHandle.dispose();
        labelBacking.dispose();
        labelPlane.dispose();
        tagCard.dispose();
        tagRing.dispose();
        mouthSmile.dispose();
        mouthOh.dispose();
        cheek.dispose();
        faceFrame.dispose();
        eyeArc.dispose();
        heart.dispose();
        grin.dispose();
        tongue.dispose();
        shadowPlane.dispose();
        sideStencilPlane.dispose();
        cavityPlane.dispose();
        seamStrip.dispose();
      },
    };
  }, []);

  const materials = useMemo(() => {
    const cardboard = new THREE.MeshStandardMaterial({
      color: '#FFFFFF',
      map: textures.cardboardColor,
      bumpMap: textures.cardboardBump,
      bumpScale: 0.018,
      roughness: 0.78,
      metalness: 0.02,
    });
    const cardboardDark = new THREE.MeshStandardMaterial({
      color: '#9C3E0B',
      roughness: 0.86,
      metalness: 0.0,
    });
    const flapCardboard = new THREE.MeshStandardMaterial({
      color: '#E0681C',
      bumpMap: textures.cardboardBump,
      bumpScale: 0.012,
      roughness: 0.76,
      metalness: 0.02,
    });
    const faceInset = new THREE.MeshStandardMaterial({
      color: '#F4EFE4',
      roughness: 0.42,
      metalness: 0.02,
    });
    const tape = new THREE.MeshStandardMaterial({
      color: '#FFFFFF',
      map: textures.tapeColor,
      roughness: 0.46,
      metalness: 0.04,
    });
    const eyeDark = new THREE.MeshPhysicalMaterial({
      color: '#0D1C16',
      roughness: 0.14,
      metalness: 0.08,
      clearcoat: 0.9,
      clearcoatRoughness: 0.12,
    });
    const glint = new THREE.MeshBasicMaterial({ color: '#FFFFFF' });
    const browInk = new THREE.MeshStandardMaterial({
      color: '#10241C',
      roughness: 0.35,
      metalness: 0.05,
    });
    const cheek = new THREE.MeshBasicMaterial({
      color: '#E06B3E',
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
    });
    const heartRed = new THREE.MeshStandardMaterial({ color: '#E5383B', roughness: 0.35 });
    const tonguePink = new THREE.MeshBasicMaterial({ color: '#F0806A' });
    const foot = new THREE.MeshStandardMaterial({
      color: '#342014',
      roughness: 0.85,
      metalness: 0.05,
    });
    const labelPaper = new THREE.MeshStandardMaterial({
      color: '#F6F3EC',
      roughness: 0.84,
      metalness: 0.0,
    });
    const labelArt = new THREE.MeshStandardMaterial({
      map: textures.shippingLabel,
      roughness: 0.74,
      metalness: 0.0,
    });
    const sideStencil = new THREE.MeshBasicMaterial({
      map: textures.sideStencil,
      transparent: true,
      depthWrite: false,
    });
    const cavity = new THREE.MeshBasicMaterial({ color: '#612507' });

    return {
      cardboard,
      cardboardDark,
      flapCardboard,
      faceInset,
      tape,
      eyeDark,
      glint,
      browInk,
      cheek,
      heartRed,
      tonguePink,
      foot,
      labelPaper,
      labelArt,
      sideStencil,
      cavity,
      dispose: () => {
        cardboard.dispose();
        cardboardDark.dispose();
        flapCardboard.dispose();
        faceInset.dispose();
        tape.dispose();
        eyeDark.dispose();
        glint.dispose();
        browInk.dispose();
        cheek.dispose();
        heartRed.dispose();
        tonguePink.dispose();
        foot.dispose();
        labelPaper.dispose();
        labelArt.dispose();
        sideStencil.dispose();
        cavity.dispose();
      },
    };
  }, [textures]);

  useEffect(() => {
    return () => {
      document.body.style.cursor = '';
      geometries.dispose();
      materials.dispose();
      textures.dispose();
    };
  }, [geometries, materials, textures]);

  // Sole transform writer: reads GSAP-owned numeric channels and applies
  // damped frame-rate-independent transforms with zero per-frame allocations.
  useFrame((state, rawDelta) => {
    if (!firstFrameFiredRef.current) {
      firstFrameFiredRef.current = true;
      onFirstFrame?.();
    }

    // Throttled read-only GPU stats written to canvas dataset for measurement harness.
    statsFrameRef.current += 1;
    if (statsFrameRef.current === 10 || statsFrameRef.current % 60 === 0) {
      const canvas = state.gl.domElement;
      canvas.dataset.drawCalls = String(state.gl.info.render.calls);
      canvas.dataset.triangles = String(state.gl.info.render.triangles);
    }

    if (document.hidden) return;
    const dt = Math.min(rawDelta, 0.05);
    const ch = motionRef.current;
    const root = rootRef.current;
    const body = bodyScaleRef.current;
    if (!root || !body) return;

    const blink = blinkRef.current;
    blink.elapsed += dt;

    // Gentle restrained breathing while idle (zero motion when reduced-motion active).
    const idleFloat = reducedMotion ? 0 : Math.sin(blink.elapsed * 1.9) * 0.018;
    const idleBreathScale = reducedMotion ? 1 : 1 + Math.sin(blink.elapsed * 1.9) * 0.008;

    // Scroll progression gently pulls camera back and turns PAX onto the emerging conveyor route.
    const sp = ch.scrollProgress;
    const camZ = THREE.MathUtils.lerp(4.35, 6.75, sp);
    const camY = THREE.MathUtils.lerp(0.72, 1.32, sp);
    const camX = THREE.MathUtils.lerp(0.36, 0.2, sp);
    state.camera.position.set(
      damp(state.camera.position.x, camX, 8, dt),
      damp(state.camera.position.y, camY, 8, dt),
      damp(state.camera.position.z, camZ, 8, dt),
    );
    state.camera.lookAt(0, -0.08 * sp, 0);

    const travelHop = reducedMotion ? 0 : Math.abs(Math.sin(sp * Math.PI * 2)) * 0.15 * Math.min(1, sp * 3);
    const totalLift = ch.dropY + ch.hopY + travelHop + Math.max(0, idleFloat) + sp * 0.03;
    const scrollShiftX = THREE.MathUtils.lerp(0, 0.05, sp);
    const scrollShiftZ = THREE.MathUtils.lerp(0, -0.1, sp);

    root.position.set(
      damp(root.position.x, scrollShiftX, 10, dt),
      totalLift,
      damp(root.position.z, scrollShiftZ, 10, dt),
    );

    // Base 3/4 hero angle turning gracefully rightward toward the conveyor track on scroll.
    const baseYaw = -0.26;
    const ctaYaw = ch.ctaAttention * -0.16;
    const scrollTurnYaw = sp * 0.56;
    const targetYaw = reducedMotion
      ? baseYaw + scrollTurnYaw + (emotion === 'curious' ? 0.14 : 0)
      : baseYaw + scrollTurnYaw + ctaYaw + ch.pointerX * 0.22 + ch.reactionYawY;

    const targetPitch = reducedMotion
      ? emotion === 'curious'
        ? -0.04
        : 0
      : -ch.pointerY * 0.12 + ch.reactionPitchX - ch.stageHover * 0.045;

    const targetRoll =
      ch.reactionTiltZ +
      ch.ctaAttention * 0.08 +
      (emotion === 'curious'
        ? -0.13
        : emotion === 'surprised'
          ? 0.04
          : emotion === 'wink'
            ? 0.09
            : emotion === 'sleepy'
              ? -0.05
              : 0) +
      (reducedMotion ? 0 : -ch.pointerX * 0.04 + ch.stageHover * -0.035);

    const k = reducedMotion ? 24 : 11;
    root.rotation.y = damp(root.rotation.y, targetYaw, k, dt);
    root.rotation.x = damp(root.rotation.x, targetPitch, k, dt);
    root.rotation.z = damp(root.rotation.z, targetRoll, k, dt);

    // Volume-preserving squash-and-stretch anchored at bottom skid feet pivot.
    const emotionScaleY =
      emotion === 'surprised' ? 1.07 : emotion === 'curious' ? 1.015 : 1.0;
    const hoverScale = 1 + ch.stageHover * 0.02 + ch.ctaAttention * 0.015;
    const scaleY = Math.max(0.7, ch.squashY * emotionScaleY * hoverScale * idleBreathScale);
    const invSqrtY = 1 / Math.sqrt(scaleY);
    body.scale.set(
      damp(body.scale.x, invSqrtY, 20, dt),
      damp(body.scale.y, scaleY, 20, dt),
      damp(body.scale.z, invSqrtY, 20, dt),
    );

    // Flaps open cleanly during curious/surprised or CTA attention.
    const baseFlapL =
      emotion === 'surprised'
        ? 0.34
        : emotion === 'curious'
          ? 0.16
          : ch.stageHover * 0.07 + ch.ctaAttention * 0.09;
    const baseFlapR =
      emotion === 'surprised'
        ? 0.34
        : emotion === 'curious'
          ? 0.02
          : ch.stageHover * 0.03;
    if (leftFlapRef.current) {
      leftFlapRef.current.rotation.z = damp(
        leftFlapRef.current.rotation.z,
        baseFlapL + ch.flapLeft,
        12,
        dt,
      );
    }
    if (rightFlapRef.current) {
      rightFlapRef.current.rotation.z = damp(
        rightFlapRef.current.rotation.z,
        -(baseFlapR + ch.flapRight),
        12,
        dt,
      );
    }

    // Occasional natural procedural blink
    let blinkScale = 1;
    if (!reducedMotion && (emotion === 'idle' || emotion === 'curious')) {
      if (!blink.closing && blink.elapsed >= blink.nextAt) {
        blink.closing = true;
        blink.progress = 0;
      }
      if (blink.closing) {
        blink.progress += dt / 0.135;
        if (blink.progress >= 1) {
          blink.closing = false;
          blink.nextAt = blink.elapsed + 2.8 + ((blink.elapsed * 5.7) % 2.8);
        } else {
          blinkScale = 0.09 + Math.abs(Math.cos(blink.progress * Math.PI)) * 0.91;
        }
      }
    }

    // Cursor + CTA + scroll eye tracking inside face plate
    if (eyeSocketGroupRef.current) {
      const lookX = reducedMotion
        ? sp * 0.06
        : ch.pointerX * 0.072 - ch.ctaAttention * 0.055 + sp * 0.08;
      const lookY = reducedMotion ? 0 : ch.pointerY * 0.044 + ch.ctaAttention * 0.01;
      eyeSocketGroupRef.current.position.x = damp(eyeSocketGroupRef.current.position.x, lookX, 14, dt);
      eyeSocketGroupRef.current.position.y = damp(eyeSocketGroupRef.current.position.y, lookY, 14, dt);
    }

    // Emotional eye shapes
    const targetEyeLY =
      (emotion === 'surprised' ? 1.24 : emotion === 'curious' ? 1.12 : 1.0 + ch.ctaAttention * 0.06) *
      blinkScale;
    const targetEyeLX = emotion === 'surprised' ? 1.12 : 1.0;
    const targetEyeRY =
      (emotion === 'surprised' ? 1.24 : emotion === 'curious' ? 0.92 : 1.0 + ch.ctaAttention * 0.06) *
      blinkScale;
    const targetEyeRX = emotion === 'surprised' ? 1.12 : 1.0;

    if (eyeLeftRef.current) {
      eyeLeftRef.current.scale.set(
        damp(eyeLeftRef.current.scale.x, targetEyeLX, 18, dt),
        damp(eyeLeftRef.current.scale.y, targetEyeLY, 28, dt),
        1,
      );
    }
    if (eyeRightRef.current) {
      eyeRightRef.current.scale.set(
        damp(eyeRightRef.current.scale.x, targetEyeRX, 18, dt),
        damp(eyeRightRef.current.scale.y, targetEyeRY, 28, dt),
        1,
      );
    }

    // Expressive eyebrows
    if (browLeftRef.current && browRightRef.current) {
      const perk = ch.ctaAttention * 0.025 + ch.stageHover * 0.018;
      const bLY = (emotion === 'surprised' ? 0.25 : emotion === 'curious' ? 0.23 : 0.19) + perk;
      const bRY = (emotion === 'surprised' ? 0.25 : emotion === 'curious' ? 0.165 : 0.19) + perk;
      const bLZ = emotion === 'surprised' ? 0.18 : emotion === 'curious' ? 0.22 : 0.03;
      const bRZ = emotion === 'surprised' ? -0.18 : emotion === 'curious' ? -0.04 : -0.03;
      browLeftRef.current.position.y = damp(browLeftRef.current.position.y, bLY, 14, dt);
      browRightRef.current.position.y = damp(browRightRef.current.position.y, bRY, 14, dt);
      browLeftRef.current.rotation.z = damp(browLeftRef.current.rotation.z, bLZ, 14, dt);
      browRightRef.current.rotation.z = damp(browRightRef.current.rotation.z, bRZ, 14, dt);
    }

    // Cheeks swell and warm up when PAX is pleased.
    if (cheekLeftRef.current && cheekRightRef.current) {
      const puff = joyful ? 1.3 : emotion === 'wink' ? 1.15 : 1;
      const cx = damp(cheekLeftRef.current.scale.x, 1.25 * puff, 12, dt);
      const cy = damp(cheekLeftRef.current.scale.y, 0.72 * puff, 12, dt);
      cheekLeftRef.current.scale.set(cx, cy, 1);
      cheekRightRef.current.scale.set(cx, cy, 1);
    }

    // Secondary inspection tag motion (calm lagged sway driven by pointer/reaction/scroll)
    if (tagRef.current) {
      const swayTarget = reducedMotion
        ? 0.04
        : ch.tagSwing + Math.sin(blink.elapsed * 2.1) * 0.03 - ch.pointerX * 0.12 - sp * 0.18;
      tagRef.current.rotation.z = damp(tagRef.current.rotation.z, swayTarget, 7, dt);
    }

    // Dynamic height-reactive soft contact shadow
    if (shadowRef.current && shadowMatRef.current) {
      const heightFactor = THREE.MathUtils.clamp(totalLift / 2.7, 0, 1);
      const s = 1.0 + heightFactor * 0.36;
      shadowRef.current.position.x = root.position.x;
      shadowRef.current.scale.set(s, s, 1);
      shadowMatRef.current.opacity = THREE.MathUtils.lerp(0.88, 0.22, heightFactor) * (1 - sp * 0.45);
    }
  });

  const handlePointerOver = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    document.body.style.cursor = 'pointer';
    onStageHoverChange(true);
  };

  const handlePointerOut = () => {
    document.body.style.cursor = '';
    onStageHoverChange(false);
  };

  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    onInteract();
  };

  return (
    <group position={[0, -0.78, 0]}>
      <mesh
        ref={shadowRef}
        geometry={geometries.shadowPlane}
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, 0.002, 0]}
        renderOrder={-1}
      >
        <meshBasicMaterial
          ref={shadowMatRef}
          map={textures.contactShadow}
          transparent
          depthWrite={false}
          opacity={0.85}
        />
      </mesh>

      <group
        ref={rootRef}
        rotation={[0, -0.26, 0]}
        onPointerOver={handlePointerOver}
        onPointerOut={handlePointerOut}
        onClick={handleClick}
        name="pax-mascot"
      >
        <group ref={bodyScaleRef}>
          {[
            [-0.56, 0.04, 0.48],
            [0.56, 0.04, 0.48],
            [-0.56, 0.04, -0.48],
            [0.56, 0.04, -0.48],
          ].map(([x, y, z], idx) => (
            <mesh
              key={idx}
              geometry={geometries.foot}
              material={materials.foot}
              position={[x, y, z]}
            />
          ))}

          <mesh
            geometry={geometries.body}
            material={materials.cardboard}
            position={[0, BODY_CENTER_Y, 0]}
            castShadow
            receiveShadow
          />

          <mesh
            geometry={geometries.cavityPlane}
            material={materials.cavity}
            rotation={[-Math.PI / 2, 0, 0]}
            position={[0, BODY_CENTER_Y + BODY_H / 2 - 0.006, 0]}
          />

          <mesh
            geometry={geometries.seamStrip}
            material={materials.cardboardDark}
            position={[0, BODY_CENTER_Y + BODY_H / 2 + 0.005, 0]}
          />

          <group
            ref={leftFlapRef}
            position={[-BODY_W * 0.47, BODY_CENTER_Y + BODY_H / 2 - 0.022, 0]}
          >
            <mesh
              geometry={geometries.flap}
              material={materials.flapCardboard}
              position={[BODY_W * 0.22, 0.028, 0]}
              castShadow
            />
          </group>

          <group
            ref={rightFlapRef}
            position={[BODY_W * 0.47, BODY_CENTER_Y + BODY_H / 2 - 0.022, 0]}
          >
            <mesh
              geometry={geometries.flap}
              material={materials.flapCardboard}
              position={[-BODY_W * 0.22, 0.028, 0]}
              castShadow
            />
          </group>

          <mesh
            geometry={geometries.tapeTop}
            material={materials.tape}
            position={[0, BODY_CENTER_Y + BODY_H / 2 + 0.032, 0]}
            castShadow
          />
          <mesh
            geometry={geometries.tapeCorner}
            material={materials.tape}
            position={[0, BODY_CENTER_Y + BODY_H / 2 - 0.004, BODY_D / 2 - 0.044]}
            rotation={[0, 0, Math.PI / 2]}
          />
          <mesh
            geometry={geometries.tapeCorner}
            material={materials.tape}
            position={[0, BODY_CENTER_Y + BODY_H / 2 - 0.004, -(BODY_D / 2 - 0.044)]}
            rotation={[0, 0, Math.PI / 2]}
          />
          <mesh
            geometry={geometries.tapeFront}
            material={materials.tape}
            position={[0, BODY_CENTER_Y + BODY_H / 2 - 0.095, BODY_D / 2 - 0.005]}
          />
          <mesh
            geometry={geometries.tapeBack}
            material={materials.tape}
            position={[0, BODY_CENTER_Y + BODY_H / 2 - 0.14, -(BODY_D / 2 - 0.005)]}
          />

          <group
            ref={tagRef}
            position={[-BODY_W * 0.42, BODY_CENTER_Y + BODY_H / 2 + 0.02, 0.36]}
          >
            <mesh
              geometry={geometries.tagRing}
              material={materials.foot}
              position={[-0.04, 0.02, 0.02]}
              rotation={[0, Math.PI / 2, 0]}
            />
            <mesh
              geometry={geometries.tagCard}
              material={materials.tape}
              position={[-0.1, -0.1, 0.08]}
              rotation={[0.08, 0.4, -0.18]}
            />
          </group>

          <mesh
            geometry={geometries.sideHandle}
            material={materials.cardboardDark}
            position={[BODY_W / 2 - 0.002, BODY_CENTER_Y + 0.24, 0]}
          />
          <mesh
            geometry={geometries.sideHandle}
            material={materials.cardboardDark}
            position={[-(BODY_W / 2 - 0.002), BODY_CENTER_Y + 0.24, 0]}
          />

          <mesh
            geometry={geometries.sideStencilPlane}
            material={materials.sideStencil}
            position={[BODY_W / 2 + 0.006, BODY_CENTER_Y - 0.16, 0]}
            rotation={[0, Math.PI / 2, 0]}
          />

          <group
            position={[0.37, BODY_CENTER_Y - 0.35, BODY_D / 2 + 0.003]}
            rotation={[0, 0, -0.045]}
            scale={[0.84, 0.84, 1]}
          >
            <mesh
              geometry={geometries.labelBacking}
              material={materials.labelPaper}
              castShadow
            />
            <mesh
              geometry={geometries.labelPlane}
              material={materials.labelArt}
              position={[0, 0, 0.011]}
            />
          </group>

          <group
            position={[-(BODY_W / 2 + 0.003), BODY_CENTER_Y - 0.16, 0.08]}
            rotation={[0, -Math.PI / 2, 0.03]}
          >
            <mesh
              geometry={geometries.labelBacking}
              material={materials.labelPaper}
              scale={[0.92, 0.92, 1]}
            />
            <mesh
              geometry={geometries.labelPlane}
              material={materials.labelArt}
              position={[0, 0, 0.011]}
              scale={[0.92, 0.92, 1]}
            />
          </group>

          <group position={[0, BODY_CENTER_Y + 0.18, BODY_D / 2 - 0.002]}>
            <mesh
              geometry={geometries.faceFrame}
              material={materials.cardboardDark}
              position={[0, 0, -0.008]}
            />
            <mesh geometry={geometries.facePlate} material={materials.faceInset} />

            <mesh
              ref={cheekLeftRef}
              geometry={geometries.cheek}
              material={materials.cheek}
              scale={[1.25, 0.72, 1]}
              position={[-0.4, -0.12, 0.022]}
            />
            <mesh
              ref={cheekRightRef}
              geometry={geometries.cheek}
              material={materials.cheek}
              scale={[1.25, 0.72, 1]}
              position={[0.4, -0.12, 0.022]}
            />

            <group ref={eyeSocketGroupRef} position={[0, 0.01, 0.026]}>
              <group ref={eyeLeftRef} position={[-0.24, 0, 0]}>
                <group visible={!heartEyes && !leftArc}>
                  <mesh geometry={geometries.eyeCapsule} material={materials.eyeDark} />
                  <mesh
                    geometry={geometries.eyeGlint}
                    material={materials.glint}
                    position={[-0.028, 0.056, 0.082]}
                  />
                  <mesh
                    geometry={geometries.eyeGlintMini}
                    material={materials.glint}
                    position={[0.024, -0.028, 0.084]}
                  />
                </group>
                <mesh
                  visible={!heartEyes && leftArc}
                  geometry={geometries.eyeArc}
                  material={materials.browInk}
                  position={[0, emotion === 'sleepy' ? 0.02 : -0.03, 0.012]}
                  rotation={[0, 0, arcTurn]}
                />
                <mesh
                  visible={heartEyes}
                  geometry={geometries.heart}
                  material={materials.heartRed}
                />
              </group>

              <group ref={eyeRightRef} position={[0.24, 0, 0]}>
                <group visible={!heartEyes && !rightArc}>
                  <mesh geometry={geometries.eyeCapsule} material={materials.eyeDark} />
                  <mesh
                    geometry={geometries.eyeGlint}
                    material={materials.glint}
                    position={[-0.028, 0.056, 0.082]}
                  />
                  <mesh
                    geometry={geometries.eyeGlintMini}
                    material={materials.glint}
                    position={[0.024, -0.028, 0.084]}
                  />
                </group>
                <mesh
                  visible={!heartEyes && rightArc}
                  geometry={geometries.eyeArc}
                  material={materials.browInk}
                  position={[0, emotion === 'sleepy' ? 0.02 : -0.03, 0.012]}
                  rotation={[0, 0, arcTurn]}
                />
                <mesh
                  visible={heartEyes}
                  geometry={geometries.heart}
                  material={materials.heartRed}
                />
              </group>

              <mesh
                ref={browLeftRef}
                geometry={geometries.brow}
                material={materials.browInk}
                position={[-0.24, 0.19, 0.012]}
              />
              <mesh
                ref={browRightRef}
                geometry={geometries.brow}
                material={materials.browInk}
                position={[0.24, 0.19, 0.012]}
              />
            </group>

            <mesh
              visible={!joyful && emotion !== 'surprised' && emotion !== 'sleepy'}
              geometry={geometries.mouthSmile}
              material={materials.browInk}
              position={[0, -0.105, 0.032]}
              rotation={[0, 0, Math.PI]}
            />
            <mesh
              geometry={geometries.mouthOh}
              material={materials.browInk}
              position={[0, -0.13, 0.032]}
              scale={emotion === 'sleepy' ? 0.55 : 1}
              visible={emotion === 'surprised' || emotion === 'sleepy'}
            />
            <group position={[0, -0.09, 0.026]} visible={joyful}>
              <mesh geometry={geometries.grin} material={materials.browInk} />
              <mesh
                geometry={geometries.tongue}
                material={materials.tonguePink}
                position={[0, -0.056, 0.004]}
              />
            </group>
          </group>
        </group>
      </group>
    </group>
  );
}
