'use client';

import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { PaxMotionChannels } from './paxTypes';

interface JourneyTrackProps {
  motionRef: React.RefObject<PaxMotionChannels>;
}

const SLAT_COUNT = 12;
const TRACK_LENGTH = 4.2;

/**
 * Minimalist stylized logistics conveyor route emerging solely during
 * the Scene 01 -> Scene 02 scroll transition (Mint -> Sunshine Yellow).
 */
export function JourneyTrack({ motionRef }: JourneyTrackProps) {
  const groupRef = useRef<THREE.Group>(null);
  const rollersRef = useRef<THREE.InstancedMesh>(null);
  const dummy = useMemo(() => new THREE.Object3D(), []);

  const assets = useMemo(() => {
    const bedGeo = new RoundedBoxGeometry(TRACK_LENGTH, 0.14, 1.38, 3, 0.06);
    const railGeo = new RoundedBoxGeometry(TRACK_LENGTH, 0.12, 0.1, 2, 0.04);
    const rollerGeo = new THREE.CylinderGeometry(0.055, 0.055, 1.18, 12);
    const archLegGeo = new RoundedBoxGeometry(0.14, 1.15, 0.18, 2, 0.04);
    const archTopGeo = new RoundedBoxGeometry(0.18, 0.16, 1.62, 2, 0.05);
    const scannerGlowGeo = new THREE.BoxGeometry(0.06, 0.04, 1.2);
    const stationGeo = new RoundedBoxGeometry(0.86, 0.56, 0.86, 3, 0.12);

    const bedMat = new THREE.MeshStandardMaterial({
      color: '#2A2210',
      roughness: 0.78,
      metalness: 0.08,
    });
    const railMat = new THREE.MeshStandardMaterial({
      color: '#E3CFA9',
      roughness: 0.52,
      metalness: 0.06,
    });
    const rollerMat = new THREE.MeshStandardMaterial({
      color: '#5C4A2C',
      roughness: 0.65,
      metalness: 0.15,
    });
    const archMat = new THREE.MeshStandardMaterial({
      color: '#231C08',
      roughness: 0.55,
      metalness: 0.12,
    });
    const accentMat = new THREE.MeshBasicMaterial({ color: '#5CC8FF' });
    const queueMat = new THREE.MeshStandardMaterial({
      color: '#3B6E8C',
      roughness: 0.6,
      metalness: 0.08,
    });

    return {
      geometries: [bedGeo, railGeo, rollerGeo, archLegGeo, archTopGeo, scannerGlowGeo, stationGeo],
      materials: [bedMat, railMat, rollerMat, archMat, accentMat, queueMat],
      bedGeo,
      railGeo,
      rollerGeo,
      archLegGeo,
      archTopGeo,
      scannerGlowGeo,
      stationGeo,
      bedMat,
      railMat,
      rollerMat,
      archMat,
      accentMat,
      queueMat,
    };
  }, []);

  useEffect(() => {
    const inst = rollersRef.current;
    if (inst) {
      for (let i = 0; i < SLAT_COUNT; i++) {
        const x = -TRACK_LENGTH * 0.44 + (i / (SLAT_COUNT - 1)) * (TRACK_LENGTH * 0.88);
        dummy.position.set(x, 0.09, 0);
        dummy.rotation.set(Math.PI / 2, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix);
      }
      inst.instanceMatrix.needsUpdate = true;
    }

    return () => {
      for (const g of assets.geometries) g.dispose();
      for (const m of assets.materials) m.dispose();
    };
  }, [assets, dummy]);

  useFrame(() => {
    const grp = groupRef.current;
    if (!grp) return;
    const p = motionRef.current.scrollProgress;
    // Track stays hidden beneath floor during pure Scene 01 resting view.
    const reveal = THREE.MathUtils.clamp((p - 0.14) / 0.56, 0, 1);
    const eased = 1 - (1 - reveal) ** 3;
    grp.visible = reveal > 0.002;
    if (!grp.visible) return;

    grp.position.y = THREE.MathUtils.lerp(-2.15, -0.94, eased);
    grp.position.x = THREE.MathUtils.lerp(0.9, 0.05, eased);
    grp.scale.set(0.65 + 0.35 * eased, 0.8 + 0.2 * eased, 1);

    // Subtle roller rotation coupled strictly to scroll progress (reverses identically on scroll up).
    const inst = rollersRef.current;
    if (inst) {
      const spin = p * Math.PI * 3.0;
      for (let i = 0; i < SLAT_COUNT; i++) {
        const x = -TRACK_LENGTH * 0.44 + (i / (SLAT_COUNT - 1)) * (TRACK_LENGTH * 0.88);
        dummy.position.set(x, 0.088, 0);
        dummy.rotation.set(Math.PI / 2, spin, 0);
        dummy.updateMatrix();
        inst.setMatrixAt(i, dummy.matrix);
      }
      inst.instanceMatrix.needsUpdate = true;
    }
  });

  return (
    <group ref={groupRef} position={[0.15, -2.15, -0.15]} rotation={[0, -0.22, 0]} visible={false}>
      <mesh geometry={assets.bedGeo} material={assets.bedMat} receiveShadow />
      <mesh geometry={assets.railGeo} material={assets.railMat} position={[0, 0.1, 0.65]} />
      <mesh geometry={assets.railGeo} material={assets.railMat} position={[0, 0.1, -0.65]} />

      <instancedMesh
        ref={rollersRef}
        args={[assets.rollerGeo, assets.rollerMat, SLAT_COUNT]}
      />

      {/* Minimalist Shipment Scanner arch */}
      <group position={[-1.08, 0.62, 0]}>
        <mesh geometry={assets.archLegGeo} material={assets.archMat} position={[0, -0.02, 0.72]} />
        <mesh geometry={assets.archLegGeo} material={assets.archMat} position={[0, -0.02, -0.72]} />
        <mesh geometry={assets.archTopGeo} material={assets.archMat} position={[0, 0.56, 0]} />
        <mesh geometry={assets.scannerGlowGeo} material={assets.accentMat} position={[0, 0.46, 0]} />
      </group>

      {/* Next station marker (Redis queue hint) */}
      <mesh
        geometry={assets.stationGeo}
        material={assets.queueMat}
        position={[1.55, 0.34, 0]}
        scale={[0.82, 0.85, 0.82]}
        castShadow
      />
    </group>
  );
}
