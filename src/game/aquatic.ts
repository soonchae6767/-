import * as THREE from 'three';
import { buildCurvedCone, buildOrganicLoft } from './geometryUtils';
import { AQUATIC_HITBOXES, getRotatedHalfExtents, PLAYER_HITBOX, RectBox, rectsOverlapXZ } from './hitbox';
import {
  groundHeightAt,
  LAKE_CENTER_X,
  LAKE_CENTER_Z,
  riverCenterZAtX,
  waterDepthAt,
} from './terrain';
import { MaterialTextureSet } from './textures';
import { GAME_CONFIG } from './types';

export type AquaticSpecies = 'mosasaurus' | 'liopleurodon' | 'plesiosaurus';

export interface AquaticDino {
  id: number;
  species: AquaticSpecies;
  labelKo: string;
  isAggressive: boolean;
  root: THREE.Group;
  bodyPivot: THREE.Group;
  neckPivot: THREE.Group;
  jawPivot: THREE.Group;
  tailPivot: THREE.Group;
  flippers: THREE.Group[];
  heading: number;
  swimPhase: number;
  targetX: number;
  targetZ: number;
  wanderTimer: number;
  attackCooldown: number;
  biteAnimTimer: number;
  hitbox: RectBox;
}

export interface AquaticUpdateContext {
  dt: number;
  elapsed: number;
  playerPos: THREE.Vector3;
  playerInWater: boolean;
  onBitePlayer: (damage: number) => void;
}

export function createAquaticDinosaurs(
  skinTextures: MaterialTextureSet,
): { list: AquaticDino[]; dispose: () => void } {
  const disposables: Array<{ dispose: () => void }> = [];
  const list: AquaticDino[] = [];

  const placements: Array<{ x: number; z: number; species: AquaticSpecies }> = [
    // Keep aquatic population sparse (3 total) patrolling the deep lake abyss & river!
    { x: LAKE_CENTER_X - 8, z: LAKE_CENTER_Z - 4, species: 'mosasaurus' },
    { x: LAKE_CENTER_X + 14, z: LAKE_CENTER_Z + 10, species: 'plesiosaurus' },
    { x: -38, z: riverCenterZAtX(-38), species: 'liopleurodon' },
  ];

  const makeMat = () => {
    const m = new THREE.MeshPhysicalMaterial({
      vertexColors: true,
      map: skinTextures.map,
      bumpMap: skinTextures.bumpMap,
      bumpScale: 0.04,
      roughness: 0.25,
      clearcoat: 0.9,
      clearcoatRoughness: 0.14,
    });
    disposables.push(m);
    return m;
  };

  const toothMat = new THREE.MeshStandardMaterial({ color: '#e3dbc6', roughness: 0.35 });
  const eyeMat = new THREE.MeshStandardMaterial({
    color: '#e0a938',
    emissive: new THREE.Color('#3b2202'),
    emissiveIntensity: 0.5,
  });
  disposables.push(toothMat, eyeMat);

  placements.forEach((p, idx) => {
    const root = new THREE.Group();
    const bedY = groundHeightAt(p.x, p.z);
    const swimY = Math.min(GAME_CONFIG.WATER_LEVEL - 0.85, bedY + 1.35);
    root.position.set(p.x, swimY, p.z);

    const skinMat = makeMat();
    const bodyPivot = new THREE.Group();
    const neckPivot = new THREE.Group();
    const jawPivot = new THREE.Group();
    const tailPivot = new THREE.Group();
    const flippers: THREE.Group[] = [];
    root.add(bodyPivot);

    if (p.species === 'mosasaurus') {
      buildMosasaurus(bodyPivot, neckPivot, jawPivot, tailPivot, flippers, skinMat, toothMat, eyeMat);
    } else if (p.species === 'liopleurodon') {
      buildLiopleurodon(bodyPivot, neckPivot, jawPivot, tailPivot, flippers, skinMat, toothMat, eyeMat);
    } else {
      buildPlesiosaurus(bodyPivot, neckPivot, tailPivot, flippers, skinMat, eyeMat);
    }

    root.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.castShadow = false; // underwater creatures don't need expensive ground shadows
        mesh.receiveShadow = true;
        if (mesh.geometry) disposables.push(mesh.geometry);
      }
    });

    const wp = pickWaterWaypoint(p.x);
    list.push({
      id: idx,
      species: p.species,
      labelKo:
        p.species === 'mosasaurus'
          ? '모사사우루스'
          : p.species === 'liopleurodon'
            ? '리오플레우로돈'
            : '플레시오사우루스',
      isAggressive: p.species !== 'plesiosaurus',
      root,
      bodyPivot,
      neckPivot,
      jawPivot,
      tailPivot,
      flippers,
      heading: Math.random() * Math.PI * 2,
      swimPhase: idx * 1.3,
      targetX: wp.x,
      targetZ: wp.z,
      wanderTimer: 4 + idx,
      attackCooldown: 0,
      biteAnimTimer: 0,
      hitbox: AQUATIC_HITBOXES[p.species],
    });
  });

  return {
    list,
    dispose: () => disposables.forEach((d) => d.dispose()),
  };
}

