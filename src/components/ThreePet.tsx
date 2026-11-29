'use client';

import { useRef, useMemo, Suspense } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { ContactShadows, Environment, Float, PresentationControls, Sparkles, useGLTF } from '@react-three/drei';
import * as THREE from 'three';
import { getStage } from '@/lib/evolution';

interface ThreePetProps {
  xp: number;
  isHappy?: boolean;
  isDead?: boolean;
}

/**
 * Meshy-generated models, once available, go here (files live in /public/pets3d).
 * Each entry covers every level from `fromLevel` up to the next entry, e.g.
 *   { fromLevel: 2, url: '/pets3d/dragon_baby.glb' },
 *   { fromLevel: 5, url: '/pets3d/dragon_teen.glb' },
 *   { fromLevel: 8, url: '/pets3d/dragon_elder.glb' },
 * While this list is empty the built-in procedural dragon is used for every stage.
 */
const GLB_TIERS: { fromLevel: number; url: string }[] = [];

function glbForLevel(level: number): string | null {
  let url: string | null = null;
  for (const t of GLB_TIERS) if (level >= t.fromLevel) url = t.url;
  return url;
}

// Colour ramps from deep ember purple (hatchling) to molten gold (mythic).
function palette(level: number, dead: boolean) {
  if (dead) return { body: '#94a3b8', belly: '#cbd5e1', accent: '#64748b', glow: '#000000', glowStrength: 0 };
  const t = (level - 1) / 9;
  return {
    body: new THREE.Color('#8b5cf6').lerp(new THREE.Color('#5b21b6'), t).getStyle(),
    belly: new THREE.Color('#fdba74').lerp(new THREE.Color('#fde68a'), t).getStyle(),
    accent: new THREE.Color('#fb923c').lerp(new THREE.Color('#facc15'), t).getStyle(),
    glow: new THREE.Color('#f97316').lerp(new THREE.Color('#fde047'), t).getStyle(),
    glowStrength: 0.25 + t * 1.6,
  };
}

function Egg({ level, isHappy, isDead }: { level: number; isHappy?: boolean; isDead?: boolean }) {
  const ref = useRef<THREE.Group>(null);
  const c = palette(level, !!isDead);
  useFrame((s) => {
    if (!ref.current) return;
    const t = s.clock.getElapsedTime();
    ref.current.rotation.z = Math.sin(t * (isHappy ? 14 : 2.2)) * (isHappy ? 0.18 : 0.06);
  });
  return (
    <group ref={ref} scale={[0.85, 1.05, 0.85]}>
      <mesh castShadow>
        <sphereGeometry args={[0.8, 48, 48]} />
        <meshPhysicalMaterial color="#f5ead6" roughness={0.25} clearcoat={1} />
      </mesh>
      {[...Array(7)].map((_, i) => {
        const a = i * 2.1;
        return (
          <mesh key={i} position={[Math.sin(a) * 0.62, ((i % 4) - 1.5) * 0.3, Math.cos(a) * 0.5]} scale={[1, 1.4, 1]}>
            <sphereGeometry args={[0.13, 16, 16]} />
            <meshStandardMaterial color={c.accent} emissive={c.glow} emissiveIntensity={isDead ? 0 : 1.2} />
          </mesh>
        );
      })}
    </group>
  );
}

