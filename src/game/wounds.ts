import * as THREE from 'three';

export type HitZone = 'arm' | 'leg' | 'back' | 'tail' | 'jaw';
export type BodySide = 'left' | 'right';

export interface DinoWoundState {
  leftArmStage: number; // 0 = intact, 1 = wounded, 2 = severed
  rightArmStage: number;
  leftLegStage: number; // 0 = intact, 1 = wounded, 2 = severed/mangled
  rightLegStage: number;
  backStage: number; // 0 = intact, 1 = deep gash, 2 = torn flesh/broken sail
  tailStage: number; // 0 = intact, 1 = wounded, 2 = severed
  jawStage: number; // 0 = intact, 1 = torn gash, 2 = severed/ripped jaw
}

export function createDefaultWoundState(): DinoWoundState {
  return {
    leftArmStage: 0,
    rightArmStage: 0,
    leftLegStage: 0,
    rightLegStage: 0,
    backStage: 0,
    tailStage: 0,
    jawStage: 0,
  };
}

/**
 * Picks the struck anatomical zone (arm, leg, back, tail, jaw) based on attacker direction
 * relative to the defender's facing heading.
 */
export function chooseHitZoneAndSide(
  defenderPos: THREE.Vector3,
  defenderHeading: number,
  attackerPos: THREE.Vector3,
  preferHeavyUpper = false,
): { zone: HitZone; side: BodySide } {
  const dx = attackerPos.x - defenderPos.x;
  const dz = attackerPos.z - defenderPos.z;
  const len = Math.hypot(dx, dz) || 1;
  const nx = dx / len;
  const nz = dz / len;

  const fwdX = Math.sin(defenderHeading);
  const fwdZ = Math.cos(defenderHeading);
  // Left is +X when heading=0 (+Z)
  const leftX = Math.cos(defenderHeading);
  const leftZ = -Math.sin(defenderHeading);

  const dotFwd = nx * fwdX + nz * fwdZ;
  const dotLeft = nx * leftX + nz * leftZ;
  const side: BodySide = dotLeft >= 0 ? 'left' : 'right';

  const r = Math.random();
  let zone: HitZone;
  if (dotFwd > 0.35) {
    // Frontal strike: jaw, arm, or upper back
    if (r < 0.38) zone = 'jaw';
    else if (r < 0.74) zone = 'arm';
    else zone = 'back';
  } else if (dotFwd < -0.3) {
    // Rear ambush: tail or hind leg
    if (r < 0.62) zone = 'tail';
    else zone = 'leg';
  } else {
    // Flank strike: leg, arm, back, or sweeping tail
    if (preferHeavyUpper) {
      if (r < 0.36) zone = 'back';
      else if (r < 0.68) zone = 'arm';
      else if (r < 0.86) zone = 'jaw';
      else zone = 'leg';
    } else {
      if (r < 0.34) zone = 'leg';
      else if (r < 0.64) zone = 'arm';
      else if (r < 0.86) zone = 'back';
      else zone = 'tail';
    }
  }
  return { zone, side };
}

/**
 * Shared procedural wound/stump materials & builders for scarred & severed dinosaur anatomy.
 */
export function createWoundMaterials(disposables: Array<{ dispose: () => void }>) {
  const goreMat = new THREE.MeshPhysicalMaterial({
    color: '#6b0712',
    emissive: new THREE.Color('#240206'),
    emissiveIntensity: 0.38,
    roughness: 0.16,
    clearcoat: 0.96,
    clearcoatRoughness: 0.08,
  });
  const tornMuscleMat = new THREE.MeshPhysicalMaterial({
    color: '#9e1929',
    emissive: new THREE.Color('#2b0409'),
    emissiveIntensity: 0.3,
    roughness: 0.24,
    clearcoat: 0.85,
  });
  const exposedBoneMat = new THREE.MeshPhysicalMaterial({
    color: '#dfd5b4',
    roughness: 0.36,
    clearcoat: 0.35,
  });
  disposables.push(goreMat, tornMuscleMat, exposedBoneMat);
  return { goreMat, tornMuscleMat, exposedBoneMat };
}

/**
 * Builds a jagged bloody slash wound overlay (toggleable via `.visible`).
 */
export function createSlashWoundMesh(
  mats: ReturnType<typeof createWoundMaterials>,
  width: number,
  length: number,
  disposables: Array<{ dispose: () => void }>,
): THREE.Group {
  const g = new THREE.Group();

  const outerGeo = new THREE.BoxGeometry(width, width * 0.42, length);
  const innerGeo = new THREE.BoxGeometry(width * 0.62, width * 0.56, length * 0.82);
  const shredGeo = new THREE.ConeGeometry(width * 0.24, length * 0.42, 5);
  disposables.push(outerGeo, innerGeo, shredGeo);

  const outer = new THREE.Mesh(outerGeo, mats.goreMat);
  const inner = new THREE.Mesh(innerGeo, mats.tornMuscleMat);
  inner.position.y = width * 0.05;
  g.add(outer, inner);

  for (let i = 0; i < 3; i++) {
    const sh = new THREE.Mesh(shredGeo, mats.goreMat);
    sh.position.set((i - 1) * width * 0.24, -width * 0.14, (i - 1) * length * 0.2);
    sh.rotation.x = Math.PI + (i - 1) * 0.25;
    g.add(sh);
  }
  g.visible = false;
  return g;
}

/**
 * Builds a severed limb/tail stump with bloody torn flesh cuff + protruding fractured bone tip.
 */
export function createSeveredStumpMesh(
  mats: ReturnType<typeof createWoundMaterials>,
  radius: number,
  axis: 'y' | 'z',
  disposables: Array<{ dispose: () => void }>,
): THREE.Group {
  const g = new THREE.Group();

  const meatGeo = new THREE.CylinderGeometry(radius * 1.04, radius * 0.86, radius * 1.1, 10);
  const boneGeo = new THREE.ConeGeometry(radius * 0.42, radius * 1.35, 7);
  const dripGeo = new THREE.ConeGeometry(radius * 0.2, radius * 1.05, 5);
  disposables.push(meatGeo, boneGeo, dripGeo);

  const meat = new THREE.Mesh(meatGeo, mats.goreMat);
  const bone = new THREE.Mesh(boneGeo, mats.exposedBoneMat);

  if (axis === 'y') {
    // Limb severed downward (-Y)
    meat.position.y = -radius * 0.28;
    bone.rotation.x = Math.PI;
    bone.position.y = -radius * 0.72;
    g.add(meat, bone);
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      const dr = new THREE.Mesh(dripGeo, mats.tornMuscleMat);
      dr.rotation.x = Math.PI;
      dr.position.set(Math.cos(a) * radius * 0.55, -radius * 0.65, Math.sin(a) * radius * 0.55);
      g.add(dr);
    }
  } else {
    // Tail or jaw severed along -Z / +Z
    meat.rotation.x = Math.PI / 2;
    bone.rotation.x = -Math.PI / 2;
    bone.position.z = -radius * 0.62;
    g.add(meat, bone);
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      const dr = new THREE.Mesh(dripGeo, mats.tornMuscleMat);
      dr.rotation.x = Math.PI;
      dr.position.set(Math.cos(a) * radius * 0.45, -radius * 0.48, -radius * 0.2);
      g.add(dr);
    }
  }

  g.visible = false;
  return g;
}