function pickWaterWaypoint(nearX = LAKE_CENTER_X): { x: number; z: number } {
  if (Math.random() < 0.52) {
    const a = Math.random() * Math.PI * 2;
    const r = Math.random() * 26;
    return { x: LAKE_CENTER_X + Math.cos(a) * r, z: LAKE_CENTER_Z + Math.sin(a) * r };
  }
  const x = THREE.MathUtils.clamp(nearX + (Math.random() - 0.5) * 90, -170, 175);
  return { x, z: riverCenterZAtX(x) + (Math.random() - 0.5) * 8 };
}

export function randomizeAquaticSpawns(list: AquaticDino[]) {
  const placed: Array<{ x: number; z: number }> = [];
  for (let i = 0; i < list.length; i++) {
    const d = list[i];
    let sx = LAKE_CENTER_X;
    let sz = LAKE_CENTER_Z;
    for (let attempt = 0; attempt < 45; attempt++) {
      let cx = 0;
      let cz = 0;
      if (Math.random() < 0.55) {
        const a = Math.random() * Math.PI * 2;
        const r = Math.random() * 28;
        cx = LAKE_CENTER_X + Math.cos(a) * r;
        cz = LAKE_CENTER_Z + Math.sin(a) * r;
      } else {
        cx = -165 + Math.random() * 330;
        cz = riverCenterZAtX(cx) + (Math.random() - 0.5) * 12;
      }
      if (waterDepthAt(cx, cz) < 1.15) continue;
      let tooClose = false;
      for (let p = 0; p < placed.length; p++) {
        if (Math.abs(cx - placed[p].x) < 24 && Math.abs(cz - placed[p].z) < 24) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;
      sx = cx;
      sz = cz;
      break;
    }
    placed.push({ x: sx, z: sz });
    const bedY = groundHeightAt(sx, sz);
    const swimY = Math.min(GAME_CONFIG.WATER_LEVEL - 0.85, bedY + 1.35);
    d.root.position.set(sx, swimY, sz);
    d.heading = Math.random() * Math.PI * 2;
    d.root.rotation.y = d.heading;
    const wp = pickWaterWaypoint(sx);
    d.targetX = wp.x;
    d.targetZ = wp.z;
    d.wanderTimer = 3 + Math.random() * 5;
    d.attackCooldown = 0;
    d.biteAnimTimer = 0;
  }
}

function buildMosasaurus(
  bodyPivot: THREE.Group,
  neckPivot: THREE.Group,
  jawPivot: THREE.Group,
  tailPivot: THREE.Group,
  flippers: THREE.Group[],
  skinMat: THREE.Material,
  toothMat: THREE.Material,
  eyeMat: THREE.Material,
) {
  const dorsal = new THREE.Color('#1a333d');
  const lateral = new THREE.Color('#2b525c');
  const ventral = new THREE.Color('#88a6a8');

  const torso = buildOrganicLoft({
    sections: [
      { center: new THREE.Vector3(0, 0, -2.2), rx: 0.48, ryTop: 0.52, ryBot: 0.44 },
      { center: new THREE.Vector3(0, 0.05, 0.0), rx: 0.85, ryTop: 0.78, ryBot: 0.68 },
      { center: new THREE.Vector3(0, 0.02, 1.85), rx: 0.62, ryTop: 0.6, ryBot: 0.52 },
    ],
    radialSegments: 16,
    curveSubdivisions: 12,
    defaultDorsal: dorsal,
    defaultLateral: lateral,
    defaultVentral: ventral,
  });
  bodyPivot.add(new THREE.Mesh(torso, skinMat));

  // Snapping croc-like upper skull & lower jaw
  neckPivot.position.set(0, 0.04, 1.75);
  bodyPivot.add(neckPivot);

  const upperSkull = buildOrganicLoft({
    sections: [
      { center: new THREE.Vector3(0, 0.08, 0), rx: 0.54, ryTop: 0.44, ryBot: 0.14 },
      { center: new THREE.Vector3(0, 0.06, 1.1), rx: 0.36, ryTop: 0.3, ryBot: 0.1 },
      { center: new THREE.Vector3(0, 0.04, 2.05), rx: 0.16, ryTop: 0.16, ryBot: 0.06 },
    ],
    radialSegments: 14,
    curveSubdivisions: 10,
    defaultDorsal: dorsal,
    defaultLateral: lateral,
    defaultVentral: new THREE.Color('#6b1f27'),
  });
  neckPivot.add(new THREE.Mesh(upperSkull, skinMat));

  jawPivot.position.set(0, -0.04, 0.15);
  neckPivot.add(jawPivot);
  const lowerJaw = buildOrganicLoft({
    sections: [
      { center: new THREE.Vector3(0, -0.04, 0), rx: 0.46, ryTop: 0.12, ryBot: 0.22 },
      { center: new THREE.Vector3(0, -0.03, 1.8), rx: 0.14, ryTop: 0.07, ryBot: 0.12 },
    ],
    radialSegments: 12,
    curveSubdivisions: 8,
    defaultDorsal: new THREE.Color('#6b1f27'),
    defaultLateral: lateral,
    defaultVentral: ventral,
  });
  jawPivot.add(new THREE.Mesh(lowerJaw, skinMat));

  const fangGeo = buildCurvedCone(0.025, 0.18, 0.02, 5, 4);
  for (let i = 0; i < 6; i++) {
    [1, -1].forEach((side) => {
      const f = new THREE.Mesh(fangGeo, toothMat);
      f.position.set(side * (0.34 - i * 0.04), -0.03, 0.35 + i * 0.28);
      f.rotation.x = Math.PI;
      neckPivot.add(f);
    });
  }
  [1, -1].forEach((side) => {
    const e = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 8), eyeMat);
    e.position.set(side * 0.42, 0.22, 0.55);
    neckPivot.add(e);
  });

  // 4 broad paddle flippers
  const flipGeo = new THREE.BoxGeometry(1.45, 0.08, 0.55);
  [
    [-0.78, -0.22, 1.15, -1],
    [0.78, -0.22, 1.15, 1],
    [-0.62, -0.2, -1.35, -1],
    [0.62, -0.2, -1.35, 1],
  ].forEach(([fx, fy, fz, side]) => {
    const fp = new THREE.Group();
    fp.position.set(fx, fy, fz);
    bodyPivot.add(fp);
    flippers.push(fp);
    const mesh = new THREE.Mesh(flipGeo, skinMat);
    mesh.position.x = side * 0.68;
    mesh.rotation.y = side * -0.35;
    fillCol(mesh.geometry, lateral);
    fp.add(mesh);
  });

  // Long fluke paddle tail
  tailPivot.position.set(0, 0, -2.05);
  bodyPivot.add(tailPivot);
  const tailGeo = buildOrganicLoft({
    sections: [
      { center: new THREE.Vector3(0, 0, 0.2), rx: 0.46, ryTop: 0.5, ryBot: 0.42 },
      { center: new THREE.Vector3(0, 0, -2.2), rx: 0.22, ryTop: 0.32, ryBot: 0.28 },
      { center: new THREE.Vector3(0, 0.15, -4.1), rx: 0.06, ryTop: 0.55, ryBot: 0.48 },
    ],
    radialSegments: 12,
    curveSubdivisions: 12,
    defaultDorsal: dorsal,
    defaultLateral: lateral,
    defaultVentral: ventral,
  });
  tailPivot.add(new THREE.Mesh(tailGeo, skinMat));
}