function Dragon({ level, isHappy, isDead }: { level: number; isHappy?: boolean; isDead?: boolean }) {
  const t = (level - 2) / 8;                         // 0 → 1 across hatchling…mythic
  const c = palette(level, !!isDead);
  const root = useRef<THREE.Group>(null);
  const wingL = useRef<THREE.Group>(null);
  const wingR = useRef<THREE.Group>(null);
  const tail = useRef<THREE.Group>(null);
  const head = useRef<THREE.Group>(null);

  const wingSize = 0.35 + t * 0.95;
  const hornLen = 0.12 + t * 0.5;
  const spikes = 2 + Math.round(t * 5);
  const tailSegs = 5 + Math.round(t * 3);
  const bodyScale = 0.8 + t * 0.35;

  useFrame((s) => {
    const time = s.clock.getElapsedTime();
    const hop = isHappy ? Math.abs(Math.sin(time * 9)) * 0.45 : 0;
    const flapSpeed = isDead ? 0.4 : isHappy ? 14 : 3 - t * 1.2;
    const flap = Math.sin(time * flapSpeed) * (isDead ? 0.08 : isHappy ? 0.55 : 0.3);
    if (root.current) {
      root.current.position.y = hop + (isDead ? -0.25 : Math.sin(time * 2) * 0.04);
      root.current.scale.y = 1 + Math.sin(time * (isHappy ? 9 : 2)) * (isHappy ? 0.07 : 0.02);
      root.current.rotation.z = isDead ? 0.35 : 0;
    }
    if (wingL.current) wingL.current.rotation.z = 0.5 + flap;
    if (wingR.current) wingR.current.rotation.z = -0.5 - flap;
    if (tail.current) tail.current.rotation.y = Math.sin(time * (isHappy ? 8 : 1.6)) * 0.35;
    if (head.current) {
      head.current.rotation.y = isDead ? 0 : Math.sin(time * 0.8) * 0.25;
      head.current.rotation.x = isDead ? 0.5 : Math.sin(time * 1.3) * 0.05;
    }
  });

  const glowMat = { color: c.accent, emissive: c.glow, emissiveIntensity: c.glowStrength, roughness: 0.3 };

  return (
    <group ref={root} scale={bodyScale}>
      {/* Body + belly */}
      <mesh castShadow position={[0, -0.1, 0]} scale={[0.85, 0.8, 0.8]}>
        <sphereGeometry args={[0.8, 40, 40]} />
        <meshPhysicalMaterial color={c.body} roughness={0.35} clearcoat={0.6} />
      </mesh>
      <mesh position={[0, -0.2, 0.28]} scale={[0.6, 0.65, 0.5]}>
        <sphereGeometry args={[0.8, 32, 32]} />
        <meshStandardMaterial color={c.belly} roughness={0.6} />
      </mesh>

      {/* Head */}
      <group ref={head} position={[0, 0.72, 0.28]}>
        <mesh castShadow scale={[1, 0.9, 1]}>
          <sphereGeometry args={[0.46, 40, 40]} />
          <meshPhysicalMaterial color={c.body} roughness={0.35} clearcoat={0.6} />
        </mesh>
        <mesh position={[0, -0.1, 0.38]} scale={[0.8, 0.6, 0.9]}>
          <sphereGeometry args={[0.28, 24, 24]} />
          <meshStandardMaterial color={c.belly} roughness={0.5} />
        </mesh>
        {[-1, 1].map((side) => (
          <group key={side}>
            {/* eyes */}
            <mesh position={[side * 0.19, 0.08, 0.36]}>
              <sphereGeometry args={[0.1, 20, 20]} />
              <meshStandardMaterial color={isDead ? '#e2e8f0' : '#ffffff'} />
            </mesh>
            <mesh position={[side * 0.19, 0.08, 0.44]}>
              <sphereGeometry args={[isDead ? 0.03 : 0.055, 16, 16]} />
              <meshBasicMaterial color="#111827" />
            </mesh>
            {/* horns */}
            <mesh position={[side * 0.2, 0.42, -0.02]} rotation={[-0.3, 0, side * -0.35]}>
              <coneGeometry args={[0.07 + t * 0.03, hornLen, 12]} />
              <meshStandardMaterial {...glowMat} />
            </mesh>
            {/* nostril glow */}
            <mesh position={[side * 0.07, -0.02, 0.62]}>
              <sphereGeometry args={[0.025, 8, 8]} />
              <meshBasicMaterial color="#1f2937" />
            </mesh>
          </group>
        ))}
        {/* extra crown horn from level 6 */}
        {level >= 6 && (
          <mesh position={[0, 0.5, -0.05]} rotation={[-0.2, 0, 0]}>
            <coneGeometry args={[0.07, hornLen * 1.3, 12]} />
            <meshStandardMaterial {...glowMat} />
          </mesh>
        )}
      </group>

      {/* Wings */}
      {[
        { ref: wingL, side: -1 },
        { ref: wingR, side: 1 },
      ].map(({ ref, side }) => (
        <group key={side} ref={ref} position={[side * 0.55, 0.15, -0.25]}>
          <mesh position={[side * wingSize * 0.5, wingSize * 0.35, 0]} rotation={[0, 0, side * -1.2]} scale={[1, 1, 0.12]}>
            <coneGeometry args={[wingSize * 0.55, wingSize * 1.1, 4]} />
            <meshStandardMaterial color={c.accent} emissive={c.glow} emissiveIntensity={c.glowStrength * 0.4} side={THREE.DoubleSide} roughness={0.5} />
          </mesh>
        </group>
      ))}

      {/* Back spikes */}
      {[...Array(spikes)].map((_, i) => (
        <mesh key={i} position={[0, 0.55 - i * (0.9 / spikes) - 0.05, -0.55 + i * 0.01]} rotation={[-0.9, 0, 0]}>
          <coneGeometry args={[0.07, 0.2 + t * 0.12, 8]} />
          <meshStandardMaterial {...glowMat} />
        </mesh>
      ))}

      {/* Feet */}
      {[-0.35, 0.35].map((x) => (
        <mesh key={x} position={[x, -0.75, 0.25]} scale={[1, 0.6, 1.3]}>
          <sphereGeometry args={[0.22, 20, 20]} />
          <meshStandardMaterial color={c.body} roughness={0.4} />
        </mesh>
      ))}

      {/* Tail: chain of shrinking spheres that sways as one */}
      <group ref={tail} position={[0, -0.45, -0.7]}>
        {[...Array(tailSegs)].map((_, i) => {
          const k = i / tailSegs;
          return (
            <mesh key={i} position={[Math.sin(k * 2.2) * 0.25, k * 0.25 - 0.1, -0.2 - i * 0.2]} scale={1 - k * 0.7}>
              <sphereGeometry args={[0.26, 16, 16]} />
              <meshStandardMaterial color={i === tailSegs - 1 ? c.accent : c.body} roughness={0.4}
                emissive={i === tailSegs - 1 ? c.glow : '#000000'} emissiveIntensity={i === tailSegs - 1 ? c.glowStrength : 0} />
            </mesh>
          );
        })}
      </group>

      {/* Aura of embers for the late stages */}
      {level >= 7 && !isDead && (
        <Sparkles count={20 + level * 6} scale={[3, 3, 3]} size={4 + t * 3} speed={0.6} color={c.glow} />
      )}
    </group>
  );
}

