import * as THREE from 'three';
import { DinoSpecies } from './types';

export interface RectBox {
  halfW: number;
  halfD: number;
  height: number;
}

/**
 * Axis-aligned rectangular bounding boxes sized cleanly to each entity's mesh silhouette.
 * Using AABB checks eliminates costly sqrt/hypot calls in tight per-frame collision loops.
 */
export const PLAYER_HITBOX: RectBox = {
  halfW: 0.42,
  halfD: 0.42,
  height: 1.72,
};

export const TREX_HITBOX: RectBox = {
  halfW: 1.45,
  halfD: 2.95,
  height: 3.6,
};

export const SPINO_HITBOX: RectBox = {
  halfW: 1.35,
  halfD: 3.3,
  height: 3.9,
};

export const DINO_HITBOXES: Record<DinoSpecies, RectBox> = {
  brachiosaurus: { halfW: 1.62, halfD: 3.0, height: 9.8 },
  triceratops: { halfW: 1.26, halfD: 2.25, height: 2.5 },
  parasaurolophus: { halfW: 0.98, halfD: 1.98, height: 3.35 },
  therizinosaurus: { halfW: 1.05, halfD: 1.95, height: 4.35 },
  pachycephalosaurus: { halfW: 0.65, halfD: 1.32, height: 1.95 },
  stegosaurus: { halfW: 1.15, halfD: 2.2, height: 2.95 },
  ankylosaurus: { halfW: 1.48, halfD: 1.85, height: 1.9 },
  allosaurus: { halfW: 0.9, halfD: 1.95, height: 2.85 },
  raptor: { halfW: 0.52, halfD: 1.12, height: 1.65 },
  carnotaurus: { halfW: 0.88, halfD: 1.92, height: 2.95 },
  giganotosaurus: { halfW: 1.24, halfD: 2.68, height: 3.75 },
  dilophosaurus: { halfW: 0.62, halfD: 1.32, height: 2.15 },
  baryonyx: { halfW: 0.84, halfD: 2.12, height: 2.75 },
};

export const AQUATIC_HITBOXES: Record<'mosasaurus' | 'liopleurodon' | 'plesiosaurus', RectBox> = {
  mosasaurus: { halfW: 1.15, halfD: 2.9, height: 1.55 },
  liopleurodon: { halfW: 1.3, halfD: 2.3, height: 1.55 },
  plesiosaurus: { halfW: 0.95, halfD: 2.0, height: 1.35 },
};

/**
 * Computes heading-aware world-space AABB half extents from a creature's local (halfW, halfD)
 * so long dinosaurs stay accurately boxed without any per-frame allocations.
 */
export function getRotatedHalfExtents(
  box: RectBox,
  heading: number,
  out: { hx: number; hz: number },
): void {
  const c = Math.abs(Math.cos(heading));
  const s = Math.abs(Math.sin(heading));
  out.hx = box.halfW * c + box.halfD * s;
  out.hz = box.halfW * s + box.halfD * c;
}

/**
 * Fast overlap test between two horizontal world-space rectangular AABBs.
 */
export function rectsOverlapXZ(
  ax: number,
  az: number,
  ahx: number,
  ahz: number,
  bx: number,
  bz: number,
  bhx: number,
  bhz: number,
): boolean {
  return Math.abs(ax - bx) < ahx + bhx && Math.abs(az - bz) < ahz + bhz;
}

/**
 * Fast rectangular AABB collision pushout separating mover (pos) from static/obstacle box (ox, oz, ohx, ohz).
 * Zero sqrt/hypot calls!
 */
export function resolveRectPushXZ(
  pos: THREE.Vector3,
  phx: number,
  phz: number,
  ox: number,
  oz: number,
  ohx: number,
  ohz: number,
): boolean {
  const dx = pos.x - ox;
  const dz = pos.z - oz;
  const overlapX = phx + ohx - Math.abs(dx);
  if (overlapX <= 0) return false;
  const overlapZ = phz + ohz - Math.abs(dz);
  if (overlapZ <= 0) return false;

  if (overlapX < overlapZ) {
    pos.x += dx >= 0 ? overlapX : -overlapX;
  } else {
    pos.z += dz >= 0 ? overlapZ : -overlapZ;
  }
  return true;
}

/**
 * Fast rectangular steering push vector (zero sqrt) for dinosaur AI obstacle/house/neighbor avoidance.
 */
export function addRectAvoidForceXZ(
  ax: number,
  az: number,
  ahx: number,
  ahz: number,
  bx: number,
  bz: number,
  bhx: number,
  bhz: number,
  strength: number,
  outDir: THREE.Vector3,
): boolean {
  const dx = ax - bx;
  const dz = az - bz;
  const spanX = ahx + bhx;
  const spanZ = ahz + bhz;
  const ox = spanX - Math.abs(dx);
  if (ox <= 0) return false;
  const oz = spanZ - Math.abs(dz);
  if (oz <= 0) return false;

  if (ox < oz) {
    outDir.x += (dx >= 0 ? 1 : -1) * (ox / spanX) * strength;
  } else {
    outDir.z += (dz >= 0 ? 1 : -1) * (oz / spanZ) * strength;
  }
  return true;
}