function buildLiopleurodon(
  bodyPivot: THREE.Group,
  neckPivot: THREE.Group,
  jawPivot: THREE.Group,
  tailPivot: THREE.Group,
  flippers: THREE.Group[],
  skinMat: THREE.Material,
  toothMat: THREE.Material,
  eyeMat: THREE.Material,
) {
  const dorsal = new THREE.Color('#19222b');
  const lateral = new THREE.Color('#304352');
  const ventral = new THREE.Color('#9ea9b0');

  const torso = buildOrganicLoft({
    sections: [
      { center: new THREE.Vector3(0, 0, -1.65), rx: 0.56, ryTop: 0.52, ryBot: 0.46 },
      { center: new THREE.Vector3(0, 0.05, 0.0), rx: 0.96, ryTop: 0.78, ryBot: 0.68 },
      { center: new THREE.Vector3(0, 0.02, 1.45), rx: 0.64, ryTop: 0.56, ryBot: 0.48 },
    ],
    radialSegments: 16,
    curveSubdivisions: 10,
    defaultDorsal: dorsal,
    defaultLateral: lateral,
    defaultVentral: ventral,
  });
  bodyPivot.add(new THREE.Mesh(torso, skinMat));

  neckPivot.position.set(0, 0.04, 1.38);
  bodyPivot.add(neckPivot);

  const head = buildOrganicLoft({
    sections: [
      { center: new THREE.Vector3(0, 0.06, 0), rx: 0.54, ryTop: 0.46, ryBot: 0.14 },
      { center: new THREE.Vector3(0, 0.05, 1.65), rx: 0.2, ryTop: 0.18, ryBot: 0.07 },
    ],
    radialSegments: 14,
    curveSubdivisions: 8,
    defaultDorsal: dorsal,
    defaultLateral: lateral,
    defaultVentral: new THREE.Color('#70202b'),
  });
  neckPivot.add(new THREE.Mesh(head, skinMat));

  jawPivot.position.set(0, -0.04, 0.12);
  neckPivot.add(jawPivot);
  const jaw = buildOrganicLoft({
    sections: [
      { center: new THREE.Vector3(0, -0.03, 0), rx: 0.46, ryTop: 0.1, ryBot: 0.22 },
      { center: new THREE.Vector3(0, -0.02, 1.48), rx: 0.16, ryTop: 0.06, ryBot: 0.12 },
    ],
    radialSegments: 12,
    curveSubdivisions: 8,
    defaultDorsal: new THREE.Color('#70202b'),
    defaultLateral: lateral,
    defaultVentral: ventral,
  });
  jawPivot.add(new THREE.Mesh(jaw, skinMat));

  const fangGeo = buildCurvedCone(0.028, 0.2, 0.02, 5, 4);
  for (let i = 0; i < 5; i++) {
    [1, -1].forEach((side) => {
      const f = new THREE.Mesh(fangGeo, toothMat);
      f.position.set(side * (0.34 - i * 0.04), -0.02, 0.28 + i * 0.26);
      f.rotation.x = Math.PI;
      neckPivot.add(f);
    });
  }
  [1, -1].forEach((side) => {
    const e = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 8), eyeMat);
    e.position.set(side * 0.4, 0.22, 0.45);
    neckPivot.add(e);
  });

  // Huge wing-like swimming flippers
  const flipGeo = new THREE.BoxGeometry(1.75, 0.09, 0.62);
  [
    [-0.82, -0.18, 0.85, -1],
    [0.82, -0.18, 0.85, 1],
    [-0.74, -0.18, -1.0, -1],
    [0.74, -0.18, -1.0, 1],
  ].forEach(([fx, fy, fz, side]) => {
    const fp = new THREE.Group();
    fp.position.set(fx, fy, fz);
    bodyPivot.add(fp);
    flippers.push(fp);
    const mesh = new THREE.Mesh(flipGeo, skinMat);
    mesh.position.x = side * 0.84;
    mesh.rotation.y = side * -0.25;
    fillCol(mesh.geometry, lateral);
    fp.add(mesh);
  });

  tailPivot.position.set(0, 0, -1.55);
  bodyPivot.add(tailPivot);
  const tailGeo = buildOrganicLoft({
    sections: [
      { center: new THREE.Vector3(0, 0, 0.1), rx: 0.44, ryTop: 0.42, ryBot: 0.38 },
      { center: new THREE.Vector3(0, 0, -2.05), rx: 0.08, ryTop: 0.18, ryBot: 0.14 },
    ],
    radialSegments: 12,
    curveSubdivisions: 8,
    defaultDorsal: dorsal,
    defaultLateral: lateral,
    defaultVentral: ventral,
  });
  tailPivot.add(new THREE.Mesh(tailGeo, skinMat));
}

