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
}

const BODY_W = 1.66;
const BODY_H = 1.24;
const BODY_D = 1.44;
const FOOT_H = 0.08;
const BODY_CENTER_Y = FOOT_H + BODY_H / 2 - 0.02;

function damp(current: number, target: number, lambda: number, dt: number): number {
  return THREE.MathUtils.lerp(current, target, 1 - Math.exp(-lambda * dt));
}

export function PaxMascot({
  emotion,
  reducedMotion,
  motionRef,
  onInteract,
}: PaxMascotProps) {
  const rootRef = useRef<THREE.Group>(null);
  const bodyScaleRef = useRef<THREE.Group>(null);
  const leftFlapRef = useRef<THREE.Group>(null);
  const rightFlapRef = useRef<THREE.Group>(null);
  const eyeLeftRef = useRef<THREE.Group>(null);
  const eyeRightRef = useRef<THREE.Group>(null);
  const browLeftRef = useRef<THREE.Mesh>(null);
  const browRightRef = useRef<THREE.Mesh>(null);
  const mouthIdleRef = useRef<THREE.Mesh>(null);
  const mouthSurprisedRef = useRef<THREE.Mesh>(null);
  const tagRef = useRef<THREE.Group>(null);
  const shadowRef = useRef<THREE.Mesh>(null);
  const shadowMatRef = useRef<THREE.MeshBasicMaterial>(null);
  const eyeSocketGroupRef = useRef<THREE.Group>(null);

  const blinkRef = useRef({
    nextAt: 2.8,
    closing: false,
    progress: 0,
    elapsed: 0,
  });

  const textures = useMemo(() => createPaxTextureSet(), []);

  const geometries = useMemo(() => {
    const body = new RoundedBoxGeometry(BODY_W, BODY_H, BODY_D, 5, 0.22);
    const flap = new RoundedBoxGeometry(BODY_W * 0.46, 0.075, BODY_D * 0.86, 3, 0.032);
    const tapeTop = new RoundedBoxGeometry(0.4, 0.032, BODY_D * 0.96, 2, 0.012);
    const tapeFront = new RoundedBoxGeometry(0.4, 0.19, 0.032, 2, 0.012);
    const tapeBack = new RoundedBoxGeometry(0.4, 0.3, 0.032, 2, 0.012);
    const tapeCorner = new THREE.CylinderGeometry(0.055, 0.055, 0.4, 12);
    const facePlate = new RoundedBoxGeometry(1.1, 0.52, 0.034, 3, 0.14);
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
    const cheek = new RoundedBoxGeometry(0.14, 0.048, 0.016, 2, 0.022);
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
      opacity: 0.48,
    });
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

  // Sole transform writer: reads GSAP-managed numeric channels and applies
  // damped frame-rate-independent motion without allocating per frame.
  useFrame((_, rawDelta) => {
    if (document.hidden) return;
    const dt = Math.min(rawDelta, 0.05);
    const ch = motionRef.current;
    const root = rootRef.current;
    const body = bodyScaleRef.current;
    if (!root || !body) return;

    const blink = blinkRef.current;
    blink.elapsed += dt;

    // Gentle idle breathing only when motion is enabled
    const idleFloat = reducedMotion ? 0 : Math.sin(blink.elapsed * 2.15) * 0.025;
    const idleBreathScale = reducedMotion ? 1 : 1 + Math.sin(blink.elapsed * 2.15) * 0.012;

    const totalLift = ch.dropY + ch.hopY + Math.max(0, idleFloat);
    root.position.y = totalLift;

    // Subtle rotation toward pointer + emotion posture (base 3/4 hero angle)
    const baseYaw = -0.26;
    const targetYaw = reducedMotion
      ? baseYaw + (emotion === 'curious' ? 0.14 : 0)
      : baseYaw + ch.pointerX * 0.24;
    const targetPitch = reducedMotion
      ? emotion === 'curious'
        ? -0.04
        : 0
      : -ch.pointerY * 0.14 + ch.reactionPitchX;
    const targetRoll =
      ch.reactionTiltZ +
      (emotion === 'curious' ? -0.14 : emotion === 'surprised' ? 0.04 : 0) +
      (reducedMotion ? 0 : -ch.pointerX * 0.045);

    const k = reducedMotion ? 24 : 10;
    root.rotation.y = damp(root.rotation.y, targetYaw, k, dt);
    root.rotation.x = damp(root.rotation.x, targetPitch, k, dt);
    root.rotation.z = damp(root.rotation.z, targetRoll, k, dt);

    // Volume-preserving squash and stretch anchored at bottom feet pivot
    const emotionScaleY =
      emotion === 'surprised' ? 1.08 : emotion === 'curious' ? 1.02 : 1.0;
    const scaleY = Math.max(0.68, ch.squashY * emotionScaleY * idleBreathScale);
    const invSqrtY = 1 / Math.sqrt(scaleY);
    body.scale.set(
      damp(body.scale.x, invSqrtY, 20, dt),
      damp(body.scale.y, scaleY, 20, dt),
      damp(body.scale.z, invSqrtY, 20, dt),
    );

    // Flaps open playfully in curious/surprised
    const baseFlapL =
      emotion === 'surprised' ? 0.34 : emotion === 'curious' ? 0.16 : 0.0;
    const baseFlapR =
      emotion === 'surprised' ? 0.34 : emotion === 'curious' ? 0.02 : 0.0;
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

    // Natural procedural blink
    let blinkScale = 1;
    if (!reducedMotion && emotion !== 'surprised') {
      if (!blink.closing && blink.elapsed >= blink.nextAt) {
        blink.closing = true;
        blink.progress = 0;
      }
      if (blink.closing) {
        blink.progress += dt / 0.145;
        if (blink.progress >= 1) {
          blink.closing = false;
          blink.nextAt = blink.elapsed + 2.6 + ((blink.elapsed * 7.3) % 2.5);
        } else {
          blinkScale = 0.1 + Math.abs(Math.cos(blink.progress * Math.PI)) * 0.9;
        }
      }
    }

    // Eye tracking offset inside recessed face visor
    if (eyeSocketGroupRef.current) {
      const lookX = reducedMotion ? 0 : ch.pointerX * 0.075;
      const lookY = reducedMotion ? 0 : ch.pointerY * 0.048;
      eyeSocketGroupRef.current.position.x = damp(eyeSocketGroupRef.current.position.x, lookX, 14, dt);
      eyeSocketGroupRef.current.position.y = damp(eyeSocketGroupRef.current.position.y, lookY, 14, dt);
    }

    // Emotional eye shapes
    const targetEyeLY =
      (emotion === 'surprised' ? 1.24 : emotion === 'curious' ? 1.12 : 1.0) * blinkScale;
    const targetEyeLX = emotion === 'surprised' ? 1.12 : 1.0;
    const targetEyeRY =
      (emotion === 'surprised' ? 1.24 : emotion === 'curious' ? 0.92 : 1.0) * blinkScale;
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
      const bLY = emotion === 'surprised' ? 0.25 : emotion === 'curious' ? 0.23 : 0.19;
      const bRY = emotion === 'surprised' ? 0.25 : emotion === 'curious' ? 0.165 : 0.19;
      const bLZ = emotion === 'surprised' ? 0.18 : emotion === 'curious' ? 0.22 : 0.03;
      const bRZ = emotion === 'surprised' ? -0.18 : emotion === 'curious' ? -0.04 : -0.03;
      browLeftRef.current.position.y = damp(browLeftRef.current.position.y, bLY, 14, dt);
      browRightRef.current.position.y = damp(browRightRef.current.position.y, bRY, 14, dt);
      browLeftRef.current.rotation.z = damp(browLeftRef.current.rotation.z, bLZ, 14, dt);
      browRightRef.current.rotation.z = damp(browRightRef.current.rotation.z, bRZ, 14, dt);
    }

    // Mouth switches cleanly between relaxed smile and surprised "O"
    if (mouthIdleRef.current && mouthSurprisedRef.current) {
      const isSurprised = emotion === 'surprised';
      mouthIdleRef.current.visible = !isSurprised;
      mouthSurprisedRef.current.visible = isSurprised;
    }

    // Subtle hanging inspection tag sway
    if (tagRef.current) {
      const swayTarget = reducedMotion
        ? 0.05
        : ch.tagSwing + Math.sin(blink.elapsed * 2.6) * 0.05 - ch.pointerX * 0.14;
      tagRef.current.rotation.z = damp(tagRef.current.rotation.z, swayTarget, 8, dt);
    }

    // Dynamic height-reactive soft contact shadow
    if (shadowRef.current && shadowMatRef.current) {
      const heightFactor = THREE.MathUtils.clamp(totalLift / 3.0, 0, 1);
      const s = 1.0 + heightFactor * 0.38;
      shadowRef.current.scale.set(s, s, 1);
      shadowMatRef.current.opacity = THREE.MathUtils.lerp(0.88, 0.24, heightFactor);
    }
  });

  const handlePointerOver = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    document.body.style.cursor = 'pointer';
  };

  const handlePointerOut = () => {
    document.body.style.cursor = '';
  };

  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    onInteract();
  };

  return (
    <group position={[0, -0.78, 0]}>
      {/* Height-reactive soft studio contact shadow */}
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

      {/* PAX root group (position/rotation owned exclusively by useFrame) */}
      <group
        ref={rootRef}
        rotation={[0, -0.26, 0]}
        onPointerOver={handlePointerOver}
        onPointerOut={handlePointerOut}
        onClick={handleClick}
        name="pax-mascot"
      >
        {/* Bottom-pivoted squash/stretch group */}
        <group ref={bodyScaleRef}>
          {/* 4 tactile corner skid feet */}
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

          {/* Main rounded corrugated parcel body */}
          <mesh
            geometry={geometries.body}
            material={materials.cardboard}
            position={[0, BODY_CENTER_Y, 0]}
            castShadow
            receiveShadow
          />

          {/* Top dark seam recess revealed subtly when flaps lift */}
          <mesh
            geometry={geometries.cavityPlane}
            material={materials.cavity}
            rotation={[-Math.PI / 2, 0, 0]}
            position={[0, BODY_CENTER_Y + BODY_H / 2 - 0.006, 0]}
          />

          {/* Center seam strip */}
          <mesh
            geometry={geometries.seamStrip}
            material={materials.cardboardDark}
            position={[0, BODY_CENTER_Y + BODY_H / 2 + 0.005, 0]}
          />

          {/* Articulated left top cardboard flap */}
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

          {/* Articulated right top cardboard flap */}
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

          {/* Distinctive kraft-cream packing tape wrapping flush over top, corners, front & back */}
          <mesh
            geometry={geometries.tapeTop}
            material={materials.tape}
            position={[0, BODY_CENTER_Y + BODY_H / 2 + 0.032, 0]}
            castShadow
          />
          {/* Smooth rounded front/back tape wrap bridges eliminate gap at body bevel */}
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

          {/* Small woven CausalChain inspection tag tucked neatly on top-left corner */}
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

          {/* Side die-cut parcel handle recesses */}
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

          {/* Side logistics stencil stamp (right face) */}
          <mesh
            geometry={geometries.sideStencilPlane}
            material={materials.sideStencil}
            position={[BODY_W / 2 + 0.006, BODY_CENTER_Y - 0.16, 0]}
            rotation={[0, Math.PI / 2, 0]}
          />

          {/* Original shipping label + procedural barcode (front-lower-right corner) */}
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

          {/* Side-panel duplicate barcode mini-label on left face */}
          <group
            position={[-(BODY_W / 2 + 0.003), BODY_CENTER_Y - 0.16, 0.08]}
            rotation={[0, -Math.PI / 2, 0.03]}
          >
            <mesh geometry={geometries.labelBacking} material={materials.labelPaper} scale={[0.92, 0.92, 1]} />
            <mesh
              geometry={geometries.labelPlane}
              material={materials.labelArt}
              position={[0, 0, 0.011]}
              scale={[0.92, 0.92, 1]}
            />
          </group>

          {/* Expressive cream-matte face plate framing dark digital eyes */}
          <group position={[0, BODY_CENTER_Y + 0.18, BODY_D / 2 - 0.002]}>
            <mesh geometry={geometries.facePlate} material={materials.faceInset} />

            {/* Subtle warm blush cheeks */}
            <mesh
              geometry={geometries.cheek}
              material={materials.cheek}
              position={[-0.36, -0.1, 0.025]}
            />
            <mesh
              geometry={geometries.cheek}
              material={materials.cheek}
              position={[0.36, -0.1, 0.025]}
            />

            {/* Pointer-tracking eyes + studio catchlights + brows */}
            <group ref={eyeSocketGroupRef} position={[0, 0.01, 0.026]}>
              {/* Left eye */}
              <group ref={eyeLeftRef} position={[-0.24, 0, 0]}>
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

              {/* Right eye */}
              <group ref={eyeRightRef} position={[0.24, 0, 0]}>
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

              {/* Sculpted eyebrows */}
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

            {/* Mouth states */}
            <mesh
              ref={mouthIdleRef}
              geometry={geometries.mouthSmile}
              material={materials.browInk}
              position={[0, -0.105, 0.032]}
              rotation={[0, 0, Math.PI]}
            />
            <mesh
              ref={mouthSurprisedRef}
              geometry={geometries.mouthOh}
              material={materials.browInk}
              position={[0, -0.13, 0.032]}
              visible={false}
            />
          </group>
        </group>
      </group>
    </group>
  );
}