// Used once Meshy GLBs are configured above.
function GlbDragon({ url, level, isHappy, isDead }: { url: string; level: number; isHappy?: boolean; isDead?: boolean }) {
  const { scene } = useGLTF(url);
  const model = useMemo(() => scene.clone(true), [scene]);
  const ref = useRef<THREE.Group>(null);
  const fit = useMemo(() => {
    const box = new THREE.Box3().setFromObject(model);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    return { s: 2.2 / Math.max(size.x, size.y, size.z), center };
  }, [model]);
  const growth = 0.85 + ((level - 1) / 9) * 0.35;
  useFrame((st) => {
    if (!ref.current) return;
    const time = st.clock.getElapsedTime();
    ref.current.position.y = isDead ? -0.2 : (isHappy ? Math.abs(Math.sin(time * 9)) * 0.45 : Math.sin(time * 2) * 0.05);
    ref.current.rotation.z = isDead ? 0.3 : Math.sin(time * 1.2) * 0.03;
    ref.current.scale.setScalar(growth * (1 + Math.sin(time * (isHappy ? 9 : 2)) * 0.02));
  });
  return (
    <group ref={ref}>
      <primitive object={model} scale={fit.s} position={[-fit.center.x * fit.s, -fit.center.y * fit.s, -fit.center.z * fit.s]} />
    </group>
  );
}

function PetModel({ xp, isHappy, isDead }: ThreePetProps) {
  const level = getStage(xp).level;
  const url = glbForLevel(level);
  if (level === 1) return <Egg level={level} isHappy={isHappy} isDead={isDead} />;
  if (url) return <Suspense fallback={null}><GlbDragon url={url} level={level} isHappy={isHappy} isDead={isDead} /></Suspense>;
  return <Dragon level={level} isHappy={isHappy} isDead={isDead} />;
}

export default function ThreePet({ xp, isHappy, isDead }: ThreePetProps) {
  return (
    <div style={{ width: '100%', height: '100%' }}>
      <Canvas shadows dpr={[1, 2]} camera={{ position: [0, 0.3, 5.2], fov: 45 }} gl={{ alpha: true }}>
        <ambientLight intensity={0.8} />
        <spotLight position={[6, 8, 6]} angle={0.3} penumbra={1} intensity={60} castShadow />
        <pointLight position={[-6, -2, -4]} intensity={20} color="#f97316" />

        <PresentationControls
          global
          snap
          rotation={[0, 0.3, 0]}
          polar={[-Math.PI / 6, Math.PI / 6]}
          azimuth={[-Math.PI / 1.4, Math.PI / 1.4]}
        >
          <Float speed={2} rotationIntensity={0.15} floatIntensity={0.4}>
            <PetModel xp={xp} isHappy={isHappy} isDead={isDead} />
          </Float>
        </PresentationControls>

        <ContactShadows position={[0, -1.1, 0]} opacity={0.35} scale={6} blur={2.5} far={3} />
        <Suspense fallback={null}><Environment preset="city" /></Suspense>
      </Canvas>
    </div>
  );
}