function buildPlesiosaurus(
  bodyPivot: THREE.Group,
  neckPivot: THREE.Group,
  tailPivot: THREE.Group,
  flippers: THREE.Group[],
  skinMat: THREE.Material,
  eyeMat: THREE.Material,
) {
  const dorsal = new THREE.Color('#28545c');
  const lateral = new THREE.Color('#3b737a');
  const ventral = new THREE.Color('#a4c4c2');

  const torso = buildOrganicLoft({
    sections: [
      { center: new THREE.Vector3(0, 0, -1.25), rx: 0.46, ryTop: 0.36, ryBot: 0.32 },
      { center: new THREE.Vector3(0, 0.04, 0.0), rx: 0.82, ryTop: 0.54, ryBot: 0.44 },
      { center: new THREE.Vector3(0, 0.02, 1.15), rx: 0.48, ryTop: 0.4, ryBot: 0.34 },
    ],
    radialSegments: 14,
    curveSubdivisions: 10,
    defaultDorsal: dorsal,
    defaultLateral: lateral,
    defaultVentral: ventral,
  });
  bodyPivot.add(new THREE.Mesh(torso, skinMat));

  // Long graceful S-curved Plesiosaur neck rising subtly toward surface
  neckPivot.position.set(0, 0.08, 1.05);
  bodyPivot.add(neckPivot);
  const longNeck = buildOrganicLoft({
    sections: [
      { center: new THREE.Vector3(0, 0, 0), rx: 0.34, ryTop: 0.32, ryBot: 0.28 },
      { center: new THREE.Vector3(0, 0.42, 1.25), rx: 0.2, ryTop: 0.2, ryBot: 0.18 },
      { center: new THREE.Vector3(0, 0.95, 2.35), rx: 0.16, ryTop: 0.16, ryBot: 0.14 },
      { center: new THREE.Vector3(0, 1.05, 2.85), rx: 0.22, ryTop: 0.18, ryBot: 0.15 },
      { center: new THREE.Vector3(0, 0.98, 3.35), rx: 0.11, ryTop: 0.1, ryBot: 0.08 },
    ],
    radialSegments: 12,
    curveSubdivisions: 14,
    defaultDorsal: dorsal,
    defaultLateral: lateral,
    defaultVentral: ventral,
  });
  neckPivot.add(new THREE.Mesh(longNeck, skinMat));
  [1, -1].forEach((side) => {
    const e = new THREE.Mesh(new THREE.SphereGeometry(0.048, 8, 8), eyeMat);
    e.position.set(side * 0.17, 1.08, 2.94);
    neckPivot.add(e);
  });

  const flipGeo = new THREE.BoxGeometry(1.55, 0.07, 0.46);
  [
    [-0.72, -0.14, 0.75, -1],
    [0.72, -0.14, 0.75, 1],
    [-0.68, -0.14, -0.75, -1],
    [0.68, -0.14, -0.75, 1],
  ].forEach(([fx, fy, fz, side]) => {
    const fp = new THREE.Group();
    fp.position.set(fx, fy, fz);
    bodyPivot.add(fp);
    flippers.push(fp);
    const mesh = new THREE.Mesh(flipGeo, skinMat);
    mesh.position.x = side * 0.72;
    mesh.rotation.y = side * -0.22;
    fillCol(mesh.geometry, lateral);
    fp.add(mesh);
  });

  tailPivot.position.set(0, 0, -1.18);
  bodyPivot.add(tailPivot);
  const tailGeo = buildOrganicLoft({
    sections: [
      { center: new THREE.Vector3(0, 0, 0.1), rx: 0.34, ryTop: 0.3, ryBot: 0.26 },
      { center: new THREE.Vector3(0, -0.04, -1.55), rx: 0.07, ryTop: 0.08, ryBot: 0.06 },
    ],
    radialSegments: 10,
    curveSubdivisions: 8,
    defaultDorsal: dorsal,
    defaultLateral: lateral,
    defaultVentral: ventral,
  });
  tailPivot.add(new THREE.Mesh(tailGeo, skinMat));
}

function fillCol(geo: THREE.BufferGeometry, col: THREE.Color) {
  const count = geo.attributes.position.count;
  const arr = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    arr[i * 3] = col.r;
    arr[i * 3 + 1] = col.g;
    arr[i * 3 + 2] = col.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
}

const _aqExt = { hx: 1.2, hz: 2.2 };

export function updateAquaticDinosaurs(
  list: AquaticDino[],
  ctx: AquaticUpdateContext,
) {
  const { dt, elapsed, playerPos, playerInWater } = ctx;

  for (let i = 0; i < list.length; i++) {
    const d = list[i];
    if (d.attackCooldown > 0) d.attackCooldown -= dt;
    if (d.biteAnimTimer > 0) d.biteAnimTimer -= dt;
    d.wanderTimer -= dt;

    const dxP = playerPos.x - d.root.position.x;
    const dzP = playerPos.z - d.root.position.z;
    const nearPlayer = Math.abs(dxP) < 48 && Math.abs(dzP) < 48;
    const chasingPlayer = d.isAggressive && playerInWater && nearPlayer;

    let speed = d.species === 'plesiosaurus' ? 3.2 : 4.2;
    if (chasingPlayer) {
      d.targetX = playerPos.x;
      d.targetZ = playerPos.z;
      speed = 7.4;

      getRotatedHalfExtents(d.hitbox, d.heading, _aqExt);
      if (
        d.attackCooldown <= 0 &&
        rectsOverlapXZ(
          d.root.position.x,
          d.root.position.z,
          _aqExt.hx + 0.9,
          _aqExt.hz + 0.9,
          playerPos.x,
          playerPos.z,
          PLAYER_HITBOX.halfW,
          PLAYER_HITBOX.halfD,
        )
      ) {
        d.attackCooldown = 1.65;
        d.biteAnimTimer = 0.55;
        ctx.onBitePlayer(GAME_CONFIG.AQUATIC_DAMAGE);
      }
    } else {
      const distWp = Math.hypot(d.targetX - d.root.position.x, d.targetZ - d.root.position.z);
      if (d.wanderTimer <= 0 || distWp < 6) {
        const wp = pickWaterWaypoint(d.root.position.x);
        d.targetX = wp.x;
        d.targetZ = wp.z;
        d.wanderTimer = 5 + Math.random() * 6;
      }
    }

    const desiredYaw = Math.atan2(d.targetX - d.root.position.x, d.targetZ - d.root.position.z);
    let diff = desiredYaw - d.heading;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    d.heading += diff * Math.min(1, dt * (chasingPlayer ? 4.2 : 1.8));

    const nextX = d.root.position.x + Math.sin(d.heading) * speed * dt;
    const nextZ = d.root.position.z + Math.cos(d.heading) * speed * dt;

    // Keep strictly inside navigable water depth!
    const nextDepth = waterDepthAt(nextX, nextZ);
    if (nextDepth >= 0.65) {
      d.root.position.x = nextX;
      d.root.position.z = nextZ;
    } else {
      // Gently steer back toward lake / river center
      const wp = pickWaterWaypoint(d.root.position.x);
      d.targetX = wp.x;
      d.targetZ = wp.z;
      d.heading += Math.PI * 0.45 * dt * 3;
    }

    const curBedY = groundHeightAt(d.root.position.x, d.root.position.z);
    const localDepth = Math.max(0, GAME_CONFIG.WATER_LEVEL - curBedY);
    const cruiseOffset = d.species === 'mosasaurus' && localDepth > 7 ? -4.2 : -1.25;
    const maxSwimY = chasingPlayer
      ? GAME_CONFIG.WATER_LEVEL - 0.55
      : GAME_CONFIG.WATER_LEVEL + cruiseOffset + Math.sin(elapsed * 0.7 + d.id) * 0.65;
    const minSwimY = curBedY + 1.05;
    const targetY = Math.max(minSwimY, Math.min(GAME_CONFIG.WATER_LEVEL - 0.45, maxSwimY));
    d.root.position.y = THREE.MathUtils.damp(d.root.position.y, targetY, 4.5, dt);
    d.root.rotation.y = d.heading;

    // Smooth undulating tail, flipper stroke & jaw bite
    d.swimPhase += dt * (2.6 + speed * 0.55);
    d.tailPivot.rotation.y = Math.sin(d.swimPhase) * 0.38;
    d.bodyPivot.rotation.y = -Math.sin(d.swimPhase) * 0.08;
    d.neckPivot.rotation.y = Math.sin(d.swimPhase - 0.7) * 0.14;
    if (d.species !== 'plesiosaurus') {
      const snap = d.biteAnimTimer > 0 ? Math.sin((d.biteAnimTimer / 0.55) * Math.PI) * 0.55 : 0.12;
      d.jawPivot.rotation.x = snap;
    }
    d.flippers.forEach((fp, idx) => {
      const side = idx % 2 === 0 ? -1 : 1;
      const offset = idx >= 2 ? 1.2 : 0;
      fp.rotation.z = side * Math.sin(d.swimPhase + offset) * 0.36;
    });
  }
}
